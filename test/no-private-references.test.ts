import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

// This repo is public; the planning documents behind it are not. Their ids
// (feature, decision and issue numbers) mean nothing to a reader here, so
// comments, docs and test titles say what is meant in words instead.
const PRIVATE_ID = /\b(?:F0\d\d|F#{3}|AD-\d{3}|ISSUE-\w+)(?!\w)/g;

const ROOT = join(__dirname, '..');
const DOCS = ['README.md', 'API.md', 'CLAUDE.md', 'release-publishing.md', '.projenrc.ts'];

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

function privateIds(text: string): string[] {
  return text.split('\n').flatMap((line, i) => [...line.matchAll(PRIVATE_ID)].map((m) => `${i + 1}: ${m[0]}`));
}

test('no source, test or doc names a private planning id', () => {
  const files = [
    ...filesUnder(join(ROOT, 'src')),
    ...filesUnder(join(ROOT, 'test')),
    ...DOCS.map((name) => join(ROOT, name)),
  ];
  const found = files.flatMap((file) =>
    privateIds(readFileSync(file, 'utf8')).map((hit) => `${relative(ROOT, file)}:${hit}`));
  expect(found).toEqual([]);
});

// The ids are assembled here so that this file passes its own check.
test.each([['F0', '99'], ['AD-', '001'], ['ISSUE-', '12']])('the check catches %s%s', (prefix, number) => {
  expect(privateIds(`first\n// pinned (${prefix}${number}).`)).toEqual([`2: ${prefix}${number}`]);
});

test('the check leaves ordinary text alone', () => {
  expect(privateIds('0xF012 #F0F0F0 LOAD-001 F5 sha F0123 issue-12')).toEqual([]);
});
