import { Component, github } from 'projen';
import { noteWorkflowPurpose } from '../../common/workflow-purpose';
import type { JavaMavenProject } from '../java-maven-base';

export interface GitHubPackagesPublishOptions {
  /** @default derived from the repository URL */
  readonly ghPackagesRegistry?: string;
}

/** On-demand publish to GitHub Packages. */
export class GitHubPackagesPublish extends Component {
  constructor(
    project: JavaMavenProject,
    options: GitHubPackagesPublishOptions = {},
  ) {
    super(project, 'GitHubPackagesPublish');

    const gh = project.github;
    if (!gh) {
      throw new Error('GitHubPackagesPublish requires GitHub integration');
    }

    // The runner's own variable, not `${{ github.repository }}`: this goes into
    // the task, where GitHub does not evaluate expressions.
    const registry =
      options.ghPackagesRegistry ??
      'https://maven.pkg.github.com/$GITHUB_REPOSITORY';

    const publishTask = project.addTask('publish:ghpackages', {
      exec: `mvn -B deploy -DaltDeploymentRepository=github::${registry}`,
    });

    const publishWorkflow = new github.TaskWorkflow(gh, {
      name: 'publish-ghpackages',
      jobId: 'publish',
      task: publishTask,
      triggers: { workflowDispatch: {} },
      permissions: {
        contents: github.workflows.JobPermission.READ,
        packages: github.workflows.JobPermission.WRITE,
      },
      preBuildSteps: project.ciSetupSteps.map((s) => (s.uses?.startsWith('actions/setup-java') ? withServer(s) : s)),
      env: { GITHUB_TOKEN: '${{ secrets.GITHUB_TOKEN }}' },
    });
    noteWorkflowPurpose(
      publishWorkflow.file,
      'Publish the artifact to GitHub Packages on demand.',
    );
  }
}

/**
 * The JDK step, also writing the `settings.xml` server that the deploy's
 * `github::` repository takes its credentials from. The values are the NAMES
 * of environment variables; the runner sets `GITHUB_ACTOR`.
 */
function withServer(setupJava: github.workflows.JobStep): github.workflows.JobStep {
  return {
    ...setupJava,
    with: {
      ...setupJava.with,
      'server-id': 'github',
      'server-username-env-var': 'GITHUB_ACTOR',
      'server-password-env-var': 'GITHUB_TOKEN',
    },
  };
}
