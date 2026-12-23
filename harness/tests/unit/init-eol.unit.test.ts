import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
// ============================================================================
// init-eol.unit.test.ts — framework-init 文本模板 EOL 去噪回归
// ============================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { __testing } from '../../scripts/check-init';
import { renderEntry } from '../../scripts/utils/managed-entry';
import { legacyRenderEnvToTemplateVars } from '../../scripts/utils/template-renderer';

export interface UnitCaseResult {
  name: string;
  ok: boolean;
  error?: string;
}

const FRAMEWORK_ROOT = path.resolve(__dirname, '..', '..', '..');

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function assertEq<T>(actual: T, expected: T, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(`${label}\n    expected: ${e}\n    actual:   ${a}`);
  }
}

function toCrLf(text: string): string {
  return __testing.normalizeEol(text).replace(/\n/g, '\r\n');
}

function withOppositeEol(text: string): string {
  const normalized = __testing.normalizeEol(text);
  return text.includes('\r\n') ? normalized : toCrLf(text);
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf-8');
}

function writeConfig(root: string): void {
  writeFile(
    path.join(root, 'framework.config.json'),
    JSON.stringify({
      schema_version: '1.0.0',
      project_name: 'init-eol-unit',
      project_type: 'app',
      agent_adapter: 'claude',
      architecture: {
        outer_layers: [{
          id: '01-Product',
          name: 'Product',
          order: 1,
          can_depend_on: [],
          intra_layer_deps: 'forbid',
        }],
        module_inner_layers: ['shared', 'data', 'domain', 'presentation'],
        inner_dependency_direction: 'upward',
        cross_module_exports_file: 'index.ets',
      },
      paths: {
        features_dir: 'doc/features',
        module_catalog: 'doc/module-catalog.yaml',
        glossary: 'doc/glossary.yaml',
        glossary_seed: 'doc/glossary-seed.txt',
        architecture_md: 'doc/architecture.md',
      },
      toolchain: {
        devEcoStudio: {
          installPath: '',
          hvigorBin: '',
        },
      },
    }, null, 2),
  );
}

