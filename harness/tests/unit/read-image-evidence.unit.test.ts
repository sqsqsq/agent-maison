import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readImageDimensions } from '../../scripts/utils/read-image-evidence';
import { runUnitCases } from '../utils/unit-cases';

const cases = [{
  name: 'reads dimensions from a captured PNG and distinguishes an unreadable original',
  run: () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'read-image-evidence-'));
    const file = path.join(root, 'screenshot.png');
    try {
      assert.equal(readImageDimensions(file), null);
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7d8AAAAASUVORK5CYII=', 'base64');
      fs.writeFileSync(file, png);
      assert.deepEqual(readImageDimensions(file), { w: 1, h: 1, bytes: png.length, format: 'png' });
      fs.writeFileSync(file, 'text');
      assert.deepEqual(readImageDimensions(file), { w: null, h: null, bytes: 4, format: null });
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  },
}];

export function runAll() { return runUnitCases(cases); }
