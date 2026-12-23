import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..');
const HOME = join('src', 'common', 'ci-steps.ts');
// `minNodeVersion` is not matched: the floor for developers is a separate number.
const LITERAL = /(?:node-version|workflowNodeVersion|\bWORKFLOW_NODE_VERSION)['"]?\s*[:=]\s*['"]?\d/;

test('the workflow Node version is written in one place', () => {
  const sources = readdirSync(join(ROOT, 'src'), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .map((name) => join(ROOT, 'src', name));
  const literals = [...sources, join(ROOT, '.projenrc.ts')]
    .filter((file) => LITERAL.test(readFileSync(file, 'utf8')))
    .map((file) => relative(ROOT, file));
  expect(literals).toEqual([HOME]);
});
