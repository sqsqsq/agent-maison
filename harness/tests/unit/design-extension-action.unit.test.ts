import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { loadInstanceExtensions } from '../../extension-loader';
import { validateRequirementSourceMaterialization } from '../../scripts/utils/blueprint-host-seams';
import { DESIGN_PUBLICATION_TIMING, DESIGN_SOURCE_TIMING, resolveDesignExtensionBindings, runDesignExtensionAction } from '../../scripts/utils/design-extension-action';
import { inspectInstanceExtensions } from '../../scripts/utils/extension-inspect';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { putPlugin } from './extension-test-fixture';

const frameworkRoot = path.resolve(__dirname, '../../..');
const pluginId = 'design-story-example';
const source = path.join(frameworkRoot, 'extensions', pluginId);
const returnScript = 'export default input => ({ status: "success", data: input });';
const hash = (data: string) => createHash('sha256').update(data).digest('hex');

async function inHost(run: (root: string) => void | Promise<void>) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-design-extension-')));
  try { await run(root); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
}

function write(root: string, file: string, bytes: string) {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
}

function readJson(root: string, file: string) {
  return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
}

async function waitForFile(root: string, file: string) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (fs.existsSync(path.join(root, file))) return;
    await delay(20);
  }
  assert.fail('expected subprocess output: ' + file);
}

