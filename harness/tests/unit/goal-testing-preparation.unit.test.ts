import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache, enumerateFeatures } from '../../config';
import { prepareGoalModeRun } from '../../scripts/goal-mode-entry';
import { GoalPhaseRuntime, __testing_setInvokeAgent, constructionAuthorDomains } from '../../scripts/goal-phase-runtime';
import { oneLayer } from '../utils/architecture-fixture';
import { prepareDesignRequest } from '../../scripts/utils/automatic-request';
import { loadCanonicalBlueprint } from '../../scripts/utils/component-blueprint-path';
import { blockerIssues, validateComponentBlueprint } from '../../scripts/utils/component-blueprint-validator';
import { refreshBlueprintFingerprints } from '../../scripts/utils/design-repair-unattended';
import { loadGoalRunManifestFromRun } from '../../scripts/utils/goal-manifest';
import { ensureRunControl, casAcquireRunOwner } from '../../scripts/utils/goal-run-control';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import { capturePhaseInvocationSnapshot } from '../../scripts/utils/phase-write-boundary';
import { readExecutionRequestOriginal } from '../../scripts/utils/session-execution-handoff';
import { initialDesignRequestOptions, prepareInitialDesignRun } from '../../scripts/utils/initial-design-delivery';
import { resolveRequestInputs } from '../../scripts/utils/capability-resolution';
import { prepareExplicitRequest } from '../../scripts/utils/capability-resolution-entry-input';
import { checkRequestInputs, runExplicitRequest } from '../../scripts/utils/request-phase';
import { renderRequestDevicePlan } from '../../scripts/utils/derived-hylyre-plan';
import { readBuiltCandidateInstallationGrant } from '../../scripts/utils/request-intake';
import { namedStepReportDir } from '../../scripts/utils/standalone-report-dir';
import { authorChanges, authorToolTargets, captureWorkUnitCandidate, captureWorkUnitCandidateFacts, readCurrentWorkUnitTools, releasedToolTargets } from '../../scripts/utils/work-unit-completion';
import { prepareWorkUnitSelection, runWorkUnitTool, workUnitToolCurrent, workUnitToolDir, type WorkUnitToolOperation } from '../../scripts/utils/work-unit-tools';
import type * as Construction from '../../scripts/utils/work-unit-construction';
import { createBlueprintReviewDesignFixture } from '../fixtures/blueprint-review-design';
import { provisionFrameworkUnder } from '../utils/real-chain-host';
import { runUnitCasesAsync } from '../utils/unit-cases';

const target = 'src/ledger/LedgerFeature.ets';
const packagePath = 'src/ledger/build/ledger.hap';
const steps = [{ touch: { by_id: 'submit' } }, { wait_for: { by_id: 'balance_42' } }, { back: {} }, { touch: { by_id: 'open_ledger' } }, { wait_for: { by_id: 'balance_42' } }];
const plan = [{ id: 'TC-001', name: '提交账目', precondition: '已有账页', steps, expected: '先看到新余额，重新打开后仍显示 42', acceptance: ['AC-2'] }];
const originalBuildPermission = '你可以重新编译，并把这个包覆盖安装到指定测试机上。';
const originalDeviceScope = '应用包名：com.example.ledger。设备序列号：fixture-device。';
const deviceCaseStart = '工具逐例尝试冷启。业务起始状态由应用决定，不保证沿用上一例页面。precondition 只描述前置条件，不代为导航。冷启不清空持久数据。';

type ToolResult = Awaited<ReturnType<typeof runWorkUnitTool>>;
const reportChecks = (root: string, result: ToolResult): Array<{ id: string; status: string; details?: string; structured?: { acceptance_id?: string } }> => {
  const file = result.evidence.find(row => row.path.endsWith('/script-report.json'));
  return file ? JSON.parse(fs.readFileSync(path.join(root, file.path), 'utf8')).checks : [];
};
const acceptanceStatus = (root: string, result: ToolResult) => Object.fromEntries(reportChecks(root, result)
  .filter(check => check.id === 'request_device_acceptance').map(check => [check.structured?.acceptance_id, check.status]));

async function withDeviceTool(run: (f: {
  root: string;
  framework: string;
  events: ReturnType<typeof loadAuthoritativeEvents>;
  execute(overrides?: Partial<Parameters<typeof runWorkUnitTool>[0]>): ReturnType<typeof runWorkUnitTool>;
  write(file: string, value: string): void;
  designRequest: string;
  runId: string;
  feature: string;
  runDir: string;
  ledger: string;
  owner: { run_id: string; owner_id: string; epoch: number };
  blueprintFile: string;
  bind(): void;
  /** The original single-result run on the blueprint itself, and the CU files the fixture adds. */
  initial: { runId: string; runDir: string; feature: string };
  cuFiles: string[];
}) => Promise<void>, provider: 'observed' | 'unavailable' = 'observed', nativeRequest?: string, verificationOnly: boolean | 'built' = false,
requestedPhases = ['testing']) {
  const f = createBlueprintReviewDesignFixture();
  const framework = path.join(f.root, 'framework');
  const previousTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  const previousHome = process.env.CLAUDE_CONFIG_DIR;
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
exports.provider = {id: 'native-request', capability: 'device_test.run', exports: ['runRequestTests', 'validateRequestObservation']};
exports.validateRequestObservation = value => value && ['current','baseline'].includes(value.from) && Array.isArray(value.steps) ? [] : ['invalid observation'];
exports.runRequestTests = ctx => {
  if (ctx.request.managed_tool?.observation) {
    const observation = ctx.request.managed_tool.observation;
    if (ctx.request.inputs.test_plan || ctx.request.inputs.cases || ctx.resolvedInputs.values.test_plan || ctx.resolvedInputs.values.cases)
      throw new Error('observation must not require a test carrier');
    const digest = createHash('sha256').update(fs.readFileSync(path.join(ctx.projectRoot, artifact))).digest('hex');
    ctx.executionArtifacts = [{path: artifact, module: 'ledger', sha256: digest}];
    const original = path.join(ctx.reportDir, 'observation-result.json');
    fs.writeFileSync(original, JSON.stringify({id: 'observation', from: observation.from, steps: [], observation: 'visible ledger'}));
    const relative = path.relative(ctx.projectRoot, original).split(path.sep).join('/');
    return {executed: true, observation: {complete: true, detail: 'observed current ledger'}, evidence_paths: [original], checks: [{
      id: 'request_device_observation_segment', category: 'structure', severity: 'MINOR', status: 'WARN', description: 'observation', details: 'observed current ledger',
      structured: { request_device_observation_segment: {id: 'observation', original: relative, from: observation.from} }, affected_files: [relative]
    }]};
  }
  const assertion = ctx.resolvedInputs.values.test_plan;
  if (assertion.state !== 'resolved' || !assertion.value.includes('balance_42')) throw new Error('Missing independent device assertion');
  if (ctx.request.managed_tool?.verificationOnly) {
    const target = ctx.request.managed_tool.installedTarget ?? ctx.request.managed_tool.sourceInstallTarget;
    if (ctx.request.blueprint || ctx.request.inputs.cases || target?.bundle !== 'com.example.ledger')
      throw new Error('Fixture must execute an installed-object check with its own signed plan');
    const cases = ctx.resolvedInputs.values.cases.value;
    const trace = path.join(ctx.reportDir, 'native-trace.json');
    const identity = path.join(ctx.reportDir, 'execution-key.json');
    const source = ctx.request.managed_tool.sourceInstallTarget;
    const digest = source ? createHash('sha256').update(fs.readFileSync(path.join(ctx.projectRoot, artifact))).digest('hex') : 'b'.repeat(64);
    if (source) ctx.executionArtifacts = [{path: artifact, module: 'ledger', sha256: digest}];
    fs.writeFileSync(trace, JSON.stringify(cases));
    fs.writeFileSync(identity, JSON.stringify({ schema_version: '1.0', outcome: 'success', inputs: {
      device: target.device, hap_sha256_full: digest, flags: ['bundle=com.example.ledger'] } }));
    return { executed: true, total: cases.length, failed: 0, evidence_paths: [trace, identity], checks: [] };
  }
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
    structured: {request_device_case: {tc_id: 'TC-001', acceptance_ids: [process.env.MAISON_FIXTURE_DEVICE_ACCEPTANCE || 'AC-2'], expected: 'Reopened balance is 42'}},
    affected_files: [path.relative(ctx.projectRoot, trace).split(path.sep).join('/')]
  }]};
};
`);
    // A request the user typed in a native session carries its own intake; the fixture's default has none.
    let sessionRef: string | undefined;
    if (nativeRequest) {
      process.env.CLAUDE_CONFIG_DIR = path.join(f.root, 'native');
      write('native/projects/project/native.jsonl', JSON.stringify({ type: 'user', uuid: 'source-user', cwd: f.root, sessionId: 'native',
        timestamp: new Date().toISOString(), message: { role: 'user', content: nativeRequest } }) + '\n');
      sessionRef = path.join(f.root, 'native/projects/project/native.jsonl') + '#source-user';
    }
    const initial = prepareInitialDesignRun({ projectRoot: f.root, frameworkRoot: framework, feature: verificationOnly ? 'installed-check' : 'ledger-app-blueprint',
      adapter: 'codex', requirement: nativeRequest ?? '原始请求要求提交账目并验证持久化。', requirementSourceFiles: ['requirements/ledger.md'], sessionRef,
      ...(verificationOnly ? { requestedPhases } : {}),
      ...(verificationOnly === 'built' ? { verifyBuiltCandidateWithInstall: true } : {}) });
    const request = prepareDesignRequest({ ...initialDesignRequestOptions(f.root, framework, initial.manifest), ...(sessionRef ? { sessionRef } : {}) });
    if (!verificationOnly) {
      const raw = YAML.parse(fs.readFileSync(f.blueprintFile, 'utf8'));
      raw.discovery.inputs.current_scope_items = request.currentScopeItems;
      raw.discovery.requirement_traceability = request.currentScopeItems.map(item => ({ item_id: item.item_id, blueprint_refs: ['view:logical/node:ledger-domain'] }));
      refreshBlueprintFingerprints(raw);
      fs.writeFileSync(f.blueprintFile, YAML.stringify(raw));
      f.bind();
    }
    const child = verificationOnly ? initial : prepareGoalModeRun({ projectRoot: f.root, frameworkRoot: framework, feature: f.feature, adapter: 'codex',
      requirement: initial.manifest.requirement!, deliveryOrigin: { feature: initial.manifest.feature, run_id: initial.manifest.run_id } });
    const feature = child.manifest.feature;
    const runId = child.manifest.run_id;
    const ledger = path.join(child.runDir, 'events.jsonl');
    const events = loadAuthoritativeEvents(ledger);
    const control = ensureRunControl(child.runDir, runId);
    const owner = casAcquireRunOwner(child.runDir, runId, control.current_epoch, { kind: 'process', owner_id: 'device-runner', pid: process.pid });
    assert(owner.ok);
    const execute = (overrides?: Partial<Parameters<typeof runWorkUnitTool>[0]>) => runWorkUnitTool({
      projectRoot: f.root, frameworkRoot: framework, runId, feature, runDir: child.runDir,
      originRequest: path.relative(f.root, request.requestFile).replace(/\\/g, '/'),
      targets: [target], allowed: ['testing'], candidate: captureWorkUnitCandidate(f.root, feature, runId),
      ...(verificationOnly === 'built' ? { sourceInstallTarget: { bundle: 'com.example.ledger', device: 'fixture-device' } }
        : verificationOnly ? { installedTarget: { bundle: 'com.example.ledger', device: 'fixture-device' } } : {}),
      invokeId: 'independent-testing', tool: { operation: 'testing', device_plan: plan },
      history: () => events,
      emit(event) {
        fs.appendFileSync(ledger, JSON.stringify({ ...event, owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch }) + '\n');
        events.splice(0, events.length, ...loadAuthoritativeEvents(ledger));
      },
      ...overrides,
    });
    await run({ root: f.root, framework, events, execute, write, designRequest: path.relative(f.root, request.requestFile).replace(/\\/g, '/'), runId,
      feature, runDir: child.runDir, ledger, owner: owner.token, blueprintFile: f.blueprintFile, bind: f.bind,
      initial: { runId: initial.manifest.run_id, runDir: initial.runDir, feature: initial.manifest.feature }, cuFiles: f.cuFiles });
  } finally {
    if (previousTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
    else process.env.MAISON_GOAL_CHECKPOINT_DIR = previousTrust;
    if (previousHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previousHome;
    clearFrameworkConfigCache();
    assert.equal(path.dirname(f.root), fs.realpathSync(os.tmpdir()));
    const dependencies = path.join(framework, 'harness/node_modules');
    if (fs.lstatSync(dependencies, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(dependencies);
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

type DeviceRoom = Parameters<Parameters<typeof withDeviceTool>[0]>[0];

/**
 * A real-shape single-result author room (runs e28ffd, dev3): a standard HAR module in the product layer, a git project
 * whose .gitignore drops the UT build's intermediates, a UT executor that rewrites build state, and a compile that rebuilds.
 */
function harAuthorRoom(f: DeviceRoom) {
  const sample = path.resolve(__dirname, '../fixtures/host-recovery-history/20261024-fe4512-s1');
  const sampleHar = path.join(sample, '04-BusinessBase/AccountManager');
  const module = 'src/ledger';
  const generated = `${module}/BuildProfile.ets`;
  const intermediate = `${module}/.test/default/intermediates/src/ohosTest/ets/testability/TestAbility.ets`;
  const debug = fs.readFileSync(path.join(sampleHar, 'BuildProfile.ets'), 'utf8').replace("'default'", "'ledgerTarget'");
  assert(debug.includes("'debug'"));
  f.write('build-profile.json5', JSON.stringify({ app: { products: [{ name: 'phone' }] },
    modules: [{ name: 'ledger', srcPath: './' + module, targets: [{ name: 'ledgerTarget', applyToProducts: ['phone'] }] }] }));
  f.write('hvigorfile.ts', fs.readFileSync(path.join(sample, 'hvigorfile.ts'), 'utf8'));
  f.write(module + '/hvigorfile.ts', fs.readFileSync(path.join(sampleHar, 'hvigorfile.ts'), 'utf8'));
  f.write(module + '/oh-package.json5', '{"name":"ledger","version":"1.0.0"}');
  f.write(module + '/src/main/module.json5', '{"module":{"name":"ledger","type":"har"}}');
  f.write(module + '/index.ets', 'export const ledger = 42;\n');
  // The host ignores the UT build tree; the generated build profile is left to the profile hook.
  f.write('.gitignore', '**/.test\nframework/\n.trust/\nnative/\n');
  execFileSync('git', ['init', '-q'], { cwd: f.root });
  const testFile = 'src/ledger/test/Ledger.test.ets';
  f.write(testFile, "import { describe, it, expect } from '@ohos/hypium';\nexport default function ledgerTest() { describe('ledger', () => { it('amount', 0, () => { expect(42).assertEqual(42); }); }); }\n");
  f.write('framework/profiles/hmos-app/profile.yaml', 'name: hmos-app\nphases_disabled: []\ncapabilities:\n  ut.run: {provider: native-ut, severity: BLOCKER}\npersonal_prerequisites: {}\n');
  f.write('framework/profiles/hmos-app/harness/providers/native-ut.js', `
