import { runUnitCases } from '../utils/unit-cases';
// ============================================================================
// claude-envelope.unit.test.ts — P0-1（plan 7c4f2e9b / visual-capability-truth 3.10）
// stream-json 信封归一：终态 result 白名单 / init model / 判卷双路径 fail-closed
// fixture：harness/tests/fixtures/cc-spec-deadlock/canary-*.ndjson（事故派生样卷）
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';
import { collectClaudeImageReadPaths, extractClaudeFinalResultText, parseClaudeInitModel, parseEnvelopeLine } from '../../scripts/utils/claude-envelope';


export interface UnitCaseResult {
  name: string;
  ok: boolean;
  error?: string;
}

const FIX = path.resolve(__dirname, '..', 'fixtures', 'cc-spec-deadlock');
const read = (f: string) => fs.readFileSync(path.join(FIX, f), 'utf-8');

const cases: Array<{ name: string; run: () => void }> = [
  {
    name: 'extractClaudeFinalResultText: stderr 插行破坏的信封行被跳过',
    run: () => {
      const raw = read('canary-stderr-interleaved.txt');
      const t = extractClaudeFinalResultText(raw);
      if (t !== null) throw new Error('被拼接破坏的 result 行不应解析成功');
    },
  },
  {
    name: 'parseClaudeInitModel: 事故 MiniMax init 行解析',
    run: () => {
      const m = parseClaudeInitModel(read('minimax-init-event.jsonl'));
      if (m !== 'MiniMax-M2.7') throw new Error(`model=${m}`);
    },
  },
  {
    name: 'parseClaudeInitModel: 无 init/空流 → null 不 throw',
    run: () => {
      if (parseClaudeInitModel('') !== null) throw new Error('空流应 null');
      if (parseClaudeInitModel('not json\n{"type":"assistant"}') !== null) throw new Error('无 init 应 null');
    },
  },
  {
    name: 'collectClaudeImageReadPaths: 共享实现与既有语义一致（tool_use Read 图片）',
    run: () => {
      const line = JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'refs/a.PNG' } }, { type: 'tool_use', name: 'Read', input: { file_path: 'notes.md' } }] },
      });
      const r = collectClaudeImageReadPaths(line);
      if (r.length !== 1 || r[0] !== 'refs/a.PNG') throw new Error(JSON.stringify(r));
    },
  },
  {
    name: 'parseEnvelopeLine: 非 JSON/数组/坏行 → null 不 throw',
    run: () => {
      if (parseEnvelopeLine('npm WARN x') !== null) throw new Error('非 JSON 应 null');
      if (parseEnvelopeLine('[1,2]') !== null) throw new Error('数组应 null');
      if (parseEnvelopeLine('{"a":') !== null) throw new Error('坏 JSON 应 null');
    },
  },
];

export function runAll(): UnitCaseResult[] {
  return runUnitCases(cases);
}

if (require.main === module) {
  const r = runAll();
  for (const x of r) {
    console.log(x.ok ? `PASS ${x.name}` : `FAIL ${x.name}: ${x.error}`);
  }
  process.exit(r.every(x => x.ok) ? 0 : 1);
}
