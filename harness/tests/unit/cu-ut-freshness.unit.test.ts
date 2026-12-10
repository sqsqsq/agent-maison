import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fixture as requestFixture } from './request-entry.unit.test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { featurePhaseReportsDir } from '../../config';
import { writeRunSummaryBase } from '../../harness-runner';
import { asChangeUnitArtifact, deriveChangeUnitFeatureId, loadCanonicalChangeUnit } from '../../scripts/utils/change-unit-path';
import { observeChangeUnitCompletion } from '../../scripts/utils/change-unit-completion';
import { readCuUtFreshness } from '../../scripts/utils/cu-ut-freshness';
import { prepareFeatureScopeCandidate } from '../../scripts/utils/feature-track';
import { computeRunRequirementSha } from '../../scripts/utils/fidelity-shared';
import type { ArtifactSnapshot } from '../../scripts/utils/goal-failure-classifier';
import { buildGoalManifestFromInput } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { loadAuthoritativeEvents, type GoalRunEvent } from '../../scripts/utils/goal-runner-phase';
import { finalizePhaseClosure } from '../../scripts/utils/phase-closure-finalizer';
import { resolvePhaseEvidenceManifest, sha256File, writePhaseEvidenceManifest } from '../../scripts/utils/phase-evidence-manifest';
import { generateScriptReport } from '../../scripts/utils/report-generator';
import { seedLegacyFeatureCompletion } from '../utils/legacy-phase-completion-fixture';
import { readCurrentCheckObservation, readCurrentDispositionInput,
  resolveCompletionDisposition, resolvePhaseRunIds } from '../../scripts/utils/verify-feature-completion';
import { BLUEPRINT_ID, CU_REQUIREMENT, CU_SOURCE, CU_TEST, provisionFrameworkUnder, withFreshCuHost, writeHostFile } from '../utils/real-chain-host';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { runWorkUnitTool, workUnitToolCurrent, workUnitToolDir } from '../../scripts/utils/work-unit-tools';

const feature = deriveChangeUnitFeatureId(BLUEPRINT_ID, 'ledger-refresh');
const helper = 'src/ledger/NativeHelper.ets';

function setup(root: string, frameworkRoot: string, requestedPhases: Array<'coding' | 'ut'> = ['ut'],
  completionTarget: 'request' | 'feature' = 'request') {
  const base = { projectRoot: root, frameworkRoot, feature };
  const { scope } = prepareFeatureScopeCandidate({ ...base, completionTarget, requestedResults: ['验证账本领域服务'],
    requestedPhases, requirement: CU_REQUIREMENT, overwrite: true,
    impact: { userVisibleBehaviorChange: false, reason: '只复验账本领域服务', basisPaths: [CU_SOURCE] } });
  assert(requestedPhases.every(phase => scope.phase_chain.includes(phase)), JSON.stringify(scope));
  let offset = 0;
  const origin = Date.parse('2026-11-29T12:00:00Z');
  const startRun = (runId: string, successorOf?: string) => {
    const manifest = buildGoalManifestFromInput({ feature, run_id: runId, adapter: 'codex', requirement: CU_REQUIREMENT,
      execution_scope: scope, chain_override: scope.phase_chain,
    }, { projectRoot: root });
    if (successorOf) manifest.successor_of = successorOf;
    const run = createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: scope.phase_chain });
    const append = (event: GoalRunEvent & Record<string, unknown>) => {
      const ms = origin + ++offset * 1_000;
      fs.appendFileSync(run.eventsPath, JSON.stringify({ ts: new Date(ms).toISOString(), run_id: runId, ...event }) + '\n');
      return ms;
    };
    append({ type: 'run_start', chain: scope.phase_chain });
    if (successorOf) append({ type: 'supersede', target_run_id: successorOf });
    const options = { ...base, runId, executionScope: scope, chain: [...scope.phase_chain] };
    const beginAuthor = (invokeId: string, phase = 'work-unit-author') =>
      append({ type: 'agent_invoke_start', phase, invoke_id: invokeId });
    const endAuthor = (invokeId: string, exitCode = 0, phase = 'work-unit-author') =>
      append({ type: 'agent_invoke_end', phase, invoke_id: invokeId, exit_code: exitCode, interrupted: exitCode !== 0 });
    const observed = (invokeId: string, writes: Record<string, unknown>, phase = 'work-unit-author') =>
      append({ type: 'phase_write_observed', phase, invoke_id: invokeId, ...writes });
    const beginUt = (invokeId: string, author?: string) =>
      append({ type: 'harness_start', phase: 'ut', invoke_id: invokeId, author_tool_invoke_id: author });
    const endUt = (invokeId: string, verdict: 'PASS' | 'FAIL', inputs: ArtifactSnapshot = {}, author?: string) =>
      append({ type: 'harness_end', phase: 'ut', invoke_id: invokeId, timed_out: false, verdict,
        exit_code: Number(verdict === 'FAIL'), related_input_snapshot: inputs,
        ...(author ? { author_tool_invoke_id: author, author_tool_evidence_sha256: 'a'.repeat(64) } : {}) });
    return { append, beginAuthor, endAuthor, beginUt, endUt, observed, options, eventsPath: run.eventsPath,
      pending: () => readCuUtFreshness(options) };
  };
  const shellWrite = (file: string, content: string, mtime = origin): string => {
    const absolute = path.join(root, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    const changed = spawnSync(process.execPath, ['-e', 'require("fs").writeFileSync(process.argv[1], process.argv[2])', absolute, content],
      { cwd: root, windowsHide: true });
    assert.equal(changed.status, 0, changed.stderr.toString());
    fs.utimesSync(absolute, mtime / 1_000, mtime / 1_000);
    return sha256File(absolute)!;
  };
  return { startRun, shellWrite, origin };
}

