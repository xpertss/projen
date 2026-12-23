import { Component, JsonFile, Project, Task, TextFile, github } from 'projen';
import { RpmBuildArch } from './options';
import { MANIFEST_PATH, OUTPUT_DIR, RPMLINT_CONFIG_PATH, RpmManifestPackage } from './rpm-build';
import { NPM_CI_STEP, SETUP_NODE_STEP } from '../common/ci-steps';
import { RPMLINT_PIP_VERSION, RPMLINT_VERSION, ROCKY_IMAGES } from '../common/constants';
import { markedTextFile } from '../common/marked-text-file';
import { noteWorkflowPurpose } from '../common/workflow-purpose';
import { JavaMavenProject } from '../java/java-maven-base';

const RPM_BUILD_SCRIPT = 'node_modules/@xpertss/projen-types/lib/packaging/rpm-build.js';

/**
 * rpmlint findings that never apply to the packages built here, each with
 * the reason. rpmlint's built-in defaults are openSUSE's; Fedora's own
 * profile needs `checkbashisms` (EPEL), so the few openSUSE-only checks are
 * filtered here instead.
 */
const RPMLINT_FILTERS: Array<[string, string]> = [
  [' no-group-tag', 'Group: is not used by Fedora or RHEL'],
  [' no-packager-tag', 'Packager: is not used by Fedora or RHEL'],
  [' no-signature', 'the build lints unsigned RPMs; the release signs them and checks with rpm -K'],
  [' no-changelogname-tag', 'the release notes are on the GitHub Release, not in %changelog'],
  [' non-standard-dir-perm ', 'directory modes are set explicitly in the RpmPackage options'],
  [' non-readable ', 'file modes are set explicitly in the RpmPackage options'],
];

/** The findings that never apply once a package holds a native executable. */
const RPMLINT_NATIVE_FILTERS: Array<[string, string]> = [
  [' statically-linked-binary ', 'a fully static executable is deliberate: it runs on every distribution'],
  [' unstripped-binary-or-object ', 'executables are packaged exactly as they were built and tested'],
];

/** A package as registered: what the build reads, and what only the synth needs. */
interface RegisteredPackage extends RpmManifestPackage {
  readonly license: string;
  readonly buildArch: RpmBuildArch;
}

/**
 * What every `RpmPackage` of a project shares: the manifest the build script
 * reads, the rpmlint configuration, the tasks and the PR workflow.
 *
 * Not part of the public API (this file is not exported).
 */
export class RpmPackaging extends Component {
  /** The project's packaging, created with its first `RpmPackage`. */
  public static of(project: github.GitHubProject): RpmPackaging {
    const found = project.components.find((c) => c instanceof RpmPackaging);
    return (found as RpmPackaging | undefined) ?? new RpmPackaging(project);
  }

  /** Builds the RPMs, unsigned (`rpm:build`), after `rpm:prepare`. */
  public readonly buildTask: Task;

  /** Builds what the RPMs package (`mvn package` on a Maven project); run before `rpm:build`. */
  public readonly prepareTask: Task;

  /** Signs the built RPMs and writes `SHA256SUMS` (`rpm:sign`). */
  public readonly signTask: Task;

  private readonly packages: RegisteredPackage[] = [];
  private readonly workflow: github.GithubWorkflow;
  private readonly lintConfig: TextFile;

