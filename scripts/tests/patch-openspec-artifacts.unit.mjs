// f4b2c8e6 t2 — patch-openspec-artifacts 全目标原子性与幂等（官方 OpenSpec 工具，不随 DevKit 发出）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TARGETS = [
  '.cursor/commands/opsx-propose.md', '.cursor/commands/opsx-apply.md',
  '.cursor/commands/opsx-archive.md', '.cursor/commands/opsx-explore.md',
  '.cursor/skills/openspec-propose/SKILL.md', '.cursor/skills/openspec-apply-change/SKILL.md',
  '.cursor/skills/openspec-archive-change/SKILL.md', '.cursor/skills/openspec-explore/SKILL.md',
  '.codex/skills/openspec-propose/SKILL.md', '.codex/skills/openspec-apply-change/SKILL.md',
  '.codex/skills/openspec-archive-change/SKILL.md', '.codex/skills/openspec-explore/SKILL.md',
];
const SCRIPT = fileURLToPath(new URL('../patch-openspec-artifacts.mjs', import.meta.url));

function anchor(rel) {
  const base = rel.includes('propose') ? 'openspec-propose' : rel.includes('apply') ? 'openspec-apply'
    : rel.includes('archive') ? 'openspec-archive' : 'openspec-explore';
  return rel.includes('/commands/') ? `name: /${base.replace('openspec-', 'opsx-')}`
    : `name: ${base}${base === 'openspec-apply' || base === 'openspec-archive' ? '-change' : ''}`;
}
function withRoot(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-openspec-patch-'));
  try {
    for (const rel of TARGETS) {
      const file = path.join(root, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `---\n${anchor(rel)}\n---\n\nRun openspec list now.\n`, 'utf8');
    }
    run(root);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
const execute = root => spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' });
const bytes = root => new Map(TARGETS
  .filter(rel => fs.statSync(path.join(root, rel), { throwIfNoEntry: false })?.isFile())
  .map(rel => [rel, fs.readFileSync(path.join(root, rel))]));
function assertSame(actual, expected, label) {
  for (const [rel, before] of expected) assert.ok(actual.get(rel)?.equals(before), `${label}: ${rel} 被部分改写`);
}

test('12 targets 首跑转换；二次执行逐文件字节一致', () => withRoot(root => {
  const first = execute(root);
  assert.equal(first.status, 0, `首跑失败：${first.stderr}`);
  for (const rel of TARGETS) assert.ok(fs.readFileSync(path.join(root, rel), 'utf8').includes('npm run openspec -- list'), `${rel} 未转换`);
  const afterFirst = bytes(root);
  const second = execute(root);
  assert.equal(second.status, 0, `二次运行失败：${second.stderr}`);
  assertSame(bytes(root), afterFirst, '二次运行应幂等');
}));

for (const scenario of ['corrupt', 'missing', 'unreadable', 'drift', 'unknown-command']) {
  test(`${scenario} target → 非零退出且其他 targets 零写入`, () => withRoot(root => {
    const victim = TARGETS[3];
    const file = path.join(root, victim);
    if (scenario === 'corrupt') fs.writeFileSync(file, `---\n${anchor(victim)}\n---\n\nnpm run npm run openspec -- -- list\n`);
    if (scenario === 'missing') fs.unlinkSync(file);
    if (scenario === 'unreadable') { fs.unlinkSync(file); fs.mkdirSync(file); }
    if (scenario === 'drift') fs.writeFileSync(file, `---\n${anchor(victim)}\n---\n\nunknown upstream command\n`);
    if (scenario === 'unknown-command') {
      fs.writeFileSync(file, `---\n${anchor(victim)}\nauthor: openspec\nversion: 1\n---\n\nRun openspec diff now.\n`);
    }
    const before = bytes(root);
    assert.notEqual(execute(root).status, 0, `${scenario} 应失败`);
    assertSame(bytes(root), before, `${scenario} 原子拒绝`);
  }));
}
