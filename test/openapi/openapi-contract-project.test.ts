import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpenApiContractProject, OpenApiContractProjectOptions } from '../../src';
import { synthSnapshot } from '../util';

const OPTIONS: OpenApiContractProjectOptions = {
  name: 'obeya-api',
  groupId: 'org.xpertss.obeya',
  artifactId: 'obeya-api',
  description: 'Obeya API contracts',
  url: 'https://github.com/xpertss/obeya-api',
  developers: [{ name: 'Test Dev' }],
  specs: [
    { name: 'public', javaPackage: 'org.xpertss.obeya.api.publicapi' },
    { name: 'runner' },
    { name: 'job' },
  ],
};

const WITH_TS: OpenApiContractProjectOptions = {
  ...OPTIONS,
  typescriptClient: { packageName: '@xpertss/obeya-api-client' },
};

function synth(options: OpenApiContractProjectOptions = OPTIONS) {
  return synthSnapshot(new OpenApiContractProject(options));
}

test('a reactor of the specs jar and the Java client', () => {
  const pom = synth()['pom.xml'];
  expect(pom).toContain('<packaging>pom</packaging>');
  expect(pom).toMatch(/<module>api-specs<\/module>\s*<module>java-client<\/module>/);
  expect(pom).toContain('<artifactId>obeya-api-specs</artifactId>');
  expect(pom).toContain('<artifactId>obeya-api-client</artifactId>');
});

test('the specs jar packages specs/ and schemas/ and has a javadoc placeholder for Central', () => {
  const snapshot = synth();
  const pom = snapshot['api-specs/pom.xml'];
  expect(pom).toMatch(/<directory>\$\{project\.basedir\}\/\.\.\/specs<\/directory>\s*<targetPath>specs<\/targetPath>/);
  expect(pom).toMatch(/<directory>\$\{project\.basedir\}\/\.\.\/schemas<\/directory>\s*<targetPath>schemas<\/targetPath>/);
  expect(pom).toMatch(/<id>javadoc-placeholder<\/id>[\s\S]*<classifier>javadoc<\/classifier>/);
  expect(snapshot['api-specs/src/javadoc/README.md']).toContain('placeholder');
});

test('one client execution per spec, each in its own packages (D2), Jackson 3, generated into target/', () => {
  const pom: string = synth()['java-client/pom.xml'];
  const executions = [...pom.matchAll(/<id>(client-[a-z]+)<\/id>/g)].map((m) => m[1]);
  expect(executions).toEqual(['client-public', 'client-runner', 'client-job']);
  expect(pom).toContain('<inputSpec>${project.basedir}/../specs/public/openapi.yaml</inputSpec>');
  expect(pom).toContain('<apiPackage>org.xpertss.obeya.api.publicapi.client</apiPackage>');
  expect(pom).toContain('<modelPackage>org.xpertss.obeya.api.runner.model</modelPackage>');
  expect(pom).toContain('<invokerPackage>org.xpertss.obeya.api.job.client.invoker</invokerPackage>');
  expect(pom).toContain('<library>native</library>');
  expect(pom).toContain('<useJackson3>true</useJackson3>');
  expect(pom).toContain('<output>${project.build.directory}/generated-sources/openapi-job</output>');
  expect(pom).toMatch(/<artifactId>jakarta\.annotation-api<\/artifactId>\s*<scope>provided<\/scope>/);
  expect(pom).toContain('<artifactId>jackson-databind</artifactId>');
});

test('D2: a spec named after a Java keyword needs an explicit package', () => {
  expect(() => synth({ ...OPTIONS, specs: [{ name: 'public' }] }))
    .toThrow(/spec "public" cannot be a Java package segment.*org\.xpertss\.obeya\.api\.publicapi/);
  expect(() => synth({ ...OPTIONS, specs: [{ name: 'job-runner' }] })).toThrow(/cannot be a Java package segment/);
  expect(() => synth({ ...OPTIONS, specs: [{ name: 'Bad' }] })).toThrow(/lower case/);
  expect(() => synth({ ...OPTIONS, specs: [{ name: 'job' }, { name: 'job' }] })).toThrow(/listed twice/);
});

