import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { containerRuntime, runInContainer } from './rpm-build';
import { CREATEREPO_C_VERSION, ROCKY_IMAGES } from '../common/constants';

/**
 * Builds a signed DNF repository site whose packages stay where their
 * releases put them: GitHub Release assets. Run as a script by the `site:*`
 * tasks, from the repo root. Everything goes to `dist/dnf-site/`, and the
 * site itself to `dist/dnf-site/site/`.
 *
 * - `plan [--releases <file>]`: read every source's Releases (the GitHub API,
 *   or a JSON file `{ "owner/repo": [releases] }`) and select what each
 *   channel lists. Drafts, and releases titled `[REJECTED] ...`, are skipped
 *   in every channel. Releases are ordered by their `vX.Y.Z[-pre]` tag, not by
 *   asset name (GitHub renames assets with special characters, and an RPM
 *   pre-release version has a `~`).
 * - `fetch`: download the selected assets into a tree that mirrors their URL
 *   paths (`cache/<owner>/<repo>/releases/download/<tag>/<file>`).
 * - `build`: in a Rocky container, check every RPM with `rpm -K` against the
 *   committed public key and read its header, then run `createrepo_c` once
 *   per channel, dist and arch over that tree with the URLs' origin as
 *   `--location-prefix`, so each package's location is its download URL.
 *   Copies the public key and the site files to the site root.
 * - `sign [--ephemeral]`: sign each `repomd.xml` (`repomd.xml.asc`) with
 *   `RPM_GPG_PRIVATE_KEY` / `RPM_GPG_PASSPHRASE`, or with a throwaway key
 *   (`--ephemeral`, for pull requests and local runs).
 * - `verify`: the channel rules (no pre-release in a channel without them;
 *   a channel with pre-releases lists everything one without them does; each
 *   keeps `min(keep, available)` versions), then, per dist and arch, a clean
 *   Rocky container with `gpgcheck=1` and `repo_gpgcheck=1` must list exactly
 *   the planned packages and download the newest of each.
 *
 * The container runtime is `RPM_CONTAINER_RUNTIME`, else `docker`, else `podman`.
 */

export const SITE_MANIFEST_PATH = '.projen/dnf-site.json';
export const SITE_OUTPUT_DIR = 'dist/dnf-site';
export const REJECTED_PREFIX = '[REJECTED] ';

export interface SiteChannel {
  readonly name: string;
  readonly path: string;
  readonly includePrereleases: boolean;
}

export interface SiteManifest {
  readonly sources: Array<{ repo: string; packages?: string[] }>;
  /** Names of the RPMs this repo releases itself; its own repo is then a source. */
  readonly localPackages: string[];
  readonly channels: SiteChannel[];
  readonly dists: string[];
  readonly arches: string[];
  readonly keep: number;
  readonly keyName: string;
  readonly siteFiles: string[];
  readonly images: Record<string, string>;
  readonly createrepo: string;
}

/** The parts of a GitHub Release the plan reads. */
export interface GitHubRelease {
  readonly tag_name: string;
  readonly name?: string | null;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly assets: Array<{ name: string; browser_download_url: string; size: number }>;
}

export interface PlannedFile {
  readonly repo: string;
  readonly tag: string;
  readonly prerelease: boolean;
  readonly name: string;
  readonly arch: string;
  readonly dist: string;
  readonly url: string;
  /** The URL's path without the leading slash: where it lies under `cache/`. */
  readonly path: string;
  readonly size: number;
}

export interface ChannelPlan extends SiteChannel {
  /** Paths (see {@link PlannedFile.path}) listed, per `<dist>/<arch>`. */
  readonly repos: Record<string, string[]>;
}

export interface Plan {
  /** What every location starts with: the download URLs' origin and a slash. */
  readonly prefix: string;
  readonly files: PlannedFile[];
  readonly channels: ChannelPlan[];
  readonly keep: number;
}

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const RPM_FILE = /^(.+)-[^-]+-([^-]+)\.([^.]+)\.rpm$/;

