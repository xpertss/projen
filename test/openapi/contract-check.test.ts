import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkBreakingMarker,
  checkProtocolVersion,
  classifyChanges,
  main,
  renderReleaseNotes,
} from '../../src/openapi/contract-check';

describe('classifyChanges', () => {
  test('no changes, other changes, and an error-level change', () => {
    expect(classifyChanges([])).toBe('none');
    expect(classifyChanges([{ id: 'endpoint-added', level: 1 }, { id: 'x', level: 2 }])).toBe('additive');
    expect(classifyChanges([{ id: 'endpoint-added', level: 1 }, { id: 'response-property-removed', level: 3 }])).toBe('breaking');
  });

  test('a change of info.version alone is not an API change (oasdiff reports it)', () => {
    expect(classifyChanges([{ id: 'api-version-changed', level: 1 }])).toBe('none');
    expect(classifyChanges([{ id: 'api-version-changed', level: 1 }, { id: 'endpoint-added', level: 1 }])).toBe('additive');
  });

  test('accepts the level as a name too', () => {
    expect(classifyChanges([{ id: 'x', level: 'ERR' }])).toBe('breaking');
    expect(classifyChanges([{ id: 'x', level: 'error' }])).toBe('breaking');
    expect(classifyChanges([{ id: 'x', level: 'WARN' }])).toBe('additive');
  });
});

describe('checkProtocolVersion', () => {
  test('an additive change without a minor bump fails', () => {
    expect(checkProtocolVersion('runner', 'additive', '1.3.0', '1.3.0')).toMatch(/at least a new minor.*expected 1\.4\.0/);
    expect(checkProtocolVersion('runner', 'additive', '1.3.0', '1.3.1')).toMatch(/at least a new minor/);
  });

  test('an additive change with a minor (or major) bump passes', () => {
    expect(checkProtocolVersion('runner', 'additive', '1.3.0', '1.4.0')).toBeUndefined();
    expect(checkProtocolVersion('runner', 'additive', '1.3.0', '2.0.0')).toBeUndefined();
  });

  test('a breaking change without a major bump fails', () => {
    expect(checkProtocolVersion('runner', 'breaking', '1.3.0', '1.4.0')).toMatch(/breaking.*new major.*expected 2\.0\.0/);
  });

  test('a breaking change with a major bump passes', () => {
    expect(checkProtocolVersion('runner', 'breaking', '1.3.0', '2.0.0')).toBeUndefined();
  });

  test('an unchanged spec passes, whatever its version', () => {
    expect(checkProtocolVersion('job', 'none', '1.0.0', '1.0.0')).toBeUndefined();
  });

  test('a version that goes down, or is not a version, fails', () => {
    expect(checkProtocolVersion('job', 'additive', '2.1.0', '1.9.0')).toMatch(/went down, from 2\.1\.0 to 1\.9\.0/);
    expect(checkProtocolVersion('job', 'none', '1.0.0', 'v1')).toMatch(/not a version/);
  });
});

describe('checkBreakingMarker', () => {
  test('a breaking change needs a marker; no breaking change needs none', () => {
    expect(checkBreakingMarker(['public'], false)).toMatch(/Breaking change in public.*feat!:/);
    expect(checkBreakingMarker(['public'], true)).toBeUndefined();
    expect(checkBreakingMarker([], false)).toBeUndefined();
  });
});

describe('renderReleaseNotes', () => {
  test('commits grouped by scope, specs first, Other last; protocol versions with what changed', () => {
    const notes = renderReleaseNotes(
      [
        { hash: 'a1', subject: 'fix: tidy', body: '' },
        { hash: 'b2', subject: 'feat(runner): add lease renewal', body: '' },
        { hash: 'c3', subject: 'chore(release): v1.2.0', body: '' },
        { hash: 'd4', subject: 'feat(public)!: drop v0 paths', body: '' },
        { hash: 'e5', subject: 'docs(build): explain', body: '' },
        { hash: 'f6', subject: 'unprefixed', body: '' },
      ],
      [
        { name: 'public', version: '2.0.0', previous: '1.4.0' },
        { name: 'runner', version: '1.3.0', previous: '1.2.0' },
        { name: 'job', version: '1.0.0', previous: '1.0.0' },
        { name: 'events', version: '0.1.0' },
      ],
    );
    expect(notes).toBe([
      '### public', '', '- feat(public)!: drop v0 paths (d4)', '',
      '### runner', '', '- feat(runner): add lease renewal (b2)', '',
      '### build', '', '- docs(build): explain (e5)', '',
      '### Other', '', '- fix: tidy (a1)', '- unprefixed (f6)', '',
      '### Protocol versions', '',
      '| Spec | Version | Change |',
      '|---|---|---|',
      '| public | 2.0.0 | changed (was 1.4.0) |',
      '| runner | 1.3.0 | changed (was 1.2.0) |',
      '| job | 1.0.0 |  |',
      '| events | 0.1.0 | new |',
      '',
    ].join('\n'));
  });
});

