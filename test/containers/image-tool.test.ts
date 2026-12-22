import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ImageManifestEntry,
  Runner,
  buildArgs,
  commitTag,
  main,
  publish,
  repositoryOf,
  tagExists,
  trivyArgs,
} from '../../src/containers/image-tool';

// the script the image:* tasks run. The registry calls go through a fake
// runner here; the real tools run in the scratch-repo verification.

const IMAGE: ImageManifestEntry = {
  imageName: 'job-base',
  containerfile: 'images/Containerfile',
  context: 'images',
  platform: 'linux/amd64',
  smokeTest: ['git --version'],
  buildArgs: { BASE: 'ubi10' },
};

const DIGEST = `sha256:${'a'.repeat(64)}`;

/** A fake runner: answers by the first matching rule, and records every call. */
function fake(rules: Array<[RegExp, { status?: number; stdout?: string; stderr?: string }]>) {
  const calls: string[] = [];
  const run: Runner = (cmd, args) => {
    const line = [cmd, ...args].join(' ');
    calls.push(line);
    const rule = rules.find(([re]) => re.test(line));
    return { status: rule?.[1].status ?? 0, stdout: rule?.[1].stdout ?? '', stderr: rule?.[1].stderr ?? '' };
  };
  return { run, calls };
}

describe('names and arguments', () => {
  test('the repository is ghcr.io/<owner>/<image>, lowercase', () => {
    expect(repositoryOf('XpertSS', 'job-base')).toBe('ghcr.io/xpertss/job-base');
  });

  test('the commit tag is sha-<7 characters>', () => {
    expect(commitTag('0123456789abcdef0123456789abcdef01234567')).toBe('sha-0123456');
    expect(() => commitTag('main')).toThrow(/not a commit/);
  });

  test('build passes the platform, the Containerfile, VERSION and the build args', () => {
    expect(buildArgs('buildah', IMAGE, '1.2.3', true)).toEqual([
      'build', '--platform', 'linux/amd64', '-f', 'images/Containerfile', '-t', 'localhost/job-base:build',
      '--build-arg', 'VERSION=1.2.3', '--build-arg', 'BASE=ubi10', '--pull=always', 'images',
    ]);
    expect(buildArgs('docker', IMAGE, '0.0.0', true)).toContain('--pull');
    expect(buildArgs('podman', IMAGE, '0.0.0', false)).not.toContain('--pull=always');
  });

  test('the gate fails on fixable criticals only; the report never fails', () => {
    const gate = trivyArgs({ input: 'x.tar' }, 'gate', 'out', '.trivyignore.yaml');
    expect(gate).toEqual(expect.arrayContaining(['--severity', 'CRITICAL', '--ignore-unfixed', '--exit-code', '3']));
    expect(gate.slice(gate.indexOf('--ignorefile'), gate.indexOf('--ignorefile') + 2)).toEqual(['--ignorefile', '.trivyignore.yaml']);
    expect(gate.slice(-2)).toEqual(['--input', 'x.tar']);
    const report = trivyArgs({ ref: 'ghcr.io/o/i@sha256:x' }, 'report', 'out');
    expect(report).toEqual(expect.arrayContaining(['--exit-code', '0', '--format', 'json', '--output', 'out.json']));
    expect(report).not.toContain('--severity');
    expect(report[report.length - 1]).toBe('ghcr.io/o/i@sha256:x');
  });
});

describe('tagExists', () => {
  test('a manifest is a tag; a missing one, or a denial, is not; anything else is an error', () => {
    expect(tagExists(fake([[/./, { status: 0 }]]).run, 'r:t')).toBe(true);
    expect(tagExists(fake([[/./, { status: 1, stderr: 'manifest unknown' }]]).run, 'r:t')).toBe(false);
    expect(tagExists(fake([[/./, { status: 1, stderr: 'denied: requested access to the resource is denied' }]]).run, 'r:t')).toBe(false);
    expect(() => tagExists(fake([[/./, { status: 1, stderr: 'dial tcp: i/o timeout' }]]).run, 'r:t')).toThrow(/Cannot tell/);
  });
});

