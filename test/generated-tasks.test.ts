import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { synthSnapshot } from './util';
import { VARIANTS } from './variants';

/**
 * projen runs a task's `exec` lines in its own cross-platform shell since
 * 0.105, not in `sh`, and that shell knows only part of the POSIX syntax. So
 * every generated line is run in both, with stubs in place of the real
 * commands, and must call the same commands with the same arguments.
 */
const PROJEN_CLI = join(__dirname, '..', 'node_modules', 'projen', 'bin', 'projen');
const STUBBED = ['curl', 'docker', 'git', 'mktemp', 'mvn', 'node', 'npx', 'sha256sum', 'shellcheck', 'sudo', 'tar'];

const STUB = [
  '#!/bin/sh',
  'name="${0##*/}"',
  'if [ "$name" = mktemp ]; then echo "$STUB_TMP"; exit 0; fi',
  '{ printf "%s" "$name"; for a in "$@"; do printf " <%s>" "$a"; done; echo; } >> "$STUB_LOG"',
  // the checksum is on stdin
  'if [ "$name" = sha256sum ]; then { printf "stdin: "; cat; } >> "$STUB_LOG"; fi',
  'if [ "$name" = "$STUB_FAIL" ]; then exit 3; fi',
  'exit 0',
  '',
].join('\n');

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'generated-tasks-'));
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'tmp'));
  // `tar` is a stub, so what it would unpack is there from the start
  for (const path of [...STUBBED.map((name) => join('bin', name)), join('tmp', 'actionlint')]) {
    writeFileSync(join(dir, path), STUB);
    chmodSync(join(dir, path), 0o755);
  }
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Every distinct `exec` line that leaves a shell something to interpret, with the first task it comes from. */
function execLines(): [string, string][] {
  const lines = new Map<string, string>();
  for (const [variant, create] of Object.entries(VARIANTS)) {
    const tasks: Record<string, any> = synthSnapshot(create())['.projen/tasks.json'].tasks;
    for (const task of Object.values(tasks)) {
      for (const step of task.steps ?? []) {
        const plainWords = /^[\w@.,:=/ -]*$/.test(step.exec ?? '');
        if (!plainWords && !step.shell && !task.shell && !lines.has(step.exec)) {
          lines.set(step.exec, `${variant}: ${task.name}`);
        }
      }
    }
  }
  return [...lines].map(([line, from]) => [from, line]);
}

function run(line: string, shell: 'sh' | 'projen', failing = '') {
  const cwd = mkdtempSync(join(dir, 'run-'));
  for (const file of ['.github/workflows/a.yml', '.github/workflows/b.yml', 'scripts/run it.sh', 'node_modules/skip.sh']) {
    mkdirSync(join(cwd, dirname(file)), { recursive: true });
    writeFileSync(join(cwd, file), '');
  }
  mkdirSync(join(cwd, '.projen'));
  writeFileSync(join(cwd, '.projen', 'tasks.json'), JSON.stringify({ tasks: { t: { name: 't', steps: [{ exec: line }] } } }));
  const log = join(cwd, 'log');
  const env = {
    // only the stubs and the system's tools, so nothing real is run by mistake
    PATH: [join(dir, 'bin'), '/usr/bin', '/bin'].join(delimiter),
    HOME: dir,
    STUB_LOG: log,
    STUB_TMP: join(dir, 'tmp'),
    STUB_FAIL: failing,
    BRANCH: 'main',
    GITHUB_REPOSITORY: 'acme/acme',
    HEAD_COMMIT: 'abc123',
    DOCKER_USERNAME: 'acme-user',
    IMAGE_NAME: 'acme',
    IMAGE_TAG: '1.2.3',
    LATEST_TAG: 'v1.0.0',
  };
  const result = shell === 'sh'
    ? spawnSync('/bin/sh', ['-c', line], { cwd, env, encoding: 'utf-8' })
    : spawnSync(process.execPath, [PROJEN_CLI, 't'], { cwd, env, encoding: 'utf-8' });
  return {
    error: result.status === 0 ? undefined : result.stderr,
    calls: existsSync(log) ? readFileSync(log, 'utf-8').split('\n') : [],
  };
}

const LINES = execLines();

// `sh` is the reference, and Windows has none.
const onPosix = process.platform === 'win32' ? describe.skip : describe;

onPosix('generated task steps', () => {
  test.each(LINES)('%s runs in the projen shell as in sh: %s', (_from, line) => {
    const expected = run(line, 'sh');
    expect(expected.error).toBeUndefined();
    expect(run(line, 'projen')).toEqual(expected);
  });

  test('actionlint does not run when its checksum is wrong', () => {
    const [, line] = LINES.find(([, l]) => l.includes('sha256sum'))!;
    const { calls, error } = run(line, 'projen', 'sha256sum');
    expect(error).toBeDefined();
    expect(calls.join('\n')).toContain('sha256sum <-c>');
    expect(calls.join('\n')).not.toMatch(/^(tar|actionlint)/m);
  });
});

test('no task step holds a GitHub expression, which only a workflow evaluates', () => {
  expect(LINES.filter(([, line]) => line.includes('${{'))).toEqual([]);
});