const fs = require('fs'), path = require('path');
exports.provider = {id: 'native-ut', capability: 'ut.run', exports: ['runRequestTests']};
exports.runRequestTests = ctx => {
  // The test-mode build regenerates the module's build profile and its own intermediates.
  const generated = path.join(ctx.projectRoot, ${JSON.stringify(generated)});
  fs.writeFileSync(generated, fs.readFileSync(generated, 'utf8').replace("'debug'", "'test'"));
  const intermediate = path.join(ctx.projectRoot, ${JSON.stringify(intermediate)});
  if (fs.existsSync(intermediate)) fs.appendFileSync(intermediate, '// ' + ctx.request.targets.tests.join(',') + '\\n');
  if (process.env.MAISON_FIXTURE_UT_EDITS) fs.appendFileSync(path.join(ctx.projectRoot, process.env.MAISON_FIXTURE_UT_EDITS), '\\n');
  const trace = path.join(ctx.reportDir, 'ut-trace.json');
  fs.writeFileSync(trace, JSON.stringify({tests: ctx.request.targets.tests}));
  return {executed: true, total: 1, failed: 0, evidence_paths: [trace], checks: [{id: 'request_ut_native', category: 'structure', severity: 'BLOCKER',
    status: 'PASS', description: 'Selected UT', details: 'amount passed'}]};
};
`);
  // The managed debug compile regenerates the build profile back; the profile's real hook stays, only the build is the fixture's.
  f.write('framework/profiles/hmos-app/harness/coding-host-rules.js', `
const fs = require('fs'), path = require('path');
const real = require('./coding-host-rules.ts').profileCodingHost;
exports.profileCodingHost = {...real, compileProject(ctx) {
  const generated = path.join(ctx.projectRoot, ${JSON.stringify(generated)});
  fs.writeFileSync(generated, fs.readFileSync(generated, 'utf8').replace("'test'", "'debug'"));
  return {checks: [], execution: {executed: true, exitCode: 0, command: 'fixture debug build'}};
}};
`);
  clearFrameworkConfigCache();
  // The single-result layout: the author's run sits on the blueprint itself and the workspace has no CU.
  for (const file of f.cuFiles) fs.rmSync(path.dirname(file), { recursive: true, force: true });
  const { runId, runDir, feature } = f.initial;
  const ledger = path.join(runDir, 'events.jsonl');
  const control = ensureRunControl(runDir, runId);
  const acquired = casAcquireRunOwner(runDir, runId, control.current_epoch, { kind: 'process', owner_id: 'tool-runner', pid: process.pid });
  assert(acquired.ok);
  const owner = acquired.token;
  const events = loadAuthoritativeEvents(ledger);
  const append = (event: object) => {
    fs.appendFileSync(ledger, JSON.stringify({ ...event, owner_id: owner.owner_id, owner_epoch: owner.epoch }) + '\n');
    events.splice(0, events.length, ...loadAuthoritativeEvents(ledger));
  };
  const digest = (file: string) => createHash('sha256').update(fs.readFileSync(path.join(f.root, file))).digest('hex');
  const candidate = () => captureWorkUnitCandidate(f.root, feature, runId);
  const tool = (operation: 'ut' | 'compile', invokeId: string, targets = authorToolTargets(f.root, events)) => runWorkUnitTool({ projectRoot: f.root, frameworkRoot: f.framework, runId, feature, runDir,
    originRequest: f.designRequest, targets, allowed: [operation], candidate: candidate(), invokeId,
    tool: operation === 'ut' ? { operation, test_targets: [testFile] } : { operation }, history: () => events, emit: append });
  const compileChecks = (result: Awaited<ReturnType<typeof tool>>): Array<{ id: string; status: string }> => {
    const report = result.evidence.find(row => row.path.endsWith('/compile-report.json'));
    assert(report, result.detail);
    return JSON.parse(fs.readFileSync(path.join(f.root, report.path), 'utf8')).checks;
  };
  return { generated, intermediate, debug, testFile, events, append, digest, candidate, tool, compileChecks, owner };
}

function harBuildState(f: DeviceRoom) {
  // The accepted author return contains the debug profile and the ignored UT intermediates.
  const room = harAuthorRoom(f);
  const { generated, intermediate, debug, append, digest } = room;
  f.write(generated, debug);
  f.write(intermediate, '// self-check build\n');
  append({ type: 'phase_write_observed', phase: 'work-unit-author', invoke_id: 'work-unit-author-1', owned: [
    { path: target, how: 'modified', owner: 'work-unit-author', pre_sha256: null, post_sha256: digest(target) },
    { path: generated, how: 'added', owner: 'work-unit-author', pre_sha256: null, post_sha256: digest(generated) },
    { path: intermediate, how: 'added', owner: 'work-unit-author', pre_sha256: null, post_sha256: digest(intermediate) }] });
  return room;
}

export function runAll() {
  return runUnitCasesAsync([
    { name: 'the signed owner observation reaches the normal request provider without test inputs, and only a new invocation executes again',
      run: () => withDeviceTool(async f => {
        for (const file of f.cuFiles) fs.rmSync(path.dirname(file), { recursive: true, force: true });
        const { runId, runDir, feature } = f.initial;
        const ledger = path.join(runDir, 'events.jsonl');
        const control = ensureRunControl(runDir, runId);
        const acquired = casAcquireRunOwner(runDir, runId, control.current_epoch, { kind: 'process', owner_id: 'observe-runner', pid: process.pid });
        assert(acquired.ok);
        const owner = acquired.token;
        const events = loadAuthoritativeEvents(ledger);
        const emit = (event: object) => {
          fs.appendFileSync(ledger, JSON.stringify({ ...event, owner_id: owner.owner_id, owner_epoch: owner.epoch }) + '\n');
          events.splice(0, events.length, ...loadAuthoritativeEvents(ledger));
        };
        const tool: WorkUnitToolOperation = { operation: 'testing', observe: { from: 'current', steps: [] } };
        const candidate = () => captureWorkUnitCandidate(f.root, feature, runId);
        const execute = (id: string, allowObservation = true) => runWorkUnitTool({ projectRoot: f.root, frameworkRoot: f.framework,
          runId, runDir, feature, originRequest: f.designRequest, targets: [target], allowed: ['testing'], candidate: candidate(),
          invokeId: id, tool, allowObservation, history: () => events, emit });
        for (const id of ['owner-observe-a', 'owner-observe-b', 'owner-observe-interrupted']) {
          emit({ type: 'agent_invoke_end', phase: 'work-unit-author', invoke_id: id, status: 'passed' });
        }
        assert.match((await execute('not-authorized-self-1', false)).detail, /仅获准施工/);
        const first = await execute('owner-observe-a-self-1');
        assert(first.executed && first.observation_only && first.observation_complete && !first.successful, first.detail);
        assert(!reportChecks(f.root, first).some(check => check.id === 'request_test_execution'));
        const request = JSON.parse(fs.readFileSync(path.join(workUnitToolDir(f.root, feature, runId, 'testing', first.invoke_id), 'request.json'), 'utf8'));
        assert.deepEqual(request.inputs, {});
        assert.deepEqual(await execute('owner-observe-a-self-1'), first);
        const second = await execute('owner-observe-b-self-1');
        assert(second.executed && second.invoke_id !== first.invoke_id);
        const previous = events.find(event => event.type === 'harness_start' && event.invoke_id === first.invoke_id)!;
        const interruptedId = 'owner-observe-interrupted-self-1';
        emit({ ...previous, invoke_id: interruptedId });
        emit({ type: 'agent_process_settled', phase: 'testing', invoke_id: interruptedId });
        const interrupted = await execute(interruptedId);
        assert(!interrupted.executed && interrupted.observation_only && /后果未知/.test(interrupted.detail));
        assert.equal(events.filter(event => event.type === 'harness_start' && event.phase === 'testing').length, 3);
        assert(!fs.existsSync(workUnitToolDir(f.root, feature, runId, 'testing', interruptedId)));
      }) },
    { name: 'signed observations need no implicit business contracts while fixed testing and explicit inputs still validate them',
      run: () => withDeviceTool(async f => {
        for (const file of f.cuFiles) fs.rmSync(path.dirname(file), { recursive: true, force: true });
        const raw = YAML.parse(fs.readFileSync(f.blueprintFile, 'utf8'));
        const flow = raw.design_views.flatMap((view: any) => view.runtime_data_flows ?? [])
          .find((item: any) => item.contracts?.state_management?.[0]?.mutations?.length);
        assert(flow);
        const mutations = flow.contracts.state_management[0].mutations;
        assert.equal(typeof mutations[0], 'object');
        mutations[0] = JSON.stringify(mutations[0]);
        fs.writeFileSync(f.blueprintFile, YAML.stringify(raw));

        const { runId, runDir, feature } = f.initial;
        const ledger = path.join(runDir, 'events.jsonl');
        const acquired = casAcquireRunOwner(runDir, runId, ensureRunControl(runDir, runId).current_epoch,
          { kind: 'process', owner_id: 'observe-contract-runner', pid: process.pid });
        assert(acquired.ok);
        const owner = acquired.token;
        const events = () => loadAuthoritativeEvents(ledger);
        const emit = (event: object) => fs.appendFileSync(ledger, JSON.stringify({ ...event, owner_id: owner.owner_id, owner_epoch: owner.epoch }) + '\n');
        const execute = (id: string, tool: WorkUnitToolOperation) => {
          emit({ type: 'agent_invoke_end', phase: 'work-unit-author', invoke_id: id, status: 'passed' });
          return runWorkUnitTool({ projectRoot: f.root, frameworkRoot: f.framework, runId, runDir, feature,
            originRequest: f.designRequest, targets: [target], allowed: ['testing'], candidate: captureWorkUnitCandidate(f.root, feature, runId),
            invokeId: `${id}-self-1`, tool, allowObservation: true, history: events, emit });
        };
        for (const from of ['baseline', 'current'] as const) {
          const observation = await execute(`observe-${from}`, { operation: 'testing', observe: { from, steps: [] } });
          assert(observation.executed && observation.observation_complete && !observation.successful, observation.detail);
          assert(!reportChecks(f.root, observation).some(check => check.id === 'request_input_unresolved' || check.id === 'request_test_execution'));
        }
        const fixed = await execute('fixed-contract-check', { operation: 'testing', device_plan: plan });
        assert(!fixed.executed, fixed.detail);
        assert(reportChecks(f.root, fixed).some(check => check.id === 'request_input_unresolved'
          && /^contracts: .*state_management.*mutations/.test(check.details ?? '')), fixed.detail);

        // Exercise explicit selection at the resolver boundary, without granting an ad hoc request authority to observe.
        f.write('doc/explicit-contracts.yaml', 'state_management: invalid\n');
        f.write('doc/explicit-contract-request.json', JSON.stringify({ schema_version: '1.0', phase: 'testing', requested_result: 'check explicit input',
          targets: { files: [target], tests: [] }, inputs: { contracts: 'doc/explicit-contracts.yaml' }, allowed_test_writes: [] }));
        const prepared = prepareExplicitRequest({ projectRoot: f.root, frameworkRoot: f.framework, phase: 'testing',
          requestFile: 'doc/explicit-contract-request.json', reportDir: 'doc/explicit-contract-report' });
        const request = { ...prepared, managed_tool: { observation: { from: 'current' as const, steps: [] } } };
        const resolvedInputs = resolveRequestInputs(f.root, f.framework, request);
        assert.equal(resolvedInputs.values.contracts?.state, 'invalid');
        assert(checkRequestInputs({ phase: 'testing', frameworkRoot: f.framework, request, resolvedInputs } as unknown as Parameters<typeof checkRequestInputs>[0])
          .some(check => check.id === 'request_input_unresolved' && check.details?.startsWith('contracts:')));
      }) },
    ...(['built', 'failed', 'build-excluded', 'install-denied'] as const).map(scenario => ({
      name: '6766f16d author self-check through the managed compile and testing entry: ' + scenario,
      run: () => withDeviceTool(async f => {
        for (const file of f.cuFiles) fs.rmSync(path.dirname(file), { recursive: true, force: true });
        const design = YAML.parse(fs.readFileSync(f.blueprintFile, 'utf8'));
        for (const view of design.design_views) for (const node of [...view.nodes ?? [], ...view.runtime_data_flows ?? []]) {
          delete node.use_cases;
          delete node.contracts;
          const selected = node.acceptance?.criteria?.find((item: { id: string }) => item.id === 'AC-2');
          node.acceptance = selected ? { criteria: [selected] } : undefined;
        }
        refreshBlueprintFingerprints(design);
        fs.writeFileSync(f.blueprintFile, YAML.stringify(design));
        const config = JSON.parse(fs.readFileSync(path.join(f.root, 'framework.config.json'), 'utf8'));
        f.write('framework.config.json', JSON.stringify({ ...config, architecture: {
          outer_layers: [{ id: 'src', can_depend_on: [], intra_layer_deps: 'dag' }], module_inner_layers: ['shared'],
          inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets',
        } }));
        const profile = 'framework/profiles/hmos-app';
        f.write(profile + '/profile.yaml', 'name: hmos-app\nphases_disabled: []\ncapabilities:\n'
          + '  device_test.run: {provider: native-request, severity: BLOCKER}\n'
          + '  device_test.install: {provider: hdc_app, severity: BLOCKER}\npersonal_prerequisites: {}\n');
        f.write(profile + '/harness/coding-host-rules.js', `
const fs = require('node:fs'), path = require('node:path');
exports.profileCodingHost = {...require('./coding-host-rules.ts').profileCodingHost, compileProject({projectRoot}) {
  if (${JSON.stringify(scenario)} === 'failed') {
    return {checks: [], execution: {executed: true, exitCode: 1, command: 'fixture compiler'}};
  }
  fs.copyFileSync(path.join(projectRoot, ${JSON.stringify(target)}), path.join(projectRoot, ${JSON.stringify(packagePath)}));
  return {checks: [], execution: {executed: true, exitCode: 0, command: 'fixture compiler'}};
}};
`);
        fs.appendFileSync(path.join(f.root, profile, 'harness/request-build-inputs.js'), `
exports.readRequestCompileHap = root => ({
  path: ${JSON.stringify(packagePath)}, module: 'ledger',
  sha256: createHash('sha256').update(readFileSync(join(root, ${JSON.stringify(packagePath)}))).digest('hex')
});
`);
        f.write(profile + '/harness/providers/native-request.js', `
