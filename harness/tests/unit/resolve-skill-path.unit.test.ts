import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
// ============================================================================
// resolve-skill-path.unit.test.ts — skills.index.yaml SSOT 与路径解析一致性
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';

import {
  listBuiltinSkillIds,
  loadSkillsIndex,
  resolveSkillDescription,
  resolveSkillPath,
  skillMdAbs,
} from '../../scripts/utils/resolve-skill-path';

export interface UnitCaseResult {
  name: string;
  ok: boolean;
  error?: string;
}

const FRAMEWORK_DIR = path.resolve(__dirname, '../../..');

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

function readWorkflowSkillDocs(): string[] {
  const wf = path.join(FRAMEWORK_DIR, 'workflows', 'spec-driven.workflow.yaml');
  const text = fs.readFileSync(wf, 'utf8');
  return [...text.matchAll(/skill_doc:\s+(\S+)/g)].map(m => m[1]!.replace(/^\.\.\//, ''));
}

function readBridgeDescription(skillId: string): string {
  const file = path.join(
    FRAMEWORK_DIR,
    'agents/shared/agent-bundle/templates/skills-bridge',
    skillId,
    'SKILL.md',
  );
  const match = fs.readFileSync(file, 'utf8').match(/^---\r?\n[\s\S]*?^description:\s*(.+)\r?$/m);
  if (!match) throw new Error(`bridge ${skillId} 缺 description`);
  return match[1]!.trim();
}

const cases: Array<{ name: string; run: () => void }> = [
  {
    name: 'builtin skill index resolves retained entry files and excludes retired spec and plan',
    run: () => {
      const index = loadSkillsIndex(FRAMEWORK_DIR, true);
      const ids = listBuiltinSkillIds(FRAMEWORK_DIR);
      assert(ids.length === index.skills.length, `ids.length=${ids.length}`);
      assert(['coding', 'code-review', 'business-ut', 'device-testing'].every(id => ids.includes(id)), ids.join(','));
      assert(!ids.includes('spec') && !ids.includes('plan'), ids.join(','));
      for (const id of ids) {
        const r = resolveSkillPath(FRAMEWORK_DIR, id);
        assert(fs.existsSync(skillMdAbs(FRAMEWORK_DIR, id)), `missing ${r.skillMdFrameworkRel}`);
        assert(r.skillMdRepoRel.startsWith('framework/skills/'), r.skillMdRepoRel);
      }
    },
  },
  {
    name: 'index ↔ workflow skill_doc ↔ checked-in bridge descriptions 一致',
    run: () => {
      const ids = new Set(listBuiltinSkillIds(FRAMEWORK_DIR));
      for (const doc of readWorkflowSkillDocs()) {
        const m = doc.match(/skills\/(?:project|feature)\/([^/]+)\/SKILL\.md$/);
        if (!m) continue;
        const idFromPath = m[1]!;
        const entry = loadSkillsIndex(FRAMEWORK_DIR, true).skills.find(s => s.source_rel.endsWith(idFromPath));
        assert(Boolean(entry), `workflow skill_doc ${doc} 无 index 条目`);
        assert(ids.has(entry!.id), entry!.id);
      }
      for (const id of ids) {
        assert(
          readBridgeDescription(id) === resolveSkillDescription(FRAMEWORK_DIR, id),
          `index skill ${id} description 与 checked-in bridge 不一致`,
        );
        if (['coding', 'code-review', 'business-ut', 'device-testing'].includes(id)) {
          let expectedHint: string | undefined;
          for (const host of ['claude', 'cursor', 'codeagent']) {
            const command = fs.readFileSync(path.join(FRAMEWORK_DIR, 'agents', host, 'templates/commands', `${id}.md`), 'utf8');
            const description = command.match(/^description: (.+)$/m)?.[1];
            const hint = command.match(/^argument-hint: (.+)$/m)?.[1]?.replace(/^'|'$/g, '');
            assert(description === resolveSkillDescription(FRAMEWORK_DIR, id), `${host}/${id} description 偏离索引`);
            assert(Boolean(hint) && hint !== '<feature-name>' && hint !== '[feature-name]', `${host}/${id} 仍仅提示 Feature`);
            if (expectedHint) assert(hint === expectedHint, `${host}/${id} argument-hint 与同职责入口不一致`);
            expectedHint = hint;
            if (id === 'device-testing') assert(description!.includes('解锁手机') && description!.includes('唤醒设备'), `${host} 丢失设备触发词`);
          }
        }
      }
    },
  },
  {
    name: 'skills-bridge goal-mode 跳板链接含 framework 前缀',
    run: () => {
      const bridge = path.join(
        FRAMEWORK_DIR,
        'agents/shared/agent-bundle/templates/skills-bridge/goal-mode/SKILL.md',
      );
      const text = fs.readFileSync(bridge, 'utf8');
      assert(
        text.includes('../../../framework/skills/project/goal-mode/SKILL.md'),
        'bridge rel path',
      );
      assert(!text.includes('../../../../skills/'), 'must not escape repo without framework/');
    },
  },
  {
    name: 'index skill ↔ 三宿主 commands ↔ skills-bridge 跳板 三方齐全（缺一即红）',
    run: () => {
      const ids = listBuiltinSkillIds(FRAMEWORK_DIR);
      const hosts = ['claude', 'cursor', 'codeagent'] as const;
      for (const host of hosts) {
        assert(!fs.existsSync(path.join(FRAMEWORK_DIR, 'agents', host, 'templates/commands/app-component-blueprint.md')), `${host} 仍暴露旧设计 command`);
      }
      assert(!fs.existsSync(path.join(FRAMEWORK_DIR, 'agents/shared/agent-bundle/templates/skills-bridge/app-component-blueprint/SKILL.md')), '旧 P1 bridge 会被重新物化');
      assert(!fs.existsSync(path.join(FRAMEWORK_DIR, 'skills/project/app-component-blueprint/SKILL.md')), '旧 P1 Skill 源仍可公开发现');
      for (const id of ids) {
        for (const host of hosts) {
          const cmd = path.join(FRAMEWORK_DIR, 'agents', host, 'templates/commands', `${id}.md`);
          assert(fs.existsSync(cmd), `index skill ${id} 缺 ${host} commands 模板：${cmd}`);
        }
        const bridge = path.join(
          FRAMEWORK_DIR,
          'agents/shared/agent-bundle/templates/skills-bridge',
          id,
          'SKILL.md',
        );
        assert(fs.existsSync(bridge), `index skill ${id} 缺 skills-bridge 跳板：${bridge}`);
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
