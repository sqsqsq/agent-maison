import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { prepareDesignRequestWithSource } from '../../scripts/utils/automatic-request';
import { readPublicationCompletion } from '../../scripts/utils/design-publication';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { DESIGN_COMPARISON_PHASE, REQUEST_EXPECTATIONS_PHASE, independentRequestSources } from '../../scripts/utils/independent-request-observations';
import { projectInitialDesignDelivery } from '../../scripts/utils/initial-design-delivery';
import { testCliArgs } from '../utils/test-cli-args';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { withFixture, write, png, goalSession, writeCompactDesign, type Fixture } from './story-publication-originals.unit.test';
import { direct, story, sourceObservations, displayObservation, renderProof, subject } from './story-figure-review.unit.test';

const ready = { status: 'ready' };
const pass = { status: 'ready', findings: [] };
const text = '# 当前业务稿\n\n用户看到最近使用状态。\n';
const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
const writer = 'design-publication-author';
const reviewer = 'design-publication-verifier';

interface Status {
  required: boolean;
  complete: boolean;
  reason?: string;
  review: { required: boolean; verdict: 'ready' | 'needs_owner' | 'waiting' | null; current: boolean; reason?: string };
}

interface Reply {
  status: 'OK' | 'FAIL';
  request_file?: string;
  blueprint_id?: string;
  publication?: Status;
  issues?: unknown[];
}

function hostSnapshot(root: string) {
  const entries: Array<[string, string]> = [];
  function visit(dir: string) {
    for (const child of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = path.join(dir, child.name);
      const relative = path.relative(root, absolute).replace(/\\/g, '/');
      if (child.isDirectory()) { entries.push([relative, 'directory']); visit(absolute); }
      else if (child.isFile()) entries.push([relative, createHash('sha256').update(fs.readFileSync(absolute)).digest('hex')]);
      else entries.push([relative, child.isSymbolicLink() ? fs.readlinkSync(absolute) : 'other']);
    }
  }
  visit(root);
  return entries;
}

