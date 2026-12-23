import { Component, github } from 'projen';
import { GraalVmNativeImage } from './graalvm-native-image';
import { NATIVE_OUTPUT_DIR } from './native-image-tool';
import { DeployableReleaseOptions, NativeArch } from './options';
import { CHECKSUMS_FILE, OUTPUT_DIR } from './rpm-build';
import { RpmPackaging, setupSteps } from './rpm-packaging';
import { noteWorkflowPurpose } from '../common/workflow-purpose';
import {
  IMAGE_PUSH_PERMISSIONS,
  ImagePublishing,
  imageBuildSteps,
  imagePublishSteps,
  installCosignStep,
  installTrivyStep,
  registryLoginStep,
  toolVersionsStep,
} from '../containers/image-publishing';
import { JavaLibraryProject } from '../java/java-library-project';
import { JavaMavenProject } from '../java/java-maven-base';
import { VERSIONS_MAVEN_PLUGIN } from '../java/java-versions';

const SET_VERSION_SCRIPT = 'node_modules/@xpertss/projen-types/lib/packaging/maven-set-version.js';
const RELEASE_VERSION_SCRIPT = 'node_modules/@xpertss/projen-types/lib/common/release-version.js';
const RELEASING = "steps.version.outputs.release == 'true'";
const PUBLISHING = `${RELEASING} && !inputs.dry_run`;
const VERSION = '${{ steps.version.outputs.version }}';
/** What `cosign verify-blob --bundle` reads. */
const BUNDLE_SUFFIX = '.sigstore.json';
const NATIVE_SIGN_PERMISSIONS: github.workflows.JobPermissions = {
  idToken: github.workflows.JobPermission.WRITE,
  attestations: github.workflows.JobPermission.WRITE,
};
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const EVENT_TYPE = /^[A-Za-z0-9_.-]{1,100}$/;
/** The title prefix of a rejected candidate, matched exactly by the index (F053). */
const REJECTED_PREFIX = '[REJECTED] ';

/**
 * The release of a deployable (F049): a manual `release.yml` that versions
 * from the commits exactly as the Maven libraries do, builds, builds every
 * `RpmPackage` for every dist, signs them, and creates the tag and the GitHub
 * Release with the RPMs and `SHA256SUMS`, as a pre-release by default.
 *
 * With a `GhcrImagePublish` it also builds, smoke-tests and scans each
 * image, refuses a version whose image tag exists, and pushes, signs and
 * attests the images **before** it creates the Release, whose notes then list
 * each image's digest. A project with images and no RPMs releases its images
 * only.
 *
 * With a `GraalVmNativeImage` it also builds and smoke-tests the native
 * executable, signs it (cosign keyless), attests it, and attaches it with its
 * signature bundle; `SHA256SUMS` covers it and the RPMs.
 *
 * - A version is never reused: the run refuses one whose tag or published
 *   Release exists.
 * - `release-promoted.yml` tells the index repo when a pre-release is marked a
 *   full release, or a Release is deleted. It builds nothing.
 * - `reject-release.yml` marks a pre-release rejected (`[REJECTED] <version>`
 *   title, reason appended to the notes); a full release cannot be rejected.
 *
 * With `indexRepo` set, each of them sends that repo a `repository_dispatch`
 * with a token from the `release-dispatch` GitHub App
 * (`RELEASE_DISPATCH_APP_ID`, `RELEASE_DISPATCH_APP_PRIVATE_KEY`). A failed
 * dispatch only warns: the index repo's manual rebuild recovers it.
 *
 * The release and rejection jobs run in the `release` environment, which
 * holds `RPM_GPG_PRIVATE_KEY` and `RPM_GPG_PASSPHRASE`.
 *
 * Refused on `JavaLibraryProject` (it has its own release) and on a project
 * that already has a `release` workflow.
 */
export class DeployableRelease extends Component {
  /** `release.yml`. */
  public readonly releaseWorkflow: github.GithubWorkflow;

  /** `release-promoted.yml`; only with `indexRepo`. */
  public readonly promotedWorkflow?: github.GithubWorkflow;

  /** `reject-release.yml`. */
  public readonly rejectWorkflow: github.GithubWorkflow;

  private readonly gitHubProject: github.GitHubProject;
  private readonly indexRepo?: string;
  private readonly eventType: string;
  private readonly environment: string;
  private readonly prereleaseByDefault: boolean;

