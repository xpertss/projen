import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';

/**
 * Sets a Maven project's version for a deployable's release (F049), without
 * committing it: `node maven-set-version.js <versions-plugin-coordinates>`,
 * run from the repo root with `VERSION` in the environment.
 *
 * projen leaves the generated poms read-only, and `versions:set` then skips
 * them while still reporting success. So every `pom.xml` is made writable
 * first, and the root pom is checked afterwards.
 */

/** Every `pom.xml` under `dir`, skipping `node_modules`, `target` and dot directories. */
export function findPoms(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      return entry === 'node_modules' || entry === 'target' || entry.startsWith('.') ? [] : findPoms(path);
    }
    return entry === 'pom.xml' ? [path] : [];
  });
}

/** The project's own `<version>` in a pom: the first one outside `<parent>`. */
export function projectVersion(pom: string): string | undefined {
  const withoutParent = pom.replace(/<parent>[\s\S]*?<\/parent>/, '');
  return /<version>([^<]+)<\/version>/.exec(withoutParent)?.[1].trim();
}

function mavenExecutable(): string {
  const names = process.platform === 'win32' ? ['mvn.cmd', 'mvn.exe'] : ['mvn'];
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    for (const name of names) {
      const candidate = dir && resolve(join(dir, name));
      if (candidate && existsSync(candidate)) {
        return candidate;
      }
    }
  }
  throw new Error('No mvn executable found in PATH');
}

export function main(argv: string[], env: NodeJS.ProcessEnv, root = process.cwd()): void {
  const plugin = argv[0];
  const version = env.VERSION?.trim();
  if (!plugin || !version) {
    throw new Error('Usage: VERSION=<version> maven-set-version.js <groupId:artifactId:version of versions-maven-plugin>');
  }
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)) {
    throw new Error(`VERSION "${version}" is not a version like 1.2.3.`);
  }
  for (const pom of findPoms(root)) {
    // Add the owner's write bit; keep the rest of the mode.
    // eslint-disable-next-line no-bitwise
    chmodSync(pom, statSync(pom).mode | 0o200);
  }
  const mvn = mavenExecutable();
  const args = ['-B', `${plugin}:set`, `-DnewVersion=${version}`, '-DgenerateBackupPoms=false', '-DprocessAllModules=true'];
  // A Windows .cmd cannot be spawned without a shell, so go through cmd.
  const command = mvn.endsWith('.cmd') ? [env.ComSpec ?? 'cmd.exe', '/c', mvn, ...args] : [mvn, ...args];
  execFileSync(command[0], command.slice(1), { stdio: 'inherit', cwd: root });

  const actual = projectVersion(readFileSync(join(root, 'pom.xml'), 'utf8'));
  if (actual !== version) {
    throw new Error(`pom.xml has version ${actual} after versions:set, not ${version}.`);
  }
  console.log(`pom.xml is at version ${version} (not committed)`);
}

if (require.main === module) {
  try {
    main(process.argv.slice(2), process.env);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
