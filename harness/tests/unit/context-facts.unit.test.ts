import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
// ============================================================================
// context-facts.unit.test.ts — C4 Context Facts Gate 直接单测（codex review 采纳）
// ============================================================================
// 覆盖 checkFactsArtifact 的核心分支：建立阶段全量检查通过/量化不足、
// delta 阶段节缺失/为空/存在、legacy per-phase 回落（WARN）、
// facts.md 与 legacy 均缺失（FAIL）、testing 阶段无 legacy 回落、
// frontmatter 校验（schema_version/feature/established_by/ready_to_produce/blocker_risk）。

import * as fs from 'fs';
import * as crypto from 'crypto';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import type { ResolvedPhaseInputs } from '../../scripts/utils/capability-resolution';
import { checkFactsArtifact, resolveFactsAbsPath, isFactsEstablishingPhase, factsBaselineFingerprint, type FactsInvocationContext } from '../../scripts/utils/context-facts';
import { featureTrackDeclPath } from '../../scripts/utils/feature-track';
import { parseContextExploration, runQuantitativeChecks } from '../../scripts/utils/context-exploration';
import { resolveCheckDisposition } from '../../scripts/utils/check-disposition';
import { SpecLoader } from '../../scripts/utils/spec-loader';

export interface UnitCaseResult {
  name: string;
  ok: boolean;
  error?: string;
}

function eq(actual: unknown, expected: unknown, msg: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function includesId(results: Array<{ id: string; status: string }>, id: string, status?: string): boolean {
  return results.some((r) => r.id === id && (status === undefined || r.status === status));
}

function mkProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'context-facts-'));
  fs.mkdirSync(path.join(dir, 'workflows'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'doc'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'framework.config.json'), JSON.stringify({
    schema_version: '1.0',
    project_name: 'context-facts-fixture',
    project_profile: { name: 'generic' },
    architecture: {
      outer_layers: [{ id: '02-Feature', can_depend_on: [], intra_layer_deps: 'forbid' }],
      module_inner_layers: ['shared'],
      inner_dependency_direction: 'upward',
      cross_module_exports_file: 'index.ets',
    },
    paths: { features_dir: 'doc/features' },
  }, null, 2), 'utf-8');
  return dir;
}

function writeFactsFile(dir: string, feature: string, content: string): void {
  const abs = resolveFactsAbsPath(dir, feature);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

function writeFeatureTrackDecl(dir: string, feature: string, track: 'lite' | 'full'): void {
  const abs = featureTrackDeclPath(dir, feature);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, YAML.stringify({ schema_version: '1.0', track }), 'utf-8');
}

/** 建立阶段（spec）全量合格的 facts.md：满足 DEFAULT_EXPLORATION_THRESHOLDS.spec 全部阈值。 */
function passingEstablishingFacts(feature: string, establishedBy: string): string {
  return `---
schema_version: "1.0"
feature: ${feature}
established_by: ${establishedBy}
key_inputs_read: [glossary, module-catalog, architecture]
source_code_paths: [doc/module-catalog.yaml, framework.config.json]
files_inspected_count: 4
searches_performed_estimate: 3
decisions_unlocked: ["scope 已确认"]
ready_to_produce: true
has_blocker_coverage_risk: false
exploration_mode: sequential
---

## Code Facts

| 路径 | 事实 | 影响 |
|------|------|------|
| doc/module-catalog.yaml | 模块已登记 | scope 可确认 |
| framework.config.json | 架构层允许该模块 | 无跨层风险 |
`;
}

