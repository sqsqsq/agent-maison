import * as YAML from 'yaml';
import { putPlugin } from './extension-test-fixture';
import { runUnitCasesAsync } from '../utils/unit-cases';
/**
 * plan a7c3e9d2 t3：goal 作者 prompt 注入 extension knowledge 索引。
 *  t2 buildPhasePrompt 注入位与读取指令（formatter 本身由 extension-runtime 套件覆盖）
 *  t3 manifest → 注入的 invoke 实收 prompt 的送达接线（主断言在 invoke 回调内）
 *  t4 manifest 非法：warn、不注入、invoke 仍发生  t5 extensionInputsForPhase 三态顺序
 */
import assert from 'assert';
import { createHash } from 'node:crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { mock } from 'node:test';
import type { UnitCaseResult } from '../run-unit';
import type { GoalManifest } from '../../scripts/utils/goal-manifest';
import {
  __testing_resetGoalRunnerSeams,
  __testing_setInvokeAgent,
  buildPhasePrompt,
  extensionInputsForPhase,
} from '../../scripts/goal-runner';
import { setupMinimalHost } from '../utils/existing-goal-delivery-fixture';
import { GoalPhaseRuntime } from '../../scripts/goal-phase-runtime';
import { prepareInitialDesignRun } from '../../scripts/utils/initial-design-delivery';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { clearFrameworkConfigCache } from '../../config';
import { withRuntimeTest } from '../utils/runtime-test-control';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import { readExecutionRequestOriginal } from '../../scripts/utils/session-execution-handoff';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { releaseLock, tryAcquireLock } from '../../scripts/utils/goal-run-lock';
import { workUnitMayWritePath } from '../../scripts/utils/repair-responsibility';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const READ_INSTRUCTION =
  "Before writing this phase's artifacts, read the knowledge inputs below that apply to this phase.";
const UNIT_READ_INSTRUCTION =
  "Before writing this work unit's artifacts, read the knowledge inputs below that apply to this work unit.";

const MINIMAL_MANIFEST: GoalManifest = {
  schema_version: '1.0',
  start_phase: 'spec',
  end_phase: 'spec',
  feature: 'demo-feature',
  requirement: 'test req',
  adapter: 'cursor',
  budget: {
    max_retries_per_phase: 2,
    max_total_turns: 30,
    wall_clock_minutes: 480,
    max_transient_api_retries: 3,
  },
  dependency_policy: {
    deferrable_blocking_classes: ['externalBlocked'],
    deferrable_failure_kinds: ['device_blocked'],
    propagate_to_downstream: true,
  },
  unattended: {
    write_mode: 'workspace-write',
    approval_mode: 'never',
    timeout_seconds: 3600,
  },
  run_id: '20260101T000000Z',
  report_dir: 'doc/features/demo-feature/goal-runs/20260101T000000Z',
  created_at: '2026-01-01T00:00:00.000Z',
};

function captureWarn(): { warns: string[]; restore: () => void } {
  const warns: string[] = [];
  const prev = console.warn;
  console.warn = (...args: unknown[]) => {
    warns.push(args.map(String).join(' '));
  };
  return { warns, restore: () => { console.warn = prev; } };
}

