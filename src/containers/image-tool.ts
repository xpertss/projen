import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';

/**
 * Builds, smoke-tests, scans and publishes the repo's container images. Run
 * as a script by the `image:*` tasks, from the repo root:
 *
 * - `build [--image <n>] [--pull]`: build with Buildah (else Podman, else
 *   Docker), tag `localhost/<n>:build`, and save it as the OCI layout
 *   directory `dist/images/<n>/` (Docker: the `docker save` tar
 *   `dist/images/<n>.tar`), which the scan and the push read.
 * - `smoke [--image <n>]`: run each smoke-test command in its own container.
 * - `scan [--image <n>] [--gate] [--ref <image@digest>]`: Trivy. Without
 *   `--gate` it reports every finding (table, JSON and SARIF in
 *   `dist/images/`) and never fails; with `--gate` it fails on a fixable
 *   critical. `.trivyignore.yaml` is honored, and an entry past its
 *   `expired_at` date blocks again.
 * - `check-tags --tag <t>... [--image <n>]`: fail if a tag already exists.
 * - `publish --image <n> --tag <t>...`: push to `ghcr.io/<IMAGE_OWNER>/<n>`
 *   under `sha-<commit>`, check that an anonymous pull of the digest works,
 *   then add each tag (never overwriting one). Writes `digest` and `image`
 *   to `GITHUB_OUTPUT`.
 *
 * `VERSION` (default `0.0.0`) is passed to every build as a build argument.
 */

export interface ImageManifest {
  readonly images: ImageManifestEntry[];
}

export interface ImageManifestEntry {
  readonly imageName: string;
  readonly containerfile: string;
  readonly context: string;
  readonly platform: string;
  readonly smokeTest: string[];
  readonly buildArgs: Record<string, string>;
}

export const IMAGE_MANIFEST_PATH = '.projen/images.json';
export const IMAGE_OUTPUT_DIR = 'dist/images';
export const TRIVY_IGNORE_FILE = '.trivyignore.yaml';
export const REGISTRY = 'ghcr.io';

/** Trivy's exit status for a finding in a gate scan; any other failure is an error of the scan itself. */
export const TRIVY_FINDING_EXIT = 3;

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/;
const TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

type Builder = 'buildah' | 'podman' | 'docker';

/** Runs a command; the exit status and output are returned, not thrown. */
export type Runner = (cmd: string, args: string[], options?: { quiet?: boolean }) => { status: number; stdout: string; stderr: string };

const defaultRunner: Runner = (cmd, args, options = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (!options.quiet) {
    process.stdout.write(r.stdout ?? '');
    process.stderr.write(r.stderr ?? '');
  }
  if (r.error) {
    return { status: 127, stdout: '', stderr: String(r.error) };
  }
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};

/** The repository an image is pushed to: `ghcr.io/<owner>/<name>`, lowercase. */
export function repositoryOf(owner: string, imageName: string): string {
  return `${REGISTRY}/${owner.toLowerCase()}/${imageName}`;
}

/** The mutable per-commit tag every publish pushes first. */
export function commitTag(sha: string): string {
  if (!/^[0-9a-f]{7,40}$/.test(sha)) {
    throw new Error(`"${sha}" is not a commit SHA.`);
  }
  return `sha-${sha.slice(0, 7)}`;
}

/** The `build` command line for a builder. */
export function buildArgs(builder: Builder, image: ImageManifestEntry, version: string, pull: boolean): string[] {
  const args = [
    'build',
    '--platform', image.platform,
    '-f', image.containerfile,
    '-t', localTag(image.imageName),
    '--build-arg', `VERSION=${version}`,
    ...Object.entries(image.buildArgs).flatMap(([k, v]) => ['--build-arg', `${k}=${v}`]),
  ];
  if (pull) {
    args.push(builder === 'docker' ? '--pull' : '--pull=always');
  }
  args.push(image.context);
  return args;
}

