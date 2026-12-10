import { runUnitCasesAsync } from '../../../../../harness/tests/utils/unit-cases';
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
import { prepareAutomaticRequest } from '../../../../../harness/scripts/utils/automatic-request';
import { prepareExplicitRequest, readRequestScriptConclusion } from '../../../../../harness/scripts/utils/capability-resolution-entry-input';
import { DEVICE_TEST_BUILD_RESULT, snapshotDeviceTestBuildInputs } from '../../device-test-build-reuse';
import * as screenshot from '../../visual-diff-hylyre-screenshot';
import * as visualIdentity from '../../../../../harness/scripts/utils/visual-provider-identity';
import * as visualInvoke from '../../../../../harness/scripts/utils/visual-provider-invoke';
import { VISUAL_PROVIDER_REVIEW_SCHEMA_VERSION } from '../../visual-provider-review';

const repo = path.resolve(__dirname, '../../../../..');
const golden = path.join(repo, 'profiles/hmos-app/vendor/hylyre/src/hylyre/contracts/golden/step/valid');
function step(file: string, index = 0) { return { ...JSON.parse(fs.readFileSync(path.join(golden, file + '.json'), 'utf8')), index }; }
/** The device commands a request case may use after its steps: the control tree or a screenshot, never a Hylyre model command. */
function deviceFacts(argv: string[]) {
  assert(argv[0] === 'dump-ui' || argv[0] === 'screenshot', 'no other Hylyre command, and never ai: ' + argv.join(' '));
  const out = argv[argv.indexOf('--out') + 1];
  fs.writeFileSync(out, argv[0] === 'screenshot' ? 'png' : JSON.stringify({ schema_version: 'hylyre-hypium-ui-dump-v1', tree: { attributes: { bounds: '[0,0][1080,2400]', type: 'screen' }, children: [
    { attributes: { bounds: '[0,0][1080,80]', type: 'Text', text: '12:00' }, children: [] },
    { attributes: { bounds: '[0,80][1080,2400]', type: 'root' }, children: [{ attributes: { bounds: '[0,100][1080,200]', type: 'Text', text: 'Title' }, children: [] }] }] } }));
  return { status: 0, stdout: '' };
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
        return { executed: true, exitCode: failed ? 1 : 0, durationMs: 1, logExcerpt: 'actual native results', logPath, testResult: { total: 1, passed: failed ? 0 : 1, failed: failed ? 1 : 0, skipped: 0, failures: [] }, errors: [] };
      }, restores);
      const run = () => checkRequestTests(f.ctx);
      assert((await run()).some(check => check.id === 'request_test_execution' && check.status === 'PASS'));
      await run(); assert.equal(executions, 1); assert.equal(builds, 2, 'current package must be rebuilt before reuse');
      assert.match(fs.readFileSync(path.join(listExecutionKeyRuns(f.ctx.reportDir, 'ut')[0].runDir, 'hvigor-build.entry.log'), 'utf8'), /current-build=2/, 'reused native test evidence cannot overwrite the current build log');
      assert((await run()).some(check => check.details.includes('reused_by_execution_key'))); assert.equal(executions, 1);
      const previous = listExecutionKeyRuns(f.ctx.reportDir, 'ut')[0];
      fs.unlinkSync(path.join(previous.runDir, 'frozen.hdc-test.entry.log'));
      await run(); assert.equal(executions, 2, 'missing native log reruns');
      fs.writeFileSync(hap, 'changed test package'); await run(); assert.equal(executions, 3);
      f.ctx.forceDevice = true; failed = true;
      const checks = await run(); assert(checks.some(check => check.id === 'request_test_execution' && check.status === 'FAIL'));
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
  name: '1804 device request reuses complete native steps plus device facts and reruns changed inputs, gaps or new failures; no Hylyre model is called',
  async run() {
    const f = fixture('testing'); const restores: Array<() => void> = [];
    const old = process.env.HARNESS_HDC_TARGET; process.env.HARNESS_HDC_TARGET = 'serial';
    // plan 0dad87e7: the expectation is the caller's to judge; no HYLYRE_VLM_* is needed or read.
    const vlm = Object.keys(process.env).filter(key => key.startsWith('HYLYRE_VLM_')).map(key => [key, process.env[key]] as const);
    for (const [key] of vlm) delete process.env[key];
    try {
      let executions = 0, dumps = 0, unreadable = false, packageByte = 'a', failed = false, blocked = false, nativeInternal = false, factsUnavailable = false, actionsOnly = false;
      const plan = (expected = 'The title is visible') => ['## 测试用例清单', '', '| 用例编号 | 用例名称 | 前置条件 | 测试步骤 | 预期结果 | 优先级 | 关联 AC |', '|---|---|---|---|---|---|---|', '| TC-001 | title | already open | {"back":{}} ; {"wait_for":{"by_text":"Title","match":"exact"}} | ' + expected + ' | P0 | AC-1 |'].join('\n');
      f.ctx.resolvedInputs.values = { test_plan: { state: 'resolved', value: plan() }, cases: { state: 'resolved', value: [{ id: 'TC-001' }] } } as unknown as RequestCheckContext['resolvedInputs']['values'];
      fs.writeFileSync(f.ctx.request.inputs.test_plan, plan());
      patch(readiness, 'applyPhaseEntryDeviceGate', async () => ({ ok: !blocked, reason: blocked ? 'device locked' : undefined, notes: [] }), restores);
      patch(hdc, 'resolveExecutionDeviceIdentity', () => ({ device: 'serial', display_env: '1080x1920' }), restores);
      patch(hdc, 'resolveHdcExecutableSync', () => 'hdc', restores);
      patch(hdc, 'runHdcRaw', (_exe: string, argv: string[]) => argv[3] === 'bm' ? { status: 0, stdout: JSON.stringify({ name: 'com.example.request', hapModuleInfos: [{ name: 'entry', hapPath: '/data/app/el1/bundle/public/com.example.request/entry.hap' }] }) } : { status: unreadable ? 1 : 0, stdout: packageByte.repeat(64) + '  /data/app/el1/bundle/public/com.example.request/entry.hap' }, restores);
      patch(native, 'ensureHylyreReady', () => ({ ok: true, pythonPath: 'python', hylyreVersion: '0.5.0', manifestVersion: '0.5.0' }), restores);
      patch(native, 'runHylyreDeviceTest', (opts: { reportDir: string; stepsFilePath: string }) => {
        executions++; assert.equal(JSON.parse(fs.readFileSync(opts.stepsFilePath, 'utf8')).length, 2);
        const result = actionsOnly ? { ...step('passed-action-no-selector-wait', 1), kind: 'wait_for' }
          : step(nativeInternal ? 'failed-internal-unexpected-exception' : failed ? 'failed-assertion-mismatch-presence' : 'passed-assertion-presence', 1);
        const setup = { ...step('passed-action-no-selector-wait'), kind: 'back' };
        const logPath = path.join(opts.reportDir, 'device-test-run.log');
        fs.writeFileSync(logPath, 'extend value: {}\n' + JSON.stringify({ result_protocol: native.NATIVE_RESULT_PROTOCOL, total: 2, executed: 2, results: [{ index: 0, step_result: setup }, { index: 1, step_result: result }] }, null, 2));
        fs.writeFileSync(path.join(opts.reportDir, 'device-test-run.meta.json'), JSON.stringify({ exit_code: failed ? 1 : 0 }));
        fs.writeFileSync(path.join(opts.reportDir, 'native-trace.json'), JSON.stringify({ steps: [result] }));
        fs.writeFileSync(path.join(opts.reportDir, 'native-report.md'), 'native execution report');
        return { executed: true, exitCode: failed ? 1 : 0, logPath };
      }, restores);
      patch(spawn, 'resolveHylyreRuntimeWorkDir', () => ({ hypiumWorkDir: f.root }), restores);
      // Only model-free device commands: the control tree and a screenshot at the end of each case.
      patch(spawn, 'spawnHylyre', (opts: { hylyreArgv: string[] }) => {
        if (opts.hylyreArgv[0] === 'dump-ui' && (dumps++, factsUnavailable)) return { status: 1, stdout: '', stderr: 'device disconnected' };
        return deviceFacts(opts.hylyreArgv);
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
      factsUnavailable = false; actionsOnly = true;
      // A case with no native assertion only runs its steps; the expectation is left to the caller with the facts.
      const plain = await run();
      const plainRow = plain.find(check => check.id === 'request_device_native');
      assert.equal(plainRow?.status, 'PASS', JSON.stringify(plain));
      assert(plainRow?.details.includes('预期未由工具核对，由发起方读本用例真机事实判定'), plainRow?.details);
      const plainCase = JSON.parse(fs.readFileSync(path.join(f.root, (plainRow?.structured as { request_device_case_source: { original: string } }).request_device_case_source.original), 'utf8'));
      assert.deepEqual([plainCase.expected_check_mode, plainCase.verification], ['disabled_by_flag', 'inconclusive'], 'the tool never records the expectation as checked');
      const texts = plainRow?.affected_files?.find(file => file.endsWith('ui-texts.txt'));
      assert.equal(texts && fs.readFileSync(path.join(f.root, texts), 'utf8'), 'Text\t[0,0][1080,80]\t12:00\nText\t[0,100][1080,200]\tTitle\n');
      actionsOnly = false;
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
        tc_id: 'TC-001', acceptance_ids: ['AC-1', 'AC-2', 'BD-1', 'NFR-LOOKUP'], expected: 'The title is visible',
      });
      const link = (row?.structured as { request_device_case_source: { test_plan: string; original: string } }).request_device_case_source;
      assert.equal(link.test_plan, 'plan.md');
      assert(row?.affected_files?.includes(link.original));
      const nativeCase = JSON.parse(fs.readFileSync(path.join(f.root, link.original), 'utf8'));
      assert.deepEqual([nativeCase.id, nativeCase.status, nativeCase.execution, nativeCase.verification, nativeCase.evidence],
        ['TC-001', '通过', 'completed', 'passed', 'complete']);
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
        tc_id: 'TC-001', acceptance_ids: ['AC-1'], expected: 'The title is visible', unlinked_acceptance_ids: ['AC-3'],
      });
      assert(unlinked?.details.includes('未关联到该承诺：AC-3'), unlinked?.details);
      assert.equal(executions, beforeGroup + 2, 'the plan is not refused; its changed acceptance link runs once');
      f.ctx.forceDevice = false;
      f.ctx.resolvedInputs.values.test_plan = { state: 'resolved', value: plan()
        + '\n| TC-002 | matching rows | already open | {"back":{}} ; {"wait_for":{"by_text":"Bank","match":"exact"}} | Matching banks are visible | P0 | AC-2 |' } as RequestCheckContext['resolvedInputs']['values'][string];
      const beforeTwo = executions;
      const two = await run();
      assert.equal(two.filter(check => check.id === 'request_device_native' && check.status === 'PASS').length, 2);
      assert.equal(executions, beforeTwo + 2);
      const saved = listExecutionKeyRuns(f.ctx.reportDir)[0];
      fs.unlinkSync(path.join(saved.runDir, 'frozen.case-2.ui-texts.txt'));
      const restored = (await run()).filter(check => check.id === 'request_device_native');
      assert.equal(executions, beforeTwo + 3, 'only the TC with missing evidence runs again');
      assert.match(restored[0].details, /TC-001 \(reused_by_execution_key\)/);
      assert.match(restored[1].details, /^TC-002:/);
      assert(restored.every(check => check.status === 'PASS'));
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
      let originalLog = 'extend value: {}\n{"results":[]}\n';
      patch(native, 'runHylyreDeviceTest', (opts: { reportDir: string }) => {
        const logPath = path.join(opts.reportDir, 'device-test-run.log');
        fs.writeFileSync(logPath, originalLog);
        return { ...execution, logPath };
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
      originalLog = JSON.stringify({ result_protocol: native.NATIVE_RESULT_PROTOCOL, command_status: 'rejected', phase: 'pre_run_validation',
        rejection: { domain: 'contract', code: 'contract.invalid_step', summary: 'invalid step' } });
      const rejection = (await run()).find(check => check.id === 'request_device_native');
      assert(rejection);
      assert.equal(rejection.status, 'FAIL');
      assert.equal(rejection.failure_kind, undefined);
      assert.match(rejection.details, /contract\.invalid_step/);
      assert.equal(dumps, previousDumps, 'no device facts are taken for a case that never ran');
    } finally { restores.reverse().forEach(restore => restore()); if (old === undefined) delete process.env.HARNESS_HDC_TARGET; else process.env.HARNESS_HDC_TARGET = old; for (const [key, value] of vlm) process.env[key] = value; fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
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
}, {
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
for (const scenario of ['no readback', 'conflicting readback', 'replacement during cases', 'wrong installed bytes', 'changed before install',
  'gate selects the only online device', 'gate supplies no target', 'managed compile HAP', 'managed corrupt compile digest', 'managed required visual unavailable',
  'managed pixel comparison', 'managed pixel screenshot unavailable', 'managed pixel package switches during capture', 'managed pixel original changed'] as const) {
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
      const pixel = scenario.startsWith('managed pixel');
      const compileDir = path.join(f.root, managed ? 'managed-tool-compile' : 'compile'); fs.mkdirSync(compileDir);
      const compileReport = path.join(compileDir, 'compile-report.json');
      ctx.request.origin_request = path.join(f.root, 'request.json');
      ctx.request.bindings = [{ path: sourceFile, exists: true, sha256: null }];
      ctx.request.blueprint = { acceptance_ids: ['AC-2'] } as typeof ctx.request.blueprint;
      if (managed) ctx.request.managed_tool = { compileReport };
      if (pixel || scenario === 'managed required visual unavailable') ctx.request.requested_result += '。页面需像素级还原参考图。';
      fs.writeFileSync(compileReport, JSON.stringify({
        request_file: 'request.json', execution: { executed: true, exitCode: 0 }, checks: [],
        execution_inputs: readRequestBuildInputs(f.root, repo, 'testing', [sourceFile]),
        execution_artifact: { path: hap, module: 'entry', sha256: scenario === 'managed corrupt compile digest' ? 'f'.repeat(64) : digest },
      }));
      const plan = ['## 测试用例清单', '', '| 用例编号 | 用例名称 | 前置条件 | 测试步骤 | 预期结果 | 优先级 | 关联 AC |',
        '|---|---|---|---|---|---|---|', ...['TC-001', 'TC-002'].map(id =>
          '| ' + id + ' | banks | open | {"back":{}} ; {"wait_for":{"by_text":"Bank","match":"exact"}} | Matching banks visible | P0 | AC-2 |')].join('\n');
      fs.writeFileSync(ctx.request.inputs.test_plan, plan);
      ctx.resolvedInputs.values = { test_plan: { state: 'resolved', value: plan }, cases: { state: 'resolved',
        value: { criteria: [{ id: 'AC-2', ut_layer: 'both' }], boundaries: [], performance: [] } } } as unknown as typeof ctx.resolvedInputs.values;
      let installs = 0, tests = 0, conflict = scenario === 'conflicting readback', switched = false;
      let gateCalls = 0, readableOnSingleDevice = false;
      let captures = 0, comparisons = 0;
      const reference = 'reference.png', refFile = path.join(f.root, reference);
      if (pixel) {
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7d8AAAAASUVORK5CYII=', 'base64');
        fs.writeFileSync(refFile, png);
        ctx.request.managed_tool!.visualChecks = [{ caseId: 'TC-002', reference,
          sha256: scenario === 'managed pixel original changed' ? 'f'.repeat(64) : createHash('sha256').update(png).digest('hex') }];
        patch(visualIdentity, 'resolveActiveVisualProvider', () => ({ pin: { adapter: 'deepseek-harness', model: 'verified-route/visual' } }), restores);
        patch(screenshot, 'buildHylyreVisualDiffScreenshotFn', (setup: { deviceSn: string; logPath: string }) =>
          (selected: { screenId: string; destAbs: string; deviceSn: string }) => {
            // Every case keeps its own end-of-case screenshot as a device fact; only the visual review is counted here.
            if (path.basename(selected.destAbs) === 'screenshot.png') return deviceFacts(['screenshot', '--out', selected.destAbs]) && { ok: true };
            assert.equal(tests, 2, 'must capture from the actual matching case');
            assert.equal(setup.deviceSn, target); assert.equal(selected.deviceSn, target); assert.equal(selected.screenId, 'TC-002');
            captures++;
            fs.writeFileSync(setup.logPath, 'actual target capture: ' + target);
            if (scenario === 'managed pixel screenshot unavailable') return { ok: false, error: 'fixture screenshot missing' };
            fs.writeFileSync(selected.destAbs, png);
            if (scenario === 'managed pixel package switches during capture') switched = true;
            return { ok: true, screenshotAbs: selected.destAbs };
          }, restores);
        patch(visualInvoke, 'invokeVisualProvider', async (options: { purpose: string; imagePaths: string[]; invokeId: string; provider: unknown }) => {
          assert.equal(options.purpose, 'review');
          assert.equal(options.imagePaths[0], refFile);
          assert.equal(path.basename(options.imagePaths[1]), 'visual-screenshot.png');
          comparisons++;
          const hashes = options.imagePaths.map(file => visualInvoke.hashImageFile(file));
          return { outcome: 'success', provider: options.provider, purpose: options.purpose, invoke_id: options.invokeId,
            duration_ms: 1, image_hashes: hashes, input_provenance: 'verified', workspace_dirtied: false,
            body: JSON.stringify({ schema_version: VISUAL_PROVIDER_REVIEW_SCHEMA_VERSION, image_hashes: hashes, screens: [{
              screen_id: 'TC-002', reference_image_hash: hashes[0], evaluated_screenshot_hash: hashes[1], must_fix: [], defects: [],
              region_attest: [{ region: 'bank list heading', method: 'vl_screening', verdict: 'no_diff' }] }] }) };
        }, restores);
      }
      if (scenario === 'gate selects the only online device' || scenario === 'gate supplies no target') {
        patch(readiness, 'selectDeviceExecutionTarget', () =>
          scenario === 'gate selects the only online device' ? { target: { serial: target } } : null, restores);
      }
      patch(readiness, 'applyPhaseEntryDeviceGate', async () => {
        gateCalls++;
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
        assert.equal(device, target);
        if (scenario === 'no readback' || scenario === 'wrong installed bytes'
          || scenario === 'gate selects the only online device' && !readableOnSingleDevice) return null;
        return [{ name: 'entry', path: '/data/app/entry.hap', sha256: conflict || switched ? 'b'.repeat(64) : digest }];
      }, restores);
      patch(native, 'ensureHylyreReady', () => ({ ok: true, pythonPath: 'python', hylyreVersion: '1', manifestVersion: '1' }), restores);
      patch(native, 'runHylyreDeviceTest', (opts: { reportDir: string; deviceSn: string }) => {
        assert.equal(opts.deviceSn, target);
        tests++;
        if (scenario === 'replacement during cases') switched = tests === 1;
        const logPath = path.join(opts.reportDir, 'device-test-run.log');
        fs.writeFileSync(logPath, JSON.stringify({ result_protocol: native.NATIVE_RESULT_PROTOCOL, total: 2, executed: 2,
          results: [{ index: 0, step_result: { ...step('passed-action-no-selector-wait'), kind: 'back' } },
            { index: 1, step_result: step('passed-assertion-presence', 1) }] }));
        fs.writeFileSync(path.join(opts.reportDir, 'device-test-run.meta.json'), '{"exit_code":0}');
        fs.writeFileSync(path.join(opts.reportDir, 'native-trace.json'), '{}'); fs.writeFileSync(path.join(opts.reportDir, 'native-report.md'), 'observed');
        return { executed: true, exitCode: 0, logPath };
      }, restores);
      patch(spawn, 'resolveHylyreRuntimeWorkDir', () => ({ hypiumWorkDir: f.root }), restores);
      patch(spawn, 'spawnHylyre', (opts: { hylyreArgv: string[] }) => {
        assert.deepEqual(opts.hylyreArgv.slice(-2), ['--device-sn', target]);
        return deviceFacts(opts.hylyreArgv);
      }, restores);
      const checks = await checkRequestTests(ctx);
      if (pixel) {
        assert.equal(tests, 2); assert.equal(installs, 1);
        const last = listExecutionKeyRuns(ctx.reportDir)[0];
        const observation = path.join(last.runDir, 'case-2', 'visual-observation.json');
        const report = generateRequestScriptReport(ctx, checks);
        if (scenario === 'managed pixel comparison') {
          assert.equal(captures, 1); assert.equal(comparisons, 1);
          assert.equal(report.verdict, 'PASS', JSON.stringify(checks));
          assert.deepEqual(ctx.executionArtifacts, [{ path: hap, module: 'entry', sha256: digest }]);
          const proof = JSON.parse(fs.readFileSync(observation, 'utf8'));
          assert.equal(proof.reference, reference); assert.equal(proof.ref_sha256, ctx.request.managed_tool!.visualChecks![0].sha256);
          assert.equal(proof.device_serial, target); assert.equal(proof.hap_sha256, digest);
          assert.equal(proof.screenshot_hash, visualInvoke.hashImageFile(path.join(f.root, proof.screenshot)));
          assert.equal(proof.observed.region_attest[0].verdict, 'no_diff');
          assert(checks.some(check => check.affected_files?.some(file => file.endsWith('/visual-observation.json'))));
        } else {
          assert.equal(captures, scenario === 'managed pixel original changed' ? 0 : 1);
          assert.equal(comparisons, 0); assert.equal(report.verdict, 'INCOMPLETE', JSON.stringify(checks));
          assert(!fs.existsSync(observation), 'a missing source, unavailable capture, or wrong package must not supply a visual pass');
        }
        return;
      }
      if (scenario === 'managed required visual unavailable') {
        assert.equal(installs, 0);
        assert.equal(tests, 0);
        assert(checks.some(c => c.failure_kind === 'capability_missing' && c.details.includes('visual provider')), JSON.stringify(checks));
        assert.equal(generateRequestScriptReport(ctx, checks).verdict, 'INCOMPLETE');
        return;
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
      if (scenario === 'no readback' || scenario === 'gate selects the only online device' || scenario === 'managed compile HAP') {
        assert.equal(generateRequestScriptReport(ctx, checks).verdict, 'PASS');
        assert.deepEqual(ctx.executionArtifacts, [{ path: hap, module: 'entry', sha256: digest }]);
        assert.equal(latest.record.inputs.hap_sha256_full, digest); assert.equal(latest.record.inputs.device, target);
        const receipt = fs.readFileSync(path.join(latest.runDir, 'frozen.hdc-app-install.log'), 'utf8');
        assert(receipt.includes(target) && receipt.includes(digest));
        if (scenario === 'managed compile HAP') return;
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
          assert.equal(generateRequestScriptReport(ctx, retry).verdict, 'PASS');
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
export function getCases() { return cases; }
export async function runAll() {
  return runUnitCasesAsync(cases);
}
