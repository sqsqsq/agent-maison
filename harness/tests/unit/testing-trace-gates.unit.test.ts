import { runUnitCasesAsync } from '../utils/unit-cases';
/**
 * testing-trace-gates — unit tests for Hylyre outcome gate & report reconciliation.
 */

import * as assert from 'assert';
import {
  evaluateHylyreRunOutcome,
  parseReportExecutionRows,
  reconcileReportWithDeviceTestTiming,
  reconcileReportWithHylyreTrace,
  evaluateUiEntryCoverage,
  parseReportExecutionResults,
  parseReportConclusionVerdict,
  buildEntryUiPriorityMap,
} from '../../scripts/utils/testing-trace-gates';

import { extractTables, getSectionContent } from '../../scripts/utils/markdown-parser';
import type { HylyreTrace } from '../../../profiles/hmos-app/harness/providers/device-test-run';
import { computeHapSha256Full } from '../../../profiles/hmos-app/harness/build-fingerprint';

import { parseCaseDurationsFromLogAndTrace } from '../../../profiles/hmos-app/harness/device-test-timings';
import type { UseCasesSpec } from '../../scripts/utils/types';

import type { UnitCaseResult } from '../run-unit';

const CASES: Array<{ name: string; run: () => void | Promise<void> }> = [];

function test(name: string, run: () => void | Promise<void>): void {
  CASES.push({ name, run });
}






// plan a6c4e9f2 T4 返修：以下两条原本用 legacy（0.2-p4）+ 中文 case status 做判据，
// 其中"全部中文『通过』→ verdict=pass"直接把必须废止的 legacy 回落钉成了正例。
// v1 里中文 status 是**派生投影**，可以与 steps 完全脱节；拿它当独立事实源正是
// plan T5 第 20 条点名要消灭的那条路径。现在 legacy 一律 fail，且不产出任何计数。
test('evaluateHylyreRunOutcome: legacy trace 一律 fail，且不得凭中文 status 产出计数', () => {
  const trace: HylyreTrace = {
    schema_version: '0.2-p4',
    feature: 'f',
    phase: 'testing',
    outcome: 'partial',
    cases: [
      { id: 'TC-001', status: '通过' },
      { id: 'TC-004', status: '失败' },
    ],
  };
  const r = evaluateHylyreRunOutcome(trace);
  assert.strictEqual(r.verdict, 'fail');
  assert.ok(
    r.reasonLines.some(l => l.includes('hylyre.step-outcome/1')),
    `拒绝理由必须点明结果协议，实际：${JSON.stringify(r.reasonLines)}`,
  );
  // 关键：不得从中文 status 反推出"1 通过 1 失败"这类计数——那等于承认它是事实源。
  assert.strictEqual(r.passedCount, 0);
  assert.strictEqual(r.failedCount, 0);
});

test('evaluateHylyreRunOutcome: legacy 全部中文「通过」也不得返回 pass', () => {
  const trace: HylyreTrace = {
    schema_version: '0.2-p4',
    feature: 'f',
    phase: 'testing',
    outcome: 'success',
    cases: [{ id: 'TC-001', status: '通过' }],
  };
  const r = evaluateHylyreRunOutcome(trace);
  assert.strictEqual(r.verdict, 'fail', 'legacy trace 不得闭合 run outcome');
  assert.strictEqual(r.passedCount, 0);
});

test('reconcileReportWithHylyreTrace: fake success report vs partial trace', () => {
  const fs = require('fs') as typeof import('fs');
  const os = require('os') as typeof import('os');
  const path = require('path') as typeof import('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-recon-'));
  const hylyreDir = path.join(dir, '20260101-120000', 'hylyre');
  fs.mkdirSync(hylyreDir, { recursive: true });
  const tracePath = path.join(hylyreDir, 'trace.json');
  fs.writeFileSync(
    tracePath,
    JSON.stringify({
      schema_version: '0.2-p4',
      feature: 'f',
      phase: 'testing',
      outcome: 'partial',
      cases: [
        { id: 'TC-001', status: '失败' },
        { id: 'TC-004', status: '失败' },
      ],
    }),
  );

  const report = [
    '## 测试执行结果',
    '',
    '| 用例编号 | 执行状态 |',
    '| --- | --- |',
    '| TC-001 | 通过 |',
    '| TC-004 | 通过 |',
    '',
    '## 结论',
    '',
    '本次测试达标。',
  ].join('\n');

  const recon = reconcileReportWithHylyreTrace(report, tracePath);
  assert.strictEqual(recon.ok, false);
  assert.ok(recon.mismatches.some(m => m.includes('TC-001')));
  assert.ok(tracePath.replace(/\\/g, '/').includes('/hylyre/trace.json'));

  fs.rmSync(dir, { recursive: true, force: true });
});

