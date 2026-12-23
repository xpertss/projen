import { JavaAppProject } from '../../src';
import { synthSnapshot } from '../util';

test('publishes to GitHub Packages only', () => {
  const snapshot = synthSnapshot(
    new JavaAppProject({
      name: 'app-test',
      groupId: 'com.example',
      artifactId: 'app-test',
    }),
  );

  expect(snapshot['.github/workflows/publish-ghpackages.yml']).toBeDefined();
  expect(snapshot['.github/workflows/publish-maven-central.yml']).toBeUndefined();
  expect(snapshot['.github/workflows/publish-docker.yml']).toBeUndefined();
  expect(snapshot['.github/workflows/deploy-cdk.yml']).toBeUndefined();
});

test('gitignore excludes JetBrains IDE state and /spec/', () => {
  const snapshot = synthSnapshot(
    new JavaAppProject({
      name: 'app-test',
      groupId: 'com.example',
      artifactId: 'app-test',
    }),
  );
  expect(snapshot['.gitignore']).toContain('/.idea/*');
  expect(snapshot['.gitignore']).toContain('/spec/');
});

test('supports modules', () => {
  const project = new JavaAppProject({
    name: 'app-test',
    groupId: 'com.example',
    artifactId: 'app-parent',
  });
  project.addModule({ dir: 'cli', artifactId: 'app-cli' });
  const snapshot = synthSnapshot(project);
  expect(snapshot['pom.xml']).toContain('<module>cli</module>');
  expect(snapshot['cli/pom.xml']).toContain('<artifactId>app-cli</artifactId>');
  expect(snapshot['.github/workflows/publish-ghpackages.yml']).toBeDefined();
});

test('the publish job uses the project JDK and gives Maven the github server credentials', () => {
  const snapshot = synthSnapshot(
    new JavaAppProject({
      name: 'app-test',
      groupId: 'com.example',
      artifactId: 'app-test',
      javaVersion: '17',
    }),
  );
  const job = snapshot['.github/workflows/publish-ghpackages.yml'].jobs.publish;
  const setupJava = job.steps.find((s: any) => s.uses?.startsWith('actions/setup-java'));
  expect(setupJava.with).toMatchObject({
    'java-version': '17',
    'server-id': 'github',
    'server-username-env-var': 'GITHUB_ACTOR',
    'server-password-env-var': 'GITHUB_TOKEN',
  });
  expect(job.env.GITHUB_TOKEN).toBe('${{ secrets.GITHUB_TOKEN }}');
  expect(job.steps.at(-1).run).toContain('publish:ghpackages');
  // the server id above is the one the deploy names
  expect(snapshot['.projen/tasks.json'].tasks['publish:ghpackages'].steps[0].exec).toContain('altDeploymentRepository=github::');
  // and the other workflows get no publish credentials
  expect(JSON.stringify(snapshot['.github/workflows/build.yml'])).not.toContain('server-id');
});
