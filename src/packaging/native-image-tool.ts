import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHECKSUMS_FILE, OUTPUT_DIR as RPM_OUTPUT_DIR, containerRuntime } from './rpm-build';

/**
 * Builds and smoke-tests the repo's native executable in containers. Run as a
 * script by the `native:*` tasks, from the repo root:
 *
 * - `build [--arch <a>]`: run GraalVM's `native-image` on the jar and the
 *   dependencies that `mvn -Pnative package` left in `target/`.
 * - `smoke [--arch <a>]`: run the executable in a container. A fully static
 *   one runs in an empty image, where anything it still needed from a
 *   distribution would be missing.
 * - `checksums`: write `SHA256SUMS` for the executables, after the lines of
 *   the RPMs' own file when there is one.
 *
 * The executables are `dist/native/<imageName>-linux-<arch>`. The container
 * runtime is `NATIVE_CONTAINER_RUNTIME`, else `docker`, else `podman`.
 */

/** The manifest `GraalVmNativeImage` writes. */
export interface NativeImageManifest {
  readonly imageName: string;
  readonly mainClass: string;
  /** The jar is `target/<artifactId>-<version>.jar`. */
  readonly artifactId: string;
  readonly arches: string[];
  /** The `native-image` flags, in order. */
  readonly args: string[];
  readonly smokeTest: string[];
  /** The pinned GraalVM container. */
  readonly builder: string;
  /** The pinned container the smoke test runs in; none for an empty image. */
  readonly smokeImage?: string;
}

export const NATIVE_MANIFEST_PATH = '.projen/native-image.json';
export const NATIVE_OUTPUT_DIR = 'dist/native';
/** Where the `native` Maven profile copies the runtime dependencies. */
export const NATIVE_LIB_DIR = 'target/native/lib';

const PLATFORMS: Record<string, string> = { x86_64: 'linux/amd64', aarch64: 'linux/arm64' };

/** Runs a command with its output on the console; throws when it fails. */
export type Exec = (cmd: string, args: string[]) => void;

const defaultExec: Exec = (cmd, args) => {
  execFileSync(cmd, args, { stdio: 'inherit' });
};

/** The file name of the executable for an architecture. */
export function executableName(imageName: string, arch: string): string {
  return `${imageName}-linux-${arch}`;
}

/** The project's one jar in `target/`, without the attached ones. */
export function findJar(root: string, artifactId: string): string {
  const target = join(root, 'target');
  const jars = (existsSync(target) ? readdirSync(target) : [])
    .filter((f) => f.startsWith(`${artifactId}-`) && f.endsWith('.jar') && !/-(sources|javadoc|tests)\.jar$/.test(f));
  if (jars.length !== 1) {
    throw new Error(`Expected one ${artifactId}-*.jar in target/, found ${jars.length}: run "npx projen native".`);
  }
  return jars[0];
}

/** The container command line that builds the executable for one architecture. */
export function buildCommand(root: string, manifest: NativeImageManifest, arch: string, rootless: boolean): string[] {
  const lib = join(root, NATIVE_LIB_DIR);
  const dependencies = existsSync(lib) ? readdirSync(lib).filter((f) => f.endsWith('.jar')).sort() : [];
  const classpath = [
    `/work/target/${findJar(root, manifest.artifactId)}`,
    ...dependencies.map((f) => `/work/${NATIVE_LIB_DIR}/${f}`),
  ];
  return [
    'run', '--rm',
    // SELinux hosts: the bind mounts are read without relabeling the repo.
    '--security-opt', 'label=disable',
    '--platform', PLATFORMS[arch],
    // A rootful Docker would leave root's files in dist/; in rootless Podman root is the caller.
    ...(rootless ? [] : ['--user', `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`, '-e', 'HOME=/tmp']),
    '-v', `${join(root, 'target')}:/work/target:ro`,
    '-v', `${join(root, NATIVE_OUTPUT_DIR)}:/out`,
    '-w', '/tmp',
    manifest.builder,
    '-cp', classpath.join(':'),
    '-o', `/out/${executableName(manifest.imageName, arch)}`,
    ...manifest.args,
    manifest.mainClass,
  ];
}

