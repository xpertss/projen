import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findPoms, main, projectVersion } from '../../src/packaging/maven-set-version';

// F049: the release build's version step (the mvn run itself is covered by
// the scratch-repo verification).

describe('projectVersion', () => {
  test('reads the project version, not the parent version', () => {
    const pom = '<project><parent><groupId>g</groupId><version>9.9.9</version></parent><artifactId>a</artifactId><version>1.2.3</version></project>';
    expect(projectVersion(pom)).toBe('1.2.3');
    expect(projectVersion('<project><version> 0.1.0 </version></project>')).toBe('0.1.0');
    expect(projectVersion('<project/>')).toBeUndefined();
  });
});

describe('findPoms', () => {
  test('finds the root and module poms, skipping node_modules, target and dot directories', () => {
    const root = mkdtempSync(join(tmpdir(), 'poms-'));
    try {
      for (const dir of ['core', 'apps/server', 'node_modules/x', 'target/y', '.git/z']) {
        mkdirSync(join(root, dir), { recursive: true });
        writeFileSync(join(root, dir, 'pom.xml'), '<project/>');
      }
      writeFileSync(join(root, 'pom.xml'), '<project/>');
      expect(findPoms(root).map((p) => p.slice(root.length + 1).replace(/\\/g, '/')).sort()).toEqual([
        'apps/server/pom.xml', 'core/pom.xml', 'pom.xml',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('main', () => {
  test('needs the plugin and a release VERSION, and makes the poms writable first', () => {
    const root = mkdtempSync(join(tmpdir(), 'setver-'));
    try {
      writeFileSync(join(root, 'pom.xml'), '<project><version>0.1.0</version></project>');
      chmodSync(join(root, 'pom.xml'), 0o444);
      expect(() => main([], { VERSION: '1.0.0' }, root)).toThrow(/Usage/);
      expect(() => main(['g:a:1'], {}, root)).toThrow(/Usage/);
      expect(() => main(['g:a:1'], { VERSION: '1.0.0; rm -rf /' }, root)).toThrow(/not a version/);
      // mvn then fails on this pom, but the poms were made writable first.
      expect(() => main(['g:a:1'], { VERSION: '1.0.0' }, root)).toThrow();
      if (process.platform !== 'win32') {
        // The owner's write bit.
        // eslint-disable-next-line no-bitwise
        expect(statSync(join(root, 'pom.xml')).mode & 0o200).toBe(0o200);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