  private constructor(project: github.GitHubProject) {
    super(project, 'RpmPackaging');
    const gh = project.github;
    if (!gh) {
      throw new Error('RpmPackage requires GitHub integration');
    }
    project.addGitIgnore(`/${OUTPUT_DIR}/`);

    new JsonFile(project, MANIFEST_PATH, {
      obj: () => ({
        packages: this.packages.map(({ license: _license, buildArch: _buildArch, ...p }) => p),
        images: Object.fromEntries(this.dists().map((d) => [d, ROCKY_IMAGES[d]])),
        rpmlint: RPMLINT_VERSION,
        pip: RPMLINT_PIP_VERSION,
      }),
    });
    this.lintConfig = markedTextFile(project, RPMLINT_CONFIG_PATH);

    this.prepareTask = project.addTask('rpm:prepare', {
      description: 'Build what the RPMs package',
    });
    if (project instanceof JavaMavenProject) {
      this.prepareTask.exec('mvn -B package -DskipTests');
    }
    this.buildTask = project.addTask('rpm:build', {
      description: 'Build the RPMs in Rocky Linux containers (unsigned), then rpmlint them; --dist <d> for one dist',
    });
    this.buildTask.exec(`node ${RPM_BUILD_SCRIPT} build`, { receiveArgs: true });
    const rpm = project.addTask('rpm', {
      description: 'Build what the RPMs package, then the RPMs (unsigned), then rpmlint them; --dist <d> for one dist',
    });
    rpm.spawn(this.prepareTask);
    // Not a spawn of `rpm:build`: a spawned task does not get the arguments.
    rpm.exec(`node ${RPM_BUILD_SCRIPT} build`, { receiveArgs: true });
    project.addTask('rpm:install-test', {
      description: 'Install each RPM into a clean container with dnf, then rpm -V it; --dist <d> for one dist',
    }).exec(`node ${RPM_BUILD_SCRIPT} install-test`, { receiveArgs: true });
    this.signTask = project.addTask('rpm:sign', {
      description: 'Sign the RPMs with RPM_GPG_PRIVATE_KEY, check them with rpm -K, and write SHA256SUMS',
    });
    this.signTask.exec(`node ${RPM_BUILD_SCRIPT} sign`, { receiveArgs: true });

    this.workflow = new github.GithubWorkflow(gh, 'rpm');
    noteWorkflowPurpose(this.workflow.file, 'Build, lint and install-test the RPMs (unsigned) on pull requests.');
    this.workflow.on({ pullRequest: {}, workflowDispatch: {} });
  }

  public preSynthesize(): void {
    super.preSynthesize();
    const lint = this.lintConfig;
    // rpmlint's own license list is not SPDX; the ids come from the options.
    const licenses = [...new Set(this.packages.map((p) => p.license))].sort();
    lint.addLine(`ValidLicenses = [${licenses.map((l) => JSON.stringify(l)).join(', ')}]`);
    lint.addLine('Filters = [');
    const native = this.packages.some((p) => p.buildArch !== RpmBuildArch.NOARCH);
    for (const [filter, reason] of [...RPMLINT_FILTERS, ...(native ? RPMLINT_NATIVE_FILTERS : [])]) {
      lint.addLine(`    # ${reason}`);
      lint.addLine(`    '${filter}',`);
    }
    lint.addLine(']');
    this.workflow.addJob('rpm', {
      name: 'rpm (${{ matrix.dist }})',
      runsOn: ['ubuntu-latest'],
      permissions: { contents: github.workflows.JobPermission.READ },
      strategy: { failFast: false, matrix: { domain: { dist: this.dists() } } },
      steps: [
        { name: 'Checkout', uses: 'actions/checkout@v7' },
        ...setupSteps(this.project),
        { name: 'Build what the RPMs package', run: 'npx projen rpm:prepare' },
        { name: 'Build and lint the RPMs', run: 'npx projen rpm:build --dist ${{ matrix.dist }}' },
        { name: 'Install test', run: 'npx projen rpm:install-test --dist ${{ matrix.dist }}' },
        {
          name: 'Keep the RPMs',
          uses: 'actions/upload-artifact@v7',
          with: {
            'name': 'rpm-${{ matrix.dist }}',
            'path': `${OUTPUT_DIR}/\${{ matrix.dist }}`,
            'retention-days': 7,
            'if-no-files-found': 'error',
          },
        },
      ],
    });
  }

  /** Registers a package; names are unique. */
  public add(pkg: RegisteredPackage): void {
    if (this.packages.some((p) => p.name === pkg.name)) {
      throw new Error(`Duplicate RpmPackage "${pkg.name}".`);
    }
    this.packages.push(pkg);
  }

  /** Every dist some package is built for, in a stable order. */
  public dists(): string[] {
    return Object.keys(ROCKY_IMAGES).filter((d) => this.packages.some((p) => p.dists.includes(d)));
  }

  /** The package names. */
  public names(): string[] {
    return this.packages.map((p) => p.name);
  }
}

/**
 * The steps a job needs before it runs the project's tasks: Node, `npm ci`,
 * and on a Maven project the JDK with a Maven cache.
 */
export function setupSteps(project: Project): github.workflows.JobStep[] {
  return project instanceof JavaMavenProject ? project.ciSetupSteps : [SETUP_NODE_STEP, NPM_CI_STEP];
}