test('parseReportExecutionResults: extracts TC statuses', () => {
  const report = [
    '## 测试执行结果',
    '',
    '| 用例编号 | 执行状态 |',
    '| --- | --- |',
    '| TC-001 | 通过 |',
  ].join('\n');
  const m = parseReportExecutionResults(report);
  assert.strictEqual(m.get('TC-001'), '通过');
});

test('parseReportExecutionRows: report duration uses integer Nms and reads comma grouping', () => {
  const comma = [
    '## 测试执行结果', '',
    '| 用例编号 | 执行状态 | 耗时 |', '| --- | --- | --- |',
    '| TC-001 | 通过 | 1,234ms |',
  ].join('\n');
  assert.strictEqual(parseReportExecutionRows(comma)[0]?.durationMs, 1234);

  const seconds = comma.replace('1,234ms', '1.2s');
  assert.strictEqual(parseReportExecutionRows(seconds)[0]?.durationMs, null);
  const timing = {
    schema_version: '1.0' as const,
    feature: 'demo',
    generated_at: '2026-08-30T01:00:04.000Z',
    pipeline: {
      build_ms: 0, build_reused: true, install_ms: 0, install_reused: true,
      hylyre_run_ms: 1, page_save_ms: 0, total_harness_ms: null, hap_built_at: null,
    },
    cases: [{ id: 'TC-001', duration_ms: 1234, step_count: 1 }],
  };
  const recon = reconcileReportWithDeviceTestTiming(seconds, { timing });
  assert.ok(!recon.ok && recon.mismatches.some(m => m.includes('TC-001')));
});

// plan 5e1c7a93 D3：legacy `0.3-p0` 的 cost 分配分支里，日志没有对应 cost 行的 case =
// **没量到**（duration_ms=null），报告格写 `—`；这与 v1 分支 `steps=[]` 求和得 0 的
// **正确的 0** 是两回事（v1 分支一行不改，见下一个用例）。
test('trace pass+skip: legacy 无 cost 行的 skip case 记 null（不是 0ms），报告 — 占位对账通过', () => {
  const timingCases = parseCaseDurationsFromLogAndTrace(
    'uidriver.touch cost: 1.234s\n',
    {
      tool_calls: [{ case: 'TC-001' }],
      cases: [{ id: 'TC-001', status: '通过' }, { id: 'TC-002', status: '跳过' }],
    },
  );
  assert.deepStrictEqual(timingCases, [
    { id: 'TC-001', duration_ms: 1234, step_count: 1 },
    { id: 'TC-002', duration_ms: null, step_count: 0 },
  ]);
  const timing: import('../../../profiles/hmos-app/harness/device-test-timings').DeviceTestTimingDocument = {
    schema_version: '1.0', feature: 'demo', generated_at: '2026-08-30T01:00:04.000Z',
    pipeline: {
      build_ms: 0, build_reused: true, install_ms: 0, install_reused: true,
      hylyre_run_ms: 1234, page_save_ms: 0, total_harness_ms: null, hap_built_at: null,
    },
    cases: timingCases,
  };
  const report = [
    '## 一、测试概览', '', '### 真机流水线耗时', '',
    '| 阶段 | 耗时 | 说明 |', '| --- | --- | --- |',
    '| 打包 (hvigor) | 0ms | reused=true |',
    '| 装机 (hdc) | 0ms | reused=true |',
    '| Hylyre 自动化 | 1234ms | |',
    '| 快照写入 (page save) | 0ms | |',
    '| **合计（脚本统计）** | **—** | |', '',
    '| 元数据 | 值 |', '| --- | --- |', '| HAP 落盘时间 (hapBuiltAt) | — |', '',
    '## 二、测试执行结果', '',
    '| 用例编号 | 执行状态 | 耗时 |', '| --- | --- | --- |',
    '| TC-001 | 通过 | 1234ms |', '| TC-002 | 跳过 | — |',
  ].join('\n');
  const recon = reconcileReportWithDeviceTestTiming(report, { timing });
  assert.deepStrictEqual(recon, { ok: true, mismatches: [] });
});