  constructor(project: github.GitHubProject, options: DeployableReleaseOptions = {}) {
    super(project, 'DeployableRelease');
    if (project instanceof JavaLibraryProject) {
      throw new Error('DeployableRelease is for deployables: a JavaLibraryProject releases to Maven Central with its own workflow.');
    }
    const gh = project.github;
    if (!gh) {
      throw new Error('DeployableRelease requires GitHub integration');
    }
    if (gh.tryFindWorkflow('release')) {
      throw new Error('DeployableRelease: the project already has a release workflow.');
    }
    if (options.indexRepo !== undefined && !REPO.test(options.indexRepo)) {
      throw new Error(`DeployableRelease: indexRepo "${options.indexRepo}" is not owner/repo.`);
    }
    const eventType = options.dispatchEventType ?? 'package-release';
    if (!EVENT_TYPE.test(eventType)) {
      throw new Error(`DeployableRelease: dispatchEventType "${eventType}" must be 1-100 letters, digits and ._- only.`);
    }
    this.gitHubProject = project;
    this.indexRepo = options.indexRepo;
    this.eventType = eventType;
    this.environment = options.environment ?? 'release';
    this.prereleaseByDefault = options.prerelease ?? true;

    const minMajor = options.minMajorVersion === undefined ? '' : ` --min-major ${options.minMajorVersion}`;
    project.addTask('release:version', {
      description: 'Compute the next release version from the commits since the last tag',
      exec: `node ${RELEASE_VERSION_SCRIPT} --baseline ${options.version ?? '0.1.0'}${minMajor}`,
    });
    const build = project.addTask('release:build', {
      description: 'Build the release (VERSION in the environment) before it is packaged',
    });
    if (project instanceof JavaMavenProject) {
      // The pom keeps its version; the release build sets it, uncommitted
      // (maven-set-version.ts: projen's poms are read-only, which versions:set
      // would skip silently).
      const versions = `org.codehaus.mojo:versions-maven-plugin:${project.pinnedVersion(VERSIONS_MAVEN_PLUGIN)}`;
      build.exec(`node ${SET_VERSION_SCRIPT} ${versions}`);
      build.exec('mvn -B clean verify');
    } else {
      build.spawn(project.buildTask);
    }

    this.releaseWorkflow = new github.GithubWorkflow(gh, 'release');
    this.rejectWorkflow = new github.GithubWorkflow(gh, 'reject-release');
    noteWorkflowPurpose(this.rejectWorkflow.file, 'Mark a pre-release rejected, so the index drops it.');
    if (this.indexRepo) {
      this.promotedWorkflow = new github.GithubWorkflow(gh, 'release-promoted');
      noteWorkflowPurpose(
        this.promotedWorkflow.file,
        'Tell the index repo that a Release was marked a full release or deleted.',
      );
    }
  }

  public preSynthesize(): void {
    super.preSynthesize();
    const packaging = this.gitHubProject.components.find((c) => c instanceof RpmPackaging) as RpmPackaging | undefined;
    const images = ImagePublishing.find(this.gitHubProject);
    const native = GraalVmNativeImage.find(this.gitHubProject);
    if (!packaging && !images && !native) {
      throw new Error('DeployableRelease has nothing to release: add an RpmPackage, a GhcrImagePublish or a GraalVmNativeImage.');
    }
    if (native?.arches.some((arch) => arch !== NativeArch.X86_64)) {
      throw new Error('DeployableRelease releases x86_64 native executables only: native-image does not cross-compile, and the release is one x86_64 job.');
    }
    if (native) {
      this.gitHubProject.tasks.tryFind('release:build')!.spawn(native.task);
    }
    const what = [packaging ? 'build and sign the RPMs' : undefined, native ? 'build and sign the native executable' : undefined, images ? 'build, push and sign the images' : undefined]
      .filter(Boolean).join(', ');
    const prerelease = this.prereleaseByDefault ? ' (a pre-release by default)' : '';
    noteWorkflowPurpose(
      this.releaseWorkflow.file,
      `Release on demand: ${what}, then create the tag and the GitHub Release${prerelease}.`,
    );
    this.addReleaseJob(packaging !== undefined, images?.names() ?? [], native);
    this.addRejectJob();
    if (this.promotedWorkflow) {
      this.addPromotedJob(this.promotedWorkflow);
    }
  }

