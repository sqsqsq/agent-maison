import { runUnitCasesAsync } from '../utils/unit-cases';
import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fixture as requestFixture, facts, tree } from './request-entry.unit.test';
import { prepareExplicitRequest } from '../../scripts/utils/capability-resolution-entry-input';
import { runExplicitRequest } from '../../scripts/utils/request-phase';
import { resolveExecutionScope, hasNoTestingObligation } from '../../scripts/utils/execution-scope';
import { collectUnitScopeIds, collectDeviceScopeIds, isUnitUtLayer } from '../../scripts/utils/acceptance-layering';
import { extractAcceptanceIdRefs } from '../../scripts/utils/check-acceptance';

import { clearFrameworkConfigCache } from '../../config';
import type { AcceptanceSpec } from '../../scripts/utils/types';
import type { WorkflowSpec } from '../../workflow-loader';
import type { UnitCaseResult } from '../run-unit';

const frameworkRoot = path.resolve(__dirname, '../../..');
function pairedFactPaths(opts: { pythonScriptPath?: string; hylyreArgv: string[] }) {
  assert.equal(path.basename(opts.pythonScriptPath ?? ''), 'capture-case-facts.py');
  const [dumpFlag, dump, shotFlag, shot, ...target] = opts.hylyreArgv;
  assert.deepStrictEqual([dumpFlag, shotFlag], ['--dump-out', '--screenshot-out']);
  assert(dump && shot && (target.length === 0 || target.length === 2 && target[0] === '--device-sn' && target[1]));
  assert(['ui-dump.json', 'before-ui-dump.json'].includes(path.basename(dump)));
  assert.equal(shot, path.join(path.dirname(dump), path.basename(dump).replace('ui-dump.json', 'screenshot.png')));
  return { dump, shot };
}
const workflow: WorkflowSpec = { schema_version: '1.2', name: 'p5', auto_chain: ['spec', 'plan', 'coding', 'review', 'ut', 'testing'], artifacts: ['spec', 'plan', 'coding', 'review', 'ut', 'testing'].map(id => ({ id, scope: 'feature', requires: [], obligation_provider_id: `obligations.${id}` })) };
const acceptance = (): AcceptanceSpec => ({ feature: 'live', source: 'approved', version: '1', criteria: [{ id: 'AC-1', prd_function: null, description: 'value is correct', priority: 'P1', testable: true, verification_steps: ['read value'], expected_result: '42', ut_layer: 'unit', ut_focus: 'value' }], boundaries: [] });
const binding = { input_id: 'acceptance', source: { kind: 'artifact' as const, artifact: 'acceptance@1' }, dependencies: [], source_refs: [], content_fingerprint: 'a'.repeat(64) };
// D0.1: these cases assert acceptance-layering semantics, so they supply the sourced impact the
// resolver now requires before device verification may be pruned. An impact judgement with an EMPTY
// basis is rejected outright (a claim with no source must never prune a duty), so the fixture names
// a source and supplies the reading layer's verdict for it — the resolved facts are the pure
// function's own input type, not a forged production artifact.
const impactSource = { input_id: 'impact-source', source: { kind: 'derive' as const, provider_id: 'derive.codebase' as const }, dependencies: [], source_refs: ['src/value.ts'], content_fingerprint: 'b'.repeat(64) };
const scopeFor = (value: AcceptanceSpec) => resolveExecutionScope(
  { request: { completion_target: 'feature', requested_results: ['delivery'], requested_phases: ['coding'],
    impact: { user_visible_behavior_change: false, reason: 'fixture: unit verification only', basis: [impactSource] } },
    facts: [], contract_fingerprints: [] },
  workflow, { value, binding },
  { impact_basis: [{ input_id: 'impact-source', ok: true, related: true, detail: 'fixture reading-layer verdict' }], basis: [], satisfied_by: [],
    targets: { implementation_files: ['src/value.ts'], contracts_files: [], review_targets: [], ut_targets: [] },
    impact_targets_available: true });