// plan b3d7e5a1 E（当前 change tasks 6.7c）：writer 恒写 total_harness_ms=null，模板已明示
// "合计填 —，不得自行加总"。钉住：把各阶段加总填成 Nms 必须被判"应为无数据占位"。
test('pipeline 合计：timing total_harness_ms=null 时报告合计加总成 Nms 被拒，— 占位通过', () => {
  const timing: import('../../../profiles/hmos-app/harness/device-test-timings').DeviceTestTimingDocument = {
    schema_version: '1.0', feature: 'demo', generated_at: '2026-08-30T01:00:04.000Z',
    pipeline: {
      build_ms: 100, build_reused: false, install_ms: 50, install_reused: false,
      hylyre_run_ms: 1234, page_save_ms: 0, total_harness_ms: null, hap_built_at: null,
    },
    cases: [{ id: 'TC-001', duration_ms: 1234, step_count: 1 }],
  };
  const report = (total: string): string => [
    '## 一、测试概览', '', '### 真机流水线耗时', '',
    '| 阶段 | 耗时 | 说明 |', '| --- | --- | --- |',
    '| 打包 (hvigor) | 100ms | reused=false |',
    '| 装机 (hdc) | 50ms | reused=false |',
    '| Hylyre 自动化 | 1234ms | |',
    '| 快照写入 (page save) | 0ms | |',
    `| **合计（脚本统计）** | **${total}** | harness 各阶段之和 |`, '',
    '| 元数据 | 值 |', '| --- | --- |', '| HAP 落盘时间 (hapBuiltAt) | — |', '',
    '## 二、测试执行结果', '',
    '| 用例编号 | 执行状态 | 耗时 |', '| --- | --- | --- |',
    '| TC-001 | 通过 | 1234ms |',
  ].join('\n');
  const summed = reconcileReportWithDeviceTestTiming(report('1384ms'), { timing });
  assert.ok(!summed.ok, '加总的合计不得通过');
  assert.ok(summed.mismatches.some(m => m.includes('合计') && m.includes('应为无数据占位')), summed.mismatches.join('；'));
  const placeholder = reconcileReportWithDeviceTestTiming(report('—'), { timing });
  assert.deepStrictEqual(placeholder, { ok: true, mismatches: [] });
});

test('generic test-report template: every execution row has the six header columns', () => {
  const fs = require('fs') as typeof import('fs');
  const path = require('path') as typeof import('path');
  const templatePath = path.resolve(
    __dirname,
    '../../../profiles/generic/skills/device-testing/templates/test-report-template.md',
  );
  const section = getSectionContent(fs.readFileSync(templatePath, 'utf8'), '测试执行结果');
  assert.ok(section, 'generic template must contain execution section');
  const table = extractTables(section!)[0];
  assert.ok(table, 'generic template must contain execution table');
  for (const [index, row] of table!.rows.entries()) {
    assert.strictEqual(row.length, table!.headers.length, `template row ${index + 1}: ${row.join('|')}`);
  }
});

test('parseReportConclusionVerdict: 声明=达标 + 下一步建议含"若结论为不达标" → 达标（旧整段 includes 会误取不达标）', () => {
  const report = [
    '## 五、结论',
    '',
    '**测试结论**: 达标',
    '',
    '**下一步建议**（按上方测试结论执行）:',
    '- 若结论为"不达标"：修复所有 BLOCKER 和 P0 失败用例后重新测试',
    '- 若结论为"有条件达标"：修复 MAJOR 缺陷后回归测试',
    '- 若结论为"达标"：功能模块验收完成，可发布',
  ].join('\n');
  assert.strictEqual(parseReportConclusionVerdict(report), '达标');
});

test('parseReportConclusionVerdict: 声明=不达标 → 不达标', () => {
  const report = ['## 结论', '', '**测试结论**: 不达标', '存在 P0 失败用例。'].join('\n');
  assert.strictEqual(parseReportConclusionVerdict(report), '不达标');
});

