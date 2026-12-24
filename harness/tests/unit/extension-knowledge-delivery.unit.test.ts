import '../utils/transpile-only-env';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as YAML from 'yaml';
import { componentBlueprintPath } from '../../scripts/utils/component-blueprint-path';
import { parseAdapterModelBinding } from '../../scripts/utils/adapter-model';
import { designRepairSignature, designRepairTarget, refreshBlueprintFingerprints, runUnattendedDesignRepair,
  type DesignRepairBriefLike } from '../../scripts/utils/design-repair-unattended';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { recordExtensionManagementWrites } from '../../scripts/utils/extension-requests';
import { DESIGN_COMPARISON_PHASE, REQUEST_EXPECTATIONS_PHASE, independentRequestSources,
  readIndependentDesignComparison, readIndependentRequestExpectations, type DesignKnowledgeFinding } from '../../scripts/utils/independent-request-observations';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { projectInitialDesignDelivery, readInitialDesignDelivery, readInitialDesignSource } from '../../scripts/utils/initial-design-delivery';
import { readSignedExtensionVerifierKnowledge } from '../../scripts/utils/knowledge-context';
import type { ExtensionKnowledgeChange } from '../../scripts/utils/extension-runtime';
import { capturePhaseInvocationSnapshot } from '../../scripts/utils/phase-write-boundary';
import { capturePhaseBinding, readSessionExecution, type SessionExecutionRequest } from '../../scripts/utils/session-execution-handoff';
import { readWorkUnitExpectations } from '../../scripts/utils/work-unit-completion';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { putPlugin } from './extension-test-fixture';
import { goalSession, withFixture, write, type Fixture } from './story-publication-originals.unit.test';

const frameworkRoot = path.resolve(__dirname, '../../..');
const ability = 'engineering-recovery';
const binding = 'preserve-error';
const knowledgePath = `doc/extensions/${ability}/rules.md`;
const rule = '# 钱包入口工程规则\n入口读取失败必须允许重试，并保留本次错误码 E1。\n';
const revisedRule = '# 钱包入口工程规则\n入口读取失败必须允许重试，并保留本次错误码 E2。\n';
const unrelatedRule = '# 报表服务规则\n仅服务端批量报表失败时保留错误码 P1。\n';
const designRef = 'view:development/node:change';
const authorPhase = 'initial-design-author';
const userCondition = '目标文件 src/title.ts';
type GoalSession = Awaited<ReturnType<typeof goalSession>>;
type GoalStep = Awaited<ReturnType<GoalSession['run']>>;

const hash = (body: string) => createHash('sha256').update(body).digest('hex');
const started = (goal: GoalSession) => goal.events().filter(event => event.type === 'agent_invoke_start').map(event => event.phase);

function withDesign(run: (f: Fixture) => Promise<void>, none = true) {
  return withFixture({ external: true, goal: true, none }, async f => {
    const previous = process.env.MAISON_GOAL_CHECKPOINT_DIR;
    process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, 'test-checkpoints');
    try { await run(f); }
    finally {
      if (previous === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
      else process.env.MAISON_GOAL_CHECKPOINT_DIR = previous;
    }
  });
}

function seedKnowledge(root: string, body: string, enabled = true) {
  putPlugin(root, ability, { declaration: { version: '2.1.0', bindings: {
    [binding]: { at: 'feature.before_phase_work@1', phase: 'coding', kind: 'knowledge', ref: 'rules.md', enabled_by_default: enabled },
  } }, files: { 'rules.md': body } });
}

function toggle(root: string, action: 'enable' | 'disable', plugin = ability, selectedBinding = binding) {
  const result = withExtensionWrite(root, frameworkRoot, () => recordExtensionManagementWrites(root, observeWrite =>
    changeExtension(action, { projectRoot: root, frameworkRoot, ability: plugin, binding: selectedBinding, observeWrite })));
  assert(result.changed && !result.requestIds?.length, JSON.stringify(result));
  assert(!result.outcomes.some(row => row.state === 'failed'), JSON.stringify(result));
}

function signedKnowledge(issued: SessionExecutionRequest) {
  const segments = issued.context.workInput?.material.segments;
  assert(segments);
  assert.equal(issued.write_boundary?.executionRole, 'verifier');
  assert.deepEqual(issued.write_boundary?.domains, []);
  const knowledge = readSignedExtensionVerifierKnowledge(segments);
  assert(knowledge, 'the actual independent request must sign even an empty knowledge selection');
  assert.equal(knowledge.host_status, 'usable');
  assert.equal(knowledge.host_manifest, 'doc/extensions/manifest.yaml');
  return knowledge;
}

function includesOriginal(issued: SessionExecutionRequest, files: readonly string[] | undefined, ref: string) {
  const root = issued.context.projectRoot;
  return files?.some(file => path.resolve(root, file) === path.resolve(root, ref)) === true;
}

function assertSelected(f: Fixture, issued: SessionExecutionRequest, body: string) {
  const knowledge = signedKnowledge(issued);
  const entry = knowledge.bindings.find(row => row.ability === ability && row.id === binding);
  assert(entry, JSON.stringify(knowledge));
  assert.equal(entry.version, '2.1.0');
  assert.equal(entry.plugin_manifest, `doc/extensions/${ability}/manifest.yaml`);
  assert.equal(entry.at, 'feature.before_phase_work@1');
  assert.equal(entry.phase, 'coding');
  assert.equal(entry.selected, true);
  assert.equal(entry.enabled, true);
  assert.equal(entry.path, knowledgePath);
  assert.equal(entry.resource_sha256, hash(body));
  assert.equal(fs.readFileSync(path.join(f.root, knowledgePath), 'utf8'), body);
  assert(issued.context.instruction?.includes(knowledgePath));
  assert(includesOriginal(issued, issued.snapshot_options?.includeFiles, knowledgePath));
  assert(includesOriginal(issued, issued.write_boundary?.immutableInputPaths, knowledgePath));
  assert.equal(issued.pre_snapshot?.entries.find(row => row.path === knowledgePath)?.sha256, hash(body));
  assert(!knowledge.bindings.some(row => row.ability === 'design-story-example'), 'Story knowledge/actions are outside this independent design scope');
  assert(!issued.context.instruction?.includes('story-writing.md'));
  return entry;
}