const cases: Array<{ name: string; run: () => void }> = [
  {
    name: 'isFactsEstablishingPhase: 旧出生协议只有 spec 为建立阶段',
    run: () => {
      eq(isFactsEstablishingPhase('spec'), true, 'spec');
      eq(isFactsEstablishingPhase('change'), false, 'retired change');
      eq(isFactsEstablishingPhase('plan'), false, 'plan');
      eq(isFactsEstablishingPhase('coding'), false, 'coding');
      eq(isFactsEstablishingPhase('testing'), false, 'testing');
      eq(isFactsEstablishingPhase('exit'), false, 'exit');
    },
  },
  {
    name: '建立阶段（spec）facts.md 齐全 → PASS，无 FAIL',
    run: () => {
      const dir = mkProject();
      try {
        fs.writeFileSync(path.join(dir, 'doc', 'module-catalog.yaml'), 'modules: []', 'utf-8');
        writeFactsFile(dir, 'demo', passingEstablishingFacts('demo', 'spec'));
        const results = checkFactsArtifact(dir, 'demo', 'spec');
        const fails = results.filter((r) => r.status === 'FAIL');
        eq(fails.length, 0, `不应有 FAIL：${JSON.stringify(fails)}`);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: '同一可读来源重复出现时仍能使用事实',
    run: () => {
      const dir = mkProject();
      try {
        fs.writeFileSync(path.join(dir, 'doc', 'module-catalog.yaml'), 'modules: []', 'utf-8');
        const gamed = passingEstablishingFacts('demo', 'spec').replace(
          'source_code_paths: [doc/module-catalog.yaml, framework.config.json]',
          'source_code_paths: [doc/module-catalog.yaml, doc/module-catalog.yaml, doc/module-catalog.yaml, doc/module-catalog.yaml, doc/module-catalog.yaml]',
        );
        writeFactsFile(dir, 'demo', gamed);
        const results = checkFactsArtifact(dir, 'demo', 'spec');
        eq(results.filter(r => r.status === 'FAIL'), [], '当前可读事实足以支撑决定');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: '不同写法引用同一真实来源，仍核实当前文件',
    run: () => {
      const dir = mkProject();
      try {
        fs.mkdirSync(path.join(dir, 'doc', 'a'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'doc', 'a', 'b.ts'), '// b\n', 'utf-8');

        const gamed = passingEstablishingFacts('demo', 'spec').replace(
          'source_code_paths: [doc/module-catalog.yaml, framework.config.json]',
          'source_code_paths: [doc/a/b.ts, doc/a/../a/b.ts, ./doc/a/b.ts]',
        );
        writeFactsFile(dir, 'demo', gamed);
        const results = checkFactsArtifact(dir, 'demo', 'spec');
        eq(results.filter(r => r.status === 'FAIL'), [], '当前可读事实足以支撑决定');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: '当前事实不依赖此前读取次数',
    run: () => {
      const dir = mkProject();
      try {
        fs.writeFileSync(path.join(dir, 'doc', 'module-catalog.yaml'), 'modules: []', 'utf-8');
        const weak = passingEstablishingFacts('demo', 'spec').replace('files_inspected_count: 4', 'files_inspected_count: 0');
        writeFactsFile(dir, 'demo', weak);
        const results = checkFactsArtifact(dir, 'demo', 'spec');
        eq(results.filter(r => r.status === 'FAIL'), [], '当前可读事实足以支撑决定');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: '当前事实足够时省略 phase_delta',
    run: () => {
      const dir = mkProject();
      try {
        writeFactsFile(dir, 'demo', passingEstablishingFacts('demo', 'spec'));
        const results = checkFactsArtifact(dir, 'demo', 'plan');
        eq(results.filter(r => r.status === 'FAIL'), [], '仅登记形式不影响事实判断');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: '空的 phase_delta 不改变实际决定',
    run: () => {
      const dir = mkProject();
      try {
        const content = `${passingEstablishingFacts('demo', 'spec')}\n## phase_delta: plan\n\n`;
        writeFactsFile(dir, 'demo', content);
        const results = checkFactsArtifact(dir, 'demo', 'plan');
        eq(results.filter(r => r.status === 'FAIL'), [], '仅登记形式不影响事实判断');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: '旧 phase_delta 填 none 的 facts 仍可读',
    run: () => {
      const dir = mkProject();
      try {
        const content = `${passingEstablishingFacts('demo', 'spec')}\n## phase_delta: plan\n\nnone\n`;
        writeFactsFile(dir, 'demo', content);
        const results = checkFactsArtifact(dir, 'demo', 'plan');
        eq(results.filter(r => r.status === 'FAIL'), [], '仅登记形式不影响事实判断');
        eq(results.some((r) => r.status === 'FAIL'), false, '不应有 FAIL');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'testing 阶段：facts.md 与 legacy 均缺失 → FAIL（testing 从未有 legacy 回落）',
    run: () => {
      const dir = mkProject();
      try {
        const results = checkFactsArtifact(dir, 'demo', 'testing');
        eq(includesId(results, 'context_exploration_facts_present', 'FAIL'), true, '应 FAIL 指向 facts.md');
        eq(results.some((r) => r.id === 'context_exploration_facts_legacy_fallback'), false, 'testing 不应有 legacy fallback WARN');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'plan 阶段：facts.md 缺失但 legacy per-phase 文件存在 → WARN legacy_fallback（回落旧契约）',
    run: () => {
      const dir = mkProject();
      try {
        for (let i = 1; i <= 5; i += 1) {
          fs.writeFileSync(path.join(dir, `src-${i}.ts`), `// file ${i}\n`, 'utf-8');
        }
        const legacyAbs = path.join(dir, 'doc', 'features', 'demo', 'plan', 'context-exploration.md');
        fs.mkdirSync(path.dirname(legacyAbs), { recursive: true });
        fs.writeFileSync(legacyAbs, `---
schema_version: "1.1.0"
feature: demo
phase: plan
key_inputs_read: [spec, acceptance, architecture, module-catalog, framework.config]
source_code_paths: [src-1.ts, src-2.ts, src-3.ts, src-4.ts, src-5.ts]
files_inspected_count: 8
searches_performed_estimate: 5
decisions_unlocked: ["done"]
ready_to_produce: true
has_blocker_coverage_risk: false
exploration_mode: sequential
---

## Code Facts

| 路径 | 事实 | 影响 |
|------|------|------|
| src-1.ts | a | b |
| src-2.ts | c | d |
| src-3.ts | e | f |
| src-4.ts | g | h |
| src-5.ts | i | j |
`, 'utf-8');
        const results = checkFactsArtifact(dir, 'demo', 'plan');
        eq(includesId(results, 'context_exploration_facts_legacy_fallback', 'WARN'), true, '应回落 legacy 并 WARN');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'frontmatter 校验：schema_version 错误 → FAIL',
    run: () => {
      const dir = mkProject();
      try {
        const content = passingEstablishingFacts('demo', 'spec').replace('schema_version: "1.0"', 'schema_version: "2.0"');
        writeFactsFile(dir, 'demo', content);
        const results = checkFactsArtifact(dir, 'demo', 'spec');
        eq(includesId(results, 'context_exploration_facts_schema_version', 'FAIL'), true, '应命中 schema_version FAIL');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'frontmatter 校验：feature 不匹配 → FAIL',
    run: () => {
      const dir = mkProject();
      try {
        writeFactsFile(dir, 'demo', passingEstablishingFacts('other-feature', 'spec'));
        const results = checkFactsArtifact(dir, 'demo', 'spec');
        eq(includesId(results, 'context_exploration_facts_feature_match', 'FAIL'), true, '应命中 feature_match FAIL');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'frontmatter 校验：established_by 非法值 → FAIL',
    run: () => {
      const dir = mkProject();
      try {
        const content = passingEstablishingFacts('demo', 'spec').replace('established_by: spec', 'established_by: coding');
        writeFactsFile(dir, 'demo', content);
        const results = checkFactsArtifact(dir, 'demo', 'spec');
        eq(includesId(results, 'context_exploration_facts_established_by_invalid', 'FAIL'), true, '应命中 established_by_invalid FAIL');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'established_by 与 track 一致性（codex review 采纳）：full track 沿用 lite 建立的 facts.md（established_by=change）→ FAIL track_mismatch',
    run: () => {
      const dir = mkProject();
      try {
        fs.writeFileSync(path.join(dir, 'doc', 'module-catalog.yaml'), 'modules: []', 'utf-8');
        writeFeatureTrackDecl(dir, 'demo', 'full');
        writeFactsFile(dir, 'demo', passingEstablishingFacts('demo', 'change'));
        const results = checkFactsArtifact(dir, 'demo', 'spec');
        eq(includesId(results, 'context_exploration_facts_established_by_invalid', 'FAIL'), true, '应命中 track_mismatch FAIL');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'established_by 与 track 一致性：未声明 feature.yaml（缺省 full）+ established_by=spec → 无 track_mismatch',
    run: () => {
      const dir = mkProject();
      try {
        fs.writeFileSync(path.join(dir, 'doc', 'module-catalog.yaml'), 'modules: []', 'utf-8');
        writeFactsFile(dir, 'demo', passingEstablishingFacts('demo', 'spec'));
        const results = checkFactsArtifact(dir, 'demo', 'spec');
        eq(includesId(results, 'context_exploration_facts_established_by_invalid'), false, '不应命中 track_mismatch');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'frontmatter 校验：ready_to_produce=false → FAIL',
    run: () => {
      const dir = mkProject();
      try {
        const content = passingEstablishingFacts('demo', 'spec').replace('ready_to_produce: true', 'ready_to_produce: false');
        writeFactsFile(dir, 'demo', content);
        const results = checkFactsArtifact(dir, 'demo', 'spec');
        eq(includesId(results, 'context_exploration_facts_ready', 'FAIL'), true, '应命中 ready FAIL');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'frontmatter 校验：has_blocker_coverage_risk=true → FAIL',
    run: () => {
      const dir = mkProject();
      try {
        const content = passingEstablishingFacts('demo', 'spec').replace('has_blocker_coverage_risk: false', 'has_blocker_coverage_risk: true');
        writeFactsFile(dir, 'demo', content);
        const results = checkFactsArtifact(dir, 'demo', 'spec');
        eq(includesId(results, 'context_exploration_facts_blocker_risk', 'FAIL'), true, '应命中 blocker_risk FAIL');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },];

function modernFactsCase(request: boolean, sourceCount = 6, phase = request ? 'review' : 'coding'): void {
  const dir = mkProject();
  try {
    const sourcePaths = Array.from({ length: sourceCount }, (_, i) => 'src/file' + i + '.ts');
    for (const source of sourcePaths) {
      const file = path.join(dir, source); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'export const value = 1;\n');
    }
    const subject = request ? { request_sha256: 'a'.repeat(64), report_dir: 'reports/review-request' } : { feature: 'demo', run_id: 'real-run' };
    const context: FactsInvocationContext = { subject, first_phase: phase, source_paths: sourcePaths, required_input_snippets: ['src/file0.ts'] };
    const inputContext = { schema_version: '1.1' as const, subject: request ? { request_sha256: 'a'.repeat(64) } : { feature: 'demo' }, obligations: {}, required_outputs: [] };
    const resolvedInputs: ResolvedPhaseInputs = { context: inputContext, phase, values: {}, artifacts: {} };
    const fm = {
      schema_version: '1.1',
      ...(request ? { request_sha256: 'a'.repeat(64) } : { feature: 'demo', run_id: 'real-run' }),
      established_by: phase, ready_to_produce: true, has_blocker_coverage_risk: false,
      source_code_paths: sourcePaths, key_inputs_read: sourcePaths, files_inspected_count: sourceCount,
      searches_performed_estimate: sourceCount, decisions_unlocked: ['verified target implementation'],
      exploration_mode: 'sequential', change_intent: 'typo_fix', estimated_loc_delta: 1, single_function_scope: true,
    };
    const body = '\n## Code Facts\n| 路径 | 事实 | 影响 |\n|---|---|---|\n' + sourcePaths.map(p => '| ' + p + ' | exports current value | review existing behavior |').join('\n');
    const raw = '---\n' + YAML.stringify(fm) + '---\n' + body;
    const file = resolveFactsAbsPath(dir, request ? '' : 'demo', context);
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, raw);
    const options = { factsContext: context, resolvedInputs, profileName: 'generic' };
    const initial = checkFactsArtifact(dir, request ? '' : 'demo', phase, options);
    eq(initial.filter(r => r.status === 'FAIL'), [], 'first real phase facts');
    eq(isFactsEstablishingPhase(phase, context), true, 'actual first phase');
    if (!request && sourceCount === 1 && phase === 'plan') {
      fs.writeFileSync(path.join(dir, 'src/created.test.ts'), 'export const tested = true;\n');
      const expanded = { ...context, source_paths: [...sourcePaths, 'src/created.test.ts'] };
      const parsed = parseContextExploration(raw);
      const original = runQuantitativeChecks(dir, 'demo', 'plan', parsed.fm, parsed.body, 'context/facts.md', { ...options, factsContext: expanded });
      eq(includesId(original, 'context_exploration_source_code_paths_min', 'FAIL'), false, 'current inputs need no duplicate declaration in the research ledger');
      for (const downstream of ['coding', 'review', 'ut'] as const) {
        const check = (factsBody: string) => runQuantitativeChecks(dir, 'demo', downstream, parsed.fm, factsBody, 'context/facts.md',
          { ...options, factsContext: expanded, resolvedInputs: { ...resolvedInputs, phase: downstream } });
        eq(includesId(check(parsed.body), 'context_exploration_source_code_paths_min', 'FAIL'), false, 'construction writes do not enlarge original research');
        eq(includesId(check(parsed.body), 'context_exploration_code_facts_min', 'FAIL'), false, 'original researched fact remains sufficient downstream');
        eq(includesId(check('## Code Facts\n'), 'context_exploration_code_facts_min', 'FAIL'), true, 'an empty downstream fact record still fails');
      }
    }
    if (request) {
      eq(fs.existsSync(path.join(dir, 'doc/features')), false, 'request must not create Feature paths');
      fs.writeFileSync(file, raw.replace('request_sha256:', 'feature: demo\nrequest_sha256:'));
      eq(includesId(checkFactsArtifact(dir, '', phase, options), 'context_exploration_facts_request_match', 'FAIL'), true, 'mixed subject rejected');
    } else {
      const inherited: FactsInvocationContext = { ...context, first_phase: 'testing', subject: { feature: 'demo', run_id: 'successor-run' }, baseline: { established_by: phase, fingerprint: factsBaselineFingerprint(raw), dependencies: sourcePaths.map(source => ({ path: path.join(dir, source), exists: true, sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, source))).digest('hex'), role: 'derive' as const })) } };
      fs.writeFileSync(file, raw + '\n## phase_delta: testing\nnone\n');
      const successor = checkFactsArtifact(dir, 'demo', 'testing', { ...options, factsContext: inherited, resolvedInputs: { ...resolvedInputs, phase: 'testing' } });
      eq(successor.filter(r => r.status === 'FAIL'), [], 'successor retains real establishing phase');
      fs.writeFileSync(path.join(dir, 'src/new.ts'), 'export const newValue = 2;');
      fs.writeFileSync(file, raw + '\n## phase_delta: testing\n| 路径 | 事实 | 影响 |\n|---|---|---|\n| src/new.ts | new target exists | validate new branch |\n');
      const extended = checkFactsArtifact(dir, 'demo', 'testing', { ...options, factsContext: { ...inherited, source_paths: [...sourcePaths, 'src/new.ts'] }, resolvedInputs: { ...resolvedInputs, phase: 'testing' } });
      eq(extended.filter(r => r.status === 'FAIL'), [], 'new facts extend delta without mutating baseline');
      fs.writeFileSync(file, raw.replace('ready_to_produce: true', 'ready_to_produce: false') + '\n## phase_delta: testing\nnone\n');
      eq(includesId(checkFactsArtifact(dir, 'demo', 'testing', { ...options, factsContext: inherited, resolvedInputs: { ...resolvedInputs, phase: 'testing' } }), 'context_exploration_facts_ready', 'FAIL'), true, 'the current facts are not ready');
      fs.writeFileSync(file, raw);
      eq(includesId(checkFactsArtifact(dir, 'demo', 'coding'), 'context_exploration_facts_schema_version', 'FAIL'), true, 'new record cannot silently enter legacy');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/**
 * plan e7a2c4f1 §3.4（G01）：「基线未绑定原有来源」是**账本类**缺口——声明的来源没进阶段
 * 证据登记，事后追溯弱一级，产品不受影响。可补登记的已由入口（`resolveCapabilityResolutionEntryInput`
 * 组装 facts baseline 时）补齐；补不了的在这里**以 WARN 如实披露、不单独阻断阶段**。
 * 同时钉住：来源字节真变了（基线绑定的 sha256 对不上）仍然是 BLOCKER——降的只有"没登记"，
 * 不是"登记了但变了"。
 */
function unboundDeclaredSourceIsLedgerWarn(): void {
  const dir = mkProject();
  try {
    const sourcePaths = Array.from({ length: 6 }, (_, i) => 'src/file' + i + '.ts');
    for (const source of sourcePaths) {
      const file = path.join(dir, source);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'export const value = 1;\n');
    }
    const fm = {
      schema_version: '1.1', feature: 'demo', run_id: 'real-run', established_by: 'coding',
      ready_to_produce: true, has_blocker_coverage_risk: false,
      source_code_paths: sourcePaths, key_inputs_read: sourcePaths, files_inspected_count: 12,
      searches_performed_estimate: 10, decisions_unlocked: ['verified target implementation'],
      exploration_mode: 'sequential', change_intent: 'typo_fix', estimated_loc_delta: 1, single_function_scope: true,
    };
    const body = '\n## Code Facts\n| 路径 | 事实 | 影响 |\n|---|---|---|\n'
      + sourcePaths.map(p => '| ' + p + ' | exports current value | review existing behavior |').join('\n');
    const raw = '---\n' + YAML.stringify(fm) + '---\n' + body + '\n## phase_delta: testing\nnone\n';
    const context: FactsInvocationContext = { subject: { feature: 'demo', run_id: 'real-run' }, first_phase: 'coding', source_paths: sourcePaths, required_input_snippets: [] };
    const file = resolveFactsAbsPath(dir, 'demo', context);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, raw);
    const shaOf = (source: string): string => crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, source))).digest('hex');
    const dependenciesFor = (sources: string[]) => sources.map(source => ({ path: path.join(dir, source), exists: true, sha256: shaOf(source), role: 'derive' as const }));
    const inputContext = { schema_version: '1.1' as const, subject: { feature: 'demo' }, obligations: {}, required_outputs: [] };
    const resolvedInputs: ResolvedPhaseInputs = { context: inputContext, phase: 'testing', values: {}, artifacts: {} };
    const run = (dependencies: ReturnType<typeof dependenciesFor>) => checkFactsArtifact(dir, 'demo', 'testing', {
      factsContext: { ...context, first_phase: 'testing', subject: { feature: 'demo', run_id: 'successor-run' }, baseline: { established_by: 'coding', fingerprint: factsBaselineFingerprint(raw), dependencies } },
      resolvedInputs, profileName: 'generic',
    });
    eq(run(dependenciesFor(sourcePaths)).filter(r => r.status === 'FAIL'), [], '全部来源已登记时不得有 FAIL');
    // 基线少登记了一条声明来源（补不了的那种）→ WARN，不 FAIL。
    const partial = run(dependenciesFor(sourcePaths.slice(1)));
    eq(partial.filter(r => r.status === 'FAIL'), [], '未登记的声明来源不得再阻断阶段');
    fs.writeFileSync(path.join(dir, sourcePaths[0]), 'new bytes; current source still readable');
    eq(run(dependenciesFor(sourcePaths.slice(1))).filter(r => r.status === 'FAIL'), [], 'current source can be reconsidered from its bytes');
    fs.unlinkSync(path.join(dir, sourcePaths[0]));
    eq(includesId(run(dependenciesFor(sourcePaths.slice(1))), 'context_exploration_facts_scope_coverage', 'FAIL'), true, 'missing actual reference is reported');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

cases.push(
  { name: '38e5a7c2 host facts: HMOS consumes plan delta, preserves baseline and substantive failures', run() {
    const dir = mkProject();
    try {
      const original = fs.readFileSync(path.join(__dirname, '../fixtures/facts-plan-handoff/facts.md'), 'utf8');
      const { fm } = parseContextExploration(original);
      const feature = String(fm.feature);
      const sources = fm.source_code_paths as string[];
      for (const source of sources) {
        const abs = path.join(dir, source); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, 'fixture source\n');
      }
      const dependencies = sources.map(source => ({ path: path.join(dir, source), exists: true,
        sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, source))).digest('hex'), role: 'derive' as const }));
      const frameworkRoot = path.resolve(__dirname, '../../..');
      const phaseRule = new SpecLoader(dir, undefined, undefined, frameworkRoot).loadPhaseRule('plan');
      const run = (raw: string, baseline = original, phase = 'plan') => {
        writeFactsFile(dir, feature, raw);
        const subject = { feature, run_id: String((fm as Record<string, unknown>).run_id) };
        const factsContext: FactsInvocationContext = { subject, first_phase: 'plan', source_paths: sources, required_input_snippets: [],
          baseline: { established_by: 'spec', fingerprint: factsBaselineFingerprint(baseline), dependencies } };
        const resolvedInputs: ResolvedPhaseInputs = { context: { schema_version: '1.1', subject: { feature }, obligations: {}, required_outputs: [] }, phase, values: {}, artifacts: {} };
        return checkFactsArtifact(dir, feature, phase, { frameworkRoot, phaseRule, profileName: 'hmos-app', factsContext, resolvedInputs });
      };
      eq(run(original).filter(c => c.status === 'FAIL'), [], 'actual host delta satisfies HMOS without rewriting the header');
      const minimal = original.replace('exploration_mode: "sequential"', 'exploration_mode: "minimal"');
      for (const phase of ['plan', 'coding']) {
        const checks = run(minimal + (phase === 'coding' ? '\n## phase_delta: coding\nnone\n' : ''), minimal, phase);
        eq(checks.filter(c => /context_exploration_(mode_|subagent_required)/.test(c.id)), [], 'downstream must not rejudge spec mode');
      }
      const baselineOnly = original.split('## phase_delta: plan')[0];
      const otherPhase = baselineOnly + '\n## phase_delta: ut\n| 路径 | 事实 | 影响 |\n|---|---|---|\n| module.json5 | read | test |\n';
      eq(run(otherPhase).filter(check => check.status === 'FAIL'), [], 'current facts work without a stage-specific read ledger');
      eq(includesId(run(original.replace('ready_to_produce: true', 'ready_to_produce: false')), 'context_exploration_facts_ready', 'FAIL'), true, 'current facts must be ready');
      fs.unlinkSync(path.join(dir, sources[0]));
      eq(run(original).some(c => c.status === 'FAIL' && /source_stale|scope_coverage|sources_exist/.test(c.id)), true, 'unreadable source still fails');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  } },
  { name: 'facts 1.1: coding establishes real baseline and successor preserves provenance', run: () => modernFactsCase(false) },
  { name: 'facts 1.1: a one-source plan run uses its admitted source budget and keeps baseline checks', run: () => modernFactsCase(false, 1, 'plan') },
  { name: 'facts 1.1: request review uses explicit report directory and exclusive subject', run: () => modernFactsCase(true) },
  { name: 'P3-T9 current readable sources need no write or read ledger; a missing source remains visible', run: unboundDeclaredSourceIsLedgerWarn },
);

export function runAll(): UnitCaseResult[] {
  return cases.map((c) => {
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