function readManifest(root: string): NativeImageManifest {
  const path = join(root, NATIVE_MANIFEST_PATH);
  if (!existsSync(path)) {
    throw new Error(`${NATIVE_MANIFEST_PATH} is missing: run "npx projen" first.`);
  }
  return JSON.parse(readFileSync(path, 'utf8')) as NativeImageManifest;
}

function archesOf(manifest: NativeImageManifest, argv: string[]): string[] {
  const i = argv.indexOf('--arch');
  if (i === -1) {
    return manifest.arches;
  }
  if (!manifest.arches.includes(argv[i + 1])) {
    throw new Error(`"${argv[i + 1]}" is not built here (arches: ${manifest.arches.join(', ')}).`);
  }
  return [argv[i + 1]];
}

/** The path of a built executable, relative to `dist/native`; fails when it is not built. */
function built(out: string, name: string): string {
  if (!existsSync(join(out, name))) {
    throw new Error(`${NATIVE_OUTPUT_DIR}/${name} is not built: run "npx projen native" first.`);
  }
  return name;
}

/** Entry point; see the file comment. */
export function main(argv: string[], env: NodeJS.ProcessEnv, root = process.cwd(), exec: Exec = defaultExec): void {
  const [command, ...rest] = argv;
  const manifest = readManifest(root);
  const arches = archesOf(manifest, rest);
  const out = join(root, NATIVE_OUTPUT_DIR);
  const runtime = () => containerRuntime({ ...env, RPM_CONTAINER_RUNTIME: env.NATIVE_CONTAINER_RUNTIME });
  const step = (cmd: string, args: string[], what: string) => {
    try {
      exec(cmd, args);
    } catch (e) {
      throw new Error(`${what} failed (exit ${(e as { status?: number }).status ?? '?'}).`);
    }
  };

  switch (command) {
    case 'build': {
      const cmd = runtime();
      mkdirSync(out, { recursive: true });
      for (const arch of arches) {
        const name = executableName(manifest.imageName, arch);
        rmSync(join(out, name), { force: true });
        console.log(`Building ${name}`);
        step(cmd, buildCommand(root, manifest, arch, cmd.endsWith('podman')), `Building ${name}`);
        chmodSync(join(out, built(out, name)), 0o755);
      }
      break;
    }
    case 'smoke': {
      const cmd = runtime();
      for (const arch of arches) {
        const name = built(out, executableName(manifest.imageName, arch));
        const platform = ['--platform', PLATFORMS[arch]];
        console.log(`Smoke test ${name}: ${manifest.smokeTest.join(' ')}`);
        if (manifest.smokeImage) {
          step(cmd, [
            'run', '--rm', '--security-opt', 'label=disable', ...platform, '-v', `${out}:/native:ro`,
            '--entrypoint', `/native/${name}`, manifest.smokeImage, ...manifest.smokeTest,
          ], `The smoke test of ${name}`);
          continue;
        }
        const context = join(out, 'smoke');
        const tag = `localhost/${manifest.imageName.toLowerCase()}-native-smoke:${arch}`;
        mkdirSync(context, { recursive: true });
        writeFileSync(join(context, 'app'), readFileSync(join(out, name)), { mode: 0o755 });
        writeFileSync(join(context, 'Containerfile'), 'FROM scratch\nCOPY app /app\nENTRYPOINT ["/app"]\n');
        try {
          step(cmd, ['build', '--quiet', ...platform, '-t', tag, '-f', join(context, 'Containerfile'), context], `The smoke test image of ${name}`);
          step(cmd, ['run', '--rm', ...platform, tag, ...manifest.smokeTest], `The smoke test of ${name} in an empty image`);
        } finally {
          rmSync(context, { recursive: true, force: true });
        }
      }
      break;
    }
    case 'checksums': {
      const rpms = join(root, RPM_OUTPUT_DIR, CHECKSUMS_FILE);
      const lines = arches.map((arch) => {
        const name = built(out, executableName(manifest.imageName, arch));
        return `${createHash('sha256').update(readFileSync(join(out, name))).digest('hex')}  ${name}\n`;
      });
      writeFileSync(join(out, CHECKSUMS_FILE), (existsSync(rpms) ? readFileSync(rpms, 'utf8') : '') + lines.join(''));
      console.log(`Wrote ${NATIVE_OUTPUT_DIR}/${CHECKSUMS_FILE}`);
      break;
    }
    default:
      throw new Error('Usage: native-image-tool.js build|smoke|checksums [--arch <arch>]');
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
