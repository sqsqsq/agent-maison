import { runUnitCasesAsync } from '../../../../../harness/tests/utils/unit-cases';
import { requestDeviceCaseStartGuidance } from '../../../../../harness/capability-registry';
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFileSync } from 'child_process';
import { createHash } from 'node:crypto';
import * as hvigor from '../../hvigor-runner';
import * as hdc from '../../hdc-runner';
import * as toolchain from '../../toolchain-probe';
import * as products from '../../product-selection';
import * as readiness from '../../../../../harness/scripts/utils/device-readiness-gate';
import * as deviceRecovery from '../../device-recovery-bridge';
import * as installer from '../../providers/device-test-install';
import * as setupGate from '../../../../../harness/scripts/utils/personal-setup-gate';
import * as native from '../../providers/device-test-run';
import { inspectRequestTargets } from '../../providers/ut-run';
import * as spawn from '../../hylyre-spawn';
import { listExecutionKeyRuns } from '../../execution-key';
import * as fingerprint from '../../build-fingerprint';
import { computeHapSha256Full, probeInstalledHapSha256 } from '../../build-fingerprint';
import { readRequestBuildInputs } from '../../request-build-inputs';
import { checkRequestTests, runExplicitRequest } from '../../../../../harness/scripts/utils/request-phase';
import { generateRequestScriptReport } from '../../../../../harness/scripts/utils/report-generator';
import type { RequestCheckContext, CheckResult } from '../../../../../harness/scripts/utils/types';
import { clearFrameworkConfigCache } from '../../../../../harness/config';
import { runCompile } from '../../../../../harness/scripts/compile';
import { prepareDesignRequest, prepareAutomaticRequest } from '../../../../../harness/scripts/utils/automatic-request';
import { prepareExplicitRequest, readRequestScriptConclusion } from '../../../../../harness/scripts/utils/capability-resolution-entry-input';
import { DEVICE_TEST_BUILD_RESULT, snapshotDeviceTestBuildInputs } from '../../device-test-build-reuse';
import { matchesNativeRequestStep, observationStepDecisionFacts } from '../../native-request-steps';
import { lintHylyrePlanMarkdown, renderRequestDevicePlan, requestDevicePlanProblems } from '../../../../../harness/scripts/utils/derived-hylyre-plan';
import { captureCaseFacts, compareCaseScreens, comparableCaseScreen, observationScreenPreview } from '../../device-case-facts';
import { resolveRequestInputs } from '../../../../../harness/scripts/utils/capability-resolution';
import { prepareWorkUnitSelection, runWorkUnitTool, workUnitSelectionProblems, workUnitToolDir } from '../../../../../harness/scripts/utils/work-unit-tools';
import { renderToolEvidence } from '../../../../../harness/scripts/utils/work-unit-evidence-view';
import { readRequestExecutionInputs } from '../../../../../harness/scripts/utils/request-execution-inputs';
import { captureWorkUnitCandidate } from '../../../../../harness/scripts/utils/work-unit-completion';
import { loadAuthoritativeEvents } from '../../../../../harness/scripts/utils/goal-runner-phase';
import * as agentInvoke from '../../../../../harness/scripts/utils/agent-invoke';
import { runWorkUnitFixture } from '../../../../../harness/tests/utils/work-unit-tool-fixture';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7d8AAAAASUVORK5CYII=', 'base64');
const repo = path.resolve(__dirname, '../../../../..');
const golden = path.join(repo, 'profiles/hmos-app/vendor/hylyre/src/hylyre/contracts/golden/step/valid');
function step(file: string, index = 0) { return { ...JSON.parse(fs.readFileSync(path.join(golden, file + '.json'), 'utf8')), index }; }
function nativeRow(planned: Record<string, Record<string, unknown>>, observation: ReturnType<typeof step>, index: number) {
  const [kind, body] = Object.entries(planned)[0];
  const echo = { [kind]: { ...body, ...(typeof body.by_text === 'string' ? { by_text: '[REDACTED]' } : {}) } };
  const actual = { ...observation, kind, index };
  if (actual.outcome.observation?.kind === 'action') actual.outcome.observation.operation = kind;
  if (actual.selector && typeof body.by_text === 'string') {
    actual.selector = { ...actual.selector, request: { kind: 'by_text', value: body.by_text, match: body.match ?? null, constraints: {} } };
  }
  return { index, step: echo, step_result: actual };
}

