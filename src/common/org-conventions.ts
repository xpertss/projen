import { JsonFile, Project, ReleasableCommits, Task, github, release } from 'projen';
import { SETUP_NODE_STEP, WORKFLOW_NODE_VERSION } from './ci-steps';
import { addEditorConfig } from './editorconfig';
import { applyInternalActionOverrides } from './internal-actions';
import { addLicenseFile } from './license-file';
import { ProjenDriftCheckWorkflow } from './projen-drift-check-workflow';
import { attachTypeScriptProjenrc } from './projenrc-ts';
import { WorkflowChangeNoticeWorkflow } from './workflow-change-notice-workflow';
import { noteWorkflowPurpose } from './workflow-purpose';

// `require('projen/package.json')`/`require('../../package.json')` resolve
// via Node's normal module resolution, so in a *published* package these
// read the versions actually installed in the consuming repo's
// node_modules - exactly the "PROJEN_VERSION of the synth" / "version of
// this package that scaffolded the repo" the private package.json's
// devDependencies need to pin.
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const PROJEN_VERSION: string = require('projen/package.json').version;
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const PROJEN_TYPES_VERSION: string = require('../../package.json').version;

/**
 * Exact pin of the version bumper the continuous release runs, recorded as a
 * constant (no latest/moving tag/semver range in anything a generated
 * repo depends on). Upgrading this is a reviewed diff of this file.
 *
 * @internal
 */
export const COMMIT_AND_TAG_VERSION = '13.2.1';

/**
 * The org conventions shared by the project types that have no language build
 * of their own. Every option keeps the behavior the existing types had.
 * A type's options interface extends it; jsii erases it (`@internal`), so its
 * properties are documented on each type.
 *
 * @internal
 */
export interface OrgConventionOptions {
  /**
   * SPDX identifier for the generated `LICENSE`.
   * @default "MIT"
   */
  readonly license?: string;

  /**
   * Copyright owner named in the `LICENSE`.
   * @default "Xpert Software"
   */
  readonly copyrightOwner?: string;

  /**
   * Copyright period named in the `LICENSE`.
   * @default - the current year
   */
  readonly copyrightPeriod?: string;

  /**
   * Write a projen-managed `.editorconfig`.
   * @default true
   */
  readonly editorconfig?: boolean;
}

/** Ignores every generated repo shares: IDE state and local specs. */
export function addOrgGitIgnores(project: Project): void {
  // JetBrains IDE state (.idea/) is never tracked in generated repos, and
  // neither is /spec/ (local plans and specs; the pattern covers every
  // subdirectory).
  project.addGitIgnore('/.idea/*');
  project.addGitIgnore('/spec/');
}

/** The MIT-by-default `LICENSE` from the convention options. */
export function addOrgLicense(project: Project, options: OrgConventionOptions): void {
  addLicenseFile(project, {
    spdx: options.license ?? 'MIT',
    copyrightOwner: options.copyrightOwner ?? 'Xpert Software',
    copyrightPeriod: options.copyrightPeriod,
  });
}

/**
 * The verify pair: the projen drift check and the workflow-change notice.
 *
 * @param condition optional job `if:` for both workflows
 */
export function addOrgVerifyWorkflows(project: github.GitHubProject, condition?: string): void {
  new ProjenDriftCheckWorkflow(project, { condition });
  new WorkflowChangeNoticeWorkflow(project, { condition });
}

/**
 * Applies the conventions every non-Java type shares, in this order:
 * internal-action overrides, ignores, `.editorconfig`, the verify
 * workflows, `LICENSE`, and the TypeScript `.projenrc.ts`. The order is
 * part of the contract: it fixes the order of lines in `.gitignore` and
 * `.gitattributes`, which the consuming repos' drift checks see.
 *
 * @param verifyCondition optional job `if:` for the verify workflows
 */
