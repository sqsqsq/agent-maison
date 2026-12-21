import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import YAML from 'yaml';
import { clearFrameworkConfigCache } from '../../config';
import { __testing_setInvokeAgent, GoalPhaseRuntime } from '../../scripts/goal-phase-runtime';
import { casAcquireRunOwner, ensureRunControl } from '../../scripts/utils/goal-run-control';
import { refreshBlueprintFingerprints } from '../../scripts/utils/design-repair-unattended';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { recordExtensionManagementWrites } from '../../scripts/utils/extension-requests';
import { buildInitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { initialDesignAuthorInstruction, type InitialDesignObservation } from '../../scripts/utils/initial-design-delivery';
import { independentComparisonMaterial, independentExpectationsInstruction, independentRequestSources, initialDesignComparisonKnowledgePending,
  readIndependentDesignComparison, readIndependentRequestExpectations, type ExpectationCorrection,
  type IndependentRequestExpectation } from '../../scripts/utils/independent-request-observations';
import { readExecutionRequestOriginal, writePhaseExecutionRequestMaterial } from '../../scripts/utils/session-execution-handoff';
import { captureWorkUnitCandidate, readWorkUnitCompletion, readWorkUnitExpectations } from '../../scripts/utils/work-unit-completion';
import { createBlueprintReviewDesignFixture } from '../fixtures/blueprint-review-design';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { putPlugin } from './extension-test-fixture';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const image = 'requirements/layout.svg';
const product = 'src/ledger/LedgerFeature.ets';
const misread = '帮助图标在标题左侧';
const corrected = '帮助图标在标题右侧';
const retained = '主按钮显示文字';
const caption = '页末显示提示';
const group = (position: string) => `面板显示标题，${position}，页首显示说明`;
const criterion = {
  source_ref: image, initial_state: '面板可打开', action: '打开面板', expected_result: group(misread),
  close_condition: `${group(misread)}，${retained}，${caption}`, source_requirements: [group(misread), retained, caption],
};
const correction = { ...criterion, expectation: 0, source_anchor: corrected, misread_condition: misread,
  reason: '核对同一参考图中图标和标题的相对位置', expected_result: group(corrected),
  close_condition: `${group(corrected)}，${retained}，${caption}`, source_requirements: [group(corrected), retained, caption] };
const finding = { expectation: 0, design_ref: 'view:logical/node:ledger-domain',
  difference: '设计写的图标与标题相对位置需要核对', close_condition: corrected };

function room(initial: IndependentRequestExpectation = criterion, revised: ExpectationCorrection = correction) {
  const fixture = createBlueprintReviewDesignFixture();
  const root = fs.realpathSync(fixture.root);
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const save = (file: string, content: string) => fs.writeFileSync(path.resolve(root, file), content, 'utf8');
  save(image, '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect x="33" width="5" height="5"/></svg>');
  save(product, 'export const iconSide = "right", helpIconVisible = false;\nexport const primaryTextPresent = false;\n');
  for (const file of fixture.cuFiles) fs.unlinkSync(file);
  const blueprint = YAML.parse(fs.readFileSync(fixture.blueprintFile, 'utf8'));
  for (const view of blueprint.design_views) for (const target of [...view.nodes ?? [], ...view.runtime_data_flows ?? []]) {
    delete target.use_cases;
    delete target.contracts;
    delete target.acceptance;
  }
  refreshBlueprintFingerprints(blueprint);
  fs.writeFileSync(fixture.blueprintFile, YAML.stringify(blueprint));
  clearFrameworkConfigCache();
  const manifest = buildInitialDesignGoalManifest({ feature: 'ledger-app-blueprint', run_id: 'image-revision', adapter: 'codex',
    adapter_model_pin: { adapter: 'codex', value: 'gpt-5.4', source: 'user' },
    requirement: '按 requirements/layout.svg 的布局核对面板。', requirement_source_files: [image],
    initial_design: { completion_target: 'feature', requested_results: ['有标题、帮助图标、主按钮和提示的面板'], requested_phases: [] },
  }, { projectRoot: root });
  const { eventsPath } = createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: [] });
  const runDir = path.dirname(eventsPath);
  const control = ensureRunControl(runDir, manifest.run_id);
  const acquired = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'process', owner_id: 'fixture', pid: process.pid });
  assert(acquired.ok);
  const owner = { ...acquired.token, kind: 'process' as const };
  const emit = (event: Record<string, unknown>) => fs.appendFileSync(eventsPath,
    JSON.stringify({ ts: new Date().toISOString(), run_id: manifest.run_id, owner_id: owner.owner_id, owner_epoch: owner.epoch, ...event }) + '\n');
  emit({ type: 'run_start' });
  emit({ type: 'work_unit_start', phase: 'work-unit-author' });
  const record = (id: string, phase: string, segments: unknown[], reply: unknown, workUnitEvidence = false) => {
    const purpose = phase === 'work-unit-verifier' ? phase : 'questioning';
    const issued = writePhaseExecutionRequestMaterial({ context: { projectRoot: root, frameworkRoot, runDir, runId: manifest.run_id,
      reportDir: manifest.report_dir, feature: manifest.feature, phase, attemptId: id, workflowId: 'obligation-driven', track: 'full',
      chain: [phase], owner, adapter: 'codex', adapterModel: 'gpt-5.4', childEnv: {},
      runtimeFacts: { receiptRequired: false, resume: false, successor: false }, workInput: { material: { purpose, segments } },
    }, purpose, invokeId: id, issuedAt: new Date().toISOString(), gateTimeoutMs: 0, cleanupReserveMs: 0, preSnapshot: null,
    writeBoundary: { feature: manifest.feature, projectRoot: root, executionRole: 'verifier',
      domains: [], phaseOrder: [], diagnostics: [], unresolvedSourcePhases: [], protectedRoots: [] } });
    const directory = path.dirname(issued.reference.path);
    const output = JSON.stringify(reply);
    const outcome = JSON.stringify({ outcome: { invokeId: id, ok: true, output } });
    fs.writeFileSync(path.join(runDir, directory, 'design-result.json'), outcome);
    emit({ type: 'agent_invoke_start', phase, purpose, invoke_id: id, handoff_request: issued.reference });
    emit({ type: 'agent_invoke_end', phase, purpose, invoke_id: id, status: 'passed', exit_code: 0, provider_session_id: 'image-independent',
      readonly_enforced: true, completion_observed: true, independent_output_sha256: 'sha256:' + hash(outcome) });
    if (workUnitEvidence) {
      const original = directory + '/construction-output.txt';
      fs.writeFileSync(path.join(runDir, original), output);
      emit({ type: 'work_unit_evidence', phase, invoke_id: id, candidate_sha256: captureWorkUnitCandidate(root, manifest.feature, manifest.run_id),
        original: { path: original, sha256: hash(output) } });
    }
  };
  const sources = independentRequestSources(root, manifest);
  record('first', 'initial-design-expectations', [independentExpectationsInstruction(sources)], { items: [initial], interpretations: [] });
  const expectations = readIndependentRequestExpectations(root, manifest);
  assert(expectations);
  const material = independentComparisonMaterial(root, manifest, expectations);
  assert(material);
  record('comparison', 'initial-design-comparison', [material.instruction, material.basis], { findings: [finding], ownership: [],
    corrections: [{ ...revised, misread_condition: undefined, source_requirements: [revised.source_anchor] }] });
  const before = readIndependentDesignComparison(root, manifest);
  assert(before);
  assert.deepEqual(before.corrections, []);
  assert(!before.pendingUserSources?.length && !before.correctionProblems?.length);
  const [problem] = before.imageCorrectionProblems ?? [];
  assert(problem && problem.expectation === 0 && problem.source_ref === image);
  assert.match(problem.reason, /漏列.*主按钮显示文字/);
  const verdict = (id: string, reply: unknown, selection?: true) => {
    const { expectations, numbers } = readWorkUnitExpectations(root, manifest.feature, manifest.run_id);
    record(id, 'work-unit-verifier', [{ expectations, expectation_numbers: numbers, tools: [], required_operations: [], selection,
      candidate_sha256: captureWorkUnitCandidate(root, manifest.feature, manifest.run_id) }], reply, true);
  };
  return { ...fixture, root, frameworkRoot, manifest, runDir, owner, emit, problem, verdict, record };
}