function publishGate(options: ReturnType<ReturnType<typeof setup>['startRun']>['options'], attemptId: string,
  verdict: 'PASS' | 'FAIL' = 'PASS', phase = 'ut') {
  const { projectRoot, frameworkRoot, runId } = options;
  const gateEnv = { MAISON_GOAL_RUN_ID: runId, MAISON_GOAL_ATTEMPT: attemptId, MAISON_GOAL_ATTEMPT_PHASE: 'work-unit-author',
    MAISON_GOAL_GATE_HARNESS: '1' };
  const saved = Object.fromEntries(Object.keys(gateEnv).map(key => [key, process.env[key]]));
  Object.assign(process.env, gateEnv);
  try {
    const report = generateScriptReport(path.join(frameworkRoot, 'harness'), phase, feature, projectRoot, [{
      id: phase === 'ut' ? 'ut_hvigor_test' : 'coding_compile', category: 'structure', severity: 'BLOCKER', description: 'isolated native check',
      status: verdict, details: 'current native result from the isolated checker',
    }], frameworkRoot);
    const summary = writeRunSummaryBase(projectRoot, report, frameworkRoot);
    assert.equal(summary.verdict, verdict);
    const outputs = ['script-report.json', 'summary.json'].map(file =>
      path.relative(projectRoot, path.join(featurePhaseReportsDir(projectRoot, feature, phase, frameworkRoot), file)).replace(/\\/g, '/'));
    writePhaseEvidenceManifest(projectRoot, resolvePhaseEvidenceManifest({ projectRoot, frameworkRoot, feature, phase,
      requirementSha: computeRunRequirementSha(projectRoot, feature, runId), extraInputs: [CU_SOURCE, CU_TEST], extraOutputs: outputs }));
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  return { exitCode: Number(verdict === 'FAIL'), timedOut: false, currentCheckObserved: true };
}


const testFile = 'src/demo/value.test.cjs';
const sourceFile = 'src/demo/value.js';
const newHelper = 'src/demo/helper.js';

async function withActualUt(run: (f: ReturnType<typeof requestFixture> & {
  events: GoalRunEvent[];
  write(file: string, content: string): void;
  execute(overrides?: Partial<Parameters<typeof runWorkUnitTool>[0]>): ReturnType<typeof runWorkUnitTool>;
}) => Promise<void>) {
  const f = requestFixture('ut');
  const events: GoalRunEvent[] = [];
  const native = path.join(f.framework, 'profiles/request-test/harness/providers/native-request.js');
  const config = path.join(f.root, 'framework.config.json');
  const write = (file: string, content: string) => {
    const absolute = path.join(f.root, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
  };
  try {
    fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(fs.readFileSync(config, 'utf8')),
      architecture: { outer_layers: [{ id: 'src', can_depend_on: [] }], module_inner_layers: ['shared'] } }));
    // Keep a physical CLI entry so the installed runner resolves the fixture profile.
    for (const folder of ['harness', 'skills', 'specs', 'docs', 'agents']) fs.unlinkSync(path.join(f.framework, folder));
    fs.rmSync(path.join(f.framework, 'workflows'), { recursive: true, force: true });
    provisionFrameworkUnder(f.root, { linkDependencies: true, inProcessOnly: true });
    fs.appendFileSync(native, [
      '',
      'const run = exports.runRequestTests;',
      'exports.runRequestTests = ctx => {',
      '  const result = run(ctx);',
      "  fs.appendFileSync(path.join(ctx.projectRoot, '.ut-native-calls'), 'run\\n');",
      "  const trigger = path.join(ctx.projectRoot, 'drift-during-test');",
      '  if (fs.existsSync(trigger)) {',
      "    fs.appendFileSync(path.join(ctx.projectRoot, " + JSON.stringify(newHelper) + "), '\\n// changed during actual execution');",
      '    fs.unlinkSync(trigger);',
      '  }',
      '  return result;',
      '};',
    ].join('\n'));
    write(sourceFile, "exports.value = require('./helper.js').value;\n");
    write(newHelper, 'exports.value = 42;\n');
    write(testFile, "const {test}=require('node:test'),assert=require('node:assert/strict');test('value',()=>assert.equal(require('./value.js').value,42));\n");
    const execute = (overrides?: Partial<Parameters<typeof runWorkUnitTool>[0]>) => runWorkUnitTool({
      projectRoot: f.root, frameworkRoot: f.framework, runId: 'actual-ut', feature: 'ledger', runDir: f.root,
      targets: ['src/demo'], allowed: ['ut'], candidate: 'ledger-candidate', tool: { operation: 'ut', test_targets: [testFile] },
      invokeId: 'independent-ut', visualEnv: {}, history: () => events,
      emit(event) { events.push({ ...event, ts: new Date().toISOString() } as GoalRunEvent); },
      ...overrides,
    });
    await run({ ...f, events, write, execute });
  } finally {
    const dependencies = path.join(f.framework, 'harness/node_modules');
    if (fs.lstatSync(dependencies, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(dependencies);
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

export function runAll() {
  return runUnitCasesAsync([
    { name: 'a scoped module addition runs actual UT and unchanged input reuses exactly that original', run: () => withActualUt(async f => {
      const first = await f.execute();
      assert(first.successful && first.executed, first.detail);
      assert(first.binding?.targets.includes(newHelper), 'the newly used helper must belong to the executed input');
      const original = first.observations?.find(file => file.path.endsWith('/native-test.log'));
      assert(original, first.detail);
      assert.match(fs.readFileSync(path.join(f.root, original.path), 'utf8'), /# pass 1/);
      fs.utimesSync(path.join(f.root, newHelper), 1, 1);
      assert.deepEqual(await f.execute(), first);
      assert.equal(f.events.filter(event => event.type === 'harness_start').length, 1);
      f.write(newHelper, 'exports.value = 41;\n');
      assert(!workUnitToolCurrent(f.root, f.framework, first));
      const failed = await f.execute();
      assert(failed.executed && failed.conclusive_failure && !failed.successful, failed.detail);
      assert.notEqual(failed.invoke_id, first.invoke_id);
      assert.equal(f.events.filter(event => event.type === 'harness_start').length, 2);
      fs.appendFileSync(path.join(f.root, testFile), '// test inputs also affect the evidence\n');
      assert(!workUnitToolCurrent(f.root, f.framework, failed), 'changed test inputs cannot inherit historical UT');
    }) },
    { name: 'input drift during actual UT cannot count as a pass and explicit continuation covers stable input', run: () => withActualUt(async f => {
      f.write('drift-during-test', 'trigger the controlled provider once');
      const changed = await f.execute();
      assert(!changed.executed && !changed.successful && !changed.conclusive_failure, changed.detail);
      assert.deepEqual(await f.execute(), changed, 'the same unverified invocation is not blindly retried');
      const current = await f.execute({ retryAfter: new Date(Date.now() + 1).toISOString() });
      assert(current.executed && current.successful, current.detail);
      assert.equal(f.events.filter(event => event.type === 'harness_start').length, 2);
    }) },
    { name: 'an already started UT without a published end cannot launch a duplicate native test', run: () => withActualUt(async f => {
      f.events.push({ type: 'harness_start', phase: 'ut', invoke_id: 'independent-ut', work_unit_evidence_tool: 'ut' });
      const pending = await f.execute();
      assert(!pending.executed && /已发起但缺结束原件/.test(pending.detail), pending.detail);
      assert.equal(f.events.length, 1);
    }) },
    { name: 'a cold restart settles the true UT originals after the coordinator lost its end event', run: () => withActualUt(async f => {
      const ledger = path.join(f.root, 'tool-events.jsonl');
      const history = () => loadAuthoritativeEvents(ledger);
      const emit = (event: Record<string, unknown>) => fs.appendFileSync(ledger, JSON.stringify({ ...event, ts: new Date().toISOString() }) + '\n');
      await assert.rejects(f.execute({ history, emit(event) {
        if (event.type === 'harness_end') throw new Error('coordinator stopped before publishing the end');
        emit(event);
      } }), /coordinator stopped/);
      assert.deepEqual(history().map(event => event.type), ['harness_start']);
      const reportDir = workUnitToolDir(f.root, 'ledger', 'actual-ut', 'ut', 'independent-ut');
      const report = path.join(reportDir, 'script-report.json');
      const reportBytes = fs.readFileSync(report);
      const log = path.join(reportDir, 'invocation.log');
      const logBytes = fs.readFileSync(log);
      assert.match(logBytes.toString(), /"verdict"\s*:\s*"PASS"/);
      // A report without the tool's terminal output does not establish that the old process returned.
      const hiddenLog = path.join(reportDir, 'held-log');
      fs.renameSync(log, hiddenLog);
      try {
        const waiting = await f.execute({ history, emit });
        assert(!waiting.executed && /缺结束原件/.test(waiting.detail), waiting.detail);
        assert.deepEqual(history().map(event => event.type), ['harness_start']);
      } finally { fs.renameSync(hiddenLog, log); }
      const recovered = await f.execute({ history, emit });
      assert(recovered.executed && recovered.successful, recovered.detail);
      assert.equal(recovered.invoke_id, 'independent-ut');
      assert.deepEqual(await f.execute({ history, emit }), recovered);
      assert.deepEqual(history().map(event => event.type), ['harness_start', 'harness_end']);
      assert.equal(fs.readFileSync(path.join(f.root, '.ut-native-calls'), 'utf8'), 'run\n');
      assert(fs.readFileSync(report).equals(reportBytes));
      assert(fs.readFileSync(log).equals(logBytes));
    }) },

    { name: 'an author window without a handback requires one formal UT after an independent invocation replaces it',
      run: () => withFreshCuHost(async ({ root, frameworkRoot }) => {
        const { startRun, shellWrite } = setup(root, frameworkRoot);
        const a = startRun('open-author');
        a.beginUt('prior'); a.endUt('prior', 'PASS');
        a.beginAuthor('author-attempt');
        a.beginUt('self-ut', 'author-attempt'); a.endUt('self-ut', 'PASS', {}, 'author-attempt');
        assert.equal(a.pending(), undefined, 'a tool inside the live author is not a replacement');
        a.append({ type: 'run_end', status: 'HALTED' });
        const b = startRun('replace-author', 'open-author');
        assert.equal(b.pending(), undefined, 'a new run alone does not supersede the author window');
        b.beginAuthor('author-attempt');
        b.beginUt('next-self-ut', 'author-attempt'); b.endUt('next-self-ut', 'PASS', {}, 'author-attempt');
        b.endAuthor('author-attempt');
        assert.deepEqual(b.pending(), { files: [], snapshotUnverified: true, dispatch: true },
          'the successor author, even with the same invoke ID, has displaced the old unverified window');
        b.beginUt('formal');
        assert.deepEqual(b.pending(), { files: [], snapshotUnverified: true, dispatch: true });
        b.endUt('formal', 'PASS');
        assert.equal(b.pending(), undefined);
        b.append({ type: 'run_end', status: 'HALTED' });
        const c = startRun('formal-coverage', 'replace-author');
        c.beginAuthor('unfinished');
        assert.equal(c.pending(), undefined, 'the verified predecessor does not demand another UT');
        c.beginUt('same-run-formal');
        assert.deepEqual(c.pending(), { files: [], snapshotUnverified: true, dispatch: true },
          'a formal call in the same run can displace the unclosed author');
        c.endUt('same-run-formal', 'FAIL');
        assert.equal(c.pending(), undefined, 'a published formal failure still covers the author window');
        c.beginAuthor('returning');
        const hash = shellWrite(helper, 'export const balance = 3;\n');
        c.observed('returning', { owned: [{ path: helper, pre_sha256: null, post_sha256: hash }] });
        assert.deepEqual(c.pending(), { files: [helper], snapshotUnverified: false, dispatch: false },
          'a write logged before the author end remains pending without dispatching during handback');
        c.append({ type: 'phase_write_boundary_degraded', phase: 'work-unit-author', invoke_id: 'returning' });
        assert.deepEqual(c.pending(), { files: [helper], snapshotUnverified: true, dispatch: false });
        c.endAuthor('returning');
        assert.deepEqual(c.pending(), { files: [helper], snapshotUnverified: true, dispatch: true });
      }) },
    { name: 'managed author UT compares bound hashes or outside-manifest mtime and conservatively handles missing snapshots',
      run: () => withFreshCuHost(async ({ root, frameworkRoot }) => {
        const { startRun, shellWrite, origin } = setup(root, frameworkRoot);
        const run = startRun('self-check');
        run.beginAuthor('before');
        const first = shellWrite(helper, 'export const balance = 3;\n', origin);
        run.beginUt('self-before', 'before'); run.endUt('self-before', 'PASS', {}, 'before');
        run.observed('before', { owned: [{ path: helper, pre_sha256: null, post_sha256: first }] });
        run.endAuthor('before');
        assert.equal(run.pending(), undefined);
        run.beginAuthor('bound');
        const bound = shellWrite(helper, 'export const balance = 4;\n', origin + 999_000);
        run.beginUt('self-bound', 'bound');
        run.endUt('self-bound', 'PASS', { [helper]: { exists: true, contentHash: bound } }, 'bound');
        run.observed('bound', { observations: [{ path: helper, pre_sha256: first, post_sha256: bound }] });
        run.endAuthor('bound');
        assert.equal(run.pending(), undefined, 'the exact original input hash proves inclusion even with uncertain mtime');
        run.beginAuthor('after');
        const begin = run.beginUt('self-after', 'after');
        run.endUt('self-after', 'PASS', {}, 'after');
        const latest = shellWrite(helper, 'export const balance = 5;\n', begin);
        run.observed('after', { observations: [{ path: helper, pre_sha256: bound, post_sha256: latest }] });
        run.endAuthor('after');
        assert.deepEqual(run.pending()?.files, [helper], 'equal timestamps cannot establish that the self-check came last');
        run.beginUt('gate-fail');
        publishGate(run.options, 'gate-fail', 'FAIL');
        run.endUt('gate-fail', 'FAIL');
        assert.equal(run.pending(), undefined, 'published FAIL covers the changed source without making the run pass');
        assert(resolveCompletionDisposition(run.options).completionBlocking.some(problem => problem.id === 'ut_hvigor_test'),
          'the actual failure remains with its normal checker responsibility');
        run.beginAuthor('test-only');
        run.observed('test-only', { owned: [{ path: CU_TEST, pre_sha256: null, post_sha256: latest },
          { path: 'src/ledger/README.md', pre_sha256: null, post_sha256: latest },
          { path: helper, pre_sha256: latest, post_sha256: latest }] });
        run.endAuthor('test-only');
        assert.equal(run.pending(), undefined);
        run.beginAuthor('deleted');
        run.beginUt('self-deleted', 'deleted');
        run.endUt('self-deleted', 'PASS', { [helper]: { exists: false, contentHash: '' } }, 'deleted');
        fs.unlinkSync(path.join(root, helper));
        run.observed('deleted', { owned: [{ path: helper, pre_sha256: latest, post_sha256: null }] });
        run.endAuthor('deleted');
        assert.deepEqual(run.pending()?.files, [helper], 'deletion requires a formal check after the window');
        run.beginUt('gate-delete'); run.endUt('gate-delete', 'PASS');
        run.beginAuthor('degraded');
        run.append({ type: 'phase_write_boundary_degraded', phase: 'work-unit-author', invoke_id: 'degraded' });
        run.endAuthor('degraded');
        assert.deepEqual(readCurrentDispositionInput(run.options).pendingCuUt, { files: [], snapshotUnverified: true, dispatch: true });
        run.beginUt('gate-last'); run.endUt('gate-last', 'PASS');
        assert.equal(run.pending(), undefined);
      }) },
    { name: 'strict HAR template writes match the observed bytes before sealing and leave a valid completion after sealing',
      run: () => withFreshCuHost(async ({ root, frameworkRoot }) => {
        const { shellWrite, startRun: startFeatureRun } = setup(root, frameworkRoot, ['ut'], 'feature');
        const sample = path.resolve(__dirname, '../fixtures/host-recovery-history/20261024-fe4512-s1');
        const sampleHar = path.join(sample, '04-BusinessBase/AccountManager');
        const standardHarTasks = fs.readFileSync(path.join(sampleHar, 'hvigorfile.ts'), 'utf8');
        const original = fs.readFileSync(path.join(sampleHar, 'BuildProfile.ets'), 'utf8').replace("'default'", "'ledgerTarget'");
        const regenerated = original.replace("'debug'", "'test'");
        const module = 'src/ledger';
        const file = module + '/BuildProfile.ets';
        const absolute = path.join(root, file);
        writeHostFile(root, 'build-profile.json5', JSON.stringify({ app: { products: [{ name: 'phone' }] },
          modules: [{ name: 'ledger', srcPath: './' + module, targets: [{ name: 'ledgerTarget', applyToProducts: ['phone'] }] }] }));
        writeHostFile(root, 'hvigorfile.ts', fs.readFileSync(path.join(sample, 'hvigorfile.ts'), 'utf8'));
        writeHostFile(root, module + '/hvigorfile.ts', standardHarTasks);
        writeHostFile(root, module + '/oh-package.json5', '{"name":"ledger","version":"1.0.0"}');
        writeHostFile(root, module + '/src/main/module.json5', '{"module":{"name":"ledger","type":"har"}}');

        const unit = asChangeUnitArtifact(loadCanonicalChangeUnit(root, BLUEPRINT_ID, 'ledger-refresh').changeUnit);
        assert(unit);
        writeHostFile(root, file, original);
        const sealed = startFeatureRun('sealed-har-template');
        sealed.beginUt('ut-i1');
        publishGate(sealed.options, 'i1');
        const ut = { ...sealed.options, phase: 'ut' };
        const published = readCurrentCheckObservation(ut).publishedInputs;
        assert(published?.[CU_SOURCE] && !published[file]);
        sealed.endUt('ut-i1', 'PASS', published);
        sealed.append({ type: 'phase_verdict', phase: 'ut', invoke_id: 'ut-i1', verdict: 'PASS', stale_summary: false });
        finalizePhaseClosure({ ...ut, goalRunId: sealed.options.runId, goalAttemptId: 'i1', persistPhaseState: () => undefined });
        sealed.beginAuthor('work-unit-author-i1');
        const pre = sha256File(absolute);
        const post = shellWrite(file, regenerated);
        sealed.observed('work-unit-author-i1', { owned: [{ path: file, how: 'modified', pre_sha256: pre, post_sha256: post }] });
        sealed.endAuthor('work-unit-author-i1');
        const { runIds: phaseRunIds, attempts: phaseAttempts } = resolvePhaseRunIds(root, feature, ['ut']);
        const { originalAbs, projectionAbs } = seedLegacyFeatureCompletion({
          ...sealed.options, workflowTrack: 'full', runDirAbs: path.dirname(sealed.eventsPath), phaseRunIds, phaseAttempts,
        });
        sealed.append({ type: 'run_end', status: 'CHAIN_SLICE_COMPLETED' });

        const frozenPaths = [originalAbs, projectionAbs, sealed.eventsPath];
        const frozenHashes = frozenPaths.map(sha256File);
        for (const content of [regenerated, original, regenerated + '\nexport const customBusinessCode = true;\n', null]) {
          if (content === null) fs.unlinkSync(absolute);
          else writeHostFile(root, file, content);
          const completion = observeChangeUnitCompletion(root, unit);
          assert.equal(completion.state, 'VALID', completion.reasons.join(' | '));
        }
        writeHostFile(root, file, regenerated);
        const product = fs.readFileSync(path.join(root, CU_SOURCE), 'utf8');
        writeHostFile(root, CU_SOURCE, product + '\nexport const externallyChangedLedgerProductSource = true;\n');
        const staleInput = observeChangeUnitCompletion(root, unit);
        assert.equal(staleInput.state, 'INCOMPLETE', staleInput.reasons.join(' | '));
        assert(staleInput.currentDisposition?.completionBlocking.some(problem =>
          problem.phase === 'ut' && problem.id === 'lineage_fresh' && problem.detail.includes(CU_SOURCE)));
        writeHostFile(root, CU_SOURCE, product);
        assert.deepEqual(frozenPaths.map(sha256File), frozenHashes);

        const { startRun } = setup(root, frameworkRoot);
        const observedWindow = (id: string, content: string | null, how = content === null ? 'removed' : 'modified') => {
          const run = startRun(id);
          writeHostFile(root, file, original);
          const pre = sha256File(absolute);
          run.beginAuthor('author');
          const started = run.beginUt('self-ut', 'author');
          const post = content === null ? null : shellWrite(file, content, started);
          if (content === null) fs.unlinkSync(absolute);
          run.endUt('self-ut', 'PASS', {}, 'author');
          run.observed('author', { observations: [{ path: file, how, pre_sha256: pre, post_sha256: post }] });
          run.endAuthor('author');
          return run.pending;
        };

        assert.equal(observedWindow('standard-har', regenerated)(), undefined);
        const edited = regenerated + '\nexport const customBusinessCode = true;\n';
        const stale = observedWindow('edited-har', edited);
        assert.deepEqual(stale()?.files, [file]);
        writeHostFile(root, file, regenerated);
        assert.deepEqual(stale()?.files, [file], 'a newer pure template cannot stand in for the observed custom bytes');
        assert.deepEqual(observedWindow('wrong-har-target', regenerated.replace("'ledgerTarget'", "'default'"))()?.files, [file]);
        assert.deepEqual(observedWindow('removed-har', null)()?.files, [file]);
        assert.deepEqual(observedWindow('changed-har-type', regenerated, 'type-changed')()?.files, [file]);
        writeHostFile(root, module + '/hvigorfile.ts', standardHarTasks + '\nconsole.log("custom task setup");\n');
        assert.deepEqual(observedWindow('custom-har-task', regenerated)()?.files, [file]);
      }) },
    { name: 'the effective successful end settles author UT freshness only for the evaluated CU run',
      run: () => withFreshCuHost(async ({ root, frameworkRoot }) => {
        const { startRun, shellWrite } = setup(root, frameworkRoot);
        const run = startRun('sealed-author');
        run.beginAuthor('author');
        const digest = shellWrite(helper, 'export const balance = 3;\n');
        const checkedAt = run.beginUt('self-ut', 'author');
        run.endUt('self-ut', 'PASS', {}, 'author');
        run.observed('author', { owned: [{ path: helper, pre_sha256: null, post_sha256: digest }] });
        run.endAuthor('author');
        assert.equal(run.pending(), undefined, 'the managed UT covered the author write before sealing');
        run.append({ type: 'run_end', status: 'CHAIN_SLICE_COMPLETED' });

        const afterCheck = (checkedAt + 1_000) / 1_000;
        fs.utimesSync(path.join(root, helper), afterCheck, afterCheck);
        const pending = { files: [helper], snapshotUnverified: false, dispatch: true };
        assert.equal(run.pending(), undefined, 'an mtime update cannot reopen the sealed author window');
        const successor = startRun('successor-of-sealed-author', run.options.runId);
        assert.deepEqual(successor.pending(), pending, 'the ancestor seal cannot suppress the successor lineage check');

        run.append({ type: 'run_start', chain: run.options.chain });
        assert.deepEqual(run.pending(), pending, 'a later run_start supersedes a successful end');
        run.append({ type: 'run_end', status: 'HALTED' });
        assert.deepEqual(run.pending(), pending, 'an effective HALTED run still checks author writes');
        run.append({ type: 'run_start', chain: run.options.chain });
        run.append({ type: 'run_end', status: 'COMPLETED' });
        assert.equal(run.pending(), undefined, 'legacy COMPLETED also seals the evaluated run');
        run.append({ type: 'resume' });
        assert.deepEqual(run.pending(), pending, 'a later resume supersedes a successful end');
      }, { inProcessOnly: true }) },
  ]);
}
