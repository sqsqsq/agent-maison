import { testCliArgs } from '../utils/test-cli-args';
import { beginUnitCase } from '../utils/unit-cases';
import { installFixtureToolchainNode } from '../utils/fixture-toolchain-node';
// ============================================================================
// check-disposition-consumers.unit.test.ts — 消费矩阵、披露、聚合去重与共享结论（plan f7045213 §4、§5、§10）
// ----------------------------------------------------------------------------
//   A4 改用谓词的消费者对同一组检查给出一致的"挡不挡"；保留原生语义的消费者在去向表为空与非空时判据不变；
//   A5 被披露的失败进 summary 清单、计入完成缺口、完成标签为带缺口的完成、不阻塞完成（经 harness-runner 写入器）；
//   A6 聚合去重两个方向；只由阻断跳过引起时运行时归因不是代码回归、签名非空、无进展守卫照常生效；
//   A7 review 统计汇总失败（报告合法性、MAJOR）：退出码、控制台、summary、goal 运行时四处一致（真实 CLI）；
//   A8 adhoc correction（真实 git 工程）、入口失败的结论与退出码不变；request 入口由 request-entry 套件承担；
//   A1 补样本：adhoc 包装 id。
// ============================================================================

import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync, spawnSync } from 'child_process';

import { isBlockingCheck, resolveCheckDisposition, withDispositionTableForTest, type DispositionEntry } from '../../scripts/utils/check-disposition';
import {
  generateRequestScriptReport,
  resolveEffectiveSuggestion,
  resolveVerdictFromChecks,
} from '../../scripts/utils/report-generator';
import { deriveQualityAxes, deriveReportValidity, extractCompletionGaps } from '../../scripts/utils/quality-axes';
import { buildSummaryBlockers } from '../../scripts/utils/summary-blockers';
import { applyCompatDowngrade } from '../../compat-loader';
import { buildGoalManifestFromInput, loadGoalManifestFromRun } from '../../scripts/utils/goal-manifest';
import { prepareExplicitRequest, readRequestScriptConclusion } from '../../scripts/utils/capability-resolution-entry-input';
import { resolveRequestInputs } from '../../scripts/utils/capability-resolution';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';

import { featurePhaseReportsDir, clearFrameworkConfigCache, loadFrameworkConfig } from '../../config';
import { loadResolvedProfile } from '../../profile-loader';
import { SpecLoader } from '../../scripts/utils/spec-loader';
import { buildCorrectionState, writeCorrectionState } from '../../scripts/utils/correction-state';
import { runAdhocCorrection } from '../../scripts/utils/correction-commands';
import { rmDir } from '../utils/verifier-project-fixture';
import { setupRunlessProject } from '../utils/runless-project-fixture';
import type { CheckResult, HarnessRunSummary, RequestCheckContext } from '../../scripts/utils/types';
import type { UnitCaseResult } from '../run-unit';

const FRAMEWORK_ROOT = path.resolve(__dirname, '..', '..', '..');
const HARNESS_ROOT = path.join(FRAMEWORK_ROOT, 'harness');

function check(id: string, severity: CheckResult['severity'], status: CheckResult['status'], extra: Partial<CheckResult> = {}): CheckResult {
  return { id, category: 'structure', description: id, severity, status, details: `${id} details`, ...extra };
}

// ---------------------------------------------------------------------------
// A4：四种保护对象、MAJOR 失败、阻断跳过的检查组
// ---------------------------------------------------------------------------

const GROUP: CheckResult[] = [
  check('p4_product_gate', 'BLOCKER', 'FAIL'),
  check('p4_basis_gate', 'BLOCKER', 'FAIL'),
  check('p4_ledger_gate', 'BLOCKER', 'FAIL'),
  check('p4_capability_gate', 'BLOCKER', 'FAIL'),
  check('p4_major_gate', 'MAJOR', 'FAIL'),
  check('p4_skip_gate', 'BLOCKER', 'SKIP'),
  check('p4_ok_gate', 'BLOCKER', 'PASS'),
];

const GROUP_TABLE: DispositionEntry[] = [
  { match: { id: 'p4_product_gate' }, protects: 'product_truth', basis: 'test', consequence: '坏产品' },
  { match: { id: 'p4_basis_gate' }, protects: 'result_basis', owner: 'current_phase', basis: 'test', consequence: '结论无依据' },
  { match: { id: 'p4_ledger_gate' }, protects: 'ledger_shape', basis: 'test', consequence: '记录不好看' },
  { match: { id: 'p4_capability_gate' }, protects: 'capability_gap', basis: 'test', consequence: '本机做不到' },
];

