import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { synthSnapshot } from './util';
import { VARIANTS } from './variants';
import { WORKFLOW_NODE_VERSION } from '../src/common/ci-steps';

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

test.each(Object.keys(VARIANTS))('%s: every workflow that sets up Node uses it', (variant) => {
  const files: Record<string, any> = synthSnapshot(VARIANTS[variant]());
  const versions = Object.entries(files)
    .filter(([path]) => path.startsWith('.github/workflows/'))
    .flatMap(([, workflow]) => Object.values<any>(workflow.jobs))
    .flatMap((job) => job.steps ?? [])
    .filter((step) => step.uses?.startsWith('actions/setup-node'))
    .map((step) => String(step.with['node-version']));
  expect(versions.length).toBeGreaterThan(0);
  expect(new Set(versions)).toEqual(new Set([WORKFLOW_NODE_VERSION]));
});
