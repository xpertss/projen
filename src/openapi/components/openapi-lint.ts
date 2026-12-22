import { Component, Task, YamlFile } from 'projen';
import { resolveSpecs } from './resolve-specs';
import { SPECTRAL_CLI_VERSION } from '../../common/constants';
import type { JavaMavenProject } from '../../java/java-maven-base';
import { OpenApiSpec } from '../options';

/** Options for `OpenApiLint`. */
export interface OpenApiLintOptions {
  /** The specs to lint. */
  readonly specs: OpenApiSpec[];
}

/**
 * Spectral lint of the specs (F048): `.spectral.yaml` extends Spectral's
 * `spectral:oas` ruleset (edit the generated file through
 * `.projenrc.ts`), and `openapi:lint` fails on any error-level finding. The
 * CLI is pinned in the root `package.json`, so `npm ci` installs it.
 */
export class OpenApiLint extends Component {
  /** `openapi:lint`. */
  public readonly task: Task;

  /** `.spectral.yaml`. */
  public readonly ruleset: YamlFile;

  constructor(project: JavaMavenProject, options: OpenApiLintOptions) {
    super(project, 'OpenApiLint');
    const specs = resolveSpecs(project.pom.groupId!, options.specs, 'OpenApiLint');

    project.tryFindObjectFile('package.json')!.addOverride(
      'devDependencies.@stoplight/spectral-cli',
      SPECTRAL_CLI_VERSION,
    );
    this.ruleset = new YamlFile(project, '.spectral.yaml', {
      obj: { extends: ['spectral:oas'] },
    });
    this.task = project.addTask('openapi:lint', {
      description: 'Lint the OpenAPI specs with Spectral',
      exec: `npx spectral lint ${specs.map((s) => s.path).join(' ')} --ruleset .spectral.yaml --fail-severity error`,
    });
  }
}
