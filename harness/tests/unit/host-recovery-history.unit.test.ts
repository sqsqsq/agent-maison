import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { gunzipSync } from 'zlib';
import * as YAML from 'yaml';
import { loadScopeRevisions } from '../../scripts/utils/goal-run-creation';
import { effectiveScopeView, authorizedScopePhases } from '../../scripts/utils/execution-scope';
import { loadWorkflowSpec } from '../../workflow-loader';
import type { GoalRunEvent } from '../../scripts/utils/goal-runner-phase';
import { constructionWriteChain } from '../../scripts/utils/design-questioning-construction';
import { assessDesignQuestioning, questioningDependencyChanges, reusableDesignQuestioning } from '../../scripts/utils/design-repair-unattended';
import { createIndependentQuestioningResult, mandatoryQuestioningScopes, questioningValidationIssues, readSignedQuestioningScopes, selectQuestioningScopes } from '../../scripts/utils/blueprint-questioning';
import { blueprintIdentityIssues } from '../../scripts/utils/blueprint-addressing';
import { resolveCurrentDisposition } from '../../scripts/utils/check-disposition';
import { readCurrentDispositionInput } from '../../scripts/utils/verify-feature-completion';
import { parseIssueVerificationBlock } from '../../scripts/utils/repair-candidates';
import { auditHostHistory, type HistoryEvent } from '../utils/host-history-audit';
import type { UnitCaseResult } from '../run-unit';

export const historyRoot = path.resolve(__dirname, '../fixtures/host-recovery-history');
export function readHostHistory(suffix: string, group = '20261016') {
  const dir = path.join(historyRoot, group, fs.readdirSync(path.join(historyRoot, group)).find(name => name.endsWith(suffix))!);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const events = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)) as HistoryEvent[];
  return { dir, manifest, events };
}

const acceptanceHistoryRoot = path.join(historyRoot, '20261130-acceptance-closure');
const acceptanceHistoryText = (name: string): string => fs.readFileSync(path.join(acceptanceHistoryRoot, name), 'utf8');
const acceptanceHistoryJson = (name: string) => JSON.parse(acceptanceHistoryText(name));
const december2Root = path.join(historyRoot, '20261202-open-card-recovery');
const december2Bytes = (name: string) => fs.readFileSync(path.join(december2Root, name));
const december2Json = (name: string) => JSON.parse(december2Bytes(name).toString('utf8'));
const december2Events = (name: string) => december2Bytes(name).toString('utf8').trim().split('\n').map(line => JSON.parse(line));
const designRoutingRoot = path.join(historyRoot, '20261202-523706-design-routing');
const designRoutingJson = (name: string) => JSON.parse(fs.readFileSync(path.join(designRoutingRoot, name), 'utf8'));

