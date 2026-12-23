import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { VueViteAppProject, VueViteAppProjectOptions } from '../../src';
import { synthSnapshot } from '../util';

const NAME = '@acme/web';
const app = (options: Partial<VueViteAppProjectOptions> = {}) => new VueViteAppProject({ name: NAME, ...options });
const synth = (options: Partial<VueViteAppProjectOptions> = {}) => synthSnapshot(app(options));

describe('package.json', () => {
  const pkg = synth({ description: 'The Acme web app' })['package.json'];

  test('publishes only the built app, publicly, and is not a library', () => {
    expect(pkg.name).toBe(NAME);
    expect(pkg.description).toBe('The Acme web app');
    expect(pkg.files).toEqual(['dist']);
    expect(pkg.publishConfig).toEqual({ access: 'public' });
    expect(pkg.license).toBe('MIT');
    expect(pkg.main).toBeUndefined();
    expect(pkg.private).toBeUndefined();
  });

  test('names the GitHub repo, which npm checks on a trusted publish', () => {
    expect(pkg.repository.url).toBe('git+https://github.com/acme/web.git');
    const other = synth({ name: 'web', repositoryUrl: 'https://github.com/acme/site' });
    expect(other['package.json'].repository.url).toBe('git+https://github.com/acme/site.git');
    expect(() => app({ name: 'web' })).toThrow(/repositoryUrl/);
  });

  test('pins projen exactly, and has no Jest', () => {
    expect(pkg.devDependencies.projen).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.devDependencies['@xpertss/projen-types']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(JSON.stringify(pkg)).not.toContain('jest');
  });

  test('the router and the store are optional, and a version can be replaced', () => {
    expect(Object.keys(pkg.dependencies)).toEqual(['pinia', 'vue', 'vue-router']);
    const small = synth({ vueRouter: false, pinia: false, deps: ['vue@3.5.40'], devDeps: ['vite@8.4.0'] });
    expect(small['package.json'].dependencies).toEqual({ vue: '3.5.40' });
    expect(small['package.json'].devDependencies.vite).toBe('8.4.0');
    expect(small['src/router.ts']).toBeUndefined();
    expect(small['src/main.ts']).not.toMatch(/pinia|router/i);
  });

  test('Node comes from the pin the workflows use', () => {
    const snapshot = synth();
    const build = snapshot['.github/workflows/build.yml'].jobs.build.steps;
    const node = build.find((s: any) => s.uses?.startsWith('actions/setup-node')).with['node-version'];
    expect(snapshot['package.json'].engines.node).toBe(`>= ${node}`);
  });
});

test('a name, alias or directory that cannot work is refused', () => {
  expect(() => app({ name: 'Not A Name' })).toThrow(/npm package name/);
  expect(() => app({ pathAlias: { "a'b": 'src' } })).toThrow(/pathAlias/);
  expect(() => app({ pathAlias: { '@': '../src' } })).toThrow(/inside the repo/);
  expect(() => app({ vendorDirs: ['/abs'] })).toThrow(/inside the repo/);
});