test('Spectral runs first in the build, and its CLI is pinned in the root package.json', () => {
  const snapshot = synth();
  const steps = snapshot['.projen/tasks.json'].tasks.test.steps;
  expect(steps[0]).toEqual({ spawn: 'openapi:lint' });
  expect(steps[1]).toEqual({ exec: 'mvn -B verify' });
  expect(snapshot['.projen/tasks.json'].tasks['openapi:lint'].steps[0].exec).toBe(
    'npx spectral lint specs/public/openapi.yaml specs/runner/openapi.yaml specs/job/openapi.yaml --ruleset .spectral.yaml --fail-severity error',
  );
  expect(snapshot['package.json'].devDependencies['@stoplight/spectral-cli']).toMatch(/^\d+\.\d+\.\d+$/);
  expect(snapshot['.spectral.yaml']).toEqual({ extends: ['spectral:oas'] });
});

test('the contract job runs the pinned oasdiff with the PR title through env', () => {
  const build = synth()['.github/workflows/build.yml'];
  const job = build.jobs.contract;
  expect(job.steps[0].with['fetch-depth']).toBe(0);
  const install = job.steps.find((s: any) => s.name.startsWith('Install oasdiff'));
  expect(install.run).toMatch(/echo "[0-9a-f]{64}  oasdiff_[\d.]+_linux_amd64\.tar\.gz" \| sha256sum -c -/);
  expect(install.run).not.toContain('checksums.txt');
  const check = job.steps[job.steps.length - 1];
  expect(check.run).toBe('npx projen openapi:check');
  expect(check.env.PR_TITLE).toBe('${{ github.event.pull_request.title }}');
});

test('breakingChangeCheck: false keeps the protocol-version check only', () => {
  const tasks = synth({ ...OPTIONS, breakingChangeCheck: false })['.projen/tasks.json'].tasks;
  expect(tasks['openapi:check'].steps[0].exec).toMatch(/ --no-breaking-gate$/);
  expect(synth()['.projen/tasks.json'].tasks['openapi:check'].steps[0].exec).not.toContain('--no-breaking-gate');
});

describe('no TypeScript client', () => {
  test('no ts-client, no workspace, and the publish job has no npm part', () => {
    const snapshot = synth();
    expect(snapshot['ts-client/package.json']).toBeUndefined();
    expect(snapshot['package.json'].workspaces).toBeUndefined();
    const job = snapshot['.github/workflows/publish-maven-central.yml'].jobs.publish;
    expect(job.permissions).toEqual({ contents: 'write' });
    expect(snapshot['.github/workflows/publish-maven-central.yml'].on.workflow_dispatch.inputs.skip_central).toBeUndefined();
    expect(job.steps.map((s: any) => s.name)).not.toContain('Publish the TypeScript client to npm');
  });

  test('the GitHub Release body comes from the contract release notes', () => {
    const tag = synth()['.github/workflows/publish-maven-central.yml'].jobs.publish.steps
      .find((s: any) => s.name === 'Tag and create the GitHub Release');
    expect(tag.run.split('\n')[0]).toBe('npx projen openapi:release-notes');
    expect(tag.run).toContain('--notes-file "$NOTES_FILE"');
    expect(tag.run).not.toContain('--generate-notes');
    expect(tag.env.NOTES_FILE).toBe('${{ runner.temp }}/release-notes.md');
  });
});

