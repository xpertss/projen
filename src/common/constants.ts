/** Cron schedule used by nightly dependency-upgrade workflows (03:00 UTC). */
export const NIGHTLY_UPGRADE_SCHEDULE = '0 3 * * *';

/** Pinned `@sourcegraph/scip-typescript` that indexes CDK/TypeScript projects. */
export const SCIP_TYPESCRIPT_VERSION = '0.5.1';

// OpenAPI contract tooling (F048), pinned exactly (AD-001). The Maven side
// (the generator plugin and the libraries the generated code needs) is in
// `src/java/java-versions.ts`.

/** `openapi-typescript`: types for the TypeScript client, one file per spec. */
export const OPENAPI_TYPESCRIPT_VERSION = '7.13.0';

/**
 * The TypeScript that compiles the TypeScript client. Not the projenrc's 6.x:
 * `openapi-typescript` 7 takes `typescript@^5` as a peer dependency.
 */
export const OPENAPI_CLIENT_TYPESCRIPT_VERSION = '5.9.3';

/** `openapi-fetch`: the TypeScript client's only runtime dependency. */
export const OPENAPI_FETCH_VERSION = '0.17.0';

/** `@stoplight/spectral-cli`: the spec linter. */
export const SPECTRAL_CLI_VERSION = '6.17.1';

/** `oasdiff`: classifies spec changes for the breaking-change and protocol-version checks. */
export const OASDIFF_VERSION = '1.46.0';

/**
 * sha256 of `oasdiff_<OASDIFF_VERSION>_linux_amd64.tar.gz`, the archive CI
 * installs. Pinned here rather than read from the release's `checksums.txt`,
 * so a replaced release asset fails the job. Update it with the version.
 */
export const OASDIFF_LINUX_AMD64_SHA256 = 'f426537c8798109d096d2b72e63b02bfcc1de03f3b732c215032b872f76b39c9';

// RPM packaging (F049), pinned exactly (AD-001).

/**
 * The build and test containers, one per dist, pinned by the digest of the
 * multi-arch image index (so amd64 CI and an arm64 laptop run the same
 * release). Update a digest with its dist's new point release.
 */
export const ROCKY_IMAGES: Record<string, string> = {
  el9: 'docker.io/rockylinux/rockylinux:9@sha256:bb5755f96bec05ff26165e779ec843d7167544be9e50770508f307019a6d05c4',
  el10: 'docker.io/rockylinux/rockylinux:10@sha256:d24beedc58f79b9e0e9289fedaa4fcbcbe692b1438883a86f177fd7c51053ca8',
};

/** `rpmlint`, installed from PyPI into the build container. */
export const RPMLINT_VERSION = '2.10.0';

/** The `pip` that installs `rpmlint` (el9's own pip 21 cannot build its sdist). */
export const RPMLINT_PIP_VERSION = '25.2';

/**
 * `createrepo_c`, from the el9 container's AppStream. The version is pinned
 * and the package release floats: Rocky keeps only the newest build of a
 * version in its repositories, so an exact NEVRA would break when it is
 * rebuilt.
 */
export const CREATEREPO_C_VERSION = '0.20.1';

// Container images, pinned exactly. Buildah, Podman and
// skopeo are the ones the hosted Ubuntu runner ships; each job prints their
// versions.

/** `cosign`: keyless signing of the pushed digest. */
export const COSIGN_VERSION = '3.1.7';

/**
 * sha256 of `cosign-linux-amd64` for {@link COSIGN_VERSION}, from the
 * release's `cosign_checksums.txt`. Pinned here so a replaced asset fails the
 * job. Update it with the version.
 */
export const COSIGN_LINUX_AMD64_SHA256 = '51c91de4d1a42872db0067b48518175e8cb08f6c1d53c21bdc8cb1c552f53afe';

/** `trivy`: the image vulnerability scanner. */
export const TRIVY_VERSION = '0.77.0';

/**
 * sha256 of `trivy_<TRIVY_VERSION>_Linux-64bit.tar.gz`, from the release's
 * checksums file. Update it with the version.
 */
export const TRIVY_LINUX_64BIT_SHA256 = 'c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6';

// GraalVM Community Edition, pinned by digest. The Java 21 images ended with
// 21.0.2 (January 2024), so every Java line is built with the current 25 one,
// which compiles the class files of older releases. The executable then
// contains the Java 25 class library.

/** `native-image` with the musl toolchain, for fully static executables; x86_64 only. */
export const GRAALVM_MUSL_IMAGE =
  'ghcr.io/graalvm/native-image-community:25i6-25.0.5.1-muslib-ol9@sha256:94e570aa559a607cddf700a8d4708d4f0dad6e70833e838daf767e8287adb4da';

/** `native-image` with glibc 2.34 (multi-arch), for the other linkages. */
export const GRAALVM_IMAGE =
  'ghcr.io/graalvm/native-image-community:25i6-25.0.5.1-ol9@sha256:7d303a2e4e267a65d26bb1f5df5ea647ce24f158b4ec2f908a661928b6764e3a';

// The Vue/Vite app toolchain. Ranges, not exact pins: the generated repo's
// lockfile pins them, and its nightly upgrade moves them within the range.

/** Runtime dependencies of a Vue app. */
export const VUE_VERSIONS = {
  'vue': '^3.5.48',
  'vue-router': '^5.7.6',
  'pinia': '^4.1.1',
} as const;

/** Build, test and lint tools of a Vue app. */
export const VUE_TOOLCHAIN: Record<string, string> = {
  '@types/jsdom': '^30.0.0',
  '@vitejs/plugin-vue': '^6.1.2',
  '@vitest/coverage-v8': '^5.1.2',
  '@vue/eslint-config-typescript': '^14.9.0',
  '@vue/test-utils': '^2.6.0',
  '@vue/tsconfig': '^0.9.1',
  'eslint': '^10.17.0',
  'eslint-plugin-vue': '^10.14.0',
  'jiti': '^2.7.0',
  'jsdom': '^31.3.0',
  // typescript-eslint does not take TypeScript 6.1 or later yet
  'typescript': '~6.0.3',
  'typescript-eslint': '^8.77.0',
  'vite': '^8.4.5',
  'vitest': '^5.1.2',
  'vue-tsc': '^3.4.4',
};

/** `publib`, which publishes the npm package from the release workflow. */
export const PUBLIB_VERSION = '0.3.12';
