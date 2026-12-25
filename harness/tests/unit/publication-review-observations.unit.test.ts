import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { parsePublicationVerdict, publicationReviewObservationIssues, publicationReviewProjection, type PublicationObservation, type PublicationVerdict, type PublicationReviewProjection } from '../../scripts/utils/publication-review';
import type { PublicationReviewAccess } from '../../scripts/utils/publication-review-access';
import type { PublicationDraft, PublicationFile } from '../../scripts/utils/publication-artifacts';
import type { PublicationSubject } from '../../scripts/utils/publication-validation';
import { runUnitCases } from '../utils/unit-cases';

const directory = 'doc/features/fixture/AR';
const document = `${directory}/story.md`;
const subjects = [1, 2, 3].map(index => `${document}#mermaid-${index}`);
const mermaids = ['# Story', '## 收款流程图', '```mermaid', 'flowchart LR', '  A[受理] --> B[待确认]', '```',
  '## 取消流程图', '~~~mermaid', 'flowchart LR', '  C[拒绝] --> D[退出]', '~~~',
  '## 接口时序图', '```mermaid', 'sequenceDiagram', '  User->>Service: 确认', '```',
  '## 普通示例', '````markdown', '```mermaid', 'flowchart LR', ' A-->B', '```', '````',
  '`<svg>example</svg>`', '```js', 'const sample = "<svg></svg>";', '```'];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a6cAAAAASUVORK5CYII=', 'base64');
const known = (image: PublicationFile, capability: PublicationReviewAccess['capability'] = 'image'): PublicationReviewAccess => ({ capability, signedImages: [image], images: [] });
const pass = (observations?: PublicationObservation[]): PublicationVerdict => ({ status: 'ready', findings: [], ...(observations ? { observations } : {}) });
const observe = (subject: string, evidence: string[] = [subject], finding = '当前受理节点指向待确认，关系可从最终表达核实，未实看画面。', basis: PublicationObservation['basis'] = 'source'): PublicationObservation =>
  ({ subject, basis, evidence, finding });
const messages = (...texts: string[]) => texts.map((text, index) => ({ id: `user-${index + 1}`, text }));
const required = (projection: PublicationReviewProjection) => projection.subjects.filter(subject => subject.display_required).map(subject => subject.subject);

