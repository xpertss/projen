import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JsonFile, SampleFile, github } from 'projen';
import { DeployableRelease } from './deployable-release';
import { SITE_MANIFEST_PATH, SITE_OUTPUT_DIR, SITE_TOOLS, SiteManifest, checkPublicKey } from './dnf-site';
import { DnfChannel, DnfRepositorySiteProjectOptions } from './options';
import { RpmPackage } from './rpm-package';
import { setupSteps } from './rpm-packaging';
import { OrgGitHubProject } from '../common/org-github-project';
import { noteWorkflowPurpose } from '../common/workflow-purpose';

const SITE_TOOL = 'node_modules/@xpertss/projen-types/lib/packaging/dnf-site.js';
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const NAME = /^[a-z0-9][a-z0-9_-]*$/;
const PATH = /^[a-z0-9_-]+(\/[a-z0-9_-]+)*$/;
const FILE = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/;
const ARCHES = ['x86_64', 'aarch64', 'noarch'];

const DEFAULT_CHANNELS: DnfChannel[] = [
  { name: 'stable', path: '', includePrereleases: false },
  { name: 'testing', path: 'testing', includePrereleases: true },
];

/**
 * A signed DNF repository on GitHub Pages that indexes RPMs released on other
 * repos' GitHub Releases. The RPMs stay where their releases put them; the
 * site holds only the signed metadata, which points at the download URLs.
 *
 * - `rebuild-index.yml` rebuilds the whole site from the GitHub Releases API
 *   (stateless: nothing is committed) on a source's `repository_dispatch`, by
 *   hand, and when the site files, the key or the options change. It checks
 *   every RPM's signature, writes the metadata for each channel, dist and
 *   arch with `createrepo_c`, signs each `repomd.xml`, installs from each
 *   channel in clean Rocky containers, and deploys with the Pages artifact.
 *   Runs are serialized.
 * - `site.yml` runs the same rebuild on pull requests, signed with a
 *   throwaway key and deployed nowhere.
 * - Channels: `stable` lists full releases, `testing` full releases and
 *   pre-releases; each keeps the newest `keep` per package and dist. A
 *   release titled `[REJECTED] ...` is listed in no channel.
 * - `localPackages` are released by this repo itself (`RpmPackage` and
 *   `DeployableRelease`) and indexed like any source.
 */
export class DnfRepositorySiteProject extends OrgGitHubProject {
  /** `rebuild-index.yml`. */
  public readonly rebuildWorkflow: github.GithubWorkflow;

  /** `site.yml`, the pull-request check. */
  public readonly checkWorkflow: github.GithubWorkflow;

  /** The release of `localPackages`, if there are any. */
  public readonly release?: DeployableRelease;

