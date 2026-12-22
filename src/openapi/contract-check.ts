import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CommitMessage, git, isBreakingCommit, latestReleaseVersion } from '../common/release-version';

/**
 * The PR-time and release-time checks of an OpenAPI contract repo (F048),
 * run in the generated repo as
 * `node node_modules/@xpertss/projen-types/lib/openapi/contract-check.js`.
 *
 * - `check`: every spec is compared with the same spec at the latest
 *   `vX.Y.Z` tag by `oasdiff changelog`. Its `info.version` is its protocol
 *   version and must move with the change: a **major** bump for a breaking
 *   change, at least a **minor** bump for any other API change. A breaking
 *   change also needs a breaking marker (`feat!:`/`fix!:` or a
 *   `BREAKING CHANGE:` paragraph) in the PR title or in a commit already
 *   released into the window, so the computed library version is a major.
 * - `release-notes`: the GitHub Release body: the commits since the latest tag
 *   grouped by scope, then every spec's protocol version.
 *
 * The decisions are pure functions, tested on their own; `main` adds git and
 * oasdiff around them.
 */

/** One spec of the contract: its folder name and its path from the repo root. */
export interface ContractSpec {
  readonly name: string;
  readonly path: string;
}

/** One entry of `oasdiff changelog --format json`. */
export interface OasdiffChange {
  readonly id: string;
  /** oasdiff's level: 3 (or `ERR`) is breaking, 2 (`WARN`) and 1 (`INFO`) are not. */
  readonly level: number | string;
  readonly text?: string;
  readonly operation?: string;
  readonly path?: string;
}

/** How a spec changed between the latest tag and now. */
export type ChangeKind = 'none' | 'additive' | 'breaking';

export function isBreakingLevel(level: number | string): boolean {
  return level === 3 || (typeof level === 'string' && /^(3|err|error)$/i.test(level));
}

/**
 * oasdiff reports a change of `info.version` itself as a change. That is the
 * protocol version this check judges, not an API change, so it is ignored: a
 * documentation-only release can take a patch bump.
 */
const VERSION_ONLY = new Set(['api-version-changed']);

/** `breaking` if any change is an error-level one, `additive` if there is any other API change. */
export function classifyChanges(changes: readonly OasdiffChange[]): ChangeKind {
  const api = changes.filter((c) => !VERSION_ONLY.has(c.id));
  if (api.some((c) => isBreakingLevel(c.level))) {
    return 'breaking';
  }
  return api.length ? 'additive' : 'none';
}

function parseVersion(version: string): number[] | undefined {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

/**
 * The protocol-version rule for one spec. Returns the problem, or undefined
 * when `info.version` moved as far as the change requires.
 *
 * @param before `info.version` at the latest tag
 * @param after `info.version` now
 */
export function checkProtocolVersion(
  name: string,
  kind: ChangeKind,
  before: string,
  after: string,
): string | undefined {
  const [b, a] = [parseVersion(before), parseVersion(after)];
  if (!a) {
    return `${name}: info.version "${after}" is not a version like 1.2.3; it is the spec's protocol version.`;
  }
  if (!b || kind === 'none') {
    return undefined;
  }
  if (kind === 'breaking' && a[0] <= b[0]) {
    return `${name}: the change is breaking, so info.version must get a new major (it is ${before} at the latest tag and ${after} now; expected ${b[0] + 1}.0.0).`;
  }
  if (kind === 'additive' && a[0] === b[0] && a[1] <= b[1]) {
    return `${name}: the API changed, so info.version needs at least a new minor (it is ${before} at the latest tag and ${after} now; expected ${b[0]}.${b[1] + 1}.0).`;
  }
  if (a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])) {
    return `${name}: info.version went down, from ${before} to ${after}.`;
  }
  return undefined;
}

/**
 * The breaking-commit gate: a breaking spec change needs a release whose
 * version says so. Returns the problem, or undefined.
 *
 * @param breakingSpecs specs with a breaking change since the latest tag
 * @param marked whether the PR title or a commit in the release window is marked breaking
 */
export function checkBreakingMarker(breakingSpecs: readonly string[], marked: boolean): string | undefined {
  if (!breakingSpecs.length || marked) {
    return undefined;
  }
  return `Breaking change in ${breakingSpecs.join(', ')}, but nothing in this release is marked breaking. `
    + 'Mark the PR title (`feat!:` or `fix!:`), so the squash commit makes the next release a major (a minor below 1.0.0).';
}