function fixture(run: (root: string, write: (file: string, content: string | Buffer) => PublicationFile) => void) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-story-observations-'));
  try {
    run(root, (file, content) => {
      const target = path.join(root, file);
      const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, bytes);
      return { path: file, sha256: createHash('sha256').update(bytes).digest('hex') };
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

const { default: describeStory } = require(path.resolve(__dirname, '../../../extensions/design-story-example/scripts/describe-story.mjs')) as
  { default(input: object): { status: string; subjects: PublicationSubject[] } };
interface Material { messages?: { id: string; text: string }[]; sources?: PublicationFile[]; views?: PublicationFile[]; ruleRefs?: PublicationFile[]; displayRequired?: boolean }
/** The sample provider alone locates and reads its figures and wording; the framework projection consumes its generic result. */
function project(root: string, draft: PublicationDraft, { messages = [], sources = [], views = [], ruleRefs = [], displayRequired = false }: Material = {}) {
  const described = describeStory({ project_root: root, plugin_id: 'design-story-example', subject_id: 'fixture', request_file: 'request.json', output_root: 'doc/features/fixture',
    scope_sha256: 'ab'.repeat(32), user_messages: messages, document: draft.document, resources: draft.resources, editor_sources: draft.editor_sources,
    view_paths: views, sources, rule_refs: ruleRefs, display_required: displayRequired });
  assert.equal(described.status, 'success', JSON.stringify(described));
  return publicationReviewProjection(root, draft, { subjects: described.subjects, sources, views, ruleRefs, displayRequired });
}

const draft = (body: PublicationFile): PublicationDraft => ({ basis: 'current', document: body, resources: [], editor_sources: [], view_paths: [] });

const cases = [
  {
    name: 'actual Mermaid and inline SVG blocks are individually located, while ordinary code, ASCII and plain reference links keep their existing scope',
    run: () => fixture((root, write) => {
      const reference = write('doc/reference.png', png);
      const doc = draft(write(document, [...mermaids, '<svg viewBox="0 0 4 4"><path d="M0 0L2 2" /></svg>',
        '```text', 'ASCII: A --> B', '```', '[原型图](../../../reference.png)'].join('\n')));
      const projection = project(root, doc, { sources: [reference] });
      assert.deepEqual(projection.subjects.map(subject => subject.subject), [...subjects, `${document}#svg-1`]);
      assert.deepEqual(required(projection), []);
      assert.deepEqual(projection.subjects[0].source_refs, [subjects[0]]);
      assert.equal(publicationReviewObservationIssues(projection, pass()).length, 4);
      const observations = projection.subjects.map(subject => observe(subject.subject));
      assert.deepEqual(publicationReviewObservationIssues(projection, pass(observations)), []);
      assert(publicationReviewObservationIssues(projection, pass(observations.filter(item => item.subject !== subjects[1]))).some(item => item.problem.includes(subjects[1])));

      const plain = draft(write(document, '# Plain\n```text\nASCII A --> B\n```\n[原型图](../../../reference.png)'));
      const plainProjection = project(root, plain, { sources: [reference] });
      assert.deepEqual(plainProjection.subjects, []);
      assert.deepEqual(publicationReviewObservationIssues(plainProjection, pass()), []);
      assert.deepEqual(publicationReviewObservationIssues(plainProjection, pass([observe(`${document}#L3`, [document], 'A 连接 B。')])), []);
    }),
  },
  {
    name: 'explicit Story presentation requests concern the named or typed objects and effective later corrections, not examples or application checks',
    run: () => fixture((root, write) => {
      const doc = draft(write(document, mermaids.join('\n')));
      const projection = (...texts: string[]) => project(root, doc, { messages: messages(...texts) });
      assert.deepEqual(required(projection('请目检流程图有无裁切')), subjects.slice(0, 2));
      assert.deepEqual(required(projection('请目检取消流程图有无裁切')), [subjects[1]]);
      assert.deepEqual(required(projection('Story 中的图必须目视检查裁切和遮挡')), subjects);
      assert.deepEqual(required(projection('Story 中的图不用目视检查裁切', '不用看裁切', '真机检查页面流程图裁切',
        '例如，请目检流程图有无裁切', '> Story 中的图必须目视检查裁切和遮挡', '他说“Story 中的图必须目视检查裁切和遮挡”',
        '建议目检流程图有无裁切', '请目检参考图有无裁切')), []);
      assert.deepEqual(required(projection('请目检流程图有无裁切', '更正：不用看裁切')), []);
      assert.deepEqual(required(projection('Story 中的图必须目视检查裁切和遮挡', '更正：Story 中的图只核图义')), []);
      assert.deepEqual(required(projection('Story 中的图必须目视检查裁切和遮挡', '更正：不用看裁切')), subjects);
      const adopted = project(root, doc, { messages: messages('Story 中的图只核图义'), displayRequired: true,
        ruleRefs: [{ path: 'rules/story.md', sha256: 'ab'.repeat(32) }] });
      assert.deepEqual(required(adopted), subjects);
      assert(adopted.subjects.every(subject => subject.requirements.some(item => item.includes('rules/story.md'))));
      assert.deepEqual(required(project(root, doc, { messages: messages('请目检流程图有无裁切'), displayRequired: false })), subjects.slice(0, 2));

      const two = draft(write(document, ['# 流程图', '```mermaid', 'flowchart LR', 'A-->B', '```', '# 状态图', '```mermaid', 'stateDiagram-v2', 'A --> B', '```'].join('\n')));
      const pair = (text: string) => required(project(root, two, { messages: messages(text) }));
      assert.deepEqual(pair('Story 的流程图需要目检裁切，状态图只核图义。'), [subjects[0]]);
      assert.deepEqual(pair('请目检流程图有无裁切，状态图不用看裁切。'), [subjects[0]]);
      assert.deepEqual(pair('Story 流程图和状态图都要视觉还原原型。'), subjects.slice(0, 2));
      assert.deepEqual(pair('请核对 Story 中的每张图是否与原型视觉一致。'), subjects.slice(0, 2));
      assert.deepEqual(pair('不需要对 Story 的图进行目检裁切。'), []);
      assert.deepEqual(pair('Story 中的图，必须目视检查裁切和遮挡。'), subjects.slice(0, 2));
      assert.deepEqual(pair('无需验证应用页面，Story 中的图必须目视检查裁切和遮挡。'), subjects.slice(0, 2));
      assert.deepEqual(pair('Story 中的图必须目视检查裁切和遮挡，无需验证应用页面。'), subjects.slice(0, 2));
      assert.deepEqual(pair('Story 的图要目检裁切，没问题就可以归档。'), subjects.slice(0, 2));
      assert.deepEqual(pair('请目检流程图，不用看裁切。'), []);
      assert.deepEqual(pair('请目检流程图裁切和遮挡，不用看裁切。'), [subjects[0]]);
    }),
  },
  {
    name: 'negated source-only and unrelated code-check clauses preserve actual Story display requirements',
    run: () => fixture((root, write) => {
      const doc = draft(write(document, mermaids.join('\n')));
      const projection = (...texts: string[]) => project(root, doc, { messages: messages(...texts) });
      const instructions = [
        'Story 中的图必须目检裁切，不能只核图义',
        'Story 中的图必须目检裁切，不要只检查图义',
        '流程图不能只核图义，必须目检',
        '不需要检查代码但必须目检 Story 图裁切',
      ];
      assert.deepEqual(instructions.map(text => required(projection(text))), [subjects, subjects, subjects.slice(0, 2), subjects]);
      for (const text of ['不能只核图义', '不要只检查图义', '不得只核图义', '不应只核图义', '别只核图义']) {
        assert.deepEqual(required(projection('Story 中的图必须目检裁切', text)), subjects, text);
      }
      const visual = projection(instructions[0]);
      assert(publicationReviewObservationIssues(visual, pass(visual.subjects.map(item => observe(item.subject)))).length === subjects.length);
    }),
  },
  {
    name: 'compound display corrections separate adversative actions and respect the immediate polarity of source-only instructions',
    run: () => fixture((root, write) => {
      const doc = draft(write(document, mermaids.join('\n')));
      const projection = (...texts: string[]) => project(root, doc, { messages: messages(...texts) });
      const instructions = [
        'Story 中的图必须目检裁切，不应该只核图义',
        '不需要检查代码但要目检 Story 图裁切',
        'Story 中的图必须目检裁切但不用查看代码',
        'Story 中的图必须目检裁切，不能仅仅核图义',
        'Story 中的图必须目检裁切，不应当只核图义',
        'Story 中的图必须目检裁切，并非只核图义',
        'Story 中的图不但要目检裁切，而且要核对遮挡',
      ];
      const initial = 'Story 中的图必须目检裁切';
      assert.deepEqual(instructions.map(text => required(projection(text))), instructions.map(() => subjects));
      assert.deepEqual(required(projection(initial, '更正：流程图和时序图分别只核图义')), []);
    }),
  },
  {
    name: 'formal SVG source observations must cite the final SVG and its editor source; actual formal bitmap needs display of itself',
    run: () => fixture((root, write) => {
      const doc = draft(write(document, '# Story\n![付款流程图](figures/payment.svg)\n![结果图](figures/result.png)'));
      const svg = write(`${directory}/figures/payment.svg`, '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L2 2"/></svg>');
      const source = write(`${directory}/production/payment.json`, '{"steps":["PAID","WAIT"]}');
      const view = write(`${directory}/views/payment.png`, png);
      const bitmap = write(`${directory}/figures/result.png`, png);
      doc.resources = [svg, bitmap];
      doc.editor_sources = [{ resource: svg.path, source: source.path, sha256: source.sha256 }];
      doc.view_paths = [view.path];
      const projection = project(root, doc, { views: [view] });
      assert.deepEqual(projection.subjects.map(item => item.subject), [svg.path, bitmap.path]);
      assert.deepEqual(required(projection), [bitmap.path]);
      const payment = observe(svg.path, [svg.path, source.path]);
      const result = observe(bitmap.path, [bitmap.path], '实际图中等待状态箭头指向成功结果，两个标签完整。', 'display');
      assert.deepEqual(publicationReviewObservationIssues(projection, pass([payment, result]), known(bitmap, 'unknown')), []);
      assert(publicationReviewObservationIssues(projection, pass([{ ...payment, evidence: [source.path] }, result]), known(bitmap)).some(item => item.problem.includes(svg.path)));
      assert(publicationReviewObservationIssues(projection, pass([payment, { ...result, evidence: [bitmap.path, view.path] }]), known(view)).some(item => item.problem.includes(bitmap.path)));
      const observed = observe(svg.path, [svg.path, source.path, view.path], '查看当前付款图，原交易号节点指向待补写，箭头和文字均在画面内。', 'display');
      assert.deepEqual(publicationReviewObservationIssues(projection, pass([observed, result]), { capability: 'image', signedImages: [view, bitmap], images: [] }), []);
      assert(publicationReviewObservationIssues(projection, pass([payment, result]), { capability: 'image', signedImages: [view, bitmap], images: [] }).some(item => item.problem.includes(svg.path)));
    }),
  },
  {
    name: 'required display must be current signed observation; ordinary source, wrong graph, old hash, text-only or failed image cannot substitute',
    run: () => fixture((root, write) => {
      const doc = draft(write(document, mermaids.join('\n')));
      const first = write(`${directory}/views/mermaid-1.png`, png);
      const second = write(`${directory}/views/mermaid-2.png`, png);
      const third = write(`${directory}/views/mermaid-3.png`, png);
      const reference = write('doc/unrelated.png', png);
      const projection = project(root, doc, { messages: messages('Story 中的图必须目视检查裁切和遮挡'),
        sources: [reference], views: [first, second, third, reference] });
      const actual = [first, second, third].map((view, index) => observe(subjects[index], [subjects[index], view.path], `第 ${index + 1} 图的关键箭头落点清楚且与原关系一致。`, 'display'));
      const access: PublicationReviewAccess = { capability: 'image', signedImages: [first, second, third, reference], images: [] };
      assert.deepEqual(publicationReviewObservationIssues(projection, pass(actual), access), []);
      assert.equal(publicationReviewObservationIssues(projection, pass(subjects.map(subject => observe(subject))), access).length, 3);
      assert(publicationReviewObservationIssues(projection, pass(actual), { ...access, capability: 'text-only' }).length >= 3);
      assert(publicationReviewObservationIssues(projection, pass(actual), { ...access, capability: 'text-only',
        images: [first, second, third].map(ref => ({ ...ref, read: 'success', source: 'native-read' })) }).length >= 3);
      for (const identity of [{ ...first, sha256: 'ff'.repeat(32), read: 'success' as const }, { ...first, read: 'failure' as const }]) {
        assert(publicationReviewObservationIssues(projection, pass(actual), { ...access, images: [{ ...identity, source: 'native-read' }] })
          .some(item => item.problem.includes(subjects[0])));
      }
      for (const file of [reference, second]) {
        assert(publicationReviewObservationIssues(projection, pass([{ ...actual[0], evidence: [subjects[0], file.path] }, ...actual.slice(1)]), access)
          .some(item => item.problem.includes(subjects[0])));
      }
      assert(publicationReviewObservationIssues(projection, pass([{ ...actual[0], subject: `${document}#mermaid-9` }, ...actual.slice(1)]), access)
        .some(item => item.problem.includes('mermaid-9')));
      assert(publicationReviewObservationIssues(projection, pass([{ ...actual[0], evidence: [subjects[0], `${first.path}#tile`] }, ...actual.slice(1)]), access)
        .some(item => item.problem.includes(`${first.path}#tile`)));
      assert(publicationReviewObservationIssues(projection, pass([{ ...actual[0], finding: '已查看，通过' }, ...actual.slice(1)]), access)
        .some(item => item.problem.includes(subjects[0])));
    }),
  },
  {
    name: 'ordinary fragments of signed files and optional body diagrams are valid extra evidence while reserved or unsigned locations cannot cover a figure',
    run: () => fixture((root, write) => {
      const source = write('doc/原始需求.md', '# 拒绝规则\n拒绝后退出。');
      const doc = draft(write(document, [...mermaids, '<svg viewBox="0 0 4 4"><path d="M0 0L2 2" /></svg>', '# 恢复流程', 'ASCII: A --> B'].join('\n')));
      const projection = project(root, doc, { sources: [source] });
      const [first, ...rest] = [...subjects, `${document}#svg-1`].map(subject => observe(subject));
      const ascii = observe(`${document}#ascii-1`, [`${document}#恢复流程`], '正文文本图 A 指向 B。');
      const fragment = { ...first, evidence: [`${document}#恢复流程`, `${source.path}#拒绝规则`] };
      assert.deepEqual(publicationReviewObservationIssues(projection, pass([fragment, ...rest, ascii])), []);
      assert.equal(publicationReviewObservationIssues(projection, pass([ascii])).length, 4);
      for (const ref of [`${document}#mermaid-9`, `${document}#svg-9`, `${document}#L9999`, 'doc/未签来源.md#规则']) {
        const actual = publicationReviewObservationIssues(projection, pass([{ ...first, evidence: [first.subject, ref] }, ...rest]));
        assert(actual.some(item => item.problem.includes(`无效引用：${ref}`)), JSON.stringify(actual));
      }
      const wrong = publicationReviewObservationIssues(projection, pass([{ ...first, evidence: [subjects[1]] }, ...rest]));
      assert(wrong.some(item => item.problem.includes(`回报依据：${subjects[1]}`)), JSON.stringify(wrong));
    }),
  },
  {
    name: 'an explicitly returned composite view can cover distinct subjects through their concrete observations, without making an arbitrary same-image claim sufficient',
    run: () => fixture((root, write) => {
      const doc = draft(write(document, mermaids.join('\n')));
      const view = write(`${directory}/supplement/current-story.png`, png);
      const old = write('doc/old-source.png', png);
      const projection = project(root, doc, { messages: messages('Story 中的图必须目视检查裁切和遮挡'),
        sources: [old], views: [old, view] });
      assert(projection.subjects.every(subject => subject.views.length === 1 && subject.views[0].path === view.path && subject.views[0].association === 'reported'));
      const shared = subjects.map(subject => observe(subject, [subject, view.path], '本图节点和箭头均清楚。', 'display'));
      assert(publicationReviewObservationIssues(projection, pass(shared), known(view)).length >= 3);
      const concrete = [
        '合图上方收款节点受理指向待确认，右侧箭头未被截断。',
        '合图中部拒绝节点连接退出，未与收款节点遮挡。',
        '合图下部确认消息由 User 指向 Service，两个标签完整。',
      ];
      assert.deepEqual(publicationReviewObservationIssues(projection, pass(shared.map((row, index) => ({ ...row, finding: concrete[index] }))), known(view)), []);
    }),
  },
  {
    name: 'malformed observations on an intact ready are a precise completion gap, while valid findings still independently return',
    run: () => fixture((root, write) => {
      const projection = project(root, draft(write(document, mermaids.join('\n'))));
      const parsed = parsePublicationVerdict(JSON.stringify({ status: 'ready', findings: [], observations: [observe(subjects[0]), { subject: subjects[1], basis: 'source' }] }), 'verifier')!;
      assert.equal(parsed.status, 'ready');
      assert.equal(parsed.invalid_observations, true);
      assert.deepEqual(parsed.observations, [observe(subjects[0])]);
      assert(publicationReviewObservationIssues(projection, parsed).some(item => item.problem.includes('缺必要字段')));
      const missing = { kind: 'missing_evidence', problem: '无当前画面', evidence: [subjects[1]], close_condition: '补当前实际画面。' };
      const failure = { kind: 'counterexample', problem: '拒绝指向完成', evidence: [subjects[1]], close_condition: '拒绝指向退出。' };
      for (const value of [{ status: 'waiting', findings: [missing] }, { status: 'needs_owner', findings: [failure, missing] }]) {
        const verdict = parsePublicationVerdict(JSON.stringify(value), 'verifier')!;
        assert.deepEqual(verdict.findings, value.findings);
        assert.deepEqual(publicationReviewObservationIssues(projection, verdict), []);
      }
      assert.equal(parsePublicationVerdict(JSON.stringify({ status: 'ready', findings: [failure] }), 'verifier'), undefined);
      assert.equal(parsePublicationVerdict(JSON.stringify({ status: 'ready', findings: [] }), 'author'), undefined);
    }),
  },
];

export function runAll() { return runUnitCases(cases); }
