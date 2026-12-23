import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
// init-orchestrate.unit.test.ts

import assert from 'assert';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { clearFrameworkConfigCache } from '../../config';
import {
  assertDecisionStructure,
  buildInitStagingTemplate,
  buildRunLogAuditMeta,
  buildRunSummary,
  deriveBaseContextForPlanning,
  deriveContextForExecution,
  deriveConfigWritePayload,
  executeInitPlan,
  normalizeDecisionMaterializedAdapters,
  normalizeStagingContext,
  preflightExecute,
  readJsonFile,
  reconcileInitRunDecisionForPlan,
  resolveTaskAction,
  stripContextReservedFields,
  syncDecisionAdaptersIntoContext,
  type InitRunDecision,
  validateDecisionJson,
} from '../../scripts/init-orchestrate';
import type { InitTask } from '../../scripts/utils/init-task-planner';
import { prepareConfigWriteForTask } from '../../scripts/utils/config-builder';
import {
  prepareInitExecutionPlan,
  prepareInitExecutionPlanWithStaleIds,
  probeInitTaskPlan,
  type InitTaskPlan,
} from '../../scripts/utils/init-task-planner';
import { executeInitTask, preflightValidateHooksConfigTargets, type InitExecutionContext } from '../../scripts/utils/init-task-executor';

const HARNESS_ROOT = path.join(__dirname, '../..');

function mkTmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'init-orch-'));
}

/** spawn 真实 CLI（读 decision/context 文件），与函数级单测互补 */
function runInitOrchestrateCli(
  args: string[],
): { status: number | null; stdout: string; stderr: string } {
  const scriptRel = 'scripts/init-orchestrate.ts';
  const localTsNode = path.join(HARNESS_ROOT, 'node_modules', 'ts-node', 'dist', 'bin.js');
  const cwd = HARNESS_ROOT;
  const r = fs.existsSync(localTsNode)
    ? spawnSync(process.execPath, [localTsNode, scriptRel, ...args], {
        cwd,
        encoding: 'utf-8',
        shell: false,
        timeout: 120_000,
      })
    : spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['ts-node', scriptRel, ...args], {
        cwd,
        encoding: 'utf-8',
        shell: process.platform === 'win32',
        timeout: 120_000,
      });
  return {
    status: r.status,
    stdout: (r.stdout ?? '').toString(),
    stderr: (r.stderr ?? '').toString(),
  };
}

export interface UnitCaseResult {
  name: string;
  ok: boolean;
  error?: string;
}

function illegalConfigWritePayload(): Record<string, unknown> {
  return {
    schema_version: '1.1',
    project_name: 'invalid-arch',
    materialized_adapters: ['generic'],
    architecture: {
      outer_layers: [{ id: 'L1', can_depend_on: ['MISSING'], intra_layer_deps: 'forbid' }],
      module_inner_layers: ['shared'],
      inner_dependency_direction: 'upward',
      cross_module_exports_file: 'index.ets',
    },
    paths: { features_dir: 'doc/features', agent_bundle_root: '.agents' },
  };
}

function validConfigWritePayload(): Record<string, unknown> {
  return {
    schema_version: '1.1',
    project_name: 'valid-init',
    materialized_adapters: ['generic'],
    architecture: {
      outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
      module_inner_layers: ['shared'],
      inner_dependency_direction: 'upward',
      cross_module_exports_file: 'index.ets',
    },
    paths: { features_dir: 'doc/features', agent_bundle_root: '.agents' },
  };
}

function projectDecision(
  plan: InitTaskPlan,
  tasks: InitRunDecision['tasks'],
  materialized_adapters: string[] = ['generic'],
  decision_mode: InitRunDecision['decision_mode'] = 'smart',
): InitRunDecision {
  return {
    schema_version: '1.0',
    scope: 'project',
    decision_mode,
    plan_generated_at: plan.generated_at,
    tasks,
    materialized_adapters,
  };
}

function minimalPlan(): InitTaskPlan {
  return {
    schema_version: '1.0',
    scope: 'project',
    mode: 'create',
    generated_at: new Date().toISOString(),
    tasks: [
      {
        id: 'ensure-config',
        title: 'config',
        category: 'config',
        scope: 'project',
        deps: [],
        status: 'needed',
        default_action: 'run',
        skippable: false,
        allowed_actions: ['run'],
      },
      {
        id: 'cleanup-deprecated',
        title: 'deprecated adapter artifacts backup_delete',
        category: 'mechanism',
        scope: 'project',
        deps: [],
        status: 'needed',
        default_action: 'run',
        skippable: false,
        allowed_actions: ['run'],
      },
      {
        id: 'harness-install',
        title: 'npm',
        category: 'mechanism',
        scope: 'project',
        deps: ['ensure-config'],
        status: 'needed',
        default_action: 'run',
        skippable: true,
        allowed_actions: ['run', 'skip'],
      },
    ],
  };
}

function planWithDocTask(): InitTaskPlan {
  const base = minimalPlan();
  return {
    ...base,
    tasks: [
      ...base.tasks,
      {
        id: 'write-architecture',
        title: 'doc/architecture.md',
        category: 'docs',
        scope: 'project',
        deps: ['ensure-config'],
        status: 'needed',
        default_action: 'run',
        skippable: true,
        allowed_actions: ['run', 'skip'],
        target_path: 'doc/architecture.md',
      },
    ],
  };
}

function docOnlyPlan(): InitTaskPlan {
  return {
    schema_version: '1.0',
    scope: 'project',
    mode: 'create',
    generated_at: new Date().toISOString(),
    tasks: [
      {
        id: 'write-architecture',
        title: 'doc/architecture.md',
        category: 'docs',
        scope: 'project',
        deps: [],
        status: 'needed',
        default_action: 'run',
        skippable: true,
        allowed_actions: ['run', 'skip'],
        target_path: 'doc/architecture.md',
      },
    ],
  };
}

