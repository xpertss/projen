import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, join, relative, resolve } from 'node:path';

/**
 * Builds, lints, install-tests and signs the repo's RPMs in Rocky Linux
 * containers (F049). Run as a script by the `rpm:*` tasks, from the repo root:
 *
 * - `build [--dist <d>]`: `rpmbuild` every package, then `rpmlint` the result.
 * - `install-test [--dist <d>]`: install each package into a clean container
 *   with `dnf`, then `rpm -V` it.
 * - `sign [--dist <d>]`: `rpmsign` with the key in `RPM_GPG_PRIVATE_KEY`
 *   (passphrase `RPM_GPG_PASSPHRASE`), check with `rpm -K`, and write
 *   `SHA256SUMS`.
 *
 * The RPMs go to `dist/rpm/<dist>/<arch>/`. The version is `RPM_VERSION`
 * (default `0.0.0`); a `-` in it becomes `~`, so `1.2.0-rc.1` sorts below
 * `1.2.0`. The container runtime is `RPM_CONTAINER_RUNTIME`, else `docker`,
 * else `podman`.
 */

/** The manifest the `RpmPackage` components write. */
export interface RpmManifest {
  readonly packages: RpmManifestPackage[];
  /** dist -> pinned image (`rockylinux/rockylinux:9@sha256:...`). */
  readonly images: Record<string, string>;
  /** The `rpmlint` version installed with pip in the build container. */
  readonly rpmlint: string;
  /** The `pip` that installs it. */
  readonly pip: string;
}

export interface RpmManifestPackage {
  readonly name: string;
  /** The spec, relative to the repo root. */
  readonly spec: string;
  readonly dists: string[];
  readonly installTest: boolean;
}

export const MANIFEST_PATH = 'packaging/rpm/packages.json';
export const RPMLINT_CONFIG_PATH = 'packaging/rpm/rpmlint.toml';
export const OUTPUT_DIR = 'dist/rpm';
export const CHECKSUMS_FILE = 'SHA256SUMS';

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/;

/** The RPM `Version:` for a release version: `-` is not allowed, `~` sorts before the release. */
export function rpmVersion(version: string): string {
  if (!VERSION.test(version)) {
    throw new Error(`"${version}" is not a version like 1.2.3 or 1.2.3-rc.1.`);
  }
  return version.replace('-', '~');
}

/** The bash run in the build container for one dist. */
export function buildScript(manifest: RpmManifest, dist: string, version: string): string {
  const specs = manifest.packages.filter((p) => p.dists.includes(dist)).map((p) => p.spec);
  return [
    'set -euo pipefail',
    'dnf -y -q install rpm-build systemd-rpm-macros python3-pip >/dev/null',
    // rpmlint from PyPI, pinned; the venv sees the system's rpm bindings.
    'python3 -m venv --system-site-packages /tmp/rpmlint',
    // el9's pip 21 cannot build rpmlint's sdist; a pinned newer pip can.
    `/tmp/rpmlint/bin/pip install -q --disable-pip-version-check pip==${manifest.pip}`,
    `/tmp/rpmlint/bin/pip install -q --disable-pip-version-check rpmlint==${manifest.rpmlint}`,
    'mkdir -p /tmp/rpmbuild',
    ...specs.map((spec) =>
      [
        'rpmbuild -bb --quiet',
        '--define "_topdir /tmp/rpmbuild"',
        '--define "_rpmdir /out"',
        '--define "srcroot /work"',
        `--define "pkg_version ${rpmVersion(version)}"`,
        '--define "pkg_release 1"',
        `/work/${spec}`,
      ].join(' '),
    ),
    `/tmp/rpmlint/bin/rpmlint -c /work/${RPMLINT_CONFIG_PATH} /out/*/*.rpm`,
    'chown -R "$HOST_UID:$HOST_GID" /out',
  ].join('\n');
}

