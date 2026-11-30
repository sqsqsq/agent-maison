import { runUnitCasesAsync } from '../utils/unit-cases';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import assert from 'assert';
import * as YAML from 'yaml';

import { clearFrameworkConfigCache } from '../../config';
import { detectRepoLayout } from '../../repo-layout';
import { checker } from '../../scripts/check-extensions';
import { initExtension, materializeExtensions } from '../../scripts/extension';
import { formatExtensionInspection, inspectInstanceExtensions } from '../../scripts/utils/extension-inspect';
import type { CheckContext } from '../../scripts/utils/types';
import { testCliArgs } from '../utils/test-cli-args';
import { putPlugin } from './extension-test-fixture';

const FRAMEWORK_DIR = detectRepoLayout(__dirname).frameworkRoot;

function write(target: string, body: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, body, 'utf8');
}

function config(root: string, extensionDir = 'doc/extensions'): void {
  write(path.join(root, 'framework.config.json'), JSON.stringify({
    schema_version: '1.1',
    project_name: 'extension-fixture',
    project_profile: { name: 'generic', sub_variant: 'app' },
    materialized_adapters: ['cursor', 'claude'],
    architecture: {
      outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
      module_inner_layers: ['shared'],
      inner_dependency_direction: 'upward',
      cross_module_exports_file: 'index.ets',
    },
    paths: {
      features_dir: 'doc/features', architecture_md: 'doc/architecture.md',
      module_catalog: 'doc/module-catalog.yaml', glossary: 'doc/glossary.yaml', extension_dir: extensionDir,
    },
  }, null, 2));
  clearFrameworkConfigCache();
}

