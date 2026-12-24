import { beginUnitCase } from '../utils/unit-cases';
import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync, execFileSync } from 'child_process';
import { runCompile } from '../../scripts/compile';
import { clearFrameworkConfigCache, enumerateFeatures, statefilePath } from '../../config';
import { runAdhocCorrection, runCorrectionInit } from '../../scripts/utils/correction-commands';
import { buildCorrectionState, writeCorrectionState } from '../../scripts/utils/correction-state';
import { provisionFrameworkUnder } from '../utils/real-chain-host';
import { testCliArgs } from '../utils/test-cli-args';
import { runWorkUnitTool } from '../../scripts/utils/work-unit-tools';
import { runWorkUnitFixture } from '../utils/work-unit-tool-fixture';
import { prepareGoalModeRun } from '../../scripts/goal-mode-entry';
import { readExtensionQuery } from '../../scripts/utils/extension-read';
import { prepareAutomaticRequest, prepareDesignRequest } from '../../scripts/utils/automatic-request';
import { resolveRequestInputs } from '../../scripts/utils/capability-resolution';
import { prepareExplicitRequest } from '../../scripts/utils/capability-resolution-entry-input';
import { generateRequestScriptReport } from '../../scripts/utils/report-generator';
import type { CheckResult, RequestCheckContext } from '../../scripts/utils/types';
import { requestTargetFingerprint } from '../../scripts/utils/request-intake';
import type { GoalRunEvent } from '../../scripts/utils/goal-runner-phase';
import { buildInitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { __testing_setInvokeAgent, GoalPhaseRuntime } from '../../scripts/goal-phase-runtime';
import type { InitialDesignObservation } from '../../scripts/utils/initial-design-delivery';
import type { RequestIntake } from '../../scripts/utils/request-intake';

const FRAMEWORK_ROOT = path.resolve(__dirname, '../../..');
const HARNESS_ROOT = path.join(FRAMEWORK_ROOT, 'harness');

function fixture(mode = 'pass'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-compile-'));
  const ide = path.join(root, 'ide');
  const node = path.join(ide, 'tools/node', path.basename(process.execPath));
  const driver = path.join(ide, 'tools/hvigor/bin/hvigorw.js');
  for (const dir of [path.dirname(node), path.dirname(driver), path.join(ide, 'sdk'), path.join(root, 'entry')]) fs.mkdirSync(dir, { recursive: true });
  try { fs.linkSync(process.execPath, node); } catch { fs.copyFileSync(process.execPath, node); }
  fs.writeFileSync(driver, `const fs=require('fs'),path=require('path');
const root=process.cwd(),file=path.join(root,'calls.txt');
const count=fs.existsSync(file)?Number(fs.readFileSync(file,'utf8'))+1:1;fs.writeFileSync(file,String(count));
const mode=fs.readFileSync(path.join(root,'mode.txt'),'utf8');
if(mode==='diagnostics'){console.log(fs.readFileSync(path.join(root,'native-errors.txt'),'utf8'));process.exit(1);}
if(mode==='fail'){console.log('ERROR: fixture compile failure');process.exit(1);}
if(mode==='retry'&&count===1){console.log('> hvigor ERROR: 00303149 Configuration Error\\nError Message: path is invalid\\nAt file: '+path.join(root,'entry'));process.exit(1);}
if(mode!=='incomplete') console.log('BUILD SUCCESSFUL in 1 s');
`);
  fs.writeFileSync(path.join(root, 'mode.txt'), mode);
  fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({
    schema_version: '1.0', project_name: 'compile-fixture', project_profile: { name: 'hmos-app' },
    toolchain: { preferredProduct: 'default' }, paths: { features_dir: 'doc/features' },
    architecture: { outer_layers: [{ id: 'entry', can_depend_on: [], intra_layer_deps: 'forbid' }], module_inner_layers: ['shared'], inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets' },
  }));
  fs.writeFileSync(path.join(root, 'framework.local.json'), JSON.stringify({ schema_version: '1.0', toolchain: { devEcoStudio: { installPath: ide, hvigorBin: driver } } }));
  fs.writeFileSync(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'default' }] }, modules: [{ name: 'entry', srcPath: './entry' }] }));
  clearFrameworkConfigCache();
  return root;
}

function compile(root: string, reportDir?: string) {
  return runCompile({ projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, reportDir });
}

/** One person's own conversation in this project, in the client's stored form. */
async function conversation(root: string, run: (talk: { ref(id: string): string; say(id: string, text: string): void; edit(id: string, file: string, content: string): void }) => void | Promise<void>) {
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
  const session = '7b0e6f0a-3c3f-4b52-9b1c-0d5f5d0f3a11';
  const log = path.join(root, '.claude-fixture/projects/test', `${session}.jsonl`);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const row = (type: string, uuid: string, content: unknown, extra = {}) => fs.appendFileSync(log, JSON.stringify({ sessionId: session, cwd: root,
    timestamp: new Date().toISOString(), type, uuid, message: { role: type, content }, ...extra }) + '\n');
  try {
    await run({ ref: id => `${log}#${id}`, say: (id, text) => row('user', id, text), edit(id, file, content) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      // The client lets nobody overwrite a file they have not read.
      if (fs.existsSync(path.join(root, file))) {
        const seen = fs.readFileSync(path.join(root, file), 'utf8'), numLines = seen.split('\n').length;
        row('assistant', `${id}-look`, [{ type: 'tool_use', id: `${id}-read`, name: 'Read', input: { file_path: path.join(root, file) } }]);
        row('user', `${id}-seen`, [{ type: 'tool_result', tool_use_id: `${id}-read`, content: seen }],
          { toolUseResult: { type: 'text', file: { filePath: path.join(root, file), content: seen, startLine: 1, numLines, totalLines: numLines } } });
      }
      row('assistant', `${id}-call`, [{ type: 'tool_use', id, name: 'Write', input: { file_path: path.join(root, file), content } }]);
      fs.writeFileSync(path.join(root, file), content);
      row('user', `${id}-result`, [{ type: 'tool_result', tool_use_id: id, content: 'File updated.' }]);
    } });
  } finally { if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved; }
}

/** A project whose committed sources one person edits directly. */
function committed(root: string, files: Record<string, string>): void {
  for (const [file, content] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), content); }
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@local', '-c', 'core.autocrlf=false', ...args], { cwd: root, stdio: 'pipe', windowsHide: true, env: { ...process.env, GIT_COMMITTER_DATE: '2026-12-01T00:00:00Z' } });
  git('init', '-q'); git('add', '--', ...Object.keys(files)); git('commit', '-qm', 'base');
}

