import { beginUnitCase } from '../utils/unit-cases';
import '../utils/transpile-only-env';
import { questioningRecoveryCases } from '../utils/questioning-recovery-cases';
import { questioningRealReplayCases } from '../utils/questioning-real-replay-cases';
import assert from 'assert';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache, featureArtifactPath, loadFrameworkConfig } from '../../config';
import { buildInitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { acceptSessionExecution, capturePhaseBinding, executionRequestForInvoke, issueSessionExecution, readSessionExecution, type SessionExecutionReport } from '../../scripts/utils/session-execution-handoff';
import { capturePhaseInvocationSnapshot, completedInvocationWritePaths, hasSignedPhaseInputDrift, unchangedPhaseFileSha256, unresolvedPhaseWrites, type PhaseWriteBoundaryResolution } from '../../scripts/utils/phase-write-boundary';
import type { GoalRunEvent } from '../../scripts/utils/goal-runner-phase';
import { GoalPhaseRuntime } from '../../scripts/goal-phase-runtime';
import { DetachedGoalPhaseExecutor } from '../../scripts/utils/goal-phase-executor';
import { invokeAgentHeadless } from '../../scripts/utils/agent-invoke';
import { loadCanonicalBlueprint } from '../../scripts/utils/component-blueprint-path';
import { asChangeUnitArtifact, deriveChangeUnitFeatureId, enumerateCanonicalChangeUnits, loadCanonicalChangeUnit } from '../../scripts/utils/change-unit-path';
import { blueprintIdentityPointers, currentBlueprintIdentity } from '../../scripts/utils/change-unit-blueprint-identity';
import { acceptChangeUnitDecomposition } from '../../scripts/utils/change-unit-design-preparation';
import { ChangeUnitCandidateRejected, type ChangeUnitCandidateInput } from '../../scripts/utils/change-unit-provider-boundary';
import { designRepairTarget, designRepairSignature, runUnattendedDesignRepair, type DesignRepairBriefLike, type UnattendedDesignRepairInput } from '../../scripts/utils/design-repair-unattended';
import { blueprintSourceRefFiles } from '../../scripts/utils/blueprint-skill-projection';
import { initialDesignCandidateRejection, initialDesignRequestOptions, prepareInitialDesignDraft, publishInitialDesignQuestioning, readInitialDesignDelivery, readInitialDesignQuestioning } from '../../scripts/utils/initial-design-delivery';
import { prepareDesignRequest } from '../../scripts/utils/automatic-request';
import { withRuntimeTest } from '../utils/runtime-test-control';
import { readDesignQuestioningOriginal, recordDesignRepairInvocation, reusableDesignQuestioning } from '../../scripts/utils/design-repair-unattended';
import { fixture } from './blueprint-skill-projection.unit.test';
import { DISPOSITIONS } from '../../scripts/utils/component-blueprint-model';
import { questioningRepairTargets, renderQuestioningResultInstructions, validateBlueprintQuestioning } from '../../scripts/utils/blueprint-questioning';
import { blueprintAcceptanceAddress, blueprintReviewAnchor } from '../../scripts/utils/blueprint-addressing';
import { validateChangeUnit } from '../../scripts/utils/change-unit-validator';
import { validateChangeUnitDesign } from '../../scripts/utils/change-unit-design-gate';
import { diagnoseBlueprintSkillAuthority } from '../../scripts/utils/blueprint-skill-projection';
import { designWorkSnapshot } from '../../scripts/utils/design-repair-unattended';
import { inspectGeneratedBlueprintGraphs } from '../../scripts/utils/blueprint-graph-generator';
import { currentBlueprintSliceId, validateBlueprintAdmission } from '../../scripts/utils/blueprint-admission';
import type { UnitCaseResult } from '../run-unit';
type Document = Record<string, any>;
const requirement = '在已准入账目蓝图的原目标内补齐CU设计引用，再继续账目刷新与恢复的完整交付；不得降低验收或修改框架。';
const read = (file: string): Document => YAML.parse(fs.readFileSync(file, 'utf8'));
const write = (file: string, value: unknown): void => fs.writeFileSync(file, YAML.stringify(value));

async function boundBlueprintWriteRecovery(mode: 'process' | 'session' | 'net-change' | 'uncovered' | 'binding-drift' | 'post-handback-drift'): Promise<void> {
  const host = fixture();
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  const sample = path.join(__dirname, '../fixtures/host-recovery-history/20261201-open-card-recovery');
  const originalTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  try {
    process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(host.root, '.trust');
    const architecture = loadFrameworkConfig(host.root).architecture;
    fs.writeFileSync(path.join(host.root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0',
      project_name: 'BoundBlueprintRecovery', project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven',
      features_dir: 'doc/features', architecture }));
    clearFrameworkConfigCache();
    for (const unit of enumerateCanonicalChangeUnits(host.root, feature)) {
      if (unit.canonicalPath !== host.cuFile) fs.unlinkSync(unit.canonicalPath);
    }
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: `bound-blueprint-${mode}`, adapter: 'codex', requirement,
      requirement_source_files: ['requirements/ledger.md'],
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] },
      budget: { max_total_turns: 12, wall_clock_minutes: 5 }, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: host.root });
    const born = createGoalRun({ projectRoot: host.root, manifest, chain: [] });
    const runDir = path.dirname(born.manifestPath);
    const draft = path.join(runDir, 'design-repair/component-blueprint.yaml');
    const canonical = fs.readFileSync(host.blueprintFile);
    const cu = fs.readFileSync(host.cuFile);
    const relative = path.relative(host.root, host.blueprintFile).replace(/\\/g, '/');
    const sha = createHash('sha256').update(canonical).digest('hex');
    const snapshots = JSON.parse(fs.readFileSync(path.join(sample, 'i18-snapshots.json'), 'utf8'));
    assert([snapshots.preSnapshot, snapshots.bindingSnapshot, snapshots.postSnapshot]
      .every(snapshot => snapshot.entries[0].sha256 === '2f7521326e8feb3714646efedbff0786cd9d067d2808bfc23fb336abf0624833'));
    const evidence = { pre: snapshots.preSnapshot, binding: snapshots.bindingSnapshot, post: snapshots.postSnapshot };
    assert.equal(unchangedPhaseFileSha256(snapshots.preSnapshot.entries[0].path, evidence), snapshots.preSnapshot.entries[0].sha256);
    assert.equal(unchangedPhaseFileSha256('unobserved.yaml', evidence), undefined);
    const edits = JSON.parse(fs.readFileSync(path.join(sample, 'i18-canonical-edits.json'), 'utf8')) as Document[];
    const audit = edits.map(row => JSON.stringify(row.input ? { ...row, input: { file_path: relative } } : row)).join('\n');
    assert.deepEqual([...completedInvocationWritePaths(host.root, 'deepseek-harness', audit)], [relative]);
    const denials = JSON.parse(fs.readFileSync(path.join(sample, 'i14-denials.json'), 'utf8')).items as Document[];
    const passing = read(host.blueprintFile).review_summary.questioning.items as Document[];
    const denied = passing.map(item => {
      const original = denials.find(row => row.scope_ref === item.scope_ref);
      return original ? { ...item, ...original, verification_refs: ['acceptance:AC-1'], evidence_refs: ['requirements/ledger.md#L1'] } : item;
    });
    const args = ['--project-root', host.root, '--framework-root', frameworkRoot, '--feature', feature, '--resume', manifest.run_id, '--foreground-ok', '--authorize-autonomy'];
    const events = (): (Document & GoalRunEvent)[] => fs.readFileSync(born.eventsPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const editAndReturn = (issued: ReturnType<typeof issueSessionExecution>): void => {
      assert(issued.request.context.instruction?.includes(denials[0].question));
      assert(issued.request.context.instruction?.includes(denials[1].question));
      assert.deepEqual(fs.readFileSync(host.blueprintFile), canonical);
      assert.deepEqual(fs.readFileSync(host.cuFile), cu);
      assert.equal(prepareInitialDesignDraft({ projectRoot: host.root, blueprintId: feature, sourceRefs: ['requirements/ledger.md'], observedAt: new Date().toISOString() }).written, false);
      if (mode === 'binding-drift') fs.appendFileSync(host.blueprintFile, '\n# external pre-binding change\n');
      if (mode !== 'uncovered') {
        const { phase, owner } = issued.request.context;
        fs.appendFileSync(born.eventsPath, JSON.stringify({ type: 'agent_process_bound', ts: new Date().toISOString(), phase,
          invoke_id: issued.request.invoke_id, owner_id: owner.owner_id, owner_epoch: owner.epoch, binding_snapshot: capturePhaseBinding(runDir, issued) }) + '\n');
      }
      fs.appendFileSync(host.blueprintFile, '\n# unauthorized edit\n');
      if (mode !== 'net-change') fs.writeFileSync(host.blueprintFile, canonical);
      fs.appendFileSync(draft, '\n# rejected author output\n');
      fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), JSON.stringify({ type: 'item.completed',
        item: { type: 'file_change', status: 'completed', changes: [{ path: relative }] } }) + '\n');
    };
    const editCandidate = (): void => {
      assert.deepEqual(fs.readFileSync(host.blueprintFile), canonical);
      assert.deepEqual(fs.readFileSync(host.cuFile), cu);
      assert(!fs.readFileSync(draft, 'utf8').includes('rejected author output'));
      const candidate = read(draft);
      candidate.review_summary.background = 'Updated design rationale for the requested ledger delivery.';
      write(draft, candidate);
    };
    const authorPhase = 'design-repair-author', questionPhase = 'design-repair-questioning';
    const calls: string[] = [];
    if (mode === 'process') {
      await withRuntimeTest({ root: host.root }, () => new GoalPhaseRuntime({ args, executor: { async execute(context) {
        const phase = context.phase;
        calls.push(phase);
        let details: string | undefined;
        if (phase === 'initial-design-questioning') details = JSON.stringify({ items: denied });
        else if (phase === authorPhase && calls.filter(call => call === phase).length === 1) {
          const issued = executionRequestForInvoke(runDir, context.attemptId);
          assert(issued);
          editAndReturn(issued);
        } else if (phase === authorPhase && calls.filter(call => call === phase).length === 2) editCandidate();
        else if (phase === questionPhase && calls.filter(call => call === phase).length === 1) details = JSON.stringify({ items: passing });
        else return { status: 'waiting', phase, exitCode: 1, stdout: '', stderr: '', command: 'controlled-design-recovery', details: 'End the fixture at the next responsibility boundary.' };
        return { status: 'passed', phase, exitCode: 0, stdout: '', stderr: '', readonly_enforced: !!details, command: 'controlled-design-recovery', details };
      } } }).run());
      assert.deepEqual(calls.slice(0, 4), ['initial-design-questioning', authorPhase, authorPhase, questionPhase], JSON.stringify(events().slice(-2)));
      assert.equal(loadCanonicalBlueprint(host.root, feature).blueprint.revision, 3);
      const loaded = loadCanonicalChangeUnit(host.root, feature, 'ledger-refresh');
      const ref = asChangeUnitArtifact(loaded.changeUnit).component_blueprint_ref;
      assert.deepEqual(ref, { ...ref,
        ...currentBlueprintIdentity(loadCanonicalBlueprint(host.root, feature)) });
    } else {
      const step = async (prior?: ReturnType<typeof issueSessionExecution>, report?: SessionExecutionReport) => {
        let next: ReturnType<typeof issueSessionExecution> | undefined;
        await withRuntimeTest({ root: host.root }, () => new GoalPhaseRuntime({ args, sessionHandoff: {
          ...(prior ? { requestPath: path.resolve(runDir, prior.reference.path), report } : {}), onRequest: issued => { next = issued; },
        } }).run());
        return next;
      };
      const question = await step();
      assert.equal(question?.request.context.phase, 'initial-design-questioning', JSON.stringify(events().slice(-2)));
      const author = await step(question, { status: 'passed', phase: 'initial-design-questioning', details: JSON.stringify({ items: denied }) });
      assert(author && author.request.context.phase === authorPhase, JSON.stringify(events().slice(-3)));
      editAndReturn(author);
      const report = { status: 'passed', phase: authorPhase } as const;
      if (mode === 'post-handback-drift') {
        acceptSessionExecution({ runDir, issued: author, report, emit: event => fs.appendFileSync(born.eventsPath,
          JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n') });
        fs.appendFileSync(host.blueprintFile, '\n# external post-return change\n');
      }
      const next = await (mode === 'post-handback-drift' ? step() : step(author, report));
      const end = events().find(row => row.type === 'agent_invoke_end' && row.invoke_id === author.request.invoke_id);
      assert.equal(end?.status, 'failed');
      assert(end?.write_evidence_rejected);
      if (mode === 'session') {
        assert(next && next.request.context.phase === authorPhase && next.request.invoke_id !== author.request.invoke_id, JSON.stringify(events().slice(-3)));
        editCandidate();
        const questionNext = await step(next, { status: 'passed', phase: authorPhase });
        assert.equal(questionNext?.request.context.phase, questionPhase, JSON.stringify(events().slice(-3)));
        await step(questionNext, { status: 'waiting', phase: questionPhase, details: 'Independent candidate review has not accepted the draft.' });
      } else {
        assert.equal(next?.request.context.phase === authorPhase, false);
        assert(unresolvedPhaseWrites(host.root, events()).has(relative));
      }
      assert.deepEqual(fs.readFileSync(host.cuFile), cu);
      if (mode !== 'net-change' && mode !== 'post-handback-drift') assert.deepEqual(fs.readFileSync(host.blueprintFile), canonical);
    }
    const rows = events();
    const violation = rows.find(row => row.type === 'phase_write_violation' && row.phase === authorPhase);
    assert(violation);
    const confirmed = violation.violations.find((row: Document) => row.path === relative && row.authority_confirmed);
    assert(confirmed);
    if (mode === 'process' || mode === 'session' || mode === 'post-handback-drift') {
      assert.equal(confirmed.pre_sha256, sha);
      assert.equal(confirmed.post_sha256, sha);
      assert.equal(rows.some(row => row.type === 'agent_invoke_start' && row.phase === authorPhase && row.invoke_id !== violation.invoke_id), mode !== 'post-handback-drift');
    } else assert(mode === 'net-change' ? confirmed.pre_sha256 !== confirmed.post_sha256 : confirmed.pre_sha256 !== sha);
    assert.equal(rows.some(row => row.type === 'agent_invoke_start' && row.phase === 'initial-design-author'), mode === 'net-change');
  } finally {
    if (originalTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
    else process.env.MAISON_GOAL_CHECKPOINT_DIR = originalTrust;
    clearFrameworkConfigCache();
    fs.rmSync(host.root, { recursive: true, force: true });
  }
}

async function candidateWriteContract(): Promise<void> {
  for (const mode of ['cu', 'blueprint', 'legacy', 'canonical', 'other-cu', 'product', 'draft-input'] as const) {
    const host = fixture();
    let release: (() => void) | null = null;
    try {
      const architecture = loadFrameworkConfig(host.root).architecture;
      fs.writeFileSync(path.join(host.root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'CandidateContract',
        project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven', features_dir: 'doc/features', architecture }));
      clearFrameworkConfigCache();
      if (mode === 'blueprint' || mode === 'legacy') {
        const missingBusiness = read(host.blueprintFile); missingBusiness.design_views[0].purpose = '';
        write(host.blueprintFile, missingBusiness); host.bind();
      }
      if (mode === 'draft-input') {
        const relative = 'doc/features/ledger-app-blueprint/goal-runs/candidate-draft-input/design-repair/component-blueprint.yaml';
        const draft = path.join(host.root, relative);
        fs.mkdirSync(path.dirname(draft), { recursive: true }); fs.copyFileSync(host.blueprintFile, draft);
        const doc = read(host.blueprintFile); doc.provenance.source_ref = relative;
        write(host.blueprintFile, doc); host.bind();
      }
      const blueprint = loadCanonicalBlueprint(host.root, 'ledger-app-blueprint');
      const current = loadCanonicalChangeUnit(host.root, 'ledger-app-blueprint', 'ledger-refresh');
      const hasCu = !['blueprint', 'legacy'].includes(mode);
      if (hasCu) {
        const changed: Document = YAML.parse(fs.readFileSync(current.canonicalPath, 'utf8'));
        changed.blockers = [{ blocker_id: 'missing-module-owner-nodes', gate: 'design', owner: 'component-design', observation: 'machine',
          reason: '设计候选缺少当前模块归属', unlock_condition: '由原设计owner补齐并重签', source_refs: ['doc/requirement.md'],
          probe: { kind: 'contract', ref: 'doc/requirement.md', expected: '当前设计归属已闭合' } }];
        changed.blockers.push({ ...changed.blockers[0], blocker_id: 'execution-only-item', gate: 'execution' },
          { ...changed.blockers[0], blocker_id: 'different-owner-item', owner: 'external-design' });
        fs.writeFileSync(current.canonicalPath, YAML.stringify(changed));
      }
      const product = path.join(host.root, 'guarded-product.ts');
      fs.writeFileSync(product, 'export const preserved = true;\n');
      const targetFeature = hasCu ? deriveChangeUnitFeatureId('ledger-app-blueprint', 'ledger-refresh') : 'ledger-app-blueprint';
      const manifest = buildInitialDesignGoalManifest({ feature: 'ledger-app-blueprint', run_id: `candidate-${mode}`, adapter: 'claude', requirement,
        initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] },
        budget: { max_total_turns: 30, wall_clock_minutes: 120 }, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: host.root });
      const born = createGoalRun({ projectRoot: host.root, manifest, chain: [] });
      const runDir = path.dirname(born.manifestPath);
      const draftDir = path.join(runDir, 'design-repair');
      const edits: Partial<Record<typeof mode, { file: string; text: string }>> = {
        canonical: { file: current.canonicalPath, text: '\n# unauthorized canonical CU write\n' },
        'other-cu': { file: path.join(path.dirname(path.dirname(current.canonicalPath)), 'foreign-cu/change-unit.yaml'), text: 'unauthorized: true\n' },
        product: { file: product, text: '// unauthorized product write\n' },
        'draft-input': { file: path.join(draftDir, 'component-blueprint.yaml'), text: '\n# authorized draft output also referenced by source_ref\n' },
      };
      const edit = edits[mode];
      let invoked: string | undefined;
      const blueprintBytes = fs.readFileSync(blueprint.canonicalPath);
      const cuBytes = fs.readFileSync(current.canonicalPath);
      if (mode === 'cu') {
        const wrongBlueprint: Document = YAML.parse(cuBytes.toString('utf8'));
        wrongBlueprint.blueprint_id = 'wrong-blueprint';
        assert(validateChangeUnit(wrongBlueprint, { projectRoot: host.root, canonicalPath: current.canonicalPath }).some(issue => issue.severity === 'BLOCKER'));
        const wrongTarget: Document = YAML.parse(cuBytes.toString('utf8'));
        wrongTarget.design_refs[0].target.id = 'missing-real-target';
        assert(validateChangeUnitDesign(host.root, wrongTarget).issues.some(issue => issue.severity === 'BLOCKER'));
        const badContent: Document = YAML.parse(cuBytes.toString('utf8'));
        badContent.target_predicates[0].verification_refs = ['acceptance:AC-999999'];
        fs.writeFileSync(current.canonicalPath, YAML.stringify(badContent));
        assert(diagnoseBlueprintSkillAuthority(host.root, path.resolve(__dirname, '../../..'), targetFeature).findings.some(item => item.codes.includes('authority_acceptance_content_invalid')));
        fs.writeFileSync(current.canonicalPath, cuBytes);
        const badGraph: Document = structuredClone(blueprint.blueprint);
        badGraph.generated_graphs = [{ graph_id: 'bad-relation-graph', format: 'mermaid', source_view_id: 'logical', content: 'flowchart LR\n missing --> absent',
          node_refs: ['view:logical/node:missing'], relation_refs: ['relation:missing'] }];
        assert(inspectGeneratedBlueprintGraphs(badGraph).issues.some(issue => issue.severity === 'BLOCKER'), 'real declared relation-graph errors stay blocking');
      }
      const brief: DesignRepairBriefLike = { class: 'B2', items: [] };
      let recording: Array<{ file: string; line: string }> | undefined;
      const emit = (event: Record<string, unknown>) => {
        const line = JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n';
        fs.appendFileSync(born.eventsPath, line); recording?.push({ file: born.eventsPath, line });
      };
      const result = await runUnattendedDesignRepair({ projectRoot: host.root, frameworkRoot: path.resolve(__dirname, '../../..'),
        feature: manifest.feature, designTarget: designRepairTarget(host.root, targetFeature), phase: 'initial-design', runId: manifest.run_id,
        reportDir: manifest.report_dir, ...(mode === 'legacy' ? {} : { requirement }), brief,
        signature: designRepairSignature(targetFeature, 'initial-design', brief.items), heldFeatureLock: null, runtimeWrites: [manifest.report_dir], emit,
        registerLockRelease: value => { release = value; }, recordEventLines: () => { const lines: Array<{ file: string; line: string }> = []; recording = lines; return () => { recording = undefined; return lines; }; },
        invoke: async (purpose, prompt, guard) => {
          if (purpose === 'questioning') {
            return { started: false, ok: false, status: 'waiting', detail: 'Independent questioning falls outside this author-write check.' };
          }
          assert(guard);
          const expected = [path.join(draftDir, 'component-blueprint.yaml'), ...(hasCu ? [path.join(draftDir, 'change-unit.yaml')] : []),
            ...(mode === 'legacy' ? [] : [path.join(draftDir, 'change-unit-candidates.json')]),
            ...(mode === 'legacy' ? [] : [path.join(draftDir, 'architecture.json')])];
          const list = prompt.split('本次唯一可写候选集合')[1].split('canonical 蓝图')[0];
          assert.deepEqual(list.split('\n').filter(line => line.startsWith('- ')).map(line => line.slice(2)), expected);
          for (const file of expected) assert(fs.existsSync(file), 'every advertised candidate must be prepared by the transaction');
          assert(prompt.includes('canonical Change Unit') && prompt.includes('机器运行记录均只读'));
          assert(prompt.includes(`本事务真实基线：blueprint_id=ledger-app-blueprint；revision=${String(blueprint.blueprint.revision)}`));
          assert(prompt.includes(blueprint.artifactSha256) && prompt.includes('不豁免错蓝图、错目标') && prompt.includes('实际内容缺陷'));
          assert.equal(prompt.includes('待质询通过并发布最终蓝图字节后'), hasCu);
          assert(!prompt.includes('除草稿文件外') && !prompt.includes('同时可修改同目录'));
          if (hasCu) {
            assert(prompt.includes('当前CU候选身份：ledger-app-blueprint/ledger-refresh') && prompt.includes('missing-module-owner-nodes'));
            assert(prompt.includes('probe 未执行或不支持；fail-closed 保持 active') && prompt.includes('"active": true'));
            assert(!prompt.includes('execution-only-item') && !prompt.includes('different-owner-item'));
            assert(prompt.includes('可在当前候选中有据修正或移除过时设计阻断') && prompt.includes('不能伪造探针成功、添加active/resolved字段冒充机器结果'));
          }
          assert.deepEqual(fs.readFileSync(blueprint.canonicalPath), blueprintBytes);
          assert.deepEqual(fs.readFileSync(current.canonicalPath), cuBytes);
          if (!edit) return { started: true, ok: false, status: 'waiting', detail: 'Bounded candidate-prompt observation.' };
          const control = ensureRunControl(runDir, manifest.run_id);
          const owner = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch,
            { kind: 'session', owner_id: 'repair-author-test', lease_ms: 60_000 });
          assert(owner.ok);
          const program = [
            'const fs = require("node:fs"), path = require("node:path");',
            'const [file, text] = process.argv.slice(1);',
            'fs.mkdirSync(path.dirname(file), { recursive: true });',
            'fs.appendFileSync(file, text);',
            'const id = "edit-candidate";',
            'for (const row of [',
            '  { type: "assistant", message: { content: [{ type: "tool_use", id, name: "Edit", input: { file_path: file } }] } },',
            '  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "Applied file edit." }] } },',
            ']) process.stdout.write(JSON.stringify(row) + "\\n");',
          ].join('\n');
          // Use the local model binary with the production invoker and stdout recorder.
          const executor = new DetachedGoalPhaseExecutor(context => {
            const issued = executionRequestForInvoke(runDir, context.attemptId);
            assert(issued, 'the runtime must sign this author before starting the model');
            return {
              plan: { argv: [process.execPath, '-e', program, edit.file, edit.text], label: 'local native author response' },
              cwd: host.root,
              options: { outputLogPath: path.join(runDir, path.dirname(issued.reference.path), 'agent-output.log'), toolEventCapture: 'structured_events' },
            };
          }, (plan, cwd, options) => invokeAgentHeadless({ argv: plan.argv, label: plan.label }, cwd, options));
          try {
            const outcome = await new GoalPhaseRuntime({ executor }).invokeDesignOwner(
              manifest, host.root, path.resolve(__dirname, '../../..'), owner.token, purpose, prompt, guard, emit);
            assert(outcome.ok && outcome.invokeId, JSON.stringify(outcome));
            invoked = outcome.invokeId;
            return outcome;
          } finally { releaseRunOwner(runDir, owner.token); }
        },
      });
      if (edit) {
        assert(invoked, JSON.stringify({ mode, result }));
        const issued = executionRequestForInvoke(runDir, invoked);
        assert(issued && issued.request.purpose === 'author');
        const rawOriginal = path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl');
        assert.match(fs.readFileSync(rawOriginal, 'utf8'), /"type":"tool_result","tool_use_id":"edit-candidate"/);
        const events: Document[] = fs.readFileSync(born.eventsPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
        assert(events.some(row => row.type === 'agent_invoke_end' && row.invoke_id === invoked && row.status === 'passed'));
        const pathChanged = path.relative(host.root, edit.file).replace(/\\/g, '/');
        const confirmed = events.find(row => row.type === 'phase_write_violation' && row.invoke_id === invoked)?.violations
          .filter((change: Document) => change.authority_confirmed && change.violation === 'outside_authority')
          .map((change: Document) => change.path);
        if (mode === 'draft-input') {
          assert(result.outcome === 'waiting', JSON.stringify({ mode, result }));
          assert.equal(result.step, 'questioning', JSON.stringify(result));
          assert.equal(confirmed, undefined);
        } else {
          assert(result.outcome === 'violation', JSON.stringify({ mode, result }));
          assert.equal(result.step, 'author');
          assert.deepEqual([...new Set(result.changes.map(change => change.path))], [pathChanged]);
          assert.deepEqual(confirmed, [pathChanged]);
          assert(fs.readFileSync(edit.file, 'utf8').endsWith(edit.text), 'transaction must retain the observed write as evidence');
        }
      } else {
        assert.equal(result.outcome, 'waiting', JSON.stringify({ mode, result }));
      }
      const instructions = renderQuestioningResultInstructions(blueprint.blueprint, 'independent');
      assert(instructions.some(line => line.includes(DISPOSITIONS.join(' / '))));
      const questionDoc: Document = structuredClone(blueprint.blueprint);
      const items = questionDoc.review_summary.questioning.items;
      for (const disposition of [...DISPOSITIONS, 'open']) {
        items[0].disposition = disposition;
        const errors = validateBlueprintQuestioning(questionDoc).filter(issue => issue.id === 'blueprint_questioning_disposition_invalid' && issue.path === '$.review_summary.questioning.items[0].disposition');
        assert.equal(errors.length > 0, disposition === 'open');
      }
    } finally {
      if (release) (release as () => void)();
      clearFrameworkConfigCache();
      const directory = fs.realpathSync(host.root);
      assert(directory.startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
}

function actualWorkComparison(): void {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'design-work-')));
  try {
    const files = ['blueprint.yaml', 'cu.yaml', 'architecture.json', 'absent.yaml'].map(name => path.join(directory, name));
    const blueprint: Document = { artifact: 'component-blueprint@1', revision: 1, provenance: { observed_at: 'old' },
      review_summary: { admission: { status: 'blocker' }, questioning: { status: 'complete' } },
      design_views: [{ view_id: 'runtime', nodes: [{ id: 'business', revision: 1, provenance: { observed_at: 'business' } }] }] };
    const cu: Document = { artifact: 'change-unit@1', revision: 1, provenance: { observed_at: 'old' }, component_blueprint_ref: { blueprint_id: 'bp', revision: 1 }, design_refs: [], touches: [], goal: 'first' };
    write(files[0], blueprint); write(files[1], cu); write(files[2], { modules: ['one'] });
    const before = designWorkSnapshot(files);
    blueprint.revision++; blueprint.provenance.observed_at = 'new'; blueprint.review_summary.admission.status = 'pass'; blueprint.review_summary.questioning.status = 'incomplete';
    cu.revision++; cu.provenance.observed_at = 'new'; cu.component_blueprint_ref.revision++;
    write(files[0], blueprint); write(files[1], cu);
    assert.deepEqual(designWorkSnapshot(files), before, 'machine metadata alone cannot become business input progress');
    assert.equal(before[files[3]].exists, false, 'a missing file is a known absence');
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

function machineAdmissionCompatibility(): void {
  const { currentBlueprintSliceId, deriveBlueprintAdmission } = require('../../scripts/utils/blueprint-admission') as typeof import('../../scripts/utils/blueprint-admission');
  const { writeBackAdmission } = require('../../scripts/utils/design-repair-unattended') as typeof import('../../scripts/utils/design-repair-unattended');
  const base: Document = { artifact: 'component-blueprint@1', blueprint_id: 'legacy', contracts: [{}], decisions_and_gaps: { gaps: [] }, review_summary: { questioning: { status: 'complete' } } };
  assert.equal(currentBlueprintSliceId(base), 'legacy:current');
  const withGap = structuredClone(base);
  withGap.decisions_and_gaps.gaps = [{ gap_id: 'real-gap', status: 'blocker', needed_by: 'old-current', owner: 'design', unlock_condition: 'resolve the real dependency' }];
  const declaredGap = structuredClone(withGap.decisions_and_gaps.gaps[0]);
  writeBackAdmission(withGap, { projectRoot: os.tmpdir(), canonicalPath: path.join(os.tmpdir(), 'not-canonical.yaml') });
  assert.equal(withGap.review_summary.admission.current_slice.slice_id, 'legacy:current');
  assert.equal(withGap.decisions_and_gaps.gaps[0].needed_by, 'old-current');
  assert.deepEqual(withGap.review_summary.questioning, base.review_summary.questioning, 'machine slice preparation must retain old public Q answers');
  assert.equal(withGap.review_summary.admission.root_questions_complete, false, 'the old result cannot authorize the new association');
  assert.deepEqual(withGap.decisions_and_gaps.gaps[0], declaredGap, 'migration does not wash the declared blocker');
  withGap.review_summary.admission.current_slice.slice_id = 'original-number';
  assert.equal(currentBlueprintSliceId(withGap), 'original-number', 'existing associations keep their original ID');
  assert.equal(deriveBlueprintAdmission(withGap).status, 'pass', 'an explicitly future non-asset gap on an existing ID retains the old admission semantics');
}

function initialMachinePreparation(): void {
  const f = fixture();
  try {
    const boundBytes = fs.readFileSync(f.blueprintFile);
    const boundAnswer = read(f.blueprintFile).review_summary.questioning;
    assert.equal(publishInitialDesignQuestioning(f.root, 'ledger-app-blueprint', { ...boundAnswer, status: 'incomplete' }), false);
    assert(fs.readFileSync(f.blueprintFile).equals(boundBytes), 'a bound CU preserves its precise blueprint identity');
    for (const unit of enumerateCanonicalChangeUnits(f.root, 'ledger-app-blueprint')) {
      fs.rmSync(unit.canonicalPath, { force: true });
    }
    const before = fs.readFileSync(f.blueprintFile, 'utf8');
    const original = read(f.blueprintFile);
    const input = { projectRoot: f.root, blueprintId: 'ledger-app-blueprint', sourceRefs: [], observedAt: '2026-10-29T00:00:00Z' };
    prepareInitialDesignDraft(input);
    assert.equal(prepareInitialDesignDraft(input).written, false, 'same machine preparation rewrites unchanged bytes');
    assert.deepEqual(read(f.blueprintFile).review_summary.questioning.items, original.review_summary.questioning.items);
    const preparedBytes = fs.readFileSync(f.blueprintFile, 'utf8');
    prepareInitialDesignDraft({ ...input, sourceRefs: ['framework.config.json'] });
    assert.equal(fs.readFileSync(f.blueprintFile, 'utf8'), preparedBytes, 'a later run request was inserted as an untraced business requirement');
    const manifest = buildInitialDesignGoalManifest({ feature: 'ledger-app-blueprint', run_id: 'machine-preparation', adapter: 'claude', requirement,
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: f.root });
    createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const pending = readInitialDesignDelivery({ projectRoot: f.root, frameworkRoot: path.resolve(__dirname, '../../..'), manifest,
      providerState: 'available', questioningCurrent: false });
    assert.equal(pending.kind, 'questioning', pending.issues.join('\n'));
    assert(pending.blueprintIssues?.some(issue => issue.id === 'blueprint_questioning_provider_missing'));
    assert.equal(fs.readFileSync(f.blueprintFile, 'utf8'), preparedBytes, 'a transient qualification erased original public Q answers');
    const assessedSha = loadCanonicalBlueprint(f.root, 'ledger-app-blueprint').artifactSha256;
    const unanswered = read(f.blueprintFile);
    delete unanswered.review_summary.questioning;
    write(f.blueprintFile, unanswered);
    const concurrentlyEdited = fs.readFileSync(f.blueprintFile);
    assert.equal(publishInitialDesignQuestioning(f.root, 'ledger-app-blueprint', original.review_summary.questioning, assessedSha), 'stale');
    assert(fs.readFileSync(f.blueprintFile).equals(concurrentlyEdited), 'publication must retain the newer bytes and request re-observation');
    assert(publishInitialDesignQuestioning(f.root, 'ledger-app-blueprint', original.review_summary.questioning));
    const published = fs.readFileSync(f.blueprintFile);
    assert.equal(publishInitialDesignQuestioning(f.root, 'ledger-app-blueprint', original.review_summary.questioning), false);
    assert(fs.readFileSync(f.blueprintFile).equals(published), 'rejoining after the machine answer write must reuse the same blueprint SHA');
    const changed = read(f.blueprintFile); changed.design_views[0].purpose += ' current business design';
    changed.component_id = 'author-chosen-id'; changed.blueprint_id = 'author-chosen-workspace'; changed.revision = 999;
    write(f.blueprintFile, changed);
    prepareInitialDesignDraft({ ...input, beforeBlueprint: before });
    const prepared = read(f.blueprintFile);
    assert.equal(prepared.component_id, original.component_id); assert.equal(prepared.blueprint_id, original.blueprint_id); assert.equal(prepared.revision, original.revision);
    assert.equal(prepared.review_summary.questioning.status, 'incomplete');
    assert.deepEqual(prepared.review_summary.questioning.items, original.review_summary.questioning.items, 'invalidating current qualification erased public answers');
    const observation = readInitialDesignDelivery({ projectRoot: f.root, frameworkRoot: path.resolve(__dirname, '../../..'), manifest, providerState: 'available' });
    assert.equal(observation.kind, 'questioning', observation.issues.join('\n'));
    assert(observation.blueprintIssues?.length && !observation.disposition?.completionEligible, 'full original diagnostics disappeared behind machine preparation');
    fs.writeFileSync(f.blueprintFile, 'invalid: [yaml');
    assert.equal(prepareInitialDesignDraft(input).written, false);
    assert.equal(fs.readFileSync(f.blueprintFile, 'utf8'), 'invalid: [yaml', 'bad author original was replaced with an invented blank blueprint');
  } finally { assert(fs.realpathSync(f.root).startsWith(fs.realpathSync(os.tmpdir()) + path.sep)); fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
}

function questioningReuseProof(): void {
  const f = fixture();
  try {
    const codeFile = path.join(f.root, 'src/ledger/LedgerRepository.ts');
    fs.mkdirSync(path.dirname(codeFile), { recursive: true });
    fs.writeFileSync(codeFile, 'export class LedgerRepository {}\n');
    const beforeBlueprint = fs.readFileSync(f.blueprintFile, 'utf8'), blueprint = read(f.blueprintFile);
    const previous = structuredClone(blueprint.review_summary.questioning);
    const resolution = { projectRoot: f.root, protectedRoots: fs.readdirSync(f.root), executionRole: 'verifier' as const };
    const preSnapshot = capturePhaseInvocationSnapshot(resolution, { includeFiles: blueprintSourceRefFiles(f.root, blueprint) });
    const postSnapshot = capturePhaseInvocationSnapshot(resolution, { includeFiles: blueprintSourceRefFiles(f.root, blueprint) });
    assert.equal(preSnapshot.failureReason, null);
    const input = { projectRoot: f.root, blueprintPath: f.blueprintFile, blueprint, beforeBlueprint,
      output: JSON.stringify(previous), providerId: 'design-repair-questioning', completed: true, preSnapshot, postSnapshot, previous };
    const runDir = path.join(f.root, 'questioning-original');
    const invoke = { phase: 'design-repair-questioning', invoke_id: 'design-repair-questioning-i1' };
    const phaseDir = path.join(runDir, 'phases', invoke.phase, invoke.invoke_id);
    fs.mkdirSync(phaseDir, { recursive: true });
    fs.writeFileSync(path.join(phaseDir, 'blueprint-before.yaml'), beforeBlueprint);
    recordDesignRepairInvocation(runDir, 'questioning', invoke.invoke_id, {
      started: true, ok: true, detail: 'controlled independent answer', output: input.output, preSnapshot, postSnapshot,
    });
    const start = { ...invoke, type: 'agent_invoke_start' };
    const ended = { ...invoke, type: 'agent_invoke_end', exit_code: 0, status: 'passed' };
    const returned = readDesignQuestioningOriginal(runDir, start, [start, ended], f.root);
    assert(returned?.completed && returned.output === input.output);
    const drift = { ...invoke, type: 'phase_write_violation',
      violations: [{ path: path.relative(f.root, f.blueprintFile), violation: 'signed_input_drift', authority_confirmed: false }] };
    const diagnostic = readDesignQuestioningOriginal(runDir, start, [start, ended, drift], f.root);
    assert(diagnostic && !diagnostic.completed && diagnostic.output === input.output, 'unconfirmed drift keeps the raw answer for diagnosis only');
    assert.equal(reusableDesignQuestioning({ ...diagnostic, projectRoot: f.root, blueprintPath: f.blueprintFile, blueprint }), null);
    const forbidden = { ...drift, violations: [{ ...drift.violations[0], violation: 'outside_authority', authority_confirmed: true }] };
    assert.equal(readDesignQuestioningOriginal(runDir, start, [start, ended, forbidden], f.root), null,
      'a confirmed out-of-scope write cannot grant any questioning result');

    const reused = reusableDesignQuestioning(input);
    assert(reused, 'real clean snapshots and the same business input should retain the old result');
    assert.deepEqual(reused.items, previous.items, 'trusted old machine IDs or substantive answers changed');
    const metadata = structuredClone(blueprint); metadata.revision++; metadata.provenance.observed_at = '2030-01-01T00:00:00Z';
    assert(reusableDesignQuestioning({ ...input, blueprint: metadata }), 'machine identity/time changes should not repurchase Q');
    assert.equal(reusableDesignQuestioning({ ...input, completed: false }), null, 'an unfinished invocation became a reusable Q');
    assert.equal(reusableDesignQuestioning({ ...input, preSnapshot: undefined }), null, 'missing input binding invented a reuse proof');
    const changed = structuredClone(blueprint); changed.design_views[0].purpose += ' actual changed scope';
    assert.equal(reusableDesignQuestioning({ ...input, blueprint: changed }), null, 'changed business content reused a prior verdict');
    const narrative = structuredClone(blueprint); narrative.review_summary.summary += ' changed human review narrative';
    assert.equal(reusableDesignQuestioning({ ...input, blueprint: narrative }), null, 'changed Q reading material reused a prior verdict');
    const denied = structuredClone(previous); denied.items[0].disposition = 'blocker';
    denied.items[0].question = '真实否定是否送达？'; denied.items[0].answer = '保留原问题与依据。';
    const fenced = 'I completed the independent review.\n```json\n' + JSON.stringify(denied) + '\n```';
    const realDenial = reusableDesignQuestioning({ ...input, output: fenced, blueprint: changed });
    assert(realDenial && (realDenial.items as Document[])[0].answer === denied.items[0].answer, 'a real denial must reach an author even after author content changes');
    assert.equal(reusableDesignQuestioning({ ...input, output: '我已完成检查' }), null, 'prose without an object is not a result');
    const candidate = path.join(f.root, 'candidate.json'); fs.writeFileSync(candidate, '{"business":"current"}');
    assert.equal(reusableDesignQuestioning({ ...input, additionalInputs: { [candidate]: '{"business":"reviewed"}' } }), null,
      'an unreviewed author candidate cannot publish using the old pass');
    assert(reusableDesignQuestioning({ ...input, output: fenced, additionalInputs: { [candidate]: '{"business":"reviewed"}' } }),
      'candidate freshness must not prevent a denial from reaching the author');
    const dependency = blueprintSourceRefFiles(f.root, blueprint).find(file => file !== f.blueprintFile)!;
    const dependencyBytes = fs.readFileSync(dependency);
    fs.appendFileSync(dependency, '\n');
    assert(reusableDesignQuestioning(input), 'external evidence changes do not change the reviewed author content');
    fs.writeFileSync(dependency, dependencyBytes);
    assert(reusableDesignQuestioning(input));
    fs.unlinkSync(codeFile);
    assert(reusableDesignQuestioning(input), 'a removed external reference does not invalidate unchanged reviewed author content');
  } finally { assert(fs.realpathSync(f.root).startsWith(fs.realpathSync(os.tmpdir()) + path.sep)); fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
}

function parkedQuestioningDecisionReuse(): void {
  const f = fixture();
  try {
    const feature = 'ledger-app-blueprint', phase = 'initial-design-questioning';
    const frameworkRoot = path.resolve(__dirname, '../../..');
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'parked-questioning', adapter: 'claude', requirement,
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: f.root });
    const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const runDir = path.dirname(born.manifestPath);
    const control = ensureRunControl(runDir, manifest.run_id);
    const owner = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'session', owner_id: 'parked-decision', lease_ms: 60_000 });
    assert(owner.ok);
    const relativeSource = 'future-policy.md', source = path.join(f.root, relativeSource);
    const emit = (event: Record<string, unknown>) => fs.appendFileSync(born.eventsPath, JSON.stringify({ ...event, ts: new Date().toISOString() }) + '\n');
    const doc = read(f.blueprintFile);
    const answer = structuredClone(doc.review_summary.questioning);
    const row = answer.items.find((item: Document) => item.scope_ref === 'view:logical');
    const gapId = 'future-alerting-policy', scope = row.scope_ref;
    const gap = { gap_id: gapId, status: 'open_decision', owner: row.owner, needed_by: feature + ':future',
      unlock_condition: 'Original owner confirms alert recipients for the later slice.', verification_refs: [relativeSource], provenance: row.provenance };
    doc.decisions_and_gaps.gaps.push(gap);
    row.verification_refs = ['gap:' + gapId, relativeSource];
    fs.writeFileSync(source, 'Alert recipients are decided in the later slice.\n');
    write(f.blueprintFile, doc);
    const boundary = { projectRoot: f.root, protectedRoots: fs.readdirSync(f.root), executionRole: 'verifier', domains: [],
      diagnostics: [], unresolvedSourcePhases: [], phaseOrder: [], immutableInputPaths: [], feature } satisfies PhaseWriteBoundaryResolution;
    const snapshotOptions = { runtimeExcluded: [manifest.report_dir] };
    const observe = () => readInitialDesignQuestioning(f.root, manifest, f.blueprintFile, read(f.blueprintFile));
    const sign = (attemptId: string, disposition: string) => {
      row.disposition = disposition;
      const invokeId = phase + '-' + attemptId;
      emit({ type: 'agent_invoke_start', phase, invoke_id: invokeId, owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch });
      const issued = issueSessionExecution({ context: {
        runId: manifest.run_id, feature, workflowId: 'obligation-driven', track: 'full', chain: [], phase, attemptId,
        owner: { ...owner.token, kind: 'session' }, projectRoot: f.root, frameworkRoot, runDir, reportDir: manifest.report_dir,
        adapter: 'claude', runtimeFacts: { receiptRequired: false, resume: false, successor: false }, childEnv: {},
      }, invokeId, purpose: 'questioning', gateTimeoutMs: 30_000, cleanupReserveMs: 0, writeBoundary: boundary, snapshotOptions,
      preSnapshot: capturePhaseInvocationSnapshot(boundary, snapshotOptions), emit });
      acceptSessionExecution({ runDir, issued, report: { phase, status: 'passed', details: JSON.stringify(answer) }, emit });
      return invokeId;
    };
    const first = sign('i1', 'open_decision');
    const unchanged = observe();
    assert.equal(unchanged.original?.invokeId, first);
    assert.deepEqual(unchanged.selectedScopes, [], 'signed future decision on the same facts must not create another Q');
    assert(unchanged.questioningCurrent && unchanged.questioningResult);
    assert.deepEqual(observe().selectedScopes, []);
    fs.appendFileSync(source, 'A new recipient constraint applies.\n');
    const changed = observe();
    assert.deepEqual(changed.selectedScopes, [scope]);
    assert(!changed.questioningCurrent);
    const second = sign('i2', 'blocker');
    const rejected = observe();
    assert.equal(rejected.original?.invokeId, second);
    assert(rejected.questioningCurrent && (rejected.questioningResult?.items as Document[]).some(item =>
      item.scope_ref === scope && item.disposition === 'blocker'), 'current true denial must remain available to the author');

    gap.needed_by = currentBlueprintSliceId(doc)!;
    write(f.blueprintFile, doc);
    sign('i3', 'open_decision');
    const current = observe();
    assert(current.questioningCurrent && current.selectedScopes?.length === 0, 'an unchanged signed answer remains current');
    assert(validateBlueprintAdmission(doc).some(issue => issue.id === 'blueprint_current_unknown_not_blocking'),
      'only current design authority can resolve a decision needed for the present slice');
  } finally {
    clearFrameworkConfigCache();
    assert(fs.realpathSync(f.root).startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

async function rebindQuestioningAfterSignedDrift(): Promise<void> {
  const f = fixture();
  let release: (() => void) | null = null;
  try {
    const blueprintId = 'ledger-app-blueprint';
    const frameworkRoot = path.resolve(__dirname, '../../..');
    const architecture = loadFrameworkConfig(f.root).architecture;
    fs.writeFileSync(path.join(f.root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0',
      project_name: 'QuestioningRebind', project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven',
      features_dir: 'doc/features', architecture }));
    clearFrameworkConfigCache();
    const relativeSource = 'src/ledger/LedgerRepository.ts';
    const source = path.join(f.root, relativeSource);
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, 'export class LedgerRepository {}\n');
    const manifest = buildInitialDesignGoalManifest({ feature: blueprintId, run_id: 'questioning-rebind', adapter: 'claude', requirement,
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: f.root });
    const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const runDir = path.dirname(born.manifestPath);
    const control = ensureRunControl(runDir, manifest.run_id);
    const owner = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'session', owner_id: 'questioning-owner', lease_ms: 60_000 });
    assert(owner.ok);
    const brief: DesignRepairBriefLike = { class: 'B2', items: [] };
    const issued: Array<ReturnType<typeof issueSessionExecution>> = [];
    let recorded: Array<{ file: string; line: string }> | undefined;
    const emit = (event: Record<string, unknown>) => {
      const line = JSON.stringify({ ...event, ts: new Date().toISOString() }) + '\n';
      fs.appendFileSync(born.eventsPath, line);
      recorded?.push({ file: born.eventsPath, line });
    };
    const sha = () => createHash('sha256').update(fs.readFileSync(source)).digest('hex');
    const input: UnattendedDesignRepairInput = {
      projectRoot: f.root, frameworkRoot, feature: blueprintId, designTarget: designRepairTarget(f.root, blueprintId),
      phase: 'initial-design', runId: manifest.run_id, reportDir: manifest.report_dir, requirement, brief,
      signature: designRepairSignature(blueprintId, 'initial-design', brief.items),
      heldFeatureLock: null, runtimeWrites: [manifest.report_dir], emit,
      registerLockRelease: value => { release = value; },
      recordEventLines: () => {
        const lines: Array<{ file: string; line: string }> = [];
        recorded = lines;
        return () => { recorded = undefined; return lines; };
      },
      async invoke(purpose, prompt, guard) {
        if (purpose === 'author') {
          assert.equal(issued.length, 0, 'the signed questioning retry cannot dispatch an author');
          const phase = 'design-repair-author', invokeId = phase + '-i1';
          fs.mkdirSync(path.join(runDir, 'phases', phase, invokeId), { recursive: true });
          emit({ type: 'agent_invoke_start', phase, invoke_id: invokeId });
          emit({ type: 'agent_invoke_end', phase, invoke_id: invokeId, status: 'passed', exit_code: 0 });
          return { started: true, ok: true, detail: 'Controlled author returned the current candidate unchanged.', invokeId };
        }
        assert(guard);
        const phase = 'design-repair-questioning', attemptId = 'i' + (issued.length + 1), invokeId = phase + '-' + attemptId;
        emit({ type: 'agent_invoke_start', phase, invoke_id: invokeId, owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch });
        issued.push(issueSessionExecution({ context: {
          runId: manifest.run_id, feature: blueprintId, workflowId: 'obligation-driven', track: 'full',
          chain: [], phase, attemptId, owner: { ...owner.token, kind: 'session' }, projectRoot: f.root, frameworkRoot,
          runDir, reportDir: manifest.report_dir, adapter: 'claude', authority: manifest.unattended, instruction: prompt,
          runtimeFacts: { receiptRequired: false, resume: false, successor: false }, childEnv: {},
        }, invokeId, purpose: 'questioning', gateTimeoutMs: 30_000, cleanupReserveMs: 0,
        preSnapshot: guard.pre, writeBoundary: guard.resolution as PhaseWriteBoundaryResolution, snapshotOptions: guard.options, emit }));
        assert.equal(guard.pre.entries.find(row => row.path === relativeSource)?.sha256, sha(), 'the signed questioning input is the current actual source');
        return { started: true, ok: true, detail: 'production session request issued', handoff: true, invokeId };
      },
    };
    const first = await runUnattendedDesignRepair(input);
    assert.equal(first.outcome, 'handoff', JSON.stringify(first));
    const initial = issued[0], original = fs.readFileSync(path.join(runDir, initial.reference.path));
    fs.appendFileSync(source, '// the signed source changed\n');
    acceptSessionExecution({ runDir, issued: initial,
      report: { phase: 'design-repair-questioning', status: 'passed', details: 'Old signed inputs do not prove the current design.' }, emit });
    const events = () => fs.readFileSync(born.eventsPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert(hasSignedPhaseInputDrift(events(), initial.request.invoke_id), 'the original return recorded signed-input drift');
    const retried = await runUnattendedDesignRepair(input);
    assert.equal(retried.outcome, 'handoff', JSON.stringify(retried));
    assert.equal(issued.length, 2);
    const rebound = readSessionExecution(runDir)!;
    assert.equal(rebound.reference.sha256, issued[1].reference.sha256);
    assert.notEqual(rebound.reference.sha256, initial.reference.sha256);
    assert.deepEqual(rebound.request.context.owner, initial.request.context.owner);
    assert.equal(rebound.request.pre_snapshot?.entries.find(row => row.path === relativeSource)?.sha256, sha());
    assert.deepEqual(fs.readFileSync(path.join(runDir, initial.reference.path)), original);
    const rows = events(), firstQuestioning = rows.findIndex(row => row.type === 'agent_invoke_start' && row.invoke_id === initial.request.invoke_id);
    assert(firstQuestioning >= 0);
    assert(!rows.slice(firstQuestioning + 1).some(row => row.type === 'agent_invoke_start' && row.phase === 'design-repair-author'));
  } finally {
    const unlock = release as (() => void) | null;
    unlock?.();
    clearFrameworkConfigCache();
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

async function designDeclineQuestioning(mode: 'own-words' | 'wrong-id' | 'two-in-one' | 'same-scope' | 'no-evidence'
  | 'blank-evidence' | 'unsigned' | 'changed-reason' | 'session-return' | 'foreign-blocker' | 'bad-quote'): Promise<void> {
  const f = fixture(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'design-decline-'))));
  const canonical = fs.readFileSync(f.blueprintFile);
  let release: (() => void) | null = null;
  try {
    const feature = 'ledger-app-blueprint';
    const frameworkRoot = path.resolve(__dirname, '../../..');
    const architecture = loadFrameworkConfig(f.root).architecture;
    fs.writeFileSync(path.join(f.root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'DesignDecline',
      project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven', features_dir: 'doc/features', architecture }));
    clearFrameworkConfigCache();
    const first = `repair_candidate:${'a'.repeat(64)}`;
    const second = `repair_candidate:${'b'.repeat(64)}`;
    const ids = mode === 'two-in-one' || mode === 'same-scope' ? [first, second] : [first];
    const reference = 'requirements/ledger.md';
    const initialReason = mode === 'bad-quote' ? 'declined: 「目标里从来没有这句话」'
      : `declined: The existing ledger contract wins. See \`${reference}:1\`.\n**Keep the approved scope.**`;
    const changedReason = `declined: A newly identified entry owns the boundary (\`${reference}:1\`).`;
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'design-decline', adapter: 'claude', requirement,
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: f.root });
    const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const runDir = path.dirname(born.manifestPath);
    const draft = path.join(runDir, 'design-repair/component-blueprint.yaml');
    const control = ensureRunControl(runDir, manifest.run_id);
    const owner = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch,
      { kind: 'session', owner_id: 'decline-owner', lease_ms: 60_000 });
    assert(owner.ok);
    const brief: DesignRepairBriefLike = { class: 'B2', items: ids.map(id => ({ class: 'B2', check: 'design-review',
      codes: ['ledger-design'], artifacts: [], basis: `核对 ${id}`, needs: ['核对账目边界'] })) };
    let recording: Array<{ file: string; line: string }> | undefined;
    const emitted: Document[] = [];
    const emit = (event: Record<string, unknown>) => {
      emitted.push(event);
      const line = JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n';
      fs.appendFileSync(born.eventsPath, line);
      recording?.push({ file: born.eventsPath, line });
    };
    let questioningCalls = 0;
    const answers = () => {
      questioningCalls++;
      const { items } = read(draft).review_summary.questioning;
      const at = items.findIndex((item: Document) => item.scope_ref === 'view:logical');
      const base = items[at];
      assert(base);
      const { question_id: _derivedId, ...sameScope } = base;
      const answer = { ...sameScope, question: 'Does the original scope justify declining this repair?',
        answer: ['wrong-id', 'two-in-one', 'blank-evidence', 'unsigned', 'bad-quote'].includes(mode) ? initialReason
          : 'The approved scope already fixes the boundary at the ledger handoff.', disposition: 'answered_with_evidence',
        verification_refs: mode === 'wrong-id' ? [second] : mode === 'two-in-one' ? ids : [first],
        evidence_refs: mode === 'no-evidence' ? [] : mode === 'blank-evidence' ? [' '] : [`${reference}#L1`] };
      if (mode === 'same-scope') items.push(answer, { ...answer, question: 'Does the second finding require changing the contract?', verification_refs: [second] });
      else if (mode !== 'changed-reason' || questioningCalls === 1) items[at] = answer;
      if (mode === 'foreign-blocker') items.push({ ...answer, disposition: 'blocker', verification_refs: [second] });
      return JSON.stringify({ items });
    };
    const runtime = new GoalPhaseRuntime({ executor: { async execute(context) {
      let details = '';
      if (context.phase === 'design-repair-author') {
        const doc = read(draft);
        for (const decision_id of ids) if (!doc.decisions_and_gaps.decisions.some((row: Document) => row.decision_id === decision_id)) {
          doc.decisions_and_gaps.decisions.push({ decision_id, rationale: initialReason });
        }
        write(draft, doc);
      } else {
        const issued = executionRequestForInvoke(runDir, context.attemptId);
        assert(issued && issued.request.purpose === 'questioning');
        for (const id of ids) assert(context.instruction?.includes(id));
        if (mode === 'changed-reason' && questioningCalls === 1) assert(context.instruction?.includes(changedReason));
        details = answers();
      }
      return { status: 'passed', phase: context.phase, details, readonly_enforced: context.phase === 'design-repair-questioning',
        exitCode: 0, stdout: '', stderr: '', command: 'controlled-design-decline' };
    } } });
    let questionRequest: ReturnType<typeof issueSessionExecution> | undefined;
    let acceptedInvokeId: string | undefined;
    const session = new GoalPhaseRuntime({ sessionHandoff: { onRequest(request) { questionRequest = request; } } });
    const input: UnattendedDesignRepairInput = { projectRoot: f.root, frameworkRoot, feature, phase: 'initial-design',
      runId: manifest.run_id, reportDir: manifest.report_dir, requirement, brief,
      signature: designRepairSignature(feature, 'initial-design', brief.items), runtimeWrites: [manifest.report_dir], heldFeatureLock: null, emit,
      registerLockRelease: value => { release = value; },
      recordEventLines() {
        const lines: Array<{ file: string; line: string }> = [];
        recording = lines;
        return () => { recording = undefined; return lines; };
      },
      async invoke(role, prompt, guard) {
        if (mode === 'session-return' && role === 'questioning') {
          return session.invokeDesignOwner(manifest, f.root, frameworkRoot, owner.token, role, prompt, guard, emit, false, acceptedInvokeId);
        }
        if (mode === 'unsigned' && role === 'questioning') {
          const phase = 'design-repair-questioning', invokeId = `${phase}-unsigned`;
          fs.mkdirSync(path.join(runDir, 'phases', phase, invokeId), { recursive: true });
          emit({ type: 'agent_invoke_start', phase, invoke_id: invokeId });
          emit({ type: 'agent_invoke_end', phase, invoke_id: invokeId, status: 'passed', exit_code: 0 });
          return { started: true, ok: true, invokeId, detail: 'Missing signed request', output: answers() };
        }
        const result = await runtime.invokeDesignOwner(manifest, f.root, frameworkRoot, owner.token, role, prompt, guard, emit);
        return mode === 'changed-reason' && role === 'questioning' && questioningCalls === 1 ? { ...result, handoff: true } : result;
      },
    };
    let result = await runUnattendedDesignRepair(input);
    if (mode === 'session-return') {
      assert.equal(result.outcome, 'handoff', JSON.stringify(result));
      assert(questionRequest);
      acceptedInvokeId = questionRequest.request.invoke_id;
      acceptSessionExecution({ runDir, issued: questionRequest, report: { phase: 'design-repair-questioning', status: 'passed', details: answers() }, emit });
      result = await runUnattendedDesignRepair(input);
    }
    if (mode === 'changed-reason') {
      assert.equal(result.outcome, 'handoff', JSON.stringify(result));
      const current = read(draft);
      current.decisions_and_gaps.decisions.find((row: Document) => row.decision_id === first).rationale = changedReason;
      write(draft, current);
      result = await runUnattendedDesignRepair(input);
      assert.equal(questioningCalls, 2, JSON.stringify(result));
    }
    const accepted = mode === 'own-words' || mode === 'same-scope' || mode === 'session-return';
    assert.equal(result.outcome, 'failed', JSON.stringify(result));
    assert.equal('step' in result && result.step, accepted ? 'declined' : 'questioning', JSON.stringify(result));
    assert.deepEqual(emitted.find(row => row.failed_step === 'declined')?.declined_candidates, accepted ? ids : undefined);
    if (accepted) assert(result.reason.includes(initialReason));
    if (mode === 'bad-quote') assert(result.reason.includes('拒修依据缺可核对的目标原文'));
    assert.deepEqual(fs.readFileSync(f.blueprintFile), canonical);
    releaseRunOwner(runDir, owner.token);
  } finally {
    if (release) (release as () => void)();
    clearFrameworkConfigCache();
    assert(f.root.startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

async function initialCandidateClaimAfterRepair(): Promise<void> {
  const f = fixture();
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  const activeLock: { release?: () => void } = {};
  const priorHome = process.env.CLAUDE_CONFIG_DIR;
  const priorTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  try {
    process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, '.trust');
    const architecture = loadFrameworkConfig(f.root).architecture;
    fs.writeFileSync(path.join(f.root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'FirstClaim',
      project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven', features_dir: 'doc/features', architecture }));
    clearFrameworkConfigCache();
    const doc = read(f.blueprintFile);
    const priorSpec = featureArtifactPath(f.root, 'earlier-ledger', 'spec.md');
    const priorSpecRel = path.relative(f.root, priorSpec).replace(/\\/g, '/');
    fs.mkdirSync(path.dirname(priorSpec), { recursive: true });
    fs.writeFileSync(priorSpec, '## 术语映射表\n\n| 原始术语 | 解释 |\n| --- | --- |\n| 账目 | 记录入口的前序定义 |\n');
    doc.review_summary.background = '上一轮（earlier-ledger）交付了已有入口。';
    const development = doc.design_views.find((view: Document) => view.view_id === 'development');
    const purpose = development.purpose;
    development.purpose = '';
    write(f.blueprintFile, doc);
    const current = currentBlueprintIdentity(loadCanonicalBlueprint(f.root, feature));
    const units = enumerateCanonicalChangeUnits(f.root, feature);
    const pending = units.map(({ changeUnit, canonicalPath }) => {
      for (const ref of blueprintIdentityPointers(changeUnit)) Object.assign(ref!, current);
      fs.rmSync(path.dirname(canonicalPath), { recursive: true, force: true });
      return { providerId: (changeUnit as Document).provenance.extraction_method, artifact: changeUnit };
    }) as unknown as ChangeUnitCandidateInput[];
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'first-claim', adapter: 'claude', requirement,
      requirement_source_files: ['requirements/ledger.md'],
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: f.root });
    const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const runDir = path.dirname(born.manifestPath);
    const draft = path.join(runDir, 'design-repair', 'component-blueprint.yaml');
    const batch = path.join(path.dirname(draft), 'change-unit-candidates.json');
    const pendingFile = path.join(path.dirname(f.blueprintFile), 'change-unit-candidates.json');
    const ownerId = 'ledger-refresh';
    const count = pending.find(item => item.artifact.change_unit_id === ownerId)!.artifact.design_refs.length;
    const target = { kind: 'node' as const, view_id: 'development', id: 'ledger-resources' };
    fs.writeFileSync(pendingFile, JSON.stringify(pending));
    const calls: string[] = [];
    let recorded: Array<{ file: string; line: string }> | undefined;
    const emit = (event: Record<string, unknown>) => {
      const line = JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n';
      fs.appendFileSync(born.eventsPath, line);
      recorded?.push({ file: born.eventsPath, line });
    };
    const input: UnattendedDesignRepairInput = { projectRoot: f.root, frameworkRoot, feature, phase: 'initial-design',
      runId: manifest.run_id, reportDir: manifest.report_dir, requirement, brief: { class: 'B2', items: [] },
      signature: designRepairSignature(feature, 'initial-design', []), runtimeWrites: [manifest.report_dir], heldFeatureLock: null, emit,
      registerLockRelease: release => { activeLock.release = release ?? undefined; },
      recheckReadiness: () => ({ ready: readInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest }).kind === 'decompose' }),
      recordEventLines() {
        const lines: Array<{ file: string; line: string }> = [];
        recorded = lines;
        return () => { recorded = undefined; return lines; };
      },
      async invoke(role, prompt, guard) {
        calls.push(role);
        const phase = `design-repair-${role}`, invokeId = `${phase}-i${calls.length}`;
        fs.mkdirSync(path.join(runDir, 'phases', phase, invokeId), { recursive: true });
        emit({ type: 'agent_invoke_start', phase, invoke_id: invokeId });
        const blueprint = read(draft);
        let output: string | undefined;
        const submitted = JSON.parse(fs.readFileSync(batch, 'utf8')) as ChangeUnitCandidateInput[];
        const unit = submitted.find(item => item.artifact.change_unit_id === ownerId)!.artifact;
        if (role === 'author') {
          assert(prompt.includes('--pending-decomposition'));
          const view = blueprint.design_views.find((row: Document) => row.view_id === 'development');
          view.purpose = purpose;
          view.nodes.push({ ...view.nodes[0], node_id: target.id, delta: 'Add accepted ledger resources.' });
          write(draft, blueprint);
          unit.design_refs.push({ ...unit.component_blueprint_ref, target });
          fs.writeFileSync(batch, JSON.stringify(submitted));
        } else {
          assert.equal(unit.design_refs.length, count);
          assert(prompt.includes('原 decompose') && prompt.includes(target.id));
          assert(prompt.includes('尚无可用的独立质询原件') && prompt.includes(`${priorSpecRel}#L5`) && !prompt.includes('记录入口的前序定义'));
          assert(JSON.stringify(guard?.material).includes(`${priorSpecRel}#L5`) && !JSON.stringify(guard?.material).includes('记录入口的前序定义'));
          assert(guard?.pre.entries.some(entry => entry.path === priorSpecRel));
          output = JSON.stringify({ items: blueprint.review_summary.questioning.items });
        }
        emit({ type: 'agent_invoke_end', phase, invoke_id: invokeId, status: 'passed', exit_code: 0 });
        return { started: true, ok: true, invokeId, output, detail: 'controlled execution' };
      },
    };
    const result = await runUnattendedDesignRepair(input);
    assert(result.outcome === 'published' && result.recovered, JSON.stringify(result));
    assert.deepEqual(calls, ['author', 'questioning']);
    const staged = JSON.parse(fs.readFileSync(pendingFile, 'utf8')) as ChangeUnitCandidateInput[];
    const claimant = staged.find(item => item.artifact.change_unit_id === ownerId)!.artifact;
    assert.equal(claimant.design_refs.length, count);
    assert.equal(enumerateCanonicalChangeUnits(f.root, feature).length, 0);
    const state = readInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest });
    assert.equal(state.kind, 'decompose');
    let failure: unknown;
    try { acceptChangeUnitDecomposition(f.root, feature, staged); } catch (error) { failure = error; }
    assert(failure instanceof ChangeUnitCandidateRejected && failure.message.includes(target.id), String(failure));
    assert.equal(initialDesignCandidateRejection(state, failure, feature).kind, 'decompose');

    const userText = '原需求见 requirements/ledger.md。第一批只交付刷新契约，通过后再交付消费方。不得修改旧导出入口。';
    const nativeHome = path.join(f.root, '.native');
    process.env.CLAUDE_CONFIG_DIR = nativeHome;
    const session = 'first-claim-native', sessionFile = path.join(nativeHome, 'projects/repair', session + '.jsonl');
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    fs.writeFileSync(sessionFile, JSON.stringify({ type: 'user', uuid: session, cwd: f.root, sessionId: session,
      timestamp: new Date().toISOString(), message: { role: 'user', content: userText } }) + '\n');
    const options = initialDesignRequestOptions(f.root, frameworkRoot, manifest);
    const request = prepareDesignRequest({ ...options, sessionRef: sessionFile + '#' + session });
    assert.equal(request.intake?.user.text, userText);
    activeLock.release?.();
    activeLock.release = undefined;
    const phases: string[] = [];
    const reviewed = fs.readFileSync(f.blueprintFile);
    await withRuntimeTest({ root: f.root }, () => new GoalPhaseRuntime({
      args: ['--project-root', f.root, '--framework-root', frameworkRoot, '--feature', feature, '--resume', manifest.run_id, '--foreground-ok'],
      executor: { async execute(context) {
        phases.push(context.phase);
        if (context.phase === 'initial-design-questioning') {
          assert.equal(phases.filter(phase => phase === 'initial-design-questioning').length, 1,
            'decomposition correction must not repeat a current independent questioning');
          assert.equal(context.executionRole, 'verifier');
          const { items } = (YAML.parse(reviewed.toString()) as Document).review_summary.questioning;
          return { status: 'passed', phase: context.phase, details: JSON.stringify({ items }),
            readonly_enforced: true, exitCode: 0, stdout: '', stderr: '', command: 'controlled-independent-questioning' };
        }
        if (context.phase === 'initial-design-decomposition') {
          assert.equal(context.executionRole, 'author');
          const prompt = context.instruction ?? '';
          assert(prompt.includes(requirement) && prompt.includes(userText), prompt);
          assert(prompt.includes(target.id) && prompt.includes('先尝试用一个 CU'), prompt);
          assert.equal(enumerateCanonicalChangeUnits(f.root, feature).length, 0);
          claimant.design_refs.push({ ...claimant.component_blueprint_ref, target });
          fs.writeFileSync(pendingFile, JSON.stringify(staged));
          return { status: 'passed', phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'controlled-decomposition-return' };
        }
        assert.match(context.phase, /^initial-design-scope-/);
        return { status: 'waiting', phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'controlled-scope-boundary' };
      } },
    }).run());
    assert(phases.includes('initial-design-decomposition') && !phases.includes('initial-design-author'), phases.join(','));
    assert(phases.filter(phase => phase === 'initial-design-questioning').length <= 1, phases.join(','));
    assert.equal(enumerateCanonicalChangeUnits(f.root, feature).length, staged.length);
    assert(!fs.existsSync(pendingFile), 'runtime must consume the successfully accepted correction');
    const canonical = loadCanonicalChangeUnit(f.root, feature, ownerId);
    assert.equal(asChangeUnitArtifact(canonical.changeUnit).design_refs.length, count + 1);
    assert.deepEqual(calls, ['author', 'questioning']);
  } finally {
    activeLock.release?.();
    if (priorHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = priorHome;
    if (priorTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR; else process.env.MAISON_GOAL_CHECKPOINT_DIR = priorTrust;
    clearFrameworkConfigCache();
    assert(fs.realpathSync(f.root).startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

async function sameScopeQuestioningFeedback(): Promise<void> {
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  for (const finding of ['design-field', 'acceptance-field', 'different-method', 'reordered-method', 'same'] as const) {
    const methodsCase = finding === 'different-method' || finding === 'reordered-method';
    const newFinding = finding !== 'same' && finding !== 'reordered-method';
    const f = fixture(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'same-scope-questioning-'))));
    const priorTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
    process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, '.trust');
    try {
      clearFrameworkConfigCache();
      for (const unit of enumerateCanonicalChangeUnits(f.root, feature)) fs.unlinkSync(unit.canonicalPath);
      const blueprint = read(f.blueprintFile);
      const items = structuredClone(blueprint.review_summary.questioning.items) as Document[];
      const scope = 'view:development';
      const development = blueprint.design_views.findIndex((view: Document) => view.view_id === 'development');
      const logical = blueprint.design_views.findIndex((view: Document) => view.view_id === 'logical');
      const relative = path.relative(f.root, f.blueprintFile).replace(/\\/g, '/');
      const acceptance = `#/design_views/${logical}/nodes/0/acceptance/criteria/0`;
      const targetState = `#/design_views/${development}/nodes/0/target_state`;
      const method = `#/design_views/${logical}/nodes/0/contracts/interfaces/0/methods`;
      const qualifiedAcceptance = blueprintAcceptanceAddress('view:logical/node:ledger-domain', 'criteria', 'AC-1');
      const anchoredAcceptance = `${path.posix.dirname(relative)}/component-blueprint.review.md#${blueprintReviewAnchor(qualifiedAcceptance)}`;
      if (methodsCase) {
        blueprint.design_views[logical].nodes[0].contracts.interfaces = [{ class: 'LedgerFeature', file: 'src/ledger/LedgerFeature.ets', methods: [
          { name: 'readBalance', params: [], return: 'unknown' }, { name: 'countEntries', params: [], return: 'unknown' },
        ] }];
        write(f.blueprintFile, blueprint);
      }
      const originalTarget = methodsCase ? `${method}/0/return` : finding === 'acceptance-field' ? `${acceptance}/expected_result` : 'acceptance:AC-1';
      const reviewedTarget = methodsCase ? `${relative}${method}/1/return`
        : finding === 'acceptance-field' ? `${relative}${acceptance}/verification_steps` : relative + acceptance;
      const newProblem = methodsCase ? 'readBalance 已修，countEntries 仍缺少明确的返回类型。'
        : finding === 'acceptance-field' ? '已补状态读回断言；验收步骤遗漏第二次刷新。' : '已补状态读回断言；启动时的默认投影仍然缺失。';
      const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'same-scope-original', adapter: 'codex', requirement,
        requirement_source_files: ['requirements/ledger.md'], initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] },
      }, { projectRoot: f.root });
      const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
      const calls: string[] = [];
      let authorCalls = 0, questioningCalls = 0;
      const args = ['--project-root', f.root, '--framework-root', frameworkRoot, '--feature', feature, '--resume', manifest.run_id, '--foreground-ok'];
      const result = await withRuntimeTest({ root: f.root }, () => new GoalPhaseRuntime({ args, executor: { async execute(context) {
        calls.push(context.phase);
        assert.equal(context.runId, manifest.run_id);
        const result = { phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'controlled-questioning-feedback' };
        if (context.phase === 'initial-design-questioning') {
          assert.equal(context.executionRole, 'verifier');
          assert(++questioningCalls <= 2, calls.join(','));
          const second = questioningCalls === 2;
          const round = items.map(item => item.scope_ref === scope ? { ...item, disposition: 'blocker',
            question: second ? '是否覆盖修法涉及的实际结果？' : '刷新后的结果能否观察？',
            answer: second && newFinding ? newProblem
              : second ? '改写意见：验证动作需要实际读回最新状态。' : '只检查刷新动作，必须证明它读回最新状态。',
            verification_refs: [second ? reviewedTarget : originalTarget, ...(methodsCase ? ['acceptance:AC-1'] : [])],
            evidence_refs: [second ? 'requirements/ledger.md#L2' : 'requirements/ledger.md#L1',
              ...(second && finding === 'design-field' ? [relative + targetState] : []),
              ...(second && finding === 'same' ? [qualifiedAcceptance, anchoredAcceptance] : [])],
          } : item.scope_ref === 'view:logical' && second ? { ...item, answer: '建议后续再补充文字。', verification_refs: [targetState] } : item);
          return { ...result, status: 'passed', readonly_enforced: true, details: JSON.stringify({ items: round }) };
        }
        assert.equal(context.phase, 'initial-design-author', calls.join(','));
        assert.equal(context.executionRole, 'author');
        assert(++authorCalls <= (newFinding ? 2 : 1), calls.join(','));
        if (authorCalls === 2) {
          assert(context.instruction?.includes(newProblem));
          return { ...result, status: 'waiting', details: 'fixture boundary after second author dispatch' };
        }
        const updated = read(f.blueprintFile);
        const authorNode = updated.design_views[logical].nodes[0];
        if (finding === 'reordered-method') authorNode.contracts.interfaces[0].methods.reverse();
        else if (finding === 'different-method') authorNode.contracts.interfaces[0].methods[0].return = 'number';
        else authorNode.acceptance.criteria[0].expected_result = 'Read back the refreshed ledger projection after the refresh action.';
        write(f.blueprintFile, updated);
        return { ...result, status: 'passed' };
      } } }).run());
      const events = fs.readFileSync(path.join(path.dirname(born.manifestPath), 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert.deepEqual(calls, ['initial-design-questioning', 'initial-design-author', 'initial-design-questioning',
        ...(newFinding ? ['initial-design-author'] : [])], JSON.stringify({ finding, result, calls, end: events.at(-1) }));
      if (!newFinding) {
        assert.equal(events.at(-1).halt_reason, 'no_progress_guard');
      }
    } finally {
      if (priorTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR; else process.env.MAISON_GOAL_CHECKPOINT_DIR = priorTrust;
      clearFrameworkConfigCache();
      assert(f.root.startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  }
}

function ambiguousQuestioningTargets(): void {
  const blueprint = { blueprint_id: 'typed-targets', design_views: [{ view_id: 'development', nodes: [{ node_id: 'ledger',
    contracts: { interfaces: [{ class: 'Ledger', methods: [{ name: 'load' }, { name: 'load' }] }],
      data_models: [{ name: 'LedgerEntry', fields: [{ name: 'entryId' }, { name: 'balance' }] }] },
    acceptance: { criteria: [{ id: 'AC-1', verification_steps: ['load', 'read'] }] },
  }] }] };
  const root = os.tmpdir(), file = path.join(root, 'component-blueprint.yaml');
  const node = '#/design_views/0/nodes/0';
  const refs = (pointer: string) => {
    const blocker = { scope_ref: 'view:development', disposition: 'blocker', verification_refs: [node + pointer] };
    return questioningRepairTargets(blueprint, root, file, [blocker]).get(blocker);
  };
  const methods = '/contracts/interfaces/0/methods';
  assert.deepEqual(refs(`${methods}/0`), refs(methods));
  assert.deepEqual(refs(`${methods}/1`), refs(methods));
  assert.deepEqual(refs(`${methods}/731`), []);
  const steps = '/acceptance/criteria/0/verification_steps';
  assert.deepEqual(refs(`${steps}/0`), refs(steps));
  assert.deepEqual(refs(`${steps}/1`), refs(steps));
  const fields = '/contracts/data_models/0/fields';
  assert.notDeepEqual(refs(`${fields}/0`), refs(`${fields}/1`));
}

export function getCases() { return [
  ...questioningRecoveryCases(),
  ...questioningRealReplayCases(),
  { name: 'same scope independent blocker reaches the original author only when its verified target changes', run: sameScopeQuestioningFeedback },
  { name: 'questioning targets resolve named DTO fields and use the parent for ambiguous or unnamed array members', run: ambiguousQuestioningTargets },
  { name: 'a18 questioning rebinds changed signed source in the same repair session without dispatching an author', run: rebindQuestioningAfterSignedDrift },
  ...(['process', 'session', 'net-change', 'uncovered', 'binding-drift', 'post-handback-drift'] as const)
    .map(mode => ({ name: `opening card bound revision and author write recovery: ${mode}`, run: () => boundBlueprintWriteRecovery(mode) })),
  ...(['own-words', 'wrong-id', 'two-in-one', 'same-scope', 'no-evidence', 'blank-evidence', 'unsigned', 'changed-reason', 'session-return', 'foreign-blocker', 'bad-quote'] as const)
    .map(mode => ({ name: `design decline questioning binds the current candidate: ${mode}`, run: () => designDeclineQuestioning(mode) })),
  { name: 'P2 initial design machine preparation preserves original Q and reports current full disposition', run: initialMachinePreparation },
  { name: 'e2a4145e Q admission requires completed clean originals and unchanged author candidates', run: questioningReuseProof },
  { name: 'b42e13ad signed future questioning decision reuses unchanged evidence and reopens only on new facts', run: parkedQuestioningDecisionReuse },
  { name: '9f6c2e41 repair candidate sets use actual transaction authority and reject canonical foreign CU and product writes', run: candidateWriteContract },
  { name: '9f54a0c7 first pending CU claim follows blueprint repair publication through original decomposition', run: initialCandidateClaimAfterRepair },
  { name: 'd18f6c42 machine admission preserves old IDs real gaps and public Q without false admission', run: machineAdmissionCompatibility },
  { name: 'd18f6c42 actual candidate comparison ignores machine metadata and preserves known missing files', run: actualWorkComparison },
]; }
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
