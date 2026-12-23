import { RpmBuildArch, RpmConfig, SystemdUnitScope } from '../../src';
import { RpmSpecInput, renderRpmSpec } from '../../src/packaging/rpm-spec';

// F049: the generated RPM spec (D2).

const BASE: RpmSpecInput = {
  name: 'acme-server',
  summary: 'Acme server as a systemd service',
  description: 'The Acme server.',
  license: 'MIT',
  buildArch: RpmBuildArch.NOARCH,
  requires: [],
  conflicts: [],
  provides: [],
  files: [],
  systemdUnits: [],
  directories: [],
  quadlets: [],
  scriptlets: {},
};

const spec = (extra: Partial<RpmSpecInput> = {}) => renderRpmSpec({ ...BASE, ...extra }).join('\n');

/** The body of one `%section`, up to the next section, without the blank line before it. */
function section(text: string, name: string): string {
  const lines = text.split('\n');
  const start = lines.indexOf(`%${name}`);
  if (start === -1) {
    return '';
  }
  const SECTIONS = /^%(description|prep|build|install|pre|post|preun|postun|files)$/;
  let end = start + 1;
  while (end < lines.length && !SECTIONS.test(lines[end])) {
    end++;
  }
  return lines.slice(start + 1, end).join('\n').replace(/\n+$/, '');
}

describe('header', () => {
  test('takes the version and release from the build, and the dist from the container', () => {
    const text = spec({ url: 'https://github.com/acme/server' });
    expect(text).toContain('Name:           acme-server');
    expect(text).toContain('Version:        %{pkg_version}');
    expect(text).toContain('Release:        %{pkg_release}%{?dist}');
    expect(text).toContain('License:        MIT');
    expect(text).toContain('URL:            https://github.com/acme/server');
    expect(text).toContain('BuildArch:      noarch');
    expect(text).not.toContain('Source');
  });

  test('lists requires, conflicts and provides, one per line', () => {
    const text = spec({ requires: ['java-21-openjdk-headless', 'acme-common'], conflicts: ['acme-server-form'], provides: ['acme-server-form'] });
    expect(text).toContain('Requires:       java-21-openjdk-headless\nRequires:       acme-common');
    expect(text).toContain('Conflicts:      acme-server-form');
    expect(text).toContain('Provides:       acme-server-form');
  });

  test('x86_64 for a native binary', () => {
    expect(spec({ buildArch: RpmBuildArch.X86_64 })).toContain('BuildArch:      x86_64');
  });

  test('packages a native binary as built: no stripping, no debuginfo', () => {
    const lines = ['%global debug_package %{nil}', '%global __strip /bin/true'];
    const native = spec({ buildArch: RpmBuildArch.X86_64 });
    const noarch = spec();
    for (const line of lines) {
      expect(native).toContain(line);
      expect(noarch).not.toContain(line);
    }
  });

  test('wraps the description at 79 characters, keeping paragraphs', () => {
    const text = spec({ description: `${'word '.repeat(40)}\n\nSecond paragraph.` });
    const body = section(text, 'description').split('\n');
    expect(Math.max(...body.map((l) => l.length))).toBeLessThanOrEqual(79);
    expect(body).toContain('');
    expect(body[body.length - 1]).toBe('Second paragraph.');
  });

  test('refuses a long summary, or one ending in a period', () => {
    expect(() => spec({ summary: 'x'.repeat(80) })).toThrow(/at most 79/);
    expect(() => spec({ summary: 'Acme.' })).toThrow(/period/);
  });

  test('needs no systemd macros without units or sysusers', () => {
    const text = spec();
    expect(text).not.toContain('systemd-rpm-macros');
    expect(text).not.toMatch(/^%(pre|post|preun|postun)$/m);
  });
});

describe('files', () => {
  test('installs from the repo root with a mode, and marks configuration', () => {
    const text = spec({
      files: [
        { source: 'target/acme-*.jar', dest: '/usr/share/acme/acme.jar' },
        { source: 'packaging/acme.conf', dest: '/etc/acme/acme.conf', mode: '640', config: RpmConfig.NOREPLACE },
        { source: 'packaging/defaults', dest: '/etc/acme/defaults', config: RpmConfig.CONFIG },
      ],
    });
    expect(section(text, 'install')).toContain('install -D -m 0644 %{srcroot}/target/acme-*.jar %{buildroot}/usr/share/acme/acme.jar');
    expect(section(text, 'install')).toContain('install -D -m 0640 %{srcroot}/packaging/acme.conf %{buildroot}/etc/acme/acme.conf');
    const files = section(text, 'files');
    expect(files.split('\n')).toContain('/usr/share/acme/acme.jar');
    expect(files).toContain('%config(noreplace) /etc/acme/acme.conf');
    expect(files).toContain('%config /etc/acme/defaults');
  });

  test('owns directories with an owner, a group and a mode', () => {
    const text = spec({ directories: [{ path: '/etc/acme' }, { path: '/var/lib/acme', owner: 'acme', mode: '0750' }, { path: '/var/log/acme', owner: 'acme', group: 'adm' }] });
    expect(section(text, 'install')).toContain('install -d -m 0750 %{buildroot}/var/lib/acme');
    const files = section(text, 'files');
    expect(files).toContain('%dir %attr(0755, root, root) /etc/acme');
    expect(files).toContain('%dir %attr(0750, acme, acme) /var/lib/acme');
    expect(files).toContain('%dir %attr(0755, acme, adm) /var/log/acme');
  });

  test('refuses unsafe or duplicate paths and bad modes', () => {
    expect(() => spec({ files: [{ source: '../secret', dest: '/x' }] })).toThrow(/inside the repo/);
    expect(() => spec({ files: [{ source: '/etc/passwd', dest: '/x' }] })).toThrow(/inside the repo/);
    expect(() => spec({ files: [{ source: 'a b', dest: '/x' }] })).toThrow(/inside the repo/);
    expect(() => spec({ files: [{ source: 'a', dest: 'relative' }] })).toThrow(/absolute path/);
    expect(() => spec({ files: [{ source: 'a', dest: '/x;rm' }] })).toThrow(/absolute path/);
    expect(() => spec({ files: [{ source: 'a', dest: '/x' }, { source: 'b', dest: '/x' }] })).toThrow(/installed twice/);
    expect(() => spec({ files: [{ source: 'a', dest: '/x', mode: 'rw' }] })).toThrow(/octal/);
    expect(() => spec({ directories: [{ path: '/x', owner: 'Bad User' }] })).toThrow(/user or group/);
  });
});