function nativeProfile(f: ReturnType<typeof requestFixture>) {
  fs.symlinkSync(path.join(frameworkRoot, 'profiles/hmos-app'), path.join(f.framework, 'profiles/hmos-app'), process.platform === 'win32' ? 'junction' : 'dir');
  const configFile = path.join(f.root, 'framework.config.json');
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8')); config.project_profile.name = 'hmos-app'; fs.writeFileSync(configFile, JSON.stringify(config)); clearFrameworkConfigCache();
}
async function runRequest(f: ReturnType<typeof requestFixture>) {
  const p = prepareExplicitRequest(f.options); facts(p, f.root);
  return runExplicitRequest({ projectRoot: f.root, frameworkRoot: f.framework, args: { phase: f.options.phase, 'request-file': f.options.requestFile, 'report-dir': f.options.reportDir } });
}

function observedDeviceRows(steps: any[], flat = false) {
  const echo = [{ touch: { by_text: '[REDACTED]', match: 'exact' } }, { wait_for: { by_id: 'detail', timeout: 5 } }];
  const selectors = [{ kind: 'by_text', value: '打开', match: 'exact', constraints: {} }, { kind: 'by_id', value: 'detail', match: null, constraints: {} }];
  return steps.map((step, index) => ({ index, status: 'ok', step: echo[index], ...(!flat ? { step_result: { ...step,
    selector: { request: selectors[index], resolution: { state: 'not_attempted', candidate_count: null, selected: null, candidates: [] } },
  } } : {}) }));
}

function deviceBatch(steps: any[], coldRestart: boolean, flat = false) {
  const rows = coldRestart ? [{ index: 0, status: 'ok', step: { wait: { seconds: 0 } }, ...(!flat ? {
    step_result: { ...steps[0], index: 0, kind: 'wait', role: 'action', selector: null, artifacts: [],
      outcome: { status: 'passed', observation: { kind: 'action', operation: 'wait', performed: true, facts: { seconds: 0 } } } },
  } : {}) }] : observedDeviceRows(steps, flat);
  return JSON.stringify({ result_protocol: 'hylyre.step-outcome/1', total: rows.length, executed: rows.length, results: rows });
}

