import { Component, github } from 'projen';
import { noteWorkflowPurpose } from '../../common/workflow-purpose';
import type { JavaMavenProject } from '../java-maven-base';

export interface MavenCentralPublishOptions {
  /**
   * The version published first, when the repository has no `vX.Y.Z` tag yet.
   * @default "0.1.0"
   */
  readonly version?: string;

  /**
   * When the computed release version's major is below this, the release is
   * `<minMajorVersion>.0.0`.
   * @default - unset
   */
  readonly minMajorVersion?: number;
}

/**
 * Steps a type adds to the publish job after the Central upload and before the
 * tag (e.g. the TypeScript client's npm publish). See
 * `MavenCentralPublish.addPostUploadSteps`.
 */
export interface PostUploadStepsOptions {
  /**
   * Run after the release is public on Central (or, with the `skip_central`
   * input, after the guard confirmed it is), before the tag. Each step's own
   * `if:` is combined with that condition.
   */
  readonly steps: github.workflows.JobStep[];

  /**
   * Run in a dry run instead, after the signed build: they should build what
   * `steps` would publish and publish nothing.
   * @default - none
   */
  readonly dryRunSteps?: github.workflows.JobStep[];

  /**
   * Give the job `id-token: write`, for a registry that authenticates with
   * the workflow's OIDC token (npm trusted publishing).
   * @default false
   */
  readonly idToken?: boolean;
}

const RELEASING = "steps.version.outputs.release == 'true'";
const VERSION = '${{ steps.version.outputs.version }}';
const RELEASE_VERSION_SCRIPT = 'node_modules/@xpertss/projen-types/lib/java/release-version.js';

/**
 * On-demand publish workflow to Maven Central. The version is computed
 * from the commits since the last `vX.Y.Z` tag and never committed; the run
 * signs with the GPG key and uploads with the Central token, both read from
 * GitHub secrets; after a successful upload it tags the commit and creates a
 * GitHub Release. Needs the pom's `release` profile (see `JavaLibraryProject`).
 */
export class MavenCentralPublish extends Component {
  /** The `publish-maven-central` workflow. Its trigger and job are added at synth time. */
  public readonly workflow: github.GithubWorkflow;

  private readonly mavenProject: JavaMavenProject;
  private readonly postUpload: PostUploadStepsOptions[] = [];
  private releaseNotesCommand?: string;

  constructor(project: JavaMavenProject, options: MavenCentralPublishOptions = {}) {
    super(project, 'MavenCentralPublish');

    const gh = project.github;
    if (!gh) {
      throw new Error('MavenCentralPublish requires GitHub integration');
    }

    const minMajor = options.minMajorVersion === undefined ? '' : ` --min-major ${options.minMajorVersion}`;
    project.addTask('release:version', {
      description: 'Compute the next release version from the commits since the last tag',
      exec: `node ${RELEASE_VERSION_SCRIPT} --baseline ${options.version ?? '0.1.0'}${minMajor}`,
    });
    // The version reaches Maven through MAVEN_ARGS (Maven 3.9+), so the task
    // is the same command a developer would run by hand.
    project.addTask('publish:maven-central', {
      description: 'Sign and upload to Maven Central (needs the release profile secrets)',
      exec: 'mvn -B deploy -P release',
    });
    project.addTask('publish:maven-central:dry-run', {
      description: 'Build and sign with the release profile; uploads nothing',
      exec: 'mvn -B verify -P release',
    });

    this.mavenProject = project;
    this.workflow = new github.GithubWorkflow(gh, 'publish-maven-central');
    noteWorkflowPurpose(
      this.workflow.file,
      'Publish the library to Maven Central on demand: sign, upload, then tag and create the GitHub Release.',
    );
  }

  /**
   * Adds steps that publish elsewhere once the Central release is public.
   * It also adds the `skip_central` input: when that second
   * registry fails after Central succeeded, re-run with the same `version`
   * and `skip_central: true` to publish the rest and tag. Central cannot be
   * rolled back, so the run refuses `skip_central` unless that version is
   * already on Central.
   */
  public addPostUploadSteps(options: PostUploadStepsOptions): void {
    this.postUpload.push(options);
  }

  /**
   * Writes the GitHub Release body with this command instead of GitHub's
   * generated notes. It runs before the tag exists, with `VERSION` and
   * `NOTES_FILE` (where to write the Markdown) in its environment.
   */
  public useReleaseNotes(command: string): void {
    this.releaseNotesCommand = command;
  }

