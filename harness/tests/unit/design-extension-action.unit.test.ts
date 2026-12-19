import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { loadInstanceExtensions } from '../../extension-loader';
import { validateRequirementSourceMaterialization } from '../../scripts/utils/blueprint-host-seams';
import { DESIGN_PUBLICATION_TIMING, DESIGN_SOURCE_TIMING, STORY_PUBLICATION_REQUIREMENT_TIMING, resolveDesignExtensionBindings, runDesignExtensionAction } from '../../scripts/utils/design-extension-action';
import { stableStringify } from '../../scripts/utils/evidence-bytes';
import { inspectInstanceExtensions } from '../../scripts/utils/extension-inspect';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { putPlugin } from './extension-test-fixture';

const frameworkRoot = path.resolve(__dirname, '../../..');
const pluginId = 'design-story-example';
const source = path.join(frameworkRoot, 'extensions', pluginId);
const returnScript = 'export default input => ({ status: "success", data: input });';
const hash = (data: string) => createHash('sha256').update(data).digest('hex');
const collectionHash = (documentSha: string, attachments: { remote_name: string; sha256: string }[] = []) =>
  hash(stableStringify([documentSha, attachments]));

function archiveTransport(root: string, payload: object, recoverOnly = false) {
  return { ...payload, operation_id: hash(stableStringify(payload)), project_root: root, output_root: 'doc/feature',
    receipt_path: 'doc/receipt.json', recover_only: recoverOnly };
}