const cases = [
  {
    name: 'extension init/materialize 共用 project-relative-path：越界零写入，合法自定义目录通过',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-path-'));
      const escapedName = `escaped-${path.basename(root)}`;
      const escaped = path.join(root, '..', escapedName);
      config(root, `../${escapedName}`);
      assert.throws(() => initExtension(root, FRAMEWORK_DIR), /不得包含 "\.\." 段/);
      assert.throws(() => materializeExtensions(root, FRAMEWORK_DIR), /extension_dir_path/);
      assert(!fs.existsSync(escaped), '不得写出 project root');
      config(root, 'my/extensions');
      const written = initExtension(root, FRAMEWORK_DIR);
      assert(written.includes('my/extensions/manifest.yaml'));
      fs.rmSync(root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    },
  },
  {
    name: '内置 /extension 在六个非 generic adapter 全量有入口真源',
    run: () => {
      const index = YAML.parse(fs.readFileSync(path.join(FRAMEWORK_DIR, 'skills/skills.index.yaml'), 'utf8')) as {
        skills: Array<{ id: string }>;
      };
      assert(index.skills.some(skill => skill.id === 'extension'));
      for (const adapter of ['cursor', 'claude', 'codeagent']) {
        assert(fs.existsSync(path.join(FRAMEWORK_DIR, 'agents', adapter, 'templates', 'commands', 'extension.md')), `${adapter} command`);
      }
      assert(fs.existsSync(path.join(FRAMEWORK_DIR, 'agents/shared/agent-bundle/templates/skills-bridge/extension/SKILL.md')));
      for (const adapter of ['codex', 'chrys', 'opencode']) {
        const config = YAML.parse(fs.readFileSync(path.join(FRAMEWORK_DIR, 'agents', adapter, 'adapter.yaml'), 'utf8')) as Record<string, unknown>;
        assert(config.skill_bridge, `${adapter} skill bridge`);
      }
    },
  },
  {
    name: 'extension init 只补缺失 skeleton，不覆盖已有 manifest',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-init-'));
      config(root);
      const first = initExtension(root, FRAMEWORK_DIR);
      assert(first.includes('doc/extensions/manifest.yaml'));
      write(path.join(root, 'doc/extensions/manifest.yaml'), 'schema_version: "1.0"\nname: kept\n');
      assert.throws(() => initExtension(root, FRAMEWORK_DIR), /旧版扩展未加载/);
      assert(fs.readFileSync(path.join(root, 'doc/extensions/manifest.yaml'), 'utf8').includes('name: kept'));
      fs.rmSync(root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    },
  },
  {
    name: 'inspect validates registered plugin contributions and absent bridges without writing',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-inspect-'));
      config(root);
      write(path.join(root, 'doc/extensions/orphan/skills/orphan/SKILL.md'), '# orphan\n');
      write(path.join(root, 'doc/extensions/manifest.yaml'), YAML.stringify({ schema_version: '2.0', kind: 'host',
        plugins: { demo: { source: 'fixture', enabled: true, bindings: {}, files: {}, in_place: true } } }));
      write(path.join(root, 'doc/extensions/demo/manifest.yaml'), YAML.stringify({ schema_version: '2.0', kind: 'plugin',
        name: 'demo', version: '1', provides: { skills: { listed: 'skills/listed/SKILL.md', missing: 'skills/missing/SKILL.md' } } }));
      write(path.join(root, 'doc/extensions/demo/skills/listed/SKILL.md'), '# Listed\n');
      const result = inspectInstanceExtensions(root, FRAMEWORK_DIR);
      assert(!result.rows.some(item => item.ability === 'orphan'));
      assert(result.manifestErrors.some(item => item.code === 'skill_missing'));
      assert(result.findings.filter(item => item.code === 'extension_bridge_missing').length >= 2);
      assert(!fs.existsSync(path.join(root, '.cursor/skills/listed')));
      assert(formatExtensionInspection(result).includes('| 类型 | 来源 | 生效时机 | 消费者 | 强度 | 状态 |'));
      fs.rmSync(root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    },
  },
  {
    name: 'materialize 全量读取项目 materialized_adapters 并同步入口与桥接',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-materialize-'));
      config(root);
      write(path.join(root, 'doc/extensions/customer/skills/customer/SKILL.md'), '# Customer\n');
      write(path.join(root, 'doc/extensions/customer/skills/unlisted/SKILL.md'), '# Unlisted\n');
      write(path.join(root, 'doc/extensions/customer/knowledge/global.md'), '# Global\n');
      write(path.join(root, 'doc/extensions/customer/knowledge/spec.md'), '# Spec\n');
      write(path.join(root, 'doc/extensions/manifest.yaml'), YAML.stringify({ schema_version: '2.0', kind: 'host',
        plugins: { customer: { source: 'fixture', enabled: true, bindings: { global: true, spec: true }, files: {}, in_place: true } } }));
      write(path.join(root, 'doc/extensions/customer/manifest.yaml'), YAML.stringify({ schema_version: '2.0', kind: 'plugin',
        name: 'customer', version: '1', provides: { skills: { customer: 'skills/customer/SKILL.md' } },
        bindings: {
          global: { at: 'project.entry@1', kind: 'knowledge', ref: 'knowledge/global.md' },
          spec: { at: 'feature.before_phase_work@1', phase: 'spec', kind: 'knowledge', ref: 'knowledge/spec.md' },
        } }));
      const result = materializeExtensions(root, FRAMEWORK_DIR) as { adapters: string[] };
      assert.deepStrictEqual(result.adapters, ['cursor', 'claude']);
      assert(fs.existsSync(path.join(root, '.cursor/skills/customer/SKILL.md')));
      assert(fs.existsSync(path.join(root, '.claude/commands/customer.md')));
      assert(!fs.existsSync(path.join(root, '.cursor/skills/unlisted/SKILL.md')));
      assert(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8').includes('| `customer` |'));
      assert(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8').includes('| `customer` |'));
      const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
      assert(agents.includes('doc/extensions/customer/knowledge/global.md'));
      assert(!agents.includes('doc/extensions/customer/knowledge/spec.md'));
      fs.rmSync(root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    },
  },
  {
    name: '按插件检视显示同名别名，校验通过并保留真实桥接问题的归属',
    run: async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-inspect-ownership-'));
      try {
        config(root);
        putPlugin(root, 'devops', {
          declaration: { provides: { skills: { story: 'base/tools/SKILL.md', coding: 'reports/daily/SKILL.md' } } },
          files: { 'base/tools/SKILL.md': '# Story\n', 'reports/daily/SKILL.md': '# Reports\n' },
        });
        putPlugin(root, 'neighbor', {
          declaration: { provides: { skills: { meeting: 'packs/tools/SKILL.md', story: 'packs/story/SKILL.md' } } },
          files: { 'packs/tools/SKILL.md': '# Neighbor\n', 'packs/story/SKILL.md': '# Neighbor story\n' },
        });
        putPlugin(root, 'devops-orphan', {
          declaration: { provides: { skills: { retired: 'old/SKILL.md' } } },
          files: { 'old/SKILL.md': '# Retired\n' },
        });
        materializeExtensions(root, FRAMEWORK_DIR);
        const checkContext = { projectRoot: root, frameworkRoot: FRAMEWORK_DIR } as CheckContext;
        const cleanChecks = await checker.check(checkContext);
        assert.deepStrictEqual(cleanChecks.map(({ id, status }) => [id, status]), [['extension_manifest_ok', 'PASS']]);

        const harness = path.join(FRAMEWORK_DIR, 'harness');
        const verify = spawnSync(process.execPath, [
          ...testCliArgs(path.join(harness, 'scripts/extension.ts')), 'verify', '--project-root', root, '--json',
        ], { cwd: harness, encoding: 'utf8', timeout: 15_000 });
        assert.strictEqual(verify.status, 0, verify.stderr || verify.stdout);
        const verified = JSON.parse(verify.stdout).inspection as ReturnType<typeof inspectInstanceExtensions>;
        assert(verified.rows.some(row => row.type === 'bridge' && row.consumer === '/ext-story' && row.status === 'present'
          && row.pluginId === 'neighbor' && row.skillId === 'story' && row.skillPath === 'doc/extensions/neighbor/packs/story/SKILL.md'));

        const reservedAlias = '.cursor/skills/ext-coding/SKILL.md';
        fs.rmSync(path.join(root, reservedAlias));
        const ownOrphan = '.claude/commands/retired.md';
        fs.appendFileSync(path.join(root, ownOrphan), '# Handwritten change\n');
        putPlugin(root, 'devops-orphan', { selection: { enabled: false } });
        const oldOrphan = '.claude/commands/old.md';
        write(path.join(root, oldOrphan), '---\n# agent-maison:instance-extension-bridge {"kind":"command","bridgeId":"old"}\n---\n');
        const target = '.claude/commands/story.md';
        fs.appendFileSync(path.join(root, target), '# Handwritten change\n');
        write(path.join(root, '.claude/commands/meeting.md'), '# Neighbor entry\n');
        const configFile = path.join(root, 'framework.config.json');
        const data = JSON.parse(fs.readFileSync(configFile, 'utf8'));
        data.materialized_adapters.push('unsupported');
        write(configFile, JSON.stringify(data));
        clearFrameworkConfigCache();

        const all = inspectInstanceExtensions(root, FRAMEWORK_DIR);
        const devops = inspectInstanceExtensions(root, FRAMEWORK_DIR, { ability: 'devops' });
        const bridgeRows = devops.rows.filter(row => row.type === 'bridge');
        assert.strictEqual(bridgeRows.length, 4);
        assert(bridgeRows.every(row => row.pluginId === 'devops'));
        assert.deepStrictEqual(devops.findings, all.findings.filter(item => item.pluginId === 'devops'));
        assert(bridgeRows.some(row => row.consumer === '/ext-coding' && row.status === 'present'
          && row.skillId === 'coding' && row.skillPath === 'doc/extensions/devops/reports/daily/SKILL.md'));
        assert(formatExtensionInspection(devops).includes('devops/coding（doc/extensions/devops/reports/daily/SKILL.md） | adapter=claude 物化 | /ext-coding | available | present |'));
        assert.strictEqual(devops.findings.filter(item => item.code === 'extension_bridge_adapter_unsupported').length, 2);
        assert(devops.findings.some(item => item.code === 'extension_bridge_drifted' && item.path === target && item.overwriteAllowed));
        assert(devops.findings.some(item => item.code === 'extension_bridge_missing' && item.path === reservedAlias));
        const damagedChecks = await checker.check(checkContext);
        assert(damagedChecks.some(row => row.id === 'extension_bridge_missing' && row.status === 'FAIL'
          && row.severity === 'MINOR' && row.details === reservedAlias));
        assert(devops.overwriteCommand?.includes(target) && !devops.overwriteCommand.includes('meeting.md'));
        assert(all.findings.some(item => item.path === oldOrphan && !item.pluginId && !item.overwriteAllowed));
        const orphan = inspectInstanceExtensions(root, FRAMEWORK_DIR, { ability: 'devops-orphan' });
        assert(orphan.findings.some(item => item.path === ownOrphan && !item.overwriteAllowed));
        assert(!orphan.findings.some(item => item.path === oldOrphan));
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
        clearFrameworkConfigCache();
      }
    },
  },
];

export function runAll() {
  return runUnitCasesAsync(cases);
}