/** 每个改用谓词的消费者各自给出"挡"的 id 集合。 */
function predicateConsumerViews(checks: CheckResult[]): Record<string, string[]> {
  const ids = (xs: CheckResult[]) => xs.map(c => c.id).sort();
  return {
    legacy_verdict: ids(checks.filter(c => resolveVerdictFromChecks([c]) !== 'PASS')),
    quality_axes: ids(checks.filter(c => deriveQualityAxes([c], { phase: 'coding', visualApplicable: false, assetApplicable: false }).functional.verdict === 'FAIL')),
    summary_blockers: buildSummaryBlockers(checks, t => t, () => undefined).map(b => b.id).sort(),
    suggestion_fallback: ids(checks.filter(c => resolveEffectiveSuggestion({ ...c, suggestion: undefined }, 'coding') !== undefined)),
  };
}

// ---------------------------------------------------------------------------
// 真实 CLI（runless 夹具，由生产 prepareFeatureScopeCandidate 与首次 harness 冻结）
// ---------------------------------------------------------------------------

function seedGit(root: string): void {
  execFileSync('git', ['init', '-q'], { cwd: root });
  fs.writeFileSync(path.join(root, '.gitignore'), 'framework\n/test-ide/\n');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=F', '-c', 'user.email=f@e.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base'], { cwd: root });
}

function runCli(root: string, args: string[], extraEnv: Record<string, string> = {}): ReturnType<typeof spawnSync> & { out: string } {
  const r = spawnSync(process.execPath, [...testCliArgs(path.join(HARNESS_ROOT, 'harness-runner.ts'), [require.resolve('ts-node/dist/bin.js')]), ...args], {
    cwd: root, encoding: 'utf8', timeout: 300000,
    env: { ...process.env, TS_NODE_TRANSPILE_ONLY: '1', TS_NODE_PROJECT: path.join(HARNESS_ROOT, 'tsconfig.json'), MAISON_GOAL_RUN_ID: '', ...extraEnv },
  });
  return Object.assign(r, { out: `${r.stdout ?? ''}${r.stderr ?? ''}` });
}

/** 结论只差 review 统计汇总（MAJOR、报告合法性）的审查报告。 */
const REVIEW_REPORT_STATS_BROKEN = [
  '# Code Review 报告 — runless', '',
  '> **模块标识**: `runless`', '> **审查日期**: 2026-09-29', '> **审查版本**: v1.0', '> **审查人**: AI Code Reviewer', '> **保证等级**: `full`', '',
  '---', '', '## 一、审查范围', '',
  '| 模块名 | 所属层 | 格式 | 审查文件数 |', '|--------|--------|------|-----------|', '| demo | src | ts | 3 |', '',
  '- src/demo/value.ts', '- framework.config.json', '- AGENTS.md', '',
  '## 二、审查方法', '', '按维度审查。', '',
  '## 三、问题清单', '', '| 编号 | 严重程度 | 分类 | 问题描述 | 涉及文件 | 修复建议 |', '|------|---------|------|---------|---------|---------|', '',
  '## 四、问题统计', '', '| 严重程度 | 数量 |', '|---------|------|', '| **合计** | **0** |', '',
  '## 五、修复建议摘要', '', '无。', '',
  '## 六、结论', '', '**审查结论**: 通过', '', '无问题。', '', '**判定依据**:', '- BLOCKER 数量: 0', '- MAJOR 数量: 0', '',
].join('\n');



// ---------------------------------------------------------------------------
// cases
// ---------------------------------------------------------------------------