  private addReleaseJob(rpms: boolean, images: string[], native?: GraalVmNativeImage): void {
    const workflow = this.releaseWorkflow;
    workflow.on({
      workflowDispatch: {
        inputs: {
          version: {
            description: 'Release this version instead of computing it from the commits',
            required: false,
            type: 'string',
          },
          prerelease: {
            description: 'Release as a pre-release (a candidate); promote it later by marking it a full release',
            required: false,
            type: 'boolean',
            default: this.prereleaseByDefault as unknown as string, // typed string; a boolean input needs a YAML boolean
          },
          dry_run: {
            description: 'Build and sign only: attach nothing, tag nothing',
            required: false,
            type: 'boolean',
            default: false as unknown as string,
          },
        },
      },
    });
    workflow.addJob('release', {
      name: 'release',
      runsOn: ['ubuntu-latest'],
      if: "github.ref == 'refs/heads/main'",
      environment: this.environment,
      concurrency: { 'group': 'release', 'cancel-in-progress': false },
      permissions: {
        contents: github.workflows.JobPermission.WRITE,
        ...(native ? NATIVE_SIGN_PERMISSIONS : {}),
        ...(images.length > 0 ? IMAGE_PUSH_PERMISSIONS : {}),
      },
      steps: [
        { name: 'Checkout', uses: 'actions/checkout@v7', with: { 'fetch-depth': 0 } },
        ...setupSteps(this.gitHubProject),
        ...(images.length > 0 ? [toolVersionsStep()] : []),
        {
          name: 'Compute release version',
          id: 'version',
          env: { VERSION_OVERRIDE: '${{ inputs.version }}' },
          run: 'npx projen release:version',
        },
        {
          // Isolation: a version is never reused and a tag never re-pointed.
          name: 'Refuse a version that was already released',
          if: RELEASING,
          env: { VERSION, GH_TOKEN: '${{ github.token }}' },
          run: [
            'case "$VERSION" in',
            '  *-SNAPSHOT) echo "::error::$VERSION is a snapshot, not a release version."; exit 1 ;;',
            'esac',
            'if git ls-remote --exit-code --tags origin "refs/tags/v$VERSION" > /dev/null; then',
            '  echo "::error::v$VERSION is already tagged. A version is never reused: release the next one."; exit 1',
            'fi',
            'if draft=$(gh release view "v$VERSION" --json isDraft --jq .isDraft 2> /dev/null); then',
            '  if [ "$draft" != true ]; then',
            '    echo "::error::A GitHub Release v$VERSION exists. A version is never reused: release the next one."; exit 1',
            '  fi',
            '  # A draft is what a failed run leaves: never published, never tagged.',
            '  echo "Deleting the unpublished draft v$VERSION left by an earlier run"',
            '  gh release delete "v$VERSION" --yes',
            'fi',
          ].join('\n'),
        },
        ...(images.length > 0
          ? [
            registryLoginStep(RELEASING, false),
            {
              name: 'Refuse a version whose image tag exists',
              if: RELEASING,
              env: { VERSION, IMAGE_OWNER: '${{ github.repository_owner }}' },
              run: 'npx projen image:check-tags --tag "$VERSION"',
            },
          ]
          : []),
        {
          name: 'Build',
          if: RELEASING,
          env: { VERSION },
          run: 'npx projen release:build',
        },
        ...(native ? [{ name: 'Smoke test the native executable', if: RELEASING, run: 'npx projen native:smoke' }] : []),
        ...(rpms ? this.rpmSteps() : []),
        ...(native ? nativeSteps(native) : []),
        ...(images.length > 0
          ? [
            installTrivyStep(RELEASING),
            ...imageBuildSteps(images, RELEASING, VERSION, true),
            // The native executable's steps have installed it already.
            ...(native ? [] : [installCosignStep(PUBLISHING)]),
            registryLoginStep(`${RELEASING} && !inputs.dry_run`, true),
            // Before the Release: a failed push leaves no Release and no RPM.
            ...imagePublishSteps(images, `${RELEASING} && !inputs.dry_run`, ['$VERSION'], { VERSION }),
          ]
          : []),
        this.createReleaseStep(rpms, images, native),
        ...this.dispatchSteps(`${RELEASING} && !inputs.dry_run`, {
          tag: `v${VERSION}`,
          prerelease: '${{ inputs.prerelease }}',
          action: 'published',
        }),
      ],
    });
  }

  private rpmSteps(): github.workflows.JobStep[] {
    return [
      {
        name: 'Build the RPMs',
        if: RELEASING,
        env: { RPM_VERSION: VERSION },
        run: 'npx projen rpm:build',
      },
      {
        name: 'Sign the RPMs',
        if: RELEASING,
        env: {
          RPM_GPG_PRIVATE_KEY: '${{ secrets.RPM_GPG_PRIVATE_KEY }}',
          RPM_GPG_PASSPHRASE: '${{ secrets.RPM_GPG_PASSPHRASE }}',
        },
        run: 'npx projen rpm:sign',
      },
      {
        name: 'Keep the signed RPMs (dry run)',
        if: `${RELEASING} && inputs.dry_run`,
        uses: 'actions/upload-artifact@v7',
        with: {
          'name': 'rpm-dry-run',
          'path': OUTPUT_DIR,
          'retention-days': 7,
          'if-no-files-found': 'error',
        },
      },
    ];
  }

