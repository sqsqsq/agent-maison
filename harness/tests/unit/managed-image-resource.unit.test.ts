import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as os from 'node:os';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { clearFrameworkConfigCache } from '../../config';
import { GoalPhaseRuntime, __testing_resetGoalRunnerSeams, __testing_setInvokeAgent } from '../../scripts/goal-phase-runtime';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import { prepareDesignRequest } from '../../scripts/utils/automatic-request';
import { initialDesignRequestOptions, prepareInitialDesignDraft, prepareInitialDesignRun,
  type InitialDesignObservation } from '../../scripts/utils/initial-design-delivery';
import * as observations from '../../scripts/utils/independent-request-observations';
import { completedInvocationWritePaths } from '../../scripts/utils/phase-write-boundary';
import { CONSTRUCTION_PRODUCT_DOMAIN_SOURCE, workUnitMayWritePath, workUnitWriteDisposition } from '../../scripts/utils/repair-responsibility';
import { readExecutionRequestOriginal } from '../../scripts/utils/session-execution-handoff';
import { captureWorkUnitCandidate } from '../../scripts/utils/work-unit-completion';
import { readRequestExecutionInputs } from '../../scripts/utils/request-execution-inputs';
import { setupMinimalHost, writeFile } from '../utils/existing-goal-delivery-fixture';
import { withRuntimeTest } from '../utils/runtime-test-control';
import { runUnitCasesAsync } from '../utils/unit-cases';