const cases: Array<{ name: string; run: () => void | Promise<void> }> = [
  {
    name: 'A4 改用谓词的消费者对同一组检查给出一致的"挡不挡"（去向表为空与非空）',
    run: () => {
      const expectations: Array<{ label: string; table: DispositionEntry[]; blocking: string[] }> = [
        { label: '空表', table: [], blocking: ['p4_basis_gate', 'p4_capability_gate', 'p4_ledger_gate', 'p4_product_gate'] },
        { label: '四类登记', table: GROUP_TABLE, blocking: ['p4_basis_gate', 'p4_capability_gate', 'p4_product_gate'] },
      ];
      for (const e of expectations) {
        assert.deepStrictEqual(GROUP.filter(c => isBlockingCheck(c, e.table)).map(c => c.id).sort(), e.blocking, `${e.label}: 谓词`);
        const views = withDispositionTableForTest(e.table, () => predicateConsumerViews(GROUP));
        for (const [consumer, blocking] of Object.entries(views)) {
          assert.deepStrictEqual(blocking, e.blocking, `${e.label}: ${consumer} 与谓词不一致`);
        }
        const gaps = withDispositionTableForTest(e.table, () => extractCompletionGaps(GROUP));
        assert.strictEqual(gaps.total, e.table.length ? 1 : 0, `${e.label}: 被披露条数计入完成缺口`);
      }
    },
  },
  {
    name: 'A4 报告合法性/compat 保留语义，request 仅放行统一处置已披露项',
    run: () => {
      // 把报告合法性检查与 compat 豁免检查都登记为账本与形状：谓词不挡，但原生判据照旧。
      const ledger: DispositionEntry[] = [
        { match: { id: 'issue_table_format' }, protects: 'ledger_shape', basis: 'test', consequence: 'c' },
        { match: { id: 'ctx_gate' }, protects: 'ledger_shape', basis: 'test', consequence: 'c' },
        { match: { id: 'p4_ledger_gate' }, protects: 'ledger_shape', basis: 'test', consequence: 'c' },
      ];
      const { root, frameworkRoot } = setupRunlessProject({ chain: ['review'] });
      try {
        fs.mkdirSync(path.join(root, 'doc', 'features', 'f'), { recursive: true });
        fs.writeFileSync(path.join(root, 'doc', 'features', 'f', 'compat.yaml'), [
          'schema_version: "1.0"', 'feature: f', 'exempt_checks: ["ctx_*"]', 'reason: "legacy"', 'scheduled_backfill_by: "2099-06-01"', '',
        ].join('\n'));
        const source = 'src/demo/value.ts';
        seedGit(root);
        fs.writeFileSync(path.join(root, source), 'export const value: number = 42;\n');
        const requestFile = 'doc/requests/disposition.json';
        fs.mkdirSync(path.join(root, 'doc/requests'), { recursive: true });
        fs.writeFileSync(path.join(root, requestFile), JSON.stringify({ schema_version: '1.0', phase: 'review',
          requested_result: 'Review the selected value', targets: { files: [source], tests: [] }, baseline: { base: 'HEAD', head: 'WORKTREE' } }));
        for (const table of [[], ledger]) {
          withDispositionTableForTest(table, () => {
            // 报告合法性：只看失败不看级别，也不看去向表
            assert.strictEqual(deriveReportValidity([check('issue_table_format', 'BLOCKER', 'FAIL')]), 'FAIL');
            assert.strictEqual(deriveReportValidity([check('statistics_summary', 'MAJOR', 'FAIL')]), 'FAIL');
            // compat：命中豁免的 FAIL+BLOCKER 照常改写
            const { results, stats } = applyCompatDowngrade([check('ctx_gate', 'BLOCKER', 'FAIL')], { feature: 'f', phase: 'spec', projectRoot: root }, Date.UTC(2098, 0, 1));
            assert.deepStrictEqual(stats.appliedIds, ['ctx_gate'], `compat 判据变了（表 ${table.length}）`);
            assert.strictEqual(results[0].status, 'WARN');
            // Request shares disclosures; other failures retain its stricter policy.
            const reportDir = `doc/reports/disposition-${table.length}`;
            const request = prepareExplicitRequest({ projectRoot: root, frameworkRoot, phase: 'review', requestFile, reportDir });
            fs.mkdirSync(request.reportDir, { recursive: true });
            fs.writeFileSync(request.inputs.review_report, REVIEW_REPORT_STATS_BROKEN);
            const ctx: RequestCheckContext = { subject: 'request', phase: request.phase, projectRoot: root, frameworkRoot,
              frameworkRel: 'framework', harnessRoot: path.join(frameworkRoot, 'harness'), reportDir: request.reportDir, request,
              phaseRule: new SpecLoader(root, undefined, undefined, frameworkRoot).loadPhaseRule(request.phase),
              resolvedProfile: loadResolvedProfile(root, loadFrameworkConfig(root), frameworkRoot),
              resolvedInputs: resolveRequestInputs(root, frameworkRoot, request),
              factsContext: { subject: { request_sha256: request.request_sha256, report_dir: reportDir },
                first_phase: 'review', source_paths: [source], required_input_snippets: [] },
            };
            assert.strictEqual(generateRequestScriptReport(ctx, [check('p4_ledger_gate', 'BLOCKER', 'FAIL')]).verdict, table.length ? 'PASS' : 'FAIL');
            const result = readRequestScriptConclusion(root, frameworkRoot, request);
            assert.strictEqual(result.reportFile, path.join(request.reportDir, 'script-report.json'));
            assert.strictEqual(result.summary.verdict, table.length ? 'PASS' : 'FAIL');
            const requestSummary = JSON.parse(fs.readFileSync(path.join(request.reportDir, 'summary.json'), 'utf8'));
            assert.strictEqual(requestSummary.disclosed_failures.length, table.length ? 1 : 0);
            assert.strictEqual(generateRequestScriptReport(ctx, [check('p4_major_gate', 'MAJOR', 'FAIL')]).verdict, 'FAIL');
          });
        }
      } finally { rmDir(root); clearFrameworkConfigCache(); }
    },
  },
  {
    name: 'A8 入口失败：非法阶段仍以原退出码结束、不写 summary',
    run: () => {
      const { root, frameworkRoot, feature } = setupRunlessProject({ chain: ['coding'] });
      try {
        seedGit(root);
        const cli = runCli(root, ['--phase', 'no-such-phase', '--feature', feature, '--project-root', root, '--framework-root', frameworkRoot]);
        assert.strictEqual(cli.status, 1, cli.out);
        assert(!fs.existsSync(path.join(featurePhaseReportsDir(root, feature, 'no-such-phase', frameworkRoot), 'summary.json')));
      } finally { rmDir(root); clearFrameworkConfigCache(); }
    },
  },
  {
    name: 'A8 adhoc correction：结论与退出码不变（真实 git 工程）；A1 adhoc 包装 id 按声明处置',
    run: async () => {
      const { root, frameworkRoot } = setupRunlessProject({ chain: ['coding'] });
      try {
        const source = 'src/demo/value.ts';
        const configPath = path.join(root, 'framework.config.json');
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        config.project_profile = { name: 'hmos-app', sub_variant: 'app' };
        fs.writeFileSync(configPath, JSON.stringify(config));
        clearFrameworkConfigCache();
        seedGit(root);
        const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
        writeCorrectionState(root, { ...buildCorrectionState({ feature: null, root_layer: 'src', touched_layers: ['src'], revalidate: [],
          base_commit: head, request_text: 'fix', enforcement_tier: 'soft_rule_only' }), target_files: [source] });
        for (const expected of ['INCOMPLETE', 'FAIL', 'PASS'] as const) {
          if (expected === 'FAIL') {
            const ide = path.join(root, 'test-ide');
            const driver = path.join(ide, 'tools/hvigor/bin/hvigorw.js');
            for (const dir of [path.dirname(driver), path.join(ide, 'sdk')]) fs.mkdirSync(dir, { recursive: true });
            installFixtureToolchainNode(ide);
            const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' });
            assert(!untracked.split(/\r?\n/).some(file => file.startsWith('test-ide/')));
            fs.writeFileSync(driver, `const {spawnSync} = require('node:child_process');\n`
              + `const run = spawnSync(process.execPath, [${JSON.stringify(require.resolve('typescript/bin/tsc'))}, '--strict', '--skipLibCheck', '--noEmit', ${JSON.stringify(source)}], { stdio: 'inherit' });\n`
              + `if (run.status === 0) console.log('BUILD SUCCESSFUL in 1 s');\nprocess.exitCode = run.status ?? 1;\n`);
            fs.writeFileSync(path.join(root, 'framework.local.json'), JSON.stringify({ schema_version: '1.0', agent_adapter: 'generic',
              toolchain: { devEcoStudio: { installPath: ide, hvigorBin: driver } } }));
            fs.writeFileSync(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'default' }] },
              modules: [{ name: 'demo', srcPath: './src/demo' }] }));
            clearFrameworkConfigCache();
          }
          fs.writeFileSync(path.join(root, source), `export const value: number = ${expected === 'FAIL' ? '"wrong"' : '42'};\n`);
          const reportsDir = path.join(root, 'doc', 'reports', '_adhoc');
          const prior = new Set(fs.existsSync(reportsDir) ? fs.readdirSync(reportsDir) : []);
          const exit = await runAdhocCorrection(root, HARNESS_ROOT, frameworkRoot);
          const published = fs.readdirSync(reportsDir).filter(dir => !prior.has(dir));
          assert.strictEqual(published.length, 1);
          const report = JSON.parse(fs.readFileSync(path.join(reportsDir, published[0], 'correction-report.json'), 'utf8')) as { verdict: string; results: CheckResult[] };
          assert.strictEqual(report.verdict, expected, JSON.stringify(report.results));
          assert.strictEqual(report.verdict, resolveVerdictFromChecks(report.results));
          assert.strictEqual(exit, expected === 'PASS' ? 0 : 1, `${expected}: 退出码`);
          const wrapped = report.results.find(r => r.id === 'adhoc_coding_compile');
          assert(wrapped && wrapped.status === (expected === 'PASS' ? 'PASS' : 'FAIL'), JSON.stringify(report.results));
          if (expected === 'INCOMPLETE') assert.strictEqual(wrapped.failure_kind, 'project_build_environment_inconsistent');
          if (expected === 'FAIL') assert.match(wrapped.details, /TS2322/);
          if (expected !== 'PASS') assert.deepStrictEqual(resolveCheckDisposition(wrapped), { action: 'block', entry: null }, 'A1：包装 id 按声明阻断');
          for (const r of report.results) assert.strictEqual(isBlockingCheck(r), r.status === 'FAIL' && r.severity === 'BLOCKER', `A1：${r.id}`);
        }
      } finally { rmDir(root); clearFrameworkConfigCache(); }
    },
  },
  // ---- 第二批（t4、t5）：披露登记的公开入口、归因与恢复出口 ----
  {
    name: '第二批 披露：schema_version_present 经真实 CLI（catalog、glossary）——结论与退出码由 FAIL/1 变为 PASS/0，失败进披露清单',
    run: () => {
      const { root, frameworkRoot } = setupRunlessProject({ chain: ['coding'] });
      try {
        const catalog = path.join(root, 'doc/module-catalog.yaml');
        const glossary = path.join(root, 'doc/glossary.yaml');
        fs.writeFileSync(catalog, 'schema_version: "1.0"\nmodules: []\n');
        fs.writeFileSync(glossary, 'schema_version: "1.0"\nterms: []\n');
        seedGit(root);
        const runId = 'global-context-other-feature';
        const manifest = buildGoalManifestFromInput({ feature: 'runless', adapter: 'generic', requirement: 'value is 42', unattended: false,
          start_phase: 'coding', end_phase: 'coding' }, { projectRoot: root, runId });
        createGoalRun({ projectRoot: root, manifest, chain: ['coding'] });
        const goalEnv = { MAISON_GOAL_RUN_ID: runId, MAISON_GOAL_ATTEMPT: 'i1', MAISON_GOAL_ATTEMPT_PHASE: 'coding', MAISON_GOAL_HEADLESS: '1' };
        assert.throws(() => loadGoalManifestFromRun(root, runId, { feature: 'not-the-run-feature' }), /\[goal-manifest\].*未找到 run manifest/);
        const staging = 'catalog-staging';
        for (const [phase, file, payload] of [['catalog', catalog, 'modules: []\n'], ['glossary', glossary, 'terms: []\n']] as const) {
          fs.writeFileSync(file, 'schema_version: ""\n' + payload);
          const staged = phase === 'catalog';
          const args = ['--phase', phase, '--project-root', root, '--framework-root', frameworkRoot,
            ...(staged ? ['--feature', staging] : [])];
          const cli = runCli(root, args, staged ? {} : goalEnv);
          assert(/FAIL \[BLOCKER\] schema_version_present/.test(cli.out), phase + ': ' + cli.out);
          assert.strictEqual(cli.status, 0, cli.out);
          assert(cli.out.includes('Verdict: PASS'), cli.out);
          const summaryPath = path.join(featurePhaseReportsDir(root, staged ? staging : '_global', phase, frameworkRoot), 'summary.json');
          const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf-8')) as HarnessRunSummary;
          assert.strictEqual(summary.verdict, 'PASS');
          assert.deepStrictEqual(summary.disclosed_failures?.map(d => d.id), ['schema_version_present']);
          assert.strictEqual(summary.blocker_count, 0);
          fs.writeFileSync(file, 'schema_version: "1.0"\n' + payload);
        }
      } finally { rmDir(root); clearFrameworkConfigCache(); }
    },
  },
];

export async function runAll() {
  const out: UnitCaseResult[] = [];
  for (const c of cases) {
    const endUnitCase = beginUnitCase(c.name);
    if (!endUnitCase) continue;
    try {
      await c.run();
      out.push({ name: c.name, ok: true });
    } catch (err) {
      out.push({ name: c.name, ok: false, error: (err as Error).stack ?? (err as Error).message });
    } finally {  endUnitCase(); }
  }
  return out;
}
