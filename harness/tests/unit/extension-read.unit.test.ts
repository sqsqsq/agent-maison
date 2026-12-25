import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache } from '../../config';
import { prepareDesignRequest, prepareDesignRequestWithSource } from '../../scripts/utils/automatic-request';
import { materializeBlueprintReview } from '../../scripts/utils/blueprint-review-materialization';
import { deriveChangeUnitFeatureId } from '../../scripts/utils/change-unit-path';
import { prepareDesignDeliverySource } from '../../scripts/utils/design-delivery-entry';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { readExtensionQuery } from '../../scripts/utils/extension-read';
import { initialDesignRequestOptions } from '../../scripts/utils/initial-design-delivery';
import { readRequestIntake } from '../../scripts/utils/request-intake';
import { captureWorkUnitCandidate } from '../../scripts/utils/work-unit-completion';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { recordFixtureTool, runWorkUnitFixture } from '../utils/work-unit-tool-fixture';
import { direct } from './story-figure-review.unit.test';
import { goalSession, withFixture, write, writeCompactDesign, type Fixture } from './story-publication-originals.unit.test';
import { verified } from './work-unit-completion.unit.test';

const frameworkRoot = path.resolve(__dirname, '../../..');
const plugin = 'design-story-example';
const sessionId = '11111111-2222-4333-8444-555555555555';
const PUBLICATION = require('../../scripts/utils/design-publication') as typeof import('../../scripts/utils/design-publication');
const OBSERVATIONS = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
// The reply's payload is an external contract; the cases assert its fields directly.
type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function snapshot(root: string): string[] {
  return (fs.readdirSync(root, { recursive: true }) as string[]).sort().map(name => {
    const stat = fs.lstatSync(path.join(root, name));
    return `${name}|${stat.mtimeMs}|${stat.isFile() ? createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex') : 'dir'}`;
  });
}

/** Every query in this suite must leave the host byte-identical and keep host locations out of its reply. */
function ask(root: string, request: object) {
  const before = snapshot(root);
  const reply = readExtensionQuery(root, frameworkRoot, request);
  assert.deepEqual(snapshot(root), before, 'a read-only query changed the host');
  const shown = JSON.stringify(reply, (key, value) => key === 'session_ref' ? undefined : value);
  for (const form of [root, root.replace(/\\/g, '/')]) assert(!shown.includes(JSON.stringify(form).slice(1, -1)), shown);
  return reply;
}
function ok(root: string, request: object): Data {
  const reply = ask(root, request);
  assert.equal(reply.status, 'ok', JSON.stringify(reply));
  return (reply as { data: Data }).data;
}
function refused(root: string, request: object, status: string, reason?: RegExp) {
  const reply = ask(root, request);
  assert.equal(reply.status, status, JSON.stringify(reply));
  const failure = reply as { reason: string; issues?: { code?: string; path?: string }[] };
  assert(failure.reason);
  if (reason) assert.match(failure.reason, reason);
  return failure;
}

async function host(run: (root: string) => void | Promise<void>) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-extension-read-')));
  try { await run(root); } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
}
const config = (root: string) => write(root, 'framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: 'reader',
  project_profile: { name: 'generic' }, paths: { features_dir: 'doc/features' } }));
const approved = (f: Fixture) => direct(f, () => { write(f.root, f.document, '# 说明\n\n当前正文。\n'); return { status: 'ready' }; }, () => ({ status: 'ready', findings: [] }));
const controls = (f: Fixture, value: object) => write(f.root, 'doc/design-story-example-simulator/controls.json', JSON.stringify(value));

const HOST_SIGNALS = /^(?:CLAUDE_CODE_SESSION_ID|DSH_SESSION_ID|OPENCODE_PID|CODEX_THREAD_ID|CODEX_SESSION_ID|MAISON_.*)$/;
type Say = (id: string, role: 'user' | 'assistant', content: unknown, at?: string) => void;
/** A Claude-format conversation continuing the fixture's real first message; `open` moves the person to another conversation of the same project. */
async function conversation(f: Fixture, run: (say: Say, reset: () => void, open: (id: string) => Say) => void | Promise<void>) {
  const saved = Object.entries(process.env).filter(([key]) => HOST_SIGNALS.test(key));
  for (const [key] of saved) delete process.env[key];
  process.env.CLAUDE_CODE_SESSION_ID = sessionId;
  const file = f.entry.sessionRef.slice(0, f.entry.sessionRef.lastIndexOf('#'));
  const first = fs.readFileSync(file);
  const into = (sid: string): Say => (id, role, content, at = '2026-11-11T12:01:00Z') => fs.appendFileSync(path.join(path.dirname(file), sid + '.jsonl'),
    JSON.stringify({ sessionId: sid, cwd: f.root, timestamp: at, type: role, uuid: id, message: { role, content } }) + '\n');
  try {
    await run(into(sessionId), () => fs.writeFileSync(file, first), id => { process.env.CLAUDE_CODE_SESSION_ID = id; return into(id); });
  } finally {
    delete process.env.CLAUDE_CODE_SESSION_ID;
    Object.assign(process.env, Object.fromEntries(saved));
  }
}

