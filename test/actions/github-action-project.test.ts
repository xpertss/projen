import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { GitHubActionProject } from '../../src';
import { WORKFLOW_NODE_VERSION } from '../../src/common/ci-steps';
import { synthSnapshot } from '../util';

function baseOptions() {
  return {
    name: 'create-pull-request',
    description: 'Idempotent create-or-update a GitHub Pull Request',
    sonarHostUrl: 'https://sonar.example.org',
    dogfood: {
      scenario: [
        {
          name: 'Create PR (fresh)',
          fixtureSteps: ['echo "$(date -u +%Y%m%dT%H%M%SZ)" >> test/fixtures/dogfood-state.txt'],
          inputs: {
            token: '${{ steps.generate_token.outputs.token }}',
            branch: 'test/dogfood',
          },
          assertions: [
            'gh pr view test/dogfood --json state -q .state | grep -qx OPEN',
          ],
        },
        {
          name: 'Create PR (re-run, reuse)',
          inputs: {
            token: '${{ steps.generate_token.outputs.token }}',
            branch: 'test/dogfood',
          },
          assertions: [
            'gh pr view test/dogfood --json number -q .number',
          ],
        },
      ],
      cleanup: [
        'gh pr close test/dogfood --repo "$GITHUB_REPOSITORY" || true',
        'git push origin --delete test/dogfood || true',
      ],
    },
  };
}

const GENERATED_WORKFLOW_FILES = [
  '.github/workflows/build.yml',
  '.github/workflows/test-dogfood.yml',
  '.github/workflows/sonar.yml',
  '.github/workflows/release.yml',
];

// Scoped to this type's own generated workflows - the shared components
// (manual-deploy, drift-check) are pre-existing and have their own test
// coverage.
function allWorkflowUses(snapshot: Record<string, any>): string[] {
  const uses: string[] = [];
  for (const path of GENERATED_WORKFLOW_FILES) {
    const jobs = snapshot[path]?.jobs ?? {};
    for (const job of Object.values<any>(jobs)) {
      for (const step of job.steps ?? []) {
        if (step.uses) uses.push(step.uses);
      }
    }
  }
  return uses;
}

test('synthesizes the full file tree', () => {
  const snapshot = synthSnapshot(new GitHubActionProject(baseOptions()));

  for (const file of [
    '.github/workflows/build.yml',
    '.github/workflows/test-dogfood.yml',
    '.github/workflows/sonar.yml',
    '.github/workflows/release.yml',
    '.github/workflows/projen-drift-check.yml',
    '.github/workflows/workflow-change-notice.yml',
    'package.json',
    '.yamllint',
    'LICENSE',
    'README.md',
  ]) {
    expect(snapshot[file]).toBeDefined();
  }
});

