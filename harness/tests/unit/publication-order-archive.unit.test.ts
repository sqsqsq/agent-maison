import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as YAML from 'yaml';
import { DESIGN_PUBLICATION_AUTHOR, DESIGN_PUBLICATION_VERIFIER, readPublicationStatus, type PublicationExecutor } from '../../scripts/utils/design-publication';
import { bindDesignRequestBlueprint, prepareDesignRequestWithSource } from '../../scripts/utils/automatic-request';
import { DESIGN_COMPARISON_PHASE, REQUEST_EXPECTATIONS_PHASE } from '../../scripts/utils/independent-request-observations';
import { initialDesignRequestOptions, projectInitialDesignDelivery, readInitialDesignSource } from '../../scripts/utils/initial-design-delivery';
import type { DesignIntentProposal } from '../../scripts/utils/request-intake';
import type { InitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { archiveOperationId } from '../../scripts/utils/publication-archive';
import { componentBlueprintPath } from '../../scripts/utils/component-blueprint-path';
import { refreshBlueprintFingerprints } from '../../scripts/utils/design-repair-unattended';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { correctSteps, figureBody, figureNames, figurePaths, figureReady, renderedFixtureReview, renderFigure, reviewOutcome,
  withManagedCompact, withReviewPublication, type SessionStep } from './design-publication.unit.test';

const frameworkRoot = path.resolve(__dirname, '../../..');
const blueprintId = 'publication-demo';
const sessionId = '11111111-2222-4333-8444-555555555555';
const controls = 'doc/design-story-example-simulator/controls.json';

function write(root: string, file: string, bytes: string) {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
}

/** 沿原请求受理一条后到的真实用户消息。 */
async function acceptLater(root: string, manifest: InitialDesignGoalManifest, uuid: string, content: string,
  designIntent: Partial<DesignIntentProposal>, asked?: string) {
  const native = path.join(root, '.claude-fixture/projects/test', sessionId + '.jsonl');
  const origin = JSON.parse(fs.readFileSync(native, 'utf8').split('\n')[0]);
  if (asked) fs.appendFileSync(native, JSON.stringify({ ...origin, uuid: uuid + '-asked', type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: asked } }) + '\n');
  fs.appendFileSync(native, JSON.stringify({ ...origin, uuid, timestamp: new Date(Date.now() + 1_000).toISOString(), message: { role: 'user', content } }) + '\n');
  const accepted = await prepareDesignRequestWithSource({ projectRoot: root, frameworkRoot, blueprintId, sessionRef: `${native}#${origin.uuid}`,
    requestFile: initialDesignRequestOptions(root, frameworkRoot, manifest).requestFile, designIntent: { user_id: uuid, publication: 'unspecified', ...designIntent } });
  assert(!accepted.originGap, accepted.originGap);
}

const authorCalls = (events: Array<Record<string, any>>) => events.filter(event => event.type === 'agent_invoke_start'
  && ![REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE].includes(event.phase)).map(event => event.phase);

/** 只办理当前签发的成文作者，返回其交回后的下一步。 */
async function handBackDraft(root: string, run: SessionStep, body = '# 钱包入口\n\n验收 AC-1。\n') {
  const next = await run();
  assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
  const requestPath = (next.request as { path: string }).path;
  const signed = JSON.parse(fs.readFileSync(requestPath, 'utf8'));
  assert.equal(signed.context.phase, DESIGN_PUBLICATION_AUTHOR);
  const document = signed.write_boundary.domains.find((domain: { path: string }) => domain.path.endsWith('/AR/story.md'))?.path as string;
  write(root, document, body);
  await run({ requestPath, report: { status: 'passed', phase: signed.context.phase, details: '{"status":"ready"}' } });
  return document;
}

const archiveThenApprove = '用单号 DEMO-42 做设计和开发，先归档 DEMO-42 再施工，施工另等我批准。';
const archiveThenApproveDelivery = { archive: true, intent: { construction_waits_for_approval: true, archive_before_construction: true } } as const;
const approve = (root: string, manifest: InitialDesignGoalManifest) =>
  acceptLater(root, manifest, 'approve-construction', '批准施工。', { construction_waits_for_approval: false });
