import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache } from '../../config';
import { prepareGoalModeRun } from '../../scripts/goal-mode-entry';
import { prepareDesignRequest } from '../../scripts/utils/automatic-request';
import { refreshBlueprintFingerprints } from '../../scripts/utils/design-repair-unattended';
import { ensureRunControl, casAcquireRunOwner } from '../../scripts/utils/goal-run-control';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import { initialDesignRequestOptions, prepareInitialDesignRun } from '../../scripts/utils/initial-design-delivery';
import { captureWorkUnitCandidate } from '../../scripts/utils/work-unit-completion';
import { runWorkUnitTool, workUnitToolCurrent } from '../../scripts/utils/work-unit-tools';
import { createBlueprintReviewDesignFixture } from '../fixtures/blueprint-review-design';
import { provisionFrameworkUnder } from '../utils/real-chain-host';
import { runUnitCasesAsync } from '../utils/unit-cases';

const target = 'src/ledger/LedgerFeature.ets';
const packagePath = 'src/ledger/build/ledger.hap';
const plan = [
  '# 独立设备计划', '## 测试用例',
  '| 用例编号 | 用例名称 | 前置条件 | 测试步骤 | 预期结果 | 优先级 | 关联 AC |',
  '|---|---|---|---|---|---|---|',
  '| TC-001 | 提交账目 | 已有账页 | {"touch":{"by_id":"submit"}}; {"wait_for":{"by_id":"balance_42"}}; {"back":{}}; {"touch":{"by_id":"open_ledger"}}; {"wait_for":{"by_id":"balance_42"}} | 先看到新余额，重新打开后仍显示 42 | P0 | AC-2 |',
].join('\n');

