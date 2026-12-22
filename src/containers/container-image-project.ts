import { SampleFile, github } from 'projen';
import { GhcrImagePublish } from './ghcr-image-publish';
import {
  IMAGE_PUSH_PERMISSIONS,
  ImagePublishing,
  imageBuildSteps,
  imagePublishSteps,
  installCosignStep,
  installTrivyStep,
  registryLoginStep,
  toolVersionsStep,
} from './image-publishing';
import { ContainerImageProjectOptions, GhcrImagePublishOptions } from './options';
import { NPM_CI_STEP, SETUP_NODE_STEP } from '../common/ci-steps';
import { OrgGitHubProject } from '../common/org-github-project';
import { noteWorkflowPurpose } from '../common/workflow-purpose';
import { DeployableRelease } from '../packaging/deployable-release';

const DEFAULT_SCHEDULE = '0 6 * * 1';
const SAMPLE_SMOKE_TEST = 'cat /etc/os-release';

/**
 * A repo whose product is container images, published to GHCR.
 *
 * - Each image is a `GhcrImagePublish`: `image.yml` builds, smoke-tests and
 *   scans it on pull requests.
 * - `release.yml` (manual, `main` only, the `release` environment) computes
 *   the version from the commits like every other release here, refuses a
 *   version that is tagged or whose image tag exists, builds, smoke-tests and
 *   scans each image (a fixable critical fails it), pushes, signs and attests
 *   it, and creates the `vX.Y.Z` tag and GitHub Release with each image's
 *   digest in the notes. It is a full release by default.
 * - `rebuild.yml` (weekly by default, or by hand) rebuilds the **latest
 *   release** with the base image's updates and pushes it as
 *   `<version>-<yyyymmdd>`. The `<version>` tag never moves. It pushes even
 *   when the scan finds a fixable critical (the rebuild has no more than the
 *   image already published); a separate `scan` job then fails, so the run
 *   goes red.
 *
 * No registry secret: `GITHUB_TOKEN` pushes, and cosign signs keyless with
 * the workflow's OIDC identity. A new GHCR package starts private, and the
 * first release fails before tagging until its owner makes it public.
 */
export class ContainerImageProject extends OrgGitHubProject {
  /** The images, in order. */
  public readonly images: GhcrImagePublish[];

  /** The release (`release.yml`, `reject-release.yml`). */
  public readonly release: DeployableRelease;

  /** `rebuild.yml`. */
  public readonly rebuildWorkflow: github.GithubWorkflow;

  constructor(options: ContainerImageProjectOptions) {
    super(options);
    const images: GhcrImagePublishOptions[] = options.images ?? [
      { imageName: options.name, smokeTest: [SAMPLE_SMOKE_TEST] },
    ];
    if (images.length === 0) {
      throw new Error('ContainerImageProject needs at least one image.');
    }
    this.images = images.map((image) => new GhcrImagePublish(this, image));

    for (const file of [...new Set(images.map((i) => i.containerfile ?? 'Containerfile'))]) {
      new SampleFile(this, file, { contents: sampleContainerfile() });
    }

    this.release = new DeployableRelease(this, {
      version: options.version,
      minMajorVersion: options.minMajorVersion,
      prerelease: false,
    });

    const gh = this.github!;
    this.rebuildWorkflow = new github.GithubWorkflow(gh, 'rebuild');
    noteWorkflowPurpose(
      this.rebuildWorkflow.file,
      'Rebuild the latest release with the base image updates and push it under a dated tag; the version tag never moves.',
    );
    this.rebuildWorkflow.on({
      schedule: [{ cron: options.rebuildSchedule ?? DEFAULT_SCHEDULE }],
      workflowDispatch: {},
    });
  }

