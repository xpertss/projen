import { JavaServiceProject } from '../../src';
import { synthSnapshot } from '../util';

test('defaults to flyway + docker publish + cdk deploy hook enabled', () => {
  const snapshot = synthSnapshot(
    new JavaServiceProject({
      name: 'svc-test',
      groupId: 'com.example',
      artifactId: 'svc-test',
      cdkDeployTargetRepo: 'example-org/infra-repo',
    }),
  );

  expect(snapshot['src/main/resources/db/migration/V1__init.sql']).toBeDefined();
  expect(snapshot['.github/workflows/publish-docker.yml']).toBeDefined();
  expect(snapshot['.github/workflows/deploy-cdk.yml']).toBeDefined();
  expect(snapshot['.github/workflows/publish-maven-central.yml']).toBeUndefined();
});

test('flyway and cdk deploy hook can both be disabled', () => {
  const snapshot = synthSnapshot(
    new JavaServiceProject({
      name: 'svc-test',
      groupId: 'com.example',
      artifactId: 'svc-test',
      useFlyway: false,
      cdkDeployHook: false,
    }),
  );

  expect(snapshot['src/main/resources/db/migration/V1__init.sql']).toBeUndefined();
  expect(snapshot['.github/workflows/deploy-cdk.yml']).toBeUndefined();
});

test('no cdkDeployTargetRepo still synthesizes - deploy-cdk.yml fails loudly when dispatched', () => {
  const snapshot = synthSnapshot(
    new JavaServiceProject({
      name: 'svc-test',
      groupId: 'com.example',
      artifactId: 'svc-test',
    }),
  );

  const deploy = snapshot['.github/workflows/deploy-cdk.yml'];
  expect(deploy).toBeDefined();
  // Dispatch-only, so the failure only lands on someone actually deploying.
  expect(deploy.on.workflow_dispatch).toBeDefined();
  expect(deploy.on.push).toBeUndefined();
  expect(deploy.on.pull_request).toBeUndefined();

  const run = JSON.stringify(deploy.jobs);
  expect(run).toContain('cdkDeployTargetRepo is not set');
  expect(run).toContain('exit 1');
  expect(run).not.toContain('createWorkflowDispatch');
});

test('deploy-cdk.yml dispatches the companion deploy.yml on main with no inputs', () => {
  const deploy = synthSnapshot(
    new JavaServiceProject({
      name: 'svc-test',
      groupId: 'com.example',
      artifactId: 'svc-test',
      cdkDeployTargetRepo: 'example-org/infra-repo',
    }),
  )['.github/workflows/deploy-cdk.yml'];

  const script = deploy.jobs['deploy-prod'].steps[1].with.script;
  expect(script).toContain('workflow_id: "deploy.yml"');
  expect(script).toContain('ref: "main"');
  // The CDK deploy.yml declares no inputs; GitHub rejects undeclared ones.
  expect(script).not.toContain('inputs');
});

test('gitignore excludes JetBrains IDE state and /spec/', () => {
  const snapshot = synthSnapshot(
    new JavaServiceProject({
      name: 'svc-test',
      groupId: 'com.example',
      artifactId: 'svc-test',
    }),
  );
  expect(snapshot['.gitignore']).toContain('/.idea/*');
  expect(snapshot['.gitignore']).toContain('/spec/');
});

describe('publish-docker.yml', () => {
  const publish = (dockerRegistry?: string) => {
    const snapshot = synthSnapshot(
      new JavaServiceProject({
        name: 'svc-test',
        groupId: 'com.example',
        artifactId: 'svc-test',
        javaVersion: '17',
        dockerRegistry,
      }),
    );
    const job = snapshot['.github/workflows/publish-docker.yml'].jobs.publish;
    return {
      job,
      login: job.steps.find((s: any) => s.uses?.startsWith('docker/login-action')),
      exec: snapshot['.projen/tasks.json'].tasks['publish:docker'].steps[0].exec,
    };
  };

  test.each([
    [undefined, 'docker.io', 'docker.io/$DOCKER_USERNAME'],
    ['docker.io', 'docker.io', 'docker.io/$DOCKER_USERNAME'],
    ['docker.io/acme', 'docker.io', 'docker.io/acme'],
    ['registry.example.com:5000/team/', 'registry.example.com:5000', 'registry.example.com:5000/team'],
  ])('dockerRegistry %s: logs in to %s, builds and pushes under %s', (registry, host, repository) => {
    const { job, login, exec } = publish(registry);
    const image = `${repository}/$IMAGE_NAME:$IMAGE_TAG`;
    expect(login.with.registry).toBe(host);
    expect(exec).toBe(`mvn -B package && docker build -t ${image} . && docker push ${image}`);
    expect('DOCKER_USERNAME' in job.env).toBe(repository.includes('$DOCKER_USERNAME'));
  });

  test('builds with the project JDK', () => {
    const { job } = publish();
    const setupJava = job.steps.find((s: any) => s.uses?.startsWith('actions/setup-java'));
    expect(setupJava.with['java-version']).toBe('17');
  });
});
