import { Task, github, release } from 'projen';
import {
  COMMIT_AND_TAG_VERSION,
  OrgConventionOptions,
  addContinuousRelease,
  addToolchainPackageJson,
  applyOrgConventions,
} from './org-conventions';

/**
 * Options for {@link OrgGitHubProject}.
 *
 * @internal
 */
export interface OrgGitHubProjectOptions
  extends github.GitHubProjectOptions,
  OrgConventionOptions {
  /**
   * One-line description of the repo, recorded in the private `package.json`.
   * @default - none
   */
  readonly description?: string;
}

/**
 * Internal base (F052) for the project types with no language build of their
 * own: it applies the org conventions (see `applyOrgConventions`) and writes
 * the private toolchain `package.json`. It is abstract, so `projen new` never
 * offers it; the concrete types are built on it.
 *
 * Subclasses change a convention through the protected hooks. The hooks run
 * inside this constructor, before the subclass constructor body, so they may
 * read only the options they are given, never the subclass's own fields.
 *
 * `@internal`: jsii erases it from the public API (its members appear on each
 * concrete type), so it is never a `projen new` type and adds nothing to
 * `API.md`. Its hooks are `_`-prefixed for the same reason.
 *
 * @internal
 */
export abstract class OrgGitHubProject extends github.GitHubProject {
  /** Set once the subclass calls {@link _addContinuousRelease}. */
  private continuousRelease?: release.Release;

  protected constructor(options: OrgGitHubProjectOptions) {
    super({
      ...options,
      // PR titles are not gated: `feat:`/`fix:` matter only because they drive
      // the release workflow (via `releasableCommits`), not PR checks. The
      // conventional-commit PR-title lint is added by the `GitHub` component
      // unless `githubOptions.pullRequestLint` is `false` (it defaults true).
      githubOptions: { ...options.githubOptions, pullRequestLint: false },
      // How core projen's own automation authenticates to the GitHub API.
      // Defaults to the org's `builder` GitHub App, as in the Java and CDK
      // bases; a consumer can override with a different App or a PAT.
      projenCredentials: options.projenCredentials ?? github.GithubCredentials.fromApp(),
    });

    applyOrgConventions(this, options, this._verifyWorkflowCondition(options));

    addToolchainPackageJson(this, {
      name: options.name,
      description: options.description,
      devDependencies: this._releasesContinuously()
        ? { 'commit-and-tag-version': COMMIT_AND_TAG_VERSION }
        : undefined,
    });
  }

  /**
   * Job `if:` for the F003 drift-check and workflow-change-notice workflows.
   *
   * @param _options the options passed to the constructor
   * @returns the condition, or undefined for none
   * @internal
   */
  protected _verifyWorkflowCondition(_options: OrgGitHubProjectOptions): string | undefined {
    return undefined;
  }

  /**
   * Whether this type releases through {@link _addContinuousRelease}; if so the
   * bumper is pinned in the private `package.json`. Off in the base, because a
   * type such as `ContainerImageProject` brings its own release.
   *
   * @internal
   */
  protected _releasesContinuously(): boolean {
    return false;
  }

  /**
   * Wires the org's continuous release (push to `main`, `feat:`/`fix:` only).
   * Call it once, from the subclass constructor, after the build task exists.
   *
   * @param tasks the tasks the release job runs before it bumps
   * @internal
   */
  protected _addContinuousRelease(tasks: Task[]): release.Release {
    if (!this._releasesContinuously()) {
      throw new Error(
        `${this.constructor.name}: override _releasesContinuously() to return true before calling _addContinuousRelease()`,
      );
    }
    if (this.continuousRelease) {
      throw new Error(`${this.constructor.name}: _addContinuousRelease() was already called`);
    }
    this.continuousRelease = addContinuousRelease(this, tasks);
    return this.continuousRelease;
  }
}
