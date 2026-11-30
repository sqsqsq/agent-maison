import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
import { testCliArgs } from '../utils/test-cli-args';
// ============================================================================
// adapter-bridge — 包内 Skill 登记与 bridge id 冲突解析
// ============================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import assert from 'assert';
import { spawnSync } from 'child_process';
import * as YAML from 'yaml';
import {
  emitInstanceSkillBridge,
  type EmitInstanceSkillBridgeResult,
  formatExtensionSkillSectionMarkdown,
  loadReservedBridgeIds,
  inspectInstanceSkillBridgeArtifacts,
  resolveBridgeTargets,
  extensionSkillRows,
} from '../../scripts/utils/instance-skill-bridge';
import { putPlugin } from './extension-test-fixture';
import { loadInstanceExtensions } from '../../extension-loader';
import { detectRepoLayout } from '../../repo-layout';
import { clearFrameworkConfigCache } from '../../config';
import { resolveRenderBridgeAdapters } from '../../scripts/render-agents-md';
import { materializeExtensions } from '../../scripts/extension';
import { maintainExtensionIgnore } from '../../scripts/utils/extension-lifecycle';
import { inspectInstanceExtensions } from '../../scripts/utils/extension-inspect';
import { git, provisionFrameworkUnder } from '../utils/real-chain-host';

const FRAMEWORK_DIR = detectRepoLayout(__dirname).frameworkRoot;

function minimalArch(): Record<string, unknown> {
  return {
    outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
    module_inner_layers: ['shared'],
    inner_dependency_direction: 'upward',
    cross_module_exports_file: 'index.ets',
  };
}

export interface UnitCaseResult {
  name: string;
  ok: boolean;
  error?: string;
}

function write(p: string, body: string): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body, 'utf8');
}

const skills = (root: string) => loadInstanceExtensions(root).manualSkills;
function putSkill(root: string, id: string, content: string) {
  const relative = `skills/${id}/SKILL.md`;
  putPlugin(root, 'provider-' + id, { declaration: { provides: { skills: { [id]: relative } } }, files: { [relative]: content } });
}