export function applyOrgConventions(
  project: github.GitHubProject,
  options: OrgConventionOptions,
  verifyCondition?: string,
): void {
  const gh = project.github;
  if (!gh) {
    throw new Error(`${project.constructor.name} requires GitHub integration to be enabled`);
  }
  applyInternalActionOverrides(gh);
  addOrgGitIgnores(project);
  if (options.editorconfig ?? true) {
    addEditorConfig(project);
  }
  addOrgVerifyWorkflows(project, verifyCondition);
  addOrgLicense(project, options);
  // `.projenrc.ts` + `npx projen`, same as every other type here. A bare
  // GitHubProject has no default task that runs a projenrc on its own, so
  // this is what makes `npx projen` work in the generated repo at all.
  attachTypeScriptProjenrc(project);
}

/**
 * The private `package.json` of a repo with no npm package of its own: the
 * version source for the release, and the exact pins of the projen toolchain
 * `npm ci` installs.
 *
 * projen marks generated files read-only (0444) on disk by default, but this
 * one must stay owner-writable: the documented update flow
 * (`npm i -D @xpertss/projen-types@latest`) needs npm to rewrite the pinned
 * versions in an existing repo. Hand-edits are still caught by the drift check.
 */
export function addToolchainPackageJson(
  project: Project,
  options: {
    readonly name: string;
    readonly description?: string;
    /** Further exact pins, appended after `projen` and `@xpertss/projen-types`. */
    readonly devDependencies?: Record<string, string>;
  },
): JsonFile {
  return new JsonFile(project, 'package.json', {
    obj: {
      name: options.name,
      version: '0.0.0',
      private: true,
      description: options.description,
      devDependencies: {
        'projen': PROJEN_VERSION,
        '@xpertss/projen-types': PROJEN_TYPES_VERSION,
        ...options.devDependencies,
      },
    },
    readonly: false,
  });
}

/**
 * What makes a projen `Release` the org's continuous one: every `feat:`/`fix:`
 * push to `main` releases, with a pinned version bumper.
 */
export function continuousReleaseOptions() {
  return {
    branch: 'main',
    versionFile: 'package.json',
    releasableCommits: ReleasableCommits.featuresAndFixes(),
    releaseTrigger: release.ReleaseTrigger.continuous(),
    bumpPackage: `commit-and-tag-version@${COMMIT_AND_TAG_VERSION}`,
  };
}

/**
 * The org's continuous release for a repo whose version lives in the private
 * `package.json`: every `feat:`/`fix:` push to `main` bumps the version, and
 * the GitHub Release creates the `vX.Y.Z` tag. Needs `commit-and-tag-version`
 * pinned in that `package.json` (see {@link COMMIT_AND_TAG_VERSION}).
 *
 * @param tasks the tasks the release job runs before it bumps (the build gate)
 */
export function addContinuousRelease(project: github.GitHubProject, tasks: Task[]): release.Release {
  // `githubRelease` defaults to true, which auto-wires
  // `publishToGitHubReleases` - its `gh release create ... --target
  // $GITHUB_SHA` creates the tag *and* the release together for our
  // continuous (push-to-main) trigger. No separate `publishToGit` call
  // needed (that path only fires for a manual release trigger).
  const rel = new release.Release(project, {
    ...continuousReleaseOptions(),
    // No build artifact: this is only where Release stages its own
    // version/changelog files.
    artifactsDirectory: 'dist',
    tasks,
    // The job that creates the GitHub Release; projen's default is `lts/*`.
    workflowNodeVersion: WORKFLOW_NODE_VERSION,
    releaseWorkflowSetupSteps: [
      SETUP_NODE_STEP,
      { name: 'Install dependencies', run: 'npm ci' },
    ],
  });

  // The release workflow is created inside `release.Release` (projen
  // internal), not by this package - reach its file by path to annotate it
  // like every other generated workflow. These types are always root
  // projects, so projen names it `release.yml`.
  noteWorkflowPurpose(
    project.tryFindFile('.github/workflows/release.yml'),
    'Continuous release on push to main: bump version, tag, and create a GitHub Release.',
  );
  return rel;
}