export function runAll() {
  return runUnitCasesAsync([{
    name: 'knowledge changes renew only the design opinion and retain an independently accepted image correction',
    run() {
      const f = room();
      try {
        const initial = readIndependentRequestExpectations(f.root, f.manifest)!;
        const read = () => readIndependentDesignComparison(f.root, f.manifest)!;
        assert.equal(read().knowledgeCurrent, true);
        const file = putPlugin(f.root, 'engineering-recovery', { declaration: { bindings: {
          recovery: { at: 'feature.before_phase_work@1', phase: 'coding', kind: 'knowledge', ref: 'recovery.md' },
        } }, files: { 'recovery.md': '错误 E1 的真实恢复规则。' } });
        assert.equal(read().knowledgeCurrent, false);
        const current = independentComparisonMaterial(f.root, f.manifest, initial)!;
        const source = current.knowledge.bindings.find(binding => binding.enabled)!;
        assert(source && source.path && source.resource_sha256);
        const knowledgeFinding = { knowledge_ref: { path: source.path, sha256: source.resource_sha256 },
          design_ref: finding.design_ref, difference: '错误恢复没有保留 E1', close_condition: '原始错误后可核 E1 并重试' };
        f.record('knowledge-comparison', 'initial-design-comparison', [current.instruction, current.basis, { extension_verifier_knowledge: current.knowledge }], {
          findings: [finding], ownership: [], corrections: [correction], knowledge_findings: [knowledgeFinding],
        });
        assert.equal(read().knowledgeCurrent, true);
        assert.deepEqual(read().knowledgeFindings, [knowledgeFinding]);
        const accepted = read().corrections;
        assert.equal(accepted?.length, 1);
        fs.writeFileSync(path.join(file, 'recovery.md'), '错误 E2 的真实恢复规则。');
        assert.equal(read().knowledgeCurrent, false);
        assert.deepEqual(read().knowledgeFindings, []);
        assert.deepEqual(read().corrections, accepted);
        assert.deepEqual(read().findings, [finding]);
        const updated = independentComparisonMaterial(f.root, f.manifest, initial, accepted)!;
        f.record('updated-knowledge-comparison', 'initial-design-comparison', [updated.instruction, updated.basis, { extension_verifier_knowledge: updated.knowledge }], {
          findings: [], ownership: [], knowledge_findings: [knowledgeFinding],
        });
        assert.equal(read().knowledgeCurrent, true);
        assert.deepEqual(read().corrections, accepted);
        assert.deepEqual(read().knowledgeFindings, []);
        assert(read().findingProblems?.some(problem => problem.includes('knowledge_findings[0]')));
        const prior = read();
        const ruleFile = path.join(file, 'recovery.md');
        const ruleBytes = fs.readFileSync(ruleFile);
        const disabled = withExtensionWrite(f.root, f.frameworkRoot, () => recordExtensionManagementWrites(f.root, observeWrite =>
          changeExtension('disable', { projectRoot: f.root, frameworkRoot: f.frameworkRoot, ability: 'engineering-recovery', binding: 'recovery', observeWrite })));
        assert(disabled.changed && !disabled.outcomes.some(outcome => outcome.state === 'failed'));
        assert.deepEqual(fs.readFileSync(ruleFile), ruleBytes);
        const empty = independentComparisonMaterial(f.root, f.manifest, initial, accepted)!;
        assert(!empty.knowledge.bindings.some(binding => binding.selected));
        const segments = [empty.instruction, empty.basis, { extension_verifier_knowledge: empty.knowledge }];
        f.record('incomplete-knowledge-comparison', 'initial-design-comparison', segments, { knowledge_findings: [] });
        const incomplete = read();
        assert(incomplete, 'a malformed recheck must not obscure the effective historical comparison');
        assert.equal(incomplete.invokeId, prior.invokeId);
        assert.equal(incomplete.knowledgeCurrent, false);
        assert.deepEqual(incomplete.corrections, accepted);
        assert.deepEqual(incomplete.findings, prior.findings);
        assert.deepEqual(incomplete.ownership, prior.ownership);
        assert(initialDesignComparisonKnowledgePending(f.root, f.frameworkRoot, f.manifest));
        assert.deepEqual(readWorkUnitExpectations(f.root, f.manifest.feature, f.manifest.run_id).expectations[0].source_requirements,
          correction.source_requirements);
        f.record('incomplete-again', 'initial-design-comparison', segments, { findings: [] });
        assert.deepEqual(read().findingProblems, incomplete.findingProblems, 'the same incomplete shape supplies a stable retry reason');
        f.record('complete-disabled-comparison', 'initial-design-comparison', segments, { findings: [], ownership: [], knowledge_findings: [] });
        assert.equal(read().knowledgeCurrent, true);
        assert.deepEqual(read().corrections, accepted);
        assert.deepEqual(read().findings, prior.findings);
        assert.deepEqual(read().ownership, prior.ownership);
        assert.equal(readIndependentRequestExpectations(f.root, f.manifest)?.invokeId, initial.invokeId);
        assert.deepEqual(readWorkUnitExpectations(f.root, f.manifest.feature, f.manifest.run_id).expectations[0].source_requirements,
          correction.source_requirements);
      } finally {
        clearFrameworkConfigCache();
        fs.rmSync(f.root, { recursive: true, force: true });
      }
    },
  }, {
    name: 'signed same-image refusal reaches both normal dispatches without replacing the original criterion',
    async run() {
      const f = room();
      const controller = new AbortController();
      const prompts: string[] = [];
      try {
        const observation = { kind: 'author', blueprintPath: f.blueprintFile, candidatesPath: path.join(f.runDir, 'candidates.json'),
          issues: [] } as InitialDesignObservation;
        const text = initialDesignAuthorInstruction({ projectRoot: f.root, frameworkRoot: f.frameworkRoot, manifest: f.manifest,
          observation, autonomyAuthorized: false });
        assert(text.includes(f.problem.reason) && text.includes(finding.difference) && text.includes(group(misread)));
        assert.match(text, /原图订正未采信.*现行判据/);
        assert.doesNotMatch(text, /上次裁决订正未采信/);
        __testing_setInvokeAgent(async (launch, _cwd, options) => {
          options?.beforeSpawn?.();
          const id = options?.extraEnv?.MAISON_GOAL_ATTEMPT;
          assert(id);
          const issued = readExecutionRequestOriginal(f.runDir, id);
          const prompt = issued?.request.context.instruction ?? '';
          prompts.push(prompt);
          assert(prompt.includes(f.problem.reason) && prompt.includes(finding.difference));
          assert(prompt.includes(group(misread)) && prompt.includes(image));
          assert.doesNotMatch(prompt, /上次裁决订正未采信/);
          const independent = options?.readonlyInvocation === true;
          const sid = independent ? 'image-independent' : 'fixture-author';
          if (independent) controller.abort();
          const raw = [{ type: 'thread.started', thread_id: sid }, { type: 'item.completed', item: {
            type: 'agent_message', text: JSON.stringify(independent ? { results: [] } : { verify: [0] }),
          } }, { type: 'turn.completed' }].map(row => JSON.stringify(row)).join('\n') + '\n';
          return { exitCode: 0, command: launch.label, stdout: raw, stderr: '', completion_observed: true,
            readonly_enforced: independent, provider_session_id: sid };
        });
        await new GoalPhaseRuntime({ executionControls: { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) } })
          .constructWorkUnit(f.manifest, f.root, f.frameworkRoot, f.owner, f.emit);
        assert.equal(prompts.length, 2, 'the existing owner choice issues the one requested independent check');
        assert.deepEqual(readWorkUnitExpectations(f.root, f.manifest.feature, f.manifest.run_id).expectations, [criterion]);
      } finally {
        __testing_setInvokeAgent(null);
        clearFrameworkConfigCache();
        fs.rmSync(f.root, { recursive: true, force: true });
      }
    },
  }, {
    name: 'accepted same-image correction retires only the narrowly identified false premise and preserves other failures',
    run() {
      for (const mixed of [false, true]) {
        const f = room();
        try {
          const read = () => readWorkUnitCompletion(f.root, f.manifest.feature, f.manifest.run_id)!;
          const candidate = captureWorkUnitCandidate(f.root, f.manifest.feature, f.manifest.run_id);
          f.verdict('old-verdict', { results: [{ expectation: 0, status: 'counterexample', actual: mixed ? '图标在右侧且主按钮无文字' : '图标实际在右侧',
            evidence: [product + '#L1', ...mixed ? [product + '#L2'] : []], source_requirements: [misread, ...mixed ? [retained] : []] }] });
          assert.equal(read().workUnitResults[0].status, 'counterexample');
          f.verdict('grounded-correction', { corrections: [correction] }, true);
          const now = read();
          assert.equal(now.candidateSha256, candidate);
          assert.deepEqual(now.workUnitResults[0].expectation.source_requirements, correction.source_requirements);
          assert.equal(now.workUnitResults[0].status, mixed ? 'counterexample' : 'missing_evidence');
          assert.equal(now.completionEligible, false);
          assert.equal(readWorkUnitExpectations(f.root, f.manifest.feature, f.manifest.run_id).designCorrectionProblems.length, 0);
          if (mixed) {
            assert(now.workUnitResults[0].evidence.includes(product + '#L2'));
            assert.match(now.workUnitResults[0].actual, /保留仍有证据的事实/);
          } else assert(!now.workUnitResults[0].evidence.includes(product + '#L1'));
          f.verdict('new-verdict', { results: [{ expectation: 0, status: 'satisfied', actual: '当前原件按修正后的口径核对',
            evidence: [product + '#L1'], source_requirements: correction.source_requirements }] });
          assert.equal(read().workUnitResults[0].status, mixed ? 'counterexample' : 'satisfied');
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(f.root, { recursive: true, force: true });
        }
      }
    },
  }, {
    name: 'an accepted negation retires the replaced image failure even when its short text still occurs',
    run() {
      const earlier = '显示帮助图标';
      const later = '不显示帮助图标';
      const initial = { ...criterion, expected_result: group(earlier), close_condition: group(earlier),
        source_requirements: [group(earlier), retained, caption] };
      const revision = { ...correction, source_anchor: later, misread_condition: earlier, expected_result: group(later), close_condition: group(later),
        source_requirements: [group(later), retained, caption] };
      const f = room(initial, revision);
      try {
        const read = () => readWorkUnitCompletion(f.root, f.manifest.feature, f.manifest.run_id)!;
        const candidate = captureWorkUnitCandidate(f.root, f.manifest.feature, f.manifest.run_id);
        const evidence = [product + '#L1'];
        f.verdict('old-reading', { results: [{ expectation: 0, status: 'counterexample', actual: '没有显示帮助图标',
          source_requirements: [earlier], evidence }] });
        assert.equal(read().workUnitResults[0].status, 'counterexample');
        f.verdict('negating-correction', { corrections: [revision] }, true);
        assert.deepEqual(read().workUnitResults[0].expectation.source_requirements, revision.source_requirements);
        assert.equal(read().workUnitResults[0].status, 'missing_evidence');
        f.verdict('new-reading', { results: [{ expectation: 0, status: 'satisfied', actual: '原件可核对该面板不显示帮助图标',
          source_requirements: revision.source_requirements, evidence }] });
        assert.equal(read().candidateSha256, candidate);
        assert.equal(read().workUnitResults[0].status, 'satisfied');
      } finally {
        clearFrameworkConfigCache();
        fs.rmSync(f.root, { recursive: true, force: true });
      }
    },
  }, {
    name: 'removing an assumption together with an image misread cannot discard a separate user-condition failure',
    run() {
      const assumption = '再次打开面板确认';
      const initial = { ...criterion, close_condition: `${criterion.close_condition}，${assumption}`, model_assumptions: [assumption] };
      const revision = { ...correction, remove_model_assumptions: [assumption] };
      for (const hasRetainedFailure of [true, false]) {
        const f = room(initial, revision);
        try {
          const read = () => readWorkUnitCompletion(f.root, f.manifest.feature, f.manifest.run_id)!;
          const evidence = [product + '#L1', ...hasRetainedFailure ? [product + '#L2'] : []];
          f.verdict('mixed-old-reading', { results: [{ expectation: 0, status: 'counterexample',
            actual: hasRetainedFailure ? '图标在标题右侧，未再次打开，而且主按钮无文字' : '图标在标题右侧，未再次打开',
            source_requirements: [misread, ...hasRetainedFailure ? [retained] : []], failed_assumptions: [assumption], evidence }] });
          assert.equal(read().workUnitResults[0].status, 'counterexample');
          f.verdict('mixed-correction', { corrections: [revision] }, true);
          const now = read();
          assert.deepEqual(now.workUnitResults[0].expectation.source_requirements, correction.source_requirements);
          assert.equal(now.workUnitResults[0].expectation.model_assumptions, undefined);
          assert.equal(now.workUnitResults[0].status, hasRetainedFailure ? 'counterexample' : 'missing_evidence');
          if (hasRetainedFailure) {
            assert(now.workUnitResults[0].evidence.includes(product + '#L2'));
            assert(now.completionBlocking.some(item => item.id === 'open_finding' && item.action === 'repair'
              && item.evidence?.includes(product + '#L2')));
          }
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(f.root, { recursive: true, force: true });
        }
      }
    },
  }]);
}
