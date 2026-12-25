import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { collectPublicationDraft, resolvePublicationWriteScope, PublicationCollectionFinding, type PublicationDraft, type PublicationReadyReply } from '../../scripts/utils/publication-artifacts';
import type { PublicationFinding } from '../../scripts/utils/publication-review';
import type { ExtensionBinding } from '../../scripts/utils/types';
import { runUnitCases } from '../utils/unit-cases';

const { default: describeStory } = require(path.resolve(__dirname, '../../../extensions/design-story-example/scripts/describe-story.mjs')) as
  { default(input: object): { status: string; findings: PublicationFinding[] } };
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
    source: 'fixture', ability: 'fixture', id: 'story-writing', at: 'request.delivery@1', purpose: 'author', kind: 'knowledge', ref: 'writing.md',
    rootDir: root, enabled: true, selected: true, document: 'AR/story.md', writePaths: [
      { path: 'AR/figures', match: 'directory', purpose: 'formal figures', delivery: 'local', editor_source_required: true },
      { path: 'AR/production', match: 'directory', purpose: 'production sources and views', delivery: 'production' },
    ],
  };
  const scope = resolvePublicationWriteScope(root, path.join(root, output), knowledge, 'design-publication-author', [approved], [], []);
  const ready: PublicationReadyReply = { resources: [figure], editor_sources: [{ resource: figure, source }], view_paths: [view] };
  return {
    root, ready,
    body: (lines: string[]) => write(document, ['# Draft', ...lines].join('\n') + '\n'),
    receive: (reply: PublicationReadyReply, facts: { written?: string[]; attached?: string[] }) => collectPublicationDraft(scope, 'basis', reply, undefined, undefined, facts),
    /** Physical receipt by the framework, content interpretation by the sample provider, and one joint set of differences. */
    collect: (reply = ready) => {
      const interpret = (draft: PublicationDraft) => {
        const identity = (file: string) => ({ path: file, sha256: createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex') });
        const described = describeStory({ project_root: root, plugin_id: 'design-story-example', scope_sha256: 'ab'.repeat(32), user_messages: [], document: draft.document,
          resources: draft.resources, editor_sources: draft.editor_sources, view_paths: draft.view_paths.map(identity), sources: [{ path: approved, sha256: 'ab'.repeat(32) }],
          rule_refs: [], display_required: false });
        assert.equal(described.status, 'success', JSON.stringify(described));
        return described.findings;
      };
      let draft: PublicationDraft;
      try { draft = collectPublicationDraft(scope, 'basis', reply); }
      catch (error) {
        if (error instanceof PublicationCollectionFinding && error.partial) error.describe(interpret(error.partial));
        throw error;
      }
      const findings = interpret(draft);
      if (!findings.length) return draft;
      const correction = new PublicationCollectionFinding();
      correction.describe(findings);
      throw correction;
    },
  };
}

function receiptError(run: () => unknown): PublicationCollectionFinding {
  let result: PublicationCollectionFinding | undefined;
  assert.throws(run, error => {
    assert(error instanceof PublicationCollectionFinding, String(error));
    result = error;
    return true;
  });
  return result!;
}

const assertHardError = (run: () => unknown, message: RegExp) => assert.throws(run, error => {
  assert(error instanceof Error && !(error instanceof PublicationCollectionFinding), String(error));
  assert.match(error.message, message);
  return true;
});

const cases = [
  {
    name: 'receipt gathers distinct broken references even with a missing editor-source relation and only reports what remains after repair',
    run: () => withFixture(f => {
      f.body([...badReferences, ...allowedReferences, `![unapproved embed](${relativeSource})`, '[ordinary link](figures/a.svg?view=1)']);
      const first = receiptError(() => f.collect({ resources: [figure], view_paths: [view] }));
      assert.equal(first.contentChecked, true);
      const references = first.findings.filter(item => item.problem.includes('引用'));
      assert.equal(references.length, 5, JSON.stringify(first.findings));
      for (const link of ['figures/a.svg', 'figures/b.svg', 'figures/c.svg', relativeSource]) {
        assert(references.some(item => item.problem.includes(link) && item.close_condition && item.evidence.some(ref => ref.startsWith(document + '#L'))), link);
      }
      assert.equal(references.filter(item => item.problem.includes('/figures/a.svg')).length, 2);
      assert(first.findings.some(item => item.problem.includes('缺少真实编辑源关系')));
      assert.deepEqual(first.issues, [{ kind: 'missing_editor_source', targets: [figure] }]);
      assert.deepEqual(first.described.map(item => item.evidence[1]).sort(), [approved,
        ...['a', 'a', 'b', 'c'].map(name => `${output}/AR/figures/${name}.svg`)].sort());
      assert.equal(first.described.filter(item => item.problem.includes('嵌图')).length, 4, JSON.stringify(first.described));

      f.body([...badReferences.slice(2), ...allowedReferences]);
      const remaining = receiptError(() => f.collect());
      assert.equal(remaining.findings.length, 2, JSON.stringify(remaining.findings));
      assert.deepEqual(remaining.described.map(item => item.evidence[1]), ['b', 'c'].map(name => `${output}/AR/figures/${name}.svg`));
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
      syncBuiltinESMExports();
      try {
        const actual = receiptError(() => f.collect());
        assert.equal(actual.findings.length, 3, JSON.stringify(actual.findings));
        assert(actual.findings[0].problem.includes('%ZZ'));
        assert(actual.findings[1].problem.includes('/outside.svg'));
        assert(actual.findings[2].problem.includes(other));
        assert.deepEqual(actual.described.map(item => item.evidence.length), [1, 1, 2], 'an unresolvable reference names only its position');
        assert.equal(actual.described[2].evidence[1], other);
      } finally { nativeFs.readFileSync = read; syncBuiltinESMExports(); }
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
    name: 'a read error on a formal resource stays hard even after several broken references',
    run: () => withFixture(f => {
      f.body([...badReferences, ...allowedReferences]);
      const nativeFs = require('fs') as typeof import('fs');
      const read = nativeFs.readFileSync;
      nativeFs.readFileSync = ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
        if (file === path.join(f.root, figure)) throw Object.assign(new Error('EACCES: fixture resource'), { code: 'EACCES' });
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
      assert.match(mislisted.findings[0].problem, /制作件错列为正式成果/);
      assert.deepEqual(mislisted.issues, [{ kind: 'misplaced_production', targets: [source, view] }]);
      assert.equal(mislisted.contentChecked, true);
      assert.deepEqual(mislisted.described, []);
      f.body([...allowedReferences, '[not formal](production/source.json)']);
      assert.match(receiptError(() => f.collect()).findings[0].problem, /实际正式资源缺失或未经声明/);
    }),
  },
  {
    name: 'a missing body remains the prerequisite and supplies no conclusion about existing reference differences',
    run: () => withFixture(f => {
      fs.writeFileSync(path.join(f.root, document), '');
      const missing = receiptError(() => f.collect());
      assert.equal(missing.contentChecked, false);
      assert.deepEqual(missing.described, []);
      assert.equal(missing.partial, undefined);
      assert.deepEqual(missing.issues, [{ kind: 'missing_document', targets: [document] }]);
    }),
  },
  {
    name: 'a declared directory only bounds writing: older unlisted members are left alone while this author\'s own undisclosed file returns to them',
    run: () => withFixture(f => {
      const older = `${output}/AR/figures/older.svg`;
      const fresh = `${output}/AR/figures/fresh.svg`;
      for (const file of [older, fresh]) fs.writeFileSync(path.join(f.root, file), '<svg />');
      f.body(['![formal](figures/valid.svg)']);
      assert.deepEqual(f.collect().resources.map(item => item.path), [figure]);
      assert(fs.existsSync(path.join(f.root, older)));
      const undisclosed = receiptError(() => f.receive(f.ready, { written: [fresh, figure, document] }));
      assert.deepEqual(undisclosed.issues, [{ kind: 'undisclosed_resource', targets: [fresh] }]);
      assert.match(undisclosed.findings[0].close_condition, /resources/);
      const sha256 = createHash('sha256').update('<svg />').digest('hex');
      assert.deepEqual(f.receive(f.ready, { written: [fresh], attached: [sha256] }).resources.map(item => item.path), [figure]);
      const editor_sources = [figure, fresh].map(resource => ({ resource, source }));
      assert.deepEqual(f.receive({ ...f.ready, resources: [figure, fresh], editor_sources }, { written: [fresh] }).resources.map(item => item.path), [fresh, figure]);
      f.body(['![formal](figures/valid.svg)', '![older](figures/older.svg)']);
      assert.deepEqual(receiptError(() => f.collect()).described.map(item => item.evidence[1]), [older], 'a real reference to an unlisted file is reported, not silently received');
    }),
  },
];

export function runAll() { return runUnitCases(cases); }
