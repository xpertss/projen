import { Component, JsonFile, Task, github } from 'projen';
import { IMAGE_MANIFEST_PATH, IMAGE_OUTPUT_DIR, ImageManifestEntry, REGISTRY } from './image-tool';
import {
  COSIGN_LINUX_AMD64_SHA256,
  COSIGN_VERSION,
  TRIVY_LINUX_64BIT_SHA256,
  TRIVY_VERSION,
} from '../common/constants';
import { noteWorkflowPurpose } from '../common/workflow-purpose';
import { JavaMavenProject } from '../java/java-maven-base';
import { setupSteps } from '../packaging/rpm-packaging';

const IMAGE_TOOL = 'node_modules/@xpertss/projen-types/lib/containers/image-tool.js';

/**
 * What every `GhcrImagePublish` of a project shares: the manifest the image
 * script reads, the tasks and the PR workflow (`image.yml`). Not part of the
 * public API (this file is not exported).
 */
export class ImagePublishing extends Component {
  /** The project's image publishing, created with its first `GhcrImagePublish`. */
  public static of(project: github.GitHubProject): ImagePublishing {
    const found = project.components.find((c) => c instanceof ImagePublishing);
    return (found as ImagePublishing | undefined) ?? new ImagePublishing(project);
  }

  /** The project's image publishing, if it has any images. */
  public static find(project: github.GitHubProject): ImagePublishing | undefined {
    return project.components.find((c) => c instanceof ImagePublishing) as ImagePublishing | undefined;
  }

  /** Builds what the images package (`mvn package` on a Maven project). */
  public readonly prepareTask: Task;

  private readonly images: ImageManifestEntry[] = [];
  private readonly workflow: github.GithubWorkflow;

  private constructor(project: github.GitHubProject) {
    super(project, 'ImagePublishing');
    const gh = project.github;
    if (!gh) {
      throw new Error('GhcrImagePublish requires GitHub integration');
    }
    project.addGitIgnore(`/${IMAGE_OUTPUT_DIR}/`);
    new JsonFile(project, IMAGE_MANIFEST_PATH, { obj: () => ({ images: this.images }) });

    this.prepareTask = project.addTask('image:prepare', { description: 'Build what the images package' });
    if (project instanceof JavaMavenProject) {
      this.prepareTask.exec('mvn -B package -DskipTests');
    }
    const task = (name: string, description: string, command: string) =>
      project.addTask(name, { description }).exec(`node ${IMAGE_TOOL} ${command}`, { receiveArgs: true });
    task('image:build', 'Build the images (Buildah, else Podman, else Docker); --image <n> for one, --pull to refresh the base', 'build');
    task('image:smoke', 'Run each image\'s smoke test in a container; --image <n> for one', 'smoke');
    task('image:scan', 'Scan the built images with Trivy; --gate fails on a fixable critical', 'scan');
    task('image:check-tags', 'Fail if a --tag already exists in the registry (IMAGE_OWNER)', 'check-tags');
    task('image:publish', 'Push one --image to GHCR, check an anonymous pull, then add each --tag', 'publish');
    const image = project.addTask('image', { description: 'Build what the images package, then the images, then smoke-test them' });
    image.spawn(this.prepareTask);
    image.spawn(project.tasks.tryFind('image:build')!);
    image.spawn(project.tasks.tryFind('image:smoke')!);

    this.workflow = new github.GithubWorkflow(gh, 'image');
    noteWorkflowPurpose(this.workflow.file, 'Build, smoke-test and scan the container images on pull requests (no push).');
    this.workflow.on({ pullRequest: {}, workflowDispatch: {} });
  }

  /** Registers an image; names are unique. */
  public add(image: ImageManifestEntry): void {
    if (this.images.some((i) => i.imageName === image.imageName)) {
      throw new Error(`Duplicate GhcrImagePublish "${image.imageName}".`);
    }
    this.images.push(image);
  }

  /** The image names, in the order added. */
  public names(): string[] {
    return this.images.map((i) => i.imageName);
  }

  public preSynthesize(): void {
    super.preSynthesize();
    this.workflow.addJob('image', {
      name: 'image (${{ matrix.image }})',
      runsOn: ['ubuntu-latest'],
      // security-events: the scan report goes to code scanning.
      permissions: { contents: github.workflows.JobPermission.READ, securityEvents: github.workflows.JobPermission.WRITE },
      strategy: { failFast: false, matrix: { domain: { image: this.names() } } },
      steps: [
        { name: 'Checkout', uses: 'actions/checkout@v7' },
        ...setupSteps(this.project),
        toolVersionsStep(),
        installTrivyStep(),
        { name: 'Build what the images package', run: 'npx projen image:prepare' },
        { name: 'Build', run: 'npx projen image:build --image ${{ matrix.image }}' },
        { name: 'Smoke test (rootless Podman)', run: 'npx projen image:smoke --image ${{ matrix.image }}' },
        // Reports only: a PR never fails on a finding (D3).
        { name: 'Scan', run: 'npx projen image:scan --image ${{ matrix.image }}' },
        {
          name: 'Upload the scan to code scanning',
          if: "always() && hashFiles(format('dist/images/{0}-trivy.sarif', matrix.image)) != ''",
          // A pull request from a fork cannot write code-scanning results.
          continueOnError: true,
          uses: 'github/codeql-action/upload-sarif@v4',
          with: {
            sarif_file: `${IMAGE_OUTPUT_DIR}/\${{ matrix.image }}-trivy.sarif`,
            category: 'trivy-${{ matrix.image }}',
          },
        },
      ],
    });
  }
}

