import { Component, github } from 'projen';
import { RpmBuildArch, RpmPackageOptions } from './options';
import { RpmPackaging } from './rpm-packaging';
import { renderRpmSpec } from './rpm-spec';
import { ROCKY_IMAGES } from '../common/constants';
import { projectLicense } from '../common/license-file';
import { markedTextFile } from '../common/marked-text-file';
const DEFAULT_DISTS = ['el9', 'el10'];
const NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

/**
 * One RPM (F049), built for each of its `dists` in a pinned Rocky Linux
 * container. projen writes the spec to `packaging/rpm/<name>.spec`, so a
 * reviewer sees it in the diff; `specFile` uses a hand-written one instead.
 *
 * The first `RpmPackage` of a project adds, once for all of them:
 *
 * - the tasks `rpm` (build every package, unsigned, then `rpmlint`),
 *   `rpm:install-test` (install each into a clean container and `rpm -V` it),
 *   and `rpm:sign` (used by `DeployableRelease`). The RPMs go to `dist/rpm/`.
 * - the PR workflow `rpm.yml`: one job per dist that builds, lints and
 *   install-tests, and keeps the RPMs as an artifact for 7 days.
 *
 * Works on `JavaMavenProject` and its subclasses (the build runs
 * `mvn package` first) and on any other GitHub project.
 */
export class RpmPackage extends Component {
  /** The package name. */
  public readonly name: string;

  /** The distributions it is built for. */
  public readonly dists: string[];

  /** The spec it is built from, relative to the repo root. */
  public readonly specPath: string;

  constructor(project: github.GitHubProject, options: RpmPackageOptions) {
    super(project, `RpmPackage#${options.name}`);
    if (!NAME.test(options.name)) {
      throw new Error(`RpmPackage name "${options.name}" must be letters, digits and ._+- only.`);
    }
    const dists = [...new Set(options.dists ?? DEFAULT_DISTS)];
    if (dists.length === 0) {
      throw new Error(`RpmPackage "${options.name}": dists must not be empty.`);
    }
    for (const dist of dists) {
      if (!ROCKY_IMAGES[dist]) {
        throw new Error(`RpmPackage "${options.name}": unknown dist "${dist}" (supported: ${Object.keys(ROCKY_IMAGES).join(', ')}).`);
      }
    }
    this.name = options.name;
    this.dists = dists;

    const license = options.license ?? projectLicense(project);
    const buildArch = options.buildArch ?? RpmBuildArch.NOARCH;
    if (!license) {
      throw new Error(`RpmPackage "${options.name}": the project has no LICENSE, so set license.`);
    }
    if (options.specFile) {
      this.specPath = options.specFile.replace(/\\/g, '/');
    } else {
      this.specPath = `packaging/rpm/${options.name}.spec`;
      const file = markedTextFile(project, this.specPath);
      for (const line of renderRpmSpec({
        name: options.name,
        summary: options.summary,
        description: options.description,
        license,
        url: options.url,
        buildArch,
        requires: options.requires ?? [],
        conflicts: options.conflicts ?? [],
        provides: options.provides ?? [],
        files: options.files ?? [],
        systemdUnits: options.systemdUnits ?? [],
        sysusers: options.sysusers,
        directories: options.directories ?? [],
        quadlets: options.quadlets ?? [],
        scriptlets: options.scriptlets ?? {},
      })) {
        file.addLine(line);
      }
    }

    RpmPackaging.of(project).add({
      name: options.name,
      spec: this.specPath,
      dists,
      installTest: options.installTest ?? true,
      license,
      buildArch,
    });
  }
}