  constructor(options: DnfRepositorySiteProjectOptions) {
    super(options);
    const manifest = siteManifest(options);
    const local = options.localPackages ?? [];
    this.checkKey(manifest.keyName);
    if (manifest.sources.length === 0 && local.length === 0) {
      this.logger.warn('DnfRepositorySiteProject has no sources and no localPackages: the site will be empty.');
    }

    new JsonFile(this, SITE_MANIFEST_PATH, { obj: manifest });
    this.addGitIgnore(`/${SITE_OUTPUT_DIR}/`);
    if (manifest.siteFiles.includes('install.sh')) {
      new SampleFile(this, 'install.sh', { contents: sampleInstallScript(options.name, manifest) });
    }

    const task = (name: string, description: string, command: string) => {
      const t = this.addTask(name, { description });
      t.exec(`node ${SITE_TOOL} ${command}`, { receiveArgs: true });
      return t;
    };
    const plan = task('site:plan', 'Read the sources\' Releases (GH_TOKEN) and select what each channel lists', 'plan');
    const fetchTask = task('site:fetch', 'Download the selected RPMs into dist/dnf-site/cache', 'fetch');
    const build = task('site:build', 'Check every RPM against the key and write the repository metadata (container)', 'build');
    task('site:sign', 'Sign each repomd.xml with RPM_GPG_PRIVATE_KEY, or --ephemeral with a throwaway key (container)', 'sign');
    const verify = task('site:verify', 'Check the channel rules and install from each channel in clean Rocky containers', 'verify');
    const site = this.addTask('site', { description: 'Rebuild the site locally, signed with a throwaway key: plan, fetch, build, sign, verify' });
    site.spawn(plan);
    site.spawn(fetchTask);
    site.spawn(build);
    site.exec(`node ${SITE_TOOL} sign --ephemeral`);
    site.spawn(verify);

    if (local.length > 0) {
      for (const rpm of local) {
        new RpmPackage(this, rpm);
      }
      // No dispatch: this repo's own release and rejection runs start the rebuild (workflow_run).
      this.release = new DeployableRelease(this, { version: options.version, minMajorVersion: options.minMajorVersion });
    }

    const gh = this.github!;
    const tokenEnv = { GH_TOKEN: options.sourceTokenSecret ? `\${{ secrets.${options.sourceTokenSecret} }}` : '${{ github.token }}' };

    this.rebuildWorkflow = new github.GithubWorkflow(gh, 'rebuild-index');
    noteWorkflowPurpose(
      this.rebuildWorkflow.file,
      'Rebuild the signed DNF repository from the sources\' GitHub Releases and deploy it to GitHub Pages.',
    );
    this.rebuildWorkflow.on({
      repositoryDispatch: { types: [options.dispatchEventType ?? 'package-release'] },
      workflowDispatch: {},
      push: { branches: ['main'], paths: [manifest.keyName, ...manifest.siteFiles, SITE_MANIFEST_PATH] },
      ...(local.length > 0
        ? {
          // A release made with GITHUB_TOKEN starts no workflow, but its run finishing does.
          workflowRun: { workflows: ['release', 'reject-release'], types: ['completed'] },
          // Marking a pre-release full, or deleting one, by hand.
          release: { types: ['released', 'deleted'] },
        }
        : {}),
    });
    this.rebuildWorkflow.addJob('rebuild', {
      name: 'rebuild',
      runsOn: ['ubuntu-latest'],
      if: "github.ref == 'refs/heads/main' && (github.event_name != 'workflow_run' || github.event.workflow_run.conclusion == 'success')",
      // One at a time, none cancelled: the last run publishes the complete state.
      concurrency: { 'group': 'pages', 'cancel-in-progress': false },
      environment: { name: options.environment ?? 'github-pages', url: '${{ steps.deployment.outputs.page_url }}' },
      permissions: {
        contents: github.workflows.JobPermission.READ,
        pages: github.workflows.JobPermission.WRITE,
        idToken: github.workflows.JobPermission.WRITE,
      },
      steps: [
        { name: 'Checkout', uses: 'actions/checkout@v7' },
        ...setupSteps(this),
        { name: 'Read the Releases and plan the channels', env: tokenEnv, run: 'npx projen site:plan' },
        { name: 'Download the selected RPMs', run: 'npx projen site:fetch' },
        { name: 'Check the RPMs and write the metadata', run: 'npx projen site:build' },
        {
          name: 'Sign the metadata',
          env: { RPM_GPG_PRIVATE_KEY: '${{ secrets.RPM_GPG_PRIVATE_KEY }}', RPM_GPG_PASSPHRASE: '${{ secrets.RPM_GPG_PASSPHRASE }}' },
          run: 'npx projen site:sign',
        },
        { name: 'Check the channels and install from them', run: 'npx projen site:verify' },
        { name: 'Upload the site', uses: 'actions/upload-pages-artifact@v5', with: { path: `${SITE_OUTPUT_DIR}/site` } },
        { name: 'Deploy to GitHub Pages', id: 'deployment', uses: 'actions/deploy-pages@v5' },
      ],
    });

    this.checkWorkflow = new github.GithubWorkflow(gh, 'site');
    noteWorkflowPurpose(
      this.checkWorkflow.file,
      'Rebuild the DNF repository on pull requests, signed with a throwaway key and deployed nowhere.',
    );
    this.checkWorkflow.on({ pullRequest: {}, workflowDispatch: {} });
    this.checkWorkflow.addJob('site', {
      name: 'site',
      runsOn: ['ubuntu-latest'],
      permissions: { contents: github.workflows.JobPermission.READ },
      steps: [
        { name: 'Checkout', uses: 'actions/checkout@v7' },
        ...setupSteps(this),
        { name: 'Rebuild the site (throwaway key, no deploy)', env: tokenEnv, run: 'npx projen site' },
      ],
    });
  }

  /** The key need not exist yet (the operator commits it), but a committed one must be armored. */
  private checkKey(keyName: string): void {
    const path = join(this.outdir, keyName);
    if (existsSync(path)) {
      checkPublicKey(readFileSync(path, 'utf8'), keyName);
    } else {
      this.logger.warn(`${keyName} is not committed yet: the rebuild fails until it is (the public key that signs the RPMs).`);
    }
  }
}

