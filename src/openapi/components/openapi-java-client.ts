import { Component } from 'projen';
import { resolveSpecs } from './resolve-specs';
import type { JavaMavenProject } from '../../java/java-maven-base';
import {
  JACKSON_DATABIND,
  JAKARTA_ANNOTATION_API,
  MAVEN_JAVADOC_PLUGIN,
  OPENAPI_GENERATOR_MAVEN_PLUGIN,
} from '../../java/java-versions';
import type { MavenModule } from '../../java/maven/maven-module';
import { OpenApiSpec } from '../options';

/** Options for `OpenApiJavaClient`. */
export interface OpenApiJavaClientOptions {
  /** The client's artifactId, e.g. `obeya-api-client`. */
  readonly artifactId: string;

  /** The specs to generate a client for. */
  readonly specs: OpenApiSpec[];

  /**
   * Module directory, relative to the repo root.
   * @default "java-client"
   */
  readonly dir?: string;

  /**
   * Generator `configOptions`, merged over the defaults: `useJackson3`,
   * `useJakartaEe`, `hideGenerationTimestamp` (all `true`),
   * `openApiNullable` (`false`), `annotationLibrary` (`none`).
   * @default - the defaults
   */
  readonly generatorOptions?: { [option: string]: string };
}

/**
 * The Java client (F048, D3): `openapi-generator`'s `java` generator with
 * `library: native` (`java.net.http`, no other HTTP stack) and Jackson 3, one
 * execution per spec, each in its own packages (D2), so a consumer of several
 * specs never sees colliding class names. The generated sources live in
 * `target/` and are never committed.
 */
export class OpenApiJavaClient extends Component {
  /** The Maven module. */
  public readonly module: MavenModule;

  constructor(project: JavaMavenProject, options: OpenApiJavaClientOptions) {
    super(project, 'OpenApiJavaClient');
    const dir = options.dir ?? 'java-client';
    const groupId = project.pom.groupId!;
    this.module = project.addModule({
      dir,
      artifactId: options.artifactId,
      description: 'Java client for the OpenAPI specs (java.net.http and Jackson 3).',
    });

    const root = `\${project.basedir}/${'../'.repeat(dir.split('/').length)}`;
    const specs = resolveSpecs(groupId, options.specs, 'OpenApiJavaClient');
    this.module.addPlugin(`${OPENAPI_GENERATOR_MAVEN_PLUGIN}@${project.pinnedVersion(OPENAPI_GENERATOR_MAVEN_PLUGIN)}`, {
      executions: specs.map((spec) => ({
        id: `client-${spec.name}`,
        goals: ['generate'],
        configuration: {
          inputSpec: `${root}${spec.path}`,
          generatorName: 'java',
          library: 'native',
          output: `\${project.build.directory}/generated-sources/openapi-${spec.name}`,
          apiPackage: `${spec.javaPackage}.client`,
          modelPackage: `${spec.javaPackage}.model`,
          invokerPackage: `${spec.javaPackage}.client.invoker`,
          generateApiTests: false,
          generateModelTests: false,
          generateApiDocumentation: false,
          generateModelDocumentation: false,
          configOptions: {
            useJackson3: true,
            useJakartaEe: true,
            openApiNullable: false,
            annotationLibrary: 'none',
            hideGenerationTimestamp: true,
            ...options.generatorOptions,
          },
        },
      })),
    });
    this.module.addDependency(`${JACKSON_DATABIND}@${project.pinnedVersion(JACKSON_DATABIND)}`);
    // `@Generated` and `@Nullable` on the generated classes: needed to compile,
    // not at run time, so consumers do not inherit it.
    project.addManagedDependency(`${JAKARTA_ANNOTATION_API}@${project.pinnedVersion(JAKARTA_ANNOTATION_API)}`);
    this.module.pom.addDependency(JAKARTA_ANNOTATION_API, 'provided');

    // The generator's Javadoc is not ours to fix: report it, but do not let
    // its HTML fail the build (the root's check runs the Javadoc tool on
    // every module).
    this.module.addPlugin(MAVEN_JAVADOC_PLUGIN, { configuration: { doclint: 'none' } });
  }
}