test('every uses: is actions/* (floating major, exact version, or SHA), or the local dogfood reference', () => {
  const snapshot = synthSnapshot(new GitHubActionProject(baseOptions()));
  const uses = allWorkflowUses(snapshot);

  expect(uses.length).toBeGreaterThan(0);
  for (const ref of uses) {
    if (ref === './') continue;
    expect(ref).toMatch(/^actions\//);
    expect(ref).not.toMatch(/@latest/);
    // Refs are either a 40-char commit SHA, an immutable exact three-part
    // version tag (e.g. `actions/setup-node@v7.0.0`), or a floating major
    // tag of the current major line (org convention for trusted actions/*,
    // e.g. `actions/checkout@v7`) - never `@latest` or a bare major line
    // of a stale action.
    expect(ref).toMatch(/@(v\d+\.\d+\.\d+|v\d+|[0-9a-f]{40})$/);
  }
});

test('build.yml: PR-only trigger - push-to-main is linted by the release path, not here', () => {
  const build = synthSnapshot(new GitHubActionProject(baseOptions()))[
    '.github/workflows/build.yml'
  ];

  // No `push: main` trigger: a releasable push to main runs the same `lint`
  // task inside the `release` job (see the guard below), so a parallel
  // push-to-main lint run would be duplicated work gating nothing.
  expect(build.on.push).toBeUndefined();
  expect(build.on.pull_request).toBeDefined();
  expect(build.on.workflow_dispatch).toBeDefined();
  expect(build.jobs.build.permissions.contents).toBe('read');

  const steps = JSON.stringify(build.jobs.build.steps);
  expect(steps).toContain('npm ci');
  expect(steps).toContain('npx projen@');
  expect(steps).toContain(' lint');
});

test('release task spawns the lint task - push-to-main releases stay lint-gated', () => {
  // `build.yml` is PR-only, so the direct-push-to-main path (the continuous
  // release trigger) relies on the `release` task running the lint before
  // the tag and GitHub Release exist. This guard keeps that wiring intact:
  // if `GitHubActionProject` stops passing the lint task to `Release`, a
  // broken push to main would no longer be caught anywhere.
  const tasks = synthSnapshot(new GitHubActionProject(baseOptions()))[
    '.projen/tasks.json'
  ];

  const spawns = tasks.tasks.release.steps
    .map((s: { spawn?: string }) => s.spawn)
    .filter((s): s is string => s !== undefined);
  expect(spawns).toContain('lint');
});

test('lint task: shellcheck, yamllint, pinned actionlint', () => {
  const tasks = synthSnapshot(new GitHubActionProject(baseOptions()))[
    '.projen/tasks.json'
  ];

  const steps = JSON.stringify(tasks.tasks.lint.steps);
  expect(steps).toContain('shellcheck');
  expect(steps).toContain('yamllint');
  expect(steps).toContain('actionlint_1.7.12_linux_amd64.tar.gz');
  expect(steps).toContain(
    '8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8',
  );
});

test('lint task: actionlint runs from a private mktemp dir, never shared /tmp', () => {
  const tasks = synthSnapshot(new GitHubActionProject(baseOptions()))[
    '.projen/tasks.json'
  ];

  const steps: { exec?: string }[] = tasks.tasks.lint.steps;
  expect(JSON.stringify(steps)).not.toContain('/tmp');
  const actionlint = steps.filter((s) => s.exec?.includes('actionlint'));
  expect(actionlint).toHaveLength(1);
  expect(actionlint[0].exec).toMatch(/^TMP="\$\(mktemp -d\)" && /);
  expect(actionlint[0].exec).toMatch(
    /"\$TMP\/actionlint" -shellcheck= \.github\/workflows\/\*\.yml$/,
  );
});

test('lint task: yamllint covers only the hand-written action.yml', () => {
  const tasks = synthSnapshot(new GitHubActionProject(baseOptions()))[
    '.projen/tasks.json'
  ];

  const steps: { exec?: string }[] = tasks.tasks.lint.steps;
  const yamllint = steps.filter((s) => s.exec?.startsWith('yamllint'));
  expect(yamllint).toEqual([{ exec: 'yamllint -c .yamllint action.yml' }]);
});

test('test-dogfood.yml: scenario steps round-trip in order, cleanup always runs', () => {
  const dogfood = synthSnapshot(new GitHubActionProject(baseOptions()))[
    '.github/workflows/test-dogfood.yml'
  ];

  expect(dogfood.on.workflow_dispatch).toBeDefined();
  expect(dogfood.on.pull_request.branches).toEqual(['main']);
  expect(dogfood.on.schedule).toEqual([{ cron: '17 3 * * *' }]);
  expect(dogfood.jobs.dogfood.permissions).toEqual({
    'contents': 'write',
    'pull-requests': 'write',
  });

  const steps = dogfood.jobs.dogfood.steps;
  const names = steps.map((s: any) => s.name);
  expect(names).toEqual([
    'Checkout',
    'Create PR (fresh): fixture',
    'Create PR (fresh): run the action',
    'Create PR (fresh): assert',
    'Create PR (re-run, reuse): run the action',
    'Create PR (re-run, reuse): assert',
    'Cleanup',
  ]);

  const first = steps.find((s: any) => s.name === 'Create PR (fresh): run the action');
  expect(first.uses).toBe('./');
  expect(first.with).toEqual({
    token: '${{ steps.generate_token.outputs.token }}',
    branch: 'test/dogfood',
  });
  expect(first.id).toBe('create-pr-fresh-0');

  const second = steps.find(
    (s: any) => s.name === 'Create PR (re-run, reuse): run the action',
  );
  expect(second.uses).toBe('./');
  expect(second.id).toBe('create-pr-re-run-reuse-1');
  expect(second.id).not.toBe(first.id);

  const cleanup = steps[steps.length - 1];
  expect(cleanup.name).toBe('Cleanup');
  expect(cleanup.if).toBe('always()');
  expect(cleanup.run).toContain('gh pr close');
});

test('test-dogfood.yml: the job skips pull_requests from its own test branch, so the dogfood PR cannot re-trigger the dogfood run', () => {
  const dogfood = synthSnapshot(new GitHubActionProject(baseOptions()))[
    '.github/workflows/test-dogfood.yml'
  ];

  // The scenario pushes to `test/dogfood` and opens a PR against `main` -
  // exactly what the pull_request trigger watches. Without the guard, the
  // dogfood run's own PR re-triggers the workflow (opened, then
  // synchronize on every re-push), and since every run pushes a fresh
  // fixture commit the chain never terminates. The guard must still let
  // dispatch/cron (head_ref empty) and foreign PRs run: the expression is
  // a disjunction on event name, not a blanket branch filter.
  expect(dogfood.jobs.dogfood.if).toBe(
    "github.event_name != 'pull_request' || github.head_ref != 'test/dogfood'",
  );
});

test('test-dogfood.yml: several distinct test branches guard with contains()', () => {
  const options = baseOptions();
  (options.dogfood.scenario[0] as any).inputs.branch = 'test/one';
  (options.dogfood.scenario[1] as any).inputs.branch = 'test/two';

  const dogfood = synthSnapshot(new GitHubActionProject(options))[
    '.github/workflows/test-dogfood.yml'
  ];
  expect(dogfood.jobs.dogfood.if).toBe(
    "github.event_name != 'pull_request' || !contains(fromJSON('[\"test/one\",\"test/two\"]'), github.head_ref)",
  );
});

test('test-dogfood.yml: a branch input that is an expression cannot be guarded statically and is skipped', () => {
  const options = baseOptions();
  (options.dogfood.scenario[0] as any).inputs.branch = 'test/${{ github.run_id }}';
  (options.dogfood.scenario[1] as any).inputs.branch = 'test/fixed';

  const dogfood = synthSnapshot(new GitHubActionProject(options))[
    '.github/workflows/test-dogfood.yml'
  ];
  // Only the static branch remains in the guard.
  expect(dogfood.jobs.dogfood.if).toBe(
    "github.event_name != 'pull_request' || github.head_ref != 'test/fixed'",
  );
});

test('test-dogfood.yml: no static branch input - no self-trigger guard', () => {
  const options = {
    name: 'create-pull-request',
    dogfood: {
      scenario: [{ name: 'Run', assertions: ['true'] }],
      cleanup: ['true'],
    },
  };
  const dogfood = synthSnapshot(new GitHubActionProject(options as any))[
    '.github/workflows/test-dogfood.yml'
  ];
  expect(dogfood.jobs.dogfood.if).toBeUndefined();
});

test('dogfood assert step runs under set -euo pipefail so a failing assertion is not masked; cleanup stays best-effort', () => {
  const options = {
    name: 'create-pull-request',
    sonarHostUrl: 'https://sonar.example.org',
    dogfood: {
      scenario: [{ name: 'Assert', assertions: ['false', 'true'] }],
      cleanup: ['git push origin --delete test/dogfood || true'],
    },
  };
  const dogfood = synthSnapshot(new GitHubActionProject(options as any))[
    '.github/workflows/test-dogfood.yml'
  ];

  const assertStep = dogfood.jobs.dogfood.steps.find(
    (s: any) => s.name === 'Assert: assert',
  );
  expect(assertStep.run).toMatch(/^set -euo pipefail\nfalse\ntrue/);

  const cleanupStep = dogfood.jobs.dogfood.steps.find(
    (s: any) => s.name === 'Cleanup',
  );
  expect(cleanupStep.run).not.toContain('set -e');
});

test('dogfood step id: explicit id overrides the default slug, so assertions can reference outputs', () => {
  const options = baseOptions();
  (options.dogfood.scenario[0] as any).id = 'committed-check';

  const dogfood = synthSnapshot(new GitHubActionProject(options))[
    '.github/workflows/test-dogfood.yml'
  ];
  const step = dogfood.jobs.dogfood.steps.find(
    (s: any) => s.name === 'Create PR (fresh): run the action',
  );
  expect(step.id).toBe('committed-check');
});

test('appToken: the job mints a short-lived GitHub App token and authenticates every shell step via GH_TOKEN', () => {
  const options = baseOptions();
  (options.dogfood as any).appToken = {};

  const dogfood = synthSnapshot(new GitHubActionProject(options))[
    '.github/workflows/test-dogfood.yml'
  ];
  const steps = dogfood.jobs.dogfood.steps;

  const mint = steps.find((s: any) => s.name === 'Generate GitHub App token');
  expect(mint).toBeDefined();
  // Minted right after checkout, before the first scenario step
  expect(steps[0].name).toBe('Checkout');
  expect(steps[1]).toBe(mint);
  expect(mint.id).toBe('token');
  expect(mint.uses).toBe('actions/create-github-app-token@v1');
  expect(mint.with).toEqual({
    'app-id': '${{ secrets.PROJEN_APP_ID }}',
    'private-key': '${{ secrets.PROJEN_APP_PRIVATE_KEY }}',
  });

  // Every shell step (fixture, assert, cleanup) gets the token via GH_TOKEN
  const shellSteps = steps.filter((s: any) => s.run);
  expect(shellSteps.length).toBeGreaterThan(0);
  for (const s of shellSteps) {
    expect(s.env.GH_TOKEN).toBe('${{ steps.token.outputs.token }}');
  }
  // The `uses: ./` invocation steps are untouched - the action's inputs
  // reference the mint step's output explicitly
  const usesSteps = steps.filter((st: any) => st.uses);
  for (const st of usesSteps) {
    expect(st.env).toBeUndefined();
  }
});

test('appToken: custom secrets and step id round-trip', () => {
  const options = baseOptions();
  (options.dogfood as any).appToken = {
    appIdSecret: 'MY_APP_ID',
    privateKeySecret: 'MY_APP_KEY',
    stepId: 'builder',
  };

  const dogfood = synthSnapshot(new GitHubActionProject(options))[
    '.github/workflows/test-dogfood.yml'
  ];
  const steps = dogfood.jobs.dogfood.steps;
  const mint = steps.find((s: any) => s.name === 'Generate GitHub App token');
  expect(mint.id).toBe('builder');
  expect(mint.with).toEqual({
    'app-id': '${{ secrets.MY_APP_ID }}',
    'private-key': '${{ secrets.MY_APP_KEY }}',
  });
  const assertStep = steps.find((s: any) => s.name.includes(': assert'));
  expect(assertStep.env.GH_TOKEN).toBe('${{ steps.builder.outputs.token }}');
});

test('sonar.yml: no marketplace action, explicit inclusions, quality gate wait, pull_request toggle', () => {
  const withGate = synthSnapshot(new GitHubActionProject(baseOptions()))[
    '.github/workflows/sonar.yml'
  ];
  expect(withGate.on.push.branches).toEqual(['main']);
  expect(withGate.on.pull_request).toBeDefined();
  expect(withGate.jobs.sonar.permissions.contents).toBe('read');

  const steps = JSON.stringify(withGate.jobs.sonar.steps);
  expect(steps).not.toContain('sonarqube-scan-action');
  expect(steps).toContain('sonar.inclusions=.github/workflows/**,action.yml,**/*.sh');
  expect(steps).toContain('sonar.qualitygate.wait=true');
  expect(steps).toContain('sonar.host.url=https://sonar.example.org');
  expect(steps).toContain('sonar-scanner-cli-8.1.0.6389-linux-x64.zip');
  expect(steps).toContain(
    'bb8f709f9cb73352f8d1260a3b3c506c0f41146754bc630762c126d795499d0b',
  );

  const noGate = synthSnapshot(
    new GitHubActionProject({
      ...baseOptions(),
      sonarPullRequestGate: false,
    }),
  )['.github/workflows/sonar.yml'];
  expect(noGate.on.pull_request).toBeUndefined();
});

test('sonar.yml: emits sonar.organization with default xpertss and honors an override', () => {
  const defSteps = JSON.stringify(
    synthSnapshot(new GitHubActionProject(baseOptions()))[
      '.github/workflows/sonar.yml'
    ].jobs.sonar.steps,
  );
  expect(defSteps).toContain('sonar.organization=xpertss');

  const ovrSteps = JSON.stringify(
    synthSnapshot(
      new GitHubActionProject({ ...baseOptions(), sonarOrganization: 'my-org' }),
    )['.github/workflows/sonar.yml'].jobs.sonar.steps,
  );
  expect(ovrSteps).toContain('sonar.organization=my-org');
});

test('release.yml: continuous trigger, write permissions, npm ci, no npm publish, tag prefix v', () => {
  const release = synthSnapshot(new GitHubActionProject(baseOptions()))[
    '.github/workflows/release.yml'
  ];

  expect(release.on.push.branches).toEqual(['main']);
  expect(release.on.workflow_dispatch.inputs.dry_run).toBeDefined();

  const releaseJob = release.jobs.release ?? release.jobs.release_main;
  expect(releaseJob.permissions.contents).toBe('write');

  const full = JSON.stringify(release);
  expect(full).toContain('npm ci');
  expect(full).not.toContain('npm publish');
  expect(full).not.toContain('NPM_REGISTRY');
  // checkout is the floating major ref of the current major line (the
  // shared override map re-pins projen's built-in SHA ref to it) - never a
  // bare SHA or an exact patch tag
  const checkoutRefs = [...full.matchAll(/actions\/checkout@([^"]+)/g)].map(
    (m) => m[1],
  );
  expect(checkoutRefs.length).toBeGreaterThan(0);
  for (const ref of checkoutRefs) {
    expect(ref).toMatch(/^v\d+$/);
  }
});

test('package.json: private version source with exact-pinned devDeps', () => {
  const pkg = synthSnapshot(new GitHubActionProject(baseOptions()))['package.json'];

  expect(pkg.private).toBe(true);
  expect(pkg.version).toBe('0.0.0');

  const devDeps = pkg.devDependencies;
  expect(Object.keys(devDeps).sort()).toEqual([
    '@xpertss/projen-types',
    'commit-and-tag-version',
    'projen',
  ]);
  for (const version of Object.values<string>(devDeps)) {
    expect(version).not.toMatch(/[\^~]/);
    expect(version).not.toBe('latest');
  }
});

test('package.json is owner-writable on disk - npm must be able to bump the pinned versions', () => {
  // projen marks generated files read-only (0444) on disk by default; the
  // documented update flow (`npm i -D @xpertss/projen-types@latest`) needs
  // npm to rewrite this file in an existing repo.
  const outdir = fs.mkdtempSync(join(tmpdir(), 'projen-types-'));
  const project = new GitHubActionProject({ ...baseOptions(), outdir });
  project.synth();

  expect(() =>
    fs.accessSync(join(outdir, 'package.json'), fs.constants.W_OK),
  ).not.toThrow();
});

test('the verify workflows are present', () => {
  const snapshot = synthSnapshot(new GitHubActionProject(baseOptions()));

  expect(snapshot['.github/workflows/projen-drift-check.yml']).toBeDefined();
  expect(snapshot['.github/workflows/workflow-change-notice.yml']).toBeDefined();
});

test('license defaults to MIT and honors override', () => {
  const defaultLicense = synthSnapshot(new GitHubActionProject(baseOptions())).LICENSE;
  expect(defaultLicense).toContain('Permission is hereby granted');

  const apache = synthSnapshot(
    new GitHubActionProject({ ...baseOptions(), license: 'Apache-2.0' }),
  ).LICENSE;
  expect(apache).toContain('Apache License');
});

test('the drift check needs no secret: it runs on the default job token', () => {
  const snapshot = synthSnapshot(new GitHubActionProject(baseOptions()));

  const drift = snapshot['.github/workflows/projen-drift-check.yml'];
  expect(drift.jobs.check.env.GH_TOKEN).toBe('${{ github.token }}');
  expect(drift.jobs.check.permissions['pull-requests']).toBe('write');
  // No secret reference anywhere in the workflow - nothing to provision.
  expect(JSON.stringify(drift)).not.toContain('secrets.');
});

test('no sonarHostUrl: sonar is opt-in, so sonar.yml is not generated', () => {
  const options = baseOptions();
  delete (options as any).sonarHostUrl;
  const snapshot = synthSnapshot(new GitHubActionProject(options as any));
  expect(snapshot['.github/workflows/sonar.yml']).toBeUndefined();
  // The build still synthesizes - sonar is not required.
  expect(snapshot['.github/workflows/build.yml']).toBeDefined();
});

test('sonar.yml: sonar.projectKey defaults to `${sonarOrganization}_${name}` and honors an override', () => {
  const defSteps = JSON.stringify(
    synthSnapshot(new GitHubActionProject(baseOptions()))[
      '.github/workflows/sonar.yml'
    ].jobs.sonar.steps,
  );
  // org defaults to xpertss, name is the project key
  expect(defSteps).toContain('sonar.projectKey=xpertss_create-pull-request');

  const ovrSteps = JSON.stringify(
    synthSnapshot(
      new GitHubActionProject({
        ...baseOptions(),
        sonarOrganization: 'my-org',
        sonarProjectKey: 'custom-key',
      }),
    )['.github/workflows/sonar.yml'].jobs.sonar.steps,
  );
  expect(ovrSteps).toContain('sonar.projectKey=custom-key');
});

test('a declared dogfood must be complete - scenario and cleanup both required', () => {
  const withoutScenario = baseOptions();
  (withoutScenario as any).dogfood.scenario = [];
  expect(() => new GitHubActionProject(withoutScenario as any)).toThrow(/scenario/);

  const withoutCleanup = baseOptions();
  (withoutCleanup as any).dogfood.cleanup = [];
  expect(() => new GitHubActionProject(withoutCleanup as any)).toThrow(/cleanup/);
});

test('no dogfood declared still synthesizes - test-dogfood.yml fails on every PR', () => {
  const options = baseOptions();
  delete (options as any).dogfood;

  const snapshot = synthSnapshot(new GitHubActionProject(options as any));
  const dogfood = snapshot['.github/workflows/test-dogfood.yml'];

  expect(dogfood.on.pull_request.branches).toEqual(['main']);
  // No nightly canary while there is nothing to run.
  expect(dogfood.on.schedule).toBeUndefined();
  expect(dogfood.jobs.dogfood.permissions).toEqual({ contents: 'read' });

  const steps = dogfood.jobs.dogfood.steps;
  expect(steps).toHaveLength(1);
  expect(steps[0].run).toContain('no dogfood scenario');
  expect(steps[0].run).toContain('exit 1');
});

test('readme.contents override round-trips', () => {
  const snapshot = synthSnapshot(
    new GitHubActionProject({
      ...baseOptions(),
      readme: { contents: '# Custom Readme\n' },
    }),
  );

  expect(snapshot['README.md']).toContain('# Custom Readme');
});

test('default task re-runs .projenrc.ts - the repo is configured in TypeScript', () => {
  const snapshot = synthSnapshot(new GitHubActionProject(baseOptions()));

  expect(snapshot['.projen/tasks.json'].tasks.default.steps).toEqual([
    {
      exec: 'npx -y -p ts-node@10.9.2 -p typescript@6.0.3 ts-node --project tsconfig.projen.json .projenrc.ts',
    },
  ]);
  expect(snapshot['tsconfig.projen.json'].include).toContain('.projenrc.ts');
});

test('gitignore excludes JetBrains IDE state and /spec/', () => {
  const snapshot = synthSnapshot(new GitHubActionProject(baseOptions()));
  expect(snapshot['.gitignore']).toContain('/.idea/*');
  expect(snapshot['.gitignore']).toContain('/spec/');
});

test('.editorconfig is written by default and can be turned off', () => {
  const editorconfig = synthSnapshot(new GitHubActionProject(baseOptions()))['.editorconfig'];
  expect(editorconfig).toContain('root = true');
  // the marker comes from file.marker, never from literal text in a projenrc
  expect(editorconfig.split('\n')[0]).toMatch(/^# ~~ Generated by projen/);
  expect(
    synthSnapshot(new GitHubActionProject({ ...baseOptions(), editorconfig: false }))['.editorconfig'],
  ).toBeUndefined();
});

const PR_WORKFLOWS: Array<[string, string]> = [
  ['.github/workflows/build.yml', 'build'],
  ['.github/workflows/projen-drift-check.yml', 'check'],
  ['.github/workflows/workflow-change-notice.yml', 'check'],
  ['.github/workflows/sonar.yml', 'sonar'],
];

test.each(PR_WORKFLOWS)('%s: the job skips the dogfood scenario PR, but not a fork PR that reuses the branch name', (path, jobId) => {
  const wf = synthSnapshot(new GitHubActionProject(baseOptions()))[path];

  expect(wf.jobs[jobId].if).toBe(
    "github.head_ref != 'test/dogfood' || github.event.pull_request.head.repo.full_name != github.repository",
  );
});

test('PR workflows: several dogfood branches guard with contains()', () => {
  const options = baseOptions();
  (options.dogfood.scenario[0] as any).inputs.branch = 'test/one';
  (options.dogfood.scenario[1] as any).inputs.branch = 'test/two';

  const wf = synthSnapshot(new GitHubActionProject(options))['.github/workflows/build.yml'];
  expect(wf.jobs.build.if).toBe(
    "!contains(fromJSON('[\"test/one\",\"test/two\"]'), github.head_ref) || github.event.pull_request.head.repo.full_name != github.repository",
  );
});

test.each(PR_WORKFLOWS.filter(([p]) => !p.includes('sonar')))('%s: no static dogfood branch - no skip condition', (path, jobId) => {
  const options = {
    name: 'create-pull-request',
    dogfood: {
      scenario: [{ name: 'Run', assertions: ['true'] }],
      cleanup: ['true'],
    },
  };
  const wf = synthSnapshot(new GitHubActionProject(options))[path];
  expect(wf.jobs[jobId].if).toBeUndefined();
});

test('projen-drift-check.yml: checks out the immutable head SHA, not the branch the dogfood cleanup deletes', () => {
  const wf = synthSnapshot(new GitHubActionProject(baseOptions()))[
    '.github/workflows/projen-drift-check.yml'
  ];
  const checkout = wf.jobs.check.steps.find((s: { name: string }) => s.name === 'Checkout');
  expect(checkout.with.ref).toBe('${{ github.event.pull_request.head.sha }}');
});

test.each([['build.yml', 'build'], ['release.yml', 'release']])('%s sets up the pinned Node before npm ci', (file, job) => {
  const { steps } = synthSnapshot(new GitHubActionProject(baseOptions()))[`.github/workflows/${file}`].jobs[job];
  const setup = steps.findIndex((s: any) => s.uses?.startsWith('actions/setup-node'));
  expect(setup).toBeGreaterThanOrEqual(0);
  expect(setup).toBeLessThan(steps.findIndex((s: any) => s.run === 'npm ci'));
  expect(steps[setup].with['node-version']).toBe(WORKFLOW_NODE_VERSION);
});
