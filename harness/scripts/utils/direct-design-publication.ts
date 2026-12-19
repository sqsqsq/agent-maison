import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { loadFrameworkConfig } from '../../config';
import { loadGoalCapability } from './goal-adapter-capability';
import { adapterModelBinding, assertModelReplay, launchDesignPublicationModelPin } from './adapter-model';
import { effectiveHeadlessUnattended } from './goal-manifest';
import { prepareDesignRequest, readDesignGoalOrigin } from './automatic-request';
import { invokeAgentHeadless, readInvokeFinalText, resolveHeadlessInvokePlan } from './agent-invoke';
import { invocationCompleted } from './invocation-completion';
import { capturePhaseInvocationSnapshot } from './phase-write-boundary';
import { phaseBindingCapture, managedWriteRequestEnv, readHandoffMaterial, writePhaseExecutionRequestMaterial } from './session-execution-handoff';
import { realProjectPath } from './project-relative-path';
import { DESIGN_PUBLICATION_AUTHOR, deliverDesignPublication, publicationInvocationGuard, type DesignPublicationRequest } from './design-publication';
import type { WorkUnitExecutionContext } from './goal-phase-executor';
import type { DesignRepairInvokeOutcome } from './design-repair-unattended';

const { nativeStore } = require('../../../agents/shared/native-request.cjs') as { nativeStore(file: string): string };

function nativeAdapter(sessionRef: string): string {
  if (sessionRef.startsWith('opencode:')) return 'opencode';
  const store = nativeStore(sessionRef.slice(0, sessionRef.lastIndexOf('#')));
  return store === 'dsh' ? 'deepseek-harness' : store;
}