async function withDeviceTool(run: (f: {
  root: string;
  framework: string;
  events: ReturnType<typeof loadAuthoritativeEvents>;
  execute(overrides?: Partial<Parameters<typeof runWorkUnitTool>[0]>): ReturnType<typeof runWorkUnitTool>;
}) => Promise<void>, provider: 'observed' | 'unavailable' = 'observed') {
  const f = createBlueprintReviewDesignFixture();
  const framework = path.join(f.root, 'framework');
  const previousTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, '.trust');
  const write = (file: string, value: string) => {
    const absolute = path.join(f.root, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, value);
  };
  try {
    fs.unlinkSync(framework);
    provisionFrameworkUnder(f.root, { linkDependencies: true });
    write('framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: 'observed device test',
      project_profile: { name: 'hmos-app' }, features_dir: 'doc/features' }));
    clearFrameworkConfigCache();
    write(target, 'const amount = 42;\n');
    write(packagePath, '42\n');
    const profile = 'framework/profiles/hmos-app';
    write(profile + '/profile.yaml', 'name: hmos-app\nphases_disabled: []\ncapabilities:\n  device_test.run: {provider: ' +
      (provider === 'observed' ? 'native-request, severity: BLOCKER' : 'none, severity: SKIP') + '}\npersonal_prerequisites: {}\n');
    write(profile + '/harness/request-build-inputs.js', `
const {createHash} = require('crypto'), {readFileSync} = require('fs'), {join} = require('path');
exports.readRequestBuildInputs = (root, _framework, _operation, files) =>
  ({scope: ['src/ledger'], sha256: createHash('sha256').update(JSON.stringify(files.map(file => [file, readFileSync(join(root, file), 'utf8')]))).digest('hex')});
`);
    if (provider === 'observed') write(profile + '/harness/providers/native-request.js', `
const {createHash} = require('crypto'), fs = require('fs'), path = require('path');
const artifact = ${JSON.stringify(packagePath)};
exports.provider = {id: 'native-request', capability: 'device_test.run', exports: ['runRequestTests']};
exports.runRequestTests = ctx => {
  const assertion = ctx.resolvedInputs.values.test_plan;
  if (assertion.state !== 'resolved' || !assertion.value.includes('balance_42')) throw new Error('Missing independent device assertion');
  const bytes = fs.readFileSync(path.join(ctx.projectRoot, artifact));
  const persisted = Number(bytes.toString().trim());
  const success = persisted === 42;
  const digest = process.env.MAISON_FIXTURE_DEVICE_WRONG_DIGEST === '1' ? '0'.repeat(64) : createHash('sha256').update(bytes).digest('hex');
  ctx.executionArtifacts = [{path: artifact, module: 'ledger', sha256: digest}];
  const trace = path.join(ctx.reportDir, 'native-trace.json');
  fs.writeFileSync(trace, JSON.stringify({
    steps: [{action: 'Submit', balance: 42}, {action: 'Reopen', balance: persisted}]
  }));
  return {executed: true, total: 1, failed: success ? 0 : 1, evidence_paths: [trace], checks: [{
    id: 'request_device_native', category: 'structure', severity: 'BLOCKER', status: success ? 'PASS' : 'FAIL',
    description: 'Selected device assertion', details: 'Reopened balance was ' + persisted,
    structured: {request_device_case: {tc_id: 'TC-001', acceptance_ids: ['AC-2'], expected: 'Reopened balance is 42'}},
    affected_files: [path.relative(ctx.projectRoot, trace).split(path.sep).join('/')]
  }]};
};
`);
    const initial = prepareInitialDesignRun({ projectRoot: f.root, frameworkRoot: framework, feature: 'ledger-app-blueprint',
      adapter: 'codex', requirement: '原始请求要求提交账目并验证持久化。', requirementSourceFiles: ['requirements/ledger.md'] });
    const request = prepareDesignRequest(initialDesignRequestOptions(f.root, framework, initial.manifest));
    const raw = YAML.parse(fs.readFileSync(f.blueprintFile, 'utf8'));
    raw.discovery.inputs.current_scope_items = request.currentScopeItems;
    raw.discovery.requirement_traceability = request.currentScopeItems.map(item => ({ item_id: item.item_id, blueprint_refs: ['view:logical/node:ledger-domain'] }));
    refreshBlueprintFingerprints(raw);
    fs.writeFileSync(f.blueprintFile, YAML.stringify(raw));
    f.bind();
    const child = prepareGoalModeRun({ projectRoot: f.root, frameworkRoot: framework, feature: f.feature, adapter: 'codex',
      requirement: initial.manifest.requirement!, deliveryOrigin: { feature: initial.manifest.feature, run_id: initial.manifest.run_id } });
    const runId = child.manifest.run_id;
    const ledger = path.join(child.runDir, 'events.jsonl');
    const events = loadAuthoritativeEvents(ledger);
    const control = ensureRunControl(child.runDir, runId);
    const owner = casAcquireRunOwner(child.runDir, runId, control.current_epoch, { kind: 'process', owner_id: 'device-runner', pid: process.pid });
    assert(owner.ok);
    const execute = (overrides?: Partial<Parameters<typeof runWorkUnitTool>[0]>) => runWorkUnitTool({
      projectRoot: f.root, frameworkRoot: framework, runId, feature: f.feature, runDir: child.runDir,
      originRequest: path.relative(f.root, request.requestFile).replace(/\\/g, '/'),
      targets: [target], allowed: ['testing'], candidate: captureWorkUnitCandidate(f.root, f.feature, runId),
      invokeId: 'independent-testing', tool: { operation: 'testing', device_plan: plan }, visualEnv: {},
      history: () => events,
      emit(event) {
        fs.appendFileSync(ledger, JSON.stringify({ ...event, owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch }) + '\n');
        events.splice(0, events.length, ...loadAuthoritativeEvents(ledger));
      },
      ...overrides,
    });
    await run({ root: f.root, framework, events, execute });
  } finally {
    if (previousTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
    else process.env.MAISON_GOAL_CHECKPOINT_DIR = previousTrust;
    clearFrameworkConfigCache();
    assert.equal(path.dirname(f.root), fs.realpathSync(os.tmpdir()));
    const dependencies = path.join(framework, 'harness/node_modules');
    if (fs.lstatSync(dependencies, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(dependencies);
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

export function runAll() {
  return runUnitCasesAsync([
    { name: 'current package trace proves that the new balance persists, and the wrong package refutes the same assertion', run: () => withDeviceTool(async f => {
      const first = await f.execute();
      const checks = (result: typeof first) => {
        const file = result.evidence.find(row => row.path.endsWith('/script-report.json'));
        return file ? JSON.parse(fs.readFileSync(path.join(f.root, file.path), 'utf8')).checks : [];
      };
      assert(first.successful && first.executed, JSON.stringify({ detail: first.detail, checks: checks(first).map(({ id, status, details }: Record<string, string>) => ({ id, status, details })) }));
      assert.deepEqual(first.binding?.artifacts?.map(file => file.path), [packagePath]);
      assert.equal(first.observations?.length, 1);
      const trace = (report: typeof first) => JSON.parse(fs.readFileSync(path.join(f.root, report.observations![0].path), 'utf8'));
      assert.deepEqual(trace(first).steps, [{ action: 'Submit', balance: 42 }, { action: 'Reopen', balance: 42 }]);
      assert.deepEqual(await f.execute(), first);
      assert.equal(f.events.filter(event => event.type === 'harness_start').length, 1);
      fs.writeFileSync(path.join(f.root, packagePath), '41\n');
      assert(!workUnitToolCurrent(f.root, f.framework, first), 'a replaced package cannot inherit the first trace');
      const wrong = await f.execute();
      assert(wrong.executed && wrong.conclusive_failure && !wrong.successful, wrong.detail);
      assert.equal(trace(wrong).steps[1].balance, 41);
      assert.notEqual(wrong.invoke_id, first.invoke_id);
      assert.equal(f.events.filter(event => event.type === 'harness_start').length, 2);
      const unbound = await f.execute({ invokeId: 'independent-testing-unbound', visualEnv: { MAISON_FIXTURE_DEVICE_WRONG_DIGEST: '1' } });
      assert.equal(trace(unbound).steps[1].balance, 41);
      assert(!unbound.binding && !unbound.executed && !unbound.successful && !unbound.conclusive_failure,
        'the behavioral failure came from a trace with an unverified package identity');
    }) },
    { name: 'an unavailable device provider cannot claim execution or a behavioral failure', run: () => withDeviceTool(async f => {
      const result = await f.execute();
      assert.equal(result.executed, false, result.detail);
      assert.equal(result.successful, false);
      assert(!result.conclusive_failure);
      const report = result.evidence.find(file => file.path.endsWith('/script-report.json'));
      assert(report, result.detail);
      const checks: Array<{ id: string; status: string }> = JSON.parse(fs.readFileSync(path.join(f.root, report.path), 'utf8')).checks;
      assert(checks.some(check => check.id === 'request_provider_unavailable'), JSON.stringify(checks.map(check => [check.id, check.status])));
    }, 'unavailable') },
    { name: 'excluded testing, cancellation and destructive device steps issue no tool invocation', run: () => withDeviceTool(async f => {
      const excluded = await f.execute({ allowed: [] });
      assert.match(excluded.detail, /未授权/);
      const cancelled = await f.execute({ signal: AbortSignal.abort() });
      assert.match(cancelled.detail, /取消/);
      const destructive = await f.execute({ tool: { operation: 'testing', device_plan: plan.replace('{"back":{}}', '{"clear_app":{}}') } });
      assert.match(destructive.detail, /清除数据/);
      assert([excluded, cancelled, destructive].every(result => !result.executed));
      assert.equal(f.events.filter(event => event.type === 'harness_start').length, 0);
    }) },
  ]);
}
