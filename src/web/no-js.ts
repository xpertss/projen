/* eslint-disable no-console */
import { readdirSync } from 'node:fs';
import { posix } from 'node:path';

/**
 * Fails when the repo holds a JavaScript file. Run as
 * `node no-js.js [<dir to skip>...]` from the repo root; `node_modules` and
 * dot directories are always skipped.
 */

const JAVASCRIPT = /\.(js|mjs|cjs|jsx)$/;

/** The JavaScript files under `root`, relative to it, sorted. */
export function findJavaScript(root: string, skip: string[]): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(posix.join(root, dir), { withFileTypes: true })) {
      const path = posix.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && !entry.name.startsWith('.') && !skip.includes(path)) {
          walk(path);
        }
      } else if (JAVASCRIPT.test(entry.name)) {
        found.push(path);
      }
    }
  };
  walk('.');
  return found.sort();
}

if (require.main === module) {
  const found = findJavaScript('.', process.argv.slice(2));
  if (found.length > 0) {
    console.error(`This project is TypeScript only. Convert or remove:\n${found.map((f) => `  ${f}`).join('\n')}`);
    process.exit(1);
  }
}