type Reply = { status: string; reason?: string; issues?: Array<{ code: string; path?: string }>; data?: any };
const activities = (root: string, query: object) => readExtensionQuery(root, FRAMEWORK_ROOT, { kind: 'activities', ...query }) as Reply;
const reportOf = (root: string, result: { reportDir: string }) => path.relative(root, path.join(result.reportDir, 'compile-report.json')).replace(/\\/g, '/');

const cases: Array<{ name: string; run(root: string): void | Promise<void> }> = [
  {
    name: 'an independent small change is proven by its formal report plus its own actual edits, and never by targets, a passing build or files a run holds',
    run: root => conversation((root = fs.realpathSync(root)), ({ ref, say, edit }) => {
      const page = 'entry/src/main/ets/Page.ets', other = 'entry/src/main/ets/Other.ets';
      committed(root, { [page]: 'export const title = "旧";\n', [other]: 'export const other = 1;\n' });
      const build = (id?: string, targets?: string[]) => reportOf(root, runCompile({ projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, ...(id ? { sessionRef: ref(id) } : {}), targets }));
      const ask = (report_file: string) => activities(root, { report_file });

      say('ask-1', `把 ${page} 的标题改成“新”。`);
      const targetOnly = ask(build('ask-1', [page]));
      assert.equal(targetOnly.status, 'missing', JSON.stringify(targetOnly));
      assert.match(targetOnly.reason!, /授权目标.*不能代替实际改动/);

      edit('undone', other, 'export const other = 2;\n');
      edit('undo', other, 'export const other = 1;\n');
      edit('edit-1', page, 'export const title = "新";\n');
      const first = build('ask-1');
      const reply = ask(first);
      assert.equal(reply.status, 'ok', JSON.stringify(reply));
      const { data } = reply;
      assert.deepEqual([data.status, data.feature, data.run_id, data.request_file, data.owner_run, data.complete], ['INDEPENDENT', null, null, null, null, null]);
      const written = JSON.parse(fs.readFileSync(path.join(root, first), 'utf8'));
      assert.deepEqual([data.report.path, data.report.producer, data.report.completed_at], [first, 'compile', written.timestamp]);
      assert.deepEqual(data.report.changed_files.map((item: { path: string }) => item.path), [page], 'an undone edit is not a change');
      const [work, ...rest] = data.activities;
      assert.deepEqual([rest.length, work.role, work.invoke_id, work.started_at, work.ended_at, !!work.timing_gap], [0, 'work', null, null, null, true]);
      assert.equal(work.subject_ref, requestTargetFingerprint(root, [page]));
      assert.deepEqual(ask(first), reply);

      // A request check proves the same change under the same identity.
      const auto = prepareAutomaticRequest(root, FRAMEWORK_ROOT, { phase: 'review', 'session-ref': ref('ask-1') });
      const request = prepareExplicitRequest({ projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, phase: 'review', requestFile: auto.requestFile, reportDir: auto.reportDir });
      const review = (status: 'PASS' | 'FAIL') => {
        generateRequestScriptReport({ subject: 'request', phase: 'review', projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, reportDir: request.reportDir, request,
          resolvedInputs: resolveRequestInputs(root, FRAMEWORK_ROOT, request) } as RequestCheckContext, [{ id: 'reviewed', category: 'structure', description: '', severity: 'BLOCKER', status, details: '' } as CheckResult]);
        return ask(`${auto.reportDir}/summary.json`);
      };
      const checked = review('PASS');
      assert.deepEqual([checked.data?.report.producer, checked.data?.activities, checked.data?.report.changed_files], ['check', data.activities, data.report.changed_files], JSON.stringify(checked));
      assert.equal(review('FAIL').status, 'invalid');

      const bytes = fs.readFileSync(path.join(root, page));
      fs.writeFileSync(path.join(root, page), 'export const title = "又改";\n');
      assert.equal(ask(first).status, 'stale');
      fs.writeFileSync(path.join(root, page), bytes);
      fs.writeFileSync(path.join(root, 'mode.txt'), 'fail');
      assert.equal(ask(build('ask-1')).status, 'invalid', 'a failed build finishes nothing');
      fs.writeFileSync(path.join(root, 'mode.txt'), 'pass');
      const sourceless = ask(build(undefined, [page]));
      assert.deepEqual([sourceless.status, sourceless.issues?.[0].code], ['unavailable', 'ownership_unverified'], JSON.stringify(sourceless));

      // From here a managed run holds the same file.
      const run = runWorkUnitFixture(root, 'managed', 'run-1');
      const wrote = { type: 'phase_write_observed', phase: 'work-unit-author', invoke_id: 'author-1', observations: [], owned: [{ path: page, how: 'modified', owner: 'work-unit-author' }] };
      run.emit({ ...wrote, ts: new Date().toISOString() });
      assert.deepEqual(ask(first), reply, 'work finished before the run began stays independent');
      const held = ask(build('ask-1'));
      assert.equal(held.data?.owner_run?.run_id, 'run-1', JSON.stringify(held));
      assert.deepEqual(held, activities(root, { feature: 'managed', run_id: 'run-1' }));
      assert.deepEqual([held.data.report, held.data.activities.filter((item: { run_id: string | null }) => !item.run_id)], [null, []]);
      const twin = runWorkUnitFixture(root, 'twin', 'run-2');
      twin.emit({ ...wrote, ts: new Date().toISOString() });
      const contested = ask(build('ask-1'));
      assert.deepEqual([contested.status, contested.issues?.map(item => item.code)], ['unavailable', ['ownership_unverified', 'ownership_unverified']], JSON.stringify(contested));
    }),
  },
  {
    name: 'a direct request reports its own finished change, and keeps the same identity after the request becomes a managed run',
    run: root => conversation((root = fs.realpathSync(root)), async ({ ref, say, edit }) => {
      const page = 'entry/src/main/ets/Page.ets';
      committed(root, { [page]: 'export const title = "旧";\n' });
      const requirement = `把 ${page} 的标题改成“新”，按特别简单处理。`;
      say('ask-1', requirement);
      const entry = { projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, feature: 'direct-title', sessionRef: ref('ask-1') };
      const prepared = prepareDesignRequest({ ...entry, blueprintId: entry.feature });
      const request_file = path.relative(root, prepared.requestFile).replace(/\\/g, '/');
      assert.deepEqual(activities(root, { request_file }).data?.activities, [], 'an accepted request alone is no finished work');
      edit('edit-1', page, 'export const title = "新";\n');
      const report_file = reportOf(root, runCompile({ projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, requestFile: request_file }));
      const reply = activities(root, { request_file });
      assert.equal(reply.status, 'ok', JSON.stringify(reply));
      const work = reply.data.activities;
      assert.deepEqual(work.map((item: any) => [item.role, item.feature, item.run_id, item.subject_ref, item.started_at]),
        [['work', reply.data.feature, null, requestTargetFingerprint(root, [page]), null]], JSON.stringify(reply));
      assert.equal(reply.data.report.path, report_file);
      assert.deepEqual(activities(root, { report_file }), reply, 'the report and its request name the same work');

      say('ask-2', `继续 ${page} 的标题修改，改按小型处理。`);
      const { manifest } = prepareGoalModeRun({ ...entry, adapter: 'claude', runId: 'taken-over', requirement, externalRequest: prepareDesignRequest({ ...entry, blueprintId: entry.feature }),
        requestedResults: ['标题显示“新”'] });
      const managed = activities(root, { request_file });
      assert.deepEqual([managed.data?.owner_run, managed.data?.activities, managed.data?.report], [{ feature: manifest.feature, run_id: 'taken-over' }, work, reply.data.report], JSON.stringify(managed));
      assert.deepEqual(activities(root, { report_file }), managed);
      const report = path.join(root, report_file);
      fs.writeFileSync(report, JSON.stringify({ ...JSON.parse(fs.readFileSync(report, 'utf8')), timestamp: new Date().toISOString() }));
      assert.deepEqual(activities(root, { report_file }).data?.activities, [], 'after the run takes over, a direct report earns nothing beside it');
    }),
  },
  {
    name: 'work-unit compile through the public CLI recovers missing execution only on a new authorized attempt',
    async run(root) {
      root = fs.realpathSync(root);
      const source = 'entry/src/main/ets/Return.ets';
      fs.mkdirSync(path.dirname(path.join(root, source)), { recursive: true });
      fs.writeFileSync(path.join(root, source), 'export const route = "Add Card";\n');
      const mode = path.join(root, 'mode.txt');
      const local = path.join(root, 'framework.local.json');
      const setup = fs.readFileSync(local);
      const events: GoalRunEvent[] = [];
      const manifest = buildInitialDesignGoalManifest({ feature: 'demo', run_id: 'compile-fixture', adapter: 'codex',
        requirement: 'Compile the selected project.', initial_design: { completion_target: 'feature',
          requested_results: ['Compile the selected project.'], requested_phases: ['compile'] } }, { projectRoot: root });
      const { eventsPath } = createGoalRun({ projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, manifest, chain: [] });
      const runDir = path.dirname(eventsPath);
      const input = { projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, runDir, runId: 'compile-fixture', feature: 'demo',
        candidate: 'actual-candidate', targets: ['entry/src/main'], allowed: ['compile'] as const, invokeId: 'selected-compile',
        tool: { operation: 'compile' as const }, history: () => events,
        emit: (record: Record<string, unknown>) => events.push({ ts: new Date().toISOString(), ...record }) };
      fs.writeFileSync(local, '{"schema_version":"1.0"}');
      const unavailable = await runWorkUnitTool(input);
      assert(!unavailable.executed && !unavailable.successful && events.some(event => event.type === 'harness_end'));
      const starts = () => events.filter(event => event.type === 'harness_start');
      assert.deepEqual((starts()[0] as GoalRunEvent & { work_unit_subject: { targets: string[] } }).work_unit_subject.targets, [source]);
      fs.writeFileSync(local, setup);
      assert.deepEqual(await runWorkUnitTool(input), unavailable);
      assert.equal(starts().length, 1, 'repeated polling must not restart the same tool');
      const resume = { ...input, retryAfter: new Date(Date.now() + 1000).toISOString() };
      const completed = await runWorkUnitTool(resume);
      assert(completed.successful && completed.binding?.targets.includes(source), JSON.stringify(completed));
      assert.equal(starts().length, 2);
      assert.equal(fs.readFileSync(path.join(root, 'calls.txt'), 'utf8'), '1');
      const close = events.findIndex(event => event.type === 'harness_end' && event.invoke_id === completed.invoke_id);
      assert(close >= 0);
      events.splice(close, 1);
      const recovered = await runWorkUnitTool(resume);
      assert.equal(recovered.invoke_id, completed.invoke_id);
      assert(recovered.successful && recovered.binding, JSON.stringify(recovered));
      assert.equal(starts().length, 2);
      assert.equal(fs.readFileSync(path.join(root, 'calls.txt'), 'utf8'), '1', 'an actual completed CLI report is recovered without relaunching the tool');
      const disputed = { ...input, invokeId: 'publication-recheck', freshObservation: true };
      const rechecked = await runWorkUnitTool(disputed);
      assert(rechecked.successful && rechecked.invoke_id !== completed.invoke_id, 'a disputed observation requires a fresh actual tool execution');
      assert.equal((await runWorkUnitTool(disputed)).invoke_id, rechecked.invoke_id, 'the same recheck is recovered once');
      assert.equal(fs.readFileSync(path.join(root, 'calls.txt'), 'utf8'), '2');
      fs.writeFileSync(mode, 'fail');
      const red = await runWorkUnitTool({ ...input, candidate: 'actual-wrong-candidate', invokeId: 'selected-compile-red' });
      assert(red.executed && red.conclusive_failure && !red.successful && red.detail.includes('fixture compile failure'), JSON.stringify(red));
      const outstanding = { ...input, invokeId: 'already-running' };
      events.push({ type: 'harness_start', phase: 'compile', invoke_id: outstanding.invokeId, work_unit_evidence_tool: 'compile' });
      const held = await runWorkUnitTool({ ...outstanding, retryAfter: resume.retryAfter });
      assert(!held.executed && held.pending && held.detail.includes('等原进程交回'), JSON.stringify(held));
      assert.equal(fs.readFileSync(path.join(root, 'calls.txt'), 'utf8'), '3');
    },
  },
  {
    name: 'explicit continuation requests a missing observation while reusing the current real compile',
    async run(root) {
      root = fs.realpathSync(root);
      const source = path.join(root, 'entry/src/main/ets/Return.ets');
      fs.mkdirSync(path.dirname(source), { recursive: true });
      fs.writeFileSync(source, 'export const page = "Add Card";\n');
      fs.mkdirSync(path.join(root, 'doc/reports'), { recursive: true });
      const countFile = path.join(root, 'doc/reports/calls.txt');
      const compiler = path.join(root, 'ide/tools/hvigor/bin/hvigorw.js');
      fs.writeFileSync(compiler, fs.readFileSync(compiler, 'utf8').replace("path.join(root,'calls.txt')", JSON.stringify(countFile)));
      const expectation = { source_ref: 'doc/requirement.md', initial_state: 'Card exists', action: 'Tap Done',
        expected_result: 'The Add Card page is displayed', close_condition: 'A screenshot shows Add Card after tapping Done' };
      const manifest = buildInitialDesignGoalManifest({ feature: 'reselect-observation', run_id: 'reselect-1', adapter: 'codex',
        requirement: 'Report the displayed page.', initial_design: { completion_target: 'feature',
          requested_results: ['Verify the displayed page'], requested_phases: ['compile'] } }, { projectRoot: root });
      createGoalRun({ projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, manifest, chain: [] });
      const runDir = path.resolve(root, manifest.report_dir);
      const log = path.join(runDir, 'events.jsonl');
      const control = ensureRunControl(runDir, manifest.run_id);
      const owner = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'process', owner_id: 'reselect-fixture', pid: process.pid });
      assert(owner.ok);
      const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
      const saved = observations.readIndependentRequestExpectations;
      Object.assign(observations, { readIndependentRequestExpectations: () => ({ items: [expectation], sources: [], interpretations: [],
        invokeId: 'original-observations', providerSessionId: 'expectation-witness' }) });
      const emit = (event: Record<string, unknown>) => fs.appendFileSync(log, JSON.stringify({
        ts: new Date().toISOString(), run_id: manifest.run_id, ...event,
      }) + '\n');
      const calls: string[] = [];
      const missing = { results: [{ expectation: 0, status: 'missing_evidence', actual: 'Required screenshot is still missing', evidence: [], author_action: false }] };
      try {
        __testing_setInvokeAgent(async (plan, _cwd, options) => {
          assert(options?.readonlyInvocation, 'missing observation must return to independent read-only verification');
          const prompt = plan.stdin ?? '';
          calls.push(prompt);
          const id = options.extraEnv?.MAISON_GOAL_ATTEMPT;
          assert(id);
          const sid = 'independent-' + id;
          // The first supplement can retain the actual limit. An explicit continuation can select the same existing compile.
          const outcome = prompt.includes('本候选按原编号补证。') ? { tools: [], ...missing }
            : prompt.includes('本候选的真实工具原件') ? missing : { tools: [{ operation: 'compile' }] };
          const raw = [{ type: 'thread.started', thread_id: sid }, { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(outcome) } },
            { type: 'turn.completed' }].map(row => JSON.stringify(row)).join('\n') + '\n';
          options.beforeSpawn?.();
          fs.writeFileSync(path.join(runDir, 'phases', 'work-unit-verifier', id, 'agent-events.jsonl'), raw);
          return { exitCode: 0, stdout: raw, stderr: '', command: plan.label, completion_observed: true, readonly_enforced: true, provider_session_id: sid };
        });
        const runtime = new GoalPhaseRuntime({ executionControls: { signal: AbortSignal.timeout(25_000) } });
        emit({ type: 'run_start' });
        const first = await runtime.constructWorkUnit(manifest, root, FRAMEWORK_ROOT, owner.token, emit);
        assert.equal(first.status, 'wait', JSON.stringify(first));
        assert.match(first.detail, /Required screenshot/);
        assert.equal(calls.length, 3, 'initial selection and verdict, then one automatic read-only evidence supplement');
        assert.match(calls[2], /本候选按原编号补证。/);
        assert.match(calls[2], /Required screenshot is still missing/);
        assert.match(calls[2], /compile-report\.json/);
        assert.equal(fs.readFileSync(countFile, 'utf8'), '1');
        await runtime.constructWorkUnit(manifest, root, FRAMEWORK_ROOT, owner.token, emit);
        assert.equal(calls.length, 3, 'passive cold inspection should never replay the missing observation');
        const retryAfter = new Date().toISOString();
        emit({ type: 'run_start', ts: retryAfter, retry_source: '人工明确重试一次，用户消息来源未核实' });
        const resumed = await runtime.constructWorkUnit(manifest, root, FRAMEWORK_ROOT, owner.token, emit, undefined, false, retryAfter);
        assert.equal(resumed.status, 'wait', JSON.stringify(resumed));
        assert.equal(calls.length, 5, 'one authorized continuation requests and evaluates another observation route');
        assert.match(calls[3], /Required screenshot is still missing/);
        assert.match(calls[3], /compile-report\.json/);
        assert.equal(fs.readFileSync(countFile, 'utf8'), '1', 'current green compile must not run a second time');
      } finally {
        __testing_setInvokeAgent(null);
        Object.assign(observations, { readIndependentRequestExpectations: saved });
        releaseRunOwner(runDir, owner.token);
      }
    },
  },
  {
    name: 'the direct work unit returns a real compile failure to the author and verifies the repaired bytes',
    async run(root) {
      root = fs.realpathSync(root);
      const source = 'entry/src/main/ets/Return.ets';
      const absolute = path.join(root, source);
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, 'export const route = wrongSymbol;\n');
      const ideScript = path.join(root, 'ide/tools/hvigor/bin/hvigorw.js');
      fs.writeFileSync(ideScript, [
        'const fs=require("fs");',
        `if(fs.readFileSync(${JSON.stringify(absolute)},"utf8").includes("wrongSymbol")) { console.log(${JSON.stringify(source + "(1,22): error TS2304: Cannot find name 'wrongSymbol'.")}); process.exit(1); }`,
        'console.log("BUILD SUCCESSFUL in 1 s");',
      ].join('\n'));
      const manifest = buildInitialDesignGoalManifest({ feature: 'direct-work', run_id: 'direct-1', adapter: 'codex',
        requirement: '修正返回路径', initial_design: { completion_target: 'feature', requested_results: ['修正返回路径'], requested_phases: [] } },
      { projectRoot: root });
      createGoalRun({ projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, manifest, chain: [] });
      const runDir = path.resolve(root, manifest.report_dir);
      const control = ensureRunControl(runDir, manifest.run_id);
      const ownership = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'process', owner_id: 'direct-fixture', pid: process.pid });
      assert(ownership.ok);
      const events: GoalRunEvent[] = [];
      const emit = (record: Record<string, unknown>) => {
        const event = { ts: new Date().toISOString(), ...record };
        events.push(event);
        fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify(event) + '\n');
      };
      emit({ type: 'run_start', run_id: manifest.run_id });
      const fact = { value: false, reason: 'small isolated source replacement', sources: [source] } as const;
      const intake: RequestIntake = {
        session_ref: 'fixture#user', session_id: 'fixture', user: { id: 'user', text: manifest.requirement!, line: 0 },
        boundary: { origin_user_id: 'user', explanation: 'direct fixture', source_line: 0 },
        control: { excluded: [], exempt: false, scope: 'request', sources: [], fixed: 'trivial' },
        facts: { design_tradeoff: { ...fact, sources: [source] }, unclosed_impact: { ...fact, sources: [source] },
          irreversible_data: { ...fact, sources: [source] }, dependent_results: { ...fact, sources: [source] },
          cross_component: { ...fact, sources: [source] }, expectations_clear: { ...fact, value: true, sources: [source] },
          unique_approach: { ...fact, value: true, sources: [source] } },
        policy: { recommended: 'trivial', selected: 'trivial', source: 'user', unknown: [], blueprint: 'none' },
        baseline: { head: 'WORKTREE', source: 'unknown', detail: 'fixture baseline', initial_dirty: [] },
        targets: [source], attribution_unknown: [], content_fingerprint: '', gaps: [],
      };
      const observation: InitialDesignObservation = { kind: 'construction', blueprintPath: '', candidatesPath: '', issues: [],
        request: { frame: 'trivial', implementation: true, prepared: {
        requestFile: path.join(root, 'doc/reports/request/original/request.json'), reportDir: path.join(root, 'doc/reports/request/original'),
        sourceRefs: [], currentScopeItems: [], intake,
      } } };
      const authority = 'original-trivial-author';
      let authors = 0;
      try {
        __testing_setInvokeAgent(async (plan, _cwd, options) => {
          authors++;
          if (authors > 1) {
            assert.equal(options?.providerSessionId, authority);
            assert.match(plan.stdin ?? '', /Cannot find name 'wrongSymbol'/);
            assert.match(plan.stdin ?? '', /compile-report\.json/);
          }
          options?.beforeSpawn?.();
          if (authors > 1) fs.writeFileSync(absolute, 'export const route = "Add Card";\n');
          const raw = [{ type: 'thread.started', thread_id: authority },
            { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({ test_targets: [], cannot_continue: [] }) } },
            { type: 'turn.completed' }].map(row => JSON.stringify(row)).join('\n') + '\n';
          const id = options?.extraEnv?.MAISON_GOAL_ATTEMPT;
          assert(id);
          fs.writeFileSync(path.join(runDir, 'phases', 'work-unit-author', id, 'agent-events.jsonl'), raw);
          return { exitCode: 0, stdout: raw, stderr: '', command: plan.label, completion_observed: true, provider_session_id: authority };
        });
        const result = await new GoalPhaseRuntime({ executionControls: { signal: AbortSignal.timeout(25_000) } })
          .constructWorkUnit(manifest, root, FRAMEWORK_ROOT, ownership.token, emit, observation);
        assert.equal(result.status, 'complete', JSON.stringify(result));
        assert.equal(authors, 2);
        assert.deepEqual(events.filter(event => event.type === 'harness_end').map(event => event.work_unit_tool_result?.successful), [false, true]);
        assert.equal(events.filter(event => event.phase === 'work-unit-verifier').length, 0);
      } finally {
        __testing_setInvokeAgent(null);
        releaseRunOwner(runDir, ownership.token);
      }
    },
  },
  {
    name: 'P2 native compiler objects survive real producers writers and reader while line noise and missing identity do not fake progress',
    async run(root) {
      const gc = require('../../scripts/utils/goal-failure-classifier') as typeof import('../../scripts/utils/goal-failure-classifier');
      const { resolveCurrentDisposition } = require('../../scripts/utils/check-disposition') as typeof import('../../scripts/utils/check-disposition');
      const { runUtGateInPlace } = require('./ut-module-selection.unit.test') as typeof import('./ut-module-selection.unit.test');
      const source = 'entry/src/main/ets/Calc.ets', absolute = path.join(root, source), feature = 'compiler-object';
      fs.mkdirSync(path.dirname(absolute), { recursive: true }); fs.writeFileSync(absolute, 'export const missingFirst = true;\n');
      fs.writeFileSync(path.join(root, 'mode.txt'), 'diagnostics');
      const firstMessage = "Property 'firstValue' does not exist on type 'Ledger'.";
      const secondMessage = "Property 'secondValue' does not exist on type 'Ledger'.";
      const nativeLine = (line: number, message: string) => `${source}(${line},3): error TS2339: ${message}`;
      const round = (log: string) => {
        fs.writeFileSync(path.join(root, 'native-errors.txt'), log);
        const result = compile(root);
        assert(result.execution?.executed && result.execution.exitCode !== 0);
        const native = result.execution as typeof result.execution & { errors: Array<{ file?: string; line?: number; code?: string; message: string }> };
        assert(native.errors.length > 0 && result.checks.every(check => check.status === 'FAIL'));
        for (const check of result.checks) assert.deepStrictEqual((check.structured as { compiler_diagnostics: unknown }).compiler_diagnostics, native.errors,
          'the producer must preserve every native diagnostic field, not just its first display line');
        const disk = JSON.parse(fs.readFileSync(path.join(result.reportDir, 'compile-report.json'), 'utf8')) as typeof result;
        assert.deepStrictEqual(disk.checks.map(check => check.structured), result.checks.map(check => check.structured));
        const checks = disk.checks.map(check => ({ ...check, evidence: gc.nativeCompileDiagnosticRefs(check, root) }));
        const disposition = resolveCurrentDisposition({ endpoint: 'request', phases: [{ phase: 'coding', verdict: 'FAIL',
          summaryPresent: true, schemaCurrent: false, closureCommitted: false, checks, failingChecks: checks }] });
        assert(disposition.completionBlocking.length && disposition.completionBlocking.every(problem => problem.action === 'repair'), JSON.stringify(disposition));
        return { result, disposition, evaluation: { acceptanceKey: 'current-native-compile', inputs: gc.snapshotArtifacts(root, [source]),
          disposition, completed: true, checkFamilies: ['coding'] } };
      };
      const first = round(nativeLine(1, firstMessage));
      assert(first.disposition.completionBlocking.every(problem => problem.evidence?.some(ref => ref.startsWith('compiler:'))), 'the real reader must project native object refs');
      fs.writeFileSync(absolute, 'export const firstValue = true;\nexport const missingSecond = true;\n');
      const second = round(nativeLine(2, secondMessage));
      assert.notDeepStrictEqual(first.disposition.completionBlocking.map(problem => problem.evidence), second.disposition.completionBlocking.map(problem => problem.evidence));
      assert(!gc.evaluateCompletionProgress({ previous: first.evaluation, current: second.evaluation, feedbackDelivered: true }).halt,
        'a different verified suberror in the same file cannot be reduced to the compile check ID');
      fs.writeFileSync(absolute, '\nexport const firstValue = true;\nexport const missingSecond = true;\n');
      const relocated = round(nativeLine(3, secondMessage));
      assert.deepStrictEqual(second.disposition.completionBlocking.map(problem => problem.evidence), relocated.disposition.completionBlocking.map(problem => problem.evidence));
      assert(relocated.result.checks.every(check => check.details.includes(':3') && check.details.includes(secondMessage)), 'display line/message must remain native');
      assert(gc.evaluateCompletionProgress({ previous: second.evaluation, current: relocated.evaluation, feedbackDelivered: true }).halt,
        'line and report path changes cannot pretend to improve the same native error object');
      fs.appendFileSync(absolute, '// actual edit with an ambiguous compiler result\n');
      const missing = round('ERROR: opaque native compiler failure');
      assert.deepStrictEqual(gc.nativeCompileDiagnosticRefs(missing.result.checks[0], root), []);
      assert(!gc.evaluateCompletionProgress({ previous: relocated.evaluation, current: missing.evaluation, feedbackDelivered: true }).halt, 'missing native objects must remain unknown');
      const duplicate = round([nativeLine(3, secondMessage), nativeLine(4, secondMessage)].join('\n'));
      assert.deepStrictEqual(gc.nativeCompileDiagnosticRefs(duplicate.result.checks[0], root), []);
      assert(!gc.evaluateCompletionProgress({ previous: relocated.evaluation, current: duplicate.evaluation, feedbackDelivered: true }).halt, 'duplicate objects cannot acquire line/index identities');
      assert.strictEqual(gc.nativeCompileDiagnosticRefs({ id: 'authoritative_content_aligned' }, root), undefined);
      fs.mkdirSync(path.join(root, 'entry/src/ohosTest/ets/test'), { recursive: true });
      fs.writeFileSync(path.join(root, 'entry/src/ohosTest/ets/test/List.test.ets'), '// current UT input\n');
      fs.writeFileSync(path.join(root, 'entry/src/main/module.json5'), JSON.stringify({ module: { name: 'entry', type: 'har' } }));
      fs.writeFileSync(path.join(root, 'entry/src/ohosTest/module.json5'), JSON.stringify({ module: { name: 'entry_test', type: 'feature' } }));
      const ut = await runUtGateInPlace(root, feature, [{ name: 'entry', package_path: 'entry' }], { buildFailModules: ['entry'], buildFailLog: nativeLine(3, secondMessage) });
      const utFailure = ut.find(check => check.id === 'ut_hvigor_build')!;
      assert(utFailure?.status === 'FAIL' && utFailure.details.includes(secondMessage), JSON.stringify(ut));
      assert.deepStrictEqual((utFailure.structured as { compiler_diagnostics: unknown }).compiler_diagnostics,
        [{ file: source, line: 3, code: 'TS2339', message: secondMessage }]);
      assert.deepStrictEqual(gc.nativeCompileDiagnosticRefs(utFailure, root), gc.nativeCompileDiagnosticRefs(relocated.result.checks[0], root));
      assert(utFailure.affected_files?.includes(source) && utFailure.affected_files.includes('entry/src/ohosTest'), 'the original affected-files contract must be retained');
    },
  },
  {
    name: 'P3 project compile enumerates a blueprint workspace with root records and a real CU while an empty design root stays a container',
    async run(root) {
      const put = (relative: string, text: string): void => {
        const file = path.join(root, relative); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text);
      };
      put('doc/features/orders/blueprint/component-blueprint.yaml', 'artifact: component-blueprint@1\nblueprint_id: orders\n');
      put('doc/features/orders/open/change-unit.yaml', 'artifact: change-unit@1\nblueprint_id: orders\nchange_unit_id: open\n');
      put('doc/features/orders/goal-runs/root/manifest.json', JSON.stringify({ initial_design: {}, run_id: 'root' }));
      put('doc/features/draft/goal-runs/root/manifest.json', JSON.stringify({ initial_design: {}, run_id: 'root' }));
      const entries = enumerateFeatures(root);
      assert.strictEqual(entries.length, 1, JSON.stringify(entries));
      assert.strictEqual(entries[0].relativePath, 'orders/open');
      assert.strictEqual(entries[0].kind, 'cu');
      const cli = spawnSync(process.execPath, [require.resolve('ts-node/dist/bin.js'), '--transpile-only', 'scripts/compile.ts',
        '--project-root', root, '--json'], { cwd: HARNESS_ROOT, encoding: 'utf8', timeout: 30000 });
      assert.strictEqual(cli.status, 0, cli.stderr + cli.stdout);
      const result = JSON.parse(cli.stdout);
      assert.strictEqual(result.status, 'PASS'); assert.strictEqual(result.executed, true);
      assert.strictEqual(fs.readFileSync(path.join(root, 'calls.txt'), 'utf8'), '1');
      assert(fs.existsSync(path.resolve(HARNESS_ROOT, result.logPath)));
    },
  },
  {
    name: 'P3 project compile retains real workspace mixed products and orphan construction failures before running a provider',
    async run(root) {
      const workspace = path.join(root, 'doc/features/orders');
      fs.mkdirSync(path.join(workspace, 'blueprint'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'blueprint/component-blueprint.yaml'), 'blueprint_id: orders\n');
      fs.mkdirSync(path.join(workspace, 'goal-runs/root'), { recursive: true });
      const rejected = (message: RegExp): void => {
        const cli = spawnSync(process.execPath, [require.resolve('ts-node/dist/bin.js'), '--transpile-only', 'scripts/compile.ts',
          '--project-root', root, '--json'], { cwd: HARNESS_ROOT, encoding: 'utf8', timeout: 30000 });
        assert.strictEqual(cli.status, 1, cli.stderr + cli.stdout);
        const result = JSON.parse(cli.stdout); assert.strictEqual(result.executed, false); assert.match(result.message, message);
        assert(!fs.existsSync(path.join(root, 'calls.txt')), 'enumeration failure must not be hidden behind a fake compile result');
      };
      fs.writeFileSync(path.join(workspace, 'change.md'), '# actual flat product\n');
      rejected(/歧义/);
      fs.rmSync(path.join(workspace, 'change.md'));
      fs.mkdirSync(path.join(workspace, 'orphan'));
      fs.writeFileSync(path.join(workspace, 'orphan/change.md'), '# actual orphan product\n');
      rejected(/孤儿 Feature/);
    },
  },
  {
    name: 'C1/C3 无 Feature、Git、diff 仍执行工程构建并派生 DevEco 环境；两次请求都运行',
    async run(root) {
      const before = JSON.stringify({ feature: 'old-completed', phase: 'coding' });
      fs.mkdirSync(path.dirname(statefilePath(root)), { recursive: true });
      fs.writeFileSync(statefilePath(root), before);
      const result = compile(root);
      assert(result.execution?.executed);
      assert(result.checks.every(check => check.status === 'PASS'));
      const meta = JSON.parse(fs.readFileSync(path.resolve(result.execution!.metaPath!), 'utf8'));
      assert.strictEqual(meta.envProbe.DEVECO_SDK_HOME_PATH, path.join(root, 'ide/sdk'));
      assert(meta.command.includes('assembleHap'));
      assert.strictEqual(meta.cwd, root);
      compile(root);
      assert.strictEqual(fs.readFileSync(path.join(root, 'calls.txt'), 'utf8'), '2');
      assert.strictEqual(fs.readFileSync(statefilePath(root), 'utf8'), before);
      assert(!fs.existsSync(path.join(root, 'doc/features')));
      assert(!fs.existsSync(path.join(root, '.current-correction.json')));
      assert(result.reportDir.startsWith(path.join(root, 'doc/reports/compile')));
    },
  },
  {
    name: 'C2 真实失败与缺成功标记不能签发编译通过',
    async run(root) {
      for (const mode of ['fail', 'incomplete']) {
        fs.writeFileSync(path.join(root, 'mode.txt'), mode);
        const result = compile(root);
        assert(result.execution?.executed);
        assert(result.checks.every(check => check.status === 'FAIL'));
        assert(fs.existsSync(path.resolve(result.execution!.logPath!)));
      }
    },
  },
  {
    name: 'C3 工程环境矛盾复用已有一次事务重跑',
    async run(root) {
      fs.writeFileSync(path.join(root, 'mode.txt'), 'retry');
      const result = compile(root);
      assert(result.checks.every(check => check.status === 'PASS'), JSON.stringify(result.checks));
      assert.strictEqual(fs.readFileSync(path.join(root, 'calls.txt'), 'utf8'), '2');
      assert(result.execution?.command?.includes('--no-daemon'));
    },
  },
  {
    name: 'C4 非法报告目录在构建前拒绝；链接不能绕过宿主边界',
    async run(root) {
      for (const report of ['../outside', '.git/reports', 'doc/features/borrowed/reports']) assert.throws(() => compile(root, report), /report-dir|project-root|outside project/);
      const link = path.join(root, 'framework');
      fs.symlinkSync(FRAMEWORK_ROOT, link, process.platform === 'win32' ? 'junction' : 'dir');
      assert.throws(() => compile(root, 'framework/harness/reports'), /report-dir|outside project/);
      assert(!fs.existsSync(path.join(root, 'calls.txt')));
    },
  },
  {
    name: 'C2 generic 不支持编译时明确未执行',
    async run(root) {
      const file = path.join(root, 'framework.config.json');
      const config = JSON.parse(fs.readFileSync(file, 'utf8'));
      config.project_profile = { name: 'generic' };
      fs.writeFileSync(file, JSON.stringify(config)); clearFrameworkConfigCache();
      assert.throws(() => compile(root), /本次未执行编译/);
      assert(!fs.existsSync(path.join(root, 'calls.txt')));
    },
  },
  {
    name: 'C1 CLI 从 harness cwd 执行并返回真实 JSON，拒绝模块编译参数',
    async run(root) {
      const args = [require.resolve('ts-node/dist/bin.js'), '--transpile-only', 'scripts/compile.ts', '--project-root', root, '--json'];
      const result = spawnSync(process.execPath, args, { cwd: HARNESS_ROOT, encoding: 'utf8', timeout: 30000 });
      assert.strictEqual(result.status, 0, result.stderr + result.stdout);
      const summary = JSON.parse(result.stdout);
      assert.strictEqual(summary.status, 'PASS'); assert.strictEqual(summary.executed, true);
      assert(fs.existsSync(path.resolve(HARNESS_ROOT, summary.logPath)));
      const rejected = spawnSync(process.execPath, [...args, '--module', 'entry'], { cwd: HARNESS_ROOT, encoding: 'utf8', timeout: 30000 });
      assert.strictEqual(rejected.status, 1); assert.strictEqual(JSON.parse(rejected.stdout).executed, false);
    },
  },
  {
    name: 'adhoc 公共入口分析跨模块和已提交候选，精确报告架构未证实与实际违规',
    async run(root) {
      const write = (file: string, contents: string) => {
        const absolute = path.join(root, file);
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        fs.writeFileSync(absolute, contents);
      };
      const configFile = path.join(root, 'framework.config.json');
      const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      config.paths.state_file = '.fixture-state/current-phase.json';
      config.architecture.outer_layers = [
        { id: 'entry', can_depend_on: ['common'], intra_layer_deps: 'forbid' },
        { id: 'common', can_depend_on: [], intra_layer_deps: 'forbid' },
      ];
      fs.writeFileSync(configFile, JSON.stringify(config));
      const product = 'entry/Search/index.ets', helper = 'common/Filter/index.ets';
      write(product, 'import { filter } from "../../common/Filter/index.ets"; export const value = filter(1);');
      write(helper, 'export const filter = (x: number) => x;');
      write('doc/module-catalog.yaml', [
        'schema_version: "1.0"', 'modules:',
        `  - { name: Search, layer: entry, entry_file: "${product}" }`,
        `  - { name: Filter, layer: common, entry_file: "${helper}" }`, '',
      ].join('\n'));
      write('.gitignore', ['ide/', 'framework/', 'doc/reports/', 'calls.txt', '.fixture-state/', '*.log', ''].join('\n'));
      const { frameworkRoot: installedFramework } = provisionFrameworkUnder(root, { linkDependencies: true });
      const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
      git('init', '-q');
      git('add', '-A');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'baseline');
      const init = (requestText: string) => assert.equal(runCorrectionInit(root, {
        requestText, frameworkRoot: installedFramework,
        answers: { requirement_changed: false, contract_changed: false, code_change_needed: true },
      }), 0);
      const readReport = () => {
        const reports = path.join(root, 'doc/reports/_adhoc');
        const last = fs.readdirSync(reports).sort().at(-1)!;
        const data = JSON.parse(fs.readFileSync(path.join(reports, last, 'correction-report.json'), 'utf8'));
        const architecture = data.results.find((check: { id: string }) => check.id === 'adhoc_architecture_rules');
        assert.equal(data.results.find((check: { id: string }) => check.id === 'adhoc_coding_compile')?.status, 'PASS');
        return { verdict: data.verdict, architecture };
      };
      const check = async () => {
        const exit = await runAdhocCorrection(root, HARNESS_ROOT, installedFramework);
        return { exit, ...readReport() };
      };
      init('修正筛选行为');
      const empty = await check();
      assert.equal(empty.exit, 1);
      assert.equal(empty.verdict, 'INCOMPLETE');
      assert.equal(empty.architecture.status, 'SKIP');
      const parallel = 'common/Filter/Parallel.ets';
      write(product, 'import { filter } from "../../common/Filter/index.ets"; export const value = filter(2);');
      write(parallel, 'export const independent = true;');
      const concurrent = await check();
      assert.equal(concurrent.exit, 0);
      assert.deepEqual([...concurrent.architecture.affected_files].sort(), [parallel, product].sort());
      fs.unlinkSync(path.join(root, parallel));
      write(helper, 'export const filter = (x: number) => x + 1;');
      git('add', '-A');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'actual correction');
      const status = git('status', '--porcelain');
      assert.equal(status, '', `fixture has no worktree delta after the correction commit: ${status}`);
      const result = spawnSync(process.execPath, [...testCliArgs(path.join(HARNESS_ROOT, 'harness-runner.ts')),
        '--project-root', root, '--framework-root', installedFramework, '--adhoc-correction'],
      { cwd: HARNESS_ROOT, encoding: 'utf8', timeout: 30_000 });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const committed = readReport();
      assert.equal(committed.architecture.status, 'PASS');
      assert.deepEqual([...committed.architecture.affected_files].sort(), [helper, product].sort());

      write(parallel, 'import { value } from "../../entry/Search/index.ets"; export const bad = value;');
      const ambiguous = await check();
      assert.equal(ambiguous.verdict, 'INCOMPLETE');
      assert.equal(ambiguous.architecture.status, 'SKIP');
      assert.deepEqual(ambiguous.architecture.affected_files, [parallel]);
      init(`修正 \`${product}\``);
      assert.equal((await check()).exit, 0, 'a proven independent change is outside this correction');
      init(`修正 \`${parallel}\``);
      const invalid = await check();
      assert.equal(invalid.exit, 1);
      assert.equal(invalid.verdict, 'FAIL');
      assert.equal(invalid.architecture.status, 'FAIL');
      assert.deepEqual(invalid.architecture.affected_files, [parallel]);
      // Every named source counts, not only the ones the platform lists first: a violation in one is found, an unreadable one is said.
      const plain = 'common/Filter/bad.ts', native = 'common/Filter/native.cpp';
      write(plain, 'const search = require("../../entry/Search/index.ets"); export const bad = search.value;');
      write(native, 'int answer() { return 1; }');
      init(`修正 \`${product}\` 和 \`${plain}\``);
      const mixed = (await check()).architecture;
      assert.deepEqual([mixed.status, mixed.affected_files], ['FAIL', [plain]], mixed.details);
      init(`修正 \`${product}\` 和 \`${native}\``);
      const partly = await check();
      assert.deepEqual([partly.exit, partly.architecture.status], [0, 'WARN'], partly.architecture.details);
      assert.match(partly.architecture.details, /native\.cpp/);
    },
  },
  {
    name: 'C4 旧 adhoc 的真实编译不再依赖空 contracts，所有日志落在宿主',
    async run(root) {
      const git = (args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
      git(['init', '-q']); git(['config', 'user.name', 'Test']); git(['config', 'user.email', 'test@example.com']);
      git(['add', 'mode.txt']); git(['commit', '-qm', 'baseline']);
      writeCorrectionState(root, buildCorrectionState({ feature: null, root_layer: 'coding', touched_layers: ['coding'], revalidate: [], base_commit: git(['rev-parse', 'HEAD']), request_text: 'check maintenance', enforcement_tier: 'soft_rule_only' }));
      await runAdhocCorrection(root, HARNESS_ROOT, FRAMEWORK_ROOT);
      const base = path.join(root, 'doc/reports/_adhoc');
      const reportDir = path.join(base, fs.readdirSync(base)[0]);
      const report = JSON.parse(fs.readFileSync(path.join(reportDir, 'correction-report.json'), 'utf8'));
      assert.strictEqual(report.results.find((r: { id: string }) => r.id === 'adhoc_coding_compile').status, 'PASS');
      assert(fs.existsSync(path.join(reportDir, 'hvigor-build.log')));
      assert(!fs.existsSync(path.join(root, 'doc/features')));
    },
  },
];

export async function runAll() {
  const results = [];
  const keys = ['DEVECO_SDK_HOME', 'HARNESS_SKIP_HVIGOR', 'HARNESS_SKIP_DEPS_INSTALL'];
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  try {
    for (const item of cases) {
      const endUnitCase = beginUnitCase(item.name);
      if (!endUnitCase) continue;
      const root = fixture();
      try { await item.run(root); results.push({ name: item.name, ok: true }); }
      catch (error) { results.push({ name: item.name, ok: false, error: String((error as Error).stack ?? error) }); }
      finally { fs.rmSync(root, { recursive: true, force: true }); clearFrameworkConfigCache();  endUnitCase(); }
    }
  } finally {
    for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
  }
  return results;
}