/** One commit for the release notes. */
export interface NotesCommit extends CommitMessage {
  /** Abbreviated hash. */
  readonly hash: string;
}

/** One spec's protocol version at this release and at the previous one. */
export interface SpecVersion {
  readonly name: string;
  readonly version: string;
  /** At the previous tag; undefined for a spec that did not exist there. */
  readonly previous?: string;
}

const SUBJECT = /^([a-z]+)(?:\(([^)]+)\))?(!)?:\s*(.*)$/i;

/**
 * The GitHub Release body: commits grouped by scope (the specs' scopes first,
 * in spec order, then other scopes alphabetically, then "Other" for commits
 * with no scope), then a table of every spec's protocol version.
 */
export function renderReleaseNotes(commits: readonly NotesCommit[], specs: readonly SpecVersion[]): string {
  const groups = new Map<string, string[]>();
  for (const c of commits) {
    if (c.subject.startsWith('chore(release)')) {
      continue;
    }
    const m = SUBJECT.exec(c.subject);
    const scope = m?.[2] ?? 'Other';
    const line = `- ${c.subject} (${c.hash})`;
    groups.set(scope, [...(groups.get(scope) ?? []), line]);
  }
  const specNames = specs.map((s) => s.name);
  const order = [
    ...specNames.filter((n) => groups.has(n)),
    ...[...groups.keys()].filter((k) => k !== 'Other' && !specNames.includes(k)).sort(),
    ...(groups.has('Other') ? ['Other'] : []),
  ];

  const lines: string[] = [];
  for (const scope of order) {
    lines.push(`### ${scope}`, '', ...groups.get(scope)!, '');
  }
  if (!order.length) {
    lines.push('No commits since the previous release.', '');
  }
  lines.push('### Protocol versions', '', '| Spec | Version | Change |', '|---|---|---|');
  for (const s of specs) {
    let change = '';
    if (s.previous === undefined) {
      change = 'new';
    } else if (s.previous !== s.version) {
      change = `changed (was ${s.previous})`;
    }
    lines.push(`| ${s.name} | ${s.version} | ${change} |`);
  }
  return `${lines.join('\n')}\n`;
}

// --- git, oasdiff and the file system -----------------------------------

/** projen depends on `yaml`, so every repo that runs this has it, wherever npm put it. */
function parseYaml(text: string): any {
  const projenRequire = createRequire(require.resolve('projen/package.json'));
  return projenRequire('yaml').parse(text);
}

function infoVersion(file: string): string {
  const version = parseYaml(readFileSync(file, 'utf8'))?.info?.version;
  return version === undefined ? '' : String(version);
}

/**
 * Writes the files under `dirs` as they were at `ref` into a new temporary
 * directory, so relative `$ref`s between specs and schemas still resolve.
 */
function checkoutAt(ref: string, dirs: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'contract-'));
  const files = git(['ls-tree', '-r', '--name-only', ref, '--', ...dirs])
    .split(/\r?\n/)
    .filter(Boolean);
  for (const file of files) {
    const target = join(root, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, git(['show', `${ref}:${file}`]));
  }
  return root;
}