export async function deliverDirectDesignPublication(input: DesignPublicationRequest, argv: Record<string, unknown>) {
  const { projectRoot, frameworkRoot, blueprintId } = input;
  const requestFile = realProjectPath(projectRoot, input.requestFile, '原设计请求');
  const initial = fs.existsSync(requestFile) ? JSON.parse(fs.readFileSync(requestFile, 'utf8')) : undefined;
  const origin = typeof initial?.origin_request === 'string' ? readDesignGoalOrigin(projectRoot, initial.origin_request).manifest : undefined;
  if (origin) {
    const { goalHarnessCommand } = require('../goal-mode-entry') as typeof import('../goal-mode-entry');
    return { status: 'waiting' as const, reason: '本单已经归属原 Goal。', unlock_condition: '由原 Goal 的执行者处理本单未了交付。',
      next_command: goalHarnessCommand(frameworkRoot, 'goal-mode-entry.ts', ['--project-root', projectRoot, '--framework-root', frameworkRoot,
        '--feature', origin.feature, '--run-id', origin.run_id, '--adapter', origin.adapter ?? loadFrameworkConfig(projectRoot).agent_adapter, '--run-mode', 'attended', '--next']) };
  }
  const runtimeDir = path.join(path.dirname(requestFile), 'publication-author');
  return await deliverDesignPublication(input, input.beforeConstruction ? 'construction' : 'direct', async (instruction, baseGuard, deadline) => {
    const prepared = prepareDesignRequest({ ...input, sessionRef: undefined, readonly: true });
    const adapter = prepared.intake ? nativeAdapter(prepared.intake.session_ref) : loadFrameworkConfig(projectRoot).agent_adapter;
    if (typeof argv.adapter === 'string' && argv.adapter !== adapter) throw new Error('指定的 adapter 与本单真实原生会话或受管执行绑定不同。');
    const loaded = loadGoalCapability(frameworkRoot, adapter);
    if (!loaded.valid || !loaded.capability) throw new Error('当前宿主 adapter 无法运行独立业务写作：' + loaded.issues.join('；'));
    const pin = launchDesignPublicationModelPin(argv, adapter, projectRoot, { blueprintId, requestFile });
    assertModelReplay(pin, projectRoot, process.env, deadline ? Date.parse(deadline) : Infinity);
    const model = adapterModelBinding(pin);
    const authority = { ...effectiveHeadlessUnattended(undefined), ...(adapter === 'deepseek-harness' ? { managed_execution_only: true as const } : {}) };
    const phase = DESIGN_PUBLICATION_AUTHOR;
    const runId = 'publication-' + randomUUID();
    const invokeId = phase + '-' + randomUUID();
    const dir = path.join(runtimeDir, 'phases', phase, invokeId);
    const guard = publicationInvocationGuard(baseGuard, dir);
    const text = guard.storyTools?.scratch_dir ? `${instruction}\n\n本调用核准的临时位置：${guard.storyTools.scratch_dir}。` : instruction;
    fs.mkdirSync(dir, { recursive: true });
    const promptFile = path.join(dir, 'prompt.md');
    fs.writeFileSync(promptFile, text, 'utf8');
    const context: WorkUnitExecutionContext = { runId, feature: blueprintId, workflowId: 'component-design', track: 'full',
      chain: [phase], phase, attemptId: invokeId, owner: { run_id: runId, owner_id: guard.storyPublicationOwner ?? runId, epoch: 1, kind: 'process' },
      projectRoot, frameworkRoot, runDir: runtimeDir, reportDir: path.relative(projectRoot, runtimeDir).replace(/\\/g, '/'),
      adapter, adapterModel: model, user_deadline_at: deadline, authority, instruction: text, executionRole: 'author',
      workInput: { material: { purpose: phase, segments: [instruction], ...(guard.storyTools ? { storyTools: guard.storyTools } : {}) } },
      runtimeFacts: { receiptRequired: false, resume: true, successor: false }, childEnv: {} };
    const boundary = { ...guard.resolution, feature: blueprintId, phaseOrder: [], domains: guard.resolution.domains ?? [],
      diagnostics: [], unresolvedSourcePhases: [] };
    const original = writePhaseExecutionRequestMaterial({ context, invokeId, purpose: phase, issuedAt: new Date().toISOString(),
      gateTimeoutMs: 0, cleanupReserveMs: 0, preSnapshot: guard.pre, writeBoundary: boundary, snapshotOptions: guard.options });
    const binding = phaseBindingCapture(context, original);
    const plan = resolveHeadlessInvokePlan(adapter, loaded.capability, authority, text, { PROMPT: text, PROMPT_FILE: promptFile,
      PROJECT_ROOT: projectRoot, FRAMEWORK_ROOT: frameworkRoot, FEATURE: blueprintId, PHASE: phase,
      SKILL_PATH: path.join(frameworkRoot, 'skills', 'project', 'component-design', 'SKILL.md') }, model);
    const result = await invokeAgentHeadless(plan, projectRoot, { authorization: authority, executionRole: 'author', userDeadlineAt: deadline,
      signal: input.signal, extraEnv: managedWriteRequestEnv(runtimeDir, original), beforeSpawn: binding.beforeSpawn,
      outputLogPath: path.join(dir, 'agent-output.log'), toolEventCapture: loaded.capability.tool_event_provenance,
      usageCapture: loaded.capability.usage_capture, containment: { runId, invokeId } });
    const post = capturePhaseInvocationSnapshot(boundary, guard.options);
    const reference = binding.fields().binding_snapshot;
    const bound = reference ? readHandoffMaterial<{ request_sha256: string; snapshot: ReturnType<typeof capturePhaseInvocationSnapshot> }>(runtimeDir, reference) : undefined;
    const outcome: DesignRepairInvokeOutcome = { started: true, ok: invocationCompleted(result),
      detail: result.stderr.startsWith('provider_authorization_unsupported:') ? result.stderr : '独立业务写作交回',
      output: readInvokeFinalText(result.stdout, path.join(dir, 'agent-output.log'), adapter) ?? '',
      invokeId, preSnapshot: guard.pre, bindingSnapshot: bound?.request_sha256 === original.reference.sha256 ? bound.snapshot : undefined, postSnapshot: post };
    fs.writeFileSync(path.join(dir, 'design-result.json'), JSON.stringify({ outcome }) + '\n', { flag: 'wx' });
    return outcome;
  }, runtimeDir);
}