function requirement(f: Fixture, goal: GoalSession) {
  const source = independentRequestSources(f.root, goal.manifest).find(row => row.text?.includes(userCondition));
  assert(source, 'the numbered criterion refers to the actual native user original');
  return { source_ref: source.source_ref, initial_state: '已有钱包入口设计', action: '核对设计的目标文件',
    expected_result: '目标文件是 src/title.ts', close_condition: '设计契约定位 src/title.ts' };
}

function assertBlind(issued: SessionExecutionRequest) {
  const segments = issued.context.workInput?.material.segments;
  assert(segments);
  assert.equal(readSignedExtensionVerifierKnowledge(segments), undefined);
  assert(!JSON.stringify(segments).includes(knowledgePath));
  assert(!issued.context.instruction?.includes(knowledgePath));
  assert(!issued.context.instruction?.includes('错误码 E1'));
  assert(!issued.context.instruction?.includes('view:development/node:change'));
  assert(!includesOriginal(issued, issued.snapshot_options?.includeFiles, knowledgePath));
}

function seedProjectKnowledge(root: string) {
  const ref = 'doc/extensions/project-knowledge/knowledge/fact.md';
  putPlugin(root, 'project-knowledge', { declaration: { bindings: { entry: { at: 'project.entry@1', kind: 'knowledge', ref: 'protocol.md',
    indexes: [{ path: 'knowledge/manifest.yaml', optional: true }] } } }, files: { 'protocol.md': '# 知识规约\n', 'knowledge/fact.md': rule,
    'knowledge/manifest.yaml': YAML.stringify({ entries: [{ path: 'fact.md', enabled: true }] }) } });
  return ref;
}

function finding(body: string, code = 'E1'): DesignKnowledgeFinding {
  return { knowledge_ref: { path: knowledgePath, sha256: hash(body) }, design_ref: designRef,
    difference: `钱包入口失败时设计未规定可重试和保留错误码 ${code}。`,
    close_condition: `设计明确失败可重试且保留本次错误码 ${code}。` };
}

function actualAuthorFeedback(issued: SessionExecutionRequest, invokeId: string, expected: DesignKnowledgeFinding[], expectations = 1) {
  assert.equal(issued.context.phase, authorPhase);
  assert.equal(issued.write_boundary?.executionRole, 'author');
  const evidence = issued.context.workInput?.material.segments.find(segment => segment && typeof segment === 'object'
    && 'comparison_invoke_id' in segment) as { comparison_invoke_id: string; knowledge_findings?: DesignKnowledgeFinding[]; expectations: unknown[]; findings: unknown[] } | undefined;
  assert(evidence, 'the original design author must receive the signed independent comparison in actual material');
  assert.equal(evidence.comparison_invoke_id, invokeId);
  assert.deepEqual(evidence.knowledge_findings ?? [], expected);
  assert.equal(evidence.expectations.length, expectations);
  for (const issue of expected) {
    assert(issued.context.instruction?.includes(issue.knowledge_ref.path));
    assert(issued.context.instruction?.includes(issue.difference));
    assert(issued.context.instruction?.includes(issue.close_condition));
  }
  return evidence;
}

function repairDesign(root: string, feature: string, code: string) {
  reviseBlueprint(componentBlueprintPath(root, feature), `；读取失败可重试且保留本次错误码 ${code}`);
}

function reviseBlueprint(file: string, addition: string) {
  const current = YAML.parse(fs.readFileSync(file, 'utf8'));
  const node = current.design_views[0].nodes[0];
  assert.equal(node.node_id, 'change');
  node.target_state += addition;
  refreshBlueprintFingerprints(current);
  fs.writeFileSync(file, YAML.stringify(current));
}

