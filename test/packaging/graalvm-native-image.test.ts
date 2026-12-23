import { Testing } from 'projen';
import {
  DeployableRelease,
  GhcrImagePublish,
  GraalVmNativeImage,
  GraalVmNativeImageOptions,
  JavaMavenProject,
  NativeArch,
  NativeLinkage,
  RpmPackage,
} from '../../src';
import { synthSnapshot } from '../util';

const MAIN: GraalVmNativeImageOptions = { mainClass: 'com.example.Main' };

function cli(options: Partial<GraalVmNativeImageOptions> = {}, more: (project: JavaMavenProject) => void = () => {}) {
  const project = new JavaMavenProject({ name: 'acme-cli', groupId: 'com.example', artifactId: 'acme' });
  new GraalVmNativeImage(project, { ...MAIN, ...options });
  more(project);
  return project;
}

const manifest = (options: Partial<GraalVmNativeImageOptions> = {}) => synthSnapshot(cli(options))['.projen/native-image.json'];
const profile = (options: Partial<GraalVmNativeImageOptions> = {}): string =>
  /<id>native<\/id>[\s\S]*?<\/profile>/.exec(synthSnapshot(cli(options))['pom.xml'])![0];
const spawned = (snapshot: any, task: string) =>
  snapshot['.projen/tasks.json'].tasks[task].steps.map((s: any) => s.spawn ?? s.exec);
const stepNames = (job: any): string[] => job.steps.map((s: any) => s.name);
const step = (job: any, name: string) => job.steps.find((s: any) => s.name === name);

describe('GraalVmNativeImage', () => {
  test('is fully static, for any x86_64 CPU, named after the artifact, smoke-tested in an empty image', () => {
    expect(manifest()).toMatchObject({
      imageName: 'acme',
      mainClass: 'com.example.Main',
      arches: ['x86_64'],
      args: ['--static', '--libc=musl', '-march=compatibility'],
      smokeTest: ['--version'],
    });
    expect(manifest().builder).toMatch(/-muslib-ol9@sha256:[0-9a-f]{64}$/);
    expect(manifest().smokeImage).toBeUndefined();
  });

  test.each([
    [NativeLinkage.MOSTLY_STATIC, ['--static-nolibc', '-march=compatibility']],
    [NativeLinkage.DYNAMIC, ['-march=compatibility']],
  ])('%s uses the glibc container and is smoke-tested on Enterprise Linux 9', (linkage, args) => {
    const m = manifest({ linkage });
    expect(m.args).toEqual(args);
    expect(m.builder).not.toContain('muslib');
    expect(m.builder).toMatch(/@sha256:[0-9a-f]{64}$/);
    expect(m.smokeImage).toContain('rockylinux:9@');
  });

  test('buildArgs come last, so they win', () => {
    expect(manifest({ buildArgs: ['-march=x86-64-v3'] }).args.slice(-2)).toEqual(['-march=compatibility', '-march=x86-64-v3']);
  });

  test('the profile is explicit-only, and Maven never runs native-image', () => {
    const p = profile();
    expect(p).not.toContain('<activation>');
    expect(p).toContain('<goal>add-reachability-metadata</goal>');
    expect(p).toMatch(/<goal>copy-dependencies<\/goal>[\s\S]*<includeScope>runtime<\/includeScope>/);
    expect(p).not.toMatch(/<goal>(compile|compile-no-fork|build)<\/goal>/);
  });

  test('picocli-codegen runs in the native build only, and can be turned off', () => {
    const pom: string = synthSnapshot(cli())['pom.xml'];
    expect(profile()).toContain('<artifactId>picocli-codegen</artifactId>');
    expect(pom.split('<profiles>')[0]).not.toContain('picocli-codegen');
    expect(profile({ picocli: false })).not.toContain('picocli');
  });

  test('native.yml has one job per architecture, on a runner of that architecture', () => {
    const job = synthSnapshot(cli({ linkage: NativeLinkage.MOSTLY_STATIC, arches: [NativeArch.X86_64, NativeArch.AARCH64] }))['.github/workflows/native.yml'].jobs.native;
    expect(job.strategy.matrix.include).toEqual([
      { arch: 'x86_64', runner: 'ubuntu-latest' },
      { arch: 'aarch64', runner: 'ubuntu-24.04-arm' },
    ]);
    expect(job['runs-on']).toBe('${{ matrix.runner }}');
    expect(job.permissions).toEqual({ contents: 'read' });
    expect(stepNames(job).slice(-4)).toEqual(['Package the jar', 'Build the executable', 'Smoke test', 'Keep the executable']);
  });

  test('refuses what cannot be built', () => {
    expect(() => cli({ arches: [NativeArch.AARCH64] })).toThrow(/musl container is x86_64 only/);
    expect(() => cli({ arches: [] })).toThrow(/arches must not be empty/);
    expect(() => cli({ imageName: '../x' })).toThrow(/imageName/);
    expect(() => cli({ mainClass: 'not a class' })).toThrow(/mainClass/);
    expect(() => Testing.synth(cli({}, (p) => p.addModule({ dir: 'core', artifactId: 'core' })))).toThrow(/single-module/);
  });

  test('an RPM build builds the executable first', () => {
    const rpm = (p: JavaMavenProject) => { new RpmPackage(p, { name: 'acme', summary: 'Acme', description: 'Acme.' }); };
    expect(spawned(synthSnapshot(cli({}, rpm)), 'rpm:prepare')).toContain('native');
  });
});

