import { Component, Task, github } from 'projen';
import { NIGHTLY_UPGRADE_SCHEDULE } from '../../common/constants';
import { noteWorkflowPurpose } from '../../common/workflow-purpose';

/**
 * Maven's own retries give up on a throttled (HTTP 429) download after 30
 * seconds (5 + 10 + 15), which Maven Central's rate limit on shared GitHub
 * runners often outlasts. Six retries from 10 seconds wait up to 3.5 minutes.
 */
const PATIENT_RETRY_ARGS = [
  '-Daether.transport.http.retryHandler.count=6',
  '-Daether.transport.http.retryHandler.interval=10000',
].join(' ');

/**
 * Gives the report its own Maven cache. By default `setup-java` keys the cache
 * on the poms alone, so the report would share the one the build saved, which
 * lacks the versions plugin and is never updated. The task file holds that
 * plugin's version, so a new version also starts a new cache.
 */
function withOwnMavenCache(step: github.workflows.JobStep): github.workflows.JobStep {
  if (!step.uses?.startsWith('actions/setup-java')) {
    return step;
  }
  return {
    ...step,
    with: { ...step.with, 'cache-dependency-path': '**/pom.xml\n.projen/tasks.json' },
  };
}

export interface MavenUpgradeReportOptions {
  /** The task that prints the available updates. */
  readonly task: Task;

  /** Steps that install Node, the projen toolchain, and the JDK. */
  readonly setupSteps: github.workflows.JobStep[];
}

/**
 * Nightly, report-only dependency check for the Maven types: runs the
 * `upgrade` task (`versions:display-dependency-updates` and
 * `display-plugin-updates`) and writes the available updates into the job
 * summary.
 *
 * It deliberately changes nothing. Every version in a generated pom comes
 * from `.projenrc.ts` (or this package's defaults), so rewriting `pom.xml`
 * would just be reverted by the next `npx projen` and flagged by the drift
 * check. Apply an update by changing the version in `.projenrc.ts`.
 */
export class MavenUpgradeReport extends Component {
  public readonly workflow: github.GithubWorkflow;

  constructor(scope: github.GitHubProject, options: MavenUpgradeReportOptions) {
    super(scope, 'MavenUpgradeReport');

    const gh = scope.github;
    if (!gh) {
      throw new Error('MavenUpgradeReport requires GitHub integration to be enabled');
    }

    this.workflow = new github.GithubWorkflow(gh, 'upgrade');
    noteWorkflowPurpose(
      this.workflow.file,
      'Report available Maven dependency and plugin updates nightly (job summary only; changes nothing).',
    );
    this.workflow.on({
      schedule: [{ cron: NIGHTLY_UPGRADE_SCHEDULE }],
      workflowDispatch: {},
    });
    this.workflow.addJob('upgrade', {
      runsOn: ['ubuntu-latest'],
      permissions: { contents: github.workflows.JobPermission.READ },
      steps: [
        { name: 'Checkout', uses: 'actions/checkout@v7' },
        ...options.setupSteps.map(withOwnMavenCache),
        {
          name: 'Report available updates',
          env: { MAVEN_ARGS: PATIENT_RETRY_ARGS },
          run: [
            'set -o pipefail',
            `npx projen ${options.task.name} | tee upgrade-report.txt`,
            '{',
            '  echo "## Available Maven updates"',
            '  echo ""',
            '  echo "Apply an update by changing its version in .projenrc.ts and running npx projen."',
            '  echo ""',
            '  echo \'```\'',
            '  grep -E -- "->" upgrade-report.txt | sed -E "s/^\\[INFO\\] *//" | sort -u || echo "Everything is up to date."',
            '  echo \'```\'',
            '} >> "$GITHUB_STEP_SUMMARY"',
          ].join('\n'),
        },
      ],
    });
  }
}