describe('publish (digest first, D4)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'publish-'));
    writeFileSync(join(dir, 'digest'), `${DIGEST}\n`);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const options = () => ({
    layout: join(dir, 'job-base'),
    repository: 'ghcr.io/xpertss/job-base',
    commitTag: 'sha-0123456',
    tags: ['1.2.3'],
    digestFile: join(dir, 'digest'),
  });

  test('checks the tag, pushes the commit tag, checks an anonymous pull, then tags and verifies', () => {
    const { run, calls } = fake([
      [/inspect --raw docker:\/\/ghcr.io\/xpertss\/job-base:1.2.3/, { status: 1, stderr: 'manifest unknown' }],
      [/inspect --format/, { stdout: `${DIGEST}\n` }],
    ]);
    expect(publish(run, options())).toBe(DIGEST);
    expect(calls).toEqual([
      'skopeo inspect --raw docker://ghcr.io/xpertss/job-base:1.2.3',
      `skopeo copy --digestfile ${join(dir, 'digest')} oci:${join(dir, 'job-base')} docker://ghcr.io/xpertss/job-base:sha-0123456`,
      `skopeo inspect --no-creds --raw docker://ghcr.io/xpertss/job-base@${DIGEST}`,
      `skopeo copy --preserve-digests --all docker://ghcr.io/xpertss/job-base@${DIGEST} docker://ghcr.io/xpertss/job-base:1.2.3`,
      'skopeo inspect --format {{.Digest}} docker://ghcr.io/xpertss/job-base:1.2.3',
    ]);
  });

  test('refuses an existing version tag before pushing anything', () => {
    const { run, calls } = fake([[/inspect --raw/, { status: 0 }]]);
    expect(() => publish(run, options())).toThrow(/already exists. A version tag is never overwritten/);
    expect(calls.some((c) => c.includes('copy'))).toBe(false);
  });

  test('a private package fails after the digest push and before any version tag', () => {
    const { run, calls } = fake([
      [/inspect --raw docker:\/\/ghcr.io\/xpertss\/job-base:1.2.3/, { status: 1, stderr: 'manifest unknown' }],
      [/--no-creds/, { status: 1, stderr: 'unauthorized' }],
    ]);
    expect(() => publish(run, options())).toThrow(/not public. Make ghcr.io\/xpertss\/job-base public.*Nothing was tagged/);
    expect(calls.filter((c) => c.includes(':1.2.3') && c.includes('copy'))).toEqual([]);
  });

  test('fails when a tag does not point at the pushed digest', () => {
    const { run } = fake([
      [/inspect --raw docker:\/\/ghcr.io\/xpertss\/job-base:1.2.3/, { status: 1, stderr: 'manifest unknown' }],
      [/inspect --format/, { stdout: `sha256:${'b'.repeat(64)}` }],
    ]);
    expect(() => publish(run, options())).toThrow(/does not point at/);
  });
});