describe('released by DeployableRelease', () => {
  const release = (more: (project: JavaMavenProject) => void = () => {}) => synthSnapshot(cli({}, (p) => {
    more(p);
    new DeployableRelease(p);
  }));
  const jobOf = (snapshot: any) => snapshot['.github/workflows/release.yml'].jobs.release;

  test('alone: built with the release version, smoke-tested, signed, attested, then attached', () => {
    const snapshot = release();
    const job = jobOf(snapshot);
    expect(spawned(snapshot, 'release:build').slice(-1)).toEqual(['native']);
    expect(stepNames(job).slice(6)).toEqual([
      'Build',
      'Smoke test the native executable',
      'Write the checksums',
      'Keep the native executable (dry run)',
      expect.stringMatching(/^Install cosign/),
      'Sign the native executable (cosign keyless)',
      'Attest the native executable (build provenance)',
      'Create the tag and the GitHub Release',
      'No index repo',
    ]);
    expect(job.permissions).toEqual({ 'contents': 'write', 'id-token': 'write', 'attestations': 'write' });
    expect(step(job, 'Create the tag and the GitHub Release').run).toContain(
      'dist/native/acme-linux-x86_64 dist/native/acme-linux-x86_64.sigstore.json dist/native/SHA256SUMS',
    );
  });

  test('nothing is signed in a dry run', () => {
    const job = jobOf(release());
    for (const name of ['Sign the native executable (cosign keyless)', 'Attest the native executable (build provenance)']) {
      expect(step(job, name).if).toContain('!inputs.dry_run');
    }
  });

  test('with an RPM there is one SHA256SUMS, written after the RPMs are signed', () => {
    const job = jobOf(release((p) => { new RpmPackage(p, { name: 'acme', summary: 'Acme', description: 'Acme.' }); }));
    const names = stepNames(job);
    expect(names.indexOf('Write the checksums')).toBeGreaterThan(names.indexOf('Sign the RPMs'));
    expect(step(job, 'Create the tag and the GitHub Release').run.match(/\S*SHA256SUMS/g)).toEqual(['dist/native/SHA256SUMS']);
  });

  test('with an image, cosign is installed once', () => {
    const job = jobOf(release((p) => { new GhcrImagePublish(p, { imageName: 'acme' }); }));
    expect(stepNames(job).filter((n) => n.startsWith('Install cosign'))).toHaveLength(1);
    expect(job.permissions).toMatchObject({ packages: 'write' });
  });

  test('refuses an architecture its one job cannot build', () => {
    expect(() => synthSnapshot(cli({ linkage: NativeLinkage.DYNAMIC, arches: [NativeArch.AARCH64] }, (p) => { new DeployableRelease(p); })))
      .toThrow(/x86_64 native executables only/);
  });
});