  public preSynthesize(): void {
    super.preSynthesize();
    const project = this.mavenProject;
    // Without an extension, every input, condition and step below is the
    // one a plain library has always had: existing libraries' workflows do not change.
    const extended = this.postUpload.length > 0;

    // The build's Node and JDK steps, with the settings.xml server and the key
    // import added to the JDK step.
    const isJava = (s: github.workflows.JobStep) => s.uses?.startsWith('actions/setup-java');
    const setupJava = project.ciSetupSteps.find(isJava)!;
    const javaWithServer: github.workflows.JobStep = {
      ...setupJava,
      with: {
        ...setupJava.with,
        'server-id': 'central',
        'server-username': 'MAVEN_CENTRAL_USERNAME',
        'server-password': 'MAVEN_CENTRAL_PASSWORD',
        'gpg-private-key': '${{ secrets.MAVEN_GPG_PRIVATE_KEY }}',
        // The NAME of the env var that holds the passphrase (setup-java v6 deprecated `gpg-passphrase`).
        'gpg-passphrase-env-var': 'MAVEN_GPG_PASSPHRASE',
      },
    };

    const inputs: Record<string, github.workflows.WorkflowDispatchInput> = {
      version: {
        description: 'Release this version instead of computing it from the commits',
        required: false,
        type: 'string',
      },
      dry_run: {
        description: 'Build and sign only: upload nothing, tag nothing',
        required: false,
        type: 'boolean',
        default: false as unknown as string, // typed string; a boolean input needs a YAML boolean
      },
      auto_publish: {
        description: 'Release the validated bundle automatically; off leaves it in the Central Portal to publish or drop',
        required: false,
        type: 'boolean',
        default: true as unknown as string,
      },
    };
    if (extended) {
      inputs.skip_central = {
        description: 'The version is already on Central (give it in `version`): publish the rest and tag only',
        required: false,
        type: 'boolean',
        default: false as unknown as string,
      };
    }
    this.workflow.on({ workflowDispatch: { inputs } });

    // With an extension, Central is skipped on `skip_central`, and the second
    // registry and the tag wait until the release is public on Central.
    const publishCentral = extended
      ? `${RELEASING} && !inputs.dry_run && !inputs.skip_central`
      : `${RELEASING} && !inputs.dry_run`;
    const centralIsPublic = extended
      ? `${RELEASING} && !inputs.dry_run && (inputs.auto_publish || inputs.skip_central)`
      : `${RELEASING} && !inputs.dry_run && inputs.auto_publish`;
    const centralNotReleased = extended
      ? `${RELEASING} && !inputs.dry_run && !inputs.auto_publish && !inputs.skip_central`
      : `${RELEASING} && !inputs.dry_run && !inputs.auto_publish`;

    const tagRun = [
      'git config user.name "github-actions[bot]"',
      'git config user.email "41898282+github-actions[bot]@users.noreply.github.com"',
      'git tag -a "v$VERSION" -m "v$VERSION" "$GITHUB_SHA"',
      'git push origin "v$VERSION"',
    ];
    const tagEnv: Record<string, string> = { VERSION, GH_TOKEN: '${{ github.token }}' };
    if (this.releaseNotesCommand) {
      tagEnv.NOTES_FILE = '${{ runner.temp }}/release-notes.md';
      tagRun.unshift(this.releaseNotesCommand);
      tagRun.push('gh release create "v$VERSION" --verify-tag --title "v$VERSION" --notes-file "$NOTES_FILE"');
    } else {
      tagRun.push('gh release create "v$VERSION" --verify-tag --title "v$VERSION" --generate-notes');
    }

    const permissions: github.workflows.JobPermissions = this.postUpload.some((o) => o.idToken)
      ? { contents: github.workflows.JobPermission.WRITE, idToken: github.workflows.JobPermission.WRITE }
      : { contents: github.workflows.JobPermission.WRITE };

    this.workflow.addJob('publish', {
      name: 'publish',
      runsOn: ['ubuntu-latest'],
      if: "github.ref == 'refs/heads/main'",
      // Holds no secrets: it is where the owner adds reviewers and a branch rule.
      environment: 'maven-central',
      permissions,
      steps: [
        { name: 'Checkout', uses: 'actions/checkout@v7', with: { 'fetch-depth': 0 } },
        ...project.ciSetupSteps.map((s) => (isJava(s) ? javaWithServer : s)),
        {
          name: 'Compute release version',
          id: 'version',
          env: { VERSION_OVERRIDE: '${{ inputs.version }}' },
          run: 'npx projen release:version',
        },
        {
          name: 'Refuse a SNAPSHOT version',
          if: RELEASING,
          env: { VERSION },
          run: [
            'case "$VERSION" in',
            '  *-SNAPSHOT) echo "::error::$VERSION is a snapshot; Maven Central does not take snapshots."; exit 1 ;;',
            'esac',
          ].join('\n'),
        },
        ...(extended ? [this.skipCentralGuard()] : []),
        {
          name: 'Build and sign (dry run)',
          if: `${RELEASING} && inputs.dry_run`,
          env: {
            MAVEN_ARGS: `-Drevision=${VERSION} -Dchangelist=`,
            MAVEN_GPG_PASSPHRASE: '${{ secrets.MAVEN_GPG_PASSPHRASE }}',
          },
          run: 'npx projen publish:maven-central:dry-run',
        },
        ...this.postUpload.flatMap((o) => (o.dryRunSteps ?? []).map((step) => guarded(step, `${RELEASING} && inputs.dry_run`))),
        {
          name: 'Publish to Maven Central',
          id: 'publish',
          if: publishCentral,
          env: {
            MAVEN_ARGS: `-Drevision=${VERSION} -Dchangelist= -DautoPublish=\${{ inputs.auto_publish }} -DwaitUntil=\${{ inputs.auto_publish && 'published' || 'validated' }}`,
            MAVEN_GPG_PASSPHRASE: '${{ secrets.MAVEN_GPG_PASSPHRASE }}',
            MAVEN_CENTRAL_USERNAME: '${{ secrets.MAVEN_CENTRAL_USERNAME }}',
            MAVEN_CENTRAL_PASSWORD: '${{ secrets.MAVEN_CENTRAL_PASSWORD }}',
          },
          run: 'npx projen publish:maven-central',
        },
        ...this.postUpload.flatMap((o) => o.steps.map((step) => guarded(step, centralIsPublic))),
        // Only after the upload succeeded: a released version is permanent, and
        // a tag made first would make the next run skip it if the upload failed.
        {
          name: 'Tag and create the GitHub Release',
          if: centralIsPublic,
          env: tagEnv,
          run: tagRun.join('\n'),
        },
        extended
          ? {
            name: 'Print how to finish',
            if: centralNotReleased,
            env: { VERSION },
            run: [
              'echo "The bundle is validated, not released. Publish or drop it in the Central Portal."',
              'echo "After publishing, re-run this workflow with version=$VERSION and skip_central=true:"',
              'echo "it publishes the rest and tags the commit."',
            ].join('\n'),
          }
          : {
            name: 'Print the tag command',
            if: centralNotReleased,
            env: { VERSION },
            run: [
              'echo "The bundle is validated, not released. Publish or drop it in the Central Portal."',
              'echo "After publishing, tag it:"',
              'echo "  git tag -a v$VERSION -m v$VERSION $GITHUB_SHA && git push origin v$VERSION"',
            ].join('\n'),
          },
        ...(extended
          ? [{
            // Central succeeded and a later registry failed: no tag was made,
            // and Central cannot be rolled back.
            name: 'Explain the partial release',
            if: "failure() && steps.publish.outcome == 'success'",
            env: { VERSION },
            run: [
              'echo "::error::$VERSION is on Maven Central, but a later publish step failed, so nothing was tagged."',
              'echo "Fix the cause, then re-run this workflow with version=$VERSION and skip_central=true."',
            ].join('\n'),
          }]
          : []),
      ],
    });
  }