const cases = [
  { name: '取材与归档时点只消费自己的包内资源且保留原设计作者动作', run: () => inHost(root => {
    const sourceAction = { at: DESIGN_SOURCE_TIMING, kind: 'action', ref: 'fetch.mjs' };
    const publishAction = { at: DESIGN_PUBLICATION_TIMING, kind: 'action', ref: 'archive.mjs', document: 'AR/story.md' };
    const writing = { at: DESIGN_PUBLICATION_TIMING, kind: 'knowledge', ref: 'write.md' };
    putPlugin(root, 'sample', { declaration: { bindings: {
      fetch: sourceAction, publish: publishAction, guide: writing,
      wrong_resource: { ...sourceAction, ref: 'tool' },
      wrong_timing: { ...sourceAction, document: 'AR/story.md' },
      wrong_path: { ...publishAction, document: '../requirement.md' },
      wrong_knowledge: { ...writing, ref: 'fetch.mjs' },
      escape: { ...sourceAction, ref: '../another/fetch.mjs' },
      override: sourceAction,
      old_design: { at: 'component-design.before_discovery@1', kind: 'action', ref: 'old' },
    }, provides: { skills: { old: 'skills/old/SKILL.md' } } },
    selection: { binding_overrides: { override: { at: 'harness.pre_phase@1', phase: 'spec' } } },
    files: { 'fetch.mjs': returnScript, 'archive.mjs': returnScript, 'write.md': '# guide', 'skills/old/SKILL.md': '# old' } });

    const rows = loadInstanceExtensions(root).bindings;
    assert.deepEqual(rows.filter(row => row.enabled).map(row => [row.id, row.resource, row.document]), [
      ['fetch', 'hook_script', undefined], ['publish', 'hook_script', 'AR/story.md'],
      ['guide', 'knowledge_file', undefined], ['old_design', 'skill', undefined],
    ]);
    assert.equal(rows.find(row => row.id === 'fetch')?.hookEvent, undefined);
    assert.equal(rows.filter(row => row.issue).length, 6);
    const inspect = inspectInstanceExtensions(root, frameworkRoot);
    assert(inspect.rows.some(row => row.bindingId === 'fetch' && row.state === 'scheduled' && /统一前门/.test(row.consumer)));
    assert(inspect.rows.some(row => row.bindingId === 'guide' && /写作作者/.test(row.consumer)));
    assert(inspect.rows.some(row => row.bindingId === 'publish' && /协调器/.test(row.consumer)));
  }) },
  { name: '经安装和实际子进程取材、归档，并恢复读回且不复写或重新采纳归档稿', run: () => inHost(async root => {
    const options = { projectRoot: root, frameworkRoot };
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { ...options, source }));
    const [fetch] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, pluginId);
    const archive = resolveDesignExtensionBindings(root, DESIGN_PUBLICATION_TIMING, pluginId).find(binding => binding.kind === 'action')!;
    const materialDir = 'doc/source';
    const acquisition = { project_root: root, plugin_id: pluginId, locator: 'DEMO-42', request_ref: 'doc/request.json',
      blueprint_id: 'wallet-entry', component_id: 'wallet-entry', material_dir: materialDir };
    const simulator = 'doc/design-story-example-simulator';
    const ticket = simulator + '/DEMO-42.json';
    const short = { ...acquisition, locator: 'DEMO-7', blueprint_id: 'card-pack-empty', material_dir: 'doc/short-source' };
    write(root, simulator + '/controls.json', '{"read_credential":false}');
    const blocked = await runDesignExtensionAction(root, fetch, short);
    assert.equal(blocked.reason, 'demo_read_credential_missing');
    assert(!fs.existsSync(path.join(root, short.material_dir)));
    write(root, simulator + '/controls.json', '{}');
    const shortFetched = await runDesignExtensionAction(root, fetch, short);
    assert(shortFetched.status === 'success' && typeof shortFetched.materialization === 'string');
    const shortMaterialization = readJson(root, shortFetched.materialization);
    assert.equal(shortMaterialization.items[0].authority.formality, 'unspecified');
    assert.match(fs.readFileSync(path.join(root, shortMaterialization.items[0].source_ref), 'utf8'), /AC-DEMO-7-EMPTY/);
    assert(!fs.existsSync(path.join(root, ticket)));
    const fetched = await runDesignExtensionAction(root, fetch, acquisition);
    assert.equal(fetched.status, 'success', JSON.stringify(fetched));
    assert(fetched.status === 'success');
    assert.equal(fetched.materialization, materialDir + '/materialization.json');
    const materialization = readJson(root, fetched.materialization);
    assert.deepEqual(validateRequirementSourceMaterialization(materialization, {
      projectRoot: root, blueprintId: acquisition.blueprint_id, componentId: acquisition.component_id,
    }), []);
    assert.equal(materialization.items[0].item_id, 'DEMO-42-request');
    assert.equal(materialization.items[0].authority.formality, 'formal_requirement');
    assert.deepEqual(fetched.material_sources, [materialDir + '/management-console.json', materialDir + '/interface-platform.json']);
    assert(!fs.existsSync(path.join(root, ticket)));

    const story = '# 业务归档成稿\n';
    const storyPath = 'doc/feature/' + archive.document;
    write(root, storyPath, story);
    write(root, simulator + '/controls.json', '{"disconnect_after_write":true}');
    const delivery = {
      project_root: root, feature_dir: 'doc/feature', locator: acquisition.locator,
      blueprint_id: acquisition.blueprint_id, component_id: acquisition.component_id, request_file: acquisition.request_ref,
      design: { kind: 'full', revision: 1, sha256: hash('blueprint'), review_sha256: hash('review') },
      document: { path: storyPath, sha256: hash(story) }, baseline: fetched.remote_baseline, receipt_path: 'doc/receipt.json',
    };
    const first = await runDesignExtensionAction(root, archive, { ...delivery, recover_only: false });
    assert.equal(first.status, 'waiting');
    assert.equal(first.reason, 'demo_write_unconfirmed');
    assert.equal(readJson(root, ticket).write_count, 1);
    assert.equal(fs.readdirSync(path.join(root, simulator, 'backups')).length, 1);

    fs.unlinkSync(path.join(root, storyPath));
    const recovered = await runDesignExtensionAction(root, archive, { ...delivery, recover_only: true });
    assert.deepEqual(recovered, { status: 'success', receipt: delivery.receipt_path });
    const receipt = readJson(root, delivery.receipt_path);
    assert.deepEqual(receipt.design, delivery.design);
    assert.deepEqual(receipt.readback, { revision: 'v2', sha256: hash(story) });
    assert.equal(readJson(root, ticket).write_count, 1);
    assert.equal(readJson(root, ticket).body, story);
    const refetch = await runDesignExtensionAction(root, fetch, acquisition);
    assert.equal(refetch.status, 'success');
    assert.deepEqual(refetch.remote_baseline, receipt.readback);
    assert.equal(readJson(root, fetched.materialization).items[0].source_sha256, materialization.items[0].source_sha256);
  }) },
  { name: '慢取材在真实子进程中保留本包资源，其他包继续运行，交回等待后可立即卸载', run: () => inHost(async root => {
    const pack = 'provider-package';
    const installed = 'doc/extensions/slow-fetch';
    write(root, pack + '/manifest.yaml', [
      'schema_version: "2.0"', 'kind: plugin', 'name: slow-fetch', 'version: "1"', 'bindings:',
      '  fetch:', '    at: ' + DESIGN_SOURCE_TIMING, '    kind: action', '    ref: fetch.mjs', '    enabled_by_default: true',
    ].join('\n'));
    write(root, pack + '/fetch.mjs', [
      'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      'import { setTimeout } from "node:timers/promises";',
      'export default async ({ project_root }) => {',
      '  writeFileSync(join(project_root, "started"), "ready");',
      '  while (!existsSync(join(project_root, "resume"))) await setTimeout(20);',
      '  const reason = readFileSync(new URL("./late.txt", import.meta.url), "utf8");',
      '  return {status:"waiting", reason, unlock_condition:"Resume the same request."};',
      '};',
    ].join('\n'));
    write(root, pack + '/late.txt', 'source_dependency');
    const manage = (action: 'install' | 'disable' | 'uninstall', sourcePath?: string) =>
      withExtensionWrite(root, frameworkRoot, () => changeExtension(action, {
        projectRoot: root, frameworkRoot, ability: 'slow-fetch', source: sourcePath,
      }));
    manage('install', path.join(root, pack));
    putPlugin(root, 'unrelated', { declaration: {
      bindings: { fetch: { at: DESIGN_SOURCE_TIMING, kind: 'action', ref: 'fetch.mjs' } },
    }, files: { 'fetch.mjs': returnScript } });

    const [binding] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, 'slow-fetch');
    const active = runDesignExtensionAction(root, binding, { project_root: root }, { timeoutMs: 10_000 });
    try {
      await waitForFile(root, 'started');
      assert.equal(manage('disable').outcomes[0].state, 'pending');
      assert.equal(manage('uninstall').outcomes[0].state, 'pending');
      assert(fs.existsSync(path.join(root, installed, 'late.txt')));
      assert.equal(resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, 'slow-fetch')[0].enabled, false);
      const [unrelated] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, 'unrelated');
      assert.deepEqual(await runDesignExtensionAction(root, unrelated, { other: true }), { status: 'success', data: { other: true } });
    } finally {
      write(root, 'resume', '');
      await active;
    }
    assert.equal((await active).reason, 'source_dependency');
    assert.equal(manage('uninstall').outcomes[0].state, 'uninstalled');
    assert(!fs.existsSync(path.join(root, installed, 'late.txt')));
  }) },
  { name: '归档子进程写后强退保留读回，活 owner 未被移除且恢复不复写', run: () => inHost(async root => {
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source }));
    const [fetch] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, pluginId);
    const archive = resolveDesignExtensionBindings(root, DESIGN_PUBLICATION_TIMING, pluginId).find(binding => binding.kind === 'action')!;
    const acquisition = { project_root: root, plugin_id: pluginId, locator: 'DEMO-7', request_ref: 'doc/request.json',
      blueprint_id: 'card-pack-empty', component_id: 'wallet', material_dir: 'doc/source' };
    const fetched = await runDesignExtensionAction(root, fetch, acquisition);
    assert(fetched.status === 'success');
    const simulator = 'doc/design-story-example-simulator';
    const ticket = simulator + '/DEMO-7.json';
    const story = '# 本次归档\n';
    const storyPath = 'doc/feature/' + archive.document;
    write(root, storyPath, story);
    write(root, simulator + '/controls.json', '{"archive_readback_delay_ms":12000}');
    const delivery = {
      project_root: root, feature_dir: 'doc/feature', locator: acquisition.locator,
      blueprint_id: acquisition.blueprint_id, component_id: acquisition.component_id, request_file: acquisition.request_ref,
      design: { kind: 'compact', revision: 1, sha256: hash('blueprint') },
      document: { path: storyPath, sha256: hash(story) }, baseline: fetched.remote_baseline, receipt_path: 'doc/receipt.json',
    };
    const cancel = new AbortController();
    const active = runDesignExtensionAction(root, archive, { ...delivery, recover_only: false }, { signal: cancel.signal });
    const claims = () => fs.readdirSync(path.join(root, simulator)).filter(name => name.startsWith('DEMO-7.lock.'));
    try {
      await waitForFile(root, ticket);
      const live = claims();
      assert.equal(live.length, 1);
      const competing = await runDesignExtensionAction(root, archive, { ...delivery, recover_only: true });
      assert.equal(competing.reason, 'demo_target_busy');
      assert.deepEqual(claims(), live);
    } finally {
      cancel.abort();
      await active;
    }
    assert.equal((await active).reason, 'action_cancelled');
    assert.equal(claims().length, 1, 'the forced process exit bypassed its release handler');
    assert(!fs.existsSync(path.join(root, delivery.receipt_path)));
    assert.equal(readJson(root, ticket).write_count, 1);
    fs.unlinkSync(path.join(root, storyPath));
    const recovered = await runDesignExtensionAction(root, archive, { ...delivery, recover_only: true });
    assert.deepEqual(recovered, { status: 'success', receipt: delivery.receipt_path });
    assert.equal(readJson(root, ticket).write_count, 1);
    assert.deepEqual(readJson(root, delivery.receipt_path).readback, { revision: 'v2', sha256: hash(story) });
    assert.deepEqual(claims(), []);
  }) },
  { name: '核对坏结果脱敏、默认 30 分钟兜底、取消和请求硬截止', run: () => inHost(async root => {
    const ref = 'fetch.mjs';
    const put = (script: string, enabled = true) => putPlugin(root, 'sample', {
      declaration: { bindings: { fetch: { at: DESIGN_SOURCE_TIMING, kind: 'action', ref } } },
      selection: { bindings: { fetch: enabled } }, files: { [ref]: script },
    });
    put('export default () => { throw new Error("SAMPLE_PRIVATE_SENTINEL"); };');
    const [binding] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, 'sample');
    const failed = await runDesignExtensionAction(root, binding, {});
    assert.equal(failed.reason, 'action_process_failed');
    assert(!JSON.stringify(failed).includes('SAMPLE_PRIVATE_SENTINEL'));
    put('export default () => ({ status: "unexpected", result: "SAMPLE_PRIVATE_SENTINEL" });');
    const invalid = await runDesignExtensionAction(root, binding, {});
    assert.equal(invalid.reason, 'invalid_action_result');
    assert(!JSON.stringify(invalid).includes('SAMPLE_PRIVATE_SENTINEL'));

    put('export default async () => { await new Promise(resolve => setTimeout(resolve, 10_000)); return { status: "success" }; };');
    const cancelled = new AbortController();
    const timer = mock.method(globalThis, 'setTimeout');
    try {
      const active = runDesignExtensionAction(root, binding, {}, { signal: cancelled.signal });
      setTimeout(() => cancelled.abort(), 100);
      assert.equal((await active).reason, 'action_cancelled');
      assert.equal(timer.mock.calls[0]?.arguments[1], 1_800_000);
    } finally { timer.mock.restore(); }
    assert.equal((await runDesignExtensionAction(root, binding, {}, { timeoutMs: 100 })).reason, 'action_timeout');
    const deadline = new Date(Date.now() + 300).toISOString();
    assert.equal((await runDesignExtensionAction(root, binding, {}, { deadline })).reason, 'request_deadline');

    put(returnScript, false);
    assert.equal((await runDesignExtensionAction(root, binding, {})).reason, 'binding_unavailable');
  }) },
];

export function runAll() {
  return runUnitCasesAsync(cases);
}
