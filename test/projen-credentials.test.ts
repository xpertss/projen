/**
 * F020 — builder-app-migration.
 *
 * Core projen's own automation (the dependency-upgrade PR, the self-mutation
 * push) authenticates with the org's `builder` GitHub App **by default**
 * instead of a long-lived PAT. This suite asserts the generated shape for
 * every project type this package emits:
 *
 *   (a) no generated file references the old `PROJEN_GITHUB_TOKEN` PAT secret
 *       (no PAT leakage), and
 *   (b)/(c) every type that opens a core-projen dependency-upgrade pull
 *       request mints a GitHub App token (a `Generate token` step, emitted by
 *       projen core from `GithubCredentials.fromApp()`) and references its
 *       output in the PR's `token` input.
 *
 * Types that emit no core-projen PR (the Java `GitHubProject` family and the
 * `GitHubActionProject`) carry no token at all in their generated workflows
 * (their code-index / drift-check / release steps run on the ambient
 * `GITHUB_TOKEN`), so only (a) applies to them.
 */
import {
  CdkAppProject,
  CdkInfraProject,
  GitHubActionProject,
  JavaAppProject,
  JavaLibraryProject,
  JavaMavenProject,
  JavaServiceProject,
  JavaSpringBootProject,
  VueViteAppProject,
} from '../src';
import { synthSnapshot } from './util';

const JAVA_BASE = {
  name: 'java-creds',
  groupId: 'com.example',
  artifactId: 'java-creds',
};

const LIBRARY = {
  description: 'A test library',
  url: 'https://github.com/xpertss/java-creds',
  developers: [{ name: 'Test Dev' }],
};

/** [label, make] */
const TYPES: Array<[string, () => any]> = [
  ['CdkInfraProject', () => new CdkInfraProject({ name: 'cdk-creds' })],
  ['CdkAppProject', () => new CdkAppProject({ name: 'cdk-app-creds' })],
  ['JavaMavenProject', () => new JavaMavenProject(JAVA_BASE)],
  ['JavaSpringBootProject', () => new JavaSpringBootProject(JAVA_BASE)],
  ['JavaServiceProject', () => new JavaServiceProject(JAVA_BASE)],
  ['JavaLibraryProject', () => new JavaLibraryProject({ ...JAVA_BASE, ...LIBRARY })],
  ['JavaAppProject', () => new JavaAppProject(JAVA_BASE)],
  ['GitHubActionProject', () => new GitHubActionProject({ name: 'action-creds', description: 'test' })],
  ['VueViteAppProject', () => new VueViteAppProject({ name: '@acme/web-creds' })],
];

test('every project type: no generated file references the old PROJEN_GITHUB_TOKEN PAT secret', () => {
  const offendersByType: Record<string, string[]> = {};
  for (const [label, make] of TYPES) {
    const snapshot = synthSnapshot(make());
    offendersByType[label] = Object.entries(snapshot)
      .filter(([, contents]) => JSON.stringify(contents).includes('PROJEN_GITHUB_TOKEN'))
      .map(([path]) => path);
  }
  // Failures show exactly which type(s) leaked the old PAT secret and in
  // which generated file(s): { CdkInfraProject: ['.github/.../upgrade.yml'] }.
  expect(
    Object.fromEntries(
      Object.entries(offendersByType).filter(([, files]) => files.length > 0),
    ),
  ).toEqual({});
});

// Only the types that extend `NodeProject` open a core-projen
// dependency-upgrade PR; the Java and GitHub-Action types emit none.
test('CDK and Vue types: the core-projen upgrade PR is minted with a GitHub App token', () => {
  for (const make of [
    () => new CdkInfraProject({ name: 'cdk-creds' }),
    () => new CdkAppProject({ name: 'cdk-app-creds' }),
    () => new VueViteAppProject({ name: '@acme/web-creds' }),
  ]) {
    const snapshot = synthSnapshot(make());
    const upgrade = snapshot['.github/workflows/upgrade.yml'] ?? snapshot['.github/workflows/upgrade-main.yml'];
    const prSteps = upgrade.jobs.pr.steps;

    // The `Generate token` step is emitted by projen core (not this package).
    const genToken = prSteps.find((s: { name: string }) => s.name === 'Generate token');
    expect(genToken).toBeDefined();
    expect(genToken.id).toBe('generate_token');
    expect(genToken.uses).toMatch(/^actions\/create-github-app-token@/);
    // `client-id` (with the App ID as fallback) since projen moved off `app-id`
    expect(genToken.with['client-id'] ?? genToken.with['app-id']).toMatch(/\bsecrets\.PROJEN_APP_ID \}\}$/);
    expect(genToken.with['private-key']).toBe('${{ secrets.PROJEN_APP_PRIVATE_KEY }}');

    const prStep = prSteps.find((s: { name: string }) => s.name === 'Create Pull Request');
    expect(prStep.with.token).toBe('${{ steps.generate_token.outputs.token }}');
  }
});
