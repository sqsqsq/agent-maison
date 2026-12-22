import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseAdapterModelBinding } from '../../scripts/utils/adapter-model';
import type { AgentInvokeOptions, HeadlessInvokePlan } from '../../scripts/utils/agent-invoke';
import { readPublicationCompletion } from '../../scripts/utils/design-publication';
import { deliverDirectDesignPublication } from '../../scripts/utils/direct-design-publication';
import { DESIGN_COMPARISON_PHASE, REQUEST_EXPECTATIONS_PHASE, independentRequestSources } from '../../scripts/utils/independent-request-observations';
import { projectInitialDesignDelivery } from '../../scripts/utils/initial-design-delivery';
import type { SessionExecutionRequest } from '../../scripts/utils/session-execution-handoff';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { withFixture, write, nativeResult, goalSession, type Fixture } from './story-publication-originals.unit.test';

const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
const authorSid = 'figure-review-author';
const readerSid = 'figure-review-independent';
const writer = 'design-publication-author';
const verifier = 'design-publication-verifier';
const ready = { status: 'ready' };
const bare = { status: 'ready', findings: [] };
const request = '在 Story 正文内嵌 Mermaid，核受理后待确认、确认后完成、拒绝后退出';
const displayRequest = request + '，Story 中的图必须目视检查裁切和遮挡';

const flows = [
  { from: 'ACCEPTED', to: 'PENDING', meaning: '受理后进入待确认' },
  { from: 'CONFIRM', to: 'DONE', meaning: '确认后完成' },
  { from: 'REJECT', to: 'EXIT', meaning: '拒绝后退出' },
];
const arrow = (index: number, wrong = false) => `${flows[index].from} --> ${wrong && index === 2 ? 'DONE' : flows[index].to}`;
export const story = (count = flows.length, wrong = false) => '# 交易状态\n\n' + flows.slice(0, count).map((flow, index) =>
  `## ${flow.meaning}\n\n\`\`\`mermaid\nflowchart TD\n${arrow(index, wrong)}\n\`\`\`\n`).join('\n')
  + '\n```ts\nconst example = "flowchart TD; X --> Y";\n```\n';
export const subject = (f: Fixture, index: number) => `${f.document}#mermaid-${index + 1}`;
const body = (f: Fixture) => fs.readFileSync(path.join(f.root, f.document), 'utf8');
const digest = (f: Fixture, file: string) => createHash('sha256').update(fs.readFileSync(path.join(f.root, file))).digest('hex');

interface Observation {
  subject: string;
  basis: 'source' | 'display';
  evidence: string[];
  finding: string;
}

export function sourceObservations(f: Fixture, count = flows.length): Observation[] {
  return flows.slice(0, count).map((flow, index) => {
    assert(body(f).includes(arrow(index)), `the independent source reader cannot confirm ${flow.meaning}`);
    return { subject: subject(f, index), basis: 'source', evidence: [subject(f, index)],
      finding: `读取当前实际 Mermaid 围栏：${arrow(index)}，${flow.meaning}。图示关系与正文一致。未观察画面，当前给出源语义判断。` };
  });
}

interface SignedSubject {
  subject: string;
  kind: string;
  object: { path: string; sha256: string };
  sourceEvidence: string[];
  displayEvidence: Array<{ path: string; sha256: string }>;
  displayRequired: boolean;
  requirements: string[];
}

function assertSubjects(f: Fixture, issued: SessionExecutionRequest, count = flows.length, displayRequired = false) {
  assert.equal(issued.context.phase, verifier);
  assert(issued.write_boundary?.immutableInputPaths?.includes(f.document));
  assert.equal(issued.pre_snapshot?.entries.find(entry => entry.path === f.document)?.sha256, digest(f, f.document));
  const signed = issued.context.workInput?.material.segments[1] as { story_review?: { projection?: { subjects: SignedSubject[] } } } | undefined;
  const subjects = signed?.story_review?.projection?.subjects;
  assert(subjects, JSON.stringify(issued.context.workInput?.material));
  assert.deepEqual(subjects.map(row => row.subject), flows.slice(0, count).map((_, index) => subject(f, index)));
  for (const row of subjects) {
    assert.equal(row.kind, 'mermaid');
    assert.deepEqual(row.object, { path: f.document, sha256: digest(f, f.document) });
    assert(row.sourceEvidence.includes(row.subject));
    assert.equal(row.displayRequired, displayRequired, JSON.stringify(row));
    if (displayRequired) assert(row.requirements.some(rule => /目视.*裁切.*遮挡/.test(rule)), JSON.stringify(row));
    else assert.deepEqual(row.requirements, []);
  }
  return subjects;
}

