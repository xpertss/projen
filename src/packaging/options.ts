import { OrgGitHubProjectOptions } from '../common/org-github-project';

/** The architecture an RPM is built for. */
export enum RpmBuildArch {
  /** Architecture-independent: a jar, scripts, configuration. */
  NOARCH = 'noarch',
  /** A native x86_64 binary. */
  X86_64 = 'x86_64',
}

/** The architecture a native executable is built for. */
export enum NativeArch {
  /** 64-bit Intel and AMD. */
  X86_64 = 'x86_64',
  /** 64-bit Arm. Not with `NativeLinkage.STATIC_MUSL`, and not released by `DeployableRelease`. */
  AARCH64 = 'aarch64',
}

/** What a native executable links statically. */
export enum NativeLinkage {
  /** Everything, with musl as the C library: needs nothing from the system it runs on. */
  STATIC_MUSL = 'static-musl',
  /** Everything but glibc: needs a glibc distribution at least as new as Enterprise Linux 9. */
  MOSTLY_STATIC = 'mostly-static',
  /** Nothing beyond GraalVM's defaults: needs glibc and zlib. */
  DYNAMIC = 'dynamic',
}

/** Options for {@link GraalVmNativeImage}. */
export interface GraalVmNativeImageOptions {
  /** The class with the `main` method (`com.example.acme.Main`). */
  readonly mainClass: string;

  /**
   * The name of the executable.
   * @default - the artifactId
   */
  readonly imageName?: string;

  /**
   * How it is linked.
   * @default NativeLinkage.STATIC_MUSL
   */
  readonly linkage?: NativeLinkage;

  /**
   * The Linux architectures to build for, each on a runner of its own.
   * @default [NativeArch.X86_64]
   */
  readonly arches?: NativeArch[];

  /**
   * More `native-image` flags, after the generated ones, so they win
   * (`-march=x86-64-v3`, `--enable-url-protocols=https`).
   * @default - none
   */
  readonly buildArgs?: string[];

  /**
   * The arguments the smoke test runs the executable with. It must exit 0.
   * Prefer a command that exercises real code: a class that is only reached
   * by reflection fails when it runs, not when it is built.
   * @default ["--version"]
   */
  readonly smokeTest?: string[];

  /**
   * Generate the reflection configuration of picocli commands, with
   * `picocli-codegen` as an annotation processor of the native build. The
   * project adds `info.picocli/picocli` itself.
   * @default true
   */
  readonly picocli?: boolean;
}

/** How a file is marked in the spec's `%files`. */
export enum RpmConfig {
  /** `%config`: an upgrade replaces a changed file and keeps a `.rpmsave`. */
  CONFIG = 'config',
  /** `%config(noreplace)`: an upgrade keeps a changed file and writes a `.rpmnew`. */
  NOREPLACE = 'noreplace',
}

/** Whether a systemd unit is a system unit or a user unit. */
export enum SystemdUnitScope {
  /** Installed in `%{_unitdir}`, managed with `%systemd_post` and friends. */
  SYSTEM = 'system',
  /** Installed in `%{_userunitdir}`, managed with `%systemd_user_post` and friends. */
  USER = 'user',
}

/** A file the RPM installs. */
export interface RpmFile {
  /**
   * The file, relative to the repo root: a build output (`target/*.jar`, a
   * glob that must match exactly one file), a committed file, or a generated
   * one.
   */
  readonly source: string;

  /** The absolute path it is installed at (`/usr/share/acme/acme.jar`). */
  readonly dest: string;

  /**
   * The file mode, in octal.
   * @default "0644"
   */
  readonly mode?: string;

  /**
   * Mark the file as configuration.
   * @default - not configuration
   */
  readonly config?: RpmConfig;
}

/** A systemd unit the RPM installs and manages. */
export interface RpmSystemdUnit {
  /** The unit file, relative to the repo root (`packaging/acme.service`). */
  readonly file: string;

  /**
   * System or user unit.
   * @default SystemdUnitScope.SYSTEM
   */
  readonly scope?: SystemdUnitScope;