/** Drive the current construction loop through its actual signed author transport. */
async function driveWorkUnit(
  feature: string,
  extFiles: Record<string, string>,
  beforeAuthorSignature?: (root: string, prompt: string) => void,
) {
  const root = setupMinimalHost(feature);
  const requirement = '作者前置输入送达测试：更新 Demo 中的显示结果。';
  const original = 'doc/requirement.md';
  const priorTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
  const previousExpectations = observations.readIndependentRequestExpectations;
  const warn = captureWarn();
  const prompts: string[] = [];
  const write = fs.writeFileSync;
  const observePrompt = beforeAuthorSignature ? mock.method(require('fs') as typeof fs, 'writeFileSync', (...args: Parameters<typeof write>) => {
    write(...args);
    const [file, data] = args;
    if (typeof file === 'string' && path.basename(file) === 'prompt.md' && file.includes('work-unit-author')) {
      beforeAuthorSignature(root, String(data));
    }
  }) : undefined;
  let received = false;
  try {
    const config = path.join(root, 'framework.config.json');
    write(config, JSON.stringify({ ...JSON.parse(fs.readFileSync(config, 'utf8')), active_workflow: 'obligation-driven',
      project_profile: { name: 'hmos-app' },
      architecture: { outer_layers: [{ id: 'src', can_depend_on: [] }], module_inner_layers: ['shared'] } }));
    for (const [file, body] of Object.entries({ [original]: requirement, 'src/demo/value.ts': 'export const value = 1;\n', ...extFiles })) {
      const absolute = path.join(root, file);
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      write(absolute, body);
    }
    clearFrameworkConfigCache();
    process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(root, 'trust-cp');
    const { manifest, runDir } = prepareInitialDesignRun({ projectRoot: root, frameworkRoot: REPO_ROOT, feature, adapter: 'cursor',
      requirement, requirementSourceFiles: [original], requestedPhases: [] });
    const runId = manifest.run_id;
    const ledger = path.join(runDir, 'events.jsonl');
    const control = ensureRunControl(runDir, runId);
    const owner = casAcquireRunOwner(runDir, runId, control.current_epoch, { kind: 'process', owner_id: 'native-author-driver', pid: process.pid });
    assert(owner.ok);
    Object.assign(observations, { readIndependentRequestExpectations: () => ({
      items: [{ source_ref: original, initial_state: '已有 Demo', action: '打开结果页',
        expected_result: '显示更新后的数值', close_condition: '检查结果页上的数值' }],
      interpretations: [], sources: [], invokeId: 'source-proof', providerSessionId: 'independent-source',
    }) });
    const emit = (event: Record<string, unknown>): void => fs.appendFileSync(ledger, JSON.stringify({ ...event,
      ts: new Date().toISOString(), run_id: runId, owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch }) + '\n');
    __testing_setInvokeAgent(async (plan, _cwd, transport) => {
      assert.equal(transport?.extraEnv?.MAISON_GOAL_ATTEMPT_PHASE, 'work-unit-author');
      assert.equal(prompts.length, 0, 'fixture should reach the actual native author only once');
      prompts.push(plan.stdin ?? plan.argv.join('\n'));
      return { exitCode: 1, stdout: '', stderr: 'controlled author paused before any action', command: plan.label };
    });
    try {
      emit({ type: 'run_start' });
      const result = await withRuntimeTest({ root }, () => new GoalPhaseRuntime().constructWorkUnit(manifest, root, REPO_ROOT, owner.token, emit));
      const events = loadAuthoritativeEvents(ledger);
      const starts = events.filter(event => event.type === 'agent_invoke_start');
      const start = starts[0];
      const issued = start?.invoke_id ? readExecutionRequestOriginal(runDir, start.invoke_id, events) : null;
      received = true;
      return { result, prompts, warns: warn.warns, root, issued, events, starts };
    } finally { releaseRunOwner(runDir, owner.token); }
  } finally {
    observePrompt?.mock.restore();
    Object.assign(observations, { readIndependentRequestExpectations: previousExpectations });
    __testing_resetGoalRunnerSeams();
    clearFrameworkConfigCache();
    if (priorTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
    else process.env.MAISON_GOAL_CHECKPOINT_DIR = priorTrust;
    warn.restore();
    if (!received) fs.rmSync(root, { recursive: true, force: true });
  }
}


const authorAt = 'feature.before_phase_work@1';
const knowledge = (ref: string, phase = 'coding') => ({ at: authorAt, kind: 'knowledge', ref, phase, enabled_by_default: true });
function pluginFixture(id: string, bindings: Record<string, unknown>, files: Record<string, string>, skills: string[] = []): Record<string, string> {
  return {
    'doc/extensions/manifest.yaml': YAML.stringify({ schema_version: '2.0', kind: 'host', plugins: {
      [id]: { source: id, enabled: true, bindings: Object.fromEntries(Object.keys(bindings).map(binding => [binding, true])), files: {} },
    } }),
    [`doc/extensions/${id}/manifest.yaml`]: YAML.stringify({ schema_version: '2.0', kind: 'plugin', name: id, version: '1.0.0', bindings,
      provides: { skills: Object.fromEntries(skills.map(skill => [skill, `skills/${skill}/SKILL.md`])) } }),
    ...Object.fromEntries(Object.entries(files).map(([name, data]) => [`doc/extensions/${id}/${name}`, data])),
  };
}

const cases: Array<{ name: string; run: () => Promise<void> }> = [
  {
    name: 'the current work unit waits for extension management, rebuilds stale material, and signs automatically in the same run',
    run: async () => {
      const feature = 'author-extension-race';
      const body = '竞态夹具的旧知识正文';
      let oldPrompts = 0;
      let managementCompletedAt: number | undefined;
      let managementError: unknown;
      const r = await driveWorkUnit(feature, {
        ...pluginFixture('guide', { read: knowledge('knowledge/guide.md') }, { 'knowledge/guide.md': body }),
        'framework/specs/instance-extension-manifest.schema.yaml':
          fs.readFileSync(path.join(REPO_ROOT, 'specs/instance-extension-manifest.schema.yaml'), 'utf8'),
      }, (root, prompt) => {
        if (!prompt.includes(body)) return;
        oldPrompts++;
        const file = path.join(root, 'doc/extensions/.manifest.lock');
        const lock = tryAcquireLock(file, {});
        assert(lock);
        setTimeout(() => {
          releaseLock(file, lock.ownerId);
          try {
            const closed = withExtensionWrite(root, REPO_ROOT, () => changeExtension('disable', {
              projectRoot: root, frameworkRoot: REPO_ROOT, ability: 'guide',
            }));
            assert.equal(closed.outcomes[0]?.state, 'disabled');
            assert.equal(closed.requestIds?.length ?? 0, 0);
            managementCompletedAt = Date.now();
          } catch (error) { managementError = error; }
        }, 400);
      });
      try {
        if (managementError) throw managementError;
        assert(managementCompletedAt);
        assert.equal(oldPrompts, 1, 'old material was assembled before management closed selection');
        assert.equal(r.prompts.length, 1);
        assert(!r.prompts[0].includes(body));
        assert.equal(r.starts.length, 1);
        const [start] = r.starts;
        assert(start?.handoff_request, 'direct transport must append the first original reference');
        assert(Date.parse(start.ts!) >= managementCompletedAt, 'the start must timestamp actual issuance after the lock releases');
        assert(!r.events.slice(0, r.events.indexOf(start)).some(event => event.type === 'phase_halt' || event.type === 'run_end'));
        const issued = r.issued;
        assert(issued && !issued.request.context.instruction?.includes(body));
        assert(!issued.request.context.workInput?.material.segments.some(segment => JSON.stringify(segment).includes('extension_feature_bindings')));
      } finally { fs.rmSync(r.root, { recursive: true, force: true }); }
    },
  },
  {
    name: 't2 buildPhasePrompt：extensionInputs 注入在 Skill absolute path 之后，读取指令先于索引；缺省不注入',
    run: async () => {
      const inputs = '## Instance extension inputs\n\n### Knowledge index\n\n- `doc/extensions/knowledge/spec-author.md`';
      const prompt = buildPhasePrompt(
        MINIMAL_MANIFEST, REPO_ROOT, 'spec', REPO_ROOT, [],
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        inputs,
      );
      const iSkill = prompt.indexOf('Skill absolute path:');
      const iInstr = prompt.indexOf(READ_INSTRUCTION);
      const iIndex = prompt.indexOf('## Instance extension inputs');
      assert(
        iSkill >= 0 && iInstr > iSkill && iIndex > iInstr,
        `顺序应为 skill 路径 < 读取指令 < 索引，实际 ${iSkill}/${iInstr}/${iIndex}`,
      );
      assert(prompt.includes('doc/extensions/knowledge/spec-author.md'));
      const clean = buildPhasePrompt(MINIMAL_MANIFEST, REPO_ROOT, 'spec', REPO_ROOT, []);
      assert(!clean.includes('Instance extension inputs') && !clean.includes(READ_INSTRUCTION), '缺省不注入');
    },
  },
  {
    name: 'current author receives applicable plugin knowledge and host glossary, including the exact path in the issued request',
    run: async () => {
      const feature = 'ext-author-inputs';
      const r = await driveWorkUnit(feature, {
        ...pluginFixture('author-guide', {
          guide: knowledge('knowledge/author.md'), unrelated: knowledge('knowledge/other.md', 'spec'),
        }, {
          'knowledge/author.md': '# 实现作者要求\n- 施工前必读\n',
          'knowledge/other.md': '# 仅供独立 spec 的 unrelated material',
        }),
        'doc/glossary.yaml': 'schema_version: "1.0"\nterms:\n  - term: 作者前置输入\n    canonical_module: Demo\n    aliases: [送达测试]\n    easily_confused_with: [{ term: 后置核对, module: Review, disambiguation: 动笔之前发现，不等价于完成审查 }]\n',
      });
      try {
        assert.equal(r.prompts.length, 1, JSON.stringify(r.result));
        const p = r.prompts[0];
        assert(p.includes(UNIT_READ_INSTRUCTION), '读取指令句须在单元作者实收 prompt 中');
        assert(p.includes('## Instance extension inputs') && p.includes('feature.before_phase_work@1'), '主干同款标题');
        assert(p.includes('doc/extensions/author-guide/knowledge/author.md'), '相对路径须在作者实收 prompt 中');
        assert(!p.includes('unrelated material') && !p.includes('knowledge/other.md'), 'a spec-only binding does not apply to the construction author');
        assert(p.includes('canonical_module') && p.includes('动笔之前发现，不等价于完成审查'), '原生术语候选与消歧也必须送达实际作者');
        assert(!r.warns.some(w => w.includes('作者前置输入诊断')), '合法 manifest 不得 warn');
        assert(r.issued);
        assert(r.issued.request.context.instruction?.includes('doc/extensions/author-guide/knowledge/author.md'));
      } finally {
        fs.rmSync(r.root, { recursive: true, force: true });
      }
    },
  },
  {
    name: '5247db24 the signed work-unit author receives knowledge and the selectable action resource with matching bytes',
    run: async () => {
      const feature = 'signed-feature-extensions';
      const r = await driveWorkUnit(feature, {
        ...pluginFixture('actual-feature-bindings', {
          facts: knowledge('knowledge/facts.md'),
          action: { at: authorAt, phase: 'coding', kind: 'action', ref: 'design-intake', enabled_by_default: true },
        }, { 'knowledge/facts.md': '# 当前作者的唯一验收材料', 'skills/design-intake/SKILL.md': '# 已安装动作' }, ['design-intake']),
      });
      try {
        assert(r.issued?.request.write_boundary);
        const boundary = r.issued.request.write_boundary;
        assert(r.prompts[0]?.includes('当前作者的唯一验收材料'));
        assert(r.prompts[0]?.includes('doc/extensions/actual-feature-bindings/skills/design-intake/SKILL.md'));
        assert(!r.prompts[0]?.includes('# 已安装动作'), 'the resource is selectable, not an executed or inlined action');
        assert(!r.events.some(event => event.type === 'harness_start'));
        const segments = r.issued?.request.context.workInput?.material.segments as Array<Record<string, unknown>> | undefined;
        const signed = segments?.find(segment => typeof segment === 'object' && 'extension_feature_bindings' in segment);
        const rows = signed?.extension_feature_bindings as Array<Record<string, unknown>>;
        assert.deepEqual(rows?.map(row => [row.ability, row.id, row.delivery, row.path]), [
          ['actual-feature-bindings', 'facts', 'inline', 'doc/extensions/actual-feature-bindings/knowledge/facts.md'],
          ['actual-feature-bindings', 'action', 'action', 'doc/extensions/actual-feature-bindings/skills/design-intake/SKILL.md'],
        ]);
        assert(rows.every(row => row.plugin_manifest === 'doc/extensions/actual-feature-bindings/manifest.yaml'
          && row.resource_sha256 === createHash('sha256').update(fs.readFileSync(path.join(r.root, String(row.path)))).digest('hex')));
        assert(workUnitMayWritePath(boundary, 'src/demo/value.ts'));
        assert(rows.every(row => !workUnitMayWritePath(boundary, String(row.path))));
      } finally {
        fs.rmSync(r.root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'the ordinary work-unit author still starts with no extensions or a preserved legacy layout',
    run: async () => {
      const r = await driveWorkUnit('ext-author-inputs-bad', {
        'doc/extensions/manifest.yaml': 'schema_version: "1.0"\nname: old\nprovides:\n  knowledge: [knowledge/old.md]\n',
        'doc/extensions/knowledge/old.md': '# 旧扩展正文',
      });
      let uninstalled: Awaited<ReturnType<typeof driveWorkUnit>> | undefined;
      try {
        uninstalled = await driveWorkUnit('ext-author-inputs-uninstalled', {});
        assert.equal(r.prompts.length, 1, JSON.stringify(r.result));
        assert.equal(uninstalled.prompts.length, 1, JSON.stringify(uninstalled.result));
        assert(!uninstalled.warns.some(w => w.includes('作者前置输入诊断')));
        assert(!r.prompts[0].includes('Instance extension inputs') && !r.prompts[0].includes('旧扩展正文'));
        assert.equal(fs.readFileSync(path.join(r.root, 'doc/extensions/knowledge/old.md'), 'utf8'), '# 旧扩展正文');
        assert(
          r.warns.some(w => w.includes('作者前置输入诊断') && w.includes('旧版扩展未加载')),
          `须 warn 并指向 --phase extensions，实际 warns=${JSON.stringify(r.warns)}`,
        );
      } finally {
        fs.rmSync(r.root, { recursive: true, force: true });
        if (uninstalled) fs.rmSync(uninstalled.root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 't5 extensionInputsForPhase 三态顺序：无 manifest 保留原生知识且静默；errors 出声（先于 manifestPath）；正常渲染',
    run: async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a7c3e9d2-'));
      fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({
        schema_version: '1.1',
        project_name: 'x',
        project_profile: { name: 'generic' },
        paths: { features_dir: 'doc/features' },
      }));
      const warn = captureWarn();
      try {
        clearFrameworkConfigCache();
        assert(!extensionInputsForPhase(root, 'spec').includes('Instance extension inputs'));
        assert.strictEqual(warn.warns.length, 0, '无 manifest 不出声');

        putPlugin(root, 'test', { declaration: { bindings: { guide: knowledge('knowledge/missing.md', 'spec') } } });
        clearFrameworkConfigCache();
        assert(!extensionInputsForPhase(root, 'spec').includes('Instance extension inputs'));
        assert(warn.warns.some(w => w.includes('extension_binding_invalid') && w.includes('作者前置输入诊断')), 'errors 须出声');

        putPlugin(root, 'test', { declaration: { bindings: { guide: knowledge('knowledge/plan-author.md', 'plan') } },
          files: { 'knowledge/plan-author.md': '# plan' } });
        clearFrameworkConfigCache();
        const out = extensionInputsForPhase(root, 'plan');
        assert(out.includes('## Instance extension inputs'), `正常渲染，实际=${out.slice(0, 60)}`);
        assert(out.includes('doc/extensions/test/knowledge/plan-author.md'));
      } finally {
        warn.restore();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
];

export async function runAll(): Promise<UnitCaseResult[]> {
  return runUnitCasesAsync(cases);
}

if (require.main === module) {
  void runAll().then((results) => {
    const failed = results.filter((r) => !r.ok);
    for (const r of results) {
      console.log(r.ok ? `PASS ${r.name}` : `FAIL ${r.name}: ${r.error}`);
    }
    process.exit(failed.length > 0 ? 1 : 0);
  });
}
