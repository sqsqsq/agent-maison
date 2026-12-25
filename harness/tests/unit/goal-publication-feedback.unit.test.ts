import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { clearFrameworkConfigCache } from '../../config';
import { loadCanonicalComponentClosure } from '../../scripts/utils/component-closure-path';
import { prepareDesignRequestWithSource } from '../../scripts/utils/automatic-request';
import { prepareGoalModeRun } from '../../scripts/goal-mode-entry';
import { GoalPhaseRuntime, __testing_setInvokeAgent } from '../../scripts/goal-phase-runtime';
import { adapterModelBinding } from '../../scripts/utils/adapter-model';
import { questioningOriginalRef } from '../../scripts/utils/blueprint-questioning';
import { materializeBlueprintReview } from '../../scripts/utils/blueprint-review-materialization';
import { deriveChangeUnitFeatureId } from '../../scripts/utils/change-unit-path';
import { componentBlueprintPath } from '../../scripts/utils/component-blueprint-path';
import { prepareDesignDeliverySource } from '../../scripts/utils/design-delivery-entry';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { isInitialDesignManifest, type GoalRunManifest } from '../../scripts/utils/goal-manifest';
import { initialDesignRequestOptions, projectInitialDesignDelivery } from '../../scripts/utils/initial-design-delivery';
import { readPublicationStatus } from '../../scripts/utils/design-publication';
import { DESIGN_COMPARISON_PHASE, REQUEST_EXPECTATIONS_PHASE, independentRequestSources } from '../../scripts/utils/independent-request-observations';
import { readExecutionRequestOriginal, readSessionExecution } from '../../scripts/utils/session-execution-handoff';
import { captureWorkUnitCandidate, readWorkUnitCompletion, type WorkUnitExpectation } from '../../scripts/utils/work-unit-completion';
import { type CaseResultV1 } from '../../scripts/utils/hylyre-result-protocol';
import { ledgerQuestioningFixture } from '../utils/initial-questioning-fixture';
import { withRuntimeTest } from '../utils/runtime-test-control';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { testCliArgs } from '../utils/test-cli-args';
import { recordFixtureTool, type runWorkUnitFixture } from '../utils/work-unit-tool-fixture';
import { withManagedCompact } from './design-publication.unit.test';
import { assemblyPlan, caseIds, typedAssembly, verified } from './work-unit-completion.unit.test';
import { componentClosureCombination } from '../fixtures/component-blueprint/valid/test/ledger/closure.test';

const frameworkRoot = path.resolve(__dirname, '../../..');
const productFile = 'src/title.ts';
const firstProduct = 'export const title = "最近使用";\nexport const recovery = "PAY AGAIN";\n';
const fixedProduct = 'export const title = "最近使用";\nexport const recovery = "QUERY ORIGINAL";\n';
const publicationBody = '# 已扣款待恢复\n\n继续时只查询原交易，不能再次扣款。\n';
const publicationAuthor = 'design-publication-author';
const publicationVerifier = 'design-publication-verifier';
const constructionAuthor = 'work-unit-author';
const constructionVerifier = 'work-unit-verifier';
const problem = '恢复动作存在再次扣款风险';
const closeCondition = '超时恢复只查询原交易号，禁止再次付款';
const finding = { kind: 'counterexample', problem, evidence: [`${productFile}#L2`], close_condition: closeCondition };
const explanation = '已核恢复动作使用原交易号查询接口，不重新发起支付。';
const paymentContract = 'doc/recovery-interface.json';

function write(root: string, relative: string, bytes: string) {
  const file = path.resolve(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes, 'utf8');
}

function read(root: string, relative: string) {
  return fs.readFileSync(path.resolve(root, relative), 'utf8');
}

type Scenario = 'repair' | 'clarify' | 'design' | 'no-progress' | 'direct-response' | 'direct-response-micro' | 'repeat-after-response' | 'same-sid';

function workUnit(root: string, manifest: GoalRunManifest, direct = false): ReturnType<typeof runWorkUnitFixture> {
  const { feature, run_id: runId } = manifest;
  const dir = path.resolve(root, manifest.report_dir);
  const emit = (event: Record<string, unknown>) => fs.appendFileSync(path.join(dir, 'events.jsonl'), JSON.stringify({
    ts: new Date().toISOString(), run_id: runId, ...event,
  }) + '\n');
  emit({ type: 'run_start' });
  emit({ type: 'work_unit_start', phase: constructionAuthor, ...(direct ? { completion_target: 'direct', required_operations: ['compile'] } : {}) });
  return { root, dir, feature, runId, emit, tools: new Map() };
}

function priorAuthor(unit: ReturnType<typeof workUnit>, manifest: GoalRunManifest) {
  const id = 'prior-original-owner';
  const directory = `phases/${constructionAuthor}/${id}`;
  const reference = `${directory}/request-e1.json`;
  const candidate = captureWorkUnitCandidate(unit.root, unit.feature, unit.runId);
  const bytes = JSON.stringify({ invoke_id: id, context: { feature: unit.feature, runId: unit.runId, runDir: unit.dir,
    phase: constructionAuthor, adapter: manifest.adapter, adapterModel: adapterModelBinding(manifest.adapter_model_pin), attemptId: id, projectRoot: unit.root, frameworkRoot,
    reportDir: path.relative(unit.root, unit.dir).split(path.sep).join('/'), owner: { run_id: unit.runId, owner_id: 'fixture-owner', epoch: 1, kind: 'process' },
    workInput: { material: { segments: [{ candidate_sha256: candidate, feedback: [], no_progress: 0, decisions: '' }] } } },
    write_boundary: { executionRole: 'author' } });
  write(unit.root, path.join(unit.dir, reference), bytes);
  unit.emit({ type: 'agent_invoke_start', phase: constructionAuthor, invoke_id: id,
    handoff_request: { path: reference, sha256: createHash('sha256').update(bytes).digest('hex') } });
  write(unit.root, path.join(unit.dir, directory, 'design-result.json'), JSON.stringify({ outcome: { ok: true, invokeId: id, output: '{"deliver":true}' } }));
  unit.emit({ type: 'agent_invoke_end', phase: constructionAuthor, invoke_id: id, status: 'passed', exit_code: 0,
    completion_observed: true, provider_session_id: 'prior-original-owner-native' });
}