const writes = (ticket: string) => JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count;

const cases = [
  { name: '先交正式稿、确认后开发：待批期间交回同版稿件且不施工，批准后不重写不重审直接开工', run: () =>
    withManagedCompact('用单号 DEMO-42 做设计和开发。先给我正式稿，我确认后再开发。', async ({ root, manifest, ticket, events, run }) => {
      const document = await handBackDraft(root, run);
      const waiting = await run();
      assert.equal(waiting.type, 'goal_session_result', JSON.stringify(waiting));
      const halted = events().filter(event => event.type === 'run_end').at(-1)!;
      assert.equal(halted.status, 'HALTED');
      assert.equal(halted.run_wait_kind, 'human');
      assert(halted.halt_guidance.includes(document) && /批准条件/.test(halted.halt_guidance), halted.halt_guidance);
      assert.equal(halted.publication?.status, 'local');
      const status = projectInitialDesignDelivery({ projectRoot: root, frameworkRoot, manifest });
      assert.equal(status.complete, false);
      assert.equal(status.next_action, 'await_construction_approval', JSON.stringify(status));
      const draft = fs.readFileSync(path.join(root, document));
      await run();
      assert.deepEqual(authorCalls(events()), [DESIGN_PUBLICATION_AUTHOR], '续办不重派写作，也不借机施工');
      assert.equal(fs.readFileSync(path.join(root, 'src/title.ts'), 'utf8'), 'export const title = "";\n');

      await acceptLater(root, manifest, 'confirm-draft', '确认这版，可以开始开发。', { construction_waits_for_approval: false });
      const construction = await run();
      assert.equal(construction.type, 'phase_execute_request', JSON.stringify(construction));
      assert.deepEqual(authorCalls(events()), [DESIGN_PUBLICATION_AUTHOR, 'work-unit-author']);
      assert(fs.readFileSync(path.join(root, document)).equals(draft));
      assert.equal(fs.existsSync(ticket), false);
    }, { explicitLocal: true, intent: { construction_waits_for_approval: true, publication_before_construction: true } }) },
  { name: '交稿后用“可以”回答补料问题不是施工批准，误填放行也不解除待批', run: () =>
    withManagedCompact('用单号 DEMO-42 做设计和开发。先给我正式稿，我确认后再开发。', async ({ root, manifest, events, run }) => {
      await handBackDraft(root, run);
      await acceptLater(root, manifest, 'answer-material', '可以。', { construction_waits_for_approval: false },
        '正式稿已交付，确认后再开发，补料只采用前两张图，可以吗？');
      assert.equal(readInitialDesignSource(root, frameworkRoot, manifest)?.intake?.design_intent?.construction_waits_for_approval, true);
      await run();
      assert(!authorCalls(events()).includes('work-unit-author'), JSON.stringify(authorCalls(events())));
    }, { explicitLocal: true, intent: { construction_waits_for_approval: true, publication_before_construction: true } }) },
  { name: '只约定先交稿时交稿后直接继续施工，不另索批准', run: () =>
    withManagedCompact('用单号 DEMO-42 做设计和开发。先交正式稿，然后接着开发。', async ({ root, events, run }) => {
      await handBackDraft(root, run);
      const next = await run();
      assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
      assert.deepEqual(authorCalls(events()), [DESIGN_PUBLICATION_AUTHOR, 'work-unit-author']);
      assert(!events().some(event => event.type === 'run_end'), JSON.stringify(events()));
    }, { explicitLocal: true, intent: { publication_before_construction: true } }) },
  { name: '成文和施工都待批时不派写作也不施工', run: () =>
    withManagedCompact('用单号 DEMO-42 做设计和开发。正式稿和施工都等我批准后再做。', async ({ events, run }) => {
      const waiting = await run();
      assert.equal(waiting.type, 'goal_session_result', JSON.stringify(waiting));
      assert.deepEqual(authorCalls(events()), []);
      assert(events().some(event => event.type === 'run_end' && event.status === 'HALTED' && event.run_wait_kind === 'human'), JSON.stringify(events()));
    }, { explicitLocal: true, intent: { construction_waits_for_approval: true, publication_waits_for_approval: true } }) },
  { name: '只有成文待批时不拦已获准的施工', run: () =>
    withManagedCompact('用单号 DEMO-42 做设计和开发。正式稿等我批准后再写，开发照常进行。', async ({ events, run }) => {
      const next = await run();
      assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
      assert.deepEqual(authorCalls(events()), ['work-unit-author']);
    }, { explicitLocal: true, intent: { publication_waits_for_approval: true } }) },
  ...[false, true].map(order => ({ name: order ? '先归档且另需施工批准：读回成功而未批准时不开工，批准后施工且不重复上传'
    : '仅施工待批时获准归档可照常办理，批准后施工且不重复上传', run: () =>
    withManagedCompact(order ? archiveThenApprove : '用单号 DEMO-42 做设计和开发，归档 DEMO-42。施工等我批准。', async ({ root, manifest, ticket, events, run }) => {
      await handBackDraft(root, run);
      const waiting = await run();
      assert.equal(waiting.type, 'goal_session_result', JSON.stringify(waiting));
      assert.equal(writes(ticket), 1);
      assert.equal(events().filter(event => event.type === 'run_end').at(-1)!.publication?.status, 'archived');
      assert.deepEqual(authorCalls(events()), [DESIGN_PUBLICATION_AUTHOR], '只有读回不开工');
      await approve(root, manifest);
      assert.equal((await run()).type, 'phase_execute_request');
      assert.deepEqual(authorCalls(events()), [DESIGN_PUBLICATION_AUTHOR, 'work-unit-author']);
      assert.equal(writes(ticket), 1);
    }, order ? archiveThenApproveDelivery : { archive: true, intent: { construction_waits_for_approval: true } }) })),
  { name: '先归档且另需施工批准：已批准而读回未决时不开工，核清后施工且不重复上传', run: () =>
    withManagedCompact(archiveThenApprove, async ({ root, manifest, ticket, events, run }) => {
      write(root, controls, '{"disconnect_after_write":true}');
      await handBackDraft(root, run);
      write(root, controls, '{"read_credential":false}');
      await run();
      await approve(root, manifest);
      await run();
      assert.deepEqual(authorCalls(events()), [DESIGN_PUBLICATION_AUTHOR], '只有批准、读回未决时不开工');
      write(root, controls, '{}');
      assert.equal((await run()).type, 'phase_execute_request');
      assert.deepEqual(authorCalls(events()), [DESIGN_PUBLICATION_AUTHOR, 'work-unit-author']);
      assert.equal(writes(ticket), 1);
    }, archiveThenApproveDelivery) },
  { name: '实际先归档开工后正式设计改版先更新本地稿，再继续施工且不重传', run: () =>
    withManagedCompact('用单号 DEMO-42 做设计和开发。归档 DEMO-42，等归档读回后再施工。', async ({ root, manifest, ticket, events, run }) => {
      const document = await handBackDraft(root, run);
      const first = await run();
      assert.equal(first.phase, 'work-unit-author', JSON.stringify(first));
      assert.equal(writes(ticket), 1);
      const canonical = componentBlueprintPath(root, manifest.feature);
      const changed = YAML.parse(fs.readFileSync(canonical, 'utf8'));
      changed.revision++;
      changed.design_views[0].nodes[0].acceptance.criteria[0].expected_result = '重新打开钱包入口时仍能看到最近使用';
      refreshBlueprintFingerprints(changed);
      fs.writeFileSync(canonical, YAML.stringify(changed));
      const requestPath = (first.request as { path: string }).path;
      await run({ requestPath, report: { status: 'passed', phase: 'work-unit-author', details: '{"deliver":false}' } });
      const repair = await run();
      assert.equal(repair.phase, 'initial-design-author', JSON.stringify(repair));
      changed.design_views[0].nodes[0].acceptance.criteria[0].verification_steps = ['退出并重新打开钱包入口'];
      refreshBlueprintFingerprints(changed);
      fs.writeFileSync(canonical, YAML.stringify(changed));
      const repairPath = (repair.request as { path: string }).path;
      await run({ requestPath: repairPath, report: { status: 'passed', phase: 'initial-design-author', details: '已按原预期更新验证步骤。' } });
      assert(bindDesignRequestBlueprint(initialDesignRequestOptions(root, frameworkRoot, manifest)));
      await handBackDraft(root, run, '# 钱包入口\n\nAC-1：重新打开钱包入口时仍能看到最近使用。\n');
      const resumed = await run();
      assert.equal(resumed.phase, 'work-unit-author', JSON.stringify(resumed));
      assert.equal(writes(ticket), 1);
      assert.match(fs.readFileSync(path.join(root, document), 'utf8'), /重新打开钱包入口/);
      const publication = readPublicationStatus(initialDesignRequestOptions(root, frameworkRoot, manifest));
      assert.equal(publication.local_current, true, JSON.stringify(publication));
      assert.equal(publication.complete, false, JSON.stringify(publication));
      assert.deepEqual(authorCalls(events()).filter(phase => phase.endsWith('author')),
        [DESIGN_PUBLICATION_AUTHOR, 'work-unit-author', 'initial-design-author', DESIGN_PUBLICATION_AUTHOR, 'work-unit-author']);
    }, { archive: true, intent: { archive_before_construction: true } }) },
  { name: '用户点名的独立件随稿归档：漏副本只回原作者补副本，不进正文引用和独审，目录旧件不传', run: () => {
    const contract = 'doc/contracts/fee-table.xlsx';
    const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 1, 2, 3]);
    return withReviewPublication(true, true, async ({ root, runtimeDir, document, state, ticket, finish }) => {
      const attachments = path.posix.join(path.posix.dirname(document), 'attachments');
      const copy = `${attachments}/fee-table.xlsx`, old = `${attachments}/last-year.xlsx`;
      write(root, old, '上一单留下的旧件');
      const instructions: string[] = [];
      let reads = 0;
      const author: PublicationExecutor = async (instruction, guard) => {
        instructions.push(instruction);
        if (instructions.length === 1) {
          write(root, document, figureBody);
          for (const name of figureNames) renderFigure(root, figurePaths(document, name), correctSteps[name]);
        } else {
          fs.mkdirSync(path.join(root, attachments), { recursive: true });
          fs.copyFileSync(path.join(root, contract), path.join(root, copy));
        }
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, instructions.length, guard, figureReady(document));
      };
      const verifier: PublicationExecutor = async (_instruction, guard) => {
        reads++;
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reads, guard, renderedFixtureReview(root, document, guard.imageInputs));
      };
      const done = await finish(author, verifier);
      assert.equal(done?.status, 'archived', JSON.stringify(done));
      assert.equal(instructions.length, 2);
      assert(instructions.every(text => text.includes(contract)) && instructions[1].includes('尚缺副本'), instructions[1]);
      assert.equal(reads, 1, '补副本不改变正文，不重审');
      const remote = JSON.parse(fs.readFileSync(ticket, 'utf8'));
      assert.equal(remote.write_count, 1);
      assert.deepEqual(remote.attachments.map((item: { remote_name: string }) => item.remote_name).sort(), ['exception.svg', 'fee-table.xlsx', 'payment.svg']);
      const { success } = state();
      const use = (file: string) => success.attachment_uses.find((item: { path: string }) => item.path === file);
      assert.deepEqual(use(copy).uses, ['named']);
      assert.deepEqual({ purpose: use(copy).purpose, original: use(copy).original.path }, { purpose: '费用明细', original: contract });
      assert.deepEqual(use(figurePaths(document, 'payment').resource).uses, ['referenced', 'required']);
      assert.deepEqual(success.expected_references.map((item: { remote_name: string }) => item.remote_name), ['exception.svg', 'payment.svg']);

      fs.writeFileSync(path.join(root, contract), Buffer.concat([bytes, Buffer.from([9])]));
      const again = await finish(async (instruction, guard) => { instructions.push(instruction);
        fs.copyFileSync(path.join(root, contract), path.join(root, copy));
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, instructions.length, guard, figureReady(document)); }, verifier);
      assert.deepEqual([again?.status, again?.wait_kind, again?.document], ['waiting', 'human', document], JSON.stringify(again));
      assert.match(again!.reason!, /原授权不包含新版本/);
      assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1, '用户原件换版后，没有新的归档原话不重传');
      assert.equal(reads, 1);
    }, { words: `归档时把 ${contract} 一起作为附件传上去，这是费用明细。`, setup: root => { write(root, contract, ''); fs.writeFileSync(path.join(root, contract), bytes); },
      intent: { named_attachments: [{ source_ref: contract, purpose: '费用明细', quote: `归档时把 ${contract} 一起作为附件传上去` }] } });
  } },
  { name: '随仓样例只改随传件用途：远端实物没变就只登记不重写，同号改回也各留一次；登记前后断开先核旧，远端被别人改过仍停下', run: () => {
    const contract = 'doc/contracts/fee-table.xlsx';
    return withReviewPublication(true, true, async ({ root, request, runtimeDir, document, state, ticket, finish }) => {
      const calls = { author: 0, verifier: 0 };
      const author: PublicationExecutor = async (_instruction, guard) => {
        calls.author++;
        write(root, document, figureBody);
        for (const name of figureNames) renderFigure(root, figurePaths(document, name), correctSteps[name]);
        write(root, path.posix.join(path.posix.dirname(document), 'attachments/fee-table.xlsx'), '费用');
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, calls.author, guard, figureReady(document));
      };
      const verifier: PublicationExecutor = async (_instruction, guard) => {
        calls.verifier++;
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, calls.verifier, guard, renderedFixtureReview(root, document, guard.imageInputs));
      };
      const native = path.join(root, '.claude-fixture/projects/test', sessionId + '.jsonl');
      const origin = JSON.parse(fs.readFileSync(native, 'utf8').split('\n')[0]);
      const repurpose = async (uuid: string, purpose: string) => {
        const quote = `随稿附上 ${contract} 作${purpose}`, words = `归档 DEMO-43，${quote}`;
        fs.appendFileSync(native, JSON.stringify({ ...origin, uuid, timestamp: new Date().toISOString(), message: { role: 'user', content: words + '。' } }) + '\n');
        const accepted = await prepareDesignRequestWithSource({ ...request, sessionRef: `${native}#${origin.uuid}`,
          designIntent: { user_id: uuid, publication: 'archive', archive_locator: 'DEMO-43', publication_quote: words, named_attachments: [{ source_ref: contract, purpose, quote }] } });
        assert(!accepted.originGap, accepted.originGap);
      };
      const deliver = async (expected: string, setting = '{}') => {
        write(root, controls, setting);
        const result = await finish(author, verifier);
        assert.equal(result?.status, expected, JSON.stringify(result));
        return result!;
      };
      const remote = () => JSON.parse(fs.readFileSync(ticket, 'utf8'));
      const registered = () => (remote().registrations ?? []).map((item: { attachment_uses: Array<{ path: string; purpose: string }> }) => item.attachment_uses.find(use => use.path.endsWith('fee-table.xlsx'))!.purpose);
      const operation = () => { const { payload, receipt } = state().success; return { id: archiveOperationId(payload), receipt: JSON.parse(fs.readFileSync(path.join(root, receipt), 'utf8')) }; };

      await deliver('archived');
      const first = remote();
      const done = [operation()];
      await repurpose('user-2', '接口联调');
      await deliver('waiting', '{"disconnect_after_write":true}');
      await deliver('archived');
      done.push(operation());
      await repurpose('user-3', '费用明细');
      await deliver('waiting', '{"write_credential":false}');
      assert.deepEqual([remote().write_count, registered(), !!state().pending], [1, ['费用明细', '接口联调'], true], '还没登记，同号的旧登记和旧回执都不能代替');
      await deliver('archived');
      done.push(operation());
      await repurpose('user-4', '费用明细');
      await deliver('archived');

      const { registrations: _first, ...written } = first, { registrations: _last, ...kept } = remote();
      assert.deepEqual(kept, written, '正文、附件、版本和写入计数都没动');
      assert.deepEqual([written.write_count, registered(), calls], [1, ['费用明细', '接口联调', '费用明细'], { author: 1, verifier: 1 }]);
      assert.equal(fs.readdirSync(path.join(path.dirname(ticket), 'backups')).length, 1, '只登记时不重复备份');
      assert(done[1].id === done[2].id && done[0].id !== done[1].id, '改用途和改回是同一操作号');
      assert.deepEqual(done.map(({ receipt }) => JSON.parse(fs.readFileSync(path.join(root, receipt.readback.reference_evidence), 'utf8')).registrations.length), [1, 2, 3], '每次读回的证据各自保留');

      await repurpose('user-5', '接口联调');
      fs.writeFileSync(ticket, JSON.stringify({ ...remote(), revision: 'v99' }));
      assert.equal((await deliver('waiting')).reason, 'version_conflict');
      assert.deepEqual([remote().revision, remote().write_count, registered().length], ['v99', 1, 3], '远端被别人改过时不写也不登记');
    }, { words: `归档时把 ${contract} 一起作为附件传上去，这是费用明细。`, setup: root => write(root, contract, '费用'),
      intent: { named_attachments: [{ source_ref: contract, purpose: '费用明细', quote: `归档时把 ${contract} 一起作为附件传上去` }] } });
  } },
  { name: '部分写入后逐件核清，只沿原操作补剩余件；查不清或远端另有改动时不续写也不丢原操作', run: async () => {
    const ready = (root: string, runtimeDir: string, document: string) => {
      const calls = { author: 0, verifier: 0 };
      const author: PublicationExecutor = async (_instruction, guard) => {
        calls.author++;
        write(root, document, figureBody);
        for (const name of figureNames) renderFigure(root, figurePaths(document, name), correctSteps[name]);
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, calls.author, guard, figureReady(document));
      };
      const verifier: PublicationExecutor = async (_instruction, guard) => {
        calls.verifier++;
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, calls.verifier, guard, renderedFixtureReview(root, document, guard.imageInputs));
      };
      return { calls, author, verifier };
    };
    await withReviewPublication(true, true, async ({ root, runtimeDir, document, state, ticket, finish }) => {
      const { calls, author, verifier } = ready(root, runtimeDir, document);
      const exception = figurePaths(document, 'exception').resource;
      const remote = () => JSON.parse(fs.readFileSync(ticket, 'utf8'));
      write(root, controls, '{"unsent_attachments":["exception.svg"],"unknown_attachments":["payment.svg"]}');
      assert.equal((await finish(author, verifier))?.status, 'waiting');
      const original = state().pending;
      assert(original, '部分结果仍挂在原操作上');
      assert.deepEqual(Object.fromEntries(original.parts.map((part: { path: string; state: string }) => [path.posix.basename(part.path), part.state])),
        { 'story.md': 'confirmed', 'payment.svg': 'unknown', 'exception.svg': 'not_written' });
      assert.equal((await finish(author, verifier))?.status, 'waiting');
      assert.equal(remote().write_count, 1, '有未知项时不续写');

      const before = remote();
      fs.writeFileSync(ticket, JSON.stringify({ ...before, revision: 'v99' }));
      write(root, controls, '{}');
      const conflict = await finish(author, verifier);
      assert.equal(conflict?.status, 'waiting', JSON.stringify(conflict));
      assert.equal(remote().write_count, 1, '远端另有改动时不续写');
      assert(state().pending);

      fs.writeFileSync(ticket, JSON.stringify(before));
      const done = await finish(author, verifier);
      assert.equal(done?.status, 'archived', JSON.stringify(done));
      assert.deepEqual(remote().last_resumed, [exception], '只补确证未发的那一件');
      assert.equal(remote().write_count, 2);
      assert.equal(state().pending, undefined);
      await finish(author, verifier);
      assert.equal(remote().write_count, 2);
      assert.deepEqual(calls, { author: 1, verifier: 1 }, '补传不重写稿、不重审');
    });
    await withReviewPublication(true, true, async ({ root, runtimeDir, document, ticket, finish }) => {
      const { author, verifier } = ready(root, runtimeDir, document);
      write(root, controls, '{"unsent_attachments":["exception.svg"]}');
      const done = await finish(author, verifier);
      const remote = JSON.parse(fs.readFileSync(ticket, 'utf8'));
      assert.equal(done?.status, 'archived', JSON.stringify(done) + '同一次交付内核清后自动补齐');
      assert.equal(remote.write_count, 2);
      assert.deepEqual(remote.last_resumed, [figurePaths(document, 'exception').resource]);
    });
  } },
];

export function runAll() { return runUnitCasesAsync(cases); }
