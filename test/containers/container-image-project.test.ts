import { Testing } from 'projen';
import {
  ContainerImageProject,
  ContainerImageProjectOptions,
  DeployableRelease,
  GhcrImagePublish,
  JavaSpringBootProject,
  RpmPackage,
} from '../../src';
import { synthSnapshot } from '../util';

// GhcrImagePublish and ContainerImageProject.

const JOB_BASE: ContainerImageProjectOptions = {
  name: 'acme-images',
  images: [{ imageName: 'job-base', smokeTest: ['git --version', 'node --version'] }],
};

const stepNames = (job: any): string[] => job.steps.map((s: any) => s.name);
const step = (job: any, name: string) => job.steps.find((s: any) => s.name === name);

describe('ContainerImageProject', () => {
  const snapshot = synthSnapshot(new ContainerImageProject(JOB_BASE));

  test('writes the manifest, a sample Containerfile, and ignores the built images', () => {
    expect(snapshot['.projen/images.json'].images).toEqual([{
      imageName: 'job-base',
      containerfile: 'Containerfile',
      context: '.',
      platform: 'linux/amd64',
      smokeTest: ['git --version', 'node --version'],
      buildArgs: {},
    }]);
    expect(snapshot.Containerfile).toMatch(/^FROM registry\.access\.redhat\.com\/ubi10\/ubi-minimal/m);
    expect(snapshot['.gitignore']).toContain('/dist/images/');
  });

  test('defaults to one image named after the project, with a smoke test', () => {
    const images = synthSnapshot(new ContainerImageProject({ name: 'acme-base' }))['.projen/images.json'].images;
    expect(images.map((i: any) => i.imageName)).toEqual(['acme-base']);
    expect(images[0].smokeTest).toHaveLength(1);
  });

  test('has no continuous release, and no RPM workflow', () => {
    expect(snapshot['.github/workflows/rpm.yml']).toBeUndefined();
    expect(Object.keys(snapshot['.github/workflows/release.yml'].on)).toEqual(['workflow_dispatch']);
  });

  describe('release.yml', () => {
    const workflow = snapshot['.github/workflows/release.yml'];
    const job = workflow.jobs.release;

    test('is a full release by default, with the image permissions', () => {
      expect(workflow.on.workflow_dispatch.inputs.prerelease.default).toBe(false);
      expect(job.permissions).toEqual({ 'contents': 'write', 'packages': 'write', 'id-token': 'write', 'attestations': 'write' });
      expect(job.environment).toBe('release');
    });

    test('checks the tag, then builds, smoke-tests and gate-scans before pushing, and pushes before the Release', () => {
      const names = stepNames(job);
      const at = (n: string) => names.indexOf(n);
      expect(at('Refuse a version whose image tag exists')).toBeGreaterThan(at('Log in to GHCR'));
      expect(at('Build image job-base')).toBeGreaterThan(at('Refuse a version whose image tag exists'));
      expect(at('Smoke test image job-base')).toBe(at('Build image job-base') + 1);
      expect(at('Scan image job-base (fails on a fixable critical)')).toBe(at('Smoke test image job-base') + 1);
      expect(at('Push image job-base (digest first, then the tags)')).toBeGreaterThan(at('Scan image job-base (fails on a fixable critical)'));
      expect(at('Sign image job-base (cosign keyless)')).toBe(at('Push image job-base (digest first, then the tags)') + 1);
      expect(at('Attest image job-base (build provenance)')).toBe(at('Sign image job-base (cosign keyless)') + 1);
      expect(at('Create the tag and the GitHub Release')).toBeGreaterThan(at('Attest image job-base (build provenance)'));
      expect(names).not.toContain('Build the RPMs');
    });

    test('a release build pulls the base again; the version is the only tag pushed', () => {
      expect(step(job, 'Build image job-base').run).toBe('npx projen image:build --image job-base --pull');
      expect(step(job, 'Build image job-base').env).toEqual({ VERSION: '${{ steps.version.outputs.version }}' });
      expect(step(job, 'Push image job-base (digest first, then the tags)').run).toBe('npx projen image:publish --image job-base --tag "$VERSION"');
      const pushes = job.steps.filter((s: any) => s.run?.includes('image:publish')).map((s: any) => s.run);
      expect(pushes.join('\n')).not.toMatch(/latest/);
    });

    test('a dry run builds, smoke-tests and scans, and pushes and signs nothing', () => {
      expect(step(job, 'Scan image job-base (fails on a fixable critical)').if).toBe("steps.version.outputs.release == 'true'");
      for (const name of ['Install cosign 3.1.7', 'Push image job-base (digest first, then the tags)', 'Sign image job-base (cosign keyless)', 'Attest image job-base (build provenance)']) {
        expect(step(job, name).if).toBe("steps.version.outputs.release == 'true' && !inputs.dry_run");
      }
    });

    test('signs keyless and attests the pushed digest', () => {
      expect(step(job, 'Sign image job-base (cosign keyless)')).toMatchObject({
        run: 'cosign sign --yes "$IMAGE@$DIGEST"',
        env: { IMAGE: '${{ steps.image-0.outputs.image }}', DIGEST: '${{ steps.image-0.outputs.digest }}' },
      });
      expect(step(job, 'Attest image job-base (build provenance)')).toMatchObject({
        uses: 'actions/attest-build-provenance@v4',
        with: { 'subject-name': '${{ steps.image-0.outputs.image }}', 'subject-digest': '${{ steps.image-0.outputs.digest }}', 'push-to-registry': true },
      });
    });

    test('installs pinned, checksummed Trivy and cosign', () => {
      expect(step(job, 'Install Trivy 0.77.0').run).toMatch(/sha256sum -c -/);
      expect(step(job, 'Install cosign 3.1.7').run).toMatch(/[0-9a-f]{64} {2}\$RUNNER_TEMP\/bin\/cosign" \| sha256sum -c -/);
    });

    test('the Release notes list each image with its digest, and no assets are attached', () => {
      const create = step(job, 'Create the tag and the GitHub Release');
      expect(create.env).toMatchObject({ IMAGE_0: '${{ steps.image-0.outputs.image }}', DIGEST_0: '${{ steps.image-0.outputs.digest }}' });
      expect(create.run).toContain('--notes-file "$notes" --generate-notes $flag');
      expect(create.run).not.toContain('.rpm');
    });

    test('needs no registry secret', () => {
      expect(JSON.stringify(workflow)).not.toMatch(/secrets\./);
    });
  });

  describe('rebuild.yml', () => {
    const workflow = snapshot['.github/workflows/rebuild.yml'];
    const rebuild = workflow.jobs.rebuild;
    const scan = workflow.jobs.scan;

    test('runs weekly by default, or by hand', () => {
      expect(workflow.on).toEqual({ schedule: [{ cron: '0 6 * * 1' }], workflow_dispatch: {} });
      const custom = synthSnapshot(new ContainerImageProject({ ...JOB_BASE, rebuildSchedule: '0 3 * * *' }));
      expect(custom['.github/workflows/rebuild.yml'].on.schedule).toEqual([{ cron: '0 3 * * *' }]);
    });

    test('checks out the latest release tag, not main, and does nothing before the first release', () => {
      const tag = step(rebuild, 'Check out the latest release');
      expect(tag.run).toContain("git tag --list 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname");
      expect(tag.run).toContain('git checkout --quiet "$tag"');
      expect(tag.run).toContain('There is no release yet');
      expect(step(rebuild, 'Build image job-base').if).toBe("steps.tag.outputs.version != ''");
    });

    test('rebuilds with --pull and pushes a dated tag only; the version tag never moves', () => {
      expect(step(rebuild, 'Build image job-base').run).toBe('npx projen image:build --image job-base --pull');
      const push = step(rebuild, 'Push image job-base (digest first, then the tags)');
      expect(push.run).toBe('npx projen image:publish --image job-base --tag "$VERSION-$DATE"');
      expect(push.env).toMatchObject({ VERSION: '${{ steps.tag.outputs.version }}', DATE: '${{ steps.tag.outputs.date }}' });
    });

    test('pushes even with a fixable critical; the separate scan job then fails', () => {
      expect(stepNames(rebuild).some((n) => n.startsWith('Scan image'))).toBe(false);
      expect([scan.needs].flat()).toEqual(['rebuild']);
      const gate = step(scan, 'Scan the pushed image job-base (fails on a fixable critical)');
      expect(gate.run).toBe('npx projen image:scan --image job-base --gate --ref "$REF"');
      expect(gate.env.REF).toBe('${{ needs.rebuild.outputs.image-0 }}@${{ needs.rebuild.outputs.digest-0 }}');
      expect(rebuild.outputs['digest-0']).toBe('${{ steps.image-0.outputs.digest }}');
    });
  });

  test('every workflow states its purpose', () => {
    const raw = Testing.synth(new ContainerImageProject(JOB_BASE));
    for (const file of ['image', 'release', 'rebuild', 'reject-release']) {
      expect(raw[`.github/workflows/${file}.yml`]).toMatch(/^# Purpose: /m);
    }
  });
});

describe('image.yml (pull requests)', () => {
  const job = synthSnapshot(new ContainerImageProject({
    ...JOB_BASE,
    images: [{ imageName: 'job-base' }, { imageName: 'stub-model', containerfile: 'stub/Containerfile', context: 'stub' }],
  }))['.github/workflows/image.yml'].jobs.image;

  test('one job per image; builds, smoke-tests and reports, pushing nothing', () => {
    expect(job.strategy.matrix.image).toEqual(['job-base', 'stub-model']);
    expect(job.permissions).toEqual({ 'contents': 'read', 'security-events': 'write' });
    const runs = job.steps.map((s: any) => s.run).filter(Boolean);
    expect(runs).toContain('npx projen image:build --image ${{ matrix.image }}');
    expect(runs).toContain('npx projen image:smoke --image ${{ matrix.image }}');
    expect(runs).toContain('npx projen image:scan --image ${{ matrix.image }}');
    expect(runs.join('\n')).not.toMatch(/publish|--gate|login/);
  });

  test('uploads the SARIF report without failing the job', () => {
    const upload = step(job, 'Upload the scan to code scanning');
    expect(upload.uses).toBe('github/codeql-action/upload-sarif@v4');
    expect(upload['continue-on-error']).toBe(true);
  });
});

describe('GhcrImagePublish', () => {
  const server = () => new JavaSpringBootProject({ name: 'acme-server', groupId: 'com.example', artifactId: 'acme-server' });

  test('on a Java project, the tasks build what the image packages first', () => {
    const project = server();
    new GhcrImagePublish(project, { imageName: 'acme-server', smokeTest: ['java -version'] });
    const tasks = synthSnapshot(project)['.projen/tasks.json'].tasks;
    expect(tasks['image:prepare'].steps).toEqual([{ exec: 'mvn -B package -DskipTests' }]);
    expect(tasks.image.steps).toEqual([{ spawn: 'image:prepare' }, { spawn: 'image:build' }, { spawn: 'image:smoke' }]);
  });

  test('with RPMs, DeployableRelease pushes the image after the RPMs are signed and before the Release', () => {
    const project = server();
    new RpmPackage(project, { name: 'acme-server', summary: 'Acme server', description: 'The Acme server.' });
    new GhcrImagePublish(project, { imageName: 'acme-server' });
    new DeployableRelease(project);
    const workflow = synthSnapshot(project)['.github/workflows/release.yml'];
    const job = workflow.jobs.release;
    const names = stepNames(job);
    expect(names.indexOf('Build image acme-server')).toBeGreaterThan(names.indexOf('Sign the RPMs'));
    expect(names.indexOf('Push image acme-server (digest first, then the tags)')).toBeLessThan(names.indexOf('Create the tag and the GitHub Release'));
    const create = step(job, 'Create the tag and the GitHub Release');
    expect(create.run).toContain('--notes-file "$notes" --generate-notes $flag');
    expect(create.run).toContain('dist/rpm/*/*/*.rpm dist/rpm/SHA256SUMS');
    // A deployable's release is a candidate first, and its image is pushed too.
    expect(workflow.on.workflow_dispatch.inputs.prerelease.default).toBe(true);
  });

  test('refuses a bad name, several platforms, an unknown platform, a VERSION build arg, and a path outside the repo', () => {
    expect(() => new GhcrImagePublish(server(), { imageName: 'Acme' })).toThrow(/lowercase/);
    expect(() => new GhcrImagePublish(server(), { imageName: 'a', platforms: ['linux/amd64', 'linux/arm64'] })).toThrow(/one platform/);
    expect(() => new GhcrImagePublish(server(), { imageName: 'a', platforms: ['linux/s390x'] })).toThrow(/unknown platform/);
    expect(() => new GhcrImagePublish(server(), { imageName: 'a', buildArgs: { VERSION: 'x' } })).toThrow(/VERSION is always set/);
    expect(() => new GhcrImagePublish(server(), { imageName: 'a', context: '../x' })).toThrow(/inside the repo/);
  });

  test('without a release, a project only gets the PR workflow', () => {
    const project = server();
    new GhcrImagePublish(project, { imageName: 'acme-server' });
    const snapshot = synthSnapshot(project);
    expect(snapshot['.github/workflows/image.yml']).toBeDefined();
    expect(snapshot['.github/workflows/release.yml']).toBeUndefined();
  });
});
