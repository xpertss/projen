import { Component, JsonFile, Task, github } from 'projen';
import { NATIVE_LIB_DIR, NATIVE_MANIFEST_PATH, NATIVE_OUTPUT_DIR, NativeImageManifest, executableName } from './native-image-tool';
import { GraalVmNativeImageOptions, NativeArch, NativeLinkage } from './options';
import { GRAALVM_IMAGE, GRAALVM_MUSL_IMAGE, ROCKY_IMAGES } from '../common/constants';
import { noteWorkflowPurpose } from '../common/workflow-purpose';
import { JavaMavenProject } from '../java/java-maven-base';
import { MAVEN_COMPILER_PLUGIN, MAVEN_DEPENDENCY_PLUGIN, NATIVE_MAVEN_PLUGIN, PICOCLI_CODEGEN } from '../java/java-versions';

const TOOL = 'node_modules/@xpertss/projen-types/lib/packaging/native-image-tool.js';
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const JAVA_CLASS = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/;

const RUNNERS: Record<NativeArch, string> = {
  [NativeArch.X86_64]: 'ubuntu-latest',
  [NativeArch.AARCH64]: 'ubuntu-24.04-arm',
};

const LINKAGE_ARGS: Record<NativeLinkage, string[]> = {
  [NativeLinkage.STATIC_MUSL]: ['--static', '--libc=musl'],
  [NativeLinkage.MOSTLY_STATIC]: ['--static-nolibc'],
  [NativeLinkage.DYNAMIC]: [],
};

/**
 * A native executable built from a Java project with GraalVM Community
 * Edition, by default fully static (musl), so it runs in any Linux container
 * of its architecture, even an empty one.
 *
 * - The task `native` builds it: Maven packages the jar on the project's own
 *   JDK with the `native` profile, then `native-image` runs in GraalVM's
 *   container, pinned by digest. It goes to
 *   `dist/native/<imageName>-linux-<arch>`. `native:smoke` runs it.
 * - `native.yml` does both on pull requests, one job per architecture.
 * - An `RpmPackage` can package it (its build runs `native` first), and
 *   `DeployableRelease` attaches it to the GitHub Release, signed and
 *   attested.
 *
 * One per project, and only for a single-module one.
 */
export class GraalVmNativeImage extends Component {
  /** The project's native image, if it has one. */
  public static find(project: github.GitHubProject): GraalVmNativeImage | undefined {
    return project.components.find((c) => c instanceof GraalVmNativeImage) as GraalVmNativeImage | undefined;
  }

  /** The name of the executable. */
  public readonly imageName: string;

  /** The architectures it is built for. */
  public readonly arches: NativeArch[];

  /** The executables, relative to the repo root, in the order of `arches`. */
  public readonly executables: string[];

  /** Builds the executables (`native`). */
  public readonly task: Task;

  /** `native.yml`. */
  public readonly workflow: github.GithubWorkflow;

  private readonly javaProject: JavaMavenProject;

