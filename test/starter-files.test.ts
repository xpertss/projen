import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Project, TextFile } from 'projen';
import { VARIANTS } from './variants';
import { StarterFile } from '../src/common/starter-file';

const STARTERS: [string, string][] = [
  ['cdk app', 'src/app.ts'],
  ['cdk app', 'src/handlers/example.ts'],
  ['cdk app', 'src/constructs/database.ts'],
  ['cdk infra', 'src/constructs/ecr-ecs.ts'],
  ['java service', 'src/main/resources/db/migration/V1__init.sql'],
];

let outdir: string;
const postSynth = process.env.PROJEN_DISABLE_POST;

beforeEach(() => {
  process.env.PROJEN_DISABLE_POST = 'true';
  outdir = mkdtempSync(join(tmpdir(), 'starter-files-'));
});

afterEach(() => {
  if (postSynth === undefined) {
    delete process.env.PROJEN_DISABLE_POST;
  } else {
    process.env.PROJEN_DISABLE_POST = postSynth;
  }
  rmSync(outdir, { recursive: true, force: true });
});

test.each(STARTERS)('%s: %s is written once and can be edited', (variant, path) => {
  const file = join(outdir, path);
  VARIANTS[variant](outdir).synth();
  expect(() => accessSync(file, constants.W_OK)).not.toThrow();
  writeFileSync(file, 'mine\n');
  VARIANTS[variant](outdir).synth();
  expect(readFileSync(file, 'utf-8')).toBe('mine\n');
});

test.each(STARTERS)('%s: an edited %s survives the update from a release that managed it', (variant, path) => {
  const file = join(outdir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, 'mine\n', { mode: 0o444 });
  mkdirSync(join(outdir, '.projen'));
  writeFileSync(join(outdir, '.projen', 'files.json'), JSON.stringify({ files: [path] }));
  VARIANTS[variant](outdir).synth();
  expect(readFileSync(file, 'utf-8')).toBe('mine\n');
  expect(() => accessSync(file, constants.W_OK)).not.toThrow();
});

test('a file that projen managed is handed over, not deleted', () => {
  const before = new Project({ name: 'acme', outdir });
  new TextFile(before, 'notes.txt', { lines: ['generated'] });
  before.synth();
  const after = new Project({ name: 'acme', outdir });
  new StarterFile(after, 'notes.txt', ['starter']);
  after.synth();
  expect(readFileSync(join(outdir, 'notes.txt'), 'utf-8')).toBe('generated');
});
