import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { NativeImageManifest, buildCommand, main } from '../../src/packaging/native-image-tool';

const MANIFEST: NativeImageManifest = {
  imageName: 'acme',
  mainClass: 'com.example.Main',
  artifactId: 'acme',
  arches: ['x86_64'],
  args: ['--static', '--libc=musl'],
  smokeTest: ['--version'],
  builder: 'example.org/graalvm@sha256:0',
};
const ENV = { NATIVE_CONTAINER_RUNTIME: 'podman' };

let root: string;
const write = (path: string, text = '') => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const calls: string[][] = [];
const record = (_cmd: string, args: string[]) => { calls.push(args); };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'native-image-'));
  calls.length = 0;
  write('.projen/native-image.json', JSON.stringify(MANIFEST));
  write('target/acme-1.2.3.jar');
  write('target/native/lib/b.jar');
  write('target/native/lib/a.jar');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test('builds from the jar and its dependencies, with the main class last', () => {
  const args = buildCommand(root, MANIFEST, 'x86_64', true);
  expect(args.slice(args.indexOf(MANIFEST.builder) + 1)).toEqual([
    '-cp', '/work/target/acme-1.2.3.jar:/work/target/native/lib/a.jar:/work/target/native/lib/b.jar',
    '-o', '/out/acme-linux-x86_64',
    '--static', '--libc=musl',
    'com.example.Main',
  ]);
  expect(args.join(' ')).toContain('--platform linux/amd64');
  expect(args).not.toContain('--user');
  expect(buildCommand(root, MANIFEST, 'x86_64', false)).toContain('--user');
});

test('the sources and javadoc jars are not the jar; two candidates or none is an error', () => {
  write('target/acme-1.2.3-sources.jar');
  expect(() => buildCommand(root, MANIFEST, 'x86_64', true)).not.toThrow();
  write('target/acme-1.2.4.jar');
  expect(() => buildCommand(root, MANIFEST, 'x86_64', true)).toThrow(/found 2/);
  rmSync(join(root, 'target'), { recursive: true });
  expect(() => buildCommand(root, MANIFEST, 'x86_64', true)).toThrow(/found 0/);
});

test('build replaces an old executable, and fails when native-image wrote none', () => {
  write('dist/native/acme-linux-x86_64', 'old');
  expect(() => main(['build'], ENV, root, record)).toThrow(/is not built/);
  main(['build'], ENV, root, () => write('dist/native/acme-linux-x86_64', 'new'));
  expect(statSync(join(root, 'dist/native/acme-linux-x86_64')).mode & 0o111).toBeTruthy(); // eslint-disable-line no-bitwise
});

test('a static executable is smoke-tested in an image that holds nothing else', () => {
  write('dist/native/acme-linux-x86_64', 'binary');
  let containerfile = '';
  main(['smoke'], ENV, root, (cmd, args) => {
    record(cmd, args);
    if (args[0] === 'build') {
      containerfile = readFileSync(args[args.indexOf('-f') + 1], 'utf8');
    }
  });
  expect(containerfile).toBe('FROM scratch\nCOPY app /app\nENTRYPOINT ["/app"]\n');
  expect(calls[1]).toEqual(['run', '--rm', '--platform', 'linux/amd64', 'localhost/acme-native-smoke:x86_64', '--version']);
  expect(existsSync(join(root, 'dist/native/smoke'))).toBe(false);
});

test('another linkage is smoke-tested in the manifest\'s image', () => {
  write('.projen/native-image.json', JSON.stringify({ ...MANIFEST, smokeImage: 'example.org/el9' }));
  write('dist/native/acme-linux-x86_64', 'binary');
  main(['smoke'], ENV, root, record);
  expect(calls).toHaveLength(1);
  expect(calls[0].slice(-4)).toEqual(['--entrypoint', '/native/acme-linux-x86_64', 'example.org/el9', '--version']);
});

test('a failing smoke test fails the task', () => {
  write('dist/native/acme-linux-x86_64', 'binary');
  const fail = () => { throw Object.assign(new Error('x'), { status: 7 }); };
  expect(() => main(['smoke'], ENV, root, fail)).toThrow(/failed \(exit 7\)/);
});

test('the checksums include the signed RPMs\' own lines', () => {
  const sum = '9a3a45d01531a20e89ac6ae10b0b0beb0492acd7216a368aa062d1a5fecaf9cd';
  write('dist/native/acme-linux-x86_64', 'binary');
  main(['checksums'], ENV, root, record);
  expect(readFileSync(join(root, 'dist/native/SHA256SUMS'), 'utf8')).toBe(`${sum}  acme-linux-x86_64\n`);
  write('dist/rpm/SHA256SUMS', 'abc  acme.rpm\n');
  main(['checksums'], ENV, root, record);
  expect(readFileSync(join(root, 'dist/native/SHA256SUMS'), 'utf8')).toBe(`abc  acme.rpm\n${sum}  acme-linux-x86_64\n`);
});

test('an architecture that is not configured is refused', () => {
  expect(() => main(['build', '--arch', 'aarch64'], ENV, root, record)).toThrow(/not built here/);
});