function writeNativeCaseFiles(stepsFile: string, stdout: string, exitCode: number) {
  const reportDir = path.dirname(stepsFile), logPath = path.join(reportDir, 'device-test-run.log');
  const command = `fixture-python -m hylyre run --steps-file ${stepsFile} --failure-dir ${path.join(reportDir, 'failures')}`;
  fs.writeFileSync(logPath, `$ ${command}\nextend value: {}\n${stdout}\nRuntime warning: invalid token [" is not supported\n`);
  fs.writeFileSync(path.join(reportDir, 'device-test-run.meta.json'), JSON.stringify({ exit_code: exitCode, run_mode: 'steps_file', command,
    steps_file_path: stepsFile, log_path: logPath }));
  return logPath;
}
/** The request case uses one model-free paired capture at each observation boundary. */
function deviceFacts(opts: Parameters<typeof spawn.spawnHylyre>[0], treeOk = true, shotOk = true, title = 'Title') {
  const argv = opts.hylyreArgv;
  assert.equal(opts.pythonScriptPath, path.resolve(__dirname, '../../capture-case-facts.py'));
  assert.equal(argv[0], '--dump-out');
  assert.equal(argv[2], '--screenshot-out');
  assert(argv.length === 4 || argv.length === 6 && argv[4] === '--device-sn');
  assert.equal(opts.maxBuffer, 24 * 1024 * 1024);
  if (treeOk) fs.writeFileSync(argv[1], JSON.stringify({ schema_version: 'hylyre-hypium-ui-dump-v1', tree: { attributes: { bounds: '[0,0][1080,2400]', type: 'screen' }, children: [
    { attributes: { bounds: '[0,0][1080,80]', type: 'Text', text: '12:00' }, children: [] },
    { attributes: { bounds: '[0,80][1080,2400]', type: 'root' }, children: [{ attributes: { bounds: '[0,100][1080,200]', type: 'Text', text: title }, children: [] }] }] } }));
  if (shotOk) fs.writeFileSync(argv[3], png);
  return { status: (treeOk ? 0 : 1) + (shotOk ? 0 : 2), stdout: '',
    stderr: [!treeOk && 'case facts tree error: device disconnected', !shotOk && 'case facts screenshot error: fixture capture failed'].filter(Boolean).join('\n') };
}
function fixture(phase: 'ut' | 'testing') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'request-execution-'));
  const reportDir = path.join(root, 'reports'); fs.mkdirSync(reportDir);
  const test = 'entry/src/ohosTest/ets/test/Selected.test.ets';
  const source = "describe('Selected', () => {\n  it('[CHAR-selected] keeps behavior', 0, () => { expect(1).assertEqual(1); });\n});\n";
  fs.mkdirSync(path.dirname(path.join(root, test)), { recursive: true }); fs.writeFileSync(path.join(root, test), source);
  fs.writeFileSync(path.join(root, 'entry/src/ohosTest/module.json5'), '{"module":{"name":"entry_test"}}');
  fs.mkdirSync(path.join(root, 'AppScope')); fs.writeFileSync(path.join(root, 'AppScope/app.json5'), '{"app":{"bundleName":"com.example.request"}}');
  fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({ project_profile: 'hmos-app' }));
  const ctx = { subject: 'request', phase, projectRoot: root, frameworkRoot: repo, frameworkRel: 'framework', harnessRoot: path.join(repo, 'harness'), reportDir,
    phaseRule: { structure_checks: {}, traceability_checks: {}, semantic_checks: {} },
    resolvedProfile: { name: 'hmos-app', profileDir: path.join(repo, 'profiles/hmos-app'), capabilities: { 'ut.run': { provider: 'hvigor_hypium', severity: 'BLOCKER' }, 'device_test.run': { provider: 'hylyre', severity: 'BLOCKER' }, 'device_test.install': { provider: 'hdc_app', severity: 'BLOCKER' } }, personalPrerequisites: {}, phasesDisabled: new Set() },
    request: { request_sha256: 'request-only', requested_result: 'check the selected behavior', requestFile: path.join(root, 'request.json'),
      reportDir, targets: { files: [], tests: phase === 'ut' ? [test] : [] },
      sourceContents: [{ path: test, content: source }], inputs: { test_plan: path.join(root, 'plan.md') }, bindings: [], baseline: {}, allowed_test_writes: [] },
    resolvedInputs: { values: {}, context: {} }, factsContext: {},
  } as unknown as RequestCheckContext;
  return { root, ctx };
}
function patch(object: object, key: string, value: unknown, restores: Array<() => void>) {
  const source = object as Record<string, unknown>; const prior = source[key]; source[key] = value; restores.push(() => { source[key] = prior; });
}
import { fixturePackage as utHap } from '../package-fixture';
function mockInstallDevice(restores: Array<() => void>, target: string, install: (file: string) => void) {
  patch(hdc, 'probeDevices', () => ({ hdcPresent: true, available: true, targets: [target] }), restores);
  patch(hdc, 'runHdcShellBmDump', () => ({ exitCode: 0, output: '{}' }), restores);
  patch(deviceRecovery, 'ensureReadyBefore', () => ({ blocked: false, note: 'fixture device ready' }), restores);
  patch(hdc, 'installHap', (file: string) => {
    assert.equal(process.env.HARNESS_HDC_TARGET, target);
    install(file);
    return { ok: true, exitCode: 0, durationMs: 1, output: 'install bundle successfully' };
  }, restores);
}
const cases: Array<{ name: string; run(): Promise<void> | void }> = [{
  name: 'owner observation decision facts ignore resolved selector geometry and preserve actual targets and queried values',
  run() {
    const touch = step('passed-action-unique-selector');
    const moved = JSON.parse(JSON.stringify(touch));
    moved.duration_ms += 140;
    moved.selector.resolution.selected.bounds = '[481,1142][603,1223]';
    moved.selector.resolution.candidates[0].bounds = moved.selector.resolution.selected.bounds;
    moved.outcome.observation.facts.center = [542,1182];
    moved.outcome.observation.facts.elapsed_ms = 500;
    assert.deepEqual(observationStepDecisionFacts(moved), observationStepDecisionFacts(touch));
    moved.selector.resolution.selected.id = 'another-row';
    assert.notDeepEqual(observationStepDecisionFacts(moved), observationStepDecisionFacts(touch));
    const wait = step('passed-assertion-presence');
    const movedWait = JSON.parse(JSON.stringify(wait));
    movedWait.selector.resolution.selected.bounds = '[4,130][1080,228]';
    movedWait.selector.resolution.candidates[0].bounds = movedWait.selector.resolution.selected.bounds;
    assert.deepEqual(observationStepDecisionFacts(movedWait), observationStepDecisionFacts(wait));
    movedWait.outcome.observation.facts.observed_present = false;
    assert.notDeepEqual(observationStepDecisionFacts(movedWait), observationStepDecisionFacts(wait));
    const queried = { ...touch, kind: 'get_component_property', outcome: { status: 'passed', observation: { kind: 'action', operation: 'get_component_property', performed: true,
      facts: { target: { id: 'entry', bounds: '[0,0][10,10]' }, property: 'checked', value: false } } } };
    const changed = JSON.parse(JSON.stringify(queried)); changed.outcome.observation.facts.value = true;
    assert.notDeepEqual(observationStepDecisionFacts(changed), observationStepDecisionFacts(queried));
  },
}, {
  name: '按产品及各自目标组装入口、随装 feature 与跨 HAR 依赖的 HSP，整组安装和回读',
  run() {
    const f = fixture('testing'), { root } = f;
    const restores: Array<() => void> = [];
    const prior = process.env.HARNESS_HDC_TARGET;
    const bundle = 'com.example.request';
    const put = (file: string, data: string | Buffer) => {
      const abs = path.join(root, file);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, data);
    };
    try {
      const { deploymentModules, deploymentTasks, collectDeployment, selectDeployment } = require('../../deployment') as typeof import('../../deployment');
      const types = { entry: 'entry', feature: 'feature', late: 'feature', common: 'har', shared: 'shared' };
      const modules = Object.entries(types).map(([name, type]) => {
        put(name + '/src/main/module.json5', JSON.stringify({ module: { name, type, deliveryWithInstall: name === 'feature' } }));
        return { name, srcPath: './' + name, targets: [{ name: name + 'Phone', applyToProducts: ['phone'] }] };
      });
      put('build-profile.json5', JSON.stringify({ app: { products: [{ name: 'phone' }] }, modules }));
      put('entry/oh-package.json5', '{"dependencies":{"common":"file:../common"}}');
      put('common/oh-package.json5', '{"dependencies":{"shared":"file:../shared"}}');
      put('shared/oh-package.json5', '{"name":"shared"}');
      const selected = deploymentModules(root, 'phone');
      assert.deepEqual(deploymentTasks(selected), [
        { task: 'assembleHap', modules: ['entry@entryPhone', 'feature@featurePhone'] },
        { task: 'assembleHsp', modules: ['shared@sharedPhone'] },
      ]);
      const build = (name: string, kind: 'hap' | 'hsp') => {
        const base = name + '/build/phone/', target = name + 'Phone';
        const file = name + '-' + target + '-signed.' + kind;
        put(base + 'intermediates/' + kind + '_metadata/' + target + '/output_metadata.json',
          JSON.stringify([{ [kind + 'Name']: file, deviceTypes: ['phone'], isSigned: true }]));
        put(base + 'outputs/' + target + '/' + file.replace('signed', 'unsigned'), 'unsigned');
        put(base + 'outputs/' + target + '/' + file, utHap(bundle, name));
      };
      build('entry', 'hap'); build('feature', 'hap');
      assert.throws(() => collectDeployment(root, 'phone', selected), /sharedPhone/);
      build('shared', 'hsp');
      const members = collectDeployment(root, 'phone', selected);
      assert.equal(members.length, 3);
      assert.deepEqual(selectDeployment([...members].reverse(), 'phone'), members);
      assert.throws(() => selectDeployment(members, 'tablet'), /入口/);
      const installed = members.map(item => ({ name: item.module, path: '/data/app/' + item.module + '.' + item.kind, sha256: item.sha256 }));
      assert.equal(fingerprint.matchInstalled(installed, members), 'match');
      const extra = { name: 'entry_test', path: '/data/app/entry_test.hap', sha256: 'c'.repeat(64) };
      const tests = fingerprint.declaredTestModules(root);
      assert.equal(fingerprint.matchInstalled([...installed, extra], members, tests), 'match');
      assert.equal(fingerprint.matchInstalled([...installed, extra], members.slice(-1), 'ut'), 'match');
      assert.equal(fingerprint.matchInstalled([...installed, { ...extra, name: 'old_feature' }], members, tests), 'mismatch');
      assert.equal(fingerprint.matchInstalled([...installed, extra], members.slice(0, 2), tests), 'mismatch');
      assert.equal(fingerprint.matchInstalled([...installed, extra], members, tests), 'match');
      assert.equal(fingerprint.matchInstalled(installed.slice(0, 2), members), 'mismatch');
      installed[2].sha256 = '';
      assert.equal(fingerprint.matchInstalled(installed, members), 'unreadable');
      installed[2].sha256 = 'b'.repeat(64);
      assert.equal(fingerprint.matchInstalled(installed, members), 'mismatch');
      process.env.HARNESS_HDC_TARGET = 'fixture-device';
      mockInstallDevice(restores, 'fixture-device', () => { throw new Error('不能单独安装入口'); });
      patch(fingerprint, 'readDeviceType', () => 'phone', restores);
      patch(fingerprint, 'probeInstalledHaps', () => null, restores);
      let calls = 0;
      let output = 'install bundle successfully';
      patch(hdc, 'installPackages', (files: string[]) => {
        calls++;
        assert.deepEqual(files, members.map(item => path.resolve(root, item.path)));
        return { ok: true, exitCode: 0, durationMs: 1, output };
      }, restores);
      const install = () => installer.installDeviceTestApp({ projectRoot: root, harnessRoot: f.ctx.harnessRoot, reportDir: f.ctx.reportDir,
        phase: 'testing', hapPath: path.resolve(root, members[0].path), expectedHapSha256Full: '', artifacts: members, forbidUninstall: true });
      const result = install();
      assert(result.ok, JSON.stringify(result.errors));
      assert.equal(result.hapSha256Full, null);
      assert.deepEqual(result.artifacts, members);
      output = 'exit 0';
      assert.equal(install().ok, false);
      assert.equal(calls, 2);
      put(members[2].path, 'changed');
      assert.equal(install().ok, false);
      assert.equal(calls, 2);
    } finally {
      restores.reverse().forEach(restore => restore());
      if (prior === undefined) delete process.env.HARNESS_HDC_TARGET; else process.env.HARNESS_HDC_TARGET = prior;
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
}, {
  name: '缺少签名声明时实际构建只采用本轮生成且配对有效的制品',
  run() {
    const { root, ctx } = fixture('testing');
    const restores: Array<() => void> = [];
    const put = (file: string, bytes: string | Buffer) => {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, bytes);
    };
    try {
      const provider = require('../../providers/device-test-build') as typeof import('../../providers/device-test-build');
      const base = 'entry/build/phone/outputs/default/', signed = base + 'entry-default-signed.hap';
      const unsigned = base + 'entry-default-unsigned.hap';
      const product = 'phone';
      put('build-profile.json5', JSON.stringify({ app: { products: [{ name: product, signingConfig: 'default' }] }, modules: [{ name: 'entry', srcPath: './entry' }] }));
      put('entry/src/main/module.json5', '{"module":{"name":"entry","type":"entry"}}');
      put('entry/build/phone/intermediates/hap_metadata/default/output_metadata.json', JSON.stringify([{ hapName: path.basename(signed), isSigned: true }]));
      let calls = 0, variant = 'old';
      const produce = () => {
        const bytes = utHap('com.example.request', 'entry');
        bytes[10] = calls;
        put(unsigned, 'unsigned ' + calls);
        put(signed, bytes);
      };
      produce();
      patch(hvigor, 'runHvigorAssembleApp', () => {
        calls++;
        if (variant !== 'old') produce();
        if (variant === 'stale') fs.utimesSync(path.join(root, signed), new Date(0), new Date(0));
        return { executed: true, exitCode: 0, durationMs: 1, errors: [], successMarkerFound: true,
          logExcerpt: 'BUILD SUCCESSFUL', signSkipped: variant === 'skipped' };
      }, restores);
      const run = () => provider.runDeviceTestAppBuild({ projectRoot: root, harnessRoot: ctx.harnessRoot, frameworkRoot: repo, reportDir: ctx.reportDir, phase: 'testing', product });
      assert.equal(snapshotDeviceTestBuildInputs(root, product, 'debug'), null);
      const old = run();
      assert.equal(old.hvigor.executed, true, old.hvigor.logExcerpt);
      assert.equal(old.hapPath, null);
      variant = 'fresh';
      const current = run();
      assert.equal(current.hapPath, path.join(root, signed), JSON.stringify(current.hvigor.diagnostics));
      assert.deepEqual(current.artifacts?.map(item => item.sha256), [computeHapSha256Full(path.join(root, signed))]);
      assert.equal(current.reused, false);
      for (variant of ['old', 'skipped', 'stale']) {
        const result = run();
        assert.equal(result.hapPath, null, variant);
        assert.equal(result.artifacts, undefined, variant);
      }
      assert.equal(calls, 5);
    } finally { restores.reverse().forEach(restore => restore()); fs.rmSync(root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  },
}, {
  name: 'OHPM 依赖按实际安装位置就近取用，缺签名不抹掉编译和 UT 范围',
  run() {
    const { root, ctx } = fixture('ut');
    const put = (file: string, data: string) => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), data);
    };
    try {
      const bp = { app: { products: [{ name: 'phone', signingConfig: 'default' }] }, modules: [{ name: 'entry', srcPath: './entry' }] };
      const profile = () => put('build-profile.json5', JSON.stringify(bp));
      profile();
      put('entry/oh-package.json5', '{"dependencies":{"liba":"^1.0.0"}}');
      const installed = 'oh_modules/.ohpm/liba@1.0.0/oh_modules/';
      put(installed + 'liba/oh-package.json5', '{"name":"liba","version":"1.0.0","dependencies":{"libb":"1.0.0"}}');
      put(installed + 'libb/oh-package.json5', '{"name":"libb","version":"1.2.0"}');
      fs.mkdirSync(path.join(root, 'entry/oh_modules'));
      fs.symlinkSync(path.join(root, installed, 'liba'), path.join(root, 'entry/oh_modules/liba'), 'junction');
      const read = (phase: 'compile' | 'ut') => readRequestBuildInputs(root, repo, phase, ctx.request.targets.tests);
      assert.deepEqual(read('ut')?.scope, ['entry']);
      assert(read('compile')?.sha256);
      assert.equal(snapshotDeviceTestBuildInputs(root, 'phone', 'debug'), null);
      Object.assign(bp.app, { signingConfigs: [{ name: 'default', material: { storeFile: '' } }] });
      profile();
      assert.equal(read('compile')?.artifactEligible, false);
      assert.match(read('ut')!.signing!, /签名材料不可用/);
      delete (bp.app.products[0] as { signingConfig?: string }).signingConfig;
      profile();
      const first = read('compile')?.sha256;
      assert(first);
      put('oh_modules/libb/oh-package.json5', '{"name":"libb","version":"2.0.0"}');
      assert.equal(read('compile')?.sha256, first);
      put(installed + 'libb/Index.ets', 'export const b = 2');
      assert.notEqual(read('compile')?.sha256, first);
      put('entry/oh-package.json5', '{"dependencies":{"liba":"file:../../outside"}}');
      assert.equal(read('compile'), null);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  },
}, {
  name: 'native step echoes preserve private values while binding the visible text and nested device destination',
  run() {
    const wait = { wait_for: { by_text: 'Receipt 123456', match: 'exact' } };
    const result = nativeRow(wait, step('passed-assertion-presence'), 0);
    result.step_result.selector.request.value = 'Receipt [REDACTED]';
    assert(matchesNativeRequestStep(wait, result.step, result.step_result));
    result.step_result.selector.request.value = 'Unrelated target [REDACTED]';
    assert(!matchesNativeRequestStep(wait, result.step, result.step_result));
    const unboundFailure = nativeRow(wait, step('failed-assertion-mismatch-presence'), 0);
    unboundFailure.step_result.selector.request = { kind: 'composite', value: null, match: null, constraints: {} };
    assert(!matchesNativeRequestStep(wait, unboundFailure.step, unboundFailure.step_result), 'a redacted echo cannot identify a missing text predicate');

    const touch = { touch: { by_text: '添加管理卡片', match: 'exact' } };
    const transportFailure = nativeRow(touch, { ...step('failed-internal-unexpected-exception'), selector: null,
      diagnostic: 'Fail to get uitree, err:Fail to pull uitree, err: DumpLayout saved to:/data/local/tmp/layout_1009482503793.json\n',
      outcome: { status: 'failed', failure: { domain: 'internal', code: 'internal.unexpected_exception', facts: { exception_type: 'HypiumOperationFailError' } } },
    }, 0);
    assert(matchesNativeRequestStep(touch, transportFailure.step, transportFailure.step_result), 'the original UI transport failure is attributable');
    const otherwiseUnbound = { ...transportFailure.step_result, diagnostic: 'different native failure' };
    assert(!matchesNativeRequestStep(touch, transportFailure.step, otherwiseUnbound));
    const falsePass = { ...transportFailure.step_result, outcome: { status: 'passed', observation: { kind: 'action', operation: 'touch', performed: true } } };
    assert(!matchesNativeRequestStep(touch, transportFailure.step, falsePass));

    const swipe = { swipe: { direction: 'up', area: { by_text: 'Activity' } } };
    const move = nativeRow(swipe, step('passed-action-no-selector-wait'), 0);
    const echoedSwipe = { swipe: { ...swipe.swipe, area: { by_text: '[REDACTED]' } } };
    move.step_result.selector = { request: { kind: 'by_text', value: 'Activity', match: null, constraints: {} } };
    assert(matchesNativeRequestStep(swipe, echoedSwipe, move.step_result));
    move.step_result.selector.request.value = 'Unrelated area';
    assert(!matchesNativeRequestStep(swipe, echoedSwipe, move.step_result));
  },
}, {
  name: 'ddcc7160 HMOS prepare grants same-module registration and execution counts only selected Hypium cases',
  async run() {
    const f = fixture('ut'), restores: Array<() => void> = [];
    const oldClaude = process.env.CLAUDE_CONFIG_DIR;
    try {
      process.env.CLAUDE_CONFIG_DIR = path.join(f.root, 'claude');
      const session = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects/fixture/registration.jsonl');
      fs.mkdirSync(path.dirname(session), { recursive: true });
      const test = 'entry/src/ohosTest/ets/spec/Selected.ets';
      fs.mkdirSync(path.dirname(path.join(f.root, test)), { recursive: true });
      fs.renameSync(path.join(f.root, f.ctx.request.targets.tests[0]), path.join(f.root, test));
      const registration = 'entry/src/ohosTest/ets/test/List.test.ets';
      const foreign = 'other/src/ohosTest/ets/test/List.test.ets';
      const helper = 'entry/src/ohosTest/ets/test/Helper.test.ets';
      const source = 'entry/src/main/ets/search.ets';
      for (const file of [foreign, source]) fs.mkdirSync(path.dirname(path.join(f.root, file)), { recursive: true });
      fs.writeFileSync(path.join(f.root, source), 'export const bankName = "Bank";');
      fs.writeFileSync(path.join(f.root, 'other/src/ohosTest/module.json5'), '{"module":{"name":"other_test"}}');
      const registrationSource = "import selected from '../spec/Selected';\nexport default function testsuite() { selected(); }\n";
      fs.writeFileSync(path.join(f.root, foreign), registrationSource);
      fs.writeFileSync(path.join(f.root, helper), 'export const helper = 1;');
      fs.writeFileSync(path.join(f.root, 'build-profile.json5'), JSON.stringify({ modules: [
        { name: 'entry', srcPath: './entry' }, { name: 'other', srcPath: './other' },
      ] }));
      fs.writeFileSync(path.join(f.root, '.gitignore'), 'claude/\nreports/\nentry.hap\nexplicit-request.json\n');
      const git = (...args: string[]) => execFileSync('git', args, { cwd: f.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git('init', '-q');
      git('add', '.');
      git('-c', 'user.name=UT Fixture', '-c', 'user.email=ut@example.invalid', 'commit', '-qm', 'clean UT baseline');
      const rows: object[] = [];
      const event = (value: object) => rows.push({ sessionId: 'registration', cwd: f.root, timestamp: new Date().toISOString(), ...value });
      const tool = (name: string, input: object, output: string) => {
        const id = 'call-' + rows.length;
        event({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
        event({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output }] } });
      };
      const flush = () => fs.writeFileSync(session, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
      event({ type: 'user', uuid: 'same-request', message: { role: 'user', content: '验证银行搜索并维护 Hypium 注册。' } });
      const baseline = git('rev-parse', 'HEAD');
      tool('Bash', { command: 'git rev-parse HEAD' }, baseline);
      tool('Bash', { command: 'git status --porcelain' }, git('status', '--porcelain'));
      tool('Read', { file_path: path.join(f.root, source) }, fs.readFileSync(path.join(f.root, source), 'utf8'));
      event({ type: 'assistant', message: { role: 'assistant', content: `本请求验证银行搜索。依据 ${source}，Q1=否，Q2=否，Q3=否，依赖结果=否，跨部件=否，预期明确=是，做法唯一=是。` } });
      flush();
      const args = { phase: 'ut', target: source, 'test-target': test, 'allow-test-write': [test, registration],
        'session-ref': session + '#same-request', 'prepare-request': true, 'report-dir': 'reports/prepared' };
      const publicRequest = (args: Record<string, unknown>) => runExplicitRequest({ projectRoot: f.root, frameworkRoot: repo, args });
      const written = prepareAutomaticRequest(f.root, repo, args);
      const requestPath = path.join(f.root, written.requestFile);
      const parseOptions = { projectRoot: f.root, frameworkRoot: repo, phase: 'ut', ...written };
      const prepare = () => prepareExplicitRequest(parseOptions);
      const pending = prepare();
      assert.equal(pending.intake_context?.user.id, 'same-request', 'exercise the native writer path');
      assert.equal(pending.baseline.base, undefined);
      assert.deepEqual(pending.targets.tests, [test]);
      assert.deepEqual(pending.test_registrations, [registration]);
      assert.deepEqual(pending.allowed_test_writes, [registration, test].sort());
      assert.deepEqual(pending.bindings.find(binding => binding.path === registration), { path: registration, exists: false, sha256: null });
      const beforeRejection = fs.readFileSync(requestPath);
      assert.throws(() => prepareAutomaticRequest(f.root, repo, { ...args, 'allow-test-write': [test, registration, foreign] }),
        (error: Error) => error.message.includes('allowed_test_writes') && error.message.includes(foreign));
      assert.deepEqual(fs.readFileSync(requestPath), beforeRejection, 'failed preparation preserves the original request bytes');

      fs.writeFileSync(path.join(f.root, registration), registrationSource);
      tool('Write', { file_path: path.join(f.root, registration), content: registrationSource }, 'File written');
      flush();
      assert(git('status', '--short', '--untracked-files=all').includes(registration));
      const prepared = prepare();
      assert(!prepared.intake_context?.targets.includes(registration), 'a native edit does not broaden the product target');
      assert.deepEqual(prepared.targets.files, [source]);
      assert(prepared.bindings.find(binding => binding.path === registration)?.sha256);

      const inferred = inspectRequestTargets(f.root, [], [test, registration, foreign, helper, source], true);
      assert.deepEqual(inferred.caseFiles, [test], 'write grants infer only actual Hypium cases');
      assert.deepEqual(inferred.registrationFiles, [registration]);
      assert.deepEqual(inferred.rejectedWrites, [foreign, helper, source]);

      const { intake_context: _intake, ...original } = JSON.parse(fs.readFileSync(requestPath, 'utf8'));
      const legacyOptions = { ...parseOptions, requestFile: 'explicit-request.json', reportDir: 'reports/explicit' };
      const prepareLegacy = (overrides: Record<string, unknown> = {}) => {
        fs.writeFileSync(path.join(f.root, legacyOptions.requestFile), JSON.stringify({ ...original, ...overrides }));
        return prepareExplicitRequest(legacyOptions);
      };
      assert.throws(() => prepareLegacy({ targets: { ...original.targets, files: [source, registration] } }),
        /allowed_test_writes.*List\.test\.ets/, 'an explicit source declaration still conflicts with a write grant');
      assert.deepEqual(prepareLegacy({ targets: { ...original.targets, tests: [test, registration] } }).targets.tests,
        [test], 'former combined target lists retain their roles');
      const readOnly = prepareLegacy({ allowed_test_writes: [] });
      assert.deepEqual(readOnly.test_registrations, [registration]);
      assert.deepEqual(readOnly.allowed_test_writes, []);

      let executions = 0, builds = 0, total = 1;
      const hap = path.join(f.root, 'entry.hap'); fs.writeFileSync(hap, 'same built bytes across registration changes');
      patch(products, 'resolveProductSelection', () => ({ product: 'phone' }), restores);
      patch(readiness, 'applyPhaseEntryDeviceGate', async () => ({ ok: true, notes: [] }), restores);
      patch(hdc, 'resolveExecutionDeviceIdentity', () => ({ device: 'test-serial', display_env: '1080x1920' }), restores);
      patch(hdc, 'discoverOhosTestArtifacts', () => ({ signedPath: hap, artifactValidation: { status: 'valid' } }), restores);
      patch(toolchain, 'computeHvigorConfigDigest', () => 'actual-tools', restores);
      patch(hvigor, 'runHvigorBuild', (opts: { reportDir: string }) => {
        builds++; const logPath = path.join(opts.reportDir, 'build.log'); fs.writeFileSync(logPath, 'BUILD SUCCESSFUL');
        return { executed: true, exitCode: 0, successMarkerFound: true, durationMs: 1, logExcerpt: 'BUILD SUCCESSFUL', logPath, errors: [], builtHap: { path: hap, sha256: computeHapSha256Full(hap) } };
      }, restores);
      patch(hvigor, 'runHvigorTest', (opts: { reportDir: string; testClasses: string[] }) => {
        executions++; assert.deepEqual(opts.testClasses, ['sample_unit']);
        const logPath = path.join(opts.reportDir, 'hdc-test.entry.log'); fs.writeFileSync(logPath, 'OHOS_REPORT_RESULT: PASSED');
        return { executed: true, exitCode: 0, durationMs: 1, logExcerpt: 'native results', logPath, testResult: { total, passed: total, failed: 0, skipped: 0, failures: [] }, errors: [] };
      }, restores);
      const sourceText = prepared.sourceContents.find(file => file.path === test)!.content;
      const updateTest = (content: string, prepareRequest = prepare) => {
        fs.writeFileSync(path.join(f.root, test), content);
        f.ctx.request = prepareRequest();
      };
      const run = () => checkRequestTests(f.ctx);
      for (const [content, detail] of [
        [sourceText.replace("'Selected'", "'sample unit'"), '"sample unit" 非法，仅允许 ASCII 字母、数字及 ._-'],
        [sourceText.replace("'Selected'", 'groupName'), '缺少字符串字面量 Hypium 组名'],
        ["describe('sample_unit', () => {});\n", '缺少可执行的 Hypium it(...) 用例'],
      ]) {
        updateTest(content, prepareLegacy);
        const checks = await run();
        assert(checks.some(check => check.id === 'request_ut_native' && check.status === 'FAIL' && check.details.includes(test) && check.details.includes(detail)), JSON.stringify(checks));
      }
      assert.equal(builds, 0); assert.equal(executions, 0);
      updateTest(sourceText.replace("'Selected'", "'sample_unit'"));
      f.ctx.reportDir = path.join(f.root, written.reportDir);
      patch(setupGate, 'ensurePersonalSetup', () => ({ ok: true }), restores);
      assert.equal(await publicRequest({ phase: 'ut', 'request-file': written.requestFile, 'report-dir': written.reportDir }), 0,
        'execute the same native request after the registration returns through intake');
      const report = JSON.parse(fs.readFileSync(path.join(f.ctx.reportDir, 'script-report.json'), 'utf8'));
      assert(report.checks.some((check: CheckResult) => check.id === 'request_test_execution' && check.status === 'PASS' && check.details.includes('total=1')));
      const selected = report.checks.find((check: CheckResult) => check.id === 'request_ut_native').structured.request_ut_sources;
      assert.deepEqual(selected.map((source: { file: string }) => source.file), [test]);
      assert.equal(selected[0].cases.length, 1);
      const expectation = report.checks.find((check: CheckResult) => check.id === 'request_expectation_source')!;
      assert.equal(expectation.status, 'PASS', expectation.details);
      assert.deepEqual(expectation.affected_files, [test]);
      assert.equal(executions, 1);
      const reused = await run();
      assert(reused.some(check => check.details?.includes('reused_by_execution_key')));
      assert.equal(executions, 1);
      const oldRegistration = f.ctx.request.bindings.find(binding => binding.path === registration)?.sha256;
      fs.appendFileSync(path.join(f.root, registration), '// registration input changed\n');
      f.ctx.request = prepare();
      await run();
      assert.notEqual(f.ctx.request.bindings.find(binding => binding.path === registration)?.sha256, oldRegistration);
      assert.equal(executions, 2, 'registration bytes invalidate earlier execution even when built bytes match');

      f.ctx.forceDevice = true; total = 2;
      const mismatched = await run();
      assert(mismatched.some(check => check.id === 'request_ut_native' && check.status === 'FAIL' && check.details.includes('requested=1; actual=2')), JSON.stringify(mismatched));
    } finally {
      restores.reverse().forEach(restore => restore());
      if (oldClaude === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldClaude;
      fs.rmSync(f.root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    }
  },
}, {
  name: '1804 UT request reuses only complete same-input success; fresh, input changes, failed and interrupted attempts execute',
  async run() {
    const f = fixture('ut'); const restores: Array<() => void> = [];
    const old = process.env.HARNESS_HDC_TARGET; process.env.HARNESS_HDC_TARGET = 'test-serial';
    try {
      let executions = 0, builds = 0, failed = false, crash = false, blocked = false, crashBuild = false;
      const hap = path.join(f.root, 'entry.hap'); fs.writeFileSync(hap, 'actual test package');
      patch(hvigor, 'listBuildProfileModules', () => [{ name: 'entry', srcPath: 'entry' }], restores);
      patch(products, 'resolveProductSelection', () => ({ product: 'phone', source: 'sole_candidate' }), restores);
      patch(readiness, 'applyPhaseEntryDeviceGate', async () => ({ ok: !blocked, reason: blocked ? 'device locked' : undefined, notes: [] }), restores);
      patch(hdc, 'resolveExecutionDeviceIdentity', () => ({ device: 'test-serial', display_env: '1080x1920' }), restores);
      patch(hdc, 'discoverOhosTestArtifacts', () => ({ signedPath: hap, artifactValidation: { status: 'valid' } }), restores);
      patch(toolchain, 'computeHvigorConfigDigest', () => 'actual-tools', restores);
      patch(hvigor, 'runHvigorBuild', (opts: { reportDir: string }) => {
        builds++; if (crashBuild) throw new TypeError('build transport crashed'); const logPath = path.join(opts.reportDir, 'build.log'); fs.writeFileSync(logPath, 'BUILD SUCCESSFUL current-build=' + builds);
        return { executed: true, exitCode: 0, successMarkerFound: true, durationMs: 1, logExcerpt: 'BUILD SUCCESSFUL', logPath, errors: [], builtHap: { path: hap, sha256: computeHapSha256Full(hap) },
          buildInvocation: { module: 'entry', target: 'ohosTest', task: 'assembleHap', product: 'phone', buildMode: 'test' } };
      }, restores);
      patch(hvigor, 'runHvigorTest', (opts: { reportDir: string; testClasses: string[]; prebuild: unknown }) => {
        executions++; assert.deepEqual(opts.testClasses, ['Selected']); assert(opts.prebuild);
        if (crash) throw new TypeError('native transport crashed');
        const logPath = path.join(opts.reportDir, 'hdc-test.entry.log'); fs.writeFileSync(logPath, failed ? 'OHOS_REPORT_RESULT: FAILED' : 'OHOS_REPORT_RESULT: PASSED');
        return { executed: true, exitCode: failed ? 1 : 0, durationMs: 1, logExcerpt: 'actual native results', logPath,
          testResult: { total: 1, passed: failed ? 0 : 1, failed: failed ? 1 : 0, skipped: 0, failures: [],
            ...(failed ? { native_summary: { total: 1, passed: 0, failure: 0, error: 1, skipped: 0 } } : {}) }, errors: [] };
      }, restores);
      const run = () => checkRequestTests(f.ctx);
      const summaryOf = (check: CheckResult | undefined) => (check?.structured as {
        request_ut_native_summary?: hvigor.HypiumTestResult['native_summary'];
      } | undefined)?.request_ut_native_summary;
      const legacy = await run();
      assert(legacy.some(check => check.id === 'request_test_execution' && check.status === 'PASS'));
      assert.equal(summaryOf(legacy.find(check => check.id === 'request_ut_native')), undefined);
      await run(); assert.equal(executions, 1); assert.equal(builds, 2, 'current package must be rebuilt before reuse');
      assert.match(fs.readFileSync(path.join(listExecutionKeyRuns(f.ctx.reportDir, 'ut')[0].runDir, 'hvigor-build.entry.log'), 'utf8'), /current-build=2/, 'reused native test evidence cannot overwrite the current build log');
      assert((await run()).some(check => check.details.includes('reused_by_execution_key'))); assert.equal(executions, 1);
      const previous = listExecutionKeyRuns(f.ctx.reportDir, 'ut')[0];
      fs.unlinkSync(path.join(previous.runDir, 'frozen.hdc-test.entry.log'));
      await run(); assert.equal(executions, 2, 'missing native log reruns');
      fs.writeFileSync(hap, 'changed test package'); await run(); assert.equal(executions, 3);
      f.ctx.forceDevice = true; failed = true;
      const checks = await run(); assert(checks.some(check => check.id === 'request_test_execution' && check.status === 'FAIL'));
      const nativeError = checks.find(check => check.id === 'request_ut_native');
      assert(nativeError);
      assert.deepEqual(summaryOf(nativeError), { total: 1, passed: 0, failure: 0, error: 1, skipped: 0 });
      assert.equal(nativeError.failure_kind, undefined, 'native Error does not assign product responsibility');
      const original = nativeError.affected_files?.[0];
      assert(original);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root, original), 'utf8')).testResult.native_summary, summaryOf(nativeError));
      f.ctx.forceDevice = false; await run(); assert.equal(executions, 5, 'a new request must never replay the old FAIL');
      failed = false; await run(); assert.equal(executions, 6, 'failure must not be hidden by older success');
      f.ctx.forceDevice = true; crash = true;
      const gap = await run(); assert(gap.some(check => check.failure_kind === 'framework_bug' && check.status === 'SKIP'));
      assert.equal(listExecutionKeyRuns(f.ctx.reportDir, 'ut')[0].record.outcome, 'started');
      f.ctx.forceDevice = false; crash = false; await run(); assert.equal(executions, 8, 'interrupted attempt must hide older success');
      f.ctx.forceDevice = true; blocked = true; const external = await run(); assert(external.some(check => check.failure_kind === 'device_blocked'));
      f.ctx.forceDevice = false; blocked = false; await run(); assert.equal(executions, 9, 'unlocking after a blocked request must not resurrect an older success');
      crashBuild = true; const buildGap = await run(); assert(buildGap.some(check => check.failure_kind === 'framework_bug'));
      crashBuild = false; await run(); assert.equal(executions, 10, 'a newer failed build must hide old success');
      assert(listExecutionKeyRuns(f.ctx.reportDir, 'ut').every(run => !run.record.goal_invocation));
    } finally { restores.reverse().forEach(restore => restore()); if (old === undefined) delete process.env.HARNESS_HDC_TARGET; else process.env.HARNESS_HDC_TARGET = old; fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  },
}, {
  name: 'verification-only HMOS UT installs only its current authorized same-bundle test HAP on the exact device',
  async run() {
    const f = fixture('ut'), restores: Array<() => void> = [];
    const envKeys = /^HARNESS_HDC_TARGET$|^MAISON_DEVICE_/;
    const priorEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => envKeys.test(name)));
    const bundle = 'com.example.request', device = 'authorized-test-serial';
    process.env.HARNESS_HDC_TARGET = 'ambient-other-serial';
    try {
      const dir = path.join(f.root, 'entry/build/phone/outputs/ohosTest');
      const hap = path.join(dir, 'entry-ohosTest-signed.hap');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'entry-ohosTest-unsigned.hap'), 'local unsigned pair');
      fs.mkdirSync(path.join(f.root, 'entry/src/main'), { recursive: true });
      fs.writeFileSync(path.join(f.root, 'entry/src/main/module.json5'), '{"module":{"type":"entry"}}');
      fs.writeFileSync(path.join(f.root, 'build-profile.json5'), '{"app":{"products":[{"name":"phone"}]},"modules":[{"name":"entry","srcPath":"./entry"}]}');
      let builds = 0, gates = 0, selects = 0, selected = device;
      let duringReadiness: (() => void) | undefined;
      const actions: string[][] = [];
      const packageQueries: string[][] = [];
      const fakeSpawn = (_binary: string, args: string[]) => {
        let stdout = '';
        if (args.slice(-2).join(' ') === 'list targets') stdout = device;
        if (args.includes('bm') && args.includes('dump')) packageQueries.push(args);
        if (args.includes('install') || args.includes('test')) {
          actions.push(args);
          stdout = args.includes('install') ? 'install bundle successfully'
            : 'OHOS_REPORT_RESULT: stream=Tests run: 1, Failure: 0, Error: 0, Pass: 1, Ignore: 0';
        }
        return { status: 0, stdout, stderr: '', pid: 0, signal: null, output: [] };
      };
      patch(require('node:child_process'), 'spawnSync', fakeSpawn, restores);
      hdc.resetHdcExecutableCache();
      hdc.resetHdcServerWarmState();
      patch(hvigor, 'listBuildProfileModules', () => [{ name: 'entry', srcPath: 'entry' }], restores);
      patch(products, 'resolveProductSelection', () => ({ product: 'phone', source: 'sole_candidate' }), restores);
      patch(readiness, 'selectDeviceExecutionTarget', (opts: { env: NodeJS.ProcessEnv }) => {
        selects++;
        assert.equal(opts.env.HARNESS_HDC_TARGET, device);
        return { target: { serial: selected, targetKind: 'real' }, env: { HARNESS_HDC_TARGET: selected } };
      }, restores);
      patch(readiness, 'applyPhaseEntryDeviceGate', async (opts: { exactTarget?: string }) => {
        gates++;
        assert.equal(opts.exactTarget, device);
        assert.equal(process.env.HARNESS_HDC_TARGET, device);
        duringReadiness?.();
        return { ok: true, notes: [] };
      }, restores);
      patch(deviceRecovery, 'ensureReadyBefore', () => ({ blocked: false, note: '' }), restores);
      patch(hdc, 'resolveExecutionDeviceIdentity', () => ({ device: process.env.HARNESS_HDC_TARGET, display_env: '' }), restores);
      patch(toolchain, 'computeHvigorConfigDigest', () => 'fixture-tools', restores);
      patch(hvigor, 'runHvigorBuild', () => {
        builds++;
        return { executed: true, exitCode: 0, successMarkerFound: true, durationMs: 1, logExcerpt: 'BUILD SUCCESSFUL', errors: [],
          builtHap: { path: hap, sha256: computeHapSha256Full(hap) },
          buildInvocation: { module: 'entry', target: 'ohosTest', task: 'assembleHap', product: 'phone', buildMode: 'test' } };
      }, restores);
      const grant = { bundle, device, testModulesAuthorized: true as const };
      const run = (managed: NonNullable<RequestCheckContext['request']['managed_tool']>) => {
        f.ctx.request.managed_tool = managed;
        return checkRequestTests(f.ctx);
      };
      const gap = (checks: CheckResult[]) => checks.some(check => check.status === 'SKIP' && check.failure_kind === 'verification_evidence_gap');
      assert(gap(await run({ verificationOnly: true, verifyExisting: true, installedTarget: grant })));
      assert(gap(await run({ verificationOnly: true })));
      assert(gap(await run({ verificationOnly: true, sourceInstallTarget: { bundle, device } })));
      assert(gap(await run({ verificationOnly: true, sourceInstallTarget: { ...grant, bundle: 'wrong.bundle' } })));
      assert.deepEqual([selects, builds, gates, actions.length], [0, 0, 0, 0]);

      selected = 'wrong-device';
      assert((await run({ verificationOnly: true, sourceInstallTarget: grant })).some(check => check.failure_kind === 'device_blocked'));
      assert.deepEqual([builds, gates, actions.length], [0, 0, 0]);

      selected = device;
      fs.writeFileSync(hap, utHap('wrong.bundle'));
      assert(gap(await run({ verificationOnly: true, sourceInstallTarget: grant })));
      assert.deepEqual([builds, gates, actions.length], [1, 0, 0]);

      fs.writeFileSync(hap, utHap(bundle));
      const moduleConfig = path.join(f.root, 'entry/src/ohosTest/module.json5');
      duringReadiness = () => fs.writeFileSync(moduleConfig, '{"module":{"name":"unselected_module"}}');
      const authorized = await run({ verificationOnly: true, sourceInstallTarget: grant });
      assert(authorized.some(check => check.id === 'request_test_execution' && check.status === 'PASS'), JSON.stringify(authorized));
      assert.deepEqual([builds, gates, actions.length], [2, 1, 2]);
      assert.deepEqual(actions[0], ['-t', device, 'install', '-r', hap]);
      assert.deepEqual(actions[1].slice(0, 9), ['-t', device, 'shell', 'aa', 'test', '-b', bundle, '-m', 'entry_test']);
      assert.deepEqual(packageQueries, [['-t', device, 'shell', 'bm', 'dump', '-n', bundle]]);
      assert.equal(JSON.parse(fs.readFileSync(moduleConfig, 'utf8')).module.name, 'unselected_module');

      fs.writeFileSync(moduleConfig, '{"module":{"name":"entry_test"}}');
      f.ctx.reportDir = path.join(f.root, 'bundle-drift');
      duringReadiness = () => fs.writeFileSync(path.join(f.root, 'AppScope/app.json5'), '{"app":{"bundleName":"unselected.bundle"}}');
      const drift = await run({ verificationOnly: true, sourceInstallTarget: grant });
      assert(drift.some(check => check.status !== 'PASS' && check.details.includes('当前工程 bundle 与本次装机授权不符')), JSON.stringify(drift));
      assert.deepEqual([builds, gates, actions.length, packageQueries.length], [3, 2, 2, 1]);
    } finally {
      restores.reverse().forEach(restore => restore());
      hdc.resetHdcExecutableCache();
      hdc.resetHdcServerWarmState();
      for (const name of Object.keys(process.env).filter(key => envKeys.test(key))) delete process.env[name];
      Object.assign(process.env, priorEnv);
      fs.rmSync(f.root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    }
  },
}, {
  name: '1804 installed HAP fingerprint reads native bundle JSON and byte digests, never local/version-only evidence',
  run() {
    const restores: Array<() => void> = []; let output = JSON.stringify({ name: 'com.example.request', versionCode: 1, hapModuleInfos: [{ name: 'entry', hapPath: '/data/app/el1/bundle/public/com.example.request/entry.hap' }] }); let denied = false;
    try {
      patch(hdc, 'resolveHdcExecutableSync', () => 'hdc', restores);
      patch(hdc, 'runHdcRaw', (_exe: string, argv: string[]) => { if (argv[3] === 'bm') { assert.deepEqual(argv, ['-t', 'serial', 'shell', 'bm', 'dump', '-n', 'com.example.request']); return { status: 0, stdout: output }; } assert.deepEqual(argv.slice(0, 5), ['-t', 'serial', 'shell', 'sha256sum', '/data/app/el1/bundle/public/com.example.request/entry.hap']); return { status: denied ? 1 : 0, stdout: 'a'.repeat(64) + '  ' + argv[4] }; }, restores);
      assert.match(probeInstalledHapSha256('com.example.request', 'serial')!, /^[a-f0-9]{64}$/);
      denied = true; assert.equal(probeInstalledHapSha256('com.example.request', 'serial'), null); denied = false;
      output = '{"name":"com.example.request","versionCode":1}'; assert.equal(probeInstalledHapSha256('com.example.request', 'serial'), null);
      output = '{"name":"wrong.bundle","hapModuleInfos":[{"name":"entry","hapPath":"/data/a.hap"}]}'; assert.equal(probeInstalledHapSha256('com.example.request', 'serial'), null);
      assert.equal(probeInstalledHapSha256('com.example.request', null), null);
    } finally { restores.reverse().forEach(restore => restore()); }
  },
}, {
  name: 'formal reset params and prelaunch identity are enforced at selection, input resolution and device entry',
  async run() {
    const f = fixture('testing'), restores: Array<() => void> = [];
    const projectApp = { bundle: 'com.example.request', page_name: 'EntryAbility' };
    const installedApp = { bundle: 'com.example.installed', page_name: 'InstalledAbility' };
    f.ctx.request.phase = 'testing';
    let readinessCalls = 0;
    try {
      fs.writeFileSync(path.join(f.root, 'framework.config.json'), JSON.stringify({
        project_name: 'request-reset-fixture', project_profile: { name: 'hmos-app' },
        tools: { hylyre: { hypium_page_name: projectApp.page_name, bundle_abilities: { [installedApp.bundle]: installedApp.page_name } } },
      }));
      patch(hdc, 'runHdcShellBmDump', () => assert.fail('plan validation must not query the device'), restores);
      patch(readiness, 'selectDeviceExecutionTarget', () => ({ target: { serial: 'fixture-device' }, env: {} }), restores);
      patch(readiness, 'applyFrozenDeviceEnv', () => undefined, restores);
      patch(native, 'ensureHylyreReady', () => {
        readinessCalls++;
        return { ok: false, errors: [{ message: 'fixture stopped before device execution' }] };
      }, restores);
      const check = async (params: unknown, identity: { bundle: unknown; page_name?: unknown } = projectApp, installedBundle?: string, withStop = true) => {
        const tool = { operation: 'testing' as const, device_plan: [{ id: 'TC-1', expected: 'Reach the expected screen', acceptance: [], steps: [
          ...(withStop ? [{ stop_app: { bundle: identity.bundle } }] : []),
          { start_app: { ...identity, params } }, { wait_for: { by_id: 'ready' } },
        ] }] };
        const plan = renderRequestDevicePlan(tool.device_plan);
        fs.writeFileSync(f.ctx.request.inputs.test_plan, plan);
        f.ctx.request.managed_tool = { devicePlan: { path: 'plan.md', sha256: createHash('sha256').update(plan).digest('hex') },
          ...(installedBundle ? { verifyExisting: true as const, installedTarget: { bundle: installedBundle } } : {}) };
        const selected = workUnitSelectionProblems(f.root, tool, repo, undefined, installedBundle);
        const resolved = resolveRequestInputs(f.root, repo, f.ctx.request).values.cases;
        f.ctx.resolvedInputs.values = {
          test_plan: { state: 'resolved', value: plan }, cases: { state: 'resolved', value: [{ id: 'TC-1' }] },
        } as unknown as RequestCheckContext['resolvedInputs']['values'];
        const nativeResult = (await checkRequestTests(f.ctx)).find(item => item.id === 'request_device_native');
        return { selected, resolved, nativeResult };
      };
      for (const value of ['--ps fixture sample --ps other sample', '--ps fixture sample; extra',
        '--ps fixture sample extra', '--ps fixture sample\n', ['--ps fixture sample']]) {
        const result = await check(value);
        assert.match(result.selected.join('\n'), /start_app\.params/);
        assert.equal(result.resolved.state, 'invalid');
        assert.match(result.nativeResult?.details ?? '', /start_app\.params/);
      }
      const missingAbility = { bundle: projectApp.bundle };
      const both = await check('--ps fixture sample extra', missingAbility);
      for (const detail of [both.selected.join('\n'), both.nativeResult?.details ?? '']) {
        assert.match(detail, /start_app\.params/);
        assert.match(detail, /start_app\.page_name/);
      }
      assert.equal(both.resolved.state, 'invalid');
      const paramsOnlyFixed = await check('--ps fixture sample', missingAbility);
      assert.match(paramsOnlyFixed.selected.join('\n'), /start_app\.page_name/);
      assert.doesNotMatch(paramsOnlyFixed.selected.join('\n'), /start_app\.params/);
      assert.equal(paramsOnlyFixed.resolved.state, 'invalid');
      assert.match(paramsOnlyFixed.nativeResult?.details ?? '', /start_app\.page_name/);
      const wrong = await check('--ps fixture sample', { ...projectApp, page_name: 'OtherAbility' });
      assert.match(wrong.selected.join('\n'), /预启不一致/);
      assert.equal(wrong.resolved.state, 'invalid');
      assert.match(wrong.nativeResult?.details ?? '', /预启不一致/);
      const wrongBundle = await check('--ps fixture sample', projectApp, installedApp.bundle);
      assert.match(wrongBundle.selected.join('\n'), /预启不一致/);
      assert.equal(wrongBundle.resolved.state, 'invalid');
      assert.match(wrongBundle.nativeResult?.details ?? '', /预启不一致/);
      const rawBundle = 'invalid-bundle-payload';
      const rawParam = 'invalid-param-payload';
      const orphan = await check(`--ps fixture sample ${rawParam}`, { bundle: { unexpected: rawBundle }, page_name: projectApp.page_name }, installedApp.bundle, false);
      assert(orphan.resolved.state === 'invalid');
      assert.equal(orphan.nativeResult?.status, 'FAIL');
      const expectedIdentity = JSON.stringify(`bundle=${JSON.stringify(installedApp.bundle)}、page_name=${JSON.stringify(installedApp.page_name)}`).slice(1, -1);
      for (const detail of [orphan.selected.join('\n'), orphan.resolved.detail ?? '', orphan.nativeResult?.details ?? '']) {
        assert.match(detail, /start_app\.params/);
        assert.match(detail, /start_app 必须紧跟在首步 stop_app 后/);
        assert.match(detail, /预启不一致.*start_app\.bundle.*start_app\.page_name/);
        assert(detail.includes(expectedIdentity), detail);
        assert(!detail.includes(rawBundle) && !detail.includes(rawParam), detail);
      }
      assert.equal(readinessCalls, 0);
      for (const valid of [await check('--ps fixture sample'), await check(undefined, installedApp, installedApp.bundle)]) {
        assert.deepEqual(valid.selected, []);
        assert.equal(valid.resolved.state, 'resolved');
        assert.match(valid.nativeResult?.details ?? '', /fixture stopped before device execution/);
      }
      assert.equal(readinessCalls, 2);
    } finally {
      restores.reverse().forEach(restore => restore());
      clearFrameworkConfigCache();
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  },
}, {
  name: 'a device request retains cold-start observations and runs each valid case separately',
  async run() {
    const f = fixture('testing'), restores: Array<() => void> = [];
    const prior = process.env.HARNESS_HDC_TARGET;
    process.env.HARNESS_HDC_TARGET = 'serial';
    f.ctx.forceDevice = true;
    const steps = [
      { wait_for: { by_text: 'Entry', match: 'exact' } },
      { touch: { by_text: 'Entry', match: 'exact' } },
      { wait_for: { by_text: 'Result', match: 'exact' } },
    ];
    const select = (operations: unknown[]) => {
      const plan = renderRequestDevicePlan([{ id: 'TC-1', expected: 'Reach the result', steps: operations, acceptance: [] }]);
      f.ctx.resolvedInputs.values = {
        test_plan: { state: 'resolved', value: plan }, cases: { state: 'resolved', value: [{ id: 'TC-1' }] },
      } as unknown as RequestCheckContext['resolvedInputs']['values'];
      fs.writeFileSync(f.ctx.request.inputs.test_plan, plan);
    };
    const entryTouch = { touch: { by_text: '添加管理卡片', match: 'exact' } };
    let mode: 'completed' | 'home-missing' | 'unknown-screen' | 'later-failure' | 'ui-tree-pull-failure' = 'completed', executions = 0, deviceBlocked = false;
    try {
      patch(readiness, 'applyPhaseEntryDeviceGate', async () => ({
        ok: !deviceBlocked, reason: deviceBlocked ? 'device locked' : undefined, notes: [],
      }), restores);
      patch(hdc, 'resolveExecutionDeviceIdentity', () => ({ device: 'serial', display_env: '' }), restores);
      patch(hdc, 'resolveHdcExecutableSync', () => 'hdc', restores);
      patch(hdc, 'runHdcRaw', (_exe: string, argv: string[]) => argv[3] === 'bm'
        ? { status: 0, stdout: JSON.stringify({ name: 'com.example.request', hapModuleInfos: [{ name: 'entry', hapPath: '/data/app/entry.hap' }] }) }
        : { status: 0, stdout: 'a'.repeat(64) + '  /data/app/entry.hap' }, restores);
      patch(native, 'ensureHylyreReady', () => ({ ok: true, pythonPath: 'python', hylyreVersion: '0.6.2', manifestVersion: '0.6.2' }), restores);
      patch(spawn, 'spawnHylyre', (opts: Parameters<typeof spawn.spawnHylyre>[0]) => deviceFacts(opts), restores);
      patch(native, 'runHylyreDeviceTest', (opts: { reportDir: string; stepsFilePath: string; hypiumWorkDir: string; coldRestart: boolean }) => {
        if (opts.coldRestart) executions++;
        const planned = JSON.parse(fs.readFileSync(opts.stepsFilePath, 'utf8'));
        assert.deepEqual(planned, opts.coldRestart ? mode === 'ui-tree-pull-failure' ? [entryTouch] : steps.slice(0, 1) : steps.slice(1));
        assert.equal(path.dirname(opts.hypiumWorkDir), opts.coldRestart ? path.dirname(path.dirname(opts.reportDir)) : path.dirname(opts.reportDir));
        const failed = (index: number) => {
          const artifact = 'failures/screen.json';
          const content = JSON.stringify({ tree: { children: [{ attributes: { text: mode === 'home-missing' ? 'Home heading' : 'Unidentified screen' } }] } });
          const file = path.join(path.dirname(opts.stepsFilePath), artifact);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, content);
          return { ...step('failed-assertion-mismatch-presence', index), artifacts: [
            { kind: 'ui_dump', path: artifact, sha256: createHash('sha256').update(content).digest('hex') },
          ] };
        };
        const pullFailure = mode === 'ui-tree-pull-failure';
        const initialFailure = mode === 'home-missing' || mode === 'unknown-screen' || pullFailure;
        const observations = opts.coldRestart ? [pullFailure ? { ...step('failed-internal-unexpected-exception'), selector: null,
          diagnostic: 'Fail to get uitree, err:Fail to pull uitree, err: DumpLayout saved to:/data/local/tmp/layout_1009482503793.json\n',
          outcome: { status: 'failed', failure: { domain: 'internal', code: 'internal.unexpected_exception', facts: { exception_type: 'HypiumOperationFailError' } } },
        } : initialFailure ? failed(0) : step('passed-assertion-presence')]
          : [step('passed-action-unique-selector'), mode === 'later-failure' ? failed(1) : step('passed-assertion-presence')];
        const exitCode = opts.coldRestart ? Number(initialFailure) : Number(mode === 'later-failure');
        const stdout = JSON.stringify({ result_protocol: native.NATIVE_RESULT_PROTOCOL, total: planned.length, executed: planned.length,
          results: observations.map((observation, index) => nativeRow(planned[index], observation, index)) });
        return { executed: true, exitCode, stdout, logPath: writeNativeCaseFiles(opts.stepsFilePath, stdout, exitCode) };
      }, restores);
      const run = () => checkRequestTests(f.ctx);
      const nativeResult = (checks: CheckResult[]) => checks.find(check => check.id === 'request_device_native');
      select(steps);
      const completed = nativeResult(await run());
      assert(completed && completed.status === 'PASS');
      const facts = (completed.structured as { request_device_screen_facts?: { last_action: { step: number; succeeded: boolean };
        before: string[]; after: string[]; extra_observation_ms: number; comparison: { changes: string[] } } }).request_device_screen_facts;
      assert(facts?.last_action.succeeded && facts.last_action.step === 2);
      assert.deepEqual(facts.before.map(file => path.basename(file)), ['before-ui-dump.json', 'before-ui-texts.txt', 'before-screenshot.png']);
      assert.deepEqual(facts.after.map(file => path.basename(file)), ['ui-dump.json', 'ui-texts.txt', 'screenshot.png']);
      assert([...facts.before, ...facts.after].every(file => completed.affected_files?.includes(file) && fs.existsSync(path.join(f.root, file))));
      assert.deepEqual(facts.comparison.changes, ['已比较的控件树属性无变化']);
      assert(facts.extra_observation_ms >= 0);

      for (const [screen, title] of [['home-missing', 'Home heading'], ['unknown-screen', 'Unidentified screen']] as const) {
        mode = screen;
        const checks = await run();
        const nativeCase = nativeResult(checks);
        assert.equal(nativeCase?.status, 'FAIL', JSON.stringify(checks));
        assert.equal(nativeCase?.failure_kind, undefined);
        assert.match(nativeCase?.details ?? '', /预期未由工具核对/);
        const original = nativeCase?.affected_files?.find(file => file.endsWith('/case-result.json'));
        assert(original);
        const file = path.join(f.root, original);
        const actual = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.deepEqual(actual.steps.map((item: { outcome: { status: string } }) => item.outcome.status), ['failed', 'blocked', 'blocked']);
        const [capture] = actual.steps[0].artifacts;
        const bytes = fs.readFileSync(path.join(path.dirname(file), 'before-action', capture.path));
        assert.equal(createHash('sha256').update(bytes).digest('hex'), capture.sha256);
        assert.equal(JSON.parse(bytes.toString('utf8')).tree.children[0].attributes.text, title);
      }

      mode = 'later-failure';
      const later = nativeResult(await run());
      assert.equal(later?.status, 'FAIL');
      assert.equal(later?.failure_kind, undefined, 'an actual later assertion failure retains its own native result');

      deviceBlocked = true;
      assert((await run()).some(check => check.failure_kind === 'device_blocked'));
      deviceBlocked = false;

      select([{ start_app: { bundle: 'com.example.request' } }, steps[0]]);
      assert.match(nativeResult(await run())?.details ?? '', /STEP-003/);
      select([steps[1]]);
      assert.match(nativeResult(await run())?.details ?? '', /needs a native assertion/);
      select(steps);
      f.ctx.request.managed_tool = { verifyExisting: true, verificationOnly: true };
      assert.match(nativeResult(await run())?.details ?? '', /已安装包授权/);
      assert.equal(executions, 4, 'a blocked device, invalid steps or lack of authorization never start a new device action');
      f.ctx.request.managed_tool = undefined;
      mode = 'ui-tree-pull-failure';
      select([entryTouch, ...steps.slice(1)]);
      const external = nativeResult(await run());
      assert.equal(external?.status, 'SKIP');
      assert.equal(external?.failure_kind, 'device_blocked');
      assert.match(external?.details ?? '', /第 1 步真机控件树回传失败.*Fail to pull uitree/);
      assert(external && external.affected_files?.some(file => file.endsWith('/before-action/device-test-run.log')));
      const original = external.affected_files?.find(file => file.endsWith('/case-result.json'));
      assert(original);
      const observed = JSON.parse(fs.readFileSync(path.join(f.root, original), 'utf8'));
      assert.deepEqual(observed.steps.map((item: { outcome: { status: string } }) => item.outcome.status), ['failed', 'blocked', 'blocked']);
      assert.equal(observed.steps[0].selector, null);

      const nextCase = { id: 'TC-2', precondition: '已在首页 Tab', steps: [steps[0]], expected: 'See the entry', acceptance: [] };
      const selectedCases = [{ id: 'TC-1', steps, expected: '进入详情页', acceptance: [] }, nextCase];
      const testing = { operation: 'testing' as const, device_plan: selectedCases };
      for (const item of [...selectedCases.map(row => [row]), selectedCases]) {
        const selection = prepareWorkUnitSelection(f.root, { ...testing, device_plan: item }, repo);
        assert.deepEqual(selection.problems, []);
        assert.deepEqual(selection.runnable?.device_plan, item);
      }
      const plan = renderRequestDevicePlan(selectedCases);
      const lint = lintHylyrePlanMarkdown(plan, undefined, { forbidStartApp: true, canonicalTouch: true });
      assert.deepEqual(lint.nav.violations.map(item => [item.rule_id, item.tc_id]), [['NAV-003', 'TC-2']]);
      assert(!lint.ok, 'same plan must still fail continuous-plan lint');
      fs.writeFileSync(f.ctx.request.inputs.test_plan, plan);
      const named = { operation: 'testing' as const, test_plan: 'plan.md' };
      assert.deepEqual(prepareWorkUnitSelection(f.root, named, repo), { runnable: named, problems: [] });
      assert.deepEqual(workUnitSelectionProblems(f.root, testing, repo), []);
      assert.match(requestDeviceCaseStartGuidance(f.ctx.resolvedProfile) ?? '', /逐例尝试冷启动.*precondition 只描述条件/);
      const configFile = path.join(f.root, 'framework.config.json');
      const hmosConfig = fs.readFileSync(configFile);
      fs.writeFileSync(configFile, JSON.stringify({ schema_version: '1.0', project_name: 'continuous fallback', project_profile: { name: 'generic' } }));
      clearFrameworkConfigCache();
      assert.match(workUnitSelectionProblems(f.root, named, repo).join('\n'), /NAV-003/);
      assert.equal(requestDeviceCaseStartGuidance({ ...f.ctx.resolvedProfile, capabilities: {} }), undefined);
      fs.writeFileSync(configFile, hmosConfig);
      clearFrameworkConfigCache();

      const digest = createHash('sha256').update(plan).digest('hex');
      f.ctx.request.phase = 'testing';
      f.ctx.request.managed_tool = { devicePlan: { path: 'plan.md', sha256: digest } };
      f.ctx.resolvedInputs = resolveRequestInputs(f.root, repo, f.ctx.request);
      const resolvedCases = f.ctx.resolvedInputs.values.cases;
      assert.equal(resolvedCases.state, 'resolved', JSON.stringify(resolvedCases));
      assert.deepEqual((resolvedCases as { value: Array<{ id: string }> }).value.map(row => row.id), ['TC-1', 'TC-2']);

      mode = 'completed';
      const runFirst = native.runHylyreDeviceTest;
      const started = executions;
      patch(native, 'runHylyreDeviceTest', (opts: Parameters<typeof runFirst>[0]) => {
        if (path.basename(opts.reportDir!) !== 'case-2') return runFirst(opts);
        assert(opts.coldRestart, 'a later case starts with its own cold restart');
        const planned = JSON.parse(fs.readFileSync(opts.stepsFilePath!, 'utf8'));
        assert.deepEqual(planned, nextCase.steps, 'precondition does not inject any navigation');
        executions++;
        const stdout = JSON.stringify({ result_protocol: native.NATIVE_RESULT_PROTOCOL, total: 1, executed: 1,
          results: [nativeRow(planned[0], step('passed-assertion-presence'), 0)] });
        return { executed: true, exitCode: 0, stdout, logPath: writeNativeCaseFiles(opts.stepsFilePath!, stdout, 0) };
      }, restores);
      const combined = (await run()).filter(check => check.id === 'request_device_native');
      assert.deepEqual(combined.map(check => [check.status, check.details.split(':')[0]]), [['PASS', 'TC-1'], ['PASS', 'TC-2']]);
      assert.equal(executions - started, 2);
    } finally {
      restores.reverse().forEach(restore => restore());
      if (prior === undefined) delete process.env.HARNESS_HDC_TARGET; else process.env.HARNESS_HDC_TARGET = prior;
      fs.rmSync(f.root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    }
  },
}, {
  name: '1804 device request reuses complete native steps plus device facts and reruns changed inputs, gaps or new failures; no Hylyre model is called',
  async run() {
    const f = fixture('testing'); const restores: Array<() => void> = [];
    const old = process.env.HARNESS_HDC_TARGET; process.env.HARNESS_HDC_TARGET = 'serial';
    f.ctx.request.requested_result = '拍摄界面，和原图核对像素级还原。';
    const vlm = Object.keys(process.env).filter(key => key.startsWith('HYLYRE_VLM_')).map(key => [key, process.env[key]] as const);
    for (const [key] of vlm) delete process.env[key];
    try {
      let executions = 0, dumps = 0, unreadable = false, packageByte = 'a', failed = false, blocked = false, nativeInternal = false, factsUnavailable = false;
      const plan = (expected = 'The title is visible') => ['## 测试用例清单', '', '| 用例编号 | 用例名称 | 前置条件 | 测试步骤 | 预期结果 | 优先级 | 关联 AC |', '|---|---|---|---|---|---|---|', '| TC-3a | title | already open | {"wait":{"seconds":0}} ; {"wait_for":{"by_text":"Title","match":"exact"}} | ' + expected + ' | P0 | AC-1 |'].join('\n');
      f.ctx.resolvedInputs.values = { test_plan: { state: 'resolved', value: plan() }, cases: { state: 'resolved', value: [{ id: 'TC-3A' }] } } as unknown as RequestCheckContext['resolvedInputs']['values'];
      fs.writeFileSync(f.ctx.request.inputs.test_plan, plan());
      patch(readiness, 'applyPhaseEntryDeviceGate', async () => ({ ok: !blocked, reason: blocked ? 'device locked' : undefined, notes: [] }), restores);
      patch(hdc, 'resolveExecutionDeviceIdentity', () => ({ device: 'serial', display_env: '1080x1920' }), restores);
      patch(hdc, 'resolveHdcExecutableSync', () => 'hdc', restores);
      patch(hdc, 'runHdcRaw', (_exe: string, argv: string[]) => argv[3] === 'bm' ? { status: 0, stdout: JSON.stringify({ name: 'com.example.request', hapModuleInfos: [{ name: 'entry', hapPath: '/data/app/el1/bundle/public/com.example.request/entry.hap' }] }) } : { status: unreadable ? 1 : 0, stdout: packageByte.repeat(64) + '  /data/app/el1/bundle/public/com.example.request/entry.hap' }, restores);
      patch(native, 'ensureHylyreReady', () => ({ ok: true, pythonPath: 'python', hylyreVersion: '0.5.0', manifestVersion: '0.5.0' }), restores);
      patch(native, 'runHylyreDeviceTest', (opts: { reportDir: string; stepsFilePath: string }) => {
        executions++;
        const planned = JSON.parse(fs.readFileSync(opts.stepsFilePath, 'utf8'));
        assert.equal(planned.length, 2);
        const result = step(nativeInternal ? 'failed-internal-unexpected-exception' : failed ? 'failed-assertion-mismatch-presence' : 'passed-assertion-presence', 1);
        const stdout = JSON.stringify({ result_protocol: native.NATIVE_RESULT_PROTOCOL, total: 2, executed: 2,
          results: [nativeRow(planned[0], step('passed-action-no-selector-wait'), 0), nativeRow(planned[1], result, 1)] }, null, 2);
        const logPath = writeNativeCaseFiles(opts.stepsFilePath, stdout, failed ? 1 : 0);
        fs.writeFileSync(path.join(opts.reportDir, 'native-trace.json'), JSON.stringify({ steps: [result] }));
        fs.writeFileSync(path.join(opts.reportDir, 'native-report.md'), 'native execution report');
        return { executed: true, exitCode: failed ? 1 : 0, logPath, stdout };
      }, restores);
      patch(spawn, 'resolveHylyreRuntimeWorkDir', () => ({ hypiumWorkDir: f.root }), restores);
      // Only the model-free paired capture at the end of each case.
      patch(spawn, 'spawnHylyre', (opts: Parameters<typeof spawn.spawnHylyre>[0]) => {
        dumps++;
        return deviceFacts(opts, !factsUnavailable);
      }, restores);
      const run = () => checkRequestTests(f.ctx);
      const first = await run(); assert(first.some(check => check.id === 'request_test_execution' && check.status === 'PASS'), JSON.stringify(first));
      const second = await run(); assert(second.some(check => check.details.includes('reused_by_execution_key'))); assert.equal(executions, 1); assert.equal(dumps, 1);
      const history = listExecutionKeyRuns(f.ctx.reportDir)[0]; fs.unlinkSync(path.join(history.runDir, 'frozen.case-1.ui-texts.txt'));
      await run(); assert.equal(executions, 2, 'missing device facts must execute');
      packageByte = 'b'; await run(); assert.equal(executions, 3, 'changed installed HAP must execute');
      f.ctx.resolvedInputs.values.test_plan = { state: 'resolved', value: plan('The new expectation holds') } as RequestCheckContext['resolvedInputs']['values'][string]; await run(); assert.equal(executions, 4);
      f.ctx.forceDevice = true; failed = true;
      const failure = await run(); assert(failure.some(check => check.id === 'request_device_native' && check.status === 'FAIL' && !check.failure_kind));
      f.ctx.forceDevice = false; await run(); assert.equal(executions, 6, 'new request must rerun FAIL');
      failed = false; await run(); assert.equal(executions, 7, 'latest failed request must defeat old success');
      unreadable = true; await run(); await run(); assert.equal(executions, 9, 'unprovable installed package always executes');
      unreadable = false; await run(); assert.equal(executions, 10);
      f.ctx.forceDevice = true; blocked = true; const external = await run(); assert(external.some(check => check.failure_kind === 'device_blocked'));
      f.ctx.forceDevice = false; blocked = false; await run(); assert.equal(executions, 11, 'device recovery after a newer blocked request reruns');
      f.ctx.forceDevice = true; nativeInternal = true;
      const internal = await run(); assert.equal(generateRequestScriptReport(f.ctx, internal).verdict, 'INCOMPLETE', JSON.stringify(internal));
      assert(internal.some(check => check.id === 'request_device_native' && check.failure_kind === 'framework_bug'));
      nativeInternal = false; factsUnavailable = true;
      const noFacts = await run();
      const gapRow = noFacts.find(check => check.id === 'request_device_native');
      assert(gapRow?.status === 'SKIP' && gapRow.failure_kind === 'verification_evidence_gap' && gapRow.details.includes('未留下真机事实'),
        'steps that passed without device facts are missing evidence, not a pass: ' + JSON.stringify(noFacts));
      assert(noFacts.some(check => check.id === 'request_test_execution' && check.status !== 'PASS'));
      factsUnavailable = false;
      // A native assertion and device facts leave the business expectation to the caller.
      const plain = await run();
      const plainRow = plain.find(check => check.id === 'request_device_native');
      assert.equal(plainRow?.status, 'PASS', JSON.stringify(plain));
      assert(plainRow?.details.includes('预期未由工具核对，由发起方读本用例真机事实判定'), plainRow?.details);
      assert(plainRow?.details.includes('工具已执行，版式由发起方核实'), plainRow?.details);
      const facts = (plainRow?.structured as { request_device_screen_facts: object }).request_device_screen_facts;
      assert.deepEqual(Object.keys(facts), ['after']);
      const plainCase = JSON.parse(fs.readFileSync(path.join(f.root, (plainRow?.structured as { request_device_case_source: { original: string } }).request_device_case_source.original), 'utf8'));
      assert.deepEqual([plainCase.expected_check_mode, plainCase.verification], ['disabled_by_flag', 'passed'], 'the native assertion passed while the business expectation remains unchecked');
      const texts = plainRow?.affected_files?.find(file => file.endsWith('ui-texts.txt'));
      assert.equal(texts && fs.readFileSync(path.join(f.root, texts), 'utf8'), 'Text\t[0,0][1080,80]\t12:00\nText\t[0,100][1080,200]\tTitle\n');
      nativeInternal = false; failed = false; f.ctx.forceDevice = true;
      let selectedB = false;
      patch(readiness, 'applyPhaseEntryDeviceGate', async () => { selectedB = true; process.env.HARNESS_HDC_TARGET = 'device-B'; return { ok: true, notes: [] }; }, restores);
      patch(hdc, 'resolveExecutionDeviceIdentity', () => ({ device: selectedB ? 'device-B' : 'device-A', display_env: '1080x1920' }), restores);
      patch(hdc, 'runHdcRaw', (_exe: string, argv: string[]) => argv[3] === 'bm' ? { status: 0, stdout: JSON.stringify({ name: 'com.example.request', hapModuleInfos: [{ name: 'entry', hapPath: '/data/app/entry.hap' }] }) }
        : { status: 0, stdout: (argv[1] === 'device-B' ? 'b' : 'a').repeat(64) + '  /data/app/entry.hap' }, restores);
      await run();
      const selectedRecord = listExecutionKeyRuns(f.ctx.reportDir)[0].record;
      assert.equal(selectedRecord.inputs.device, 'device-B'); assert.equal(selectedRecord.inputs.hap_sha256_full, require('crypto').createHash('sha256').update('entry:/data/app/entry.hap:' + 'b'.repeat(64)).digest('hex'), 'post-gate B cannot inherit A installed HAP identity');
      assert(listExecutionKeyRuns(f.ctx.reportDir).every(run => !run.record.goal_invocation));
      f.ctx.request.blueprint = { acceptance_ids: ['AC-1', 'AC-2', 'AC-3'] } as typeof f.ctx.request.blueprint;
      f.ctx.resolvedInputs.values.cases = { state: 'resolved', value: {
        criteria: [{ id: 'AC-1', ut_layer: 'device' }, { id: 'AC-2', ut_layer: 'both' }, { id: 'AC-3', ut_layer: 'unit' }],
        boundaries: [{ id: 'BD-1', priority: 'P2', ut_layer: 'device', scenario: 'Empty query', handling: 'Show title', expected_behavior: 'Title visible' }],
        performance: [{ id: 'NFR-LOOKUP', ut_layer: 'both', device_focus: 'Measure lookup', metric: 'Lookup p95', threshold: '<= 300', unit: 'ms' }],
      } } as unknown as RequestCheckContext['resolvedInputs']['values'][string];
      const bindPlan = (refs: string) => {
        f.ctx.resolvedInputs.values.test_plan = { state: 'resolved', value: plan().replace('AC-1 |', refs + ' |') } as RequestCheckContext['resolvedInputs']['values'][string];
      };
      const beforeGroup = executions;
      bindPlan('AC-1, AC-2, BD-1, NFR-LOOKUP');
      const grouped = await run();
      const row = grouped.find(check => check.id === 'request_device_native');
      assert.equal(row?.status, 'PASS', JSON.stringify(grouped));
      assert.deepEqual((row?.structured as { request_device_case: unknown }).request_device_case, {
        tc_id: 'TC-3A', acceptance_ids: ['AC-1', 'AC-2', 'BD-1', 'NFR-LOOKUP'], expected: 'The title is visible',
      });
      const link = (row?.structured as { request_device_case_source: { test_plan: string; original: string } }).request_device_case_source;
      assert.equal(link.test_plan, 'plan.md');
      assert(row?.affected_files?.includes(link.original));
      const nativeCase = JSON.parse(fs.readFileSync(path.join(f.root, link.original), 'utf8'));
      assert.deepEqual([nativeCase.id, nativeCase.status, nativeCase.execution, nativeCase.verification, nativeCase.evidence],
        ['TC-3A', '通过', 'completed', 'passed', 'complete']);
      assert.equal(nativeCase.expected_check_mode, 'disabled_by_flag');
      assert(['ui-dump.json', 'ui-texts.txt', 'screenshot.png'].every(name => row?.affected_files?.some(file => file.endsWith('/' + name))));
      assert.equal(executions, beforeGroup + 1);
      // A case that also names an acceptance outside this request's device scope still runs (plan 0dad87e7 second review B2);
      // that acceptance is shown as unlinked and the case cannot prove it.
      bindPlan('AC-1, AC-3');
      const outside = await run();
      const unlinked = outside.find(check => check.id === 'request_device_native');
      assert.equal(unlinked?.status, 'PASS', JSON.stringify(outside));
      assert.deepEqual((unlinked?.structured as { request_device_case: unknown }).request_device_case, {
        tc_id: 'TC-3A', acceptance_ids: ['AC-1'], expected: 'The title is visible', unlinked_acceptance_ids: ['AC-3'],
      });
      assert(unlinked?.details.includes('未关联到该承诺：AC-3'), unlinked?.details);
      assert.equal(executions, beforeGroup + 2, 'the plan is not refused; its changed acceptance link runs once');
      f.ctx.forceDevice = false;
      const secondCase = '\n| TC-3b | matching rows | already open | {"wait":{"seconds":0}} ; {"wait_for":{"by_text":"Bank","match":"exact"}} | Matching banks are visible | P0 | AC-2 |';
      assert.deepEqual(requestDevicePlanProblems((plan() + secondCase).replace(/TC-3[ab]/g, 'TC-3')), ['用例编号重复：TC-3']);
      f.ctx.resolvedInputs.values.test_plan = { state: 'resolved', value: plan() + secondCase } as RequestCheckContext['resolvedInputs']['values'][string];
      const beforeTwo = executions;
      const two = await run();
      assert.equal(two.filter(check => check.id === 'request_device_native' && check.status === 'PASS').length, 2);
      assert.equal(executions, beforeTwo + 2);
      const saved = listExecutionKeyRuns(f.ctx.reportDir)[0];
      fs.unlinkSync(path.join(saved.runDir, 'frozen.case-2.ui-texts.txt'));
      const restored = (await run()).filter(check => check.id === 'request_device_native');
      assert.equal(executions, beforeTwo + 3, 'only the TC with missing evidence runs again');
      assert.match(restored[0].details, /TC-3A \(reused_by_execution_key\)/);
      assert.match(restored[1].details, /^TC-3B:/);
      assert(restored.every(check => check.status === 'PASS'));
      const latest = listExecutionKeyRuns(f.ctx.reportDir)[0];
      const otherCaseLog = path.join(latest.runDir, 'frozen.case-2.device-test-run.log');
      const otherCaseMeta = JSON.parse(fs.readFileSync(path.join(latest.runDir, 'frozen.case-2.device-test-run.meta.json'), 'utf8'));
      const otherSteps = path.join(path.dirname(path.dirname(otherCaseMeta.steps_file_path)), 'other-case', 'request-steps.json');
      fs.writeFileSync(otherCaseLog, fs.readFileSync(otherCaseLog, 'utf8').replace(otherCaseMeta.steps_file_path, otherSteps));
      blocked = true;
      patch(readiness, 'applyPhaseEntryDeviceGate', async () => ({ ok: !blocked, reason: 'fixture unavailable', notes: [] }), restores);
      const badHistory = await run();
      assert(badHistory.some(check => check.failure_kind === 'device_blocked'));
      assert(!badHistory.some(check => check.id === 'request_test_execution' && check.status === 'PASS'));
      blocked = false;
      const source = 'entry/src/main/BankFilter.ets';
      fs.mkdirSync(path.dirname(path.join(f.root, source)), { recursive: true });
      fs.writeFileSync(path.join(f.root, source), 'export const filter = 1;');
      fs.writeFileSync(path.join(f.root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] },
        modules: [{ name: 'entry', srcPath: './entry' }] }));
      const built = path.join(f.root, 'entry/build/signed.hap');
      fs.mkdirSync(path.dirname(built), { recursive: true });
      fs.writeFileSync(built, 'observed installed valid app package');
      const hapSha256Full = computeHapSha256Full(built);
      patch(hdc, 'runHdcRaw', (_exe: string, argv: string[]) => argv[3] === 'bm'
        ? { status: 0, stdout: JSON.stringify({ name: 'com.example.request', hapModuleInfos: [{ name: 'entry', hapPath: '/data/app/entry.hap' }] }) }
        : { status: 0, stdout: hapSha256Full + '  /data/app/entry.hap' }, restores);
      f.ctx.request.origin_request = path.join(f.root, 'request.json');
      f.ctx.request.bindings = [{ path: source, exists: true, sha256: null }];
      const unbound = await run();
      assert(unbound.some(check => check.id === 'request_test_execution' && check.status === 'PASS'), 'keep installed package execution');
      assert(unbound.some(check => check.id === 'request_input_unresolved' && check.details.includes('当前源码对应')));
      assert.equal(generateRequestScriptReport(f.ctx, unbound).verdict, 'INCOMPLETE');
      const buildInputs = snapshotDeviceTestBuildInputs(f.root, 'phone', 'debug');
      assert(buildInputs);
      let installs = 0;
      mockInstallDevice(restores, 'device-B', file => {
        assert.equal(file, built);
        installs++;
      });
      fs.writeFileSync(path.join(f.ctx.reportDir, DEVICE_TEST_BUILD_RESULT), JSON.stringify({ artifactValidation: { status: 'valid' },
        hvigor: { executed: true, exitCode: 0, successMarkerFound: true },
        hapPath: built, hapSha256Full, resolvedProduct: 'phone', resolvedBuildMode: 'debug', buildInputsSha256: buildInputs.sha256 }));
      const sourced = await run();
      assert(!sourced.some(check => check.id === 'request_input_unresolved'), JSON.stringify(sourced));
      assert.equal(f.ctx.executionArtifacts?.[0].sha256, hapSha256Full);
      assert.equal(installs, 1);
      const assertStep = spawn.spawnHylyre;
      patch(spawn, 'spawnHylyre', (options: Parameters<typeof assertStep>[0]) => {
        fs.writeFileSync(path.join(f.root, source), 'export const filter = 2;');
        return assertStep(options);
      }, restores);
      f.ctx.forceDevice = true;
      const during = await run();
      assert(during.some(check => check.id === 'request_test_execution' && check.status === 'PASS'));
      assert(during.some(check => check.id === 'request_execution_inputs_changed' && check.details.includes('实际执行期间')));
      f.ctx.forceDevice = false;
      const stale = await run();
      assert(stale.some(check => check.id === 'request_test_execution' && check.status === 'PASS'));
      assert(stale.some(check => check.id === 'request_input_unresolved' && check.details.includes('当前源码对应')));
      f.ctx.forceDevice = true;
      bindPlan('AC-1');
      let execution = { executed: true, exitCode: 0 as number | null };
      const cleanBatch = { result_protocol: native.NATIVE_RESULT_PROTOCOL, total: 2, executed: 2,
        results: [nativeRow({ wait: { seconds: 0 } }, step('passed-action-no-selector-wait'), 0),
          nativeRow({ wait_for: { by_text: 'Title', match: 'exact' } }, step('passed-assertion-presence', 1), 1)] };
      let stdout = 'extend value: {}\n{"results":[]}\n';
      let originalLog = stdout + JSON.stringify(cleanBatch) + '\n';
      patch(native, 'runHylyreDeviceTest', (opts: { reportDir: string }) => {
        const logPath = path.join(opts.reportDir, 'device-test-run.log');
        fs.writeFileSync(logPath, originalLog);
        return { ...execution, logPath, stdout };
      }, restores);
      const previousDumps = dumps;
      for (const [executed, exitCode, kind] of [[true, 0, 'framework_bug'], [true, 1, 'capability_missing'], [false, null, 'capability_missing']] as const) {
        execution = { executed, exitCode };
        const checks = await run();
        const gap = checks.find(check => check.id === 'request_device_native');
        assert(gap, JSON.stringify(checks));
        assert.equal(gap.failure_kind, kind, JSON.stringify(checks));
        assert.equal(gap.status, 'SKIP');
        const logFile = gap.affected_files?.[0];
        assert(logFile);
        assert(logFile.endsWith('device-test-run.log'));
        assert.equal(fs.readFileSync(path.resolve(f.root, logFile), 'utf8'), originalLog);
      }
      execution = { executed: true, exitCode: 0 };
      originalLog = stdout = JSON.stringify({ result_protocol: native.NATIVE_RESULT_PROTOCOL, command_status: 'rejected', phase: 'pre_run_validation',
        rejection: { domain: 'contract', code: 'contract.invalid_step', summary: 'invalid step' } });
      const rejection = (await run()).find(check => check.id === 'request_device_native');
      assert(rejection);
      assert.equal(rejection.status, 'FAIL');
      assert.equal(rejection.failure_kind, undefined);
      assert.match(rejection.details, /contract\.invalid_step/);
      assert.equal(dumps, previousDumps, 'no device facts are taken for a case that never ran');
      const syntheticAction = structuredClone(cleanBatch.results[0]);
      syntheticAction.step_result.outcome.observation.operation = 'back';
      for (const [incomplete, message] of [
        [{ ...cleanBatch, results: cleanBatch.results.slice(0, 1) }, /complete v1 batch/],
        [{ ...cleanBatch, results: [cleanBatch.results[0], { ...cleanBatch.results[1], index: 0 }] }, /invalid native request step index/],
        [{ ...cleanBatch, results: [nativeRow({ wait: { seconds: 0.1 } }, step('passed-action-no-selector-wait'), 0), cleanBatch.results[1]] }, /native step 1 does not match/],
        [{ ...cleanBatch, results: [syntheticAction, cleanBatch.results[1]] }, /native step 1 does not match/],
        [{ ...cleanBatch, results: [cleanBatch.results[0], nativeRow({ wait_for: { by_text: 'Other title', match: 'exact' } }, step('passed-assertion-presence', 1), 1)] }, /native step 2 does not match/],
      ] as const) {
        originalLog = stdout = JSON.stringify(incomplete);
        const checks = await run();
        assert(checks.some(check => check.failure_kind === 'framework_bug' && message.test(check.details)));
      }
      execution.exitCode = 1;
      originalLog = stdout = JSON.stringify(cleanBatch);
      const nonzero = await run();
      assert(!nonzero.some(check => check.id === 'request_test_execution' && check.status === 'PASS'));
    } finally { restores.reverse().forEach(restore => restore()); if (old === undefined) delete process.env.HARNESS_HDC_TARGET; else process.env.HARNESS_HDC_TARGET = old; for (const [key, value] of vlm) process.env[key] = value; fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  },
}, {
  name: 'native unbound failure returns actual diagnostic without upgrading the rejected case or losing a bound sibling',
  async run() {
    const f = fixture('testing'), ctx = f.ctx, restores: Array<() => void> = [];
    const target = 'fixture-device', installedTarget = { bundle: 'com.example.request', device: target };
    const source = 'entry/src/main/Fixture.ets', originRequest = 'doc/native-request.json';
    const previousTarget = process.env.HARNESS_HDC_TARGET;
    const privateText = 'fixture-private-target', privateDiagnostic = 'fixture-private-driver-message';
    const scroll = { scroll_to: { by_text: privateText, match: 'exact' } };
    const wait = { wait: { seconds: 0 } };
    const assertion = { wait_for: { by_text: 'Result', match: 'exact' } };
    const lastAction = { touch: { by_id: 'finish' } };
    const prefixFailure = [wait, scroll, assertion, lastAction];
    const splitFailure = [...Array.from({ length: 9 }, () => wait), scroll, assertion];
    let mode = 'missing-target', attempts = 0, duration = 5;
    const coreCode = 'internal.unexpected_exception';
    const extensionCode = 'internal.x_fixture.private_detail';
    try {
      process.env.HARNESS_HDC_TARGET = target;
      ctx.forceDevice = true;
      fs.mkdirSync(path.dirname(path.join(f.root, source)), { recursive: true });
      fs.writeFileSync(path.join(f.root, source), 'export const result = 1;');
      fs.writeFileSync(path.join(f.root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] }, modules: [{ name: 'entry', srcPath: './entry' }] }));
      fs.mkdirSync(path.dirname(path.join(f.root, originRequest)), { recursive: true });
      fs.writeFileSync(path.join(f.root, originRequest), '{}');
      ctx.request.origin_request = path.resolve(f.root, originRequest);
      ctx.request.managed_tool = { compileReport: path.join(f.root, 'compile-report.json'), verifyExisting: true, installedTarget };
      ctx.request.targets.files = [source];
      ctx.request.bindings = [{ path: source, exists: true, sha256: createHash('sha256').update(fs.readFileSync(path.join(f.root, source))).digest('hex') }];
      const unit = runWorkUnitFixture(f.root, 'native-feedback', 'run-1', undefined, true, ['testing']);
      const history = () => loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl'));
      patch(agentInvoke, 'spawnHeadlessChild', () => { throw new Error('fixture must consume its completed report, not start a process'); }, restores);
      patch(readiness, 'selectDeviceExecutionTarget', () => ({ target: { serial: target }, env: { HARNESS_HDC_TARGET: target } }), restores);
      patch(readiness, 'applyPhaseEntryDeviceGate', async () => ({ ok: true, notes: [] }), restores);
      patch(hdc, 'resolveExecutionDeviceIdentity', () => ({ device: target, display_env: '' }), restores);
      patch(fingerprint, 'probeInstalledHaps', () => [{ name: 'entry', path: '/data/app/entry.hap', sha256: 'a'.repeat(64) }], restores);
      patch(native, 'ensureHylyreReady', () => ({ ok: true, pythonPath: 'python', hylyreVersion: '0.6.2', manifestVersion: '0.6.2' }), restores);
      patch(spawn, 'spawnHylyre', (opts: Parameters<typeof spawn.spawnHylyre>[0]) => deviceFacts(opts), restores);
      patch(native, 'runHylyreDeviceTest', (opts: { stepsFilePath: string }) => {
        attempts++;
        const planned: Record<string, Record<string, unknown>>[] = JSON.parse(fs.readFileSync(opts.stepsFilePath, 'utf8'));
        const failing = planned.findIndex(item => 'scroll_to' in item);
        const rows = planned.map((item, index) => {
          if (failing >= 0 && index > failing) return nativeRow(item, { ...step('blocked-prior-step', index),
            role: 'wait_for' in item ? 'assertion' : 'action', device_session: false,
            outcome: { status: 'blocked', cause: { type: 'prior_step', step_index: failing } } }, index);
          if (index !== failing) return nativeRow(item, step('wait_for' in item ? 'passed-assertion-presence' : 'passed-action-no-selector-wait', index), index);
          const failure = { ...step('failed-internal-unexpected-exception', index), duration_ms: duration, diagnostic: privateDiagnostic,
            outcome: { status: 'failed', failure: { domain: 'internal', code: mode === 'extension-code' ? extensionCode
              : mode === 'invalid-code' ? 'internal.invalid_fixture_failure' : coreCode, facts: { detail: privateDiagnostic } } } };
          const row = nativeRow(item, failure, index);
          if (mode === 'bound' || mode === 'wrong-target') row.step_result.selector = { ...step('passed-action-unique-selector').selector,
            request: { kind: 'by_text', value: mode === 'bound' ? privateText : 'Different', match: 'exact', constraints: {} } };
          if (mode === 'wrong-action') row.step_result.kind = 'touch';
          if (mode === 'wrong-role') row.step_result.role = 'assertion';
          if (mode === 'wrong-order') row.index += 1;
          if (mode === 'wrong-echo') row.step = { scroll_to: { by_text: 'Different' } };
          if (mode === 'no-session') row.step_result.device_session = false;
          if (mode === 'unbound-pass') row.step_result.outcome = { status: 'passed', observation: { kind: 'action', operation: 'scroll_to', performed: true } };
          return row;
        });
        const executed = failing < 0 ? rows.length : mode === 'not-attempted' ? failing : failing + 1;
        const stdout = JSON.stringify({ result_protocol: native.NATIVE_RESULT_PROTOCOL, total: rows.length, executed, results: rows });
        const exitCode = Number(failing >= 0);
        return { executed: mode !== 'not-dispatched', exitCode, stdout, logPath: writeNativeCaseFiles(opts.stepsFilePath, stdout, exitCode) };
      }, restores);
      const run = async (invokeId: string, steps: Record<string, unknown>[] = prefixFailure, mixed = false) => {
        ctx.reportDir = workUnitToolDir(f.root, unit.feature, unit.runId, 'testing', invokeId);
        ctx.request.reportDir = ctx.reportDir;
        ctx.request.requestFile = path.join(ctx.reportDir, 'request.json');
        fs.mkdirSync(ctx.reportDir, { recursive: true });
        fs.writeFileSync(ctx.request.requestFile, JSON.stringify({ phase: 'testing', origin_request: originRequest }));
        const selected = [{ id: 'TC-1', expected: 'Observe a result', steps, acceptance: [] },
          ...(mixed ? [{ id: 'TC-2', expected: 'Observe another result', steps: [assertion], acceptance: [] }] : [])];
        const plan = renderRequestDevicePlan(selected);
        fs.writeFileSync(ctx.request.inputs.test_plan, plan);
        ctx.resolvedInputs.values = { test_plan: { state: 'resolved', value: plan }, cases: { state: 'resolved', value: selected.map(item => ({ id: item.id })) } } as unknown as RequestCheckContext['resolvedInputs']['values'];
        const executionInputs = readRequestExecutionInputs(f.root, repo, 'testing', [source]);
        assert(executionInputs);
        ctx.executionInputs = executionInputs;
        const selection = { operation: 'testing' as const, test_plan: 'plan.md' };
        const candidate = captureWorkUnitCandidate(f.root, unit.feature, unit.runId, ['plan.md']);
        unit.emit({ type: 'harness_start', phase: 'testing', invoke_id: invokeId, candidate_sha256: candidate, work_unit_evidence_tool: 'testing',
          work_unit_subject: { origin_request: originRequest, installed_target: installedTarget, targets: [source], tests: [], selection, execution_inputs: executionInputs } });
        const checks = await checkRequestTests(ctx);
        const report = generateRequestScriptReport(ctx, checks);
        fs.writeFileSync(path.join(ctx.reportDir, 'invocation.log'), JSON.stringify({ subject: 'request', request_sha256: ctx.request.request_sha256, verdict: report.verdict, report: report.reportPath }));
        const calls = attempts;
        const actual = await runWorkUnitTool({ projectRoot: f.root, frameworkRoot: repo, runId: unit.runId, feature: unit.feature, runDir: unit.dir,
          originRequest, installedTarget, targets: [source], allowed: ['testing'], candidate, invokeId, tool: selection, history, emit: unit.emit });
        assert.equal(attempts, calls, 'readback consumes the same report without another device call');
        assert.equal(actual.invoke_id, invokeId);
        assert.deepEqual(history().filter(event => event.type === 'harness_end' && event.invoke_id === invokeId).map(event => event.work_unit_tool_result), [actual]);
        const gap = checks.find(check => check.id === 'request_device_native');
        assert(gap);
        return { checks, gap, actual, view: renderToolEvidence([actual], f.root), verdict: report.verdict };
      };
      const single = await run('single');
      assert.match(single.gap.details, /native step 2 does not match the signed case step.*本段尝试 2\/3 步.*scroll_to.*internal\.unexpected_exception.*目标.*效果.*未核实/u);
      assert.equal(single.gap.status, 'SKIP');
      assert.equal(single.gap.failure_kind, 'framework_bug');
      assert.equal(single.gap.affected_files?.length, 1);
      assert(single.gap.affected_files?.[0].endsWith('device-test-run.log') && fs.existsSync(path.join(f.root, single.gap.affected_files[0])));
      assert.equal(single.verdict, 'INCOMPLETE');
      assert.equal(single.actual.executed, false);
      assert.equal(single.actual.conclusive_failure, false);
      assert.equal(single.actual.observations?.length ?? 0, 0);
      assert.match(single.actual.detail, /internal\.unexpected_exception/u);
      assert.match(single.view, /internal\.unexpected_exception/u);
      assert(!single.actual.evidence.some(ref => ref.path.endsWith('device-test-run.log')));
      assert(!single.view.includes(privateText) && !single.view.includes(privateDiagnostic));

      duration = 35;
      const repeated = await run('repeated');
      assert.equal(repeated.gap.details, single.gap.details, 'unrelated elapsed time is not a new failure reason');
      const mixed = await run('mixed', splitFailure, true);
      assert.match(mixed.gap.details, /native step 10 does not match the signed case step.*本段尝试 1\/2 步.*internal\.unexpected_exception/u);
      assert.equal(mixed.actual.executed, true);
      assert.equal(mixed.actual.successful, false);
      assert.equal(mixed.actual.conclusive_failure, false);
      assert.equal(mixed.verdict, 'INCOMPLETE');
      assert(mixed.actual.observations?.some(ref => ref.path.endsWith('/case-2/case-result.json')));
      assert(!mixed.actual.observations?.some(ref => ref.path.includes('/case-1/')));
      assert.match(mixed.view, /internal\.unexpected_exception/u);
      assert(mixed.checks.some(check => check.id === 'request_device_native' && check.status === 'PASS'));

      for (const variant of ['wrong-target', 'wrong-action', 'wrong-role', 'wrong-order', 'wrong-echo', 'no-session', 'not-attempted', 'unbound-pass', 'not-dispatched', 'invalid-code']) {
        mode = variant;
        const result = await run(variant);
        assert(!/本段尝试|internal\.unexpected_exception|internal\.invalid_fixture_failure/u.test(result.gap.details), variant + ': ' + result.gap.details);
        assert.equal(result.actual.executed, false, variant);
        assert.equal(result.actual.observations?.length ?? 0, 0, variant);
      }
      mode = 'extension-code';
      const vendor = await run(mode);
      assert.match(vendor.gap.details, /本段尝试 2\/3 步.*scroll_to/u);
      assert(!vendor.view.includes(extensionCode) && !vendor.view.includes(privateDiagnostic));
      mode = 'bound';
      const bound = await run(mode);
      assert(!bound.gap.details.includes('does not match the signed case step'));
      assert(bound.actual.observations?.some(ref => ref.path.endsWith('/case-1/case-result.json')));
    } finally {
      restores.reverse().forEach(restore => restore());
      if (previousTarget === undefined) delete process.env.HARNESS_HDC_TARGET; else process.env.HARNESS_HDC_TARGET = previousTarget;
      fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache();
    }
  },
}, {
  name: '1804 UT producer capability gaps are INCOMPLETE while unsupported targets stay input FAIL',
  async run() {
    const f = fixture('ut'); const old = process.env.HARNESS_SKIP_HVIGOR_TEST;
    try {
      process.env.HARNESS_SKIP_HVIGOR_TEST = '1';
      const external = await checkRequestTests(f.ctx);
      assert(external.some(check => check.id === 'request_ut_native' && check.status === 'SKIP' && check.failure_kind === 'capability_missing'));
      assert.equal(generateRequestScriptReport(f.ctx, external).verdict, 'INCOMPLETE');
      delete process.env.HARNESS_SKIP_HVIGOR_TEST;
      f.ctx.request.targets.tests = ['src/outside.test.ets'];
      const invalid = await checkRequestTests(f.ctx);
      assert(invalid.some(check => check.id === 'request_ut_native' && check.status === 'FAIL' && !check.failure_kind));
      assert.equal(generateRequestScriptReport(f.ctx, invalid).verdict, 'FAIL');
    } finally { if (old === undefined) delete process.env.HARNESS_SKIP_HVIGOR_TEST; else process.env.HARNESS_SKIP_HVIGOR_TEST = old; fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  },
}, {
  name: 'B daily regression: a blueprint request with absent derived acceptance is listed for navigation without an artifacts TypeError',
  async run() {
    const f = fixture('ut'), old = process.env.HARNESS_SKIP_HVIGOR_TEST;
    try {
      process.env.HARNESS_SKIP_HVIGOR_TEST = '1';
      f.ctx.request.blueprint = { ref: { artifact: 'component-blueprint@1', component_id: 'missing-derived', blueprint_id: 'missing-derived', revision: 1,
        source_fingerprint: 'sha256:' + 'a'.repeat(64), artifact_sha256: 'sha256:' + 'b'.repeat(64), target: { kind: 'blueprint', id: 'missing-derived' } }, acceptance_ids: ['AC-1'] };
      const checks = await checkRequestTests(f.ctx);
      // request_expectation_source only navigates (plan 0dad87e7 §3.4); the unavailable input is still named.
      assert(checks.some(check => check.id === 'request_expectation_source' && check.status === 'WARN' && check.details.includes('验收分层输入不可用')));
    } finally { if (old === undefined) delete process.env.HARNESS_SKIP_HVIGOR_TEST; else process.env.HARNESS_SKIP_HVIGOR_TEST = old; fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  },
}, ...['single', 'custom', 'group'].map(scenario => ({
  name: scenario === 'custom' ? 'custom signed HAP uses the actual single compile artifact and refuses an unchanged pair'
    : (scenario === 'group' ? 'HAP/HSP ' : '') + 'owner current segment is read only without actions, executes new repeated segments, and refuses an unbound foreground',
  async run() {
    const group = scenario === 'group', custom = scenario === 'custom';
    const f = fixture('testing'), ctx = f.ctx, restores: Array<() => void> = [];
    const target = 'observing-device', prior = process.env.HARNESS_HDC_TARGET;
    process.env.HARNESS_HDC_TARGET = target;
    try {
      const look = { operation: 'testing' as const, observe: { from: 'current' as const, steps: [] } };
      assert.deepEqual(workUnitSelectionProblems(f.root, look, repo), []);
      assert.match(workUnitSelectionProblems(f.root, { ...look, device_plan: [] }, repo).join(' '), /互斥/);
      assert.match(workUnitSelectionProblems(f.root, { ...look, observe: { from: 'current', steps: [{ shell: {} }] } }, repo).join(' '), /步骤/);
      assert.match(workUnitSelectionProblems(f.root, { operation: 'testing', device_plan: [{ id: 'TC-1', expected: 'visible', acceptance: [], steps: [{ touch: { by_id: 'x' } }] }] }, repo).join(' '), /native assertion/);
      const sourceFile = 'entry/src/main/Observation.ets';
      const put = (file: string, data: string | Buffer) => {
        const absolute = path.join(f.root, file);
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        fs.writeFileSync(absolute, data);
      };
      put(sourceFile, 'export const observation = true;');
      const modules = (group ? ['entry', 'shared'] : ['entry']).map(name => {
        const kind = name === 'entry' ? 'hap' : 'hsp';
        put(name + '/src/main/module.json5', JSON.stringify({ module: { name, type: name, mainElement: 'EntryAbility', deliveryWithInstall: name === 'shared' } }));
        const file = name + '-default-signed.' + kind;
        put(name + '/build/phone/intermediates/' + kind + '_metadata/default/output_metadata.json',
          JSON.stringify([{ [kind + 'Name']: file, deviceTypes: ['phone'], isSigned: true }]));
        const base = name + '/build/phone/outputs/default/';
        put(base + file.replace('signed', 'unsigned'), 'unsigned');
        put(base + file, utHap('com.example.request', name));
        return { name, srcPath: './' + name };
      });
      put('build-profile.json5', JSON.stringify({ app: { products: [{ name: 'phone', ...(group || custom ? { signingConfig: 'default' } : {}) }] }, modules }));
      const { collectDeployment, deploymentModules } = require('../../deployment') as typeof import('../../deployment');
      const artifacts = collectDeployment(f.root, 'phone', deploymentModules(f.root, 'phone'));
      let compileReport = path.join(f.root, 'compile-report.json');
      let recompileUnchanged: (() => void) | undefined;
      ctx.request.phase = 'testing'; ctx.request.origin_request = path.join(f.root, 'request.json');
      if (custom) {
        const priorHome = process.env.CLAUDE_CONFIG_DIR;
        process.env.CLAUDE_CONFIG_DIR = path.join(f.root, '.claude-fixture');
        restores.push(() => { if (priorHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = priorHome; });
        const sessionId = '7b0e6f0a-3c3f-4b52-9b1c-0d5f5d0f3a11';
        const log = '.claude-fixture/projects/test/' + sessionId + '.jsonl';
        put(log, JSON.stringify({ sessionId, cwd: f.root, timestamp: new Date().toISOString(), type: 'user', uuid: 'ask-1',
          message: { role: 'user', content: '检查 ' + sourceFile + '，按特别简单处理。' } }) + '\n');
        const request = prepareDesignRequest({ projectRoot: f.root, frameworkRoot: repo, blueprintId: 'observe', sessionRef: path.join(f.root, log) + '#ask-1' });
        ctx.request.origin_request = request.requestFile;
        let builds = 0;
        patch(hvigor, 'runHvigorAssembleApp', () => {
          if (++builds === 1) {
            const bytes = utHap('com.example.request', 'entry');
            bytes[10] = 1;
            put(artifacts[0].path.replace('signed', 'unsigned'), 'new unsigned');
            put(artifacts[0].path, bytes);
          }
          return { executed: true, exitCode: 0, durationMs: 1, errors: [], successMarkerFound: true, logExcerpt: 'BUILD SUCCESSFUL' };
        }, restores);
        const compile = () => {
          const result = runCompile({ projectRoot: f.root, frameworkRoot: repo, requestFile: path.relative(f.root, request.requestFile) });
          compileReport = path.join(result.reportDir, 'compile-report.json');
          return JSON.parse(fs.readFileSync(compileReport, 'utf8'));
        };
        const report = compile();
        assert.equal(report.execution_inputs?.artifactEligible, false, JSON.stringify(report));
        assert(report.execution_artifact && !report.execution_artifacts, JSON.stringify(report));
        artifacts[0] = report.execution_artifact;
        recompileUnchanged = () => {
          const old = compile();
          assert(!old.execution_artifact && !old.execution_artifacts && old.artifact_gap, JSON.stringify(old));
          assert.equal(builds, 2);
        };
      } else {
        fs.writeFileSync(compileReport, JSON.stringify({ request_file: 'request.json', execution: { executed: true, exitCode: 0 }, checks: [],
          execution_inputs: readRequestBuildInputs(f.root, repo, 'testing', [sourceFile]), execution_artifacts: artifacts }));
      }
      const { path: hap, sha256: digest } = artifacts[0];
      ctx.request.bindings = [{ path: sourceFile, exists: true, sha256: null }];
      ctx.request.inputs = {};
      ctx.request.managed_tool = { compileReport, observation: { from: 'current', steps: [] } };
      patch(hdc, 'resolveExecutionDeviceIdentity', () => ({ device: target, display_env: 'fixture' }), restores);
      patch(readiness, 'selectDeviceExecutionTarget', () => ({ target: { serial: target }, env: { HARNESS_HDC_TARGET: target } }), restores);
      patch(readiness, 'applyPhaseEntryDeviceGate', () => { throw new Error('current must not start the readiness/installation gate'); }, restores);
      patch(fingerprint, 'readDeviceType', () => 'phone', restores);
      let installed: string | null = digest, focus = 'com.example.request', actions = 0, captures = 0, disappearAfterAction = false;
      const captureActions: number[] = [];
      let generation = 1700000000000, installs = 0, starts = 0, stops = 0, metadataReads = 0, hashReads = 0;
      let inventory = artifacts.map(item => ({ name: item.module, hapPath: `/data/app/${item.module}.${item.kind}` }));
      let shared: string | undefined = artifacts[1]?.sha256;
      const metadata = () => JSON.stringify({ name: 'com.example.request', installTime: 1699999999999, updateTime: generation, versionCode: 1,
        hapModuleInfos: inventory });
      patch(hdc, 'resolveHdcExecutableSync', () => 'fixture-hdc', restores);
      patch(hdc, 'runHdcRaw', (_exe: string, args: string[]) => {
        assert.deepEqual(args.slice(0, 3), ['-t', target, 'shell']);
        if (args[3] === 'bm') { metadataReads++; return { status: 0, stdout: metadata() }; }
        assert.equal(args[3], 'sha256sum');
        assert(inventory.some(item => item.hapPath === args[4]));
        const current = args[4] === '/data/app/entry.hap' ? installed : shared;
        hashReads++;
        return current == null ? { status: 0, stdout: '', stderr: 'sha256sum: Permission denied' } : { status: 0, stdout: `${current}  ${args[4]}\n` };
      }, restores);
      patch(deviceRecovery, 'observeDeviceSnapshot', () => ({ locked: false, focusedBundle: focus }), restores);
      patch(native, 'ensureHylyreReady', () => ({ ok: true, pythonPath: 'fixture-python', hylyreVersion: '1', manifestVersion: '1' }), restores);
      patch(native, 'validateNativeObservationSteps', () => undefined, restores);
      patch(native, 'runHylyreDeviceTest', (opts: Parameters<typeof native.runHylyreDeviceTest>[0]) => {
        assert.equal(opts.preserveForeground, true); assert.equal(opts.coldRestart, false);
        const chosen = JSON.parse(fs.readFileSync(opts.stepsFilePath!, 'utf8'));
        actions++;
        const stdout = JSON.stringify({ result_protocol: native.NATIVE_RESULT_PROTOCOL, total: 1, executed: 1,
          results: [nativeRow(chosen[0], step('passed-action-no-selector-wait'), 0)] });
        if (disappearAfterAction) focus = 'other.bundle';
        return { executed: true, exitCode: 0, stdout, logPath: writeNativeCaseFiles(opts.stepsFilePath!, stdout, 0) };
      }, restores);
      patch(spawn, 'resolveHylyreRuntimeWorkDir', () => ({ hypiumWorkDir: f.root }), restores);
      patch(spawn, 'spawnHylyre', (opts: Parameters<typeof spawn.spawnHylyre>[0]) => {
        assert.equal(focus, 'com.example.request');
        captures++;
        captureActions.push(actions);
        return deviceFacts(opts, true, true, `Title ${actions}`);
      }, restores);
      const run = () => checkRequestTests(ctx);
      const read = async (complete: boolean) => {
        const checks = await run();
        assert(!checks.some(check => check.id === 'request_test_execution' || check.id === 'request_device_native'), JSON.stringify(checks));
        const aggregate = checks.find(check => check.id === 'request_device_observation');
        assert(aggregate, JSON.stringify(checks));
        assert.equal((aggregate.structured as { observation_complete: boolean }).observation_complete, complete);
        assert.notEqual(generateRequestScriptReport(ctx, checks).verdict, 'PASS');
        return checks.find(check => check.id === 'request_device_observation_segment')!;
      };
      const first = await read(true); assert.equal(actions, 0); assert.equal(captures, 1);
      assert(first.affected_files?.some(file => file.endsWith('/observation-result.json')));
      if (recompileUnchanged) {
        assert.deepEqual(ctx.executionArtifacts, artifacts);
        recompileUnchanged();
        assert((await run()).some(check => check.failure_kind === 'verification_evidence_gap'));
        ctx.resolvedProfile.capabilities['device_test.build'] = { provider: 'hvigor_app', severity: 'BLOCKER' };
        ctx.request.managed_tool.observation = { from: 'baseline', steps: [] };
        const refused = await run();
        assert(refused.some(check => check.failure_kind === 'verification_evidence_gap'), JSON.stringify(refused));
        assert(fs.existsSync(path.join(ctx.reportDir, DEVICE_TEST_BUILD_RESULT)), '缺制品时尝试补构建');
        assert.deepEqual([captures, actions, installs], [1, 0, 0]);
        return;
      }
      if (group) {
        assert.deepEqual(ctx.executionArtifacts, artifacts);
        assert.equal(ctx.executionInputs?.artifactEligible, false);
        const full = inventory;
        const refused = async () => {
          assert((await run()).some(check => check.failure_kind === 'verification_evidence_gap'));
          assert.deepEqual([captures, actions, installs], [1, 0, 0]);
        };
        const verified = fs.readFileSync(compileReport, 'utf8');
        const skipped = JSON.parse(verified);
        skipped.execution.signSkipped = true;
        fs.writeFileSync(compileReport, JSON.stringify(skipped));
        await refused();
        fs.writeFileSync(compileReport, verified);
        inventory = full.slice(0, 1);
        await refused();
        inventory = [...full, { name: 'foreign', hapPath: '/data/app/foreign.hsp' }];
        await refused();
        inventory = full;
        shared = 'e'.repeat(64);
        await refused();
        shared = artifacts[1].sha256;
        const hsp = path.join(f.root, artifacts[1].path);
        const bytes = fs.readFileSync(hsp);
        fs.unlinkSync(hsp);
        await refused();
        fs.writeFileSync(hsp, bytes);
        assert.equal(installs, 0);
      }
      ctx.request.managed_tool.observation!.steps = [{ wait: { seconds: 0 } }];
      const selected = await read(true);
      const selectedFacts = (selected.structured as { request_device_screen_facts: { before_preview: string[]; after_preview: string[] } }).request_device_screen_facts;
      assert(selectedFacts.before_preview.some(text => text.includes('Title 0')));
      assert(selectedFacts.after_preview.some(text => text.includes('Title 1')));
      await read(true); assert.equal(actions, 2, 'new identical segments both execute');
      assert.deepEqual(captureActions, [0, 0, 1, 1, 2], 'each selected action has its own before and after paired capture');
      focus = 'other.bundle'; const captured = captures;
      await read(false); assert.equal(actions, 2); assert.equal(captures, captured);
      focus = 'com.example.request'; installed = 'f'.repeat(64);
      assert((await run()).some(check => check.failure_kind === 'verification_evidence_gap'));
      assert.equal(actions, 2); assert.equal(captures, captured);
      installed = digest; disappearAfterAction = true;
      ctx.request.managed_tool.observation!.steps = [{ wait: { seconds: 0 } }, { wait: { seconds: 0 } }];
      const partial = await read(false);
      const actual = (partial.structured as { request_device_observation_segment: { unexecuted: number[]; steps: unknown[] } }).request_device_observation_segment;
      assert.deepEqual(actual.unexecuted, [2]); assert.equal(actual.steps.length, 1); assert.equal(actions, 3);
      // Real-device counterexample: sha256sum cannot read the installed module. The actual
      // managed installer must establish a new deployment generation before the current path can use it.
      focus = 'com.example.request'; disappearAfterAction = false; installed = null;
      patch(readiness, 'applyPhaseEntryDeviceGate', async () => ({ ok: true, notes: [] }), restores);
      if (group) shared = undefined;
      mockInstallDevice(restores, target, () => { installs++; generation++; });
      if (group) patch(hdc, 'installPackages', (paths: string[], device: string) => {
        assert.equal(device, target);
        assert.deepEqual(paths, artifacts.map(item => path.resolve(f.root, item.path)));
        installs++; generation++;
        return { ok: true, exitCode: 0, durationMs: 1, output: 'install bundle successfully' };
      }, restores);
      patch(hdc, 'runHdcShellBmDump', () => ({ exitCode: 0, output: metadata() }), restores);
      patch(native, 'runAaForceStop', () => ({ ok: true, attempted: true, output: '' + ++stops }), restores);
      patch(native, 'runAaStartPreflight', () => ({ ok: true, output: '' + ++starts }), restores);
      ctx.request.managed_tool.observation = { from: 'baseline', steps: [] };
      const beforeBaselineReads = hashReads;
      const baseline = await run();
      const aggregate = baseline.find(check => check.id === 'request_device_observation');
      assert(aggregate, JSON.stringify(baseline));
      const { request_evidence: evidence } = aggregate.structured as { request_evidence: Array<{ path: string; sha256: string }> };
      const meta = evidence.find(ref => ref.path.endsWith('/device-test-install.meta.json'))!;
      const proof = JSON.parse(fs.readFileSync(path.join(f.root, meta.path), 'utf8')).deployment;
      assert(proof && proof.after !== proof.before && proof.hap_sha256 === digest);
      assert.deepEqual([installs, starts, stops], [1, 1, 1]);
      assert.equal(hashReads - beforeBaselineReads, 2 * artifacts.length, 'the old and newly installed generation each attempt its exact read once');
      ctx.request.managed_tool.priorTesting = [{ operation: 'testing', invoke_id: 'baseline', executed: true, successful: false,
        observation_only: true, observation_complete: true, detail: '', evidence, binding: { targets: [sourceFile], execution_sha256: ctx.executionInputs!.sha256,
          artifacts: group ? artifacts : [{ path: hap, sha256: digest }] } }];
      ctx.request.managed_tool.observation = { from: 'current', steps: [] };
      patch(readiness, 'applyPhaseEntryDeviceGate', () => { throw new Error('no current reinstallation'); }, restores);
      if (group) {
        const tool = ctx.request.managed_tool.priorTesting[0];
        tool.binding!.artifacts = [{ path: hap, sha256: digest }];
        assert((await run()).some(check => check.failure_kind === 'verification_evidence_gap'), 'an entry-only receipt cannot cover the group');
        tool.binding!.artifacts = artifacts;
        shared = 'e'.repeat(64);
        assert((await run()).some(check => check.failure_kind === 'verification_evidence_gap'), 'a denied entry read cannot hide a different HSP');
        shared = undefined;
      }
      const previousHashReads = hashReads, previousMetadataReads = metadataReads;
      await read(true); assert.deepEqual([installs, starts, stops], [1, 1, 1]);
      assert.equal(hashReads - previousHashReads, artifacts.length, 'an explicit permission denial is re-used only within this invocation and generation');
      assert.equal(metadataReads - previousMetadataReads, 3, 'one fresh BM sample each at admission and pre/post capture; no duplicate end sample');
      ctx.request.managed_tool.observation = { from: 'current', steps: [{ wait: { seconds: 0 } }, { wait: { seconds: 0 } }] };
      const priorHash = hashReads, priorMetadata = metadataReads;
      await read(true);
      assert.equal(hashReads - priorHash, artifacts.length, 'a new invocation checks the read again, then skips its repeated explicit denial');
      assert.equal(metadataReads - priorMetadata, 7, 'every newly selected step still receives a fresh package sample');
      ctx.request.managed_tool.observation = { from: 'current', steps: [] };
      generation++;
      assert((await run()).some(check => check.failure_kind === 'verification_evidence_gap'));
      generation--; installed = 'f'.repeat(64);
      assert((await run()).some(check => check.failure_kind === 'verification_evidence_gap'), 'known different bytes cannot fall back to the old receipt');
      installed = null; fs.appendFileSync(path.join(f.root, meta.path), '\n');
      assert((await run()).some(check => check.failure_kind === 'verification_evidence_gap'), 'changed installation original cannot establish current identity');
    } finally {
      restores.reverse().forEach(restore => restore());
      if (prior === undefined) delete process.env.HARNESS_HDC_TARGET; else process.env.HARNESS_HDC_TARGET = prior;
      fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache();
    }
  },
})), {
  name: '1804 request inputs, native product failures, environment gaps and legacy SKIP retain distinct conclusions',
  async run() {
    const f = fixture('testing');
    try {
      const checks = await checkRequestTests(f.ctx);
      assert(checks.some(check => check.id === 'request_cases_missing' && check.status === 'FAIL' && !check.failure_kind));
      const legacy = { id: 'legacy_skip', category: 'structure', severity: 'BLOCKER', status: 'SKIP', description: 'legacy', details: 'legacy verifier responsibility' } as CheckResult;
      assert.equal(generateRequestScriptReport(f.ctx, [legacy]).verdict, 'PASS');
      assert.equal(generateRequestScriptReport(f.ctx, [{ ...legacy, failure_kind: 'framework_bug', blocking_class: 'framework_internal' }]).verdict, 'INCOMPLETE');
      assert.equal(generateRequestScriptReport(f.ctx, [{ ...legacy, status: 'FAIL' }]).verdict, 'FAIL');
    } finally { fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  },
}];
for (const scenario of ['no readback', 'conflicting readback', 'replacement during cases', 'wrong installed bytes', 'changed before install', 'locked after install',
  'gate selects the only online device', 'gate supplies no target', 'managed compile HAP', 'managed corrupt compile digest',
  'managed scoped install without readback', 'managed scoped wrong bundle', 'managed scoped wrong HAP', 'managed scoped wrong device',
  'managed screenshot unavailable', 'managed package switches during capture', 'managed observe installed', 'managed observe package changed',
  'managed observe wrong device', 'managed observe missing authorization', 'managed observe excluded device'] as const) {
  cases.push({ name: 'a18cb35b request install binding: ' + scenario, async run() {
    const f = fixture('testing'), ctx = f.ctx, restores: Array<() => void> = [];
    const priorTarget = process.env.HARNESS_HDC_TARGET;
    const target = 'request-device', sourceFile = 'entry/src/main/Filter.ets', hap = 'entry/build/app-signed.hap';
    try {
      if (scenario === 'gate selects the only online device' || scenario === 'gate supplies no target') delete process.env.HARNESS_HDC_TARGET;
      else process.env.HARNESS_HDC_TARGET = target;
      fs.mkdirSync(path.dirname(path.join(f.root, sourceFile)), { recursive: true });
      fs.writeFileSync(path.join(f.root, sourceFile), 'export const filter = 1;');
      fs.writeFileSync(path.join(f.root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] }, modules: [{ name: 'entry', srcPath: './entry' }] }));
      const hapFile = path.join(f.root, hap); fs.mkdirSync(path.dirname(hapFile), { recursive: true }); fs.writeFileSync(hapFile, 'compiled A');
      const digest = computeHapSha256Full(hapFile)!;
      const managed = scenario.startsWith('managed');
      const observe = scenario.startsWith('managed observe');
      const sourceScoped = scenario.startsWith('managed scoped');
      const authorizedBundle = 'com.example.request.beta';
      const compileDir = path.join(f.root, managed ? 'managed-tool-compile' : 'compile'); fs.mkdirSync(compileDir);
      const compileReport = path.join(compileDir, 'compile-report.json');
      ctx.request.origin_request = path.join(f.root, 'request.json');
      ctx.request.bindings = [{ path: sourceFile, exists: true, sha256: null }];
      ctx.request.blueprint = observe || sourceScoped ? undefined : { acceptance_ids: ['AC-2'] } as typeof ctx.request.blueprint;
      const { readInstalledVerificationTarget } = require('../../../../../harness/scripts/utils/request-intake') as typeof import('../../../../../harness/scripts/utils/request-intake');
      if (observe) ctx.request.requested_result = scenario === 'managed observe missing authorization'
        ? '仅核验已经安装的应用。不要操作其他包。'
        : scenario === 'managed observe excluded device' ? `只允许 ${authorizedBundle}；禁止使用设备：${target}`
          : `只核验已安装对象 ${authorizedBundle}；禁止操作其他包。${scenario === 'managed observe wrong device' ? `设备序列号：${target}` : ''}`;
      if (managed) ctx.request.managed_tool = { compileReport, ...(observe ? { verifyExisting: true as const,
        installedTarget: readInstalledVerificationTarget([ctx.request.requested_result]) } : {}) };
      if (sourceScoped) {
        ctx.request.managed_tool = { compileReport, verificationOnly: true,
          sourceInstallTarget: { bundle: scenario === 'managed scoped wrong bundle' ? 'com.example.other' : 'com.example.request', device: target } };
        patch(fingerprint, 'readHapModuleIdentity', () => ({ bundle: scenario === 'managed scoped wrong HAP' ? 'com.example.other' : 'com.example.request',
          module: 'entry' }), restores);
      }
      if (managed) ctx.request.requested_result += '。页面需像素级还原参考图。';
      fs.writeFileSync(compileReport, JSON.stringify({
        request_file: 'request.json', execution: { executed: true, exitCode: 0 }, checks: [],
        execution_inputs: readRequestBuildInputs(f.root, repo, 'testing', [sourceFile]),
        execution_artifact: { path: hap, module: 'entry', sha256: scenario === 'managed corrupt compile digest' ? 'f'.repeat(64) : digest },
      }));
      const plan = ['## 测试用例清单', '', '| 用例编号 | 用例名称 | 前置条件 | 测试步骤 | 预期结果 | 优先级 | 关联 AC |',
        '|---|---|---|---|---|---|---|', ...['TC-001', 'TC-002'].map(id =>
          '| ' + id + ' | banks | open | {"wait":{"seconds":0}} ; {"wait_for":{"by_text":"Bank","match":"exact"}} | Matching banks visible | P0 | AC-2 |')].join('\n');
      fs.writeFileSync(ctx.request.inputs.test_plan, plan);
      ctx.resolvedInputs.values = { test_plan: { state: 'resolved', value: plan }, cases: { state: 'resolved',
        value: observe || sourceScoped ? [{ id: 'TC-001' }, { id: 'TC-002' }] : { criteria: [{ id: 'AC-2', ut_layer: 'both' }], boundaries: [], performance: [] } } } as unknown as typeof ctx.resolvedInputs.values;
      let installs = 0, tests = 0, conflict = scenario === 'conflicting readback', switched = false;
      let gateCalls = 0, readableOnSingleDevice = false;
      const captures: string[] = [];
      let runningCaseDir = '';
      if (observe || sourceScoped) patch(readiness, 'selectDeviceExecutionTarget', (options: { env?: NodeJS.ProcessEnv }) => {
        assert.equal((options.env ?? process.env).HARNESS_HDC_TARGET, target);
        const serial = scenario === 'managed observe wrong device' ? 'not-authorized' : target;
        return { target: { serial }, env: { HARNESS_HDC_TARGET: serial } };
      }, restores);
      if (scenario === 'gate selects the only online device' || scenario === 'gate supplies no target') {
        patch(readiness, 'selectDeviceExecutionTarget', () =>
          scenario === 'gate selects the only online device' ? { target: { serial: target } } : null, restores);
      }
      patch(readiness, 'applyPhaseEntryDeviceGate', async (options: { exactTarget?: string }) => {
        gateCalls++;
        if (sourceScoped) {
          assert.equal(options.exactTarget, target);
          if (scenario === 'managed scoped wrong device') process.env.HARNESS_HDC_TARGET = 'not-authorized';
        }
        if (scenario === 'gate selects the only online device') {
          assert.equal(process.env.HARNESS_HDC_TARGET, undefined);
          process.env.HARNESS_HDC_TARGET = target;
        }
        return { ok: true, notes: [] };
      }, restores);
      patch(hdc, 'resolveExecutionDeviceIdentity', () => ({ device: target, display_env: 'fixture display' }), restores);
      mockInstallDevice(restores, target, file => { assert.equal(file, hapFile); installs++; });
      if (scenario === 'wrong installed bytes') {
        const install = installer.installDeviceTestApp;
        patch(installer, 'installDeviceTestApp', (options: installer.DeviceTestInstallOptions) => ({
          ...install(options), hapSha256Full: 'b'.repeat(64),
        }), restores);
      }
      if (scenario === 'changed before install') patch(deviceRecovery, 'ensureReadyBefore', () => {
        fs.writeFileSync(hapFile, 'different HAP'); return { blocked: false, note: 'fixture ready' };
      }, restores);
      patch(fingerprint, 'probeInstalledHaps', (_bundle: string, device: string) => {
        assert.notEqual(scenario, 'managed observe excluded device');
        assert.equal(device, target);
        if (observe) assert.equal(_bundle, authorizedBundle);
        if (scenario === 'no readback' || scenario === 'wrong installed bytes' || sourceScoped
          || scenario === 'gate selects the only online device' && !readableOnSingleDevice) return null;
        return [{ name: 'entry', path: '/data/app/entry.hap', sha256: conflict || switched ? 'b'.repeat(64) : digest }];
      }, restores);
      patch(native, 'ensureHylyreReady', () => ({ ok: true, pythonPath: 'python', hylyreVersion: '1', manifestVersion: '1' }), restores);
      patch(native, 'runHylyreDeviceTest', (opts: { reportDir: string; stepsFilePath: string; deviceSn: string; bundleName: string }) => {
        assert.equal(opts.deviceSn, target);
        if (observe) assert.equal(opts.bundleName, authorizedBundle);
        tests++;
        runningCaseDir = opts.reportDir;
        if (scenario === 'replacement during cases' || scenario === 'managed observe package changed') switched = tests === 1;
        const logPath = path.join(opts.reportDir, 'device-test-run.log');
        if (scenario === 'locked after install') {
          fs.writeFileSync(logPath, 'fixture target remained locked');
          return { executed: false, exitCode: null, logPath, trace: { run_failure_kind: 'device_locked' } };
        }
        const planned = JSON.parse(fs.readFileSync(opts.stepsFilePath, 'utf8'));
        const stdout = JSON.stringify({ result_protocol: native.NATIVE_RESULT_PROTOCOL, total: 2, executed: 2,
          results: [nativeRow(planned[0], step('passed-action-no-selector-wait'), 0), nativeRow(planned[1], step('passed-assertion-presence', 1), 1)] });
        writeNativeCaseFiles(opts.stepsFilePath, stdout, 0);
        fs.writeFileSync(path.join(opts.reportDir, 'native-trace.json'), '{}'); fs.writeFileSync(path.join(opts.reportDir, 'native-report.md'), 'observed');
        return { executed: true, exitCode: 0, logPath, stdout };
      }, restores);
      patch(spawn, 'resolveHylyreRuntimeWorkDir', () => ({ hypiumWorkDir: f.root }), restores);
      patch(spawn, 'spawnHylyre', (opts: Parameters<typeof spawn.spawnHylyre>[0]) => {
        assert.deepEqual(opts.hylyreArgv.slice(-2), ['--device-sn', target]);
        const output = opts.hylyreArgv[3];
        assert.equal(path.basename(output), 'screenshot.png');
        assert.equal(path.dirname(output), runningCaseDir);
        captures.push(path.basename(path.dirname(output)));
        if (scenario === 'managed package switches during capture' && tests === 2) switched = true;
        return deviceFacts(opts, true, !(scenario === 'managed screenshot unavailable' && tests === 2));
      }, restores);
      const checks = await checkRequestTests(ctx);
      if (sourceScoped && scenario !== 'managed scoped install without readback') {
        assert.equal(installs, 0);
        assert.equal(tests, 0);
        assert(checks.some(check => check.failure_kind === 'verification_evidence_gap'));
        return;
      }
      if (scenario === 'locked after install') {
        assert.equal(installs, 1);
        assert.equal(captures.length, 0);
        assert.equal(generateRequestScriptReport(ctx, checks).verdict, 'INCOMPLETE');
        const gap = checks.find(check => check.failure_kind === 'device_blocked');
        const log = gap?.affected_files?.[0];
        assert(log);
        assert.equal(fs.readFileSync(path.join(f.root, log), 'utf8'), 'fixture target remained locked');
        return;
      }
      if (observe) {
        assert.equal(installs, 0);
        assert.equal(gateCalls, 0);
        assert.equal(ctx.executionArtifacts, undefined);
        const report = generateRequestScriptReport(ctx, checks);
        if (scenario === 'managed observe package changed' || scenario === 'managed observe wrong device' || scenario === 'managed observe missing authorization' || scenario === 'managed observe excluded device') {
          assert.equal(tests, scenario === 'managed observe package changed' ? 1 : 0);
          assert.equal(report.verdict, 'INCOMPLETE');
          assert(checks.some(check => check.failure_kind === 'verification_evidence_gap'));
        } else {
          assert.equal(tests, 2);
          assert.equal(report.verdict, 'PASS');
          const installed = listExecutionKeyRuns(ctx.reportDir)[0].record;
          assert.equal(installed.inputs.device, target);
          assert.equal(installed.inputs.hap_sha256_full, fingerprint.installedHapDigest([{ name: 'entry', path: '/data/app/entry.hap', sha256: digest }]));
          assert(checks.some(check => check.id === 'request_test_execution' && check.affected_files?.some(file => file.endsWith('/execution-key.json'))));
        }
        return;
      }
      if (managed && scenario !== 'managed corrupt compile digest') {
        assert.equal(tests, 2);
        assert.deepEqual(captures, ['case-1', 'case-2']);
        const report = generateRequestScriptReport(ctx, checks);
        const caseChecks = checks.filter(check => check.id === 'request_device_native');
        const originals = (checks.find(check => check.id === 'request_test_execution')!.structured as {
          request_evidence: Array<{ path: string; sha256: string }>;
        }).request_evidence;
        for (const [index, check] of caseChecks.entries()) {
          assert(check.affected_files?.some(file => file.endsWith('/native-trace.json')));
          assert(check.affected_files?.some(file => file.endsWith('/native-report.md')));
          const shot = check.affected_files?.find(file => file.endsWith('/screenshot.png'));
          if (scenario === 'managed screenshot unavailable' && index === 1) {
            assert.equal(shot, undefined);
            assert.match(check.details, /未取得可读截图/);
          } else {
            assert(shot?.endsWith('/case-' + (index + 1) + '/screenshot.png'));
            assert(shot);
            assert.deepEqual(fs.readFileSync(path.resolve(f.root, shot)), png);
            assert.deepEqual(originals.find(item => item.path === shot), { path: shot, sha256: createHash('sha256').update(png).digest('hex') });
          }
          assert.match(check.details, /版式由独立方核实/);
        }
        if (scenario === 'managed package switches during capture') {
          assert.equal(report.verdict, 'INCOMPLETE');
          assert.equal(ctx.executionArtifacts, undefined);
          return;
        }
        assert.equal(report.verdict, 'PASS');
        assert.deepEqual(ctx.executionArtifacts, [{ path: hap, module: 'entry', sha256: digest }]);
        if (scenario === 'managed screenshot unavailable') return;
      }
      if (scenario === 'managed corrupt compile digest') {
        assert.equal(installs, 0);
        assert.equal(tests, 0);
        assert(checks.some(c => c.failure_kind === 'verification_evidence_gap' && c.details.includes('HAP')), JSON.stringify(checks));
        assert.equal(ctx.executionArtifacts, undefined);
        return;
      }
      if (scenario === 'changed before install') {
        assert.equal(installs, 0); assert.equal(tests, 0);
        assert(checks.some(c => c.failure_kind === 'verification_evidence_gap' && c.details.includes('HAP')), JSON.stringify(checks));
        assert.equal(ctx.executionArtifacts, undefined); return;
      }
      assert(checks.some(c => c.id === 'request_test_execution' && c.status === 'PASS'), JSON.stringify(checks));
      assert.equal(tests, 2); assert.equal(installs, scenario === 'gate supplies no target' ? 0 : 1);
      const latest = listExecutionKeyRuns(ctx.reportDir)[0];
      if (scenario === 'no readback' || scenario === 'gate selects the only online device' || scenario === 'managed compile HAP' || sourceScoped) {
        assert.equal(generateRequestScriptReport(ctx, checks).verdict, 'PASS');
        assert.deepEqual(ctx.executionArtifacts, [{ path: hap, module: 'entry', sha256: digest }]);
        assert.equal(latest.record.inputs.hap_sha256_full, digest); assert.equal(latest.record.inputs.device, target);
        const receipt = fs.readFileSync(path.join(latest.runDir, 'frozen.hdc-app-install.log'), 'utf8');
        assert(receipt.includes(target) && receipt.includes(digest));
        if (scenario === 'managed compile HAP' || sourceScoped) return;
        if (scenario === 'gate selects the only online device') {
          assert.equal(gateCalls, 1);
          delete process.env.HARNESS_HDC_TARGET;
          readableOnSingleDevice = true;
          assert((await checkRequestTests(ctx)).some(c => c.details.includes('reused_by_execution_key')));
          assert.equal(gateCalls, 1, 'verified evidence on the selected device needs no new readiness action');
          assert.equal(installs, 1); assert.equal(tests, 2);
          return;
        }
        assert((await checkRequestTests(ctx)).some(c => c.details.includes('reused_by_execution_key')));
        assert.equal(tests, 2); assert.equal(installs, 2, 'a previous receipt alone cannot establish the present device package');
      } else {
        assert.equal(generateRequestScriptReport(ctx, checks).verdict, 'INCOMPLETE');
        if (scenario === 'gate supplies no target') {
          assert.equal(gateCalls, 1);
          assert(checks.some(c => c.id === 'request_input_unresolved' && c.details.includes('设备门未给出')), JSON.stringify(checks));
        }
        assert.equal(ctx.executionArtifacts, undefined);
        assert.equal(latest.record.inputs.hap_sha256_full, null, 'native case success must not provide a reusable package binding');
        if (scenario === 'conflicting readback') {
          conflict = false;
          const retry = await checkRequestTests(ctx);
          assert.equal(generateRequestScriptReport(ctx, retry).verdict, 'PASS', JSON.stringify(retry));
          assert.equal(tests, 4, 'the mismatched run must not be reused');
        }
      }
    } finally {
      restores.reverse().forEach(restore => restore());
      if (priorTarget === undefined) delete process.env.HARNESS_HDC_TARGET; else process.env.HARNESS_HDC_TARGET = priorTarget;
      fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache();
    }
  } });
}
cases.push({ name: 'a18cb35b short reports isolate shared input drift and the 11-24 AC-2 device observation', run() {
  const { root, ctx } = fixture('testing');
  const put = (file: string, body: string) => {
    const absolute = path.join(root, file); fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, body); return absolute;
  };
  const shared = 'shared/src/filter.cjs', bank = 'bank/src/search.cjs', card = 'card/src/search.cjs', style = 'card/src/style.cjs';
  try {
    put('build-profile.json5', JSON.stringify({ app: { products: [{ name: 'phone' }] },
      modules: ['shared', 'bank', 'card'].map(name => ({ name, srcPath: name })) }));
    const filter = "module.exports = query => ['招商银行','中国银行'].filter(name => name.includes(query));";
    put(shared, filter);
    for (const entry of [bank, card]) put(entry, "module.exports = require('../../shared/src/filter.cjs');");
    put(style, "module.exports = () => 'compact';");
    const screen = 'bank/src/list.cjs';
    put(screen, "const filter = require('./search.cjs'); module.exports = query => { const input = new EventTarget();"
      + " let rows = filter(''); input.addEventListener('input', () => { rows = filter(query); });"
      + " input.dispatchEvent(new Event('input')); return rows; };");
    const fileHash = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const observe = (file: string, query: string) => execFileSync(process.execPath, ['-p',
      'JSON.stringify(require(' + JSON.stringify('./' + file) + ')(' + JSON.stringify(query) + '))'], { cwd: root, encoding: 'utf8' }).trim();
    const publish = (id: string, phase: 'ut' | 'testing', files: string[], observations: Array<[string, string]>) => {
      const reportDir = path.join(root, 'reports', id);
      const request = { ...ctx.request, phase, reportDir, requestFile: path.join(reportDir, 'request.json'),
        request_sha256: createHash('sha256').update(id).digest('hex'), origin_request: path.join(root, phase === 'testing' || id === 'bank-unit' ? 'bank-request.json' : 'card-request.json'),
        bindings: files.map(file => ({ path: file, exists: true, sha256: fileHash(path.join(root, file)) })) };
      const checks: CheckResult[] = observations.map(([ac, value], index) => {
        const tc = 'TC-00' + (index + 1), file = 'reports/' + id + '/' + tc + '.json';
        const absolute = put(file, value);
        return { id: phase === 'testing' ? 'request_device_acceptance' : 'request_test_execution', severity: 'BLOCKER', status: 'PASS',
          category: 'structure', description: ac, details: ac + ' ' + tc, affected_files: [file], structured: {
            acceptance_id: ac, request_evidence: [{ path: file, sha256: fileHash(absolute) }],
            cases: [{ tc_id: tc, status: 'PASS', expected: value, evidence_paths: [file] }],
          } };
      });
      const context = { ...ctx, phase, request, reportDir, executionInputs: readRequestBuildInputs(root, repo, phase, files) };
      assert(context.executionInputs); assert.equal(generateRequestScriptReport(context, checks).verdict, 'PASS');
      return () => readRequestScriptConclusion(root, repo, request);
    };
    const match = observe(bank, '招商'), all = observe(bank, '');
    assert.deepEqual(JSON.parse(match), ['招商银行']); assert.equal(JSON.parse(all).length, 2);
    const cardMatch = observe(card, '招商'), cardStyle = observe(style, '');
    assert.equal(cardMatch, match); assert.equal(JSON.parse(cardStyle), 'compact');
    const bankUnit = publish('bank-unit', 'ut', [bank, shared], [['AC-2', match]]);
    const cardUnit = publish('card-unit', 'ut', [card, shared], [['AC-filter', cardMatch]]);
    const styleUnit = publish('card-style', 'ut', [style], [['AC-style', cardStyle]]);
    const displayed = observe(screen, '招商');
    assert.deepEqual(JSON.parse(displayed), ['招商银行']);
    const ui = publish('bank-device', 'testing', [screen, bank, shared], [['AC-1', observe(screen, '')], ['AC-2', displayed]]);
    for (const read of [bankUnit, cardUnit, styleUnit, ui]) assert.equal(read().summary.verdict, 'PASS');
    fs.unlinkSync(path.join(root, 'reports/bank-device/TC-002.json'));
    const missing = ui(); assert.equal(missing.summary.verdict, 'INCOMPLETE');
    assert.deepEqual(missing.checks.filter(c => c.status !== 'PASS').map(c => c.description), ['AC-2']);
    assert.match(missing.checks[1].details, /TC-002/); assert.equal(bankUnit().summary.verdict, 'PASS');
    put(shared, filter.replace('name.includes(query)', '!name.includes(query)'));
    assert.notEqual(observe(bank, '招商'), match); assert.notEqual(observe(card, '招商'), cardMatch);
    for (const read of [bankUnit, cardUnit, ui]) assert.throws(read, /构建输入已变化/);
    assert.equal(styleUnit().summary.verdict, 'PASS');
  } finally { fs.rmSync(root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
} });
cases.push({ name: 'a83b34f1 paired capture keeps only confirmed fresh facts across partial and abnormal exits', run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-paired-facts-'));
  const restores: Array<() => void> = [];
  const dump = path.join(dir, 'before-ui-dump.json'), texts = path.join(dir, 'before-ui-texts.txt'), shot = path.join(dir, 'before-screenshot.png');
  const bundle = 'com.example.request';
  let response: { status: number | null; signal?: NodeJS.Signals | null; error?: Error; stderr?: string } = { status: 0 };
  let invalidTree = false, invalidShot = false, calls = 0;
  try {
    patch(spawn, 'spawnHylyre', (opts: Parameters<typeof spawn.spawnHylyre>[0]) => {
      calls++;
      assert.deepEqual(opts.hylyreArgv, ['--dump-out', dump, '--screenshot-out', shot, '--device-sn', 'fixture-target']);
      assert.equal(opts.hypiumWorkDir, dir);
      assert.equal(opts.pythonPath, 'fixture-python');
      assert.equal(opts.logPath, path.join(dir, 'before-facts.log'));
      assert.equal(opts.echoToStdout, false);
      assert.equal(fs.readFileSync(opts.logPath!, 'utf8'), '');
      assert([dump, texts, shot].every(file => !fs.existsSync(file)), 'previous capture must not contaminate this attempt');
      const result = deviceFacts(opts);
      if (invalidTree) fs.writeFileSync(dump, '{}');
      if (invalidShot) fs.writeFileSync(shot, 'not an image');
      return { ...result, ...response };
    }, restores);
    const capture = (reuse = false) => captureCaseFacts(dir, dir, 'fixture-python', 'fixture-target', reuse, 'before-');
    const outcomes = [
      { response: { status: 0 }, tree: true, image: true },
      { response: { status: 1, stderr: 'case facts screenshot error: unrelated\ncase facts tree error: actual tree failure' }, tree: false, image: true },
      { response: { status: 2 }, tree: true, image: false },
      { response: { status: 3, stderr: 'case facts tree error: native close failed' }, tree: false, image: false },
      { response: { status: null }, tree: false, image: false },
      { response: { status: 0, signal: 'SIGTERM' as const }, tree: false, image: false },
      { response: { status: 0, error: new Error('ENOBUFS') }, tree: false, image: false },
      { response: { status: 9 }, tree: false, image: false },
    ];
    for (const outcome of outcomes) {
      for (const file of [dump, texts, shot]) fs.writeFileSync(file, 'old facts');
      response = outcome.response;
      const gap = capture();
      assert.equal(gap === undefined, outcome.tree);
      if (response.status === 1) assert.equal(gap, 'actual tree failure');
      assert.equal(fs.existsSync(dump), outcome.tree);
      assert.equal(fs.existsSync(texts), outcome.tree);
      assert.equal(fs.existsSync(shot), outcome.image);
      assert.equal(observationScreenPreview(dir, bundle, 'before-').length > 0, outcome.tree);
      assert.equal(comparableCaseScreen(dir, bundle, 'before-') !== undefined, outcome.tree);
    }
    response = { status: 1, stderr: 'case facts tree error: actual tree failure\ncase facts screenshot error: other error\nImportError: unrelated' };
    assert.equal(capture(), 'actual tree failure', 'prefer the explicit tree diagnostic');
    response = { status: 1, stderr: 'Traceback\nImportError: cannot import name from D:/fixture/private/source.py' };
    assert.equal(capture(), 'ImportError');
    response = { status: 0, error: Object.assign(new Error('D:/fixture/private/python.exe'), { code: 'ENOENT' }) };
    assert.equal(capture(), '采集进程错误：ENOENT');
    response = { status: 0 }; invalidTree = true;
    assert(capture()); assert(!fs.existsSync(dump)); assert(!fs.existsSync(texts)); assert(fs.existsSync(shot));
    assert.deepEqual(observationScreenPreview(dir, bundle, 'before-'), []);
    invalidTree = false; invalidShot = true;
    assert.equal(capture(), undefined); assert(fs.existsSync(dump)); assert(fs.existsSync(texts)); assert(!fs.existsSync(shot));
    invalidShot = false;
    assert.equal(capture(), undefined);
    const callsBeforeReuse = calls;
    assert.equal(capture(true), undefined);
    assert.equal(calls, callsBeforeReuse, 'frozen facts are read without invoking Python');
  } finally { restores.reverse().forEach(restore => restore()); fs.rmSync(dir, { recursive: true, force: true }); }
} });
cases.push({ name: '6766f16d compares checked controls and page changes in the unlabelled Hypium UiTree app window', run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-case-screen-'));
  const bundle = 'com.example.request';
  try {
    const node = (type: string, id = '', text = '', checked = 'false', bounds = '[0,117][1320,2120]') => ({
      attributes: { type, id, key: id, text, checked, bounds, checkable: 'false', clickable: 'false', enabled: 'true', focused: 'false', scrollable: 'false' },
    });
    const tree = (time: string, secondChecked = false, nextPage = false, labelled = false, pagePath?: string) => JSON.stringify({
      schema_version: 'hylyre-hypium-ui-dump-v1', source: 'hypium.UiTree', tree: { ...node('', '', '', '', '[0,0][1320,2120]'), children: [
        { attributes: { ...node('root').attributes, ...(labelled ? { bundleName: bundle } : {}), ...(pagePath ? { pagePath } : {}) }, children: nextPage
          ? [{ ...node('Column', 'summary'), children: [node('Text', 'heading', '提交结果'), node('Button', 'done', '完成')] }]
          : [{ ...node('Navigation', 'choice'), children: [node('Radio', 'first', '第一项', String(!secondChecked)),
            node('Radio', 'second', '第二项', String(secondChecked))] }] },
        { attributes: { ...node('WindowScene', 'session31', '', 'false', '[0,0][1320,117]').attributes,
          ...(labelled ? { bundleName: 'com.ohos.systemui' } : {}) }, children: [node('Text', 'clock', time, 'false', '[0,0][1320,117]')] },
      ] },
    });
    const before = path.join(dir, 'before-ui-dump.json');
    fs.writeFileSync(before, tree('10:00'));
    fs.writeFileSync(path.join(dir, 'before-screenshot.png'), png);
    fs.writeFileSync(path.join(dir, 'screenshot.png'), png);
    const after = path.join(dir, 'ui-dump.json');
    fs.writeFileSync(after, tree('10:01'));
    assert.deepEqual(compareCaseScreens(dir, bundle), { changes: ['已比较的控件树属性无变化'], screenshot_identical: true });
    const initial = comparableCaseScreen(dir, bundle, 'before-');
    assert(initial); assert.equal(comparableCaseScreen(dir, bundle), initial, 'system-bar clock is excluded from comparable state');
    fs.writeFileSync(after, tree('10:01', true));
    assert.notEqual(comparableCaseScreen(dir, bundle), initial, 'an application control state is a new observation');
    const changed = compareCaseScreens(dir, bundle);
    assert.match(changed.changes.join('\n'), /"second".*checked "false" → "true"/);
    assert(!changed.changes.join('\n').includes('clock'));
    fs.writeFileSync(after, tree('10:01', false, true));
    assert.deepEqual(compareCaseScreens(dir, bundle).changes, ['控件树结构变化较大，无法可靠逐项对比']);
    fs.writeFileSync(before, tree('10:00', false, false, true, 'list'));
    fs.writeFileSync(after, tree('10:01', true, false, true, 'details'));
    assert.deepEqual(compareCaseScreens(dir, bundle).changes, ['控件树报告的页面路径不同，未逐项对比控件']);
    fs.writeFileSync(before, tree('10:00', false, false, true));
    fs.writeFileSync(after, tree('10:01', false, false, true));
    assert.deepEqual(compareCaseScreens(dir, bundle).changes, ['已比较的控件树属性无变化']);
    assert.deepEqual(compareCaseScreens(dir, 'com.example.missing').changes, ['缺可比较的控件树原件']);
    fs.writeFileSync(after, JSON.stringify({ schema_version: 'hylyre-hypium-ui-dump-v1', tree: { attributes: { type: 'root', bundleName: bundle, id: 'app' }, children: [node('XComponent', 'canvas')] } }));
    assert.equal(comparableCaseScreen(dir, bundle), undefined, 'an opaque drawing surface does not prove a static business state');
    fs.writeFileSync(after, '{invalid');
    assert.deepEqual(compareCaseScreens(dir, bundle).changes, ['缺可比较的控件树原件']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
} });
export function getCases() { return cases; }
export async function runAll() {
  return runUnitCasesAsync(cases);
}
