import { runUnitCasesAsync } from '../utils/unit-cases';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import assert from 'node:assert/strict';
import { GoalPhaseRuntime, __testing_setInvokeAgent } from '../../scripts/goal-phase-runtime';
import { adoptGoalSessionExecution, runGoalModeSessionStep } from '../../scripts/goal-mode-entry';
import { initialDesignRequestOptions, prepareInitialDesignRun } from '../../scripts/utils/initial-design-delivery';
import { prepareDesignRequest } from '../../scripts/utils/automatic-request';
import { casAcquireRunOwner, ensureRunControl, readRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { readHandoffRequest, writeHandoffRequest, yieldRuntimeHandoff } from '../../scripts/utils/goal-handoff';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import { readExecutionRequestOriginal } from '../../scripts/utils/session-execution-handoff';
import { clearFrameworkConfigCache } from '../../config';

export function runAll() {
  return runUnitCasesAsync([{ name: 'a work-unit handback yields the old owner and public next accepts the target before native continuation', async run() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'construction-transport-')));
    const frameworkRoot = path.resolve(__dirname, '../../..');
    const originals = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
    const readExpectations = originals.readIndependentRequestExpectations;
    const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
    const oldInvoke = native.invokeAgentHeadless;
    try {
      const feature = 'transport-proof', runId = 'transport-1', sid = 'transport-native-author';
      const source = 'src/Result.ets';
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      fs.writeFileSync(path.join(root, source), 'export const answer = 41;\n');
      fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'Handoff fixture',
        project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven',
        architecture: { outer_layers: [{ id: 'src', can_depend_on: [], intra_layer_deps: 'forbid' }],
          module_inner_layers: ['shared'], inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets' } }));
      fs.writeFileSync(path.join(root, 'framework.local.json'), JSON.stringify({ schema_version: '1.0', agent_adapter: 'codex' }));
      const { manifest, runDir } = prepareInitialDesignRun({ projectRoot: root, frameworkRoot, feature, runId,
        requirement: 'Update the already declared answer in the same original request.', adapter: 'codex',
        adapterModelPin: { adapter: 'codex', value: 'gpt-5.4', source: 'user' } });
      const ledger = path.join(runDir, 'events.jsonl');
      const emit = (event: Record<string, unknown>) => fs.appendFileSync(ledger, JSON.stringify({
        ts: new Date().toISOString(), run_id: runId, ...event,
      }) + '\n');
      const rows = () => loadAuthoritativeEvents(ledger);
      const control = ensureRunControl(runDir, runId);
      const first = casAcquireRunOwner(runDir, runId, control.current_epoch, { kind: 'process', owner_id: 'source-owner', pid: process.pid });
      assert(first.ok);
      emit({ type: 'run_start' });
      const options = { projectRoot: root, frameworkRoot, feature, runId, adapter: 'codex', runMode: 'attended' };
      const observation = await runGoalModeSessionStep(options);
      assert.equal(observation.status, 'execution_running');
      assert.equal(readHandoffRequest(runDir), null, 'an ordinary next from a different transport grants no handoff');
      assert.equal(readRunControl(runDir, runId)?.owner?.owner_id, first.token.owner_id);
      writeHandoffRequest(runDir, { run_id: runId, from_epoch: first.token.epoch, target_owner_kind: 'session' });
      assert.equal(yieldRuntimeHandoff(runDir, first.token, frameworkRoot, 'codeagent', emit), false);
      assert.equal(readHandoffRequest(runDir)?.status, 'rejected');
      assert.equal(readRunControl(runDir, runId)?.owner?.state, 'active');
      Object.assign(originals, { readIndependentRequestExpectations: () => ({
        items: [{ source_ref: 'requirement', initial_state: 'answer 41', action: 'read answer', expected_result: '42', close_condition: 'answer is 42' }],
        sources: [], interpretations: [], invokeId: 'original', providerSessionId: 'witness',
      }) });
      let sourceCalls = 0, targetCalls = 0;
      let switchedBack = false;
      const execute: typeof oldInvoke = async (plan, _cwd, options) => {
        assert(options);
        const id = options.extraEnv?.MAISON_GOAL_ATTEMPT;
        const phase = options.extraEnv?.MAISON_GOAL_ATTEMPT_PHASE;
        assert(id && phase);
        options.beforeSpawn?.();
        if (phase === 'work-unit-author') {
          sourceCalls++;
          fs.writeFileSync(path.join(root, source), 'export const answer = 42;\n');
          writeHandoffRequest(runDir, { run_id: runId, from_epoch: first.token.epoch, target_owner_kind: 'session' });
        } else {
          targetCalls++;
          assert.equal(options.providerSessionId, sid, 'target continues the same native author (' + phase + ')');
          const current = readRunControl(runDir, runId)?.owner;
          assert.equal(current?.kind, switchedBack ? 'process' : 'session');
          assert.equal(current.epoch, first.token.epoch + (switchedBack ? 2 : 1));
          assert(rows().some(event => event.type === 'handoff_accepted'), 'target starts only after acknowledging its epoch');
        }
        const stream = [{ type: 'thread.started', thread_id: sid }, ...switchedBack ? [] : [{ type: 'turn.completed' }]]
          .map(item => JSON.stringify(item)).join('\n') + '\n';
        fs.writeFileSync(path.join(runDir, 'phases', phase, id, 'agent-events.jsonl'), stream);
        return { exitCode: switchedBack ? 1 : 0, stdout: stream, stderr: '', command: plan.label,
          completion_observed: !switchedBack, interrupted: switchedBack, provider_session_id: sid };
      };
      __testing_setInvokeAgent(execute);
      Object.assign(native, { invokeAgentHeadless: execute });
      const outcome = await new GoalPhaseRuntime().constructWorkUnit(manifest, root, frameworkRoot, first.token, emit);
      assert.equal(outcome.status, 'transferred');
      assert.equal(sourceCalls, 1);
      assert.equal(targetCalls, 0);
      assert.equal(readHandoffRequest(runDir)?.status, 'consumed');
      assert.equal(readRunControl(runDir, runId)?.owner?.state, 'quiescing');
      assert(rows().some(event => event.type === 'agent_invoke_end'));
      assert(!rows().some(event => event.type === 'run_end'));
      releaseRunOwner(runDir, first.token, { allowQuiescing: true });
      const detached = () => new GoalPhaseRuntime({ args: ['--feature', feature, '--resume', runId,
        '--project-root', root, '--framework-root', frameworkRoot, '--foreground-ok', '--force-resume'] });
      assert.equal(await detached().run(), 3, 'the old transport cannot take the consumed session epoch');
      assert.equal(readRunControl(runDir, runId)?.current_epoch, first.token.epoch);
      const next = await runGoalModeSessionStep(options);
      assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
      const requestPath = (next.request as { path: string }).path;
      const issued = readExecutionRequestOriginal(runDir, undefined, rows());
      assert.equal(issued?.request.context.provider_session_id, sid);
      assert.equal(readHandoffRequest(runDir)?.accepted_epoch, first.token.epoch + 1);
      const executed = await runGoalModeSessionStep({ ...options, action: 'execute', requestPath });
      assert.equal(executed.status, 'passed', JSON.stringify(executed));
      assert.equal(targetCalls, 1);
      assert.equal(await adoptGoalSessionExecution({ projectRoot: root, frameworkRoot }, manifest), 'continue');
      assert.equal(readHandoffRequest(runDir)?.status, 'consumed');
      assert.equal(readHandoffRequest(runDir)?.target_owner_kind, 'process');
      assert.equal(readRunControl(runDir, runId)?.owner?.state, 'released');
      switchedBack = true;
      await detached().run();
      assert.equal(readHandoffRequest(runDir)?.accepted_epoch, first.token.epoch + 2);
      assert.equal(targetCalls, 2);
      assert.equal(fs.readFileSync(path.join(root, source), 'utf8'), 'export const answer = 42;\n');
    } finally {
      Object.assign(originals, { readIndependentRequestExpectations: readExpectations });
      Object.assign(native, { invokeAgentHeadless: oldInvoke });
      __testing_setInvokeAgent(null);
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  } }, {
    name: 'the public root releases a transferred construction owner while its source process is still alive',
    async run() {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'root-transport-')));
      const frameworkRoot = path.resolve(__dirname, '../../..');
      const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
      const oldInvoke = native.invokeAgentHeadless;
      const oldHome = process.env.CLAUDE_CONFIG_DIR;
      try {
        const feature = 'root-transfer', runId = 'root-transfer-1', sid = 'original-construction';
        const source = 'entry/src/main/ets/Answer.ets';
        const put = (file: string, contents: string) => {
          const absolute = path.join(root, file);
          fs.mkdirSync(path.dirname(absolute), { recursive: true });
          fs.writeFileSync(absolute, contents);
          return absolute;
        };
        put(source, 'export const answer = 41;\n');
        put('framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: 'Root handoff fixture',
          project_profile: { name: 'hmos-app' }, toolchain: { preferredProduct: 'default' },
          architecture: { outer_layers: [{ id: 'entry', can_depend_on: [], intra_layer_deps: 'forbid' }],
            module_inner_layers: ['shared'], inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets' } }));
        put('build-profile.json5', JSON.stringify({ app: { products: [{ name: 'default' }] }, modules: [{ name: 'entry', srcPath: './entry' }] }));
        const driver = put('ide/tools/hvigor/bin/hvigorw.js', [
          'const fs = require("fs");',
          `if (fs.readFileSync(${JSON.stringify(source)}, "utf8").includes("brokenAnswer")) {`,
          `  console.log(${JSON.stringify(source + "(1,24): error TS2304: Cannot find name 'brokenAnswer'.")}); process.exit(1);`,
          '}',
          'console.log("BUILD SUCCESSFUL in 1 s");',
        ].join('\n'));
        const ide = path.join(root, 'ide');
        fs.mkdirSync(path.join(ide, 'sdk'), { recursive: true });
        const node = path.join(ide, 'tools/node', path.basename(process.execPath));
        fs.mkdirSync(path.dirname(node), { recursive: true });
        try { fs.linkSync(process.execPath, node); } catch { fs.copyFileSync(process.execPath, node); }
        put('framework.local.json', JSON.stringify({ schema_version: '1.0', agent_adapter: 'codex',
          toolchain: { devEcoStudio: { installPath: ide, hvigorBin: driver } } }));
        process.env.CLAUDE_CONFIG_DIR = path.join(root, 'native');
        const requirement = `按特别简单处理：修复 ${source} 的数值。`;
        const session = put('native/projects/fixture/root-transfer.jsonl', JSON.stringify({
          type: 'user', uuid: 'original', cwd: root, sessionId: 'root-transfer', timestamp: new Date().toISOString(),
          message: { role: 'user', content: requirement },
        }) + '\n');
        const sessionRef = session + '#original';
        const { manifest, runDir } = prepareInitialDesignRun({ projectRoot: root, frameworkRoot, feature, runId,
          requirement, sessionRef, adapter: 'codex', adapterModelPin: { adapter: 'codex', value: 'gpt-5.4', source: 'user' } });
        prepareDesignRequest({ ...initialDesignRequestOptions(root, frameworkRoot, manifest), sessionRef, targets: [source] });
        const ledger = path.join(runDir, 'events.jsonl');
        const rows = () => loadAuthoritativeEvents(ledger);
        let calls = 0;
        const invoke: typeof oldInvoke = async (plan, _cwd, controls) => {
          assert(controls);
          const id = controls.extraEnv?.MAISON_GOAL_ATTEMPT;
          assert(id && controls.extraEnv?.MAISON_GOAL_ATTEMPT_PHASE === 'work-unit-author');
          controls.beforeSpawn?.();
          const owner = readRunControl(runDir, runId)?.owner;
          assert(owner?.state === 'active');
          if (++calls === 1) {
            assert.equal(owner.kind, 'process');
            assert.equal(owner.pid, process.pid);
            fs.writeFileSync(path.join(root, source), 'export const answer = brokenAnswer;\n');
            writeHandoffRequest(runDir, { run_id: runId, from_epoch: owner.epoch, target_owner_kind: 'session' });
          } else {
            assert.equal(owner.kind, 'session');
            assert.equal(controls.providerSessionId, sid);
            assert.match(plan.stdin ?? '', /Cannot find name 'brokenAnswer'/);
            fs.writeFileSync(path.join(root, source), 'export const answer = 42;\n');
          }
          const stream = [JSON.stringify({ type: 'thread.started', thread_id: sid }),
            JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '{}' } }),
            '{"type":"turn.completed"}'].join('\n') + '\n';
          fs.writeFileSync(path.join(runDir, 'phases', 'work-unit-author', id, 'agent-events.jsonl'), stream);
          return { exitCode: 0, stdout: stream, stderr: '', command: plan.label, provider_session_id: sid, completion_observed: true };
        };
        __testing_setInvokeAgent(invoke);
        Object.assign(native, { invokeAgentHeadless: invoke });
        const sourceRun = new GoalPhaseRuntime({ args: ['--feature', feature, '--resume', runId, '--project-root', root,
          '--framework-root', frameworkRoot, '--session-ref', sessionRef, '--foreground-ok'] });
        assert.equal(await sourceRun.run(), 3, JSON.stringify(rows().slice(-5)));
        assert.equal(calls, 1);
        const before = readRunControl(runDir, runId)?.owner;
        assert.equal(before?.state, 'released');
        assert.equal(before.pid, process.pid);
        assert.equal(readHandoffRequest(runDir)?.status, 'consumed');
        assert(!rows().some(event => event.type === 'run_end'));
        const options = { projectRoot: root, frameworkRoot, feature, runId, adapter: 'codex', runMode: 'attended' };
        const next = await runGoalModeSessionStep(options);
        assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
        assert.equal(next.phase, 'work-unit-author');
        assert.equal(readHandoffRequest(runDir)?.accepted_epoch, before.epoch + 1);
        assert.equal(readRunControl(runDir, runId)?.owner?.state, 'active', 'the new owner must retain its genuinely issued window');
        const result = await runGoalModeSessionStep({ ...options, action: 'execute', requestPath: (next.request as { path: string }).path });
        assert.equal(result.status, 'passed', JSON.stringify(result));
        assert.equal(calls, 2);
        assert.equal(fs.readFileSync(path.join(root, source), 'utf8'), 'export const answer = 42;\n');
      } finally {
        if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldHome;
        Object.assign(native, { invokeAgentHeadless: oldInvoke });
        __testing_setInvokeAgent(null);
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  }]);
}