/** Compares two `vX.Y.Z[-pre]` tags by semver precedence; throws on another kind of tag. */
export function compareTags(a: string, b: string): number {
  const x = SEMVER.exec(a);
  const y = SEMVER.exec(b);
  if (!x || !y) {
    throw new Error(`"${x ? b : a}" is not a vX.Y.Z[-pre] release tag.`);
  }
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) {
      return Math.sign(d);
    }
  }
  if (x[4] === undefined || y[4] === undefined) {
    return x[4] === y[4] ? 0 : x[4] === undefined ? 1 : -1;
  }
  const p = x[4].split('.');
  const q = y[4].split('.');
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === undefined || q[i] === undefined) {
      return p[i] === undefined ? -1 : 1;
    }
    const pn = /^\d+$/.test(p[i]);
    const qn = /^\d+$/.test(q[i]);
    if (pn && qn) {
      const d = Number(p[i]) - Number(q[i]);
      if (d !== 0) {
        return Math.sign(d);
      }
    } else if (pn !== qn) {
      return pn ? -1 : 1;
    } else if (p[i] !== q[i]) {
      return p[i] < q[i] ? -1 : 1;
    }
  }
  return 0;
}

/** The name, dist and arch of an RPM asset (`acme-1.2.0-1.el9.noarch.rpm`), or undefined for another file or a source RPM. */
export function parseRpmAsset(file: string): { name: string; dist: string; arch: string } | undefined {
  const m = RPM_FILE.exec(file);
  if (!m || m[3] === 'src') {
    return undefined;
  }
  const dist = /\.(el\d+)(?=[._]|$)/.exec(m[2]);
  return dist ? { name: m[1], dist: dist[1], arch: m[3] } : undefined;
}

