import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { collectStoryDraft, resolveStoryWriteScope, StoryCollectionFinding, type StoryReadyReply } from '../../scripts/utils/story-publication-artifacts';
import type { ExtensionBinding } from '../../scripts/utils/types';
import { runUnitCases } from '../utils/unit-cases';

const output = 'doc/features/story';
const document = `${output}/AR/story.md`;
const figure = `${output}/AR/figures/valid.svg`;
const source = `${output}/AR/production/source.json`;
const view = `${output}/AR/production/view.png`;
const approved = 'doc/material/approved.md';
const other = 'doc/material/unapproved.md';
const relativeSource = '../../../material/approved.md';
const badReferences = [
  '![first](figures/a.svg)',
  '![duplicate](./figures/a.svg#detail)',
  '![second][b]',
  '[b]: figures/b.svg',
  '<img src="figures/c.svg">',
];
const allowedReferences = [
  `[approved source](${relativeSource}#actual)`,
  `![formal](figures/valid.svg)`,
  '[external](https://example.invalid/file)',
  '[anchor](#actual)',
  '`![example](illustration-only.svg)`',
  '```markdown',
  '![example](illustration-only.svg)',
  '```',
];

function withFixture(run: (f: ReturnType<typeof fixture>) => void) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-story-collection-'));
  try { run(fixture(root)); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
}

function fixture(root: string) {
  const write = (file: string, contents: string) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  };
  write(figure, '<svg />');
  write(source, '{"steps":["PAYMENT RECORDED","CHECK ORIGINAL"]}');
  write(view, 'view bytes');
  write(approved, '# Original source\n');
  write(other, '# An unrelated file\n');
  write(document, '# Draft\n');
  const knowledge: ExtensionBinding = {
    source: 'fixture', ability: 'fixture', id: 'story-writing', at: 'story.writing@1', kind: 'knowledge', ref: 'writing.md',
    rootDir: root, enabled: true, selected: true, document: 'AR/story.md', writePaths: [
      { path: 'AR/figures', match: 'directory', purpose: 'formal figures', delivery: 'local', editor_source_required: true },
      { path: 'AR/production', match: 'directory', purpose: 'production sources and views', delivery: 'production' },
    ],
  };
  const scope = resolveStoryWriteScope(root, path.join(root, output), knowledge, 'design-publication-author', [approved], [], []);
  const ready: StoryReadyReply = { editor_sources: [{ resource: figure, source }], view_paths: [view] };
  return {
    root, ready,
    body: (lines: string[]) => write(document, ['# Draft', ...lines].join('\n') + '\n'),
    collect: (reply = ready) => collectStoryDraft(scope, 'basis', reply),
  };
}

function receiptError(run: () => unknown): StoryCollectionFinding {
  let result: StoryCollectionFinding | undefined;
  assert.throws(run, error => {
    assert(error instanceof StoryCollectionFinding, String(error));
    result = error;
    return true;
  });
  return result!;
}

const assertHardError = (run: () => unknown, message: RegExp) => assert.throws(run, error => {
  assert(error instanceof Error && !(error instanceof StoryCollectionFinding), String(error));
  assert.match(error.message, message);
  return true;
});