// The script end to end, in a throwaway git repo, with a stand-in `oasdiff`
// that prints the changelog JSON from FAKE_OASDIFF_OUT.
describe('main', () => {
  const cwd = process.cwd();
  let repo: string;
  let fake: string;

  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  const writeSpec = (version: string) => {
    mkdirSync(join(repo, 'specs/runner'), { recursive: true });
    writeFileSync(join(repo, 'specs/runner/openapi.yaml'), `openapi: 3.1.0\ninfo:\n  title: Runner\n  version: ${version}\npaths: {}\n`);
  };
  const commit = (subject: string) => {
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', subject);
  };
  const run = (args: string[], env: Record<string, string> = {}, changes: unknown[] = []) => {
    writeFileSync(join(repo, '.oasdiff-out.json'), JSON.stringify(changes));
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      return { code: main(args, { ...process.env, OASDIFF: fake, FAKE_OASDIFF_OUT: join(repo, '.oasdiff-out.json'), ...env }), errors: spy.mock.calls.map((c) => String(c[0])) };
    } finally {
      spy.mockRestore();
      log.mockRestore();
    }
  };
  const SPEC = ['--spec', 'runner=specs/runner/openapi.yaml'];

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'contract-check-'));
    fake = join(repo, '.fake-oasdiff.sh');
    writeFileSync(fake, '#!/bin/sh\ncat "$FAKE_OASDIFF_OUT"\n');
    chmodSync(fake, 0o755);
    git('init', '-q');
    writeFileSync(join(repo, '.gitignore'), '.fake-oasdiff.sh\n.oasdiff-out.json\n');
    writeSpec('1.0.0');
    commit('feat: first');
    git('tag', 'v1.0.0');
    process.chdir(repo);
  });

  afterEach(() => {
    process.chdir(cwd);
    rmSync(repo, { recursive: true, force: true });
  });

  test('an additive change needs the minor bump', () => {
    writeSpec('1.0.0');
    commit('feat(runner): add an endpoint');
    expect(run(['check', ...SPEC], {}, [{ id: 'endpoint-added', level: 1 }]).code).toBe(1);

    writeSpec('1.1.0');
    commit('feat(runner): bump the protocol version');
    expect(run(['check', ...SPEC], {}, [{ id: 'endpoint-added', level: 1 }]).code).toBe(0);
  });

  test('a breaking change needs the major bump and a breaking PR title', () => {
    writeSpec('2.0.0');
    commit('feat(runner): drop an endpoint');
    const unmarked = run(['check', ...SPEC], { PR_TITLE: 'feat(runner): drop an endpoint', BASE_SHA: 'v1.0.0' }, [{ id: 'endpoint-removed', level: 3 }]);
    expect(unmarked.code).toBe(1);
    expect(unmarked.errors.join('\n')).toMatch(/nothing in this release is marked breaking/);

    const marked = run(['check', ...SPEC], { PR_TITLE: 'feat(runner)!: drop an endpoint', BASE_SHA: 'v1.0.0' }, [{ id: 'endpoint-removed', level: 3 }]);
    expect(marked.code).toBe(0);
  });

  test('a breaking commit already merged since the tag carries a later PR', () => {
    writeSpec('2.0.0');
    commit('feat(runner)!: drop an endpoint');
    const base = git('rev-parse', 'HEAD').trim();
    const later = run(['check', ...SPEC], { PR_TITLE: 'fix: typo', BASE_SHA: base }, [{ id: 'endpoint-removed', level: 3 }]);
    expect(later.code).toBe(0);
  });

  test('--no-breaking-gate keeps only the protocol-version rule', () => {
    writeSpec('2.0.0');
    commit('feat(runner): drop an endpoint');
    expect(run(['check', ...SPEC, '--no-breaking-gate'], {}, [{ id: 'endpoint-removed', level: 3 }]).code).toBe(0);
  });

  test('a spec new since the tag is not compared', () => {
    mkdirSync(join(repo, 'specs/job'), { recursive: true });
    writeFileSync(join(repo, 'specs/job/openapi.yaml'), 'openapi: 3.1.0\ninfo:\n  title: Job\n  version: 0.1.0\npaths: {}\n');
    commit('feat(job): add the job spec');
    expect(run(['check', ...SPEC, '--spec', 'job=specs/job/openapi.yaml']).code).toBe(0);
  });

  test('release-notes writes the commits and the versions', () => {
    writeSpec('1.1.0');
    commit('feat(runner): add an endpoint');
    const notesFile = join(repo, 'notes.md');
    run(['release-notes', ...SPEC], { NOTES_FILE: notesFile });
    const notes = readFileSync(notesFile, 'utf8');
    expect(notes).toMatch(/### runner\n\n- feat\(runner\): add an endpoint \([0-9a-f]+\)/);
    expect(notes).toContain('| runner | 1.1.0 | changed (was 1.0.0) |');
  });

  test('no tag yet: nothing to compare', () => {
    git('tag', '-d', 'v1.0.0');
    expect(run(['check', ...SPEC]).code).toBe(0);
  });
});