describe('TypeScript only', () => {
  const snapshot = synth({ vendorDirs: ['vendor/widgets'] });

  test('no generated or sample file is JavaScript', () => {
    expect(Object.keys(snapshot).filter((f) => /\.(js|mjs|cjs)$/.test(f))).toEqual([]);
  });

  test('every project is strict and refuses JavaScript', () => {
    expect(snapshot['tsconfig.json'].references.map((r: any) => r.path)).toEqual([
      './tsconfig.app.json', './tsconfig.node.json', './tsconfig.vitest.json',
    ]);
    for (const name of ['app', 'node']) {
      expect(snapshot[`tsconfig.${name}.json`].compilerOptions).toMatchObject({
        allowJs: false, strict: true, noUncheckedIndexedAccess: true, noImplicitOverride: true, exactOptionalPropertyTypes: true,
      });
    }
    // the tests inherit it
    expect(snapshot['tsconfig.vitest.json'].extends).toBe('./tsconfig.app.json');
  });

  test('lint requires lang="ts" and the strict type-checked rules', () => {
    expect(snapshot['eslint.base.mts']).toContain('vueTsConfigs.strictTypeChecked');
    expect(snapshot['eslint.base.mts']).toContain("'vue/block-lang': ['error', { script: { lang: 'ts' } }]");
  });

  test('vendored code is type-checked, and free of style rules only', () => {
    expect(snapshot['tsconfig.app.json'].include).toContain('vendor/widgets/**/*');
    expect(snapshot['eslint.base.mts']).toMatch(/files: \['vendor\/widgets\/\*\*'\], rules: .*style\.map/);
    expect(snapshot['eslint.base.mts']).toMatch(/globalIgnores\((?!.*vendor)/);
    expect(synth()['eslint.base.mts']).not.toContain('style');
  });

  test('the build checks for JavaScript, types and lint before it builds and tests', () => {
    const { tasks } = snapshot['.projen/tasks.json'];
    expect(tasks['pre-compile'].steps.map((s: any) => s.spawn)).toEqual(['lint:no-js', 'typecheck', 'lint']);
    expect(tasks['lint:no-js'].steps[0].exec).not.toContain('vendor');
    expect(tasks.lint.steps[0]).toEqual({ exec: 'eslint . --max-warnings=0', receiveArgs: true });
    expect(tasks.compile.steps[0].exec).toBe('vite build');
    expect(tasks.test.steps[0].exec).toBe('vitest run --coverage');
  });
});

test('pathAlias is the same in TypeScript and Vite', () => {
  const snapshot = synth({ pathAlias: { '@': 'src', '~vendor': 'vendor' } });
  expect(snapshot['tsconfig.app.json'].compilerOptions.paths).toEqual({ '@/*': ['./src/*'], '~vendor/*': ['./vendor/*'] });
  expect(snapshot['vite.base.mts']).toContain("'@': fileURLToPath(new URL('./src', import.meta.url))");
  expect(snapshot['vite.base.mts']).toContain("'~vendor': fileURLToPath(new URL('./vendor', import.meta.url))");
});

test('devProxy sets the dev server proxy', () => {
  expect(synth()['vite.base.mts']).toContain("'/api': 'http://localhost:8080',");
  expect(synth({ devProxy: { '/v2': 'http://localhost:9000' } })['vite.base.mts']).toMatch(/proxy: \{\n\s+'\/v2': 'http:\/\/localhost:9000',\n\s+\}/);
});

describe('samples', () => {
  const synthInto = (outdir: string) => {
    const before = process.env.PROJEN_DISABLE_POST;
    process.env.PROJEN_DISABLE_POST = 'true';
    try {
      app({ outdir }).synth();
    } finally {
      if (before === undefined) {
        delete process.env.PROJEN_DISABLE_POST;
      } else {
        process.env.PROJEN_DISABLE_POST = before;
      }
    }
  };

  test('the app configs extend the generated ones', () => {
    const snapshot = synth();
    expect(snapshot['vite.config.mts']).toContain("from './vite.base.mts'");
    expect(snapshot['eslint.config.mts']).toContain("from './eslint.base.mts'");
  });

  test('are written once: edits stay, and a removed source file stays removed', () => {
    const outdir = fs.mkdtempSync(path.join(os.tmpdir(), 'vue-app-'));
    const file = (name: string) => path.join(outdir, name);
    try {
      synthInto(outdir);
      for (const name of ['vite.config.mts', 'eslint.config.mts', 'index.html', 'src/App.vue']) {
        fs.writeFileSync(file(name), 'mine\n');
      }
      fs.rmSync(file('src/router.ts'));
      synthInto(outdir);
      for (const name of ['vite.config.mts', 'eslint.config.mts', 'index.html', 'src/App.vue']) {
        expect(fs.readFileSync(file(name), 'utf8')).toBe('mine\n');
      }
      expect(fs.existsSync(file('src/router.ts'))).toBe(false);
    } finally {
      fs.rmSync(outdir, { recursive: true, force: true });
    }
  });
});

describe('release', () => {
  const { on, jobs } = synth()['.github/workflows/release.yml'];

  test('runs on every push to main', () => {
    expect(on.push.branches).toEqual(['main']);
    const { tasks } = synth()['.projen/tasks.json'];
    // only feat and fix commits make a new version
    expect(tasks.bump.env.RELEASABLE_COMMITS ?? tasks['bump:releasable-commits'].steps[0].exec).toMatch(/feat\|fix/);
  });

  test('publishes to npm by trusted publishing, in the npm environment, without a token', () => {
    const npm = jobs.release_npm;
    expect(npm.environment).toBe('npm');
    expect(npm.permissions['id-token']).toBe('write');
    expect(npm.steps.find((s: any) => s.name === 'Release').env.NPM_TRUSTED_PUBLISHER).toBe('true');
    expect(JSON.stringify(jobs)).not.toContain('NPM_TOKEN');
  });

  test('creates the GitHub Release after npm, from the files the job downloaded', () => {
    const job = jobs.release_github;
    expect(job.needs).toContain('release_npm');
    const names = job.steps.map((s: any) => s.name);
    const move = job.steps.find((s: any) => s.run === 'mv dist artifacts');
    expect(names.indexOf(move.name)).toBeGreaterThan(names.indexOf('Download build artifacts'));
    expect(names.indexOf(move.name)).toBeLessThan(names.indexOf('Release'));
    expect(job.steps.find((s: any) => s.name === 'Release').env.RELEASE_TAG_FILE).toBe('artifacts/releasetag.txt');
  });
});

test('Sonar gets a key without the npm scope, and is opt-in', () => {
  const scan = JSON.stringify(synth({ sonarHostUrl: 'https://sonar.example.org' })['.github/workflows/sonar.yml']);
  expect(scan).toContain('sonar.projectKey=xpertss_web ');
  expect(synth()['.github/workflows/sonar.yml']).toBeUndefined();
});

test('has the org workflows, and the code index unless turned off', () => {
  const files = Object.keys(synth());
  for (const name of ['build', 'release', 'codeindex', 'projen-drift-check', 'workflow-change-notice']) {
    expect(files).toContain(`.github/workflows/${name}.yml`);
  }
  const without = synth({ publishCodeIndex: false });
  expect(without['.github/workflows/codeindex.yml']).toBeUndefined();
  expect(without['package.json'].devDependencies['@sourcegraph/scip-typescript']).toBeUndefined();
});
