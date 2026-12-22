import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GitHubRelease,
  SiteManifest,
  buildScript,
  checkPlan,
  checkPublicKey,
  compareTags,
  main,
  parseRpmAsset,
  planSite,
  signScript,
  verifyScript,
} from '../../src/packaging/dnf-site';

// The site script: selection and the channel rules are pure and tested here;
// the container steps run in the scratch-repo verification.

const MANIFEST: SiteManifest = {
  sources: [{ repo: 'acme/tool' }, { repo: 'acme/agent', packages: ['acme-agent'] }],
  localPackages: [],
  channels: [
    { name: 'stable', path: '', includePrereleases: false },
    { name: 'testing', path: 'testing', includePrereleases: true },
  ],
  dists: ['el9', 'el10'],
  arches: ['x86_64', 'noarch'],
  keep: 2,
  keyName: 'RPM-GPG-KEY-acme',
  siteFiles: ['install.sh'],
  images: { el9: 'rocky:9@sha256:x', el10: 'rocky:10@sha256:y' },
  createrepo: '0.20.1',
};

const asset = (repo: string, tag: string, name: string) => ({
  name,
  browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${name}`,
  size: 100,
});
const release = (repo: string, tag: string, files: string[], extra: Partial<GitHubRelease> = {}): GitHubRelease => ({
  tag_name: tag, name: tag, draft: false, prerelease: false, assets: files.map((f) => asset(repo, tag, f)), ...extra,
});
const tool = (v: string, file = v) => [`acme-tool-${file}-1.el9.noarch.rpm`, `acme-tool-${file}-1.el10.noarch.rpm`, 'SHA256SUMS'];
const RELEASES: Record<string, GitHubRelease[]> = {
  'acme/tool': [
    release('acme/tool', 'v0.9.0', tool('0.9.0')),
    release('acme/tool', 'v1.0.0', tool('1.0.0')),
    release('acme/tool', 'v1.1.0', tool('1.1.0')),
    release('acme/tool', 'v1.1.1', tool('1.1.1'), { name: '[REJECTED] 1.1.1' }),
    // GitHub renames the ~ of an RPM pre-release version.
    release('acme/tool', 'v1.2.0-rc.1', tool('1.2.0.rc.1'), { prerelease: true }),
    release('acme/tool', 'v1.3.0', tool('1.3.0'), { draft: true }),
  ],
  'acme/agent': [
    release('acme/agent', 'v0.1.0', ['acme-agent-0.1.0-1.el9.x86_64.rpm', 'acme-agent-0.1.0-1.el9.src.rpm', 'acme-extra-0.1.0-1.el9.noarch.rpm']),
  ],
};

const tags = (paths: string[]) => paths.map((p) => p.split('/')[4] + ' ' + p.split('/').pop());

describe('tags and asset names', () => {
  test('orders tags by semver, a pre-release below its release', () => {
    const sorted = ['v1.10.0', 'v1.2.0', 'v1.2.0-rc.2', 'v1.2.0-rc.10', 'v1.2.0-beta', 'v0.9.9'].sort(compareTags);
    expect(sorted).toEqual(['v0.9.9', 'v1.2.0-beta', 'v1.2.0-rc.2', 'v1.2.0-rc.10', 'v1.2.0', 'v1.10.0']);
    expect(() => compareTags('v1.0.0', 'nightly')).toThrow(/not a vX.Y.Z/);
  });

  test('reads the name, dist and arch from an asset; source RPMs and other files are not packages', () => {
    expect(parseRpmAsset('acme-tool-cli-1.2.0-1.el9.noarch.rpm')).toEqual({ name: 'acme-tool-cli', dist: 'el9', arch: 'noarch' });
    expect(parseRpmAsset('acme-1.0-2.el10_1.x86_64.rpm')).toEqual({ name: 'acme', dist: 'el10', arch: 'x86_64' });
    expect(parseRpmAsset('acme-1.0-1.el9.src.rpm')).toBeUndefined();
    expect(parseRpmAsset('acme-1.0-1.fc41.noarch.rpm')).toBeUndefined();
    expect(parseRpmAsset('SHA256SUMS')).toBeUndefined();
  });
});

describe('planSite', () => {
  const plan = planSite(MANIFEST, RELEASES);
  const channel = (name: string) => plan.channels.find((c) => c.name === name)!;

  test('stable keeps the newest full releases; rejected, draft and older ones are left out', () => {
    expect(tags(channel('stable').repos['el9/x86_64'])).toEqual([
      'v0.1.0 acme-agent-0.1.0-1.el9.x86_64.rpm',
      'v1.0.0 acme-tool-1.0.0-1.el9.noarch.rpm',
      'v1.1.0 acme-tool-1.1.0-1.el9.noarch.rpm',
    ]);
    expect(tags(channel('stable').repos['el10/x86_64'])).toEqual(['v1.0.0 acme-tool-1.0.0-1.el10.noarch.rpm', 'v1.1.0 acme-tool-1.1.0-1.el10.noarch.rpm']);
  });

  test('testing adds the newest pre-releases to everything stable lists', () => {
    expect(tags(channel('testing').repos['el9/x86_64'])).toEqual([
      'v0.1.0 acme-agent-0.1.0-1.el9.x86_64.rpm',
      'v1.0.0 acme-tool-1.0.0-1.el9.noarch.rpm',
      'v1.1.0 acme-tool-1.1.0-1.el9.noarch.rpm',
      'v1.2.0-rc.1 acme-tool-1.2.0.rc.1-1.el9.noarch.rpm',
    ]);
  });

  test('a rejected release is listed nowhere, even when it is a full release', () => {
    expect(JSON.stringify(plan.channels)).not.toContain('1.1.1');
    expect(plan.files.some((f) => f.tag === 'v1.1.1')).toBe(false);
  });

  test('packages filters a source by RPM name; the prefix is the URLs\' origin', () => {
    expect(plan.files.some((f) => f.name === 'acme-extra')).toBe(false);
    expect(plan.prefix).toBe('https://github.com/');
    expect(plan.files[0].path).toBe('acme/tool/releases/download/v0.9.0/acme-tool-0.9.0-1.el9.noarch.rpm');
  });

  test('the plan holds the channel rules', () => {
    expect(checkPlan(plan)).toEqual([]);
  });

  test('this repo\'s own releases are a source when it has local packages', () => {
    const local = { ...MANIFEST, sources: [], localPackages: ['acme'] };
    const own = { 'acme/packages': [release('acme/packages', 'v0.1.0', ['acme-0.1.0-1.el9.noarch.rpm', 'other-1-1.el9.noarch.rpm'])] };
    expect(planSite(local, own, 'acme/packages').files.map((f) => f.name)).toEqual(['acme']);
    expect(() => planSite(local, own)).toThrow(/GITHUB_REPOSITORY/);
  });

  test('refuses the same package release from two repos, two assets of one, assets on two hosts, and a non-semver tag', () => {
    const twice = { 'acme/tool': [release('acme/tool', 'v1.0.0', tool('1.0.0'))], 'acme/agent': [release('acme/agent', 'v1.0.0', tool('1.0.0'))] };
    expect(() => planSite({ ...MANIFEST, sources: [{ repo: 'acme/tool' }, { repo: 'acme/agent' }] }, twice)).toThrow(/released by both/);
    const dup = { 'acme/tool': [release('acme/tool', 'v1.0.0', [...tool('1.0.0'), ...tool('1.0.0')])] };
    expect(() => planSite(MANIFEST, dup)).toThrow(/two el9 noarch assets/);
    const hosts = { 'acme/tool': [{ ...release('acme/tool', 'v1.0.0', tool('1.0.0')), assets: [asset('acme/tool', 'v1.0.0', 'acme-tool-1.0.0-1.el9.noarch.rpm'), { name: 'acme-tool-1.0.0-1.el10.noarch.rpm', browser_download_url: 'https://example.com/x.rpm', size: 1 }] }] };
    expect(() => planSite(MANIFEST, hosts)).toThrow(/more than one host/);
    expect(() => planSite(MANIFEST, { 'acme/tool': [release('acme/tool', 'nightly', tool('1.0.0'))] })).toThrow(/"nightly" is not a vX.Y.Z/);
  });

  test('keep cuts each package and dist to its newest releases', () => {
    const plan5 = planSite({ ...MANIFEST, keep: 5 }, RELEASES);
    expect(plan5.channels[0].repos['el10/x86_64']).toHaveLength(3);
  });
});

describe('checkPlan', () => {
  const plan = planSite(MANIFEST, RELEASES);
  const edit = (name: string, distArch: string, fn: (paths: string[]) => string[]) => ({
    ...plan,
    channels: plan.channels.map((c) => (c.name === name ? { ...c, repos: { ...c.repos, [distArch]: fn(c.repos[distArch]) } } : c)),
  });

  test('a pre-release in stable is refused', () => {
    const rc = plan.channels[1].repos['el9/x86_64'].find((p) => p.includes('rc.1'))!;
    expect(checkPlan(edit('stable', 'el9/x86_64', (p) => [...p, rc]))).toEqual([expect.stringMatching(/^stable el9\/x86_64 lists the pre-release acme\/tool v1.2.0-rc.1/)]);
  });

  test('testing must list everything stable lists', () => {
    const problems = checkPlan(edit('testing', 'el9/x86_64', (p) => p.filter((x) => !x.includes('1.0.0-1'))));
    expect(problems).toContainEqual(expect.stringMatching(/^testing el9\/x86_64 does not list .*acme-tool-1.0.0-1.el9.noarch.rpm, which stable lists/));
  });

  test('a channel must keep min(keep, available) versions', () => {
    const problems = checkPlan(edit('stable', 'el10/x86_64', (p) => p.slice(0, 1)));
    expect(problems).toEqual([expect.stringMatching(/^stable el10\/x86_64 keeps 1 versions of acme-tool, fewer than min\(2, 3\)/)]);
  });
});

describe('container scripts', () => {
  const plan = planSite(MANIFEST, RELEASES);

  test('build checks every signature against the committed key, then runs createrepo_c once per repository', () => {
    const script = buildScript(MANIFEST, plan);
    expect(script).toContain('dnf -q -y install createrepo_c-0.20.1');
    expect(script).toContain('rpm --import /work/RPM-GPG-KEY-acme');
    expect(script).toContain('*"digests signatures OK"*');
    expect(script).toContain("createrepo_c -q --no-database --location-prefix 'https://github.com/' --pkglist /out/lists/stable-el9-x86_64.txt -o /out/site/el9/x86_64 /out/cache");
    expect(script).toContain('-o /out/site/testing/el10/x86_64 /out/cache');
  });

  test('an empty repository comes from an empty directory, never from an empty --pkglist', () => {
    const empty = planSite(MANIFEST, {});
    expect(buildScript(MANIFEST, empty)).toContain('createrepo_c -q --no-database -o /out/site/el9/x86_64 /tmp/empty');
    expect(buildScript(MANIFEST, empty)).not.toContain('--pkglist');
  });

  test('sign uses the release key from the environment, or a throwaway key', () => {
    expect(signScript(false)).toContain('printf \'%s\\n\' "$RPM_GPG_PRIVATE_KEY" | gpg --batch --quiet --import');
    expect(signScript(false)).toContain('--pinentry-mode loopback --passphrase-file');
    expect(signScript(false)).toContain('rm -f /out/ephemeral.asc');
    expect(signScript(true)).toContain('--quick-gen-key');
    expect(signScript(true)).not.toContain('RPM_GPG_PRIVATE_KEY');
    expect(signScript(true)).toContain('--detach-sign --armor -o "$f.asc" "$f"');
  });

  test('verify turns on gpgcheck and repo_gpgcheck, compares the listing with the plan, and installs the newest of each', () => {
    const script = verifyScript(MANIFEST, plan, 'el9', 'x86_64', false);
    expect(script).toContain('baseurl=file:///out/site/el9/x86_64');
    expect(script).toContain('baseurl=file:///out/site/testing/el9/x86_64');
    expect(script).toContain('gpgcheck=1\nrepo_gpgcheck=1\ngpgkey=file:///work/RPM-GPG-KEY-acme\n');
    expect(script).toContain('want=$(sort /out/lists/stable-el9-x86_64.nevra)');
    expect(script).toContain('install --downloadonly');
    expect(verifyScript(MANIFEST, plan, 'el9', 'x86_64', true)).toContain('gpgkey=file:///work/RPM-GPG-KEY-acme file:///out/ephemeral.asc');
  });

  test('the public key must be ASCII-armored', () => {
    expect(() => checkPublicKey('binary', 'KEY')).toThrow(/not an ASCII-armored public key/);
    expect(() => checkPublicKey('-----BEGIN PGP PUBLIC KEY BLOCK-----\nx\n-----END PGP PUBLIC KEY BLOCK-----\n', 'KEY')).not.toThrow();
  });
});

describe('main', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'dnf-site-'));
    mkdirSync(join(root, '.projen'));
    writeFileSync(join(root, '.projen', 'dnf-site.json'), JSON.stringify(MANIFEST));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const response = (body: unknown, status = 200) => new Response(typeof body === 'string' || body instanceof Uint8Array ? (body as BodyInit) : JSON.stringify(body), { status });

  test('plan reads every page of Releases with the token, and fetch downloads only what a channel lists', async () => {
    const calls: Array<{ url: string; auth?: string }> = [];
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
      if (url.startsWith('https://api.github.com/repos/acme/tool/releases')) {
        const page = Number(new URL(url).searchParams.get('page'));
        const all = RELEASES['acme/tool'];
        return response(page === 1 ? [...all, ...Array(100 - all.length).fill(release('acme/tool', 'v0.0.1', []))] : page === 2 ? [] : []);
      }
      if (url.startsWith('https://api.github.com/repos/acme/agent/releases')) {
        return response(RELEASES['acme/agent']);
      }
      return response(new Uint8Array(100));
    }) as typeof fetch;
    await main(['plan'], { GH_TOKEN: 'tok' }, root, fake);
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.github.com/repos/acme/tool/releases?per_page=100&page=1',
      'https://api.github.com/repos/acme/tool/releases?per_page=100&page=2',
      'https://api.github.com/repos/acme/agent/releases?per_page=100&page=1',
    ]);
    expect(calls.every((c) => c.auth === 'Bearer tok')).toBe(true);
    calls.length = 0;
    await main(['fetch'], {}, root, fake);
    expect(calls.map((c) => c.url.split('/download/')[1]).sort()).toEqual([
      'v0.1.0/acme-agent-0.1.0-1.el9.x86_64.rpm',
      'v1.0.0/acme-tool-1.0.0-1.el10.noarch.rpm',
      'v1.0.0/acme-tool-1.0.0-1.el9.noarch.rpm',
      'v1.1.0/acme-tool-1.1.0-1.el10.noarch.rpm',
      'v1.1.0/acme-tool-1.1.0-1.el9.noarch.rpm',
      'v1.2.0-rc.1/acme-tool-1.2.0.rc.1-1.el10.noarch.rpm',
      'v1.2.0-rc.1/acme-tool-1.2.0.rc.1-1.el9.noarch.rpm',
    ]);
    expect(existsSync(join(root, 'dist/dnf-site/cache/acme/tool/releases/download/v1.1.0/acme-tool-1.1.0-1.el9.noarch.rpm'))).toBe(true);
    calls.length = 0;
    await main(['fetch'], {}, root, fake);
    expect(calls).toEqual([]);
  });

  test('fetch refuses a download whose size is not the one its Release lists', async () => {
    writeFileSync(join(root, 'releases.json'), JSON.stringify(RELEASES));
    await main(['plan', '--releases', 'releases.json'], {}, root);
    const short = (async () => response(new Uint8Array(3))) as unknown as typeof fetch;
    await expect(main(['fetch'], {}, root, short)).rejects.toThrow(/is 3 bytes, not the 100/);
  });

  test('plan fails on a source it cannot read, and build on a missing or unarmored key', async () => {
    const denied = (async () => response('Not Found', 404)) as unknown as typeof fetch;
    await expect(main(['plan'], {}, root, denied)).rejects.toThrow(/Reading the Releases of acme\/tool failed: HTTP 404/);
    writeFileSync(join(root, 'releases.json'), JSON.stringify(RELEASES));
    await main(['plan', '--releases', 'releases.json'], {}, root);
    await expect(main(['build'], {}, root)).rejects.toThrow(/RPM-GPG-KEY-acme is missing: commit the public key/);
    writeFileSync(join(root, 'RPM-GPG-KEY-acme'), 'not a key');
    await expect(main(['build'], {}, root)).rejects.toThrow(/not an ASCII-armored public key/);
    expect(JSON.parse(readFileSync(join(root, 'dist/dnf-site/plan.json'), 'utf8')).prefix).toBe('https://github.com/');
  });
});