// The ordinary CLI runs in another actual process. The preload detects attempted
// mutation or dispatch even when a caught exception would hide it from the final
// file snapshot or the public status object.
function statusCli(f: Fixture) {
  const entry = path.join(f.request.frameworkRoot, 'harness/scripts/check-component-blueprint.ts');
  const wrapper = path.join(f.root, '.fixture/publication-status-probe.cjs');
  const blocked: Record<string, string[]> = {
    'utils/agent-invoke.ts': ['invokeAgentHeadless', 'resolveHeadlessInvokePlan'],
    'utils/adapter-model.ts': ['assertModelReplay', 'launchDesignPublicationModelPin'],
    'utils/design-extension-action.ts': ['runDesignExtensionAction'],
    'utils/automatic-request.ts': ['prepareDesignRequestWithSource'],
    'utils/design-source-acquisition.ts': ['acquireExternalDesignSource'],
    'utils/design-publication.ts': ['deliverDesignPublication', 'submitPublicationResponse'],
    'utils/direct-design-publication.ts': ['deliverDirectDesignPublication'],
    'utils/extension-lifecycle.ts': ['prepareExtensionPlugins', 'withExtensionWrite'],
    'utils/blueprint-review-materialization.ts': ['materializeBlueprintReview'],
    'utils/extension-local-tool.ts': ['runExtensionToolCli'],
    'goal-mode-entry.ts': ['runGoalModeSessionStep', 'prepareGoalModeRun'],
    'goal-phase-runtime.ts': ['GoalPhaseRuntime.run'],
  };
  write(f.root, wrapper, `const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),cp=require('node:child_process');
const forbidden=[];
function deny(label){forbidden.push(label);throw Error('STATUS_QUERY_ATTEMPT '+label);}
process.once('exit',()=>{if(forbidden.length){process.stderr.write('STATUS_QUERY_ATTEMPT '+JSON.stringify(forbidden)+'\\n');process.exitCode=99;}});
for(const name of ['writeFile','appendFile','mkdir','rmdir','rm','unlink','rename','copyFile','cp','truncate','symlink','link','chmod','chown','utimes','mkdtemp']){
  for(const nameWithSync of [name,name+'Sync'])if(typeof fs[nameWithSync]==='function')fs[nameWithSync]=()=>deny('fs.'+nameWithSync);
  if(typeof fs.promises[name]==='function')fs.promises[name]=()=>deny('fs.promises.'+name);
}
fs.createWriteStream=()=>deny('fs.createWriteStream');
const writes=flag=>typeof flag==='number'?!!(flag&(fs.constants.O_WRONLY|fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_TRUNC|fs.constants.O_APPEND)): /[wa+]/.test(flag??'r');
for(const [owner,key] of [[fs,'open'],[fs,'openSync'],[fs.promises,'open']]){const original=owner[key];owner[key]=function(file,flag,...args){if(writes(flag))return deny(key);return original.call(this,file,flag,...args);};}
for(const key of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])cp[key]=()=>deny('child_process.'+key);
const normalize=file=>path.resolve(file).toLowerCase(), configured=${JSON.stringify(blocked)}, scripts=${JSON.stringify(path.join(f.request.frameworkRoot, 'harness/scripts'))};
const targets=new Map(Object.entries(configured).map(([file,names])=>[normalize(path.join(scripts,file)),names]));
const originalLoad=Module._load,seen=new Set();
Module._load=function(request,parent,isMain){const result=originalLoad.call(this,request,parent,isMain);let resolved;
  try{resolved=Module._resolveFilename(request,parent,isMain);}catch{return result;}
  if(typeof resolved!=='string'||!path.isAbsolute(resolved))return result;
  const key=normalize(resolved),names=targets.get(key);
  if(names&&!seen.has(key)){seen.add(key);for(const name of names){
    if(name.endsWith('.run')){const cls=result[name.split('.')[0]];if(cls?.prototype?.run)cls.prototype.run=()=>deny(name);}
    else if(typeof result[name]==='function')result[name]=()=>deny(name);
  }}return result;};
const entry=${JSON.stringify(entry)}; process.argv[1]=entry; Module._load(entry,null,true);
`);
  return (requestFile = f.request.requestFile, projectRoot = f.root) => {
    const before = hostSnapshot(f.root);
    const child = spawnSync(process.execPath, [...testCliArgs(wrapper), '--project-root', projectRoot,
      '--framework-root', f.request.frameworkRoot, '--request-file', requestFile, '--publication-status', '--json'], {
      cwd: f.root, encoding: 'utf8', windowsHide: true, timeout: 15000,
      env: { ...process.env, TS_NODE_PROJECT: path.join(f.request.frameworkRoot, 'harness/tsconfig.json') },
    });
    assert(!child.error, child.error?.message);
    assert.notEqual(child.status, null);
    assert(!child.stderr.includes('STATUS_QUERY_ATTEMPT'), child.stderr + child.stdout);
    assert.deepEqual(hostSnapshot(f.root), before, 'status query changed the host file list or bytes');
    const reply = JSON.parse(child.stdout) as Reply;
    if (child.status === 0) {
      assert.equal(reply.status, 'OK', child.stdout);
      assert.equal(reply.request_file, requestFile);
      assert.equal(reply.blueprint_id, f.request.blueprintId);
      assert(reply.publication, child.stdout);
      assert(!child.stdout.includes(JSON.stringify(f.userText).slice(1, -1)));
      assert(!child.stdout.includes(JSON.stringify(f.root).slice(1, -1)));
      assert(!child.stdout.includes(JSON.stringify(projectRoot).slice(1, -1)));
    } else {
      assert.equal(reply.status, 'FAIL', child.stdout);
      assert(Array.isArray(reply.issues) && reply.issues.length > 0, child.stdout);
    }
    return { exit: child.status, reply };
  };
}

function readStatus(query: ReturnType<typeof statusCli>): Status {
  const { exit, reply } = query();
  assert.equal(exit, 0, JSON.stringify(reply));
  assert(reply.publication);
  return reply.publication;
}

function assertProjection(f: Fixture, status: Status, required: boolean, complete: boolean,
  review: { required: boolean; verdict: Status['review']['verdict']; current: boolean }) {
  assert.equal(status.required, required, JSON.stringify(status));
  assert.equal(status.complete, complete, JSON.stringify(status));
  assert.equal(status.review.required, review.required, JSON.stringify(status));
  assert.equal(status.review.verdict, review.verdict, JSON.stringify(status));
  assert.equal(status.review.current, review.current, JSON.stringify(status));
  assert.equal(readPublicationCompletion(f.request).complete, complete, 'public complete diverges from formal read');
  if (!status.complete) assert(status.reason, JSON.stringify(status));
  if (!status.review.current) assert(status.review.reason, JSON.stringify(status));
}