/** The bash that installs one RPM into a clean container and verifies it. */
export function installTestScript(name: string): string {
  return [
    'set -euo pipefail',
    'rpm=""',
    'for f in /out/*/*.rpm; do',
    `  if [ "$(rpm -qp --qf '%{NAME}' "$f" 2>/dev/null)" = '${name}' ]; then rpm="$f"; fi`,
    'done',
    `[ -n "$rpm" ] || { echo "No RPM named ${name} in /out" >&2; exit 1; }`,
    'dnf -y -q install "$rpm" >/dev/null',
    `rpm -V '${name}'`,
    `echo "${name}: installed and verified"`,
  ].join('\n');
}

/** The bash that signs every RPM of one dist and checks the signatures. */
export function signScript(): string {
  return [
    'set -euo pipefail',
    'dnf -y -q install rpm-sign gnupg2 >/dev/null',
    'export GNUPGHOME=/tmp/gnupg',
    'mkdir -m 0700 -p "$GNUPGHOME"',
    'printf \'%s\\n\' "$RPM_GPG_PRIVATE_KEY" | gpg --batch --quiet --import',
    'key=$(gpg --batch --list-secret-keys --with-colons | awk -F: \'/^fpr/ { print $10; exit }\')',
    '[ -n "$key" ] || { echo "RPM_GPG_PRIVATE_KEY holds no secret key" >&2; exit 1; }',
    'printf \'%s\' "${RPM_GPG_PASSPHRASE:-}" > /tmp/passphrase',
    'rpmsign --addsign \\',
    '  --define "_gpg_name $key" \\',
    '  --define "_gpg_sign_cmd_extra_args --pinentry-mode loopback --passphrase-file /tmp/passphrase" \\',
    '  /out/*/*.rpm >/dev/null',
    'rm -f /tmp/passphrase',
    'gpg --batch --armor --export "$key" > /tmp/key.asc',
    'rpm --import /tmp/key.asc',
    'for f in /out/*/*.rpm; do',
    '  result=$(rpm -K "$f")',
    '  echo "$result"',
    '  case "$result" in *"signatures OK"*) ;; *) echo "Not signed: $f" >&2; exit 1 ;; esac',
    'done',
    'chown -R "$HOST_UID:$HOST_GID" /out',
  ].join('\n');
}

/** `sha256  <file>` for every RPM under `dir`, sorted by file name. */
export function checksums(dir: string): string {
  const lines = rpmFiles(dir)
    .map((file) => ({ name: file.split(/[\\/]/).pop()!, file }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(({ name, file }) => `${createHash('sha256').update(readFileSync(file)).digest('hex')}  ${name}`);
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

function rpmFiles(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      return rpmFiles(path);
    }
    return entry.endsWith('.rpm') ? [path] : [];
  });
}

/**
 * Creates `dir`, or empties it. The directory itself is kept: a VM-backed
 * runtime (Podman on macOS) can fail to mount a directory that was just
 * deleted and re-created.
 */
function emptyDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const entry of readdirSync(dir)) {
    rmSync(join(dir, entry), { recursive: true, force: true });
  }
}

/** `dist/rpm/<dist>`, which `build` must have filled. */
function builtDir(root: string, dist: string): string {
  const dir = join(root, OUTPUT_DIR, dist);
  if (rpmFiles(dir).length === 0) {
    throw new Error(`No ${dist} RPMs in ${OUTPUT_DIR}/${dist}: run "npx projen rpm" first.`);
  }
  return dir;
}

function onPath(name: string): boolean {
  const names = process.platform === 'win32' ? [`${name}.exe`] : [name];
  return (process.env.PATH ?? '')
    .split(delimiter)
    .some((dir) => dir && names.some((n) => existsSync(resolve(join(dir, n)))));
}

export function containerRuntime(env: NodeJS.ProcessEnv): string {
  const chosen = env.RPM_CONTAINER_RUNTIME?.trim();
  if (chosen) {
    return chosen;
  }
  for (const candidate of ['docker', 'podman']) {
    if (onPath(candidate)) {
      return candidate;
    }
  }
  throw new Error('No container runtime: install Docker or Podman, or set RPM_CONTAINER_RUNTIME.');
}

export interface RunOptions {
  readonly image: string;
  readonly script: string;
  readonly out: string;
  /** Names of variables passed through from this process's environment. */
  readonly passEnv?: string[];
  readonly writableOut?: boolean;
  /** `--platform`, for a container of another arch than the host's. */
  readonly platform?: string;
}

