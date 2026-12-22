import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Testing } from 'projen';
import { DnfRepositorySiteProject, DnfRepositorySiteProjectOptions } from '../../src';
import { synthSnapshot } from '../util';

// DnfRepositorySiteProject: the generated files, the workflows and the option checks.

const ACME: DnfRepositorySiteProjectOptions = {
  name: 'acme-packages',
  keyName: 'RPM-GPG-KEY-acme',
  sources: [{ repo: 'acme/acme-server' }, { repo: 'acme/acme-cli', packages: ['acme-cli'] }],
};

const step = (job: any, name: string) => job.steps.find((s: any) => s.name === name);

describe('DnfRepositorySiteProject', () => {
  const snapshot = synthSnapshot(new DnfRepositorySiteProject(ACME));

  test('writes the manifest with the defaults, and ignores the build output', () => {
    const manifest = snapshot['.projen/dnf-site.json'];
    expect(manifest).toMatchObject({
      sources: [{ repo: 'acme/acme-server' }, { repo: 'acme/acme-cli', packages: ['acme-cli'] }],
      localPackages: [],
      channels: [
        { name: 'stable', path: '', includePrereleases: false },
        { name: 'testing', path: 'testing', includePrereleases: true },
      ],
      dists: ['el9', 'el10'],
      arches: ['x86_64', 'noarch'],
      keep: 5,
      keyName: 'RPM-GPG-KEY-acme',
      siteFiles: ['install.sh'],
      createrepo: '0.20.1',
    });
    expect(Object.keys(manifest.images)).toEqual(['el9', 'el10']);
    expect(manifest.images.el9).toMatch(/@sha256:[0-9a-f]{64}$/);
    expect(snapshot['.gitignore']).toContain('/dist/dnf-site/');
  });

  test('install.sh is a sample: written once, then the repo\'s own', () => {
    expect(snapshot['install.sh']).toMatch(/^#!\/bin\/sh/);
    expect(snapshot['install.sh']).toContain('stable) path="" ;;');
    expect(snapshot['install.sh']).toContain('testing) path="testing/" ;;');
    expect(snapshot['install.sh']).toContain('repo_gpgcheck=1');
    const dir = mkdtempSync(join(tmpdir(), 'site-'));
    writeFileSync(join(dir, 'install.sh'), '# mine\n');
    expect(synthSnapshot(new DnfRepositorySiteProject({ ...ACME, outdir: dir }))['install.sh']).toBe('# mine\n');
  });

  test('the site task rebuilds locally with a throwaway key', () => {
    const tasks = snapshot['.projen/tasks.json'].tasks;
    expect(tasks.site.steps).toEqual([
      { spawn: 'site:plan' },
      { spawn: 'site:fetch' },
      { spawn: 'site:build' },
      { exec: 'node node_modules/@xpertss/projen-types/lib/packaging/dnf-site.js sign --ephemeral' },
      { spawn: 'site:verify' },
    ]);
    expect(tasks['site:build'].steps).toEqual([{ exec: 'node node_modules/@xpertss/projen-types/lib/packaging/dnf-site.js build', receiveArgs: true }]);
  });

  describe('rebuild-index.yml', () => {
    const workflow = snapshot['.github/workflows/rebuild-index.yml'];
    const job = workflow.jobs.rebuild;

    test('runs on a source release dispatch, by hand, and when the site files, key or options change; no schedule', () => {
      expect(workflow.on).toEqual({
        repository_dispatch: { types: ['package-release'] },
        workflow_dispatch: {},
        push: { branches: ['main'], paths: ['RPM-GPG-KEY-acme', 'install.sh', '.projen/dnf-site.json'] },
      });
      const custom = synthSnapshot(new DnfRepositorySiteProject({ ...ACME, dispatchEventType: 'acme-release' }));
      expect(custom['.github/workflows/rebuild-index.yml'].on.repository_dispatch).toEqual({ types: ['acme-release'] });
    });

    test('only main, one run at a time, none cancelled', () => {
      expect(job.if).toContain("github.ref == 'refs/heads/main'");
      expect(job.concurrency).toEqual({ 'group': 'pages', 'cancel-in-progress': false });
    });

    test('Pages permissions only, in the Pages environment that holds the signing key', () => {
      expect(job.permissions).toEqual({ 'contents': 'read', 'pages': 'write', 'id-token': 'write' });
      expect(job.environment).toEqual({ name: 'github-pages', url: '${{ steps.deployment.outputs.page_url }}' });
      expect(step(job, 'Sign the metadata').env).toEqual({
        RPM_GPG_PRIVATE_KEY: '${{ secrets.RPM_GPG_PRIVATE_KEY }}',
        RPM_GPG_PASSPHRASE: '${{ secrets.RPM_GPG_PASSPHRASE }}',
      });
    });

    test('plans, downloads, builds, signs and verifies before it deploys the Pages artifact', () => {
      expect(job.steps.map((s: any) => s.run ?? s.uses)).toEqual([
        'actions/checkout@v7',
        'actions/setup-node@v7',
        expect.stringContaining('npm ci --ignore-scripts'),
        'npx projen site:plan',
        'npx projen site:fetch',
        'npx projen site:build',
        'npx projen site:sign',
        'npx projen site:verify',
        'actions/upload-pages-artifact@v5',
        'actions/deploy-pages@v5',
      ]);
      expect(step(job, 'Upload the site').with).toEqual({ path: 'dist/dnf-site/site' });
      expect(step(job, 'Read the Releases and plan the channels').env).toEqual({ GH_TOKEN: '${{ github.token }}' });
    });

    test('sourceTokenSecret replaces the job token for reading the sources', () => {
      const p = synthSnapshot(new DnfRepositorySiteProject({ ...ACME, sourceTokenSecret: 'SOURCES_TOKEN' }));
      expect(step(p['.github/workflows/rebuild-index.yml'].jobs.rebuild, 'Read the Releases and plan the channels').env)
        .toEqual({ GH_TOKEN: '${{ secrets.SOURCES_TOKEN }}' });
    });
  });

  test('site.yml rebuilds on pull requests with a throwaway key, reads only, and deploys nothing', () => {
    const job = snapshot['.github/workflows/site.yml'].jobs.site;
    expect(snapshot['.github/workflows/site.yml'].on).toEqual({ pull_request: {}, workflow_dispatch: {} });
    expect(job.permissions).toEqual({ contents: 'read' });
    expect(job.steps.map((s: any) => s.run ?? s.uses).pop()).toBe('npx projen site');
    expect(JSON.stringify(job)).not.toMatch(/secrets\.|pages/);
  });

  test('every workflow states its purpose', () => {
    const raw = Testing.synth(new DnfRepositorySiteProject(ACME));
    for (const file of ['rebuild-index', 'site']) {
      expect(raw[`.github/workflows/${file}.yml`]).toMatch(/^# Purpose: /m);
    }
  });

  describe('localPackages', () => {
    const local = synthSnapshot(new DnfRepositorySiteProject({
      ...ACME,
      localPackages: [{ name: 'acme', summary: 'Acme', description: 'All of Acme.', requires: ['acme-server', 'acme-cli'] }],
    }));

    test('are RpmPackages released by this repo\'s DeployableRelease, without a dispatch', () => {
      expect(local['.projen/dnf-site.json'].localPackages).toEqual(['acme']);
      expect(local['packaging/rpm/acme.spec']).toMatch(/^Requires: +acme-server$/m);
      expect(local['.github/workflows/release.yml'].jobs.release).toBeDefined();
      expect(local['.github/workflows/reject-release.yml']).toBeDefined();
      expect(local['.github/workflows/release-promoted.yml']).toBeUndefined();
      expect(JSON.stringify(local['.github/workflows/release.yml'])).not.toContain('dispatches');
    });

    test('their release and rejection runs, and promotions and deletions by hand, start the rebuild', () => {
      const on = local['.github/workflows/rebuild-index.yml'].on;
      expect(on.workflow_run).toEqual({ workflows: ['release', 'reject-release'], types: ['completed'] });
      expect(on.release).toEqual({ types: ['released', 'deleted'] });
      expect(local['.github/workflows/rebuild-index.yml'].jobs.rebuild.if)
        .toContain("(github.event_name != 'workflow_run' || github.event.workflow_run.conclusion == 'success')");
    });
  });

  test('refuses bad options', () => {
    const bad = (extra: Partial<DnfRepositorySiteProjectOptions>) => () => new DnfRepositorySiteProject({ ...ACME, ...extra });
    expect(bad({ keep: 1 })).toThrow(/keep is 1; it must be a whole number of at least 2/);
    expect(bad({ keep: 2.5 })).toThrow(/keep is 2.5/);
    expect(bad({ sources: [{ repo: 'acme' }] })).toThrow(/"acme" is not owner\/repo/);
    expect(bad({ sources: [{ repo: 'a/b' }, { repo: 'a/b' }] })).toThrow(/listed twice/);
    expect(bad({ sources: [{ repo: 'a/b', packages: [] }] })).toThrow(/packages must not be empty/);
    expect(bad({ dists: ['el8'] })).toThrow(/unknown dist "el8"/);
    expect(bad({ arches: ['noarch'] })).toThrow(/needs a machine arch/);
    expect(bad({ arches: ['s390x'] })).toThrow(/unknown arch/);
    expect(bad({ channels: [] })).toThrow(/at least one channel/);
    expect(bad({ channels: [{ name: 'a', path: '', includePrereleases: false }, { name: 'b', path: '', includePrereleases: true }] })).toThrow(/unique/);
    expect(bad({ channels: [{ name: 'a', path: '/x/', includePrereleases: false }] })).toThrow(/path "\/x\/"/);
    expect(bad({ keyName: '../key' })).toThrow(/keyName/);
    expect(bad({ siteFiles: ['el9/x.sh'] })).toThrow(/clash/);
    expect(bad({ siteFiles: ['testing'] })).toThrow(/clash/);
    expect(bad({ siteFiles: ['../x'] })).toThrow(/inside the repo/);
  });

  test('a committed key must be ASCII-armored; a missing one only warns', () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-'));
    writeFileSync(join(dir, 'RPM-GPG-KEY-acme'), 'binary');
    expect(() => new DnfRepositorySiteProject({ ...ACME, outdir: dir })).toThrow(/not an ASCII-armored public key/);
    expect(() => new DnfRepositorySiteProject({ ...ACME, sources: [] })).not.toThrow();
  });
});