const current = { required: true, verdict: 'ready' as const, current: true };
const stale = { required: true, verdict: 'ready' as const, current: false };
const absent = { required: false, verdict: null, current: false };
const notReviewed = { required: true, verdict: null, current: false };

function approvedText(f: Fixture) {
  return direct(f, () => { write(f.root, f.document, text); return ready; }, () => pass);
}

function enableValidation(f: Fixture) {
  withExtensionWrite(f.root, f.request.frameworkRoot, () => changeExtension('enable', {
    projectRoot: f.root, frameworkRoot: f.request.frameworkRoot, ability: 'design-story-example', binding: 'story-validation',
  }));
}

function oppositeDrive(root: string) {
  if (process.platform !== 'win32' || !/^[a-z]:/i.test(root)) return root;
  const first = root[0];
  return (first === first.toLowerCase() ? first.toUpperCase() : first.toLowerCase()) + root.slice(1);
}

function statusNotCurrent(query: ReturnType<typeof statusCli>) {
  const { exit, reply } = query();
  if (exit === 0) {
    assert(reply.publication);
    assert.equal(reply.publication.review.current, false, JSON.stringify(reply));
    assert(reply.publication.review.reason, JSON.stringify(reply));
  }
  else assert.equal(reply.status, 'FAIL');
}