  public preSynthesize(): void {
    super.preSynthesize();
    const names = ImagePublishing.find(this)!.names();
    const tagged = "steps.tag.outputs.version != ''";
    const env = { VERSION: '${{ steps.tag.outputs.version }}', DATE: '${{ steps.tag.outputs.date }}' };

    this.rebuildWorkflow.addJob('rebuild', {
      name: 'rebuild',
      runsOn: ['ubuntu-latest'],
      concurrency: { 'group': 'rebuild', 'cancel-in-progress': false },
      permissions: { contents: github.workflows.JobPermission.READ, ...IMAGE_PUSH_PERMISSIONS },
      outputs: Object.fromEntries([
        ['version', { stepId: 'tag', outputName: 'version' }],
        ...names.flatMap((_n, i) => [
          [`image-${i}`, { stepId: `image-${i}`, outputName: 'image' }],
          [`digest-${i}`, { stepId: `image-${i}`, outputName: 'digest' }],
        ]),
      ]),
      steps: [
        { name: 'Checkout', uses: 'actions/checkout@v7', with: { 'fetch-depth': 0 } },
        {
          // The release's own sources, not main: only the base image changes.
          name: 'Check out the latest release',
          id: 'tag',
          run: [
            "tag=$(git tag --list 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname | grep -E '^v[0-9]+\\.[0-9]+\\.[0-9]+$' | head -n 1)",
            'if [ -z "$tag" ]; then',
            '  echo "::notice::There is no release yet, so there is nothing to rebuild."',
            '  exit 0',
            'fi',
            'git checkout --quiet "$tag"',
            'echo "version=${tag#v}" >> "$GITHUB_OUTPUT"',
            'echo "date=$(date -u +%Y%m%d)" >> "$GITHUB_OUTPUT"',
            'echo "Rebuilding $tag"',
          ].join('\n'),
        },
        { ...SETUP_NODE_STEP, if: tagged },
        { ...NPM_CI_STEP, if: tagged },
        { ...toolVersionsStep(), if: tagged },
        installTrivyStep(tagged),
        installCosignStep(tagged),
        registryLoginStep(tagged, true),
        // --pull: the point of the rebuild is the base image's updates.
        ...imageBuildSteps(names, tagged, '${{ steps.tag.outputs.version }}', true)
          // The rebuild pushes even when the scan finds a fixable critical: the
          // separate scan job fails instead (D3).
          .filter((step) => !step.name!.startsWith('Scan image')),
        ...imagePublishSteps(names, tagged, ['$VERSION-$DATE'], env),
      ],
    });

    this.rebuildWorkflow.addJob('scan', {
      name: 'scan',
      needs: ['rebuild'],
      if: "needs.rebuild.outputs.version != ''",
      runsOn: ['ubuntu-latest'],
      permissions: { contents: github.workflows.JobPermission.READ },
      steps: [
        { name: 'Checkout', uses: 'actions/checkout@v7', with: { ref: 'v${{ needs.rebuild.outputs.version }}' } },
        SETUP_NODE_STEP,
        NPM_CI_STEP,
        installTrivyStep(),
        ...names.map((name, i) => ({
          name: `Scan the pushed image ${name} (fails on a fixable critical)`,
          if: 'always()',
          env: { REF: `\${{ needs.rebuild.outputs.image-${i} }}@\${{ needs.rebuild.outputs.digest-${i} }}` },
          run: `npx projen image:scan --image ${name} --gate --ref "$REF"`,
        })),
      ],
    });
  }
}

/** The sample `Containerfile`: written once, then the repo's own. */
function sampleContainerfile(): string {
  return [
    '# The image this repo publishes. projen writes this sample once; edit it freely.',
    '#',
    '# The base tag moves on purpose (the newest UBI 10 minimal): the scheduled',
    '# rebuild pulls it again, so the published image gets the base image\'s',
    '# security updates. The published image is pinned by its own version tag.',
    'FROM registry.access.redhat.com/ubi10/ubi-minimal:latest',
    '',
    'ARG VERSION=0.0.0',
    'LABEL org.opencontainers.image.version="${VERSION}"',
    '',
    'RUN microdnf -y update && microdnf clean all',
    '',
    'CMD ["/bin/bash"]',
    '',
  ].join('\n');
}
