import { posix } from 'node:path';
import { Component, github } from 'projen';
import { ImagePublishing } from './image-publishing';
import { GhcrImagePublishOptions } from './options';

const IMAGE_NAME = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const PLATFORMS = ['linux/amd64', 'linux/arm64'];
const BUILD_ARG = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * One container image, built with Buildah, smoke-tested with rootless
 * Podman, scanned with Trivy, and published to `ghcr.io/<owner>/<imageName>`
 * with `GITHUB_TOKEN`: no registry secret.
 *
 * The first `GhcrImagePublish` of a project adds, once for all of them, the
 * tasks `image` (build what the images package, then build and smoke-test
 * them), `image:build`, `image:smoke`, `image:scan`, and the PR workflow
 * `image.yml` (build, smoke test and scan report; nothing is pushed).
 *
 * The push is part of a release: `DeployableRelease` (next to RPMs) or
 * `ContainerImageProject`. It pushes the digest first, checks that an
 * anonymous pull works (a new GHCR package is private until its owner makes
 * it public), and only then adds the version tag, which is never overwritten.
 * There is no `latest`. The digest is signed with cosign keyless and gets a
 * build provenance attestation.
 */
export class GhcrImagePublish extends Component {
  /** The image name. */
  public readonly imageName: string;

  constructor(project: github.GitHubProject, options: GhcrImagePublishOptions) {
    super(project, `GhcrImagePublish#${options.imageName}`);
    const where = `GhcrImagePublish "${options.imageName}"`;
    if (!IMAGE_NAME.test(options.imageName) || options.imageName.length > 128) {
      throw new Error(`${where}: the image name must be lowercase letters and digits, separated by single ._- characters.`);
    }
    const platforms = options.platforms ?? ['linux/amd64'];
    if (platforms.length !== 1) {
      throw new Error(`${where}: one platform for now (multi-arch images need a build per native runner).`);
    }
    if (!PLATFORMS.includes(platforms[0])) {
      throw new Error(`${where}: unknown platform "${platforms[0]}" (supported: ${PLATFORMS.join(', ')}).`);
    }
    const buildArgs = options.buildArgs ?? {};
    for (const name of Object.keys(buildArgs)) {
      if (!BUILD_ARG.test(name) || name === 'VERSION') {
        throw new Error(`${where}: build argument "${name}" is not allowed (VERSION is always set).`);
      }
    }
    this.imageName = options.imageName;
    ImagePublishing.of(project).add({
      imageName: options.imageName,
      containerfile: repoPath(options.containerfile ?? 'Containerfile', where),
      context: repoPath(options.context ?? '.', where),
      platform: platforms[0],
      smokeTest: options.smokeTest ?? [],
      buildArgs,
    });
  }
}

function repoPath(path: string, where: string): string {
  const unix = path.replace(/\\/g, '/');
  const normalized = posix.normalize(unix);
  if (unix.startsWith('/') || /^[A-Za-z]:/.test(unix) || normalized.split('/').includes('..')) {
    throw new Error(`${where}: "${path}" must be a path inside the repo.`);
  }
  return normalized;
}
