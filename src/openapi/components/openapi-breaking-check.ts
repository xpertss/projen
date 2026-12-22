import { Component, Task, github } from 'projen';
import { resolveSpecs } from './resolve-specs';
import { NPM_CI_STEP, SETUP_NODE_STEP } from '../../common/ci-steps';
import { OASDIFF_LINUX_AMD64_SHA256, OASDIFF_VERSION } from '../../common/constants';
import type { JavaMavenProject } from '../../java/java-maven-base';
import { OpenApiSpec } from '../options';

const CHECK_SCRIPT = 'node_modules/@xpertss/projen-types/lib/openapi/contract-check.js';

/** Options for `OpenApiBreakingCheck`. */
export interface OpenApiBreakingCheckOptions {
  /** The specs to check. */
  readonly specs: OpenApiSpec[];

  /**
   * Also fail a breaking spec change that no breaking commit carries. The
   * protocol-version check runs either way.
   * @default true
   */
  readonly breakingGate?: boolean;
}

/**
 * The contract checks of a pull request (F048), against the specs at the
 * latest `vX.Y.Z` tag, classified by `oasdiff`:
 *
 * - protocol version: each spec's `info.version` must get a new major for a
 *   breaking change and at least a new minor for any other API change;
 * - breaking change: a breaking change needs a breaking release, i.e. the PR
 *   title (which the squash merge makes the commit) is `feat!:`/`fix!:`, or a
 *   commit already merged since the tag is marked breaking.
 *
 * Also adds `openapi:release-notes`, which writes the GitHub Release body.
 * Both run `lib/openapi/contract-check.js` from this package.
 */
export class OpenApiBreakingCheck extends Component {
  /** `openapi:check`. Needs `oasdiff` on `PATH` (or in `OASDIFF`). */
  public readonly task: Task;

  /** `openapi:release-notes`. */
  public readonly releaseNotesTask: Task;

  constructor(project: JavaMavenProject, options: OpenApiBreakingCheckOptions) {
    super(project, 'OpenApiBreakingCheck');
    const specs = resolveSpecs(project.pom.groupId!, options.specs, 'OpenApiBreakingCheck');
    const specArgs = specs.map((s) => `--spec ${s.name}=${s.path}`).join(' ');

    this.task = project.addTask('openapi:check', {
      description: 'Check the protocol versions and breaking changes of the specs against the latest release tag (needs oasdiff)',
      exec: `node ${CHECK_SCRIPT} check ${specArgs}${options.breakingGate ?? true ? '' : ' --no-breaking-gate'}`,
    });
    this.releaseNotesTask = project.addTask('openapi:release-notes', {
      description: 'Write the release notes: commits by scope and the protocol version of every spec',
      exec: `node ${CHECK_SCRIPT} release-notes ${specArgs}`,
    });

    project.buildVerifyWorkflow.addJob('contract', {
      name: 'contract',
      runsOn: ['ubuntu-latest'],
      permissions: { contents: github.workflows.JobPermission.READ },
      steps: [
        // The whole history and its tags: the specs are compared with the
        // latest release tag.
        { name: 'Checkout', uses: 'actions/checkout@v7', with: { 'fetch-depth': 0 } },
        SETUP_NODE_STEP,
        NPM_CI_STEP,
        installOasdiffStep(),
        {
          name: 'Check protocol versions and breaking changes',
          env: {
            // Through env, never interpolated into the script: a PR title is
            // untrusted input.
            PR_TITLE: '${{ github.event.pull_request.title }}',
            BASE_SHA: '${{ github.event.pull_request.base.sha }}',
          },
          run: `npx projen ${this.task.name}`,
        },
      ],
    });
  }
}

/**
 * Downloads the pinned `oasdiff` release and checks it against the sha256
 * pinned in this package before it is put on `PATH`.
 */
function installOasdiffStep(): github.workflows.JobStep {
  const base = `https://github.com/oasdiff/oasdiff/releases/download/v${OASDIFF_VERSION}`;
  const archive = `oasdiff_${OASDIFF_VERSION}_linux_amd64.tar.gz`;
  return {
    name: `Install oasdiff ${OASDIFF_VERSION}`,
    run: [
      'set -euo pipefail',
      'cd "$RUNNER_TEMP"',
      `curl -fsSLO "${base}/${archive}"`,
      `echo "${OASDIFF_LINUX_AMD64_SHA256}  ${archive}" | sha256sum -c -`,
      'mkdir -p oasdiff-bin',
      `tar -xzf ${archive} -C oasdiff-bin oasdiff`,
      'echo "$RUNNER_TEMP/oasdiff-bin" >> "$GITHUB_PATH"',
    ].join('\n'),
  };
}