async function publishActualRepair(f: Fixture, goal: GoalSession, issue: DesignKnowledgeFinding) {
  const { manifest } = goal;
  const runDir = path.resolve(f.root, manifest.report_dir);
  const eventsFile = path.join(runDir, 'events.jsonl');
  const state = ensureRunControl(runDir, manifest.run_id);
  const owner = casAcquireRunOwner(runDir, manifest.run_id, state.current_epoch, { kind: 'process', owner_id: 'fixture-repair-owner', pid: process.pid });
  assert(owner.ok, JSON.stringify(owner.control));
  let recording: Array<{ file: string; line: string }> | undefined;
  const emit = (event: Record<string, unknown>) => {
    const line = JSON.stringify({ ...event, ts: new Date().toISOString(), run_id: manifest.run_id,
      owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch }) + '\n';
    fs.appendFileSync(eventsFile, line);
    recording?.push({ file: eventsFile, line });
  };
  const brief: DesignRepairBriefLike = { class: 'B2', items: [{ class: 'B2', check: 'construction:local-design', codes: [issue.design_ref],
    artifacts: [componentBlueprintPath(f.root, manifest.feature), issue.knowledge_ref.path], basis: issue.difference, needs: [issue.close_condition] }] };
  const repairCalls: string[] = [];
  try {
    const result = await runUnattendedDesignRepair({ projectRoot: f.root, frameworkRoot, feature: manifest.feature, phase: 'initial-design',
      designTarget: designRepairTarget(f.root, manifest.feature), requirement: manifest.requirement, runId: manifest.run_id, reportDir: manifest.report_dir,
      requestSource: readInitialDesignSource(f.root, frameworkRoot, manifest), brief,
      signature: designRepairSignature(manifest.feature, 'initial-design', brief.items), runtimeWrites: [manifest.report_dir], heldFeatureLock: null,
      emit, registerLockRelease: () => undefined, recordEventLines: () => {
        const lines: Array<{ file: string; line: string }> = [];
        recording = lines;
        return () => { recording = undefined; return lines; };
      }, recheckReadiness: () => {
        const current = readInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest });
        return { ready: current.kind === 'construction' && current.request?.frame === 'small' };
      }, async invoke(role, prompt, guard) {
        repairCalls.push(role);
        assert.equal(role, 'author');
        assert(prompt.includes(issue.close_condition));
        assert(guard);
        const invokeId = 'fixture-actual-root-repair-author';
        const phase = 'design-repair-author';
        fs.mkdirSync(path.join(runDir, 'phases', phase, invokeId), { recursive: true });
        emit({ type: 'agent_invoke_start', phase, purpose: 'author', invoke_id: invokeId });
        reviseBlueprint(path.join(runDir, 'design-repair/component-blueprint.yaml'), '；读取开关失败时隐藏新入口且保留原入口');
        emit({ type: 'agent_invoke_end', phase, purpose: 'author', invoke_id: invokeId, status: 'passed', exit_code: 0 });
        return { started: true, ok: true, status: 'passed', detail: issue.close_condition, invokeId,
          preSnapshot: guard.pre, postSnapshot: capturePhaseInvocationSnapshot(guard.resolution, guard.options) };
      } });
    assert.equal(result.outcome, 'published', JSON.stringify(result));
    assert.deepEqual(repairCalls, ['author']);
    const published = goal.events().find(event => event.type === 'design_authority_repair' && event.stage === 'published');
    assert(published, 'the real repair transaction emits its own publication original');
    assert.equal(published.published_blueprint_sha256, hash(fs.readFileSync(componentBlueprintPath(f.root, manifest.feature), 'utf8')));
    return published;
  } finally { releaseRunOwner(runDir, owner.token); }
}

function assertCompleted(f: Fixture, goal: GoalSession, next: GoalStep) {
  assert.equal((next.result as { status?: string })?.status, 'completed', JSON.stringify(next));
  assert(projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest: goal.manifest }).complete);
  assert(!fs.existsSync(f.ticket), 'the no-Story goal must not archive anything');
}

function comparisonDrift(goal: GoalSession, invokeId: string) {
  const violation = goal.events().find(event => event.type === 'phase_write_violation' && event.invoke_id === invokeId);
  assert(violation, 'the original write-window rejection must remain in its actual event stream');
  const rejected = goal.events().find(event => event.type === 'agent_invoke_end' && event.invoke_id === invokeId);
  assert.equal(rejected?.status, 'failed');
  return violation.violations as Array<{ path: string; violation: string; authority_confirmed: boolean; pre_sha256: string; post_sha256: string }>;
}

async function submitConfirmedKnowledgeWrite(f: Fixture, goal: GoalSession, next: GoalStep, reply: object) {
  assert.equal(next.type, 'phase_execute_request');
  const runDir = path.resolve(f.root, goal.manifest.report_dir);
  const requestPath = (next.request as { path: string }).path;
  const signed = readSessionExecution(runDir, requestPath)!;
  const issued = signed.request;
  assert.equal(issued.context.phase, DESIGN_COMPARISON_PHASE);
  assertSelected(f, issued, rule);
  const snapshot = capturePhaseBinding(runDir, signed);
  assert(snapshot);
  const append = (event: object) => fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ ...event,
    ts: new Date().toISOString(), run_id: goal.manifest.run_id, phase: DESIGN_COMPARISON_PHASE, invoke_id: issued.invoke_id,
    owner_id: issued.context.owner.owner_id, owner_epoch: issued.context.owner.epoch }) + '\n');
  append({ type: 'agent_process_bound', binding_snapshot: snapshot });
  const file = path.resolve(f.root, knowledgePath);
  // The controlled native verifier actually writes its signed input and returns
  // a matching successful tool-use/result pair; the snapshot window alone would
  // look identical to the independent host replacement in the positive case.
  write(f.root, knowledgePath, revisedRule);
  const sid = issued.context.provider_session_id!;
  assert(sid);
  const raw = [
    { type: 'system', subtype: 'init', session_id: sid, model: parseAdapterModelBinding('claude', issued.context.adapterModel)?.value },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'controlled-write', name: 'Write', input: { file_path: file, content: revisedRule } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'controlled-write', is_error: false, content: 'Successfully wrote file.' }] } },
    { type: 'result', subtype: 'success', session_id: sid, result: JSON.stringify(reply) },
  ].map(row => JSON.stringify(row)).join('\n') + '\n';
  fs.writeFileSync(path.join(path.dirname(requestPath), 'agent-events.jsonl'), raw);
  append({ type: 'agent_process_settled', completion_observed: true, readonly_enforced: false, exit_code: 0 });
  const result = await goal.run({ requestPath, report: { status: 'passed', phase: DESIGN_COMPARISON_PHASE, details: JSON.stringify(reply) } });
  return { result, invokeId: issued.invoke_id };
}

