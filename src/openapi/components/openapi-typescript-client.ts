import { Component, JsonFile, Task, TextFile } from 'projen';
import { OPENAPI_CLIENT_TYPESCRIPT_VERSION, OPENAPI_FETCH_VERSION, OPENAPI_TYPESCRIPT_VERSION } from '../../common/constants';
import type { JavaMavenProject } from '../../java/java-maven-base';
import { OpenApiSpec } from '../options';
import { pascalCase } from '../packages';
import { resolveSpecs } from './resolve-specs';

/** Options for `OpenApiTypeScriptClient`. */
export interface OpenApiTypeScriptClientComponentOptions {
  /** The npm package name, e.g. `@xpertss/obeya-api-client`. */
  readonly packageName: string;

  /** The specs; each becomes a subpath export (`<packageName>/<name>`). */
  readonly specs: OpenApiSpec[];

  /**
   * Package directory, relative to the repo root. It is an npm workspace of
   * the root `package.json`, so the root `npm ci` installs its toolchain.
   * @default "ts-client"
   */
  readonly dir?: string;

  /**
   * The GitHub repository URL, recorded in the package (npm provenance
   * checks it against the workflow that published).
   * @default - none
   */
  readonly repositoryUrl?: string;

  /** @default - none */
  readonly description?: string;

  /**
   * SPDX license of the package.
   * @default "MIT"
   */
  readonly license?: string;
}

/**
 * The TypeScript client (F048, D3): types generated from each spec by
 * `openapi-typescript`, plus a small typed client on `openapi-fetch` (its only
 * runtime dependency), compiled with `tsc`. Each spec is a subpath export,
 * `<packageName>/<name>`, exporting the spec's types and `create<Name>Client`.
 * Server-sent events are not wrapped; use `EventSource`.
 *
 * The version in `package.json` stays `0.0.0`: the publish workflow sets the
 * Maven release version before it publishes.
 */
export class OpenApiTypeScriptClient extends Component {
  /** Generates the types and compiles the package (`openapi:ts-client`). */
  public readonly task: Task;

  /** The package directory. */
  public readonly dir: string;

  constructor(project: JavaMavenProject, options: OpenApiTypeScriptClientComponentOptions) {
    super(project, 'OpenApiTypeScriptClient');
    const dir = options.dir ?? 'ts-client';
    this.dir = dir;
    const specs = resolveSpecs(project.pom.groupId!, options.specs, 'OpenApiTypeScriptClient');

    project.tryFindObjectFile('package.json')!.addOverride('workspaces', [dir]);
    project.addGitIgnore(`/${dir}/dist/`);
    project.addGitIgnore(`/${dir}/src/generated/`);

    const exports: Record<string, { types: string; import: string }> = {};
    for (const spec of specs) {
      exports[`./${spec.name}`] = { types: `./dist/${spec.name}.d.ts`, import: `./dist/${spec.name}.js` };
    }
    new JsonFile(project, `${dir}/package.json`, {
      obj: {
        name: options.packageName,
        version: '0.0.0',
        description: options.description,
        license: options.license ?? 'MIT',
        repository: options.repositoryUrl
          ? { type: 'git', url: `git+${options.repositoryUrl}.git`, directory: dir }
          : undefined,
        type: 'module',
        files: ['dist'],
        exports,
        dependencies: { 'openapi-fetch': OPENAPI_FETCH_VERSION },
        devDependencies: {
          'openapi-typescript': OPENAPI_TYPESCRIPT_VERSION,
          'typescript': OPENAPI_CLIENT_TYPESCRIPT_VERSION,
        },
        publishConfig: { access: 'public' },
      },
      // The publish workflow writes the release version into it with `npm version`.
      readonly: false,
    });
    new JsonFile(project, `${dir}/tsconfig.json`, {
      obj: {
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          lib: ['ES2022', 'DOM'],
          declaration: true,
          outDir: 'dist',
          rootDir: 'src',
          strict: true,
          skipLibCheck: true,
        },
        include: ['src'],
      },
      allowComments: false,
    });

    for (const spec of specs) {
      const file = new TextFile(project, `${dir}/src/${spec.name}.ts`);
      if (file.marker) {
        file.addLine(`// ${file.marker}`);
      }
      for (const line of [
        "import createClient, { type ClientOptions } from 'openapi-fetch';",
        `import type { paths } from './generated/${spec.name}.js';`,
        '',
        `export type * from './generated/${spec.name}.js';`,
        '',
        `/** A typed client for the \`${spec.name}\` spec. */`,
        `export function create${pascalCase(spec.name)}Client(options?: ClientOptions) {`,
        '  return createClient<paths>(options);',
        '}',
      ]) {
        file.addLine(line);
      }
    }

    this.task = project.addTask('openapi:ts-client', {
      description: 'Generate the TypeScript client types from the specs and compile the package',
    });
    for (const spec of specs) {
      this.task.exec(`npx openapi-typescript ${spec.path} -o ${dir}/src/generated/${spec.name}.ts`);
    }
    this.task.exec(`npx tsc -p ${dir}`);
  }
}