async function managedFeedback(scenario: Scenario, transport: 'process' | 'session') {
  const designOnly = scenario === 'design';
  const micro = scenario === 'direct-response-micro';
  const directResponse = scenario === 'direct-response' || micro;
  const repeatedQuestion = scenario === 'repeat-after-response';
  const sameSid = scenario === 'same-sid';
  const productRepair = scenario === 'repair' || directResponse;
  const priorComplete = scenario === 'clarify' || directResponse || repeatedQuestion || sameSid;
  const requirement = micro ? '开发 DEMO-8，将 src/title.ts 改为恢复只查原交易，禁止再次付款。交付本地 Story，要求独立审读。不上传。跳过单测。明确排除真机。'
    : designOnly
    ? '用单号 DEMO-42 只做设计。交付本地 Story，要求独立审读。不上传。禁止再次付款。'
    : `开发 DEMO-42，使入口显示最近使用，恢复动作只查询原交易号，禁止再次付款。交付 Story，要求独立审读。${sameSid ? '归档到同一单 DEMO-42。' : '仅本地，不上传。Story 审读期间可以先编码。'}跳过编译。跳过单测。明确排除真机。`;
  const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
  const originalInvoke = native.invokeAgentHeadless;
  const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
  const originalExpectations = observations.readIndependentRequestExpectations;
  const originalComparison = observations.readIndependentDesignComparison;
  await withManagedCompact(requirement, async ({ root, manifest, run, events, ticket }) => {
    const runDir = path.resolve(root, manifest.report_dir);
    const requestFile = initialDesignRequestOptions(root, frameworkRoot, manifest).requestFile;
    const publication = path.posix.join(path.posix.dirname(requestFile), 'publication.json');
    const blueprint = componentBlueprintPath(root, manifest.feature);
    const originalBlueprint = micro ? undefined : read(root, blueprint);
    const initialProduct = productRepair || scenario === 'no-progress' ? firstProduct : fixedProduct;
    const responseRef = scenario === 'clarify' || designOnly || repeatedQuestion ? `${paymentContract}#/retry_recovery` : `${productFile}#L2`;
    if (scenario === 'clarify' || designOnly || directResponse || repeatedQuestion) write(root, paymentContract,
      JSON.stringify({ retry_recovery: { method: 'queryOriginalTransaction', initiates_payment: false } }));
    const actualFinding = { ...finding, evidence: [...new Set([...finding.evidence, responseRef])] };
    if (designOnly) write(root, productFile, initialProduct);
    const expected = { source_ref: independentRequestSources(root, manifest)[0]!.source_ref,
      initial_state: '交易已扣款，入口待恢复', action: '点击恢复入口', expected_result: '入口显示最近使用，恢复只查询原交易', close_condition: closeCondition };
    let feedbackInvokeId: string | undefined;
    let closureCandidate: string | undefined;
    let document: string | undefined;
    const calls: Array<{ phase: string; id: string }> = [];
    const feedbackAuthors: string[] = [];
    const checksAfterFeedback: string[] = [];
    let publicationWrites = 0, publicationReviews = 0;
    let outsideResponse: { feedback_invoke_id: string; explanation: string; evidence_refs: string[] } | undefined;
    const outsideEvidence = path.posix.join(path.posix.dirname(requestFile), 'recovery-confirmation.json');
    const responseOriginal = () => repeatedQuestion && outsideResponse ? outsideEvidence + '#/initiates_payment' : responseRef;
    const responseExplanation = () => repeatedQuestion && outsideResponse ? `${explanation} 已追加本次接口确认原件。` : explanation;
    const prepareHistory = () => {
      if (designOnly) return;
      if (micro) {
        write(root, productFile, initialProduct);
        const previous = workUnit(root, manifest, true);
        priorAuthor(previous, manifest);
        recordFixtureTool(previous, 'prior-compile', 'compile', 'previous compiler passed', true, [productFile], undefined, { checks: () => [] });
        assert.equal(readWorkUnitCompletion(root, manifest.feature, manifest.run_id)?.completionEligible, true);
        return;
      }
      // The request and construction were already evaluated before publication closeout. Reuse this prior fixture while
      // exercising every invocation after the feedback via the actual runtime/attended entry.
      Object.assign(observations, {
        readIndependentRequestExpectations: () => ({ items: [expected], sources: [], interpretations: [], invokeId: 'prior-expectations', providerSessionId: 'prior-independent' }),
        readIndependentDesignComparison: () => ({ ownership: [], findings: [], matchesCurrentDesign: true }),
      });
      const projection = materializeBlueprintReview(root, manifest.feature, {}, { requireTrustedSources: true });
      assert.notEqual(projection.status, 'failed', projection.reason);
      if (priorComplete) {
        write(root, productFile, initialProduct);
        const previous = workUnit(root, manifest);
        priorAuthor(previous, manifest);
        verified(previous, 'prior-verdict', [{ expectation: expected, status: 'satisfied', actual: '入口显示最近使用的观察已完成', evidence: [`${productFile}#L1-L2`] }], [],
          { nativeContext: { adapter: manifest.adapter!, adapterModel: adapterModelBinding(manifest.adapter_model_pin) } });
        assert.equal(readWorkUnitCompletion(root, manifest.feature, manifest.run_id)?.completionEligible, true);
      }
    };

    const invoke: typeof originalInvoke = async (plan, _cwd, options) => {
      const signed = readExecutionRequestOriginal(runDir);
      assert(signed, 'the actual execution must have signed material');
      const { request } = signed;
      const { phase, instruction, workInput } = request.context;
      const id = request.invoke_id;
      calls.push({ phase, id });
      assert(calls.length < 22, `publication feedback loop did not settle: ${calls.map(call => call.phase).join(', ')}`);
      options?.beforeSpawn?.();
      let reply: unknown;
      if (phase === REQUEST_EXPECTATIONS_PHASE) {
        reply = { interpretations: [], items: [expected] };
      } else if (phase === DESIGN_COMPARISON_PHASE) {
        reply = { ownership: [], findings: [] };
      } else if (phase === constructionAuthor && !feedbackInvokeId) {
        assert(!designOnly);
        assert(!priorComplete, 'the accepted prior engineering work was rerun before any actual feedback');
        write(root, productFile, initialProduct);
        reply = { deliver: true };
      } else if (phase === constructionAuthor || designOnly && /^(?:initial-design|design-repair)-author$/.test(phase)) {
        assert(feedbackInvokeId, 'owner was dispatched before the actual publication returned');
        assert.match(instruction ?? '', new RegExp(problem));
        assert.match(instruction ?? '', new RegExp(closeCondition));
        const material = workInput?.material.segments.find(segment => segment && typeof segment === 'object' && 'publication_feedback' in segment) as
          { publication_feedback: { feedback_invoke_id: string; findings: unknown[]; response?: typeof outsideResponse } } | undefined;
        assert.equal(material?.publication_feedback.feedback_invoke_id, feedbackInvokeId);
        assert.deepEqual(material?.publication_feedback.findings, [actualFinding]);
        if (micro) assert(!(instruction ?? '').includes('独立预期 0'), 'a micro request acquired a fabricated acceptance index');
        assert.equal(request.write_boundary?.executionRole, 'author');
        if (designOnly) assert.deepEqual(request.write_boundary?.domains, [], 'design inquiry acquired a write domain');
        if (scenario === 'clarify' || designOnly) assert.equal(JSON.parse(read(root, paymentContract)).retry_recovery.initiates_payment, false);
        feedbackAuthors.push(id);
        if (directResponse && !outsideResponse) {
          const raw = JSON.stringify({ type: 'result', subtype: 'error', result: '原施工作者暂不可用', session_id: `native-${phase}` }) + '\n';
          write(root, path.join(runDir, path.dirname(signed.reference.path), 'agent-events.jsonl'), raw);
          return { exitCode: 1, stdout: raw, stderr: '', command: plan.label, completion_observed: false, provider_session_id: `native-${phase}` };
        }
        if (outsideResponse) assert.deepEqual(material?.publication_feedback.response, outsideResponse, 'the external explanation was not delivered to the existing owner');
        if (repeatedQuestion && !outsideResponse) assert.equal(feedbackAuthors.length, 1, 'the same unanswered Story question re-entered the owner');
        if (productRepair) write(root, productFile, fixedProduct);
        reply = scenario === 'no-progress' ? {} : {
          ...(designOnly ? {} : { deliver: true }),
          ...(scenario === 'repair' ? { verify: [0] } : {}),
          publication_response: { feedback_invoke_id: feedbackInvokeId, explanation: responseExplanation(), evidence_refs: [responseOriginal()] },
        };
      } else if (phase === constructionVerifier) {
        assert(!designOnly);
        assert(!micro, 'a micro request was incorrectly escalated to numbered independent expectations');
        assert.equal(request.write_boundary?.executionRole, 'verifier');
        if (feedbackInvokeId) {
          assert(feedbackAuthors.length > 0, 'independent recheck ran before original owner received the feedback');
          assert.match(JSON.stringify(workInput?.material), new RegExp(feedbackInvokeId));
          checksAfterFeedback.push(id);
          assert.equal(read(root, productFile), scenario === 'no-progress' ? firstProduct : fixedProduct);
        }
        reply = { results: [{ status: feedbackInvokeId && scenario === 'no-progress' ? 'counterexample' : 'satisfied', expectation: 0,
          actual: feedbackInvokeId ? scenario === 'no-progress' ? problem : explanation : '入口显示最近使用的观察已完成', evidence: [`${productFile}#L1-L2`] }] };
      } else if (phase === publicationAuthor) {
        publicationWrites++;
        assert.equal(request.write_boundary?.executionRole, 'author');
        document = request.write_boundary?.domains.find(domain => domain.path.endsWith('/AR/story.md'))?.path;
        assert(document);
        assert(!fs.existsSync(ticket), 'draft/feedback cannot authorize remote writes');
        if (publicationWrites === 1) {
          if (!designOnly) {
            assert.equal(readWorkUnitCompletion(root, manifest.feature, manifest.run_id)?.completionEligible, true,
              'regression requires actual prior engineering completion');
          }
          closureCandidate = captureWorkUnitCandidate(root, manifest.feature, manifest.run_id);
          write(root, document, publicationBody);
          if (scenario === 'repair' || sameSid) reply = { status: 'ready' }; // Exercise the actual whole-story review.
          else {
            feedbackInvokeId = id;
            reply = { status: 'needs_owner', findings: [actualFinding] }; // Retain the half-written story.
          }
        } else if (!feedbackInvokeId) {
          assert.match(instruction ?? '', new RegExp(problem));
          feedbackInvokeId = id;
          reply = { status: 'needs_owner', findings: [actualFinding] };
        } else {
          assert(feedbackAuthors.length > 0, 'the story resumed before its question reached the original owner');
          if (scenario === 'no-progress' || repeatedQuestion && !outsideResponse) {
            feedbackInvokeId = id;
            reply = { status: 'needs_owner', findings: [actualFinding] };
          } else {
            assert.match(instruction ?? '', new RegExp(explanation));
            assert((instruction ?? '').includes(responseOriginal()), 'the actual response original was not given to the story author');
            assert.equal(read(root, document), publicationBody, 'a retained same-task story was discarded');
            assert.equal(read(root, productFile), fixedProduct);
            reply = { status: 'ready' };
          }
        }
      } else if (phase === publicationVerifier) {
        publicationReviews++;
        assert(document);
        assert.equal(request.write_boundary?.executionRole, 'verifier');
        assert.deepEqual(request.write_boundary?.domains, []);
        assert.equal(read(root, document), publicationBody);
        assert(!fs.existsSync(ticket));
        if (sameSid) reply = { status: 'ready', findings: [] };
        else if (scenario === 'repair' && publicationReviews === 1) reply = { status: 'needs_owner', findings: [actualFinding] };
        else {
          assert(feedbackAuthors.length > 0);
          assert.match(instruction ?? '', new RegExp(explanation));
          assert.equal(read(root, productFile), fixedProduct);
          reply = { status: 'ready', findings: [] };
        }
      } else assert.fail(`unexpected ${phase}: ${instruction}`);
      const sid = `native-${sameSid && phase === publicationVerifier ? publicationAuthor : phase}`;
      const raw = JSON.stringify({ type: 'result', subtype: 'success', result: JSON.stringify(reply), session_id: sid }) + '\n';
      write(root, path.join(runDir, path.dirname(signed.reference.path), 'agent-events.jsonl'), raw);
      return { exitCode: 0, stdout: raw, stderr: '', command: plan.label, provider_session_id: sid, completion_observed: true,
        readonly_enforced: request.write_boundary?.executionRole === 'verifier' };
    };

    try {
      prepareHistory();
      if (transport === 'process') {
        __testing_setInvokeAgent(invoke);
        const continueGoal = () => withRuntimeTest({ root }, () => new GoalPhaseRuntime({ args: ['--project-root', root, '--framework-root', frameworkRoot,
          '--feature', manifest.feature, '--resume', manifest.run_id, '--foreground-ok'] }).run());
        let code = await continueGoal();
        if (directResponse || repeatedQuestion) {
          assert.equal(code, 1, JSON.stringify(events().slice(-3)));
          const waiting = JSON.parse(read(root, publication));
          assert.equal(waiting.feedback.feedback_invoke_id, feedbackInvokeId);
          if (repeatedQuestion) {
            assert.notEqual(waiting.feedback.response?.feedback_invoke_id, feedbackInvokeId, 'the old answer was relabeled as the current answer');
            const priorCount = feedbackAuthors.length;
            assert.equal(await continueGoal(), 1, 'resuming unchanged feedback must preserve the actual pending problem');
            assert.equal(feedbackAuthors.length, priorCount, 'resuming the same question unnecessarily dispatched the owner');
          }
          assert(feedbackInvokeId);
          write(root, outsideEvidence, JSON.stringify({ method: 'queryOriginalTransaction', initiates_payment: false, checked: 'confirmed against the original transaction' }));
          outsideResponse = { feedback_invoke_id: feedbackInvokeId, explanation: '外部补充已核对准确的原交易查询接口。', evidence_refs: [outsideEvidence + '#/initiates_payment'] };
          const before = calls.length;
          const originalLedger = read(root, path.join(runDir, 'events.jsonl'));
          const cliEntry = path.join(frameworkRoot, 'harness/scripts/check-component-blueprint.ts');
          const wrapper = path.join(runDir, 'fixture-direct-publication.cjs');
          write(root, wrapper, `const entry = ${JSON.stringify(cliEntry)};\n`
            + `require(${JSON.stringify(path.join(frameworkRoot, 'harness/scripts/utils/agent-invoke.ts'))}).invokeAgentHeadless = async () => { throw new Error('direct continuation of an existing Goal must not start a native worker'); };\n`
            + 'process.argv[1] = entry; require("node:module")._load(entry, null, true);\n');
          const cli = spawnSync(process.execPath, [...testCliArgs(wrapper),
            '--project-root', root, '--framework-root', frameworkRoot, '--blueprint', manifest.feature, '--request-file', requestFile,
            '--deliver-publication', '--publication-response', JSON.stringify(outsideResponse), '--json'],
          { cwd: path.join(frameworkRoot, 'harness'), encoding: 'utf8', timeout: 15_000, windowsHide: true });
          assert.equal(cli.status, 1, cli.stdout + cli.stderr);
          const routed = JSON.parse(cli.stdout);
          assert.match(routed.next_command ?? '', new RegExp(manifest.run_id), JSON.stringify(routed));
          assert.equal(routed.feedback_invoke_id, feedbackInvokeId);
          assert.equal(calls.length, before, 'a second business worker was launched by the direct CLI');
          assert.equal(read(root, path.join(runDir, 'events.jsonl')), originalLedger, 'direct CLI changed the original execution ledger');
          const ownerHint = JSON.parse(read(root, publication)).feedback;
          assert.equal(ownerHint.response_pending_owner, true);
          code = await continueGoal();
        }
        assert.equal(code, scenario === 'no-progress' || sameSid ? 1 : 0, JSON.stringify(events().slice(-3)));
      } else {
        Object.assign(native, { invokeAgentHeadless: invoke });
        let next = await run({});
        while (next.type === 'phase_execute_request') {
          const requestPath = (next.request as { path: string }).path;
          const context = readSessionExecution(runDir, requestPath)!.request.context;
          const returned = await run({ action: 'execute', requestPath, adapter: context.adapter });
          assert.equal(returned.status, 'passed', JSON.stringify(returned));
          next = await run({});
        }
      }
      const end = events().filter(event => event.type === 'run_end').at(-1);
      if (sameSid) {
        assert(publicationReviews > 0, 'the real independent invocation was not attempted');
        assert.notEqual(end?.status, 'COMPLETED');
        const state = JSON.parse(read(root, publication));
        assert.notEqual(state.review?.verdict?.status, 'ready', 'the professional author session was accepted as an independent reader');
        assert(!state.success && !fs.existsSync(ticket), 'the rejected same-identity reader caused an archive write');
        return;
      }
      assert(feedbackAuthors.length > 0, 'the original owner received no actual feedback invocation');
      assert.equal(fs.existsSync(ticket), false);
      if (micro) assert(!fs.existsSync(blueprint), 'micro feedback created a fictitious blueprint');
      else assert.equal(read(root, blueprint), originalBlueprint, 'a clarification/implementation fix forced a design revision');
      if (scenario === 'no-progress') {
        assert.notEqual(end?.status, 'COMPLETED', JSON.stringify(end));
        assert(feedbackAuthors.length <= 3, `no new fact triggered ${feedbackAuthors.length} owner calls`);
        assert(!JSON.parse(read(root, publication)).success, 'an unresolved story cannot be signed off');
      } else {
        assert.equal(end?.status, 'COMPLETED', JSON.stringify(events().slice(-4)));
        assert.equal(end?.publication?.status, 'local', JSON.stringify(end));
        assert.equal(feedbackAuthors.length, directResponse || repeatedQuestion ? 2 : 1, 'same publication feedback was unnecessarily re-dispatched');
        assert.equal(publicationReviews, scenario === 'repair' ? 2 : 1);
        const state = JSON.parse(read(root, publication));
        assert.equal(read(root, state.draft.document.path), publicationBody);
        assert.equal(state.review?.verdict?.status, 'ready', 'the same current story has no saved passing review');
        assert.equal(publicationWrites, scenario === 'repair' || repeatedQuestion ? 3 : 2);
        const current = captureWorkUnitCandidate(root, manifest.feature, manifest.run_id);
        if (designOnly) {
          assert.equal(end.completion_target, 'design');
          assert(!calls.some(call => call.phase.startsWith('work-unit-')), 'a design-only request gained construction rights');
        } else if (micro) {
          assert.equal(readWorkUnitCompletion(root, manifest.feature, manifest.run_id)?.completionEligible, true);
          assert(events().some(event => event.type === 'harness_end' && event.work_unit_evidence_tool === 'compile' && event.invoke_id !== 'prior-compile'
            && event.candidate_sha256 === current && event.work_unit_tool_result?.executed === true && event.work_unit_tool_result.successful === true),
          'the actual current micro candidate had no fresh successful compiler check');
        } else {
          assert(checksAfterFeedback.length > 0, 'old engineering judgment was reused across a conflicting publication finding');
          assert.equal(readWorkUnitCompletion(root, manifest.feature, manifest.run_id)?.completionEligible, true);
          assert(events().some(event => event.type === 'work_unit_evidence' && checksAfterFeedback.includes(event.invoke_id)
            && event.candidate_sha256 === current), 'the new candidate has no actual post-feedback independent evidence');
        }
        if (scenario === 'clarify' || repeatedQuestion) assert.equal(closureCandidate, current, 'clarification unnecessarily modified engineering bytes');
        if (productRepair) assert.notEqual(closureCandidate, current, 'the real product repair did not change the candidate');
      }
    } finally {
      __testing_setInvokeAgent(null);
      Object.assign(native, { invokeAgentHeadless: originalInvoke });
      Object.assign(observations, { readIndependentRequestExpectations: originalExpectations, readIndependentDesignComparison: originalComparison });
    }
  }, { execute: true, ...(sameSid ? { archive: true } : { explicitLocal: true }), reviewRequired: true,
    ...(designOnly ? { designOnly: true } : {}), ...(micro ? { trivial: true } : { compactOnly: true }) });
}