/** Prints the versions of the runner's container tools. */
export function toolVersionsStep(): github.workflows.JobStep {
  return { name: 'Container tools', run: 'buildah --version && podman --version && skopeo --version' };
}

/** Installs the pinned Trivy, checked against its pinned sha256. */
export function installTrivyStep(condition?: string): github.workflows.JobStep {
  const archive = `trivy_${TRIVY_VERSION}_Linux-64bit.tar.gz`;
  return {
    name: `Install Trivy ${TRIVY_VERSION}`,
    ...(condition ? { if: condition } : {}),
    run: [
      'mkdir -p "$RUNNER_TEMP/bin"',
      `curl -fsSL -o "$RUNNER_TEMP/${archive}" https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}/${archive}`,
      `echo "${TRIVY_LINUX_64BIT_SHA256}  $RUNNER_TEMP/${archive}" | sha256sum -c -`,
      `tar -xzf "$RUNNER_TEMP/${archive}" -C "$RUNNER_TEMP/bin" trivy`,
      'echo "$RUNNER_TEMP/bin" >> "$GITHUB_PATH"',
    ].join('\n'),
  };
}

/** Installs the pinned cosign, checked against its pinned sha256. */
export function installCosignStep(condition?: string): github.workflows.JobStep {
  return {
    name: `Install cosign ${COSIGN_VERSION}`,
    ...(condition ? { if: condition } : {}),
    run: [
      'mkdir -p "$RUNNER_TEMP/bin"',
      `curl -fsSL -o "$RUNNER_TEMP/bin/cosign" https://github.com/sigstore/cosign/releases/download/v${COSIGN_VERSION}/cosign-linux-amd64`,
      `echo "${COSIGN_LINUX_AMD64_SHA256}  $RUNNER_TEMP/bin/cosign" | sha256sum -c -`,
      'chmod +x "$RUNNER_TEMP/bin/cosign"',
      'echo "$RUNNER_TEMP/bin" >> "$GITHUB_PATH"',
    ].join('\n'),
  };
}

/** Logs skopeo (and, with `cosign`, cosign) in to GHCR with `GITHUB_TOKEN`. */
export function registryLoginStep(condition: string | undefined, cosign: boolean): github.workflows.JobStep {
  return {
    name: cosign ? 'Log in to GHCR (skopeo, cosign)' : 'Log in to GHCR',
    ...(condition ? { if: condition } : {}),
    env: { GH_TOKEN: '${{ github.token }}' },
    run: [
      `printf '%s' "$GH_TOKEN" | skopeo login ${REGISTRY} -u "$GITHUB_ACTOR" --password-stdin`,
      ...(cosign ? [`printf '%s' "$GH_TOKEN" | cosign login ${REGISTRY} -u "$GITHUB_ACTOR" --password-stdin`] : []),
    ].join('\n'),
  };
}

/** Build, smoke-test and gate-scan every image, with `version` as `VERSION`. */
export function imageBuildSteps(names: string[], condition: string | undefined, version: string, pull: boolean): github.workflows.JobStep[] {
  const when = condition ? { if: condition } : {};
  return names.flatMap((name) => [
    {
      name: `Build image ${name}`,
      ...when,
      env: { VERSION: version },
      run: `npx projen image:build --image ${name}${pull ? ' --pull' : ''}`,
    },
    { name: `Smoke test image ${name}`, ...when, run: `npx projen image:smoke --image ${name}` },
    { name: `Scan image ${name} (fails on a fixable critical)`, ...when, run: `npx projen image:scan --image ${name} --gate` },
  ]);
}

/**
 * Push, tag, sign and attest every image (D2, D4). Image `i`'s step id is
 * `image-<i>`, with the outputs `digest` and `image`.
 */
export function imagePublishSteps(
  names: string[],
  condition: string | undefined,
  tags: string[],
  env: Record<string, string> = {},
): github.workflows.JobStep[] {
  const when = condition ? { if: condition } : {};
  const tagArgs = tags.map((t) => `--tag "${t}"`).join(' ');
  return names.flatMap((name, i): github.workflows.JobStep[] => {
    const id = `image-${i}`;
    return [
      {
        name: `Push image ${name} (digest first, then the tags)`,
        id,
        ...when,
        env: { ...env, IMAGE_OWNER: '${{ github.repository_owner }}' },
        run: `npx projen image:publish --image ${name} ${tagArgs}`,
      },
      {
        name: `Sign image ${name} (cosign keyless)`,
        ...when,
        env: { IMAGE: `\${{ steps.${id}.outputs.image }}`, DIGEST: `\${{ steps.${id}.outputs.digest }}` },
        run: 'cosign sign --yes "$IMAGE@$DIGEST"',
      },
      {
        name: `Attest image ${name} (build provenance)`,
        ...when,
        uses: 'actions/attest-build-provenance@v4',
        with: {
          'subject-name': `\${{ steps.${id}.outputs.image }}`,
          'subject-digest': `\${{ steps.${id}.outputs.digest }}`,
          'push-to-registry': true,
        },
      },
    ];
  });
}

/** What a job that pushes images needs, beyond `contents`. */
export const IMAGE_PUSH_PERMISSIONS: github.workflows.JobPermissions = {
  packages: github.workflows.JobPermission.WRITE,
  idToken: github.workflows.JobPermission.WRITE,
  attestations: github.workflows.JobPermission.WRITE,
};
