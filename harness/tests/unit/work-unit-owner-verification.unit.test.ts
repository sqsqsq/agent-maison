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
import { recordFixtureTool, runWorkUnitFixture } from '../utils/work-unit-tool-fixture';
import { runUnitCasesAsync } from '../utils/unit-cases';

const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
const promises = ['open', 'save'].map(action => ({
  source_ref: 'doc/request.md', initial_state: 'record is loaded', action, expected_result: action + ' succeeds',
  close_condition: action + ' reaches the requested page', source_requirements: [action],
}));
const source = 'The requests are to open and save the record.';
const sourceFile = 'src/main/index.ts';
const satisfied = (expectation: number) => ({ expectation, status: 'satisfied', actual: promises[expectation].expected_result,
  evidence: [`${sourceFile}#L${expectation + 1}`] });

function write(file: string, contents: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
  return createHash('sha256').update(contents).digest('hex');
}

async function exercise(body: (room: {
  run(): ReturnType<typeof runWorkUnitConstruction>;
  current(): ReturnType<typeof readWorkUnitCompletion>;
  events(): ReturnType<typeof loadAuthoritativeEvents>;
  calls: Array<{ label: string; prompt: string; material: Record<string, unknown>; previousSession?: string }>;
  acceptContinuation(source: RequestSource, impact?: number[] | 'unclassified'): void;
}) => Promise<void>, answers: Array<{ reply: object; handoff?: boolean; sourceAfter?: string }>, allowCompile = false, verifyOnly = false) {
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
      project_profile: { name: 'generic' }, architecture: { outer_layers: [{ id: 'src', can_depend_on: [], intra_layer_deps: 'dag' }] } }));
    write(path.join(projectRoot, 'build-profile.json5'), JSON.stringify({ modules: [{ name: 'main', srcPath: './src/main' }] }));
    write(path.join(projectRoot, 'doc/request.md'), source);
    write(path.join(projectRoot, sourceFile), 'export const open = true;\nexport const save = true;\n');
    const fixture = runWorkUnitFixture(projectRoot, 'owner-fixture', 'root-1');
    const events = () => loadAuthoritativeEvents(path.join(fixture.dir, 'events.jsonl'));
    const calls: Array<{ label: string; prompt: string; material: Record<string, unknown>; previousSession?: string }> = [];
    const run = () => runWorkUnitConstruction({
      projectRoot, frameworkRoot: resolveProbeFrameworkRoot(projectRoot), runDir: fixture.dir, feature: fixture.feature, runId: fixture.runId,
      source, design: '', writeScope: 'src', allowAuthor: !verifyOnly, allowRepair: !verifyOnly, verifyOnly, requestedTools: [],
      allowedTools: allowCompile ? ['compile'] : [], history: events,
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
        const output = JSON.stringify(answer.reply);
        write(path.join(fixture.dir, path.dirname(request), 'design-result.json'), JSON.stringify({ outcome: { invokeId, ok: true, output } }));
        return { started: true, ok: true, invokeId, output, detail: 'returned', handoff: answer.handoff };
      },
      runTool: async (tool, _candidate, invokeId) => {
        assert(allowCompile && tool.operation === 'compile', 'the supplied source originals require no managed execution');
        const previous = [...fixture.tools.values()].find(item => item.operation === 'compile');
        if (previous) return previous;
        recordFixtureTool(fixture, invokeId, 'compile', 'compilation completed', true, [sourceFile]);
        return fixture.tools.get(invokeId)!;
      },
    });
    const current = () => readWorkUnitCompletion(projectRoot, fixture.feature, fixture.runId);
    await body({ run, current, events, calls, acceptContinuation: (item, impact) => {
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
      assert.match(calls[3].prompt, /代码通读.*本轮没有新的作者改动/);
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