const cases: Array<{ name: string; run: () => void }> = [
  {
    name: '--all-materialized-adapters 只读项目数组并去重，不回退 personal agent_adapter',
    run: () => {
      assert.deepStrictEqual(
        resolveRenderBridgeAdapters({ agent_adapter: 'generic', materialized_adapters: ['cursor', 'claude', 'cursor'] }, true),
        ['cursor', 'claude'],
      );
      assert.throws(() => resolveRenderBridgeAdapters({ agent_adapter: 'claude' }, true), /materialized_adapters/);
    },
  },
  {
    name: 'extensionSkillRows：无扩展目录 → 空数组',
    run: () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-bridge-'));
      const rows = extensionSkillRows(dir, skills(dir));
      assert.deepStrictEqual(rows, []);
    },
  },
  {
    name: 'extensionSkillRows：单个 SKILL.md → 一行',
    run: () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-bridge-'));
      putSkill(dir, 'wallet-sdk-onboarding', '# Demo\n');
      const rows = extensionSkillRows(dir, skills(dir));
      assert.strictEqual(rows.length, 1);
      assert.strictEqual(rows[0].sourceSlug, 'wallet-sdk-onboarding');
      assert(
        rows[0].skillMdRepoRel.replace(/\\/g, '/').endsWith('doc/extensions/provider-wallet-sdk-onboarding/skills/wallet-sdk-onboarding/SKILL.md'),
      );
    },
  },
  {
    name: 'resolveBridgeTargets：与预留名冲突 → ext- 前缀 + 告警 + 小节含原名',
    run: () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-bridge-'));
      putSkill(dir, 'coding', '# collide\n');
      const rows = extensionSkillRows(dir, skills(dir));
      const reserved = loadReservedBridgeIds(FRAMEWORK_DIR);
      assert.strictEqual(reserved.has('coding'), true);
      const { targets, warnings } = resolveBridgeTargets(rows, reserved);
      assert.strictEqual(targets.length, 1);
      assert.strictEqual(targets[0].conflict, true);
      assert.strictEqual(targets[0].bridgeId.startsWith('ext-'), true);
      assert(warnings.some(w => w.includes('冲突')));
      const md = formatExtensionSkillSectionMarkdown(targets);
      assert(md.includes('原名'));
      assert(md.includes('coding'));
    },
  },
  {
    // 缺口②回归：config 残留 inline 时，扩展 skill 仍产出 bridge 薄跳板（不再 inline 全量正文）
    name: 'emitInstanceSkillBridge(generic)：config inline 仍产出 bridge 薄跳板',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ext-bridge-'));
      write(
        path.join(root, 'framework.config.json'),
        JSON.stringify(
          {
            schema_version: '1.1',
            project_name: 'ext-bridge',
            agent_adapter: 'generic',
            materialized_adapters: ['generic'],
            architecture: minimalArch(),
            paths: {
              features_dir: 'doc/features',
              agent_bundle_root: '.agents',
              agent_bundle_skill_mode: 'inline',
            },
          },
          null,
          2,
        ),
      );
      putSkill(root, 'wallet-sdk-onboarding',
        '---\nname: wallet-sdk-onboarding\n---\n\n# 正文\n\nFULL-BODY-MARKER-不应出现在薄跳板\n');

      clearFrameworkConfigCache();
      const res = emitInstanceSkillBridge({
        repoRoot: root, skills: skills(root),
        frameworkDir: FRAMEWORK_DIR,
        agentAdapter: 'generic',
      });
      const stubAbs = path.join(root, '.agents/skills/wallet-sdk-onboarding/SKILL.md');
      assert(res.filesWritten.some(f => f.endsWith('wallet-sdk-onboarding/SKILL.md')));
      const stub = fs.readFileSync(stubAbs, 'utf8');
      assert(stub.includes('prepare-skill --plugin provider-wallet-sdk-onboarding --skill wallet-sdk-onboarding'), 'should be a bridge stub');
      assert(!stub.includes('FULL-BODY-MARKER'), 'must NOT inline full body');
      fs.rmSync(root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    },
  },
  {
    name: 'materialized_adapters：所有 adapter 都产出 ownership bridge，重复运行字节幂等',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ext-multi-'));
      write(
        path.join(root, 'framework.config.json'),
        JSON.stringify({
          schema_version: '1.1', project_name: 'ext-multi', materialized_adapters: ['cursor', 'claude'],
          architecture: minimalArch(), paths: { features_dir: 'doc/features' },
        }),
      );
      putSkill(root, 'customer-context', '# Customer context\n');
      const first = ['cursor', 'claude'].map(agentAdapter => emitInstanceSkillBridge({
        repoRoot: root, skills: skills(root), frameworkDir: FRAMEWORK_DIR, agentAdapter,
      }));
      assert(first.every(result => result.filesWritten.length === 1));
      const cursor = fs.readFileSync(path.join(root, '.cursor/skills/customer-context/SKILL.md'), 'utf8');
      const claude = fs.readFileSync(path.join(root, '.claude/commands/customer-context.md'), 'utf8');
      assert(cursor.includes('agent-maison:instance-extension-bridge') && cursor.includes('prepare-skill --plugin provider-customer-context'));
      assert(claude.includes('agent-maison:instance-extension-bridge') && claude.includes('仅在命令成功后'));
      const second = ['cursor', 'claude'].map(agentAdapter => emitInstanceSkillBridge({
        repoRoot: root, skills: skills(root), frameworkDir: FRAMEWORK_DIR, agentAdapter,
      }));
      assert(second.every(result => result.filesWritten.length === 0), 'canonical bytes must not be rewritten');
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: '宿主从生成的 Skill 桥执行 npm 命令，准备登记插件下的 Skill',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ext-bridge-command-'));
      try {
        const { frameworkRoot } = provisionFrameworkUnder(root, { linkDependencies: true });
        write(path.join(root, 'framework.config.json'), JSON.stringify({ project_profile: { name: 'generic' } }));
        putSkill(root, 'customer-context', '# Customer context\n');
        const emitted = emitInstanceSkillBridge({
          repoRoot: root, frameworkDir: frameworkRoot, agentAdapter: 'cursor', skills: skills(root),
        });
        const bridge = '.cursor/skills/customer-context/SKILL.md';
        assert(emitted.filesWritten.includes(bridge));
        const markdown = fs.readFileSync(path.join(root, bridge), 'utf8');
        const command = /^~~~shell\n([^\n]+)\n~~~$/m.exec(markdown)?.[1];
        assert(command, '生成的桥必须提供可执行的准备命令');
        const result = spawnSync(command, { cwd: root, encoding: 'utf8', shell: true, timeout: 20_000, windowsHide: true });
        assert.strictEqual(result.status, 0, String(result.error ?? (result.stderr + result.stdout)));
        assert.strictEqual(JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))).path,
          'doc/extensions/provider-customer-context/skills/customer-context/SKILL.md');
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
        clearFrameworkConfigCache();
      }
    },
  },
  {
    name: 'Chrys 与 Generic 共享桥目录，旧标记只迁一次、双方检视生效且漂移保留',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ext-shared-bridge-'));
      try {
        const adapters = ['chrys', 'generic'];
        write(path.join(root, 'framework.config.json'), JSON.stringify({
          schema_version: '1.1', project_name: 'extension-shared', materialized_adapters: adapters,
          architecture: minimalArch(), paths: { features_dir: 'doc/features', agent_bundle_root: '.agents' },
        }));
        const targetRel = '.agents/skills/shared-extension/SKILL.md';
        const target = path.join(root, targetRel);
        const options = (agentAdapter: string) => ({ repoRoot: root, skills: skills(root), frameworkDir: FRAMEWORK_DIR, agentAdapter });
        const writeShared = () => adapters.flatMap(adapter => emitInstanceSkillBridge(options(adapter)).filesWritten);
        putSkill(root, 'shared-extension', '# Shared extension\n');
        assert.deepStrictEqual(writeShared(), [targetRel]);
        const canonical = fs.readFileSync(target, 'utf8');
        const legacy = canonical.replace('"kind":"skill_stub",', '"kind":"skill_stub","adapter":"generic",');
        assert.notStrictEqual(legacy, canonical);
        write(target, legacy);

        for (const adapter of adapters) {
          assert(inspectInstanceSkillBridgeArtifacts(options(adapter)).some(row => row.path === targetRel && row.state === 'present'));
        }
        assert.deepStrictEqual(writeShared(), [targetRel]);
        assert.strictEqual(fs.readFileSync(target, 'utf8'), canonical);
        assert.deepStrictEqual(writeShared(), []);

        write(target, legacy + '\n手写扩展内容\n');
        for (const adapter of adapters) {
          const result = emitInstanceSkillBridge(options(adapter));
          assert(result.driftedFiles.includes(targetRel));
          assert.deepStrictEqual(result.filesWritten, []);
        }
        assert.strictEqual(fs.readFileSync(target, 'utf8'), legacy + '\n手写扩展内容\n');
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
        clearFrameworkConfigCache();
      }
    },
  },
  {
    name: 'CRLF clone reuses and refreshes managed bridges and entry text while preserving actual host edits',
    run: () => {
      const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ext-eol-'));
      try {
        const source = path.join(parent, 'a');
        const clone = path.join(parent, 'b');
        write(path.join(source, 'framework.config.json'), JSON.stringify({
          project_profile: { name: 'generic' }, materialized_adapters: ['claude'],
        }));
        write(path.join(source, '.gitattributes'), '*.md text\n');
        putSkill(source, 'fresh', '# Fresh\n');
        putSkill(source, 'edited', '# Edited\n');
        materializeExtensions(source, FRAMEWORK_DIR);
        git(source, ['init', '-q']);
        git(source, ['config', 'core.autocrlf', 'false']);
        git(source, ['add', '--all']);
        git(source, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'LF entry']);
        git(source, ['clone', '-q', '-c', 'core.autocrlf=true', source, clone]);

        const bridge = '.claude/commands/fresh.md';
        const changedBridge = '.claude/commands/edited.md';
        const entry = path.join(clone, 'CLAUDE.md');
        const entryBytes = fs.readFileSync(entry, 'utf8');
        const bridgeBytes = fs.readFileSync(path.join(clone, bridge), 'utf8');
        assert(entryBytes.includes('\r\n') && bridgeBytes.includes('\r\n'));
        const materialize = () => materializeExtensions(clone, FRAMEWORK_DIR) as {
          entryFilesWritten: string[]; entryFilesRetained: string[]; bridges: EmitInstanceSkillBridgeResult[];
        };
        assert(inspectInstanceSkillBridgeArtifacts({ repoRoot: clone, frameworkDir: FRAMEWORK_DIR, agentAdapter: 'claude', skills: skills(clone) })
          .some(row => row.path === bridge && row.state === 'present'));
        const unchanged = materialize();
        assert.deepStrictEqual(unchanged.entryFilesWritten, []);
        assert.deepStrictEqual(unchanged.entryFilesRetained, []);
        assert.deepStrictEqual(unchanged.bridges[0].filesWritten, []);
        assert.deepStrictEqual(unchanged.bridges[0].driftedFiles, []);
        assert.strictEqual(fs.readFileSync(entry, 'utf8'), entryBytes);
        assert.strictEqual(fs.readFileSync(path.join(clone, bridge), 'utf8'), bridgeBytes);

        const hostNotes = '\r\n# Host notes\nA manual LF line\r\n';
        fs.appendFileSync(entry, hostNotes);
        const changed = path.join(clone, changedBridge);
        const ownerEdit = fs.readFileSync(changed, 'utf8') + '\r\nHandwritten instruction.\r\n';
        fs.writeFileSync(changed, ownerEdit);
        const selection = path.join(clone, 'doc/extensions/manifest.yaml');
        const manifest = YAML.parse(fs.readFileSync(selection, 'utf8'));
        for (const id of ['provider-fresh', 'provider-edited']) manifest.plugins[id].enabled = false;
        fs.writeFileSync(selection, YAML.stringify(manifest));

        const refreshed = materialize();
        assert.deepStrictEqual(refreshed.entryFilesWritten, ['CLAUDE.md']);
        assert.deepStrictEqual(refreshed.entryFilesRetained, []);
        assert(refreshed.bridges[0].filesRemoved.includes(bridge));
        assert(refreshed.bridges[0].driftedFiles.includes(changedBridge));
        assert.strictEqual(fs.readFileSync(changed, 'utf8'), ownerEdit);
        const updated = fs.readFileSync(entry, 'utf8');
        assert(updated.endsWith(hostNotes) && !updated.includes('provider-fresh'));
        assert(!updated.slice(0, -hostNotes.length).replace(/\r\n/g, '').includes('\n'));

        manifest.plugins['provider-fresh'].enabled = true;
        fs.writeFileSync(selection, YAML.stringify(manifest));
        materialize();
        const bodyEdit = fs.readFileSync(entry, 'utf8').replace('调用对应桥接入口', '宿主另有桥接约定');
        fs.writeFileSync(entry, bodyEdit);
        manifest.plugins['provider-fresh'].enabled = false;
        fs.writeFileSync(selection, YAML.stringify(manifest));
        assert(materialize().entryFilesRetained.includes('CLAUDE.md'));
        assert.strictEqual(fs.readFileSync(entry, 'utf8'), bodyEdit);
      } finally {
        fs.rmSync(parent, { recursive: true, force: true });
        clearFrameworkConfigCache();
      }
    },
  },
  {
    name: 'materialize updates its signed block in an untracked CRLF entry and retains modified blocks',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ext-untracked-eol-'));
      try {
        write(path.join(root, 'framework.config.json'), JSON.stringify({
          project_profile: { name: 'generic' }, materialized_adapters: ['claude'],
        }));
        const entry = path.join(root, 'CLAUDE.md');
        const handwritten = '# Host notes\r\nOwner-maintained guidance.\r\n';
        write(entry, handwritten);
        putSkill(root, 'manual-style', '# Registered skill\n');
        const manifestPath = path.join(root, 'doc/extensions/manifest.yaml');
        const manifest = YAML.parse(fs.readFileSync(manifestPath, 'utf8'));
        const enable = (enabled: boolean) => {
          manifest.plugins['provider-manual-style'].enabled = enabled;
          fs.writeFileSync(manifestPath, YAML.stringify(manifest));
          return materializeExtensions(root, FRAMEWORK_DIR);
        };
        assert.deepStrictEqual(enable(true).entryFilesWritten, ['CLAUDE.md']);
        const initial = fs.readFileSync(entry, 'utf8');
        assert(initial.startsWith(handwritten) && initial.includes('provider-manual-style'));
        assert(!initial.replace(/\r\n/g, '').includes('\n'));
        assert.deepStrictEqual(enable(true).entryFilesWritten, []);
        assert.deepStrictEqual(enable(false).entryFilesRetained, []);
        const disabled = fs.readFileSync(entry, 'utf8');
        assert(disabled.startsWith(handwritten) && !disabled.includes('provider-manual-style'));

        const actualEdit = initial.replace('provider-manual-style', 'provider-host-edited');
        const mixedEol = initial.replace(/(调用对应桥接入口[^\r\n]+)\r\n/, '$1\n');
        for (const changed of [actualEdit, mixedEol]) {
          assert.notStrictEqual(changed, initial);
          fs.writeFileSync(entry, changed);
          assert.deepStrictEqual(enable(false).entryFilesRetained, ['CLAUDE.md']);
          assert.strictEqual(fs.readFileSync(entry, 'utf8'), changed);
        }
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
        clearFrameworkConfigCache();
      }
    },
  },
  {
    name: 'ownership 三态：规范孤儿清理、漂移保留、无标记不接管',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ext-ownership-'));
      putSkill(root, 'owned', '# Owned\n');
      emitInstanceSkillBridge({ repoRoot: root, skills: skills(root), frameworkDir: FRAMEWORK_DIR, agentAdapter: 'cursor' });
      const owned = path.join(root, '.cursor/skills/owned/SKILL.md');
      fs.appendFileSync(owned, '\nmanual drift\n', 'utf8');
      putPlugin(root, 'provider-owned', { selection: { enabled: false } });
      const drift = emitInstanceSkillBridge({ repoRoot: root, skills: skills(root), frameworkDir: FRAMEWORK_DIR, agentAdapter: 'cursor' });
      assert(drift.driftedFiles.some(item => item.endsWith('owned/SKILL.md')));
      assert(fs.existsSync(owned), 'drifted owned file must stay');

      putSkill(root, 'clean', '# Clean\n');
      emitInstanceSkillBridge({ repoRoot: root, skills: skills(root), frameworkDir: FRAMEWORK_DIR, agentAdapter: 'cursor' });
      const clean = path.join(root, '.cursor/skills/clean/SKILL.md');
      putPlugin(root, 'provider-clean', { selection: { enabled: false } });
      const removed = emitInstanceSkillBridge({ repoRoot: root, skills: skills(root), frameworkDir: FRAMEWORK_DIR, agentAdapter: 'cursor' });
      assert(removed.filesRemoved.some(item => item.endsWith('clean/SKILL.md')));
      assert(!fs.existsSync(clean), 'canonical orphan must be removed');

      putSkill(root, 'manual', '# Source\n');
      const manual = path.join(root, '.cursor/skills/manual/SKILL.md');
      write(manual, '# user file\n');
      const untouched = emitInstanceSkillBridge({ repoRoot: root, skills: skills(root), frameworkDir: FRAMEWORK_DIR, agentAdapter: 'cursor' });
      assert(untouched.untouchedFiles.some(item => item.endsWith('manual/SKILL.md')));
      assert.strictEqual(fs.readFileSync(manual, 'utf8'), '# user file\n');
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: '按实际冲突逐文件覆盖、整批预检零写入，含空格路径的回执命令可原样执行',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ext-overwrite-'));
      try {
        const { frameworkRoot, harnessDir } = provisionFrameworkUnder(root, { linkDependencies: true });
        const runCli = (...args: string[]) => spawnSync(process.execPath, [
          ...testCliArgs(path.join(FRAMEWORK_DIR, 'harness/scripts/extension.ts')), ...args, '--project-root', root,
        ], { cwd: harnessDir, encoding: 'utf8', timeout: 10_000, windowsHide: true });
        const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8');
        const put = (relative: string, body: string) => write(path.join(root, relative), body);
        const materialize = (overwrite: readonly string[] = []) => materializeExtensions(root, frameworkRoot, undefined, undefined, overwrite) as {
          bridges: EmitInstanceSkillBridgeResult[]; overwriteCommand?: string;
        };
        put('framework.config.json', JSON.stringify({
          project_profile: { name: 'generic' },
          materialized_adapters: ['deepseek-harness', 'opencode', 'generic', 'claude'],
          paths: { agent_bundle_root: 'owner tools' },
        }));
        putPlugin(root, 'devops', {
          declaration: { provides: { skills: { story: 'base/real/SKILL.md', account: 'reports/daily/SKILL.md', linked: 'link/SKILL.md' } } },
          files: { 'base/real/SKILL.md': '# Story\n', 'reports/daily/SKILL.md': '# Account\n', 'link/SKILL.md': '# Link\n' },
        });
        materialize();
        const unmarked = '.dsh/skills/story/SKILL.md';
        const obsoleteMarker = '.opencode/skill/story/SKILL.md';
        const edited = 'owner tools/skills/story/SKILL.md';
        const selected = [unmarked, obsoleteMarker, edited];
        const canonical = selected.map(read);
        const oldOrphan = '.opencode/skill/retired/SKILL.md';
        const malformed = '---\n# agent-maison:instance-extension-bridge {"kind":"skill_stub","bridgeId":"story"}\n---\n';
        put(oldOrphan, malformed);
        put(unmarked, '# 旧版薄入口\n');
        put(obsoleteMarker, malformed);
        put(edited, read(edited) + '\n手写修改\n');
        const unsafe = '.claude/commands/story.md';
        fs.unlinkSync(path.join(root, unsafe));
        put(unsafe + '/keep.txt', '目录内文件\n');
        const linkedDir = 'owner tools/skills/linked';
        const linked = linkedDir + '/SKILL.md';
        fs.unlinkSync(path.join(root, linked));
        fs.rmdirSync(path.join(root, linkedDir));
        put('link-target/SKILL.md', '# Outside adapter\n');
        fs.symlinkSync(path.join(root, 'link-target'), path.join(root, linkedDir), process.platform === 'win32' ? 'junction' : 'dir');
        const preserved = [...selected, oldOrphan, unsafe + '/keep.txt', linked] as const;
        const before = preserved.map(read);

        const receipt = materialize();
        assert.deepStrictEqual(preserved.map(read), before);
        const conflicts = receipt.bridges.flatMap(bridge => bridge.conflicts);
        assert.deepStrictEqual(conflicts.filter(item => item.overwriteAllowed).map(item => [item.path, item.state]),
          [[unmarked, 'unowned'], [obsoleteMarker, 'drifted'], [edited, 'drifted']]);
        assert(conflicts.every(item => !item.written));
        assert(conflicts.some(item => item.path === oldOrphan && !item.overwriteAllowed && !item.pluginId));
        for (const relative of [unsafe, linked]) {
          assert(conflicts.some(item => item.path === relative && item.state === 'unsafe' && !item.overwriteAllowed));
          assert(!receipt.overwriteCommand?.includes(relative));
        }
        assert(receipt.overwriteCommand?.includes(`"${edited}"`));
        assert.strictEqual(receipt.overwriteCommand, inspectInstanceExtensions(root, frameworkRoot).overwriteCommand);

        const rootEntry = '# Host entry\n';
        put('AGENTS.md', rootEntry);
        const ordinaryMissing = '.dsh/skills/account/SKILL.md';
        fs.unlinkSync(path.join(root, ordinaryMissing));
        git(root, ['init', '-q']);
        const deletedCache = 'doc/extensions/deleted-demo/node_modules/keep.txt';
        maintainExtensionIgnore(path.join(root, 'doc/extensions'), [['deleted-demo', []]]);
        put(deletedCache, '# Pending orphan cleanup\n');
        const command = runCli('materialize', '--overwrite', unmarked, '--overwrite', unsafe);
        assert.strictEqual(command.status, 1, String(command.error ?? (command.stderr + command.stdout)));
        assert(command.stderr.includes(unsafe), command.stderr);
        for (const invalid of [oldOrphan, linked, '../outside.md']) assert.throws(
          () => materialize([unmarked, invalid]),
          (error: Error) => error.message.includes(invalid),
        );
        assert.deepStrictEqual(preserved.map(read), before);
        assert.strictEqual(read('AGENTS.md'), rootEntry);
        assert(!fs.existsSync(path.join(root, ordinaryMissing)));
        assert.strictEqual(read(deletedCache), '# Pending orphan cleanup\n');

        const manual = '.claude/commands/account.md';
        put(manual, '# New host entry, never authorized\n');
        const applied = spawnSync(receipt.overwriteCommand!, { cwd: root, encoding: 'utf8', shell: true, timeout: 10_000, windowsHide: true });
        assert.strictEqual(applied.status, 0, String(applied.error ?? (applied.stderr + applied.stdout)));
        const assertBridgeContents = () => {
          assert.deepStrictEqual(selected.map(read), canonical);
          assert.deepStrictEqual(preserved.slice(selected.length).map(read), before.slice(selected.length));
          assert.strictEqual(read(manual), '# New host entry, never authorized\n');
        };
        assertBridgeContents();
        assert(materialize(selected).bridges.every(bridge => bridge.filesWritten.length === 0));
        assertBridgeContents();
        assert(!fs.existsSync(path.join(root, deletedCache)));
        const verify = runCli('verify', '--json');
        assert.strictEqual(verify.status, 0, verify.stderr + verify.stdout);
        const report = JSON.parse(verify.stdout).inspection;
        assert(report.overwriteCommand.includes(manual) && !report.overwriteCommand.includes(oldOrphan));
        assert(report.findings.some((finding: { path?: string; suggestion?: string }) =>
          finding.path === unsafe && finding.suggestion?.includes('手工处理')));
        assert(report.findings.some((finding: { path?: string; suggestion?: string }) =>
          finding.path === oldOrphan && finding.suggestion?.includes('手工处理')));

        putPlugin(root, 'devops', { selection: { enabled: false } });
        materialize();
        assert(selected.every(relative => !fs.existsSync(path.join(root, relative))));
        assert.strictEqual(read(manual), '# New host entry, never authorized\n');
        assert.strictEqual(read(oldOrphan), malformed);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
        clearFrameworkConfigCache();
      }
    },
  },
  {
    name: '实际文件系统的大小写别名共用目标身份，检视、覆盖和孤儿清理保留原拼写',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ext-case-bridge-'));
      try {
        write(path.join(root, 'framework.config.json'), JSON.stringify({
          project_profile: { name: 'generic' }, materialized_adapters: ['opencode', 'generic', 'chrys', 'claude'],
          paths: { agent_bundle_root: '.Agents' },
        }));
        putSkill(root, 'story', '# Story\n');
        const disk = '.opencode/skill/Story/SKILL.md';
        const declared = '.opencode/skill/story/SKILL.md';
        const command = '.claude/commands/Story.MD';
        const declaredCommand = '.claude/commands/story.md';
        const bytes = '# Existing host bridge\n';
        write(path.join(root, disk), bytes);
        write(path.join(root, command), bytes);
        const sameFile = fs.existsSync(path.join(root, declared));
        const materialize = (overwrite: string[] = []) => materializeExtensions(root, FRAMEWORK_DIR, undefined, undefined, overwrite) as {
          bridges: EmitInstanceSkillBridgeResult[]; overwriteCommand?: string;
        };
        const report = materialize();
        assert.strictEqual(report.bridges.flatMap(item => item.filesWritten).filter(item => /^\.agents\//i.test(item)).length, sameFile ? 1 : 2);
        assert.strictEqual(fs.readFileSync(path.join(root, disk), 'utf8'), bytes);
        const inspect = () => inspectInstanceExtensions(root, FRAMEWORK_DIR).rows.filter(row => row.type === 'bridge' && row.timing.startsWith('adapter=opencode'));
        if (sameFile) {
          assert.deepStrictEqual(inspect().map(row => [row.source, row.status]), [[disk, 'unowned']]);
          assert(report.overwriteCommand?.includes(disk));
          const applied = materialize([declared, disk, declaredCommand]);
          assert.deepStrictEqual(applied.bridges.flatMap(item => item.filesWritten), [disk, command]);
          assert(applied.bridges[0].conflicts.some(item => item.path === disk && item.written));
        } else {
          assert.throws(() => materialize([disk]), /不是当前可安全物化的扩展桥/);
          assert.deepStrictEqual(inspect().map(row => [row.source, row.status]), [[declared, 'present']]);
        }
        const ready = fs.readFileSync(path.join(root, declared), 'utf8');
        assert(ready.includes('name: story'));
        assert(materialize().bridges.every(item => item.filesWritten.length === 0 && item.filesRemoved.length === 0));
        assert.strictEqual(fs.readFileSync(path.join(root, declared), 'utf8'), ready);
        assert.deepStrictEqual(inspect().map(row => [row.source, row.status]), [[sameFile ? disk : declared, 'present']]);
        putPlugin(root, 'provider-story', { selection: { enabled: false } });
        materialize();
        for (const target of [declared, declaredCommand]) assert(!fs.existsSync(path.join(root, target)));
        for (const target of [disk, command]) {
          if (sameFile) assert(!fs.existsSync(path.join(root, target)));
          else assert.strictEqual(fs.readFileSync(path.join(root, target), 'utf8'), bytes);
        }
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
        clearFrameworkConfigCache();
      }
    },
  },
  {
    name: '缺失桥的最近存在父目录不可写时报告手工处理，并在混合授权整批写入前拒绝',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ext-readonly-bridge-'));
      const nativeFs = require('fs') as typeof fs;
      const accessSync = nativeFs.accessSync;
      const parent = path.join(root, '.opencode/skill');
      try {
        write(path.join(root, 'framework.config.json'), JSON.stringify({
          project_profile: { name: 'generic' }, materialized_adapters: ['claude', 'opencode', 'deepseek-harness'],
        }));
        putSkill(root, 'story', '# Story\n');
        const conflict = '.claude/commands/story.md';
        const missing = '.opencode/skill/story/SKILL.md';
        const original = '# Existing host bridge\n';
        write(path.join(root, conflict), original);
        fs.mkdirSync(parent, { recursive: true });
        if (process.platform !== 'win32') fs.chmodSync(parent, 0o555);
        const blocked = fs.realpathSync.native(parent);
        try {
          accessSync(blocked, fs.constants.W_OK | fs.constants.X_OK);
          // Windows ACL and privileged POSIX runners may allow writes despite chmod.
          nativeFs.accessSync = (file, mode) => {
            if (file === blocked && mode && (mode & fs.constants.W_OK)) throw Object.assign(new Error('EACCES fixture permission denied'), { code: 'EACCES' });
            return accessSync(file, mode);
          };
        } catch (error) { assert.strictEqual((error as NodeJS.ErrnoException).code, 'EACCES'); }

        const report = inspectInstanceExtensions(root, FRAMEWORK_DIR);
        assert(report.findings.some(item => item.path === missing && item.code === 'extension_bridge_unsafe'
          && !item.overwriteAllowed && item.suggestion?.includes('手工处理')));
        assert(report.overwriteCommand?.includes(conflict) && !report.overwriteCommand.includes(missing));
        assert.throws(() => materializeExtensions(root, FRAMEWORK_DIR, undefined, undefined, [conflict, missing]),
          (error: Error) => error.message.includes(missing));
        assert.strictEqual(fs.readFileSync(path.join(root, conflict), 'utf8'), original);
        for (const relative of [missing, '.dsh/skills/story/SKILL.md', 'AGENTS.md', 'CLAUDE.md']) {
          assert(!fs.existsSync(path.join(root, relative)), relative);
        }
        const normal = materializeExtensions(root, FRAMEWORK_DIR) as { bridges: EmitInstanceSkillBridgeResult[] };
        assert(normal.bridges.some(item => item.conflicts.some(entry => entry.path === missing && !entry.overwriteAllowed && !entry.written)));
        assert(fs.existsSync(path.join(root, '.dsh/skills/story/SKILL.md')));
        assert(!fs.existsSync(path.join(root, missing)));
        assert.strictEqual(fs.readFileSync(path.join(root, conflict), 'utf8'), original);
      } finally {
        nativeFs.accessSync = accessSync;
        if (process.platform !== 'win32' && fs.existsSync(parent)) fs.chmodSync(parent, 0o755);
        fs.rmSync(root, { recursive: true, force: true });
        clearFrameworkConfigCache();
      }
    },
  },
  {
    name: '带连字符前缀的 Skill ID 可由所生成的命令准备，井号文件夹的 URI 链接可打开原件',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ext-bridge-uri-'));
      try {
        const { frameworkRoot } = provisionFrameworkUnder(root, { linkDependencies: true });
        write(path.join(root, 'framework.config.json'), JSON.stringify({ project_profile: { name: 'generic' } }));
        const source = 'components/C#/SKILL.md';
        putPlugin(root, 'devops', {
          declaration: { provides: { skills: { '-story': source } } },
          files: { [source]: '# Story\n' },
        });
        const emitted = emitInstanceSkillBridge({ repoRoot: root, frameworkDir: frameworkRoot, agentAdapter: 'opencode', skills: skills(root) });
        assert.deepStrictEqual(emitted.filesWritten, ['.opencode/skill/story/SKILL.md']);
        const bridge = path.join(root, emitted.filesWritten[0]);
        const markdown = fs.readFileSync(bridge, 'utf8');
        const command = /^~~~shell\n([^\n]+)\n~~~$/m.exec(markdown)?.[1];
        assert(command?.endsWith('--plugin devops --skill=-story'));
        const destination = /\]\(<([^>]+)>\)/.exec(markdown)?.[1];
        assert(destination?.includes('/C%23/SKILL.md'));
        const sourcePath = path.join('doc/extensions/devops', source);
        assert.strictEqual(fileURLToPath(new URL(destination!, pathToFileURL(bridge))), path.join(root, sourcePath));
        assert.strictEqual(fs.readFileSync(path.join(root, sourcePath), 'utf8'), '# Story\n');
        const result = spawnSync(command!, { cwd: root, encoding: 'utf8', shell: true, timeout: 10_000, windowsHide: true });
        assert.strictEqual(result.status, 0, String(result.error ?? (result.stderr + result.stdout)));
        assert.strictEqual(JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))).path, sourcePath.replace(/\\/g, '/'));
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
        clearFrameworkConfigCache();
      }
    },
  },
  {
    name: '旧版规范 bridge 即使字节匹配也保持 unowned/untouched',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ext-legacy-unowned-'));
      putSkill(root, 'legacy', '# Legacy\n');
      const targetRel = '.cursor/skills/legacy/SKILL.md';
      const target = path.join(root, targetRel);
      const legacy = '# 跳板文件\n\n完整 Skill 定义请阅读：doc/extensions/skills/legacy/SKILL.md\n';
      write(target, legacy);
      const before = inspectInstanceSkillBridgeArtifacts({
        repoRoot: root, skills: skills(root), frameworkDir: FRAMEWORK_DIR, agentAdapter: 'cursor',
      });
      assert(before.some(item => item.path === targetRel && item.state === 'unowned'));
      const result = emitInstanceSkillBridge({ repoRoot: root, skills: skills(root), frameworkDir: FRAMEWORK_DIR, agentAdapter: 'cursor' });
      assert(result.untouchedFiles.includes(targetRel), JSON.stringify(result));
      assert(!result.filesWritten.includes(targetRel), JSON.stringify(result));
      assert.strictEqual(fs.readFileSync(target, 'utf8'), legacy);
      fs.rmSync(root, { recursive: true, force: true });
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