const framework = path.resolve(__dirname, '../../..');
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGOQTT/6brsmAAotAxgxmiBPAAAAAElFTkSuQmCC', 'base64');
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const { stageManagedImageSdk } = require('../utils/managed-image-resource-sdk.cjs') as {
  stageManagedImageSdk(directory: string): string;
};
type ToolProof = { writes: Array<{ kind: string; version?: string; sha256: string }>; result?: { sha256: string; path: string }; priorSha256?: string };
function runSdk(entry: string, root: string, grant: string, mode: string, reference: string, output: string): ToolProof {
  const system = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(?:SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR)$/iu.test(name)));
  const result = spawnSync(process.execPath, [entry, framework, mode, reference, output], {
    cwd: root, env: { ...system, MAISON_MANAGED_WRITE_REQUEST: grant, NODE_DISABLE_COMPILE_CACHE: '1' },
    encoding: 'utf8', timeout: 20000, windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return JSON.parse(result.stdout) as ToolProof;
}

export function runAll() {
  return runUnitCasesAsync([
    ...[false, true].map(fallback => ({
      name: fallback ? '原图来源回读异常时仍按原写域签发受管施工'
        : '受管施工签发用户原图并实际裁切，产物更新候选和编译输入',
      async run() {
        const feature = 'managed-resource-fixture';
        const root = setupMinimalHost(feature);
        const sdk = fs.mkdtempSync(path.join(os.tmpdir(), 'image-resource-native-fixture-'));
        const originalRead = observations.readIndependentRequestExpectations;
        const originalSources = observations.independentRequestSources;
        const trust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
        try {
          const profile = 'profiles/hmos-app/profile.yaml';
          fs.mkdirSync(path.join(root, 'framework', path.dirname(profile)), { recursive: true });
          fs.copyFileSync(path.join(framework, profile), path.join(root, 'framework', profile));
          const config = JSON.parse(fs.readFileSync(path.join(root, 'framework.config.json'), 'utf8'));
          writeFile(root, 'framework.config.json', JSON.stringify({ ...config, active_workflow: 'obligation-driven',
            project_profile: { name: 'hmos-app' }, architecture: { outer_layers: [{ id: 'src', can_depend_on: [] }],
              module_inner_layers: ['shared'] } }));
          const requirement = '从 doc/material/reference.png 制作工程内的图片资源。';
          const reference = 'doc/material/reference.png';
          writeFile(root, 'doc/requirement.md', requirement);
          fs.mkdirSync(path.join(root, 'doc/material'), { recursive: true });
          fs.writeFileSync(path.join(root, reference), image);
          writeFile(root, 'src/demo/index.ets', 'export const value = 1;\n');
          writeFile(root, 'build-profile.json5', JSON.stringify({ app: { products: [{ name: 'default' }] },
            modules: [{ name: 'demo', srcPath: './src/demo' }] }));
          writeFile(root, 'src/demo/oh-package.json5', '{"name":"demo","version":"1.0.0"}');
          clearFrameworkConfigCache();
          process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(root, 'trust-cp');

          const { manifest, runDir } = prepareInitialDesignRun({
            projectRoot: root, frameworkRoot: framework, feature, adapter: 'deepseek-harness', requirement,
            requirementSourceFiles: ['doc/requirement.md', reference], requestedPhases: [],
            unattended: { write_mode: 'full-access', approval_mode: 'never', managed_execution_only: true },
          });
          const sources = observations.independentRequestSources(root, manifest);
          assert(sources.some(source => source.source_ref === reference && source.sha256?.replace(/^sha256:/u, '') === hash(image)));
          let direct: InitialDesignObservation | undefined;
          let sourceAttempts = 0;
          if (fallback) {
            const { blueprintPath } = prepareInitialDesignDraft({
              projectRoot: root, blueprintId: manifest.feature,
              sourceRefs: [manifest.report_dir + '/manifest.json#requirement'], observedAt: manifest.created_at,
            });
            const prepared = prepareDesignRequest({ ...initialDesignRequestOptions(root, framework, manifest), targets: ['src/demo/index.ets'] });
            direct = { kind: 'author', blueprintPath, candidatesPath: path.join(path.dirname(blueprintPath), 'change-unit-candidates.json'),
              issues: [], request: { frame: 'trivial', prepared } };
            Object.assign(observations, {
              readIndependentRequestExpectations: () => undefined,
              independentRequestSources: () => { sourceAttempts++; throw new Error('fixture source can no longer be read'); },
            });
          } else {
            Object.assign(observations, { readIndependentRequestExpectations: () => ({
              sources, items: [{ source_ref: 'doc/requirement.md', initial_state: '工程就绪', action: '打开结果',
                expected_result: '资源可见', close_condition: '实际显示' }], interpretations: [], invokeId: 'source-proof', providerSessionId: 'source-only',
            }) });
          }

          const control = ensureRunControl(runDir, manifest.run_id);
          const owned = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch,
            { kind: 'process', owner_id: 'resource-fixture', pid: process.pid });
          assert(owned.ok);
          const ledger = path.join(runDir, 'events.jsonl');
          const emit = (event: Record<string, unknown>) => fs.appendFileSync(ledger, JSON.stringify({
            ...event, ts: new Date().toISOString(), run_id: manifest.run_id, owner_id: owned.token.owner_id, owner_epoch: owned.token.epoch,
          }) + '\n');
          let grant: string | undefined;
          __testing_setInvokeAgent(async (plan, _cwd, opts) => {
            grant = opts?.extraEnv?.MAISON_MANAGED_WRITE_REQUEST;
            assert(grant);
            assert.equal(opts?.extraEnv?.MAISON_GOAL_ATTEMPT_PHASE, 'work-unit-author');
            return { exitCode: 1, stdout: '', stderr: 'controlled author stops before executing', command: plan.label };
          });
          try {
            emit({ type: 'run_start' });
            await withRuntimeTest({ root }, () => new GoalPhaseRuntime().constructWorkUnit(manifest, root, framework, owned.token, emit, direct));
            const events = loadAuthoritativeEvents(ledger);
            const start = events.find(event => event.type === 'agent_invoke_start' && event.phase === 'work-unit-author');
            assert(start?.invoke_id);
            const signed = readExecutionRequestOriginal(runDir, start.invoke_id, events)?.request;
            assert(signed?.write_boundary);
            if (fallback) {
              assert(sourceAttempts > 0);
              assert(grant);
              assert.equal(signed.context.workInput?.material.imageInputs, undefined);
              assert(workUnitMayWritePath(signed.write_boundary, 'src/demo/index.ets', signed.snapshot_options));
              return;
            }
            assert.deepEqual(signed.context.workInput?.material.imageInputs, [{ path: reference, sha256: hash(image) }]);
            assert.equal(signed.write_boundary.executionRole, 'author');
            const resultPath = 'src/demo/resources/result.png';
            assert(signed.write_boundary.domains.some(domain => domain.source === CONSTRUCTION_PRODUCT_DOMAIN_SOURCE));
            assert.equal(workUnitWriteDisposition(signed.write_boundary, resultPath, signed.snapshot_options, true), 'allowed');
            assert(!workUnitMayWritePath(signed.write_boundary, reference, signed.snapshot_options));

            // This neighbor appeared after the original material was signed.
            fs.writeFileSync(path.join(root, 'doc/material/unsigned.png'), image);
            const targets = ['src/demo/index.ets'];
            const before = captureWorkUnitCandidate(root, feature, manifest.run_id);
            const compileBefore = readRequestExecutionInputs(root, framework, 'compile', targets);
            assert(compileBefore);
            assert(grant);
            const destination = path.join(root, resultPath);
            fs.mkdirSync(path.dirname(destination), { recursive: true });
            const entry = stageManagedImageSdk(sdk);
            const created = runSdk(entry, root, grant, 'create', reference, resultPath);
            const output = fs.readFileSync(destination);
            assert.deepEqual(output.subarray(0, 8), image.subarray(0, 8));
            assert.notEqual(hash(output), hash(image));
            assert.equal(created.writes[0]?.kind, 'createIfAbsent');
            assert.equal(created.result?.sha256, hash(output));
            assert.notEqual(captureWorkUnitCandidate(root, feature, manifest.run_id), before);
            const compileAfter = readRequestExecutionInputs(root, framework, 'compile', targets);
            assert(compileAfter);
            assert.notEqual(compileAfter.sha256, compileBefore.sha256);

            const replaced = runSdk(entry, root, grant, 'replace', reference, resultPath);
            assert.equal(replaced.priorSha256, hash(output));
            assert.equal(replaced.writes[0]?.kind, 'replaceIfVersion');
            assert.notEqual(replaced.result?.sha256, hash(output));
            const current = fs.readFileSync(destination);
            assert.equal(hash(current), replaced.result?.sha256);

            fs.writeFileSync(path.join(root, reference), Buffer.concat([image, Buffer.from([0])]));
            const changedSource = runSdk(entry, root, grant, 'stale-source', reference, resultPath);
            assert.deepEqual(changedSource.writes, []);
            assert.deepEqual(fs.readFileSync(destination), current);
            assert(!fs.existsSync(destination.replace(/\.png$/u, '-denied.png')));
          } finally { releaseRunOwner(runDir, owned.token); }
        } finally {
          Object.assign(observations, { readIndependentRequestExpectations: originalRead, independentRequestSources: originalSources });
          __testing_resetGoalRunnerSeams();
          if (trust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
          else process.env.MAISON_GOAL_CHECKPOINT_DIR = trust;
          clearFrameworkConfigCache();
          for (const fixture of [root, sdk]) {
            const target = fs.realpathSync.native(fixture);
            assert.equal(path.dirname(target), fs.realpathSync.native(path.dirname(fixture)));
            fs.rmSync(target, { recursive: true, force: true });
          }
        }
      },
    })),
    {
      name: '只有正式 DSH 的已完成裁切写入计入原生写入归因',
      run() {
        const root = path.resolve(__dirname);
        const nativeStream = [
          { type: 'tool_call', callId: 'result', tool: 'crop_image', input: { source_path: 'refs/source.png', file_path: 'assets/result.png' } },
          { type: 'tool_result', callId: 'result', status: 'completed' },
          { type: 'tool_call', callId: 'denied', tool: 'crop_image', input: { source_path: 'refs/source.png', file_path: 'assets/denied.png' } },
          { type: 'tool_result', callId: 'denied', status: 'error', error: 'denied' },
        ].map(item => JSON.stringify(item)).join('\n');
        assert.deepEqual([...completedInvocationWritePaths(root, 'deepseek-harness', nativeStream)], ['assets/result.png']);
        assert.equal(completedInvocationWritePaths(root, 'claude', nativeStream).size, 0);
      },
    },
  ]);
}