const cases: Array<{ name: string; run(): void | Promise<void> }> = [
  { name: 'performance shares explicit layers; missing layers never mean zero device responsibility', run() {
    assert.equal(isUnitUtLayer(undefined), false);
    for (const layer of ['unit', 'device', 'both', undefined, 'invalid'] as const) {
      const value = acceptance(); value.performance = [{ id: 'NFR-QUERY-LATENCY', metric: 'latency', threshold: '20', unit: 'ms', description: 'approved fixed workload', ut_layer: layer as any, ...(layer === 'device' || layer === 'both' ? { device_focus: 'measure on target device' } : {}) }];
      const scope = scopeFor(value);
      if (layer === 'unit') { assert(!scope.phase_chain.includes('testing')); assert(collectUnitScopeIds(value).includes('NFR-QUERY-LATENCY')); assert(hasNoTestingObligation(scope)); }
      else if (layer === 'device' || layer === 'both') { assert(scope.phase_chain.includes('testing')); assert(collectDeviceScopeIds(value).includes('NFR-QUERY-LATENCY')); }
      else { assert(scope.unresolved.length); assert(!hasNoTestingObligation(scope)); }
    }
    const value = acceptance(); value.boundaries = [{ id: 'BD-1', prd_exception: 'resume', description: 'restore screen', priority: 'P1', scenario: 'resume', handling: 'reload', expected_behavior: 'current data', ut_layer: 'device', device_focus: 'resume app' }];
    assert(scopeFor(value).phase_chain.includes('testing'));
    value.performance = [{ id: 'NFR-INCOMPLETE', metric: 'latency', threshold: '20', unit: 'ms', description: '', ut_layer: 'unit' }];
    assert(scopeFor(value).unresolved.length, 'a layer label cannot replace a defined performance proof');
    assert.deepStrictEqual(extractAcceptanceIdRefs('AC-1, BD-1, NFR-QUERY-LATENCY'), ['AC-1', 'BD-1', 'NFR-QUERY-LATENCY']);
  } },
  { name: 'native UT request reaches HAP executor with selected classes and isolated logs', async run() {
    const f = requestFixture('ut'); const hvigor = require('../../../profiles/hmos-app/harness/hvigor-runner');
    const gate = require('../../scripts/utils/device-readiness-gate'); const oldRun = hvigor.runHvigorTest; const oldBuild = hvigor.runHvigorBuild; const oldGate = gate.applyPhaseEntryDeviceGate;
    const hdc = require('../../../profiles/hmos-app/harness/hdc-runner'); const oldIdentity = hdc.resolveExecutionDeviceIdentity;
    try {
      nativeProfile(f); const testFile = 'entry/src/ohosTest/ets/test/Value.test.ets'; fs.mkdirSync(path.dirname(path.join(f.root, testFile)), { recursive: true });
      fs.writeFileSync(path.join(f.root, testFile), "describe('ValueSuite',()=>{it('value',0,()=>{expect(42).assertEqual(42);});});");
      fs.writeFileSync(path.join(f.root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'fixture-product' }] }, modules: [{ name: 'entry', srcPath: './entry' }] }));
      // 正常载体：此前这里缺 `module.json5`，只因 hvigor 被打桩才没被真实执行链拦住（第一轮代码 review 建议）。
      fs.writeFileSync(path.join(f.root, 'entry/src/ohosTest/module.json5'), '{"module":{"name":"entry_test"}}');
      fs.writeFileSync(path.join(f.root, f.options.requestFile), JSON.stringify({ ...f.request, targets: { ...f.request.targets, tests: [testFile] } }));
      const before = tree(path.join(f.root, 'doc/features')); let calls = 0; let fail = false;
      gate.applyPhaseEntryDeviceGate = async () => ({ ok: true });
      hdc.resolveExecutionDeviceIdentity = () => ({ device: null, display_env: '' });
      hvigor.runHvigorBuild = (opts: any) => { assert.equal(opts.product, 'fixture-product'); assert.equal(opts.target, 'ohosTest'); return { executed: true, exitCode: 0, successMarkerFound: true, durationMs: 1, logExcerpt: 'BUILD SUCCESSFUL', errors: [] }; };
      hvigor.runHvigorTest = (opts: any) => { calls++; assert.equal(opts.feature, undefined); assert.equal(opts.product, 'fixture-product'); assert.equal(opts.prebuild?.successMarkerFound, true); assert.deepStrictEqual(opts.testClasses, ['ValueSuite']); assert.equal(path.basename(opts.reportDir), 'ut'); assert.equal(path.dirname(path.dirname(opts.reportDir)), path.join(f.root, f.options.reportDir)); const logPath = path.join(opts.reportDir, 'native-ut.log'); fs.writeFileSync(logPath, 'native fixture output'); return { executed: true, exitCode: fail ? 1 : 0, durationMs: 1, errors: [], logPath, logExcerpt: 'native fixture output', testResult: { total: 1, passed: fail ? 0 : 1, failed: fail ? 1 : 0, skipped: 0, failures: [] } }; };
      assert.equal(await runRequest(f), 0, fs.readFileSync(path.join(f.root, f.options.reportDir, 'script-report.json'), 'utf8')); assert.equal(calls, 1); assert.deepStrictEqual(tree(path.join(f.root, 'doc/features')), before);
      fail = true; assert.equal(await runRequest(f), 1);
      gate.applyPhaseEntryDeviceGate = async () => ({ ok: false, reason: 'device offline' }); const beforeOffline = calls; assert.equal(await runRequest(f), 1); assert.equal(calls, beforeOffline);
    } finally { hvigor.runHvigorTest = oldRun; hvigor.runHvigorBuild = oldBuild; hdc.resolveExecutionDeviceIdentity = oldIdentity; gate.applyPhaseEntryDeviceGate = oldGate; fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  } },
  { name: 'native device request consumes v1 assertions; fake session and absent native outcomes cannot PASS', async run() {
    const f = requestFixture('testing'); const native = require('../../../profiles/hmos-app/harness/providers/device-test-run');
    const gate = require('../../scripts/utils/device-readiness-gate'); const oldReady = native.ensureHylyreReady; const oldRun = native.runHylyreDeviceTest; const oldGate = gate.applyPhaseEntryDeviceGate;
    const hylyre = require('../../../profiles/hmos-app/harness/hylyre-spawn'); const oldSpawn = hylyre.spawnHylyre;
    const hdc = require('../../../profiles/hmos-app/harness/hdc-runner'); const oldIdentity = hdc.resolveExecutionDeviceIdentity;
    try {
      nativeProfile(f); fs.mkdirSync(path.join(f.root, 'AppScope')); fs.writeFileSync(path.join(f.root, 'AppScope/app.json5'), JSON.stringify({ app: { bundleName: 'com.fixture.app' } }));
      fs.writeFileSync(path.join(f.root, 'doc/requests/cases.txt'), '打开应用 -> 点击按钮 -> 等待详情');
      fs.writeFileSync(path.join(f.root, 'doc/requests/plan.md'), '# Plan\n## 测试用例\n| 用例编号 | 用例名称 | 前置条件 | 测试步骤 | 预期结果 | 优先级 | 关联 AC |\n|---|---|---|---|---|---|---|\n| TC-001 | open | 应用已启动 | {"touch":{"by_text":"打开","match":"exact"}}; {"wait_for":{"by_id":"detail","timeout":5}} | 详情可见 | P1 | ad-hoc |\n');
      fs.writeFileSync(path.join(f.root, f.options.requestFile), JSON.stringify({ ...f.request, inputs: { cases: 'doc/requests/cases.txt', test_plan: 'doc/requests/plan.md' } }));
      const steps = JSON.parse(fs.readFileSync(path.join(frameworkRoot, 'harness/tests/fixtures/hylyre-contracts-0.4-p0/contracts/golden/trace/valid/all-passed.json'), 'utf8')).cases[0].steps;
      let mode = 'missing_expected'; let calls = 0; let expectedCalls = 0;
      native.ensureHylyreReady = (opts: any) => { assert.equal(opts.feature, undefined); assert.equal(path.basename(opts.reportDir), 'hylyre'); assert.equal(path.dirname(path.dirname(opts.reportDir)), path.join(f.root, f.options.reportDir)); return { ok: true, pythonPath: 'fixture-python' }; };
      gate.applyPhaseEntryDeviceGate = async () => ({ ok: true });
      hdc.resolveExecutionDeviceIdentity = () => ({ device: null, display_env: '' });
      native.runHylyreDeviceTest = (opts: any) => {
        if (opts.coldRestart) calls++;
        assert.equal(opts.feature, undefined); assert(fs.existsSync(opts.stepsFilePath));
        const value = structuredClone(steps);
        if (mode === 'fake') value[0].device_session = false;
        const logPath = path.join(opts.reportDir, 'device-test-run.log');
        const stdout = deviceBatch(value, opts.coldRestart, mode === 'flat');
        fs.writeFileSync(logPath, stdout);
        return { executed: true, exitCode: 0, logPath, stdout };
      };
      const planFile = path.join(f.root, 'doc/requests/plan.md'); fs.writeFileSync(planFile, fs.readFileSync(planFile, 'utf8').replace('详情可见', '详情显示余额 0 元'));
      // plan 0dad87e7: only device facts, never a Hylyre model command; 'missing_expected' now means the facts could not be kept.
      hylyre.spawnHylyre = (opts: any) => {
        const { dump, shot } = pairedFactPaths(opts);
        fs.writeFileSync(shot, 'png');
        if (path.basename(dump) === 'ui-dump.json' && (expectedCalls++, mode === 'missing_expected')) {
          return { status: 1, stdout: '', stderr: 'case facts tree error: no tree' };
        }
        fs.writeFileSync(dump, JSON.stringify({ schema_version: 'hylyre-hypium-ui-dump-v1', tree: { attributes: { bounds: '[0,0][1080,2400]', type: 'screen' }, children: [{ attributes: { bounds: '[0,0][1080,2400]', type: 'root' }, children: [{ attributes: { bounds: '[0,0][100,100]', type: 'Text', text: '余额 0 元' }, children: [] }] }] } }));
        return { status: 0, stdout: '', stderr: '' };
      };
      const before = tree(path.join(f.root, 'doc/features'));
      assert.equal(await runRequest(f), 1, 'steps that passed without device facts are missing evidence, not a pass');
      mode = 'valid';
      assert.equal(await runRequest(f), 0, fs.readFileSync(path.join(f.root, f.options.reportDir, 'script-report.json'), 'utf8')); assert.equal(calls, 2); assert.equal(expectedCalls, 2); assert.deepStrictEqual(tree(path.join(f.root, 'doc/features')), before);
      mode = 'fake'; assert.equal(await runRequest(f), 1); mode = 'flat'; assert.equal(await runRequest(f), 1);
      mode = 'valid';
      const beforeVisual = calls;
      const raw = JSON.parse(fs.readFileSync(path.join(f.root, f.options.requestFile), 'utf8'));
      raw.requested_result = 'Observe the named device case for a layout comparison.';
      fs.writeFileSync(path.join(f.root, f.options.requestFile), JSON.stringify(raw));
      f.options.reportDir = 'doc/reports/layout-request';
      assert.equal(await runRequest(f), 0);
      assert.equal(calls, beforeVisual + 1, 'a named native test still produces observations');
      const report = JSON.parse(fs.readFileSync(path.join(f.root, f.options.reportDir, 'script-report.json'), 'utf8'));
      assert(report.checks.some((item: { id: string; status: string }) => item.id === 'request_device_native' && item.status === 'PASS'));
      assert(!report.checks.some((item: { id: string }) => /visual.*(?:diff|fidelity|parity)/.test(item.id)));
    } finally { hylyre.spawnHylyre = oldSpawn; native.ensureHylyreReady = oldReady; native.runHylyreDeviceTest = oldRun; hdc.resolveExecutionDeviceIdentity = oldIdentity; gate.applyPhaseEntryDeviceGate = oldGate; fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  } },
  { name: '0dad87e7 a case that also names an acceptance outside the request still runs; that acceptance shows unlinked and is not proven by it', async run() {
    const f = requestFixture('testing'); const native = require('../../../profiles/hmos-app/harness/providers/device-test-run');
    const { runRequestTests } = require('../../../profiles/hmos-app/harness/providers/device-test-request');
    const gate = require('../../scripts/utils/device-readiness-gate'); const oldReady = native.ensureHylyreReady; const oldRun = native.runHylyreDeviceTest; const oldGate = gate.applyPhaseEntryDeviceGate;
    const hylyre = require('../../../profiles/hmos-app/harness/hylyre-spawn'); const oldSpawn = hylyre.spawnHylyre;
    const hdc = require('../../../profiles/hmos-app/harness/hdc-runner'); const oldIdentity = hdc.resolveExecutionDeviceIdentity;
    try {
      nativeProfile(f); fs.mkdirSync(path.join(f.root, 'AppScope')); fs.writeFileSync(path.join(f.root, 'AppScope/app.json5'), JSON.stringify({ app: { bundleName: 'com.fixture.app' } }));
      const steps = JSON.parse(fs.readFileSync(path.join(frameworkRoot, 'harness/tests/fixtures/hylyre-contracts-0.4-p0/contracts/golden/trace/valid/all-passed.json'), 'utf8')).cases[0].steps;
      native.ensureHylyreReady = () => ({ ok: true, pythonPath: 'fixture-python' });
      gate.applyPhaseEntryDeviceGate = async () => ({ ok: true });
      hdc.resolveExecutionDeviceIdentity = () => ({ device: null, display_env: '' });
      let calls = 0;
      native.runHylyreDeviceTest = (opts: any) => {
        if (opts.coldRestart) calls++;
        const logPath = path.join(opts.reportDir, 'device-test-run.log');
        const stdout = deviceBatch(steps, opts.coldRestart);
        fs.writeFileSync(logPath, stdout);
        return { executed: true, exitCode: 0, logPath, stdout };
      };
      hylyre.spawnHylyre = (opts: any) => {
        const { dump, shot } = pairedFactPaths(opts);
        fs.writeFileSync(dump, JSON.stringify({ schema_version: 'hylyre-hypium-ui-dump-v1', tree: { attributes: { bounds: '[0,0][1080,2400]', type: 'screen' }, children: [{ attributes: { bounds: '[0,0][1080,2400]', type: 'root' }, children: [] }] } }));
        fs.writeFileSync(shot, 'png');
        return { status: 0, stdout: '', stderr: '' };
      };
      const plan = '# Plan\n## 测试用例\n| 用例编号 | 用例名称 | 前置条件 | 测试步骤 | 预期结果 | 优先级 | 关联 AC |\n|---|---|---|---|---|---|---|\n'
        + '| TC-001 | open | 应用已启动 | {"touch":{"by_text":"打开","match":"exact"}}; {"wait_for":{"by_id":"detail","timeout":5}} | 详情显示余额 0 元 | P1 | AC-1, AC-9 |\n';
      const acceptance = { criteria: [{ id: 'AC-1', description: '打开详情', ut_layer: 'device', verification_steps: ['打开'], expected_result: '详情显示余额 0 元' }] };
      const prepared = prepareExplicitRequest(f.options);
      const reportDir = path.join(f.root, 'doc/reports/unlinked'); fs.mkdirSync(reportDir, { recursive: true });
      const { loadResolvedProfile } = require('../../profile-loader'); const { loadFrameworkConfig } = require('../../config');
      const result = await runRequestTests({ phase: 'testing', subject: 'request', projectRoot: f.root, frameworkRoot: f.framework, frameworkRel: 'framework', harnessRoot: path.join(f.framework, 'harness'),
        resolvedProfile: loadResolvedProfile(f.root, loadFrameworkConfig(f.root), f.framework), reportDir, factsContext: {},
        request: { ...prepared, blueprint: { ref: { blueprint_id: 'fixture' }, acceptance_ids: ['AC-1'] } },
        resolvedInputs: { values: { test_plan: { state: 'resolved', value: plan }, cases: { state: 'resolved', value: acceptance } } } } as any);
      assert.equal(calls, 1, 'the case runs instead of the whole plan being refused');
      const check = result.checks.find((item: any) => item.id === 'request_device_native');
      assert.equal(check.status, 'PASS', check.details);
      assert.deepStrictEqual(check.structured.request_device_case.acceptance_ids, ['AC-1'], 'only the acceptance in this request can be proven by the case');
      assert.deepStrictEqual(check.structured.request_device_case.unlinked_acceptance_ids, ['AC-9']);
      assert.match(check.details, /未关联到该承诺：AC-9/);
    } finally { hylyre.spawnHylyre = oldSpawn; native.ensureHylyreReady = oldReady; native.runHylyreDeviceTest = oldRun; hdc.resolveExecutionDeviceIdentity = oldIdentity; gate.applyPhaseEntryDeviceGate = oldGate; fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  } },
  // ==========================================================================
  // 准备期只读探测的判据（plan a9f3c7d2 第一笔 · R3）
  // 判据只有两条：模块归属（唯一命中 `<srcPath>/src/ohosTest/`）与载体在场（`module.json5`）。
  // **源码与 describe/it 数量校验留在执行期**——准备期的关键正例是「载体在场、授权测试文件尚不存在」。
  // ==========================================================================
  { name: 'hmos UT target probe rejects a non-ohosTest landing and a module without a test carrier', run() {
    const { inspectRequestTargets } = require('../../../profiles/hmos-app/harness/providers/ut-run') as {
      inspectRequestTargets: (root: string, tests: readonly string[]) => { groups: Map<string, unknown>; gaps: string[]; typedGaps: Array<{ kind: string; message: string }> };
    };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ut-probe-'));
    try {
      // 根 build-profile 里 CommFunc **没有 targets**（宿主真实形态，§2.2 D4）：判据不得改用它。
      fs.writeFileSync(path.join(root, 'build-profile.json5'), JSON.stringify({ modules: [
        { name: 'CommFunc', srcPath: './lib/CommFunc' },
        { name: 'NoCarrier', srcPath: './lib/NoCarrier' },
      ] }));
      fs.mkdirSync(path.join(root, 'lib/CommFunc/src/ohosTest/ets/test'), { recursive: true });
      fs.writeFileSync(path.join(root, 'lib/CommFunc/src/ohosTest/module.json5'), '{"module":{"name":"CommFunc_test"}}');
      fs.mkdirSync(path.join(root, 'lib/NoCarrier/src/ohosTest/ets/test'), { recursive: true }); // 有目录、缺 module.json5
      const target = 'lib/CommFunc/src/ohosTest/ets/test/MaskUtil.test.ets';

      // ① 关键正例：载体在场、**授权写入的测试文件尚不存在** → 无 gap（agent 写测试前的真实时点）。
      assert(!fs.existsSync(path.join(root, target)), '正例必须在测试文件尚不存在时判定');
      const pending = inspectRequestTargets(root, [target]);
      assert.deepStrictEqual(pending.gaps, [], `载体在场时不应报 gap: ${JSON.stringify(pending.gaps)}`);
      assert(pending.groups.has('CommFunc'), '合法目标应归组到其模块');

      // ④ 同一目标：根 build-profile 该模块无 `targets` 也照样无 gap（锁住不得改用根 targets 语义）。
      const rootProfile = JSON.parse(fs.readFileSync(path.join(root, 'build-profile.json5'), 'utf8')) as { modules: Array<{ name: string; targets?: unknown }> };
      assert(rootProfile.modules.every(module => module.targets === undefined), '夹具须保持「根条目无 targets」这一宿主形态');

      // ② 落点不兼容：`src/test/` 下的目标。
      const landing = inspectRequestTargets(root, ['lib/CommFunc/src/test/MaskUtil.test.ets']);
      assert.equal(landing.gaps.length, 1, JSON.stringify(landing.gaps));
      assert(landing.gaps[0].startsWith('capability:ut.run:'), landing.gaps[0]);
      assert(landing.gaps[0].includes('src/ohosTest/'), '落点 gap 须说明合法落点');

      // ③ 无测试载体：目录在、`module.json5` 缺 → 载体 gap，且文案带「先向用户说明」这句范围约定。
      const carrier = inspectRequestTargets(root, ['lib/NoCarrier/src/ohosTest/ets/test/X.test.ets']) as
        { gaps: string[]; typedGaps: Array<{ kind: string; message: string }> };
      assert.equal(carrier.gaps.length, 1, JSON.stringify(carrier.gaps));
      assert(carrier.gaps[0].includes('module.json5'), carrier.gaps[0]);
      assert(carrier.gaps[0].includes('先向用户说明'), '载体 gap 须带范围外改动约定（需求 R3 第三条的准备期落点）');
      // 载体缺口是**准备期事前告知**，不得升级成新的执行期拒绝（执行语义一行不变）。
      assert.equal(carrier.typedGaps[0].kind, 'carrier', JSON.stringify(carrier.typedGaps));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  } },
  { name: 'probe and executor share one predicate', async run() {
    const utRun = require('../../../profiles/hmos-app/harness/providers/ut-run') as {
      inspectRequestTargets: (root: string, tests: readonly string[], writes?: readonly string[]) => { gaps: string[]; rejectedWrites: string[] };
      runRequestTests: (ctx: unknown) => Promise<unknown>;
    };
    // 共用面只有「模块归属 / 载体」：源码内容校验（describe/it 数量、类名）不在其中，
    // 所以探测对「文件不存在」必须不报错——这正是准备期唯一能成立的时点。
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ut-probe-share-'));
    try {
      fs.writeFileSync(path.join(root, 'build-profile.json5'), JSON.stringify({ modules: [{ name: 'entry', srcPath: './entry' }] }));
      fs.mkdirSync(path.join(root, 'entry/src/ohosTest/ets/test'), { recursive: true });
      fs.writeFileSync(path.join(root, 'entry/src/ohosTest/module.json5'), '{"module":{"name":"entry_test"}}');
      const missing = 'entry/src/ohosTest/ets/test/NotWrittenYet.test.ets';
      assert.deepStrictEqual(utRun.inspectRequestTargets(root, [missing]).gaps, [], '探测不得因文件不存在而报错或报 gap');
      fs.writeFileSync(path.join(root, missing), "describe('unfinished group', () => {});\n");
      const explicitlySelected = utRun.inspectRequestTargets(root, [missing], [missing]);
      assert.deepStrictEqual(explicitlySelected.gaps, [], 'prepare 应允许显式选中待补齐的用例');
      assert.deepStrictEqual(explicitlySelected.rejectedWrites, [], '施工前的组名及断言缺口留给执行时校验');

      // **行为断言**（不只看源码串）：同一个落点非法的目标，探测报 landing gap，执行器**用同一条文案拒绝**。
      const illegal = 'entry/src/test/Illegal.test.ets';
      const probeGaps = utRun.inspectRequestTargets(root, [illegal]).gaps;
      assert.equal(probeGaps.length, 1, JSON.stringify(probeGaps));
      const ctx = {
        projectRoot: root, frameworkRoot, harnessRoot: frameworkRoot, reportDir: root,
        resolvedProfile: { name: 'hmos-app', profileDir: '', capabilities: {}, phasesDisabled: new Set<string>() },
        request: { targets: { tests: [illegal] }, sourceContents: [], request_sha256: 'x'.repeat(64) },
      };
      const saved = { a: process.env.HARNESS_SKIP_HVIGOR, b: process.env.HARNESS_SKIP_HVIGOR_TEST };
      delete process.env.HARNESS_SKIP_HVIGOR; delete process.env.HARNESS_SKIP_HVIGOR_TEST;
      try {
        await assert.rejects(() => utRun.runRequestTests(ctx), (error: Error) => {
          assert.equal(error.message, probeGaps[0], '执行器的拒绝文案与探测不同源（谓词被复制了）');
          return true;
        });
      } finally {
        if (saved.a === undefined) delete process.env.HARNESS_SKIP_HVIGOR; else process.env.HARNESS_SKIP_HVIGOR = saved.a;
        if (saved.b === undefined) delete process.env.HARNESS_SKIP_HVIGOR_TEST; else process.env.HARNESS_SKIP_HVIGOR_TEST = saved.b;
      }

      // 接线形态的补充断言（源码串，只证明边界没被搬动，不替代上面的行为断言）。
      const source = fs.readFileSync(path.join(frameworkRoot, 'profiles/hmos-app/harness/providers/ut-run.ts'), 'utf8');
      const probeBody = source.slice(source.indexOf('export function inspectRequestTargets'), source.indexOf('export async function runRequestTests'));
      assert(!probeBody.includes('extractUtItBlocks'), '探测不得把执行期的源码校验搬到准备期');
      assert(!probeBody.includes('sourceContents'), '探测不得依赖测试文件字节（准备期它可能还不存在）');
      assert(source.slice(source.indexOf('export async function runRequestTests')).includes('extractUtItBlocks'), '源码内容校验应仍留在执行期');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  } },
];

export async function runAll(): Promise<UnitCaseResult[]> {
  return runUnitCasesAsync(cases);
}
