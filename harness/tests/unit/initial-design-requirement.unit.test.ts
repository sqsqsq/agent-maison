import { beginUnitCase } from '../utils/unit-cases';
import '../utils/transpile-only-env';
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { clearFrameworkConfigCache } from '../../config';
import { prepareGoalModeRun, runGoalModeSessionStep as runGoalModeSessionStepUnchecked } from '../../scripts/goal-mode-entry';
import { buildInitialDesignGoalManifest, isInitialDesignManifest } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { currentOriginalDelivery, readOriginalDeliveryActivity } from '../../scripts/utils/delivery-origin';
import { enumerateCanonicalChangeUnits } from '../../scripts/utils/change-unit-path';
import { BLUEPRINT_ID, withFreshCuHost } from '../utils/real-chain-host';
import type { UnitCaseResult } from '../run-unit';
import { seedLedgerQuestioningInput } from '../utils/initial-questioning-fixture';
import { independentRequestSources, REQUEST_EXPECTATIONS_PHASE, readIndependentRequestExpectations } from '../../scripts/utils/independent-request-observations';
import { readSessionExecution } from '../../scripts/utils/session-execution-handoff';
import { withRuntimeTest, type RuntimeTestControl } from '../utils/runtime-test-control';
const runGoalModeSessionStep = (options: Parameters<typeof runGoalModeSessionStepUnchecked>[0], testControl: RuntimeTestControl = {}) =>
  withRuntimeTest({ root: options.projectRoot, ...testControl }, () => runGoalModeSessionStepUnchecked(options));

const authorization = { mode: 'goal_mode' as const, autonomyAuthorized: true };

type Json = Record<string, any>;
type Scenario = 'completed' | 'unfinished' | 'source';
const originalRequirement = '交付账目刷新与恢复。';
const increment = '新增要求：本地账目金额格式必须保持两位小数，并有对应验收。';