const cases: Array<{ name: string; run(): void }> = [
  { name: '523706 preserves the original collision and duplicate current decisions return to the author', run() {
    const original = fs.readFileSync(path.join(designRoutingRoot, 'duplicate-home-card-mode.yaml'));
    const source = JSON.parse(fs.readFileSync(path.join(historyRoot, 'sources.json'), 'utf8')).files.find((entry: { file: string }) =>
      entry.file === '20261202-523706-design-routing/duplicate-home-card-mode.yaml');
    assert.equal(createHash('sha256').update(original).digest('hex'), source.sha256);
    const facts = YAML.parse(original.toString('utf8')) as Array<{ fact_id: string; value: { behavior: string }; provenance: { source_ref: string } }>;
    assert.deepEqual(facts.map(fact => fact.fact_id), ['fact.code.home-card-mode', 'fact.code.home-card-mode']);
    assert.equal(facts[0].provenance.source_ref, facts[1].provenance.source_ref);
    assert.notEqual(facts[0].value.behavior, facts[1].value.behavior);
    const local = { node_id: 'same-local', acceptance: { criteria: [{ id: 'AC-01' }] } };
    const authoredBy = 'design-author';
    const decisions = facts.map(fact => ({ decision_id: 'home-card-mode', status: 'decided_with_authority', owner: authoredBy,
      resolution: fact.value.behavior, verification_refs: [fact.provenance.source_ref] }));
    const before = { blueprint_id: 'bc-openCard-2', decisions_and_gaps: { decisions, gaps: [] }, review_summary: { authored_by: authoredBy }, design_views: [
      { view_id: 'logical', applicability: 'applicable', evolution_impact: 'changed', nodes: [local] },
      { view_id: 'development', applicability: 'applicable', evolution_impact: 'changed', nodes: [structuredClone(local)] },
    ] };
    const blueprintIssues = blueprintIdentityIssues(before);
    assert.equal(blueprintIssues.length, 1);
    const [collision] = blueprintIssues;
    assert.equal(collision.id, 'blueprint_address_duplicate');
    assert.match(collision.message, /decisions\[0\]\.decision_id.*来源\/引用=.*HomeRepository\.ets.*decisions\[1\]\.decision_id.*来源\/引用=.*HomeRepository\.ets/);
    assert.deepEqual(collision.evidence, ['bc-openCard-2/decision:home-card-mode']);
    const disposition = resolveCurrentDisposition(readCurrentDispositionInput({ endpoint: 'design',
      projectRoot: designRoutingRoot, blueprintPath: path.join(designRoutingRoot, 'component-blueprint.yaml'), blueprint: before, blueprintIssues }));
    assert.equal(disposition.completionBlocking.length, 1);
    assert.equal(disposition.completionBlocking[0].action, 'repair');
    assert.equal(disposition.completionBlocking[0].owner, 'component-design');
    assert.equal(blueprintIdentityIssues({ data_domains: [
      { data_domain_id: 'ledger' }, { data_domain_id: 'data_domain:ledger' },
    ] }).length, 1, 'the selector compares equivalent data-domain aliases in one authority domain');
    const clean = structuredClone(before);
    clean.decisions_and_gaps.decisions[1].decision_id = 'home-card-mode-source';
    assert.deepEqual(blueprintIdentityIssues(clean), []);
    const items = mandatoryQuestioningScopes(clean).map(scope_ref => ({
      scope_ref, scope_kind: 'view', disposition: 'open_decision', question: '原术语待定', answer: '保留约束', owner: authoredBy,
      evidence_refs: ['duplicate-home-card-mode.yaml'], verification_refs: ['duplicate-home-card-mode.yaml'],
      provenance: { source_ref: 'duplicate-home-card-mode.yaml', evidence_strength: 'authoritative' },
    }));
    assert(items.length > 0);
    const previous = createIndependentQuestioningResult({ items, providerId: 'independent-questioning', authoredBy });
    assert.deepEqual(questioningValidationIssues(clean, previous, designRoutingRoot), [], 'the reusable answer must pass the normal questioning checks');
    assert(selectQuestioningScopes(before, clean, previous).length > 0, 'ambiguous old identity cannot sign the repaired blueprint');
    assert.deepEqual(selectQuestioningScopes(clean, clean, previous), []);
  } },
  { name: '523706 pending candidate refers to the blueprint bytes written by the same recorded design author', run() {
    const pending = designRoutingJson('candidate-blueprint-ref.json');
    const author = designRoutingJson('author-candidate-handback.json');
    const source = JSON.parse(fs.readFileSync(path.join(historyRoot, 'sources.json'), 'utf8')).files.find((entry: { file: string }) =>
      entry.file === '20261202-523706-design-routing/candidate-blueprint-ref.json');
    const [candidate, blueprint] = author.owned;
    assert.equal(author.invoke_id, 'initial-design-author-i20');
    assert(candidate.path.endsWith('/change-unit-candidates.json') && candidate.post_sha256 === source.source_sha256);
    assert(blueprint.path.endsWith('/component-blueprint.yaml') && `sha256:${blueprint.post_sha256}` === pending.component_blueprint_ref.artifact_sha256);
    assert.equal(pending.component_blueprint_ref.revision, 2);
  } },
  { name: '12-02 field refusals and point verdicts preserve the actual scope and failed terminal', run() {
    const phases = ['spec', 'plan', 'testing'];
    const refusals = phases.map(phase => december2Events(phase + '-refusal.jsonl')[0]);
    assert.deepEqual(refusals.map(row => row.phase), phases);
    assert(refusals.every(row => row.decision.startsWith('declined:') && row.must_review));
    const verdicts = parseIssueVerificationBlock(december2Bytes('i9-verdicts.md').toString('utf8'));
    assert(verdicts.ok, verdicts.reason);
    assert.equal(verdicts.entries.filter(row => row.issue === 'open_finding:CR-001').length, 5);
    assert.equal(verdicts.entries.filter(row => row.issue === 'open_finding:CR-003').length, 1);
    assert(verdicts.entries.every(row => row.verdict === 'confirmed' && row.repair_owner === undefined));
    for (const refusal of refusals) {
      assert.equal(verdicts.entries.filter(row => row.evidence?.includes(refusal.gate_id.split(':')[1])).length, 1);
    }
    const field = december2Events('field-scope-revisions.jsonl');
    const [controlled] = december2Events('controlled-scope-revision-6.jsonl');
    assert.deepEqual(field.map(row => [row.revision_index, row.trigger.phase]), [[5, 'review'], [6, 'spec'], [7, 'review']]);
    assert.deepEqual(controlled.trigger, { phase: 'plan', check_id: 'design_scope_facts' });
    assert.equal(controlled.revision_index, 6);
    assert.equal(controlled.previous_scope_fingerprint, field[1].previous_scope_fingerprint);
    assert.deepEqual(controlled.reused_phases[0].obligation_ids, ['design-context:candidate', 'design-decision:CR-003']);
    assert.notEqual(controlled.relevant_obligations[0].contracts[0], field[1].relevant_obligations[0].contracts[0]);
    const [halt, childEnd] = december2Events('field-cu-terminal.jsonl');
    const [rootEnd] = december2Events('field-root-terminal.jsonl');
    assert.equal(halt.phase, 'spec');
    assert.equal(halt.design_authority, undefined);
    assert([halt, childEnd, rootEnd].every(row => row.halt_reason === 'declared_product_layer_missing'));
    assert([childEnd, rootEnd].every(row => row.status === 'HALTED'));
  } },
  { name: '12-02 original construction writes leave only real design and dependency changes in repair questioning', run() {
    const signing = december2Json('i10-signing.json');
    const pre = december2Json('i10-snapshot.json');
    const observation = december2Json('control-comparison-signing.json');
    const observed = december2Json('control-comparison-snapshot.json');
    const manifest = december2Json('questioning-cu-identity.json');
    assert.equal(manifest.delivery_origin.run_id, signing.run_id);
    const events: GoalRunEvent[] = december2Events('r5-construction-writes.jsonl');
    const original = YAML.parse(gunzipSync(december2Bytes('i10-preimage.yaml.gz')).toString('utf8'));
    const previous = JSON.parse(gunzipSync(december2Bytes('published-questioning.json.gz')).toString('utf8'));
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'open-card-repair-questioning-'));
    const index = 'doc/component-index.yaml';
    try {
      fs.mkdirSync(path.join(projectRoot, 'doc'));
      fs.writeFileSync(path.join(projectRoot, index), gunzipSync(december2Bytes('component-index.yaml.gz')));
      fs.writeFileSync(path.join(projectRoot, 'doc/module-catalog.yaml'), YAML.stringify({ modules: [
        { name: 'CommUI', layer: '05-SystemBase', format: 'HAR' }, { name: 'WalletMain', layer: '02-Feature', format: 'HAR' },
      ] }));
      const writes = constructionWriteChain([{ manifest, events }], signing.ts, observation.ts);
      const anchors = structuredClone(original);
      const ac29 = anchors.design_views[0].nodes[0].acceptance.criteria.find((row: { id: string }) => row.id === 'AC-29');
      assert(ac29);
      assert.equal(ac29.checkpoint.forbidden_element_ids, undefined);
      ac29.checkpoint.forbidden_element_ids = december2Json('control-ac29-anchor.json');
      const moduleBoundaries = structuredClone(original);
      moduleBoundaries.app_lens.module_boundaries.answer += '（受控的独立变化）';
      const blueprintPath = path.join(projectRoot, 'doc/design-repair/component-blueprint.yaml');
      const priorBoundary = { signedBoundary: { ...pre.boundary, projectRoot }, snapshotOptions: pre.options,
        observedSnapshotBoundary: { ...observed.boundary, projectRoot }, observedSnapshotOptions: observed.options };
      const compare = (blueprint: typeof original, constructionWrites?: typeof writes, observedSnapshot = observed.snapshot) =>
        assessDesignQuestioning({ projectRoot, blueprintPath,
          blueprint, beforeDocument: original, previous, beforeSnapshot: pre.snapshot, observedSnapshot,
          ...priorBoundary, constructionWrites });
      const oldComparison = compare(original);
      const oldAnchorScopes = compare(anchors).selectedScopes;
      assert.equal(oldComparison.selectedScopes.length, 20);
      assert.equal(oldAnchorScopes.length, 21);
      assert.equal(oldComparison.affectedDependencies.length, 8);
      for (const dependency of oldComparison.affectedDependencies) {
        const relative = path.relative(projectRoot, dependency.path).replace(/\\/g, '/');
        const earlier = pre.snapshot.entries.find((row: { path: string }) => row.path === relative);
        assert(writes(relative, earlier.sha256, dependency.sha256), relative);
      }
      const unchanged = compare(original, writes);
      assert.deepEqual(unchanged.affectedDependencies.flatMap(dep => dep.references ?? []), [index]);
      assert.deepEqual(unchanged.selectedScopes, ['view:development']);
      const six = compare(anchors, writes).selectedScopes;
      assert.deepEqual(six, ['view:logical', 'view:runtime', 'flow:open-card-persist',
        'view:development', 'relation:rel.flow-to-result-page', 'app_lens:data_producers_consumers']);
      assert.deepEqual(compare(moduleBoundaries, writes, pre.snapshot).selectedScopes, ['app_lens:module_boundaries']);

      type Answer = { scope_ref: string };
      const answers: Answer[] = previous.items;
      const replay = { projectRoot, blueprintPath, blueprint: anchors, beforeDocument: anchors,
        beforeBlueprint: YAML.stringify(anchors), previousBlueprint: original, previousSnapshot: pre.snapshot, previous,
        preSnapshot: observed.snapshot, postSnapshot: observed.snapshot, observedSnapshot: observed.snapshot,
        providerId: 'design-repair-questioning', completed: true, previousComparison: { ...priorBoundary, constructionWrites: writes },
        output: JSON.stringify({ items: answers.filter(item => six.includes(item.scope_ref)) }) };
      const replayed = reusableDesignQuestioning(replay);
      assert((replayed?.items as Answer[]).some(item => item.scope_ref === 'view:deployment'));
      const signedOldRequest = readSignedQuestioningScopes(observed.signedScopesMaterial);
      assert(signedOldRequest);
      assert.deepEqual([...signedOldRequest.keys()], oldAnchorScopes);
      const signedReplay = reusableDesignQuestioning({ ...replay, signedScopes: signedOldRequest });
      assert(!(signedReplay?.items as Answer[]).some(item => item.scope_ref === 'view:deployment'));

      const file = oldComparison.affectedDependencies.find(dep => !dep.references)!;
      const relative = path.relative(projectRoot, file.path).replace(/\\/g, '/');
      const earlier = pre.snapshot.entries.find((row: { path: string }) => row.path === relative);
      const future = [...events,
        { type: 'agent_invoke_start', phase: 'work-unit-author', invoke_id: 'control-after-request', ts: '2026-12-02T12:00:00.000Z' },
        { type: 'phase_write_observed', phase: 'work-unit-author', invoke_id: 'control-after-request', ts: '2026-12-02T12:01:00.000Z',
          owned: [{ path: relative, pre_sha256: file.sha256, post_sha256: 'a'.repeat(64) }] },
      ] as GoalRunEvent[];
      assert.equal(constructionWriteChain([{ manifest, events: future }], signing.ts)(relative, earlier.sha256, file.sha256), undefined);
      assert(constructionWriteChain([{ manifest, events: future }], signing.ts, observation.ts)(relative, earlier.sha256, file.sha256));
    } finally { fs.rmSync(projectRoot, { recursive: true, force: true }); }
  } },
  { name: 'open-card original CU writes explain the i14 source and component-index recheck', run() {
    const history = path.join(historyRoot, '20261201-open-card-recovery');
    const raw = (file: string) => fs.readFileSync(path.join(history, file), 'utf8');
    const events = (file: string) => raw(file).trim().split(/\r?\n/).map(line => JSON.parse(line));
    const manifest = JSON.parse(raw('cu-identity.json'));
    const cuEvents = events('cu-events.jsonl');
    const snapshot = JSON.parse(raw('i9-source-baseline.json'));
    const signing = events('root-events.jsonl').find(event => event.type === 'agent_invoke_start' && event.invoke_id === snapshot.invoke_id);
    const index = 'doc/component-index.yaml';
    const { produced: [firstIndexWrite] } = cuEvents.find(event => event.producer === 'component-index');
    // The capture retained this original preimage in its own file.
    firstIndexWrite.preimage_base64 = Buffer.from(raw('component-index-before.yaml')).toString('base64');
    const actual = cuEvents.flatMap(event => event.owned ?? []) as Array<{ path: string; pre_sha256: string | null; post_sha256: string }>;
    const observed = { sha256: 'excerpt', failureReason: null, entries: [...actual.map(row => ({ path: row.path, kind: 'file' as const, sha256: row.post_sha256 })),
      { path: index, kind: 'file' as const, sha256: createHash('sha256').update(raw('component-index-after.yaml')).digest('hex') }] };
    const i14Inputs = JSON.parse(raw('i14-dependencies.md').split('\n\n(actual blueprint changes)')[0].split('\n').slice(1).join('\n'));
    const refs = [index, ...actual.filter(row => i14Inputs.some((entry: { sha256: string }) => row.post_sha256 === entry.sha256)).map(row => row.path)];
    assert.equal(refs.length, 3);
    const blueprint = { blueprint_id: manifest.delivery_origin.feature, discovery: { inputs: { knowledge_assets: [
      { asset_id: 'knowledge.component-index', path: index, kind: 'component_index', consumed_for: '页面/组件资产选型（reuse/custom）' },
    ] } } };
    const previous = { items: [{ evidence_refs: refs }] };
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'open-card-questioning-'));
    try {
      fs.mkdirSync(path.join(project, 'doc'));
      fs.writeFileSync(path.join(project, index), raw('component-index-after.yaml'));
      fs.writeFileSync(path.join(project, 'doc/module-catalog.yaml'), YAML.stringify({ modules: [
        { name: 'CommUI', layer: '05-SystemBase', format: 'HAR' }, { name: 'WalletMain', layer: '02-Feature', format: 'HAR' },
      ] }));
      const signedBoundary = { projectRoot: project, feature: blueprint.blueprint_id, protectedRoots: ['02-Feature', 'doc'], executionRole: 'verifier' as const,
        domains: [], diagnostics: [], phaseOrder: [], unresolvedSourcePhases: [] };
      const compare = (constructionWrites?: ReturnType<typeof constructionWriteChain>,
        assets: readonly unknown[] = blueprint.discovery.inputs.knowledge_assets) => questioningDependencyChanges(project,
        { ...blueprint, discovery: { inputs: { knowledge_assets: assets } } }, { ...snapshot.pre_snapshot, failureReason: null }, undefined,
        observed, previous, { signedBoundary, constructionWrites });
      assert.deepEqual(new Set(compare().map(dep => path.relative(project, dep.path).replace(/\\/g, '/'))), new Set(refs));
      const writes = constructionWriteChain([{ manifest, events: cuEvents }], signing.ts);
      assert.deepEqual(compare(writes), [], 'the real source and index writes should preserve the signed conclusions');
      assert.deepEqual(compare(writes, [index]), [], 'string registrations keep the same index semantics');
      assert.deepEqual(compare(writes, []).flatMap(dep => dep.references ?? []), [index], 'an unregistered bare reference still cites full index bytes');
      const source = actual.find(row => row.pre_sha256 !== null && refs.includes(row.path))!;
      assert(writes(source.path, source.pre_sha256, source.post_sha256));
      assert.equal(writes(source.path, source.pre_sha256, 'a'.repeat(64)), undefined, 'a later file change is a different comparison input');
      const withoutWindow = constructionWriteChain([{ manifest, events: cuEvents.filter(event => event.type !== 'agent_invoke_start') }], signing.ts);
      assert.equal(withoutWindow(source.path, source.pre_sha256, source.post_sha256), undefined);

      // Keep the writer's continuous index chain but model an externally edited selected component before its refresh.
      const latest = YAML.parse(raw('component-index-after.yaml'));
      const external = latest.components.find((asset: { symbol: string }) => asset.symbol === 'buildAddBankCardPage');
      const explained = latest.components.find((asset: { symbol: string }) => asset.symbol === 'buildAddCardEntryPage');
      const externalSha = 'b'.repeat(64);
      external.source_fingerprint = `sha256:${externalSha}`;
      external.props = ['externalNewRequiredProp'];
      const generated = YAML.stringify(latest);
      fs.writeFileSync(path.join(project, index), generated);
      const indexSha = createHash('sha256').update(generated).digest('hex');
      const simulated = structuredClone(cuEvents);
      const indexWrites = simulated.filter(event => event.producer === 'component-index');
      indexWrites.at(-1).produced[0].post_sha256 = indexSha;
      for (const event of simulated) if (event.owned) event.owned = event.owned.filter((row: { path: string }) => row.path !== external.file);
      const current = { ...observed, entries: observed.entries.map(entry => ({ ...entry,
        sha256: entry.path === index ? indexSha : entry.path === external.file ? externalSha : entry.sha256 })) };
      const selection = { items: [{ evidence_refs: [`${index}#${external.id}`] }, { evidence_refs: [`${index}#${explained.id}`] }] };
      const constructionWrites = constructionWriteChain([{ manifest, events: simulated }], signing.ts);
      const changed = questioningDependencyChanges(project, blueprint, { ...snapshot.pre_snapshot, failureReason: null }, undefined, current,
        selection, { signedBoundary, constructionWrites });
      assert.deepEqual(changed.flatMap(dep => dep.references ?? []), [`${index}#${external.id}`]);
    } finally { fs.rmSync(project, { recursive: true, force: true }); }
  } },
  { name: 'acceptance history diagnoses repair references promoted to tested code and repeated UT', run() {
    const run = acceptanceHistoryJson('run-identity.json');
    assert.equal(run.run_id, '20261130T145155Z-ddc805');
    const [visual, refreshed, report] = acceptanceHistoryJson('scope-revisions.json');
    assert.deepStrictEqual([visual.revision_index, refreshed.revision_index, report.revision_index], [2, 9, 10]);
    assert.deepStrictEqual(visual.execution_scope.obligation_ids, refreshed.execution_scope.obligation_ids);
    const reportId = 'device-evidence:CR-306';
    assert.deepStrictEqual(report.execution_scope.obligation_ids.filter((id: string) =>
      !refreshed.execution_scope.obligation_ids.includes(id)), [reportId]);
    assert.deepStrictEqual(visual.revision_input.request.impact, report.revision_input.request.impact);
    for (const [revision, id, fileNames] of [
      [visual, 'device-evidence:visual_diff_capture', ['visual-diff-nav.json']],
      [report, reportId, ['summary.json', 'test-report.md']],
    ]) {
      const obligation = revision.execution_scope.referenced_obligations.find((item: { id: string }) => item.id === id);
      const code = obligation.basis.find((item: { input_id: string }) => item.input_id === 'tested_code');
      assert.equal(code.source.provider_id, 'derive.codebase');
      assert.deepStrictEqual(code.source_refs.map((file: string) => path.basename(file)), fileNames);
    }
    const { snapshots, adjacent_ut_start_diffs: diffs } = acceptanceHistoryJson('testing-and-ut-inputs.json');
    const testing = snapshots.filter((item: { phase: string }) => item.phase === 'testing');
    assert.equal(testing.length, 6);
    for (let i = 0; i < testing.length; i += 2) {
      const [start, end] = testing.slice(i, i + 2);
      assert.equal(start.type, 'harness_start');
      assert.equal(end.type, 'harness_end');
      assert.equal(start.invoke_id, end.invoke_id);
      assert.notEqual(start.testing_report.contentHash, end.testing_report.contentHash);
    }
    assert.equal(diffs.length, 3);
    for (const diff of diffs) {
      assert.deepStrictEqual(diff.changed_paths.map((pathname: string) => pathname.split('/').slice(-2).join('/')), ['testing/test-report.md']);
    }
    const summary = acceptanceHistoryJson('testing-summary.json');
    assert.equal(summary.verdict, 'FAIL');
    assert.equal(summary.quality_axes.functional.verdict, 'FAIL');
    assert.equal(summary.blockers[0].id, 'pass_rate_calculated');
    assert.match(acceptanceHistoryText('testing-report.md'), /功能：PASS（hylyre 15\/15 通过/);
  } },
  { name: 'acceptance history diagnoses the TC-008 false green and preserves the CR-306 refusal', run() {
    const yaml = acceptanceHistoryText('acceptance.yaml');
    assert.match(yaml, /id: AC-12[\s\S]+展示空态提示，bcp_next 不可用\s+ut_layer: unit/);
    assert.match(yaml, /id: AC-9[\s\S]+6 位数字前 scs_next 禁用，6 位数字后 scs_next 可点击\s+ut_layer: device/);
    const derived = acceptanceHistoryText('tc-008-derived-plan.md');
    assert.match(derived, /"text":"12345"[\s\S]+"wait_for":\{"by_id":"scs_next"[\s\S]+"text":"123456"[\s\S]+"wait_for":\{"by_id":"scs_next"/);
    const trace = acceptanceHistoryJson('tc-008-trace.json');
    assert.equal(trace.outcome, 'success');
    assert.equal(trace.case_count, 15);
    assert.equal(trace.case.verification, 'passed');
    const [first, second, expected] = trace.case.steps.filter((step: { role: string }) => step.role === 'assertion');
    assert.deepStrictEqual([first.index, second.index], [19, 24]);
    assert.deepStrictEqual(first.selector.request, second.selector.request);
    assert.deepStrictEqual(first.selector.request, { kind: 'by_id', value: 'scs_next', match: null, constraints: {} });
    assert.equal(first.outcome.status, 'passed');
    assert.equal(second.outcome.status, 'passed');
    assert.equal(expected.outcome.status, 'skipped');
    const review = acceptanceHistoryText('review-i23.md');
    assert.match(review, /CR-304 \| MINOR[\s\S]+无法区分禁用\/可点/);
    assert.match(acceptanceHistoryText('author-i18-cr306.md'), /CR-306[\s\S]+每轮重新生成[\s\S]+需框架 writer/);
    assert.match(review, /机制可核、具体时点不可核[\s\S]+无原件可证/);
  } },
  { name: 'acceptance history diagnoses three revised UT source versions without a later independent judgment', run() {
    const dispatch = acceptanceHistoryJson('ut-dispatch-events.json');
    const i8Request = acceptanceHistoryJson('ut-i8-request.json');
    const i8DispatchRequest = acceptanceHistoryJson('ut-i8-dispatch-request.json');
    const lastRequest = acceptanceHistoryJson('ut-final-request.json');
    const summary = acceptanceHistoryJson('ut-final-summary.json');
    const i8Material = acceptanceHistoryJson('ut-i8-material.json');
    const lastMaterial = acceptanceHistoryJson('ut-final-material.json');
    const i8Result = acceptanceHistoryText('ut-i8-fail.md');
    assert.match(i8Result, new RegExp(`verifier_subject_id: ${i8Request.subject_id}\\s+verdict: FAIL`));
    assert.match(i8Result, /先手工 setPendingAddedCardNo 再 take，绕过了/);
    assert.match(acceptanceHistoryText('acceptance.yaml'), /id: AC-29[\s\S]+写入成功后 setPendingAddedCardNo/);
    assert.match(acceptanceHistoryText('review-i7.md'), /AC-29 \| 充分/);
    assert.deepStrictEqual(dispatch.verifier_invocations.map((record: { invoke_id: string }) => record.invoke_id), [i8DispatchRequest.invoke_id]);
    const writes = dispatch.writes.slice(1);
    assert.deepStrictEqual(writes.map((record: { source_line: number }) => record.source_line), [1810, 1978, 2266]);
    const first = writes[0].owned[0];
    assert.equal(first.pre_sha256, i8Material.files.find((file: { path: string }) => file.path === first.path).sha256);
    let previous = first.pre_sha256;
    for (const { owned: [write] } of writes) {
      assert.equal(write.path, first.path);
      assert.equal(write.pre_sha256, previous);
      assert.notEqual(write.post_sha256, previous);
      previous = write.post_sha256;
    }
    assert.equal(previous, lastMaterial.files.find((file: { path: string }) => file.path === first.path).sha256);
    assert.equal(i8Request.material_sha256, i8Material.material_sha256);
    assert.equal(lastRequest.material_sha256, lastMaterial.material_sha256);
    assert.equal(summary.verifier_subject_id, lastRequest.subject_id);
    assert.notEqual(summary.verifier_subject_id, i8Request.subject_id);
    assert.equal(summary.verdict, 'PASS');
    assert.equal(summary.closure_status, 'open');
    for (const name of ['ut-i8-native-result.json', 'ut-final-native-result.json']) {
      const native = acceptanceHistoryJson(name);
      assert.equal(native.executed, true);
      assert.equal(native.testResult.total, 35);
      assert.equal(native.testResult.passed, 35);
      assert.equal(native.testResult.passed_tests.length, 1);
    }
  } },
  { name: 'S2 byte preservation verifies original gate, settled author, 29/30 budget and six UT-bound sources', run() {
    const output = execFileSync(process.execPath, [path.join(historyRoot, '20261026-fe4512-s2/capture.mjs'), '--verify'], { encoding: 'utf8' });
    const result = JSON.parse(output);
    assert.equal(result.ok, true);
    assert.equal(result.raw_gate, 'PASS');
    assert.equal(result.current_verdict, 'FAIL');
    assert.equal(result.turns, '29/30');
    assert.equal(result.ut, '26/26');
  } },
  { name: 'production obligation projection replays CR introduction without allowing an older plan PASS', run() {
    const { manifest, events } = readHostHistory('b9ac66');
    const workflow = loadWorkflowSpec(path.resolve(__dirname, '../../..'), 'obligation-driven');
    for (const revision of [3, 4]) {
      const end = events.findIndex(event => event.type === 'scope_revised' && event.revision_index === revision);
      const prefix = events.slice(0, end + 1);
      const view = effectiveScopeView({ birth: manifest.execution_scope, events: prefix, workflow });
      assert.equal(view.phase_chain[0], 'plan');
      assert(!view.obligations.find(o => o.id === 'design-decision:CR-001')!.satisfied_by);
      assert(!view.phase_chain.includes('spec'), 'unaffected spec remains reused');
      assert(view.phase_chain.includes('coding'), 'downstream old coding cannot cover changed plan');
    }
  } },
  { name: 'production obligation projection reopens repeated owner and stale upstream on FAIL', run() {
    const workflow = loadWorkflowSpec(path.resolve(__dirname, '../../..'), 'obligation-driven');
    for (const [run, owner] of [['b5ada8', 'plan'], ['b23184', 'coding']] as const) {
      const { manifest, events } = readHostHistory(run);
      const end = events.findIndex(event => event.type === 'phase_halt' && event.halt_reason === 'backtrack_target_absent');
      const view = effectiveScopeView({ birth: manifest.execution_scope, events: events.slice(0, end), workflow, reopen: owner });
      assert(view.phase_chain.includes(owner));
      assert(!view.phase_chain.includes('spec'));
      assert(!view.reused_phases.some(item => item.phase === owner));
    }
  } },
  { name: 'new repair PASS is accepted while downstream proofs remain invalid and non-applicable work stays absent', run() {
    const { manifest, events } = readHostHistory('b9ac66');
    const workflow = loadWorkflowSpec(path.resolve(__dirname, '../../..'), 'obligation-driven');
    const end = events.findIndex(e => e.type === 'scope_revised' && e.revision_index === 3);
    // A controlled new observation is deliberately NOT stored as historical fixture data.
    const prefix = [...events.slice(0, end + 1), { type: 'phase_verdict', phase: 'plan', verdict: 'PASS', action: 'advance' }];
    const proof = { phase: 'plan', run_id: 'current', evidence_manifest_aggregate: 'f'.repeat(64) };
    const view = effectiveScopeView({ birth: manifest.execution_scope, events: prefix, workflow, proofs: new Map([['plan', proof]]) });
    assert(!view.phase_chain.includes('plan'));
    assert(!view.phase_chain.includes('spec'));
    assert(view.phase_chain.includes('coding'));
    assert(view.obligations.find(o => o.id === 'design-decision:CR-001')!.satisfied_by?.length);
    const halted = effectiveScopeView({ birth: manifest.execution_scope, events: [...prefix, { type: 'phase_halt', phase: 'plan' }], workflow });
    assert(halted.phase_chain.includes('plan'), 'a later halt cannot be hidden by the earlier PASS');
  } },
  { name: 'direct backtrack without a candidate uses authorization rather than the remaining queue', run() {
    const { manifest, events } = readHostHistory('b9ac66');
    const workflow = loadWorkflowSpec(path.resolve(__dirname, '../../..'), 'obligation-driven');
    const end = events.findIndex(e => e.type === 'scope_revised' && e.revision_index === 4);
    assert(!events[end].execution_scope.phase_chain.includes('plan'), 'real recorded remaining queue omitted plan');
    assert(authorizedScopePhases(manifest.execution_scope, workflow).includes('plan'));
    const resumed = effectiveScopeView({ birth: manifest.execution_scope, events: events.slice(0, end + 1), workflow, reopen: 'plan' });
    assert.equal(resumed.phase_chain[0], 'plan');
    const request = { ...manifest.execution_scope, completion_target: 'request', phase_chain: ['ut'], reused_phases: [], unresolved: [],
      obligations: manifest.execution_scope.obligations.filter((o: { owner_phase: string }) => o.owner_phase === 'ut') };
    assert.throws(() => effectiveScopeView({ birth: request, events: [], workflow, reopen: 'plan' }), /outside authorization/);
    assert.doesNotThrow(() => effectiveScopeView({ birth: request, events: [], workflow, reopen: 'ut' }));
      const noDuty = { ...request, completion_target: 'feature' as const, phase_chain: [], obligations: [], reused_phases: [] };
      assert.deepStrictEqual(effectiveScopeView({ birth: noDuty, events: [], workflow, reopen: 'plan' }).phase_chain, ['plan']);
      const backtrack = { type: 'phase_backtrack_requested', to_phase: 'plan', invalidated_phases: ['plan'] };
      assert.deepStrictEqual(effectiveScopeView({ birth: noDuty, events: [backtrack], workflow }).phase_chain, ['plan']);
      assert.deepStrictEqual(effectiveScopeView({ birth: noDuty, events: [backtrack, { type: 'phase_verdict', phase: 'plan', verdict: 'PASS', action: 'advance' }], workflow }).phase_chain, []);
  } },
  { name: '22 run manifests including fe4512 and OOBE partial history preserve source hashes and scope revisions', run() {
    const sources = JSON.parse(fs.readFileSync(path.join(historyRoot, 'sources.json'), 'utf8'));
    for (const file of sources.files) assert.equal(createHash('sha256').update(fs.readFileSync(path.join(historyRoot, file.file))).digest('hex'), file.sha256, file.file);
    assert.equal(sources.files.filter((f: { file: string }) => f.file.endsWith('/manifest.json')).length, 22);
    for (const group of ['20261016', 'r5', '20261019', '20261020', '20261022']) for (const name of fs.readdirSync(path.join(historyRoot, group))) {
      if (!fs.existsSync(path.join(historyRoot, group, name, 'manifest.json'))) continue;
      const { manifest, events } = readHostHistory(name, group);
      loadScopeRevisions(events as GoalRunEvent[], manifest.execution_scope);
    }
  } },
  { name: 'immutable history keeps detecting skipped owner, false waiting and forbidden guidance', run() {
    for (const [suffix, kind, count] of [
      ['b9ac66', 'owner_skipped', 1], ['71c521', 'waiting_advanced', 1],
      ['b5ada8', 'unsafe_guidance', 1], ['b9ac66', 'unsafe_guidance', 1], ['b23184', 'unsafe_guidance', 1],
      ['b5ada8', 'owner_absent', 1], ['b9ac66', 'owner_absent', 1], ['b23184', 'owner_absent', 1],
      ['408844', 'waiting_advanced', 0],
    ] as const) {
      const { manifest, events } = readHostHistory(suffix);
      assert.equal(auditHostHistory(manifest.execution_scope, events).filter(f => f.kind === kind).length, count, `${suffix}/${kind}`);
    }
  } },
  { name: '65403a raw execution failure contradicts code_regression; missing evidence is not invented', run() {
    const { dir, manifest, events } = readHostHistory('65403a');
    const result = fs.readFileSync(path.join(dir, 'frozen.ut-result.WalletMain.json'), 'utf8');
    assert(result.includes('aa_test_no_result'));
    const log = fs.readFileSync(path.join(dir, 'frozen.hdc-test.WalletMain.log'), 'utf8');
    assert(log.includes('start ability successfully'));
    assert(!log.includes('OHOS_REPORT_RESULT'));
    assert.equal(auditHostHistory(manifest.execution_scope, events, 'aa_test_no_result').filter(f => f.kind === 'execution_misclassified').length, 2);
    assert.equal(auditHostHistory(manifest.execution_scope, events).filter(f => f.kind === 'execution_misclassified').length, 0);
  } },
];

export function runAll(): UnitCaseResult[] {
  return cases.map(test => { const endUnitCase = beginUnitCase(test.name);
                             if (!endUnitCase) return discoveryResult(test.name); try { test.run(); return { name: test.name, ok: true }; } catch (error) { return { name: test.name, ok: false, error: (error as Error).stack }; } finally { endUnitCase(); } });
}