/** The Trivy arguments for one scan. */
export function trivyArgs(target: { input?: string; ref?: string }, mode: 'report' | 'gate', outputBase: string, ignoreFile?: string): string[] {
  const args = ['image', '--scanners', 'vuln', '--quiet'];
  if (ignoreFile) {
    args.push('--ignorefile', ignoreFile);
  }
  if (mode === 'gate') {
    // Fixable criticals only: a fixed package exists.
    args.push('--severity', 'CRITICAL', '--ignore-unfixed', '--exit-code', String(TRIVY_FINDING_EXIT), '--format', 'table');
  } else {
    args.push('--exit-code', '0', '--format', 'json', '--output', `${outputBase}.json`);
  }
  if (target.ref) {
    args.push(target.ref);
  } else {
    args.push('--input', target.input!);
  }
  return args;
}

/**
 * Whether a tag exists. A missing manifest or repository is absent. A denial is
 * read as absent too: an unreadable package also cannot be pushed to, so the
 * push fails before any tag is added. Anything else is an error.
 */
export function tagExists(run: Runner, ref: string): boolean {
  const r = run('skopeo', ['inspect', '--raw', `docker://${ref}`], { quiet: true });
  if (r.status === 0) {
    return true;
  }
  if (/manifest unknown|name unknown|not found|404|denied|unauthorized|401|403/i.test(r.stderr)) {
    return false;
  }
  throw new Error(`Cannot tell whether ${ref} exists: ${r.stderr.trim()}`);
}

/** The publish sequence (see the file comment). Returns the pushed digest. */
export function publish(
  run: Runner,
  options: { layout: string; repository: string; commitTag: string; tags: string[]; digestFile: string },
): string {
  for (const tag of options.tags) {
    if (tagExists(run, `${options.repository}:${tag}`)) {
      throw new Error(`${options.repository}:${tag} already exists. A version tag is never overwritten.`);
    }
  }
  const pushed = run('skopeo', [
    'copy', '--digestfile', options.digestFile,
    `oci:${options.layout}`, `docker://${options.repository}:${options.commitTag}`,
  ]);
  if (pushed.status !== 0) {
    throw new Error(`Pushing ${options.repository}:${options.commitTag} failed.`);
  }
  const digest = readFileSync(options.digestFile, 'utf8').trim();
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) {
    throw new Error(`The push wrote no digest (${digest}).`);
  }
  const byDigest = `${options.repository}@${digest}`;
  const anonymous = run('skopeo', ['inspect', '--no-creds', '--raw', `docker://${byDigest}`], { quiet: true });
  if (anonymous.status !== 0) {
    throw new Error(
      `An anonymous pull of ${byDigest} fails, so the package is not public. Make ${options.repository} public ` +
      '(package settings), then re-run. Nothing was tagged.',
    );
  }
  for (const tag of options.tags) {
    const tagged = run('skopeo', ['copy', '--preserve-digests', '--all', `docker://${byDigest}`, `docker://${options.repository}:${tag}`]);
    if (tagged.status !== 0) {
      throw new Error(`Tagging ${options.repository}:${tag} failed.`);
    }
    const check = run('skopeo', ['inspect', '--format', '{{.Digest}}', `docker://${options.repository}:${tag}`], { quiet: true });
    if (check.status !== 0 || check.stdout.trim() !== digest) {
      throw new Error(`${options.repository}:${tag} does not point at ${digest} (${check.stdout.trim() || check.stderr.trim()}).`);
    }
  }
  return digest;
}

function localTag(imageName: string): string {
  return `localhost/${imageName}:build`;
}

function onPath(name: string): boolean {
  const names = process.platform === 'win32' ? [`${name}.exe`] : [name];
  return (process.env.PATH ?? '')
    .split(delimiter)
    .some((dir) => dir && names.some((n) => existsSync(resolve(join(dir, n)))));
}