const cases: Array<{ name: string; run: () => void }> = [
  {
    name: 'readJsonFile parses UTF-8 BOM decision.json',
    run: () => {
      const root = mkTmp();
      const file = path.join(root, 'decision.json');
      const payload = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: new Date().toISOString(),
        tasks: [],
      };
      fs.writeFileSync(file, `\uFEFF${JSON.stringify(payload)}`, 'utf-8');
      const parsed = readJsonFile<typeof payload>(file, '决策');
      assert.strictEqual(parsed.schema_version, '1.0');
      assert.strictEqual(parsed.scope, 'project');
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'readJsonFile invalid decision JSON uses 决策 label',
    run: () => {
      const root = mkTmp();
      const file = path.join(root, 'decision.json');
      fs.writeFileSync(file, '{not-json', 'utf-8');
      assert.throws(
        () => readJsonFile(file, '决策'),
        (e: Error) => e.message.includes('决策 JSON 非法') && e.message.includes('无法解析 JSON'),
      );
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'readJsonFile invalid context JSON uses 上下文 label',
    run: () => {
      const root = mkTmp();
      const file = path.join(root, 'context.json');
      fs.writeFileSync(file, '{not-json', 'utf-8');
      assert.throws(
        () => readJsonFile(file, '上下文'),
        (e: Error) => e.message.includes('上下文 JSON 非法') && e.message.includes('无法解析 JSON'),
      );
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'readJsonFile parses UTF-8 BOM context.json',
    run: () => {
      const root = mkTmp();
      const file = path.join(root, 'context.json');
      fs.writeFileSync(file, `\uFEFF${JSON.stringify({ configWritePayload: { project_name: 'x' } })}`, 'utf-8');
      const parsed = readJsonFile<{ configWritePayload: { project_name: string } }>(file, '上下文');
      assert.strictEqual(parsed.configWritePayload.project_name, 'x');
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'assertDecisionStructure rejects missing tasks',
    run: () => {
      assert.throws(
        () =>
          assertDecisionStructure({
            schema_version: '1.0',
            scope: 'project',
            decision_mode: 'smart',
            plan_generated_at: new Date().toISOString(),
          }),
        /tasks 缺失或非数组/,
      );
    },
  },
  {
    name: 'assertDecisionStructure rejects legacy staging shape with guidance',
    run: () => {
      assert.throws(
        () =>
          assertDecisionStructure({
            mode: 'smart_run',
            task_decisions: {},
            materialized_adapters: ['claude'],
          }),
        (e: Error) =>
          e.message.includes('旧 staging 结构') &&
          e.message.includes('schema_version/scope/decision_mode/plan_generated_at/tasks[]') &&
          e.message.includes('--emit-staging-template'),
      );
    },
  },
  {
    name: 'assertDecisionStructure rejects bad schema_version',
    run: () => {
      assert.throws(
        () =>
          assertDecisionStructure({
            schema_version: '2.0',
            scope: 'project',
            decision_mode: 'smart',
            plan_generated_at: new Date().toISOString(),
            tasks: [],
          }),
        /schema_version 须为 "1.0"/,
      );
    },
  },
  {
    name: 'assertDecisionStructure rejects bad scope',
    run: () => {
      assert.throws(
        () =>
          assertDecisionStructure({
            schema_version: '1.0',
            scope: 'evil',
            decision_mode: 'smart',
            plan_generated_at: new Date().toISOString(),
            tasks: [],
          }),
        /scope 须为 project\|personal/,
      );
    },
  },
  {
    name: 'assertDecisionStructure rejects bad decision_mode',
    run: () => {
      assert.throws(
        () =>
          assertDecisionStructure({
            schema_version: '1.0',
            scope: 'project',
            decision_mode: 'manul',
            plan_generated_at: new Date().toISOString(),
            tasks: [],
          }),
        /decision_mode 须为 smart\|manual/,
      );
    },
  },
  {
    name: 'assertDecisionStructure rejects task missing task_id',
    run: () => {
      assert.throws(
        () =>
          assertDecisionStructure({
            schema_version: '1.0',
            scope: 'project',
            decision_mode: 'smart',
            plan_generated_at: new Date().toISOString(),
            tasks: [{ action: 'run' }],
          }),
        /task_id 缺失或非字符串/,
      );
    },
  },
  {
    name: 'preflightExecute unknown task_id blocked with all plan tasks skipped',
    run: () => {
      const plan = minimalPlan();
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: plan.generated_at,
        materialized_adapters: ['generic'],
        tasks: [{ task_id: 'no-such-task', action: 'run' }],
      };
      const r = preflightExecute(plan, decision);
      assert.strictEqual(r.ok, false);
      if (!r.ok) {
        const blocked = r.blocked;
        assert(blocked.entries.some(e => e.task_id === 'no-such-task' && e.status === 'failed'));
        for (const task of plan.tasks) {
          const entry = blocked.entries.find(e => e.task_id === task.id);
          assert(entry);
          assert.strictEqual(entry!.status, 'skipped');
        }
      }
    },
  },
  {
    name: 'preflightExecute doc run without docWritePayload blocks zero project writes',
    run: () => {
      const root = mkTmp();
      const plan = planWithDocTask();
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: plan.generated_at,
        materialized_adapters: ['generic'],
        tasks: plan.tasks.map(t => ({ task_id: t.id, action: 'run' as const })),
      };
      const r = preflightExecute(plan, decision, {
        configWritePayload: validConfigWritePayload(),
      });
      assert.strictEqual(r.ok, false);
      if (!r.ok) {
        const arch = r.blocked.entries.find(e => e.task_id === 'write-architecture');
        assert.strictEqual(arch?.status, 'failed');
      }
      assert(!fs.existsSync(path.join(root, '.gitignore')));
      assert(!fs.existsSync(path.join(root, 'framework.config.json')));
      assert(!fs.existsSync(path.join(root, 'doc/architecture.md')));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'preflightExecute：非法 .cursor/hooks.json → preflight 阻断且全工程零写盘（第九轮 codex P1：防前置任务部分写盘）',
    run: () => {
      const root = mkTmp();
      fs.writeFileSync(
        path.join(root, 'framework.config.json'),
        JSON.stringify({
          schema_version: '1.1',
          project_name: 'hooks-preflight-block',
          materialized_adapters: ['cursor'],
          architecture: {
            outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
            module_inner_layers: ['shared'],
            inner_dependency_direction: 'upward',
            cross_module_exports_file: 'index.ets',
          },
          paths: { features_dir: 'doc/features' },
        }, null, 2),
        'utf-8',
      );
      fs.mkdirSync(path.join(root, '.cursor'), { recursive: true });
      const invalidHooks = '{ not valid json';
      fs.writeFileSync(path.join(root, '.cursor', 'hooks.json'), invalidHooks, 'utf-8');

      const mkSyncTask = (target: string) => ({
        id: `sync-auto-overwrite:${target}`,
        title: target,
        category: 'adapter-template-sync' as const,
        scope: 'project' as const,
        deps: [],
        status: 'needed' as const,
        default_action: 'run' as const,
        skippable: false,
        allowed_actions: ['run' as const],
        target_path: target,
      });
      const plan = {
        schema_version: '1.0' as const,
        scope: 'project' as const,
        mode: 'update' as const,
        generated_at: new Date().toISOString(),
        // 前置写任务（commands）在 hooks 任务之前——若 preflight 不拦，执行到 hooks 才 fail 时它已写盘
        tasks: [mkSyncTask('.cursor/commands/spec.md'), mkSyncTask('.cursor/hooks.json')],
      };
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: plan.generated_at,
        materialized_adapters: ['cursor'],
        tasks: plan.tasks.map(t => ({ task_id: t.id, action: 'run' as const })),
      };
      const r = preflightExecute(
        plan,
        decision,
        { adapterName: 'cursor', materializedAdapters: ['cursor'] },
        undefined,
        { projectRoot: root },
      );
      assert.strictEqual(r.ok, false, 'preflight 必须阻断');
      if (!r.ok) {
        const hooksEntry = r.blocked.entries.find(e => e.task_id === 'sync-auto-overwrite:.cursor/hooks.json');
        assert(hooksEntry, 'blocked log 应含 hooks 任务条目');
        assert.strictEqual(hooksEntry?.status, 'failed');
        assert(
          String(hooksEntry?.message).includes('hooks_config 目标不可安全合并'),
          `hooks 任务条目应携带违规原因：${hooksEntry?.message}`,
        );
      }
      // 零写盘：前置 commands 任务未执行、hooks.json 原样
      assert(!fs.existsSync(path.join(root, '.cursor', 'commands')), '前置写任务不得已写盘');
      assert.strictEqual(fs.readFileSync(path.join(root, '.cursor', 'hooks.json'), 'utf-8'), invalidHooks, '宿主文件原样');
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'preflightExecute：secondary adapter（primary=claude）的非法 hooks 也须 preflight 阻断零写盘（第十轮 codex P1）',
    run: () => {
      const root = mkTmp();
      fs.writeFileSync(
        path.join(root, 'framework.config.json'),
        JSON.stringify({
          schema_version: '1.1',
          project_name: 'secondary-hooks-preflight',
          materialized_adapters: ['claude', 'cursor'],
          architecture: {
            outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
            module_inner_layers: ['shared'],
            inner_dependency_direction: 'upward',
            cross_module_exports_file: 'index.ets',
          },
          paths: { features_dir: 'doc/features' },
        }, null, 2),
        'utf-8',
      );
      fs.mkdirSync(path.join(root, '.cursor'), { recursive: true });
      const invalidHooks = '{ not valid json';
      fs.writeFileSync(path.join(root, '.cursor', 'hooks.json'), invalidHooks, 'utf-8');

      const mkTask = (id: string) => ({
        id,
        title: id,
        category: 'adapter-bundle' as const,
        scope: 'project' as const,
        deps: [],
        status: 'needed' as const,
        default_action: 'run' as const,
        skippable: false,
        allowed_actions: ['run' as const],
      });
      const plan = {
        schema_version: '1.0' as const,
        scope: 'project' as const,
        mode: 'update' as const,
        generated_at: new Date().toISOString(),
        // 前置 claude 物化任务在 cursor 之前——不拦则 claude 全套文件先落盘
        tasks: [mkTask('materialize-adapter:claude'), mkTask('materialize-adapter:cursor')],
      };
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: plan.generated_at,
        materialized_adapters: ['claude', 'cursor'],
        tasks: plan.tasks.map(t => ({ task_id: t.id, action: 'run' as const })),
      };
      // 只给 primary=claude 上下文——secondary cursor 的目标必须仍被发现（并集校验）
      const r = preflightExecute(
        plan,
        decision,
        { adapterName: 'claude', materializedAdapters: ['claude', 'cursor'] },
        undefined,
        { projectRoot: root },
      );
      assert.strictEqual(r.ok, false, 'secondary adapter 的非法 hooks 必须在 preflight 阻断');
      if (!r.ok) {
        const cursorEntry = r.blocked.entries.find(e => e.task_id === 'materialize-adapter:cursor');
        assert(cursorEntry, 'blocked log 应含 materialize-adapter:cursor 条目');
        assert(
          String(cursorEntry?.message).includes('hooks_config 目标不可安全合并'),
          `违规应归到 cursor 物化任务：${cursorEntry?.message}`,
        );
      }
      // 零写盘：前置 claude 物化未执行、宿主 hooks.json 原样
      assert(!fs.existsSync(path.join(root, 'CLAUDE.md')), '前置 claude 物化任务不得已写盘');
      assert(!fs.existsSync(path.join(root, '.claude')), '.claude 不得被创建');
      assert(!fs.existsSync(path.join(root, '.cursor', 'commands')), '.cursor/commands 不得被创建');
      assert.strictEqual(fs.readFileSync(path.join(root, '.cursor', 'hooks.json'), 'utf-8'), invalidHooks, '宿主文件原样');
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'preflightExecute doc skip passes without docWritePayload',
    run: () => {
      const plan = docOnlyPlan();
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: plan.generated_at,
        materialized_adapters: ['generic'],
        tasks: [{ task_id: 'write-architecture', action: 'skip' }],
      };
      const r = preflightExecute(plan, decision);
      assert.strictEqual(r.ok, true);
    },
  },
  {
    name: 'preflightExecute ensure-config run without configWritePayload blocks atomically',
    run: () => {
      const root = mkTmp();
      const plan = minimalPlan();
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: plan.generated_at,
        materialized_adapters: ['generic'],
        tasks: plan.tasks.map(t => ({ task_id: t.id, action: 'run' as const })),
      };
      const r = preflightExecute(plan, decision);
      assert.strictEqual(r.ok, false);
      if (!r.ok) {
        const cfg = r.blocked.entries.find(e => e.task_id === 'ensure-config');
        assert.strictEqual(cfg?.status, 'failed');
        assert(cfg?.message.includes('configWritePayload 缺失'));
      }
      assert(!fs.existsSync(path.join(root, '.gitignore')));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'preflightExecute illegal architecture blocks ensure-config and zero project write',
    run: () => {
      const root = mkTmp();
      const plan = minimalPlan();
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: plan.generated_at,
        materialized_adapters: ['generic'],
        tasks: plan.tasks.map(t => ({ task_id: t.id, action: 'run' as const })),
      };
      const r = preflightExecute(
        plan,
        decision,
        { configWritePayload: illegalConfigWritePayload() },
        buildRunLogAuditMeta({ plan, decision, projectRoot: root }),
      );
      assert.strictEqual(r.ok, false);
      if (!r.ok) {
        const cfg = r.blocked.entries.find(e => e.task_id === 'ensure-config');
        assert.strictEqual(cfg?.status, 'failed');
        assert(cfg?.message.includes('config 校验失败'));
        const mech = r.blocked.entries.find(e => e.task_id === 'cleanup-deprecated');
        assert.strictEqual(mech?.status, 'skipped');
      }
      assert(!fs.existsSync(path.join(root, '.gitignore')));
      assert(!fs.existsSync(path.join(root, 'framework.config.json')));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'validateDecisionJson rejects unknown task',
    run: () => {
      const plan = minimalPlan();
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: plan.generated_at,
        materialized_adapters: ['generic'],
        tasks: [{ task_id: 'no-such-task', action: 'run' }],
      };
      const r = validateDecisionJson(plan, decision);
      assert.strictEqual(r.ok, false);
    },
  },
  {
    name: 'validateDecisionJson rejects skip on non-skippable',
    run: () => {
      const plan = minimalPlan();
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'manual',
        plan_generated_at: plan.generated_at,
        tasks: [{ task_id: 'ensure-config', action: 'skip' }],
      };
      const r = validateDecisionJson(plan, decision);
      assert.strictEqual(r.ok, false);
    },
  },
  {
    name: 'validateDecisionJson rejects dependency closure violation',
    run: () => {
      const plan = minimalPlan();
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'manual',
        plan_generated_at: plan.generated_at,
        tasks: [
          { task_id: 'ensure-config', action: 'skip' },
          { task_id: 'harness-install', action: 'run' },
        ],
      };
      const r = validateDecisionJson(plan, decision);
      assert.strictEqual(r.ok, false);
    },
  },
  {
    name: 'validateDecisionJson keep dependency satisfies downstream closure',
    run: () => {
      const plan: InitTaskPlan = {
        schema_version: '1.0',
        scope: 'project',
        mode: 'update',
        generated_at: new Date().toISOString(),
        tasks: [
          {
            id: 'ensure-config',
            title: 'config',
            category: 'config',
            scope: 'project',
            deps: [],
            status: 'drift',
            default_action: 'prompt',
            skippable: true,
            allowed_actions: ['overwrite', 'keep'],
            decision_class: 'init.task_decision',
          },
          {
            id: 'materialize-adapter:generic',
            title: 'generic',
            category: 'adapter-bundle',
            scope: 'project',
            deps: ['ensure-config'],
            status: 'needed',
            default_action: 'run',
            skippable: false,
            allowed_actions: ['run'],
          },
        ],
      };
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'manual',
        plan_generated_at: plan.generated_at,
        materialized_adapters: ['generic'],
        tasks: [
          { task_id: 'ensure-config', action: 'keep' },
          { task_id: 'materialize-adapter:generic', action: 'run' },
        ],
      };
      const r = validateDecisionJson(plan, decision);
      assert.strictEqual(r.ok, true);
    },
  },
  {
    name: 'validateDecisionJson manual 缺 drift/prompt 任务显式决策',
    run: () => {
      const plan: InitTaskPlan = {
        schema_version: '1.0',
        scope: 'project',
        mode: 'update',
        generated_at: new Date().toISOString(),
        tasks: [
          {
            id: 'ensure-config',
            title: 'config',
            category: 'config',
            scope: 'project',
            deps: [],
            status: 'drift',
            default_action: 'prompt',
            skippable: true,
            allowed_actions: ['overwrite', 'keep'],
            decision_class: 'init.task_decision',
          },
        ],
      };
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'manual',
        plan_generated_at: plan.generated_at,
        materialized_adapters: ['generic'],
        tasks: [],
      };
      const r = validateDecisionJson(plan, decision);
      assert.strictEqual(r.ok, false);
      if (r.ok === false) {
        assert(r.error.includes('ensure-config'));
        assert(r.error.includes('manual 模式缺少显式决策'));
      }
    },
  },
  {
    name: 'validateDecisionJson manual personal record-adapter 缺决策 reject',
    run: () => {
      const root = mkTmp();
      fs.writeFileSync(
        path.join(root, 'framework.config.json'),
        JSON.stringify(
          {
            schema_version: '1.1',
            project_name: 'manual-decision',
            materialized_adapters: ['claude'],
            architecture: {
              outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
              module_inner_layers: ['shared'],
              inner_dependency_direction: 'upward',
              cross_module_exports_file: 'index.ets',
            },
            paths: { features_dir: 'doc/features' },
          },
          null,
          2,
        ),
      );
      const plan = probeInitTaskPlan({ projectRoot: root, scope: 'personal' });
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'personal',
        decision_mode: 'manual',
        plan_generated_at: plan.generated_at,
        tasks: [],
      };
      const r = validateDecisionJson(plan, decision);
      assert.strictEqual(r.ok, false);
      if (r.ok === false) {
        assert(r.error.includes('record-adapter'));
      }
      fs.rmSync(root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    },
  },
  {
    name: 'executeInitPlan manual personal record-adapter 缺决策抛错且不写 local',
    run: () => {
      const root = mkTmp();
      fs.writeFileSync(
        path.join(root, 'framework.config.json'),
        JSON.stringify(
          {
            schema_version: '1.1',
            project_name: 'manual-exec',
            materialized_adapters: ['claude'],
            architecture: {
              outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
              module_inner_layers: ['shared'],
              inner_dependency_direction: 'upward',
              cross_module_exports_file: 'index.ets',
            },
            paths: { features_dir: 'doc/features' },
          },
          null,
          2,
        ),
      );
      const plan = probeInitTaskPlan({ projectRoot: root, scope: 'personal' });
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'personal',
        decision_mode: 'manual',
        plan_generated_at: plan.generated_at,
        tasks: [],
      };
      assert.throws(
        () => executeInitPlan({
          projectRoot: root,
          harnessRoot: path.join(__dirname, '../..'),
          plan,
          decision,
          executionContext: { activeAdapter: 'claude', materializedAdapters: ['claude'] },
        }),
        /决策 JSON 非法.*record-adapter/,
      );
      assert(!fs.existsSync(path.join(root, 'framework.local.json')));
      fs.rmSync(root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    },
  },
  {
    name: 'buildRunSummary includes category summary section',
    run: () => {
      const s = buildRunSummary({
        schema_version: '1.0',
        scope: 'project',
        mode: 'update',
        started_at: '2026-01-01T00:00:00Z',
        finished_at: '2026-01-01T00:01:00Z',
        decision_mode: 'smart',
        entries: [
          {
            task_id: 'ensure-config',
            action: 'overwrite',
            status: 'executed',
            message: 'ok',
            category: 'config',
          },
          {
            task_id: 'materialize-adapter:claude',
            action: 'run',
            status: 'executed',
            message: 'sync',
            category: 'adapter-bundle',
            file_effects: { created: 1, updated: 2, unchanged: 3, delegated: 4, blocked: 0 },
          },
          {
            task_id: 'cleanup-deprecated', action: 'run', status: 'executed', category: 'mechanism',
            message: '更新注册（备份 .framework-backup/test）',
            cleanup_effects: { backup_deleted: 0, hook_configs_updated: 1 },
          },
          {
            task_id: 'write-architecture',
            action: 'skip',
            status: 'skipped',
            message: 'keep',
            category: 'docs',
            reason: 'drift_default_keep',
          },
        ],
      });
      assert(s.includes('## 类别摘要'));
      assert(s.includes('config: ensure-config overwrite'));
      assert(s.includes('claude（created 1 / updated 2 / unchanged 3 / delegated 4）'));
      assert(s.includes('backup_deleted 0，hook_configs_updated 1（备份 .framework-backup/test）'));
      assert(s.includes('docs: 1 项保留磁盘（skip）'));
    },
  },
  {
    name: 'validateDecisionJson rejects skip on non-skippable run-global-phases',
    run: () => {
      const plan: InitTaskPlan = {
        schema_version: '1.0',
        scope: 'project',
        mode: 'update',
        generated_at: new Date().toISOString(),
        tasks: [
          {
            id: 'run-global-phases',
            title: 'catalog / glossary / docs 全局 phase',
            category: 'verify',
            scope: 'project',
            deps: [],
            status: 'needed',
            default_action: 'run',
            skippable: false,
            allowed_actions: ['run'],
          },
        ],
      };
      const decision = projectDecision(plan, [{ task_id: 'run-global-phases', action: 'skip' }]);
      const r = validateDecisionJson(plan, decision);
      assert.strictEqual(r.ok, false);
    },
  },
  {
    name: 'executeInitPlan writes category and file_results on executed entries',
    run: () => {
      const root = mkTmp();
      const plan: InitTaskPlan = {
        schema_version: '1.0',
        scope: 'project',
        mode: 'update',
        generated_at: new Date().toISOString(),
        tasks: [
          {
            id: 'cleanup-deprecated',
            title: 'deprecated adapter artifacts backup_delete',
            category: 'mechanism',
            scope: 'project',
            deps: [],
            status: 'needed',
            default_action: 'run',
            skippable: false,
            allowed_actions: ['run'],
          },
        ],
      };
      const decision = projectDecision(plan, [{ task_id: 'cleanup-deprecated', action: 'run' }]);
      const log = executeInitPlan({
        projectRoot: root,
        harnessRoot: HARNESS_ROOT,
        plan,
        decision,
      });
      const entry = log.entries.find(e => e.task_id === 'cleanup-deprecated');
      assert.strictEqual(entry?.category, 'mechanism');
      assert.strictEqual(entry?.title, 'deprecated adapter artifacts backup_delete');
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'executeInitPlan failed entry carries category title target_path',
    run: () => {
      const root = mkTmp();
      const plan: InitTaskPlan = {
        schema_version: '1.0',
        scope: 'project',
        mode: 'create',
        generated_at: new Date().toISOString(),
        tasks: [
          {
            id: 'write-architecture',
            title: 'doc/architecture.md',
            category: 'docs',
            scope: 'project',
            deps: [],
            status: 'needed',
            default_action: 'run',
            skippable: true,
            allowed_actions: ['run', 'skip'],
            target_path: 'doc/architecture.md',
          },
        ],
      };
      const decision = projectDecision(plan, [{ task_id: 'write-architecture', action: 'run' }]);
      const log = executeInitPlan({
        projectRoot: root,
        harnessRoot: HARNESS_ROOT,
        plan,
        decision,
      });
      const entry = log.entries.find(e => e.task_id === 'write-architecture');
      assert.strictEqual(entry?.status, 'failed');
      assert.strictEqual(entry?.category, 'docs');
      assert.strictEqual(entry?.title, 'doc/architecture.md');
      assert.strictEqual(entry?.target_path, 'doc/architecture.md');
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'buildRunSummary includes audit artifact paths and staging status when provided',
    run: () => {
      const s = buildRunSummary(
        {
          schema_version: '1.0',
          scope: 'project',
          started_at: '2026-01-01T00:00:00Z',
          finished_at: '2026-01-01T00:01:00Z',
          decision_mode: 'smart',
          entries: [],
        },
        {
          runLogPath: 'D:/tmp/run-log.json',
          summaryPath: 'D:/tmp/summary.md',
          externalStaging: '未创建（smart-auto 内部生成临时上下文）',
        },
      );
      assert(s.includes('run_log: D:/tmp/run-log.json'));
      assert(s.includes('summary: D:/tmp/summary.md'));
      assert(s.includes('external_staging: 未创建'));
    },
  },
  {
    name: 'executeInitPlan 依赖失败时跳过后续任务',
    run: () => {
      const plan: InitTaskPlan = {
        schema_version: '1.0',
        scope: 'personal',
        mode: 'update',
        generated_at: new Date().toISOString(),
        tasks: [
          {
            id: 'record-adapter',
            title: 'record',
            category: 'personal',
            scope: 'personal',
            deps: [],
            status: 'needed',
            default_action: 'run',
            skippable: false,
            allowed_actions: ['run'],
          },
          {
            id: 'detect-deveco',
            title: 'deveco',
            category: 'personal',
            scope: 'personal',
            deps: ['record-adapter'],
            status: 'needed',
            default_action: 'run',
            skippable: true,
            allowed_actions: ['run', 'skip'],
          },
        ],
      };
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'personal',
        decision_mode: 'smart',
        plan_generated_at: plan.generated_at,
        tasks: [
          { task_id: 'record-adapter', action: 'run' },
          { task_id: 'detect-deveco', action: 'run' },
        ],
      };
      const log = executeInitPlan({
        projectRoot: mkTmp(),
        harnessRoot: path.join(__dirname, '../..'),
        plan,
        decision,
      });
      const recordEntry = log.entries.find(e => e.task_id === 'record-adapter');
      const devecoEntry = log.entries.find(e => e.task_id === 'detect-deveco');
      assert(recordEntry?.status === 'failed');
      assert(devecoEntry?.status === 'skipped');
      assert(devecoEntry?.message.includes('依赖'));
      assert.strictEqual(devecoEntry?.reason, 'dependency_blocked');
    },
  },
  {
    name: 'resolveTaskAction smart doc drift without explicit entry resolves skip',
    run: () => {
      const task: InitTask = {
        id: 'write-architecture',
        title: 'arch',
        category: 'docs',
        scope: 'project',
        deps: [],
        status: 'drift',
        default_action: 'skip',
        skippable: true,
        allowed_actions: ['run', 'skip'],
      };
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: new Date().toISOString(),
        tasks: [],
      };
      assert.strictEqual(resolveTaskAction(task, decision), 'skip');
    },
  },
  {
    name: 'executeInitPlan satisfied skip has reason satisfied',
    run: () => {
      const plan: InitTaskPlan = {
        schema_version: '1.0',
        scope: 'project',
        mode: 'update',
        generated_at: new Date().toISOString(),
        tasks: [
          {
            id: 'materialize-adapter-file:AGENTS.md',
            title: 'CLAUDE.md',
            category: 'adapter-entry',
            scope: 'project',
            deps: [],
            status: 'satisfied',
            default_action: 'skip',
            skippable: true,
            allowed_actions: ['run', 'skip'],
          },
        ],
      };
      const decision = projectDecision(plan, [{ task_id: 'materialize-adapter-file:AGENTS.md', action: 'skip' }]);
      const log = executeInitPlan({
        projectRoot: mkTmp(),
        harnessRoot: HARNESS_ROOT,
        plan,
        decision,
      });
      const entry = log.entries.find(e => e.task_id === 'materialize-adapter-file:AGENTS.md');
      assert.strictEqual(entry?.status, 'skipped');
      assert.strictEqual(entry?.reason, 'satisfied');
      assert.strictEqual(entry?.message, '已满足，跳过');
      assert.strictEqual(log.mode, 'update');
    },
  },
  {
    name: 'preflightExecute blocked entries have preflight_blocked reason and audit meta',
    run: () => {
      const plan = minimalPlan();
      const decision = projectDecision(plan, [{ task_id: 'totally-unknown', action: 'skip' }]);
      const audit = buildRunLogAuditMeta({
        plan,
        decision,
        projectRoot: '/tmp/proj',
      });
      const r = preflightExecute(plan, decision, undefined, audit);
      assert.strictEqual(r.ok, false);
      if (r.ok) return;
      assert.strictEqual(r.blocked.mode, plan.mode);
      assert.strictEqual(r.blocked.project_root, '/tmp/proj');
      const skipped = r.blocked.entries.filter(e => e.status === 'skipped');
      assert(skipped.length > 0);
      assert(skipped.every(e => e.reason === 'preflight_blocked'));
    },
  },
  {
    name: 'normalizeStagingContext strips schema_version scope and reserved keys',
    run: () => {
      const out = normalizeStagingContext({
        schema_version: '1.0',
        scope: 'project',
        projectRoot: '/bad',
        harnessRoot: '/bad',
        plan: {} as InitTaskPlan,
        materializedAdapters: ['claude'],
        configWritePayload: { project_name: 'x' },
      } as never);
      assert(out);
      assert.strictEqual((out as Record<string, unknown>).schema_version, undefined);
      assert.strictEqual((out as Record<string, unknown>).scope, undefined);
      assert.strictEqual((out as Record<string, unknown>).projectRoot, undefined);
      assert.deepStrictEqual(out.materializedAdapters, ['claude']);
    },
  },
  {
    name: 'buildRunSummary includes audit metadata when present',
    run: () => {
      const s = buildRunSummary({
        schema_version: '1.0',
        scope: 'project',
        mode: 'update',
        project_root: 'D:/proj',
        materialized_adapters: ['claude', 'generic'],
        started_at: '2026-01-01T00:00:00Z',
        finished_at: '2026-01-01T00:01:00Z',
        decision_mode: 'smart',
        entries: [],
      });
      assert(s.includes('mode: update'));
      assert(s.includes('project_root: D:/proj'));
      assert(s.includes('materialized_adapters'));
    },
  },
  {
    name: 'executeInitPlan ensure-config 校验失败时跳过依赖任务且不落盘',
    run: () => {
      const root = mkTmp();
      const plan = minimalPlan();
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: plan.generated_at,
        materialized_adapters: ['generic'],
        tasks: plan.tasks.map(t => ({ task_id: t.id, action: 'run' as const })),
      };
      const log = executeInitPlan({
        projectRoot: root,
        harnessRoot: path.join(__dirname, '../..'),
        plan,
        decision,
        executionContext: { configWritePayload: illegalConfigWritePayload() },
      });
      const configEntry = log.entries.find(e => e.task_id === 'ensure-config');
      const harnessEntry = log.entries.find(e => e.task_id === 'harness-install');
      assert.strictEqual(configEntry?.status, 'failed');
      assert(configEntry?.message.includes('config 校验失败'));
      assert.strictEqual(harnessEntry?.status, 'skipped');
      assert(!fs.existsSync(path.join(root, 'framework.config.json')));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'prepareInitExecutionPlan CREATE context cursor 不含 generic',
    run: () => {
      const root = mkTmp();
      const plan = prepareInitExecutionPlan(
        { projectRoot: root, scope: 'project' },
        { materializedAdapters: ['cursor'] },
      );
      assert(plan.tasks.some(t => t.id === 'materialize-adapter:cursor'));
      assert(!plan.tasks.some(t => t.id === 'materialize-adapter:generic'));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'prepareInitExecutionPlan CREATE configWritePayload 双 adapter',
    run: () => {
      const root = mkTmp();
      const plan = prepareInitExecutionPlan(
        { projectRoot: root, scope: 'project' },
        {
          configWritePayload: {
            materialized_adapters: ['claude', 'cursor'],
          },
        },
      );
      assert(plan.tasks.some(t => t.id === 'materialize-adapter:claude'));
      assert(plan.tasks.some(t => t.id === 'materialize-adapter:cursor'));
      assert(!plan.tasks.some(t => t.id === 'materialize-adapter:generic'));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'reconcileInitRunDecisionForPlan 丢弃 S1 materialize-adapter:generic',
    run: () => {
      const root = mkTmp();
      const prepared = prepareInitExecutionPlanWithStaleIds(
        { projectRoot: root, scope: 'project' },
        { materializedAdapters: ['cursor'] },
      );
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: prepared.plan.generated_at,
        materialized_adapters: ['cursor'],
        tasks: [
          { task_id: 'ensure-config', action: 'run' },
          { task_id: 'materialize-adapter:generic', action: 'run' },
        ],
      };
      assert(prepared.staleMaterializeTaskIds.includes('materialize-adapter:generic'));
      const reconciled = reconcileInitRunDecisionForPlan(prepared.plan, decision, {
        staleMaterializeTaskIds: prepared.staleMaterializeTaskIds,
      });
      const validation = validateDecisionJson(prepared.plan, reconciled);
      assert.strictEqual(validation.ok, true);
      assert(!reconciled.tasks.some(t => t.task_id === 'materialize-adapter:generic'));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'reconcileInitRunDecisionForPlan 保留 materialize-adapter:evil 供 validate 拒绝',
    run: () => {
      const root = mkTmp();
      const prepared = prepareInitExecutionPlanWithStaleIds(
        { projectRoot: root, scope: 'project' },
        { materializedAdapters: ['cursor'] },
      );
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: prepared.plan.generated_at,
        materialized_adapters: ['cursor'],
        tasks: [{ task_id: 'materialize-adapter:evil', action: 'run' }],
      };
      const reconciled = reconcileInitRunDecisionForPlan(prepared.plan, decision, {
        staleMaterializeTaskIds: prepared.staleMaterializeTaskIds,
      });
      assert(reconciled.tasks.some(t => t.task_id === 'materialize-adapter:evil'));
      const validation = validateDecisionJson(prepared.plan, reconciled);
      assert.strictEqual(validation.ok, false);
      if (validation.ok === false) {
        assert(validation.error.includes('materialize-adapter:evil'));
      }
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'selected adapter owns per-file CREATE and UPDATE tasks even when the existing or preferred adapter differs',
    run: () => {
      for (const update of [false, true]) {
        const root = mkTmp();
        try {
          const config = { ...validConfigWritePayload(), project_profile: { name: 'generic' }, materialized_adapters: ['generic', 'deepseek-harness'] };
          if (update) fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify(config));
          const preserved = path.join(root, '.agents', 'skills', 'goal-mode', 'SKILL.md');
          const dsh = path.join(root, '.dsh', 'skills', 'goal-mode', 'SKILL.md');
          fs.mkdirSync(path.dirname(preserved), { recursive: true });
          fs.writeFileSync(preserved, '# User-owned generic entry\n');
          if (update) {
            fs.mkdirSync(path.dirname(dsh), { recursive: true });
            fs.writeFileSync(dsh, '# Previously rendered DSH entry\n');
          }
          const materializedAdapters = ['deepseek-harness'];
          const { plan, staleMaterializeTaskIds } = prepareInitExecutionPlanWithStaleIds({ projectRoot: root, scope: 'project' }, { materializedAdapters });
          assert(staleMaterializeTaskIds.includes('materialize-adapter-file:.agents/skills/goal-mode/SKILL.md'));
          assert(!plan.tasks.some(task => task.target_path?.startsWith('.agents/')));
          const task = plan.tasks.find(candidate => candidate.target_path === '.dsh/skills/goal-mode/SKILL.md');
          assert.equal(task?.params?.adapter, 'deepseek-harness');
          assert(task);
          assert.equal(executeInitTask(task, update ? 'overwrite' : 'run', { projectRoot: root, harnessRoot: HARNESS_ROOT, plan,
            adapterName: 'generic', materializedAdapters }).file_results?.[0].effect, update ? 'updated' : 'created');
          assert.match(fs.readFileSync(dsh, 'utf8'), /framework\/skills\/.*goal-mode/);
          assert.equal(fs.readFileSync(preserved, 'utf8'), '# User-owned generic entry\n');
          if (update) {
            const batch = prepareInitExecutionPlan({ projectRoot: root, scope: 'project', adapter: 'deepseek-harness' },
              { materializedAdapters: ['generic', 'deepseek-harness'] });
            assert.equal(batch.tasks.find(candidate => candidate.target_path === '.dsh/skills/goal-mode/SKILL.md')?.params?.adapter, 'deepseek-harness');
            assert(batch.tasks.some(candidate => candidate.id === 'materialize-adapter:generic'));
          }
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
    },
  },
  {
    name: 'UPDATE hook preflight follows the selected write set and preserves unselected user files',
    run: () => {
      const root = mkTmp();
      try {
        fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({ ...validConfigWritePayload(), materialized_adapters: ['cursor', 'deepseek-harness'] }));
        const hooks = path.join(root, '.cursor', 'hooks.json');
        fs.mkdirSync(path.dirname(hooks), { recursive: true });
        fs.writeFileSync(hooks, '{user-owned invalid json');
        assert.deepEqual(preflightValidateHooksConfigTargets(root, { materializedAdapters: ['deepseek-harness'] }), []);
        const problems = preflightValidateHooksConfigTargets(root, { materializedAdapters: ['deepseek-harness', 'cursor'] });
        assert(problems.some(problem => problem.adapterName === 'cursor' && problem.targetRel === '.cursor/hooks.json'));
        assert.equal(fs.readFileSync(hooks, 'utf8'), '{user-owned invalid json');
      } finally {
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'reconcileInitRunDecisionForPlan 保留非物化未知 task 供 validate 拒绝',
    run: () => {
      const root = mkTmp();
      const plan = prepareInitExecutionPlan(
        { projectRoot: root, scope: 'project' },
        { materializedAdapters: ['cursor'] },
      );
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: plan.generated_at,
        materialized_adapters: ['cursor'],
        tasks: [{ task_id: 'totally-unknown-task', action: 'run' }],
      };
      const reconciled = reconcileInitRunDecisionForPlan(plan, decision);
      assert(reconciled.tasks.some(t => t.task_id === 'totally-unknown-task'));
      const validation = validateDecisionJson(plan, reconciled);
      assert.strictEqual(validation.ok, false);
      if (validation.ok === false) {
        assert(validation.error.includes('totally-unknown-task'));
      }
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'executeInitPlan 未知 task_id 抛错且不落盘',
    run: () => {
      const root = mkTmp();
      const plan = prepareInitExecutionPlan(
        { projectRoot: root, scope: 'project' },
        { materializedAdapters: ['cursor'] },
      );
      const configWritePayload = {
        schema_version: '1.1',
        project_name: 'cursor-only',
        project_profile: { name: 'generic' },
        materialized_adapters: ['cursor'],
        architecture: {
          outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
          module_inner_layers: ['shared'],
          inner_dependency_direction: 'upward',
          cross_module_exports_file: 'index.ets',
        },
        paths: { features_dir: 'doc/features' },
      };
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: plan.generated_at,
        materialized_adapters: ['cursor'],
        tasks: [{ task_id: 'totally-unknown-task', action: 'run' }],
      };
      assert.throws(
        () => executeInitPlan({
          projectRoot: root,
          harnessRoot: path.join(__dirname, '../..'),
          plan,
          decision: reconcileInitRunDecisionForPlan(plan, decision),
          executionContext: { materializedAdapters: ['cursor'], configWritePayload },
        }),
        /决策 JSON 非法.*totally-unknown-task/,
      );
      assert(!fs.existsSync(path.join(root, 'framework.config.json')));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'executeInitPlan CREATE context cursor 含 materialize-adapter:cursor 任务',
    run: () => {
      const root = mkTmp();
      const executionContext = {
        materializedAdapters: ['cursor'],
        configWritePayload: {
          project_name: 'cursor-only',
          project_profile: { name: 'generic' },
          materialized_adapters: ['cursor'],
          architecture: {
            outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
            module_inner_layers: ['shared'],
            inner_dependency_direction: 'upward',
            cross_module_exports_file: 'index.ets',
          },
          paths: { features_dir: 'doc/features' },
        },
      };
      const prepared = prepareInitExecutionPlanWithStaleIds(
        { projectRoot: root, scope: 'project' },
        executionContext,
      );
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: prepared.plan.generated_at,
        materialized_adapters: ['cursor'],
        tasks: [{ task_id: 'materialize-adapter:generic', action: 'run' }],
      };
      const log = executeInitPlan({
        projectRoot: root,
        harnessRoot: path.join(__dirname, '../..'),
        plan: prepared.plan,
        decision: reconcileInitRunDecisionForPlan(prepared.plan, decision, {
          staleMaterializeTaskIds: prepared.staleMaterializeTaskIds,
        }),
        executionContext,
      });
      const materializeEntry = log.entries.find(e => e.task_id === 'materialize-adapter:cursor');
      assert(materializeEntry, 'run-log 应含 materialize-adapter:cursor');
      assert(!log.entries.some(e => e.task_id === 'materialize-adapter:generic'));
      assert.strictEqual(materializeEntry!.status, 'executed');
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'executeInitPlan materialize-adapter:evil 抛错且不落盘',
    run: () => {
      const root = mkTmp();
      const executionContext = {
        materializedAdapters: ['cursor'],
        configWritePayload: {
          schema_version: '1.1',
          project_name: 'cursor-only',
          project_profile: { name: 'generic' },
          materialized_adapters: ['cursor'],
          architecture: {
            outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
            module_inner_layers: ['shared'],
            inner_dependency_direction: 'upward',
            cross_module_exports_file: 'index.ets',
          },
          paths: { features_dir: 'doc/features' },
        },
      };
      const prepared = prepareInitExecutionPlanWithStaleIds(
        { projectRoot: root, scope: 'project' },
        executionContext,
      );
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: prepared.plan.generated_at,
        materialized_adapters: ['cursor'],
        tasks: [{ task_id: 'materialize-adapter:evil', action: 'run' }],
      };
      assert.throws(
        () => executeInitPlan({
          projectRoot: root,
          harnessRoot: path.join(__dirname, '../..'),
          plan: prepared.plan,
          decision: reconcileInitRunDecisionForPlan(prepared.plan, decision, {
            staleMaterializeTaskIds: prepared.staleMaterializeTaskIds,
          }),
          executionContext,
        }),
        /决策 JSON 非法.*materialize-adapter:evil/,
      );
      assert(!fs.existsSync(path.join(root, 'framework.config.json')));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'prepareInitExecutionPlan claude+generic 无 agent_bundle_root 含 materialize-adapter:generic',
    run: () => {
      const root = mkTmp();
      const plan = prepareInitExecutionPlan(
        { projectRoot: root, scope: 'project' },
        {
          materializedAdapters: ['claude', 'generic'],
          configWritePayload: {
            schema_version: '1.1',
            project_name: 'dual-adapter',
            materialized_adapters: ['claude', 'generic'],
            architecture: {
              outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
              module_inner_layers: ['shared'],
              inner_dependency_direction: 'upward',
              cross_module_exports_file: 'index.ets',
            },
            paths: { features_dir: 'doc/features' },
          },
        },
      );
      assert(plan.tasks.some(t => t.id === 'materialize-adapter:claude'));
      assert(plan.tasks.some(t => t.id === 'materialize-adapter:generic'));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'prepareInitExecutionPlanWithStaleIds claude+generic 与 local active claude 不剔除 generic',
    run: () => {
      const root = mkTmp();
      fs.writeFileSync(
        path.join(root, 'framework.local.json'),
        JSON.stringify({ schema_version: '1.0', agent_adapter: 'claude' }, null, 2),
      );
      const prepared = prepareInitExecutionPlanWithStaleIds(
        { projectRoot: root, scope: 'project' },
        {
          materializedAdapters: ['claude', 'generic'],
          configWritePayload: {
            schema_version: '1.1',
            project_name: 'dual-adapter',
            materialized_adapters: ['claude', 'generic'],
            architecture: {
              outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
              module_inner_layers: ['shared'],
              inner_dependency_direction: 'upward',
              cross_module_exports_file: 'index.ets',
            },
            paths: { features_dir: 'doc/features' },
          },
        },
      );
      assert(prepared.plan.tasks.some(t => t.id === 'materialize-adapter:generic'));
      assert(!prepared.staleMaterializeTaskIds.includes('materialize-adapter:generic'));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'buildInitStagingTemplate smart claude+generic 无 root 默认 .agents/bridge 且 preflight 通过',
    run: () => {
      const plan: InitTaskPlan = {
        schema_version: '1.0',
        scope: 'project',
        mode: 'update',
        generated_at: new Date().toISOString(),
        tasks: [
          {
            id: 'ensure-config',
            title: 'config',
            category: 'config',
            scope: 'project',
            deps: [],
            status: 'drift',
            default_action: 'prompt',
            skippable: true,
            allowed_actions: ['overwrite', 'keep'],
            decision_class: 'init.task_decision',
          },
          {
            id: 'materialize-adapter:claude',
            title: 'claude',
            category: 'adapter-bundle',
            scope: 'project',
            deps: ['ensure-config'],
            status: 'needed',
            default_action: 'run',
            skippable: false,
            allowed_actions: ['run'],
          },
          {
            id: 'materialize-adapter:generic',
            title: 'generic',
            category: 'adapter-bundle',
            scope: 'project',
            deps: ['ensure-config'],
            status: 'needed',
            default_action: 'run',
            skippable: false,
            allowed_actions: ['run'],
          },
          {
            id: 'write-architecture',
            title: 'doc/architecture.md',
            category: 'docs',
            scope: 'project',
            deps: ['ensure-config'],
            status: 'drift',
            default_action: 'skip',
            skippable: true,
            allowed_actions: ['run', 'skip'],
          },
        ],
      };
      const context = {
        materializedAdapters: ['claude', 'generic'],
        configWritePayload: {
          project_name: 'smart-update',
          project_profile: { name: 'generic' },
          materialized_adapters: ['claude', 'generic'],
          architecture: {
            outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
            module_inner_layers: ['shared'],
            inner_dependency_direction: 'upward',
            cross_module_exports_file: 'index.ets',
          },
          paths: { features_dir: 'doc/features' },
        },
      };
      const staging = buildInitStagingTemplate(plan, context);
      assert.deepStrictEqual(staging.decision.materialized_adapters, []);
      staging.decision.materialized_adapters = ['claude', 'generic'];
      const paths = staging.context.configWritePayload?.paths as Record<string, unknown>;
      assert.strictEqual(paths.agent_bundle_root, '.agents');
      assert.strictEqual(paths.agent_bundle_skill_mode, 'bridge');
      assert(staging.decision.tasks.some(t => t.task_id === 'write-architecture' && t.action === 'skip'));
      const root = mkTmp();
      const r = preflightExecute(
        plan,
        staging.decision,
        staging.context,
        buildRunLogAuditMeta({ plan, decision: staging.decision, projectRoot: root }),
      );
      assert.strictEqual(r.ok, true);
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'buildInitStagingTemplate 待补全 materialized_adapters 为空数组',
    run: () => {
      const plan = minimalPlan();
      const staging = buildInitStagingTemplate(plan);
      assert.deepStrictEqual(staging.decision.materialized_adapters, []);
    },
  },
  {
    name: 'deriveConfigWritePayload 完整磁盘 baseline：保留全部字段，canonicalize 收敛在写盘侧',
    run: () => {
      const root = mkTmp();
      const cfg = {
        project_name: 'Wallet',
        project_profile: { name: 'hmos-app', sub_variant: 'app' },
        materialized_adapters: ['claude', 'generic'],
        architecture: {
          outer_layers: [{ id: '01-Product', can_depend_on: [], intra_layer_deps: 'dag' }],
          module_inner_layers: ['shared', 'data', 'domain', 'presentation'],
          inner_dependency_direction: 'upward',
          cross_module_exports_file: 'Index.ets',
        },
        paths: {
          features_dir: 'custom/features',
          module_graphs_dir: 'doc/modules/<module>/code-graph.yaml',
        },
        tools: {
          hylyre: { pypi_extra_index_url: 'https://pypi.internal.corp/simple' },
        },
        spec: { ui_spec_enforcement: 'strict', visual_handoff_enforcement: 'reachable' },
        coding: { visual_parity_enforcement: 'warn' },
        state_machine: { schema_version: '1.1', ttl_hours: 12 },
        toolchain: { hvigor: { daemon: true } },
        active_workflow: 'spec-driven',
        lifecycle_hooks_enabled: true,
      };
      fs.writeFileSync(
        path.join(root, 'framework.config.json'),
        JSON.stringify(cfg, null, 2),
      );
      const payload = deriveConfigWritePayload(root, ['generic']);
      assert(payload);
      assert.strictEqual(payload!.project_name, 'Wallet');
      assert(payload!.architecture);
      // t2a：derive 是完整深拷贝，不再做投影式 canonicalize（写盘侧统一收口）
      assert.strictEqual(
        (payload!.architecture as { cross_module_exports_file: string }).cross_module_exports_file,
        'Index.ets',
        'derive 保留磁盘原值（canonicalize 在写盘侧）',
      );
      assert.deepStrictEqual(payload!.materialized_adapters, ['generic']);
      assert.strictEqual(
        (payload!.paths as { features_dir: string }).features_dir,
        'custom/features',
      );
      assert.strictEqual(
        (payload!.tools as { hylyre: { pypi_extra_index_url: string } }).hylyre.pypi_extra_index_url,
        'https://pypi.internal.corp/simple',
      );
      assert.deepStrictEqual(payload!.spec, { ui_spec_enforcement: 'strict', visual_handoff_enforcement: 'reachable' });
      assert.deepStrictEqual(payload!.coding, { visual_parity_enforcement: 'warn' });
      assert.strictEqual((payload!.state_machine as { ttl_hours: number }).ttl_hours, 12);
      assert.strictEqual((payload!.toolchain as { hvigor: { daemon: boolean } }).hvigor.daemon, true);
      // t2a 回归锁：旧 9 字段投影会丢的键必须随 baseline 原样保留
      assert.strictEqual(payload!.active_workflow, 'spec-driven');
      assert.strictEqual(payload!.lifecycle_hooks_enabled, true);
      assert.strictEqual(payload!.schema_version, undefined, 'cfg 未声明 schema_version → 不臆造');
      // 写盘侧 canonicalize：prepareConfigWriteForTask（UPDATE）归一 Index.ets → index.ets
      const written = prepareConfigWriteForTask(
        { projectRoot: root, configWritePayload: payload! },
        'overwrite',
      );
      assert.strictEqual(
        (written.architecture as { cross_module_exports_file: string }).cross_module_exports_file,
        'index.ets',
      );
      assert.strictEqual(written.active_workflow, 'obligation-driven');
      assert.strictEqual(written.lifecycle_hooks_enabled, true);
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'deriveConfigWritePayload 自定义 cross_module_exports_file 不被重置',
    run: () => {
      const root = mkTmp();
      fs.writeFileSync(
        path.join(root, 'framework.config.json'),
        JSON.stringify(
          {
            project_name: 'Wallet',
            architecture: {
              outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'dag' }],
              module_inner_layers: ['shared'],
              inner_dependency_direction: 'upward',
              cross_module_exports_file: 'exports.ets',
            },
          },
          null,
          2,
        ),
      );
      const payload = deriveConfigWritePayload(root, []);
      assert.strictEqual(
        (payload!.architecture as { cross_module_exports_file: string }).cross_module_exports_file,
        'exports.ets',
      );
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'deriveConfigWritePayload emit 路径 = 完整磁盘 baseline（不含 decision 覆盖，保留磁盘 adapters）',
    run: () => {
      const root = mkTmp();
      fs.writeFileSync(
        path.join(root, 'framework.config.json'),
        JSON.stringify(
          {
            project_name: 'Wallet',
            materialized_adapters: ['claude', 'generic'],
            architecture: {
              outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'dag' }],
              module_inner_layers: ['shared'],
              inner_dependency_direction: 'upward',
              cross_module_exports_file: 'Index.ets',
            },
          },
          null,
          2,
        ),
      );
      // t2a：emit 预填 = 完整磁盘 baseline（"AI 看到的"与"授权基准"同源）——
      // 磁盘已有的 materialized_adapters 原样保留；decision 覆盖只在 execute 侧注入。
      const payload = deriveConfigWritePayload(root, []);
      assert(payload);
      assert.deepStrictEqual(payload!.materialized_adapters, ['claude', 'generic']);
      assert.strictEqual(
        (payload!.architecture as { cross_module_exports_file: string }).cross_module_exports_file,
        'Index.ets',
      );
      const withDecision = deriveConfigWritePayload(root, ['cursor']);
      assert.deepStrictEqual(withDecision!.materialized_adapters, ['cursor']);
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'buildInitStagingTemplate UPDATE 预填 configWritePayload',
    run: () => {
      const root = mkTmp();
      const cfg = {
        project_name: 'Wallet',
        project_profile: { name: 'hmos-app' },
        materialized_adapters: ['claude'],
        architecture: {
          outer_layers: [{ id: '01-Product', can_depend_on: [], intra_layer_deps: 'dag' }],
          module_inner_layers: ['shared'],
          inner_dependency_direction: 'upward',
          cross_module_exports_file: 'Index.ets',
        },
      };
      fs.writeFileSync(
        path.join(root, 'framework.config.json'),
        JSON.stringify(cfg, null, 2),
      );
      const plan: InitTaskPlan = {
        ...minimalPlan(),
        mode: 'update',
      };
      const staging = buildInitStagingTemplate(plan, undefined, 'smart', root);
      assert(staging.context.configWritePayload);
      assert.strictEqual(
        (staging.context.configWritePayload as Record<string, unknown>).project_name,
        'Wallet',
      );
      // t2a：staging 预填 = 完整磁盘 baseline，磁盘 materialized_adapters 原样保留
      assert.deepStrictEqual(
        (staging.context.configWritePayload as Record<string, unknown>).materialized_adapters,
        ['claude'],
      );
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'deriveContextForExecution UPDATE 缺 payload 从磁盘补全',
    run: () => {
      const root = mkTmp();
      fs.writeFileSync(
        path.join(root, 'framework.config.json'),
        JSON.stringify(
          {
            project_name: 'P',
            architecture: {
              outer_layers: [{ id: 'L', can_depend_on: [], intra_layer_deps: 'dag' }],
              module_inner_layers: ['a'],
              inner_dependency_direction: 'upward',
              cross_module_exports_file: 'i.ets',
            },
          },
          null,
          2,
        ),
      );
      const plan: InitTaskPlan = { ...minimalPlan(), mode: 'update' };
      const base = { materializedAdapters: ['claude'] };
      const final = deriveContextForExecution(base, plan, root, ['claude']);
      assert(final.configWritePayload);
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'preflightExecute project 缺 materialized_adapters 产出 blocked run-log',
    run: () => {
      const plan = docOnlyPlan();
      const decision: InitRunDecision = {
        schema_version: '1.0',
        scope: 'project',
        decision_mode: 'smart',
        plan_generated_at: plan.generated_at,
        tasks: [{ task_id: 'write-architecture', action: 'skip' }],
      };
      const r = preflightExecute(plan, decision);
      assert.strictEqual(r.ok, false);
      if (!r.ok) {
        assert(
          r.blocked.entries.some(
            e =>
              e.status === 'failed' &&
              e.message.includes('materialized_adapters'),
          ),
        );
      }
    },
  },
  {
    name: 'preflightExecute project decision 与 context adapter 不一致阻断',
    run: () => {
      const plan = docOnlyPlan();
      const decision = projectDecision(
        plan,
        [{ task_id: 'write-architecture', action: 'skip' }],
        ['claude'],
      );
      const r = preflightExecute(plan, decision, { materializedAdapters: ['cursor'] });
      assert.strictEqual(r.ok, false);
      if (!r.ok) {
        assert(r.blocked.entries.some(e => e.message.includes('不一致')));
      }
    },
  },
  {
    name: 'validateDecisionJson satisfied 依赖显式 skip 不违反闭包',
    run: () => {
      const plan: InitTaskPlan = {
        schema_version: '1.0',
        scope: 'project',
        mode: 'update',
        generated_at: new Date().toISOString(),
        tasks: [
          {
            id: 'harness-install',
            title: 'npm',
            category: 'mechanism',
            scope: 'project',
            deps: [],
            status: 'satisfied',
            default_action: 'run',
            skippable: true,
            allowed_actions: ['run', 'skip'],
          },
          {
            id: 'run-global-phases',
            title: 'phases',
            category: 'mechanism',
            scope: 'project',
            deps: ['harness-install'],
            status: 'needed',
            default_action: 'run',
            skippable: false,
            allowed_actions: ['run'],
          },
        ],
      };
      const decision = projectDecision(
        plan,
        [
          { task_id: 'harness-install', action: 'skip' },
          { task_id: 'run-global-phases', action: 'run' },
        ],
        ['generic'],
      );
      const r = validateDecisionJson(plan, decision);
      assert.strictEqual(r.ok, true);
    },
  },
  {
    name: 'stripContextReservedFields 移除 root 字段',
    run: () => {
      const stripped = stripContextReservedFields(
        JSON.parse(
          JSON.stringify({
            projectRoot: '/evil',
            harnessRoot: '/evil-h',
            plan: {},
            materializedAdapters: ['claude'],
          }),
        ),
      );
      assert(stripped);
      assert.strictEqual((stripped as Record<string, unknown>).projectRoot, undefined);
      assert.strictEqual((stripped as Record<string, unknown>).harnessRoot, undefined);
      assert.strictEqual((stripped as Record<string, unknown>).plan, undefined);
      assert.deepStrictEqual(stripped!.materializedAdapters, ['claude']);
    },
  },
  {
    name: 'executeInitPlan context projectRoot 不覆盖 CLI root',
    run: () => {
      const root = mkTmp();
      const plan = minimalPlan();
      const decision = projectDecision(
        plan,
        plan.tasks.map(t => ({
          task_id: t.id,
          action: (t.skippable ? 'skip' : 'run') as 'skip' | 'run',
        })),
        ['generic'],
      );
      const log = executeInitPlan({
        projectRoot: root,
        harnessRoot: path.join(__dirname, '../..'),
        plan,
        decision,
        executionContext: JSON.parse(
          JSON.stringify({
            projectRoot: path.join(root, 'WRONG'),
            materializedAdapters: ['generic'],
            // 白名单 payload（不含 builder 自动注入字段，如 schema_version）
            configWritePayload: {
              project_name: 'context-root-guard',
              project_profile: { name: 'generic' },
              materialized_adapters: ['generic'],
              architecture: {
                outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
                module_inner_layers: ['shared'],
                inner_dependency_direction: 'upward',
                cross_module_exports_file: 'index.ets',
              },
              paths: { features_dir: 'doc/features', agent_bundle_root: '.agents' },
            },
          }),
        ),
      });
      assert(
        log.entries.some(e => e.task_id === 'ensure-config' && e.status === 'executed'),
        JSON.stringify(log.entries.map(e => ({ i: e.task_id, s: e.status, m: e.message }))),
      );
      // 写盘落在 CLI root，而不是 context 里伪造的 WRONG 根
      assert(fs.existsSync(path.join(root, 'framework.config.json')));
      assert(!fs.existsSync(path.join(root, 'WRONG')));
      // plan 33714d0c：init 任何路径都不得创建宿主 .gitignore
      assert(!fs.existsSync(path.join(root, '.gitignore')));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'CLI 等价：preflight 须在 sync 前用原始 context 阻断 adapter 冲突',
    run: () => {
      const plan = docOnlyPlan();
      const decision = projectDecision(
        plan,
        [{ task_id: 'write-architecture', action: 'skip' }],
        ['claude'],
      );
      const stripped = { materializedAdapters: ['cursor'] };
      const synced = syncDecisionAdaptersIntoContext(decision, {
        materializedAdapters: ['cursor'],
      });
      assert.strictEqual(preflightExecute(plan, decision, synced).ok, true);
      const r = preflightExecute(plan, decision, stripped);
      assert.strictEqual(r.ok, false);
      if (!r.ok) {
        assert(r.blocked.entries.some(e => e.message.includes('不一致')));
      }
    },
  },
  {
    name: 'syncDecisionAdaptersIntoContext 以 decision 为准覆盖 context',
    run: () => {
      const plan = minimalPlan();
      const decision = projectDecision(plan, [], ['cursor']);
      const synced = syncDecisionAdaptersIntoContext(decision, {
        materializedAdapters: ['claude'],
        configWritePayload: { materialized_adapters: ['claude'] },
      });
      assert.deepStrictEqual(synced.materializedAdapters, ['cursor']);
      assert.deepStrictEqual(
        (synced.configWritePayload as { materialized_adapters?: string[] })?.materialized_adapters,
        ['cursor'],
      );
    },
  },
  {
    name: 'CLI --emit-staging-template 缺 context 文件可输出待补全模板',
    run: () => {
      const root = mkTmp();
      const missingCtx = path.join(root, 'no-context-yet.json');
      const r = runInitOrchestrateCli([
        '--scope',
        'project',
        '--project-root',
        root,
        '--emit-staging-template',
        '--context-file',
        missingCtx,
      ]);
      assert.strictEqual(r.status, 0, r.stderr || r.stdout);
      const parsed = JSON.parse(r.stdout) as {
        decision: { materialized_adapters: string[] };
      };
      assert.deepStrictEqual(parsed.decision.materialized_adapters, []);
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'CLI --execute 读 decision/context 文件 adapter 冲突 exit 1 且零写盘',
    run: () => {
      const root = mkTmp();
      const staging = path.join(root, 'staging');
      fs.mkdirSync(staging, { recursive: true });
      const plan = probeInitTaskPlan({ projectRoot: root, scope: 'project' });
      const decisionPath = path.join(staging, 'decision.json');
      const contextPath = path.join(staging, 'context.json');
      fs.writeFileSync(
        decisionPath,
        JSON.stringify(
          {
            schema_version: '1.0',
            scope: 'project',
            decision_mode: 'smart',
            plan_generated_at: plan.generated_at,
            materialized_adapters: ['claude'],
            tasks: plan.tasks
              .filter(t => t.id === 'write-architecture' || t.skippable)
              .slice(0, 3)
              .map(t => ({ task_id: t.id, action: 'skip' as const })),
          },
          null,
          2,
        ),
      );
      fs.writeFileSync(
        contextPath,
        JSON.stringify({ materializedAdapters: ['cursor'] }, null, 2),
      );
      const gitignore = path.join(root, '.gitignore');
      const r = runInitOrchestrateCli([
        '--scope',
        'project',
        '--project-root',
        root,
        '--execute',
        '--decision-file',
        decisionPath,
        '--context-file',
        contextPath,
      ]);
      assert.notStrictEqual(r.status, 0);
      assert(r.stdout.includes('不一致') || r.stderr.includes('不一致'));
      assert(!fs.existsSync(gitignore));
      fs.rmSync(root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    },
  },
  {
    name: 'CLI --emit-staging-template --materialized-adapters 含 2 项 materialize-adapter 任务',
    run: () => {
      const root = mkTmp();
      const r = runInitOrchestrateCli([
        '--scope',
        'project',
        '--project-root',
        root,
        '--emit-staging-template',
        '--materialized-adapters',
        'claude,generic',
      ]);
      assert.strictEqual(r.status, 0, r.stderr || r.stdout);
      const parsed = JSON.parse(r.stdout) as {
        decision: { materialized_adapters: string[]; tasks: Array<{ task_id: string }> };
      };
      assert.deepStrictEqual(parsed.decision.materialized_adapters, ['claude', 'generic']);
      const materializeTasks = parsed.decision.tasks.filter(t =>
        t.task_id.startsWith('materialize-adapter:'),
      );
      assert.strictEqual(materializeTasks.length, 2);
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'CLI emit context 与 --materialized-adapters 不一致 exit 1',
    run: () => {
      const root = mkTmp();
      const contextPath = path.join(root, 'context.json');
      fs.writeFileSync(
        contextPath,
        JSON.stringify({ materializedAdapters: ['cursor'] }, null, 2),
      );
      const r = runInitOrchestrateCli([
        '--scope',
        'project',
        '--project-root',
        root,
        '--emit-staging-template',
        '--context-file',
        contextPath,
        '--materialized-adapters',
        'claude,generic',
      ]);
      assert.notStrictEqual(r.status, 0);
      assert(r.stderr.includes('不一致') || r.stdout.includes('不一致'));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'CLI emit context 与 --materialized-adapters 一致时 CLI 为 SSOT',
    run: () => {
      const root = mkTmp();
      const contextPath = path.join(root, 'context.json');
      fs.writeFileSync(
        contextPath,
        JSON.stringify({ materializedAdapters: ['claude', 'generic'] }, null, 2),
      );
      const r = runInitOrchestrateCli([
        '--scope',
        'project',
        '--project-root',
        root,
        '--emit-staging-template',
        '--context-file',
        contextPath,
        '--materialized-adapters',
        'claude,generic',
      ]);
      assert.strictEqual(r.status, 0, r.stderr || r.stdout);
      const parsed = JSON.parse(r.stdout) as {
        decision: { materialized_adapters: string[]; tasks: Array<{ task_id: string }> };
      };
      assert.deepStrictEqual(parsed.decision.materialized_adapters, ['claude', 'generic']);
      assert.strictEqual(
        parsed.decision.tasks.filter(t => t.task_id.startsWith('materialize-adapter:')).length,
        2,
      );
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'CLI --execute --materialized-adapters 自动改道并以新清单完成 UPDATE 物化',
    run: () => {
      const root = mkTmp();
      fs.writeFileSync(
        path.join(root, 'framework.config.json'),
        JSON.stringify(
          {
            schema_version: '1.1',
            project_name: 'auto-smart-test',
            project_profile: { name: 'hmos-app', sub_variant: 'app' },
            materialized_adapters: ['claude', 'generic'],
            architecture: {
              outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
              module_inner_layers: ['shared'],
              inner_dependency_direction: 'upward',
              cross_module_exports_file: 'index.ets',
            },
          },
          null,
          2,
        ),
      );
      fs.mkdirSync(path.join(root, 'doc', 'features'), { recursive: true });
      fs.writeFileSync(path.join(root, 'doc', 'architecture.md'), '# Arch\n');
      fs.writeFileSync(path.join(root, 'doc', 'module-catalog.yaml'), 'modules: []\n');
      fs.writeFileSync(path.join(root, 'doc', 'glossary.yaml'), 'terms: []\n');
      fs.writeFileSync(path.join(root, 'doc', 'glossary-seed.txt'), 'seed\n');
      const r = runInitOrchestrateCli([
        '--scope',
        'project',
        '--project-root',
        root,
        '--execute',
        '--materialized-adapters',
        'claude,generic,deepseek-harness',
      ]);
      assert.notStrictEqual(r.status, null, r.stderr || r.stdout);
      assert(
        r.stderr.includes('自动启用 smart-auto'),
        '应输出自动改道 advisory',
      );
      assert(
        !r.stderr.includes('须配合 --decision-file 或 --smart-auto'),
        '不应输出参数校验拒绝',
      );
      assert(
        r.stdout.includes('executed') || r.stdout.includes('skipped'),
        '应产出执行摘要（自动改道后实际进入 execute 路径）',
      );
      assert(r.stdout.includes('run_log:'), 'stdout 摘要应包含 run_log 路径');
      assert(r.stdout.includes('summary:'), 'stdout 摘要应包含 summary 路径');
      assert(
        r.stdout.includes('external_staging: 未创建'),
        'smart-auto 摘要应说明未创建外部 staging',
      );
      assert(!r.stdout.includes('materialized_adapters 不一致'), r.stdout);
      assert.deepStrictEqual(
        JSON.parse(fs.readFileSync(path.join(root, 'framework.config.json'), 'utf8')).materialized_adapters,
        ['claude', 'generic', 'deepseek-harness'],
      );
      assert(fs.existsSync(path.join(root, '.dsh/skills/goal-mode/SKILL.md')), '新增 adapter 必须真正物化');
      fs.rmSync(root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    },
  },
  {
    name: 'CLI --execute --materialized-adapters + --context-file 无 --smart-auto 仍报错 exit 1',
    run: () => {
      const root = mkTmp();
      const staging = path.join(root, 'staging');
      fs.mkdirSync(staging, { recursive: true });
      const contextPath = path.join(staging, 'context.json');
      fs.writeFileSync(contextPath, JSON.stringify({}, null, 2));
      const r = runInitOrchestrateCli([
        '--scope',
        'project',
        '--project-root',
        root,
        '--execute',
        '--materialized-adapters',
        'claude,generic',
        '--context-file',
        contextPath,
      ]);
      assert.notStrictEqual(r.status, 0, 'should exit 1 when --context-file present without --smart-auto');
      assert(
        r.stderr.includes('须配合 --decision-file 或 --smart-auto'),
        '应输出标准报错提示',
      );
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'CLI --decision-file 相对路径 reject exit 1',
    run: () => {
      const root = mkTmp();
      const r = runInitOrchestrateCli([
        '--scope',
        'project',
        '--project-root',
        root,
        '--execute',
        '--decision-file',
        './relative-decision.json',
        '--context-file',
        path.join(root, 'context.json'),
      ]);
      assert.notStrictEqual(r.status, 0);
      assert(r.stderr.includes('须为绝对路径'), r.stderr);
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'CLI --context-file 相对路径 reject exit 1',
    run: () => {
      const root = mkTmp();
      const r = runInitOrchestrateCli([
        '--scope',
        'project',
        '--project-root',
        root,
        '--execute',
        '--decision-file',
        path.join(root, 'decision.json'),
        '--context-file',
        './relative-context.json',
      ]);
      assert.notStrictEqual(r.status, 0);
      assert(r.stderr.includes('须为绝对路径'), r.stderr);
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'CLI --decision-file harness 根内绝对路径 reject exit 1',
    run: () => {
      const root = mkTmp();
      const badDecision = path.join(HARNESS_ROOT, 'decision.json');
      const r = runInitOrchestrateCli([
        '--scope',
        'project',
        '--project-root',
        root,
        '--execute',
        '--decision-file',
        badDecision,
        '--context-file',
        path.join(root, 'context.json'),
      ]);
      assert.notStrictEqual(r.status, 0);
      assert(r.stderr.includes('不得落在 framework/harness 内'), r.stderr);
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'CLI --context-file harness 根内绝对路径 reject exit 1',
    run: () => {
      const root = mkTmp();
      const badContext = path.join(HARNESS_ROOT, 'context.json');
      const r = runInitOrchestrateCli([
        '--scope',
        'project',
        '--project-root',
        root,
        '--execute',
        '--decision-file',
        path.join(root, 'decision.json'),
        '--context-file',
        badContext,
      ]);
      assert.notStrictEqual(r.status, 0);
      assert(r.stderr.includes('不得落在 framework/harness 内'), r.stderr);
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'CLI --decision-file harness 兄弟目录绝对路径不误伤',
    run: () => {
      const root = mkTmp();
      const siblingDir = path.join(path.dirname(HARNESS_ROOT), `${path.basename(HARNESS_ROOT)}-sibling-guard`);
      fs.mkdirSync(siblingDir, { recursive: true });
      const siblingDecision = path.join(siblingDir, 'decision.json');
      fs.writeFileSync(siblingDecision, '{}');
      try {
        const r = runInitOrchestrateCli([
          '--scope',
          'project',
          '--project-root',
          root,
          '--emit-staging-template',
          '--decision-file',
          siblingDecision,
        ]);
        assert(
          !r.stderr.includes('不得落在 framework/harness 内'),
          'sibling path must not be treated as inside harness',
        );
      } finally {
        fs.rmSync(siblingDir, { recursive: true, force: true });
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'CLI --decision-file 非 tmpdir 绝对路径仅 warning 不阻断 emit',
    run: () => {
      const root = mkTmp();
      const outsideTmp = path.join(path.dirname(HARNESS_ROOT), 'staging-guard-outside-tmp.json');
      fs.writeFileSync(outsideTmp, '{}');
      try {
        const r = runInitOrchestrateCli([
          '--scope',
          'project',
          '--project-root',
          root,
          '--emit-staging-template',
          '--decision-file',
          outsideTmp,
        ]);
        assert.strictEqual(r.status, 0, r.stderr || r.stdout);
        assert(r.stderr.includes('warning'), r.stderr);
        assert(r.stderr.includes('不在系统临时目录'), r.stderr);
      } finally {
        fs.unlinkSync(outsideTmp);
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
];

export function runAll(): UnitCaseResult[] {
  return cases.map(c => {
    const endUnitCase = beginUnitCase(c.name);
    if (!endUnitCase) return discoveryResult(c.name);
    try {
      c.run();
      return { name: c.name, ok: true };
    } catch (err) {
      return { name: c.name, ok: false, error: (err as Error).stack ?? (err as Error).message };
    } finally { endUnitCase(); }
  });
}