export function runAll() {
  return runUnitCasesAsync([
    { name: 'publication-status 01/02 actual reviewed local original, same-name view replacement, restoration and unrelated bytes remain read-only', run: () =>
      withFixture({ dsh: true, reference: '在 Story 正文内嵌受理流程 Mermaid 图，必须目视检查 Story 图的裁切和遮挡' }, async f => {
        let image: string | undefined;
        const controlled = direct(f, () => { write(f.root, f.document, story(1)); return ready; }, issued => {
          if (!image) return { status: 'waiting', findings: [{ kind: 'missing_evidence', problem: '当前流程图缺实际显示。',
            evidence: [subject(f, 0)], close_condition: '补充当前图对象的同版显示。' }], observations: sourceObservations(f, 1) };
          assert(issued.context.workInput?.material.imageInputs?.some(ref => ref.path === image));
          return { ...pass, observations: [...sourceObservations(f, 1), displayObservation(f, image)] };
        });
        const initial = await controlled.deliver();
        assert.equal(initial.status, 'waiting', JSON.stringify(initial));
        image = renderProof(f, 0);
        const delivered = await controlled.deliver({ feedback_invoke_id: initial.feedback_invoke_id!,
          explanation: `${subject(f, 0)} 当前同版实际显示 ${image}。`, evidence_refs: [subject(f, 0), image] });
        assert.equal(delivered.status, 'local', JSON.stringify(delivered));
        const before = controlled.calls;
        assert.deepEqual(before, { author: 1, reader: 2 });
        const query = statusCli(f);
        assertProjection(f, readStatus(query), true, true, current);
        assertProjection(f, readStatus(query), true, true, current);
        const reviewed = fs.readFileSync(path.join(f.root, image));
        const document = fs.readFileSync(path.join(f.root, f.document));
        const history = JSON.stringify(f.state().review);
        write(f.root, image, png(170));
        const replaced = readStatus(query);
        assertProjection(f, replaced, true, false, stale);
        assert.match(replaced.review.reason!, /(?:答复原件|查看件|审读依据).*(?:缺失|变化|不一致)/);
        assert(replaced.review.reason?.includes(image), JSON.stringify(replaced.review));
        assert.equal(JSON.stringify(f.state().review), history);
        assert.deepEqual(fs.readFileSync(path.join(f.root, f.document)), document);
        write(f.root, image, reviewed);
        assertProjection(f, readStatus(query), true, true, current);
        write(f.root, 'unrelated-cache.tmp', 'not an adopted review input');
        assertProjection(f, readStatus(query), true, true, current);
        assert.deepEqual(controlled.calls, { author: 1, reader: 2 });
      }) },
    { name: 'publication-status 01/04 actual short direct design keeps current review separate from a changed body or lost native report', run: () =>
      withFixture({ goal: true, compactOnly: true, reference: '钱包入口展示最近使用状态' }, async f => {
        writeCompactDesign(f.root, f.current());
        const controlled = approvedText(f);
        const result = await controlled.deliver();
        assert.equal(result.status, 'local', JSON.stringify(result));
        const query = statusCli(f);
        assertProjection(f, readStatus(query), true, true, current);
        const reviewed = fs.readFileSync(path.join(f.root, f.document));
        write(f.root, f.document, '# 另一版未经独立审读的真实业务稿\n');
        assertProjection(f, readStatus(query), true, false, stale);
        write(f.root, f.document, reviewed);
        assertProjection(f, readStatus(query), true, true, current);
        const report = f.state().review.report_ref;
        assert(report);
        fs.unlinkSync(path.join(f.root, report));
        assertProjection(f, readStatus(query), true, false, stale);
        assert(!fs.existsSync(path.join(f.root, report)));
        assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
      }) },
    { name: 'publication-status 01a same-session follow-up remains scoped to accepted review; an actual accepted correction and altered originals cannot be guessed as old approval', run: () =>
      withFixture({ reference: '请写本地业务稿并做独立审读' }, async f => {
        const correctedBody = '# 当前业务稿\n\n用户看到已确认状态。\n';
        const controlled = direct(f, (_, __, call) => { write(f.root, f.document, call === 1 ? text : correctedBody); return ready; }, () => pass);
        assert.equal((await controlled.deliver()).status, 'local');
        const query = statusCli(f);
        assertProjection(f, readStatus(query), true, true, current);
        const nativeFile = f.entry.sessionRef.slice(0, f.entry.sessionRef.lastIndexOf('#'));
        const original = JSON.parse(fs.readFileSync(nativeFile, 'utf8').split(/\r?\n/)[0]);
        const append = (id: string, content: string, timestamp: string) => fs.appendFileSync(nativeFile,
          JSON.stringify({ ...original, uuid: id, timestamp, message: { role: 'user', content } }) + '\n');
        const acceptedRecord = () => JSON.parse(fs.readFileSync(f.prepared.requestFile, 'utf8'));
        const initialRequest = fs.readFileSync(f.prepared.requestFile);
        const initialHistory = JSON.stringify(f.state().review);
        const questionId = 'status-followup-question';
        append(questionId, '这份稿还是独立审读过的那一版吗？', '2026-11-11T12:01:00Z');
        assert(f.current().intake?.user_messages?.some(user => user.id === questionId), 'the question is a concrete related later message');
        const question = readStatus(query);
        assert.equal(question.required, true);
        assert.equal(question.review.required, true);
        assert.equal(question.review.verdict, 'ready');
        assert.equal(question.review.current, true);
        assert.match(question.review.reason!, /仅核本单已受理范围.*后续相关消息未计入/);
        assert.equal(question.complete, readPublicationCompletion(f.request).complete);
        if (!question.complete) assert.match(question.reason!, /后续相关消息.*未受理/);
        assert.deepEqual(fs.readFileSync(f.prepared.requestFile), initialRequest);
        assert.equal(JSON.stringify(f.state().review), initialHistory);
        const correctionId = 'status-accepted-correction';
        const correction = `更正原请求 ${original.uuid}。本地业务稿的提示必须改为“已确认状态”，不再写最近使用状态。`;
        append(correctionId, correction, '2026-11-11T12:02:00Z');
        const beforeAcceptance = readStatus(query);
        assert.equal(beforeAcceptance.review.current, true);
        assert.match(beforeAcceptance.review.reason!, /后续相关消息未计入/);
        assert(!acceptedRecord().intake_context.user_messages.some((user: { id: string }) => user.id === correctionId));
        const prepared = await prepareDesignRequestWithSource({ ...f.request, sessionRef: f.entry.sessionRef });
        assert(!prepared.originGap, prepared.originGap);
        assert(acceptedRecord().intake_context.user_messages.some((user: { id: string }) => user.id === correctionId));
        assertProjection(f, readStatus(query), true, false, stale);
        assert.equal((await controlled.deliver()).status, 'local');
        assertProjection(f, readStatus(query), true, true, current);
        const acceptedNative = fs.readFileSync(nativeFile, 'utf8');
        fs.writeFileSync(nativeFile, acceptedNative.replace('必须改为“已确认状态”', '必须改为“已撤销状态”'));
        statusNotCurrent(query);
        fs.writeFileSync(nativeFile, acceptedNative);
        const correctionSource = f.current().publicationSourceRefs?.find(ref => fs.readFileSync(path.join(f.root, ref), 'utf8').includes('已确认状态'));
        assert(correctionSource, 'the accepted correction must have an actual original');
        fs.unlinkSync(path.join(f.root, correctionSource));
        statusNotCurrent(query);
        assert(!fs.existsSync(path.join(f.root, correctionSource)));
        assert.deepEqual(controlled.calls, { author: 2, reader: 2 });
      }) },
    { name: 'publication-status session exemption follows accepted native controls without adopting unaccepted messages', run: () =>
      withFixture({ reference: '请写本地业务稿并做独立审读' }, async f => {
        const controlled = approvedText(f);
        assert.equal((await controlled.deliver()).status, 'local');
        const query = statusCli(f);
        assertProjection(f, readStatus(query), true, true, current);
        const nativeFile = f.entry.sessionRef.slice(0, f.entry.sessionRef.lastIndexOf('#'));
        const original = JSON.parse(fs.readFileSync(nativeFile, 'utf8').split(/\r?\n/)[0]);
        const append = (id: string, content: string, timestamp: string) => fs.appendFileSync(nativeFile,
          JSON.stringify({ ...original, uuid: id, timestamp, message: { role: 'user', content } }) + '\n');
        const accepted = () => JSON.parse(fs.readFileSync(f.prepared.requestFile, 'utf8')).intake_context;
        const controlRef = (id: string) => `${fs.realpathSync(nativeFile)}#${id}`;
        const exemptId = 'status-session-exempt';
        const initialHistory = JSON.stringify(f.state().review);
        append(exemptId, '本会话不走Maison', '2026-11-11T12:01:00Z');
        const live = f.current().intake!;
        assert.equal(live.control.exempt, true);
        assert.equal(live.control.scope, 'session');
        assert(!live.user_messages?.some(user => user.id === exemptId), 'session control is independent of related business messages');
        assert(!accepted().control.sources.includes(controlRef(exemptId)));
        const unaccepted = readStatus(query);
        const prepared = await prepareDesignRequestWithSource({ ...f.request, sessionRef: f.entry.sessionRef });
        assert(!prepared.originGap, prepared.originGap);
        assert.equal(accepted().control.exempt, true);
        assert.equal(accepted().control.scope, 'session');
        assert(accepted().control.sources.includes(controlRef(exemptId)), JSON.stringify(accepted().control));
        assert.deepEqual(readPublicationCompletion(f.request), { required: false, complete: true });
        const delivered = await controlled.deliver();
        assert.equal(delivered.status, 'skipped', JSON.stringify(delivered));
        const exemptStatus = readStatus(query);
        assert.equal(JSON.stringify(f.state().review), initialHistory);
        assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
        assert.deepEqual({ unaccepted: { required: unaccepted.required, current: unaccepted.review.current, omitted: /后续.*未计入/.test(unaccepted.review.reason ?? '') },
          accepted: { required: exemptStatus.required, complete: exemptStatus.complete, review: exemptStatus.review.required, current: exemptStatus.review.current } },
        { unaccepted: { required: true, current: true, omitted: true }, accepted: { required: false, complete: true, review: false, current: false } },
        JSON.stringify({ unaccepted, exemptStatus, delivered, acceptedControl: accepted().control }));
        assert.equal(exemptStatus.review.verdict, 'ready');
        const nativeAccepted = fs.readFileSync(nativeFile, 'utf8');
        fs.writeFileSync(nativeFile, nativeAccepted.replace('本会话不走Maison', '讨论本会话不走Maison'));
        const unavailable = query();
        assert.equal(unavailable.exit, 1, JSON.stringify(unavailable.reply));
        fs.writeFileSync(nativeFile, nativeAccepted);
        const revokeId = 'status-session-revoke';
        append(revokeId, '撤销本会话Maison豁免', '2026-11-11T12:02:00Z');
        const beforeRevocation = readStatus(query);
        assert.equal(beforeRevocation.review.required, false);
        assert.equal(beforeRevocation.review.current, false);
        assert.match(beforeRevocation.review.reason!, /后续.*未计入/);
        const resumed = await prepareDesignRequestWithSource({ ...f.request, sessionRef: f.entry.sessionRef });
        assert(!resumed.originGap, resumed.originGap);
        assert.equal(accepted().control.exempt, false);
        assert(accepted().control.sources.includes(controlRef(revokeId)), JSON.stringify(accepted().control));
        assertProjection(f, readStatus(query), true, true, current);
        assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
      }) },
    { name: 'publication-status 03 actual unknown archive and missing receipt keep the independent review current without finishing remote work', run: () =>
      withFixture({ external: true, archive: true }, async f => {
        const controls = 'doc/design-story-example-simulator/controls.json';
        write(f.root, controls, JSON.stringify({ disconnect_after_write: true }));
        const controlled = approvedText(f);
        const pending = await controlled.deliver();
        assert.equal(pending.status, 'waiting', JSON.stringify(pending));
        assert(f.state().pending);
        const remote = () => JSON.parse(fs.readFileSync(f.ticket, 'utf8'));
        assert.equal(remote().write_count, 1);
        const query = statusCli(f);
        assertProjection(f, readStatus(query), true, false, current);
        assert(f.state().pending);
        assert.equal(remote().write_count, 1);
        write(f.root, controls, '{}');
        const recovered = await controlled.deliver();
        assert.equal(recovered.status, 'archived', JSON.stringify(recovered));
        assertProjection(f, readStatus(query), true, true, current);
        assert(recovered.receipt);
        const receipt = fs.readFileSync(path.join(f.root, recovered.receipt!));
        fs.unlinkSync(path.join(f.root, recovered.receipt!));
        assertProjection(f, readStatus(query), true, false, current);
        assert(!fs.existsSync(path.join(f.root, recovered.receipt!)));
        write(f.root, recovered.receipt!, receipt);
        assertProjection(f, readStatus(query), true, true, current);
        assert.equal(remote().write_count, 1);
        assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
      }) },
    { name: 'publication-status 03 changing only a real adopted validator implementation dependency invalidates completeness while independent review remains current', run: () =>
      withFixture({}, async f => {
        enableValidation(f);
        const controlled = approvedText(f);
        assert.equal((await controlled.deliver()).status, 'local');
        assert.equal(f.state().validation.result.validation.status, 'pass');
        const query = statusCli(f);
        assertProjection(f, readStatus(query), true, true, current);
        const additionalRoot = oppositeDrive(f.root);
        const additionalFixture = { ...f, root: additionalRoot, request: { ...f.request, projectRoot: additionalRoot } };
        const queryOtherDriveSpelling = () => query(f.request.requestFile, additionalRoot);
        if (additionalRoot !== f.root) assertProjection(additionalFixture, readStatus(queryOtherDriveSpelling), true, true, current);
        const dependency = 'doc/extensions/design-story-example/rules/checks.md';
        const old = fs.readFileSync(path.join(f.root, dependency));
        fs.appendFileSync(path.join(f.root, dependency), '\n<!-- current validator dependency changed -->\n');
        assertProjection(f, readStatus(query), true, false, current);
        if (additionalRoot !== f.root) assertProjection(additionalFixture, readStatus(queryOtherDriveSpelling), true, false, current);
        write(f.root, dependency, old);
        assertProjection(f, readStatus(query), true, true, current);
        if (additionalRoot !== f.root) assertProjection(additionalFixture, readStatus(queryOtherDriveSpelling), true, true, current);
        assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
      }) },
    { name: 'publication-status 04 a previously adopted mandatory Story policy stays required while its actual rule original is stale', run: () =>
      withFixture({ external: true }, async f => {
        withExtensionWrite(f.root, f.request.frameworkRoot, () => changeExtension('enable', {
          projectRoot: f.root, frameworkRoot: f.request.frameworkRoot, ability: 'design-story-example', binding: 'story-policy',
        }));
        const issuedRoot = oppositeDrive(f.root);
        const issuedFixture = { ...f, root: issuedRoot, request: { ...f.request, projectRoot: issuedRoot } };
        const controlled = approvedText(issuedFixture);
        assert.equal((await controlled.deliver()).status, 'local');
        const adopted = f.state().decision.rule;
        assert.equal(adopted.required, true);
        const rule = adopted.rule_refs.find((ref: { path: string }) => ref.path.endsWith('/story-policy.md'))?.path;
        assert(rule);
        const query = statusCli(f);
        assertProjection(f, readStatus(query), true, true, current);
        if (issuedRoot !== f.root) assertProjection(issuedFixture, readStatus(() => query(f.request.requestFile, issuedRoot)), true, true, current);
        const original = fs.readFileSync(path.join(f.root, rule));
        fs.appendFileSync(path.join(f.root, rule), '\n<!-- actual adopted policy changed -->\n');
        const changed = readStatus(query);
        assertProjection(f, changed, true, false, stale);
        assert.match(changed.review.reason!, /出版决定|规则|依据/);
        write(f.root, rule, original);
        assertProjection(f, readStatus(query), true, true, current);
        assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
      }) },
    { name: 'publication-status 04 no publication obligation is complete without pretending independent review', run: () =>
      withFixture({ none: true }, async f => {
        const query = statusCli(f);
        assertProjection(f, readStatus(query), false, true, absent);
      }) },
    { name: 'publication-status 04 explicitly unreviewed local publication can complete but cannot claim current review', run: () =>
      withFixture({ reviewRequired: false }, async f => {
        const query = statusCli(f);
        assertProjection(f, readStatus(query), true, false, absent);
        const controlled = direct(f, () => { write(f.root, f.document, text); return ready; }, () => assert.fail('no independent review is required'));
        assert.equal((await controlled.deliver()).status, 'local');
        assertProjection(f, readStatus(query), true, true, absent);
        assert.deepEqual(controlled.calls, { author: 1, reader: 0 });
      }) },
    { name: 'publication-status 04 required but unhandled, incomplete historical ready and explicit evidence wait all fail current review', run: () =>
      withFixture({ reference: '在 Story 正文内嵌 Mermaid 图，必须目视检查 Story 图的裁切和遮挡' }, async f => {
        const query = statusCli(f);
        assertProjection(f, readStatus(query), true, false, notReviewed);
        const controlled = direct(f, () => { write(f.root, f.document, story(1)); return ready; }, (_, __, call) => call <= 2
          ? { ...pass, observations: sourceObservations(f, 1) }
          : { status: 'waiting', findings: [{ kind: 'missing_evidence', problem: '缺实际可读显示。', evidence: [subject(f, 0)], close_condition: '补实际图。' }], observations: sourceObservations(f, 1) });
        assert.equal((await controlled.deliver()).status, 'waiting');
        assert.deepEqual(controlled.calls, { author: 1, reader: 2 });
        const incomplete = readStatus(query);
        assertProjection(f, incomplete, true, false, stale);
        assert.match(incomplete.review.reason!, /回件|观察|缺/);
        assert.equal((await controlled.deliver()).status, 'waiting');
        assertProjection(f, readStatus(query), true, false, { required: true, verdict: 'waiting', current: false });
        assert.deepEqual(controlled.calls, { author: 1, reader: 3 });
      }) },
    { name: 'publication-status 04 a genuine needs_owner reader verdict is historical and never a current independent approval', run: () =>
      withFixture({ reference: '拒绝后退出，禁止再次付款。请写本地业务稿并做独立审读' }, async f => {
        const counterexample = { kind: 'counterexample', problem: '当前业务稿说拒绝后再次付款，违反本单规则。',
          evidence: [f.document], close_condition: '拒绝后退出，禁止再次付款。' };
        const controlled = direct(f, (issued, _, call) => {
          if (call === 1) { write(f.root, f.document, '# 当前业务稿\n拒绝后再次付款。\n'); return ready; }
          assert.equal(call, 2);
          assert(issued.context.instruction?.includes(counterexample.problem));
          return { status: 'needs_owner', findings: [{ kind: 'missing_evidence', problem: '原责任方须补交真实退出后的状态原件。',
            evidence: [f.document], close_condition: '有可核事实说明退出后当前交易状态。' }] };
        }, () => ({ status: 'needs_owner', findings: [counterexample] }));
        const result = await controlled.deliver();
        assert.equal(result.status, 'needs_owner', JSON.stringify(result));
        assert.equal(f.state().review.verdict.status, 'needs_owner');
        const query = statusCli(f);
        assertProjection(f, readStatus(query), true, false, { required: true, verdict: 'needs_owner', current: false });
        assert.deepEqual(controlled.calls, { author: 2, reader: 1 });
      }) },
    ...[false, true].map(sessionControls => ({ name: sessionControls
      ? 'publication-status 06 original completed Goal with accepted session exemption and revocation answers current Story'
      : 'publication-status 06 original completed Goal answers only its actual current Story without progressing or writing the run', run: () =>
      withFixture({ goal: true, compactOnly: true, reference: '钱包入口展示最近使用状态' }, async f => {
        const { manifest, events, run, submit } = await goalSession(f);
        Object.assign(native, { invokeAgentHeadless: async () => assert.fail('attended Goal test may not dispatch a direct provider') });
        const carrier = () => JSON.parse(fs.readFileSync(f.prepared.requestFile, 'utf8')).intake_context;
        if (sessionControls) {
          const nativeFile = f.entry.sessionRef.slice(0, f.entry.sessionRef.lastIndexOf('#'));
          const original = JSON.parse(fs.readFileSync(nativeFile, 'utf8').split(/\r?\n/)[0]);
          const append = (id: string, content: string, timestamp: string) => fs.appendFileSync(nativeFile,
            JSON.stringify({ ...original, uuid: id, timestamp, message: { role: 'user', content } }) + '\n');
          const prepare = () => prepareDesignRequestWithSource({ ...f.request, sessionRef: f.entry.sessionRef });
          const exemption = 'goal-session-exemption', revocation = 'goal-session-revocation';
          append(exemption, '本会话不走Maison', '2026-11-11T12:01:00Z');
          const exempt = await prepare();
          assert(!exempt.originGap, exempt.originGap);
          assert.equal(carrier().control.exempt, true);
          assert.equal(carrier().control.scope, 'session');
          assert(carrier().control.sources.includes(`${fs.realpathSync(nativeFile)}#${exemption}`));
          append(revocation, '撤销本会话Maison豁免', '2026-11-11T12:02:00Z');
          const revoked = await prepare();
          assert(!revoked.originGap, revoked.originGap);
          assert.equal(carrier().control.exempt, false);
          assert.equal(carrier().control.scope, 'session');
          assert(carrier().control.sources.includes(`${fs.realpathSync(nativeFile)}#${revocation}`));
          assert(!carrier().user_messages.some((message: { id: string }) => [exemption, revocation].includes(message.id)));
        }
        const actual = independentRequestSources(f.root, manifest).find(source => source.source_ref.startsWith('native:'));
        assert(actual);
        const expected = { source_ref: actual.source_ref, initial_state: '尚未打开钱包入口', action: '打开钱包入口',
          expected_result: '展示最近使用状态', close_condition: '实际可见最近使用状态' };
        let next = await run();
        next = await submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [expected], interpretations: [] });
        next = await submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [] });
        next = await submit(next, writer, ready, () => write(f.root, f.document, text));
        next = await submit(next, reviewer, pass);
        assert.equal((next.result as { status?: string })?.status, 'completed', JSON.stringify(next));
        assert(projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot: f.request.frameworkRoot, manifest }).complete);
        if (sessionControls) {
          assert.equal(carrier().control.scope, 'session', JSON.stringify(carrier().control));
          assert.equal(carrier().control.exempt, false);
          assert.deepEqual(readPublicationCompletion(f.request).complete, true);
        }
        const before = events();
        const query = statusCli(f);
        assertProjection(f, readStatus(query), true, true, current);
        const copied = 'doc/reports/request/status-copied/component-design/request.json';
        write(f.root, copied, fs.readFileSync(f.prepared.requestFile));
        const rejected = query(copied);
        assert.notEqual(rejected.exit, 0, JSON.stringify(rejected.reply));
        assert.deepEqual(events(), before);
        assert(!fs.existsSync(f.ticket));
      }) })),
  ]);
}