  /**
   * GitHub creates the tag when it publishes the Release, after the assets
   * are uploaded: a failed upload leaves an untagged draft. With images, the
   * notes start with each image's digest.
   */
  private createReleaseStep(rpms: boolean, images: string[], native?: GraalVmNativeImage): github.workflows.JobStep {
    const env: Record<string, string> = { VERSION, PRERELEASE: '${{ inputs.prerelease }}', GH_TOKEN: '${{ github.token }}' };
    const run = ['flag=""', 'if [ "$PRERELEASE" = true ]; then flag=--prerelease; fi'];
    let notes = '';
    if (images.length > 0) {
      run.push('notes="$RUNNER_TEMP/image-notes.md"', 'printf \'## Images\\n\\n\' > "$notes"');
      // The backticks are Markdown, not command substitution.
      run.push('# shellcheck disable=SC2016');
      images.forEach((_name, i) => {
        env[`IMAGE_${i}`] = `\${{ steps.image-${i}.outputs.image }}`;
        env[`DIGEST_${i}`] = `\${{ steps.image-${i}.outputs.digest }}`;
        run.push(`printf -- '- \`%s:%s\` (\`%s\`)\\n' "$IMAGE_${i}" "$VERSION" "$DIGEST_${i}" >> "$notes"`);
      });
      notes = ' --notes-file "$notes"';
    }
    const files = [
      ...(rpms ? [`${OUTPUT_DIR}/*/*/*.rpm`] : []),
      ...(native?.executables.flatMap((file) => [file, `${file}${BUNDLE_SUFFIX}`]) ?? []),
      // With an executable, its file has the RPMs' lines too.
      ...(rpms || native ? [`${native ? NATIVE_OUTPUT_DIR : OUTPUT_DIR}/${CHECKSUMS_FILE}`] : []),
    ];
    const assets = files.length > 0 ? ` \\\n  ${files.join(' ')}` : '';
    run.push(`gh release create "v$VERSION" --target "$GITHUB_SHA" --title "v$VERSION"${notes} --generate-notes $flag${assets}`);
    return {
      name: 'Create the tag and the GitHub Release',
      if: `${RELEASING} && !inputs.dry_run`,
      env,
      run: run.join('\n'),
    };
  }

  private addRejectJob(): void {
    const workflow = this.rejectWorkflow;
    workflow.on({
      workflowDispatch: {
        inputs: {
          version: { description: 'The pre-release to reject (1.2.3, no v)', required: true, type: 'string' },
          reason: { description: 'Why it is rejected; appended to the Release notes', required: true, type: 'string' },
        },
      },
    });
    workflow.addJob('reject', {
      name: 'reject',
      runsOn: ['ubuntu-latest'],
      if: "github.ref == 'refs/heads/main'",
      environment: this.environment,
      permissions: { contents: github.workflows.JobPermission.WRITE },
      steps: [
        {
          name: 'Mark the Release rejected',
          env: {
            VERSION: '${{ inputs.version }}',
            REASON: '${{ inputs.reason }}',
            ACTOR: '${{ github.actor }}',
            GH_TOKEN: '${{ github.token }}',
            GH_REPO: '${{ github.repository }}',
          },
          run: [
            'set -euo pipefail',
            'if ! printf \'%s\' "$VERSION" | grep -Eq \'^[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.]+)?$\'; then',
            '  echo "::error::\\"$VERSION\\" is not a version like 1.2.3."; exit 1',
            'fi',
            'if ! info=$(gh release view "v$VERSION" --json isPrerelease,isDraft,name 2> /dev/null); then',
            '  echo "::error::There is no GitHub Release v$VERSION."; exit 1',
            'fi',
            'if [ "$(jq -r .isDraft <<< "$info")" = true ] || [ "$(jq -r .isPrerelease <<< "$info")" != true ]; then',
            '  echo "::error::v$VERSION is not a pre-release. A full release cannot be rejected: release the next version instead."; exit 1',
            'fi',
            `case "$(jq -r .name <<< "$info")" in '${REJECTED_PREFIX}'*) echo "::error::v$VERSION is already rejected."; exit 1 ;; esac`,
            'notes="$RUNNER_TEMP/notes.md"',
            'gh release view "v$VERSION" --json body --jq .body > "$notes"',
            'printf \'\\n\\nRejected: %s, by %s: %s\\n\' "$(date -u +%Y-%m-%d)" "$ACTOR" "$REASON" >> "$notes"',
            `gh release edit "v$VERSION" --title "${REJECTED_PREFIX}$VERSION" --notes-file "$notes"`,
            'echo "v$VERSION is marked rejected. Its tag and assets stay as the record; ship the fix as the next version."',
          ].join('\n'),
        },
        ...this.dispatchSteps(undefined, {
          tag: 'v${{ inputs.version }}',
          prerelease: 'true',
          action: 'rejected',
        }),
      ],
    });
  }