  /**
   * For a user unit: the user it runs for. `%post` enables lingering for that
   * user (`loginctl enable-linger`), so the unit runs without a login session.
   * @default - no lingering
   */
  readonly user?: string;
}

/** A directory the RPM owns. */
export interface RpmDirectory {
  /** The absolute path (`/var/lib/acme`). */
  readonly path: string;

  /**
   * The owner.
   * @default "root"
   */
  readonly owner?: string;

  /**
   * The group.
   * @default - the owner
   */
  readonly group?: string;

  /**
   * The mode, in octal.
   * @default "0755"
   */
  readonly mode?: string;
}

/** Scriptlet text for what the options cannot express. Each runs after the generated part of its section. */
export interface RpmScriptlets {
  /**
   * `%pre`.
   * @default - none
   */
  readonly pre?: string;
  /**
   * `%post`.
   * @default - none
   */
  readonly post?: string;
  /**
   * `%preun`.
   * @default - none
   */
  readonly preun?: string;
  /**
   * `%postun`.
   * @default - none
   */
  readonly postun?: string;
}

/** Options for {@link RpmPackage}. */
export interface RpmPackageOptions {
  /** The package name. */
  readonly name: string;

  /** One line, at most 79 characters, no final period. */
  readonly summary: string;

  /** The `%description` text; wrapped at 79 characters. */
  readonly description: string;

  /**
   * The SPDX license id.
   * @default - the project's `LICENSE`
   */
  readonly license?: string;

  /**
   * The project URL.
   * @default - none
   */
  readonly url?: string;

  /**
   * The architecture.
   * @default RpmBuildArch.NOARCH
   */
  readonly buildArch?: RpmBuildArch;

  /**
   * The distributions to build for, one RPM each: `el9`, `el10`.
   * @default ["el9", "el10"]
   */
  readonly dists?: string[];

  /**
   * `Requires:` entries.
   * @default - none
   */
  readonly requires?: string[];

  /**
   * `Conflicts:` entries.
   * @default - none
   */
  readonly conflicts?: string[];

  /**
   * `Provides:` entries.
   * @default - none
   */
  readonly provides?: string[];

  /**
   * Files to install.
   * @default - none
   */
  readonly files?: RpmFile[];

  /**
   * systemd units to install and manage.
   * @default - none
   */
  readonly systemdUnits?: RpmSystemdUnit[];

  /**
   * A `sysusers.d` file, relative to the repo root. It is installed as
   * `%{_sysusersdir}/<name>.conf` and applied before the files are installed,
   * so the users and groups it declares can own them.
   * @default - none
   */
  readonly sysusers?: string;

  /**
   * Directories the package owns.
   * @default - none
   */
  readonly directories?: RpmDirectory[];

  /**
   * Podman Quadlet files, relative to the repo root, installed in
   * `/usr/share/containers/systemd/` (an admin overrides one in
   * `/etc/containers/systemd/`).
   * @default - none
   */
  readonly quadlets?: string[];

  /**
   * Scriptlet text.
   * @default - none
   */
  readonly scriptlets?: RpmScriptlets;

  /**
   * A hand-written spec, relative to the repo root, used as-is instead of the
   * generated one. It is built with the same macros (`pkg_version`,
   * `pkg_release`, `srcroot`). Every other option except `name`, `dists` and
   * `installTest` is then ignored.
   * @default - the spec is generated
   */
  readonly specFile?: string;

  /**
   * Install the RPM into a clean container and run `rpm -V` (the
   * `rpm:install-test` task and the PR job). Turn it off for a package whose
   * `Requires:` are not in the distribution's own repositories.
   * @default true
   */
  readonly installTest?: boolean;
}

/** Options for {@link DeployableRelease}. */
export interface DeployableReleaseOptions {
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

  /**
   * The repository (`owner/repo`) that indexes the RPMs: each release,
   * promotion, deletion and rejection sends it a `repository_dispatch`.
   * @default - no dispatch
   */
  readonly indexRepo?: string;

  /**
   * The `event_type` of that dispatch.
   * @default "package-release"
   */
  readonly dispatchEventType?: string;

  /**
   * The default of the release's `prerelease` input. A deployable's release
   * is a candidate first; an image repo's release is usually final.
   * @default true
   */
  readonly prerelease?: boolean;