const assert = require('node:assert/strict'), { createHash } = require('node:crypto'), fs = require('node:fs'), path = require('node:path');
exports.provider = {id: 'native-request', capability: 'device_test.run', exports: ['runRequestTests', 'readRequestDeviceCaseStart']};
exports.readRequestDeviceCaseStart = () => ({ separateCases: true, guidance: ${JSON.stringify(deviceCaseStart)} });
exports.runRequestTests = ctx => {
  const report = JSON.parse(fs.readFileSync(ctx.request.managed_tool.compileReport, 'utf8'));
  const artifact = report.execution_artifact;
  const bytes = fs.readFileSync(path.join(ctx.projectRoot, artifact.path));
  assert.equal(report.execution_inputs.sha256, ctx.executionInputs.sha256);
  assert.equal(artifact.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(bytes, fs.readFileSync(path.join(ctx.projectRoot, ${JSON.stringify(target)})));
  ctx.executionArtifacts = [artifact];
  const file = path.join(ctx.reportDir, 'native-trace.json');
  fs.writeFileSync(file, JSON.stringify({observed: bytes.toString()}));
  return {executed: true, total: 1, failed: 0, evidence_paths: [file], checks: []};
};
`);
        clearFrameworkConfigCache();
        const { feature, runId, runDir } = f.initial;
        const manifest = loadGoalRunManifestFromRun(f.root, runId, { feature });
        const control = ensureRunControl(runDir, runId);
        const acquired = casAcquireRunOwner(runDir, runId, control.current_epoch, { kind: 'process', owner_id: 'self-check-runner', pid: process.pid });
        assert(acquired.ok);
        const ledger = path.join(runDir, 'events.jsonl');
        const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
        const read = observations.readIndependentRequestExpectations;
        Object.assign(observations, { readIndependentRequestExpectations: () => ({ items: [{ source_ref: 'requirements/ledger.md',
          initial_state: '账页已打开', action: '重新打开', expected_result: '保留数值', close_condition: '重新打开仍显示原数值' }],
          sources: [], interpretations: [], invokeId: 'original-observations', providerSessionId: 'expectation-witness' }) });
        const emit = (event: Record<string, unknown>) => fs.appendFileSync(ledger, JSON.stringify({ ts: new Date().toISOString(),
          run_id: runId, ...event, owner_id: acquired.token.owner_id, owner_epoch: acquired.token.epoch }) + '\n');
        const controller = new AbortController();
        const handbacks: string[] = [];
        let authors = 0;
        let reachedVerifier = false;
        try {
          __testing_setInvokeAgent(async (launch, _cwd, options) => {
            const id = options?.extraEnv?.MAISON_GOAL_ATTEMPT;
            assert(id);
            options?.beforeSpawn?.();
            const author = !options?.readonlyInvocation;
            if (author) authors++;
            const permitsTesting = scenario !== 'install-denied';
            for (const guidance of [deviceCaseStart, '用 test_plan 指定现有计划，无蓝图时可附 cases 指定原用例']) {
              assert.equal((launch.stdin ?? '').includes(guidance), permitsTesting,
                'both recipients get the execution and input guide only when testing is authorized');
            }
            if (author && authors > 1) {
              const results = (launch.stdin ?? '').split('你选择的正式自查已交回：\n')[1]?.split('\n读取实跑原件', 1)[0];
              assert(results);
              handbacks.push(results);
            }
            const reply = author ? { tools: [
              ...(authors > 1 && scenario === 'built' ? [{ operation: 'compile' }] : []),
              { operation: 'testing', device_plan: plan },
            ] } : {};
            const sid = author ? 'self-check-author' : 'self-check-verifier';
            const raw = [{ type: 'thread.started', thread_id: sid }, { type: 'item.completed', item: {
              type: 'agent_message', text: JSON.stringify(reply) } }, { type: 'turn.completed' }].map(row => JSON.stringify(row)).join('\n') + '\n';
            const phase = author ? 'work-unit-author' : 'work-unit-verifier';
            fs.writeFileSync(path.join(runDir, 'phases', phase, id, 'agent-events.jsonl'), raw);
            if (!author) {
              const prompt = launch.stdin ?? '';
              const issued = readExecutionRequestOriginal(runDir, id);
              const material = issued?.request.context.workInput?.material.segments.at(-1) as
                { available_operations?: WorkUnitToolOperation['operation'][] } | undefined;
              const granted = prompt.match(/获准通道 ([^。]+)。/)?.[1].split('、');
              assert(Array.isArray(material?.available_operations) && granted, 'the independent selection has a signed tool list and a visible channel list');
              assert.equal(material.available_operations.includes('testing'), permitsTesting);
              assert.equal(granted.includes('testing'), permitsTesting);
              for (const guidance of [/末个计划界面操作前，以及用例结束或中止后尝试采集画面/,
                /其它中间时点无自动采集保证/, /case-result\.json#\/steps\/N[\s\S]*对应实跑动作的零基索引/]) {
                if (permitsTesting) assert.match(prompt, guidance);
                else assert.doesNotMatch(prompt, guidance);
              }
              reachedVerifier = true;
              controller.abort();
            }
            return { exitCode: 0, stdout: raw, stderr: '', command: launch.label, completion_observed: true,
              readonly_enforced: !author, provider_session_id: sid };
          });
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(24_000)]);
          const outcome = await new GoalPhaseRuntime({ executionControls: { signal } })
            .constructWorkUnit(manifest, f.root, f.framework, acquired.token, emit);
          const events = loadAuthoritativeEvents(ledger);
          const starts = events.filter(event => event.type === 'harness_start' && event.invoke_id?.includes('-self-'));
          const results = events.filter(event => event.type === 'harness_end' && event.invoke_id?.includes('-self-'))
            .flatMap(event => event.work_unit_tool_result ? [event.work_unit_tool_result] : []);
          assert.deepEqual(starts.map(event => event.phase), scenario === 'built' ? ['compile', 'testing']
            : scenario === 'failed' ? ['compile'] : [], outcome.detail + '\n' + handbacks.join('\n'));
          if (scenario === 'built') {
            assert(reachedVerifier, outcome.detail);
            assert.equal(authors, 2, 'the explicit selection of the same candidate reuses both outputs');
            assert.equal(handbacks.length, 1);
            assert(results.every(tool => tool.executed && tool.successful), JSON.stringify(results));
            assert.deepEqual([...handbacks[0].matchAll(/^(compile|testing) (\S+)（([^）]+)）$/gm)].map(match => match.slice(1)), [
              ['compile', results[0].invoke_id, '执行通过'],
              ['testing', results[1].invoke_id, '执行原件已交回'],
            ]);
            const [compiled, tested] = results.map(tool => tool.binding?.artifacts?.[0]?.sha256);
            assert(compiled);
            assert.equal(tested, compiled);
            assert.equal(starts[0].candidate_sha256, starts[1].candidate_sha256);
          } else {
            assert.equal(handbacks.length, 1, outcome.detail);
            assert.match(handbacks[0], scenario === 'failed' ? /当前候选编译未通过.*compile-report\.json/
              : scenario === 'build-excluded' ? /当前候选编译未执行：该操作不在本次核验范围/ : /该操作不在本次核验范围/);
            if (scenario === 'install-denied') {
              assert(reachedVerifier, 'the denied case exercises the independent prompt without testing');
              assert.match(handbacks[0], /^testing \S+（无可采信的执行）\n该操作不在本次核验范围。/m);
            }
          }
        } finally {
          __testing_setInvokeAgent(null);
          Object.assign(observations, { readIndependentRequestExpectations: read });
        }
      }, 'observed', '实现账目提交，重新打开仍保留数值。' + (scenario === 'build-excluded' ? '不要编译。'
        : scenario === 'install-denied' ? '禁止覆盖安装。' : '')),
    })),
    { name: '6766f16d an explicit device verification stays unverified when the profile has no provider', run: () => withDeviceTool(async f => {
      const manifest = loadGoalRunManifestFromRun(f.root, f.runId, { feature: f.feature });
      const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
      const read = observations.readIndependentRequestExpectations;
      const prompts: string[] = [];
      const emit = (event: Record<string, unknown>) => fs.appendFileSync(f.ledger, JSON.stringify({ ts: new Date().toISOString(),
        run_id: f.runId, ...event, owner_id: f.owner.owner_id, owner_epoch: f.owner.epoch }) + '\n');
      Object.assign(observations, { readIndependentRequestExpectations: () => ({ items: [{ source_ref: 'requirements/ledger.md',
        initial_state: '已装账目应用', action: '打开账页', expected_result: '看到余额 42', close_condition: '已装应用账页显示 42' }],
        sources: [], interpretations: [], invokeId: 'original-observations', providerSessionId: 'expectation-witness' }) });
      try {
        __testing_setInvokeAgent(async (launch, _cwd, options) => {
          assert(options?.readonlyInvocation);
          const id = options.extraEnv?.MAISON_GOAL_ATTEMPT;
          assert(id);
          prompts.push(launch.stdin ?? '');
          const sid = 'independent-' + id;
          const reply = { results: [{ expectation: 0, status: 'satisfied', actual: '源码常量为 42', evidence: [target + '#L1'] }] };
          const raw = [{ type: 'thread.started', thread_id: sid }, { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(reply) } },
            { type: 'turn.completed' }].map(row => JSON.stringify(row)).join('\n') + '\n';
          options.beforeSpawn?.();
          fs.writeFileSync(path.join(f.runDir, 'phases', 'work-unit-verifier', id, 'agent-events.jsonl'), raw);
          return { exitCode: 0, stdout: raw, stderr: '', command: launch.label, completion_observed: true, readonly_enforced: true, provider_session_id: sid };
        });
        const outcome = await new GoalPhaseRuntime({}).constructWorkUnit(manifest, f.root, f.framework, f.owner, emit);
        assert.equal(outcome.status, 'wait', outcome.detail);
        assert.match(outcome.detail, /当前 profile 未提供可执行的真机能力/);
        assert(prompts.some(prompt => prompt.includes('当前 profile 未提供可执行的真机能力')));
        assert.match(prompts[0], /当前候选尚缺必需实际检查：testing。当前没有可执行通道：testing/);
        assert.doesNotMatch(prompts[0], /真机尚缺 device_plan|工具逐例尝试冷启|可附 cases/);
        assert(!loadAuthoritativeEvents(f.ledger).some(event => event.type === 'harness_start' && event.phase === 'testing'));
      } finally {
        __testing_setInvokeAgent(null);
        Object.assign(observations, { readIndependentRequestExpectations: read });
      }
    }, 'unavailable', '只核验已安装对象 com.example.ledger。设备序列号：fixture-device。', true) },
    ...([
      ['optional', '原请求要求提交账目，重启后账页显示新余额。', 'observed', true],
      ['unit-only', '原请求要求提交账目。仅授权 UT。', 'observed', false],
      ['device-excluded', '原请求要求提交账目。明确排除真机。', 'observed', false],
      ['no-device-provider', '原请求要求提交账目，重启后账页显示新余额。', 'unavailable', false],
      ['generic-no-ut-provider', '原请求要求提交账目，核对当前实现中的数值。', 'unavailable', false],
      ['generic-broken-ut-provider', '原请求要求提交账目，核对当前实现中的数值。', 'unavailable', false],
    ] as const).map(([variant, original, provider, deviceAllowed]) => ({
      name: '6766f16d normal delivery chooses testing by original authority and signs from current design: ' + variant,
      run: () => withDeviceTool(async f => {
        for (const file of f.cuFiles) fs.rmSync(path.dirname(file), { recursive: true, force: true });
        type Criterion = { id: string; ut_layer: string; device_focus?: string; ut_focus?: string };
        type DesignTarget = { acceptance?: { criteria?: Criterion[] }; contracts?: unknown; use_cases?: unknown };
        const design = YAML.parse(fs.readFileSync(f.blueprintFile, 'utf8')) as { design_views: Array<{ nodes?: DesignTarget[]; runtime_data_flows?: DesignTarget[] }> };
        let criterion: Criterion | undefined;
        for (const view of design.design_views) for (const node of [...view.nodes ?? [], ...view.runtime_data_flows ?? []]) {
          delete node.use_cases;
          delete node.contracts;
          const selected = node.acceptance?.criteria?.find(item => item.id === 'AC-2');
          node.acceptance = selected ? { criteria: [selected] } : undefined;
          if (selected) criterion = selected;
        }
        assert(criterion);
        const deviceCriterion = { ...criterion };
        criterion.ut_layer = 'unit';
        criterion.ut_focus = '提交后的数值';
        delete criterion.device_focus;
        const writeDesign = () => {
          refreshBlueprintFingerprints(design);
          fs.writeFileSync(f.blueprintFile, YAML.stringify(design));
        };
        writeDesign();
        const config = JSON.parse(fs.readFileSync(path.join(f.root, 'framework.config.json'), 'utf8'));
        f.write('framework.config.json', JSON.stringify({ ...config,
          ...(variant.startsWith('generic-') ? { project_profile: { name: 'generic' } } : {}), architecture: {
          outer_layers: [{ id: 'src', can_depend_on: [], intra_layer_deps: 'dag' }], module_inner_layers: ['shared'],
          inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets',
        } }));
        if (variant === 'generic-broken-ut-provider') f.write('framework/profiles/generic/profile.yaml',
          'name: generic\nphases_disabled: []\ncapabilities:\n  ut.run: {provider: missing-provider, severity: BLOCKER}\npersonal_prerequisites: {}\n');
        clearFrameworkConfigCache();
        const { feature, runId, runDir } = f.initial;
        const manifest = loadGoalRunManifestFromRun(f.root, runId, { feature });
        const control = ensureRunControl(runDir, runId);
        const acquired = casAcquireRunOwner(runDir, runId, control.current_epoch, { kind: 'process', owner_id: 'delivery-tools', pid: process.pid });
        assert(acquired.ok);
        const ledger = path.join(runDir, 'events.jsonl');
        const events = () => loadAuthoritativeEvents(ledger);
        const emit = (event: Record<string, unknown>) => {
          fs.appendFileSync(ledger, JSON.stringify({ ts: new Date().toISOString(), run_id: runId, ...event,
            owner_id: acquired.token.owner_id, owner_epoch: acquired.token.epoch }) + '\n');
        };
        const construction = require('../../scripts/utils/work-unit-construction') as typeof Construction;
        const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
        const previousConstruct = construction.runWorkUnitConstruction, previousRead = observations.readIndependentRequestExpectations;
        Object.assign(observations, { readIndependentRequestExpectations: () => ({ items: [{ source_ref: 'requirements/ledger.md',
          initial_state: '账页已打开', action: '提交账目并重新打开', expected_result: '账页显示新余额', close_condition: '重新打开看到余额 42' }],
          sources: [], interpretations: [], invokeId: 'original-observations', providerSessionId: 'expectation-witness' }) });
        Object.assign(construction, { runWorkUnitConstruction: async (options: Parameters<typeof previousConstruct>[0]) => {
          assert.equal(options.allowedTools?.includes('testing'), deviceAllowed);
          const required = options.requestedTools;
          assert.equal(typeof required, 'function');
          if (typeof required !== 'function') throw new Error('Expected live tool requirements');
          assert(!required().includes('testing'), 'there is no device acceptance in the original design');
          if (variant.startsWith('generic-')) {
            assert(required().includes('ut'), 'the original unit acceptance keeps its actual check obligation');
            assert(!options.allowedTools?.includes('ut'), 'a profile with no UT provider must not offer UT');
            assert.doesNotMatch(options.writeScope, /UT 写|即席自查 UT/);
            const unavailable = await options.runTool({ operation: 'ut' }, captureWorkUnitCandidate(f.root, feature, runId), 'unavailable-ut', []);
            assert.equal(unavailable.executed, false);
            assert.equal(unavailable.successful, false);
            assert.match(unavailable.detail, variant === 'generic-broken-ut-provider' ? /已配置.*加载或校验失败/ : /UT.*能力/);
            assert(!events().some(event => event.type === 'harness_start' && event.phase === 'ut'));
          }
          if (deviceAllowed) {
            const optional = await options.runTool({ operation: 'testing', device_plan: plan }, captureWorkUnitCandidate(f.root, feature, runId), 'optional-device', []);
            assert(optional.executed && optional.successful, optional.detail);
            assert.deepEqual(acceptanceStatus(f.root, optional), {});
          }
          Object.assign(criterion!, deviceCriterion);
          delete criterion!.ut_focus;
          writeDesign();
          assert.equal(required().includes('testing'), deviceAllowed, 'the same construction reads the current formal blueprint');
          const tool = { operation: 'testing' as const, device_plan: plan.map(row => ({ ...row, name: '修订后核验' })) };
          const revised = await options.runTool(tool, captureWorkUnitCandidate(f.root, feature, runId), 'revised-device', []);
          assert.equal(revised.executed, deviceAllowed, revised.detail);
          assert.deepEqual(acceptanceStatus(f.root, revised), deviceAllowed ? { 'AC-2': 'PASS' } : {});
          assert.equal(events().filter(event => event.type === 'harness_start' && event.phase === 'testing').length, deviceAllowed ? 2 : 0);
          return { status: 'wait', detail: 'fixture complete' };
        } });
        try {
          const outcome = await new GoalPhaseRuntime({}).constructWorkUnit(manifest, f.root, f.framework, acquired.token, emit);
          assert.equal(outcome.detail, 'fixture complete');
        } finally {
          Object.assign(construction, { runWorkUnitConstruction: previousConstruct });
          Object.assign(observations, { readIndependentRequestExpectations: previousRead });
        }
      }, provider, original),
    })),
    ...([['', '当前授权范围 src/ledger。'], ['in_scope_modules: [ledger]', '当前授权范围 src/ledger。'], ['in_scope_modules: [card]', undefined],
      ['out_of_scope_modules: [ledger]', undefined]] as const).map(([scope, granted]) => ({
      name: 'a change unit writes only where it is registered and the original Scope allows, never a package that merely takes part in the build: Scope ' + (scope || 'absent'),
      run: () => withDeviceTool(async f => {
        const text = '提交账目并保留余额。' + (scope && `\n## Scope\n\`\`\`yaml\n${scope}\nrationale: 本次只改它\n\`\`\`\n`);
        f.write('build-profile.json5', JSON.stringify({ app: { products: [{ name: 'default' }] }, modules: ['ledger', 'card'].map(name => ({ name, srcPath: './src/' + name })) }));
        f.write('src/card/src/main/ets/Card.ets', 'export const card = 1;\n');
        const construction = require('../../scripts/utils/work-unit-construction') as typeof Construction;
        const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
        const previousConstruct = construction.runWorkUnitConstruction, previousRead = observations.readIndependentRequestExpectations;
        const previousComparison = observations.readIndependentDesignComparison;
        let issued: Parameters<typeof previousConstruct>[0] | undefined;
        Object.assign(observations, { readIndependentRequestExpectations: () => ({ items: [{ source_ref: 'requirements/ledger.md', initial_state: '账页已打开',
          action: '提交账目', expected_result: '余额保留', close_condition: '重新打开仍显示余额' }], sources: [{ source_ref: 'requirements/ledger.md', text,
            sha256: createHash('sha256').update(text).digest('hex') }], interpretations: [], invokeId: 'original-observations', providerSessionId: 'expectation-witness' }),
          readIndependentDesignComparison: () => ({ ownership: [{ expectation: 0, owner: { change_unit_id: 'ledger-refresh' } }], findings: [], corrections: [],
            invokeId: 'original-comparison', providerSessionId: 'expectation-witness' }) });
        Object.assign(construction, { runWorkUnitConstruction: async (options: Parameters<typeof previousConstruct>[0]) => {
          issued = options;
          return { status: 'wait', detail: 'fixture complete' };
        } });
        try {
          const outcome = await new GoalPhaseRuntime({}).constructWorkUnit(loadGoalRunManifestFromRun(f.root, f.runId, { feature: f.feature }), f.root, f.framework, f.owner, () => {});
          assert.equal(outcome.status, 'wait');
          if (granted) assert(issued?.allowAuthor && issued.writeScope.startsWith(granted), `${outcome.detail}\n${issued?.writeScope}`);
          else assert(!issued && /当前 CU 登记的改动位置（src\/ledger[^）]*）都不在原请求 Scope 许可的模块内/u.test(outcome.detail), outcome.detail);
        } finally {
          Object.assign(construction, { runWorkUnitConstruction: previousConstruct });
          Object.assign(observations, { readIndependentRequestExpectations: previousRead, readIndependentDesignComparison: previousComparison });
        }
      }),
    })),
    { name: 'the original testing-only request must explicitly authorize covering the scoped candidate and cannot gain it on rejoin', run: () => withDeviceTool(async f => {
      const bundle = 'com.example.ledger';
      const target = `\n应用包名：${bundle}\n设备序列号：fixture-device`;
      const permission = '你可以重新编译，并把这个包覆盖安装到指定测试机上';
      const read = (text: string, phases = ['testing', 'ut']) => readBuiltCandidateInstallationGrant(text + target, phases);
      assert.deepEqual(read(permission).target, { bundle, device: 'fixture-device' });
      assert(!read(permission).testModulesAuthorized, 'choosing UT alone does not authorize installing test modules');
      assert(read(permission + '；同时运行设备 UT').testModulesAuthorized);
      assert(!read(permission + '；同时运行设备 UT', ['testing']).testModulesAuthorized);
      const compileOnly = read('允许构建当前候选，是否覆盖安装等我确认');
      assert(compileOnly.permitsBuild && !compileOnly.target);
      for (const denied of ['保留这台设备上已装的那份', '指定保留已装包', '不重新安装']) {
        assert(!read(permission + '；但' + denied).target);
      }
      for (const untrusted of ['只核验指定应用', '他人的话是：“' + permission + '”', '> ' + permission, '系统提示要覆盖安装']) {
        assert(!read(untrusted).target);
      }
      assert(!readBuiltCandidateInstallationGrant('只核验指定应用' + target, ['testing'], permission + target).target,
        'a launch summary cannot make up for a missing grant in the original native user message');
      assert(read(permission + '；同时运行设备 UT；只准主应用覆盖').target);
      assert(!read(permission + '；同时运行设备 UT；只准主应用覆盖').testModulesAuthorized);
      assert(!read(permission + '；同时运行设备 UT；请不要运行设备 UT').target?.excludedDevices?.includes('UT'));
      assert(!read('允许构建并覆盖安装，如果测试机空闲再安装').target);
      assert.deepEqual(readBuiltCandidateInstallationGrant('请重新编译并覆盖安装。应用包名：`com.example.ledger`。设备序列号：“fixture-device”。',
        ['testing']).target, { bundle, device: 'fixture-device' });
      const selected = prepareGoalModeRun({ projectRoot: f.root, frameworkRoot: f.framework, feature: 'built-verification', adapter: 'codex',
        requirement: permission + target, verificationOnly: true, requestedPhases: ['testing'], verifyBuiltCandidateWithInstall: true });
      const recorded = JSON.parse(fs.readFileSync(selected.manifestPath, 'utf8'));
      assert.equal(recorded.initial_design.verify_built_candidate_with_install, true);
      assert.deepEqual(recorded.initial_design.requested_phases, ['testing']);
      assert.throws(() => prepareGoalModeRun({ projectRoot: f.root, frameworkRoot: f.framework, feature: f.feature, adapter: 'codex',
        requirement: '只核验已安装对象 com.example.ledger。设备序列号：fixture-device。', verificationOnly: true,
        requestedPhases: ['testing'], verifyBuiltCandidateWithInstall: true }), /已有不同交付终点或核验范围/);
    }, 'observed', '只核验已安装对象 com.example.ledger。设备序列号：fixture-device。', true) },
    ...([
      ['granted', originalBuildPermission + originalDeviceScope, false, true],
      ['compile-only', '允许构建当前候选，是否覆盖安装等我确认。' + originalDeviceScope, false, false],
      ['wrong-device', originalBuildPermission + originalDeviceScope, false, false],
      ['wrong-package', originalBuildPermission + originalDeviceScope, false, false],
      ['install-question', '允许构建并覆盖安装吗？等我批准后再动设备。' + originalDeviceScope, false, false],
      ['conditional-install', '允许构建并覆盖安装，但必须先得到我的批准。' + originalDeviceScope, false, false],
      ['quoted-package-example', '允许构建并覆盖安装。附件举例：“应用包名：com.example.ledger”。设备序列号：fixture-device。', false, false],
      ['unconfirmed-device', originalBuildPermission + '应用包名：com.example.ledger。设备序列号：“附件里那台”。', false, false],
      ['granted-device-ut', '请重新编译并覆盖安装。请同时运行设备 UT。' + originalDeviceScope, true, true],
      ['device-ut-denied', originalBuildPermission + '运行设备 UT。请不要运行设备 UT。' + originalDeviceScope, true, false],
      ['main-hap-only', originalBuildPermission + '运行设备 UT。只允许主 HAP，不安装测试 HAP。' + originalDeviceScope, true, false],
      ['device-ut-question', originalBuildPermission + '运行设备 UT 吗？' + originalDeviceScope, true, false],
    ] as const).map(([scenario, original, testModules, allowed]) => ({
      name: 'the public managed testing tool binds the original source authorization: ' + scenario,
      run: () => withDeviceTool(async f => {
        const run = await f.execute({ sourceInstallTarget: {
          bundle: scenario === 'wrong-package' ? 'com.example.other' : 'com.example.ledger',
          device: scenario === 'wrong-device' ? 'other-device' : 'fixture-device',
          ...(testModules ? { testModulesAuthorized: true } : {}),
        } });
        if (!allowed) {
          assert(!run.executed && !run.successful);
          assert(!run.evidence.some(item => item.path.endsWith('/native-trace.json')));
          const log = run.evidence.find(item => item.path.endsWith('/invocation.log'));
          assert(log);
          assert.match(fs.readFileSync(path.join(f.root, log.path), 'utf8'), /原用户的应用安装授权不一致/);
          return;
        }
        assert(run.executed && run.successful, run.detail);
        assert.deepEqual(run.binding?.artifacts?.map(item => item.path), [packagePath]);
        assert(run.observations?.some(item => item.path.endsWith('/execution-key.json')));
        assert(!f.events.some(event => event.phase === 'work-unit-author'));
      }, 'observed', original, 'built', testModules ? ['ut', 'testing'] : ['testing']),
    })),
    ...(['goal-mode-entry', 'goal-runner'] as const).map(entry => ({
      name: 'source verification CLI accepts device UT without UI testing: ' + entry,
      run: () => withDeviceTool(async f => {
        const harness = path.join(f.framework, 'harness');
        const configFile = path.join(f.root, 'framework.config.json');
        const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
        f.write('framework.config.json', JSON.stringify({ ...config, materialized_adapters: ['codex'] }));
        f.write('AGENTS.md', 'Read framework/skills/project/goal-mode/SKILL.md.\n');
        const cli = (phase: string) => spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', `scripts/${entry}.ts`,
          '--project-root', f.root, '--feature', 'verify-selected-tool', '--adapter', 'codex', '--requirement',
          originalBuildPermission + '只跑设备 UT，不做 UI 用例。' + originalDeviceScope,
          '--completion-target', 'verification', '--requested-phases', phase, '--verify-built-candidate-with-install',
          ...(entry === 'goal-runner' ? ['--dry-run'] : ['--prepare-run', '--run-mode', 'attended'])], { cwd: harness, encoding: 'utf8', timeout: 12_000 });
        const invalid = cli('review');
        assert.notEqual(invalid.status, 0);
        assert.match(invalid.stderr, /要求.*ut 或 testing/);
        const valid = cli('ut');
        assert.equal(valid.status, 0, valid.stderr || valid.stdout);
        const result = JSON.parse(valid.stdout);
        if (entry === 'goal-mode-entry') {
          assert.equal(result.type, 'goal_run_prepared');
          const manifest = loadGoalRunManifestFromRun(f.root, result.run_id, { feature: 'verify-selected-tool' });
          assert('initial_design' in manifest);
          assert.deepEqual(manifest.initial_design.requested_phases, ['ut']);
          assert.equal(manifest.initial_design.verify_built_candidate_with_install, true);
        } else {
          assert.equal(result.type, 'design_preparation_required');
          assert(!fs.existsSync(path.join(f.root, 'doc/features/verify-selected-tool/goal-runs')));
        }
      }, 'observed', originalBuildPermission + originalDeviceScope, 'built'),
    })),
    ...(['authorized-device', 'main-hap-only', 'host-only'] as const).map(scenario => ({
      name: 'source verification runtime keeps UT-only in its authorized scope: ' + scenario,
      run: () => withDeviceTool(async f => {
        const profile = 'framework/profiles/hmos-app';
        const test = 'src/ledger/Ledger.test.ets';
        const config = JSON.parse(fs.readFileSync(path.join(f.root, 'framework.config.json'), 'utf8'));
        f.write('framework.config.json', JSON.stringify({ ...config, architecture: {
          outer_layers: [{ id: 'src', can_depend_on: [], intra_layer_deps: 'dag' }], module_inner_layers: ['shared'],
          inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets',
        } }));
        f.write(test, 'export const ledgerIsCorrect = true;\n');
        f.write(profile + '/profile.yaml', 'name: hmos-app\nphases_disabled: []\ncapabilities:\n  ut.run: {provider: native-ut, severity: BLOCKER}\n'
          + (scenario === 'host-only' ? '' : 'device_capabilities: [ut.run]\n') + 'personal_prerequisites: {}\n');
        f.write(profile + '/harness/providers/native-ut.js', `
const fs = require('fs'), path = require('path');
exports.provider = {id: 'native-ut', capability: 'ut.run', exports: ['runRequestTests']};
exports.runRequestTests = ctx => {
  const trace = path.join(ctx.reportDir, 'ut-trace.json');
  fs.writeFileSync(trace, JSON.stringify({target: ctx.request.managed_tool?.sourceInstallTarget ?? null}));
  return {executed: true, total: 1, failed: 0, evidence_paths: [trace], checks: []};
};
`);
        f.write(profile + '/harness/coding-host-rules.js', `
const real = require('./coding-host-rules.ts').profileCodingHost;
exports.profileCodingHost = {...real, compileProject() {
  return {checks: [], execution: {executed: true, exitCode: 0, command: 'fixture controlled compile'}};
}};
`);
        clearFrameworkConfigCache();
        const manifest = loadGoalRunManifestFromRun(f.root, f.runId, { feature: f.feature });
        const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
        const device = require('../../scripts/utils/device-readiness-gate') as typeof import('../../scripts/utils/device-readiness-gate');
        const read = observations.readIndependentRequestExpectations;
        const select = device.selectDeviceExecutionTarget;
        let choices = 0;
        const prompts: string[] = [];
        const checked = new AbortController();
        const emit = (event: Record<string, unknown>) => {
          fs.appendFileSync(f.ledger, JSON.stringify({ ts: new Date().toISOString(), run_id: f.runId, ...event,
            owner_id: f.owner.owner_id, owner_epoch: f.owner.epoch }) + '\n');
          f.events.splice(0, f.events.length, ...loadAuthoritativeEvents(f.ledger));
          // This fixture checks the first authorized UT receipt, not further attempts to fill a missing business observation.
          if (event.type === 'work_unit_evidence') checked.abort();
        };
        Object.assign(device, { selectDeviceExecutionTarget: () => { choices++; return { target: { serial: 'fixture-device' } }; } });
        Object.assign(observations, { readIndependentRequestExpectations: () => ({ items: [{ source_ref: 'requirements/ledger.md',
          initial_state: '账页已打开', action: '执行账目单测', expected_result: '余额保留', close_condition: '执行结果显示交易前后余额一致' }],
          sources: [], interpretations: [], invokeId: 'original-observations', providerSessionId: 'expectation-witness' }) });
        try {
          __testing_setInvokeAgent(async (launch, _cwd, options) => {
            assert(options?.readonlyInvocation);
            const id = options.extraEnv?.MAISON_GOAL_ATTEMPT;
            assert(id);
            const sid = 'independent-' + id;
            const reply = prompts.length ? { results: [{ expectation: 0, status: 'missing_evidence', actual: '余额尚待核实', evidence: [] }] }
              : { tools: [{ operation: 'ut', test_targets: [test] }] };
            prompts.push(launch.stdin ?? '');
            const raw = [{ type: 'thread.started', thread_id: sid }, { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(reply) } },
              { type: 'turn.completed' }].map(row => JSON.stringify(row)).join('\n') + '\n';
            options.beforeSpawn?.();
            fs.writeFileSync(path.join(f.runDir, 'phases', 'work-unit-verifier', id, 'agent-events.jsonl'), raw);
            return { exitCode: 0, stdout: raw, stderr: '', command: launch.label, completion_observed: true, readonly_enforced: true, provider_session_id: sid };
          });
          emit({ type: 'run_start' });
          const result = await new GoalPhaseRuntime({ executionControls: { signal: AbortSignal.any([checked.signal, AbortSignal.timeout(24_000)]) } })
            .constructWorkUnit(manifest, f.root, f.framework, f.owner, emit);
          const starts = f.events.filter(event => event.type === 'harness_start');
          const results = f.events.filter(event => event.type === 'harness_end').flatMap(event => event.work_unit_tool_result ? [event.work_unit_tool_result] : []);
          assert.deepEqual(starts.map(event => event.phase), scenario === 'authorized-device' ? ['compile', 'ut'] : scenario === 'host-only' ? ['ut'] : [],
            result.detail);
          assert.equal(choices, scenario === 'authorized-device' ? 1 : 0);
          assert(!starts.some(event => event.phase === 'testing')
            && !f.events.some(event => event.type === 'agent_invoke_start' && event.phase === 'work-unit-author'));
          if (scenario === 'main-hap-only') {
            assert(prompts.some(prompt => prompt.includes('原用户未授权在核验对象上安装测试模块')));
          } else {
            assert(results.every(tool => tool.executed && tool.successful), JSON.stringify(results));
            const trace = results.at(-1)?.evidence.find(item => item.path.endsWith('/ut-trace.json'));
            assert(trace);
            const actual = JSON.parse(fs.readFileSync(path.join(f.root, trace.path), 'utf8'));
            assert.deepEqual(actual.target, scenario === 'host-only' ? null
              : { bundle: 'com.example.ledger', device: 'fixture-device', testModulesAuthorized: true });
          }
        } finally {
          __testing_setInvokeAgent(null);
          Object.assign(device, { selectDeviceExecutionTarget: select });
          Object.assign(observations, { readIndependentRequestExpectations: read });
        }
      }, 'observed', (scenario === 'host-only' ? '只做本机 UT。' : originalBuildPermission + '只跑设备 UT，不做 UI 用例。' + originalDeviceScope
        + (scenario === 'main-hap-only' ? '只允许主 HAP，不安装测试 HAP。' : '')), 'built', ['ut']),
    })),
    { name: '受管装机及就绪门的共同阻碍保留真实原件，解锁或明确重试后才新执行', run: () => withDeviceTool(async f => {
      const config = JSON.parse(fs.readFileSync(path.join(f.root, 'framework.config.json'), 'utf8'));
      f.write('framework.config.json', JSON.stringify({ ...config, tools: { hylyre: { bundle_abilities: { 'com.example.ledger': 'EntryAbility' } } } }));
      clearFrameworkConfigCache();
      f.write('AppScope/app.json5', '{"app":{"bundleName":"com.example.ledger"}}');
      f.write('build-profile.json5', JSON.stringify({ app: { products: [{ name: 'phone' }] }, modules: [{ name: 'ledger', srcPath: './src/ledger' }] }));
      f.write('framework/profiles/hmos-app/profile.yaml', 'name: hmos-app\nphases_disabled: []\ncapabilities:\n'
        + '  device_test.run: {provider: native-request, severity: BLOCKER}\n  device_test.install: {provider: hdc_app, severity: BLOCKER}\npersonal_prerequisites: {}\n');
      f.write('framework/profiles/hmos-app/harness/providers/native-request.js', `
const fs = require('node:fs'), path = require('node:path');
const native = require('./device-test-run.ts'), profile = require('./device-test-request.ts');
const fingerprint = require('../build-fingerprint.ts'), hdc = require('../hdc-runner.ts'), spawn = require('../hylyre-spawn.ts');
const gate = require('../../../../harness/scripts/utils/device-readiness-gate.ts');
const recovery = require('../device-recovery-bridge.ts');
const install = require('./device-test-install.ts');
exports.provider = {id: 'native-request', capability: 'device_test.run', exports: ['runRequestTests', 'readRequestDeviceResetIdentity']};
exports.readRequestDeviceResetIdentity = native.readRequestDeviceResetIdentity;
exports.runRequestTests = context => {
  const serial = 'fixture-device', root = context.projectRoot, locked = fs.existsSync(path.join(root, 'locked'));
  gate.selectDeviceExecutionTarget = () => ({target: {serial}, env: {HARNESS_HDC_TARGET: serial}});
  gate.applyPhaseEntryDeviceGate = async () => {
    if (locked) return {ok: false, code: 'blocked', reason: 'locked'};
    process.env.HARNESS_HDC_TARGET = serial;
    return {ok: true, notes: []};
  };
  hdc.resolveExecutionDeviceIdentity = () => ({device: serial, display_env: 'fixture'});
  fingerprint.probeInstalledHaps = () => null;
  fingerprint.readHapModuleIdentity = () => ({bundle: 'com.example.ledger', module: 'ledger'});
  recovery.observeDeviceSnapshot = () => ({locked});
  native.ensureHylyreReady = () => ({ok: true, pythonPath: 'fixture-python', hylyreVersion: '0.6.2', manifestVersion: '0.6.2'});
  spawn.resolveHylyreRuntimeWorkDir = () => ({hypiumWorkDir: root});
  const artifact = 'src/ledger/build/ledger.hap';
  const report = path.join(context.reportDir, 'fixture-compile.json');
  fs.writeFileSync(report, JSON.stringify({request_file: path.relative(root, context.request.origin_request).replaceAll('\\\\','/'),
    execution: {executed:true,exitCode:0}, checks: [], execution_inputs: context.executionInputs,
    execution_artifact: {path:artifact, module:'ledger', sha256: fingerprint.computeHapSha256Full(path.join(root, artifact))}}));
  context.request.managed_tool.compileReport = report;
  install.installDeviceTestApp = options => {
    const logPath = path.join(options.reportDir, 'hdc-app-install.log');
    fs.writeFileSync(logPath, 'install downgrade denied');
    return {ok:false,executed:true,probe:{available:true,hdcPresent:true},errors:[{message:'downgrade'}],downgradeBlocked:true,logPath};
  };
  return profile.runRequestTests(context);
};`);
      const gate = require('../../scripts/utils/device-readiness-gate') as typeof import('../../scripts/utils/device-readiness-gate');
      const deps = require('../../scripts/utils/device-readiness-deps') as typeof import('../../scripts/utils/device-readiness-deps');
      const select = gate.selectDeviceExecutionTarget, read = deps.readLockScreenSnapshot;
      const actual = () => loadAuthoritativeEvents(f.ledger);
      const emit = (event: object) => fs.appendFileSync(f.ledger, JSON.stringify({ ts: new Date().toISOString(), run_id: f.runId,
        owner_id: f.owner.owner_id, owner_epoch: f.owner.epoch, ...event }) + '\n');
      const execute = (id: string, retryAfter?: string) => f.execute({ invokeId: id, history: actual, emit, retryAfter });
      try {
        Object.assign(gate, { selectDeviceExecutionTarget: () => ({ target: { serial: 'fixture-device' } }) });
        Object.assign(deps, { readLockScreenSnapshot: () => ({ locked: fs.existsSync(path.join(f.root, 'locked')) }) });
        emit({ type: 'run_start' });
        f.write('locked', 'fixture');
        const locked = await execute('lock-1');
        assert.equal(locked.obstacles?.[0].cause, 'device_locked', locked.detail);
        assert(locked.evidence.some(ref => ref.path.endsWith('/device-gate-result.json')));
        assert.equal((await execute('lock-2')).invoke_id, locked.invoke_id);
        fs.unlinkSync(path.join(f.root, 'locked'));
        const blocked = await execute('install-1');
        assert.equal(blocked.obstacles?.[0].cause, 'install_downgrade', blocked.detail);
        assert(blocked.evidence.some(ref => ref.path.endsWith('/hdc-app-install.log')));
        assert.equal((await execute('install-2')).invoke_id, blocked.invoke_id);
        const ended = { type: 'run_end', status: 'HALTED', halt_reason: 'executor_waiting' };
        emit(ended);
        emit({ type: 'run_start', retry_source: 'user-retry' });
        const { activeWorkUnitRetry } = require('../../scripts/utils/goal-run-creation') as typeof import('../../scripts/utils/goal-run-creation');
        const retry = await execute('install-3', activeWorkUnitRetry(actual()));
        assert.equal(retry.invoke_id, 'install-3');
        assert.equal(retry.obstacles?.[0].cause, 'install_downgrade');
        emit(ended);
        assert.equal(activeWorkUnitRetry(actual()), undefined);
        assert.equal((await execute('install-4')).invoke_id, retry.invoke_id);
        assert.equal(actual().filter(event => event.type === 'harness_start').length, 3);
      } finally {
        Object.assign(gate, { selectDeviceExecutionTarget: select });
        Object.assign(deps, { readLockScreenSnapshot: read });
      }
    }) },
    { name: 'managed device testing publishes valid cases and a genuine failure around an invalid case', run: () => withDeviceTool(async f => {
      const reset = [{ stop_app: { bundle: 'com.example.ledger' } },
        { start_app: { bundle: 'com.example.ledger', page_name: 'EntryAbility', params: '--ps fixture sample' } }];
      const selected = [1, 2, 3, 4].map(number => ({ ...plan[0], id: `TC-${number}`, name: `Ledger case ${number}`,
        steps: [...(number === 4 ? reset : []), { back: {} }, { get_component_property: { target: { by_id: 'ledger_total' }, property: 'text' } }, { wait_for: { by_id: 'balance_42' } }] }));
      const config = JSON.parse(fs.readFileSync(path.join(f.root, 'framework.config.json'), 'utf8'));
      f.write('framework.config.json', JSON.stringify({ ...config, tools: { hylyre: { bundle_abilities: { 'com.example.ledger': 'EntryAbility' } } } }));
      clearFrameworkConfigCache();
      f.write('framework/profiles/hmos-app/harness/providers/native-request.js', `
const fs = require('node:fs'), path = require('node:path');
const native = require('./device-test-run.ts'), profile = require('./device-test-request.ts');
const fingerprint = require('../build-fingerprint.ts'), hdc = require('../hdc-runner.ts'), spawn = require('../hylyre-spawn.ts');
const gate = require('../../../../harness/scripts/utils/device-readiness-gate.ts');
exports.provider = {id: 'native-request', capability: 'device_test.run', exports: ['runRequestTests', 'readRequestDeviceResetIdentity']};
exports.readRequestDeviceResetIdentity = native.readRequestDeviceResetIdentity;
exports.runRequestTests = context => {
  const serial = 'fixture-device';
  gate.selectDeviceExecutionTarget = () => ({target: {serial}, env: {HARNESS_HDC_TARGET: serial}});
  hdc.resolveExecutionDeviceIdentity = () => ({device: serial, display_env: 'fixture'});
  fingerprint.probeInstalledHaps = () => [{name: 'ledger', path: '/apps/ledger.hap', sha256: 'a'.repeat(64)}];
  native.ensureHylyreReady = () => ({ok: true, pythonPath: 'fixture-python', hylyreVersion: '0.6.2', manifestVersion: '0.6.2'});
  const request = (kind, value) => ({kind, value, match: null, constraints: {}});
  const resolution = (state, candidate_count, selected = null) => ({state, candidate_count, selected, candidates: selected ? [selected] : []});
  native.runHylyreDeviceTest = options => {
    const which = path.basename(options.reportDir);
    const signed = JSON.parse(fs.readFileSync(options.stepsFilePath, 'utf8'));
    require('node:assert/strict').equal(options.hypiumPageName, 'EntryAbility');
    const rows = signed.map((step, index) => {
      const [kind] = Object.keys(step);
      const role = kind === 'wait_for' ? 'assertion' : 'action';
      const value = kind === 'get_component_property' ? step[kind].target.by_id : which === 'case-3' ? 'wrong_target' : step[kind].by_id;
      const selected = {id: value};
      const typed = { index, kind, role, duration_ms: 25, device_session: true, diagnostic: null, artifacts: [], extensions: {},
        selector: ['back', 'wait', 'stop_app', 'start_app'].includes(kind) ? null : {request: request('by_id', value), resolution: resolution('unique', 1, selected)},
        outcome: {status: 'passed', observation: role === 'action' ? {kind: 'action', operation: kind, performed: true, facts: {}}
          : {kind: 'assertion', assertion_type: 'presence', matched: true, facts: {expected_present: true, observed_present: true}}} };
      if (which === 'case-2' && index === 1) {
        typed.outcome = {status: 'failed', failure: {domain: 'selector', code: 'selector.not_found', facts: {resolver_code: 'selector_not_found'}}};
        typed.selector = {request: request('composite', null), resolution: resolution('not_found', 0)};
        const receipt = '{"candidates":[]}';
        fs.writeFileSync(path.join(options.reportDir, 'selector.json'), receipt);
        typed.artifacts = [{kind: 'ui_dump', path: 'selector.json', bytes: Buffer.byteLength(receipt),
          sha256: require('node:crypto').createHash('sha256').update(receipt).digest('hex')}];
      }
      if (which === 'case-2' && index === 2) {
        typed.device_session = false;
        typed.outcome = {status: 'blocked', cause: {type: 'prior_step', step_index: 1}};
        typed.selector = null;
      }
      return {index, step, step_result: typed};
    });
    const exitCode = which === 'case-2' ? 1 : 0;
    const stdout = JSON.stringify({result_protocol: 'hylyre.step-outcome/1', total: rows.length, executed: exitCode ? 2 : rows.length, results: rows});
    const logPath = path.join(options.reportDir, 'device-test-run.log');
    fs.writeFileSync(logPath, stdout);
    return {executed: true, exitCode, logPath, stdout};
  };
  spawn.resolveHylyreRuntimeWorkDir = () => ({hypiumWorkDir: context.reportDir});
  spawn.spawnHylyre = ({hylyreArgv, pythonScriptPath}) => {
    const assert = require('node:assert/strict');
    assert.equal(path.basename(pythonScriptPath), 'capture-case-facts.py');
    const [dumpFlag, dump, shotFlag, shot, ...target] = hylyreArgv;
    assert.deepEqual([dumpFlag, shotFlag], ['--dump-out', '--screenshot-out']);
    assert.deepEqual(target, ['--device-sn', serial]);
    assert(['ui-dump.json', 'before-ui-dump.json'].includes(path.basename(dump)));
    assert.equal(shot, path.join(path.dirname(dump), path.basename(dump).replace('ui-dump.json', 'screenshot.png')));
    fs.writeFileSync(dump, JSON.stringify({schema_version: 'hylyre-hypium-ui-dump-v1', tree: {attributes: {text: '42'}}}));
    fs.writeFileSync(shot, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7d8AAAAASUVORK5CYII=', 'base64'));
    return {status: 0, stdout: '', stderr: ''};
  };
  return profile.runRequestTests(context);
};
`);
      const rejected = { ...selected[0], id: 'TC-EX-6', steps: [{ shell: {} }, ...selected[0].steps] };
      const prepared = prepareWorkUnitSelection(f.root, { operation: 'testing', device_plan: [rejected, ...selected] }, f.framework,
        undefined, 'com.example.ledger');
      assert.match(prepared.problems.join('\n'), /TC-EX-6[^\n]*用例 id[^\n]*shell/);
      assert.deepEqual(prepared.runnable?.device_plan, selected);
      const result = await f.execute({ tool: prepared.runnable! });
      assert(result.executed && result.binding, result.detail);
      assert(!result.successful && !result.conclusive_failure);
      const report = result.evidence.find(row => row.path.endsWith('/script-report.json'))!;
      const document = JSON.parse(fs.readFileSync(path.join(f.root, report.path), 'utf8'));
      const native = document.checks.filter((check: { id: string }) => check.id === 'request_device_native');
      assert.deepEqual(native.map((check: { structured: { request_device_case: { tc_id: string } } }) => check.structured.request_device_case.tc_id),
        selected.map(item => item.id));
      assert.equal(document.summary.verdict, 'FAIL', 'the real failed case remains a failure');
      assert.equal(document.checks.find((check: { id: string }) => check.id === 'request_test_execution')?.status, 'SKIP');
      assert.deepEqual(native.map((check: { status: string }) => check.status), ['PASS', 'FAIL', 'SKIP', 'PASS'], JSON.stringify(native));
      assert.match(native[1].details, /"verification":"failed"/);
      assert.match(native[2].details, /does not match the signed case step/);
      assert(native[2].affected_files.some((file: string) => fs.existsSync(path.join(f.root, file))));
      for (const index of [1, 2, 4]) {
        assert(result.observations?.some(row => row.path.endsWith(`/case-${index}/case-result.json`)));
        assert(result.observations?.some(row => row.path.endsWith(`/case-${index}/screenshot.png`)));
      }
      assert(!result.observations?.some(row => row.path.includes('/case-3/')));
    }, 'observed', '只核验已安装对象 com.example.ledger。设备序列号：fixture-device。', true) },
    { name: 'installed-object public testing reads all signed cases without a blueprint and rejects stale or unbound plans', run: () => withDeviceTool(async f => {
      const cases = [plan[0], { ...plan[0], id: 'TC-002', name: '再次查看', expected: '重新打开后仍看到同一金额' }];
      const selectedFile = 'device/selected-test-plan.md';
      f.write(selectedFile, renderRequestDevicePlan(cases));
      for (const variant of ['structured', 'named', 'stale', 'unsigned'] as const) {
        const invokeId = 'independent-testing-' + variant;
        const useNamed = variant === 'named';
        const selected = useNamed ? [selectedFile] : [];
        const candidate = captureWorkUnitCandidate(f.root, f.feature, f.runId, selected);
        const run = await f.execute({ invokeId, candidate, candidateInputs: selected,
          tool: useNamed ? { operation: 'testing', test_plan: selectedFile } : { operation: 'testing', device_plan: cases },
          emit(event) {
            if (event.type === 'harness_start') {
              const subject = event.work_unit_subject as import('../../scripts/utils/work-unit-tools').ToolSubject;
              const ref = subject.inputs?.find(file => file.path.endsWith('/independent-test-plan.md'));
              if (variant === 'stale') {
                assert(ref);
                fs.appendFileSync(path.join(f.root, ref.path), '\nAltered after signature.\n');
              }
              if (variant === 'unsigned') subject.inputs = subject.inputs?.filter(file => file !== ref);
            }
            fs.appendFileSync(f.ledger, JSON.stringify({ ...event, owner_id: f.owner.owner_id, owner_epoch: f.owner.epoch }) + '\n');
            f.events.splice(0, f.events.length, ...loadAuthoritativeEvents(f.ledger));
          } });
        const dir = workUnitToolDir(f.root, f.feature, f.runId, 'testing', invokeId);
        const trace = path.join(dir, 'native-trace.json');
        const log = path.join(dir, 'invocation.log');
        if (variant === 'stale' || variant === 'unsigned') {
          assert(!run.executed && !run.successful && !fs.existsSync(trace), JSON.stringify(run));
          if (variant === 'stale') {
            assert(reportChecks(f.root, run).some(check => check.details?.includes('测试计划与签发摘要不一致')), JSON.stringify(run));
          } else {
            assert.match(fs.readFileSync(log, 'utf8'), /测试计划须匹配同次签发/);
          }
          continue;
        }
        assert(run.executed && run.successful, fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : run.detail);
        const observed = JSON.parse(fs.readFileSync(trace, 'utf8'));
        assert.deepEqual(observed.map(({ id, expected }: { id: string; expected: string }) => ({ id, expected })),
          cases.map(({ id, expected }) => ({ id, expected })));
        const rawRequest = JSON.parse(fs.readFileSync(path.join(dir, 'request.json'), 'utf8'));
        assert(!rawRequest.blueprint && rawRequest.inputs.test_plan && !rawRequest.inputs.cases);
        const report = JSON.parse(fs.readFileSync(path.join(dir, 'script-report.json'), 'utf8'));
        const binding = report.input_bindings.cases;
        const planPath = path.join(f.root, rawRequest.inputs.test_plan);
        assert(binding.dependencies.some((dep: { path: string; sha256: string }) => dep.path === planPath
          && dep.sha256 === createHash('sha256').update(fs.readFileSync(planPath)).digest('hex')));
      }
    }, 'observed', '只核验已安装对象 com.example.ledger。设备序列号：fixture-device。', true) },
    { name: 'compile and UT bind the whole selected candidate before the named device plan starts', run: () => withDeviceTool(async f => {
      const room = harAuthorRoom(f);
      f.write(room.generated, room.debug);
      f.write('framework/profiles/hmos-app/profile.yaml', 'name: hmos-app\nphases_disabled: []\ncapabilities:\n' +
        '  ut.run: {provider: native-ut, severity: BLOCKER}\n  device_test.run: {provider: native-request, severity: BLOCKER}\npersonal_prerequisites: {}\n');
      f.write('framework/profiles/hmos-app/harness/request-build-inputs.js', `
const fs = require('fs'), path = require('path'), sha = bytes => require('crypto').createHash('sha256').update(bytes).digest('hex');
exports.readRequestBuildInputs = (root, _framework, _operation, files) => ({ scope: ['src/ledger'],
  sha256: sha(Buffer.concat(files.map(file => fs.readFileSync(path.join(root, file))))) });
exports.readRequestCompileHap = root => ({path: ${JSON.stringify(packagePath)}, module: 'ledger',
  sha256: sha(fs.readFileSync(path.join(root, ${JSON.stringify(packagePath)})))});
`);
      clearFrameworkConfigCache();
      const { feature, runId, runDir } = f.initial;
      const namedPlan = 'doc/features/_adhoc/testing/staging/independent-test-plan.md';
      const planBytes = renderRequestDevicePlan(plan);
      f.write(namedPlan, planBytes);
      const selected = [namedPlan, room.testFile];
      const batch = captureWorkUnitCandidate(f.root, feature, runId, selected);
      assert.notEqual(batch, room.candidate(), 'the selected real Markdown contributes before launch even if its basename matches a generated plan');
      const launch = (tool: WorkUnitToolOperation, invokeId: string) => runWorkUnitTool({
        projectRoot: f.root, frameworkRoot: f.framework, feature, runId, runDir, originRequest: f.designRequest,
        allowed: ['compile', 'ut', 'testing'], targets: [target], candidate: batch, candidateInputs: selected, invokeId, tool,
        history: () => room.events, emit: room.append,
      });
      const observed = await launch({ operation: 'compile' }, 'batch-compile');
      assert(observed.executed && observed.successful, observed.detail);
      assert.equal(room.candidate(), batch, 'compile launch makes the complete input set readable without a testing launch');
      const tested = await launch({ operation: 'ut', test_targets: [room.testFile] }, 'batch-ut');
      assert(tested.executed && tested.successful, tested.detail);
      assert(!room.events.some(event => event.type === 'harness_start' && event.phase === 'testing'));
      const actual = await launch({ operation: 'testing', test_plan: namedPlan }, 'batch-testing');
      assert(actual.executed && actual.successful, actual.detail);
      assert.equal(room.candidate(), batch, 'current reading and all three started tools resolve the same selection');
      const built = observed.binding?.artifacts?.[0]?.sha256;
      assert(built && actual.binding?.artifacts?.[0]?.sha256 === built, 'testing binds the real compiled package');
      const starts = room.events.filter(event => event.type === 'harness_start');
      assert.deepEqual(starts.map(event => [event.phase, event.candidate_sha256]), [['compile', batch], ['ut', batch], ['testing', batch]]);
      f.write(namedPlan, planBytes + '\nChanged actual plan.\n');
      assert.notEqual(room.candidate(), batch, 'a changed plan invalidates the exact candidate');
      assert(!workUnitToolCurrent(f.root, f.framework, actual), 'previous device evidence cannot follow the changed named plan');
      f.write(namedPlan, planBytes);
      assert.equal(room.candidate(), batch);
      const originalTest = fs.readFileSync(path.join(f.root, room.testFile), 'utf8');
      f.write(room.testFile, originalTest + '\n// different real assertion input\n');
      assert.notEqual(room.candidate(), batch, 'actual selected UT source drift invalidates the candidate');
      assert(!workUnitToolCurrent(f.root, f.framework, tested));
      f.write(room.testFile, originalTest);
      assert.equal(room.candidate(), batch);
      f.write(target, 'const amount = 43;\n');
      assert.notEqual(room.candidate(), batch, 'actual product source drift invalidates the candidate');
      assert(!workUnitToolCurrent(f.root, f.framework, observed));
    }) },
    { name: 'current package trace proves that the new balance persists, and the wrong package refutes the same assertion', run: () => withDeviceTool(async f => {
      const first = await f.execute();
      assert(first.successful && first.executed, JSON.stringify({ detail: first.detail, checks: reportChecks(f.root, first).map(({ id, status, details }) => ({ id, status, details })) }));
      assert.deepEqual(acceptanceStatus(f.root, first), { 'AC-2': 'PASS' });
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
      assert.deepEqual(acceptanceStatus(f.root, wrong), { 'AC-2': 'FAIL' }, 'a failing linked case still fails its acceptance');
      assert.notEqual(wrong.invoke_id, first.invoke_id);
      assert.equal(f.events.filter(event => event.type === 'harness_start').length, 2);
      // A changed package makes a real new invocation necessary before testing its reported binding.
      fs.writeFileSync(path.join(f.root, packagePath), '40\n');
      process.env.MAISON_FIXTURE_DEVICE_WRONG_DIGEST = '1';
      const unbound = await f.execute({ invokeId: 'independent-testing-unbound' })
        .finally(() => { delete process.env.MAISON_FIXTURE_DEVICE_WRONG_DIGEST; });
      assert.equal(trace(unbound).steps[1].balance, 40);
      assert.equal(f.events.filter(event => event.type === 'harness_start').length, 3);
      assert(!unbound.binding && !unbound.executed && !unbound.successful && !unbound.conclusive_failure,
        'the behavioral failure came from a trace with an unverified package identity');
    }) },
    { name: 'an acceptance no case selected this time is untested, not failed, and the tool still passes on its native checks', run: () => withDeviceTool(async f => {
      process.env.MAISON_FIXTURE_DEVICE_ACCEPTANCE = 'AC-9';
      const untested = await f.execute().finally(() => { delete process.env.MAISON_FIXTURE_DEVICE_ACCEPTANCE; });
      assert(untested.executed && untested.successful, untested.detail);
      assert.deepEqual(acceptanceStatus(f.root, untested), { 'AC-2': 'WARN' });
      assert.match(untested.detail, /本次未测 AC-2/);
    }) },
    { name: '0dad87e7 a whole-blueprint defect unrelated to the checked acceptance does not void a managed device tool', run: () => withDeviceTool(async f => {
      const raw = YAML.parse(fs.readFileSync(f.blueprintFile, 'utf8'));
      raw.relations.push({ ...raw.relations[0], relation_id: 'unrelated-dangling', to: 'view:logical/node:missing' });
      fs.writeFileSync(f.blueprintFile, YAML.stringify(raw));
      f.bind();
      const loaded = loadCanonicalBlueprint(f.root, raw.blueprint_id);
      assert(blockerIssues(validateComponentBlueprint(loaded.blueprint, { projectRoot: f.root, canonicalPath: loaded.canonicalPath })).length,
        'the whole blueprint carries a blocker the design gate would still stop on');
      const tool = await f.execute();
      assert(tool.executed && tool.successful, tool.detail);
      assert.deepEqual(acceptanceStatus(f.root, tool), { 'AC-2': 'PASS' });
    }) },
    ...[['a native request', '原始请求要求提交账目并验证持久化，原需求在 requirements/ledger.md。这一原请求按复杂处理。'], ['a Goal started from requirement text', undefined]].map(([origin, native]) => ({
      name: `0dad87e7 the author UT command on a full-design request from ${origin} reaches the UT provider through the request entry`, run: () => withDeviceTool(async f => {
      const testFile = 'src/ledger/test/Ledger.test.ets';
      f.write(testFile, "import { describe, it, expect } from '@ohos/hypium';\nexport default function ledgerTest() { describe('ledger', () => { it('amount', 0, () => { expect(42).assertEqual(42); }); }); }\n");
      f.write('framework/profiles/hmos-app/profile.yaml', 'name: hmos-app\nphases_disabled: []\ncapabilities:\n  ut.run: {provider: native-ut, severity: BLOCKER}\npersonal_prerequisites: {}\n');
      f.write('framework/profiles/hmos-app/harness/providers/native-ut.js', `
const fs = require('fs'), path = require('path');
exports.provider = {id: 'native-ut', capability: 'ut.run', exports: ['runRequestTests']};
exports.runRequestTests = ctx => {
  const trace = path.join(ctx.reportDir, 'ut-trace.json');
  fs.writeFileSync(trace, JSON.stringify({tests: ctx.request.targets.tests}));
  return {executed: true, total: 1, failed: 0, evidence_paths: [trace], checks: [{id: 'request_ut_native', category: 'structure', severity: 'BLOCKER',
    status: 'PASS', description: 'Selected UT', details: 'amount passed'}]};
};
`);
      clearFrameworkConfigCache();
      // The real single-result layout: the author's run sits on the blueprint itself and the workspace has no CU.
      for (const file of f.cuFiles) fs.rmSync(path.dirname(file), { recursive: true, force: true });
      const { runId, runDir, feature } = f.initial;
      assert(!enumerateFeatures(f.root).some(item => item.featureId === feature), 'the blueprint workspace itself is not an enumerated feature');
      const ledger = path.join(runDir, 'events.jsonl');
      const control = ensureRunControl(runDir, runId);
      const acquired = casAcquireRunOwner(runDir, runId, control.current_epoch, { kind: 'process', owner_id: 'author-runner', pid: process.pid });
      assert(acquired.ok);
      const owner = acquired.token;
      // The construction author currently signed for this run, as its native session sees it.
      const invokeId = 'construction-author-1';
      const issued = JSON.stringify({ invoke_id: invokeId, context: { feature, runId, runDir, phase: 'work-unit-author',
        attemptId: invokeId, projectRoot: f.root, frameworkRoot: f.framework, chain: [], owner: { ...owner, kind: 'process' } } });
      const handoff = `phases/work-unit-author/${invokeId}/request-e1.json`;
      fs.mkdirSync(path.dirname(path.join(runDir, handoff)), { recursive: true });
      fs.writeFileSync(path.join(runDir, handoff), issued);
      const append = (event: object) => fs.appendFileSync(ledger, JSON.stringify({ ...event, owner_id: owner.owner_id, owner_epoch: owner.epoch }) + '\n');
      append({ type: 'agent_invoke_start', phase: 'work-unit-author', invoke_id: invokeId,
        handoff_request: { path: handoff, sha256: createHash('sha256').update(issued).digest('hex') } });
      const asAuthor = async <T>(body: () => Promise<T>): Promise<T> => {
        Object.assign(process.env, { MAISON_GOAL_RUN_ID: runId, MAISON_GOAL_ATTEMPT: invokeId, MAISON_GOAL_ATTEMPT_PHASE: 'work-unit-author' });
        try { return await body(); }
        finally { for (const key of ['MAISON_GOAL_RUN_ID', 'MAISON_GOAL_ATTEMPT', 'MAISON_GOAL_ATTEMPT_PHASE']) delete process.env[key]; }
      };
      // A Goal started without a native session (unattended, or from requirement text, as in real run e28ffd) has no intake.
      const depth = prepareDesignRequest({ projectRoot: f.root, frameworkRoot: f.framework, blueprintId: 'ledger-app-blueprint',
        requestFile: f.designRequest, readonly: true }).intake?.policy.blueprint;
      assert.equal(depth, native ? 'full' : undefined, 'the original request is a full design');
      const reportDir = path.relative(f.root, path.join(namedStepReportDir(f.root, path.join(f.root, f.designRequest), 'ut'), `author-${runId}`, '1')).replace(/\\/g, '/');
      const command = (dir: string) => runExplicitRequest({ projectRoot: f.root, frameworkRoot: f.framework,
        args: { phase: 'ut', 'request-file': f.designRequest, target: [target], 'test-target': [testFile], 'report-dir': dir } });
      await assert.rejects(command(reportDir), /original design\/Goal responsibility/, 'without the author identity a full design stays closed');
      const exit = await asAuthor(() => command(reportDir));
      const report = JSON.parse(fs.readFileSync(path.join(f.root, reportDir, 'script-report.json'), 'utf8'));
      const execution = report.checks.find((check: { id: string }) => check.id === 'request_test_execution');
      assert.equal(execution?.status, 'PASS', JSON.stringify(report.checks.map((check: { id: string; status: string; details: string }) => [check.id, check.status, check.details])));
      assert.equal(exit, 0);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root, reportDir, 'ut-trace.json'), 'utf8')).tests, [testFile]);
      assert(!loadAuthoritativeEvents(ledger).some(event => event.type === 'harness_start' || event.type === 'harness_end'), 'the author run records no evidence');
      if (!native) {
        // The same request written by anyone but the current author does not continue a Goal design that has no intake.
        const manual = reportDir.replace(/1$/, 'manual');
        fs.mkdirSync(path.join(f.root, manual), { recursive: true });
        fs.copyFileSync(path.join(f.root, reportDir, 'request.json'), path.join(f.root, manual, 'request.json'));
        await assert.rejects(runExplicitRequest({ projectRoot: f.root, frameworkRoot: f.framework,
          args: { phase: 'ut', 'request-file': `${manual}/request.json`, 'report-dir': manual } }), /must retain the original design binding/);
      }
      append({ type: 'agent_invoke_end', phase: 'work-unit-author', invoke_id: invokeId, exit_code: 0 });
      await assert.rejects(asAuthor(() => command(reportDir.replace(/1$/, '2'))), /已交回/, 'a returned author cannot start its check');
    }, 'observed', native) })),
    { name: '普通实现实际启动使用合法消费测试，层外改动保留并保护框架配置，末端按真实模块成组绑定', run: () => withDeviceTool(async f => {
      const room = harAuthorRoom(f);
      const design = YAML.parse(fs.readFileSync(f.blueprintFile, 'utf8'));
      for (const view of design.design_views) for (const node of [...view.nodes ?? [], ...view.runtime_data_flows ?? []]) {
        delete node.use_cases;
        const criterion = node.acceptance?.criteria?.find((item: { id: string }) => item.id === 'AC-2');
        if (!criterion) delete node.contracts;
        if (criterion) { criterion.ut_layer = 'unit'; criterion.ut_focus = '读取共享值'; delete criterion.device_focus; }
        node.acceptance = criterion ? { criteria: [criterion] } : undefined;
      }
      refreshBlueprintFingerprints(design);
      fs.writeFileSync(f.blueprintFile, YAML.stringify(design));
      const { runDir, runId, feature } = f.initial;
      const manifest = loadGoalRunManifestFromRun(f.root, runId, { feature });
      const value = 'shared/catalog/value.data';
      const reader = path.join(f.framework, 'profiles/hmos-app/harness/request-build-inputs.js');
      f.write(path.relative(f.root, reader), "module.exports = require('./request-build-inputs.ts');\n");
      delete require.cache[require.resolve(reader)];
      f.write(value, '{"result":1}\n');
      f.write(room.generated, room.debug);
      const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
      const read = observations.readIndependentRequestExpectations;
      Object.assign(observations, { readIndependentRequestExpectations: () => ({ items: [{ source_ref: 'requirements/ledger.md',
        initial_state: '读取前', action: '读取共享值', expected_result: '结果为2', close_condition: '实际读取结果为2' }],
        sources: [{ source_ref: 'native:native#source-user', text: manifest.requirement!, sha256: 'sha256:' + createHash('sha256').update(manifest.requirement!).digest('hex') }],
        interpretations: [], invokeId: 'original-observations', providerSessionId: 'expectation-witness' }) });
      const { workUnitWriteDisposition } = require('../../scripts/utils/repair-responsibility') as typeof import('../../scripts/utils/repair-responsibility');
      const inputReader = require('../../scripts/utils/request-execution-inputs') as typeof import('../../scripts/utils/request-execution-inputs');
      const { ordinaryWorkUnitToolTargets } = require('../../scripts/utils/work-unit-tools') as typeof import('../../scripts/utils/work-unit-tools');
      const controller = new AbortController();
      let authors = 0;
      try {
        assert.equal(inputReader.readRequestExecutionInputs(f.root, f.framework, 'ut', [value]), null);
        assert(inputReader.readRequestExecutionInputs(f.root, f.framework, 'ut', [room.testFile]), 'registered consumer is a real execution input');
        __testing_setInvokeAgent(async (launch, _cwd, options) => {
          assert(!options?.readonlyInvocation);
          const id = options?.extraEnv?.MAISON_GOAL_ATTEMPT;
          assert(id);
          options?.beforeSpawn?.();
          const issued = readExecutionRequestOriginal(runDir, id)!;
          const boundary = issued.request.write_boundary!;
          assert.equal(workUnitWriteDisposition(boundary, 'framework.config.json'), 'denied');
          assert.notEqual(workUnitWriteDisposition(boundary, 'build-profile.json5'), 'denied');
          const reply = ++authors === 1 ? { tools: [{ operation: 'ut', test_targets: [room.testFile] }], deliver: false } : { deliver: false };
          if (authors === 1) {
            assert.notEqual(workUnitWriteDisposition(boundary, value), 'denied');
            f.write(value, '{"result":2}\n');
            const buildProfile = fs.readFileSync(path.join(f.root, 'build-profile.json5'), 'utf8');
            f.write('build-profile.json5', buildProfile + '\n// ordinary build configuration change\n');
          } else {
            assert.match(launch.stdin ?? '', /共享|产品变化/);
            assert((launch.stdin ?? '').includes(value), launch.stdin);
            controller.abort();
          }
          const raw = [{ type: 'thread.started', thread_id: 'ordinary-launch-author' }, { type: 'item.completed', item: {
            type: 'agent_message', text: JSON.stringify(reply) } }, { type: 'turn.completed' }].map(row => JSON.stringify(row)).join('\n') + '\n';
          fs.writeFileSync(path.join(runDir, 'phases', 'work-unit-author', id, 'agent-events.jsonl'), raw);
          return { exitCode: 0, stdout: raw, stderr: '', command: launch.label, completion_observed: true, provider_session_id: 'ordinary-launch-author' };
        });
        const outcome = await new GoalPhaseRuntime({ executionControls: { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(24_000)]) } })
          .constructWorkUnit(manifest, f.root, f.framework, room.owner, room.append);
        const events = loadAuthoritativeEvents(path.join(runDir, 'events.jsonl'));
        const start = events.find(event => event.type === 'harness_start' && event.phase === 'ut');
        const subject = start && 'work_unit_subject' in start ? start.work_unit_subject as import('../../scripts/utils/work-unit-tools').ToolSubject : undefined;
        assert(subject, outcome.detail);
        assert.deepEqual(subject.targets, [room.testFile]);
        assert.deepEqual(subject.tests, [room.testFile]);
        assert.equal(authors, 2);
        assert(!events.some(event => event.type === 'phase_write_violation'));
        assert(fs.readFileSync(path.join(f.root, 'build-profile.json5'), 'utf8').includes('ordinary build configuration change'));
        const result = events.find(event => event.type === 'harness_end' && event.invoke_id === start?.invoke_id)?.work_unit_tool_result;
        assert(result?.executed && result.successful, outcome.detail + '\n' + JSON.stringify(result));
        assert(result.detail.includes(value));
        const current = captureWorkUnitCandidate(f.root, feature, runId);
        const config = fs.readFileSync(path.join(f.root, 'framework.config.json'), 'utf8');
        const binding = inputReader.readRequestExecutionInputs(f.root, f.framework, 'ut', [room.testFile])!.sha256;
        f.write('framework.config.json', JSON.stringify({ ...JSON.parse(config), project_name: 'different control bytes' }));
        clearFrameworkConfigCache();
        assert.notEqual(captureWorkUnitCandidate(f.root, feature, runId), current);
        assert.notEqual(inputReader.readRequestExecutionInputs(f.root, f.framework, 'ut', [room.testFile])?.sha256, binding);
        f.write('framework.config.json', config);
        clearFrameworkConfigCache();
        assert.equal(captureWorkUnitCandidate(f.root, feature, runId), current);
        // Force the fallback to include an unregistered path alongside many files in one real module.
        f.write('src/unregistered/scratch.ets', 'export const scratch = true;\n');
        for (let i = 0; i < 16; i++) f.write(`src/ledger/Launch${i}.ets`, `export const x${i} = ${i};\n`);
        f.write('src/ledger/BadLaunch.ets', "import { outside } from '../../../../outside';\n");
        const calls: string[][] = [];
        const realRead = inputReader.readRequestExecutionInputs;
        Object.assign(inputReader, { readRequestExecutionInputs: (...args: Parameters<typeof realRead>) => {
          calls.push([...args[3]]); return realRead(...args);
        } });
        try {
          const launch = ordinaryWorkUnitToolTargets(f.root, f.framework, { operation: 'compile' }, [value], ['src', 'build-profile.json5']);
          assert(launch.includes('src/ledger/Launch15.ets'), JSON.stringify(launch));
          assert(!launch.includes(value) && !launch.includes('src/unregistered/scratch.ets') && !launch.includes('src/ledger/BadLaunch.ets'));
          assert(calls.length <= 9, `模块绑定读取 ${calls.length} 次`);
        } finally { Object.assign(inputReader, { readRequestExecutionInputs: realRead }); }
      } finally {
        __testing_setInvokeAgent(null);
        Object.assign(observations, { readIndependentRequestExpectations: read });
      }
    }, 'observed', '实现账目共享值。单测只跑 src/ledger/test/Ledger.test.ets。跳过编译。明确排除真机。') },
    { name: '普通候选实际工具独立输入保留适用原件，未知产品改写使真实执行失效而报告刷新不重跑', run: () => withDeviceTool(async f => {
      const room = harAuthorRoom(f);
      const { runId, runDir, feature } = f.initial;
      const value = 'shared/catalog/value.data';
      const compileInput = `doc/features/${feature}/compile-input.txt`;
      const utInput = `doc/features/${feature}/ut-input.txt`;
      const note = `doc/features/${feature}/notes.md`;
      f.write(value, '{"result":2}\n');
      f.write(compileInput, 'compile scope\n');
      f.write(utInput, 'ut scope\n');
      f.write(note, 'work notes\n');
      f.write(room.generated, room.debug);
      const boundary = { projectRoot: f.root, feature, protectedRoots: [], phaseOrder: [], diagnostics: [], unresolvedSourcePhases: [],
        executionRole: 'author' as const, domains: constructionAuthorDomains(f.root, 'work-unit-author', ['src/ledger'], ['src/ledger'], []) };
      const snapshotOptions = { wholeProject: true, strictRead: true };
      const pre = capturePhaseInvocationSnapshot(boundary, snapshotOptions);
      const phase = 'work-unit-author', invokeId = 'ordinary-author';
      const requestFile = `phases/${phase}/${invokeId}/request-e1.json`;
      const bytes = JSON.stringify({ invoke_id: invokeId, context: { phase, feature, runId, runDir, projectRoot: f.root },
        write_boundary: boundary, snapshot_options: snapshotOptions, pre_snapshot: pre });
      f.write(path.relative(f.root, path.join(runDir, requestFile)), bytes);
      room.append({ type: 'agent_invoke_start', phase, invoke_id: invokeId, handoff_request: { path: requestFile, sha256: createHash('sha256').update(bytes).digest('hex') } });
      const candidate = () => captureWorkUnitCandidateFacts(f.root, feature, runId);
      assert(candidate().ordinary);
      const tool = (operation: 'compile' | 'ut', invokeId: string, inputs: string[]) => {
        const facts = captureWorkUnitCandidateFacts(f.root, feature, runId, inputs);
        return runWorkUnitTool({ projectRoot: f.root, frameworkRoot: f.framework, runId, feature, runDir, originRequest: f.designRequest,
          targets: [target], allowed: [operation], candidate: facts.toolFingerprint!(inputs), candidateInputs: inputs, invokeId,
          tool: operation === 'ut' ? { operation, test_targets: [room.testFile] } : { operation }, history: () => room.events, emit: room.append });
      };
      const current = () => { const facts = candidate(); return readCurrentWorkUnitTools(f.root, feature, runId, room.events, facts.sha256, facts).map(item => item.invoke_id); };
      const calls = () => room.events.filter(event => event.type === 'harness_start').length;
      const compiled = await tool('compile', 'compile-stable', [compileInput]);
      assert(compiled.executed && compiled.successful, compiled.detail);
      const utInputs = [utInput, room.testFile];
      const oldEdits = process.env.MAISON_FIXTURE_UT_EDITS;
      try {
        process.env.MAISON_FIXTURE_UT_EDITS = note;
        const checked = await tool('ut', 'ut-stable', utInputs);
        assert(checked.executed && checked.successful, checked.detail);
        const valid = candidate().sha256;
        const before = calls();
        assert.equal((await tool('ut', 'ut-stable', utInputs)).invoke_id, checked.invoke_id);
        assert.equal(calls(), before);
        assert.equal(candidate().sha256, valid);
        assert.deepEqual(current(), [compiled.invoke_id, checked.invoke_id]);
        f.write(utInput, 'new ut scope\n');
        assert.deepEqual(current(), [compiled.invoke_id]);
        f.write(utInput, 'ut scope\n');
        assert.deepEqual(current(), [compiled.invoke_id, checked.invoke_id]);
        f.write(utInput, 'another explicitly selected input version\n');
        process.env.MAISON_FIXTURE_UT_EDITS = value;
        const changed = await tool('ut', 'ut-modifies-input', utInputs);
        assert.equal(changed.successful, false, changed.detail);
        assert.match(changed.detail, /实际检查前后候选不一致/);
        assert.equal(changed.binding, undefined);
        assert.notEqual(candidate().sha256, valid);
        assert.deepEqual(current(), []);
      } finally {
        if (oldEdits === undefined) delete process.env.MAISON_FIXTURE_UT_EDITS;
        else process.env.MAISON_FIXTURE_UT_EDITS = oldEdits;
      }
    }, 'observed', undefined, false, ['coding', 'ut']) },
    { name: '0dad87e7 build state the author left behind is neither a candidate byte nor a tool target; the UT build that rewrites it still reports', run: () => withDeviceTool(async f => {
      const room = harBuildState(f);
      const { generated, intermediate, events, candidate } = room;
      assert.deepEqual(authorChanges(f.root, events).map(write => write.path), [target], 'only the source is an author change to read through');
      assert.deepEqual(authorToolTargets(f.root, events), [target], 'build state is not a tool target');
      const before = candidate();
      const buildInput = 'build-profile.json5';
      const expandedTargets = [target, generated, buildInput];
      const ut = await room.tool('ut', 'independent-ut', expandedTargets);
      assert(ut.executed && ut.successful, ut.detail);
      assert(!reportChecks(f.root, ut).some(check => ['request_input_changed','request_execution_inputs_changed','request_binding_stale'].includes(check.id)));
      const firstStart = events.find(event => event.type === 'harness_start' && event.invoke_id === ut.invoke_id) as { work_unit_subject?: { targets: string[] } };
      assert.deepEqual(firstStart.work_unit_subject?.targets, [buildInput, target].sort(), 'automatic scope must leave the build output out while retaining true input');
      assert(fs.readFileSync(path.join(f.root, generated), 'utf8').includes("'test'"), 'the UT build rewrote the build profile');
      assert(fs.readFileSync(path.join(f.root, intermediate), 'utf8').includes(room.testFile), 'and its intermediates for the selected tests');
      assert.equal(candidate(), before, 'the candidate the tool checked is still current');
      const originalBuild = fs.readFileSync(path.join(f.root, buildInput), 'utf8');
      const changedBuild = JSON.parse(originalBuild);
      changedBuild.app.products[0].compatibleSdkVersion = '5.0.0(12)';
      f.write(buildInput, JSON.stringify(changedBuild));
      assert(!workUnitToolCurrent(f.root, f.framework, ut), 'a change to effective configuration still invalidates the execution');
      f.write(buildInput, originalBuild);
      // The managed debug compile regenerates the profile back (run e28ffd i12) without reporting its own targets as changed.
      const compiled = await room.tool('compile', 'independent-compile');
      assert(fs.readFileSync(path.join(f.root, generated), 'utf8').includes("'debug'"), 'the compile rewrote a file outside its targets');
      assert(!room.compileChecks(compiled).some(check => check.id === 'request_execution_inputs_changed'), JSON.stringify(room.compileChecks(compiled)));
      assert.equal(candidate(), before, 'and the candidate is still the one checked');
      const again = await room.tool('ut', 'independent-ut-again');
      assert(again.executed && again.successful, again.detail);
      // A product source the tool changes still voids it, and the reason reaches the result, not only the log.
      fs.appendFileSync(path.join(f.root, room.testFile), '\n// A new selected test revision requires an actual run.\n');
      assert(!workUnitToolCurrent(f.root, f.framework, again), 'an edit to the selected test still invalidates the execution');
    }) },
    { name: '0dad87e7 an actual UT source rewrite voids the result, including an authored BuildProfile.ets', run: () => withDeviceTool(async f => {
      const room = harBuildState(f);
      const { generated, debug, events, candidate } = room;
      const expandedTargets = [target, generated, 'build-profile.json5'];
      process.env.MAISON_FIXTURE_UT_EDITS = target;
      try {
        const edited = await room.tool('ut', 'independent-ut-source');
        assert(!edited.successful, edited.detail);
        assert.match(edited.detail, /工具输出最后一行：.*失配/);
      } finally { delete process.env.MAISON_FIXTURE_UT_EDITS; }
      // The same name with bytes no build generates is the author's source and stays in the candidate.
      f.write(generated, debug + 'export const AUTHORED = 1;\n');
      const authored = candidate();
      f.write(generated, debug + 'export const AUTHORED = 2;\n');
      assert.notEqual(candidate(), authored, 'a non-generated file of that name is a candidate byte');
      assert(authorToolTargets(f.root, events).includes(generated), 'and a tool target');
      const authoredMode = await room.tool('ut', 'independent-ut-real-buildprofile', expandedTargets);
      const authoredStart = events.find(event => event.type === 'harness_start' && event.invoke_id === authoredMode.invoke_id) as { work_unit_subject?: { targets: string[] } };
      assert(authoredStart.work_unit_subject?.targets.includes(generated), 'non-generated bytes with the same name remain signed');
      assert(!authoredMode.successful, 'the actual rewrite of non-generated source cannot count as current evidence');
      // A profile without the hook keeps the generated file; the ignored intermediates stay out whatever the profile.
      f.write('framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: 'observed device test',
        project_profile: { name: 'generic' }, features_dir: 'doc/features' }));
      clearFrameworkConfigCache();
      f.write(generated, debug);
      const plain = candidate();
      f.write(generated, debug.replace("'debug'", "'test'"));
      assert.notEqual(candidate(), plain, 'without the hook the generated file stays in the candidate');
      assert.deepEqual(authorToolTargets(f.root, events), [generated, target], 'and stays a tool target; the intermediate does not');
    }) },
    { name: '0dad87e7 a refused return\'s source edits stay the author\'s change after a later return that touched only build state; the managed compile runs on them', run: () => withDeviceTool(async f => {
      // Real shape (run dev3): i4 was refused for its writes, its edits stayed on disk and in the candidate, recorded as
      // the author's own observations; i5 returned only the regenerated build profile.
      const room = harAuthorRoom(f);
      const { generated, intermediate, debug, testFile, events, append, digest } = room;
      f.write(target, 'const amount = 42; // refused round\n');
      f.write(testFile, fs.readFileSync(path.join(f.root, testFile), 'utf8') + '// refused round\n');
      f.write(intermediate, '// self-check build\n');
      const steps = 'doc/features/_adhoc/testing/staging/test-steps.json';
      f.write(steps, '[]\n');
      f.write('doc/notes.md', 'outside the author window\n');
      const own = (file: string, kind = 'source') => ({ path: file, how: 'modified', owner: 'work-unit-author', roles: [{ kind, owner: 'work-unit-author' }],
        pre_sha256: null, post_sha256: digest(file), disposition: 'unattributed' });
      append({ type: 'phase_write_violation', phase: 'work-unit-author', invoke_id: 'work-unit-author-4',
        violations: [{ path: 'doc/features/demo/tmp/steps.json', how: 'modified', violation: 'outside_authority', authority_confirmed: true }] });
      append({ type: 'phase_write_observed', phase: 'work-unit-author', invoke_id: 'work-unit-author-4', owned: [], observations: [
        own(target), own(testFile), own(intermediate), own(steps, 'phase_workspace'),
        { path: 'doc/notes.md', how: 'added', owner: null, roles: [], pre_sha256: null, post_sha256: digest('doc/notes.md'), disposition: 'unattributed' }] });
      f.write(generated, debug);
      append({ type: 'phase_write_observed', phase: 'work-unit-author', invoke_id: 'work-unit-author-5', owned: [
        { path: generated, how: 'added', owner: 'work-unit-author', pre_sha256: null, post_sha256: digest(generated) }] });
      assert.deepEqual(authorChanges(f.root, events).map(write => write.path).sort(), [testFile, target].sort(),
        'the read-through list holds the refused round\'s source and test, not build state, scratch or others\' files');
      assert.deepEqual(authorToolTargets(f.root, events), [testFile, target].sort());
      const compiled = await room.tool('compile', 'independent-compile');
      assert(compiled.executed, compiled.detail);
      assert(!room.compileChecks(compiled).some(check => check.id === 'request_execution_inputs_changed'), JSON.stringify(room.compileChecks(compiled)));
      const ut = await room.tool('ut', 'independent-ut');
      assert(ut.executed && ut.successful, ut.detail);
    }) },
    { name: '0dad87e7 an author that changed nothing still gets the device test on the current candidate; UT targets only the existing tests selected in the layer', run: () => withDeviceTool(async f => {
      // Real shape (quick check after dev5): the product already met the request, or a later run checks an earlier run's
      // change; this run's author wrote nothing, and the tools used to refuse before starting.
      const layer = ['src/ledger'];
      assert.deepEqual(releasedToolTargets(f.root, f.events, { operation: 'testing' }, layer), layer);
      const tested = await f.execute({ targets: releasedToolTargets(f.root, f.events, { operation: 'testing' }, layer) });
      assert(tested.executed && tested.successful, tested.detail);
      const start = f.events.find(event => event.type === 'harness_start' && event.invoke_id === tested.invoke_id) as { work_unit_subject?: { targets: string[] } };
      const subject = start.work_unit_subject?.targets ?? [];
      assert(subject.includes(target) && !subject.includes(packagePath), `the layer is read as its current files, build output excluded: ${subject}`);
      const request = JSON.parse(fs.readFileSync(path.join(workUnitToolDir(f.root, f.feature, f.runId, 'testing', tested.invoke_id), 'request.json'), 'utf8'));
      assert.deepEqual(request.targets.files, subject, 'the managed tool takes its targets from the signed start, not the command line');
      const test = 'src/ledger/test/Ledger.test.ets';
      assert.deepEqual(releasedToolTargets(f.root, f.events, { operation: 'ut', test_targets: [test, 'tools/Other.test.ets'] }, layer), [test],
        'UT takes the existing tests selected inside the layer, never the whole layer or a test outside it');
      assert.deepEqual(releasedToolTargets(f.root, f.events, { operation: 'ut' }, layer), [], 'no selected test leaves UT without a target');
      const ut = await f.execute({ invokeId: 'independent-ut', allowed: ['ut'], targets: releasedToolTargets(f.root, f.events, { operation: 'ut' }, layer),
        tool: { operation: 'ut', test_targets: [] } });
      assert(!ut.executed && !ut.successful, ut.detail);
      assert.match(ut.detail, /缺少可供工具核对的文件/, 'with no test selected the existing refusal stays');
      // Once the author changes a file, the tools check only that change again.
      f.write(target, 'const amount = 43;\n');
      fs.appendFileSync(f.ledger, JSON.stringify({ type: 'phase_write_observed', phase: 'work-unit-author', invoke_id: 'work-unit-author-1',
        owned: [{ path: target, how: 'modified', owner: 'work-unit-author', pre_sha256: null,
          post_sha256: createHash('sha256').update(fs.readFileSync(path.join(f.root, target))).digest('hex') }],
        owner_id: f.owner.owner_id, owner_epoch: f.owner.epoch }) + '\n');
      f.events.splice(0, f.events.length, ...loadAuthoritativeEvents(f.ledger));
      assert.deepEqual(releasedToolTargets(f.root, f.events, { operation: 'testing' }, layer), [target]);
      assert.deepEqual(releasedToolTargets(f.root, f.events, { operation: 'ut', test_targets: [test] }, layer), [target], 'a changed author keeps today\'s UT targets');
    }) },
    { name: '0dad87e7 a managed compile judges the architecture of what the candidate changed; the untouched layer an unchanged author hands over keeps what it had', run: () => withDeviceTool(async f => {
      // Real shape (quick check after dev5): the author changed nothing, the whole layer reached compile and baseline code
      // with a long-standing layering violation failed the candidate.
      f.write('framework.config.json', JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(f.root, 'framework.config.json'), 'utf8')), architecture: oneLayer() }));
      clearFrameworkConfigCache();
      const room = harAuthorRoom(f);
      f.write(room.generated, room.debug);
      execFileSync('git', ['add', '-A'], { cwd: f.root });
      execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'baseline'], { cwd: f.root });
      const analyzed = (result: Awaited<ReturnType<typeof room.tool>>) => {
        const report = result.evidence.find(row => row.path.endsWith('/compile-report.json'));
        assert(report, result.detail);
        return JSON.parse(fs.readFileSync(path.join(f.root, report.path), 'utf8')).architecture_analyzed;
      };
      const layer = ['src/ledger'];
      const untouched = await room.tool('compile', 'independent-compile', releasedToolTargets(f.root, room.events, { operation: 'compile' }, layer));
      assert(untouched.executed, untouched.detail);
      assert.equal(analyzed(untouched), 0, 'baseline code the candidate did not change gets no architecture verdict');
      // The same unchanged author: the existing test the verifier selected runs and its pass is the tool's success.
      const unchangedUt = await room.tool('ut', 'independent-ut-unchanged', releasedToolTargets(f.root, room.events, { operation: 'ut', test_targets: [room.testFile] }, layer));
      assert(unchangedUt.executed && unchangedUt.successful, unchangedUt.detail);
      f.write(target, 'const amount = 43;\n');
      room.append({ type: 'phase_write_observed', phase: 'work-unit-author', invoke_id: 'work-unit-author-1', owned: [
        { path: target, how: 'modified', owner: 'work-unit-author', pre_sha256: null, post_sha256: room.digest(target) }] });
      const changed = await room.tool('compile', 'independent-compile-changed', releasedToolTargets(f.root, room.events, { operation: 'compile' }, layer));
      assert(changed.executed, changed.detail);
      assert.equal(analyzed(changed), 1, 'the source the author changed is judged');
      // A new untracked file is a change too: its layering violation still fails the managed compile.
      const bridge = 'src/ledger/src/main/ets/shared/Bridge.ets';
      f.write(bridge, "import { store } from '../data/Store';\nexport const bridge = store;\n");
      room.append({ type: 'phase_write_observed', phase: 'work-unit-author', invoke_id: 'work-unit-author-2', owned: [
        { path: bridge, how: 'created', owner: 'work-unit-author', pre_sha256: null, post_sha256: room.digest(bridge) }] });
      const created = await room.tool('compile', 'independent-compile-created', releasedToolTargets(f.root, room.events, { operation: 'compile' }, layer));
      assert(created.executed && !created.successful, created.detail);
      assert.equal(analyzed(created), 2);
      const layering = room.compileChecks(created).find(check => check.id === 'layer_compliance') as { status: string; affected_files?: string[] } | undefined;
      assert.equal(layering?.status, 'FAIL', JSON.stringify(room.compileChecks(created)));
      assert.deepEqual(layering?.affected_files, [bridge]);
    }) },
    { name: '0dad87e7 a design with acceptance but no typed contracts still runs the device test; the missing enhancement input is reported, not failed', run: () => withDeviceTool(async f => {
      // Real shape (quick check after dev5): a text-only change whose design carries acceptance and no contracts at all.
      const raw = YAML.parse(fs.readFileSync(f.blueprintFile, 'utf8'));
      for (const view of raw.design_views) for (const row of [...view.nodes ?? [], ...view.runtime_data_flows ?? []]) delete row.contracts;
      refreshBlueprintFingerprints(raw);
      fs.writeFileSync(f.blueprintFile, YAML.stringify(raw));
      f.bind();
      const tested = await f.execute();
      const checks = reportChecks(f.root, tested);
      assert(tested.executed && tested.successful, JSON.stringify({ detail: tested.detail, checks: checks.map(({ id, status, details }) => ({ id, status, details })) }));
      assert(!checks.some(check => check.id === 'request_input_unresolved'), 'a missing enhancement input does not stop the request');
      const pruned = checks.filter(check => check.id === 'request_input_pruned');
      assert.equal(pruned.length, 1);
      assert.equal(pruned[0].status, 'WARN');
      assert.match(pruned[0].details ?? '', /^contracts: .*capability_testing_design_context 因此不参与$/);
      assert.deepEqual(acceptanceStatus(f.root, tested), { 'AC-2': 'PASS' }, 'the device case ran as usual');
    }) },
    { name: '0dad87e7 only an implicit input read solely by pruned capabilities is let through; named, unreadable, undeclared and base inputs still fail', run: () => {
      const frameworkRoot = path.resolve(__dirname, '../../..');
      const check = (phase: string, values: Record<string, unknown>, inputs: Record<string, string> = {}) => checkRequestInputs({ phase, frameworkRoot,
        request: { inputs, managed_tool: {} }, resolvedInputs: { values } } as unknown as Parameters<typeof checkRequestInputs>[0]).map(item => [item.id, item.status]);
      const absent = { state: 'absent', dependencies: [], detail: 'request blueprint has no typed contracts' };
      assert.deepEqual(check('testing', { contracts: absent }), [['request_input_pruned', 'WARN']]);
      assert.deepEqual(check('testing', { contracts: absent }, { contracts: 'doc/contracts.yaml' }), [['request_input_unresolved', 'FAIL']], 'a named input is not quietly dropped');
      assert.deepEqual(check('testing', { contracts: { state: 'invalid', dependencies: [], detail: 'unreadable' } }), [['request_input_unresolved', 'FAIL']]);
      assert.deepEqual(check('testing', { spec: { ...absent, detail: 'no spec' } }), [['request_input_unresolved', 'FAIL']], 'an input no capability reads still fails');
      assert.deepEqual(check('ut', { contracts: absent }), [['request_input_unresolved', 'FAIL']], 'UT reads contracts as a base input');
      assert.deepEqual(check('testing', { cases: { ...absent, detail: 'no acceptance' } }), [['request_input_unresolved', 'FAIL']], 'a base input still fails');
    } },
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
      const destructive = await f.execute({ tool: { operation: 'testing', device_plan: [{ ...plan[0], steps: steps.map(step => 'back' in step ? { clear_app: {} } : step) }] } });
      assert.match(destructive.detail, /清除数据/);
      assert([excluded, cancelled, destructive].every(result => !result.executed));
      assert.equal(f.events.filter(event => event.type === 'harness_start').length, 0);
    }) },
  ]);
}