function chooseBuilder(env: NodeJS.ProcessEnv): Builder {
  const chosen = env.IMAGE_BUILDER?.trim();
  if (chosen === 'buildah' || chosen === 'podman' || chosen === 'docker') {
    return chosen;
  }
  for (const candidate of ['buildah', 'podman', 'docker'] as Builder[]) {
    if (onPath(candidate)) {
      return candidate;
    }
  }
  throw new Error('No image builder: install Buildah or Podman (or Docker), or set IMAGE_BUILDER.');
}

/** The runtime that runs what the builder built: Buildah's images live in Podman's storage. */
function runtimeFor(builder: Builder): 'podman' | 'docker' {
  return builder === 'docker' ? 'docker' : 'podman';
}

function readManifest(root: string): ImageManifest {
  const path = join(root, IMAGE_MANIFEST_PATH);
  if (!existsSync(path)) {
    throw new Error(`${IMAGE_MANIFEST_PATH} is missing: run "npx projen" first.`);
  }
  return JSON.parse(readFileSync(path, 'utf8')) as ImageManifest;
}

function values(argv: string[], flag: string): string[] {
  const out: string[] = [];
  argv.forEach((a, i) => {
    if (a === flag && argv[i + 1] !== undefined) {
      out.push(argv[i + 1]);
    }
  });
  return out;
}

function selected(manifest: ImageManifest, argv: string[]): ImageManifestEntry[] {
  const names = values(argv, '--image');
  if (names.length === 0) {
    return manifest.images;
  }
  return names.map((name) => {
    const image = manifest.images.find((i) => i.imageName === name);
    if (!image) {
      throw new Error(`No image "${name}" (images: ${manifest.images.map((i) => i.imageName).join(', ')}).`);
    }
    return image;
  });
}

function must(r: { status: number }, what: string): void {
  if (r.status !== 0) {
    throw new Error(`${what} failed (exit ${r.status}).`);
  }
}