function withTmpProject<T>(fn: (root: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'init-eol-'));
  try {
    writeConfig(dir);
    return fn(dir);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function makeInspectorEnv(root: string) {
  const adapter = __testing.loadAdapter('claude');
  const cfg = __testing.loadRawFrameworkConfig(root);
  return {
    projectRoot: root,
    cfg,
    adapter,
    renderEnv: __testing.buildRenderEnv(cfg, adapter),
  };
}

interface Case { name: string; run: () => void; }

const cases: Case[] = [
  {
    name: 'init eol: adapter templates 仅 CRLF/LF 不同 → EMPTY',
    run: () => withTmpProject(root => {
      const adapter = __testing.loadAdapter('claude');
      for (const f of adapter.templateFiles) {
        const template = fs.readFileSync(path.join(FRAMEWORK_ROOT, f.templateRel), 'utf-8');
        writeFile(path.join(root, f.targetRel), withOppositeEol(template));
      }

      const rows = __testing.inspect03(makeInspectorEnv(root));
      assertEq(rows.length, 1, 'EOL-only 应聚合为一行');
      const inspection = rows[0]!;
      assertEq(inspection.status, 'EMPTY', 'adapter templates 仅 EOL 差异不应进入 POPULATED');
      assertEq(inspection.planned_strategy, '保留现有文件（不重写）', 'EOL-only adapter templates 不应触发重拷贝');
      assert(inspection.diagnosis.includes('仅换行符不同'), '诊断应说明 EOL-only 已忽略');
    }),
  },
  {
    name: 'init eol: 仅 settings Hook 注册表换行符不同 → 说明并保留原文件',
    run: () => withTmpProject(root => {
      const env = makeInspectorEnv(root);
      const target = '.claude/settings.json';
      for (const f of env.adapter.templateFiles) {
        const template = fs.readFileSync(path.join(FRAMEWORK_ROOT, f.templateRel), 'utf-8');
        writeFile(path.join(root, f.targetRel), f.targetRel === target ? withOppositeEol(template) : template);
      }
      const rows = __testing.inspect03(env);
      assertEq(rows.length, 1, '仅 settings 的 EOL 差异应聚合为一行');
      assertEq(rows[0]?.status, 'EMPTY', 'settings 的 EOL 差异不应触发更新');
      assert(rows[0]?.diagnosis.includes('1 个仅换行符不同，已忽略') === true, '诊断应说明 settings 的 EOL-only 已忽略');
      const file = path.join(root, target);
      const before = fs.readFileSync(file);
      const result = __testing.applyInitMechanismSync(root, env.adapter, { includeTargets: new Set([target]) });
      assertEq(result.results, [{ targetRel: target, effect: 'unchanged' }], 'UPDATE 应保留已对齐的 settings');
      assert(fs.readFileSync(file).equals(before), 'settings 应逐字节保留');
    }),
  },
  {
    name: 'init eol: adapter templates 内容真实不同 → POPULATED',
    run: () => withTmpProject(root => {
      const adapter = __testing.loadAdapter('claude');
      for (const f of adapter.templateFiles) {
        const template = fs.readFileSync(path.join(FRAMEWORK_ROOT, f.templateRel), 'utf-8');
        const content = f.targetRel.endsWith('coding.md')
          ? `${withOppositeEol(template)}\r\nreal content drift\r\n`
          : withOppositeEol(template);
        writeFile(path.join(root, f.targetRel), content);
      }

      const rows = __testing.inspect03(makeInspectorEnv(root));
      const drift = rows.find(r => r.diff_summary?.includes('real content drift'));
      assertEq(drift?.status, 'POPULATED', '真实内容差异仍必须进入 POPULATED');
      assert(drift?.diff_summary != null, 'diff_summary 不能为空');
    }),
  },
  {
    name: 'init eol: rendered entry markdown 仅 CRLF/LF 不同 → EMPTY',
    run: () => withTmpProject(root => {
      const env = makeInspectorEnv(root);
      const template = fs.readFileSync(path.join(FRAMEWORK_ROOT, 'templates/AGENTS.md.template'), 'utf-8');
      const rendered = renderEntry(template, legacyRenderEnvToTemplateVars(env.renderEnv!));
      writeFile(path.join(root, 'CLAUDE.md'), withOppositeEol(rendered));

      const inspection = __testing.inspect02(env);
      assertEq(inspection.status, 'EMPTY', 'entry file 仅 EOL 差异不应要求用户确认');
      assertEq(inspection.planned_strategy, '保留现有文件（不重写）', 'EOL-only entry file 不应触发重写');
      assert(inspection.diagnosis.includes('仅换行符不同'), '诊断应说明 entry file EOL-only 已忽略');
    }),
  },
  {
    name: 'init eol: rendered architecture skeleton 仅 CRLF/LF 不同 → EMPTY',
    run: () => withTmpProject(root => {
      const env = makeInspectorEnv(root);
      const { tplAbs } = __testing.resolveArchitectureSkeletonSource('hmos-app');
      const template = fs.readFileSync(tplAbs, 'utf-8');
      const rendered = __testing.renderTemplate(template, env.renderEnv!);
      writeFile(path.join(root, 'doc/architecture.md'), withOppositeEol(rendered));

      const inspection = __testing.inspect04(env);
      assertEq(inspection.status, 'EMPTY', 'architecture skeleton 仅 EOL 差异不应进入 POPULATED');
      assertEq(inspection.planned_strategy, '保留现有文件（不重写）', 'EOL-only architecture 不应触发重写');
    }),
  },
  {
    name: 'init eol: glossary seed 仅 CRLF/LF 不同 → EMPTY',
    run: () => withTmpProject(root => {
      const template = fs.readFileSync(
        path.join(FRAMEWORK_ROOT, 'skills/project/framework-init/templates/glossary-seed.skeleton.txt'),
        'utf-8',
      );
      writeFile(path.join(root, 'doc/glossary-seed.txt'), withOppositeEol(template));

      const inspection = __testing.inspect07(makeInspectorEnv(root));
      assertEq(inspection.status, 'EMPTY', 'glossary seed 仅 EOL 差异不应进入 POPULATED');
    }),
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