  private addPromotedJob(workflow: github.GithubWorkflow): void {
    workflow.on({ release: { types: ['released', 'deleted'] } });
    workflow.addJob('dispatch', {
      name: 'dispatch',
      runsOn: ['ubuntu-latest'],
      if: "startsWith(github.event.release.tag_name, 'v')",
      permissions: {},
      steps: this.dispatchSteps(undefined, {
        tag: '${{ github.event.release.tag_name }}',
        prerelease: '${{ github.event.release.prerelease }}',
        action: '${{ github.event.action }}',
      }),
    });
  }

  /**
   * The dispatch to the index repo (D3), or a notice when there is none. It
   * never fails the job: the Release is already published.
   */
  private dispatchSteps(
    condition: string | undefined,
    payload: { tag: string; prerelease: string; action: string },
  ): github.workflows.JobStep[] {
    const when = (extra?: string) => {
      const parts = [condition, extra].filter((p): p is string => p !== undefined);
      return parts.length === 0 ? {} : { if: parts.join(' && ') };
    };
    if (!this.indexRepo) {
      return [{
        name: 'No index repo',
        ...when(),
        run: 'echo "::notice::No indexRepo is set, so no index was told about this release."',
      }];
    }
    const [owner, repo] = this.indexRepo.split('/');
    return [
      {
        name: 'Token for the index dispatch',
        id: 'dispatch-token',
        ...when(),
        continueOnError: true,
        uses: 'actions/create-github-app-token@v2',
        with: {
          'app-id': '${{ secrets.RELEASE_DISPATCH_APP_ID }}',
          'private-key': '${{ secrets.RELEASE_DISPATCH_APP_PRIVATE_KEY }}',
          'owner': owner,
          'repositories': repo,
        },
      },
      {
        name: 'Tell the index repo',
        id: 'dispatch',
        ...when("steps.dispatch-token.outcome == 'success'"),
        continueOnError: true,
        env: {
          GH_TOKEN: '${{ steps.dispatch-token.outputs.token }}',
          TAG: payload.tag,
          PRERELEASE: payload.prerelease,
          ACTION: payload.action,
        },
        run: [
          'jq -n --arg event "' + this.eventType + '" --arg repo "$GITHUB_REPOSITORY" --arg tag "$TAG" \\',
          '  --argjson prerelease "$PRERELEASE" --arg action "$ACTION" \\',
          '  \'{event_type: $event, client_payload: {repo: $repo, tag: $tag, prerelease: $prerelease, action: $action}}\' \\',
          `  | gh api --method POST repos/${this.indexRepo}/dispatches --input -`,
        ].join('\n'),
      },
      {
        name: 'Warn about a missed dispatch',
        ...when("(steps.dispatch-token.outcome == 'failure' || steps.dispatch.outcome == 'failure')"),
        run: `echo "::warning::${this.indexRepo} was not told about this release. Run its index rebuild by hand (workflow_dispatch)."`,
      },
    ];
  }
}

/** Checksums, then the keyless signature and the provenance of each executable. */
function nativeSteps(native: GraalVmNativeImage): github.workflows.JobStep[] {
  return [
    { name: 'Write the checksums', if: RELEASING, run: 'npx projen native:checksums' },
    {
      name: 'Keep the native executable (dry run)',
      if: `${RELEASING} && inputs.dry_run`,
      uses: 'actions/upload-artifact@v7',
      with: {
        'name': 'native-dry-run',
        'path': NATIVE_OUTPUT_DIR,
        'retention-days': 7,
        'if-no-files-found': 'error',
      },
    },
    installCosignStep(PUBLISHING),
    {
      name: 'Sign the native executable (cosign keyless)',
      if: PUBLISHING,
      run: native.executables.map((file) => `cosign sign-blob --yes --bundle ${file}${BUNDLE_SUFFIX} ${file}`).join('\n'),
    },
    {
      name: 'Attest the native executable (build provenance)',
      if: PUBLISHING,
      uses: 'actions/attest-build-provenance@v4',
      with: { 'subject-path': native.executables.join('\n') },
    },
  ];
}