const cases = [
  {
    name: 'receipt gathers distinct broken references even with a missing editor-source relation and only reports what remains after repair',
    run: () => withFixture(f => {
      f.body([...badReferences, ...allowedReferences, `![unapproved embed](${relativeSource})`, '[ordinary link](figures/a.svg?view=1)']);
      const first = receiptError(() => f.collect({ view_paths: [view] }));
      assert.equal(first.referencesChecked, true);
      const references = first.findings.filter(item => item.problem.includes('引用'));
      assert.equal(references.length, 5, JSON.stringify(first.findings));
      for (const link of ['figures/a.svg', 'figures/b.svg', 'figures/c.svg', relativeSource]) {
        assert(references.some(item => item.problem.includes(link) && item.close_condition && item.evidence.includes(document)), link);
      }
      assert.equal(references.filter(item => item.problem.includes('/figures/a.svg')).length, 2);
      assert(first.findings.some(item => item.problem.includes('缺少真实编辑源关系')));
      assert.deepEqual(first.issues, [{ kind: 'missing_editor_source', targets: [figure] }]);
      assert.deepEqual(first.referenceIssues.map(({ kind, target }) => [kind, target]), [
        ['image', `${output}/AR/figures/a.svg`], ['image', approved], ['link', `${output}/AR/figures/a.svg`],
        ['image', `${output}/AR/figures/b.svg`], ['image', `${output}/AR/figures/c.svg`],
      ]);
      assert.equal(first.finding, first.findings[0]);

      f.body([...badReferences.slice(2), ...allowedReferences]);
      const remaining = receiptError(() => f.collect());
      assert.equal(remaining.findings.length, 2, JSON.stringify(remaining.findings));
      assert.deepEqual(remaining.referenceIssues, first.referenceIssues.slice(-2));
      assert.deepEqual(remaining.issues, []);

      f.body(allowedReferences);
      const draft = f.collect();
      assert.deepEqual(draft.resources.map(item => item.path), [figure]);
      assert.equal(draft.editor_sources[0]?.source, source);
      assert.deepEqual(draft.view_paths, [view]);
    }),
  },
  {
    name: 'incorrect local reference formats are correctable and gathered without reading unapproved targets',
    run: () => withFixture(f => {
      f.body(['![bad encoding](figures/%ZZ.svg)', '![another](figures/%ZZ.svg#detail)', '[absolute](/outside.svg)',
        '[unapproved](../../../material/unapproved.md)', ...allowedReferences]);
      const nativeFs = require('fs') as typeof import('fs');
      const read = nativeFs.readFileSync;
      nativeFs.readFileSync = ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
        assert.notEqual(file, path.join(f.root, other), 'unapproved reference read');
        return Reflect.apply(read, nativeFs, [file, ...args]);
      }) as typeof read;
      try {
        const actual = receiptError(() => f.collect());
        assert.equal(actual.findings.length, 3, JSON.stringify(actual.findings));
        assert(actual.findings[0].problem.includes('%ZZ'));
        assert(actual.findings[1].problem.includes('/outside.svg'));
        assert(actual.findings[2].problem.includes(other));
        assert.deepEqual(actual.referenceIssues, [
          { kind: 'image', target: 'figures/%ZZ.svg', reason: 'invalid_format' },
          { kind: 'link', target: '/outside.svg', reason: 'invalid_format' },
          { kind: 'link', target: other, reason: 'missing_or_undeclared' },
        ]);
      } finally { nativeFs.readFileSync = read; }
    }),
  },
  {
    name: 'a hard editor-source or view authorization error outranks broken references and earlier correctable relations',
    run: () => withFixture(f => {
      f.body([...badReferences, ...allowedReferences]);
      const missing = `${output}/AR/production/missing.json`;
      assertHardError(() => f.collect({ editor_sources: [{ resource: figure, source: missing }, { resource: figure, source: other }] }), /超出本单授权/);
      assertHardError(() => f.collect({ editor_sources: [], view_paths: [other] }), /超出本单授权/);
    }),
  },
  {
    name: 'a read error on an approved source stays hard even after several broken references',
    run: () => withFixture(f => {
      f.body([...badReferences, ...allowedReferences]);
      const nativeFs = require('fs') as typeof import('fs');
      const read = nativeFs.readFileSync;
      nativeFs.readFileSync = ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
        if (file === path.join(f.root, approved)) throw Object.assign(new Error('EACCES: fixture source'), { code: 'EACCES' });
        return Reflect.apply(read, nativeFs, [file, ...args]);
      }) as typeof read;
      try { assertHardError(() => f.collect(), /EACCES/); }
      finally { nativeFs.readFileSync = read; }
    }),
  },
  {
    name: 'production work files remain distinct from formal resources even when linked as regular resources',
    run: () => withFixture(f => {
      f.body(allowedReferences);
      const mislisted = receiptError(() => f.collect({ ...f.ready, resources: [figure, source, view] }));
      assert.equal(mislisted.findings.length, 1);
      assert.match(mislisted.finding.problem, /制作件错列为正式成果/);
      assert.deepEqual(mislisted.issues, [{ kind: 'misplaced_production', targets: [source, view] }]);
      assert.equal(mislisted.referencesChecked, true);
      assert.deepEqual(mislisted.referenceIssues, []);
      f.body([...allowedReferences, '[not formal](production/source.json)']);
      assert.match(receiptError(() => f.collect()).finding.problem, /实际正式资源缺失或未经声明/);
    }),
  },
  {
    name: 'a missing body remains the prerequisite and supplies no conclusion about existing reference differences',
    run: () => withFixture(f => {
      fs.writeFileSync(path.join(f.root, document), '');
      const missing = receiptError(() => f.collect());
      assert.equal(missing.referencesChecked, false);
      assert.deepEqual(missing.referenceIssues, []);
      assert.deepEqual(missing.issues, [{ kind: 'missing_document', targets: [document] }]);
    }),
  },
];

export function runAll() { return runUnitCases(cases); }