export function runAll() {
  return runUnitCasesAsync([
    { name: 'a no-Story Goal compares undeclared engineering rules independently and hands only signed unnumbered differences to its real design author', run: () => withDesign(async f => {
      seedKnowledge(f.root, rule);
      const indexed = seedProjectKnowledge(f.root);
      const goal = await goalSession(f);
      const item = requirement(f, goal);
      const valid = finding(rule);
      const second = { ...valid, knowledge_ref: { ...valid.knowledge_ref, path: indexed } };
      const listing = { ...valid, knowledge_ref: { path: path.posix.dirname(indexed) + '/manifest.yaml',
        sha256: hash(fs.readFileSync(path.join(f.root, path.dirname(indexed), 'manifest.yaml'), 'utf8')) }, difference: '清单只供查找差距' };
      const unissued = { ...valid, knowledge_ref: { ...valid.knowledge_ref, path: `doc/extensions/${ability}/unused.md` }, difference: '未签路径差距' };
      write(f.root, unissued.knowledge_ref.path, rule);
      const wrongDigest = { ...valid, knowledge_ref: { ...valid.knowledge_ref, sha256: hash(revisedRule) }, difference: '错签摘要差距' };
      const blueprint = componentBlueprintPath(f.root, goal.manifest.feature);
      const before = fs.readFileSync(blueprint, 'utf8');
      assert(!before.includes(knowledgePath));
      assert(!before.includes('错误码 E1'));
      let next = await goal.run();
      next = await goal.submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [item], interpretations: [] }, issued => {
        assertBlind(issued);
        assert(!JSON.stringify(issued.context).includes('project-knowledge'), '首次独立预期不接受默认知识');
      });
      const first = readIndependentRequestExpectations(f.root, goal.manifest)!;
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [], knowledge_findings: [valid, second, listing, unissued, wrongDigest] }, issued => {
        assertSelected(f, issued, rule);
        assert(includesOriginal(issued, issued.write_boundary?.immutableInputPaths, indexed));
        assert(!includesOriginal(issued, issued.snapshot_options?.includeFiles, unissued.knowledge_ref.path));
        assert.equal(fs.readFileSync(blueprint, 'utf8'), before);
      });
      const comparison = readIndependentDesignComparison(f.root, goal.manifest)!;
      assert(comparison.knowledgeCurrent);
      assert.deepEqual(comparison.knowledgeFindings, [valid, second]);
      assert.equal(comparison.findingProblems?.length, 3);
      assert.deepEqual(comparison.findings, []);
      assert.deepEqual(comparison.ownership, [{ expectation: 0, owner: 'unassigned' }]);
      assert.deepEqual(comparison.corrections, []);
      assert(!projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest: goal.manifest }).complete);
      next = await goal.submit(next, authorPhase, { status: 'ready', details: valid.close_condition }, issued => {
        const evidence = actualAuthorFeedback(issued, comparison.invokeId, [valid, second]);
        assert.deepEqual(evidence.findings, []);
        assert(!JSON.stringify(evidence).includes(wrongDigest.difference) && !JSON.stringify(evidence).includes(unissued.difference));
        repairDesign(f.root, goal.manifest.feature, 'E1');
      });
      assertCompleted(f, goal, next);
      assert.match(fs.readFileSync(blueprint, 'utf8'), /保留本次错误码 E1/);
      assert.deepEqual(started(goal), [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, authorPhase]);
      assert.equal(readIndependentRequestExpectations(f.root, goal.manifest)?.invokeId, first.invokeId);
    }) },
    { name: 'an in-flight empty comparison is renewed after enabling a relevant rule, retains a sourced user correction, and ignores an unrelated Story change', run: () => withDesign(async f => {
      seedKnowledge(f.root, unrelatedRule, false);
      const goal = await goalSession(f);
      const item = requirement(f, goal);
      const correction = { ...item, expectation: 0, source_anchor: userCondition, reason: '补录实际用户来源定位。', source_requirements: [userCondition] };
      let next = await goal.run();
      next = await goal.submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [item], interpretations: [] }, assertBlind);
      const first = readIndependentRequestExpectations(f.root, goal.manifest)!;
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [], corrections: [correction] }, issued => {
        const knowledge = signedKnowledge(issued);
        assert(!knowledge.bindings.some(row => row.selected && row.enabled));
        assert(!includesOriginal(issued, issued.snapshot_options?.includeFiles, knowledgePath));
        toggle(f.root, 'enable');
      });
      const stale = readIndependentDesignComparison(f.root, goal.manifest)!;
      assert.equal(stale.knowledgeCurrent, false);
      assert.deepEqual(stale.corrections?.map(row => row.source_requirements), [[userCondition]]);
      assert(!projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest: goal.manifest }).complete);
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [], knowledge_findings: [] }, issued => {
        assertSelected(f, issued, unrelatedRule);
        assert(issued.context.instruction?.includes(userCondition));
        // This source is a real current engineering rule, but its actual scope is
        // server batch reports, and the canonical design is a wallet entry.
        assert.match(fs.readFileSync(componentBlueprintPath(f.root, goal.manifest.feature), 'utf8'), /钱包入口/);
        toggle(f.root, 'disable', 'design-story-example', 'story-writing');
      });
      assertCompleted(f, goal, next);
      const current = readIndependentDesignComparison(f.root, goal.manifest)!;
      assert(current.knowledgeCurrent);
      assert.notEqual(current.invokeId, stale.invokeId);
      assert.deepEqual(current.corrections, stale.corrections);
      assert.deepEqual(current.ownership, stale.ownership);
      assert.deepEqual(current.knowledgeFindings, []);
      assert.equal(readIndependentRequestExpectations(f.root, goal.manifest)?.invokeId, first.invokeId);
      assert.deepEqual(started(goal), [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, DESIGN_COMPARISON_PHASE]);
      // A later relevant change invalidates the current projection of the sealed
      // delivery, but the run itself is preserved and is not opened again.
      toggle(f.root, 'disable');
      assert(!projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest: goal.manifest }).complete);
      const closed = await goal.run();
      assert.notEqual(closed.type, 'phase_execute_request', JSON.stringify(closed));
      assert.deepEqual(started(goal), [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, DESIGN_COMPARISON_PHASE]);
      assert.deepEqual(readIndependentDesignComparison(f.root, goal.manifest)?.corrections, stale.corrections);
    }) },
    { name: 'a live Goal distinguishes disabled-but-retained knowledge from a missing declaration and does not resend the obsolete finding', run: () => withDesign(async f => {
      seedKnowledge(f.root, rule);
      const goal = await goalSession(f);
      const item = requirement(f, goal);
      const valid = finding(rule);
      let next = await goal.run();
      next = await goal.submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [item], interpretations: [] }, assertBlind);
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [], knowledge_findings: [valid] }, issued => assertSelected(f, issued, rule));
      const previous = readIndependentDesignComparison(f.root, goal.manifest)!;
      assert.deepEqual(previous.knowledgeFindings, [valid]);
      // The independent role has returned. Host management can now deselect
      // this binding while the original design author's real request is pending.
      toggle(f.root, 'disable');
      assert.equal(fs.readFileSync(path.join(f.root, knowledgePath), 'utf8'), rule);
      assert.equal(readIndependentDesignComparison(f.root, goal.manifest)?.knowledgeCurrent, false);
      next = await goal.submit(next, authorPhase, { status: 'ready', details: '收到原反馈；等待独立方按当前宿主规则复核。' }, issued => {
        actualAuthorFeedback(issued, previous.invokeId, [valid]);
      });
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [], knowledge_findings: [] }, issued => {
        const knowledge = signedKnowledge(issued);
        const disabled = knowledge.bindings.find(row => row.ability === ability && row.id === binding);
        assert(disabled && !disabled.selected && !disabled.enabled, JSON.stringify(knowledge));
        assert(!disabled.resource_sha256);
        assert(!includesOriginal(issued, issued.snapshot_options?.includeFiles, knowledgePath));
      });
      assertCompleted(f, goal, next);
      const current = readIndependentDesignComparison(f.root, goal.manifest)!;
      assert(current.knowledgeCurrent && current.invokeId !== previous.invokeId);
      assert.deepEqual(current.knowledgeFindings, []);
      assert.deepEqual(current.ownership, previous.ownership);
      assert.deepEqual(started(goal), [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, authorPhase, DESIGN_COMPARISON_PHASE]);
    }) },
    { name: 'a design recheck keeps what the changes leave untouched, replaces only the affected promise and never hands the author the same finding twice', run: () => withDesign(async f => {
      seedKnowledge(f.root, rule);
      const goal = await goalSession(f);
      const item = requirement(f, goal);
      const valid = finding(rule);
      const numbered = { expectation: 0, design_ref: designRef, difference: '现行设计未写出目标文件。', close_condition: '设计契约定位 src/title.ts。' };
      const rollback = { ...item, expected_result: '读取失败时原入口可继续使用', close_condition: '读取失败时原入口可继续使用' };
      const replaced = { expectation: 1, design_ref: designRef, difference: '现行设计未写出读取失败后的回退。', close_condition: '写明读取失败后保留原入口。' };
      const renewed = { ...replaced, difference: '定时报表期间读取失败也须保留原入口，现行设计只写了交互场景。', close_condition: '写明两种场景都保留原入口。' };
      const reports = (text: string) => putPlugin(f.root, 'report-rules', { declaration: { bindings: {
        reports: { at: 'feature.before_phase_work@1', phase: 'coding', kind: 'knowledge', ref: 'reports.md', enabled_by_default: true } } }, files: { 'reports.md': text } });
      const changes = (issued: SessionExecutionRequest) => issued.context.workInput?.material.segments.flatMap(segment =>
        (segment as { knowledge_changes?: ExtensionKnowledgeChange[] })?.knowledge_changes ?? []) ?? [];
      const unrelated = { affects: [], affects_review: false, reason: '现行条款只约束批量报表。' };
      const untouched = { ownership: [{ expectation: 0, owner: 'combination' }], findings: [] };
      let next = await goal.run();
      next = await goal.submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [item, rollback], interpretations: [] }, assertBlind);
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [numbered, replaced], knowledge_findings: [valid] }, issued => {
        assert.deepEqual(changes(issued), []);
        reports('仅约束批量报表。\n');
      });
      const first = readIndependentDesignComparison(f.root, goal.manifest)!;
      assert.equal(first.knowledgeCurrent, false);
      assert.deepEqual(first.outdatedKnowledge?.knowledgeFindings, [valid], 'nobody has handed this finding to the author yet');
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ...untouched, knowledge_changes: [{ changes: [0], ...unrelated }] }, issued => {
        assert.deepEqual(changes(issued).map(row => [row.source, row.change]), [['report-rules:reports', 'added']]);
        assert(issued.context.instruction?.includes(valid.difference) && issued.context.instruction.includes(numbered.difference));
      });
      const kept = readIndependentDesignComparison(f.root, goal.manifest)!;
      assert(kept.knowledgeCurrent);
      assert.equal(kept.invokeId, first.invokeId);
      assert.deepEqual([kept.findings, kept.knowledgeFindings], [[numbered, replaced], [valid]]);
      reports('约束批量和定时报表。\n');
      next = await goal.submit(next, authorPhase, { status: 'ready', details: valid.close_condition }, issued => {
        assert.deepEqual(actualAuthorFeedback(issued, first.invokeId, [valid], 2).findings, [numbered, replaced]);
        repairDesign(f.root, goal.manifest.feature, 'E1');
      });
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [{ expectation: 1, owner: 'combination' }], findings: [renewed],
        knowledge_changes: [{ changes: [0], ...unrelated, affects: [1] }] });
      const partial = readIndependentDesignComparison(f.root, goal.manifest)!;
      assert(partial.knowledgeCurrent && partial.invokeId !== first.invokeId);
      assert.deepEqual([partial.findings, partial.knowledgeFindings], [[renewed, numbered], [valid]], 'only the affected promise is replaced');
      assert.deepEqual(partial.ownership, first.ownership);
      reports('约束批量、定时和补跑报表。\n');
      next = await goal.submit(next, authorPhase, { status: 'ready', details: renewed.close_condition }, issued => {
        assert.deepEqual(actualAuthorFeedback(issued, partial.invokeId, [], 2).findings, [renewed], 'the author already returned the other findings');
        repairDesign(f.root, goal.manifest.feature, 'E1；两种场景读取失败都保留原入口');
      });
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ...untouched, knowledge_changes: [{ changes: [0], ...unrelated }] }, issued =>
        assert.deepEqual(changes(issued).map(row => [row.source, row.change]), [['report-rules:reports', 'changed']]));
      assertCompleted(f, goal, next);
      assert.equal(readIndependentDesignComparison(f.root, goal.manifest)?.invokeId, partial.invokeId);
      assert.deepEqual(started(goal), [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, DESIGN_COMPARISON_PHASE, authorPhase, DESIGN_COMPARISON_PHASE,
        authorPhase, DESIGN_COMPARISON_PHASE]);
    }) },
    { name: 'a design recheck cannot call the changed original of an open finding unrelated and then compares the whole design', run: () => withDesign(async f => {
      seedKnowledge(f.root, rule);
      const goal = await goalSession(f);
      const item = requirement(f, goal);
      const valid = finding(rule);
      let next = await goal.run();
      next = await goal.submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [item], interpretations: [] }, assertBlind);
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [], knowledge_findings: [valid] });
      write(f.root, knowledgePath, revisedRule);
      next = await goal.submit(next, authorPhase, { status: 'ready', details: valid.close_condition }, () => repairDesign(f.root, goal.manifest.feature, 'E2'));
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [],
        knowledge_changes: [{ changes: [0], affects: [], affects_review: false, reason: '无关' }] });
      const refused = readIndependentDesignComparison(f.root, goal.manifest)!;
      assert.equal(refused.knowledgeCurrent, false);
      assert.match(refused.findingProblems?.join('\n') ?? '', /原件已变化或停用/);
      assert.deepEqual(refused.outdatedKnowledge, { knowledgeFindings: [valid] });
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [], knowledge_findings: [] }, issued => {
        assert.match(issued.context.instruction ?? '', /本次请按现行知识整体对照/);
        assert(!issued.context.instruction?.includes('变化序号'));
      });
      assertCompleted(f, goal, next);
      assert.deepEqual(started(goal), [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, authorPhase, DESIGN_COMPARISON_PHASE, DESIGN_COMPARISON_PHASE]);
    }) },
    { name: 'replacing the same engineering knowledge path in a live Goal renews the comparison and hands the new signed difference to the design author', run: () => withDesign(async f => {
      seedKnowledge(f.root, rule);
      const goal = await goalSession(f);
      const source = independentRequestSources(f.root, goal.manifest).find(row => row.text?.includes('AC-DEMO-42-ROLLBACK'));
      assert(source, 'the existing numbered finding must refer to a real engineering original');
      const item = { source_ref: source.source_ref, initial_state: '新入口已启用', action: '客户端读取 wallet.entry.enabled 为 false 或读取失败',
        expected_result: '隐藏新入口，原入口可继续使用', close_condition: '两种失败路径都隐藏新入口且仍可使用原入口' };
      const numbered = { expectation: 0, design_ref: designRef, difference: '现行设计未写出开关为 false 或读取失败时的原入口回退。',
        close_condition: '两种条件下隐藏新入口并保留可用原入口。' };
      const original = finding(rule);
      const revised = finding(revisedRule, 'E2');
      let next = await goal.run();
      next = await goal.submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [item], interpretations: [] }, assertBlind);
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [numbered], knowledge_findings: [original] }, issued => assertSelected(f, issued, rule));
      const previous = readIndependentDesignComparison(f.root, goal.manifest)!;
      write(f.root, knowledgePath, revisedRule);
      assert.equal(readIndependentDesignComparison(f.root, goal.manifest)?.knowledgeCurrent, false);
      next = await goal.submit(next, authorPhase, { status: 'ready', details: original.close_condition }, issued => {
        assert.deepEqual(actualAuthorFeedback(issued, previous.invokeId, [original]).findings, [numbered]);
        repairDesign(f.root, goal.manifest.feature, 'E1');
      });
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [], knowledge_findings: [revised] }, issued => {
        assertSelected(f, issued, revisedRule);
        assert(issued.context.instruction?.includes(numbered.difference));
      });
      const current = readIndependentDesignComparison(f.root, goal.manifest)!;
      assert(current.knowledgeCurrent && current.invokeId !== previous.invokeId);
      assert.deepEqual(current.knowledgeFindings, [revised]);
      assert.deepEqual(current.findings, [numbered], 'the focused knowledge recheck cannot silently erase an existing user counterexample');
      next = await goal.submit(next, authorPhase, { status: 'ready', details: revised.close_condition }, issued => {
        assert.deepEqual(actualAuthorFeedback(issued, current.invokeId, [revised]).findings, [numbered]);
        repairDesign(f.root, goal.manifest.feature, 'E2；开关为 false 或读取失败时隐藏新入口，原入口可继续使用');
      });
      assertCompleted(f, goal, next);
      assert.deepEqual(started(goal), [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, authorPhase, DESIGN_COMPARISON_PHASE, authorPhase]);
    }) },
    { name: 'a real published design repair triggers the existing independent comparison on the changed blueprint and the same signed knowledge', run: () => withDesign(async f => {
      seedKnowledge(f.root, rule);
      const goal = await goalSession(f);
      const item = requirement(f, goal);
      const issue = finding(rule);
      assert(independentRequestSources(f.root, goal.manifest).some(row => row.text?.includes('读取失败时隐藏新入口，原入口可继续使用')));
      // This is a genuine already-correct design before the repair. The later
      // repair complements the existing behavior with the sourced rollback.
      repairDesign(f.root, goal.manifest.feature, 'E1');
      let next = await goal.run();
      next = await goal.submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [item], interpretations: [] }, assertBlind);
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [], knowledge_findings: [] }, issued => assertSelected(f, issued, rule));
      const previous = readIndependentDesignComparison(f.root, goal.manifest)!;
      // Pause this live Goal through the real publication reader's evidence
      // wait, so a repair has no competing author or reader invocation.
      next = await goal.submit(next, 'design-publication-author', { status: 'ready' }, () => write(f.root, f.document, '# 设计稿\n入口读取失败可重试。\n'));
      next = await goal.submit(next, 'design-publication-verifier', { status: 'waiting', findings: [{ kind: 'missing_evidence',
        problem: '同版设计尚未明确开关回退。', evidence: [f.document], close_condition: '明确开关失败时隐藏新入口并保留原入口。' }] });
      assert(!projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest: goal.manifest }).complete);
      const publication = await publishActualRepair(f, goal, { ...issue, difference: '业务原件要求的开关回退尚未进入设计。',
        close_condition: '设计明确读取开关失败时隐藏新入口且保留原入口。' });
      const stale = readIndependentDesignComparison(f.root, goal.manifest)!;
      assert.equal(stale.invokeId, previous.invokeId);
      assert.equal(stale.knowledgeCurrent, false);
      next = await goal.run();
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [], knowledge_findings: [] }, issued => {
        assertSelected(f, issued, rule);
        const basis = issued.context.workInput?.material.segments[1] as { design_repair_publication?: unknown };
        assert(basis.design_repair_publication, JSON.stringify(basis));
        assert(issued.context.instruction?.includes(componentBlueprintPath(f.root, goal.manifest.feature).split(path.sep).at(-1)!));
        assert.match(fs.readFileSync(componentBlueprintPath(f.root, goal.manifest.feature), 'utf8'), /读取开关失败时隐藏新入口且保留原入口/);
      });
      assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
      assert.equal(next.phase, 'design-publication-author');
      assert.equal(goal.events().filter(event => event.type === 'design_authority_repair' && event.stage === 'published').length, 1);
      assert.equal(goal.events().filter(event => event.type === 'agent_invoke_start' && event.phase === DESIGN_COMPARISON_PHASE).length, 2);
      assert.equal(goal.events().filter(event => event.type === 'agent_invoke_start' && event.phase === REQUEST_EXPECTATIONS_PHASE).length, 1);
      assert.equal(goal.events().find(event => event.type === 'design_authority_repair' && event.stage === 'published').signature, publication.signature);
      assert(!started(goal).includes('design-repair-questioning'));
    }, false) },
    { name: 'a malformed recheck after the last knowledge is disabled preserves the original corrected user criterion and numbered fact before the same Goal recovers', run: () => withDesign(async f => {
      seedKnowledge(f.root, unrelatedRule);
      const goal = await goalSession(f);
      const source = independentRequestSources(f.root, goal.manifest).find(row => row.text?.includes('AC-DEMO-42-ROLLBACK'));
      assert(source);
      const anchor = '客户端读取 `wallet.entry.enabled` 为 false 或读取失败时隐藏新入口，原入口可继续使用。';
      assert(source.text?.includes(anchor));
      const item = { source_ref: source.source_ref, initial_state: '新入口已启用', action: '客户端读取 wallet.entry.enabled 为 false 或读取失败',
        expected_result: '隐藏新入口，原入口可继续使用', close_condition: '两种失败路径都隐藏新入口且仍可使用原入口' };
      const correction = { ...item, expectation: 0, source_anchor: anchor, reason: '补录实际原件中的完整用户条件。', source_requirements: [anchor] };
      const numbered = { expectation: 0, design_ref: designRef, difference: '现行设计未写出开关为 false 或读取失败时的原入口回退。',
        close_condition: '两种条件下隐藏新入口并保留可用原入口。' };
      let next = await goal.run();
      next = await goal.submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [item], interpretations: [] }, assertBlind);
      const blind = readIndependentRequestExpectations(f.root, goal.manifest)!;
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [numbered], corrections: [correction] },
        issued => assertSelected(f, issued, unrelatedRule));
      const previous = readIndependentDesignComparison(f.root, goal.manifest)!;
      assert.deepEqual(previous.corrections, [correction]);
      assert.deepEqual(previous.findings, [numbered]);
      const expected = readWorkUnitExpectations(f.root, goal.manifest.feature, goal.manifest.run_id);
      assert.deepEqual(expected.expectations[0]?.source_requirements, [anchor]);
      toggle(f.root, 'disable');
      next = await goal.submit(next, authorPhase, { status: 'ready', details: numbered.close_condition }, issued => {
        assert.deepEqual(actualAuthorFeedback(issued, previous.invokeId, []).findings, [numbered]);
        reviseBlueprint(componentBlueprintPath(f.root, goal.manifest.feature), '；开关为 false 或读取失败时隐藏新入口，原入口可继续使用');
      });
      let badInvokeId = '';
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { knowledge_findings: [] }, issued => {
        badInvokeId = issued.invoke_id;
        assert(!signedKnowledge(issued).bindings.some(row => row.selected && row.enabled));
      });
      assert(goal.events().some(event => event.type === 'agent_invoke_end' && event.invoke_id === badInvokeId && event.status === 'passed'),
        'native success alone must not make the incomplete comparison usable');
      const stale = readIndependentDesignComparison(f.root, goal.manifest)!;
      assert.equal(stale.invokeId, previous.invokeId);
      assert.equal(stale.knowledgeCurrent, false);
      assert.deepEqual(stale.corrections, previous.corrections);
      assert.deepEqual(stale.findings, previous.findings);
      assert.deepEqual(stale.ownership, previous.ownership);
      assert.deepEqual(readWorkUnitExpectations(f.root, goal.manifest.feature, goal.manifest.run_id).expectations, expected.expectations);
      assert(!projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest: goal.manifest }).complete);
      assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
      // The unchanged malformed native output gets one actual format-repair
      // opportunity. Repeating it must pause rather than spin on the same input.
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { knowledge_findings: [] }, issued => {
        assert.equal(issued.context.provider_session_id, blind.providerSessionId);
        assert(issued.context.instruction?.includes(numbered.difference));
        assert(!signedKnowledge(issued).bindings.some(row => row.selected && row.enabled));
      });
      assert.notEqual(next.type, 'phase_execute_request', JSON.stringify(next));
      assert.notEqual((next.result as { status?: string })?.status, 'completed');
      assert.deepEqual(started(goal), [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, authorPhase, DESIGN_COMPARISON_PHASE, DESIGN_COMPARISON_PHASE]);
      assert.deepEqual(readIndependentDesignComparison(f.root, goal.manifest)?.corrections, previous.corrections);
      assert.deepEqual(readIndependentDesignComparison(f.root, goal.manifest)?.findings, previous.findings);
      next = await goal.run({ forceTakeover: true });
      assert.equal(next.type, 'goal_session_result', '接管不重新派发已暂停的核验');
      const native = f.entry.sessionRef.split('#')[0];
      const original = JSON.parse(fs.readFileSync(native, 'utf8').trim());
      const retry = { ...original, uuid: 'retry-comparison', timestamp: new Date(Date.now() + 1).toISOString(),
        message: { role: 'user', content: '请在原授权内对刚才受阻的操作再试一次' } };
      fs.appendFileSync(native, JSON.stringify(retry) + '\n');
      next = await goal.run({ sessionRef: native + '#' + retry.uuid });
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [{ expectation: 0, owner: 'unassigned', design_ref: designRef }], findings: [], knowledge_findings: [] }, issued => {
        assert(!signedKnowledge(issued).bindings.some(row => row.selected && row.enabled));
        assert.equal(issued.context.provider_session_id, blind.providerSessionId);
        assert(issued.context.instruction?.includes(numbered.difference));
        assert(issued.context.instruction?.includes(anchor));
        assert.match(issued.context.instruction ?? '', /findings.*ownership|ownership.*findings/s);
        assert.match(fs.readFileSync(componentBlueprintPath(f.root, goal.manifest.feature), 'utf8'), /开关为 false 或读取失败时隐藏新入口，原入口可继续使用/);
      });
      assertCompleted(f, goal, next);
      const current = readIndependentDesignComparison(f.root, goal.manifest)!;
      assert(current.knowledgeCurrent && current.invokeId !== previous.invokeId && current.invokeId !== badInvokeId);
      assert.deepEqual(current.corrections, previous.corrections);
      assert.deepEqual(current.findings, []);
      assert.equal(readIndependentRequestExpectations(f.root, goal.manifest)?.invokeId, blind.invokeId);
      assert.deepEqual(started(goal), [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, authorPhase, DESIGN_COMPARISON_PHASE, DESIGN_COMPARISON_PHASE, DESIGN_COMPARISON_PHASE]);
    }) },
    { name: 'an external same-path knowledge replacement during a bound design comparison rejects the old result and automatically signs the new original', run: () => withDesign(async f => {
      seedKnowledge(f.root, rule);
      const goal = await goalSession(f);
      const item = requirement(f, goal);
      const old = finding(rule);
      const current = finding(revisedRule, 'E2');
      let next = await goal.run();
      next = await goal.submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [item], interpretations: [] }, assertBlind);
      const blind = readIndependentRequestExpectations(f.root, goal.manifest)!;
      let oldInvokeId = '';
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [], knowledge_findings: [old] }, issued => {
        assertSelected(f, issued, rule);
        oldInvokeId = issued.invoke_id;
        // No verifier write event: a host edit occurs after the actual binding
        // snapshot while the independent model is still executing.
        write(f.root, knowledgePath, revisedRule);
      });
      const rows = comparisonDrift(goal, oldInvokeId);
      assert(rows.length && rows.every(row => row.path === knowledgePath && row.violation === 'signed_input_drift' && !row.authority_confirmed));
      assert(rows.some(row => row.pre_sha256 === hash(rule) && row.post_sha256 === hash(revisedRule)));
      assert(!readIndependentDesignComparison(f.root, goal.manifest));
      assert(!projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest: goal.manifest }).complete);
      next = await goal.submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [], knowledge_findings: [current] }, issued => {
        assertSelected(f, issued, revisedRule);
        assert.notEqual(issued.invoke_id, oldInvokeId);
      });
      const comparison = readIndependentDesignComparison(f.root, goal.manifest)!;
      assert(comparison.knowledgeCurrent);
      assert.deepEqual(comparison.knowledgeFindings, [current]);
      next = await goal.submit(next, authorPhase, { status: 'ready', details: current.close_condition }, issued => {
        actualAuthorFeedback(issued, comparison.invokeId, [current]);
        repairDesign(f.root, goal.manifest.feature, 'E2');
      });
      assertCompleted(f, goal, next);
      assert.equal(readIndependentRequestExpectations(f.root, goal.manifest)?.invokeId, blind.invokeId);
      assert.deepEqual(started(goal), [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, DESIGN_COMPARISON_PHASE, authorPhase]);
    }) },
    { name: 'a verifier-native confirmed edit of the same signed knowledge path still fails the real write boundary instead of taking the drift retry', run: () => withDesign(async f => {
      seedKnowledge(f.root, rule);
      const goal = await goalSession(f);
      let next = await goal.run();
      next = await goal.submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [requirement(f, goal)], interpretations: [] }, assertBlind);
      const { result, invokeId } = await submitConfirmedKnowledgeWrite(f, goal, next, { ownership: [], findings: [], knowledge_findings: [finding(rule)] });
      const rows = comparisonDrift(goal, invokeId);
      assert(rows.some(row => row.path === knowledgePath && row.violation === 'outside_authority' && row.authority_confirmed));
      assert.equal(fs.readFileSync(path.join(f.root, knowledgePath), 'utf8'), revisedRule);
      assert.notEqual(result.type, 'phase_execute_request', JSON.stringify(result));
      assert.notEqual((result.result as { status?: string })?.status, 'completed');
      assert(!projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest: goal.manifest }).complete);
      assert(!readIndependentDesignComparison(f.root, goal.manifest));
      assert.deepEqual(started(goal), [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE]);
    }) },
  ]);
}
