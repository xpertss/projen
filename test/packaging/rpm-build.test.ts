import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RpmManifest, buildScript, checksums, installTestScript, main, rpmVersion, signScript } from '../../src/packaging/rpm-build';

// F049: the script the rpm:* tasks run. The containers themselves are
// exercised by the scratch-repo verification, not here.

const MANIFEST: RpmManifest = {
  packages: [
    { name: 'acme-server', spec: 'packaging/rpm/acme-server.spec', dists: ['el9', 'el10'], installTest: true },
    { name: 'acme-tools', spec: 'packaging/rpm/acme-tools.spec', dists: ['el10'], installTest: false },
  ],
  images: { el9: 'rocky:9@sha256:a', el10: 'rocky:10@sha256:b' },
  rpmlint: '2.10.0',
  pip: '25.2',
};

describe('rpmVersion', () => {
  test('keeps a release version and turns a pre-release suffix into a tilde', () => {
    expect(rpmVersion('1.2.3')).toBe('1.2.3');
    expect(rpmVersion('1.2.3-rc.1')).toBe('1.2.3~rc.1');
  });

  test('refuses anything else', () => {
    for (const bad of ['1.2', 'v1.2.3', '1.2.3-SNAP SHOT', '1.2.3; rm -rf /']) {
      expect(() => rpmVersion(bad)).toThrow(/not a version/);
    }
  });
});

describe('buildScript', () => {
  test('builds only the packages of that dist, with the build macros, then lints them', () => {
    const el9 = buildScript(MANIFEST, 'el9', '1.2.3');
    expect(el9).toContain('/work/packaging/rpm/acme-server.spec');
    expect(el9).not.toContain('acme-tools.spec');
    expect(el9).toContain('--define "pkg_version 1.2.3"');
    expect(el9).toContain('--define "srcroot /work"');
    expect(el9).toContain('pip==25.2');
    expect(el9).toContain('rpmlint==2.10.0');
    expect(el9).toMatch(/rpmlint -c \/work\/packaging\/rpm\/rpmlint\.toml \/out\/\*\/\*\.rpm/);
    expect(el9.indexOf('rpmbuild')).toBeLessThan(el9.indexOf('bin/rpmlint -c'));
    expect(buildScript(MANIFEST, 'el10', '1.0.0-rc.2')).toContain('acme-tools.spec');
    expect(buildScript(MANIFEST, 'el10', '1.0.0-rc.2')).toContain('--define "pkg_version 1.0.0~rc.2"');
  });
});

describe('installTestScript and signScript', () => {
  test('the install test installs the named RPM and verifies it', () => {
    const script = installTestScript('acme-server');
    expect(script).toContain("= 'acme-server' ]");
    expect(script).toContain('dnf -y -q install "$rpm"');
    expect(script).toContain("rpm -V 'acme-server'");
  });

  test('signing reads the key and passphrase from the environment and checks every RPM', () => {
    const script = signScript();
    expect(script).toContain('"$RPM_GPG_PRIVATE_KEY" | gpg --batch --quiet --import');
    expect(script).toContain('--pinentry-mode loopback --passphrase-file /tmp/passphrase');
    expect(script).toContain('rpmsign --addsign');
    expect(script).toContain('*"signatures OK"*');
    expect(script).not.toMatch(/echo .*RPM_GPG_PASSPHRASE/);
  });
});

describe('checksums', () => {
  test('one sha256 line per RPM, by file name, ignoring other files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rpm-sums-'));
    try {
      mkdirSync(join(dir, 'el9', 'noarch'), { recursive: true });
      mkdirSync(join(dir, 'el10', 'noarch'), { recursive: true });
      writeFileSync(join(dir, 'el9', 'noarch', 'b-1-1.el9.noarch.rpm'), 'b');
      writeFileSync(join(dir, 'el10', 'noarch', 'a-1-1.el10.noarch.rpm'), 'a');
      writeFileSync(join(dir, 'el9', 'noarch', 'notes.txt'), 'x');
      expect(checksums(dir)).toBe(
        'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb  a-1-1.el10.noarch.rpm\n' +
        '3e23e8160039594a33894f6564e1b1348bbd7a0088d42c4acb73eeaed59c009d  b-1-1.el9.noarch.rpm\n',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('main', () => {
  test('needs the manifest, a known dist, a command, and a key to sign', () => {
    const root = mkdtempSync(join(tmpdir(), 'rpm-main-'));
    const env = { RPM_CONTAINER_RUNTIME: 'false' };
    try {
      expect(() => main(['build'], env, root)).toThrow(/packages\.json is missing/);
      mkdirSync(join(root, 'packaging', 'rpm'), { recursive: true });
      writeFileSync(join(root, 'packaging', 'rpm', 'packages.json'), JSON.stringify(MANIFEST));
      expect(() => main(['build', '--dist', 'el8'], env, root)).toThrow(/No package is built for "el8"/);
      expect(() => main(['nope'], env, root)).toThrow(/Usage/);
      expect(() => main(['sign'], env, root)).toThrow(/RPM_GPG_PRIVATE_KEY/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