export function runInContainer(runtime: string, root: string, options: RunOptions): void {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  const gid = typeof process.getgid === 'function' ? process.getgid() : 0;
  const args = [
    'run', '--rm',
    // SELinux hosts: the bind mounts are read without relabeling the repo.
    '--security-opt', 'label=disable',
    ...(options.platform ? ['--platform', options.platform] : []),
    '-v', `${root}:/work:ro`,
    '-v', `${options.out}:/out${options.writableOut === false ? ':ro' : ''}`,
    '-e', `HOST_UID=${uid}`,
    '-e', `HOST_GID=${gid}`,
    ...(options.passEnv ?? []).flatMap((name) => ['-e', name]),
    options.image,
    'bash', '-c', options.script,
  ];
  try {
    execFileSync(runtime, args, { stdio: 'inherit' });
  } catch (e) {
    // The output is already on the console; the error's own text repeats the whole script.
    throw new Error(`The ${options.image.split('@')[0]} container step failed (exit ${(e as { status?: number }).status ?? '?'}).`);
  }
}

function readManifest(root: string): RpmManifest {
  const path = join(root, MANIFEST_PATH);
  if (!existsSync(path)) {
    throw new Error(`${MANIFEST_PATH} is missing: run "npx projen" first.`);
  }
  return JSON.parse(readFileSync(path, 'utf8')) as RpmManifest;
}

function distsOf(manifest: RpmManifest, only: string | undefined): string[] {
  const all = Object.keys(manifest.images).filter((d) => manifest.packages.some((p) => p.dists.includes(d)));
  if (only === undefined) {
    return all;
  }
  if (!all.includes(only)) {
    throw new Error(`No package is built for "${only}" (dists: ${all.join(', ')}).`);
  }
  return [only];
}

/** Entry point; see the file comment. */
export function main(argv: string[], env: NodeJS.ProcessEnv, root = process.cwd()): void {
  const [command, ...rest] = argv;
  const i = rest.indexOf('--dist');
  const only = i === -1 ? undefined : rest[i + 1];
  const manifest = readManifest(root);
  const dists = distsOf(manifest, only);
  const runtime = containerRuntime(env);

  switch (command) {
    case 'build': {
      const version = env.RPM_VERSION?.trim() || '0.0.0';
      for (const dist of dists) {
        const out = join(root, OUTPUT_DIR, dist);
        emptyDir(out);
        console.log(`Building the ${dist} RPMs (${version})`);
        runInContainer(runtime, root, { image: manifest.images[dist], script: buildScript(manifest, dist, version), out });
      }
      break;
    }
    case 'install-test': {
      for (const dist of dists) {
        const out = builtDir(root, dist);
        for (const pkg of manifest.packages.filter((p) => p.dists.includes(dist) && p.installTest)) {
          console.log(`Install test: ${pkg.name} on ${dist}`);
          runInContainer(runtime, root, {
            image: manifest.images[dist],
            script: installTestScript(pkg.name),
            out,
            writableOut: false,
          });
        }
      }
      break;
    }
    case 'sign': {
      if (!env.RPM_GPG_PRIVATE_KEY) {
        throw new Error('RPM_GPG_PRIVATE_KEY is not set.');
      }
      for (const dist of dists) {
        const out = builtDir(root, dist);
        console.log(`Signing the ${dist} RPMs`);
        runInContainer(runtime, root, {
          image: manifest.images[dist],
          script: signScript(),
          out,
          passEnv: ['RPM_GPG_PRIVATE_KEY', 'RPM_GPG_PASSPHRASE'],
        });
      }
      const dir = join(root, OUTPUT_DIR);
      writeFileSync(join(dir, CHECKSUMS_FILE), checksums(dir));
      console.log(`Wrote ${relative(root, join(dir, CHECKSUMS_FILE))}`);
      break;
    }
    default:
      throw new Error('Usage: rpm-build.js build|install-test|sign [--dist <dist>]');
  }
}

if (require.main === module) {
  try {
    main(process.argv.slice(2), process.env);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
