import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import { applyInstanceExtensions, extensionRequirementGaps, loadInstanceExtensions, readExtensionTimings, REQUEST_DELIVERY_TIMING } from '../../extension-loader';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { checkExtensionManifest } from '../../scripts/utils/extension-runtime';
import { buildAgentsTemplateVars } from '../../scripts/utils/template-renderer';
import type { HarnessResolvedProfile } from '../../scripts/utils/types';
import { runUnitCases } from '../utils/unit-cases';
import { putPlugin } from './extension-test-fixture';

const frameworkRoot = path.resolve(__dirname, '../../..');
const ext = 'doc/extensions';
const author = 'feature.before_phase_work@1';
const projectEntry = 'project.entry@1';
const guide = { at: author, phase: 'coding', kind: 'knowledge', ref: 'knowledge/guide.md', enabled_by_default: true };
const file = (root: string, relative: string, value: string) => {
  const absolute = path.join(root, relative);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, value);
  return absolute;
};

const cases: { name: string; run(root: string): void }[] = [
  { name: '空目录和未登记包均不产生贡献', run(root) {
    assert.equal(loadInstanceExtensions(root).rootDir, null);
    file(root, ext + '/unregistered/manifest.yaml', 'schema_version: "2.0"\nkind: plugin\nname: unregistered\nversion: "1"\n');
    file(root, ext + '/skills/legacy/SKILL.md', '# absent');
    const bundle = loadInstanceExtensions(root);
    assert.equal(bundle.manifestPath, null);
    assert.deepEqual(bundle.manualSkills, []);
    assert.deepEqual(bundle.bindings, []);
    assert.deepEqual(bundle.errors, []);
  } },
  { name: '识别已发布平铺、内测格式和损坏的新清单，活动旧根只读且不阻断普通业务', run(root) {
    const resource = file(root, ext + '/skills/old/SKILL.md', '# legacy');
    const cases = [
      { raw: { schema_version: '1.0', name: 'old', provides: { skills: ['old'] } }, code: 'manifest_legacy_layout' },
      { raw: { schema_version: '1.1', name: 'old', provides: {} }, code: 'manifest_legacy_layout' },
      { raw: { schema_version: '2.0', name: 'old', installations: {} }, code: 'manifest_legacy_layout' },
      { raw: { schema_version: '2.1', name: 'old', installations: {} }, code: 'manifest_legacy_layout' },
      { raw: { schema_version: '2.0', plugins: {} }, code: 'manifest_kind' },
      { raw: { schema_version: '2.0', kind: 'plugin', name: 'old', version: '1' }, code: 'manifest_kind' },
      { raw: { schema_version: '2.0', kind: 'host', name: 'old', plugins: {} }, code: 'manifest_unknown_field' },
      { raw: { schema_version: '2.0', kind: 'host', plugins: [] }, code: 'plugins_shape' },
      { raw: { schema_version: '3.0', kind: 'host', plugins: {} }, code: 'manifest_schema_version' },
    ];
    for (const { raw, code } of cases) {
      const yaml = YAML.stringify(raw);
      const manifest = file(root, ext + '/manifest.yaml', yaml);
      const view = loadInstanceExtensions(root);
      assert.equal(view.manifestUsable, false);
      assert.equal(view.errors[0]?.code, code);
      assert.deepEqual(view.manualSkills, []);
      assert.equal(checkExtensionManifest(view)[0]?.status, code === 'manifest_legacy_layout' ? 'WARN' : 'FAIL');
      assert.equal(fs.readFileSync(resource, 'utf8'), '# legacy');
      assert.equal(fs.readFileSync(manifest, 'utf8'), yaml);
    }
    file(root, ext + '/manifest.yaml', 'bad: [');
    assert.equal(loadInstanceExtensions(root).errors[0]?.code, 'manifest_yaml_parse');
  } },
  { name: '两个包的同名知识、动作与绑定按包解析，关闭其一保留另一包', run(root) {
    const declaration = (tool: string) => ({
      provides: { mcp_actions: { fetch: { tool, required: true, produces: ['doc/report.json'], usage: 'fetch data' } } },
      bindings: { guide, fetch: { at: author, phase: 'coding', kind: 'action', ref: 'fetch' } },
    });
    putPlugin(root, 'one', { declaration: declaration('host.one'), files: { [guide.ref]: 'one' } });
    putPlugin(root, 'two', { declaration: declaration('host.two'), files: { [guide.ref]: 'two' } });
    const resolved = loadInstanceExtensions(root);
    assert.deepEqual(resolved.errors, []);
    assert.deepEqual(resolved.bindings.filter(row => row.action).map(row => [row.ability, row.action?.tool]), [['one', 'host.one'], ['two', 'host.two']]);
    assert.deepEqual(resolved.bindings.filter(row => row.absPath).map(row => fs.readFileSync(row.absPath!, 'utf8')), ['one', 'two']);
    putPlugin(root, 'one', { declaration: declaration('host.one'), selection: { enabled: false } });
    assert.deepEqual(loadInstanceExtensions(root).bindings.filter(row => row.enabled).map(row => row.ability), ['two', 'two']);
  } },
  { name: '多个手动 Skill、UT 目录资产、规则与能力覆盖，冲突记录双方插件', run(root) {
    const declaration = { provides: {
      skills: { first: 'base/first/SKILL.md', second: 'reporting/stats/SKILL.md' },
      skill_assets: { 'business-ut': { sample_flow_dir: 'templates' } },
      capabilities: { 'coding.compile': { provider: 'provider.mjs', severity: 'MAJOR' } },
      phase_rules_overlays: { review: 'overlay.yaml' },
    } };
    const files = { 'base/first/SKILL.md': '# first', 'reporting/stats/SKILL.md': '# second',
      'provider.mjs': 'export default {}', 'overlay.yaml': '{}', 'templates/sample.md': '# sample' };
    putPlugin(root, 'one', { declaration, files });
    const two = putPlugin(root, 'two', { declaration, files });
    const base: HarnessResolvedProfile = { name: 'generic', profileDir: root, yaml: { name: 'generic' },
      phasesDisabled: new Set(), capabilities: { 'coding.compile': { provider: 'profile', severity: 'BLOCKER' } }, personalPrerequisites: {} };
    const profile = applyInstanceExtensions(base, root);
    const bundle = profile.extensionBundle!;
    assert.equal(profile.capabilities['coding.compile']?.provider, path.join(two, 'provider.mjs'));
    assert.equal(bundle.phaseRuleOverlayPaths.review, path.join(two, 'overlay.yaml'));
    assert.equal(bundle.skillAssetAbsPaths['business-ut'].sample_flow_dir, path.join(two, 'templates'));
    assert.deepEqual(bundle.manualSkills.map(row => [row.pluginId, row.skillId]), [['one', 'first'], ['one', 'second'], ['two', 'first'], ['two', 'second']]);
    assert.deepEqual(bundle.plugins.two.skills.map(row => row.absPath), [path.join(two, 'base/first/SKILL.md'), path.join(two, 'reporting/stats/SKILL.md')]);
    assert(bundle.errors.some(error => error.code === 'plugin_contribution_conflict' && error.message.includes('one') && error.message.includes('two')));
  } },
  { name: 'Skill 映射只加载安全可读的包内文件，坏条目保留声明诊断', run(root) {
    for (const [index, skills] of [['old'], 'old', [{ id: 'old', path: 'SKILL.md' }], null].entries()) {
      putPlugin(root, `old-${index}`, { declaration: { provides: { skills } } });
    }
    const provider = putPlugin(root, 'unsafe', {
      declaration: { provides: { skills: {
        valid: 'base/SKILL.md', 'invalid id': 'base/SKILL.md', missing: 'missing/SKILL.md',
        outside: '../other/SKILL.md', alias: 'aliases/SKILL.md', wrong: 'base/readme.md', shorthand: true,
      } } },
      files: { 'base/SKILL.md': '# body', 'base/readme.md': '# body' },
    });
    file(root, ext + '/other/SKILL.md', '# neighbor');
    fs.mkdirSync(path.join(provider, 'aliases'));
    fs.linkSync(path.join(provider, 'base/readme.md'), path.join(provider, 'aliases/SKILL.md'));
    const bundle = loadInstanceExtensions(root);
    assert.deepEqual(bundle.manualSkills.map(skill => skill.skillId), ['valid']);
    assert.equal(bundle.errors.filter(issue => issue.code === 'provides_skills').length, 4);
    for (const id of ['invalid id', 'missing', 'outside', 'alias', 'wrong', 'shorthand']) {
      assert(bundle.errors.some(issue => issue.code === 'skill_missing' && issue.path === path.join(provider, 'manifest.yaml')
        && issue.message.includes(`provides.skills.${id}`)), id);
    }
  } },
  { name: '来源默认与宿主开关分离，未知字段和无效时点定位到声明', run(root) {
    const source = path.join(root, 'source');
    file(source, 'manifest.yaml', YAML.stringify({ schema_version: '2.0', kind: 'plugin', name: 'select', version: '1.0.0',
      bindings: { guide, bad: { ...guide, at: 'feature.invented@1' }, beyond: { ...guide, ref: '../outside.md' },
        unrelated: { ...guide, phase: 'catalog' } },
    }));
    file(source, guide.ref, '# guide');
    const options = { projectRoot: root, frameworkRoot, ability: 'select' };
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { ...options, source }));
    assert.equal(loadInstanceExtensions(root).bindings.find(row => row.id === 'guide')?.enabled, true);
    withExtensionWrite(root, frameworkRoot, () => changeExtension('disable', { ...options, binding: 'guide' }));
    const host = loadInstanceExtensions(root);
    assert.equal(host.bindings.find(row => row.id === 'guide')?.enabled, false);
    assert(host.errors.some(error => error.code === 'extension_binding_unknown_timing' && error.bindingId === 'bad'));
    assert(host.bindings.find(row => row.id === 'beyond')?.issue);
    assert(host.bindings.find(row => row.id === 'unrelated')?.issue);
  } },
  { name: '时点覆盖进入实际 Feature、设计和 Hook，未知绑定及不兼容类型被识别', run(root) {
    putPlugin(root, 'rules', {
      declaration: { bindings: { guide, design: guide, hook: { at: 'harness.pre_check@1', phase: 'coding', kind: 'action', ref: 'hooks/check.mjs' }, bad: guide } },
      selection: { binding_overrides: { guide: { at: author, phase: 'review' }, design: { at: 'component-design.before_discovery@1' },
        hook: { at: 'harness.pre_phase@1', phase: 'review' }, bad: { at: 'feature.before_phase_verify@1', phase: 'coding' },
        'unused-id': { at: author, phase: 'review' } } },
      files: { [guide.ref]: '# guide', 'hooks/check.mjs': 'export default () => ({})' },
    });
    const bundle = loadInstanceExtensions(root);
    const active = bundle.bindings.filter(row => row.enabled).map(row => [row.id, row.at, row.phase, row.hookEvent]);
    assert.deepEqual(active, [['guide', author, 'review', undefined], ['design', 'component-design.before_discovery@1', undefined, undefined],
      ['hook', 'harness.pre_phase@1', 'review', 'pre_phase']]);
    assert(bundle.errors.some(error => error.code === 'installation_binding_override' && error.bindingId === 'bad'));
    assert(bundle.errors.some(error => error.code === 'installation_binding_selection' && error.message.includes('unused-id')));
  } },
  { name: '可选成文规则须宿主显式启用，本地写作知识独立于外写动作', run(root) {
    const source = path.join(root, 'source');
    file(source, 'manifest.yaml', YAML.stringify({ schema_version: '2.0', kind: 'plugin', name: 'story', version: '1',
      bindings: {
        policy: { at: REQUEST_DELIVERY_TIMING, purpose: 'rule', kind: 'action', ref: 'policy.mjs', enabled_by_default: false },
        writing: { at: REQUEST_DELIVERY_TIMING, purpose: 'author', kind: 'knowledge', ref: 'writing.md', document: 'AR/story.md', enabled_by_default: true },
      } }));
    file(source, 'policy.mjs', 'export default () => ({status:"success"})');
    file(source, 'writing.md', '# Story');
    const options = { projectRoot: root, frameworkRoot, ability: 'story' };
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { ...options, source }));
    let bundle = loadInstanceExtensions(root);
    assert.deepEqual(bundle.errors, []);
    assert.deepEqual(bundle.bindings.map(row => [row.id, row.selected, row.enabled, row.document]), [
      ['policy', false, false, undefined], ['writing', true, true, 'AR/story.md'],
    ]);
    withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { ...options, binding: 'policy' }));
    bundle = loadInstanceExtensions(root);
    assert(bundle.bindings.every(row => row.selected && row.enabled));
    assert(bundle.bindings.every(row => row.phase === undefined && row.hookEvent === undefined));
  } },
  { name: '交付声明核成果入口、资源用途、普通文件、角色时点且不可改作 phase hook', run(root) {
    const writing = { at: REQUEST_DELIVERY_TIMING, purpose: 'author', kind: 'knowledge', ref: 'writing.md', document: 'AR/story.md' };
    const policy = { at: REQUEST_DELIVERY_TIMING, purpose: 'rule', kind: 'action', ref: 'local.mjs', enabled_by_default: false };
    const archive = { at: REQUEST_DELIVERY_TIMING, purpose: 'external_write', kind: 'action', ref: 'archive.mjs' };
    const tool = { at: REQUEST_DELIVERY_TIMING, purpose: 'tool', kind: 'action', ref: 'local.mjs' };
    const reader = { at: REQUEST_DELIVERY_TIMING, purpose: 'review', kind: 'knowledge', ref: 'reading.md' };
    const source = { path: 'AR/story-src', match: 'directory', purpose: '编辑源', delivery: 'production' };
    const local = { path: 'AR/view.png', match: 'exact', purpose: '本地图', required: true };
    const upload = { path: 'AR/payment.svg', match: 'exact', purpose: '正式附件', delivery: 'archive', remote_name: 'payment.svg', editor_source_required: true };
    const localWithSource = { path: 'AR/figures', match: 'directory', purpose: '有编辑源的本地图集合', editor_source_required: true };
    const bad = {
      auto_policy: { ...policy, enabled_by_default: true },
      auto_archive: { ...archive, enabled_by_default: true },
      guide_indexes: { ...guide, indexes: [{ path: 'knowledge/manifest.yaml' }] },
      missing_doc: { ...writing, document: undefined },
      escaped_doc: { ...writing, document: '../story.md' },
      old_archive: { ...archive, document: writing.document },
      archive_paths: { ...archive, write_paths: [source] },
      policy_knowledge: { ...policy, kind: 'knowledge', ref: 'writing.md' },
      tool_knowledge: { ...tool, kind: 'knowledge', ref: 'writing.md' },
      reviewer_action: { ...reader, kind: 'action', ref: 'local.mjs' },
      wrong_format: { ...reader, ref: 'local.mjs' },
      tool_escape: { ...tool, ref: '../local.mjs' },
      whole_root: { ...writing, write_paths: [{ ...source, path: '.' }] },
      document_overlap: { ...writing, write_paths: [{ ...source, path: 'AR' }] },
      resource_overlap: { ...writing, write_paths: [source, { ...local, path: 'AR/story-src/view.png' }] },
      required_production: { ...writing, write_paths: [{ ...source, required: true }] },
      editor_source_production: { ...writing, write_paths: [{ ...source, editor_source_required: true }] },
      editor_source_false: { ...writing, write_paths: [{ ...local, editor_source_required: false }] },
      editor_source_string: { ...writing, write_paths: [{ ...upload, editor_source_required: 'true' }] },
      directory_name: { ...writing, write_paths: [{ ...upload, match: 'directory' }] },
      local_name: { ...writing, write_paths: [{ ...local, remote_name: 'view.png' }] },
      invalid_delivery: { ...writing, write_paths: [{ ...local, delivery: ['local'] }] },
      duplicate_name: { ...writing, write_paths: [upload, { ...upload, path: 'AR/another.svg' }] },
      override_from: tool, override_to: guide,
    };
    putPlugin(root, 'story', { declaration: { bindings: {
      writing: { ...writing, write_paths: [source, local, upload, localWithSource] }, policy, archive, tool, reader, ...bad,
    } }, selection: { bindings: { writing: true, policy: false, archive: true, tool: true, reader: true }, binding_overrides: { override_from: { at: 'harness.pre_phase@1', phase: 'review' },
      override_to: { at: REQUEST_DELIVERY_TIMING } } }, files: { 'writing.md': '# write', 'reading.md': '# read',
      'local.mjs': 'export default () => ({status:"success"})', 'archive.mjs': 'export default () => ({status:"success"})',
      [guide.ref]: '# guide' } });
    const bundle = loadInstanceExtensions(root);
    for (const id of Object.keys(bad)) assert(bundle.bindings.find(row => row.id === id)?.issue, id);
    const valid = bundle.bindings.filter(row => !row.issue);
    assert.deepEqual(valid.map(row => [row.id, row.resource, row.enabled]), [
      ['writing', 'knowledge_file', true], ['policy', 'hook_script', false], ['archive', 'hook_script', true],
      ['tool', 'hook_script', true], ['reader', 'knowledge_file', true],
    ]);
    assert.deepEqual(valid[0].writePaths, [source, { ...local, delivery: 'local' }, upload, { ...localWithSource, delivery: 'local' }]);
    assert(valid.every(row => row.hookEvent === undefined && row.phase === undefined));
  } },
  { name: '正式检查仅允许显式项目动作、确切包内依赖文件及原时点', run(root) {
    const validator = { at: REQUEST_DELIVERY_TIMING, purpose: 'check', kind: 'action', ref: 'validator.mjs', validation_inputs: ['rules/checks.md', 'lib/check.mjs'] };
    const bad = {
      auto: { ...validator, enabled_by_default: true },
      phase: { ...validator, phase: 'coding' },
      knowledge: { ...validator, kind: 'knowledge', ref: 'rules/checks.md' },
      format: { ...validator, ref: 'rules/checks.md' },
      document: { ...validator, document: 'AR/story.md' },
      writing: { ...validator, at: REQUEST_DELIVERY_TIMING, purpose: 'tool' },
      scalar: { ...validator, validation_inputs: 'rules/checks.md' },
      number: { ...validator, validation_inputs: [42] },
      missing: { ...validator, validation_inputs: ['rules/missing.md'] },
      directory: { ...validator, validation_inputs: ['rules'] },
      escape: { ...validator, validation_inputs: ['../outside.md'] },
      absolute: { ...validator, validation_inputs: [path.resolve(root, 'absolute.md')] },
      glob: { ...validator, validation_inputs: ['rules/*.md'] },
      linked: { ...validator, validation_inputs: ['rules/hard.md'] },
      linked_dir: { ...validator, validation_inputs: ['alias/checks.md'] },
      from: { ...validator },
      to: { at: 'harness.pre_phase@1', phase: 'coding', kind: 'action', ref: 'validator.mjs' },
      no_purpose: { ...validator, purpose: undefined },
      foreign_purpose: { ...validator, at: 'harness.pre_phase@1', phase: 'coding' },
    };
    const plugin = putPlugin(root, 'story', { declaration: { bindings: {
      valid: validator, ...bad,
    } }, selection: { bindings: { valid: true }, binding_overrides: { from: { at: 'harness.pre_phase@1', phase: 'coding' }, to: { at: REQUEST_DELIVERY_TIMING } } },
    files: { 'validator.mjs': 'export default () => ({status:"success"})', 'rules/checks.md': '# checks', 'rules/linked.md': '# linked',
      'lib/check.mjs': 'export const value = 1;' } });
    putPlugin(root, 'story-standalone', { declaration: { bindings: {
      standalone: { at: REQUEST_DELIVERY_TIMING, purpose: 'check', kind: 'action', ref: 'validator.mjs' } } }, files: { 'validator.mjs': 'export default () => ({status:"success"})' } });
    fs.linkSync(path.join(plugin, 'rules/linked.md'), path.join(plugin, 'rules/hard.md'));
    fs.symlinkSync(path.join(plugin, 'rules'), path.join(plugin, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
    const bundle = loadInstanceExtensions(root);
    for (const id of Object.keys(bad)) assert(bundle.bindings.find(row => row.id === id)?.issue, id);
    const valid = bundle.bindings.filter(row => row.enabled);
    assert.deepEqual(valid.map(row => [row.id, row.resource, row.validationInputs]), [
      ['valid', 'hook_script', ['rules/checks.md', 'lib/check.mjs']], ['standalone', 'hook_script', undefined],
    ]);
    assert(valid.every(row => row.phase === undefined && row.hookEvent === undefined));
  } },
  { name: '同一插件同一交付用途启用两项时报具体冲突且都不生效，工具可以多项', run(root) {
    const writing = { at: REQUEST_DELIVERY_TIMING, purpose: 'author', kind: 'knowledge', ref: 'writing.md', document: 'out/report.md' };
    const tool = { at: REQUEST_DELIVERY_TIMING, purpose: 'tool', kind: 'action', ref: 'tool.mjs' };
    const declaration = { bindings: { short: writing, full: writing, draw: tool, measure: tool } };
    const files = { 'writing.md': '# write', 'tool.mjs': 'export default () => ({status:"success"})' };
    putPlugin(root, 'report', { declaration, files });
    putPlugin(root, 'other', { declaration: { bindings: { writing } }, files });
    const bundle = loadInstanceExtensions(root);
    assert.deepEqual(bundle.bindings.map(row => [row.ability, row.id, row.enabled]),
      [['report', 'short', false], ['report', 'full', false], ['report', 'draw', true], ['report', 'measure', true], ['other', 'writing', true]]);
    for (const row of bundle.bindings.slice(0, 2)) assert.match(row.reason!, /author 同时启用了 short、full/);
    assert.deepEqual(bundle.errors.map(error => [error.code, error.ability]), [['extension_purpose_conflict', 'report']]);
    putPlugin(root, 'report', { declaration, files, selection: { bindings: { short: false, full: true, draw: true, measure: true } } });
    assert.deepEqual(loadInstanceExtensions(root).bindings.filter(row => row.purpose === 'author' && row.enabled).map(row => row.id), ['full', 'writing']);
  } },
  { name: '已启用插件的清单不可读、随包必需规则损坏或被关闭时给出具体缺口，停用插件不报', run(root) {
    const rule = { at: REQUEST_DELIVERY_TIMING, purpose: 'rule', kind: 'action', ref: 'rule.mjs', required: true, enabled_by_default: true };
    const files = { 'rule.mjs': 'export default () => ({status:"success"})' };
    const declaration = { bindings: { rule } };
    putPlugin(root, 'usable', { declaration, files });
    putPlugin(root, 'closed', { declaration, files, selection: { bindings: { rule: false } } });
    putPlugin(root, 'damaged', { declaration });
    putPlugin(root, 'stopped', { declaration, selection: { enabled: false } });
    const broken = putPlugin(root, 'broken', { declaration, files });
    fs.writeFileSync(path.join(broken, 'manifest.yaml'), 'name: [');
    fs.rmSync(putPlugin(root, 'missing', { declaration, files }), { recursive: true });
    const gaps = extensionRequirementGaps(loadInstanceExtensions(root));
    assert.deepEqual(gaps.map(gap => [gap.ability, gap.binding]).sort(), [['broken', undefined], ['closed', 'rule'], ['damaged', 'rule'], ['missing', undefined]]);
    const reason = (id: string) => gaps.find(gap => gap.ability === id)!.reason;
    assert.match(reason('broken'), /无法读取清单/);
    assert.match(reason('missing'), /缺少独立目录/);
    assert.match(reason('damaged'), /引用文件不可用：rule\.mjs/);
    assert.match(reason('closed'), /已由宿主关闭.*\/extension enable closed rule/);
  } },
  { name: '项目入口知识索引逐处读取，缺失、损坏和越界各报各的，可缺项区分未适配与丢失', run(root) {
    const entry = { at: projectEntry, kind: 'knowledge', ref: 'protocol.md',
      indexes: [{ path: 'adapters/manifest.yaml' }, { path: 'knowledge/manifest.yaml', optional: true }] };
    const index = (...entries: unknown[]) => YAML.stringify({ entries });
    const files: Record<string, string> = { 'protocol.md': '# find', 'adapters/facts.md': '# company', 'adapters/off.md': '# off',
      'adapters/manifest.yaml': index({ id: 'R1', path: 'facts.md', enabled: true, kind: 'constraint' }, { id: 'R2', path: 'off.md', enabled: false }) };
    const read = (id: string, extra: Record<string, string> = {}, options: { entry?: object; selection?: Record<string, unknown> } = {}) => {
      putPlugin(root, id, { declaration: { bindings: { entry: options.entry ?? entry } }, files: { ...files, ...extra }, ...(options.selection ? { selection: options.selection } : {}) });
      const bundle = loadInstanceExtensions(root);
      return { row: bundle.bindings.find(row => row.ability === id)!, errors: bundle.errors.filter(error => error.ability === id).map(error => error.message) };
    };
    const ready = { path: 'adapters/manifest.yaml', status: 'ready', entries: [{ path: 'adapters/facts.md' }] };
    const fresh = read('fresh');
    assert.deepEqual(fresh.row.indexes, [ready, { path: 'knowledge/manifest.yaml', status: 'absent', entries: [] }]);
    assert.deepEqual(fresh.errors, []);

    const both = read('both', { 'knowledge/facts.md': '# project', 'knowledge/manifest.yaml': index({ id: 'R1', path: 'facts.md', enabled: true }) });
    assert.deepEqual(both.row.indexes!.map(item => item.entries), [[{ path: 'adapters/facts.md' }], [{ path: 'knowledge/facts.md' }]]);

    const damaged = read('damaged', { 'knowledge/facts.md': '# project', 'knowledge/manifest.yaml': index(
      { path: 'facts.md', enabled: true }, { path: 'gone.md', enabled: true }, { path: '../../outside.md', enabled: true }, { path: 'facts.md' }) });
    assert(damaged.row.enabled);
    assert.deepEqual(damaged.row.indexes![0], ready);
    assert.deepEqual(damaged.row.indexes![1].entries.map(item => [item.path, !item.issue]),
      [['knowledge/facts.md', true], ['knowledge/gone.md', false], ['../outside.md', false], ['knowledge/manifest.yaml', false]]);
    assert.equal(damaged.errors.length, 1);
    assert.match(damaged.errors[0], /knowledge\/manifest\.yaml.*gone\.md.*outside\.md.*entries\[3\]/);

    const unreadable = read('unreadable', { 'knowledge/manifest.yaml': 'entries: {' });
    assert.deepEqual(unreadable.row.indexes!.map(item => item.status), ['ready', 'broken']);
    const lost = read('lost', { 'knowledge/facts/a.md': '# project' });
    assert.match(lost.row.indexes![1].reason!, /索引缺失，同目录仍有项目原件/);
    const shipped = read('shipped', { 'knowledge/readme.md': '# template' }, { selection: { files: { 'knowledge/readme.md': '0'.repeat(64) } } });
    assert.equal(shipped.row.indexes![1].status, 'absent');

    const protocolLost = read('protocol', {}, { entry: { ...entry, ref: 'gone.md' } });
    assert.equal(protocolLost.row.enabled, false);
    assert.deepEqual(protocolLost.row.indexes![0], ready, '规约入口损坏不遮蔽可用原件');
    const required = read('required', {}, { entry: { ...entry, indexes: [{ path: 'knowledge/manifest.yaml' }] } });
    assert.match(required.errors[0], /必需知识索引缺失/);
    for (const indexes of [[{ path: '../other/manifest.yaml' }], [{ path: 'adapters/facts.md' }], [{ path: 'a.yaml', optional: false }], []]) {
      assert(read('shape', {}, { entry: { ...entry, indexes } }).row.issue, JSON.stringify(indexes));
    }

    const git = (...args: string[]) => assert.equal(spawnSync('git', args, { cwd: root, windowsHide: true }).status, 0, args.join(' '));
    git('init', '-q');
    putPlugin(root, 'tracked', { declaration: { bindings: { entry } }, files: { ...files, 'knowledge/manifest.yaml': index() } });
    git('add', '--', ext + '/tracked/knowledge');
    fs.rmSync(path.join(root, ext, 'tracked/knowledge'), { recursive: true });
    assert.match(read('tracked').row.indexes![1].reason!, /已采用的知识索引在工作区消失/);
  } },
  { name: '项目入口静态索引消费已登记的随仓知识，并标识插件', run(root) {
    putPlugin(root, 'index', { declaration: { bindings: { guide, shared: { at: projectEntry, kind: 'knowledge', ref: 'knowledge/shared.md', summary: '共享说明' } } },
      files: { [guide.ref]: '# feature', 'knowledge/shared.md': '# project' } });
    const entry = buildAgentsTemplateVars({}, { projectRoot: root, frameworkRoot, entryFile: 'AGENTS.md' });
    assert.match(entry.EXTENSION_SKILL_SECTION, /实例知识索引/);
    assert.match(entry.EXTENSION_SKILL_SECTION, /index.*knowledge\/shared.md.*共享说明/);
    assert.doesNotMatch(entry.EXTENSION_SKILL_SECTION, /guide\.md/);
    assert(readExtensionTimings(frameworkRoot).has(projectEntry));
  } },
  { name: '自定义扩展根按配置解析，越界和错误的插件身份保持隔离', run(root) {
    file(root, 'framework.config.json', JSON.stringify({ paths: { extension_dir: 'custom/extensions' } }));
    putPlugin(root, 'wrong', { extensionDir: 'custom/extensions', declaration: { name: 'elsewhere', bindings: { guide } } });
    putPlugin(root, 'safe', { extensionDir: 'custom/extensions', declaration: { bindings: { guide } }, files: { [guide.ref]: 'safe' } });
    for (const candidate of ['../outside', path.resolve(root), 'C:elsewhere']) assert(!loadInstanceExtensions(root, candidate).manifestUsable);
    const bundle = loadInstanceExtensions(root);
    assert(bundle.errors.some(error => error.code === 'plugin_identity' && error.ability === 'wrong'));
    assert.deepEqual(bundle.bindings.map(row => row.ability), ['safe']);
  } },
  { name: '生成资源仅依所属包声明等待准备，失败排除独立插件', run(root) {
    const generated = 'knowledge/result.md';
    const step = { id: 'generate', cwd: '.', scope: 'local', run: ['node', 'script.cjs'],
      outputs: [generated, 'knowledge/index.json'], ready: { version_file: 'knowledge/index.json' } };
    putPlugin(root, 'generator', { declaration: { activation: { steps: [step] }, bindings: {
      wait: { ...guide, ref: generated }, foreign: { ...guide, ref: '../sibling/knowledge/result.md' },
      entry: { at: projectEntry, kind: 'knowledge', ref: generated },
    } } });
    putPlugin(root, 'sibling', { declaration: { bindings: { guide } }, files: { [guide.ref]: 'ready', [generated]: 'other' } });
    const bundle = loadInstanceExtensions(root, undefined, { excludedPlugins: new Map([['generator', 'generation failed']]) });
    const wait = bundle.bindings.find(row => row.id === 'wait');
    assert(wait?.selected && wait.pendingGenerated && !wait.enabled);
    assert.equal(wait.reason, 'generation failed');
    assert(bundle.bindings.find(row => row.id === 'foreign')?.issue);
    assert(bundle.bindings.find(row => row.id === 'entry')?.issue);
    assert(bundle.bindings.find(row => row.ability === 'sibling')?.enabled);
  } },
];

export function runAll() {
  return runUnitCases(cases.map(test => ({ name: test.name, run() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-loader-'));
    try { test.run(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
  } })));
}
