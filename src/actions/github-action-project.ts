import { YamlFile, release } from 'projen';
import { ActionBuildWorkflow } from './action-build-workflow';
import { ActionDogfoodOptions, ActionDogfoodWorkflow } from './action-dogfood-workflow';
import { dogfoodBranches, skipDogfoodPrCondition } from '../common/dogfood-pr-guard';
import { OrgGitHubProject, OrgGitHubProjectOptions } from '../common/org-github-project';
import { SonarScanOptions } from '../common/sonar-options';
import { SonarWorkflow } from '../common/sonar-workflow';

export interface GitHubActionProjectOptions
  extends OrgGitHubProjectOptions,
  SonarScanOptions {
  /**
   * One-line description of the action. Used in the default README
   * template and recorded in the private `package.json`.
   */
  readonly description?: string;

  /**
   * The dogfood scenario (AD-001). What fixture state, what to assert, and
   * how to clean up are specified by the action's own F### spec - the
   * highest-risk behavior of that action.
   *
   * Its type is a struct, which projen's CLI cannot render into a projenrc,
   * so it can only be written by hand - it is therefore optional, because a
   * *required* option `projen new` cannot supply would make this project
   * type impossible to scaffold. AD-001's "never a silent no-op dogfood"
   * rule is enforced instead by the workflow it generates in that case: a
   * single step that fails on every PR until a scenario is declared.
   *
   * @default - `test-dogfood.yml` runs one failing step that tells you to
   * declare a scenario
   */
  readonly dogfood?: ActionDogfoodOptions;
}

function defaultReadmeContents(options: GitHubActionProjectOptions): string {
  return `# ${options.name}

${options.description ?? ''}

## Usage

\`\`\`yaml
- uses: xpertss/${options.name}@<ref>
\`\`\`

## Bumping

A \`feat:\`/\`fix:\` commit pushed to \`main\` is released automatically: bump,
tag \`vX.Y.Z\`, GitHub Release. See \`.github/workflows/release.yml\`.

## Trust contract

This is a composite (shell) action - no Node/npm at runtime, no Docker. Its
CI lint gate (\`build.yml\`), dogfood test (\`test-dogfood.yml\`), and Sonar
scan (\`sonar.yml\`) are scaffolded by \`@xpertss/projen-types\`'
\`GitHubActionProject\`; only \`action.yml\` and its shell scripts are
hand-committed.
`;
}

/**
 * Scaffolds the repo lifecycle (AD-001) around a hand-committed, composite
 * (shell) GitHub Action: the `build`/`test-dogfood`/`sonar`/`release`
  * workflows, versioning and release discipline, the F003 verify components,
  * and repo boilerplate (a private version-source `package.json`, `.yamllint`,
  * `LICENSE`, and a `README.md` template). The
 * action's own content
 * (`action.yml`, its shell scripts, `test/` fixtures) is authored by hand
 * per the action's own F### spec - this type only lints it.
 */
export class GitHubActionProject extends OrgGitHubProject {
  public readonly buildWorkflow: ActionBuildWorkflow;
  public readonly dogfoodWorkflow: ActionDogfoodWorkflow;
  /** Set only when `sonarHostUrl` is provided. */
  public readonly sonarWorkflow?: SonarWorkflow;
  public readonly release: release.Release;

  constructor(options: GitHubActionProjectOptions) {
    // A declared-but-incomplete dogfood is still an error - see
    // `ActionDogfoodWorkflow`, which owns that check (and the
    // no-dogfood-declared case).

    // The org conventions (internal-action overrides, ignores,
    // `.editorconfig`, the F003 workflows, `LICENSE`, `.projenrc.ts`, and the
    // private version-source `package.json`) come from `OrgGitHubProject`.
    super({
      ...options,
      readme: options.readme ?? { contents: defaultReadmeContents(options) },
    });

    const skipDogfoodPr = dogfoodPrCondition(options);

    new YamlFile(this, '.yamllint', {
      obj: {
        extends: 'default',
        rules: { 'line-length': { max: 120 } },
      },
    });

    this.buildWorkflow = new ActionBuildWorkflow(this, {
      condition: skipDogfoodPr,
    });

    this.dogfoodWorkflow = new ActionDogfoodWorkflow(this, options.dogfood);

    if (options.sonarHostUrl) {
      this.sonarWorkflow = new SonarWorkflow(this, {
        sonarHostUrl: options.sonarHostUrl,
        sonarOrganization: options.sonarOrganization,
        sonarTokenSecret: options.sonarTokenSecret,
        sonarPullRequestGate: options.sonarPullRequestGate,
        sonarProjectKey: options.sonarProjectKey,
        // YAML / shell are not in Sonar's default-recognized set, so the
        // action's `action.yml` and scripts need explicit inclusions.
        sonarInclusions: '.github/workflows/**,action.yml,**/*.sh',
        condition: skipDogfoodPr,
      });
    }

    // No build artifact for a composite action (AD-001): the release only
    // bumps, tags, and creates the GitHub Release.
    this.release = this._addContinuousRelease([this.buildWorkflow.task]);
  }

  /**
   * The F003 workflows skip the dogfood scenario's own PR, like every PR check.
   *
   * @internal
   */
  protected override _verifyWorkflowCondition(options: OrgGitHubProjectOptions): string | undefined {
    return dogfoodPrCondition(options as GitHubActionProjectOptions);
  }

  /**
   * Every `feat:`/`fix:` push to `main` releases the action.
   *
   * @internal
   */
  protected override _releasesContinuously(): boolean {
    return true;
  }
}

/**
 * The dogfood scenario's own PR is throwaway (opened, force-pushed, closed and
 * its branch deleted within about a minute), so every PR-triggered check skips
 * it - see `skipDogfoodPrCondition`.
 */
function dogfoodPrCondition(options: GitHubActionProjectOptions): string | undefined {
  return skipDogfoodPrCondition(dogfoodBranches(options.dogfood?.scenario));
}
