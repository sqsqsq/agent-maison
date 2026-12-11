import { runUnitCases } from '../utils/unit-cases';
// ============================================================================
// workflow-loader.unit.test.ts — workflow YAML 解析与 DAG / scope 语义
// ============================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  loadWorkflowSpec,
  workflowForExistingRun,
  resolveWorkflowSpec,
  listWorkflowPhases,
  isPhaseGlobalInWorkflow,
  workflowPhaseIdSet,
} from '../../workflow-loader';

export interface UnitCaseResult {
  name: string;
  ok: boolean;
  error?: string;
}

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

/** framework/ 目录（本文件位于 framework/harness/tests/unit） */
const FRAMEWORK_ROOT = path.resolve(__dirname, '..', '..', '..');

interface Case {
  name: string;
  run: () => void;
}

const cases: Case[] = [
  { name: 'new default excludes retired phases; old runs retain their built-in protocol', run() {
    const modern = loadWorkflowSpec(FRAMEWORK_ROOT, 'obligation-driven');
    assert(modern.schema_version === '1.2', 'modern schema');
    assert(!modern.artifacts.some(a => ['change','exit'].includes(a.id)), 'retired phase exposed');
    const legacy = workflowForExistingRun(modern, {}, FRAMEWORK_ROOT);
    assert(legacy.schema_version === '1.1' && legacy.artifacts.some(a => a.id === 'testing'), 'legacy definition missing');
    assert(workflowForExistingRun(modern, { execution_scope: null }, FRAMEWORK_ROOT) === modern, 'corrupt new field downgraded');
  } },
  {
    name: 'spec-driven retains the four supported delivery methods',
    run: () => {
      const spec = loadWorkflowSpec(FRAMEWORK_ROOT, 'spec-driven');
      assert(spec.schema_version === '1.1', 'schema_version');
      assert(spec.name === 'spec-driven', 'name');
      assert(JSON.stringify(spec.auto_chain) === JSON.stringify(['coding', 'review', 'ut', 'testing']), 'retained capability order');
    },
  },
  {
    name: 'spec-driven exposes current capabilities and removes retired stages',
    run: () => {
      const spec = loadWorkflowSpec(FRAMEWORK_ROOT, 'spec-driven');
      const ids = workflowPhaseIdSet(spec);
      assert(['coding', 'review', 'ut', 'testing', 'init', 'extensions', 'module-graph'].every(id => ids.has(id)), 'missing ids');
      assert(['spec', 'plan', 'change', 'exit'].every(id => !ids.has(id)), 'retired stages must be absent');
    },
  },
  {
    name: 'isPhaseGlobalInWorkflow separates project checks and delivery methods',
    run: () => {
      const spec = loadWorkflowSpec(FRAMEWORK_ROOT, 'spec-driven');
      assert(isPhaseGlobalInWorkflow(spec, 'init'), 'init global');
      assert(isPhaseGlobalInWorkflow(spec, 'docs'), 'docs global');
      assert(isPhaseGlobalInWorkflow(spec, 'extensions'), 'extensions global');
      assert(!isPhaseGlobalInWorkflow(spec, 'coding'), 'coding not global');
    },
  },
  {
    name: 'workflow enumeration retains every current global and request check exactly once',
    run: () => {
      const spec = loadWorkflowSpec(FRAMEWORK_ROOT, 'spec-driven');
      const order = listWorkflowPhases(spec);
      assert(JSON.stringify([...order].sort()) === JSON.stringify(spec.artifacts.map(artifact => artifact.id).sort()), JSON.stringify(order));
    },
  },
  {
    name: 'resolveWorkflowSpec: 默认回落 obligation-driven',
    run: () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-resolve-'));
      fs.mkdirSync(path.join(dir, 'framework', 'workflows'), { recursive: true });
      fs.copyFileSync(
        path.join(FRAMEWORK_ROOT, 'workflows', 'obligation-driven.workflow.yaml'),
        path.join(dir, 'framework', 'workflows', 'obligation-driven.workflow.yaml'),
      );
      const spec = resolveWorkflowSpec(dir, {});
      assert(spec.name === 'obligation-driven', 'fallback name');
    },
  },
  {
    name: '非法 workflow（DAG 环）→ listWorkflowPhases 抛错',
    run: () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-cycle-'));
      const wfDir = path.join(dir, 'framework', 'workflows');
      fs.mkdirSync(wfDir, { recursive: true });
      const cyclic = [
        'schema_version: "1.0"',
        'name: cyclic',
        'artifacts:',
        '  - id: a',
        '    scope: global',
        '    requires: [c]',
        '  - id: b',
        '    scope: global',
        '    requires: [a]',
        '  - id: c',
        '    scope: global',
        '    requires: [b]',
      ].join('\n');
      fs.writeFileSync(path.join(wfDir, 'cyclic.workflow.yaml'), cyclic, 'utf-8');
      let threw = false;
      try {
        loadWorkflowSpec(path.join(dir, 'framework'), 'cyclic');
      } catch {
        threw = true;
      }
      assert(threw, 'expected loadWorkflowSpec to throw on cycle');
    },
  },
];

export function runAll(): UnitCaseResult[] {
  return runUnitCases(cases);
}
