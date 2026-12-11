import { setupRunlessProject } from '../utils/runless-project-fixture';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { testCliArgs } from '../utils/test-cli-args';
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { execFileSync } from 'child_process';
import { withRuntimeTest } from '../utils/runtime-test-control';
import { prepareInitialDesignRun, readInitialDesignSource } from '../../scripts/utils/initial-design-delivery';
import { readDesignGoalOrigin } from '../../scripts/utils/automatic-request';
import { clearFrameworkConfigCache, featureFilePath } from '../../config';
import { runGoalModeSessionStep } from '../../scripts/goal-mode-entry';
import { resolveExecutionScope, validateExecutionScope, type ExecutionScopeInput } from '../../scripts/utils/execution-scope';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import type { WorkflowSpec } from '../../workflow-loader';
import type { UnitCaseResult } from '../run-unit';

const workflow: WorkflowSpec = {
  schema_version: '1.2', name: 'scoped', auto_chain: ['spec', 'plan', 'coding', 'review', 'ut', 'testing'],
  artifacts: ['spec', 'plan', 'coding', 'review', 'ut', 'testing'].map(id => ({ id, scope: 'feature', requires: [], obligation_provider_id: `obligations.${id}` })),
};

function request(phases: string[], completion_target: 'request' | 'feature' = 'request'): ExecutionScopeInput {
  return { request: { completion_target, requested_results: ['requested-result'], requested_phases: phases }, facts: [], contract_fingerprints: [] };
}

