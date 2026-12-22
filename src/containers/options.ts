import { OrgGitHubProjectOptions } from '../common/org-github-project';

/** Options for {@link GhcrImagePublish}. */
export interface GhcrImagePublishOptions {
  /**
   * The image name: lowercase letters, digits and `._-`. It is pushed as
   * `ghcr.io/<owner>/<imageName>`, where the owner is the repository's.
   */
  readonly imageName: string;

  /**
   * The Containerfile, relative to the repo root.
   * @default "Containerfile"
   */
  readonly containerfile?: string;

  /**
   * The build context, relative to the repo root.
   * @default "."
   */
  readonly context?: string;

  /**
   * The platforms to build for. One for now: `linux/amd64`, or `linux/arm64`
   * on an arm64 runner.
   * @default ["linux/amd64"]
   */
  readonly platforms?: string[];

  /**
   * Commands run inside the built image with `/bin/sh -c`, each in its own
   * container (`git --version`). Every one must exit 0.
   * @default - none
   */
  readonly smokeTest?: string[];

  /**
   * Build arguments. `VERSION` is always set: the release version, or
   * `0.0.0` in a local or PR build.
   * @default - none
   */
  readonly buildArgs?: Record<string, string>;
}

/** Options for {@link ContainerImageProject}. */
export interface ContainerImageProjectOptions extends OrgGitHubProjectOptions {
  /**
   * The images the repo builds and publishes.
   * @default - one image named after the project, from `Containerfile`
   * (a sample is written when there is none)
   */
  readonly images?: GhcrImagePublishOptions[];

  /**
   * When `rebuild.yml` rebuilds the latest release with the base image's
   * updates (cron, UTC).
   * @default "0 6 * * 1" (Mondays 06:00)
   */
  readonly rebuildSchedule?: string;

  /**
   * The version released first, when the repository has no `vX.Y.Z` tag yet.
   * @default "0.1.0"
   */
  readonly version?: string;

  /**
   * When the computed version's major is below this, the release is
   * `<minMajorVersion>.0.0`.
   * @default - unset
   */
  readonly minMajorVersion?: number;
}