function siteManifest(options: DnfRepositorySiteProjectOptions): SiteManifest {
  const fail = (message: string): never => {
    throw new Error(`DnfRepositorySiteProject: ${message}`);
  };
  const local = options.localPackages ?? [];
  const sources = options.sources ?? [];
  for (const source of sources) {
    if (!REPO.test(source.repo)) {
      fail(`source "${source.repo}" is not owner/repo.`);
    }
    if (source.packages?.length === 0) {
      fail(`source ${source.repo}: packages must not be empty (leave it out for every package).`);
    }
  }
  if (new Set(sources.map((s) => s.repo)).size !== sources.length) {
    fail('a source is listed twice.');
  }
  const keep = options.keep ?? 5;
  if (!Number.isInteger(keep) || keep < 2) {
    fail(`keep is ${keep}; it must be a whole number of at least 2, so a host can always go back one version.`);
  }
  const channels = options.channels ?? DEFAULT_CHANNELS;
  if (channels.length === 0) {
    fail('give at least one channel.');
  }
  for (const c of channels) {
    if (!NAME.test(c.name)) {
      fail(`channel name "${c.name}" must be lowercase letters, digits, _ and -.`);
    }
    if (c.path !== '' && !PATH.test(c.path)) {
      fail(`channel ${c.name}: path "${c.path}" must be "" or lowercase segments without leading or trailing slashes.`);
    }
  }
  if (new Set(channels.map((c) => c.name)).size !== channels.length || new Set(channels.map((c) => c.path)).size !== channels.length) {
    fail('channel names and paths must be unique.');
  }
  const dists = options.dists ?? ['el9', 'el10'];
  for (const dist of dists) {
    if (!(dist in SITE_TOOLS.images)) {
      fail(`unknown dist "${dist}" (supported: ${Object.keys(SITE_TOOLS.images).join(', ')}).`);
    }
  }
  const arches = options.arches ?? ['x86_64', 'noarch'];
  for (const arch of arches) {
    if (!ARCHES.includes(arch)) {
      fail(`unknown arch "${arch}" (supported: ${ARCHES.join(', ')}).`);
    }
  }
  if (!arches.some((a) => a !== 'noarch')) {
    fail('arches needs a machine arch (x86_64 or aarch64): noarch packages are listed in each machine arch\'s metadata.');
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(options.keyName)) {
    fail(`keyName "${options.keyName}" must be a file name at the repo root.`);
  }
  const siteFiles = options.siteFiles ?? ['install.sh'];
  for (const file of siteFiles) {
    if (!FILE.test(file) || file.split('/').includes('..')) {
      fail(`site file "${file}" must be a path inside the repo.`);
    }
    if (file === options.keyName || /(^|\/)repodata(\/|$)/.test(file) || dists.includes(file.split('/')[0]) || channels.some((c) => c.path && file.split('/')[0] === c.path.split('/')[0])) {
      fail(`site file "${file}" would clash with the key or a repository path.`);
    }
  }
  return {
    sources: sources.map((s) => ({ repo: s.repo, ...(s.packages ? { packages: s.packages } : {}) })),
    localPackages: local.map((p) => p.name),
    channels: channels.map((c) => ({ name: c.name, path: c.path, includePrereleases: c.includePrereleases })),
    dists,
    arches,
    keep,
    keyName: options.keyName,
    siteFiles,
    images: Object.fromEntries(dists.map((d) => [d, SITE_TOOLS.images[d]])),
    createrepo: SITE_TOOLS.createrepo,
  };
}

/** The sample `install.sh`: written once, then the repo's own. */
function sampleInstallScript(name: string, manifest: SiteManifest): string {
  const cases = manifest.channels.map((c) => `  ${c.name}) path="${c.path ? `${c.path}/` : ''}" ;;`);
  return [
    '#!/bin/sh',
    '# Adds this DNF repository to a Rocky Linux or RHEL host and imports its key:',
    '#   curl -fsSL "$SITE_URL/install.sh" | sudo sh -s -- --channel ' + manifest.channels[0].name,
    '# projen wrote this sample once; it is this repo\'s own now. Set SITE_URL.',
    'set -eu',
    '',
    'SITE_URL="https://OWNER.github.io/REPO"',
    `KEY_NAME="${manifest.keyName}"`,
    `REPO_ID="${name}"`,
    '',
    `channel=${manifest.channels[0].name}`,
    'while [ $# -gt 0 ]; do',
    '  case "$1" in',
    '    --channel) channel="$2"; shift 2 ;;',
    '    *) echo "Unknown option: $1" >&2; exit 2 ;;',
    '  esac',
    'done',
    'case "$channel" in',
    ...cases,
    `  *) echo "Unknown channel: $channel (${manifest.channels.map((c) => c.name).join(', ')})" >&2; exit 2 ;;`,
    'esac',
    'case "$SITE_URL" in *OWNER*) echo "Set SITE_URL in install.sh first." >&2; exit 1 ;; esac',
    '',
    'dist="el$(rpm -E %rhel)"',
    'arch="$(uname -m)"',
    'rpm --import "$SITE_URL/$KEY_NAME"',
    'cat > "/etc/yum.repos.d/$REPO_ID.repo" <<EOF',
    '[$REPO_ID]',
    'name=$REPO_ID ($channel)',
    'baseurl=$SITE_URL/$path$dist/$arch',
    'enabled=1',
    'gpgcheck=1',
    'repo_gpgcheck=1',
    'gpgkey=$SITE_URL/$KEY_NAME',
    'EOF',
    'echo "Added $REPO_ID ($channel). Install with: dnf install <package>"',
    '',
  ].join('\n');
}