/** Entry point; see the file comment. */
export function main(argv: string[], env: NodeJS.ProcessEnv, root = process.cwd(), run: Runner = defaultRunner): void {
  const [command, ...rest] = argv;
  const manifest = readManifest(root);
  const images = selected(manifest, rest);
  const out = join(root, IMAGE_OUTPUT_DIR);
  const version = env.VERSION?.trim() || '0.0.0';
  if (!VERSION.test(version)) {
    throw new Error(`VERSION "${version}" is not a version like 1.2.3.`);
  }

  switch (command) {
    case 'build': {
      const builder = chooseBuilder(env);
      mkdirSync(out, { recursive: true });
      for (const image of images) {
        console.log(`Building ${image.imageName} (${version}, ${image.platform}) with ${builder}`);
        must(run(builder, buildArgs(builder, image, version, rest.includes('--pull'))), `Building ${image.imageName}`);
        // Trivy reads an OCI layout directory or a docker-save tar, not an OCI archive.
        const saved = builder === 'docker' ? `${image.imageName}.tar` : image.imageName;
        const path = join(out, saved);
        rmSync(path, { recursive: true, force: true });
        const save = builder === 'buildah'
          ? run('buildah', ['push', '--quiet', localTag(image.imageName), `oci:${path}`])
          : builder === 'podman'
            ? run('podman', ['save', '--quiet', '--format', 'oci-dir', '-o', path, localTag(image.imageName)])
            : run('docker', ['save', '-o', path, localTag(image.imageName)]);
        must(save, `Saving ${image.imageName}`);
        writeFileSync(join(out, `${image.imageName}.json`), JSON.stringify({ builder, saved }));
      }
      break;
    }
    case 'smoke': {
      for (const image of images) {
        const runtime = runtimeFor(built(out, image.imageName).builder);
        for (const test of image.smokeTest) {
          console.log(`Smoke test ${image.imageName}: ${test}`);
          must(run(runtime, ['run', '--rm', '--entrypoint', '/bin/sh', localTag(image.imageName), '-c', test]), `"${test}" in ${image.imageName}`);
        }
        if (image.smokeTest.length === 0) {
          console.log(`${image.imageName} has no smoke test`);
        }
      }
      break;
    }
    case 'scan': {
      const gate = rest.includes('--gate');
      const ref = values(rest, '--ref')[0];
      const ignoreFile = existsSync(join(root, TRIVY_IGNORE_FILE)) ? join(root, TRIVY_IGNORE_FILE) : undefined;
      mkdirSync(out, { recursive: true });
      for (const image of images) {
        const base = join(out, `${image.imageName}-trivy`);
        const target = ref ? { ref } : { input: join(out, built(out, image.imageName).saved) };
        console.log(`Scanning ${image.imageName}${gate ? ' (fails on a fixable critical)' : ''}`);
        const r = run('trivy', trivyArgs(target, gate ? 'gate' : 'report', base, ignoreFile));
        if (gate) {
          if (r.status === TRIVY_FINDING_EXIT) {
            throw new Error(`${image.imageName} has a fixable critical vulnerability (above). Update the base image, or record an accepted risk with an expiry in ${TRIVY_IGNORE_FILE}.`);
          }
          must(r, `Scanning ${image.imageName}`);
        } else {
          must(r, `Scanning ${image.imageName}`);
          must(run('trivy', ['convert', '--format', 'sarif', '--output', `${base}.sarif`, `${base}.json`], { quiet: true }), 'Writing SARIF');
          must(run('trivy', ['convert', '--format', 'table', '--scanners', 'vuln', `${base}.json`]), 'Printing the findings');
        }
      }
      break;
    }
    case 'check-tags': {
      const owner = required(env, 'IMAGE_OWNER');
      const tags = checkedTags(rest);
      for (const image of images) {
        for (const tag of tags) {
          const ref = `${repositoryOf(owner, image.imageName)}:${tag}`;
          if (tagExists(run, ref)) {
            throw new Error(`${ref} already exists. A version tag is never overwritten: release the next version.`);
          }
          console.log(`${ref} is free`);
        }
      }
      break;
    }
    case 'publish': {
      if (images.length !== 1 || values(rest, '--image').length !== 1) {
        throw new Error('publish takes exactly one --image.');
      }
      const image = images[0];
      const saved = built(out, image.imageName);
      if (saved.builder === 'docker') {
        throw new Error('publish needs an image built with Buildah or Podman.');
      }
      const repository = repositoryOf(required(env, 'IMAGE_OWNER'), image.imageName);
      const digest = publish(run, {
        layout: join(out, saved.saved),
        repository,
        commitTag: commitTag(required(env, 'GITHUB_SHA')),
        tags: checkedTags(rest),
        digestFile: join(out, `${image.imageName}.digest`),
      });
      console.log(`${repository}@${digest}`);
      if (env.GITHUB_OUTPUT) {
        appendFileSync(env.GITHUB_OUTPUT, `digest=${digest}\nimage=${repository}\n`);
      }
      break;
    }
    default:
      throw new Error('Usage: image-tool.js build|smoke|scan|check-tags|publish [--image <n>] ...');
  }
}

/** What `build` recorded: the builder, and the saved image under `dist/images/`. */
function built(out: string, imageName: string): { builder: Builder; saved: string } {
  const path = join(out, `${imageName}.json`);
  if (!existsSync(path)) {
    throw new Error(`${imageName} is not built: run "npx projen image:build" first.`);
  }
  return JSON.parse(readFileSync(path, 'utf8')) as { builder: Builder; saved: string };
}

function checkedTags(argv: string[]): string[] {
  const tags = values(argv, '--tag');
  for (const tag of tags) {
    if (!TAG.test(tag) || tag === 'latest' || tag.startsWith('sha-')) {
      throw new Error(`"${tag}" is not a release tag (no latest, no sha-, at most 128 of A-Za-z0-9_.-).`);
    }
  }
  return tags;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is not set.`);
  }
  return value;
}

if (require.main === module) {
  try {
    main(process.argv.slice(2), process.env);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
