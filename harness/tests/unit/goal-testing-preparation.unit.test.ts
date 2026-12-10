import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache, enumerateFeatures } from '../../config';
import { prepareGoalModeRun } from '../../scripts/goal-mode-entry';
import { prepareDesignRequest } from '../../scripts/utils/automatic-request';
import { loadCanonicalBlueprint } from '../../scripts/utils/component-blueprint-path';
import { blockerIssues, validateComponentBlueprint } from '../../scripts/utils/component-blueprint-validator';
import { refreshBlueprintFingerprints } from '../../scripts/utils/design-repair-unattended';
import { ensureRunControl, casAcquireRunOwner } from '../../scripts/utils/goal-run-control';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import { initialDesignRequestOptions, prepareInitialDesignRun } from '../../scripts/utils/initial-design-delivery';
import { checkRequestInputs, runExplicitRequest } from '../../scripts/utils/request-phase';
import { namedStepReportDir } from '../../scripts/utils/standalone-report-dir';
import { authorChanges, authorToolTargets, captureWorkUnitCandidate, releasedToolTargets } from '../../scripts/utils/work-unit-completion';
import { runWorkUnitTool, workUnitToolCurrent, workUnitToolDir } from '../../scripts/utils/work-unit-tools';
import { createBlueprintReviewDesignFixture } from '../fixtures/blueprint-review-design';
import { provisionFrameworkUnder } from '../utils/real-chain-host';
import { runUnitCasesAsync } from '../utils/unit-cases';

const target = 'src/ledger/LedgerFeature.ets';
const packagePath = 'src/ledger/build/ledger.hap';
const steps = [{ touch: { by_id: 'submit' } }, { wait_for: { by_id: 'balance_42' } }, { back: {} }, { touch: { by_id: 'open_ledger' } }, { wait_for: { by_id: 'balance_42' } }];
const plan = [{ id: 'TC-001', name: '提交账目', precondition: '已有账页', steps, expected: '先看到新余额，重新打开后仍显示 42', acceptance: ['AC-2'] }];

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
}) => Promise<void>, provider: 'observed' | 'unavailable' = 'observed', nativeRequest?: string) {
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
    const initial = prepareInitialDesignRun({ projectRoot: f.root, frameworkRoot: framework, feature: 'ledger-app-blueprint',
      adapter: 'codex', requirement: nativeRequest ?? '原始请求要求提交账目并验证持久化。', requirementSourceFiles: ['requirements/ledger.md'], sessionRef });
    const request = prepareDesignRequest({ ...initialDesignRequestOptions(f.root, framework, initial.manifest), ...(sessionRef ? { sessionRef } : {}) });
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
    await run({ root: f.root, framework, events, execute, write, designRequest: path.relative(f.root, request.requestFile).replace(/\\/g, '/'), runId,
      feature: f.feature, runDir: child.runDir, ledger, owner: owner.token, blueprintFile: f.blueprintFile, bind: f.bind,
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
    tool: operation === 'ut' ? { operation, test_targets: [testFile] } : { operation }, visualEnv: {}, history: () => events, emit: append });
  const compileChecks = (result: Awaited<ReturnType<typeof tool>>): Array<{ id: string; status: string }> => {
    const report = result.evidence.find(row => row.path.endsWith('/compile-report.json'));
    assert(report, result.detail);
    return JSON.parse(fs.readFileSync(path.join(f.root, report.path), 'utf8')).checks;
  };
  return { generated, intermediate, debug, testFile, events, append, digest, candidate, tool, compileChecks };
}

export function runAll() {
  return runUnitCasesAsync([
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
      const unbound = await f.execute({ invokeId: 'independent-testing-unbound', visualEnv: { MAISON_FIXTURE_DEVICE_WRONG_DIGEST: '1' } });
      assert.equal(trace(unbound).steps[1].balance, 41);
      assert(!unbound.binding && !unbound.executed && !unbound.successful && !unbound.conclusive_failure,
        'the behavioral failure came from a trace with an unverified package identity');
    }) },
    { name: 'an acceptance no case selected this time is untested, not failed, and the tool still passes on its native checks', run: () => withDeviceTool(async f => {
      const untested = await f.execute({ visualEnv: { MAISON_FIXTURE_DEVICE_ACCEPTANCE: 'AC-9' } });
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
    { name: '0dad87e7 build state the author left behind is neither a candidate byte nor a tool target; the UT build that rewrites it still reports', run: () => withDeviceTool(async f => {
      // Real shape: the author's debug build generated the module's build profile (run e28ffd) and its self-check UT left the
      // ignored UT intermediates (next real run's first accepted return); both were owned writes of an accepted return.
      const room = harAuthorRoom(f);
      const { generated, intermediate, debug, events, append, digest, candidate } = room;
      f.write(generated, debug);
      f.write(intermediate, '// self-check build\n');
      append({ type: 'phase_write_observed', phase: 'work-unit-author', invoke_id: 'work-unit-author-1', owned: [
        { path: target, how: 'modified', owner: 'work-unit-author', pre_sha256: null, post_sha256: digest(target) },
        { path: generated, how: 'added', owner: 'work-unit-author', pre_sha256: null, post_sha256: digest(generated) },
        { path: intermediate, how: 'added', owner: 'work-unit-author', pre_sha256: null, post_sha256: digest(intermediate) }] });
      assert.deepEqual(authorChanges(f.root, events).map(write => write.path), [target], 'only the source is an author change to read through');
      assert.deepEqual(authorToolTargets(f.root, events), [target], 'build state is not a tool target');
      const before = candidate();
      const ut = await room.tool('ut', 'independent-ut');
      assert(ut.executed && ut.successful, ut.detail);
      assert(fs.readFileSync(path.join(f.root, generated), 'utf8').includes("'test'"), 'the UT build rewrote the build profile');
      assert(fs.readFileSync(path.join(f.root, intermediate), 'utf8').includes(room.testFile), 'and its intermediates for the selected tests');
      assert.equal(candidate(), before, 'the candidate the tool checked is still current');
      // The managed debug compile regenerates the profile back (run e28ffd i12) without reporting its own targets as changed.
      const compiled = await room.tool('compile', 'independent-compile');
      assert(fs.readFileSync(path.join(f.root, generated), 'utf8').includes("'debug'"), 'the compile rewrote a file outside its targets');
      assert(!room.compileChecks(compiled).some(check => check.id === 'request_execution_inputs_changed'), JSON.stringify(room.compileChecks(compiled)));
      assert.equal(candidate(), before, 'and the candidate is still the one checked');
      const again = await room.tool('ut', 'independent-ut-again');
      assert(again.executed && again.successful, again.detail);
      // A product source the tool changes still voids it, and the reason reaches the result, not only the log.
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
