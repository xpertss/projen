import { Component, TextFile } from 'projen';
import type { JavaMavenProject } from '../../java/java-maven-base';
import { MAVEN_JAR_PLUGIN } from '../../java/java-versions';
import type { MavenModule } from '../../java/maven/maven-module';

/** Options for `OpenApiSpecsModule`. */
export interface OpenApiSpecsModuleOptions {
  /** The jar's artifactId, e.g. `obeya-api-specs`. */
  readonly artifactId: string;

  /**
   * Module directory, relative to the repo root.
   * @default "api-specs"
   */
  readonly dir?: string;
}

/**
 * The specs jar (F048): `specs/` and `schemas/` of the repo, packaged as
 * resources (`specs/<name>/openapi.yaml`, `schemas/...` inside the jar) so the
 * repos that implement a spec unpack it and generate from exactly the released
 * files (`OpenApiServerInterfaces`). It has no Java code. Maven Central still
 * requires a javadoc jar for every jar, so the release profile attaches a
 * placeholder that holds only a README.
 */
export class OpenApiSpecsModule extends Component {
  /** The Maven module. */
  public readonly module: MavenModule;

  constructor(project: JavaMavenProject, options: OpenApiSpecsModuleOptions) {
    super(project, 'OpenApiSpecsModule');
    const dir = options.dir ?? 'api-specs';
    this.module = project.addModule({
      dir,
      artifactId: options.artifactId,
      description: 'The OpenAPI specs and their shared schemas, to unpack and generate from.',
    });

    const root = `\${project.basedir}/${'../'.repeat(dir.split('/').length)}`;
    this.module.pom.addResource(`${root}specs`, 'specs');
    this.module.pom.addResource(`${root}schemas`, 'schemas');

    new TextFile(project, `${dir}/src/javadoc/README.md`, {
      lines: [
        `# ${options.artifactId}`,
        '',
        'This jar holds OpenAPI specs (`specs/`) and shared schemas (`schemas/`), not Java code,',
        'so it has no Javadoc. This file is the placeholder Maven Central requires.',
      ],
    });
    this.module.pom.addProfile({
      id: 'release',
      plugins: [
        {
          spec: MAVEN_JAR_PLUGIN,
          options: {
            executions: [
              {
                id: 'javadoc-placeholder',
                phase: 'package',
                goals: ['jar'],
                configuration: { classifier: 'javadoc', classesDirectory: '${project.basedir}/src/javadoc' },
              },
            ],
          },
        },
      ],
    });
  }
}