export function runAll() {
  return runUnitCasesAsync([
    { name: 'extension-read the packaged CJS entry loads from a host without its own dependencies, writes nothing and refuses anything but known queries', run: () => host(root => {
      config(root);
      const queries = [{ kind: 'requests', feature: 'absent' }, { kind: 'extension', plugin_id: 'absent' }, { kind: 'blueprint', blueprint_id: 'absent' },
        { kind: 'delivery', request_file: 'doc/reports/absent/request.json' }, { kind: 'delivery', request_file: '../outside/request.json' },
        { kind: 'activities', feature: 'absent', run_id: 'absent' }, { kind: 'unknown' }, { kind: 'feature', feature: 'a', module: 'node:fs' },
        { kind: 'requests' }, { kind: 'activities', feature: 'a' }, { kind: 'interaction', plugin_id: 'p', subject_ref: 's', basis: 'reply', request_file: 'r' }, null];
      const before = snapshot(root);
      const child = spawnSync(process.execPath, ['-e', `const fs=require('node:fs'),cp=require('node:child_process');
const deny=name=>()=>{process.exitCode=99;throw Error('ATTEMPT '+name)};
for(const name of ['writeFileSync','appendFileSync','mkdirSync','rmSync','unlinkSync','renameSync','copyFileSync','cpSync','symlinkSync','writeFile','mkdir','rm','rename'])fs[name]=deny(name);
for(const name of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])cp[name]=deny(name);
const api=require(process.argv[1]);
process.stdout.write(JSON.stringify({version:api.apiVersion,keys:Object.keys(api),replies:JSON.parse(process.argv[2]).map(query=>api.read(process.cwd(),query)),root:api.read('relative/absent',{kind:'feature',feature:'a'})}));`,
      path.join(frameworkRoot, 'harness/extension-read.cjs'), JSON.stringify(queries)], { cwd: root, encoding: 'utf8', timeout: 25000, windowsHide: true,
        env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:NODE_OPTIONS|NODE_PATH|TS_NODE_.*)$/.test(key))) });
      assert.equal(child.status, 0, child.stderr + child.stdout);
      const { version, keys, replies, root: badRoot } = JSON.parse(child.stdout);
      assert.equal(version, 1);
      assert.deepEqual(keys.sort(), ['apiVersion', 'read']);
      assert.deepEqual(replies[0], { status: 'ok', data: { items: [] } });
      assert.equal(replies[1].status, 'ok', JSON.stringify(replies[1]));
      assert.deepEqual(replies[1].data.installations, []);
      assert.deepEqual(replies.slice(2).map((reply: { status: string }) => reply.status),
        ['missing', 'missing', 'invalid', 'missing', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid'], JSON.stringify(replies));
      assert.equal(badRoot.status, 'invalid');
      assert.deepEqual(snapshot(root), before);
    }) },
    { name: 'extension-read extension, feature and blueprint report the current formal identities, digests, purposes and drift', run: () => host(root => {
      fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
      clearFrameworkConfigCache();
      withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source: path.join(frameworkRoot, 'extensions', plugin) }));
      const installed = ok(root, { kind: 'extension', plugin_id: plugin });
      assert.equal(installed.installations[0].state, 'enabled');
      const bindings = installed.rows.filter((row: Data) => row.at === 'request.delivery@1');
      assert(bindings.length && bindings.every((row: Data) => typeof row.purpose === 'string'), JSON.stringify(bindings));

      const id = 'ledger-app-blueprint';
      const blueprint = ok(root, { kind: 'blueprint', blueprint_id: id });
      const file = path.join(root, blueprint.canonical_path);
      assert.equal(blueprint.blueprint_ref.artifact_sha256.replace(/^sha256:/, ''), createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
      assert(['valid', 'stale', 'missing'].includes(blueprint.projection.status));
      assert.equal(blueprint.projection.sha256 === null, blueprint.projection.status === 'missing');
      assert(blueprint.sources.length);
      for (const source of [...blueprint.sources, ...blueprint.support]) assert(source.sha256 || source.issue, JSON.stringify(source));
      assert.deepEqual(ok(root, { kind: 'feature', feature: id }), { feature: id, kind: 'feature', dir: `doc/features/${id}`, blueprint_id: null, change_unit_id: null, design_refs: [], blueprint_ref: null });
      assert(blueprint.units.length);
      for (const unit of blueprint.units) {
        const feature = ok(root, { kind: 'feature', feature: unit.feature });
        assert.deepEqual([feature.kind, feature.blueprint_id, feature.change_unit_id, feature.design_refs], ['cu', id, unit.id, unit.design_refs]);
      }
      refused(root, { kind: 'feature', feature: '../escape' }, 'invalid');
      refused(root, { kind: 'feature', feature: deriveChangeUnitFeatureId(id, 'absent-unit') }, 'missing');

      const source = blueprint.sources[0].path.split('#')[0];
      fs.rmSync(path.join(root, source));
      const gap = ok(root, { kind: 'blueprint', blueprint_id: id }).sources[0];
      assert.equal(gap.sha256, null);
      assert(gap.issue);
      fs.writeFileSync(file, 'artifact: [');
      refused(root, { kind: 'blueprint', blueprint_id: id }, 'invalid');
    }) },
    { name: 'extension-read delivery and requests keep local, archive and whole-request conclusions apart, including another root and drift while reading', run: () =>
      withFixture({ external: true, archive: true }, async f => {
        const exact = { kind: 'delivery', request_file: f.request.requestFile };
        const target = { kind: 'requests', plugin_id: plugin, locator: 'DEMO-8' };
        const issued = ok(f.root, exact);
        assert.equal(issued.external_source.locator, 'DEMO-8');
        assert.deepEqual([issued.publication.required, issued.publication.local_current, issued.publication.complete, issued.publication.document, issued.request.complete],
          [true, false, false, null, false]);
        write(f.root, f.document, '# 预览\n');
        const preview = ok(f.root, exact).publication;
        assert.deepEqual([preview.preview_only, preview.local_current, preview.document.path], [true, false, f.document]);

        controls(f, { disconnect_after_write: true });
        const controlled = approved(f);
        assert.equal((await controlled.deliver()).status, 'waiting');
        const pending = ok(f.root, exact);
        assert.deepEqual([pending.publication.preview_only, pending.publication.local_current, pending.publication.complete, pending.publication.archive_pending, pending.publication.receipt],
          [false, true, false, true, null]);
        assert.deepEqual([pending.publication.review.verdict, pending.publication.review.current, pending.request.complete, pending.request.next_action], ['ready', true, false, 'resume_publication']);
        const [row] = ok(f.root, target).items;
        assert.equal(row.pending_operation_id, pending.publication.operation_id);
        assert.deepEqual([row.target_matches, row.subject_id, row.pending_unknown_reason], [true, f.request.blueprintId, null]);
        assert.equal(row.recorded_document_sha256, pending.publication.document.sha256);

        const used = ok(f.root, { kind: 'activities', request_file: f.request.requestFile });
        assert.deepEqual([used.status, used.run_id, used.complete], ['DIRECT', null, false]);
        assert.deepEqual(used.activities.map((item: Data) => item.role), ['publication_author', 'publication_review']);
        for (const item of used.activities) {
          assert(item.invoke_id && item.started_at && item.actor.agent, JSON.stringify(item));
          assert.equal(item.subject_ref, pending.publication.document.sha256);
          assert.equal(item.ended_at, null);
          assert(item.timing_gap);
        }

        // The same external target selected through another root must still expose the unsettled write.
        const other = 'doc/features/other-subject/component-design/request.json';
        const copy = JSON.parse(fs.readFileSync(path.join(f.root, f.request.requestFile), 'utf8'));
        copy.intake_context.design_intent = { ...copy.intake_context.design_intent, blueprint_id: 'other-subject' };
        delete copy.design_target; delete copy.blueprint;
        write(f.root, other, JSON.stringify(copy));
        assert.equal(ok(f.root, target).items.length, 2);
        const selected = ok(f.root, { kind: 'requests', request_file: other }).items;
        assert.deepEqual(selected.map((item: Data) => [item.request_file, !!item.pending_operation_id]), [[other, false], [f.request.requestFile, true]]);
        assert.deepEqual(ok(f.root, { ...target, locator: 'DEMO-404' }).items, []);
        assert.equal(ok(f.root, { ...target, locator: 'DEMO-404', include_mismatched: true }).items.every((item: Data) => !item.target_matches), true);
        refused(f.root, { kind: 'requests', request_file: f.request.requestFile, feature: 'other-subject' }, 'invalid');
        refused(f.root, { ...exact, subject_id: 'other-subject' }, 'invalid');
        const record = path.posix.join(path.posix.dirname(other), 'publication.json');
        write(f.root, record, '{');
        assert(ok(f.root, target).items.find((item: Data) => item.request_file === other).pending_unknown_reason);
        write(f.root, other, '{');
        assert(refused(f.root, target, 'unavailable').issues?.some(issue => issue.path === other));
        refused(f.root, { ...exact, request_file: other }, 'invalid');
        fs.rmSync(path.join(f.root, 'doc/features/other-subject'), { recursive: true });

        controls(f, {});
        const archived = await controlled.deliver();
        assert.equal(archived.status, 'archived', JSON.stringify(archived));
        const done = ok(f.root, exact);
        assert.deepEqual([done.publication.complete, done.publication.archive_pending, done.publication.receipt], [true, false, archived.receipt]);
        assert(done.publication.remote_version.revision);
        // A finished publication never proves that the engineering request is finished.
        assert.equal(done.request.complete, null);
        assert(done.request.reason);
        withExtensionWrite(f.root, frameworkRoot, () => assert.equal(readExtensionQuery(f.root, frameworkRoot, exact).status, 'ok', 'a held write lock blocked the read'));

        const original = PUBLICATION.readPublicationStatus;
        try {
          Object.assign(PUBLICATION, { readPublicationStatus: (...args: Parameters<typeof original>) => {
            const status = original(...args);
            fs.appendFileSync(path.join(f.root, f.document), '\nchanged\n');
            return status;
          } });
          const drifted = readExtensionQuery(f.root, frameworkRoot, exact) as { status: string; issues?: { path?: string }[] };
          assert.equal(drifted.status, 'stale', JSON.stringify(drifted));
          assert(drifted.issues?.some(issue => issue.path === f.document));
        } finally { Object.assign(PUBLICATION, { readPublicationStatus: original }); }
        const changed = ok(f.root, exact).publication;
        assert.deepEqual([changed.local_current, changed.complete, changed.review.verdict, changed.review.current], [false, false, 'ready', false]);
        assert(changed.reason);
        write(f.root, path.posix.join(path.posix.dirname(f.request.requestFile), 'publication.json'), '{');
        refused(f.root, exact, 'invalid');
      }) },
    { name: 'extension-read a request without publication duty is fulfilled without claiming a current local document', run: () => withFixture({ none: true }, async f => {
      const { publication, request, external_source, owner_run } = ok(f.root, { kind: 'delivery', request_file: f.request.requestFile });
      assert.deepEqual([publication.required, publication.complete, publication.local_current, publication.document, publication.expected_references], [false, true, false, null, null]);
      assert.deepEqual([request.complete, external_source, owner_run], [null, null, null]);
      assert.deepEqual(ok(f.root, { kind: 'activities', request_file: f.request.requestFile }).activities, []);
    }) },
    { name: 'extension-read an undecided project rule leaves the duty unknown and a construction approval becomes next only after the result is signed', run: async () => {
      await withFixture({ external: true, reviewRequired: false }, async f => {
        withExtensionWrite(f.root, frameworkRoot, () => changeExtension('enable', { projectRoot: f.root, frameworkRoot, ability: plugin, binding: 'story-policy' }));
        const { publication, request } = ok(f.root, { kind: 'delivery', request_file: f.request.requestFile });
        assert.deepEqual([publication.required, publication.review.required, publication.complete, publication.local_current, request.complete], [null, null, false, false, null]);
        assert(publication.reason);
      });
      await withFixture({}, async f => {
        const native = f.entry.sessionRef.slice(0, f.entry.sessionRef.lastIndexOf('#'));
        fs.appendFileSync(native, JSON.stringify({ ...JSON.parse(fs.readFileSync(native, 'utf8').split('\n')[0]), uuid: 'wait-for-approval',
          timestamp: '2026-11-11T12:01:00Z', message: { role: 'user', content: '等我批准后再施工。' } }) + '\n');
        const prepared = await prepareDesignDeliverySource({ ...f.entry, designIntent: { user_id: 'wait-for-approval', publication: 'unspecified', construction_waits_for_approval: true } });
        assert(prepared && !prepared.originGap, prepared?.originGap);
        const exact = { kind: 'delivery', request_file: f.request.requestFile };
        const open = ok(f.root, exact);
        assert.deepEqual([open.design_intent.construction_waits_for_approval, open.request.complete, open.request.next_action], [true, false, 'resume_publication']);
        assert.equal((await approved(f).deliver()).status, 'local');
        const signed = ok(f.root, exact);
        assert.deepEqual([signed.publication.local_current, signed.publication.complete, signed.request.complete, signed.request.next_action, signed.request.owner],
          [true, true, false, 'await_construction_approval', 'user']);
        assert(signed.request.unlock_condition);
      });
    } },
    { name: 'extension-read a Goal request resolves its original run from either selection and never finishes an open request', run: () =>
      withFixture({ external: true, goal: true, compactOnly: true }, async f => {
        const { manifest } = await goalSession(f);
        const owner = { feature: manifest.feature, run_id: manifest.run_id };
        const delivery = ok(f.root, { kind: 'delivery', request_file: f.request.requestFile });
        assert.deepEqual([delivery.owner_run, delivery.origin_request !== null, delivery.request.target, delivery.request.complete], [owner, true, 'design', false]);
        assert(delivery.request.next_action, JSON.stringify(delivery.request));
        const byRun = ok(f.root, { kind: 'activities', ...owner });
        assert.deepEqual([byRun.owner_run, byRun.request_file, byRun.complete, byRun.child_read_error], [owner, f.request.requestFile, false, null]);
        assert.deepEqual(ok(f.root, { kind: 'activities', request_file: f.request.requestFile }), byRun);
        refused(f.root, { kind: 'activities', feature: owner.feature, run_id: 'absent' }, 'missing');
      }) },
    { name: 'extension-read a short design keeps the identity of the acceptance it was bound to when its direct request becomes a managed run', run: () =>
      withFixture({ external: true, goal: true, compactOnly: true }, async f => {
        writeCompactDesign(f.root, prepareDesignRequest({ ...f.request, readonly: true }));
        const reviewable = () => assert.notEqual(materializeBlueprintReview(f.root, f.entry.feature, {}, { requireTrustedSources: true }).status, 'failed');
        reviewable();
        const designs = () => ok(f.root, { kind: 'activities', request_file: f.request.requestFile }).activities.filter((item: Data) => item.role === 'design');
        const expected = createHash('sha256').update('["AC-1"]').digest('hex').slice(0, 16);
        assert.deepEqual(designs().map((item: Data) => [item.run_id, item.subject_ref, !!item.timing_gap]), [[null, expected, true]]);
        const { manifest } = await goalSession(f);
        reviewable();
        assert.deepEqual(designs().map((item: Data) => [item.run_id, item.subject_ref]), [[manifest.run_id, expected]]);
      }) },
    { name: 'extension-read activities attribute only accepted judgments and executed formal checks to their actual invocations', run: () => host(root => {
      const expectation = { source_ref: 'doc/requirement.md', initial_state: '入口页', action: '打开入口', expected_result: '显示 AddCardEntryPage', close_condition: '真机可见' };
      const originals = { readIndependentRequestExpectations: OBSERVATIONS.readIndependentRequestExpectations, readIndependentDesignComparison: OBSERVATIONS.readIndependentDesignComparison };
      try {
        Object.assign(OBSERVATIONS, {
          readIndependentRequestExpectations: () => ({ items: [expectation], sources: [], interpretations: [], invokeId: 'request-proof', providerSessionId: 'independent-source' }),
          readIndependentDesignComparison: () => ({ ownership: [], findings: [] }) });
        config(root);
        write(root, 'doc/requirement.md', expectation.expected_result);
        write(root, 'src/index.ets', 'export const target = "AddCardEntryPage";\n');
        write(root, 'build-profile.json5', JSON.stringify({ app: { products: [{ name: 'phone' }] }, modules: [{ name: 'module', srcPath: './src' }] }));
        const unit = runWorkUnitFixture(root, 'reader', 'run-1');
        const screen = recordFixtureTool(unit, 'device-1', 'testing', 'AddCardEntryPage');
        const evidence = String(screen);
        verified(unit, 'judge-1', [{ expectation, status: 'satisfied', actual: expectation.expected_result, evidence: [`${evidence}#/observation`] }]);
        const { activities, owner_run, parent_intervals } = ok(root, { kind: 'activities', feature: 'reader', run_id: 'run-1' });
        assert.deepEqual(owner_run, { feature: 'reader', run_id: 'run-1' });
        const subject = captureWorkUnitCandidate(root, 'reader', 'run-1');
        assert.deepEqual(activities.map((item: Data) => [item.role, item.invoke_id, item.operation ?? null, item.subject_ref]),
          [['verify', 'judge-1', null, subject], ['tool', 'device-1', 'testing', subject]], JSON.stringify(activities));
        assert(activities.every((item: Data) => item.framework_version === null));
        assert.deepEqual(parent_intervals.map((item: Data) => item.run_id), ['run-1']);
      } finally { Object.assign(OBSERVATIONS, originals); }
    }) },
    { name: 'extension-read activities return each adopted author call and the checks behind it once, so coding, verification, UT and rework add up to 125 seconds', run: () => host(root => {
      const file = 'src/index.ets';
      const expectation = { source_ref: 'doc/requirement.md', initial_state: '入口页', action: '打开入口', expected_result: '显示 AddCardEntryPage', close_condition: '真机可见' };
      const originals = { readIndependentRequestExpectations: OBSERVATIONS.readIndependentRequestExpectations, readIndependentDesignComparison: OBSERVATIONS.readIndependentDesignComparison };
      const hash = (text: string) => createHash('sha256').update(text).digest('hex');
      try {
        Object.assign(OBSERVATIONS, {
          readIndependentRequestExpectations: () => ({ items: [expectation], sources: [], interpretations: [], invokeId: 'request-proof', providerSessionId: 'independent-source' }),
          readIndependentDesignComparison: () => ({ ownership: [], findings: [] }) });
        config(root);
        write(root, 'doc/requirement.md', expectation.expected_result);
        write(root, file, 'export const target = "";\n');
        write(root, 'build-profile.json5', JSON.stringify({ app: { products: [{ name: 'phone' }] }, modules: [{ name: 'module', srcPath: './src' }] }));
        const base = runWorkUnitFixture(root, 'reader', 'run-1');
        const zero = Date.parse('2026-12-06T00:00:00Z');
        let clock: number[] = [];
        // Each boundary event takes the next second mark; the remaining events keep the last one.
        const emit = (event: Data) => base.emit({ ts: new Date(zero + (clock.length > 1 && /_(?:start|end)$/.test(event.type) ? clock.shift()! : clock[0]) * 1000).toISOString(), ...event });
        const unit = { ...base, emit };
        const during = <T>(start: number, end: number, run: () => T): T => { clock = [start, end]; return run(); };
        const author = (id: string, start: number, end: number, text: string, material: object = {}) => during(start, end, () => {
          const phase = 'work-unit-author';
          const requestPath = `phases/${phase}/${id}/request-e1.json`;
          const request = JSON.stringify({ invoke_id: id, context: { phase, feature: 'reader', runId: 'run-1', runDir: unit.dir, projectRoot: root, adapter: 'codex',
            workInput: { material: { segments: [{ candidate_sha256: captureWorkUnitCandidate(root, 'reader', 'run-1'), ...material }] } } } });
          write(unit.dir, requestPath, request);
          write(unit.dir, `phases/${phase}/${id}/design-result.json`, JSON.stringify({ outcome: { ok: true, invokeId: id, output: '{"deliver":true}' } }));
          emit({ type: 'agent_invoke_start', phase, invoke_id: id, handoff_request: { path: requestPath, sha256: hash(request) } });
          const before = fs.readFileSync(path.join(root, file), 'utf8');
          write(root, file, text);
          emit({ type: 'agent_invoke_end', phase, invoke_id: id, status: 'passed', exit_code: 0 });
          emit({ type: 'phase_write_observed', phase, invoke_id: id, observations: [], owned: [{ path: file, how: 'modified', owner: phase,
            roles: [{ kind: 'source' }], pre_sha256: hash(before), post_sha256: hash(text) }] });
        });
        const wrong = 'export const target = "WrongPage";\n';
        author('code-1', 0, 40, wrong);
        const refuted = { expectation, status: 'counterexample' as const, actual: '显示 WrongPage', evidence: [`${file}#L1`] };
        during(40, 100, () => verified(unit, 'judge-1', [refuted], []));
        during(90, 110, () => recordFixtureTool(unit, 'ut-1', 'ut', 'one case failed', false));
        const first = captureWorkUnitCandidate(root, 'reader', 'run-1');
        // Written and then taken back: neither call left anything in what was accepted.
        author('discarded', 112, 118, 'export const target = "Discarded";\n');
        author('taken-back', 118, 120, wrong);
        author('fix-1', 140, 155, 'export const target = "AddCardEntryPage";\n', { tool_feedback: [unit.tools.get('ut-1')],
          feedback: [{ ...refuted, evidence: ['phases/work-unit-verifier/judge-1/construction-output.txt', ...refuted.evidence] }] });
        const query = { kind: 'activities', feature: 'reader', run_id: 'run-1' };
        assert.deepEqual(ok(root, query).activities.filter((item: Data) => item.role === 'work'), [], 'an unverified candidate has no accepted work');
        const screen = during(155, 155, () => recordFixtureTool(unit, 'device-1', 'testing', 'AddCardEntryPage'));
        during(155, 155, () => verified(unit, 'judge-2', [{ expectation, status: 'satisfied', actual: expectation.expected_result, evidence: [`${screen}#/observation`] }]));

        const last = captureWorkUnitCandidate(root, 'reader', 'run-1');
        const reply = ok(root, query);
        assert.deepEqual(reply.activities.map((item: Data) => [item.role, item.invoke_id, item.subject_ref]).sort(), [['tool', 'device-1', last], ['tool', 'ut-1', first],
          ['verify', 'judge-1', first], ['verify', 'judge-2', last], ['work', 'code-1', last], ['work', 'fix-1', last]].sort(), JSON.stringify(reply.activities));
        /** The consumer's own arithmetic: a check loses whatever overlaps an author or verifier call of its run. */
        const seconds = ({ activities, parent_intervals }: Data) => activities.reduce((sum: number, item: Data) => {
          if (!item.started_at || !item.ended_at) return sum;
          const [start, end] = [Date.parse(item.started_at), Date.parse(item.ended_at)];
          let covered = 0;
          for (let at = start; item.role === 'tool' && at < end; at += 1000) if (parent_intervals.some((span: Data) => span.start_ms <= at && span.end_ms > at)) covered += 1000;
          return sum + (end - start - covered) / 1000;
        }, 0);
        assert.equal(seconds(reply), 125);

        assert.deepEqual(ok(root, query), reply, 'asking again names the same contributions');
        const log = path.join(unit.dir, 'events.jsonl');
        const rows = fs.readFileSync(log, 'utf8').trim().split('\n');
        fs.writeFileSync(log, rows.filter(row => !(row.includes('agent_invoke_start') && row.includes('"fix-1"'))).join('\n') + '\n');
        const unknown = ok(root, query);
        assert.equal(seconds(unknown), 110);
        const rework = unknown.activities.find((item: Data) => item.invoke_id === 'fix-1');
        assert.deepEqual([rework.role, rework.started_at, rework.ended_at !== null, !!rework.timing_gap], ['work', null, true, true]);

        // Bytes no recorded call wrote stay visible as one unattributed contribution of the accepted candidate.
        fs.writeFileSync(log, rows.map(row => row.includes('phase_write_observed') && row.includes('"fix-1"') ? row.replace(hash(wrong), hash('someone else')) : row).join('\n') + '\n');
        assert.deepEqual(ok(root, query).activities.filter((item: Data) => item.role === 'work').map((item: Data) => [item.invoke_id, item.subject_ref, !!item.timing_gap]),
          [['code-1', last, false], ['fix-1', last, false], [null, last, true]]);
      } finally { Object.assign(OBSERVATIONS, originals); }
    }) },
    { name: 'extension-read interaction proves only the commissioned person\'s own statement and the uniquely matching reply', run: () => withFixture({ external: true }, async f => conversation(f, (say, reset) => {
      const base = { kind: 'interaction', plugin_id: plugin, request_file: f.request.requestFile, subject_ref: f.request.blueprintId };
      const origin = { ...base, basis: 'origin' };
      const reply = { ...base, basis: 'reply', question_ref: 'q1' };
      const stated = ok(f.root, origin);
      assert.deepEqual([stated.basis, stated.excerpt, stated.subject_ref], ['origin', f.userText.trim(), base.subject_ref]);
      assert.equal(stated.origin_ref, `${sessionId}#${f.entry.sessionRef.split('#').at(-1)}`);
      const operation = { kind: 'interaction', plugin_id: plugin, operation_ref: stated.origin_ref, basis: 'origin' };
      assert.equal(ok(f.root, { ...operation, subject_ref: 'DEMO-8' }).excerpt, f.userText.trim());
      refused(f.root, { ...operation, subject_ref: 'DEMO-80' }, 'unavailable');
      refused(f.root, { ...operation, operation_ref: 'absent', subject_ref: 'DEMO-8' }, 'invalid');
      refused(f.root, { ...operation, operation_ref: `${sessionId}#absent`, subject_ref: 'DEMO-8' }, 'unavailable', /不需要用户重新回答/);
      refused(f.root, { ...operation, operation_ref: f.entry.sessionRef, subject_ref: 'DEMO-8' }, 'unavailable');
      refused(f.root, { ...origin, subject_ref: 'another-subject' }, 'invalid');
      refused(f.root, { ...origin, plugin_id: 'another-provider' }, 'unavailable');
      refused(f.root, reply, 'invalid');

      say('q1', 'assistant', '盘点如下。\n四张图都要采用吗？');
      refused(f.root, reply, 'missing');
      say('tool-note', 'user', '<task-notification>已选两张</task-notification>');
      say('quoted', 'user', '> 四张图都要采用');
      say('example', 'user', '例如：都采用');
      refused(f.root, reply, 'missing');
      say('a1', 'user', '只用其中两张，别用原型图。');
      const answered = ok(f.root, reply);
      assert.deepEqual(answered, { basis: 'reply', origin_ref: stated.origin_ref, subject_ref: base.subject_ref, question_ref: 'q1', reply_ref: 'a1',
        question_excerpt: '四张图都要采用吗？', order: 'origin_before_question_before_reply', excerpt: '只用其中两张，别用原型图。' });
      for (const shown of ['四张图都要采用吗？', '盘点如下。', '都要采用']) assert.equal(ok(f.root, { ...reply, question_ref: shown }).reply_ref, 'a1', shown);
      refused(f.root, { ...reply, reply_ref: 'quoted' }, 'invalid');
      refused(f.root, { ...reply, question_ref: 'a1' }, 'invalid');
      say('q2', 'assistant', '要归档吗？');
      say('a2', 'user', '要。');
      assert.equal(ok(f.root, reply).excerpt, '只用其中两张，别用原型图。');
      const several = refused(f.root, { ...reply, question_ref: '要' }, 'invalid', /更长的问题原文/);
      assert.deepEqual(several.issues, [{ code: 'question_candidate', message: 'question_ref=q1：四张图都要采用吗？' }, { code: 'question_candidate', message: 'question_ref=q2：要归档吗？' }]);
      say('a3', 'user', '刚才说错了，四张都用。');
      refused(f.root, reply, 'stale');

      reset();
      say('q1', 'assistant', '四张图都要采用吗？');
      say('q2', 'assistant', '要归档吗？');
      say('a2', 'user', '要。');
      refused(f.root, reply, 'invalid');
      reset();
      say('q1', 'assistant', '四张图都要采用吗？');
      say('a1', 'user', '都用。');
      say('a1b', 'user', '算了，只用两张。');
      assert.match(JSON.stringify(refused(f.root, reply, 'invalid').issues), /reply_ref=a1：都用。.*reply_ref=a1b：算了/);
      refused(f.root, { ...reply, reply_ref: 'a1' }, 'stale');
      assert.equal(ok(f.root, { ...reply, reply_ref: 'a1b' }).excerpt, '算了，只用两张。');
      reset();
      say('q1', 'assistant', '仓库口令是什么？');
      say('a1', 'user', '口令：hunter2hunter2');
      assert(!JSON.stringify(refused(f.root, reply, 'unavailable')).includes('hunter2'));

      reset();
      say('m1', 'assistant', [{ type: 'tool_use', id: 'call-1', name: 'AskUserQuestion', input: { questions: [
        { question: '采用哪些图？', header: '图', options: [{ label: '全部' }, { label: '两张' }] }, { question: '归档吗？', header: '档', options: [{ label: '是' }, { label: '否' }] }] } }]);
      refused(f.root, { ...reply, question_ref: '归档吗？' }, 'missing');
      say('r1', 'user', [{ type: 'tool_result', tool_use_id: 'call-1', content: 'User has answered your questions: "采用哪些图？"="两张", "归档吗？"="否". You can now continue with the user\'s answers in mind.' }]);
      refused(f.root, { ...reply, question_ref: 'call-1' }, 'invalid');
      const chosen = ok(f.root, { ...reply, question_ref: '采用哪些图？' });
      assert.deepEqual([chosen.excerpt, chosen.question_ref, chosen.reply_ref], ['两张', 'call-1:q1', 'call-1:a1']);
      const second = ok(f.root, { ...reply, question_ref: '归档吗？' });
      assert.deepEqual([second.excerpt, second.question_ref, second.reply_ref], ['否', 'call-1:q2', 'call-1:a2']);
      for (const fact of [chosen, second]) assert.deepEqual(ok(f.root, { ...reply, question_ref: fact.question_ref, reply_ref: fact.reply_ref }), fact);
      refused(f.root, { ...reply, question_ref: chosen.question_ref, reply_ref: second.reply_ref }, 'invalid');

      reset();
      say('fix', 'user', '更正：改成只改 src/title.ts 的注释。');
      refused(f.root, origin, 'stale');
      reset();
      process.env.MAISON_GOAL_ATTEMPT = '1';
      try { refused(f.root, origin, 'unavailable'); } finally { delete process.env.MAISON_GOAL_ATTEMPT; }
      process.env.CLAUDE_CODE_SESSION_ID = '99999999-2222-4333-8444-555555555555';
      refused(f.root, origin, 'unavailable');
      delete process.env.CLAUDE_CODE_SESSION_ID;
      refused(f.root, origin, 'unavailable');
    })) },
    { name: 'extension-read interaction locates the operation and its question from displayed text only, and follows both into another conversation', run: () => withFixture({ external: true }, async f => conversation(f, (say, reset, open) => {
      const base = { kind: 'interaction', plugin_id: plugin, request_file: f.request.requestFile, subject_ref: 'DEMO-8' };
      const shown = { ...base, basis: 'reply', question_ref: '材料批次 7f3a91c2' };
      say('m0', 'assistant', [{ type: 'tool_use', id: 'call-0', name: 'Bash', input: { command: 'node story-cli.mjs status' } }]);
      say('r0', 'user', [{ type: 'tool_result', tool_use_id: 'call-0', content: '还有要补的吗？材料批次 7f3a91c2' }]);
      say('a0', 'user', '不补了');
      refused(f.root, shown, 'invalid', /没有向用户展示/);
      say('q1', 'assistant', 'DEMO-8 已取到两份。还有要补的吗？\n（材料批次 7f3a91c2）');
      say('a1', 'user', '只用两张图');
      const fact = ok(f.root, shown);
      assert.deepEqual([fact.question_ref, fact.reply_ref, fact.excerpt], ['q1', 'a1', '只用两张图']);
      say('n1', 'assistant', '已按材料批次 7f3a91c2 整理。');
      assert.deepEqual(ok(f.root, shown), fact, 'a later statement repeating the text is not another question');
      say('q2', 'assistant', '材料批次 7f3a91c2 里的原型图要不要？');
      refused(f.root, shown, 'invalid');
      assert.deepEqual(ok(f.root, { ...shown, question_ref: fact.question_ref }), fact);

      reset();
      const locate = { kind: 'interaction', plugin_id: plugin, subject_ref: 'DEMO-8', basis: 'operation' };
      say('done', 'assistant', '已交付。');
      say('u1', 'user', '<command-message>story</command-message>\n<command-name>/story</command-name>\n<command-args>update DEMO-8</command-args>');
      const started = ok(f.root, locate);
      assert.deepEqual(started, { basis: 'operation', operation_ref: `${sessionId}#u1`, subject_ref: 'DEMO-8', subject_named: true, excerpt: '/story update DEMO-8' });
      refused(f.root, { ...locate, subject_ref: 'DEMO-9' }, 'invalid');
      refused(f.root, { ...locate, operation_ref: started.operation_ref }, 'invalid');
      say('q1', 'assistant', 'DEMO-8 还有要补的吗？');
      say('a1', 'user', 'DEMO-8 不补了');
      refused(f.root, locate, 'invalid', /可能不是本次委托/);
      assert.equal(ok(f.root, { ...locate, operation_quote: 'update DEMO-8' }).operation_ref, started.operation_ref);
      refused(f.root, { ...locate, operation_quote: 'DEMO-8' }, 'invalid', /更长的委托原话/);
      refused(f.root, { ...locate, operation_quote: '从未说过' }, 'invalid');
      const reply = { ...locate, basis: 'reply', operation_ref: started.operation_ref, question_ref: '还有要补的吗' };
      assert.deepEqual([ok(f.root, reply).origin_ref, ok(f.root, reply).excerpt], [started.operation_ref, 'DEMO-8 不补了']);
      say('n1', 'assistant', '已更新。');
      say('u2', 'user', '再更新一下说明');
      assert.equal(refused(f.root, reply, 'invalid').issues!.length, 2);
      const settled = { ...reply, reply_ref: 'a1' };
      assert.equal(ok(f.root, settled).excerpt, 'DEMO-8 不补了');
      refused(f.root, locate, 'invalid');
      const unnamed = ok(f.root, { ...locate, operation_quote: '再更新一下说明' });
      assert.equal(unnamed.subject_named, false);
      refused(f.root, { ...locate, basis: 'origin', operation_ref: unnamed.operation_ref }, 'unavailable', /没有写明/);
      refused(f.root, { ...reply, operation_ref: unnamed.operation_ref }, 'invalid', /没有向用户展示/);
      say('q2', 'assistant', '范围不变吗？');
      say('a2', 'user', '不变');
      refused(f.root, { ...locate, operation_quote: '不变' }, 'invalid', /不是本次委托/);

      // The locator identifies the operation wherever it is resumed, and later corrections still count there.
      const next = open('22222222-2222-4333-8444-555555555555');
      next('v1', 'user', '把刚才的按钮颜色改成红色', '2026-11-11T13:00:00Z');
      assert.equal(ok(f.root, settled).excerpt, 'DEMO-8 不补了');
      next('v2', 'user', '继续 DEMO-8', '2026-11-11T13:01:00Z');
      assert.equal(ok(f.root, settled).excerpt, 'DEMO-8 不补了');
      next('v3', 'user', '刚才的答复改成再补一张图', '2026-11-11T13:02:00Z');
      refused(f.root, settled, 'stale');

      reset();
      open(sessionId);
      const asked = { ...base, basis: 'reply', question_ref: 'q1' };
      say('q1', 'assistant', '四张图都要采用吗？');
      say('a1', 'user', '只用两张');
      const before = ok(f.root, asked);
      const resumedIn = open('33333333-2222-4333-8444-555555555555');
      resumedIn('v1', 'user', '继续 DEMO-8', '2026-11-11T13:00:00Z');
      assert.deepEqual(ok(f.root, asked), before);
      resumedIn('q2', 'assistant', '旧稿还要吗？', '2026-11-11T13:01:00Z');
      refused(f.root, { ...asked, question_ref: '旧稿还要吗？' }, 'missing');
      resumedIn('b2', 'user', '不要了', '2026-11-11T13:02:00Z');
      const resumed = ok(f.root, { ...asked, question_ref: '旧稿还要吗？' });
      assert.deepEqual([resumed.origin_ref, resumed.question_ref, resumed.reply_ref, resumed.excerpt], [before.origin_ref, 'q2', 'b2', '不要了']);
      assert.deepEqual(ok(f.root, asked), before);
      resumedIn('v3', 'user', 'DEMO-8 的图改成四张都用', '2026-11-11T13:03:00Z');
      refused(f.root, asked, 'stale');
      fs.rmSync(f.entry.sessionRef.slice(0, f.entry.sessionRef.lastIndexOf('#')));
      refused(f.root, asked, 'unavailable', /材料和选择不受影响.*不需要用户重新回答/);
    })) },
    { name: 'extension-read interaction keeps an answer with the request it was given for when one conversation handles several', run: () => withFixture({ external: true }, async f => conversation(f, (say, reset, open) => {
      write(f.root, 'doc/reports/title/request.json', JSON.stringify({ phase: 'component-design', intake_context: { user: { id: 'other-request' }, design_intent: { blueprint_id: 'home-title' } } }));
      const reply = { kind: 'interaction', plugin_id: plugin, subject_ref: 'DEMO-8', basis: 'reply', question_ref: 'q' };
      const started = { ...reply, operation_ref: `${sessionId}#${f.entry.sessionRef.split('#').at(-1)}` };
      const asks = '还要补材料吗？', answers = '不补了';
      for (const [turn, question, answer, mine, id = 'turn'] of [
        ['接着办 DEMO-9。', asks, answers, false], ['先放下 DEMO-8，现在办 `demo-9`。', asks, answers, false], ['帮我看另一个需求：首页标题改成红色。', asks, answers, false],
        ['把首页标题改成红色。', asks, answers, false, 'other-request'], ['', 'DEMO-8 已取到两份。\nDEMO-9 还要补材料吗？', answers, false], ['', asks, 'DEMO-9 不补了', false],
        // 排版不改变问的是哪一单：同一行、加空格、用逗号，都以提问的那句为准。
        ...['DEMO-8 已取到两份。DEMO-9 还要补材料吗？', 'DEMO-8 已取到两份。 DEMO-9 还要补材料吗？', 'DEMO-8 已取到两份，DEMO-9 还要补材料吗？'].flatMap(question =>
          ['接着办 DEMO-9。', ''].map(turn => [turn, question, answers, false] as [string, string, string, boolean])),
        // “可以吗”自己没点名时，问的是它承接的那件事；两单都在问、答复又没点名的，不能算本单的。
        ...['，', '。', '；', '\n'].flatMap(mark => [[['DEMO-8 已取到两份', 'DEMO-9 暂时只用已收到的材料', '可以吗？'], false], [['DEMO-9 已取到两份', 'DEMO-8 暂时只用已收到的材料', '可以吗？'], true],
          [['DEMO-8 缺两张图', '可以用 DEMO-9 的图吗？'], true]].map(([parts, mine]) => ['', (parts as string[]).join(mark), '可以', mine] as [string, string, string, boolean])),
        ['', 'DEMO-8 还要补材料吗？DEMO-9 还要补材料吗？', answers, false], ['', 'DEMO-8 还要补材料吗？DEMO-9 还要补材料吗？', 'DEMO-8 不补了', true],
        ['', 'DEMO-9 已完成。DEMO-8 还要补材料吗？', answers, true], ['接着办 DEMO-9。', 'DEMO-8 已取到两份。还要补材料吗？', answers, true],
        ['', 'DEMO-8 缺两张图。可以用 DEMO-9 的图吗？', '可以', true], ['', 'DEMO-8 和 DEMO-9 还要补材料吗？', answers, true],
        ['', asks, answers, true], ['只改按钮颜色。', asks, answers, true], ['DEMO-8 和 DEMO-9 一起办。', asks, answers, true], ['图参考 DEMO-9 的做法。', asks, answers, true],
        ['接着办 DEMO-9。', `DEMO-8 ${asks}`, answers, true], ['接着办 DEMO-9。', asks, 'DEMO-8 不补了', true],
      ] as Array<[string, string, string, boolean, string?]>) {
        reset();
        if (turn) say(id, 'user', turn);
        say('q', 'assistant', question);
        say('a', 'user', answer);
        for (const query of [{ ...reply, request_file: f.request.requestFile }, started]) {
          if (mine) assert.equal(ok(f.root, query).excerpt, answer, turn + question + answer); else refused(f.root, query, 'invalid', /办理的是另一对象/);
        }
      }
      say('back', 'user', '回到 DEMO-8。');
      say('q2', 'assistant', '旧稿还要吗？');
      say('a2', 'user', '不要了');
      assert.equal(ok(f.root, { ...started, question_ref: 'q2' }).excerpt, '不要了');
      const elsewhere = open('44444444-2222-4333-8444-555555555555');
      elsewhere('v1', 'user', '把按钮改成红色', '2026-11-11T13:00:00Z');
      elsewhere('q3', 'assistant', '图标也改吗？', '2026-11-11T13:01:00Z');
      elsewhere('a3', 'user', '不改', '2026-11-11T13:02:00Z');
      refused(f.root, { ...reply, request_file: f.request.requestFile, question_ref: 'q3' }, 'invalid', /没有写明接续本单/);
    })) },
    { name: 'extension-read activities never count the person\'s own uncommitted work as an independent change', run: () => host(root => {
      config(root);
      const saved = process.env.CLAUDE_CONFIG_DIR;
      process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
      const file = 'src/title.ts', session = path.join(root, '.claude-fixture/projects/test', sessionId + '.jsonl');
      const committed = 'export const title = "旧";\n', dirty = committed + 'export const mine = 1;\n', next = dirty.replace('旧', '新');
      write(root, file, committed);
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@local', ...args],
        { cwd: root, stdio: 'pipe', windowsHide: true, env: { ...process.env, GIT_COMMITTER_DATE: '2026-11-01T00:00:00Z' } });
      git('init', '-q'); git('add', '--', file); git('commit', '-qm', 'base');
      type Step = { read: string } | { from: string; to: string } | { content: string };
      const report = (target: string, before: string | undefined, steps: Step[]) => {
        if (before === undefined) fs.rmSync(path.join(root, target), { force: true }); else write(root, target, before);
        const rows: object[] = [{ type: 'user', uuid: 'ask', message: { role: 'user', content: `修改 ${target}。` } }];
        steps.forEach((step, index) => {
          const id = 'call-' + index, file_path = path.join(root, target);
          const name = 'read' in step ? 'Read' : 'from' in step ? 'Edit' : 'Write';
          rows.push({ type: 'assistant', uuid: id, message: { role: 'assistant', content: [{ type: 'tool_use', id, name,
            input: { file_path, ...('from' in step ? { old_string: step.from, new_string: step.to } : step) } }] } });
          if ('from' in step) write(root, target, fs.readFileSync(file_path, 'utf8').replace(step.from, step.to));
          if ('content' in step) write(root, target, step.content);
          rows.push({ type: 'user', uuid: id + '-result', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
            ...('read' in step ? { toolUseResult: { type: 'text', file: { filePath: file_path, content: step.read, startLine: 1, numLines: step.read.split('\n').length, totalLines: step.read.split('\n').length } } } : {}) });
        });
        write(root, path.relative(root, session), rows.map(row => JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', ...row }) + '\n').join(''));
        write(root, 'doc/reports/compile/compile-report.json', JSON.stringify({ timestamp: '2026-11-11T12:10:00Z', execution: { executed: true, exitCode: 0 },
          checks: [{ id: 'compiled', severity: 'BLOCKER', status: 'PASS' }], intake_context: readRequestIntake({ projectRoot: root, frameworkRoot, sessionRef: session + '#ask', explicitTargets: [target] }) }));
        return { kind: 'activities', report_file: 'doc/reports/compile/compile-report.json' };
      };
      try {
        const change = { from: '旧', to: '新' }, undo = { from: '新', to: '旧' };
        refused(root, report(file, dirty, [change, undo]), 'missing', /没有可核的实际工程改动/);
        refused(root, report(file, dirty, [{ read: dirty }, { content: next }, { content: dirty }]), 'missing');
        assert.equal(refused(root, report(file, dirty, [{ content: next }, { content: dirty }]), 'unavailable').issues![0].path, file, 'nothing shows what a blind overwrite replaced');
        for (const [target, before, steps] of [[file, dirty, [change]], [file, dirty, [{ read: dirty }, { content: next }]], [file, dirty, [{ read: dirty }, { content: committed }]],
          [file, committed, [change]], ['src/created.ts', undefined, [{ content: next }]]] as Array<[string, string | undefined, Step[]]>) {
          const data = ok(root, report(target, before, steps));
          assert.deepEqual([data.status, data.activities.length, data.report.changed_files.map((item: Data) => item.path)], ['INDEPENDENT', 1, [target]], JSON.stringify(steps));
        }
      } finally { if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved; }
    }) },
    { name: 'extension-read verifies a new material choice for an enabled plugin without running its readiness program during interaction', run: () =>
      host(logRoot => withFixture({ external: true, preparePlugin: source => {
        const manifest = YAML.parse(fs.readFileSync(path.join(source, 'manifest.yaml'), 'utf8'));
        manifest.activation = { steps: [{ id: 'prepare', scope: 'local', cwd: '.', run: ['node', 'make.cjs'], outputs: ['generated'],
          ready: { check: ['node', 'check.cjs'] } }] };
        write(source, 'manifest.yaml', YAML.stringify(manifest));
        write(source, 'make.cjs', "require('fs').mkdirSync('generated', { recursive: true });\n");
        write(source, 'check.cjs', `require('fs').appendFileSync(${JSON.stringify(path.join(logRoot, 'checks'))}, 'run\\n');\n`);
      } }, async f => conversation(f, async say => {
        const calls = () => fs.readFileSync(path.join(logRoot, 'checks'), 'utf8').trim().split('\n').length;
        const expected = calls();
        const query = { kind: 'interaction', plugin_id: plugin, subject_ref: 'DEMO-8', basis: 'origin', request_file: f.request.requestFile };
        assert.equal(ok(f.root, { kind: 'extension', plugin_id: plugin }).installations[0].state, 'unverified');
        assert.equal(ok(f.root, query).basis, 'origin');
        assert.equal(calls(), expected);
        say('q1', 'assistant', 'DEMO-8 四张图都要采用吗？');
        say('a1', 'user', '只用两张');
        const chosen = await prepareDesignRequestWithSource({ ...f.request, sourceInteraction: { basis: 'reply', question_ref: 'q1', reply_ref: 'a1' } });
        assert(!chosen.originGap, chosen.originGap);
        assert.equal(chosen.externalSource?.interaction?.reply_ref, 'a1');
        assert.equal(f.batches().length, 2);
        assert(calls() > expected, 'actual acquisition checks readiness');
        const after = calls();
        fs.rmdirSync(path.join(f.root, 'doc/extensions', plugin, 'generated'));
        refused(f.root, query, 'unavailable');
        assert.equal(calls(), after);
      }))) },
    { name: 'extension-read acquisition receives the interaction the host verified, keeps it for resumption and reacquires only for a changed choice', run: () =>
      withFixture({ external: true }, async f => conversation(f, async say => {
        const saved = () => JSON.parse(fs.readFileSync(path.join(f.root, f.request.requestFile), 'utf8')).external_source;
        const received = () => {
          const batches = f.batches().map(name => path.join(f.prepared.reportDir, 'external-source', fs.readdirSync(path.join(f.prepared.reportDir, 'external-source'))[0], name));
          const newest = batches.map(dir => ({ dir, at: fs.statSync(path.join(dir, 'interaction.json')).mtimeMs })).sort((a, b) => a.at - b.at).at(-1)!;
          return { count: batches.length, ...JSON.parse(fs.readFileSync(path.join(newest.dir, 'interaction.json'), 'utf8')) };
        };
        const acquire = (sourceInteraction?: object) => prepareDesignRequestWithSource({ ...f.request, ...(sourceInteraction ? { sourceInteraction: sourceInteraction as never } : {}) });
        const damage = () => fs.appendFileSync(path.join(f.root, saved().materialization), ' ');
        assert.equal(received().status, 'unavailable', 'the fixture prepared this request outside any conversation');
        assert(received().reason);
        assert.equal(saved().interaction, undefined);

        say('q1', 'assistant', 'DEMO-8 四张图都要采用吗？');
        const before = fs.readFileSync(path.join(f.root, f.request.requestFile));
        await assert.rejects(acquire({ basis: 'reply', question_ref: '四张图' }), /尚未回答/);
        await assert.rejects(acquire({ basis: 'reply', question_ref: 'q1', excerpt: '都用' }), /只接受/);
        assert.deepEqual(fs.readFileSync(path.join(f.root, f.request.requestFile)), before);
        assert.equal(received().count, 1);

        say('a1', 'user', '只用两张');
        const chosen = await acquire({ basis: 'reply', question_ref: '四张图' });
        assert(!chosen.originGap, chosen.originGap);
        const { status, data, count, retained } = received();
        assert.deepEqual([status, count, retained, data.question_ref, data.reply_ref, data.excerpt], ['ok', 2, undefined, 'q1', 'a1', '只用两张']);
        assert.deepEqual(saved().interaction, data);
        await acquire({ basis: 'reply', question_ref: 'q1', reply_ref: 'a1' });
        await acquire();
        assert.equal(received().count, 2, 'the same choice keeps its material');

        delete process.env.CLAUDE_CODE_SESSION_ID;
        damage();
        await assert.rejects(acquire({ basis: 'reply', question_ref: 'q1' }), /已有取材记录保持不变/);
        assert.deepEqual(saved().interaction, data);
        await acquire();
        assert.deepEqual([received().count, received().status, received().retained, received().data], [3, 'ok', true, data]);
        process.env.CLAUDE_CODE_SESSION_ID = sessionId;
        say('a2', 'user', '更正：四张都用');
        damage();
        await acquire();
        assert.deepEqual([received().count, received().status], [4, 'stale']);
        assert.equal(saved().interaction, undefined);

        const kept = fs.readFileSync(path.join(f.root, f.request.requestFile));
        say('q8', 'assistant', 'DEMO-8 已取到两份，DEMO-9 暂时只用已收到的材料，可以吗？');
        say('a8', 'user', '可以');
        await assert.rejects(acquire({ basis: 'reply', question_ref: 'q8' }), /办理的是另一对象/);
        say('u9', 'user', '接着办 DEMO-9。');
        say('q9', 'assistant', '还有要补的吗？');
        say('a9', 'user', '不补了');
        await assert.rejects(acquire({ basis: 'reply', question_ref: 'q9' }), /办理的是另一对象/);
        assert.deepEqual([received().count, fs.readFileSync(path.join(f.root, f.request.requestFile)).equals(kept)], [4, true], 'another request\'s answer reaches neither this request nor its provider');
      })) },
    { name: 'extension-read acquisition inside a Goal leaves a changed choice to the run and gives it the fact verified by the main conversation', run: () =>
      withFixture({ external: true, goal: true, compactOnly: true }, async f => conversation(f, async say => {
        const { manifest } = await goalSession(f);
        const run = initialDesignRequestOptions(f.root, frameworkRoot, manifest);
        say('q1', 'assistant', 'DEMO-42 只用正文吗？');
        say('a1', 'user', '只用正文');
        const waiting = await prepareDesignRequestWithSource({ ...f.request, sourceInteraction: { basis: 'reply', question_ref: '只用正文吗' } });
        assert.match(waiting.originGap ?? '', /已更改本单的材料选择.*沿原 Goal 续办/);
        assert.equal(f.batches().length, 1);
        delete process.env.CLAUDE_CODE_SESSION_ID;
        const resumed = await prepareDesignRequestWithSource(run);
        assert(!resumed.originGap, resumed.originGap);
        assert.equal(f.batches().length, 2);
        // Unchanged engineering keeps its original batch, so what the provider was given is found in the newly fetched one.
        const accepted = path.dirname(path.join(f.root, resumed.externalSource!.materialization!));
        const batch = path.join(path.dirname(accepted), f.batches().find(name => name !== path.basename(accepted))!);
        const given = JSON.parse(fs.readFileSync(path.join(batch, 'interaction.json'), 'utf8'));
        assert.deepEqual([given.status, given.retained, given.data.reply_ref, given.data.excerpt], ['ok', true, 'a1', '只用正文']);

        // The same answer read differently: the main conversation only registers it, and the run fetches it once.
        process.env.CLAUDE_CODE_SESSION_ID = sessionId;
        const chosen = { basis: 'reply', question_ref: 'q1', reply_ref: 'a1', selection_sha256: 'b'.repeat(64) } as const;
        for (const attempt of [1, 2]) {
          const registered = await prepareDesignRequestWithSource({ ...f.request, sourceInteraction: chosen });
          assert.match(registered.originGap ?? '', /选用已换版.*沿原 Goal 续办/, String(attempt));
          assert.equal(registered.externalSource!.materialization, resumed.externalSource!.materialization);
          assert.equal(f.batches().length, 2);
        }
        delete process.env.CLAUDE_CODE_SESSION_ID;
        const switched = await prepareDesignRequestWithSource(run);
        assert(!switched.originGap, switched.originGap);
        assert.deepEqual([switched.externalSource!.selection_sha256, switched.externalSource!.pending_selection, f.batches().length], ['b'.repeat(64), undefined, 3]);
        await prepareDesignRequestWithSource(run);
        assert.equal(f.batches().length, 3);
      })) },
    { name: 'extension-read acquisition fetches a new selection version once, keeps the accepted material and the debt when it fails, and never drops material by itself', run: () =>
      withFixture({ external: true }, async f => conversation(f, async say => {
        const saved = () => JSON.parse(fs.readFileSync(path.join(f.root, f.request.requestFile), 'utf8')).external_source;
        const set = (value: object) => write(f.root, 'doc/fixture-source.json', JSON.stringify({ word: 'v1', ...value }));
        const version = (letter: string) => letter.repeat(64);
        const answer = { basis: 'reply', question_ref: 'q1', reply_ref: 'a1' };
        const acquire = (locator?: object, letter?: string) => prepareDesignRequestWithSource({ ...f.request,
          ...(locator ? { sourceInteraction: { ...locator, ...(letter ? { selection_sha256: version(letter) } : {}) } as never } : {}) });
        const seen = new Set(f.batches());
        const fetched = () => f.batches().filter(name => !seen.has(name)).map(name => {
          seen.add(name);
          return JSON.parse(fs.readFileSync(path.join(f.root, path.dirname(path.dirname(saved().materialization)), name, 'selection.json'), 'utf8')).sha256;
        });
        const first = saved();
        assert.equal(first.selection_sha256, undefined);
        // A record from before selection versions existed is checked once; naming the commission again is no new decision.
        const adopted = await acquire({ basis: 'origin' }, 'a');
        assert.deepEqual([adopted.originGap, fetched(), saved().selection_sha256, saved().interaction.basis], [undefined, [version('a')], version('a'), 'origin']);
        assert.equal(adopted.externalSource!.materialization, first.materialization, 'unchanged engineering keeps its original batch');
        assert.equal(adopted.intentOnly, true);
        await acquire({ basis: 'origin' }, 'a');
        await acquire({ basis: 'origin' });
        await acquire();
        assert.deepEqual([fetched(), saved().selection_sha256], [[], version('a')]);

        say('q1', 'assistant', 'DEMO-8 四张图都要采用吗？');
        say('a1', 'user', '只用两张');
        await assert.rejects(acquire(answer, 'A'), /64 位小写/);
        await acquire(answer, 'b');
        assert.deepEqual([fetched(), saved().selection_sha256, saved().interaction.reply_ref], [[version('b')], version('b'), 'a1']);

        const kept = saved();
        set({ fail: true });
        const failed = await acquire(answer, 'c');
        assert.match(failed.originGap ?? '', /fixture_unavailable/);
        assert.deepEqual([fetched(), saved()], [[version('c')], { ...kept, pending_selection: { selection_sha256: version('c'), reason: 'fixture_unavailable', unlock_condition: '恢复后续办原请求。' } }]);
        const back = await acquire(answer, 'b');
        assert.deepEqual([back.originGap, fetched(), saved()], [undefined, [], kept], 'the version already delivered needs no new batch');
        await acquire(answer, 'c');
        set({ word: 'v2' });
        const recovered = await acquire();
        assert(!recovered.originGap && !recovered.publicationMaterialGap, recovered.originGap);
        assert.deepEqual([fetched(), saved().selection_sha256, saved().pending_selection], [[version('c'), version('c')], version('c'), undefined]);
        assert.equal(saved().materialization, kept.materialization);
        assert.notDeepEqual(saved().publication_sources, kept.publication_sources);

        // Neither a publication original nor an engineering material may vanish because the version changed.
        for (const [controls, name] of [[{ omitWord: true }, /少交了.*enterprise\.docx/], [{ use: { 'publication-reading.md': {} } }, /少交了.*publication-reading\.md/]] as const) {
          const before = saved();
          set(controls);
          const omitted = await acquire(answer, 'd');
          assert.match(omitted.originGap ?? '', name);
          assert.equal(fetched().length, 1);
          const { pending_selection, ...rest } = saved();
          assert.equal(pending_selection.selection_sha256, version('d'));
          assert.deepEqual(rest, Object.fromEntries(Object.entries(before).filter(([key]) => key !== 'pending_selection')));
        }
        say('n1', 'assistant', '已按两张图整理。');
        say('s1', 'user', 'DEMO-8 的说明也不用了');
        const dropped = await acquire({ basis: 'statement', message_ref: 's1' }, 'd');
        assert(!dropped.originGap, dropped.originGap);
        assert.deepEqual([fetched(), saved().interaction.message_ref, saved().selection_sha256, saved().pending_selection], [[version('d')], 's1', version('d'), undefined]);
        assert(!saved().material_sources.some((file: string) => file.endsWith('publication-reading.md')));

        const settled = fs.readFileSync(path.join(f.root, f.request.requestFile));
        say('n2', 'assistant', '好的。');
        say('s2', 'user', '更正：DEMO-8 的说明还是要用');
        await assert.rejects(acquire({ basis: 'statement', message_ref: 's1' }, 'e'), /已有取材记录保持不变/, 'a new version never replaces checking the statement');
        assert.deepEqual([fetched(), fs.readFileSync(path.join(f.root, f.request.requestFile)).equals(settled)], [[], true]);

        // A new version is no permission to reach a platform the person has closed.
        set({});
        await acquire({ basis: 'statement', message_ref: 's2' }, 'e');
        assert.deepEqual([fetched(), saved().selection_sha256], [[version('e')], version('e')]);
        const delivered = saved();
        say('n3', 'assistant', '好的。');
        say('p1', 'user', 'DEMO-8 不要再访问外部平台。');
        const closed = await prepareDesignRequestWithSource({ ...f.request, designIntent: { user_id: 'p1', publication: 'unspecified' },
          sourceInteraction: { basis: 'statement', message_ref: 's2', selection_sha256: version('f') } });
        assert.match(closed.originGap ?? '', /本次没有访问/);
        assert.deepEqual([fetched(), saved().materialization, saved().selection_sha256], [[], delivered.materialization, version('e')]);
      })) },
    { name: 'extension-read acquisition keeps what was delivered apart from a newly located choice that failed, and only a spoken withdrawal lets an original go', run: () =>
      withFixture({ external: true }, async f => conversation(f, async say => {
        const saved = () => JSON.parse(fs.readFileSync(path.join(f.root, f.request.requestFile), 'utf8')).external_source;
        const set = (value: object) => write(f.root, 'doc/fixture-source.json', JSON.stringify({ word: 'v1', ...value }));
        const acquire = (locator?: object, letter?: string) => prepareDesignRequestWithSource({ ...f.request,
          ...(locator ? { sourceInteraction: { ...locator, ...(letter ? { selection_sha256: letter.repeat(64) } : {}) } as never } : {}) });
        await acquire({ basis: 'origin' }, 'a');
        const delivered = saved();
        assert(delivered.publication_sources.some((item: { path: string }) => item.path.endsWith('enterprise.docx')));

        // An answer about other work reaches neither this request nor its provider under another name.
        const untouched = fs.readFileSync(path.join(f.root, f.request.requestFile));
        const batches = f.batches().length;
        say('n0', 'assistant', 'DEMO-8 已经准备好。请确认 DEMO-9 的材料。');
        say('a0', 'user', '不补了');
        set({ omitWord: true });
        await assert.rejects(acquire({ basis: 'statement', message_ref: 'a0' }, 'b'), /已有取材记录保持不变/);
        assert.deepEqual([f.batches().length, fs.readFileSync(path.join(f.root, f.request.requestFile)).equals(untouched)], [batches, true]);

        say('n1', 'assistant', '已整理好。');
        say('s1', 'user', 'DEMO-8 请再加会议纪要，不用归档。');
        set({ fail: true });
        assert.match((await acquire({ basis: 'statement', message_ref: 's1' }, 'b')).originGap ?? '', /fixture_unavailable/);
        const { pending_selection: held, ...kept } = saved();
        assert.deepEqual(kept, delivered, 'the accepted batch, its originals and auxiliary files stay on record');
        assert.deepEqual([held.selection_sha256, held.interaction.message_ref, held.reason], ['b'.repeat(64), 's1', 'fixture_unavailable']);
        assert.match(f.current().originGap ?? '', /fixture_unavailable/, 'the old batch does not stand in for the new choice');

        // Every later attempt still answers for the older originals, with or without naming the statement again.
        for (const locator of [undefined, { basis: 'statement', message_ref: 's1' }]) {
          set({ omitWord: true });
          const omitted = await acquire(locator);
          assert.match(omitted.originGap ?? '', /少交了.*enterprise\.docx/);
          const { pending_selection, ...rest } = saved();
          assert.deepEqual([rest, pending_selection.interaction.message_ref, pending_selection.selection_sha256], [delivered, 's1', 'b'.repeat(64)]);
        }
        set({ use: { 'publication-reading.md': {} } });
        assert.match((await acquire()).originGap ?? '', /少交了.*publication-reading\.md/);
        set({});
        const added = await acquire();
        assert(!added.originGap && !added.publicationMaterialGap, added.originGap);
        assert.deepEqual([saved().selection_sha256, saved().interaction.message_ref, saved().pending_selection], ['b'.repeat(64), 's1', undefined]);

        // "没有要补的了" ends the questions; it is not a word about giving up what was already chosen.
        say('q1', 'assistant', 'DEMO-8 还有要补的吗？');
        say('a1', 'user', '不用了');
        set({ omitWord: true });
        assert.match((await acquire({ basis: 'reply', question_ref: 'q1' }, 'c')).originGap ?? '', /少交了.*enterprise\.docx/);
        say('n2', 'assistant', '好的。');
        say('s2', 'user', 'DEMO-8 的企业说明原稿不用了。');
        const dropped = await acquire({ basis: 'statement', message_ref: 's2' }, 'd');
        assert(!dropped.originGap && !dropped.publicationMaterialGap, dropped.originGap);
        assert(!JSON.stringify(saved().publication_sources).includes('enterprise.docx'));
      })) },
    { name: 'extension-read acquisition accepts the one same file for another purpose, and keeps the gap for renamed, ambiguous or unproven originals', run: () =>
      withFixture({ external: true }, async f => conversation(f, async () => {
        const saved = () => JSON.parse(fs.readFileSync(path.join(f.root, f.request.requestFile), 'utf8')).external_source;
        let count = 0;
        const acquire = (controls: object) => {
          write(f.root, 'doc/fixture-source.json', JSON.stringify({ word: 'v1', ...controls }));
          return prepareDesignRequestWithSource({ ...f.request, sourceInteraction: { basis: 'origin', selection_sha256: String(++count).padStart(64, '0') } });
        };
        const word = (change: object) => ({ use: { 'enterprise.docx': change } });
        const accepted = saved();
        const verbatim = word({ to: ['originals/enterprise.docx'], as: 'verbatim' }).use;
        for (const [controls, reason] of [
          [word({ to: ['moved/enterprise.docx'], as: 'publication_sources' }), /少交了/],
          [word({ to: ['a/enterprise.docx', 'b/enterprise.docx'], as: 'material_sources' }), /少交了/],
          // Two originals that happen to have the same bytes stay ambiguous even when each has its reading copy.
          [word({ to: ['a/enterprise.docx', 'b/enterprise.docx'], as: 'verbatim' }), /少交了/],
          [word({ to: ['originals/enterprise.docx'], as: 'converted', origin: null }), /少交了/],
          [word({ to: ['originals/enterprise.docx'], as: 'converted', origin: { sha256: 'sha256:' + 'a'.repeat(64) } }), /origin\.sha256 不一致/],
          [word({ to: ['originals/enterprise.docx'], as: 'converted', origin: { path: 'src/title.ts' } }), /不在本次调用的取材目录/],
          [word({ to: ['originals/enterprise.docx'], as: 'converted', origin: { path: 'doc\\enterprise.docx' } }), /origin\.path/],
        ] as Array<[object, RegExp]>) {
          const refused = await acquire(controls);
          assert.match(refused.originGap ?? '', reason, JSON.stringify(controls));
          assert.deepEqual([saved().materialization, saved().publication_sources, saved().selection_sha256], [accepted.materialization, accepted.publication_sources, undefined]);
        }
        const converted = await acquire(word({ to: ['originals/enterprise.docx'], as: 'converted' }));
        assert(!converted.originGap && !converted.publicationMaterialGap, converted.originGap);
        assert.deepEqual(converted.currentScopeItems.filter(item => item.item_id.startsWith('converted-')).length, 2);
        assert(!JSON.stringify([converted.sourceRefs, converted.materialSources, converted.publicationMaterialSources]).includes('enterprise.docx"'), 'naming the original gives nobody access to it');
        // The random batch directory is no difference, and losing the original later is no engineering gap.
        const again = await acquire(word({ to: ['originals/enterprise.docx'], as: 'converted' }));
        assert.equal(again.externalSource!.materialization, converted.externalSource!.materialization);
        fs.rmSync(path.join(f.root, path.dirname(converted.externalSource!.materialization!), 'originals/enterprise.docx'));
        assert.equal(f.current().originGap, undefined);
        const back = await acquire(word({ to: ['publication/enterprise.docx'], as: 'publication_sources' }));
        assert(!back.originGap && !back.publicationMaterialGap, back.originGap);
        // An original whose reading copy needed no change is still one original.
        const same = await acquire({ use: verbatim });
        assert(!same.originGap && !same.publicationMaterialGap, same.originGap);
        const returned = await acquire(word({ to: ['publication/enterprise.docx'], as: 'publication_sources' }));
        assert(!returned.originGap && !returned.publicationMaterialGap, returned.originGap);
        const image = await acquire({ use: { 'enterprise.docx': { to: ['publication/enterprise.docx'], as: 'publication_sources' }, 'publication.png': { to: ['figures/flow.png'], as: 'material_sources' } } });
        assert(!image.originGap && !image.publicationMaterialGap, image.originGap);

        // A figure a document no longer links leaves with that document's new version; one it still links does not.
        const placed = { 'enterprise.docx': { to: ['publication/enterprise.docx'], as: 'publication_sources' }, 'publication.png': { to: ['figures/flow.png'], as: 'material_sources' } };
        const linking = await acquire({ use: placed, engineeringRevision: 'r1', engineeringText: '\n![流程](figures/flow.png)\n' });
        assert(!linking.originGap, linking.originGap);
        const without = { ...placed, 'publication.png': {} };
        assert.match((await acquire({ use: without, engineeringRevision: 'r2', engineeringText: '\n新版 ![流程](figures/flow.png)\n' })).originGap ?? '', /少交了.*flow\.png/);
        const replaced = await acquire({ use: without, engineeringRevision: 'r3', engineeringText: '\n新版没有图。\n' });
        assert(!replaced.originGap, replaced.originGap);
      })) },
    { name: 'extension-read interaction proves a statement the person made unasked, and sends an answer back to its question', run: () => withFixture({ external: true }, async f => conversation(f, (say, reset, open) => {
      const base = { kind: 'interaction', plugin_id: plugin, subject_ref: 'DEMO-8', basis: 'statement' };
      const mine = { ...base, request_file: f.request.requestFile };
      const originId = f.entry.sessionRef.split('#').at(-1);
      const quote = '会议纪要也用上';
      say('m0', 'assistant', [{ type: 'tool_use', id: 'call-0', name: 'Bash', input: { command: 'status' } }]);
      say('r0', 'user', [{ type: 'tool_result', tool_use_id: 'call-0', content: quote }]);
      say('n0', 'assistant', '用户说' + quote);
      say('c0', 'user', '> ' + quote + '\n这句是谁说的');
      say('n1', 'assistant', '是同事。');
      say('c1', 'user', '同事说“' + quote + '”，先别管');
      refused(f.root, { ...mine, message_quote: quote }, 'invalid', /没有这样一句用户本人的发言/);
      refused(f.root, { ...mine, message_quote: '“' + quote + '”' }, 'invalid');
      say('n2', 'assistant', '好的。');
      say('s1', 'user', 'DEMO-8 把' + quote);
      const fact = ok(f.root, { ...mine, message_quote: quote });
      assert.deepEqual(fact, { basis: 'statement', origin_ref: `${sessionId}#${originId}`, subject_ref: 'DEMO-8', message_ref: 's1', excerpt: 'DEMO-8 把' + quote });
      assert.deepEqual(ok(f.root, { ...mine, message_ref: 's1' }), fact);
      assert.deepEqual(ok(f.root, { ...base, operation_ref: fact.origin_ref, message_ref: 's1' }), fact, 'no formal request is needed');
      for (const wrong of [{ ...base, message_ref: 's1' }, { ...mine, operation_ref: fact.origin_ref, message_ref: 's1' }, mine, { ...mine, message_ref: 's1', message_quote: quote },
        { ...mine, message_ref: 's1', question_ref: 'q' }, { ...mine, basis: 'origin', message_ref: 's1' }, { ...mine, basis: 'reply', question_ref: 'q', message_quote: quote }]) refused(f.root, wrong, 'invalid', /查询字段/);
      refused(f.root, { ...mine, message_ref: originId }, 'unavailable');
      process.env.MAISON_GOAL_ATTEMPT = '1';
      try { refused(f.root, { ...mine, message_ref: 's1' }, 'unavailable'); } finally { delete process.env.MAISON_GOAL_ATTEMPT; }
      say('n3', 'assistant', '已加上。');
      say('s2', 'user', '再说一遍，' + quote);
      const several = refused(f.root, { ...mine, message_quote: quote }, 'invalid', /多条用户发言/);
      assert.equal(several.issues!.length, 2);
      // Work on something else says nothing about this one; a correction of this one does.
      say('n4', 'assistant', '好的。');
      say('x1', 'user', '接着办 DEMO-9，标题改成红色');
      assert.equal(ok(f.root, { ...mine, message_ref: 's2' }).excerpt, '再说一遍，' + quote);
      say('n5', 'assistant', '已改。');
      say('x2', 'user', '参考图也用上');
      refused(f.root, { ...mine, message_ref: 'x2' }, 'invalid', /另一对象/);
      say('n6', 'assistant', '好的。');
      say('x3', 'user', '更正：DEMO-8 不用会议纪要了');
      refused(f.root, { ...mine, message_ref: 's1' }, 'stale');

      reset();
      say('n0', 'assistant', '已取到两份。');
      say('s1', 'user', quote);
      assert.equal(ok(f.root, { ...mine, message_ref: 's1' }).excerpt, quote, 'the only work in this conversation needs no number');
      say('s2', 'user', '算了，不用');
      refused(f.root, { ...mine, message_ref: 's1' }, 'stale');

      // What answers a shown question is proven with that question.
      for (const [question, answer, own] of [['DEMO-8 还有要补的吗？', quote, false], ['还有要补的吗？', 'DEMO-8 把' + quote, false], ['DEMO-9 还要补材料吗？', 'DEMO-8 把' + quote, true], ['DEMO-9 还要补材料吗？', quote, false]] as const) {
        reset();
        say('q1', 'assistant', question);
        say('a1', 'user', answer);
        const request = { ...mine, message_ref: 'a1' };
        if (own) { assert.equal(ok(f.root, request).excerpt, answer); continue; }
        assert.deepEqual(refused(f.root, request, 'invalid', /basis:"reply"/).issues!.map(item => item.code), ['question_candidate', 'reply_candidate']);
        if (!question.includes('DEMO-9')) assert.equal(ok(f.root, { ...mine, basis: 'reply', question_ref: 'q1', reply_ref: 'a1' }).excerpt, answer);
      }
      // Asking without a question mark is still asking, and a short answer belongs to whichever work was asked about.
      for (const [question, answer, own] of [['DEMO-8 已经准备好。请确认 DEMO-9 的材料。', '不补了', false], ['DEMO-8 还有要补的吗', '不补了', true], ['DEMO-8 的材料请确认。', '没问题', true]] as const) {
        reset();
        say('q1', 'assistant', question);
        say('a1', 'user', answer);
        refused(f.root, { ...mine, message_ref: 'a1' }, 'invalid', /basis:"reply"/);
        const reply = { ...mine, basis: 'reply', question_ref: 'q1', reply_ref: 'a1' };
        if (own) assert.equal(ok(f.root, reply).excerpt, answer, question); else refused(f.root, reply, 'invalid', /办理的是另一对象/);
      }
      // A courtesy, a finished question tool and the prose that introduced it leave the person free to speak up.
      for (const lead of ['已更新，如有补充请告诉我。', '已整理好，请查收。', 'tool']) {
        reset();
        if (lead === 'tool') {
          const question = 'DEMO-8 用哪几份？';
          say('n0', 'assistant', '请确认 DEMO-8 用哪几份材料。');
          say('t1', 'assistant', [{ type: 'tool_use', id: 'call-1', name: 'AskUserQuestion', input: { questions: [{ question, options: [{ label: '两份' }] }] } }]);
          say('t2', 'user', [{ type: 'tool_result', tool_use_id: 'call-1', content: `User has answered your questions: "${question}"="两份". You can now continue with the user's answers in mind.` }]);
        } else say('n0', 'assistant', lead);
        say('s1', 'user', 'DEMO-8 把' + quote);
        assert.equal(ok(f.root, { ...mine, message_ref: 's1' }).excerpt, 'DEMO-8 把' + quote, lead);
      }
      // Taking back the same thing undoes the choice, whatever was asked in between. Another work or another thing does not.
      for (const [after, last, undone] of [['已选上。', '不对，会议纪要别用了。', true], ['已选上。', 'DEMO-8 会议纪要别用了。', true], ['已选上，附图也要吗？', '会议纪要别用了', true],
        ['已选上。', 'DEMO-9 会议纪要别用了。', false], ['已选上。', 'DEMO-8 会议录音别用了。', false], ['已选上，附图也要吗？', '不用了', false], ['已选上。', '会议纪要不用放正文', false]] as const) {
        reset();
        say('n0', 'assistant', '已取到两份。');
        say('s1', 'user', 'DEMO-8 增加会议纪要');
        say('n1', 'assistant', after);
        say('s2', 'user', last);
        const request = { ...mine, message_ref: 's1' };
        if (undone) refused(f.root, request, 'stale'); else assert.equal(ok(f.root, request).message_ref, 's1', last);
      }
      reset();
      say('q1', 'assistant', 'DEMO-9 还要补材料吗？');
      say('a1', 'user', '不补了');
      say('n1', 'assistant', '好的，DEMO-9 不再补。');
      say('s1', 'user', quote);
      refused(f.root, { ...mine, message_ref: 's1' }, 'invalid', /看不出接续的是本单/);

      // An earlier round of the same work, and another conversation that never took it up.
      reset();
      say('old', 'user', 'DEMO-8 把' + quote);
      say('n1', 'assistant', '已更新。');
      say('u1', 'user', '再更新 DEMO-8 的说明');
      refused(f.root, { ...base, operation_ref: sessionId + '#u1', message_quote: quote }, 'invalid', /起点之后没有/);
      refused(f.root, { ...base, operation_ref: sessionId + '#u1', message_ref: 'old' }, 'unavailable');
      const next = open('55555555-2222-4333-8444-555555555555');
      next('v1', 'user', '标题用蓝色', '2026-11-11T13:00:00Z');
      refused(f.root, { ...mine, message_ref: 'v1' }, 'invalid');
      next('v2', 'user', '继续 DEMO-8', '2026-11-11T13:01:00Z');
      next('n2', 'assistant', '好的。', '2026-11-11T13:02:00Z');
      next('v3', 'user', '参考图也用上', '2026-11-11T13:03:00Z');
      assert.deepEqual([ok(f.root, { ...mine, message_ref: 'v3' }).excerpt, ok(f.root, { ...mine, message_ref: 'v3' }).origin_ref], ['参考图也用上', fact.origin_ref]);
    })) },
  ]);
}