test('reconcileReportWithHylyreTrace: 报告声明达标 vs trace.outcome=partial → 命中 trace.outcome 矛盾', () => {
  const fs = require('fs') as typeof import('fs');
  const os = require('os') as typeof import('os');
  const path = require('path') as typeof import('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-recon-verdict-'));
  const hylyreDir = path.join(dir, '20260101-120000', 'hylyre');
  fs.mkdirSync(hylyreDir, { recursive: true });
  const tracePath = path.join(hylyreDir, 'trace.json');
  fs.writeFileSync(
    tracePath,
    JSON.stringify({
      schema_version: '0.2-p4',
      feature: 'f',
      phase: 'testing',
      outcome: 'partial',
      cases: [{ id: 'TC-001', status: '通过' }],
    }),
  );
  const report = [
    '## 测试执行结果',
    '| 用例编号 | 执行状态 |',
    '| --- | --- |',
    '| TC-001 | 通过 |',
    '## 五、结论',
    '**测试结论**: 达标',
    '**下一步建议**:',
    '- 若结论为"不达标"：重测',
  ].join('\n');
  const recon = reconcileReportWithHylyreTrace(report, tracePath);
  assert.strictEqual(recon.ok, false);
  assert.ok(recon.mismatches.some(m => m.includes('trace.outcome')), '应命中 达标 vs trace.outcome 矛盾');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('evaluateUiEntryCoverage: AC-8 from acceptance.yaml → P0 blocker', () => {
  const acMap = new Map([['AC-8', 'P0']]);
  const spec: UseCasesSpec = {
    schema_version: '2.0',
    feature: 'f',
    use_cases: [
      {
        id: 'uc1',
        coordinator: 'Flow',
        ui_bindings: [
          {
            ui: 'BankCardAddPage',
            role: 'entry',
            user_actions: [{ trigger: 'tap bank', calls: ['flow.selectBank'] }],
          },
          {
            ui: 'AllBanksPage',
            role: 'entry',
            user_actions: [{ trigger: 'tap bank', calls: ['flow.selectBank'] }],
          },
        ],
        state_model: { phases: ['start'] },
        branches: [{ id: 'b1', scenario: 'select bank', linked_acceptance: ['AC-8'] }],
      },
    ],
  };
  const derived = [
    '---',
    'derived_cases:',
    '  - tc_id: TC-010',
    '    entry_ui: BankCardAddPage',
    '    calls: flow.selectBank',
    '---',
    '',
    '## 测试用例清单',
    '| 用例编号 | entry_ui | calls |',
    '| TC-010 | BankCardAddPage | flow.selectBank |',
  ].join('\n');
  const entryPriorities = buildEntryUiPriorityMap(spec, acMap);
  assert.strictEqual(entryPriorities.get('BankCardAddPage'), 'P0');
  const cov = evaluateUiEntryCoverage(spec, derived, entryPriorities);
  assert.ok(cov.blockers.some(b => b.includes('AllBanksPage')));
  assert.strictEqual(cov.majors.length, 0);
});

test('evaluateUiEntryCoverage 区分组件本地同名处理与真实共享入口，派生覆盖精确匹配入口及调用', () => {
  const fs = require('fs') as typeof import('fs');
  const os = require('os') as typeof import('os');
  const path = require('path') as typeof import('path');
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-entry-owner-'));
  try {
    const files = ['AlbumPage.ets', 'MediaSheet.ets'];
    for (const [file, method] of [[files[0], 'prepareAlbum'], [files[1], 'playSelected']]) {
      const owner = path.basename(file, '.ets');
      fs.writeFileSync(path.join(projectRoot, file), `struct ${owner} { private handleNext(): void { this.${method}(); } build() { this.handleNext(); } }`);
    }
    const spec: UseCasesSpec = { schema_version: '2.0', feature: 'media', use_cases: [{ id: 'uc-media', coordinator: 'Player',
      ui_bindings: ['AlbumPage', 'MediaSheet'].map(ui => ({ ui, role: 'entry', user_actions: [{ trigger: 'Next', calls: ['handleNext'] }] })),
      state_model: { phases: ['start'] }, branches: [{ id: 'play', scenario: 'play', linked_acceptance: ['AC-1'] }],
    }] };
    const priorities = buildEntryUiPriorityMap(spec, new Map([['AC-1', 'P0']]));
    assert.ok(evaluateUiEntryCoverage(spec, '', priorities, { projectRoot, files }).ok);
    assert.ok(!evaluateUiEntryCoverage(spec, '', priorities, { projectRoot, files: files.slice(0, 1) }).ok);
    for (const binding of spec.use_cases[0].ui_bindings) binding.user_actions[0].calls = ['flow.playSelected'];
    const frontmatter = (second: string) => `---\nderived_cases:\n  - {tc_id: TC-01, entry_ui: AlbumPage, calls: flow.playSelected}\n  - {tc_id: TC-02, entry_ui: MediaSheet, calls: ${second}}\n---\n`;
    assert.ok(evaluateUiEntryCoverage(spec, frontmatter('flow.playSelected'), priorities, { projectRoot, files }).ok);
    assert.match(evaluateUiEntryCoverage(spec, frontmatter('flow.playSelectedOrSkip'), priorities, { projectRoot, files }).blockers[0], /MediaSheet/);
  } finally {
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test('reconcileReportWithHylyreTrace: skip vs fail mismatch', () => {
  const fs = require('fs') as typeof import('fs');
  const os = require('os') as typeof import('os');
  const path = require('path') as typeof import('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-recon-skip-'));
  const hylyreDir = path.join(dir, '20260101-120000', 'hylyre');
  fs.mkdirSync(hylyreDir, { recursive: true });
  const tracePath = path.join(hylyreDir, 'trace.json');
  fs.writeFileSync(
    tracePath,
    JSON.stringify({
      schema_version: '0.2-p4',
      feature: 'f',
      phase: 'testing',
      outcome: 'partial',
      cases: [{ id: 'TC-002', status: '失败' }],
    }),
  );
  const report = [
    '## 测试执行结果',
    '',
    '| 用例编号 | 执行状态 |',
    '| --- | --- |',
    '| TC-002 | 跳过 |',
  ].join('\n');
  const recon = reconcileReportWithHylyreTrace(report, tracePath);
  assert.strictEqual(recon.ok, false);
  assert.ok(recon.mismatches.some(m => m.includes('TC-002') && m.includes('跳过') && m.includes('失败')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('reconcileReportWithHylyreTrace: both skip → ok', () => {
  const fs = require('fs') as typeof import('fs');
  const os = require('os') as typeof import('os');
  const path = require('path') as typeof import('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-recon-ok-'));
  const hylyreDir = path.join(dir, '20260101-120000', 'hylyre');
  fs.mkdirSync(hylyreDir, { recursive: true });
  const tracePath = path.join(hylyreDir, 'trace.json');
  fs.writeFileSync(
    tracePath,
    JSON.stringify({
      schema_version: '0.2-p4',
      feature: 'f',
      phase: 'testing',
      outcome: 'success',
      cases: [{ id: 'TC-003', status: '跳过' }],
    }),
  );
  const report = [
    '## 测试执行结果',
    '',
    '| 用例编号 | 执行状态 |',
    '| --- | --- |',
    '| TC-003 | 跳过 |',
  ].join('\n');
  assert.strictEqual(reconcileReportWithHylyreTrace(report, tracePath).ok, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// plan 5e1c7a93 D3 验收：V7⑤（UNKNOWN + WARN）/ V7b（原始协议缺口仍 hard）/ V9（性能类 AC）
// ---------------------------------------------------------------------------

function isDeviceToolSpawn(file: unknown, args: unknown, options?: unknown): boolean {
  const { win32 } = require('path') as typeof import('path');
  const command = String(file);
  const spawnOptions = (options ?? args) as import('child_process').SpawnSyncOptions | undefined;
  // Windows 的 Hvigor wrapper 把命令行放在第一个参数里。
  const shellCommand = spawnOptions?.shell ? /^(?:"([^"]+)"|(\S+))/.exec(command) : null;
  const executable = win32.basename(shellCommand?.[1] ?? shellCommand?.[2] ?? command);
  if (/^(?:hvigorw?|hdc|hylyre|py|python(?:\d+(?:\.\d+)?)?)(?:\.(?:exe|com|cmd|bat|sh))?$/i.test(executable)) {
    return true;
  }
  return /^node(?:\.exe)?$/i.test(executable)
    && Array.isArray(args) && /^hvigorw\.js$/i.test(win32.basename(String(args[0])));
}

/** 报告对账全程不得发生 hvigor/hdc/Hylyre/python 的进程调用（计数在 spawnSync 边界）。 */
function withSpawnGuard<T>(fn: () => T): { value: T; spawned: string[] } {
  const cp = require('child_process') as { spawnSync: (...a: unknown[]) => unknown };
  const original = cp.spawnSync;
  const spawned: string[] = [];
  cp.spawnSync = function (file: unknown, args: unknown, ...rest: unknown[]): unknown {
    if (isDeviceToolSpawn(file, args, rest[0])) {
      spawned.push([String(file), ...(Array.isArray(args) ? args.map(String) : [])].join(' '));
      return { status: 0, signal: null, stdout: '', stderr: '', pid: 0, output: [] };
    }
    return (original as (...a: unknown[]) => unknown).call(cp, file, args, ...rest);
  };
  try {
    return { value: fn(), spawned };
  } finally {
    cp.spawnSync = original;
  }
}

test('report-only: spawn 守卫拦截实际设备工具入口，回执路径里的 HDC 不触发', () => {
  assert.ok(!isDeviceToolSpawn('npx.cmd', ['ts-node', 'C:\\temp\\w-VEQHDC\\harness\\scripts\\check-receipt.ts'], { shell: true }));
  const invocations: Array<[string, string[], import('child_process').SpawnSyncOptions?]> = [
    ['C:\\fake-sdk\\HDC.EXE', ['list', 'targets']],
    ['"C:\\fake sdk\\hvigorw.bat" assembleHap', [], { shell: true }],
    ['C:\\fake sdk\\node.exe', ['C:\\fake sdk\\hvigorw.js', 'assembleHap']],
    ['/fake-venv/bin/python3.11', ['-m', 'hylyre']],
    ['/fake-venv/bin/hylyre', ['run']],
  ];
  const { value: pids, spawned } = withSpawnGuard(() => {
    const { spawnSync } = require('child_process') as typeof import('child_process');
    return invocations.map(([file, args, options]) => spawnSync(file, args, options).pid);
  });
  assert.deepStrictEqual(pids, invocations.map(() => 0), '守卫应拦截调用并返回模拟结果');
  assert.deepStrictEqual(spawned, invocations.map(([file, args]) => [file, ...args].join(' ')));
});

// ---------------------------------------------------------------------------
// B08 D2（plan 9b2d5e7c）V3：装机复用分支与真装分支同源回传当前 HAP 的 64 位 sha256 → 两路径同键。
// 只 mock hdc 传输面（probe / bm dump / install / 候选元数据 / 装前就绪桥），provider 主体走生产代码。
// ---------------------------------------------------------------------------
test('B08-V3 同一 HAP：一次真装、一次装机复用 → 两条记录 inputs.hap_sha256_full 均为同一 64 位 hex，execution_key 相等', () => {
  const fs = require('fs') as typeof import('fs');
  const os = require('os') as typeof import('os');
  const path = require('path') as typeof import('path');
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { installDeviceTestApp } = require('../../../profiles/hmos-app/harness/providers/device-test-install') as typeof import('../../../profiles/hmos-app/harness/providers/device-test-install');
  const { computeExecutionKey } = require('../../../profiles/hmos-app/harness/execution-key') as typeof import('../../../profiles/hmos-app/harness/execution-key');
  const hdc = require('../../../profiles/hmos-app/harness/hdc-runner') as Record<string, unknown>;
  const bridge = require('../../../profiles/hmos-app/harness/device-recovery-bridge') as Record<string, unknown>;
  /* eslint-enable @typescript-eslint/no-require-imports */
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'b08-install-reuse-'));
  const saved = {
    probeDevices: hdc.probeDevices, runHdcShellBmDump: hdc.runHdcShellBmDump, installHap: hdc.installHap,
    parseInstalledBundleVersionFromDump: hdc.parseInstalledBundleVersionFromDump, loadAppInstallCandidateMeta: hdc.loadAppInstallCandidateMeta,
    ensureReadyBefore: bridge.ensureReadyBefore,
    envForce: process.env.HARNESS_DEVICE_TEST_FORCE_INSTALL, envSkip: process.env.HARNESS_SKIP_DEVICE_TEST_INSTALL,
    envUninstall: process.env.HARNESS_DEVICE_TEST_UNINSTALL_BEFORE_INSTALL,
  };
  let installCalls = 0;
  try {
    delete process.env.HARNESS_DEVICE_TEST_FORCE_INSTALL;
    delete process.env.HARNESS_SKIP_DEVICE_TEST_INSTALL;
    delete process.env.HARNESS_DEVICE_TEST_UNINSTALL_BEFORE_INSTALL;
    fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({
      schema_version: '1.1', project_name: 'T', active_workflow: 'spec-driven', project_profile: { name: 'hmos-app', sub_variant: 'app' },
      architecture: { outer_layers: [{ id: '02-Feature', can_depend_on: [], intra_layer_deps: 'dag' }], module_inner_layers: ['shared'], inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets' },
      paths: { features_dir: 'doc/features', docs_committed: false, reports_dir_pattern: 'doc/features/<feature>/<phase>/reports' },
      materialized_adapters: ['cursor'],
    }));
    const hapPath = path.join(root, 'entry-signed.hap');
    fs.writeFileSync(hapPath, 'same-hap-bytes-for-both-paths');
    hdc.probeDevices = () => ({ hdcPresent: true, available: true, targets: ['dev-A'] });
    hdc.runHdcShellBmDump = () => ({ exitCode: 0, output: 'versionCode: 1' });
    hdc.parseInstalledBundleVersionFromDump = () => ({ installed: true, versionCode: 1 });
    hdc.loadAppInstallCandidateMeta = () => ({ bundleName: 'com.example.b08', versionCode: 1, versionName: '1.0.0' });
    hdc.installHap = () => { installCalls += 1; return { ok: true, exitCode: 0, durationMs: 1, output: 'install ok' }; };
    bridge.ensureReadyBefore = () => ({ ready: true, blocked: false, note: 'mock ready', authorized: true });
    const opts = { projectRoot: root, harnessRoot: root, feature: 'demo', phase: 'testing', hapPath };
    const real = installDeviceTestApp({ ...opts, buildReused: false });
    assert.strictEqual(real.ok, true, `真装须成功：${JSON.stringify(real.errors)}`);
    assert.strictEqual(real.reused, false);
    assert.strictEqual(installCalls, 1, '真装调用 hdc install 一次');
    const reused = installDeviceTestApp({ ...opts, buildReused: true });
    assert.strictEqual(reused.ok, true, `复用须成功：${JSON.stringify(reused.errors)}`);
    assert.strictEqual(reused.reused, true, `第二次须走装机复用：${JSON.stringify(reused)}`);
    assert.strictEqual(installCalls, 1, '复用不再调用 hdc install');
    const full = computeHapSha256Full(hapPath)!;
    assert.ok(/^[0-9a-f]{64}$/.test(full));
    assert.strictEqual(real.hapSha256Full, full, '真装回传 64 位完整摘要');
    assert.strictEqual(reused.hapSha256Full, full, '装机复用分支须同源回传 64 位完整摘要（不为 null、不是 12 位短指纹）');
    const inputsOf = (hap: string | null | undefined) => ({
      hap_sha256_full: hap ?? null, derived_plan_sha256: 'b'.repeat(64), device: 'dev-A', display_env: '', reset_mode: 'cold_restart',
      hylyre_version: '0.5.1', manifest_version: '0.5.1', profile: 'hmos-app', tool_config_sha256: 'c'.repeat(64), flags: ['--skip-assert-expected'],
    });
    assert.strictEqual(computeExecutionKey(inputsOf(real.hapSha256Full)), computeExecutionKey(inputsOf(reused.hapSha256Full)), '两路径执行键相等');
    assert.notStrictEqual(computeExecutionKey(inputsOf(reused.hapSha256Full)), computeExecutionKey(inputsOf(null)), '与 hap=null 记录的键不同（旧记录最多导致一次正常真跑）');
  } finally {
    hdc.probeDevices = saved.probeDevices; hdc.runHdcShellBmDump = saved.runHdcShellBmDump; hdc.installHap = saved.installHap;
    hdc.parseInstalledBundleVersionFromDump = saved.parseInstalledBundleVersionFromDump; hdc.loadAppInstallCandidateMeta = saved.loadAppInstallCandidateMeta;
    bridge.ensureReadyBefore = saved.ensureReadyBefore;
    for (const [k, v] of [['HARNESS_DEVICE_TEST_FORCE_INSTALL', saved.envForce], ['HARNESS_SKIP_DEVICE_TEST_INSTALL', saved.envSkip], ['HARNESS_DEVICE_TEST_UNINSTALL_BEFORE_INSTALL', saved.envUninstall]] as Array<[string, string | undefined]>) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// B08 D1 V4：decideReuse 提取 isExecutionRecordReusable 后行为逐字不变——[success A] → [failed A] 不复用；
// 派生不齐（timing_complete=false）在身份判据里不是拒绝理由（decideReuse 走重建），采信不得比复用更严。
test('B08-V4 最新一条规则不变：[success A] → [failed A] → decideReuse 不复用；isExecutionRecordReusable 与之同源、派生不齐仍 ok', () => {
  const fs = require('fs') as typeof import('fs');
  const os = require('os') as typeof import('os');
  const path = require('path') as typeof import('path');
  const ek = require('../../../profiles/hmos-app/harness/execution-key') as typeof import('../../../profiles/hmos-app/harness/execution-key');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'b08-exec-key-'));
  try {
    const key = 'a'.repeat(64);
    const inputs = { hap_sha256_full: 'h'.repeat(64), derived_plan_sha256: 'b'.repeat(64), device: 'dev-A', display_env: '', reset_mode: 'cold_restart', hylyre_version: '0.5.1', manifest_version: '0.5.1', profile: 'hmos-app', tool_config_sha256: 'c'.repeat(64), flags: [] };
    const writeRun = (stamp: string, outcome: string, timingComplete: boolean) => {
      const runDir = path.join(base, stamp, 'hylyre');
      fs.mkdirSync(runDir, { recursive: true });
      const tracePath = path.join(runDir, 'trace.json');
      fs.writeFileSync(tracePath, '{}');
      for (const f of ek.FROZEN_RUN_ARTIFACTS) fs.writeFileSync(path.join(runDir, f.frozen), '{}');
      ek.writeExecutionKeyRecord(runDir, {
        schema_version: '1.0', execution_key: key, inputs, trace_path: tracePath, run_started_at: new Date().toISOString(),
        outcome, trace_sha256: null, timing_complete: timingComplete, frozen_files: ek.FROZEN_RUN_ARTIFACTS.map(f => f.frozen),
      });
      return runDir;
    };
    const okDir = writeRun('20260907-000001', 'success', false);
    const rebuild = ek.decideReuse(base, key);
    assert.ok(rebuild.reusable && rebuild.evidenceRebuildRequired === true, `派生不齐 → 先重建：${JSON.stringify(rebuild)}`);
    const okRecord = JSON.parse(fs.readFileSync(path.join(okDir, ek.EXECUTION_KEY_FILE), 'utf-8'));
    assert.strictEqual(ek.isExecutionRecordReusable(okRecord, okDir, { executionKey: key }).ok, true, '身份判据：timing_complete=false 不是拒绝理由');
    assert.strictEqual(ek.isExecutionRecordReusable(okRecord, okDir, { executionKey: 'z'.repeat(64) }).ok, false, '身份判据：键不同拒');
    const failDir = writeRun('20260907-000002', 'failed', true);
    const later = ek.decideReuse(base, key);
    assert.strictEqual(later.reusable, null, '最新同键失败不得复用更早成功');
    assert.strictEqual(later.reason, '最新同键 run 20260907-000002 outcome=failed，重新真跑', 'decideReuse 原因逐字不变');
    const failRecord = JSON.parse(fs.readFileSync(path.join(failDir, ek.EXECUTION_KEY_FILE), 'utf-8'));
    const identity = ek.isExecutionRecordReusable(failRecord, failDir, { executionKey: key, label: '20260907-000002' });
    assert.deepStrictEqual(identity, { ok: false, reason: later.reason }, '采信端与 decideReuse 共用同一判据与原因');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// R8 生产入口版：「TC 仅关联 unit 层 AC」是计划契约错误，必须在 build/install/device 之前
// 拦住，并且短路文案要写真实原因（宿主案例里 AI 看不到跑机之后那条 MINOR 提示，于是改 UT、
// 改标 manual 绕了一大圈）。这里跑**完整 checker**，通道声明刻意闭合，排除"被通道门顺手拦下"。


export async function runAll(): Promise<UnitCaseResult[]> {
  return runUnitCasesAsync(CASES);
}
