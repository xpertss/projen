import { Testing, github } from 'projen';
import {
  DeployableRelease,
  DeployableReleaseOptions,
  GitHubActionProject,
  JavaLibraryProject,
  JavaSpringBootProject,
  RpmPackage,
} from '../../src';
import { synthSnapshot } from '../util';

// F049: DeployableRelease and its three workflows.

const PKG = { name: 'acme-server', summary: 'Acme server', description: 'The Acme server.' };

function deployable(options: DeployableReleaseOptions = {}) {
  const project = new JavaSpringBootProject({ name: 'acme-server', groupId: 'com.example', artifactId: 'acme-server' });
  new RpmPackage(project, PKG);
  new DeployableRelease(project, options);
  return project;
}

const INDEXED: DeployableReleaseOptions = { indexRepo: 'acme/acme-packages' };

const stepNames = (job: any): string[] => job.steps.map((s: any) => s.name);
const step = (job: any, name: string) => job.steps.find((s: any) => s.name === name);

describe('release.yml', () => {
  const snapshot = synthSnapshot(deployable(INDEXED));
  const workflow = snapshot['.github/workflows/release.yml'];
  const job = workflow.jobs.release;

  test('is manual, main only, in the release environment, never cancelled', () => {
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
    expect(job.if).toBe("github.ref == 'refs/heads/main'");
    expect(job.environment).toBe('release');
    expect(job.concurrency).toEqual({ 'group': 'release', 'cancel-in-progress': false });
    expect(job.permissions).toEqual({ contents: 'write' });
  });

  test('a release is a pre-release by default; dry_run is off', () => {
    const inputs = workflow.on.workflow_dispatch.inputs;
    expect(inputs.prerelease).toMatchObject({ type: 'boolean', default: true });
    expect(inputs.dry_run).toMatchObject({ type: 'boolean', default: false });
    expect(inputs.version).toMatchObject({ type: 'string', required: false });
  });

  test('runs its steps in order: version, guard, build, RPMs, sign, release, dispatch', () => {
    expect(stepNames(job)).toEqual([
      'Checkout',
      'Setup Node',
      'Install dependencies',
      'Setup Java',
      'Compute release version',
      'Refuse a version that was already released',
      'Build',
      'Build the RPMs',
      'Sign the RPMs',
      'Keep the signed RPMs (dry run)',
      'Create the tag and the GitHub Release',
      'Token for the index dispatch',
      'Tell the index repo',
      'Warn about a missed dispatch',
    ]);
    expect(job.steps[0].with).toEqual({ 'fetch-depth': 0 });
  });

  test('versions like the libraries, with the same script and baseline', () => {
    const tasks = snapshot['.projen/tasks.json'].tasks;
    expect(tasks['release:version'].steps).toEqual([
      { exec: 'node node_modules/@xpertss/projen-types/lib/common/release-version.js --baseline 0.1.0' },
    ]);
    const min = synthSnapshot(deployable({ version: '2.0.0', minMajorVersion: 3 }))['.projen/tasks.json'].tasks;
    expect(min['release:version'].steps[0].exec).toMatch(/--baseline 2\.0\.0 --min-major 3$/);
  });

  test('refuses a version whose tag or published Release exists, and clears an unpublished draft', () => {
    const guard = step(job, 'Refuse a version that was already released');
    expect(guard.if).toBe("steps.version.outputs.release == 'true'");
    expect(guard.run).toContain('git ls-remote --exit-code --tags origin "refs/tags/v$VERSION"');
    expect(guard.run).toContain('gh release view "v$VERSION" --json isDraft');
    expect(guard.run).toContain('gh release delete "v$VERSION" --yes');
    expect(guard.run).toMatch(/never reused/);
  });

  test('a Maven build sets the release version (uncommitted) and runs verify', () => {
    const tasks = snapshot['.projen/tasks.json'].tasks;
    expect(tasks['release:build'].steps).toEqual([
      { exec: 'node node_modules/@xpertss/projen-types/lib/packaging/maven-set-version.js org.codehaus.mojo:versions-maven-plugin:2.22.0' },
      { exec: 'mvn -B clean verify' },
    ]);
    expect(step(job, 'Build').env).toEqual({ VERSION: '${{ steps.version.outputs.version }}' });
    expect(step(job, 'Build the RPMs')).toMatchObject({ run: 'npx projen rpm:build', env: { RPM_VERSION: '${{ steps.version.outputs.version }}' } });
  });

  test('signs with the environment secrets, also in a dry run', () => {
    const sign = step(job, 'Sign the RPMs');
    expect(sign.if).toBe("steps.version.outputs.release == 'true'");
    expect(sign.env).toEqual({
      RPM_GPG_PRIVATE_KEY: '${{ secrets.RPM_GPG_PRIVATE_KEY }}',
      RPM_GPG_PASSPHRASE: '${{ secrets.RPM_GPG_PASSPHRASE }}',
    });
    expect(step(job, 'Keep the signed RPMs (dry run)').if).toContain('inputs.dry_run');
  });

  test('a dry run creates nothing and dispatches nothing', () => {
    const create = step(job, 'Create the tag and the GitHub Release');
    expect(create.if).toBe("steps.version.outputs.release == 'true' && !inputs.dry_run");
    expect(step(job, 'Token for the index dispatch').if).toBe("steps.version.outputs.release == 'true' && !inputs.dry_run");
  });

  test('creates the Release with the RPMs and SHA256SUMS, as a pre-release when asked', () => {
    const create = step(job, 'Create the tag and the GitHub Release');
    expect(create.env.PRERELEASE).toBe('${{ inputs.prerelease }}');
    expect(create.run).toContain('if [ "$PRERELEASE" = true ]; then flag=--prerelease; fi');
    expect(create.run).toContain('gh release create "v$VERSION" --target "$GITHUB_SHA"');
    expect(create.run).toContain('dist/rpm/*/*/*.rpm dist/rpm/SHA256SUMS');
  });

  test('states its purpose', () => {
    expect(Testing.synth(deployable())['.github/workflows/release.yml']).toMatch(/^# Purpose: Release on demand/m);
  });
});

describe('dispatch (D3)', () => {
  const snapshot = synthSnapshot(deployable(INDEXED));
  const job = snapshot['.github/workflows/release.yml'].jobs.release;

  test('mints a token scoped to the index repo with the release-dispatch App', () => {
    const token = step(job, 'Token for the index dispatch');
    expect(token.uses).toBe('actions/create-github-app-token@v2');
    expect(token.with).toEqual({
      'app-id': '${{ secrets.RELEASE_DISPATCH_APP_ID }}',
      'private-key': '${{ secrets.RELEASE_DISPATCH_APP_PRIVATE_KEY }}',
      'owner': 'acme',
      'repositories': 'acme-packages',
    });
  });

  test('sends repo, tag, prerelease and action as the payload, with the default event type', () => {
    const send = step(job, 'Tell the index repo');
    expect(send.run).toContain('--arg event "package-release"');
    expect(send.run).toContain('client_payload: {repo: $repo, tag: $tag, prerelease: $prerelease, action: $action}');
    expect(send.run).toContain('gh api --method POST repos/acme/acme-packages/dispatches --input -');
    expect(send.env).toMatchObject({ TAG: 'v${{ steps.version.outputs.version }}', PRERELEASE: '${{ inputs.prerelease }}', ACTION: 'published' });
    const custom = synthSnapshot(deployable({ ...INDEXED, dispatchEventType: 'acme-release' }))['.github/workflows/release.yml'];
    expect(step(custom.jobs.release, 'Tell the index repo').run).toContain('--arg event "acme-release"');
  });

  test('a failed dispatch only warns', () => {
    expect(step(job, 'Token for the index dispatch')['continue-on-error']).toBe(true);
    expect(step(job, 'Tell the index repo')['continue-on-error']).toBe(true);
    const warn = step(job, 'Warn about a missed dispatch');
    expect(warn.if).toContain("steps.dispatch-token.outcome == 'failure' || steps.dispatch.outcome == 'failure'");
    expect(warn.run).toMatch(/::warning::acme\/acme-packages was not told/);
  });

  test('without indexRepo there is no dispatch, a notice instead, and no promotion workflow', () => {
    const plain = synthSnapshot(deployable());
    const names = stepNames(plain['.github/workflows/release.yml'].jobs.release);
    expect(names).not.toContain('Tell the index repo');
    expect(names[names.length - 1]).toBe('No index repo');
    // true for a repo that is an index itself, too
    expect(JSON.stringify(plain['.github/workflows/release.yml'])).toContain('No indexRepo is set, so no repository_dispatch was sent.');
    expect(plain['.github/workflows/release-promoted.yml']).toBeUndefined();
    expect(plain['.github/workflows/reject-release.yml']).toBeDefined();
  });

  test('refuses a malformed indexRepo or event type', () => {
    expect(() => deployable({ indexRepo: 'acme' })).toThrow(/owner\/repo/);
    expect(() => deployable({ ...INDEXED, dispatchEventType: 'a b' })).toThrow(/dispatchEventType/);
  });
});

describe('release-promoted.yml', () => {
  const workflow = synthSnapshot(deployable(INDEXED))['.github/workflows/release-promoted.yml'];
  const job = workflow.jobs.dispatch;

  test('runs when a Release is marked a full release or deleted, and builds nothing', () => {
    expect(workflow.on).toEqual({ release: { types: ['released', 'deleted'] } });
    expect(job.if).toBe("startsWith(github.event.release.tag_name, 'v')");
    expect(job.permissions).toEqual({});
    expect(stepNames(job)).toEqual(['Token for the index dispatch', 'Tell the index repo', 'Warn about a missed dispatch']);
    expect(step(job, 'Tell the index repo').env).toMatchObject({
      TAG: '${{ github.event.release.tag_name }}',
      PRERELEASE: '${{ github.event.release.prerelease }}',
      ACTION: '${{ github.event.action }}',
    });
  });
});

describe('reject-release.yml', () => {
  const workflow = synthSnapshot(deployable(INDEXED))['.github/workflows/reject-release.yml'];
  const job = workflow.jobs.reject;
  const mark = step(job, 'Mark the Release rejected');

  test('is manual with a required version and reason, main only, in the release environment', () => {
    expect(workflow.on.workflow_dispatch.inputs.version).toMatchObject({ required: true, type: 'string' });
    expect(workflow.on.workflow_dispatch.inputs.reason).toMatchObject({ required: true, type: 'string' });
    expect(job.if).toBe("github.ref == 'refs/heads/main'");
    expect(job.environment).toBe('release');
  });

  test('passes the inputs through the environment, never into the script', () => {
    expect(mark.env).toMatchObject({ VERSION: '${{ inputs.version }}', REASON: '${{ inputs.reason }}', ACTOR: '${{ github.actor }}' });
    expect(mark.run).not.toContain('${{');
  });

  test('refuses a full release, a draft, and one already rejected', () => {
    expect(mark.run).toContain('A full release cannot be rejected');
    expect(mark.run).toContain('jq -r .isDraft');
    expect(mark.run).toContain("'[REJECTED] '*) echo \"::error::v$VERSION is already rejected.\"");
  });

  test('sets the exact title, appends the reason, then dispatches', () => {
    expect(mark.run).toContain('gh release edit "v$VERSION" --title "[REJECTED] $VERSION" --notes-file "$notes"');
    expect(mark.run).toContain('Rejected: %s, by %s: %s');
    expect(stepNames(job).slice(1)).toEqual(['Token for the index dispatch', 'Tell the index repo', 'Warn about a missed dispatch']);
    expect(step(job, 'Tell the index repo').env).toMatchObject({ TAG: 'v${{ inputs.version }}', PRERELEASE: 'true', ACTION: 'rejected' });
  });
});

describe('where it applies', () => {
  test('a GitHub project without Maven builds with its own build task', () => {
    const project = new github.GitHubProject({ name: 'acme-packages' });
    new RpmPackage(project, { ...PKG, name: 'acme', license: 'MIT' });
    new DeployableRelease(project);
    const snapshot = synthSnapshot(project);
    expect(snapshot['.projen/tasks.json'].tasks['release:build'].steps).toEqual([{ spawn: 'build' }]);
    expect(stepNames(snapshot['.github/workflows/release.yml'].jobs.release)).not.toContain('Setup Java');
  });

  test('refused on a JavaLibraryProject', () => {
    const lib = new JavaLibraryProject({
      name: 'lib',
      groupId: 'com.example',
      artifactId: 'lib',
      description: 'x',
      url: 'https://github.com/acme/lib',
      developers: [{ name: 'Dev' }],
    });
    expect(() => new DeployableRelease(lib)).toThrow(/JavaLibraryProject/);
  });

  test('refused on a project that already has a release workflow', () => {
    const action = new GitHubActionProject({ name: 'acme-action', defaultReleaseBranch: 'main' } as any);
    expect(() => new DeployableRelease(action)).toThrow(/already has a release workflow/);
  });

  test('needs an RpmPackage to release', () => {
    const project = new JavaSpringBootProject({ name: 'acme-server', groupId: 'com.example', artifactId: 'acme-server' });
    new DeployableRelease(project);
    expect(() => Testing.synth(project)).toThrow(/nothing to release/);
  });
});
