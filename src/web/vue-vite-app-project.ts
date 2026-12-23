import { posix } from 'node:path';
import { JsonFile, SampleDir, SampleFile, Task, github, javascript } from 'projen';
import { VueViteAppProjectOptions } from './options';
import { ESLINT_CONFIG, VITE_CONFIG, indexHtml, sampleSources } from './samples';
import { NPM_CI_STEP, SETUP_NODE_STEP, WORKFLOW_NODE_VERSION } from '../common/ci-steps';
import { CodeIndexWorkflow } from '../common/code-index-workflow';
import { PUBLIB_VERSION, SCIP_TYPESCRIPT_VERSION, VUE_TOOLCHAIN, VUE_VERSIONS } from '../common/constants';
import { markedTextFile } from '../common/marked-text-file';
import { PROJEN_TYPES_VERSION, PROJEN_VERSION, applyOrgConventions, continuousReleaseOptions } from '../common/org-conventions';
import { SonarWorkflow } from '../common/sonar-workflow';
import { noteWorkflowPurpose } from '../common/workflow-purpose';

/** Where the release stages the tarball and the changelog. Not `dist`, which is published. */
const ARTIFACTS_DIR = 'artifacts';
const TOOLS = 'node_modules/@xpertss/projen-types/lib';
const PACKAGE_NAME = /^(?:@([a-z0-9][a-z0-9._-]*)\/)?([a-z0-9][a-z0-9._-]*)$/;
const ALIAS = /^[A-Za-z0-9@~#$_-]+$/;
const DIRECTORY = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

/** On top of `strict`, for the app, its tests and the tool configs alike. */
const STRICTER = {
  allowJs: false,
  strict: true,
  noUncheckedIndexedAccess: true,
  noImplicitOverride: true,
  exactOptionalPropertyTypes: true,
};

/**
 * A Vue 3 app built with Vite, in TypeScript only, whose built assets are
 * published to npmjs.com.
 *
 * - `npx projen build` type-checks, lints, builds into `dist/` and runs the
 *   Vitest tests. `npx projen dev` starts the dev server.
 * - The shared configuration is generated (`vite.base.mts`,
 *   `eslint.base.mts`, the `tsconfig` files). The app's own is written once
 *   and extends it (`vite.config.mts`, `eslint.config.mts`), as is the sample
 *   app.
 * - Every `feat:` or `fix:` pushed to `main` releases: it publishes `dist/`
 *   to npm by trusted publishing, tags the version and creates a GitHub
 *   Release.
 */
export class VueViteAppProject extends javascript.NodeProject {
  /** Starts the Vite dev server (`dev`). */
  public readonly devTask: Task;

  /** Type-checks the app, its tests and the tool configs (`typecheck`). */
  public readonly typecheckTask: Task;

  /** Lints everything, warnings included (`lint`). */
  public readonly lintTask: Task;

  /** Set only when `sonarHostUrl` is provided. */
  public readonly sonarWorkflow?: SonarWorkflow;

  constructor(options: VueViteAppProjectOptions) {
    const parsed = PACKAGE_NAME.exec(options.name);
    if (!parsed) {
      throw new Error(`VueViteAppProject: name "${options.name}" is not an npm package name.`);
    }
    const [, scope, baseName] = parsed;
    const repositoryUrl = options.repositoryUrl ?? (scope ? `https://github.com/${scope}/${baseName}` : undefined);
    if (!repositoryUrl) {
      throw new Error(`VueViteAppProject: "${options.name}" has no scope to derive the GitHub repo from, so set repositoryUrl.`);
    }
    const pathAlias = options.pathAlias ?? { '@': 'src' };
    const vendorDirs = options.vendorDirs ?? [];
    for (const alias of Object.keys(pathAlias)) {
      if (!ALIAS.test(alias)) {
        throw new Error(`VueViteAppProject: pathAlias "${alias}" may hold only letters, digits and @~#$_-.`);
      }
    }
    for (const dir of [...Object.values(pathAlias), ...vendorDirs]) {
      if (!DIRECTORY.test(dir) || dir.split('/').some((part) => part === '.' || part === '..')) {
        throw new Error(`VueViteAppProject: "${dir}" is not a directory inside the repo, like src or vendor/widgets.`);
      }
    }
    const license = options.license ?? 'MIT';

    super({
      // Forwarded for the marker `projen new` hides in it, which makes it
      // write the first `.projenrc.ts`.
      ...options,
      ...continuousReleaseOptions(),
      defaultReleaseBranch: 'main',
      packageManager: javascript.NodePackageManager.NPM,
      repository: `git+${repositoryUrl.replace(/\.git$/, '')}.git`,
      npmAccess: javascript.NpmAccess.PUBLIC,
      // Not a library: the package has nothing to import.
      entrypoint: '',
      // `files` in package.json decides what is published.
      npmignoreEnabled: false,
      // LICENSE is written by the org conventions.
      licensed: false,
      jest: false,
      // `.projenrc.ts`, attached by the org conventions.
      projenrcJs: false,
      projenVersion: PROJEN_VERSION,
      minNodeVersion: WORKFLOW_NODE_VERSION,
      workflowNodeVersion: WORKFLOW_NODE_VERSION,
      artifactsDirectory: ARTIFACTS_DIR,
      jsiiReleaseVersion: PUBLIB_VERSION,
      githubOptions: { pullRequestLint: false },
      projenCredentials: options.projenCredentials ?? github.GithubCredentials.fromApp(),
      // Fail a pull request on drift instead of committing to it.
      buildWorkflowOptions: { mutableBuild: false },
      // projen moves only with this package, which names it as a peer.
      depsUpgradeOptions: { exclude: ['projen'] },
    });

    this.addFields({ license, files: ['dist'] });
    this.addDevDeps(`@xpertss/projen-types@${PROJEN_TYPES_VERSION}`);
    this.addToolchain(options);
    for (const dir of ['dist', 'coverage', ARTIFACTS_DIR]) {
      this.addGitIgnore(`/${dir}/`);
    }

    applyOrgConventions(this, { ...options, license });

    this.addTypeScriptConfig(pathAlias, vendorDirs);
    this.addEslintConfig(vendorDirs);
    this.addViteConfig(pathAlias, options.devProxy ?? { '/api': 'http://localhost:8080' });
    new SampleFile(this, 'index.html', { contents: text(indexHtml(baseName)) });
    // Written only while there is no `src/`, so a file the app removes stays removed.
    new SampleDir(this, 'src', {
      files: sampleSources({ title: baseName, vueRouter: options.vueRouter ?? true, pinia: options.pinia ?? true }),
    });

    this.devTask = this.addTask('dev', { description: 'Start the Vite dev server' });
    this.devTask.exec('vite', { receiveArgs: true });
    this.typecheckTask = this.addTask('typecheck', { description: 'Type-check the app, its tests and the tool configs' });
    this.typecheckTask.exec('vue-tsc --build');
    const noJs = this.addTask('lint:no-js', { description: 'Fail on any JavaScript file: the project is TypeScript only' });
    noJs.exec(`node ${TOOLS}/web/no-js.js dist coverage ${ARTIFACTS_DIR}`);
    this.lintTask = this.addTask('lint', { description: 'Lint everything; --fix repairs what it can' });
    this.lintTask.exec('eslint . --max-warnings=0', { receiveArgs: true });
    this.preCompileTask.spawn(noJs);
    this.preCompileTask.spawn(this.typecheckTask);
    this.preCompileTask.spawn(this.lintTask);
    this.compileTask.exec('vite build');
    this.testTask.exec('vitest run --coverage', { receiveArgs: true });

    this.release!.publisher.publishToNpm({
      registry: this.package.npmRegistry,
      trustedPublishing: true,
      githubEnvironment: 'npm',
    });
    // projen's publish jobs download the artifacts to `dist` whatever the
    // artifacts directory is, but read the tag and the changelog from it.
    this.release!.publisher.addGitHubPrePublishingSteps({
      name: 'Put the release files where the next step reads them',
      run: `mv dist ${ARTIFACTS_DIR}`,
    });

    noteWorkflowPurpose(this.buildWorkflow?.workflow.file, 'Pull-request build gate: type-check, lint, build and test the app.');
    noteWorkflowPurpose(
      this.tryFindFile('.github/workflows/release.yml'),
      'Continuous release on push to main: bump the version, publish the built app to npm, tag, and create a GitHub Release.',
    );
    for (const workflow of this.upgradeWorkflow?.workflows ?? []) {
      noteWorkflowPurpose(workflow.file, 'Open a nightly dependency-upgrade pull request.');
    }

    if (options.sonarHostUrl) {
      const organization = options.sonarOrganization ?? 'xpertss';
      this.sonarWorkflow = new SonarWorkflow(this, {
        sonarHostUrl: options.sonarHostUrl,
        sonarOrganization: organization,
        sonarTokenSecret: options.sonarTokenSecret,
        sonarPullRequestGate: options.sonarPullRequestGate,
        // Without the npm scope, which a Sonar key cannot hold.
        sonarProjectKey: options.sonarProjectKey ?? `${organization}_${baseName}`,
      });
    }
    if (options.publishCodeIndex ?? true) {
      this.addDevDeps(`@sourcegraph/scip-typescript@${SCIP_TYPESCRIPT_VERSION}`);
      new CodeIndexWorkflow(this, {
        exec: [
          // scip-typescript does not create the directory. Node, not `mkdir`,
          // so that it runs on Windows too.
          'node -e "require(\'fs\').mkdirSync(\'.xss\',{recursive:true})"',
          'scip-typescript index --output .xss/index.scip tsconfig.app.json',
          `node ${TOOLS}/common/scip-index-normalizer.js .xss/index.scip`,
        ],
        sourcePathspecs: ['src/*.ts', ...vendorDirs.map((dir) => `${dir}/*.ts`)],
        setupSteps: [SETUP_NODE_STEP, NPM_CI_STEP],
      });
    }
  }

  /** The versions the type sets, except for a package the options name themselves. */
  private addToolchain(options: VueViteAppProjectOptions): void {
    const missing = (name: string) => !this.deps.all.some((dep) => dep.name === name);
    const runtime: Array<keyof typeof VUE_VERSIONS> = [
      'vue',
      ...(options.vueRouter ?? true ? ['vue-router' as const] : []),
      ...(options.pinia ?? true ? ['pinia' as const] : []),
    ];
    this.addDeps(...runtime.filter(missing).map((name) => `${name}@${VUE_VERSIONS[name]}`));
    const tools = { '@types/node': `^${WORKFLOW_NODE_VERSION}`, ...VUE_TOOLCHAIN };
    this.addDevDeps(...Object.entries(tools).filter(([name]) => missing(name)).map(([name, version]) => `${name}@${version}`));
  }

  /** One project each for the app, the tool configs and the tests: they run in different environments. */
  private addTypeScriptConfig(pathAlias: Record<string, string>, vendorDirs: string[]): void {
    const sources = ['src', ...vendorDirs];
    const buildInfo = (name: string) => ({ tsBuildInfoFile: `./node_modules/.tmp/tsconfig.${name}.tsbuildinfo` });
    const configs: Record<string, unknown> = {
      'tsconfig.json': {
        files: [],
        references: ['app', 'node', 'vitest'].map((name) => ({ path: `./tsconfig.${name}.json` })),
      },
      'tsconfig.app.json': {
        extends: '@vue/tsconfig/tsconfig.dom.json',
        include: ['env.d.ts', ...sources.flatMap((dir) => [`${dir}/**/*`, `${dir}/**/*.vue`])],
        exclude: sources.map((dir) => `${dir}/**/__tests__/**/*`),
        compilerOptions: {
          ...STRICTER,
          paths: Object.fromEntries(Object.entries(pathAlias).map(([alias, dir]) => [`${alias}/*`, [`./${dir}/*`]])),
          ...buildInfo('app'),
        },
      },
      'tsconfig.node.json': {
        extends: '@vue/tsconfig/tsconfig.json',
        include: ['vite.*.mts', 'eslint.*.mts'],
        compilerOptions: { ...STRICTER, lib: ['ES2024'], types: ['node'], ...buildInfo('node') },
      },
      'tsconfig.vitest.json': {
        extends: './tsconfig.app.json',
        include: ['env.d.ts', ...sources.map((dir) => `${dir}/**/__tests__/**/*`)],
        exclude: [],
        compilerOptions: { types: ['node', 'vitest/jsdom'], ...buildInfo('vitest') },
      },
    };
    for (const [path, obj] of Object.entries(configs)) {
      new JsonFile(this, path, { obj });
    }
    this.addManaged('env.d.ts', ['/// <reference types="vite/client" />']);
  }

  private addEslintConfig(vendorDirs: string[]): void {
    const vendorFiles = vendorDirs.map((dir) => quote(`${dir}/**`)).join(', ');
    this.addManaged('eslint.base.mts', [
      '',
      "import { defineConfigWithVueTs, vueTsConfigs } from '@vue/eslint-config-typescript';",
      "import { globalIgnores } from 'eslint/config';",
      "import pluginVue from 'eslint-plugin-vue';",
      '',
      ...(vendorDirs.length > 0
        ? [
          'const rulesOf = (configs: readonly { rules?: object }[]) => configs.flatMap((config) => Object.keys(config.rules ?? {}));',
          "const essential = rulesOf(pluginVue.configs['flat/essential']);",
          '/** The formatting, naming and style rules, which vendored code need not follow. */',
          'const style = [',
          "  ...rulesOf(pluginVue.configs['flat/strongly-recommended']).filter((rule) => !essential.includes(rule)),",
          "  'vue/attributes-order',",
          "  'vue/multi-word-component-names',",
          '];',
          '',
        ]
        : []),
      'export default defineConfigWithVueTs(',
      "  { files: ['**/*.{ts,mts,vue}'] },",
      `  globalIgnores(['dist/', 'coverage/', '${ARTIFACTS_DIR}/', '.projenrc.ts']),`,
      "  pluginVue.configs['flat/recommended'],",
      '  vueTsConfigs.strictTypeChecked,',
      '  {',
      "    files: ['**/*.vue'],",
      '    rules: {',
      '      // TypeScript only.',
      "      'vue/block-lang': ['error', { script: { lang: 'ts' } }],",
      "      // An optional prop's type already says that it may be undefined.",
      "      'vue/require-default-prop': 'off',",
      '    },',
      '  },',
      ...(vendorDirs.length > 0
        ? [`  { files: [${vendorFiles}], rules: Object.fromEntries(style.map((rule) => [rule, 'off' as const])) },`]
        : []),
      ');',
    ]);
    new SampleFile(this, 'eslint.config.mts', { contents: text(ESLINT_CONFIG) });
  }

  private addViteConfig(pathAlias: Record<string, string>, devProxy: Record<string, string>): void {
    this.addManaged('vite.base.mts', [
      '',
      "import { fileURLToPath } from 'node:url';",
      "import vue from '@vitejs/plugin-vue';",
      "import { defineConfig } from 'vitest/config';",
      '',
      'export default defineConfig({',
      '  plugins: [vue()],',
      '  resolve: {',
      '    alias: {',
      ...Object.entries(pathAlias).map(([alias, dir]) =>
        `      ${quote(alias)}: fileURLToPath(new URL(${quote(`./${posix.normalize(dir)}`)}, import.meta.url)),`),
      '    },',
      '  },',
      '  server: {',
      '    proxy: {',
      ...Object.entries(devProxy).map(([path, target]) => `      ${quote(path)}: ${quote(target)},`),
      '    },',
      '  },',
      '  test: {',
      "    environment: 'jsdom',",
      "    include: ['**/__tests__/**/*.test.ts'],",
      "    coverage: { provider: 'v8', include: ['src/**/*.{ts,vue}'] },",
      '  },',
      '});',
    ]);
    new SampleFile(this, 'vite.config.mts', { contents: text(VITE_CONFIG) });
  }

  /** A generated TypeScript file, under the projen marker. */
  private addManaged(path: string, lines: string[]): void {
    const file = markedTextFile(this, path, '//');
    // the empty line ends the file with a newline
    [...lines, ''].forEach((line) => file.addLine(line));
  }
}

function text(lines: string[]): string {
  return `${lines.join('\n')}\n`;
}

/** A single-quoted TypeScript string. */
function quote(value: string): string {
  return `'${value.replace(/[\\']/g, '\\$&')}'`;
}