describe('main', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'image-main-'));
    mkdirSync(join(root, '.projen'));
    writeFileSync(join(root, '.projen', 'images.json'), JSON.stringify({ images: [IMAGE] }));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('builds with the chosen builder and saves an OCI layout directory, which the scan reads', () => {
    const { run, calls } = fake([]);
    main(['build', '--pull'], { IMAGE_BUILDER: 'buildah', VERSION: '1.2.3' }, root, run);
    expect(calls[0]).toMatch(/^buildah build --platform linux\/amd64 .* --pull=always images$/);
    expect(calls[1]).toBe(`buildah push --quiet localhost/job-base:build oci:${join(root, 'dist/images/job-base')}`);
    const podman = fake([]);
    main(['build'], { IMAGE_BUILDER: 'podman' }, root, podman.run);
    expect(podman.calls[1]).toBe(`podman save --quiet --format oci-dir -o ${join(root, 'dist/images/job-base')} localhost/job-base:build`);
    const scan = fake([]);
    main(['scan'], {}, root, scan.run);
    expect(scan.calls[0].endsWith(`--input ${join(root, 'dist/images/job-base')}`)).toBe(true);
    const docker = fake([]);
    main(['build'], { IMAGE_BUILDER: 'docker' }, root, docker.run);
    expect(docker.calls[1]).toBe(`docker save -o ${join(root, 'dist/images/job-base.tar')} localhost/job-base:build`);
  });

  test('smoke-tests with Podman for a Buildah build, through /bin/sh -c', () => {
    const { run } = fake([]);
    main(['build'], { IMAGE_BUILDER: 'buildah' }, root, run);
    const smoke = fake([]);
    main(['smoke'], {}, root, smoke.run);
    expect(smoke.calls).toEqual(['podman run --rm --entrypoint /bin/sh localhost/job-base:build -c git --version']);
  });

  test('a failed smoke test fails, and so does a gate scan with a fixable critical', () => {
    main(['build'], { IMAGE_BUILDER: 'podman' }, root, fake([]).run);
    expect(() => main(['smoke'], {}, root, fake([[/run --rm/, { status: 1 }]]).run)).toThrow(/git --version/);
    expect(() => main(['scan', '--gate'], {}, root, fake([[/trivy/, { status: 3 }]]).run)).toThrow(/fixable critical/);
  });

  test('a scan that cannot run is an error, not a finding', () => {
    main(['build'], { IMAGE_BUILDER: 'podman' }, root, fake([]).run);
    let error: Error | undefined;
    try {
      main(['scan', '--gate'], {}, root, fake([[/trivy/, { status: 1 }]]).run);
    } catch (e) {
      error = e as Error;
    }
    expect(error?.message).toBe('Scanning job-base failed (exit 1).');
  });

  test('a report scan writes SARIF and never fails on findings', () => {
    main(['build'], { IMAGE_BUILDER: 'podman' }, root, fake([]).run);
    const { run, calls } = fake([]);
    main(['scan'], {}, root, run);
    expect(calls.some((c) => c.startsWith('trivy convert --format sarif'))).toBe(true);
  });

  test('honors .trivyignore.yaml', () => {
    main(['build'], { IMAGE_BUILDER: 'podman' }, root, fake([]).run);
    writeFileSync(join(root, '.trivyignore.yaml'), 'vulnerabilities: []\n');
    const { run, calls } = fake([]);
    main(['scan', '--gate'], {}, root, run);
    expect(calls[0]).toContain(`--ignorefile ${join(root, '.trivyignore.yaml')}`);
  });

  test('refuses latest and sha- tags, an unbuilt or Docker-built image, and a bad VERSION', () => {
    const env = { IMAGE_OWNER: 'xpertss', GITHUB_SHA: '0123456789abcdef' };
    expect(() => main(['check-tags', '--tag', 'latest'], env, root, fake([]).run)).toThrow(/not a release tag/);
    expect(() => main(['check-tags', '--tag', 'sha-abc'], env, root, fake([]).run)).toThrow(/not a release tag/);
    expect(() => main(['publish', '--image', 'job-base', '--tag', '1.0.0'], env, root, fake([]).run)).toThrow(/not built/);
    main(['build'], { IMAGE_BUILDER: 'docker' }, root, fake([]).run);
    expect(() => main(['publish', '--image', 'job-base', '--tag', '1.0.0'], env, root, fake([]).run)).toThrow(/Buildah or Podman/);
    expect(() => main(['build'], { IMAGE_BUILDER: 'podman', VERSION: '1.0; rm -rf /' }, root, fake([]).run)).toThrow(/not a version/);
    expect(() => main(['build', '--image', 'nope'], {}, root, fake([]).run)).toThrow(/No image "nope"/);
  });

  test('publish writes the digest and image to GITHUB_OUTPUT', () => {
    main(['build'], { IMAGE_BUILDER: 'podman' }, root, fake([]).run);
    writeFileSync(join(root, 'dist/images/job-base.digest'), DIGEST);
    const output = join(root, 'out.txt');
    const { run } = fake([
      [/inspect --raw docker:\/\/ghcr.io\/xpertss\/job-base:1.0.0/, { status: 1, stderr: 'manifest unknown' }],
      [/inspect --format/, { stdout: DIGEST }],
    ]);
    main(['publish', '--image', 'job-base', '--tag', '1.0.0'], { IMAGE_OWNER: 'xpertss', GITHUB_SHA: '0123456789abcdef', GITHUB_OUTPUT: output }, root, run);
    expect(readFileSync(output, 'utf8')).toBe(`digest=${DIGEST}\nimage=ghcr.io/xpertss/job-base\n`);
  });
});