describe('systemd', () => {
  test('a system unit gets the systemd macros in post, preun and postun', () => {
    const text = spec({ systemdUnits: [{ file: 'packaging/acme.service' }, { file: 'packaging/acme.timer' }] });
    expect(text).toContain('BuildRequires:  systemd-rpm-macros');
    expect(text).toContain('%{?systemd_requires}');
    expect(section(text, 'install')).toContain('install -D -m 0644 %{srcroot}/packaging/acme.service %{buildroot}%{_unitdir}/acme.service');
    expect(section(text, 'post')).toBe('%systemd_post acme.service acme.timer');
    expect(section(text, 'preun')).toBe('%systemd_preun acme.service acme.timer');
    expect(section(text, 'postun')).toBe('%systemd_postun_with_restart acme.service acme.timer');
    expect(section(text, 'files')).toContain('%{_unitdir}/acme.service');
  });

  test('a user unit gets the _user_ macros, and lingering for its user', () => {
    const text = spec({ systemdUnits: [{ file: 'packaging/runner.service', scope: SystemdUnitScope.USER, user: 'acme' }] });
    expect(text).not.toContain('%{?systemd_requires}');
    expect(section(text, 'install')).toContain('%{buildroot}%{_userunitdir}/runner.service');
    expect(section(text, 'post')).toBe('%systemd_user_post runner.service\nloginctl enable-linger acme >/dev/null 2>&1 || :');
    expect(section(text, 'preun')).toBe('%systemd_user_preun runner.service');
    expect(section(text, 'postun')).toBe('%systemd_user_postun_with_restart runner.service');
    expect(section(text, 'files')).toContain('%{_userunitdir}/runner.service');
  });

  test('refuses a non-unit file, and a user on a system unit', () => {
    expect(() => spec({ systemdUnits: [{ file: 'packaging/acme.conf' }] })).toThrow(/not a systemd unit/);
    expect(() => spec({ systemdUnits: [{ file: 'a.service', user: 'acme' }] })).toThrow(/only a user unit/);
  });
});

describe('sysusers, quadlets and scriptlets', () => {
  test('sysusers is applied in %pre and installed as <name>.conf', () => {
    const text = spec({ sysusers: 'packaging/acme.sysusers' });
    expect(text).toContain('%{?sysusers_requires_compat}');
    expect(section(text, 'pre')).toBe('%sysusers_create_compat %{srcroot}/packaging/acme.sysusers');
    expect(section(text, 'install')).toContain('%{buildroot}%{_sysusersdir}/acme-server.conf');
    expect(section(text, 'files')).toContain('%{_sysusersdir}/acme-server.conf');
  });

  test('quadlets go to the distribution directory and reload systemd', () => {
    const text = spec({ quadlets: ['packaging/acme.container'] });
    expect(section(text, 'install')).toContain('%{buildroot}/usr/share/containers/systemd/acme.container');
    expect(section(text, 'files')).toContain('/usr/share/containers/systemd/acme.container');
    expect(section(text, 'post')).toBe('systemctl daemon-reload >/dev/null 2>&1 || :');
    expect(section(text, 'postun')).toBe('systemctl daemon-reload >/dev/null 2>&1 || :');
    expect(() => spec({ quadlets: ['packaging/acme.service'] })).toThrow(/not a Quadlet/);
  });

  test('scriptlet text runs after the generated part of its section', () => {
    const text = spec({
      systemdUnits: [{ file: 'acme.service' }],
      scriptlets: { pre: 'echo pre', post: 'echo one\necho two\n', preun: 'echo preun', postun: 'echo postun' },
    });
    expect(section(text, 'pre')).toBe('echo pre');
    expect(section(text, 'post')).toBe('%systemd_post acme.service\necho one\necho two');
    expect(section(text, 'preun')).toBe('%systemd_preun acme.service\necho preun');
    expect(section(text, 'postun')).toBe('%systemd_postun_with_restart acme.service\necho postun');
  });
});
