import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { findJavaScript } from '../../src/web/no-js';

test('finds JavaScript anywhere but in the skipped, installed and dot directories', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'no-js-'));
  try {
    for (const file of [
      'src/main.ts', 'src/App.vue', 'data.json',
      'src/old.js', 'vendor/widgets/a.cjs', 'src/dist/b.mjs', 'c.jsx',
      'dist/assets/index.js', 'node_modules/x/index.js', 'vendor/node_modules/y.js', '.cache/z.js',
    ]) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), '');
    }
    expect(findJavaScript(root, ['dist'])).toEqual(['c.jsx', 'src/dist/b.mjs', 'src/old.js', 'vendor/widgets/a.cjs']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
