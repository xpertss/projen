import { Component } from 'projen';
import type { JavaMavenProject } from '../../java/java-maven-base';
import {
  JAKARTA_ANNOTATION_API,
  JAKARTA_VALIDATION_API,
  MAVEN_DEPENDENCY_PLUGIN,
  OPENAPI_GENERATOR_MAVEN_PLUGIN,
  SPRING_BOOT_BOM,
} from '../../java/java-versions';
import { parseMavenSpec } from '../../java/maven/maven-pom';
import { OpenApiServerInterfacesOptions } from '../options';
import { assertSpecName, rootPackage } from '../packages';

const SPECS_DIR = '${project.build.directory}/openapi-specs';

/**
 * Spring server interfaces generated from a contract repo's specs jar (F048
 * section 3.1, D5), for the side that implements a spec: the controllers
 * implement the generated interfaces, so a spec change is a compile error.
 *
 * At `initialize` the specs jar is unpacked into `target/openapi-specs/`, then
 * `openapi-generator`'s `spring` generator (the same pinned version as the
 * contract repo's Java client) writes one set of interfaces per spec into
 * `target/generated-sources/`, never under `src/`. Defaults target Spring Boot
 * 4 and Jackson 3 (`useSpringBoot4`, `useJackson3`).
 *
 * On a Spring Boot project the extra dependencies are versionless (Boot's BOM
 * manages them); on any other Maven project they are pinned.
 */
export class OpenApiServerInterfaces extends Component {
  constructor(project: JavaMavenProject, options: OpenApiServerInterfacesOptions) {
    super(project, 'OpenApiServerInterfaces');
    const specsJar = parseMavenSpec(options.specsArtifact);
    if (!specsJar.version) {
      throw new Error(`OpenApiServerInterfaces: specsArtifact "${options.specsArtifact}" needs a version (groupId/artifactId@version).`);
    }
    if (!options.specs.length) {
      throw new Error('OpenApiServerInterfaces: name at least one spec to implement.');
    }
    for (const name of options.specs) {
      assertSpecName(name);
    }
    for (const name of Object.keys(options.packages ?? {})) {
      if (!options.specs.includes(name)) {
        throw new Error(`OpenApiServerInterfaces: packages names spec "${name}", which is not in specs.`);
      }
    }

    // Managed, not hard-coded in the plugin: the nightly report then lists a
    // newer specs jar like any other dependency.
    project.addManagedDependency(options.specsArtifact);
    project.addPlugin(`${MAVEN_DEPENDENCY_PLUGIN}@${project.pinnedVersion(MAVEN_DEPENDENCY_PLUGIN)}`, {
      executions: [
        {
          id: 'unpack-openapi-specs',
          phase: 'initialize',
          goals: ['unpack'],
          configuration: {
            artifactItems: {
              artifactItem: {
                groupId: specsJar.groupId,
                artifactId: specsJar.artifactId,
                type: 'jar',
                outputDirectory: SPECS_DIR,
              },
            },
          },
        },
      ],
    });

    project.addPlugin(`${OPENAPI_GENERATOR_MAVEN_PLUGIN}@${project.pinnedVersion(OPENAPI_GENERATOR_MAVEN_PLUGIN)}`, {
      executions: options.specs.map((name) => {
        const root = rootPackage(specsJar.groupId, name, options.packages?.[name], 'OpenApiServerInterfaces');
        return {
          id: `server-${name}`,
          goals: ['generate'],
          configuration: {
            inputSpec: `${SPECS_DIR}/specs/${name}/openapi.yaml`,
            generatorName: 'spring',
            output: `\${project.build.directory}/generated-sources/openapi-${name}`,
            apiPackage: `${root}.server`,
            modelPackage: `${root}.server.model`,
            generateApiTests: false,
            generateModelTests: false,
            generateApiDocumentation: false,
            generateModelDocumentation: false,
            generateSupportingFiles: false,
            configOptions: {
              interfaceOnly: true,
              useTags: true,
              useSpringBoot4: true,
              useJackson3: true,
              useJakartaEe: true,
              skipDefaultInterface: true,
              openApiNullable: false,
              annotationLibrary: 'none',
              documentationProvider: 'none',
              hideGenerationTimestamp: true,
              ...options.generatorOptions,
            },
          },
        };
      }),
    });

    // The generated code's own imports beyond Spring Web and Jackson, which
    // the implementing service already has.
    const managedByBoot = project.pom.hasBom(SPRING_BOOT_BOM);
    for (const coordinates of [JAKARTA_VALIDATION_API, JAKARTA_ANNOTATION_API]) {
      project.addDependency(managedByBoot ? coordinates : `${coordinates}@${project.pinnedVersion(coordinates)}`);
    }
  }
}