function oasdiffChangelog(oasdiff: string, base: string, revision: string, env: NodeJS.ProcessEnv): OasdiffChange[] {
  const out = execFileSync(oasdiff, ['changelog', base, revision, '--format', 'json'], {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
  const parsed = out ? JSON.parse(out) : [];
  return Array.isArray(parsed) ? parsed : [];
}

function commitsWithHash(range: string[]): NotesCommit[] {
  return git(['log', '--no-merges', '--format=%x1e%h%x1f%s%x1f%b', ...range])
    .split('\x1e')
    .filter((entry) => entry.trim())
    .map((entry) => {
      const [hash, subject, body] = entry.split('\x1f');
      return { hash: hash.trim(), subject: subject.trim(), body: body ?? '' };
    });
}

/** The top-level directories the specs live under (`specs`, `schemas`, ...). */
function specDirs(specs: readonly ContractSpec[]): string[] {
  return [...new Set(['specs', 'schemas', ...specs.map((s) => s.path.split('/')[0])])];
}

function report(problems: string[], env: NodeJS.ProcessEnv): void {
  for (const p of problems) {
    console.error(env.GITHUB_ACTIONS ? `::error::${p}` : `error: ${p}`);
  }
}

function runCheck(specs: readonly ContractSpec[], breakingGate: boolean, env: NodeJS.ProcessEnv): number {
  const latest = latestReleaseVersion();
  if (latest === undefined) {
    console.log('No vX.Y.Z tag yet: nothing to compare the specs with.');
    return 0;
  }
  const tag = `v${latest}`;
  const base = checkoutAt(tag, specDirs(specs));
  const oasdiff = env.OASDIFF || 'oasdiff';
  const problems: string[] = [];
  const breaking: string[] = [];
  try {
    for (const spec of specs) {
      const before = join(base, spec.path);
      let beforeVersion: string;
      try {
        beforeVersion = infoVersion(before);
      } catch {
        console.log(`${spec.name}: new since ${tag}.`);
        const problem = checkProtocolVersion(spec.name, 'none', '', infoVersion(spec.path));
        if (problem) problems.push(problem);
        continue;
      }
      const kind = classifyChanges(oasdiffChangelog(oasdiff, before, spec.path, env));
      const afterVersion = infoVersion(spec.path);
      console.log(`${spec.name}: ${kind} change since ${tag} (info.version ${beforeVersion} -> ${afterVersion}).`);
      const problem = checkProtocolVersion(spec.name, kind, beforeVersion, afterVersion);
      if (problem) problems.push(problem);
      if (kind === 'breaking') breaking.push(spec.name);
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }

  if (breakingGate) {
    // Squash merges: the PR title becomes the commit, so it is what counts for
    // this PR; the PR's own commits are discarded. Outside a PR, the commits
    // up to HEAD count.
    const prTitle = env.PR_TITLE?.trim();
    const windowEnd = env.BASE_SHA?.trim() || 'HEAD';
    const released = commitsWithHash([`${tag}..${windowEnd}`]);
    const marked = (prTitle !== undefined && prTitle !== '' && isBreakingCommit({ subject: prTitle, body: '' }))
      || released.some(isBreakingCommit);
    const problem = checkBreakingMarker(breaking, marked);
    if (problem) problems.push(problem);
  }

  report(problems, env);
  return problems.length ? 1 : 0;
}

function runReleaseNotes(specs: readonly ContractSpec[], env: NodeJS.ProcessEnv): void {
  const latest = latestReleaseVersion();
  const tag = latest === undefined ? undefined : `v${latest}`;
  const base = tag ? checkoutAt(tag, specDirs(specs)) : undefined;
  try {
    const versions: SpecVersion[] = specs.map((spec) => {
      let previous: string | undefined;
      if (base) {
        try {
          previous = infoVersion(join(base, spec.path));
        } catch {
          previous = undefined;
        }
      }
      return { name: spec.name, version: infoVersion(spec.path), previous };
    });
    const notes = renderReleaseNotes(commitsWithHash(tag ? [`${tag}..HEAD`] : []), versions);
    if (env.NOTES_FILE) {
      writeFileSync(env.NOTES_FILE, notes);
      console.log(`Release notes written to ${env.NOTES_FILE}.`);
    } else {
      process.stdout.write(notes);
    }
  } finally {
    if (base) rmSync(base, { recursive: true, force: true });
  }
}

/**
 * `contract-check.js check|release-notes --spec <name>=<path> ... [--no-breaking-gate]`,
 * run from the repository root.
 *
 * Environment: `OASDIFF` (the binary, default `oasdiff` on `PATH`),
 * `PR_TITLE` and `BASE_SHA` (in a pull request), `NOTES_FILE` (release notes
 * target; stdout without it).
 */
export function main(argv: string[], env: NodeJS.ProcessEnv): number {
  const [command, ...rest] = argv;
  const specs: ContractSpec[] = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--spec') {
      const [name, path] = (rest[++i] ?? '').split('=');
      if (!name || !path) {
        throw new Error(`--spec takes <name>=<path>, not "${rest[i]}".`);
      }
      specs.push({ name, path });
    }
  }
  if (!specs.length) {
    throw new Error('At least one --spec <name>=<path> is required.');
  }
  if (command === 'check') {
    return runCheck(specs, !rest.includes('--no-breaking-gate'), env);
  }
  if (command === 'release-notes') {
    runReleaseNotes(specs, env);
    return 0;
  }
  throw new Error(`Unknown command "${command}": use check or release-notes.`);
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2), process.env);
}
