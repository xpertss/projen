/** The architecture an RPM is built for. */
export enum RpmBuildArch {
  /** Architecture-independent: a jar, scripts, configuration. */
  NOARCH = 'noarch',
  /** A native x86_64 binary. */
  X86_64 = 'x86_64',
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