function setReaderInput(f: Fixture, input: Array<'text' | 'image'>) {
  assert.equal(f.pin.adapter, 'deepseek-harness');
  const settings = f.pin.config_source;
  const configuration = JSON.parse(fs.readFileSync(settings, 'utf8'));
  const route = configuration[0].config.providers[f.pin.provider];
  const model = route.models.find((item: { id: string }) => item.id === 'reader-fixture-model');
  assert(model);
  model.input = input;
  fs.writeFileSync(settings, JSON.stringify(configuration));
}

type Role = (issued: SessionExecutionRequest, options: AgentInvokeOptions, call: number) => object;

export function direct(f: Fixture, author: Role, reader: Role) {
  const calls = { author: 0, reader: 0 };
  Object.assign(native, { invokeAgentHeadless: async (plan: HeadlessInvokePlan, cwd: string, options: AgentInvokeOptions) => {
    assert.equal(cwd, f.root);
    const ref = JSON.parse(options.extraEnv?.MAISON_MANAGED_WRITE_REQUEST ?? '{}');
    const issued = JSON.parse(fs.readFileSync(ref.path, 'utf8')) as SessionExecutionRequest;
    assert.equal(issued.context.feature, f.request.blueprintId);
    options.beforeSpawn?.();
    if (options.executionRole === 'verifier') {
      assert.equal(issued.context.phase, verifier);
      assert.equal(issued.write_boundary?.executionRole, 'verifier');
      assert.deepEqual(issued.write_boundary?.domains, []);
      assert.equal(options.readonlyInvocation, true);
      assert.notEqual(options.providerSessionId, authorSid);
      if (calls.reader) assert.equal(options.providerSessionId, readerSid);
      const pin = parseAdapterModelBinding(f.pin.adapter, plan.modelBinding);
      assert.equal(pin?.value, 'reader-fixture-model');
      if (f.pin.adapter === 'deepseek-harness') assert(pin?.route_identity, 'the reader route must be frozen independently');
      return nativeResult(plan, options, readerSid, reader(issued, options, ++calls.reader));
    }
    assert.equal(issued.context.phase, writer);
    assert.equal(issued.write_boundary?.executionRole, 'author');
    if (calls.author) assert.equal(options.providerSessionId, authorSid);
    assert.equal(parseAdapterModelBinding(f.pin.adapter, plan.modelBinding)?.value, 'writer-fixture-model');
    return nativeResult(plan, options, authorSid, author(issued, options, ++calls.author));
  } });
  const deliver = (response?: { feedback_invoke_id: string; explanation: string; evidence_refs: string[] }) =>
    deliverDirectDesignPublication({ ...f.request, ...(response ? { publicationResponse: response } : {}) }, f.argv);
  return { deliver, calls };
}

