/**
 * F052 - the internal `OrgGitHubProject` base and the convention helpers.
 *
 * `GitHubActionProject`'s own suite proves the rebase kept its output; this
 * suite covers the base as the future types (F050, F053) will see it: a
 * concrete subclass with no hooks overridden, and with each hook overridden.
 */
import { github } from 'projen';
import * as projenTypes from '../../src';
import { OrgGitHubProject, OrgGitHubProjectOptions } from '../../src/common/org-github-project';
import { synthSnapshot } from '../util';

class PlainProject extends OrgGitHubProject {
  constructor(options: OrgGitHubProjectOptions) {
    super(options);
  }
}

class ReleasingProject extends OrgGitHubProject {
  constructor(options: OrgGitHubProjectOptions, releaseTimes = 1) {
    super(options);
    const build = this.addTask('ci-build', { exec: 'true' });
    for (let i = 0; i < releaseTimes; i++) {
      this._addContinuousRelease([build]);
    }
  }

  protected override _releasesContinuously(): boolean {
    return true;
  }
}

class NotReleasingButCalls extends OrgGitHubProject {
  constructor(options: OrgGitHubProjectOptions) {
    super(options);
    this._addContinuousRelease([]);
  }
}

class GuardedProject extends OrgGitHubProject {
  constructor(options: OrgGitHubProjectOptions) {
    super(options);
  }

  protected override _verifyWorkflowCondition(): string | undefined {
    return "github.head_ref != 'test/x'";
  }
}

const OPTIONS: OrgGitHubProjectOptions = {
  name: 'demo',
  description: 'A demo repo',
  copyrightPeriod: '2026',
};

test('is not a public export, so `projen new` cannot offer it', () => {
  expect(Object.keys(projenTypes)).not.toContain('OrgGitHubProject');
});

test('applies every org convention by default', () => {
  const snapshot = synthSnapshot(new PlainProject(OPTIONS));

  expect(snapshot.LICENSE).toMatch(/^MIT License\n\nCopyright \(c\) 2026 Xpert Software/);
  expect(snapshot['.editorconfig']).toContain('end_of_line = lf');
  expect(snapshot['.gitattributes']).toContain('* text=auto eol=lf');
  expect(snapshot['.gitignore']).toContain('/.idea/*');
  expect(snapshot['.gitignore']).toContain('/spec/');
  expect(snapshot['.github/workflows/projen-drift-check.yml']).toBeDefined();
  expect(snapshot['.github/workflows/workflow-change-notice.yml']).toBeDefined();
  expect(snapshot['tsconfig.projen.json']).toBeDefined();
  // no PR-title lint: commit types only drive releases
  expect(snapshot['.github/workflows/pull-request-lint.yml']).toBeUndefined();
});

test('private package.json pins the projen toolchain and no bumper when the type does not release', () => {
  const pkg = synthSnapshot(new PlainProject(OPTIONS))['package.json'];
  expect(pkg).toMatchObject({ name: 'demo', version: '0.0.0', private: true, description: 'A demo repo' });
  expect(Object.keys(pkg.devDependencies)).toEqual(['projen', '@xpertss/projen-types']);
});

test('no continuous release unless the type opts in', () => {
  const project = new PlainProject(OPTIONS);
  expect(synthSnapshot(project)['.github/workflows/release.yml']).toBeUndefined();
  expect(() => new NotReleasingButCalls(OPTIONS)).toThrow(/override _releasesContinuously\(\)/);
});

test('a releasing type gets the pinned bumper and the continuous release workflow', () => {
  const snapshot = synthSnapshot(new ReleasingProject(OPTIONS));
  expect(Object.keys(snapshot['package.json'].devDependencies)).toEqual([
    'projen',
    '@xpertss/projen-types',
    'commit-and-tag-version',
  ]);
  const rel = snapshot['.github/workflows/release.yml'];
  expect(rel.on.push.branches).toEqual(['main']);
});

test('the continuous release can be wired only once', () => {
  expect(() => new ReleasingProject(OPTIONS, 2)).toThrow(/already called/);
});

test('the verify-condition hook guards both F003 workflows', () => {
  const snapshot = synthSnapshot(new GuardedProject(OPTIONS));
  for (const file of ['projen-drift-check.yml', 'workflow-change-notice.yml']) {
    const jobs = Object.values<any>(snapshot[`.github/workflows/${file}`].jobs);
    expect(jobs.map((job) => job.if)).toContain("github.head_ref != 'test/x'");
  }
});

test('convention options: license, owner, and editorconfig', () => {
  const snapshot = synthSnapshot(new PlainProject({
    ...OPTIONS,
    license: 'Apache-2.0',
    copyrightOwner: 'Someone',
    editorconfig: false,
  }));
  expect(snapshot.LICENSE).toMatch(/^Apache-2.0\n/);
  expect(snapshot['.editorconfig']).toBeUndefined();
});

test('projen automation defaults to the builder GitHub App, and an override wins', () => {
  const app = new PlainProject(OPTIONS);
  expect(app.github!.projenCredentials.tokenRef).toBe('${{ steps.generate_token.outputs.token }}');

  const pat = new PlainProject({
    ...OPTIONS,
    projenCredentials: github.GithubCredentials.fromPersonalAccessToken({ secret: 'MY_PAT' }),
  });
  expect(pat.github!.projenCredentials.tokenRef).toBe('${{ secrets.MY_PAT }}');
});