/** `awaiting` 时停在同一份多单元设计施工之前，核对待批交稿。 */
async function completedComponentFeedback(awaiting = false, deferredChildWait?: 'external' | 'human') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-story-completed-cus-')));
  const source = 'requirements/ledger.md';
  const feature = 'ledger-app-blueprint';
  const consumerId = 'ledger-consumer';
  const canonicalConsumer = `doc/features/${feature}/${consumerId}/change-unit.yaml`;
  const rootRun = 'story-original';
  const priorHome = process.env.CODEAGENT3_CONFIG_DIR;
  const configDir = path.join(root, '.codeagent-fixture');
  process.env.CODEAGENT3_CONFIG_DIR = configDir;
  const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
  const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
  const originalExpectations = observations.readIndependentRequestExpectations;
  const originalComparison = observations.readIndependentDesignComparison;
  const originalInvoke = native.invokeAgentHeadless;
  try {
    const fixtureRoot = path.join(__dirname, '../fixtures/component-blueprint/valid');
    // Request intake needs the original requirement. The complete design fixture is installed once by typedAssembly.
    write(root, source, fs.readFileSync(path.join(fixtureRoot, source), 'utf8'));
    const sessionId = '99999999-2222-4333-8444-555555555555';
    const requirement = `按复杂处理。根据 ${source}#REQ-LEDGER-REFRESH 完成设计和开发。跳过编译。交付本地 Story${awaiting ? '，施工等我批准后再开始' : '，要求独立审读'}。不上传。${deferredChildWait ? 'Story 审读期间可以先编码。' : ''}`;
    const transcript = path.join(configDir, 'projects', 'test', `${sessionId}.jsonl`);
    write(root, transcript, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user', uuid: 'story-component-user',
      message: { role: 'user', content: requirement } }) + '\n');
    const settings = path.join(configDir, 'settings.json');
    write(root, settings, '{}');
    const sessionRef = `${transcript}#story-component-user`;
    const options = { projectRoot: root, frameworkRoot, feature, adapter: 'codeagent', runId: rootRun, sessionRef, requirementSourceFiles: [`${source}#REQ-LEDGER-REFRESH`] };
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot,
      source: path.join(frameworkRoot, 'extensions/design-story-example') }));
    const request = await prepareDesignDeliverySource({ ...options, designIntent: { user_id: 'story-component-user', publication: 'local',
      ...(awaiting ? { construction_waits_for_approval: true } : { review_required: true }) } });
    assert(request && !request.originGap, request?.originGap);
    const parent = prepareGoalModeRun({ ...options, requirement, externalRequest: request,
      adapterModelPin: { adapter: 'codeagent', value: 'fixture-model', source: 'user', provider: 'anthropic', config_source: settings } });
    assert(isInitialDesignManifest(parent.manifest));
    const manifest = parent.manifest;
    const nativeContext = { adapter: manifest.adapter!, adapterModel: adapterModelBinding(manifest.adapter_model_pin) };
    // Reuse the existing genuine two-CU closure fixture, rebinding its admitted design to this original user request.
    typedAssembly(root, design => {
      design.discovery.inputs.current_scope_items = request.currentScopeItems;
      design.discovery.requirement_traceability[0].item_id = request.currentScopeItems[0]!.item_id;
      const questioning = path.join(path.dirname(request.requestFile), 'questioning-output.json');
      write(root, questioning, JSON.stringify(ledgerQuestioningFixture()) + '\n');
      design.review_summary.questioning = questioningOriginalRef(root, questioning);
    });
    const expectations: WorkUnitExpectation[] = [
      { source_ref: source, initial_state: 'Mutation committed', action: 'Read the authoritative repository', expected_result: 'Committed snapshot', close_condition: 'Read the persisted snapshot' },
      { source_ref: source, initial_state: 'Consumer recreated', action: 'Restore its view', expected_result: 'Updated committed value', close_condition: 'The restored consumer observes the committed value' },
      { source_ref: source, initial_state: 'Committed mutation and recreated consumer', action: 'Run both together', expected_result: 'Updated committed value', close_condition: 'Recreated consumer reads the authoritative committed snapshot' },
    ];
    Object.assign(observations, {
      readIndependentRequestExpectations: () => ({ items: expectations, sources: [], interpretations: [], invokeId: 'prior-original-expectations', providerSessionId: 'prior-independent' }),
      readIndependentDesignComparison: () => ({ ownership: [{ expectation: 0, owner: { change_unit_id: 'ledger-refresh' } },
        { expectation: 1, owner: { change_unit_id: consumerId } }, { expectation: 2, owner: 'combination' }], findings: [], matchesCurrentDesign: true }),
    });
    if (awaiting) {
      const runDir = path.resolve(root, manifest.report_dir);
      const phases: string[] = [];
      __testing_setInvokeAgent(async (plan, _cwd, opts) => {
        const signed = readExecutionRequestOriginal(runDir, opts?.extraEnv?.MAISON_GOAL_ATTEMPT)!;
        phases.push(signed.request.context.phase);
        opts?.beforeSpawn?.();
        write(root, signed.request.write_boundary!.domains.find(domain => domain.path.endsWith('/AR/story.md'))!.path, '# Ledger recovery\n');
        const raw = JSON.stringify({ type: 'result', subtype: 'success', result: '{"status":"ready"}', session_id: 'native-draft' }) + '\n';
        write(root, path.join(runDir, path.dirname(signed.reference.path), 'agent-events.jsonl'), raw);
        return { exitCode: 0, stdout: raw, stderr: '', command: plan.label, provider_session_id: 'native-draft', completion_observed: true };
      });
      const last = () => read(root, path.join(runDir, 'events.jsonl')).trim().split('\n').map(line => JSON.parse(line)).filter(row => row.type === 'run_end').at(-1);
      for (let round = 0; round < 2; round++) {
        assert.equal(await withRuntimeTest({ root }, () => new GoalPhaseRuntime({ args: ['--project-root', root, '--framework-root', frameworkRoot,
          '--feature', feature, '--resume', rootRun, '--foreground-ok'] }).run()), 1, JSON.stringify(last()));
        assert.deepEqual([last().status, last().run_wait_kind, last().publication?.status], ['HALTED', 'human', 'local'], JSON.stringify(last()));
        assert.deepEqual(phases, [publicationAuthor], '待批时只成文一次，不派任何单元施工');
      }
      for (const cu of ['ledger-refresh', consumerId]) {
        assert(!fs.existsSync(path.join(root, 'doc/features', feature, cu, 'goal-runs')), `${cu} 未获批准却建了施工运行`);
      }
      return;
    }
    const parentUnit = workUnit(root, manifest);
    const children = ['ledger-refresh', consumerId].map((cu, index) => {
      const child = workUnit(root, prepareGoalModeRun({ projectRoot: root, frameworkRoot, feature: deriveChangeUnitFeatureId(feature, cu),
        adapter: manifest.adapter!, runId: `original-${cu}`, requirement: manifest.requirement!, deliveryOrigin: { feature, run_id: manifest.run_id } }).manifest);
      if (deferredChildWait && cu === consumerId) {
        child.emit({ type: 'run_end', status: 'HALTED', halt_reason: 'executor_waiting',
          error: deferredChildWait === 'human' ? 'device_policy_unset：当前 CU 尚未获得使用设备的授权' : 'device_policy_unset：当前 CU 尚缺设备证据',
          run_disposition: 'WAITING', run_wait_kind: deferredChildWait });
        return child;
      }
      const measured = recordFixtureTool(child, 'prior-child-ut', 'ut', expectations[index].expected_result, true, ['test/ledger/closure.test.ts']);
      verified(child, 'prior-child-verdict', [{ expectation: expectations[index], status: 'satisfied', actual: expectations[index].expected_result,
        evidence: [`${measured}#/observation`] }], ['ut'], { nativeContext });
      child.emit({ type: 'run_end', status: 'CHAIN_SLICE_COMPLETED' });
      return child;
    });
    const [refresh, consumer] = children;
    const golden = JSON.parse(read(root, path.join(__dirname, '../fixtures/hylyre-contracts-0.4-p0/contracts/golden/case/valid/all-passed.json'))) as CaseResultV1;
    const designSources = [componentBlueprintPath(root, feature), canonicalConsumer, `doc/features/${feature}/ledger-refresh/change-unit.yaml`]
      .map(file => read(root, file));
    // Produce every device case actually referenced by the admitted blueprint and its current CU contracts.
    const nativeCases = [...caseIds.values()].filter(id => designSources.some(text => text.includes(`${assemblyPlan}#${id}`)))
      .map(id => ({ ...structuredClone(golden), id }));
    assert(nativeCases.length > 0);
    const hap = 'build/assembled.hap';
    write(root, hap, 'current assembled package fixture');
    const assemblyTest = 'test/ledger/closure.test.ts';
    assert.equal(componentClosureCombination(), true);
    const combinationUt = recordFixtureTool(parentUnit, 'prior-combination-ut', 'ut', { testResult: { passed_tests: [{ suite: 'Ledger closure', test: 'componentClosureCombination' }] } },
      true, [assemblyTest], undefined, { tests: [assemblyTest], checks: original => [{ id: 'request_ut_native', status: 'PASS', affected_files: [original],
        structured: { request_ut_sources: [{ file: assemblyTest, cases: ['componentClosureCombination'] }] } }] });
    const trace = recordFixtureTool(parentUnit, 'prior-combination-probe', 'testing', { cases: nativeCases }, true,
      [assemblyTest, assemblyPlan], hap, { plan: assemblyPlan, checks: original => nativeCases.map(item => ({
        id: 'request_device_native', status: 'PASS', affected_files: [original],
        structured: { request_device_case: { tc_id: item.id }, request_device_case_source: { test_plan: assemblyPlan, original } },
      })) });
    const combinedEvidence = [`${combinationUt}#/testResult/passed_tests/0`,
      ...nativeCases.map((_, index) => `${trace}#/cases/${index}/steps/1/outcome/observation/facts/observed_present`)];
    verified(parentUnit, 'prior-combination-verdict', [{ expectation: expectations[2], status: 'satisfied', actual: expectations[2].expected_result,
      evidence: combinedEvidence }], ['ut'], { nativeContext });
    const refreshOriginal = read(root, path.join(refresh.dir, 'events.jsonl'));
    const priorConsumerCandidate = captureWorkUnitCandidate(root, consumer.feature, consumer.runId);
    const sourceProof = 'src/ledger/LedgerIntakeConsumer.ts';
    const localFinding = { kind: 'counterexample', problem: '交回事实遗漏了已重建 Consumer 的真实取数路径',
      evidence: [`${canonicalConsumer}#consumer`, `${sourceProof}#ledgerIntake`], close_condition: '确认恢复后实际从权威来源重新读取，而非保留旧值' };
    const localExplanation = '已核 ledgerIntake 通过 resolveLedgerSource 取得权威来源并调用 read，恢复时不保留旧值。';
    const calls: Array<{ runId: string; phase: string; id: string }> = [];
    let feedbackId: string | undefined;
    let ownerReceived = false;
    let consumerRechecked = false;
    let combinationRechecked = false;
    let publicationDocument: string | undefined;
    const invoke: typeof originalInvoke = async (plan, _cwd, opts) => {
      const runId = opts?.extraEnv?.MAISON_GOAL_RUN_ID;
      const caller = [parentUnit, ...children].find(unit => unit.runId === runId);
      assert(caller, `an unexpected run was created: ${runId}`);
      const signed = readExecutionRequestOriginal(caller.dir, opts?.extraEnv?.MAISON_GOAL_ATTEMPT);
      assert(signed);
      const { phase, workInput, instruction } = signed.request.context;
      const id = signed.request.invoke_id;
      calls.push({ runId: caller.runId, phase, id });
      assert(calls.length < 15, JSON.stringify(calls));
      opts?.beforeSpawn?.();
      let reply: unknown;
      if (phase === publicationAuthor) {
        assert.equal(caller.runId, rootRun);
        publicationDocument = signed.request.write_boundary?.domains.find(domain => domain.path.endsWith('/AR/story.md'))?.path;
        assert(publicationDocument);
        if (deferredChildWait) {
          write(root, publicationDocument, '# Ledger recovery\n');
          reply = { status: 'ready' };
        } else if (!feedbackId) {
          const closure = loadCanonicalComponentClosure(root, feature).closure;
          assert(['PASS', 'PASS_WITH_DEGRADATION'].includes(closure.verdict), 'the normal parent entry must close the previous current candidate before requesting Story');
          assert.deepEqual(closure.inputs.change_units.filter(unit => unit.current).map(unit => [unit.ref.change_unit_id, unit.completion]).sort(),
            [['ledger-consumer', 'VALID'], ['ledger-refresh', 'VALID']], 'both original CUs must already be valid before Story feedback');
          assert.deepEqual(calls, [{ runId: rootRun, phase: publicationAuthor, id }], 'the already completed units or combination were unnecessarily dispatched before Story');
          write(root, publicationDocument, '# Ledger recovery\n');
          feedbackId = id;
          reply = { status: 'needs_owner', findings: [localFinding] };
        } else {
          assert(ownerReceived && consumerRechecked && combinationRechecked, 'the parent resumed its Story before rechecking the affected CU and combination');
          assert.match(instruction ?? '', new RegExp(localExplanation));
          write(root, publicationDocument, '# Ledger recovery\n\n' + localExplanation + '\n');
          reply = { status: 'ready' };
        }
      } else if (phase === constructionAuthor) {
        assert.equal(caller.runId, consumer.runId, 'feedback left the original CU run');
        assert(feedbackId);
        const progress = JSON.parse(read(root, path.join(parentUnit.dir, 'progress.json')));
        assert.equal(progress.run_id, rootRun);
        assert.equal(progress.publication?.status, 'needs_owner', 'the original root progress must show the pending Story before the CU handles it');
        assert.equal(progress.publication?.feedback_invoke_id, feedbackId);
        assert.deepEqual(progress.publication?.findings, [localFinding]);
        assert.match(instruction ?? '', new RegExp(localFinding.problem));
        const material = workInput?.material.segments.at(-1) as { publication_feedback?: { feedback_invoke_id: string; findings: unknown[] } } | undefined;
        assert.equal(material?.publication_feedback?.feedback_invoke_id, feedbackId);
        assert.deepEqual(material?.publication_feedback?.findings, [localFinding]);
        assert.match(read(root, sourceProof), /resolveLedgerSource\(source\)[\s\S]*resolved\.read\(\)/);
        if (ownerReceived) assert.fail(`unchanged feedback was re-dispatched to the CU author: ${JSON.stringify(readWorkUnitCompletion(root, consumer.feature, consumer.runId))}`);
        ownerReceived = true;
        reply = { deliver: true, publication_response: { feedback_invoke_id: feedbackId,
          explanation: localExplanation, evidence_refs: [`${sourceProof}#ledgerIntake`] } };
      } else if (phase === constructionVerifier) {
        assert(feedbackId && ownerReceived);
        const material = workInput?.material.segments.at(-1) as { expectation_numbers: number[]; publication_feedback?: { feedback_invoke_id: string } };
        assert.equal(material.publication_feedback?.feedback_invoke_id, feedbackId);
        if (caller.runId === consumer.runId) {
          consumerRechecked = true;
          assert.deepEqual(material.expectation_numbers, [1]);
          const priorUt = consumer.tools.get('prior-child-ut')?.evidence[0].path;
          assert(priorUt, 'existing still-current UT is available to the CU');
          reply = { results: [{ expectation: 1, status: 'satisfied', actual: localExplanation, evidence: [`${sourceProof}#ledgerIntake`, `${priorUt}#/observation`] }] };
        } else {
          assert.equal(caller.runId, rootRun, 'unaffected CU was unnecessarily rechecked');
          assert(consumerRechecked);
          assert.deepEqual(material.expectation_numbers, [2]);
          combinationRechecked = true;
          reply = { results: [{ expectation: 2, status: 'satisfied', actual: localExplanation, evidence: combinedEvidence }] };
        }
      } else if (phase === publicationVerifier) {
        assert.equal(caller.runId, rootRun);
        assert(publicationDocument && read(root, publicationDocument).includes(deferredChildWait ? 'Ledger recovery' : localExplanation));
        reply = { status: 'ready', findings: [] };
      } else assert.fail(`unexpected ${phase}: ${instruction}`);
      const sid = `native-${caller.runId}-${phase}`;
      const raw = JSON.stringify({ type: 'result', subtype: 'success', result: JSON.stringify(reply), session_id: sid }) + '\n';
      write(root, path.join(caller.dir, path.dirname(signed.reference.path), 'agent-events.jsonl'), raw);
      return { exitCode: 0, stdout: raw, stderr: '', command: plan.label, provider_session_id: sid, completion_observed: true,
        readonly_enforced: signed.request.write_boundary?.executionRole === 'verifier' };
    };
    __testing_setInvokeAgent(invoke);
    const runtime = new GoalPhaseRuntime({ args: ['--project-root', root, '--framework-root', frameworkRoot,
      '--feature', feature, '--resume', rootRun, '--foreground-ok'] });
    const events = (dir: string) => read(root, path.join(dir, 'events.jsonl')).trim().split('\n').map(line => JSON.parse(line));
    const code = await withRuntimeTest({ root }, () => runtime.run());
    if (deferredChildWait) {
      assert.equal(code, 1);
      assert.deepEqual(calls.map(call => call.phase), [publicationAuthor, publicationVerifier]);
      assert.equal(read(root, path.join(refresh.dir, 'events.jsonl')), refreshOriginal);
      const status = readPublicationStatus(initialDesignRequestOptions(root, frameworkRoot, manifest));
      assert(status.complete && status.review.current, JSON.stringify(status));
      const end = events(parentUnit.dir).filter(event => event.type === 'run_end').at(-1);
      assert(end?.status === 'HALTED' && /device_policy_unset/.test(end.error));
      assert.equal(end.run_wait_kind, deferredChildWait);
      return;
    }
    if (code !== 0) assert.fail(JSON.stringify({ calls, parent: events(parentUnit.dir).slice(-2), consumer: events(consumer.dir).slice(-3),
      completion: readWorkUnitCompletion(root, consumer.feature, consumer.runId)?.reasons, combination: readWorkUnitCompletion(root, feature, rootRun)?.reasons }));
    assert(ownerReceived && consumerRechecked && combinationRechecked, JSON.stringify(calls));
    assert.equal(read(root, path.join(refresh.dir, 'events.jsonl')), refreshOriginal, 'unaffected completed CU was rerun');
    const currentConsumer = readWorkUnitCompletion(root, consumer.feature, consumer.runId);
    assert.equal(currentConsumer?.completionEligible, true);
    assert.equal(priorConsumerCandidate, currentConsumer?.candidateSha256);
    for (const unit of [consumer, parentUnit]) {
      const current: string | undefined = unit === consumer ? currentConsumer?.candidateSha256 : captureWorkUnitCandidate(root, unit.feature, unit.runId);
      const verifications = calls.filter(call => call.runId === unit.runId && call.phase === constructionVerifier);
      const evidence = events(unit.dir).find(row => row.type === 'work_unit_evidence' && verifications.some(call => call.id === row.invoke_id));
      assert.equal(evidence?.candidate_sha256, current, 'post-feedback judgment was not recorded against the actual current candidate');
      assert.match(read(root, path.join(unit.dir, evidence.original.path)), new RegExp(localExplanation));
    }
    const terminal = events(parentUnit.dir).filter(row => row.type === 'run_end').at(-1);
    assert.equal(terminal?.status, 'COMPLETED', JSON.stringify(terminal));
    assert.equal(terminal?.publication?.status, 'local');
  } finally {
    __testing_setInvokeAgent(null);
    Object.assign(native, { invokeAgentHeadless: originalInvoke });
    Object.assign(observations, { readIndependentRequestExpectations: originalExpectations, readIndependentDesignComparison: originalComparison });
    clearFrameworkConfigCache();
    if (priorHome === undefined) delete process.env.CODEAGENT3_CONFIG_DIR; else process.env.CODEAGENT3_CONFIG_DIR = priorHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export function runAll() {
  return runUnitCasesAsync([
    { name: 'DSH Goal Story preflight preserves actual author SID and role-specific waiting results until the original run is delivered', run: () => withManagedCompact(
      '用单号 DEMO-42 只做设计。交付本地 Story，要求独立审读。不上传。禁止再次付款。', async ({ root, manifest, ticket, events }) => {
        const runDir = path.resolve(root, manifest.report_dir);
        const requestFile = initialDesignRequestOptions(root, frameworkRoot, manifest).requestFile;
        const publication = path.posix.join(path.posix.dirname(requestFile), 'publication.json');
        const authorSid = 'session-story-author', readerSid = 'session-story-reader';
        const diagnostic = (role: string) => `provider_authorization_unsupported: DSH 受管执行${role}配置存在未获准组件 id=fixture-tool；核正配置后沿原请求继续；未启动模型请求`;
        const expected = { source_ref: independentRequestSources(root, manifest)[0]!.source_ref,
          initial_state: '交易已扣款', action: '点击恢复入口', expected_result: '只查询原交易', close_condition: closeCondition };
        let authors = 0, readers = 0;
        let document: string | undefined;
        let cancellation: AbortController | undefined;
        try {
          __testing_setInvokeAgent(async (plan, _cwd, options) => {
            const signed = readExecutionRequestOriginal(runDir);
            assert(signed && options);
            const { context, write_boundary } = signed.request;
            const phase = context.phase;
            const refuse = (role: string) => ({ exitCode: 1, stdout: '', stderr: diagnostic(role), command: plan.label, skipped: true });
            if (phase === publicationAuthor || phase === publicationVerifier) {
              assert(context.authority?.managed_execution_only && options.authorization?.managed_execution_only);
              assert(options.signal, 'the Goal publication cancellation must reach the native transport');
              assert.equal(context.adapterModel, adapterModelBinding(manifest.adapter_model_pin));
              assert.equal(context.user_deadline_at, manifest.user_deadline_at);
            }
            const rawReturn = (id: string, reply?: unknown, writeWork?: () => void) => {
              options.beforeSpawn?.();
              writeWork?.();
              const stdout = [{ type: 'session', sessionId: id }, ...(reply === undefined ? [] :
                [{ type: 'final', sessionId: id, reason: { kind: 'completed' }, text: JSON.stringify(reply) }])].map(row => JSON.stringify(row)).join('\n') + '\n';
              write(root, path.join(runDir, path.dirname(signed.reference.path), 'agent-events.jsonl'), stdout);
              return { exitCode: reply === undefined ? 1 : 0, stdout, stderr: '', command: plan.label, completion_observed: reply !== undefined,
                provider_session_id: id, readonly_enforced: write_boundary?.executionRole === 'verifier' };
            };
            if (phase === REQUEST_EXPECTATIONS_PHASE) return rawReturn('session-expectations', { interpretations: [], items: [expected] });
            if (phase === DESIGN_COMPARISON_PHASE) return rawReturn('session-comparison', { ownership: [], findings: [] });
            if (phase === publicationAuthor) {
              authors++;
              document = write_boundary?.domains.find(domain => domain.path.endsWith('/AR/story.md'))?.path;
              assert(document);
              if (authors === 1) {
                assert.equal(options.providerSessionId, undefined);
                return refuse('作者');
              }
              if (authors === 2) {
                assert.equal(options.providerSessionId, undefined);
                return rawReturn(authorSid, undefined, () => write(root, document!, '# 保留的半稿\n'));
              }
              assert.equal(options.providerSessionId, authorSid);
              assert.equal(read(root, document), '# 保留的半稿\n');
              if (authors === 3) return refuse('作者');
              return rawReturn(authorSid, { status: 'ready' }, () => write(root, document!, publicationBody));
            }
            assert.equal(phase, publicationVerifier);
            readers++;
            assert.equal(options.providerSessionId, undefined);
            assert(options.readonlyInvocation);
            assert(document && read(root, document) === publicationBody);
            if (readers === 1) return refuse('只读独审');
            if (cancellation) {
              assert(!options.signal!.aborted);
              cancellation.abort();
              assert(options.signal!.aborted, 'the exact publication invocation must observe cancellation');
              return { exitCode: 1, stdout: '', stderr: '', command: plan.label, skipped: true, interrupted: true };
            }
            return rawReturn(readerSid, { status: 'ready', findings: [] });
          });
          const resume = () => withRuntimeTest({ root }, () => new GoalPhaseRuntime({ args: ['--project-root', root, '--framework-root', frameworkRoot,
            '--feature', manifest.feature, '--resume', manifest.run_id, '--foreground-ok'], ...(cancellation ? { executionControls: { signal: cancellation.signal } } : {}) }).run());
          const halted = async (role?: string) => {
            assert.equal(await resume(), 1, JSON.stringify(events().slice(-4)));
            const last = events().filter(event => event.type === 'run_end').at(-1)!;
            assert.equal(last.run_id, manifest.run_id);
            assert.equal(last.halt_reason, 'executor_waiting', JSON.stringify(last));
            if (role) {
              assert.equal(last.run_wait_kind, 'external');
              assert.equal(last.publication?.reason, diagnostic(role));
              assert.equal(last.publication?.request_file, requestFile);
              assert.match(last.publication?.next_command ?? '', new RegExp(manifest.run_id));
            }
            assert(!JSON.parse(read(root, publication)).success && !fs.existsSync(ticket));
          };
          await halted('作者');
          await halted();
          await halted('作者');
          await halted('只读独审');
          cancellation = new AbortController();
          await halted();
          assert(cancellation.signal.aborted);
          cancellation = undefined;
          assert.equal(await resume(), 0, JSON.stringify(events().slice(-4)));
          const state = JSON.parse(read(root, publication));
          assert.equal(state.review.provider_session_id, readerSid);
          assert.equal(authors, 4);
          assert.equal(readers, 3);
          assert.equal(events().filter(event => event.type === 'run_end').at(-1)?.publication?.status, 'local');
          assert(!fs.existsSync(ticket));
        } finally { __testing_setInvokeAgent(null); }
      }, { execute: true, dsh: true, designOnly: true, explicitLocal: true, reviewRequired: true }) },
    { name: 'N1 single-result engineering closeout receives whole-story counterexample and rechecks the changed product', run: () => managedFeedback('repair', 'process') },
    { name: 'N1 attended same-candidate clarification carries the actual facts to the author and rechecks the conflicting old verdict', run: () => managedFeedback('clarify', 'session') },
    { name: 'N1 design-only clarification returns to the existing designer without construction or a forced design revision', run: () => managedFeedback('design', 'process') },
    { name: 'N1 repeated owner returns without facts preserve the pending story and stop under existing no-progress conditions', run: () => managedFeedback('no-progress', 'process') },
    { name: 'N1 completed CU and parent composition recheck the returned facts on their original runs without redoing unrelated CU', run: () => completedComponentFeedback() },
    { name: 'N1 multi-CU design delivers its signed draft while construction awaits approval and dispatches no unit', run: () => completedComponentFeedback(true) },
    { name: 'N1 a later preview-only message makes the running Goal hand back its first draft and stop without check, review, upload or construction', run: () => withManagedCompact(
      '用单号 DEMO-42 做设计和开发。', async ({ root, manifest, ticket, events, run }) => {
        const native = path.join(root, '.claude-fixture/projects/test/11111111-2222-4333-8444-555555555555.jsonl');
        const origin = JSON.parse(read(root, native).split('\n')[0]);
        fs.appendFileSync(native, JSON.stringify({ ...origin, uuid: 'preview-first', timestamp: '2026-11-11T12:01:00Z',
          message: { role: 'user', content: 'DEMO-42 先只看初稿。' } }) + '\n');
        const accepted = await prepareDesignRequestWithSource({ projectRoot: root, frameworkRoot, blueprintId: manifest.feature, sessionRef: `${native}#${origin.uuid}`,
          requestFile: initialDesignRequestOptions(root, frameworkRoot, manifest).requestFile,
          designIntent: { user_id: 'preview-first', publication: 'unspecified', preview_only: true, publication_quote: '先只看初稿' } });
        assert.equal(accepted.intake?.design_intent?.preview_only, true, accepted.originGap);
        const issued = await run();
        assert.equal(issued.type, 'phase_execute_request', JSON.stringify(issued));
        const requestPath = (issued.request as { path: string }).path;
        const signed = JSON.parse(fs.readFileSync(requestPath, 'utf8'));
        assert.equal(signed.context.phase, publicationAuthor);
        const document = signed.write_boundary.domains.find((domain: { path: string }) => domain.path.endsWith('/AR/story.md')).path as string;
        write(root, document, '# 初稿\n');
        await run({ requestPath, report: { status: 'passed', phase: publicationAuthor, details: '{"status":"ready"}' } });
        await run();
        const ended = events().filter(event => event.type === 'run_end').at(-1)!;
        assert.deepEqual([ended.status, ended.run_wait_kind], ['HALTED', 'human'], JSON.stringify(ended));
        assert(ended.halt_guidance.includes('初稿') && ended.halt_guidance.includes(document), ended.halt_guidance);
        assert(!events().some(event => event.type === 'agent_invoke_start' && [publicationVerifier, constructionAuthor].includes(event.phase)));
        assert.equal(read(root, 'src/title.ts'), 'export const title = "";\n');
        assert(!fs.existsSync(ticket));
        assert.equal(projectInitialDesignDelivery({ projectRoot: root, frameworkRoot, manifest }).complete, false);
      }) },
    ...(['external', 'human'] as const).map(wait => ({
      name: `Story independent construction with a child waiting for a device still signs the original Story (${wait})`,
      run: () => completedComponentFeedback(false, wait),
    })),
    { name: 'B3 direct CLI response still reaches the existing single-result owner and rechecks the actual current candidate', run: () => managedFeedback('direct-response', 'process') },
    { name: 'B3 direct CLI response cannot reuse the completed micro result without the existing owner and current compile check', run: () => managedFeedback('direct-response-micro', 'process') },
    { name: 'B3 unchanged repeated Story question resumes waiting and a new grounded response returns through the original Goal', run: () => managedFeedback('repeat-after-response', 'process') },
    { name: 'B3 actual managed independent process cannot sign or archive with the Story author provider identity', run: () => managedFeedback('same-sid', 'process') },
  ]);
}