describe('with a TypeScript client', () => {
  test('an npm workspace with one subpath export per spec', () => {
    const snapshot = synth(WITH_TS);
    expect(snapshot['package.json'].workspaces).toEqual(['ts-client']);
    const pkg = snapshot['ts-client/package.json'];
    expect(pkg.name).toBe('@xpertss/obeya-api-client');
    expect(pkg.version).toBe('0.0.0');
    expect(pkg.files).toEqual(['dist']);
    expect(Object.keys(pkg.exports)).toEqual(['./public', './runner', './job']);
    expect(Object.keys(pkg.dependencies)).toEqual(['openapi-fetch']);
    expect(pkg.repository).toEqual({ type: 'git', url: 'git+https://github.com/xpertss/obeya-api.git', directory: 'ts-client' });
    expect(snapshot['ts-client/src/job.ts']).toMatch(/^\/\/ ~~ Generated by projen/);
    expect(snapshot['ts-client/src/job.ts']).toContain('export function createJobClient(options?: ClientOptions)');
    expect(snapshot['.gitignore']).toContain('/ts-client/src/generated/');
  });

  test('the build compiles the client after Maven', () => {
    const tasks = synth(WITH_TS)['.projen/tasks.json'].tasks;
    expect(tasks.test.steps.at(-1)).toEqual({ spawn: 'openapi:ts-client' });
    expect(tasks['openapi:ts-client'].steps.map((s: any) => s.exec)).toEqual([
      'npx openapi-typescript specs/public/openapi.yaml -o ts-client/src/generated/public.ts',
      'npx openapi-typescript specs/runner/openapi.yaml -o ts-client/src/generated/runner.ts',
      'npx openapi-typescript specs/job/openapi.yaml -o ts-client/src/generated/job.ts',
      'npx tsc -p ts-client',
    ]);
  });

  test('release order: Central, then npm, then the tag; the job may mint an OIDC token', () => {
    const workflow = synth(WITH_TS)['.github/workflows/publish-maven-central.yml'];
    const job = workflow.jobs.publish;
    const names: string[] = job.steps.map((s: any) => s.name);
    const central = names.indexOf('Publish to Maven Central');
    const npm = names.indexOf('Publish the TypeScript client to npm');
    const tag = names.indexOf('Tag and create the GitHub Release');
    expect(central).toBeGreaterThan(-1);
    expect(npm).toBeGreaterThan(central);
    expect(tag).toBeGreaterThan(npm);
    expect(job.permissions).toEqual({ 'contents': 'write', 'id-token': 'write' });
    expect(job.steps[npm].run).toContain('npm publish --workspace ts-client --provenance --access public');
  });

  test('dry_run builds both and publishes neither', () => {
    const steps: any[] = synth(WITH_TS)['.github/workflows/publish-maven-central.yml'].jobs.publish.steps;
    const dryRun = steps.filter((s) => /inputs\.dry_run(?!\w)/.test(s.if ?? '') && !/!inputs\.dry_run/.test(s.if));
    expect(dryRun.map((s) => s.name)).toEqual(['Build and sign (dry run)', 'Build the TypeScript client (dry run)']);
    expect(dryRun[1].run).toContain('npm publish --workspace ts-client --dry-run');
    for (const name of ['Publish to Maven Central', 'Publish the TypeScript client to npm', 'Tag and create the GitHub Release']) {
      expect(steps.find((s) => s.name === name).if).toContain('!inputs.dry_run');
    }
  });

  test('skip_central: Central is skipped, npm and the tag run, and a guard checks Central has the version', () => {
    const workflow = synth(WITH_TS)['.github/workflows/publish-maven-central.yml'];
    expect(workflow.on.workflow_dispatch.inputs.skip_central.type).toBe('boolean');
    const steps: any[] = workflow.jobs.publish.steps;
    const byName = (name: string) => steps.find((s) => s.name === name);
    expect(byName('Publish to Maven Central').if).toContain('!inputs.skip_central');
    expect(byName('Publish the TypeScript client to npm').if).toContain('(inputs.auto_publish || inputs.skip_central)');
    expect(byName('Tag and create the GitHub Release').if).toContain('(inputs.auto_publish || inputs.skip_central)');
    const guard = byName('Refuse skip_central for a version not on Central');
    expect(guard.if).toContain('inputs.skip_central');
    expect(guard.run).toContain('https://repo1.maven.org/maven2/org/xpertss/obeya/obeya-api/$VERSION/obeya-api-$VERSION.pom');
    expect(steps.indexOf(guard)).toBeLessThan(steps.indexOf(byName('Publish to Maven Central')));
    expect(byName('Explain the partial release').if).toBe("failure() && steps.publish.outcome == 'success'");
  });
});

test('specs default to every specs/<name>/openapi.yaml, in name order', () => {
  const outdir = mkdtempSync(join(tmpdir(), 'contract-'));
  for (const name of ['runner', 'job']) {
    mkdirSync(join(outdir, 'specs', name), { recursive: true });
    writeFileSync(join(outdir, 'specs', name, 'openapi.yaml'), 'openapi: 3.1.0\n');
  }
  mkdirSync(join(outdir, 'specs', 'notes'));
  const { specs: _ignored, ...rest } = OPTIONS;
  const project = new OpenApiContractProject({ ...rest, outdir });
  expect(project.specs.map((s) => s.name)).toEqual(['job', 'runner']);
});

test('a repo with no specs yet gets a sample spec', () => {
  const { specs: _ignored, ...rest } = OPTIONS;
  const snapshot = synthSnapshot(new OpenApiContractProject(rest));
  expect(snapshot['specs/example/openapi.yaml']).toMatchObject({ openapi: '3.1.0', info: { version: '1.0.0' } });
  expect(snapshot['java-client/pom.xml']).toContain('<id>client-example</id>');
});