export function renderProof(f: Fixture, index: number) {
  assert(body(f).includes(arrow(index)), 'proof must be based on the current actual Markdown relation');
  const dir = 'doc/figure-review-proof';
  const input = `${dir}/mermaid-${index + 1}.json`;
  const output = `${dir}/mermaid-${index + 1}.png`;
  write(f.root, input, JSON.stringify({ steps: [flows[index].from, flows[index].to] }));
  const script = path.join(f.request.frameworkRoot, 'extensions/design-story-example/scripts/render-story.mjs');
  const result = spawnSync(process.execPath, [script, '--input', input, '--output', output, '--output-root', dir], {
    cwd: f.root, encoding: 'utf8', windowsHide: true, timeout: 6000,
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(JSON.parse(result.stdout).status, 'success');
  const bytes = fs.readFileSync(path.join(f.root, output));
  assert(bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
  assert(bytes.readUInt32BE(16) > 1 && bytes.readUInt32BE(20) > 1);
  return output;
}

export function displayObservation(f: Fixture, image: string, index = 0): Observation {
  return { subject: subject(f, index), basis: 'display', evidence: [subject(f, index), image],
    finding: `独立读者具体报告：同版显示入口 ${image} 显示 ${flows[index].from} 在上方、${flows[index].to} 在下方，向下箭头指向第二节点，两标签完整可读，无裁切遮挡。` };
}

function missingDisplay(f: Fixture, index = 0) {
  return { kind: 'missing_evidence', problem: `缺 ${subject(f, index)} 的同版实际画面，无法核目视裁切和遮挡。`,
    evidence: [subject(f, index)], close_condition: `提交 ${subject(f, index)} 的当前同版可读显示。` };
}

function assertWaiting(f: Fixture) {
  assert(!readPublicationCompletion(f.request).complete);
  assert(!f.state().pending && !f.state().success);
  assert(!fs.existsSync(f.ticket));
}

export function runAll() {
  return runUnitCasesAsync([
    { name: 'issue5 text-only reader confirms all three true Mermaid relations from current source without claiming rendered display', run: () =>
      withFixture({ dsh: true, reference: request }, async f => {
        setReaderInput(f, ['text']);
        const controlled = direct(f, () => {
          write(f.root, f.document, story());
          return ready;
        }, issued => {
          assertSubjects(f, issued);
          assert.deepEqual(issued.context.workInput?.material.imageInputs ?? [], []);
          return { ...bare, observations: sourceObservations(f) };
        });
        const result = await controlled.deliver();
        assert.equal(result.status, 'local', JSON.stringify(result));
        assert(readPublicationCompletion(f.request).complete);
        assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
        assert.deepEqual(f.state().review.verdict.observations, sourceObservations(f));
        assert.equal(f.state().review.access.capability, 'text-only');
        assert.deepEqual(f.state().review.access.images, []);
        const snapshot = JSON.stringify(f.state().review);
        assert.equal((await controlled.deliver()).status, 'local');
        assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
        assert.equal(JSON.stringify(f.state().review), snapshot);
        assert(!fs.existsSync(f.ticket));
      }) },
    { name: 'issue5 a real incorrect rejection edge returns to the original author but fixes of source do not erase required independent visual evidence', run: () =>
      withFixture({ reference: displayRequest }, async f => {
        const controlled = direct(f, (issued, _, call) => {
          if (call === 1) write(f.root, f.document, story(3, true));
          else {
            assert.equal(call, 2);
            assert(body(f).includes(arrow(2, true)));
            assert(issued.context.instruction?.includes('第三图拒绝边实际连向完成'));
            assert(issued.context.instruction?.includes('REJECT 实际连向 EXIT'));
            assert(issued.context.instruction?.includes(missingDisplay(f, 2).problem));
            write(f.root, f.document, story());
          }
          return ready;
        }, (issued, _, call) => {
          assertSubjects(f, issued, 3, true);
          if (call === 1) {
            assert(body(f).includes(arrow(2, true)));
            return { status: 'needs_owner', findings: [
              { kind: 'counterexample', problem: '第三图拒绝边实际连向完成，违反拒绝后退出。', evidence: [subject(f, 2)], close_condition: '第三图的 REJECT 实际连向 EXIT。' },
              missingDisplay(f, 2),
            ], observations: sourceObservations(f, 2) };
          }
          assert.equal(call, 2);
          assert(body(f).includes(arrow(2)));
          assert(!body(f).includes(arrow(2, true)));
          assert(issued.context.instruction?.includes('拒绝'));
          return { status: 'waiting', findings: [0, 1, 2].map(index => missingDisplay(f, index)), observations: sourceObservations(f) };
        });
        const result = await controlled.deliver();
        assert.equal(result.status, 'waiting', JSON.stringify(result));
        assert.deepEqual(controlled.calls, { author: 2, reader: 2 });
        assertWaiting(f);
        assert.equal(body(f), story());
        const next = await controlled.deliver();
        assert.equal(next.status, 'waiting', JSON.stringify(next));
        assert.deepEqual(controlled.calls, { author: 2, reader: 2 });
      }) },
    ...[false, true].map(incomplete => ({ name: incomplete
      ? 'issue5 a second incomplete figure verdict waits; explicit original-request delivery allows one fresh reader continuation'
      : 'issue5 a bare ready for three Mermaid figures is automatically repaired once by the same independent reader', run: () =>
      withFixture({ reference: request }, async f => {
        const controlled = direct(f, () => {
          write(f.root, f.document, story());
          return ready;
        }, (issued, _, call) => {
          assertSubjects(f, issued);
          if (call === 1) return bare;
          assert(issued.context.instruction?.includes(subject(f, 2)));
          assert.match(issued.context.instruction ?? '', /补齐|补交|回件不全|缺项/);
          if (incomplete && call === 2) return { ...bare, observations: sourceObservations(f, 1) };
          return { ...bare, observations: sourceObservations(f) };
        });
        const first = await controlled.deliver();
        assert.deepEqual(controlled.calls, { author: 1, reader: 2 });
        if (incomplete) {
          assert.equal(first.status, 'waiting', JSON.stringify(first));
          assertWaiting(f);
          assert.equal((await controlled.deliver()).status, 'local');
          assert.deepEqual(controlled.calls, { author: 1, reader: 3 });
        } else assert.equal(first.status, 'local', JSON.stringify(first));
        assert(readPublicationCompletion(f.request).complete);
        assert.deepEqual(f.state().review.verdict.observations, sourceObservations(f));
        assert.equal(body(f), story());
      }) })),
    { name: 'issue5 explicit visual demand cannot archive after bare ready; unchanged pure missing evidence waits and real same-story display supplement permits one authorized archive', run: () =>
      withFixture({ dsh: true, external: true, archive: true, reference: '在 Story 正文内嵌受理流程 Mermaid 图，必须目视检查 Story 图的裁切和遮挡' }, async f => {
        let image: string | undefined;
        const controlled = direct(f, () => {
          write(f.root, f.document, story(1));
          return ready;
        }, (issued, _, call) => {
          const [figure] = assertSubjects(f, issued, 1, true);
          if (call === 1) return bare;
          if (!image) return { status: 'waiting', findings: [missingDisplay(f)], observations: sourceObservations(f, 1) };
          assert(issued.write_boundary?.immutableInputPaths?.includes(image));
          assert.equal(issued.pre_snapshot?.entries.find(entry => entry.path === image)?.sha256, digest(f, image));
          assert(issued.context.workInput?.material.imageInputs?.some(ref => ref.path === image && ref.sha256 === digest(f, image)));
          assert(figure.displayEvidence.some(ref => ref.path === image && ref.sha256 === digest(f, image!)));
          return { ...bare, observations: [...sourceObservations(f, 1), displayObservation(f, image)] };
        });
        const first = await controlled.deliver();
        assert.equal(first.status, 'waiting', JSON.stringify(first));
        assert.deepEqual(controlled.calls, { author: 1, reader: 2 });
        assertWaiting(f);
        const previousDraft = digest(f, f.document);
        const unchanged = await controlled.deliver();
        assert.equal(unchanged.status, 'waiting', JSON.stringify(unchanged));
        assertWaiting(f);
        assert.deepEqual(controlled.calls, { author: 1, reader: 2 });
        assert(unchanged.feedback_invoke_id);
        image = renderProof(f, 0);
        assert(!readPublicationCompletion(f.request).complete);
        const archived = await controlled.deliver({ feedback_invoke_id: unchanged.feedback_invoke_id!,
          explanation: `同版 ${subject(f, 0)} 的实际可读流程图显示补证，供本单独立读者目检 ${image}。`, evidence_refs: [subject(f, 0), image] });
        assert.equal(archived.status, 'archived', JSON.stringify(archived));
        assert.deepEqual(controlled.calls, { author: 1, reader: 3 });
        assert.equal(digest(f, f.document), previousDraft);
        assert(readPublicationCompletion(f.request).complete);
        const access = f.state().review.access;
        assert.equal(access.capability, 'image');
        assert(access.signedImages.some((ref: { path: string; sha256: string }) => ref.path === image && ref.sha256 === digest(f, image!)));
        assert(f.state().review.verdict.observations.some((row: Observation) => row.basis === 'display' && row.evidence.includes(image!)));
        const remote = () => JSON.parse(fs.readFileSync(f.ticket, 'utf8'));
        assert.equal(remote().write_count, 1);
        assert.equal((await controlled.deliver()).status, 'archived');
        assert.deepEqual(controlled.calls, { author: 1, reader: 3 });
        assert.equal(remote().write_count, 1);
      }) },
    ...[false, true].map(changed => ({
      name: `issue5 successive two-figure display supplements retain only current previous evidence ${changed ? 'changed' : 'stable'}`, run: () =>
        withFixture({ dsh: true, reference: displayRequest }, async f => {
          const images: string[] = [];
          const controlled = direct(f, () => {
            write(f.root, f.document, story(2));
            return ready;
          }, (issued, _, call) => {
            const figures = assertSubjects(f, issued, 2, true);
            const available = call === 1 ? [] : call === 2 ? [0] : changed && call === 3 ? [1] : [0, 1];
            for (let index = 0; index < 2; index++) {
              const image = images[index];
              if (!image) continue;
              const expected = available.includes(index);
              assert.equal(figures[index].displayEvidence.some(ref => ref.path === image && ref.sha256 === digest(f, image)), expected,
                `reader ${call}, figure ${index + 1} display scope`);
              assert.equal(issued.context.workInput?.material.imageInputs?.some(ref => ref.path === image && ref.sha256 === digest(f, image)), expected);
              assert.equal(issued.write_boundary?.immutableInputPaths?.includes(image), expected);
            }
            const observations = [...sourceObservations(f, 2), ...available.map(index => displayObservation(f, images[index], index))];
            const missing = [0, 1].filter(index => !available.includes(index));
            return missing.length ? { status: 'waiting', findings: missing.map(index => missingDisplay(f, index)), observations } : { ...bare, observations };
          });
          const first = await controlled.deliver();
          assert.equal(first.status, 'waiting', JSON.stringify(first));
          assertWaiting(f);
          const original = digest(f, f.document);
          const supplement = (feedback_invoke_id: string, index: number) => ({ feedback_invoke_id,
            explanation: `同版 ${subject(f, index)} 的实际显示补证 ${images[index]}。`, evidence_refs: [subject(f, index), images[index]] });
          images[0] = renderProof(f, 0);
          const second = await controlled.deliver(supplement(first.feedback_invoke_id!, 0));
          assert.equal(second.status, 'waiting', JSON.stringify(second));
          assertWaiting(f);
          assert.deepEqual(second.findings?.map(finding => finding.problem), [missingDisplay(f, 1).problem]);
          assert.deepEqual(controlled.calls, { author: 1, reader: 2 });
          const firstDigest = digest(f, images[0]);
          images[1] = renderProof(f, 1);
          if (changed) {
            fs.copyFileSync(path.join(f.root, images[1]), path.join(f.root, images[0]));
            assert.notEqual(digest(f, images[0]), firstDigest);
          }
          let latest = supplement(second.feedback_invoke_id!, 1);
          let result = await controlled.deliver(latest);
          if (changed) {
            assert.equal(result.status, 'waiting', JSON.stringify(result));
            assertWaiting(f);
            assert.deepEqual(result.findings?.map(finding => finding.problem), [missingDisplay(f, 0).problem]);
            images[0] = renderProof(f, 0);
            latest = supplement(result.feedback_invoke_id!, 0);
            result = await controlled.deliver(latest);
          }
          assert.equal(result.status, 'local', JSON.stringify(result));
          const finalCalls = { author: 1, reader: changed ? 4 : 3 };
          assert.deepEqual(controlled.calls, finalCalls);
          assert.equal(digest(f, f.document), original);
          assert(readPublicationCompletion(f.request).complete);
          assert.equal((await controlled.deliver(latest)).status, 'local');
          assert.deepEqual(controlled.calls, finalCalls, 'replaying the last incremental reply cannot redispatch or fail');
          fs.copyFileSync(path.join(f.root, images[1]), path.join(f.root, images[0]));
          assert(!readPublicationCompletion(f.request).complete, 'the previous display conclusion cannot cover changed image bytes');
        }),
    })),
    { name: 'issue5 a changed Mermaid draft between supplements cannot carry an earlier rendered view into the new reader scope', run: () =>
      withFixture({ dsh: true, reference: displayRequest }, async f => {
        const images: string[] = [];
        const original = story(2);
        const revised = original.replace('flowchart TD', 'flowchart LR');
        const controlled = direct(f, (_, __, call) => {
          if (call === 1) write(f.root, f.document, original);
          else assert.equal(body(f), revised, 'the author confirms the changed candidate rather than writing it again');
          return ready;
        }, (issued, _, call) => {
          const figures = assertSubjects(f, issued, 2, true);
          const available = call === 1 ? [] : call === 2 ? [0] : [1];
          for (let index = 0; index < images.length; index++) {
            const image = images[index];
            const expected = available.includes(index);
            assert.equal(figures[index].displayEvidence.some(ref => ref.path === image && ref.sha256 === digest(f, image)), expected,
              `reader ${call}, figure ${index + 1} current view`);
            assert.equal(issued.context.workInput?.material.imageInputs?.some(ref => ref.path === image), expected);
            assert.equal(issued.write_boundary?.immutableInputPaths?.includes(image), expected);
          }
          const observations = [...sourceObservations(f, 2), ...available.map(index => displayObservation(f, images[index], index))];
          return { status: 'waiting', findings: [0, 1].filter(index => !available.includes(index)).map(index => missingDisplay(f, index)), observations };
        });
        const first = await controlled.deliver();
        assert.equal(first.status, 'waiting', JSON.stringify(first));
        images[0] = renderProof(f, 0);
        const firstImageDigest = digest(f, images[0]);
        const supplement = (feedback_invoke_id: string, index: number) => ({ feedback_invoke_id,
          explanation: `当前 ${subject(f, index)} 的显示补证 ${images[index]}。`, evidence_refs: [subject(f, index), images[index]] });
        const second = await controlled.deliver(supplement(first.feedback_invoke_id!, 0));
        assert.equal(second.status, 'waiting', JSON.stringify(second));
        assert.deepEqual(second.findings?.map(finding => finding.problem), [missingDisplay(f, 1).problem]);
        write(f.root, f.document, revised);
        assert.notEqual(original, revised);
        assert.equal(digest(f, images[0]), firstImageDigest);
        images[1] = renderProof(f, 1);
        const result = await controlled.deliver(supplement(second.feedback_invoke_id!, 1));
        assert.equal(result.status, 'waiting', JSON.stringify(result));
        assertWaiting(f);
        assert.deepEqual(result.findings?.map(finding => finding.problem), [missingDisplay(f, 0).problem], JSON.stringify(result));
        assert.deepEqual(controlled.calls, { author: 2, reader: 3 });
        assert.equal(body(f), revised);
      }) },
    { name: 'issue5 a completed image-only supplement is not a current display after ordinary continuation on a changed Mermaid draft', run: () =>
      withFixture({ dsh: true, reference: displayRequest }, async f => {
        let image: string | undefined;
        let revisedScope: { view: boolean; input: boolean; readonly: boolean; source: boolean } | undefined;
        const original = story(1);
        const revised = original.replace('flowchart TD', 'flowchart LR');
        const controlled = direct(f, (_, __, call) => {
          if (call === 1) write(f.root, f.document, original);
          else assert.equal(body(f), revised);
          return ready;
        }, (issued, _, call) => {
          const [figure] = assertSubjects(f, issued, 1, true);
          const observations = sourceObservations(f, 1);
          if (!image) return { status: 'waiting', findings: [missingDisplay(f)], observations };
          const signed = issued.context.workInput?.material.segments[1] as { story_review: { sources: string[]; projection: { evidence: string[] } } };
          const scope = {
            view: figure.displayEvidence.some(ref => ref.path === image && ref.sha256 === digest(f, image!)),
            input: !!issued.context.workInput?.material.imageInputs?.some(ref => ref.path === image),
            readonly: !!issued.write_boundary?.immutableInputPaths?.includes(image),
            source: signed.story_review.sources.includes(image) || signed.story_review.projection.evidence.includes(image),
          };
          if (call === 2) assert.deepEqual(scope, { view: true, input: true, readonly: true, source: true });
          else revisedScope = scope;
          return scope.view && scope.input ? { ...bare, observations: [...observations, displayObservation(f, image)] }
            : { status: 'waiting', findings: [missingDisplay(f)], observations };
        });
        const first = await controlled.deliver();
        assert.equal(first.status, 'waiting', JSON.stringify(first));
        image = renderProof(f, 0);
        const originalImage = digest(f, image);
        const response = { feedback_invoke_id: first.feedback_invoke_id!,
          explanation: `当前图的实际显示补证 ${image}。`, evidence_refs: [image] };
        assert.equal((await controlled.deliver(response)).status, 'local');
        assert(readPublicationCompletion(f.request).complete);
        assert.equal((await controlled.deliver()).status, 'local');
        assert.equal((await controlled.deliver(response)).status, 'local');
        assert.deepEqual(controlled.calls, { author: 1, reader: 2 });
        write(f.root, f.document, revised);
        assert.notEqual(original, revised);
        assert.equal(digest(f, image), originalImage);
        assert(!readPublicationCompletion(f.request).complete);
        const result = await controlled.deliver();
        assert.deepEqual({ status: result.status, scope: revisedScope }, { status: 'waiting', scope: { view: false, input: false, readonly: false, source: false } }, JSON.stringify(result));
        assertWaiting(f);
        assert.deepEqual(result.findings?.map(finding => finding.problem), [missingDisplay(f).problem]);
        assert.deepEqual(controlled.calls, { author: 2, reader: 3 });
        assert.equal((await controlled.deliver()).status, 'waiting');
        assert.deepEqual(controlled.calls, { author: 2, reader: 3 });
      }) },
    { name: 'issue5 a text-only independent reader may receive a valid display path but cannot sign necessary visual observation', run: () =>
      withFixture({ dsh: true, reference: '在 Story 正文内嵌受理流程 Mermaid 图，必须目视检查 Story 图的裁切和遮挡' }, async f => {
        setReaderInput(f, ['text']);
        let image: string | undefined;
        const controlled = direct(f, () => {
          write(f.root, f.document, story(1));
          return ready;
        }, (issued, _, call) => {
          const [figure] = assertSubjects(f, issued, 1, true);
          if (!image || call > 2) return { status: 'waiting', findings: [missingDisplay(f)], observations: sourceObservations(f, 1) };
          assert(issued.write_boundary?.immutableInputPaths?.includes(image));
          assert.equal(issued.pre_snapshot?.entries.find(entry => entry.path === image)?.sha256, digest(f, image));
          assert(figure.displayEvidence.some(ref => ref.path === image && ref.sha256 === digest(f, image!)));
          // An expressly text-only pin cannot turn a syntactically plausible
          // report into actual visual evidence, even with the current bytes.
          return { ...bare, observations: [...sourceObservations(f, 1), displayObservation(f, image)] };
        });
        const first = await controlled.deliver();
        assert.equal(first.status, 'waiting', JSON.stringify(first));
        assert(first.feedback_invoke_id);
        image = renderProof(f, 0);
        const second = await controlled.deliver({ feedback_invoke_id: first.feedback_invoke_id!,
          explanation: `同版 ${subject(f, 0)} 的实际可读显示原件 ${image}。`, evidence_refs: [subject(f, 0), image] });
        assert.equal(second.status, 'waiting', JSON.stringify(second));
        assertWaiting(f);
        assert.equal(controlled.calls.author, 1);
        assert(controlled.calls.reader >= 2 && controlled.calls.reader <= 3, JSON.stringify(controlled.calls));
        assert.equal(f.state().review.access.capability, 'text-only');
      }) },
    { name: 'issue5 two source-only ready verdicts allow a real current display response to the returned incomplete feedback ID', run: () =>
      withFixture({ dsh: true, reference: '在 Story 正文内嵌受理流程 Mermaid 图，必须目视检查 Story 图的裁切和遮挡' }, async f => {
        let image: string | undefined;
        let feedbackId: string | undefined;
        const controlled = direct(f, () => {
          write(f.root, f.document, story(1));
          return ready;
        }, (issued, _, call) => {
          const [figure] = assertSubjects(f, issued, 1, true);
          if (!image) return { ...bare, observations: sourceObservations(f, 1) };
          assert.equal(call, 3);
          assert.equal(f.state().feedback.feedback_invoke_id, feedbackId);
          assert.equal(f.state().feedback.response.feedback_invoke_id, feedbackId);
          assert(issued.write_boundary?.immutableInputPaths?.includes(image));
          assert.equal(issued.pre_snapshot?.entries.find(entry => entry.path === image)?.sha256, digest(f, image));
          assert(figure.displayEvidence.some(ref => ref.path === image && ref.sha256 === digest(f, image!)));
          assert(issued.context.workInput?.material.imageInputs?.some(ref => ref.path === image && ref.sha256 === digest(f, image!)));
          return { ...bare, observations: [...sourceObservations(f, 1), displayObservation(f, image)] };
        });
        const first = await controlled.deliver();
        assert.equal(first.status, 'waiting', JSON.stringify(first));
        assert.deepEqual(controlled.calls, { author: 1, reader: 2 });
        assertWaiting(f);
        feedbackId = first.feedback_invoke_id;
        assert(feedbackId);
        assert.equal(f.state().review.invoke_id, feedbackId);
        assert(f.state().review.incomplete?.retried);
        assert.equal(f.state().feedback?.feedback_invoke_id, feedbackId);
        assert.equal(f.state().feedback?.target, 'verifier');
        const original = digest(f, f.document);
        image = renderProof(f, 0);
        const response = { feedback_invoke_id: feedbackId,
          explanation: `同版 ${subject(f, 0)} 的实际可读显示补证 ${image}。`, evidence_refs: [subject(f, 0), image] };
        const second = await controlled.deliver(response);
        assert.equal(second.status, 'local', JSON.stringify(second));
        assert.deepEqual(controlled.calls, { author: 1, reader: 3 });
        assert.equal(digest(f, f.document), original);
        assert(readPublicationCompletion(f.request).complete);
        assert.equal((await controlled.deliver()).status, 'local');
        assert.equal((await controlled.deliver(response)).status, 'local');
        assert.deepEqual(controlled.calls, { author: 1, reader: 3 });
        assert(!fs.existsSync(f.ticket));
      }) },
    { name: 'issue5 attended Goal spends a single automatic reader retry across accepted handback and does not count duplicate replay', run: () =>
      withFixture({ goal: true, compactOnly: true, reference: '钱包入口展示最近使用状态。' + request }, async f => {
        const { manifest, events, run, submit } = await goalSession(f);
        Object.assign(native, { invokeAgentHeadless: async () => assert.fail('attended Goal must not start a direct provider') });
        const actual = independentRequestSources(f.root, manifest).find(source => source.source_ref.startsWith('native:'));
        assert(actual);
        const expected = { source_ref: actual.source_ref, initial_state: '尚未打开钱包入口', action: '打开钱包入口',
          expected_result: '展示最近使用状态', close_condition: '实际可见最近使用状态' };
        const calls = (phase: string) => events().filter(event => event.type === 'agent_invoke_start' && event.phase === phase).map(event => event.invoke_id);
        let next = await run();
        next = await submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [expected], interpretations: [] });
        next = await submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [] });
        next = await submit(next, writer, ready, () => write(f.root, f.document, story()));
        const firstRequest = (next.request as { path: string }).path;
        next = await submit(next, verifier, bare, issued => assertSubjects(f, issued));
        assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
        assert.equal(next.phase, verifier);
        const readerCalls = calls(verifier);
        assert.equal(readerCalls.length, 2);
        const replay = await run({ sessionRef: undefined, requestPath: firstRequest,
          report: { status: 'passed', phase: verifier, details: JSON.stringify(bare) } });
        assert.equal(replay.type, 'goal_session_report_received', JSON.stringify(replay));
        assert.equal(replay.duplicate, true);
        assert.deepEqual(calls(verifier), readerCalls);
        next = await submit(next, verifier, { ...bare, observations: sourceObservations(f, 1) }, issued => {
          assertSubjects(f, issued);
          assert.equal(issued.context.provider_session_id, `fixture-${verifier}`);
        });
        assert.equal(next.type, 'goal_session_result', JSON.stringify(next));
        assert.notEqual((next.result as { status?: string })?.status, 'completed');
        assert.equal(calls(verifier).length, 2);
        assert.equal(calls(writer).length, 1);
        assert(!projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot: f.request.frameworkRoot, manifest }).complete);
        next = await run();
        next = await submit(next, verifier, { ...bare, observations: sourceObservations(f) }, issued => {
          assertSubjects(f, issued);
          assert.equal(issued.context.provider_session_id, `fixture-${verifier}`);
        });
        assert.equal((next.result as { status?: string })?.status, 'completed', JSON.stringify(next));
        assert.equal(calls(writer).length, 1);
        assert.equal(calls(verifier).length, 3);
        assert(projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot: f.request.frameworkRoot, manifest }).complete);
        assert(!fs.existsSync(f.ticket));
      }) },
    { name: 'issue5 an existing Goal accepts the returned second incomplete feedback ID and resumes its own reader with real display evidence', run: () =>
      withFixture({ goal: true, compactOnly: true,
        reference: '钱包入口展示最近使用状态。在 Story 正文内嵌受理流程 Mermaid 图，必须目视检查 Story 图的裁切和遮挡' }, async f => {
        const { manifest, events, run, submit } = await goalSession(f);
        Object.assign(native, { invokeAgentHeadless: async () => assert.fail('routing actual display evidence back to a Goal must not dispatch a direct provider') });
        const actual = independentRequestSources(f.root, manifest).find(source => source.source_ref.startsWith('native:'));
        assert(actual);
        const expected = { source_ref: actual.source_ref, initial_state: '尚未打开钱包入口', action: '打开钱包入口',
          expected_result: '展示最近使用状态', close_condition: '实际可见最近使用状态' };
        const calls = (phase: string) => events().filter(event => event.type === 'agent_invoke_start' && event.phase === phase).map(event => event.invoke_id);
        let next = await run();
        next = await submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [expected], interpretations: [] });
        next = await submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [] });
        next = await submit(next, writer, ready, () => write(f.root, f.document, story(1)));
        next = await submit(next, verifier, { ...bare, observations: sourceObservations(f, 1) }, issued => assertSubjects(f, issued, 1, true));
        next = await submit(next, verifier, { ...bare, observations: sourceObservations(f, 1) }, issued => {
          assertSubjects(f, issued, 1, true);
          assert.equal(issued.context.provider_session_id, `fixture-${verifier}`);
        });
        assert.equal(next.type, 'goal_session_result', JSON.stringify(next));
        assert.notEqual((next.result as { status?: string })?.status, 'completed');
        assert.equal(calls(writer).length, 1);
        assert.equal(calls(verifier).length, 2);
        const pending = readPublicationCompletion(f.request);
        assert(!pending.complete);
        const feedbackId = pending.result?.feedback_invoke_id;
        assert(feedbackId);
        assert.equal(f.state().review.invoke_id, feedbackId);
        assert(f.state().review.incomplete?.retried);
        assert.equal(f.state().feedback?.feedback_invoke_id, feedbackId);
        assert.equal(f.state().feedback?.target, 'verifier');
        const original = digest(f, f.document);
        const image = renderProof(f, 0);
        const response = { feedback_invoke_id: feedbackId,
          explanation: `同版 ${subject(f, 0)} 的实际可读显示补证 ${image}。`, evidence_refs: [subject(f, 0), image] };
        const routed = await deliverDirectDesignPublication({ ...f.request, publicationResponse: response }, f.argv);
        assert.equal(routed.status, 'waiting', JSON.stringify(routed));
        assert(routed.next_command?.includes(manifest.run_id));
        assert.equal(f.state().feedback.response.feedback_invoke_id, feedbackId);
        assert.equal(calls(writer).length, 1);
        assert.equal(calls(verifier).length, 2);
        assert(!readPublicationCompletion(f.request).complete);
        next = await run();
        next = await submit(next, verifier, { ...bare, observations: [...sourceObservations(f, 1), displayObservation(f, image)] }, issued => {
          const [figure] = assertSubjects(f, issued, 1, true);
          assert.equal(issued.context.provider_session_id, `fixture-${verifier}`);
          assert(issued.write_boundary?.immutableInputPaths?.includes(image));
          assert.equal(issued.pre_snapshot?.entries.find(entry => entry.path === image)?.sha256, digest(f, image));
          assert(figure.displayEvidence.some(ref => ref.path === image && ref.sha256 === digest(f, image)));
          assert(issued.context.workInput?.material.imageInputs?.some(ref => ref.path === image && ref.sha256 === digest(f, image)));
        });
        assert.equal((next.result as { status?: string })?.status, 'completed', JSON.stringify(next));
        assert.equal(calls(writer).length, 1);
        assert.equal(calls(verifier).length, 3);
        assert.equal(digest(f, f.document), original);
        assert(projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot: f.request.frameworkRoot, manifest }).complete);
        assert(!fs.existsSync(f.ticket));
      }) },
  ]);
}