/** What each channel lists, from every source's Releases. */
export function planSite(manifest: SiteManifest, releases: Record<string, GitHubRelease[]>, selfRepo?: string): Plan {
  const sources = [...manifest.sources];
  if (manifest.localPackages.length > 0) {
    if (!selfRepo) {
      throw new Error('GITHUB_REPOSITORY is not set, so this repo\'s own releases (localPackages) cannot be read.');
    }
    sources.push({ repo: selfRepo, packages: manifest.localPackages });
  }

  const files: PlannedFile[] = [];
  const seen = new Map<string, string>();
  for (const source of sources) {
    for (const release of releases[source.repo] ?? []) {
      if (release.draft || (release.name ?? '').startsWith(REJECTED_PREFIX)) {
        continue;
      }
      for (const asset of release.assets) {
        const rpm = parseRpmAsset(asset.name);
        if (!rpm || !manifest.dists.includes(rpm.dist) || !manifest.arches.includes(rpm.arch)) {
          continue;
        }
        if (source.packages && !source.packages.includes(rpm.name)) {
          continue;
        }
        compareTags(release.tag_name, release.tag_name); // a tag the order cannot read fails here, by name
        const key = `${rpm.name} ${rpm.dist} ${rpm.arch} ${release.tag_name}`;
        const other = seen.get(key);
        if (other !== undefined) {
          throw new Error(other === source.repo
            ? `${source.repo} ${release.tag_name} has two ${rpm.dist} ${rpm.arch} assets of ${rpm.name}.`
            : `${rpm.name} (${rpm.dist}, ${rpm.arch}) ${release.tag_name} is released by both ${other} and ${source.repo}.`);
        }
        seen.set(key, source.repo);
        const url = new URL(asset.browser_download_url);
        files.push({
          repo: source.repo,
          tag: release.tag_name,
          prerelease: release.prerelease,
          ...rpm,
          url: url.href,
          path: decodeURIComponent(url.pathname.replace(/^\//, '')),
          size: asset.size,
        });
      }
    }
  }

  const origins = [...new Set(files.map((f) => new URL(f.url).origin))];
  if (origins.length > 1) {
    throw new Error(`The assets come from more than one host (${origins.join(', ')}); one location prefix cannot cover them.`);
  }
  const prefix = `${origins[0] ?? 'https://github.com'}/`;

  /** The newest `keep` tags of one package and dist, among `candidates`. */
  const newest = (candidates: PlannedFile[]): Set<string> => {
    const tags = [...new Set(candidates.map((f) => f.tag))].sort((a, b) => compareTags(b, a));
    return new Set(tags.slice(0, manifest.keep));
  };
  const groups = new Map<string, PlannedFile[]>();
  for (const f of files) {
    const k = `${f.name} ${f.dist}`;
    groups.set(k, [...(groups.get(k) ?? []), f]);
  }

  const channels = manifest.channels.map((channel) => {
    const kept: PlannedFile[] = [];
    for (const group of groups.values()) {
      const tags = newest(group.filter((f) => !f.prerelease));
      if (channel.includePrereleases) {
        // Everything a channel without pre-releases lists, plus the newest of all.
        newest(group).forEach((t) => tags.add(t));
      }
      kept.push(...group.filter((f) => tags.has(f.tag)));
    }
    const repos: Record<string, string[]> = {};
    for (const dist of manifest.dists) {
      for (const arch of manifest.arches.filter((a) => a !== 'noarch')) {
        repos[`${dist}/${arch}`] = kept
          .filter((f) => f.dist === dist && (f.arch === arch || f.arch === 'noarch'))
          .map((f) => f.path)
          .sort();
      }
    }
    return { ...channel, repos };
  });

  return { prefix, files, channels, keep: manifest.keep };
}

/** The channel rules; returns what is broken (nothing when they hold). */
export function checkPlan(plan: Plan): string[] {
  const problems: string[] = [];
  const byPath = new Map(plan.files.map((f) => [f.path, f]));
  const full = plan.channels.filter((c) => !c.includePrereleases);
  for (const channel of plan.channels) {
    for (const [repo, paths] of Object.entries(channel.repos)) {
      const listed = paths.map((p) => byPath.get(p)!);
      if (!channel.includePrereleases) {
        for (const f of listed.filter((l) => l.prerelease)) {
          problems.push(`${channel.name} ${repo} lists the pre-release ${f.repo} ${f.tag} (${f.name}).`);
        }
      } else {
        for (const other of full) {
          for (const p of other.repos[repo] ?? []) {
            if (!paths.includes(p)) {
              problems.push(`${channel.name} ${repo} does not list ${p}, which ${other.name} lists.`);
            }
          }
        }
      }
      const [dist, arch] = repo.split('/');
      const names = new Set(plan.files.filter((f) => f.dist === dist && (f.arch === arch || f.arch === 'noarch')).map((f) => f.name));
      for (const name of names) {
        const available = new Set(plan.files
          .filter((f) => f.name === name && f.dist === dist && (channel.includePrereleases || !f.prerelease))
          .map((f) => f.tag)).size;
        const kept = new Set(listed.filter((f) => f.name === name).map((f) => f.tag)).size;
        if (kept < Math.min(plan.keep, available)) {
          problems.push(`${channel.name} ${repo} keeps ${kept} versions of ${name}, fewer than min(${plan.keep}, ${available}).`);
        }
      }
    }
  }
  return problems;
}

/** The path of a channel's repository for one dist and arch, under the site root. */
export function repoPath(channel: SiteChannel, distArch: string): string {
  return channel.path ? `${channel.path}/${distArch}` : distArch;
}

/** The script that checks the RPMs and writes the metadata, run in a Rocky container. */
export function buildScript(manifest: SiteManifest, plan: Plan): string {
  const lines = [
    'set -euo pipefail',
    `dnf -q -y install createrepo_c-${manifest.createrepo} >/dev/null`,
    'rpm -q createrepo_c',
    `rpm --import /work/${manifest.keyName}`,
    'fail=0',
    ': > /out/headers.txt',
    'while IFS= read -r p; do',
    '  [ -n "$p" ] || continue',
    '  if ! out=$(rpm -K "/out/cache/$p" 2>&1) || [[ "$out" != *"digests signatures OK"* ]]; then',
    '    echo "::error::$p is not signed by the committed key: $out"; fail=1',
    '  fi',
    '  printf \'%s %s\\n\' "$p" "$(rpm -qp --qf \'%{NAME} %{ARCH} %{NAME}-%{VERSION}-%{RELEASE}.%{ARCH}\' "/out/cache/$p")" >> /out/headers.txt',
    'done < /out/lists/all.txt',
    '[ "$fail" = 0 ] || exit 1',
    'mkdir -p /tmp/empty',
  ];
  for (const channel of plan.channels) {
    for (const [distArch, paths] of Object.entries(channel.repos)) {
      const id = listId(channel, distArch);
      const out = `/out/site/${repoPath(channel, distArch)}`;
      lines.push(`mkdir -p ${out}`);
      // An empty --pkglist would index the whole tree, so an empty repository is made from an empty directory.
      lines.push(paths.length === 0
        ? `createrepo_c -q --no-database -o ${out} /tmp/empty`
        : `createrepo_c -q --no-database --location-prefix '${plan.prefix}' --pkglist /out/lists/${id}.txt -o ${out} /out/cache`);
    }
  }
  lines.push('chown -R "$HOST_UID:$HOST_GID" /out');
  return lines.join('\n');
}

/** The script that signs every `repomd.xml`, run in a Rocky container. */
export function signScript(ephemeral: boolean): string {
  return [
    'set -euo pipefail',
    'export GNUPGHOME=$(mktemp -d)',
    ...(ephemeral
      ? [
        // A throwaway key: proves the signed metadata works without the real key.
        "gpg --batch --quiet --passphrase '' --quick-gen-key 'Ephemeral site test key' rsa3072 sign 1d",
        'gpg --armor --export > /out/ephemeral.asc',
        'pass=()',
      ]
      : [
        'rm -f /out/ephemeral.asc',
        '[ -n "${RPM_GPG_PRIVATE_KEY:-}" ] || { echo "RPM_GPG_PRIVATE_KEY is not set."; exit 1; }',
        'printf \'%s\\n\' "$RPM_GPG_PRIVATE_KEY" | gpg --batch --quiet --import',
        'pf=$(mktemp)',
        'trap \'rm -f "$pf"\' EXIT',
        'printf \'%s\' "${RPM_GPG_PASSPHRASE:-}" > "$pf"',
        'pass=(--pinentry-mode loopback --passphrase-file "$pf")',
      ]),
    'n=0',
    'while IFS= read -r f; do',
    '  gpg --batch --yes "${pass[@]}" --detach-sign --armor -o "$f.asc" "$f"',
    '  n=$((n + 1))',
    "done < <(find /out/site -path '*/repodata/repomd.xml')",
    'echo "Signed $n repomd.xml"',
    'chown -R "$HOST_UID:$HOST_GID" /out',
  ].join('\n');
}

/** The script that installs from the site in a clean container of one dist. */
export function verifyScript(manifest: SiteManifest, plan: Plan, dist: string, arch: string, ephemeral: boolean): string {
  const keys = [`file:///work/${manifest.keyName}`, ...(ephemeral ? ['file:///out/ephemeral.asc'] : [])].join(' ');
  const lines = ['set -euo pipefail'];
  for (const channel of plan.channels) {
    const id = `site-${channel.name}`;
    lines.push(
      `cat > /etc/yum.repos.d/${id}.repo <<'EOF'`,
      `[${id}]`,
      `name=${channel.name}`,
      `baseurl=file:///out/site/${repoPath(channel, `${dist}/${arch}`)}`,
      'enabled=0',
      'gpgcheck=1',
      'repo_gpgcheck=1',
      `gpgkey=${keys}`,
      'EOF',
    );
  }
  for (const channel of plan.channels) {
    const id = `site-${channel.name}`;
    const list = `/out/lists/${listId(channel, `${dist}/${arch}`)}`;
    lines.push(
      `echo "== ${channel.name} ${dist}/${arch}"`,
      `dnf -q -y --disablerepo='*' --enablerepo=${id} makecache`,
      `got=$(dnf -q --disablerepo='*' --enablerepo=${id} repoquery --qf '%{name}-%{version}-%{release}.%{arch}' | sort)`,
      `want=$(sort ${list}.nevra)`,
      'if [ "$got" != "$want" ]; then',
      `  echo "::error::${channel.name} ${dist}/${arch} lists something other than the plan."`,
      '  diff <(echo "$want") <(echo "$got") || true',
      '  exit 1',
      'fi',
      'echo "$(grep -c . <<< "$got" || true) packages listed, as planned"',
      `if [ -s ${list}.newest ]; then`,
      `  dnf -q -y --enablerepo=${id} install --downloadonly --destdir /tmp/${id} $(cat ${list}.newest)`,
      `  echo "Downloaded the newest of each: $(tr '\\n' ' ' < ${list}.newest)"`,
      'fi',
    );
  }
  return lines.join('\n');
}

function listId(channel: SiteChannel, distArch: string): string {
  return `${channel.name}-${distArch.replace('/', '-')}`;
}

function readManifest(root: string): SiteManifest {
  const path = join(root, SITE_MANIFEST_PATH);
  if (!existsSync(path)) {
    throw new Error(`${SITE_MANIFEST_PATH} is missing: run "npx projen" first.`);
  }
  return JSON.parse(readFileSync(path, 'utf8')) as SiteManifest;
}

function readPlan(out: string): Plan {
  const path = join(out, 'plan.json');
  if (!existsSync(path)) {
    throw new Error('There is no plan: run "npx projen site:plan" first.');
  }
  return JSON.parse(readFileSync(path, 'utf8')) as Plan;
}

/** Reads every Release of a repo through the GitHub API. */
async function listReleases(repo: string, token: string | undefined, fetchFn: typeof fetch): Promise<GitHubRelease[]> {
  const all: GitHubRelease[] = [];
  for (let page = 1; ; page++) {
    const r = await fetchFn(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`, {
      headers: {
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!r.ok) {
      throw new Error(`Reading the Releases of ${repo} failed: HTTP ${r.status} ${await r.text()}`);
    }
    const batch = (await r.json()) as GitHubRelease[];
    all.push(...batch);
    if (batch.length < 100) {
      return all;
    }
  }
}

/**
 * Checks the committed public key: it must exist and be ASCII-armored.
 * Exported for the project, which checks it at synth when the file exists.
 */
export function checkPublicKey(text: string, keyName: string): void {
  if (!/^-----BEGIN PGP PUBLIC KEY BLOCK-----/m.test(text) || !/^-----END PGP PUBLIC KEY BLOCK-----/m.test(text)) {
    throw new Error(`${keyName} is not an ASCII-armored public key (gpg --armor --export).`);
  }
}

function emptyDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const entry of readdirSync(dir)) {
    rmSync(join(dir, entry), { recursive: true, force: true });
  }
}

/** Entry point; see the file comment. */
export async function main(argv: string[], env: NodeJS.ProcessEnv, root = process.cwd(), fetchFn: typeof fetch = fetch): Promise<void> {
  const [command, ...rest] = argv;
  const manifest = readManifest(root);
  const out = join(root, SITE_OUTPUT_DIR);
  mkdirSync(out, { recursive: true });

  switch (command) {
    case 'plan': {
      const i = rest.indexOf('--releases');
      let releases: Record<string, GitHubRelease[]>;
      const self = env.GITHUB_REPOSITORY?.trim() || undefined;
      if (i !== -1) {
        releases = JSON.parse(readFileSync(join(root, rest[i + 1]), 'utf8')) as Record<string, GitHubRelease[]>;
      } else {
        releases = {};
        const repos = [...manifest.sources.map((s) => s.repo), ...(manifest.localPackages.length > 0 && self ? [self] : [])];
        for (const repo of repos) {
          releases[repo] = await listReleases(repo, env.GH_TOKEN?.trim() || undefined, fetchFn);
          console.log(`${repo}: ${releases[repo].length} releases`);
        }
      }
      const plan = planSite(manifest, releases, self);
      writeFileSync(join(out, 'plan.json'), JSON.stringify(plan, null, 2));
      for (const channel of plan.channels) {
        for (const [distArch, paths] of Object.entries(channel.repos)) {
          console.log(`${channel.name} ${distArch}: ${paths.length} RPMs`);
        }
      }
      const problems = checkPlan(plan);
      if (problems.length > 0) {
        throw new Error(`The plan breaks the channel rules:\n${problems.join('\n')}`);
      }
      break;
    }
    case 'fetch': {
      const plan = readPlan(out);
      const listed = new Set(plan.channels.flatMap((c) => Object.values(c.repos).flat()));
      for (const f of plan.files.filter((p) => listed.has(p.path))) {
        const target = join(out, 'cache', f.path);
        if (existsSync(target) && statSync(target).size === f.size) {
          continue;
        }
        mkdirSync(dirname(target), { recursive: true });
        const r = await fetchFn(f.url, { redirect: 'follow' });
        if (!r.ok) {
          throw new Error(`Downloading ${f.url} failed: HTTP ${r.status}`);
        }
        const bytes = Buffer.from(await r.arrayBuffer());
        if (bytes.length !== f.size) {
          throw new Error(`${f.url} is ${bytes.length} bytes, not the ${f.size} its Release lists.`);
        }
        writeFileSync(target, bytes);
        console.log(`Downloaded ${f.path}`);
      }
      break;
    }
    case 'build': {
      const plan = readPlan(out);
      const keyPath = join(root, manifest.keyName);
      if (!existsSync(keyPath)) {
        throw new Error(`${manifest.keyName} is missing: commit the public key that signs the RPMs (gpg --armor --export).`);
      }
      checkPublicKey(readFileSync(keyPath, 'utf8'), manifest.keyName);
      const listed = [...new Set(plan.channels.flatMap((c) => Object.values(c.repos).flat()))].sort();
      for (const p of listed) {
        if (!existsSync(join(out, 'cache', p))) {
          throw new Error(`${p} is not downloaded: run "npx projen site:fetch" first.`);
        }
      }
      emptyDir(join(out, 'lists'));
      emptyDir(join(out, 'site'));
      writeFileSync(join(out, 'lists', 'all.txt'), listed.map((p) => `${p}\n`).join(''));
      for (const channel of plan.channels) {
        for (const [distArch, paths] of Object.entries(channel.repos)) {
          writeFileSync(join(out, 'lists', `${listId(channel, distArch)}.txt`), paths.map((p) => `${p}\n`).join(''));
        }
      }
      console.log(`Checking ${listed.length} RPMs and writing the metadata`);
      runInContainer(containerRuntime(env), root, { image: manifest.images.el9, script: buildScript(manifest, plan), out });

      // The header, not the (possibly renamed) asset, says what a file is.
      const byPath = new Map(plan.files.map((f) => [f.path, f]));
      const headers = new Map<string, string>();
      for (const line of readFileSync(join(out, 'headers.txt'), 'utf8').split('\n').filter(Boolean)) {
        const [path, name, arch, nevra] = line.split(' ');
        const f = byPath.get(path)!;
        if (f.name !== name || f.arch !== arch) {
          throw new Error(`${path} is ${name}.${arch} inside, not ${f.name}.${f.arch} as its file name says.`);
        }
        headers.set(path, nevra);
      }
      // What verify expects: each repository's packages, and the newest of each name.
      for (const channel of plan.channels) {
        for (const [distArch, paths] of Object.entries(channel.repos)) {
          const id = listId(channel, distArch);
          writeFileSync(join(out, 'lists', `${id}.nevra`), paths.map((p) => `${headers.get(p)}\n`).join(''));
          const newest = new Map<string, PlannedFile>();
          for (const f of paths.map((p) => byPath.get(p)!)) {
            const best = newest.get(f.name);
            if (!best || compareTags(f.tag, best.tag) > 0) {
              newest.set(f.name, f);
            }
          }
          writeFileSync(join(out, 'lists', `${id}.newest`), [...newest.values()].map((f) => `${headers.get(f.path)}\n`).join(''));
        }
      }
      for (const file of [manifest.keyName, ...manifest.siteFiles]) {
        if (!existsSync(join(root, file))) {
          throw new Error(`${file} (a site file) is missing.`);
        }
        mkdirSync(dirname(join(out, 'site', file)), { recursive: true });
        copyFileSync(join(root, file), join(out, 'site', file));
      }
      break;
    }
    case 'sign': {
      readPlan(out);
      runInContainer(containerRuntime(env), root, {
        image: manifest.images.el9,
        script: signScript(rest.includes('--ephemeral')),
        out,
        passEnv: ['RPM_GPG_PRIVATE_KEY', 'RPM_GPG_PASSPHRASE'],
      });
      break;
    }
    case 'verify': {
      const plan = readPlan(out);
      const problems = checkPlan(plan);
      if (problems.length > 0) {
        throw new Error(`The plan breaks the channel rules:\n${problems.join('\n')}`);
      }
      if (!existsSync(join(out, 'lists', 'all.txt'))) {
        throw new Error('The site is not built: run "npx projen site:build" first.');
      }
      const ephemeral = existsSync(join(out, 'ephemeral.asc'));
      const runtime = containerRuntime(env);
      for (const dist of manifest.dists) {
        for (const arch of manifest.arches.filter((a) => a !== 'noarch')) {
          runInContainer(runtime, root, {
            image: manifest.images[dist],
            platform: arch === 'aarch64' ? 'linux/arm64' : 'linux/amd64',
            script: verifyScript(manifest, plan, dist, arch, ephemeral),
            out,
            writableOut: false,
          });
        }
      }
      console.log(`The site holds the channel rules${ephemeral ? ' (signed with a throwaway key)' : ''}.`);
      break;
    }
    default:
      throw new Error('Usage: dnf-site.js plan|fetch|build|sign|verify');
  }
}

/** The pinned tools the manifest records. */
export const SITE_TOOLS = { images: ROCKY_IMAGES, createrepo: CREATEREPO_C_VERSION };

if (require.main === module) {
  main(process.argv.slice(2), process.env).catch((e: Error) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