  constructor(project: JavaMavenProject, options: GraalVmNativeImageOptions) {
    super(project, 'GraalVmNativeImage');
    this.javaProject = project;
    const gh = project.github;
    if (!gh) {
      throw new Error('GraalVmNativeImage requires GitHub integration');
    }
    this.imageName = options.imageName ?? project.pom.artifactId;
    if (!NAME.test(this.imageName)) {
      throw new Error(`GraalVmNativeImage: imageName "${this.imageName}" must be letters, digits and ._- only.`);
    }
    if (!JAVA_CLASS.test(options.mainClass)) {
      throw new Error(`GraalVmNativeImage: mainClass "${options.mainClass}" is not a Java class name.`);
    }
    const linkage = options.linkage ?? NativeLinkage.STATIC_MUSL;
    this.arches = [...new Set(options.arches ?? [NativeArch.X86_64])];
    if (this.arches.length === 0) {
      throw new Error('GraalVmNativeImage: arches must not be empty.');
    }
    if (linkage === NativeLinkage.STATIC_MUSL && this.arches.includes(NativeArch.AARCH64)) {
      throw new Error('GraalVmNativeImage: GraalVM\'s musl container is x86_64 only, so aarch64 needs linkage MOSTLY_STATIC or DYNAMIC.');
    }
    this.executables = this.arches.map((arch) => `${NATIVE_OUTPUT_DIR}/${executableName(this.imageName, arch)}`);

    this.addProfile(options.picocli ?? true);
    project.addGitIgnore(`/${NATIVE_OUTPUT_DIR}/`);
    const musl = linkage === NativeLinkage.STATIC_MUSL;
    const manifest: NativeImageManifest = {
      imageName: this.imageName,
      mainClass: options.mainClass,
      artifactId: project.pom.artifactId,
      arches: this.arches,
      // The default is x86-64-v3, which fails on older and some virtual CPUs.
      args: [...LINKAGE_ARGS[linkage], '-march=compatibility', ...(options.buildArgs ?? [])],
      smokeTest: options.smokeTest ?? ['--version'],
      builder: musl ? GRAALVM_MUSL_IMAGE : GRAALVM_IMAGE,
      smokeImage: musl ? undefined : ROCKY_IMAGES.el9,
    };
    new JsonFile(project, NATIVE_MANIFEST_PATH, { obj: manifest });

    const jar = project.addTask('native:jar', {
      description: 'Package the jar, its reflection metadata and its dependencies for native-image',
      // clean: a stale jar or dependency would be built in.
      exec: 'mvn -B -Pnative clean package -DskipTests',
    });
    const build = project.addTask('native:build', {
      description: 'Run native-image in the GraalVM container on what native:jar packaged; --arch <a> for one',
    });
    build.exec(`node ${TOOL} build`, { receiveArgs: true });
    this.task = project.addTask('native', { description: `Build the native executable into ${NATIVE_OUTPUT_DIR}/` });
    this.task.spawn(jar);
    this.task.spawn(build);
    project.addTask('native:smoke', {
      description: 'Run the native executable in a container; --arch <a> for one',
    }).exec(`node ${TOOL} smoke`, { receiveArgs: true });
    project.addTask('native:checksums', {
      description: 'Write SHA256SUMS for the native executables and the signed RPMs',
    }).exec(`node ${TOOL} checksums`);

    this.workflow = new github.GithubWorkflow(gh, 'native');
    noteWorkflowPurpose(this.workflow.file, 'Build and smoke-test the native executable on pull requests.');
    this.workflow.on({ pullRequest: {}, workflowDispatch: {} });
    this.workflow.addJob('native', {
      name: 'native (${{ matrix.arch }})',
      // native-image does not cross-compile.
      runsOn: ['${{ matrix.runner }}'],
      permissions: { contents: github.workflows.JobPermission.READ },
      strategy: {
        failFast: false,
        matrix: { include: this.arches.map((arch) => ({ arch, runner: RUNNERS[arch] })) },
      },
      steps: [
        { name: 'Checkout', uses: 'actions/checkout@v7' },
        ...project.ciSetupSteps,
        { name: 'Package the jar', run: 'npx projen native:jar' },
        { name: 'Build the executable', run: 'npx projen native:build --arch ${{ matrix.arch }}' },
        { name: 'Smoke test', run: 'npx projen native:smoke --arch ${{ matrix.arch }}' },
        {
          name: 'Keep the executable',
          uses: 'actions/upload-artifact@v7',
          with: {
            'name': 'native-${{ matrix.arch }}',
            'path': `${NATIVE_OUTPUT_DIR}/${executableName(this.imageName, '${{ matrix.arch }}')}`,
            'retention-days': 7,
            'if-no-files-found': 'error',
          },
        },
      ],
    });
  }

  public preSynthesize(): void {
    super.preSynthesize();
    if (this.javaProject.modules.length > 0) {
      throw new Error('GraalVmNativeImage needs a single-module project: with modules the root pom has no jar.');
    }
    // An RPM may package the executable.
    this.project.tasks.tryFind('rpm:prepare')?.spawn(this.task);
  }

  /**
   * The `native` profile: reflection metadata in the jar, and the runtime
   * dependencies beside it. `native-image` itself is not run by Maven, so the
   * build needs no local GraalVM.
   */
  private addProfile(picocli: boolean): void {
    const pin = (coordinates: string) => `${coordinates}@${this.javaProject.pinnedVersion(coordinates)}`;
    const [groupId, artifactId] = PICOCLI_CODEGEN.split('/');
    this.javaProject.pom.addProfile({
      id: 'native',
      plugins: [
        ...(picocli
          ? [{
            spec: MAVEN_COMPILER_PLUGIN,
            options: {
              configuration: {
                annotationProcessorPaths: {
                  path: [{ groupId, artifactId, version: this.javaProject.pinnedVersion(PICOCLI_CODEGEN) }],
                },
                compilerArgs: { arg: ['-Aproject=${project.groupId}/${project.artifactId}'] },
              },
            },
          }]
          : []),
        {
          spec: pin(NATIVE_MAVEN_PLUGIN),
          options: {
            configuration: { metadataRepository: { enabled: true } },
            executions: [{ id: 'reachability-metadata', goals: ['add-reachability-metadata'] }],
          },
        },
        {
          spec: pin(MAVEN_DEPENDENCY_PLUGIN),
          options: {
            executions: [{
              id: 'native-classpath',
              phase: 'package',
              goals: ['copy-dependencies'],
              configuration: {
                includeScope: 'runtime',
                outputDirectory: `\${project.basedir}/${NATIVE_LIB_DIR}`,
              },
            }],
          },
        },
      ],
    });
  }
}