  /**
   * The GitHub environment of the release and rejection jobs. It holds the
   * signing secrets (`RPM_GPG_PRIVATE_KEY`, `RPM_GPG_PASSPHRASE`) and is where
   * the owner sets required reviewers and a `main`-only branch rule.
   * @default "release"
   */
  readonly environment?: string;
}

/** A repository whose GitHub Releases a {@link DnfRepositorySiteProject} indexes. */
export interface DnfSource {
  /** `owner/repo`. Its Releases are read through the GitHub API; it must be public, or readable by `sourceTokenSecret`. */
  readonly repo: string;

  /**
   * Only these RPM names (the `Name:` of the package, not the file name).
   * @default - every RPM the repo releases
   */
  readonly packages?: string[];
}

/** One channel of a {@link DnfRepositorySiteProject}: a set of repositories under one path. */
export interface DnfChannel {
  /** The channel's name, used in messages and repo ids (`stable`, `testing`). */
  readonly name: string;

  /**
   * The path under the site root, without slashes at either end. `""` puts
   * the channel at the root.
   */
  readonly path: string;

  /**
   * Whether pre-releases are listed too. Such a channel always also lists
   * every release a channel without pre-releases lists.
   */
  readonly includePrereleases: boolean;
}

/** Options for {@link DnfRepositorySiteProject}. */
export interface DnfRepositorySiteProjectOptions extends OrgGitHubProjectOptions {
  /**
   * The repositories whose GitHub Release RPMs the site indexes.
   * @default - none (a site of `localPackages` only, or an empty one)
   */
  readonly sources?: DnfSource[];

  /**
   * RPMs built and released by this repo itself, each an `RpmPackage` (for
   * example meta packages that pull in the others). They are released by this
   * repo's `release.yml` like any deployable and indexed like any source.
   * @default - none
   */
  readonly localPackages?: RpmPackageOptions[];

  /**
   * The channels.
   * @default - `stable` (full releases) at the site root and `testing` (full releases and pre-releases) at `testing/`
   */
  readonly channels?: DnfChannel[];

  /**
   * The dists indexed, matched against the RPM's release (`1.el9`).
   * @default ["el9", "el10"]
   */
  readonly dists?: string[];

  /**
   * The arches indexed. `noarch` packages are listed in the metadata of every
   * other arch.
   * @default ["x86_64", "noarch"]
   */
  readonly arches?: string[];

  /**
   * Releases kept per package, dist and channel: the newest ones. At least 2,
   * so that a host can always go back one version.
   * @default 5
   */
  readonly keep?: number;

  /**
   * The ASCII-armored public key that signed the RPMs, committed at the repo
   * root and served at the site root (`RPM-GPG-KEY-acme`). Every RPM is
   * checked against it, and the repository metadata is signed with its
   * private half.
   */
  readonly keyName: string;

  /**
   * Repo files published unchanged at the site root. `install.sh` is written
   * once as a sample, then is the repo's own.
   * @default ["install.sh"]
   */
  readonly siteFiles?: string[];

  /**
   * The secret holding the token that reads the sources' Releases.
   * @default - the job's `GITHUB_TOKEN`, which reads any public repository
   */
  readonly sourceTokenSecret?: string;

  /**
   * The `event_type` of the `repository_dispatch` the sources' releases send
   * (the sources' `DeployableRelease` `dispatchEventType`).
   * @default "package-release"
   */
  readonly dispatchEventType?: string;

  /**
   * The GitHub environment of the rebuild job. It holds the signing secrets
   * (`RPM_GPG_PRIVATE_KEY`, `RPM_GPG_PASSPHRASE`) and is the Pages deployment
   * environment. Give it a `main`-only branch rule and no required reviewer:
   * every release runs the rebuild.
   * @default "github-pages"
   */
  readonly environment?: string;

  /**
   * The version the first release of `localPackages` gets.
   * @default "0.1.0"
   */
  readonly version?: string;

  /**
   * The lowest major of a `localPackages` release.
   * @default - unset
   */
  readonly minMajorVersion?: number;
}