function nativeScopeControl(root: string, feature: string, runId: string) {
  const previousHome = process.env.CLAUDE_CONFIG_DIR, home = path.resolve(__dirname, '../../reports/maison-b-scope/native', path.basename(root));
  const session = 'aaaaaaaa-1111-4444-8888-bbbbbbbbbbbb', file = path.join(home, 'projects/control', session + '.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const rows = [ ['skip', '本次不跑真机。'], ['restore', '本次恢复真机测试。'], ['small', '按小型处理。'], ['continue', '继续。'], ['skip-again', '现在仍不跑真机。'] ]
    .map(([uuid, content]) => ({ type: 'user', uuid, sessionId: session, cwd: root, timestamp: new Date().toISOString(), message: { role: 'user', content } }));
  fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  process.env.CLAUDE_CONFIG_DIR = home;
  return { home, file, source: (id: string) => ({ session_ref: `${file}#${id}`, feature, run_id: runId }),
    restore: () => { if (previousHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previousHome; } };
}

const cases: Array<{ name: string; run(): void | Promise<void> }> = [
  { name: 'explicit UT request neither expands phases nor claims Feature completion', run() {
    const scope = resolveExecutionScope(request(['ut']), workflow);
    assert.deepStrictEqual(scope.phase_chain, ['ut']); assert.equal(scope.completion_target, 'request');
  } },
  { name: 'same normalized input produces identical range and reasons', run() {
    const input = request(['coding', 'review', 'ut'], 'feature');
    assert.deepStrictEqual(resolveExecutionScope(input, workflow), resolveExecutionScope(structuredClone(input), structuredClone(workflow)));
    assert.deepStrictEqual(resolveExecutionScope(input, workflow).phase_chain, ['coding', 'review', 'ut']);
  } },
  { name: 'new custom phase without registered rule fails instead of disappearing', run() {
    const custom: WorkflowSpec = { ...workflow, artifacts: [...workflow.artifacts, { id: 'custom', scope: 'feature', requires: [] }] };
    assert.throws(() => resolveExecutionScope(request(['ut']), custom), /缺少已注册义务/);
  } },
  { name: 'failure observations do not change scope', run() {
    const input = request(['testing']);
    const expected = resolveExecutionScope(input, workflow);
    for (const verdict of ['FAIL', 'offline', 'manual', 'report_failed']) assert.deepStrictEqual(resolveExecutionScope({ ...input, verdict } as ExecutionScopeInput, workflow), expected);
  } },
  { name: 'corrupt new scope cannot become legacy full', run() {
    for (const value of [null, {}, { schema_version: '9' }]) assert.throws(() => validateExecutionScope(value));
  } }
];

cases.push({ name: 'B user-control: public next persists a native testing exclusion on the original request and same-run resume reuses it', async run() {
  const { root, frameworkRoot, feature } = setupRunlessProject({ chain: ['ut', 'testing'], completionTarget: 'request' });
  const runId = 'user-control-public', native = nativeScopeControl(root, feature, runId), repo = path.resolve(__dirname, '../../..');
  try {
    const configFile = path.join(root, 'framework.config.json'), config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    config.project_profile = { name: 'hmos-app' };
    config.active_workflow = 'obligation-driven';
    config.materialized_adapters = ['codex']; fs.writeFileSync(configFile, JSON.stringify(config));
    const localFile = path.join(root, 'framework.local.json'), local = JSON.parse(fs.readFileSync(localFile, 'utf8')); local.agent_adapter = 'codex'; fs.writeFileSync(localFile, JSON.stringify(local)); clearFrameworkConfigCache();
    fs.writeFileSync(path.join(root, '.gitignore'), 'framework/\n.native-control/\ndoc/reports/\n');
    execFileSync('git', ['init', '-q'], { cwd: root }); execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=f@e.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'baseline'], { cwd: root });
    const requirement = '把 value 改成 42，并用单测和真机验证。';
    fs.writeFileSync(path.join(root, 'doc/requirement.md'), requirement);
    const prepared = prepareInitialDesignRun({ projectRoot: root, frameworkRoot, feature, runId, adapter: 'codex',
      requirement, requirementSourceFiles: ['doc/requirement.md'], requestedPhases: ['ut', 'testing'] });
    const original = fs.readFileSync(prepared.manifestPath);
    const invoke = (ref?: string) => spawnSync(process.execPath, [...testCliArgs(path.join(repo, 'harness/scripts/goal-mode-entry.ts')),
      '--next', '--run-mode', 'attended', '--adapter', 'codex', '--feature', feature, '--run-id', runId, '--project-root', root, '--framework-root', frameworkRoot,
      ...(ref ? ['--session-ref', ref] : [])], { cwd: root, encoding: 'utf8', timeout: 45000,
      env: { ...process.env, CLAUDE_CONFIG_DIR: native.home, TS_NODE_PROJECT: path.join(repo, 'harness/tsconfig.json') } });
    const first = invoke(native.source('skip').session_ref);
    const eventsFile = path.join(prepared.runDir, 'events.jsonl');
    const controls = () => readDesignGoalOrigin(root, path.relative(root, prepared.manifestPath)).controls;
    const accepted = controls();
    assert.equal(accepted.length, 1, first.stderr + first.stdout);
    assert.deepEqual(accepted[0].excluded, ['testing']);
    assert.equal(accepted[0].run_id, runId);
    assert.equal(accepted[0].session_ref, native.source('skip').session_ref);
    assert(readInitialDesignSource(root, frameworkRoot, prepared.manifest)?.intake?.control.excluded.includes('testing'),
      'the current original request projection must carry the native exclusion');
    await withRuntimeTest({ root }, () => runGoalModeSessionStep({ projectRoot: root, frameworkRoot, feature, runId, adapter: 'codex', runMode: 'attended' }));
    assert.deepEqual(controls(), accepted);
    assert(fs.readFileSync(prepared.manifestPath).equals(original));
    assert.equal(fs.readdirSync(featureFilePath(root, feature, 'goal-runs')).length, 1, 'control created another run');
    assert(!loadAuthoritativeEvents(eventsFile).some(event => event.type === 'harness_start' && event.phase === 'testing'), 'excluded testing was dispatched');
  } finally { native.restore(); fs.rmSync(root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
} });

export function runAll(): Promise<UnitCaseResult[]> {
  return runUnitCasesAsync(cases);
}
