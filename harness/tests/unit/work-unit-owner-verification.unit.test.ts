import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { clearFrameworkConfigCache } from '../../config';
import { resolveProbeFrameworkRoot } from '../../repo-layout';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import { readWorkUnitCompletion, type WorkUnitEvidenceResult } from '../../scripts/utils/work-unit-completion';
import type { ContinuationImpact, RequestSource } from '../../scripts/utils/independent-request-observations';
import { runWorkUnitConstruction } from '../../scripts/utils/work-unit-construction';
import type { PublicationFeedback, PublicationResponse } from '../../scripts/utils/design-publication';
import { workUnitToolDir, type WorkUnitToolObservation, type WorkUnitToolOperation } from '../../scripts/utils/work-unit-tools';
import { recordFixtureTool, runWorkUnitFixture } from '../utils/work-unit-tool-fixture';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { putPlugin } from './extension-test-fixture';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { readSignedExtensionVerifierKnowledge } from '../../scripts/utils/knowledge-context';
import type { ExtensionKnowledgeChange } from '../../scripts/utils/extension-runtime';
import { oneLayer } from '../utils/architecture-fixture';

const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
const promises = ['open', 'save'].map(action => ({
  source_ref: 'doc/request.md', initial_state: 'record is loaded', action, expected_result: action + ' succeeds',
  close_condition: action + ' reaches the requested page', source_requirements: [action],
}));
const source = 'The requests are to open and save the record.';
const sourceFile = 'src/main/index.ts';
const utFile = 'src/main/records.test.ts';
const blockedUtFile = 'src/main/inactive.test.ts';
const alternateUtFile = 'src/main/alternate.test.ts';
const mixedUtFile = 'src/main/mixed.test.ts';
const utSelection = (file = utFile) => ({ tools: [{ operation: 'ut', test_targets: [file] }] });
function utOriginal(material: Record<string, unknown>, target?: string): string {
  const tools = material.tools as WorkUnitToolObservation[];
  const original = tools.filter(tool => tool.operation === 'ut' && tool.executed && (!target || tool.binding?.targets.includes(target))).at(-1)?.observations?.[0]?.path;
  assert(original, 'required signed UT original');
  return original;
}
const satisfied = (expectation: number) => ({ expectation, status: 'satisfied', actual: promises[expectation].expected_result,
  evidence: [`${sourceFile}#L${expectation + 1}`] });

const seedRules = (root: string, rules: Record<string, string>) => putPlugin(root, 'team-rules', {
  declaration: { bindings: Object.fromEntries(Object.keys(rules).map(id => [id, { at: 'feature.before_phase_work@1', kind: 'knowledge', phase: 'coding', ref: id + '.md', enabled_by_default: true }])) },
  files: Object.fromEntries(Object.entries(rules).map(([id, text]) => [id + '.md', text])),
});
const readThrough = { coverage: { read: [sourceFile], unread: [] }, defects: [], suggestions: [], closed: [], open: [] };
const relevance = (changes: number[], affects: number[] = []) => ({ changes, affects, affects_review: false, reason: 'Compared the current rule with what this unit changes.' });

function recordDeviceCases(fixture: ReturnType<typeof runWorkUnitFixture>, operation: WorkUnitToolOperation, invokeId: string) {
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/uUAAAAASUVORK5CYII=', 'base64');
  const cases = (operation.device_plan ?? []).map(item => {
    const native = { id: item.id, steps: item.steps.map((_step, index) => ({
      index, kind: index === 2 ? 'wait_for' : 'touch', role: index === 2 ? 'assertion' : 'action', device_session: true,
      outcome: { status: 'passed', observation: index === 2
        ? { kind: 'assertion', assertion_type: 'presence', matched: true } : { kind: 'action', performed: true } },
    })) };
    return { id: item.id, files: {
      'case-result.json': JSON.stringify(native), 'before-screenshot.png': image, 'screenshot.png': image,
      'reexport/screenshot.png': image,
    } };
  });
  recordFixtureTool(fixture, invokeId, 'testing', 'device trace fixture', true, [sourceFile], undefined, {
    selection: operation,
    checks: file => cases.map(({ id, files }) => {
      const relative = (name: string) => path.posix.join(path.posix.dirname(file), id, name);
      return { id: 'request_device_native', status: 'PASS', affected_files: Object.keys(files).map(relative),
        structured: { request_device_case: { tc_id: id }, request_device_case_source: { original: relative('case-result.json') },
          request_device_screen_facts: { last_action: { step: 2 }, before: [relative('before-screenshot.png')],
            after: [relative('screenshot.png'), relative('reexport/screenshot.png')] } } };
    }),
  }, Object.fromEntries(cases.flatMap(({ id, files }) => Object.entries(files).map(([name, contents]) => [`${id}/${name}`, contents]))));
  return fixture.tools.get(invokeId)!;
}

function recordObservation(fixture: ReturnType<typeof runWorkUnitFixture>, operation: WorkUnitToolOperation, invokeId: string, visibleState = 'Visible state') {
  const id = 'observation';
  const native = { id, from: operation.observe!.from, steps: [] };
  const state = createHash('sha256').update(visibleState).digest('hex');
  recordFixtureTool(fixture, invokeId, 'testing', native, false, [sourceFile], undefined, {
    selection: operation,
    checks: file => {
      const text = path.posix.join(path.posix.dirname(file), 'ui-texts.txt');
      const tree = path.posix.join(path.posix.dirname(file), 'ui-dump.json');
      return [{ id: 'request_device_observation_segment', status: 'WARN', affected_files: [file, text, tree],
        structured: { request_device_observation_segment: { id, from: native.from, original: file,
          comparable: true, before: state, after: state, selected_steps: operation.observe!.steps, steps: [] },
          request_device_screen_facts: { before_step: 1, after: [text, tree], after_preview: ['title ' + visibleState] } } }];
    },
  }, { 'ui-texts.txt': `Text\t[0,0][100,100]\t${visibleState}\n`, 'ui-dump.json': JSON.stringify({ tree: { attributes: { text: visibleState } } }) });
  return fixture.tools.get(invokeId)!;
}

function write(file: string, contents: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
  return createHash('sha256').update(contents).digest('hex');
}

async function exercise(body: (room: {
  root: string;
  run(): ReturnType<typeof runWorkUnitConstruction>;
  current(): ReturnType<typeof readWorkUnitCompletion>;
  originRequest?: string;
  events(): ReturnType<typeof loadAuthoritativeEvents>;
  recordOldUt(withFailure?: boolean): void;
  invalidateOriginal(reference: string): void;
  calls: Array<{ label: string; prompt: string; material: Record<string, unknown>; previousSession?: string }>;
  acceptContinuation(source: RequestSource, impact?: number[] | 'unclassified'): void;
}) => Promise<void>, answers: Array<{ reply: object | ((material: Record<string, unknown>) => object); handoff?: boolean; sourceAfter?: string }>,
allowCompile = false, verifyOnly = false, allowUt = false, allowTesting = false,
requestedTools: WorkUnitToolOperation['operation'][] = [], allowObservation = false, observationStates?: string[],
construction: Partial<Parameters<typeof runWorkUnitConstruction>[0]> = {}, ordinaryFixture: boolean | 'supersession' = false) {
  const projectRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-owner-verification-')));
  const original = observations.readIndependentRequestExpectations;
  const originalComparison = observations.readIndependentDesignComparison;
  const additions: RequestSource[] = [];
  const compared = new Set<string>();
  const impacts: ContinuationImpact[] = [];
  const pending = () => additions.filter(item => !compared.has(item.source_ref)).map(item => item.source_ref);
  Object.assign(observations, { readIndependentRequestExpectations: () => ({ items: promises,
    sources: [{ source_ref: 'doc/request.md', text: source, sha256: createHash('sha256').update(source).digest('hex') }, ...additions],
    pendingUserSources: additions.map(item => item.source_ref), interpretations: [], invokeId: 'source' }),
  readIndependentDesignComparison: () => compared.size ? { invokeId: 'comparison', findings: [], ownership: [],
    pendingUserSources: pending(), continuationImpacts: impacts } : undefined });
  try {
    write(path.join(projectRoot, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'Owner fixture',
      project_profile: { name: allowObservation ? 'hmos-app' : 'generic' }, architecture: oneLayer() }));
    write(path.join(projectRoot, 'build-profile.json5'), JSON.stringify({ ...(allowObservation ? { app: { products: [{ name: 'phone' }] } } : {}), modules: [{ name: 'main', srcPath: './src/main' }] }));
    write(path.join(projectRoot, 'doc/request.md'), source);
    write(path.join(projectRoot, sourceFile), 'export const open = true;\nexport const save = true;\n');
    if (allowUt) for (const file of [utFile, blockedUtFile, alternateUtFile, mixedUtFile]) write(path.join(projectRoot, file), 'export const checksRecords = true;\n');
    const fixture = runWorkUnitFixture(projectRoot, 'owner-fixture', 'root-1');
    let originRequest: string | undefined;
    if (ordinaryFixture) {
      const { loadGoalRunManifestFromRun } = require('../../scripts/utils/goal-manifest') as typeof import('../../scripts/utils/goal-manifest');
      const { initialDesignRequestOptions } = require('../../scripts/utils/initial-design-delivery') as typeof import('../../scripts/utils/initial-design-delivery');
      const { prepareDesignRequest } = require('../../scripts/utils/automatic-request') as typeof import('../../scripts/utils/automatic-request');
      const manifest = loadGoalRunManifestFromRun(projectRoot, fixture.runId, { feature: fixture.feature }) as import('../../scripts/utils/goal-manifest').InitialDesignGoalManifest;
      const request = initialDesignRequestOptions(projectRoot, resolveProbeFrameworkRoot(projectRoot), manifest);
      prepareDesignRequest(request);
      originRequest = request.requestFile;
    }
    const events = () => loadAuthoritativeEvents(path.join(fixture.dir, 'events.jsonl'));
    const calls: Array<{ label: string; prompt: string; material: Record<string, unknown>; previousSession?: string }> = [];
    let observationsExecuted = 0;
    const run = () => runWorkUnitConstruction({
      projectRoot, frameworkRoot: resolveProbeFrameworkRoot(projectRoot), runDir: fixture.dir, feature: fixture.feature, runId: fixture.runId,
      source, design: '', writeScope: 'src', allowAuthor: !verifyOnly, allowRepair: !verifyOnly, verifyOnly, requestedTools, allowObservation,
      allowedTools: [...allowCompile ? ['compile' as const] : [], ...allowUt ? ['ut' as const] : [], ...allowTesting ? ['testing' as const] : []], history: events,
      emit: fixture.emit,
      invoke: async (label, prompt, material, previousSession) => {
        const answer = answers[calls.length];
        assert(answer, `unexpected ${label} call ${calls.length + 1}`);
        const author = label === 'work-unit-author';
        const session = author ? 'owner-native-session' : 'verifier-native-session';
        if (previousSession) assert.equal(previousSession, session);
        calls.push({ label, prompt, material: { ...material }, previousSession });
        if (answer.sourceAfter !== undefined) {
          assert(author);
          write(path.join(projectRoot, sourceFile), answer.sourceAfter);
        }
        const invokeId = `${label}-i${calls.length}`;
        const request = `phases/${label}/${invokeId}/request-e1.json`;
        const sha256 = write(path.join(fixture.dir, request), JSON.stringify({ invoke_id: invokeId,
          context: { phase: label, feature: fixture.feature, runId: fixture.runId, adapter: 'codex', instruction: prompt,
            workInput: { material: { segments: [material] } } }, write_boundary: { executionRole: author ? 'author' : 'verifier' } }));
        fixture.emit({ type: 'agent_invoke_start', phase: label, invoke_id: invokeId, handoff_request: { path: request, sha256 } });
        fixture.emit({ type: 'agent_invoke_end', phase: label, invoke_id: invokeId, status: 'passed', exit_code: 0,
          provider_session_id: session, readonly_enforced: !author, completion_observed: true });
        const output = JSON.stringify(typeof answer.reply === 'function' ? answer.reply({ ...material }) : answer.reply);
        write(path.join(fixture.dir, path.dirname(request), 'design-result.json'), JSON.stringify({ outcome: { invokeId, ok: true, output } }));
        return { started: true, ok: true, invokeId, output, detail: 'returned', handoff: answer.handoff };
      },
      runTool: async (tool, candidate, invokeId, _inputs, _compileForTesting, _explicitSelection, freshObservation) => {
        if (ordinaryFixture && fixture.tools.has(invokeId)) return fixture.tools.get(invokeId)!;
        if (allowUt && tool.operation === 'ut') {
          if (tool.test_targets?.includes(blockedUtFile)) {
            const original = path.join(workUnitToolDir(projectRoot, fixture.feature, fixture.runId, 'ut', invokeId), 'script-report.json');
            const detail = '所选套件的注册不可执行';
            const sha256 = write(original, JSON.stringify({ checks: [], detail }));
            const observation: WorkUnitToolObservation = { operation: 'ut', invoke_id: invokeId, executed: false, successful: false, detail,
              evidence: [{ path: path.relative(projectRoot, original).split(path.sep).join('/'), sha256 }] };
            const base = { phase: 'ut', work_unit_evidence_tool: 'ut', invoke_id: invokeId, candidate_sha256: candidate };
            fixture.emit({ ...base, type: 'harness_start' });
            fixture.emit({ ...base, type: 'harness_end', work_unit_tool_result: observation });
            return observation;
          }
          const target = tool.test_targets?.[0] ?? utFile;
          const mixed = target === mixedUtFile;
          const passed_tests = [{ suite: 'Records', test: target === alternateUtFile ? 'readsAlternateValue' : 'readsValue' }];
          const failures = mixed ? [{ suite: 'Records', test: 'rejectsInvalidValue', message: 'observed a different value' }] : [];
          if (ordinaryFixture) {
            // Regular fixtures use a fresh report shape. For delivery scope tests, keep exact actual case facts and signed input selection.
            const prior = [...fixture.tools.values()].find(item => item.operation === 'ut' && item.executed && item.binding?.targets.includes(target));
            const error = !!prior && target === utFile && ordinaryFixture === 'supersession';
            if (prior && target === utFile && !error && !freshObservation) return prior;
            const observation = { actual: target === utFile ? 'requested page' : 'wrong page', expected: 'requested page', testPassed: !mixed && !error };
            const nativeSummary = error ? { total: 1, passed: 0, failure: 0, error: 1 } : undefined;
            recordFixtureTool(fixture, invokeId, 'ut', { testResult: { passed_tests: error ? [] : passed_tests, failures, native_summary: nativeSummary }, observation }, !mixed && !error, [target], undefined,
              { tests: [target], originRequest, selection: tool, checks: () => [{ id: 'request_ut_native', status: mixed || error ? 'FAIL' : 'PASS', details: 'fixture actual execution',
                ...(nativeSummary ? { structured: { request_ut_native_summary: nativeSummary } } : {}) }] });
          } else recordFixtureTool(fixture, invokeId, 'ut', { testResult: { passed_tests, failures }, elapsed_ms: calls.length }, !mixed, [target]);
          return fixture.tools.get(invokeId)!;
        }
        if (allowTesting && tool.operation === 'testing') return tool.observe !== undefined
          ? recordObservation(fixture, tool, invokeId, observationStates?.[observationsExecuted++]) : recordDeviceCases(fixture, tool, invokeId);
        assert(allowCompile && tool.operation === 'compile', 'the supplied source originals require no managed execution');
        const previous = [...fixture.tools.values()].find(item => item.operation === 'compile');
        if (previous) return previous;
        recordFixtureTool(fixture, invokeId, 'compile', 'compilation completed', true, [sourceFile]);
        return fixture.tools.get(invokeId)!;
      },
      ...construction,
    });
    const current = () => readWorkUnitCompletion(projectRoot, fixture.feature, fixture.runId);
    const recordOldUt = (withFailure = false) => recordFixtureTool(fixture, 'older-ut', 'ut', {
      testResult: { passed_tests: [{ suite: 'Records', test: 'readsOldValue' }],
        ...(withFailure ? { failures: [{ suite: 'Records', test: 'rejectsInvalidValue', message: 'observed a different value' }] } : {}) },
    }, !withFailure, [sourceFile]);
    await body({ root: projectRoot, run, current, originRequest, events, calls, recordOldUt,
      invalidateOriginal: reference => fs.writeFileSync(path.join(projectRoot, reference), 'expired bytes'), acceptContinuation: (item, impact) => {
      additions.push(item);
      if (impact !== undefined) compared.add(item.source_ref);
      if (Array.isArray(impact)) impacts.push({ source_ref: item.source_ref, affected_expectations: impact });
    } });
  } finally {
    Object.assign(observations, { readIndependentRequestExpectations: original, readIndependentDesignComparison: originalComparison });
    clearFrameworkConfigCache();
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
}