function publicationBindings(root: string) {
  const bindings = resolveDesignExtensionBindings(root, DESIGN_PUBLICATION_TIMING, pluginId);
  const archive = bindings.find(binding => binding.id === 'archive-story')!;
  const writing = bindings.find(binding => binding.id === 'story-writing')!;
  assert.equal(archive.document, undefined);
  assert.equal(writing.document, 'AR/story.md');
  return { archive, storyPath: 'doc/feature/' + writing.document };
}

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
    const publishAction = { at: DESIGN_PUBLICATION_TIMING, kind: 'action', ref: 'archive.mjs' };
    const writing = { at: DESIGN_PUBLICATION_TIMING, kind: 'knowledge', ref: 'write.md', document: 'AR/story.md' };
    putPlugin(root, 'sample', { declaration: { bindings: {
      fetch: sourceAction, publish: publishAction, guide: writing,
      wrong_resource: { ...sourceAction, ref: 'tool' },
      wrong_timing: { ...sourceAction, document: 'AR/story.md' },
      wrong_path: { ...writing, document: '../requirement.md' },
      wrong_archive: { ...publishAction, document: 'AR/story.md' },
      wrong_knowledge: { ...writing, ref: 'fetch.mjs' },
      escape: { ...sourceAction, ref: '../another/fetch.mjs' },
      override: sourceAction,
      old_design: { at: 'component-design.before_discovery@1', kind: 'action', ref: 'old' },
    }, provides: { skills: { old: 'skills/old/SKILL.md' } } },
    selection: { binding_overrides: { override: { at: 'harness.pre_phase@1', phase: 'spec' } } },
    files: { 'fetch.mjs': returnScript, 'archive.mjs': returnScript, 'write.md': '# guide', 'skills/old/SKILL.md': '# old' } });

    const rows = loadInstanceExtensions(root).bindings;
    assert.deepEqual(rows.filter(row => row.enabled).map(row => [row.id, row.resource, row.document]), [
      ['fetch', 'hook_script', undefined], ['publish', 'hook_script', undefined],
      ['guide', 'knowledge_file', 'AR/story.md'], ['old_design', 'skill', undefined],
    ]);
    assert.equal(rows.find(row => row.id === 'fetch')?.hookEvent, undefined);
    assert.equal(rows.filter(row => row.issue).length, 7);
    const inspect = inspectInstanceExtensions(root, frameworkRoot);
    assert(inspect.rows.some(row => row.bindingId === 'fetch' && row.state === 'scheduled' && /统一前门/.test(row.consumer)));
    assert(inspect.rows.some(row => row.bindingId === 'guide' && /写作作者/.test(row.consumer)));
    assert(inspect.rows.some(row => row.bindingId === 'publish' && /协调器/.test(row.consumer)));
  }) },
  { name: '官方规则须经宿主显式启用，按已有规模和来源判断本地成文且不调用平台', run: () => inHost(async root => {
    const options = { projectRoot: root, frameworkRoot, ability: pluginId };
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { ...options, source }));
    assert(loadInstanceExtensions(root).manualSkills.some(skill => skill.skillId === 'story'));
    const binding = () => resolveDesignExtensionBindings(root, STORY_PUBLICATION_REQUIREMENT_TIMING, pluginId)[0];
    const input = { project_root: root, request_file: 'doc/request.json', subject_id: 'issue-206', scale: 'small',
      intent: { publication: 'unspecified' }, user_messages: [{ id: 'u1', text: '修复本地 ISSUE-206' }],
      source_refs: [], material_sources: [] };
    assert.equal(binding().enabled, false);
    assert.equal((await runDesignExtensionAction(root, binding(), input)).reason, 'binding_unavailable');
    withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { ...options, binding: 'story-policy' }));
    assert.equal(binding().enabled, true);

    for (const [scale, required] of [['trivial', false], ['small', false], ['medium', true], ['complex', true]] as const) {
      const outcome = await runDesignExtensionAction(root, binding(), { ...input, scale });
      assert(outcome.status === 'success', JSON.stringify(outcome));
      assert.equal(outcome.required, required);
      assert.equal(outcome.review_required, false);
      assert.deepEqual(outcome.rule_refs, ['rules/story-policy.md']);
      assert.equal(typeof outcome.reason, 'string');
      assert(fs.existsSync(path.join(binding().rootDir, 'rules/story-policy.md')));
    }
    for (const [locator, scale, publication] of [['DEMO-7', 'small', 'unspecified'], ['DEMO-8', 'trivial', 'none'],
      ['DEMO-42', 'complex', 'archive']] as const) {
      const outcome = await runDesignExtensionAction(root, binding(), { ...input, scale, intent: { publication },
        source: { plugin_id: pluginId, locator } });
      assert(outcome.status === 'success', JSON.stringify(outcome));
      assert.equal(outcome.required, true);
      assert.equal(outcome.review_required, false);
      assert.deepEqual(outcome.rule_refs, ['rules/story-policy.md']);
    }
    assert.equal((await runDesignExtensionAction(root, binding(), { ...input, scale: 'unknown' })).reason, 'demo_policy_scale_unknown');
    assert.equal((await runDesignExtensionAction(root, binding(), { ...input,
      source: { plugin_id: pluginId, locator: 'DEMO-999' } })).reason, 'demo_policy_source_unknown');
    assert(!fs.existsSync(path.join(root, 'doc/design-story-example-simulator')));
    withExtensionWrite(root, frameworkRoot, () => changeExtension('disable', { ...options, binding: 'archive-story' }));
    const bindings = resolveDesignExtensionBindings(root, DESIGN_PUBLICATION_TIMING, pluginId);
    assert.equal(bindings.find(item => item.id === 'archive-story')?.enabled, false);
    assert.equal(bindings.find(item => item.id === 'story-writing')?.enabled, true);
    assert.equal(bindings.find(item => item.id === 'story-writing')?.document, 'AR/story.md');
    withExtensionWrite(root, frameworkRoot, () => changeExtension('disable', { ...options, binding: 'story-policy' }));
    assert.equal(binding().enabled, false);
  }) },
  { name: '经安装和实际子进程取材、归档，并恢复读回且不复写或重新采纳归档稿', run: () => inHost(async root => {
    const options = { projectRoot: root, frameworkRoot };
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { ...options, source }));
    const [fetch] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, pluginId);
    const { archive, storyPath } = publicationBindings(root);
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
    const original = fs.readFileSync(path.join(root, materialization.items[0].source_ref), 'utf8');
    assert.deepEqual(fetched.remote_baseline, { revision: 'v1', sha256: collectionHash(hash(original)) });
    assert(!fs.existsSync(path.join(root, ticket)));

    const story = '# 业务归档成稿\n';
    write(root, storyPath, story);
    write(root, simulator + '/controls.json', '{"disconnect_after_write":true}');
    const payload = {
      locator: acquisition.locator, subject_id: acquisition.blueprint_id, request_file: acquisition.request_ref,
      basis: { kind: 'full', sha256: hash('basis'), design: { revision: 1, sha256: hash('blueprint'), review_sha256: hash('review') } },
      document: { path: storyPath, sha256: hash(story) }, attachments: [], baseline: fetched.remote_baseline,
    };
    const delivery = archiveTransport(root, payload);
    const first = await runDesignExtensionAction(root, archive, delivery);
    assert.equal(first.status, 'waiting');
    assert.equal(first.reason, 'demo_write_unconfirmed');
    assert.equal(readJson(root, ticket).write_count, 1);
    assert.equal(fs.readdirSync(path.join(root, simulator, 'backups')).length, 1);

    fs.unlinkSync(path.join(root, storyPath));
    write(root, simulator + '/controls.json', '{"write_credential":false}');
    const reordered = { baseline: payload.baseline, attachments: [], document: { sha256: hash(story), path: storyPath },
      basis: { design: { review_sha256: hash('review'), sha256: hash('blueprint'), revision: 1 }, sha256: hash('basis'), kind: 'full' },
      request_file: payload.request_file, subject_id: payload.subject_id, locator: payload.locator };
    const recovery = archiveTransport(root, reordered, true);
    assert.equal(delivery.operation_id, recovery.operation_id);
    const recovered = await runDesignExtensionAction(root, archive, recovery);
    assert.deepEqual(recovered, { status: 'success', receipt: delivery.receipt_path });
    const receipt = readJson(root, delivery.receipt_path);
    assert.deepEqual(receipt, { operation_id: delivery.operation_id, payload, expected_document_sha256: hash(story),
      readback: { revision: 'v2', sha256: collectionHash(hash(story)), document: { sha256: hash(story) }, attachments: [] } });
    assert.equal(readJson(root, ticket).write_count, 1);
    assert.equal(readJson(root, ticket).body, story);
    const refetch = await runDesignExtensionAction(root, fetch, acquisition);
    assert.equal(refetch.status, 'success');
    assert.deepEqual(refetch.remote_baseline, { revision: receipt.readback.revision, sha256: receipt.readback.sha256 });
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
  { name: '微型无蓝图归档子进程写后强退保留读回，活 owner 未被移除且恢复不复写', run: () => inHost(async root => {
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source }));
    const [fetch] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, pluginId);
    const { archive, storyPath } = publicationBindings(root);
    const acquisition = { project_root: root, plugin_id: pluginId, locator: 'DEMO-8', request_ref: 'doc/request.json',
      blueprint_id: 'payment-copy', component_id: 'payment-copy', material_dir: 'doc/source' };
    const fetched = await runDesignExtensionAction(root, fetch, acquisition);
    assert(fetched.status === 'success');
    const materialization = readJson(root, String(fetched.materialization));
    const original = fs.readFileSync(path.join(root, materialization.items[0].source_ref), 'utf8');
    assert.match(original, /已扣款，请稍候/);
    assert(!original.includes('AC-'));
    const simulator = 'doc/design-story-example-simulator';
    const ticket = simulator + '/DEMO-8.json';
    const story = '# 本次归档\n';
    write(root, storyPath, story);
    write(root, simulator + '/controls.json', '{"archive_readback_delay_ms":12000}');
    const payload = {
      locator: acquisition.locator, subject_id: acquisition.blueprint_id, request_file: acquisition.request_ref,
      basis: { kind: 'trivial', sha256: hash(original) },
      document: { path: storyPath, sha256: hash(story) }, attachments: [], baseline: fetched.remote_baseline,
    };
    const delivery = archiveTransport(root, payload);
    const cancel = new AbortController();
    const active = runDesignExtensionAction(root, archive, delivery, { signal: cancel.signal });
    const claims = () => fs.readdirSync(path.join(root, simulator)).filter(name => name.startsWith('DEMO-8.lock.'));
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
    assert.deepEqual(readJson(root, delivery.receipt_path), { operation_id: delivery.operation_id, payload,
      expected_document_sha256: hash(story), readback: { revision: 'v2', sha256: collectionHash(hash(story)),
        document: { sha256: hash(story) }, attachments: [] } });
    assert.deepEqual(claims(), []);
  }) },
  { name: '纯正文归档的基线及读回核实际附件集合，冲突不覆盖且保留远端既有附件', run: () => inHost(async root => {
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source }));
    const [fetch] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, pluginId);
    const { archive, storyPath } = publicationBindings(root);
    const ticket = 'doc/design-story-example-simulator/DEMO-7.json';
    const body = '既有平台正文';
    const remoteAttachments = [
      { remote_name: 'z.svg', content_base64: Buffer.from('existing Z').toString('base64') },
      { remote_name: 'a.svg', content_base64: Buffer.from('existing A').toString('base64') },
    ];
    const identities = [{ remote_name: 'a.svg', sha256: hash('existing A') }, { remote_name: 'z.svg', sha256: hash('existing Z') }];
    const remote = { revision: 'v2', body, attachments: remoteAttachments, write_count: 0 };
    write(root, ticket, JSON.stringify(remote));
    const acquisition = { project_root: root, plugin_id: pluginId, locator: 'DEMO-7', request_ref: 'doc/request.json',
      blueprint_id: 'card-pack-empty', component_id: 'wallet', material_dir: 'doc/source' };
    const fetched = await runDesignExtensionAction(root, fetch, acquisition);
    assert(fetched.status === 'success');
    assert.deepEqual(fetched.remote_baseline, { revision: 'v2', sha256: collectionHash(hash(body), identities) });
    const story = '# 新版本正文\n';
    write(root, storyPath, story);
    const payload = { locator: acquisition.locator, subject_id: acquisition.blueprint_id, request_file: acquisition.request_ref,
      basis: { kind: 'compact', sha256: hash('basis'), design: { revision: 1, sha256: hash('blueprint'), review_sha256: hash('review') },
        acceptance_ids: ['AC-DEMO-7-EMPTY'] },
      document: { path: storyPath, sha256: hash(story) }, attachments: [], baseline: fetched.remote_baseline };
    const delivery = archiveTransport(root, payload);
    const badId = await runDesignExtensionAction(root, archive, { ...delivery, operation_id: '0'.repeat(64) });
    assert.equal(badId.reason, 'demo_operation_mismatch');
    assert.deepEqual(readJson(root, ticket), remote);
    const unsupported = await runDesignExtensionAction(root, archive, archiveTransport(root, { ...payload,
      attachments: [{ path: 'doc/feature/AR/figures/new.svg', remote_name: 'new.svg', sha256: hash('new') }] }));
    assert.equal(unsupported.reason, 'demo_attachments_unavailable');
    assert.deepEqual(readJson(root, ticket), remote);
    const absent = await runDesignExtensionAction(root, archive, { ...delivery, recover_only: true });
    assert.equal(absent.reason, 'not_written');
    assert.deepEqual(readJson(root, ticket), remote);

    const thirdParty = { ...remote, revision: 'v3', attachments: [
      { remote_name: 'z.svg', content_base64: Buffer.from('third-party Z').toString('base64') }, remoteAttachments[1],
    ] };
    const revisedIdentities = [identities[0], { remote_name: 'z.svg', sha256: hash('third-party Z') }];
    write(root, ticket, JSON.stringify(thirdParty));
    const conflict = await runDesignExtensionAction(root, archive, delivery);
    assert.equal(conflict.reason, 'version_conflict');
    const baseline = { revision: 'v3', sha256: collectionHash(hash(body), revisedIdentities) };
    assert.deepEqual(conflict.remote_version, baseline);
    assert.deepEqual(readJson(root, ticket), thirdParty);

    const approved = archiveTransport(root, { ...payload, baseline });
    assert.equal((await runDesignExtensionAction(root, archive, approved)).status, 'success');
    const receipt = readJson(root, approved.receipt_path);
    assert.deepEqual(receipt.readback, { revision: 'v4', sha256: collectionHash(hash(story), revisedIdentities),
      document: { sha256: hash(story) }, attachments: revisedIdentities });
    assert.deepEqual(readJson(root, ticket).attachments, thirdParty.attachments);
    assert.equal(readJson(root, ticket).write_count, 1);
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
