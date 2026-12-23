// 一次性目录迁移工具（官方维护，不随 DevKit 发出）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../migrate-feature-phase-paths.mjs', import.meta.url));

test('migrate-feature-phase-paths dry-run 列出 prd→spec 与 design→plan', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-phase-'));
  try {
    const feat = path.join(root, 'doc', 'features', 'demo');
    fs.mkdirSync(path.join(feat, 'prd'), { recursive: true });
    fs.mkdirSync(path.join(feat, 'design'), { recursive: true });
    fs.writeFileSync(path.join(feat, 'prd', 'PRD.md'), '# prd\n');
    fs.writeFileSync(path.join(feat, 'design', 'design.md'), '# design\n');
    const out = execFileSync(process.execPath, [SCRIPT, '--project-root', root], { encoding: 'utf8' }).replace(/\\/g, '/');
    for (const text of ['prd/PRD.md', 'spec/spec.md', 'design/design.md', 'plan/plan.md', 'Dry-run: 2 move(s)']) assert.ok(out.includes(text), out);
    assert.ok(fs.existsSync(path.join(feat, 'prd', 'PRD.md')), 'dry-run must not move');
    assert.ok(!fs.existsSync(path.join(feat, 'spec', 'spec.md')), 'dry-run must not create');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