export function runAll() {
  return runUnitCasesAsync([{
    name: 'three identical new observation requests return twice and pause without implicit delivery',
    run: () => {
      const selection = { tools: [{ operation: 'testing', observe: { from: 'current', steps: [] } }] };
      return exercise(async ({ run, calls, events, current }) => {
        const result = await run();
        assert.equal(result.status, 'wait'); assert(result.noProgress, result.detail);
        assert.deepEqual(calls.map(call => call.label), ['work-unit-author', 'work-unit-author', 'work-unit-author']);
        assert(calls.slice(1).every(call => call.prompt.includes('Visible state') && call.prompt.includes('不计测试成绩')));
        assert.equal(new Set(events().filter(event => event.type === 'harness_end' && event.work_unit_tool_result?.observation_only).map(event => event.invoke_id)).size, 3);
        assert(!current()?.completionEligible);
      }, [{ reply: selection }, { reply: selection }, { reply: selection }], false, false, false, true, [], true);
    },
  }, {
    name: 'alternating previously seen observation combinations stops on the existing no-progress boundary',
    run: () => {
      const select = (seconds: number) => ({ tools: [{ operation: 'testing', observe: { from: 'current', steps: [{ wait: { seconds } }] } }] });
      return exercise(async ({ run, calls, events }) => {
        const result = await run();
        assert.equal(result.status, 'wait'); assert(result.noProgress, result.detail);
        assert.equal(calls.length, 4);
        assert.equal(events().filter(event => event.type === 'harness_end' && event.work_unit_tool_result?.observation_only).length, 4);
      }, [0, 1, 0, 1].map(seconds => ({ reply: select(seconds) })), false, false, false, true, [], true);
    },
  }, {
    name: 'repeated combined observation and partial verification pauses only when actual observations and decisions stay unchanged',
    async run() {
      const selection = { tools: [{ operation: 'testing', observe: { from: 'current', steps: [] } }], verify: [0] };
      for (const change of ['none', 'observation', 'decision', 'rejected-locator'] as const) {
        const shouldPause = change === 'none' || change === 'rejected-locator';
        const latestObservation = (material: Record<string, unknown>) => {
          const selected = (material.owner_self_checks as WorkUnitToolObservation[]).find(tool => tool.observation_only)!;
          const tree = selected.observations?.find(ref => ref.path.endsWith('ui-dump.json'));
          assert(tree, 'each new observation reaches this verification');
          return tree.path + '#/tree/attributes/text';
        };
        const verify = (changeDecision = false) => (material: Record<string, unknown>) => {
          const reference = latestObservation(material);
          const result = { ...satisfied(0), evidence: [change === 'rejected-locator' ? reference.replace('#/tree/attributes/text', '#/tree/attributes/missing') : reference] };
          return { results: [changeDecision ? { ...result, status: 'missing_evidence', actual: '现在仍缺打开操作的实际依据。' } : result] };
        };
        const answers: Parameters<typeof exercise>[1] = [
          { reply: selection }, { reply: verify() }, { reply: selection }, { reply: verify() }, { reply: selection }, { reply: verify(change === 'decision') },
          ...(shouldPause ? [] : [{ reply: { deliver: false }, handoff: true }]),
        ];
        await exercise(async ({ run, calls, events, current }) => {
          const outcome = await run();
          assert.equal(outcome.status, shouldPause ? 'wait' : 'handoff', outcome.detail);
          if (shouldPause) assert(outcome.noProgress, outcome.detail);
          const observations = events().filter(event => event.type === 'harness_end' && event.work_unit_tool_result?.observation_only);
          const judgments = events().filter(event => event.type === 'work_unit_evidence');
          assert.equal(observations.length, 3, change);
          assert.equal(judgments.length, 3, change);
          const verifierCalls = calls.filter(call => call.label === 'work-unit-verifier');
          assert.equal(verifierCalls.length, 3, change);
          const refs = verifierCalls.map(call => latestObservation(call.material));
          assert.equal(new Set(refs).size, 3, 'different original locations still go to independent verification');
          const authorCalls = calls.filter(call => call.label === 'work-unit-author');
          assert.deepEqual(authorCalls.map(call => call.material.no_progress), shouldPause ? [0, 0, 1] : [0, 0, 1, 0]);
          const result = current()?.workUnitResults.find(item => item.expectation_number === 0);
          assert.equal(result?.status, change === 'decision' || change === 'rejected-locator' ? 'missing_evidence' : 'satisfied');
          if (change === 'rejected-locator') assert(Object.values(current()?.judgmentIssues ?? {}).flat().some(issue => issue.includes(refs.at(-1)!.split('#')[0])));
          else assert(result?.evidence.includes(refs.at(-1)!), 'the last independent verdict keeps the actual third observation');
        }, answers, false, false, false, true, [], true,
        change === 'observation' ? ['Visible state', 'Visible state', 'New visible state'] : undefined);
      }
    },
  }, {
    name: 'observation combined with compile returns both to the owner before an explicit independent request',
    run: () => {
      const selection = { tools: [{ operation: 'testing', observe: { from: 'current', steps: [] } }, { operation: 'compile' }] };
      return exercise(async ({ run, calls, events, current }) => {
        assert.equal((await run()).status, 'handoff');
        assert.deepEqual(calls.map(call => call.label), ['work-unit-author', 'work-unit-author', 'work-unit-verifier']);
        const handback = calls[1].material.self_checks as WorkUnitToolObservation[];
        assert.deepEqual(handback.map(tool => tool.operation), ['testing', 'compile']);
        assert.equal(handback[0].observation_only, true); assert.equal(handback[0].successful, false);
        assert.match(calls[1].prompt, /Visible state/);
        assert.equal(events().filter(event => event.type === 'harness_end' && event.work_unit_tool_result?.observation_only).length, 1);
        assert.match(calls[2].prompt, /Visible state/);
        assert.equal((await run()).status, 'handoff');
        const verdict = current()?.workUnitResults?.find(result => result.expectation_number === 0);
        assert.equal(verdict?.status, 'satisfied', JSON.stringify(verdict));
        assert(verdict?.evidence.some(file => file.includes('ui-dump.json#/tree/attributes/text')));
        assert(!current()?.completionEligible);
      }, [{ reply: selection }, { reply: { verify: [0] } }, { reply: material => {
        const tree = (material.tools as WorkUnitToolObservation[]).find(tool => tool.observation_only)?.observations?.find(ref => ref.path.endsWith('ui-dump.json'));
        assert(tree);
        return { results: [{ ...satisfied(0), evidence: [tree.path + '#/tree/attributes/text'] }] };
      }, handoff: true }, { reply: { deliver: false }, handoff: true }], true, false, false, true, [], true);
    },
  }, {
    name: 'explicit observation delivery routes its new originals to whole independent verification immediately',
    run: () => exercise(async ({ run, calls }) => {
      assert.equal((await run()).status, 'handoff');
      assert.deepEqual(calls.map(call => call.label), ['work-unit-author', 'work-unit-verifier']);
      const offered = calls[1].material.tools as WorkUnitToolObservation[];
      assert(offered.some(tool => tool.observation_only));
      assert.match(calls[1].prompt, /Visible state/);
      assert.match(calls[1].prompt, /当前候选尚缺必需实际检查：testing/);
    }, [{ reply: { deliver: true, tools: [{ operation: 'testing', observe: { from: 'current', steps: [] } }] } },
      { reply: { results: [satisfied(0), satisfied(1)] }, handoff: true }], false, false, false, true, ['testing'], true),
  }, {
    name: 'an original completed work unit rechecks newly enabled and disabled knowledge on the same candidate without another author',
    run: async () => exercise(async room => {
      assert.equal((await room.run()).status, 'complete');
      const before = room.current();
      const plugin = 'payment-checks';
      const rule = 'Keep the existing recovery result; inspect actual source before accepting.';
      putPlugin(room.root, plugin, { declaration: { bindings: {
        coding: { at: 'feature.before_phase_work@1', kind: 'knowledge', phase: 'coding', ref: 'rule.md', enabled_by_default: true },
        unrelated: { at: 'feature.before_phase_work@1', kind: 'knowledge', phase: 'testing', ref: 'device.md', enabled_by_default: false },
      } }, files: { 'rule.md': rule, 'device.md': 'A different device phase.' } });
      const stale = room.current();
      assert.equal(stale?.completionEligible, false);
      assert.equal(stale?.knowledgeRecheckNeeded, true);
      assert.equal(stale?.candidateSha256, before?.candidateSha256);
      assert.deepEqual(stale?.workUnitResults.map(item => item.status), ['missing_evidence', 'missing_evidence']);
      assert.equal((await room.run()).status, 'complete');
      assert.equal(room.current()?.knowledgeRecheckNeeded, undefined);
      assert.deepEqual(room.calls.map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier']);
      const enabled = readSignedExtensionVerifierKnowledge([room.calls[2].material]);
      assert.equal(enabled?.bindings.find(item => item.id === 'coding')?.resource_sha256, createHash('sha256').update(rule).digest('hex'));
      assert(!enabled?.bindings.some(item => item.id === 'unrelated'));
      const change = (action: 'enable' | 'disable', binding: string) => withExtensionWrite(room.root, resolveProbeFrameworkRoot(room.root), () =>
        changeExtension(action, { projectRoot: room.root, frameworkRoot: resolveProbeFrameworkRoot(room.root), ability: plugin, binding }));
      change('enable', 'unrelated');
      assert.equal(room.current()?.completionEligible, true);
      assert.equal((await room.run()).status, 'complete');
      assert.equal(room.calls.length, 3);
      change('disable', 'coding');
      assert.equal(room.current()?.completionEligible, false);
      assert.equal(room.current()?.candidateSha256, before?.candidateSha256);
      assert.equal((await room.run()).status, 'complete');
      assert.equal(room.calls.length, 4);
      const disabled = readSignedExtensionVerifierKnowledge([room.calls[3].material]);
      assert.equal(disabled?.bindings.find(item => item.id === 'coding')?.selected, false);
      assert.equal(room.current()?.completionEligible, true);
    }, [{ reply: {} }, { reply: { results: [satisfied(0), satisfied(1)] } }, { reply: { results: [satisfied(0), satisfied(1)] } }, { reply: { results: [satisfied(0), satisfied(1)] } }]),
  }, {
    name: 'a recheck judged unrelated keeps the original conclusions with one independent call, no tool, no author, and survives an interruption; an affected read-through is owed again on its own',
    run: () => exercise(async room => {
      assert.equal((await room.run()).status, 'complete');
      const before = room.current()!;
      seedRules(room.root, { payments: 'Only applies to batch reports.' });
      assert.equal(room.current()?.knowledgeRecheckNeeded, true);
      assert.equal((await room.run()).status, 'handoff');
      assert.equal((await room.run()).status, 'complete');
      assert.equal((await room.run()).status, 'complete');
      assert.deepEqual(room.calls.map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier']);
      assert.equal(room.calls[1].material.knowledge_changes, undefined);
      assert(!room.calls[1].prompt.includes('knowledge_changes'));
      const changes = room.calls[2].material.knowledge_changes as ExtensionKnowledgeChange[];
      assert.deepEqual(changes.map(({ source, change, path: file }) => [source, change, file]), [['team-rules:payments', 'added', 'doc/extensions/team-rules/payments.md']]);
      assert.equal(room.events().filter(event => event.type === 'harness_start').length, 0);
      const after = room.current()!;
      assert.deepEqual(after.workUnitResults, before.workUnitResults, 'conclusions and their originals stay exactly as they were');
      assert.equal(after.completionEligible, true);
      assert.deepEqual(after.judgmentIssues ?? {}, {});

      seedRules(room.root, { payments: 'Every module must also keep its reports readable.' });
      assert.equal((await room.run()).status, 'handoff');
      const owed = room.current()!;
      assert.equal(owed.completionEligible, false);
      assert.equal(owed.knowledgeRecheckNeeded, true);
      assert.match(owed.judgmentIssues?.['work-unit-verifier-i4']?.join('\n') ?? '', /知识变化影响整体通读/);
      assert.deepEqual(owed.workUnitResults, before.workUnitResults, 'the promises themselves were found untouched');
      assert.equal((await room.run()).status, 'complete');
      assert.deepEqual(room.calls.slice(3).map(call => call.label), ['work-unit-verifier', 'work-unit-verifier']);
      assert.equal(room.current()?.completionEligible, true);
      assert.deepEqual(room.current()?.workUnitResults, before.workUnitResults);
      assert.equal(room.events().filter(event => event.type === 'harness_start').length, 0);
    }, [{ reply: {} }, { reply: { results: [satisfied(0), satisfied(1)], review: readThrough } }, { reply: { knowledge_changes: [relevance([0])] }, handoff: true },
      { reply: { knowledge_changes: [{ ...relevance([0, 1]), affects_review: true }] } }, { reply: { results: [], review: readThrough }, handoff: true }]),
  }, {
    name: 'an entry no conclusion cited can widen its scope: only the affected promise is judged again and becomes a counterexample',
    run: () => exercise(async room => {
      seedRules(room.root, { recovery: 'Only applies to batch reports.' });
      assert.equal((await room.run()).status, 'complete');
      const before = room.current()!.workUnitResults;
      seedRules(room.root, { recovery: 'Every save must also keep the input when it fails.' });
      assert.equal((await room.run()).status, 'handoff');
      assert.deepEqual(room.calls.map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier', 'work-unit-author']);
      const [change] = room.calls[2].material.knowledge_changes as ExtensionKnowledgeChange[];
      assert.equal(change.change, 'changed');
      assert.equal(change.cited_by, undefined);
      const after = room.current()!;
      assert.deepEqual(after.workUnitResults[0], before[0]);
      assert.equal(after.workUnitResults[1].status, 'counterexample');
      assert.equal(after.knowledgeRecheckNeeded, undefined);
      assert.match(room.calls[3].prompt, /drops the input when saving fails/);
      assert.equal(room.events().filter(event => event.type === 'harness_start').length, 0);
    }, [{ reply: {} }, { reply: { results: [satisfied(0), satisfied(1)] } },
      { reply: { knowledge_changes: [relevance([0], [1])], results: [{ ...satisfied(1), status: 'counterexample', actual: 'drops the input when saving fails', author_action: true }] } },
      { reply: { deliver: false }, handoff: true }]),
  }, {
    name: 'a relevance answer that skips one change keeps nothing and falls back to the whole recheck',
    run: () => exercise(async room => {
      assert.equal((await room.run()).status, 'complete');
      seedRules(room.root, { payments: 'Only applies to batch reports.', recovery: 'Every save must keep the input.' });
      assert.equal((await room.run()).status, 'complete');
      assert.deepEqual(room.calls.map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier', 'work-unit-verifier']);
      assert.equal((room.calls[2].material.knowledge_changes as unknown[]).length, 2);
      assert.equal(room.calls[3].material.knowledge_changes, undefined);
      assert.match(room.calls[3].prompt, /每个变化序号须恰好答一次/);
      assert(room.current()?.workUnitResults.every(result => result.evidence[0].includes('verifier-i4/')));
    }, [{ reply: {} }, { reply: { results: [satisfied(0), satisfied(1)] } }, { reply: { knowledge_changes: [relevance([0])] } },
      { reply: { results: [satisfied(0), satisfied(1)] } }]),
  }, {
    name: 'knowledge added during a real signed independent return retains the old original and rechecks automatically',
    run: async () => {
      let root = '';
      await exercise(async room => {
        root = room.root;
        assert.equal((await room.run()).status, 'complete');
        assert.deepEqual(room.calls.map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier']);
        assert.equal(readSignedExtensionVerifierKnowledge([room.calls[1].material])?.bindings.length, 0);
        assert.equal(readSignedExtensionVerifierKnowledge([room.calls[2].material])?.bindings.some(item => item.id === 'rule' && item.enabled), true);
        assert.deepEqual(room.events().filter(event => event.type === 'work_unit_evidence').map(event => event.invoke_id),
          ['work-unit-verifier-i2', 'work-unit-verifier-i3']);
        assert.equal(room.current()?.completionEligible, true);
      }, [{ reply: {} }, { reply: () => {
        putPlugin(root, 'late-knowledge', { declaration: { bindings: { rule: { at: 'feature.before_phase_work@1', kind: 'knowledge', phase: 'coding', ref: 'rule.md', enabled_by_default: true } } }, files: { 'rule.md': 'Check the actual open/save behavior.' } });
        return { results: [satisfied(0), satisfied(1)] };
      } }, { reply: { results: [satisfied(0), satisfied(1)] } }]);
    },
  }, {
    name: 'ordinary knowledge recheck covers a new locally judged UT receipt across the original promises without repeating execution',
    async run() {
      let room: Parameters<Parameters<typeof exercise>[0]>[0];
      let original: string;
      let candidate: string | undefined;
      const contrary = (number: number) => ({ expectation: number, status: 'counterexample', actual: 'Observed wrong page',
        evidence: [original + '#/observation/actual'], author_action: true });
      await exercise(async currentRoom => {
        room = currentRoom;
        const outcome = await room.run();
        assert.equal(outcome.status, 'handoff', outcome.detail);
        const verifier = room.calls.filter(call => call.label === 'work-unit-verifier');
        assert.deepEqual(verifier.map(call => call.material.expectation_numbers), [[0, 1], [0], [0], [0, 1]]);
        assert.equal(utOriginal(verifier[2].material, alternateUtFile), utOriginal(verifier[3].material, alternateUtFile));
        assert.equal(room.events().filter(event => event.type === 'harness_start').length, 1);
        assert.equal(room.current()?.candidateSha256, candidate);
        assert.deepEqual(room.current()?.workUnitResults.map(result => result.status), ['counterexample', 'counterexample']);
        assert.equal(room.current()?.completionEligible, false);
        assert.match(room.calls.at(-1)!.prompt, /Observed wrong page/);
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { verify: [0] } }, { reply: utSelection(alternateUtFile) },
        { reply: material => {
          original = utOriginal(material, alternateUtFile);
          return { results: [contrary(0)] };
        } },
        { reply: () => {
          candidate = room.current()?.candidateSha256;
          assert.equal(room.current()?.workUnitResults[0].status, 'counterexample');
          putPlugin(room.root, 'new-engineering-knowledge', { declaration: { bindings: {
            rule: { at: 'feature.before_phase_work@1', kind: 'knowledge', phase: 'coding', ref: 'rule.md', enabled_by_default: true },
          } }, files: { 'rule.md': 'Confirm the actual page both operations will reach.' } });
          const stale = room.current()!;
          assert.equal(stale.candidateSha256, candidate);
          assert.equal(stale.knowledgeRecheckNeeded, true);
          assert.equal(stale.workUnitResults[0].status, 'counterexample', 'knowledge changes do not erase the actual previous counterexample');
          return { deliver: true };
        } },
        { reply: material => {
          assert.equal(utOriginal(material, alternateUtFile), original);
          assert(readSignedExtensionVerifierKnowledge([material])?.bindings.some(item => item.id === 'rule' && item.selected));
          return { results: [contrary(0), contrary(1)] };
        } },
        { reply: { deliver: false }, handoff: true },
      ], false, false, true, false, [], false, undefined, {}, true);
    },
  }, {
    name: 'a resumed partial check returns a grounded satisfaction and rejects cross-scope rows before final coverage',
    run: () => exercise(async ({ run, current, calls, events }) => {
      assert.equal((await run()).status, 'handoff');
      assert.equal((await run()).status, 'complete');
      assert.deepEqual(calls.map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-author', 'work-unit-verifier']);
      assert.deepEqual(calls[1].material.expectation_numbers, [0]);
      assert.match(calls[1].prompt, /本次签发范围为局部，原承诺编号 0。/);
      assert.match(calls[1].prompt, /待补证或复核的原编号 0。/);
      assert(!calls[1].prompt.includes('代码通读'));
      assert.deepEqual(calls[3].material.expectation_numbers, [0, 1]);
      assert.match(calls[3].prompt, /本次签发范围为整单，原承诺编号 0、1。最终判词按本次签发编号逐项交回/);
      assert.match(calls[3].prompt, /待补证或复核的原编号 1。/);
      assert.match(calls[3].prompt, /已有当前候选判词 0（满足）。结论仍成立时可沿用有效原件，仍按原编号交回结论。有异议或新事实时按本次依据复核。/);
      assert.match(calls[3].prompt, /代码通读.*本轮没有新的产品变化/);
      assert.deepEqual(calls[3].material.review_files, []);
      assert([calls[1], calls[2], calls[3]].every(call => call.prompt.includes(observations.interpretationGuidance)));
      const returned = calls[2].material.feedback as WorkUnitEvidenceResult[];
      assert.deepEqual(returned.map(row => row.status), ['satisfied', 'missing_evidence']);
      assert.match(calls[2].prompt, /独立预期 0 · 满足[\s\S]*src\/main\/index.ts#L1/);
      assert.match(calls[2].prompt, /"99" 不属于当前工作单元/);
      assert.match(calls[2].prompt, /"00" 须为整数或标准十进制编号字符串/);
      assert.match(calls[2].prompt, /"0\\n" 须为整数或标准十进制编号字符串/);
      assert.equal(current()?.completionEligible, true);
      assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['satisfied', 'satisfied']);
      assert(Object.values(current()?.judgmentIssues ?? {}).flat().includes('本次独立判词漏答的原承诺编号：0。'));
      assert.equal(events().filter(event => event.type === 'work_unit_evidence').length, 2);
    }, [
      { reply: { verify: ['0', 0, '99', '00', '0\n', '+1', '1e0', 1.5] } },
      { reply: { results: [satisfied(0), satisfied(1)] }, handoff: true },
      { reply: { deliver: true } },
      { reply: { results: [satisfied(1)] } },
    ]),
  }, {
    name: 'submission returns the required number omitted by the whole verdict and the original before the owner chooses a follow-up',
    run: () => exercise(async ({ run, current, calls }) => {
      assert.equal((await run()).status, 'handoff');
      assert.deepEqual(calls[3].material.expectation_numbers, [0, 1]);
      assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['satisfied', 'missing_evidence']);
      assert.equal(current()?.completionEligible, false);
      assert.match(calls[4].prompt, /本次独立判词漏答的原承诺编号[^\n]*1/);
      assert.match(calls[4].prompt, /缺证原编号：1。可用 verify:\[编号\] 主动补证或重验，例如 verify:\[1\]/);
      assert.match(calls[4].prompt, /每个候选首次交验时，会根据已有有效证据按需发起本单元的整单核验/);
      assert.match(calls[4].prompt, /已有当前候选的整单判词，且适用检查和未决事项未变时，仅再次交验会沿用已有结论，漏答或缺证的编号继续待核/);
      assert.match(calls[4].prompt, /phases\/work-unit-verifier\/work-unit-verifier-i4\/construction-output\.txt/);
      assert(!calls[4].prompt.includes('反馈：独立预期 0 · 满足'), 'the same fact was already visibly delivered');
      assert.equal((await run()).status, 'complete');
      assert.deepEqual(calls[5].material.expectation_numbers, [1]);
      assert.match(calls[5].prompt, /本次独立判词漏答的原承诺编号[^\n]*1/);
      assert.match(calls[5].prompt, /phases\/work-unit-verifier\/work-unit-verifier-i4\/construction-output\.txt/);
      assert.match(calls[6].prompt, /反馈：独立预期 1 · 满足/);
      assert(!calls[6].prompt.includes('反馈：独立预期 0 · 满足'));
      assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['satisfied', 'satisfied']);
    }, [
      { reply: { verify: [0] } },
      { reply: { results: [satisfied(0)] } },
      { reply: { deliver: true } },
      { reply: { results: [satisfied(0)] } },
      { reply: { verify: [1] }, handoff: true },
      { reply: { results: [satisfied(1)] } },
      { reply: {} },
    ]),
  }, {
    name: 'a verified user supplement reaches the owner and binds the new scoped and whole requests on the same candidate',
    run: () => exercise(async ({ run, current, calls, acceptContinuation }) => {
      assert.equal((await run()).status, 'handoff');
      assert.equal(current()?.completionEligible, true);
      const candidate = calls[2].material.candidate_sha256;
      const sourceRef = 'native:records-fixture#user-supplement';
      const text = '保存时须保留记录值。';
      const sha256 = createHash('sha256').update(text).digest('hex');
      acceptContinuation({ source_ref: sourceRef, text, sha256, continuation: true });
      assert.equal(current()?.completionEligible, false);
      assert.equal((await run()).status, 'handoff');
      assert.equal(current()?.completionEligible, false);
      assert.equal((await run()).status, 'complete');

      assert.deepEqual(calls.map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-author',
        'work-unit-author', 'work-unit-verifier', 'work-unit-author', 'work-unit-verifier']);
      assert.equal(calls[1].material.user_sources, undefined);
      assert(!calls[2].prompt.includes(sourceRef));
      assert.equal(calls[3].previousSession, 'owner-native-session');
      for (const call of calls.slice(3)) {
        assert.equal(call.material.candidate_sha256, candidate);
        assert.deepEqual(call.material.user_sources, [JSON.stringify([sourceRef, sha256])]);
        assert(call.prompt.includes(sourceRef) && call.prompt.includes(text));
      }
      assert.deepEqual(calls[4].material.expectation_numbers, [1]);
      assert.match(calls[4].prompt, /本次签发范围为局部，原承诺编号 1。/);
      assert.equal((calls[5].material.feedback as WorkUnitEvidenceResult[])[0].status, 'satisfied');
      assert.deepEqual(calls[6].material.expectation_numbers, [0, 1]);
      assert.match(calls[6].prompt, /本次签发范围为整单，原承诺编号 0、1。/);
      assert.match(calls[6].prompt, /本次按当前来源逐项交回；未受影响的承诺可沿用实际原件/);
      assert.match(calls[3].prompt, /按新补充作出的整单核验还有编号漏答，可用 verify:"all"/);
    }, [
      { reply: { verify: 'all' } },
      { reply: { results: [satisfied(0), satisfied(1)] } },
      { reply: { deliver: true }, handoff: true },
      { reply: { verify: [1] } },
      { reply: { results: [satisfied(1)] } },
      { reply: { deliver: true }, handoff: true },
      { reply: { results: [satisfied(1), satisfied(0)] } },
    ]),
  }, ...([false, true] as const).map(published => ({
    name: `an explicitly unchanged continuation reuses a whole return ${published ? 'already published' : 'awaiting publication'}`,
    run: () => exercise(async ({ run, current, calls, acceptContinuation, events }) => {
      assert.equal((await run()).status, 'handoff');
      assert.equal(current()?.completionEligible, published);
      const text = published ? '继续做保存记录吧。' : '继续原请求 records-original 吧。';
      acceptContinuation({ source_ref: 'native:records#continue', sha256: createHash('sha256').update(text).digest('hex'), text, continuation: true }, []);
      assert.equal((await run()).status, 'complete');
      assert.equal(calls.length, published ? 3 : 2);
      assert.equal(events().filter(event => event.type === 'work_unit_evidence').length, 1);
      assert.deepEqual(current()?.workUnitResults.map(item => item.status), ['satisfied', 'satisfied']);
    }, published ? [{ reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } }, { reply: { deliver: true }, handoff: true }]
      : [{ reply: { deliver: true } }, { reply: { results: [satisfied(0), satisfied(1)] }, handoff: true }]),
  })), {
    name: 'a compared continuation whose impact was omitted keeps the whole-candidate verification requirement',
    run: () => exercise(async ({ run, current, calls, acceptContinuation }) => {
      assert.equal((await run()).status, 'handoff');
      const text = '请核对保存记录。';
      acceptContinuation({ source_ref: 'native:records#review', sha256: createHash('sha256').update(text).digest('hex'), text, continuation: true }, 'unclassified');
      assert.equal(current()?.completionEligible, false);
      assert.equal((await run()).status, 'complete');
      assert.deepEqual(calls.slice(3).map(call => call.label), ['work-unit-author', 'work-unit-verifier']);
      assert.deepEqual(calls[4].material.expectation_numbers, [0, 1]);
    }, [{ reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } }, { reply: { deliver: true }, handoff: true },
      { reply: { deliver: true } }, { reply: { results: [satisfied(0), satisfied(1)] } }]),
  }, {
    name: 'a numbered continuation refreshes only its affected evidence and retains the other result at whole delivery',
    run: () => exercise(async ({ run, current, calls, acceptContinuation }) => {
      assert.equal((await run()).status, 'handoff');
      const firstEvidence = current()!.workUnitResults[0].evidence;
      const text = '保存记录后重新读回。';
      acceptContinuation({ source_ref: 'native:records#save', sha256: createHash('sha256').update(text).digest('hex'), text, continuation: true }, [1]);
      assert.deepEqual(current()?.workUnitResults.map(item => item.status), ['satisfied', 'missing_evidence']);
      assert.equal((await run()).status, 'complete');
      assert.deepEqual(calls[4].material.expectation_numbers, [0, 1]);
      assert.match(calls[4].prompt, /已有当前候选判词 0（满足）/);
      assert.match(calls[4].prompt, /待补证或复核的原编号 1。/);
      assert.deepEqual(current()?.workUnitResults[0].evidence, firstEvidence);
      assert.deepEqual(current()?.workUnitResults.map(item => item.status), ['satisfied', 'satisfied']);
    }, [{ reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } }, { reply: { deliver: true }, handoff: true },
      { reply: { deliver: true } }, { reply: { results: [satisfied(1)] } }]),
  }, {
    name: 'a set of partial verdicts cannot skip the whole-candidate judgment and read-through',
    run: () => exercise(async ({ run, current, calls }) => {
      assert.equal((await run()).status, 'handoff');
      assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['satisfied', 'satisfied']);
      assert.equal(current()?.completionEligible, false);
      assert(current()?.reasons.some(reason => reason.includes('全部承诺')));
      assert.equal((await run()).status, 'complete');
      assert.deepEqual(calls.filter(call => call.label === 'work-unit-verifier').map(call => call.material.expectation_numbers), [[0], [1], [0, 1]]);
      assert.match(calls.at(-1)!.prompt, /代码通读/);
    }, [
      { reply: { verify: [0] } },
      { reply: { results: [satisfied(0)] } },
      { reply: { verify: [1] } },
      { reply: { results: [satisfied(1)] } },
      { reply: { deliver: true }, handoff: true },
      { reply: { results: [satisfied(0), satisfied(1)] } },
    ]),
  }, ...([true, undefined] as const).map(deliver => ({
    name: deliver ? 'explicit delivery with tools waits for handback and accepts the same returned selection'
      : 'default delivery with tools waits for handback and accepts the same returned selection',
    run: () => {
      const submit = { deliver, tools: [{ operation: 'compile' }] };
      return exercise(async ({ run, current, calls, events }) => {
        assert.equal((await run()).status, 'handoff');
        assert.equal(current()?.completionEligible, false);
        assert.equal((await run()).status, 'complete');
        assert.equal(calls.filter(call => call.label === 'work-unit-author').length, 3);
        assert.match(calls.at(-1)!.prompt, /compilation completed/);
        assert(calls.at(-1)!.prompt.includes(`当前候选 ${calls[2].material.candidate_sha256}。`));
        assert.equal(calls.at(-1)!.previousSession, 'owner-native-session');
        assert.equal(events().filter(event => event.type === 'harness_end' && event.phase === 'compile').length, 1);
        assert.equal(current()?.completionEligible, true);
      }, [
        { reply: { verify: 'all' } },
        { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: submit, handoff: true },
        { reply: submit },
      ], true);
    },
  })), {
    name: 'a resumed self-check returns the new candidate, evidence and refusal without repeating the previous judgment',
    run: () => {
      const oldFinding = 'The original open branch never loads this record. ' + 'Old observation. '.repeat(30).trim();
      return exercise(async ({ run, calls, events }) => {
        assert.equal((await run()).status, 'handoff');
        assert(calls[2].prompt.includes(oldFinding));
        assert.equal((await run()).status, 'handoff');
        const previous = calls[2];
        const returned = calls[3];
        assert.equal(returned.label, 'work-unit-author');
        assert.equal(returned.previousSession, 'owner-native-session');
        assert.notEqual(returned.material.candidate_sha256, previous.material.candidate_sha256);
        assert(returned.prompt.includes(`当前候选 ${returned.material.candidate_sha256}。`));
        assert(!returned.prompt.includes(`当前候选 ${previous.material.candidate_sha256}。`));
        assert(!returned.prompt.includes(oldFinding));
        assert.deepEqual((returned.material.feedback as WorkUnitEvidenceResult[]).map(row => row.status), ['missing_evidence', 'missing_evidence']);
        assert(returned.prompt.includes(source) && returned.prompt.includes('\n\nsrc\n\n'));
        assert.match(returned.prompt, /缺证原编号：0、1/);
        assert.match(returned.prompt, /compilation completed/);
        assert.match(returned.prompt, /该操作不在本次核验范围/);
        assert.match(returned.prompt, /work-unit-author-i3-self-1\/actual\.json/);
        assert.match(returned.prompt, /phases\/work-unit-author\/work-unit-author-i3\/request-e1\.json/);
        const executed = events().filter(event => event.type === 'harness_end' && event.phase === 'compile');
        assert.equal(executed.length, 1);
        assert.equal(executed[0].candidate_sha256, returned.material.candidate_sha256);
        assert.equal(calls.length, 4);
      }, [
        { reply: { verify: [0] } },
        { reply: { results: [{ expectation: 0, status: 'counterexample', actual: oldFinding,
          evidence: [`${sourceFile}#export const open = true;`] }] } },
        { reply: { deliver: false, tools: [{ operation: 'compile' }, { operation: 'ut' }] },
          sourceAfter: 'export const open = false;\nexport const save = true;\n', handoff: true },
        { reply: { deliver: false }, handoff: true },
      ], true);
    },
  }, {
    name: 'the first independent selection distinguishes required UT and device inputs from findings',
    run: () => {
      const deviceCase = { id: 'TC-1', acceptance: ['1'], expected: 'the saved record is visible',
        steps: [{ touch: { by_id: 'open' } }, { touch: { by_id: 'save' } }, { wait_for: { by_id: 'saved' } }] };
      return exercise(async ({ run, current, calls, events }) => {
        assert.equal((await run()).status, 'verified');
        const [selection, verdict] = calls;
        assert.equal(calls.length, 2);
        assert.equal(selection.material.selection, true);
        assert.deepEqual(selection.material.tools, []);
        assert.match(selection.prompt, /当前候选尚缺必需实际检查：ut、testing/);
        assert.match(selection.prompt, /UT 尚缺 test_targets/);
        assert.match(selection.prompt, /真机尚缺 device_plan 或 test_plan/);
        assert.match(selection.prompt, /源码可供定位，不能替代尚未执行的必需检查/);
        assert.doesNotMatch(selection.prompt, /最终返回 JSON/);
        assert.match(verdict.prompt, /本候选的真实工具原件：[\s\S]*case-result\.json[\s\S]*最终返回 JSON/);
        assert.deepEqual(events().filter(event => event.type === 'harness_end').map(event => event.phase).sort(), ['testing', 'ut']);
        assert.equal(current()?.verificationComplete, true);
      }, [
        { reply: { tools: [...utSelection().tools, { operation: 'testing', device_plan: [deviceCase] }] } },
        { reply: material => {
          const device = (material.tools as WorkUnitToolObservation[]).find(tool => tool.operation === 'testing');
          const screen = device?.observations?.find(item => item.path.endsWith('/TC-1/screenshot.png'));
          assert(screen);
          return { results: [{ ...satisfied(0), evidence: [`${utOriginal(material)}#/testResult/passed_tests/0`] },
            { ...satisfied(1), evidence: [screen.path] }] };
        } },
      ], false, true, true, true, ['ut', 'testing']);
    },
  }, {
    name: 'a current required check can be reused without asking for its inputs again or running it',
    run: () => exercise(async ({ run, current, calls, events, recordOldUt }) => {
      recordOldUt();
      assert.equal((await run()).status, 'verified');
      assert.equal(calls.length, 1);
      assert.doesNotMatch(calls[0].prompt, /当前候选尚缺必需实际检查|UT 尚缺 test_targets/);
      assert.match(calls[0].prompt, /当前候选可复用的实跑原件[\s\S]*older-ut/);
      assert.match(calls[0].prompt, /已有实证足以判断时可直接交 results/);
      assert.equal(events().filter(event => event.type === 'harness_end').length, 1);
      assert.equal(current()?.verificationComplete, true);
    }, [
      { reply: material => ({ results: [0, 1].map(expectation => ({ ...satisfied(expectation),
        evidence: [`${utOriginal(material)}#/testResult/passed_tests/0`] })) }) },
    ], false, true, true, false, ['ut']),
  }, {
    name: 'a scoped evidence request keeps the whole request checks out of its choice',
    run: () => exercise(async ({ run, calls, events }) => {
      assert.equal((await run()).status, 'handoff');
      assert.equal(calls.length, 2);
      const selection = calls[1];
      assert.deepEqual(selection.material.expectation_numbers, [0]);
      assert.deepEqual(selection.material.required_operations, ['ut', 'testing']);
      assert.match(selection.prompt, /本次签发范围为局部，原承诺编号 0/);
      assert.match(selection.prompt, /这次只按所请编号取证/);
      assert.doesNotMatch(selection.prompt, /当前候选尚缺必需实际检查|UT 尚缺 test_targets|真机尚缺 device_plan/);
      assert(!events().some(event => event.type === 'harness_start'));
    }, [
      { reply: { verify: [0] } },
      { reply: { results: [satisfied(0)] }, handoff: true },
    ], false, false, true, true, ['ut', 'testing']),
  }, {
    name: 'the choice describes a conclusive failed UT as executed when the device check has yet to run',
    run: () => exercise(async ({ run, calls, recordOldUt }) => {
      recordOldUt(true);
      assert.equal((await run()).status, 'handoff');
      assert.equal(calls.length, 1);
      const [choice] = calls;
      assert.match(choice.prompt, /当前候选尚缺必需实际检查：testing/);
      assert.match(choice.prompt, /必需检查已实跑并有失败：ut。按逐例原件核对失败和已观察的结果，失败不能计作通过/);
      assert.match(choice.prompt, /older-ut[\s\S]*rejectsInvalidValue/);
      assert.doesNotMatch(choice.prompt, /尚缺必需实际检查：ut|UT 尚缺 test_targets/);
      const [ut] = choice.material.tools as WorkUnitToolObservation[];
      assert(ut.executed && !ut.successful && ut.conclusive_failure);
    }, [{ reply: { tools: [] }, handoff: true }], false, true, true, true, ['ut', 'testing']),
  }, {
    name: 'an unavailable required UT remains a gap at the normal no-progress pause without offering impossible inputs',
    run: () => {
      const reason = '当前 profile 未提供可执行的请求级 UT 能力。';
      return exercise(async ({ run, current, calls, events }) => {
        const outcome = await run();
        assert.equal(outcome.status, 'wait', outcome.detail);
        assert.equal(outcome.noProgress, true, outcome.detail);
        assert(outcome.detail.includes(reason), outcome.detail);
        assert.equal(current()?.completionEligible, false);
        assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['satisfied', 'satisfied']);
        assert(calls.some(call => call.label === 'work-unit-verifier' && call.prompt.includes(reason)));
        assert(calls.some(call => call.label === 'work-unit-author' && call.prompt.includes(reason)));
        assert(calls.every(call => !/UT 尚缺 test_targets|最终 JSON 可用 test_targets|"operation":"ut"/.test(call.prompt)));
        assert(!events().some(event => event.type === 'harness_start'));
      }, Array.from({ length: 8 }, () => ({ reply: (material: Record<string, unknown>) => 'required_operations' in material
        ? { results: [satisfied(0), satisfied(1)] } : { deliver: true } })),
      false, false, false, false, ['ut'], false, undefined, { unavailableTools: { ut: reason } });
    },
  }, {
    name: 'an unavailable UT preserves an already recorded conclusive failure on the same candidate',
    run: () => exercise(async ({ run, calls, recordOldUt }) => {
      recordOldUt(true);
      assert.equal((await run()).status, 'handoff');
      const [choice] = calls;
      assert.deepEqual(choice.material.required_operations, ['ut', 'testing']);
      assert.deepEqual(choice.material.available_operations, ['testing']);
      assert.match(choice.prompt, /必需检查已实跑并有失败：ut/);
      assert.match(choice.prompt, /older-ut[\s\S]*rejectsInvalidValue/);
      assert.doesNotMatch(choice.prompt, /UT 尚缺 test_targets|"operation":"ut"/);
      const [ut] = choice.material.tools as WorkUnitToolObservation[];
      assert(ut.executed && !ut.successful && ut.conclusive_failure);
    }, [{ reply: { tools: [] }, handoff: true }], false, true, true, true, ['ut', 'testing'], false, undefined,
    { allowedTools: ['testing'], unavailableTools: { ut: '当前 profile 未提供可执行的请求级 UT 能力。' } }),
  }, {
    name: 'verification-only returns a newly rejected original and ends with the preserved counterexample when it is corrected',
    run: () => exercise(async ({ run, current, calls }) => {
      assert.equal((await run()).status, 'handoff');
      const outcome = await run();
      assert.equal(outcome.status, 'verified');
      assert.match(outcome.detail, /满足 1 项[\s\S]*反例 1 项/);
      assert.deepEqual(calls.map(call => call.label), Array(3).fill('work-unit-verifier'));
      assert.equal(calls[2].previousSession, 'verifier-native-session');
      assert.match(calls[2].prompt, /work-unit-verifier-i2\/construction-output\.txt[\s\S]*独立预期 1 的满足未采信[\s\S]*missing-first\.json/);
      assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['counterexample', 'satisfied']);
      assert.equal(current()?.completionEligible, false);
    }, [
      { reply: { results: [{ ...satisfied(0), status: 'counterexample' },
        { expectation: 1, status: 'missing_evidence', actual: '读回值尚不可核对', evidence: [] }] } },
      { reply: { results: [{ ...satisfied(1), evidence: ['reports/missing-first.json#/observation'] }] } },
      { reply: { results: [satisfied(1)] }, handoff: true },
    ], false, true),
  }, {
    name: 'verification-only stops when the same rejection is repeated with a different citation path',
    run: () => exercise(async ({ run, current, calls }) => {
      const outcome = await run();
      assert.equal(outcome.status, 'wait');
      assert.match(outcome.detail, /反例 1 项[\s\S]*缺证 1 项[\s\S]*missing-later\.json/);
      assert.equal(calls.length, 3);
      assert.match(calls[2].prompt, /work-unit-verifier-i2\/construction-output\.txt[\s\S]*missing-first\.json/);
      assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['counterexample', 'missing_evidence']);
      assert.equal((await run()).status, 'wait');
      assert.equal(calls.length, 3);
    }, [
      { reply: { results: [{ ...satisfied(0), status: 'counterexample' },
        { expectation: 1, status: 'missing_evidence', actual: '读回值尚不可核对', evidence: [] }] } },
      { reply: { results: [{ ...satisfied(1), evidence: ['reports/missing-first.json#/observation'] }] } },
      { reply: { results: [{ ...satisfied(1), evidence: ['reports/missing-later.json#/observation'] }] } },
    ], false, true),
  }, {
    name: 'verification-only returns a different device observation gap and reuses existing originals without another run',
    async run() {
      const testCase = (id: string, entry: string) => ({ id, acceptance: ['1'], expected: 'the save result is visible',
        steps: [{ touch: { by_id: entry } }, { touch: { by_id: 'save' } }, { wait_for: { by_id: 'save-result' } }] });
      const choose = (...device_plan: ReturnType<typeof testCase>[]) => ({ tools: [{ operation: 'testing', device_plan }] });
      const reported = (layout: string, stepsOf: string, indices: number[], frame = 'screenshot.png', ownFrame = false, badLocator?: string) =>
        (material: Record<string, unknown>) => {
          const originals = (material.tools as WorkUnitToolObservation[]).flatMap(tool => tool.observations ?? []);
          const locate = (id: string, name: string) => {
            const found = originals.find(item => item.path.endsWith(`/${id}/${name}`));
            assert(found, `missing signed original ${id}/${name}`);
            return found.path;
          };
          const evidence = [locate(layout, frame), ...indices.map(index => `${locate(stepsOf, 'case-result.json')}#/steps/${index}`)];
          if (ownFrame) evidence.push(locate(stepsOf, 'screenshot.png'));
          if (badLocator) evidence.push(`${locate(stepsOf, 'screenshot.png')}#${badLocator}`);
          return { results: [{ ...satisfied(0), status: 'counterexample' }, { ...satisfied(1), evidence }] };
        };
      for (const pairSameCase of [true, false]) {
        await exercise(async ({ run, current, calls, events }) => {
          const outcome = await run();
          assert.deepEqual(calls.map(call => call.label), Array(5).fill('work-unit-verifier'),
            'the second distinct rejection must reach the original verifier exactly once');
          assert.equal(calls[4].previousSession, 'verifier-native-session');
          assert.match(calls[2].prompt, /work-unit-verifier-i2\/construction-output\.txt[\s\S]*独立预期 1 的满足未采信[\s\S]*TC-1\/case-result\.json#\/steps\/1/);
          assert.match(calls[4].prompt, /work-unit-verifier-i4\/construction-output\.txt[\s\S]*独立预期 1 的满足未采信[\s\S]*TC-3\/case-result\.json#\/steps\/1/);
          const issues = current()?.judgmentIssues;
          const rejection = (invokeId: string) => issues?.[invokeId]?.find(issue => issue.startsWith('独立预期 1')) ?? '';
          assert.match(rejection('work-unit-verifier-i2'), /同例画面采于这些步骤之前/);
          const secondRejection = rejection('work-unit-verifier-i4');
          assert.match(secondRejection, /所引画面来自其它用例/);
          assert.match(secondRejection, /TC-3\/(?:reexport\/)?screenshot\.png/, 'the diagnostic itself points to an already signed same-case frame');
          const executions = events().filter(event => event.type === 'harness_end' && event.phase === 'testing');
          assert.equal(executions.length, 2, 'the existing original can be cited in the next handback without another managed execution');
          assert.equal(new Set(executions.map(event => event.candidate_sha256)).size, 1);
          assert.equal(outcome.status, pairSameCase ? 'verified' : 'wait');
          assert.deepEqual(current()?.workUnitResults.map(row => row.status),
            ['counterexample', pairSameCase ? 'satisfied' : 'missing_evidence']);
          if (pairSameCase) {
            assert(current()?.workUnitResults[1].evidence.some(ref => ref.endsWith('/TC-3/screenshot.png')));
          } else {
            assert.equal((await run()).status, 'wait');
            assert.equal(calls.length, 5, 'changing only the export path and the order or index of cited steps does not reopen the same gap');
          }
        }, [
          { reply: choose(testCase('TC-1', 'open-list')) },
          { reply: reported('TC-1', 'TC-1', [1], 'before-screenshot.png') },
          { reply: choose(testCase('TC-2', 'select-row'), testCase('TC-3', 'open-details')) },
          { reply: reported('TC-2', 'TC-3', [0, 1], undefined, false, 'L1') },
          { reply: reported('TC-2', 'TC-3', pairSameCase ? [0, 1, 2] : [2, 0],
            pairSameCase ? 'screenshot.png' : 'reexport/screenshot.png', pairSameCase, pairSameCase ? undefined : 'L2') },
        ], false, true, false, true);
      }
    },
  }, {
    name: 'an owner-requested local recheck gets one timing and PNG readback issue from the earlier judgment',
    run: () => {
      const locate = (material: Record<string, unknown>, file: string) => {
        const found = (material.tools as WorkUnitToolObservation[]).flatMap(tool => tool.observations ?? [])
          .find(item => item.path.endsWith(`/TC-1/${file}`));
        assert(found, `missing signed original ${file}`);
        return found.path;
      };
      const after = 'screenshot.png';
      const verify = { verify: [1] };
      return exercise(async ({ run, current, calls, events }) => {
        assert.equal((await run()).status, 'handoff');
        const issue = current()?.judgmentIssues?.['work-unit-verifier-i3'] ?? [];
        assert.equal(issue.length, 1, 'the timing gap and auxiliary location form one rejection');
        assert.match(issue[0], /同例画面采于这些步骤之前[\s\S]*screenshot\.png#L1[\s\S]*直接引用图片路径，或在路径后加 #用例号/);
        assert.deepEqual(calls.map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier',
          'work-unit-author', 'work-unit-verifier', 'work-unit-author']);
        const recheck = calls[4];
        assert.deepEqual(recheck.material.expectation_numbers, [1]);
        const feedback = recheck.prompt.split('上次独立判词').at(-1) ?? '';
        assert.match(feedback, /work-unit-verifier-i3\/construction-output\.txt[\s\S]*同例画面采于这些步骤之前[\s\S]*screenshot\.png#L1[\s\S]*#用例号/);
        assert.doesNotMatch(feedback, /实际行号|逐字引用/);
        assert.equal(recheck.prompt.match(/screenshot\.png#L1/g)?.length, 1);
        assert.equal(current()?.workUnitResults[1].status, 'satisfied');
        assert(current()?.workUnitResults[1].evidence.some(ref => ref.endsWith(`/TC-1/${after}#TC-1`)));
        assert.equal(events().filter(event => event.type === 'harness_start' && event.phase === 'testing').length, 1);
      }, [
        { reply: verify },
        { reply: { tools: [{ operation: 'testing', device_plan: [{ id: 'TC-1', acceptance: ['1'], expected: '记录结果可见',
          steps: [{ touch: { by_id: 'record' } }, { touch: { by_id: 'save' } }, { wait_for: { by_id: 'result' } }] }] }] } },
        { reply: material => ({ results: [{ ...satisfied(1), evidence: [
          locate(material, 'before-screenshot.png'), `${locate(material, 'case-result.json')}#/steps/1`, `${locate(material, after)}#L1`,
        ] }] }) },
        { reply: verify },
        { reply: material => ({ results: [{ ...satisfied(1), evidence: [
          `${locate(material, after)}#TC-1`, `${locate(material, 'case-result.json')}#/steps/1`,
        ] }] }) },
        { reply: { deliver: false }, handoff: true },
      ], false, false, false, true);
    },
  }, {
    name: 'verification-only stops when repeated rejected corrections change only the unsupported quotation',
    run: () => {
      const reply = (source_anchor: string) => ({
        results: [{ ...satisfied(0), status: 'counterexample' },
          { expectation: 1, status: 'missing_evidence', actual: '读回值尚不可核对', evidence: [] }],
        corrections: [{ ...promises[1], expectation: 1, source_anchor, reason: '按原请求订正', close_condition: '读回原值时取得实证' }],
      });
      return exercise(async ({ run, current, calls }) => {
        const outcome = await run();
        assert.equal(outcome.status, 'wait');
        assert.equal(calls.length, 2, 'changing the unsupported quote provides no new evidence');
        assert.match(calls[1].prompt, /独立预期 1 的订正未采信[\s\S]*找不到锚点[\s\S]*未出现的引语/);
        assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['counterexample', 'missing_evidence']);
      }, ['未出现的引语', '「未出现的引语」', '未出现的另一段引语', '另一段误引'].map(anchor => ({ reply: reply(anchor) })), false, true);
    },
  }, {
    name: 'verification and delivery retain readable evidence without reopening an unread auxiliary reference',
    async run() {
      for (const verifyOnly of [true, false]) {
        const first = verifyOnly ? 0 : 1;
        await exercise(async ({ run, current, calls, events }) => {
          const outcome = await run();
          assert.equal(outcome.status, verifyOnly ? 'verified' : 'complete');
          assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['satisfied', 'satisfied']);
          assert.equal(calls.length, first + 2);
          const result = current()?.workUnitResults[1];
          assert(result);
          assert.match(result.actual, /引用位置读不回[\s\S]*passed_tests\/4[\s\S]*定位与原件不匹配/);
          assert(result.evidence.includes('src/main/index.ts#L2'));
          if (verifyOnly) {
            assert(outcome.detail.includes(result.actual));
            assert.match(outcome.detail, /原件 .*src\/main\/index.ts#L2/);
          }
          assert.equal(events().filter(event => event.type === 'harness_start' && event.phase === 'ut').length, 1);
          assert.equal(current()?.completionEligible, true);
        }, [...verifyOnly ? [] : [{ reply: {} }],
          { reply: utSelection() },
          { reply: material => ({ results: [satisfied(0), { ...satisfied(1), evidence: [...satisfied(1).evidence,
            `${utOriginal(material)}#/testResult/passed_tests/4`] }] }) },
        ], false, verifyOnly, true);
      }
    },
  }, {
    name: 'same-turn author tools and whole verification use the fresh registered mixed batch without upgrading unavailable results',
    run: () => exercise(async ({ run, current, calls, events, recordOldUt }) => {
      recordOldUt();
      assert.equal((await run()).status, 'handoff');
      assert.deepEqual(calls.map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-author']);
      const issued = calls[1].material;
      assert.deepEqual(issued.expectation_numbers, [0, 1]);
      const tests = issued.tools as WorkUnitToolObservation[];
      assert.deepEqual(tests.map(tool => [tool.invoke_id, tool.executed, tool.successful]), [['work-unit-author-i1-self-1', true, false]]);
      assert((issued.owner_self_checks as WorkUnitToolObservation[]).some(tool => !tool.executed));
      const accepted = current()?.workUnitResults[0];
      assert.equal(accepted?.status, 'satisfied');
      assert(accepted.evidence.includes(`${utOriginal(issued, mixedUtFile)}#/testResult/passed_tests/0`));
      assert.deepEqual(events().filter(event => event.type === 'harness_start' && event.phase === 'ut').map(event => event.invoke_id),
        ['older-ut', 'work-unit-author-i1-self-1', 'work-unit-author-i1-self-2']);
    }, [
      { reply: { verify: 'all', tools: [...utSelection(mixedUtFile).tools, ...utSelection(blockedUtFile).tools] },
        sourceAfter: 'export const open = true;\nexport const save = true;\nexport const updated = true;\n' },
      { reply: material => ({ results: [{ ...satisfied(0), evidence: [`${utOriginal(material, mixedUtFile)}#/testResult/passed_tests/0`] }, satisfied(1)] }) },
      { reply: { deliver: false }, handoff: true },
    ], false, false, true),
  }, {
    name: 'a requested verification returns the readback reason and main evidence to the owner in one round',
    run: () => exercise(async ({ run, current, calls, events }) => {
      assert.equal((await run()).status, 'handoff');
      assert.deepEqual(calls.map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier', 'work-unit-author']);
      const result = current()?.workUnitResults[1];
      assert.equal(result?.status, 'satisfied');
      assert(result.evidence.some(ref => ref.endsWith('/passed_tests/0')));
      const feedback = calls[3].prompt;
      assert.match(feedback, /独立预期 1 · 满足[\s\S]*引用位置读不回[\s\S]*passed_tests\/4[\s\S]*定位与原件不匹配/);
      assert.match(feedback, /原件 .*passed_tests\/0/);
      assert.equal(feedback.match(/passed_tests\/4/g)?.length, 1);
      assert.equal(events().filter(event => event.type === 'harness_start' && event.phase === 'ut').length, 1);
    }, [
      { reply: { verify: 'all' } },
      { reply: utSelection() },
      { reply: material => {
        const original = utOriginal(material);
        return { results: [satisfied(0), { ...satisfied(1), evidence: [
          `${original}#/testResult/passed_tests/0`, `${original}#/testResult/passed_tests/4`,
        ] }] };
      } },
      { reply: { deliver: false }, handoff: true },
    ], false, false, true),
  }, {
    name: 'verification-only passes the failed tool original back when every missing result was marked for the author',
    run: () => exercise(async ({ run, current, calls, events }) => {
      assert.equal((await run()).status, 'verified');
      assert.equal(calls.length, 4);
      assert(calls.every(call => call.label === 'work-unit-verifier'));
      const followup = calls[2];
      assert.match(followup.prompt, /此前未取得可复用原件的操作和实际原因[\s\S]*所选套件的注册不可执行[\s\S]*script-report\.json/);
      assert.match(followup.prompt, /本条缺少实跑值/);
      assert.match(followup.prompt, /本次只有核验授权/);
      assert.deepEqual(followup.material.tools, [], 'an unexecuted result is visible without becoming reusable evidence');
      assert.equal(events().filter(event => event.type === 'harness_start' && event.phase === 'ut').length, 2);
      assert.equal(current()?.verificationComplete, true);
    }, [
      { reply: utSelection(blockedUtFile) },
      { reply: { results: promises.map((_item, expectation) => ({ expectation, status: 'missing_evidence',
        actual: '本条缺少实跑值', evidence: [], author_action: true })) } },
      { reply: utSelection() },
      { reply: material => ({ results: [0, 1].map(expectation => ({ ...satisfied(expectation),
        evidence: [`${utOriginal(material)}#/testResult/passed_tests/0`] })) }) },
    ], false, true, true),
  }, {
    name: 'verification-only keeps author-only gaps without another request when no evidence operation is authorized',
    run: () => exercise(async ({ run, calls }) => {
      const outcome = await run();
      assert.equal(outcome.status, 'wait');
      assert.equal(outcome.waitKind, 'human');
      assert.equal(calls.length, 1);
    }, [{ reply: { results: promises.map((_item, expectation) => ({ expectation, status: 'missing_evidence',
      actual: '只能由获准写入的一方补观察入口', evidence: [], author_action: true })) } }], false, true),
  }, {
    name: 'a locatable nonvisual UT result with a comparison source needs no further independent call',
    run: () => exercise(async ({ run, current, calls, acceptContinuation }) => {
      const sourceRef = 'doc/reference.png';
      acceptContinuation({ source_ref: sourceRef, sha256: createHash('sha256').update('comparison fixture').digest('hex') });
      assert.equal((await run()).status, 'verified');
      assert.equal(calls.length, 2);
      assert.equal(current()?.verificationComplete, true);
      assert.deepEqual(current()?.satisfiedWithoutPostActionScreen?.map(row => row.expectation_number), [0, 1]);
    }, [
      { reply: utSelection() },
      { reply: material => ({ results: [0, 1].map(expectation => ({ ...satisfied(expectation),
        evidence: [`${utOriginal(material)}#/testResult/passed_tests/0`, 'doc/reference.png'] })) }) },
    ], false, true, true, true),
  }, {
    name: 'naturally requested followups disclose verified items without end screens once per recipient and scope',
    run: () => {
      const actual = (material: Record<string, unknown>, number: number) => ({ ...satisfied(number), evidence: [`${utOriginal(material)}#/testResult/passed_tests/0`] });
      return exercise(async ({ run, calls }) => {
        assert.equal((await run()).status, 'complete');
        assert.deepEqual(calls.map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier',
          'work-unit-author', 'work-unit-verifier', 'work-unit-author']);
        assert.match(calls[3].prompt, /未引用动作后画面的已满足原编号：0。/);
        assert.match(calls[4].prompt, /未引用动作后画面的已满足原编号：0。/);
        assert.match(calls[5].prompt, /未引用动作后画面的已满足原编号：1。/);
        assert.doesNotMatch(calls[5].prompt, /未引用动作后画面的已满足原编号：0/);
      }, [
        { reply: { verify: 'all' } }, { reply: utSelection() },
        { reply: material => ({ results: [actual(material, 0),
          { expectation: 1, status: 'missing_evidence', actual: '还缺一项观察', evidence: [] }] }) },
        { reply: { verify: 'all' } }, { reply: material => ({ results: [actual(material, 0), actual(material, 1)] }) },
        { reply: { deliver: true } },
      ], false, false, true, true);
    },
  }, {
    name: 'ordinary delivery returns a new applicable self-check to the independent scope of an earlier whole judgment',
    async run() {
      for (const previous of ['satisfied', 'missing_evidence'] as const) for (const newStatus of ['counterexample', 'satisfied'] as const) {
        const file = newStatus === 'counterexample' ? mixedUtFile : utFile;
        const initial = previous === 'satisfied' ? satisfied(0) : { expectation: 0, status: 'missing_evidence', actual: 'No actual result yet', evidence: [] };
        const answer = (material: Record<string, unknown>) => ({ results: [{ expectation: 0, status: newStatus,
          actual: newStatus === 'counterexample' ? 'Observed wrong page' : 'Observed requested page', evidence: [utOriginal(material, file) + '#/observation/actual'],
          ...(newStatus === 'counterexample' ? { author_action: true } : {}) }, satisfied(1)] });
        await exercise(async ({ run, current, calls, events }) => {
          const result = await run();
          assert.equal(calls.filter(call => call.label === 'work-unit-verifier').length, 2);
          assert.deepEqual(calls[4].material.expectation_numbers, [0, 1]);
          assert.equal((calls[4].material.tools as WorkUnitToolObservation[]).filter(tool => tool.executed).length, 1);
          assert.equal(events().filter(event => event.type === 'harness_start').length, 1);
          assert.equal(current()?.workUnitResults[0]?.status, newStatus);
          if (newStatus === 'satisfied') assert.equal(result.status, 'complete');
          else { assert.equal(result.status, 'handoff'); assert.match(calls[5].prompt, /Observed wrong page/); assert.equal(current()?.completionEligible, false); }
        }, [
          { reply: { verify: 'all' } }, { reply: { results: [initial, satisfied(1)] } },
          { reply: { ...utSelection(file), deliver: false } }, { reply: { deliver: true } }, { reply: answer },
          ...(newStatus === 'counterexample' ? [{ reply: { deliver: false }, handoff: true }] : []),
        ], false, false, true, false, [], false, undefined, {}, true);
      }
    },
  }, {
    name: 'ordinary final delivery sends a new self-check to the scope missed by a later explicit local judgment',
    async run() {
      for (const file of [mixedUtFile, alternateUtFile]) {
        await exercise(async ({ run, calls, current, events }) => {
          const result = await run();
          assert.equal(result.status, 'handoff');
          assert.deepEqual(calls[4].material.expectation_numbers, [1]);
          assert.deepEqual(calls[6].material.expectation_numbers, [0]);
          assert((calls[4].material.tools as WorkUnitToolObservation[]).some(tool => tool.binding?.targets.includes(file)));
          assert((calls[6].material.tools as WorkUnitToolObservation[]).some(tool => tool.binding?.targets.includes(file)));
          assert.equal(events().filter(event => event.type === 'harness_start').length, 1);
          assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['counterexample', 'satisfied']);
          assert(current()?.workUnitResults[1].evidence.some(ref => ref.includes(calls[4].label + '-i5')));
          assert.match(calls[7].prompt, /Observed wrong page/);
        }, [
          { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
          { reply: { ...utSelection(file), deliver: false } }, { reply: { verify: [1] } }, { reply: { results: [satisfied(1)] } },
          { reply: { deliver: true } },
          { reply: material => ({ results: [{ expectation: 0, status: 'counterexample', actual: 'Observed wrong page',
            evidence: [utOriginal(material, file) + '#/observation/actual'], author_action: true }] }) },
          { reply: { deliver: false }, handoff: true },
        ], false, false, true, false, [], false, undefined, {}, true);
      }
    },
  }, ...(['counterexample', 'satisfied'] as const).flatMap(status => [false, true].map(independentlySelected => ({
    name: `ordinary outcome-side feedback delivery supplements a new scoped UT original before signing off (${status}, ${independentlySelected ? 'independent' : 'self-check'})`,
    async run() {
      const construction: Partial<Parameters<typeof runWorkUnitConstruction>[0]> = {};
      const feedback: PublicationFeedback = { feedback_invoke_id: 'publication-review', role: 'verifier', target: 'owner',
        scope_sha256: 'a'.repeat(64), findings: [{ kind: 'counterexample', problem: 'The document needs the actual open behavior',
          evidence: [sourceFile + '#L1'], close_condition: 'Check the requested page' }] };
      const response = { feedback_invoke_id: feedback.feedback_invoke_id, explanation: 'Read the implementation and check the actual page',
        evidence_refs: [sourceFile + '#L1'] };
      const file = status === 'counterexample' ? alternateUtFile : utFile;
      await exercise(async ({ run, calls, current, events }) => {
        assert.equal((await run()).status, 'complete');
        assert(current()?.completionEligible);
        const candidate = current()?.candidateSha256;
        construction.publicationFeedback = feedback;
        const result = await run();
        const verifier = calls.filter(call => call.label === 'work-unit-verifier');
        assert.deepEqual(verifier.map(call => call.material.expectation_numbers), independentlySelected ? [[0, 1], [0], [0], [1]] : [[0, 1], [0], [1]],
          `the feedback-scoped reply returned ${result.status}; another promise must receive the new original before sign-off`);
        assert.equal(utOriginal(verifier.at(-2)!.material, file), utOriginal(verifier.at(-1)!.material, file));
        assert.equal(events().filter(event => event.type === 'harness_start').length, 1);
        assert.equal(current()?.candidateSha256, candidate);
        assert.equal(current()?.workUnitResults[1].status, status);
        if (status === 'counterexample') {
          assert.equal(result.status, 'handoff', result.detail);
          assert.equal(current()?.completionEligible, false);
          assert.match(calls.at(-1)!.prompt, /Observed wrong page/);
        } else {
          assert.equal(result.status, 'complete', result.detail);
          assert.deepEqual(result.publicationResponse, response);
        }
      }, [
        { reply: { deliver: true } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { ...(!independentlySelected ? utSelection(file) : {}), publication_response: response, deliver: true, verify: [0] } },
        ...(independentlySelected ? [{ reply: utSelection(file) }] : []),
        { reply: { results: [satisfied(0)] } },
        { reply: { deliver: true } },
        { reply: material => ({ results: [{ expectation: 1, status, actual: status === 'counterexample' ? 'Observed wrong page' : 'Observed requested page',
          evidence: [utOriginal(material, file) + '#/observation/actual'], ...(status === 'counterexample' ? { author_action: true } : {}) }] }) },
        ...(status === 'counterexample' ? [{ reply: { deliver: false }, handoff: true }] : []),
      ], false, false, true, false, [], false, undefined, construction, true);
    },
  }))), {
    name: 'ordinary outcome-side feedback rechecks a disputed partially judged UT original without requiring that old original in its new selection',
    async run() {
      const construction: Partial<Parameters<typeof runWorkUnitConstruction>[0]> = {};
      const response = { feedback_invoke_id: 'publication-dispute', explanation: 'Check the open and save behavior again',
        evidence_refs: [sourceFile + '#L1'] };
      let disputedOriginal: string;
      await exercise(async ({ run, current, calls, events }) => {
        assert.equal((await run()).status, 'handoff');
        const earlier = calls.filter(call => call.label === 'work-unit-verifier').at(-1)!;
        disputedOriginal = utOriginal(earlier.material, utFile);
        construction.publicationFeedback = { feedback_invoke_id: response.feedback_invoke_id, role: 'verifier', target: 'owner',
          scope_sha256: 'b'.repeat(64), findings: [{ kind: 'counterexample', problem: 'This UT original has not been judged for both promises',
            evidence: [disputedOriginal + '#/observation/actual'], close_condition: 'Obtain a new signed UT execution and judge both promises' }] };
        const outcome = await run();
        assert.equal(outcome.status, 'complete', outcome.detail);
        assert.deepEqual(outcome.publicationResponse, response);
        const verifier = calls.filter(call => call.label === 'work-unit-verifier').slice(-2);
        assert.deepEqual(verifier.map(call => call.material.expectation_numbers), [[0, 1], [0, 1]]);
        assert.notEqual(utOriginal(verifier[1].material, utFile), disputedOriginal);
        assert.equal(events().filter(event => event.type === 'harness_start').length, 2);
        assert(current()?.completionEligible);
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { ...utSelection(utFile), verify: [0] } }, { reply: { results: [satisfied(0)] } },
        { reply: { deliver: false }, handoff: true },
        { reply: { publication_response: response, deliver: true } },
        { reply: material => {
          assert(!(material.tools as WorkUnitToolObservation[]).some(tool => tool.observations?.some(ref => ref.path === disputedOriginal)));
          return utSelection(utFile);
        } },
        { reply: material => {
          const finding = (material.publication_feedback as PublicationFeedback).findings[0];
          assert(finding.evidence.includes(disputedOriginal + '#/observation/actual'));
          return { results: [0, 1].map(expectation => ({ ...satisfied(expectation), evidence: [utOriginal(material, utFile) + '#/observation/actual'] })) };
        } },
      ], false, false, true, false, [], false, undefined, construction, true);
    },
  }, {
    name: 'ordinary outcome-side feedback citing the shared request still offers a newly executed UT counterexample to the verifier',
    async run() {
      const construction: Partial<Parameters<typeof runWorkUnitConstruction>[0]> = {};
      let response: PublicationResponse;
      let newTool: WorkUnitToolObservation;
      let offeredNewOriginal = false;
      await exercise(async ({ run, current, calls, events, originRequest }) => {
        assert.equal((await run()).status, 'complete');
        assert(current()?.completionEligible);
        assert(originRequest);
        const feedback: PublicationFeedback = { feedback_invoke_id: 'publication-original-request', role: 'verifier', target: 'owner',
          scope_sha256: 'c'.repeat(64), findings: [{ kind: 'counterexample', problem: 'Check the original request for the page that save should reach',
            evidence: [originRequest + '#/requirement_sources'], close_condition: 'Observe the requested result' }] };
        response = { feedback_invoke_id: feedback.feedback_invoke_id, explanation: 'Check the actual save result', evidence_refs: [sourceFile + '#L2'] };
        construction.publicationFeedback = feedback;
        const outcome = await run();
        assert(offeredNewOriginal, `the new actual result was omitted from independent judgment; runtime returned ${outcome.status}`);
        assert.equal(outcome.status, 'handoff', outcome.detail);
        assert.equal(current()?.workUnitResults[1].status, 'counterexample');
        assert.equal(current()?.completionEligible, false);
        assert.match(calls.at(-1)!.prompt, /Observed wrong page/);
        assert.equal(events().filter(event => event.type === 'harness_start').length, 1);
        assert(events().some(event => event.type === 'harness_start' && event.invoke_id === newTool.invoke_id
          && 'work_unit_subject' in event && (event.work_unit_subject as { origin_request?: string }).origin_request === originRequest));
      }, [
        { reply: { deliver: true } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: () => ({ ...utSelection(alternateUtFile), publication_response: response }) },
        { reply: material => {
          newTool = (material.self_checks as WorkUnitToolObservation[]).find(tool => tool.binding?.targets.includes(alternateUtFile))!;
          assert(newTool?.executed);
          const finding = construction.publicationFeedback!.findings[0];
          assert(newTool.evidence.some(ref => finding.evidence[0].split('#')[0] === ref.path), 'the fixture must carry the actual shared request in its evidence');
          return { deliver: true };
        } },
        { reply: material => {
          offeredNewOriginal = (material.tools as WorkUnitToolObservation[]).some(tool => tool.invoke_id === newTool.invoke_id);
          return { results: [satisfied(0), offeredNewOriginal ? { expectation: 1, status: 'counterexample', actual: 'Observed wrong page',
            evidence: [utOriginal(material, alternateUtFile) + '#/observation/actual'], author_action: true } : satisfied(1)] };
        } },
        { reply: { deliver: false }, handoff: true },
      ], false, false, true, false, [], false, undefined, construction, true);
    },
  }, {
    name: 'ordinary delivery covers independently selected local originals regardless of who ran the check',
    async run() {
      for (const file of [mixedUtFile, alternateUtFile]) await exercise(async ({ run, calls, current, events }) => {
        const result = await run();
        assert.equal(result.status, 'handoff');
        const verifier = calls.filter(call => call.label === 'work-unit-verifier');
        assert.deepEqual(verifier.map(call => call.material.expectation_numbers), [[0, 1], [1], [1], [0]]);
        assert.deepEqual((verifier[1].material.tools as WorkUnitToolObservation[]), []);
        assert.equal(utOriginal(verifier[2].material, file), utOriginal(verifier[3].material, file));
        assert.equal(events().filter(event => event.type === 'harness_start').length, 1);
        assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['counterexample', 'satisfied']);
        assert.match(calls.at(-1)!.prompt, /Observed wrong page/);
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { verify: [1] } }, { reply: utSelection(file) }, { reply: { results: [satisfied(1)] } },
        { reply: { deliver: true } },
        { reply: material => ({ results: [{ expectation: 0, status: 'counterexample', actual: 'Observed wrong page',
          evidence: [utOriginal(material, file) + '#/observation/actual'], author_action: true }] }) },
        { reply: { deliver: false }, handoff: true },
      ], false, false, true, false, [], false, undefined, {}, true);
    },
  }, {
    name: 'ordinary delivery reuses an independently selected original after both scopes had judgment opportunities',
    async run() {
      await exercise(async ({ run, current, calls, events }) => {
        assert.equal((await run()).status, 'complete');
        const verifier = calls.filter(call => call.label === 'work-unit-verifier');
        assert.deepEqual(verifier.map(call => call.material.expectation_numbers), [[0, 1], [1], [1], [0]]);
        assert.equal(utOriginal(verifier[2].material, utFile), utOriginal(verifier[3].material, utFile));
        assert.equal(events().filter(event => event.type === 'harness_start').length, 1);
        assert(current()?.completionEligible);
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { verify: [1] } }, { reply: utSelection(utFile) }, { reply: { results: [satisfied(1)] } },
        { reply: { ...utSelection(utFile), verify: [0] } },
        { reply: material => ({ results: [{ ...satisfied(0), evidence: [utOriginal(material, utFile) + '#/observation/actual'] }] }) },
        { reply: { deliver: true } },
      ], false, false, true, false, [], false, undefined, {}, true);
    },
  }, {
    name: 'ordinary delivery does not supplement an independently acquired original that no longer reads back',
    async run() {
      await exercise(async ({ run, current, calls, events, invalidateOriginal }) => {
        assert.equal((await run()).status, 'handoff');
        invalidateOriginal(utOriginal(calls[4].material, utFile));
        assert.equal((await run()).status, 'complete');
        assert.deepEqual(calls.filter(call => call.label === 'work-unit-verifier').map(call => call.material.expectation_numbers), [[0, 1], [1], [1]]);
        assert.equal(events().filter(event => event.type === 'harness_start').length, 1);
        assert(current()?.completionEligible);
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { verify: [1] } }, { reply: utSelection(utFile) }, { reply: { results: [satisfied(1)] } },
        { reply: { deliver: true }, handoff: true },
      ], false, false, true, false, [], false, undefined, {}, true);
    },
  }, {
    name: 'ordinary delivery resumes its independent final selection and returns newly acquired feedback before another supplement',
    async run() {
      await exercise(async ({ run, current, calls, events }) => {
        assert.equal((await run()).status, 'handoff');
        assert.deepEqual(calls.filter(call => call.label === 'work-unit-verifier').map(call => call.material.expectation_numbers), [[0, 1], [1], [0], [0]]);
        assert.equal(events().filter(event => event.type === 'harness_start').length, 2);
        assert.equal((await run()).status, 'handoff');
        const feedback = calls.at(-1)!;
        assert.equal(feedback.label, 'work-unit-author');
        assert((feedback.material.tool_feedback as WorkUnitToolObservation[]).some(tool => tool.binding?.targets.includes(alternateUtFile)));
        assert.match(feedback.prompt, /新增实跑原件尚待独立判断的原编号：1/);
        assert.equal(calls.filter(call => call.label === 'work-unit-verifier').length, 4);
        assert.equal((await run()).status, 'complete');
        const verifier = calls.filter(call => call.label === 'work-unit-verifier');
        assert.deepEqual(verifier.map(call => call.material.expectation_numbers), [[0, 1], [1], [0], [0], [1]]);
        assert.equal(utOriginal(verifier[3].material, alternateUtFile), utOriginal(verifier[4].material, alternateUtFile));
        assert.equal(events().filter(event => event.type === 'harness_start').length, 2);
        assert(current()?.completionEligible);
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { ...utSelection(utFile), deliver: false } }, { reply: { verify: [1] } }, { reply: { results: [satisfied(1)] } },
        { reply: { deliver: true } }, { reply: utSelection(alternateUtFile) }, { reply: { results: [satisfied(0)] }, handoff: true },
        { reply: { deliver: true }, handoff: true }, { reply: { results: [satisfied(1)] } },
      ], false, false, true, false, [], false, undefined, {}, true);
    },
  }, {
    name: 'ordinary delivery resumes a second independent selection requested in its first terminal reply',
    async run() {
      await exercise(async ({ run, current, calls, events }) => {
        assert.equal((await run()).status, 'handoff');
        const verifierCalls = () => calls.filter(call => call.label === 'work-unit-verifier');
        assert.deepEqual(verifierCalls().map(call => call.material.expectation_numbers), [[0, 1], [1], [0], [0], [0]]);
        assert.deepEqual(events().filter(event => event.type === 'harness_start').map(event => event.invoke_id), [
          'work-unit-author-i3-self-1', 'work-unit-verifier-i7-tool-1', 'work-unit-verifier-i8-tool-1',
        ]);
        assert(!events().some(event => event.type === 'work_unit_evidence' && event.invoke_id === 'work-unit-verifier-i9'));
        const original = utOriginal(verifierCalls()[4].material, mixedUtFile);
        assert.equal((await run()).status, 'handoff');
        assert.equal(calls.at(-1)!.label, 'work-unit-author', `unexpected scope ${JSON.stringify(calls.at(-1)!.material.expectation_numbers)}`);
        assert.equal(verifierCalls().length, 5);
        assert(events().some(event => event.type === 'work_unit_evidence' && event.invoke_id === 'work-unit-verifier-i9'));
        assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['counterexample', 'satisfied']);
        assert(current()?.workUnitResults[0].evidence.includes(original + '#/observation/actual'));
        assert.match(calls.at(-1)!.prompt, /Observed wrong page in the second actual check/);
        assert.match(calls.at(-1)!.prompt, /新增实跑原件尚待独立判断的原编号：1/);
        assert.equal(events().filter(event => event.type === 'harness_start').length, 3);
        assert.equal((await run()).status, 'handoff');
        assert.deepEqual(verifierCalls().map(call => call.material.expectation_numbers), [[0, 1], [1], [0], [0], [0], [1]]);
        assert.equal(utOriginal(verifierCalls()[5].material, mixedUtFile), original);
        assert.equal(events().filter(event => event.type === 'harness_start').length, 3);
        assert.equal(current()?.workUnitResults[0].status, 'counterexample');
        assert(!current()?.completionEligible);
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { ...utSelection(utFile), deliver: false } }, { reply: { verify: [1] } }, { reply: { results: [satisfied(1)] } },
        { reply: { deliver: true } }, { reply: utSelection(alternateUtFile) }, { reply: utSelection(mixedUtFile) },
        { reply: material => ({ results: [{ expectation: 0, status: 'counterexample', actual: 'Observed wrong page in the second actual check',
          evidence: [utOriginal(material, mixedUtFile) + '#/observation/actual'], author_action: true }] }), handoff: true },
        { reply: { deliver: true }, handoff: true }, { reply: { results: [satisfied(1)] } }, { reply: { deliver: false }, handoff: true },
      ], false, false, true, false, [], false, undefined, {}, true);
    },
  }, {
    name: 'ordinary delivery returns a new actual counterexample before any complementary scope can choose another tool',
    async run() {
      await exercise(async ({ run, current, calls, events }) => {
        assert.equal((await run()).status, 'handoff');
        assert.deepEqual(calls.map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-author', 'work-unit-verifier',
          'work-unit-author', 'work-unit-verifier', 'work-unit-verifier', 'work-unit-author']);
        assert.match(calls[7].prompt, /Observed wrong page/);
        assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['counterexample', 'satisfied']);
        assert(current()?.completionBlocking.some(problem => problem.action === 'repair'));
        assert.equal((calls[7].material.feedback as WorkUnitEvidenceResult[])[0].status, 'counterexample');
        assert.equal(events().filter(event => event.type === 'harness_start').length, 2);
        assert.equal((await run()).status, 'handoff');
        assert.deepEqual(calls.filter(call => call.label === 'work-unit-verifier').map(call => call.material.expectation_numbers), [[0, 1], [1], [0], [0], [1], [1]]);
        assert.equal(calls.at(-1)!.label, 'work-unit-author');
        assert((calls.at(-1)!.material.tool_feedback as WorkUnitToolObservation[]).some(tool => tool.binding?.targets.includes(mixedUtFile)));
        assert.match(calls.at(-1)!.prompt, /新增实跑原件尚待独立判断的原编号：0/);
        assert.equal(events().filter(event => event.type === 'harness_start').length, 3);
        assert.equal(current()?.workUnitResults[0].status, 'counterexample');
        assert(!current()?.completionEligible);
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { ...utSelection(utFile), verify: [1] } }, { reply: { results: [satisfied(1)] } },
        { reply: { deliver: true } }, { reply: utSelection(alternateUtFile) },
        { reply: material => ({ results: [{ expectation: 0, status: 'counterexample', actual: 'Observed wrong page',
          evidence: [utOriginal(material, alternateUtFile) + '#/observation/actual'], author_action: true }] }) },
        { reply: { deliver: true }, handoff: true }, { reply: utSelection(mixedUtFile) },
        { reply: { results: [satisfied(1)] } }, { reply: { deliver: false }, handoff: true },
      ], false, false, true, false, [], false, undefined, {}, true);
    },
  }, {
    name: 'ordinary delivery combines new receipts and resumes a signed selection without another actual run',
    async run() {
      await exercise(async ({ run, current, calls, events }) => {
        assert.equal((await run()).status, 'handoff');
        assert.deepEqual(calls[4].material.expectation_numbers, [0, 1]);
        assert.deepEqual((calls[4].material.tools as WorkUnitToolObservation[]).map(tool => tool.binding?.targets[0]), [utFile, alternateUtFile]);
        assert.equal((await run()).status, 'complete');
        assert.equal(calls.filter(call => call.label === 'work-unit-verifier').length, 2);
        assert.equal(events().filter(event => event.type === 'harness_start').length, 2);
        assert(current()?.completionEligible);
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { tools: [...utSelection(utFile).tools, ...utSelection(alternateUtFile).tools], deliver: true } },
        { reply: { deliver: true } },
        { reply: material => ({ results: [{ ...satisfied(0), evidence: [utOriginal(material, utFile) + '#/observation/actual'] }, satisfied(1)] }), handoff: true },
      ], false, false, true, false, [], false, undefined, {}, true);
    },
  }, {
    name: 'ordinary delivery reuses judgment opportunities from both local scopes without dispatching a third verification',
    async run() {
      await exercise(async ({ run, current, calls, events }) => {
        assert.equal((await run()).status, 'complete');
        assert.deepEqual(calls.filter(call => call.label === 'work-unit-verifier').map(call => call.material.expectation_numbers), [[0, 1], [0], [1]]);
        assert.equal(events().filter(event => event.type === 'harness_start').length, 1);
        assert(current()?.completionEligible);
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { ...utSelection(utFile), deliver: false } }, { reply: { verify: [0] } }, { reply: { results: [satisfied(0)] } },
        { reply: { verify: [1] } }, { reply: { results: [satisfied(1)] } }, { reply: { deliver: true } },
      ], false, false, true, false, [], false, undefined, {}, true);
    },
  }, {
    name: 'ordinary delivery tracks each new receipt across overlapping local judgment scopes',
    async run() {
      await exercise(async ({ run, calls, current, events }) => {
        assert.equal((await run()).status, 'handoff');
        const verifier = calls.filter(call => call.label === 'work-unit-verifier');
        assert.deepEqual(verifier.map(call => call.material.expectation_numbers), [[0, 1], [0], [1], [0]]);
        assert.deepEqual(verifier.slice(1).map(call => (call.material.tools as WorkUnitToolObservation[]).map(tool => tool.binding?.targets[0])),
          [[utFile], [utFile, mixedUtFile], [utFile, mixedUtFile]]);
        assert.equal(events().filter(event => event.type === 'harness_start').length, 2);
        assert.deepEqual(current()?.workUnitResults.map(item => item.status), ['counterexample', 'satisfied']);
        assert.match(calls.at(-1)!.prompt, /Observed wrong page/);
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { ...utSelection(utFile), deliver: false } }, { reply: { verify: [0] } }, { reply: { results: [satisfied(0)] } },
        { reply: { ...utSelection(mixedUtFile), deliver: false } }, { reply: { verify: [1] } }, { reply: { results: [satisfied(1)] } },
        { reply: { deliver: true } }, { reply: material => ({ results: [{ expectation: 0, status: 'counterexample', actual: 'Observed wrong page',
          evidence: [utOriginal(material, mixedUtFile) + '#/observation/actual'], author_action: true }] }) },
        { reply: { deliver: false }, handoff: true },
      ], false, false, true, false, [], false, undefined, {}, true);
    },
  }, {
    name: 'ordinary delivery leaves superseded old successes outside the new judgment scope',
    async run() {
      await exercise(async ({ run, current, calls, events }) => {
        assert.equal((await run()).status, 'complete');
        const verifier = calls.filter(call => call.label === 'work-unit-verifier');
        assert.deepEqual(verifier.map(call => call.material.expectation_numbers), [[0, 1], [0], [0, 1]]);
        assert.deepEqual((verifier[1].material.tools as WorkUnitToolObservation[]).map(tool => tool.successful), [true]);
        assert.deepEqual((verifier[2].material.tools as WorkUnitToolObservation[]).map(tool => tool.successful), [false]);
        assert.equal(events().filter(event => event.type === 'harness_start').length, 2);
        assert(current()?.completionEligible);
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { ...utSelection(utFile), deliver: false } }, { reply: { verify: [0] } }, { reply: { results: [satisfied(0)] } },
        { reply: { ...utSelection(utFile), deliver: false } }, { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { deliver: true } },
      ], false, false, true, false, [], false, undefined, {}, 'supersession');
    },
  }, {
    name: 'ordinary delivery ignores an expired receipt and requires the whole judgment again when the candidate changes',
    async run() {
      for (const changed of [true, false]) await exercise(async ({ run, calls, current, events, invalidateOriginal }) => {
        assert.equal((await run()).status, 'handoff');
        const receipt = (calls[3].material.self_checks as WorkUnitToolObservation[])[0];
        if (!changed) invalidateOriginal(receipt.observations![0].path);
        assert.equal((await run()).status, 'complete');
        const verifier = calls.filter(call => call.label === 'work-unit-verifier');
        assert.equal(verifier.length, changed ? 2 : 1);
        if (changed) {
          assert.deepEqual(verifier[1].material.expectation_numbers, [0, 1]);
          assert.notEqual(verifier[1].material.candidate_sha256, verifier[0].material.candidate_sha256);
          assert(!(verifier[1].material.tools as WorkUnitToolObservation[]).some(tool => tool.invoke_id === receipt.invoke_id));
        }
        assert.equal(events().filter(event => event.type === 'harness_start').length, 1);
        assert(current()?.completionEligible);
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { ...utSelection(utFile), deliver: false } },
        { reply: { deliver: true }, handoff: true, ...(changed ? { sourceAfter: 'export const open = true;\nexport const save = true;\nexport const revised = true;\n' } : {}) },
        ...changed ? [{ reply: { results: [satisfied(0), satisfied(1)] } }] : [],
      ], false, false, true, false, [], false, undefined, {}, true);
    },
  }, {
    name: 'ordinary delivery returns a new rejected counterexample as a correctable gap and can accept its corrected locator',
    async run() {
      const wrongPage = (material: Record<string, unknown>, incorrect = false) => ({ results: [{ expectation: 0, status: 'counterexample',
        actual: 'Actual open reaches the wrong page', new_fact: 'The new consumer check reports the wrong page', author_action: true,
        evidence: [utOriginal(material, alternateUtFile) + (incorrect ? '#/observation/actua' : '#/observation/actual')] },
      ...(incorrect ? [satisfied(1)] : [])] });
      for (const correct of [false, true]) await exercise(async ({ run, current, calls, events }) => {
        assert.equal((await run()).status, 'handoff');
        const original = (calls[4].material.tools as WorkUnitToolObservation[])[0];
        assert.equal(JSON.parse(original.detail).observation.actual, 'wrong page');
        assert.deepEqual(current()?.workUnitResults.map(item => item.status), ['missing_evidence', 'satisfied']);
        assert.equal(current()?.workUnitResults[0].author_action, undefined);
        assert.equal(current()?.completionEligible, false);
        assert.match(calls[5].prompt, /反例未采信/);
        assert.match(calls[5].prompt, /定位与原件不匹配/);
        assert.equal(calls[5].label, 'work-unit-author');
        assert(events().some(event => event.type === 'agent_invoke_end' && event.invoke_id === 'work-unit-author-i6' && event.provider_session_id === 'owner-native-session'));
        const next = await run();
        assert.equal(next.status, correct ? 'handoff' : 'wait');
        assert.equal(calls.filter(call => call.label === 'work-unit-verifier').length, correct ? 3 : 2);
        assert.equal(events().filter(event => event.type === 'harness_start').length, 1);
        assert.equal(current()?.workUnitResults[0].status, correct ? 'counterexample' : 'missing_evidence');
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { ...utSelection(alternateUtFile), deliver: false } }, { reply: { deliver: true } },
        { reply: material => wrongPage(material, true) },
        ...(correct ? [{ reply: { verify: [0] }, handoff: true }, { reply: (material: Record<string, unknown>) => wrongPage(material) }, { reply: { deliver: false }, handoff: true }]
          : [{ reply: { deliver: true }, handoff: true }, { reply: { deliver: true } }, { reply: { deliver: true } }]),
      ], false, false, true, false, [], false, undefined, {}, true);
    },
  }, {
    name: 'ordinary explicit local verification keeps the same unread new counterexample open at later delivery',
    async run() {
      await exercise(async ({ run, current, calls, events }) => {
        assert.equal((await run()).status, 'handoff');
        assert.deepEqual(current()?.workUnitResults.map(item => item.status), ['missing_evidence', 'satisfied']);
        assert.match(calls[5].prompt, /反例未采信/);
        assert.equal(current()?.workUnitResults[0].author_action, undefined);
        assert.equal((await run()).status, 'wait');
        assert.deepEqual(calls.filter(call => call.label === 'work-unit-verifier').map(call => call.material.expectation_numbers), [[0, 1], [0], [1]]);
        assert.equal(events().filter(event => event.type === 'harness_start').length, 1);
        assert.deepEqual(current()?.workUnitResults.map(item => item.status), ['missing_evidence', 'satisfied']);
        assert.equal(current()?.completionEligible, false);
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { ...utSelection(alternateUtFile), deliver: false } }, { reply: { verify: [0] } },
        { reply: material => ({ results: [{ expectation: 0, status: 'counterexample', actual: 'Actual open reaches the wrong page', new_fact: 'The new consumer check reports the wrong page',
          author_action: true, evidence: [utOriginal(material, alternateUtFile) + '#/observation/actua'] }] }) },
        { reply: { deliver: true }, handoff: true },
        { reply: { results: [satisfied(1)] } }, { reply: { deliver: true } }, { reply: { deliver: true } }, { reply: { deliver: true } },
      ], false, false, true, false, [], false, undefined, {}, true);
    },
  }, {
    name: 'ordinary delivery merges a pending challenge with the uncovered scope of the new original',
    async run() {
      for (const correct of [true, false]) {
        const claim = (material: Record<string, unknown>, readable: boolean, whole: boolean) => ({ results: [{ expectation: 0,
          status: 'counterexample', actual: 'Actual open reaches the wrong page', author_action: true,
          evidence: [utOriginal(material, alternateUtFile) + (readable ? '#/observation/actual' : '#/observation/actua')] },
        ...(whole ? [satisfied(1)] : [])] });
        await exercise(async ({ run, calls, current, events }) => {
          assert.equal((await run()).status, 'handoff');
          assert.deepEqual(current()?.pendingChallenges?.map(item => item.expectation), [0]);
          assert.deepEqual(calls[6].material.expectation_numbers, [0, 1]);
          assert.deepEqual((calls[6].material.challenges as Array<{ expectation: number }>).map(item => item.expectation), [0]);
          assert.equal((await run()).status, correct ? 'handoff' : 'wait');
          assert.equal(calls.filter(call => call.label === 'work-unit-verifier').length, 3);
          assert.equal(events().filter(event => event.type === 'harness_start').length, 1);
          assert.deepEqual(current()?.workUnitResults.map(item => item.status), [correct ? 'counterexample' : 'missing_evidence', 'satisfied']);
          assert.deepEqual(current()?.pendingChallenges?.map(item => item.expectation) ?? [], correct ? [] : [0]);
          assert(!current()?.completionEligible);
        }, [
          { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
          { reply: { ...utSelection(alternateUtFile), deliver: false } },
          { reply: material => ({ challenge: [{ expectation: 0, reason: 'The actual result reports the wrong page',
            evidence: [(material.self_checks as WorkUnitToolObservation[])[0].observations![0].path + '#/observation/actual'] }] }) },
          { reply: material => claim(material, false, false) }, { reply: { deliver: true } },
          { reply: material => claim(material, correct, true), handoff: true },
          ...(correct ? [{ reply: { deliver: false }, handoff: true }] : [{ reply: { deliver: true } }, { reply: { deliver: true } }, { reply: { deliver: true } }]),
        ], false, false, true, false, [], false, undefined, {}, true);
      }
    },
  }, {
    name: 'ordinary delivery does not widen a later new-original supplement for a challenge already retried in scope',
    async run() {
      const rejected = (material: Record<string, unknown>, whole = false) => ({ results: [{ expectation: 0, status: 'counterexample',
        actual: 'Actual open reaches the wrong page', evidence: [utOriginal(material, alternateUtFile) + '#/observation/actua'] },
      ...(whole ? [satisfied(1)] : [])] });
      await exercise(async ({ run, calls, current, events }) => {
        assert.equal((await run()).status, 'wait');
        const verifier = calls.filter(call => call.label === 'work-unit-verifier');
        assert.deepEqual(verifier.map(call => call.material.expectation_numbers), [[0, 1], [0], [0, 1], [0], [1]]);
        assert.deepEqual((verifier[2].material.challenges as Array<{ expectation: number }>).map(item => item.expectation), [0]);
        assert.equal(verifier[4].material.challenges, undefined);
        assert.deepEqual(current()?.pendingChallenges?.map(item => item.expectation), [0]);
        assert.deepEqual(current()?.workUnitResults.map(item => item.status), ['missing_evidence', 'satisfied']);
        assert.equal(events().filter(event => event.type === 'harness_start').length, 2);
        assert(!current()?.completionEligible);
      }, [
        { reply: { verify: 'all' } }, { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { ...utSelection(alternateUtFile), deliver: false } },
        { reply: material => ({ challenge: [{ expectation: 0, reason: 'The actual result reports the wrong page',
          evidence: [(material.self_checks as WorkUnitToolObservation[])[0].observations![0].path + '#/observation/actual'] }] }) },
        { reply: material => rejected(material) }, { reply: { deliver: true } }, { reply: material => rejected(material, true) },
        { reply: { ...utSelection(mixedUtFile), verify: [0] } }, { reply: material => rejected(material) },
        { reply: { deliver: true } }, { reply: { results: [satisfied(1)] } },
        { reply: { deliver: true } }, { reply: { deliver: true } }, { reply: { deliver: true } },
      ], false, false, true, false, [], false, undefined, {}, true);
    },
  }, {
    name: 'ordinary delivery does not withdraw satisfaction for an old, nonexistent or expired observation locator',
    async run() {
      for (const unusable of ['old', 'nonexistent', 'expired', 'satisfaction'] as const) {
        let invalidate: (path: string) => void;
        await exercise(async ({ run, current, calls, invalidateOriginal }) => {
          invalidate = invalidateOriginal;
          assert.equal((await run()).status, 'complete');
          assert.deepEqual(current()?.workUnitResults.map(item => item.status), ['satisfied', 'satisfied']);
          assert(current()?.completionEligible);
          assert.equal(calls.filter(call => call.label === 'work-unit-verifier').length, 2);
          assert(current()?.judgmentIssues?.['work-unit-verifier-i5']?.some(issue => issue.includes(unusable === 'satisfaction' ? '满足未采信' : '反例未采信')));
        }, [
          { reply: { verify: 'all', ...utSelection(utFile) } }, { reply: { results: [satisfied(0), satisfied(1)] } },
          { reply: { ...utSelection(alternateUtFile), deliver: false } }, { reply: { deliver: true } },
          { reply: material => {
            const file = utOriginal(material, unusable === 'old' ? utFile : alternateUtFile);
            if (unusable === 'expired') invalidate(file);
            return { results: [{ expectation: 0, status: unusable === 'satisfaction' ? 'satisfied' : 'counterexample',
              actual: 'Claim about the read result', new_fact: 'A stated but unreadable claim',
              evidence: [(unusable === 'nonexistent' ? 'doc/features/nonexistent.json' : file) + '#/observation/actua'] }, satisfied(1)] };
          } },
        ], false, false, true, false, [], false, undefined, {}, true);
      }
    },
  }, {
    name: 'ordinary delivery preserves a grounded judgment when a new reference is unusable and retains a genuine gap',
    async run() {
      for (const oldSatisfied of [true, false]) {
        const missing = { expectation: 0, status: 'missing_evidence', actual: 'Still no proof of open', evidence: [] };
        await exercise(async ({ run, calls, current, events }) => {
          const outcome = await run();
          assert.equal(outcome.status, oldSatisfied ? 'complete' : 'handoff');
          assert.equal(current()?.workUnitResults[0].status, oldSatisfied ? 'satisfied' : 'missing_evidence');
          assert.equal(calls.filter(call => call.label === 'work-unit-verifier').length, 2);
          assert.equal(events().filter(event => event.type === 'harness_start').length, 1);
          if (!oldSatisfied) {
            const repeated = await run();
            assert.equal(repeated.status, 'wait');
            assert.equal(calls.filter(call => call.label === 'work-unit-verifier').length, 2);
            assert.equal(events().filter(event => event.type === 'harness_start').length, 1);
          }
        }, [
          { reply: { verify: 'all' } }, { reply: { results: [oldSatisfied ? satisfied(0) : missing, satisfied(1)] } },
          { reply: { ...utSelection(utFile), deliver: false } }, { reply: { deliver: true } },
          { reply: material => ({ results: [oldSatisfied ? { ...missing, status: 'satisfied', evidence: [utOriginal(material, utFile) + '#/observation/unrecorded'] } : missing, satisfied(1)] }) },
          ...oldSatisfied ? [] : [{ reply: { deliver: true }, handoff: true }, { reply: { deliver: true } }, { reply: { deliver: true } }],
        ], false, false, true, false, [], false, undefined, {}, true);
      }
    },
  }, {
    name: 'ordinary delivery does not redispatch for already judged failures or an unexecuted self-check',
    async run() {
      await exercise(async ({ run, current, calls, events }) => {
        assert.equal((await run()).status, 'complete');
        assert.equal(calls.filter(call => call.label === 'work-unit-verifier').length, 1);
        assert.equal(events().filter(event => event.type === 'harness_end' && event.work_unit_tool_result?.executed).length, 2);
        assert.equal(events().filter(event => event.type === 'harness_end' && !event.work_unit_tool_result?.executed).length, 1);
        assert(current()?.completionEligible);
      }, [
        { reply: { verify: 'all', tools: [...utSelection(utFile).tools, ...utSelection(mixedUtFile).tools] } },
        { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: { ...utSelection(blockedUtFile), deliver: false } }, { reply: { deliver: true } },
      ], false, false, true, false, [], false, undefined, {}, true);
    },
  }, {
    name: 'ordinary observation delivery offers new actual observations after an earlier whole judgment',
    async run() {
      const selected = { tools: [{ operation: 'testing', observe: { from: 'current', steps: [] } }] };
      const observed = (material: Record<string, unknown>) => {
        const original = (material.tools as WorkUnitToolObservation[]).filter(tool => tool.observation_only).at(-1)?.observations?.find(ref => ref.path.endsWith('ui-dump.json'));
        assert(original);
        return { results: [0, 1].map(number => ({ ...satisfied(number), evidence: [original.path + '#/tree/attributes/text'] })) };
      };
      await exercise(async ({ run, calls, events, current }) => {
        assert.equal((await run()).status, 'complete');
        assert.deepEqual(calls.map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-author', 'work-unit-verifier']);
        assert.equal((calls[3].material.tools as WorkUnitToolObservation[]).filter(tool => tool.observation_only).length, 2);
        assert.equal(events().filter(event => event.type === 'harness_start').length, 2);
        assert(current()?.completionEligible);
      }, [
        { reply: { verify: 'all', ...selected } }, { reply: observed },
        { reply: { deliver: true, ...selected } }, { reply: observed },
      ], false, false, false, true, [], true, ['Visible state', 'Changed state'], {}, true);
    },
  }, {
    name: 'a complete optional judgment stays in the investigation until the owner submits it',
    run: () => exercise(async ({ run, current, calls }) => {
      assert.equal((await run()).status, 'handoff');
      assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['satisfied', 'satisfied']);
      assert.equal(current()?.completionEligible, false);
      assert.equal((await run()).status, 'complete');
      assert.equal(calls.filter(call => call.label === 'work-unit-verifier').length, 1);
    }, [
      { reply: { verify: 'all' } },
      { reply: { results: [satisfied(0), satisfied(1)] } },
      { reply: { deliver: false }, handoff: true },
      { reply: {} },
    ]),
  }, {
    name: 'a grounded challenge reaches the verifier and a current independent withdrawal replaces satisfaction',
    run: () => exercise(async ({ run, current, calls }) => {
      assert.equal((await run()).status, 'handoff');
      assert.equal(current()?.completionEligible, false);
      assert.match(calls[3].prompt, /负责人质疑[\s\S]*wrong page[\s\S]*src\/main\/index.ts#L1/);
      assert.equal((await run()).status, 'handoff');
      assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['missing_evidence', 'satisfied']);
      assert.match(calls[4].prompt, /独立预期 0 · 缺证[\s\S]*no page observation/);
    }, [
      { reply: { verify: 'all' } },
      { reply: { results: [satisfied(0), satisfied(1)] } },
      { reply: { challenge: [{ expectation: '0', reason: 'wrong page', evidence: [`${sourceFile}#L1`] }] } },
      { reply: { results: [{ expectation: 0, status: 'missing_evidence', actual: 'no page observation', evidence: [] }] }, handoff: true },
      { reply: { deliver: false }, handoff: true },
    ]),
  }, {
    name: 'repeating the same challenge without new evidence does not dispatch it again',
    run: () => {
      const challenge = { challenge: [{ expectation: 0, reason: 'This appears to skip the open action', evidence: [`${sourceFile}#L1`] }] };
      return exercise(async ({ run, current, calls }) => {
        assert.equal((await run()).status, 'complete');
        assert.deepEqual(calls.filter(call => call.label === 'work-unit-verifier').map(call => call.material.expectation_numbers), [[0, 1], [0]]);
        assert.equal(current()?.pendingChallenges, undefined);
      }, [
        { reply: { verify: 'all' } },
        { reply: { results: [satisfied(0), satisfied(1)] } },
        { reply: challenge },
        { reply: { results: [{ ...satisfied(0), actual: 'The cited code proves that the action is called' }] } },
        { reply: challenge },
        { reply: {} },
      ]);
    },
  }, {
    name: 'fresh independent investigation can overturn a verdict from the same readable original',
    run: () => exercise(async ({ run, current, calls }) => {
      assert.equal((await run()).status, 'handoff');
      assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['counterexample', 'satisfied']);
      assert.match(calls[4].prompt, /反例[\s\S]*only asserts a constant/);
    }, [
      { reply: { verify: 'all' } },
      { reply: { results: [satisfied(0), satisfied(1)] } },
      { reply: { verify: 'all' } },
      { reply: { results: [{ ...satisfied(0), status: 'counterexample', actual: 'The code only asserts a constant and never opens the record',
        new_fact: 'The cited line exports a constant. It performs no open action.' }, satisfied(1)] } },
      { reply: { deliver: false }, handoff: true },
    ]),
  }, {
    name: 'a readable contradiction at the same location withdraws satisfaction without author repair or automatic completion',
    async run() {
      const actual = 'The original line exports open as a boolean. It contains no opening operation.';
      for (const ref of [`${sourceFile}#L1`, `${sourceFile}#L1-L1`]) {
        await exercise(async ({ run, current, calls }) => {
          const outcome = await run();
          const disposition = current();
          assert.deepEqual(disposition?.workUnitResults.map(row => row.status), ['missing_evidence', 'satisfied'], outcome.detail);
          assert.equal(disposition?.completionEligible, false);
          assert.equal(disposition?.verificationComplete, false);
          assert(!disposition?.completionBlocking.some(item => item.action === 'repair'));
          assert(disposition?.workUnitResults[0].actual.includes(actual));
          assert(disposition?.workUnitResults[0].evidence.includes(ref));
          assert.match(calls[4].prompt, /独立预期 0 · 缺证[\s\S]*contains no opening operation/);
          assert.match(calls[4].prompt, /缺少能推翻先前满足结论的新事实/);
          assert.equal(calls[5].label, 'work-unit-verifier');
          assert.equal(outcome.status, 'handoff');
        }, [
          { reply: { verify: 'all' } },
          { reply: { results: [satisfied(0), satisfied(1)] } },
          { reply: { verify: [0] } },
          { reply: { results: [{ expectation: 0, status: 'counterexample', actual, evidence: [ref] }] } },
          { reply: { deliver: true } },
          { reply: {}, handoff: true },
        ]);
      }
    },
  }, {
    name: 'the verifier can resolve a retained contradiction, and the same unsupported reversal stops without more checks',
    async run() {
      const reversal = { ...satisfied(0), status: 'counterexample', actual: 'The original line declares a flag and does not open the record.' };
      for (const resolution of ['fact', 'satisfaction', 'repeated']) {
        const row = resolution === 'fact' ? { ...reversal, new_fact: 'The only expression on this line is a constant initializer.' }
          : resolution === 'satisfaction' ? { ...satisfied(0), actual: 'The independently checked opening path still supports the original finding.' } : reversal;
        const repairing = resolution === 'fact';
        const repeating = resolution === 'repeated';
        await exercise(async ({ run, current, calls }) => {
          const outcome = await run();
          const disposition = current();
          assert.deepEqual(disposition?.workUnitResults.map(item => item.status), [
            repairing ? 'counterexample' : repeating ? 'missing_evidence' : 'satisfied', 'satisfied',
          ], resolution);
          assert.equal(disposition?.completionEligible, !repairing && !repeating, resolution);
          assert.deepEqual(calls.filter(call => call.label === 'work-unit-verifier').map(call => call.material.expectation_numbers),
            [[0, 1], [0], [0, 1]], resolution);
          assert.match(calls[4].prompt, /独立预期 0 · 缺证/);
          assert.equal(disposition?.pendingChallenges, undefined, 'a grounded reversal retained as missing evidence answers the challenge');
          if (repairing) {
            assert.equal(outcome.status, 'handoff');
            assert.match(calls[6].prompt, /独立预期 0 · 反例[\s\S]*constant initializer/);
          } else if (repeating) {
            assert.equal(outcome.status, 'wait', outcome.detail);
            assert.equal(outcome.noProgress, true, outcome.detail);
          } else assert.equal(outcome.status, 'complete', outcome.detail);
        }, [
          { reply: { verify: 'all' } },
          { reply: { results: [satisfied(0), satisfied(1)] } },
          { reply: repeating ? { challenge: [{ expectation: 0, reason: 'The citation appears to be a constant.', evidence: reversal.evidence }] } : { verify: [0] } },
          { reply: { results: [reversal] } },
          { reply: { deliver: true } },
          { reply: { results: [row, satisfied(1)] } },
          { reply: { deliver: true }, handoff: repairing },
          { reply: { deliver: true } },
          { reply: { deliver: true } },
        ]);
      }
    },
  }, {
    name: 'an ungrounded contradiction does not erase a satisfaction or answer an active challenge',
    run: () => exercise(async ({ run, current, calls }) => {
      assert.equal((await run()).status, 'handoff');
      assert.equal(current()?.workUnitResults[0].status, 'satisfied');
      assert.equal(current()?.completionEligible, false);
      assert.deepEqual(current()?.pendingChallenges?.map(item => item.expectation), [0]);
      assert.match(calls[4].prompt, /反例未采信/);
    }, [
      { reply: { verify: 'all' } },
      { reply: { results: [satisfied(0), satisfied(1)] } },
      { reply: { challenge: [{ expectation: 0, reason: 'open path is ignored', evidence: [`${sourceFile}#L1`] }] } },
      { reply: { results: [{ ...satisfied(0), status: 'counterexample', actual: 'opening fails', evidence: [] }] } },
      { reply: { deliver: false }, handoff: true },
    ]),
  }, {
    name: 'a grounded criterion correction uses the original number and stays within the requested subset',
    run: () => exercise(async ({ run, current, calls }) => {
      assert.equal((await run()).status, 'handoff');
      assert.deepEqual(calls[2].material.expectation_numbers, [0]);
      assert.deepEqual(current()?.workUnitResults.map(row => row.expectation.close_condition),
        ['open actually loads the record', promises[1].close_condition]);
      assert.deepEqual(current()?.workUnitResults.map(row => row.status), ['satisfied', 'missing_evidence']);
    }, [
      { reply: { verify: [0] } },
      { reply: { corrections: promises.map((item, expectation) => ({ ...item, expectation, source_anchor: source,
        reason: 'check that the record actually loads', close_condition: `${item.action} actually loads the record` })) } },
      { reply: { results: [satisfied(0)] } },
      { reply: { deliver: false }, handoff: true },
    ]),
  }]);
}