async function scenario(mode: Scenario): Promise<void> {
  const nativeHome = process.env.CLAUDE_CONFIG_DIR;
  await withFreshCuHost(async host => {
    process.env.CLAUDE_CONFIG_DIR = path.join(host.root, '.claude-fixture');
    seedLedgerQuestioningInput(host.root);
    const configFile = path.join(host.root, 'framework.config.json');
    const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    config.project_profile.name = 'hmos-app';
    fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
    clearFrameworkConfigCache();
    const source = path.join(host.root, 'doc/requirement.md');
    fs.writeFileSync(source, originalRequirement);
    const sid = 'original-request-native';
    const native = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', 'ledger-fixture', sid + '.jsonl');
    fs.mkdirSync(path.dirname(native), { recursive: true });
    const nativeUser = (uuid: string, content: string) => JSON.stringify({ type: 'user', uuid, sessionId: sid, cwd: host.root,
      timestamp: new Date().toISOString(), message: { role: 'user', content } }) + '\n';
    fs.writeFileSync(native, nativeUser('ledger-original', originalRequirement + ' 原需求以 doc/requirement.md 为准。'));
    const old = buildInitialDesignGoalManifest({ feature: BLUEPRINT_ID, run_id: 'original-request', adapter: 'claude', requirement: originalRequirement,
      ...(mode === 'source' ? { requirement_source_files: ['doc/requirement.md'] } : {}),
      budget: { max_total_turns: 20, wall_clock_minutes: 120 }, unattended: { write_mode: 'full-access', approval_mode: 'never', timeout_seconds: 900 },
      initial_design: { completion_target: 'feature', requested_results: [originalRequirement], requested_phases: [] } }, { projectRoot: host.root });
    const created = createGoalRun({ projectRoot: host.root, manifest: old, chain: [] });
    // This fixture supplies prior control history, not a claimed product/P3 acceptance.
    // The assertion is that no previous completion can cover this new request.
    const at = new Date(Date.now() - 600_000).toISOString();
    for (const event of [{ type: 'run_start', session_started_at: at },
      { type: 'agent_invoke_start', phase: 'initial-design-author', invoke_id: 'prior-author' },
      { type: 'agent_invoke_end', phase: 'initial-design-author', invoke_id: 'prior-author', exit_code: 0 },
      { type: 'run_end', status: mode === 'completed' ? 'COMPLETED' : 'HALTED', halt_reason: 'execution_scope_unresolved' }]) {
      fs.appendFileSync(created.eventsPath, JSON.stringify({ ...event, ts: at, run_id: old.run_id }) + '\n');
    }
    const oldManifest = fs.readFileSync(created.manifestPath);
    const oldEvents = fs.readFileSync(created.eventsPath);
    const oldUnits = enumerateCanonicalChangeUnits(host.root, BLUEPRINT_ID).map(unit => ({ path: unit.canonicalPath, bytes: fs.readFileSync(unit.canonicalPath) }));
    if (mode === 'source') fs.writeFileSync(source, `${originalRequirement}\n${increment}`);
    fs.appendFileSync(native, nativeUser('ledger-correction', '更正刚才 doc/requirement.md 的原请求。' + increment));
    const sessionRef = native + (mode === 'completed' ? '#ledger-correction' : '#ledger-original');
    const requirement = mode === 'source' ? fs.readFileSync(source, 'utf8') : increment;
    const prepared = prepareGoalModeRun({ projectRoot: host.root, frameworkRoot: host.frameworkRoot, feature: BLUEPRINT_ID, runId: `request-${mode}`,
      adapter: 'claude', requirement, sessionRef, ...(mode === 'source' ? { requirementSourceFiles: ['doc/requirement.md'] } : {}),
      budget: { max_total_turns: 20, wall_clock_minutes: 120 } });
    assert(isInitialDesignManifest(prepared.manifest));
    assert.notEqual(prepared.manifest.run_id, old.run_id);
    assert.equal(prepared.manifest.successor_of, old.run_id);
    assert(prepared.manifest.requirement!.includes(increment));
    if (mode === 'completed') assert.equal(prepared.manifest.requirement, increment);
    else assert(prepared.manifest.requirement!.includes(originalRequirement));
    const rows: Json[] = fs.readFileSync(path.join(prepared.runDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const audit = rows.find(row => row.type === 'supersede');
    assert(audit && audit.target_run_id === old.run_id);
    assert.equal(audit.delivery_cycle_boundary, mode === 'completed' ? old.run_id : undefined);
    assert.equal(readOriginalDeliveryActivity(host.root, prepared.manifest)!.calls, mode === 'completed' ? 0 : 1);
    const assertOriginals = () => {
      assert.deepEqual(fs.readFileSync(created.manifestPath), oldManifest);
      assert.deepEqual(fs.readFileSync(created.eventsPath), oldEvents);
      for (const unit of oldUnits) assert.deepEqual(fs.readFileSync(unit.path), unit.bytes);
    };
    if (mode === 'completed') {
      assert.equal(currentOriginalDelivery(host.root, old).run_id, old.run_id);
      assert(!('execution_scope' in prepared.manifest), 'the new request must still go through design');
      assert.deepEqual(prepared.manifest.initial_design.requested_results, [increment]);
      const sources = independentRequestSources(host.root, prepared.manifest);
      assert(sources.some(source => source.source_ref.endsWith('#ledger-correction')));
      assert(!sources.some(source => source.source_ref.endsWith('#ledger-original')));
      assertOriginals();
      return;
    }
    const options = { projectRoot: host.root, frameworkRoot: host.frameworkRoot, feature: BLUEPRINT_ID,
      runId: prepared.manifest.run_id, adapter: 'claude', runMode: 'attended', authorization };
    const pending = await runGoalModeSessionStep(options) as Json;
    assert.equal(pending.type, 'phase_execute_request', JSON.stringify(pending));
    assert.equal(pending.phase, REQUEST_EXPECTATIONS_PHASE);
    const independent = readSessionExecution(prepared.runDir, pending.request.path)!;
    assert.equal(independent.request.purpose, 'questioning');
    assert.equal(independent.request.write_boundary?.executionRole, 'verifier');
    assert.match(independent.request.context.instruction!, /native:original-request-native#ledger-original/);
    assert.match(independent.request.context.instruction!, /native:original-request-native#ledger-correction/);
    assert(independent.request.context.instruction!.includes(originalRequirement));
    assert(independent.request.context.instruction!.includes(increment));
    assert(!independent.request.context.instruction!.includes('component-blueprint.yaml'));
    const expected = { source_ref: mode === 'source' ? 'doc/requirement.md' : 'native:original-request-native#ledger-correction',
      initial_state: '已有一笔金额 1.5 元的本地账目', action: '刷新后重新打开同一条账目',
      expected_result: '金额仍显示为 1.50 元', close_condition: '恢复后的显示值与原金额一致并保留两位小数。' };
    const details = JSON.stringify({ items: [expected], interpretations: [] });
    const verifierSid = 'fixture-correction-independent';
    fs.writeFileSync(path.join(path.dirname(pending.request.path), 'agent-events.jsonl'), [
      JSON.stringify({ type: 'system', subtype: 'init', session_id: verifierSid }),
      JSON.stringify({ type: 'result', subtype: 'success', session_id: verifierSid, result: details }),
    ].join('\n') + '\n');
    fs.appendFileSync(path.join(prepared.runDir, 'events.jsonl'), JSON.stringify({ type: 'agent_process_settled',
      phase: REQUEST_EXPECTATIONS_PHASE, invoke_id: independent.request.invoke_id, completion_observed: true, readonly_enforced: true, exit_code: 0 }) + '\n');
    await runGoalModeSessionStep({ ...options, requestPath: pending.request.path, report: { status: 'passed', phase: REQUEST_EXPECTATIONS_PHASE, details } });
    const accepted = readIndependentRequestExpectations(host.root, prepared.manifest);
    assert.equal(accepted?.invokeId, independent.request.invoke_id);
    assert.deepEqual(accepted?.items, [expected]);
    if (mode === 'source') assert.equal(accepted?.sources.find(item => item.source_ref === expected.source_ref)?.sha256,
      'sha256:' + createHash('sha256').update(fs.readFileSync(source)).digest('hex'));

    const next = await runGoalModeSessionStep(options) as Json;
    assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
    assert.equal(next.phase, 'design-repair-author', 'the genuine requirement increment must reach the original design responsibility');
    const request: Json = JSON.parse(fs.readFileSync(next.request.path, 'utf8'));
    assert.equal(request.purpose, 'author');
    assert.equal(request.context.adapter, old.adapter);
    assert.equal(request.context.runId, prepared.manifest.run_id);
    assert(request.context.instruction.includes(increment));
    assert(request.context.instruction.includes('逐项将新增或更正的实质内容纳入当前交付切片'));
    assert(request.context.instruction.includes(originalRequirement), 'the author must retain the original request as well as the complete increment');
    if (mode === 'source') {
      assert.deepEqual(prepared.manifest.requirement_source_files, ['doc/requirement.md']);
      const actualSource = request.pre_snapshot.entries.find((entry: Json) => entry.path === 'doc/requirement.md');
      assert.equal(actualSource?.sha256, createHash('sha256').update(fs.readFileSync(source)).digest('hex'), 'the actual request must bind the changed source bytes, rather than old coverage');
    }
    const cuDraft = path.join(prepared.runDir, 'design-repair/change-unit.yaml');
    assert(!fs.existsSync(cuDraft), `a blueprint-level request must not invent a CU target: ${JSON.stringify({ phase: next.phase,
      candidate: fs.existsSync(cuDraft) ? fs.readFileSync(cuDraft, 'utf8') : undefined,
      repairs: fs.readFileSync(path.join(prepared.runDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.type === 'design_authority_repair') })}`);
    assert(!('execution_scope' in prepared.manifest));
    const expectedTurns = 3;
    assert.equal(readOriginalDeliveryActivity(host.root, prepared.manifest)!.calls, expectedTurns);
    assert.equal(currentOriginalDelivery(host.root, old).run_id, prepared.manifest.run_id);
    const repeated = prepareGoalModeRun({ projectRoot: host.root, frameworkRoot: host.frameworkRoot, feature: BLUEPRINT_ID,
      adapter: 'claude', requirement, ...(mode === 'source' ? { requirementSourceFiles: ['doc/requirement.md'] } : {}) });
    assert.equal(repeated.manifest.run_id, prepared.manifest.run_id);
    if (mode === 'unfinished') {
      const pendingBytes = fs.readFileSync(next.request.path);
      const runEvents = fs.readFileSync(path.join(prepared.runDir, 'events.jsonl'));
      assert.throws(() => prepareGoalModeRun({ projectRoot: host.root, frameworkRoot: host.frameworkRoot, feature: BLUEPRINT_ID,
        adapter: 'claude', requirement: '用户再次替换目标：先处理金额格式并保留原有恢复义务。' }), /尚未报告的签发窗口[\s\S]*--report-result/);
      assert.deepEqual(fs.readFileSync(next.request.path), pendingBytes);
      assert.deepEqual(fs.readFileSync(path.join(prepared.runDir, 'events.jsonl')), runEvents);
      assert.equal(readOriginalDeliveryActivity(host.root, prepared.manifest)!.calls, expectedTurns);
    }
    assertOriginals();
  }, { inProcessOnly: true }).finally(() => {
    if (nativeHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = nativeHome;
  });
}

const cases = [
  { name: 'f3b8e6a1 requirement: completed original starts a new cycle without changing its original', mode: 'completed' },
  { name: 'f3b8e6a1 requirement: unfinished original correction preserves its calls and uses the union request path', mode: 'unfinished' },
  { name: 'f3b8e6a1 requirement: same source path with changed bytes still dispatches design rather than borrowing old coverage', mode: 'source' },
] as const;
export function getCases() { return cases.map(test => ({ name: test.name, run: () => scenario(test.mode) })); }
export async function runAll() {
  const results: UnitCaseResult[] = [];
  for (const test of getCases()) {
    const endUnitCase = beginUnitCase(test.name);
    if (!endUnitCase) continue;
    try { await test.run(); results.push({ name: test.name, ok: true }); }
    catch (error) { results.push({ name: test.name, ok: false, error: (error as Error).stack ?? String(error) }); }
    finally {  endUnitCase(); }
  }
  return results;
}