  /**
   * `skip_central` is only for a version Central already has: the run then
   * publishes the rest from the same commit. The root pom is checked, because
   * every module of the reactor is released with it in one bundle.
   */
  private skipCentralGuard(): github.workflows.JobStep {
    const pom = this.mavenProject.pom;
    const path = `${pom.groupId!.replace(/\./g, '/')}/${pom.artifactId}`;
    return {
      name: 'Refuse skip_central for a version not on Central',
      if: `${RELEASING} && inputs.skip_central`,
      env: { VERSION, VERSION_INPUT: '${{ inputs.version }}' },
      run: [
        'if [ -z "$VERSION_INPUT" ]; then',
        '  echo "::error::skip_central needs the version that is already on Central in the version input."; exit 1',
        'fi',
        `url="https://repo1.maven.org/maven2/${path}/$VERSION/${pom.artifactId}-$VERSION.pom"`,
        'if ! curl -fsSI "$url" > /dev/null; then',
        '  echo "::error::$VERSION is not on Maven Central ($url), so skip_central would publish a version Central does not have."; exit 1',
        'fi',
      ].join('\n'),
    };
  }
}

/** The step, run only when `condition` holds (and its own `if:`, if any). */
function guarded(step: github.workflows.JobStep, condition: string): github.workflows.JobStep {
  return { ...step, if: step.if ? `${condition} && (${step.if})` : condition };
}
