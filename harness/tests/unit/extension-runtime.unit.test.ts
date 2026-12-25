import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import assert from 'assert';
import { createHash } from 'crypto';
import * as YAML from 'yaml';
import { putPlugin } from './extension-test-fixture';

import { loadInstanceExtensions } from '../../extension-loader';
import { checkExtensionBindingProduces, phaseExtensionMaterialFiles, readExtensionVerifierKnowledge,
  sameExtensionVerifierKnowledge, readSignedExtensionVerifierKnowledge, extensionVerifierKnowledgeFiles, extensionVerifierKnowledgeChanges, readKnowledgeChangeDecision } from '../../scripts/utils/extension-runtime';
import { clearFrameworkConfigCache } from '../../config';
import { assembleKnowledge, extensionVerifierKnowledgeOriginals, FEATURE_AUTHOR_AT, renderExtensionKnowledgeRoutes, renderExtensionPhaseInputs,
  renderExtensionVerifierKnowledge, validExtensionVerifierKnowledge } from '../../scripts/utils/knowledge-context';
import { inspectInstanceExtensions } from '../../scripts/utils/extension-inspect';
import { checkMaterializationOnly } from '../../scripts/check-component-blueprint';

const FRAMEWORK_ROOT = path.resolve(__dirname, '..', '..', '..');
const BLUEPRINT_FIXTURE = path.join(__dirname, '..', 'fixtures', 'component-blueprint', 'valid');
const SAMPLES = path.join(FRAMEWORK_ROOT, 'docs', 'operations', 'samples');

function write(target: string, body: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, body, 'utf8');
}

function manifest(root: string, actionBlock: string, specs: Array<[string, string, string]>): void {
  const mcp_actions = YAML.parse('actions:\n' + actionBlock).actions;
  const bindings = Object.fromEntries(specs.map(([phase, at, ref], index) => ['action-' + index, {phase, at, ref, kind: 'action'}]));
  putPlugin(root, 'runtime', { declaration: { provides: { mcp_actions }, bindings } });
}

export interface UnitCaseResult { name: string; ok: boolean; error?: string }

const cases: Array<{ name: string; run: () => void }> = [
  {
    name: '知识变化的相关性只在每项恰好答一次且有理由时采信',
    run: () => {
      const row = { changes: [0, 1], affects: [3], affects_review: false, reason: '条款只约束保存' };
      const read = (value: unknown) => readKnowledgeChangeDecision(value, ['a', 'b'], [2, 3]);
      assert.deepEqual(read([row]), { affected: new Set([3]), affectsReview: false });
      assert.deepEqual(read([{ ...row, changes: [1] }, { ...row, changes: [0], affects: [2], affects_review: true }]), { affected: new Set([3, 2]), affectsReview: true });
      for (const value of [undefined, [], [{ ...row, changes: [0] }], [row, { ...row, changes: [1] }], [{ ...row, changes: [0, 2] }], [{ ...row, reason: ' ' }],
        [{ ...row, affects: [4] }], [{ ...row, affects: undefined }], [{ ...row, affects_review: undefined }], [row, null]]) assert(read(value).problem, JSON.stringify(value));
    },
  },
  {
    name: 'M4 current independent knowledge follows actual host selection, scope, physical bytes and read authority',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-verifier-knowledge-'));
      try {
        write(path.join(root, 'framework.config.json'), JSON.stringify({ project_profile: { name: 'generic' }, paths: { extension_dir: 'custom/extensions' } }));
        clearFrameworkConfigCache();
        const read = (phases = ['coding']) => readExtensionVerifierKnowledge(root, FRAMEWORK_ROOT, phases);
        const empty = read();
        assert.equal(empty.host_status, 'absent');
        assert(sameExtensionVerifierKnowledge(undefined, empty));
        assert(sameExtensionVerifierKnowledge(empty, read(['coding', 'testing'])), 'a newly relevant phase without any knowledge adds no recheck');
        const plugin = putPlugin(root, 'engineering', { extensionDir: 'custom/extensions', declaration: { bindings: {
          guide: { at: FEATURE_AUTHOR_AT, phase: 'coding', kind: 'knowledge', ref: 'guide.md', enabled_by_default: false },
          device: { at: FEATURE_AUTHOR_AT, phase: 'testing', kind: 'knowledge', ref: 'device.md' },
          project: { at: 'project.entry@1', kind: 'knowledge', ref: 'common.md' },
          design: { at: 'component-design.before_discovery@1', kind: 'knowledge', ref: 'design.md' },
          secret: { at: FEATURE_AUTHOR_AT, phase: 'coding', kind: 'knowledge', ref: '.env' },
          story: { at: 'request.delivery@1', purpose: 'review', kind: 'knowledge', ref: 'story.md' },
        } }, files: { 'guide.md': 'approved rule E1', 'device.md': 'device rule', 'common.md': 'public terms',
          'design.md': 'design rule', '.env': 'fictional hidden token', 'story.md': 'writer-only material' } });
        const hostManifest = path.join(root, 'custom/extensions/manifest.yaml');
        const select = (binding: string, enabled: boolean) => {
          const manifest = YAML.parse(fs.readFileSync(hostManifest, 'utf8'));
          manifest.plugins.engineering.bindings[binding] = enabled;
          write(hostManifest, YAML.stringify(manifest));
        };
        const current = read();
        assert.equal(current.host_manifest, 'custom/extensions/manifest.yaml');
        assert.deepEqual(current.bindings.map(row => row.id), ['design', 'guide', 'project', 'secret']);
        assert.deepEqual(extensionVerifierKnowledgeFiles(current), ['custom/extensions/engineering/common.md', 'custom/extensions/engineering/design.md']);
        assert.equal(current.bindings.find(row => row.id === 'secret')?.enabled, false);
        assert(!JSON.stringify(current).includes('.env') && !JSON.stringify(current).includes('fictional hidden token'));
        assert(!sameExtensionVerifierKnowledge(empty, current));
        select('story', false);
        assert(sameExtensionVerifierKnowledge(current, read()), 'unrelated selected Story knowledge cannot invalidate engineering judgment');
        select('guide', true);
        const enabled = read();
        assert(!sameExtensionVerifierKnowledge(current, enabled), 'actual activation despite unchanged guide bytes invalidates the prior selection');
        const guide = enabled.bindings.find(row => row.id === 'guide');
        assert.equal(guide?.resource_sha256, createHash('sha256').update('approved rule E1').digest('hex'));
        assert.equal(guide?.version, '1.0.0');
        write(path.join(plugin, 'guide.md'), 'approved rule E2');
        assert(!sameExtensionVerifierKnowledge(enabled, read()));
        write(path.join(plugin, 'guide.md'), 'approved rule E1');
        select('guide', false);
        assert(sameExtensionVerifierKnowledge(current, read()));
        assert(!sameExtensionVerifierKnowledge(enabled, read()), 'physical knowledge remains but its actual selected state changed');
        select('guide', true);
        fs.unlinkSync(path.join(plugin, 'guide.md'));
        const unavailable = read();
        assert.equal(unavailable.bindings.find(row => row.id === 'guide')?.selected, true);
        assert.equal(unavailable.bindings.find(row => row.id === 'guide')?.enabled, false);
        assert(!sameExtensionVerifierKnowledge(enabled, unavailable));
        assert.equal(readSignedExtensionVerifierKnowledge([{ extension_verifier_knowledge: current }]), current);
        assert.throws(() => readSignedExtensionVerifierKnowledge([{ extension_verifier_knowledge: {} }]));
        write(hostManifest, 'invalid yaml [');
        assert.equal(read().host_status, 'unreadable');
        assert(!sameExtensionVerifierKnowledge(empty, read()));
      } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    name: '两处知识清单各自签发原件，缺口互不遮蔽，条款换版、扩大启用或消失都触发重核',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-knowledge-indexes-'));
      const base = 'doc/extensions/engineering/';
      try {
        const index = (...entries: Array<[string, boolean]>) => YAML.stringify({ entries: entries.map(([file, enabled]) => ({ id: 'R1', path: file, enabled })) });
        const plugin = putPlugin(root, 'engineering', { declaration: { bindings: {
          entry: { at: 'project.entry@1', kind: 'knowledge', ref: 'protocol.md',
            indexes: [{ path: 'adapters/manifest.yaml' }, { path: 'knowledge/manifest.yaml', optional: true }] },
        } }, files: { 'protocol.md': '# find', 'adapters/facts.md': '# company R1', 'adapters/later.md': '# company R2',
          'adapters/manifest.yaml': index(['facts.md', true], ['later.md', false]) } });
        const read = () => readExtensionVerifierKnowledge(root, FRAMEWORK_ROOT, ['coding']);
        const indexes = () => read().bindings[0].indexes!;
        const fresh = read();
        assert(validExtensionVerifierKnowledge(fresh));
        assert.deepEqual(fresh.bindings[0].indexes!.map(item => item.status), ['ready', 'absent']);
        assert(!('reason' in fresh.bindings[0].indexes![1]));

        write(path.join(plugin, 'knowledge/facts.md'), '# project R1');
        write(path.join(plugin, 'knowledge/manifest.yaml'), index(['facts.md', true]));
        const both = read();
        assert(!sameExtensionVerifierKnowledge(fresh, both));
        const rows = (issued: typeof fresh | undefined, current: typeof fresh) => extensionVerifierKnowledgeChanges(issued, current)?.map(row => [row.change, row.path]);
        assert.deepEqual(rows(fresh, both), [['added', base + 'knowledge/facts.md'], ['changed', base + 'knowledge/manifest.yaml']]);
        assert.deepEqual(rows(both, both), []);
        assert.equal(rows(undefined, both)?.length, 5, '原结论没有签过知识时全部现行条目都是新增');
        const version = structuredClone(both);
        version.bindings[0].version = '9.0.0';
        assert.deepEqual(extensionVerifierKnowledgeChanges(both, version), [{ source: 'engineering:entry', path: base + 'protocol.md', change: 'changed',
          before: { version: '1.0.0' }, after: { version: '9.0.0' } }], '正文未变的换版也要逐项交代');
        assert.equal(extensionVerifierKnowledgeChanges(both, { ...both, host_status: 'unreadable' }), undefined, '读不全时不给差异，保留整体重核');
        const { rules, indexes: navigation } = extensionVerifierKnowledgeOriginals(both);
        assert.deepEqual([...rules.keys()], [base + 'protocol.md', base + 'adapters/facts.md', base + 'knowledge/facts.md'], '同号条目按来源文件区分');
        assert.deepEqual([...navigation.keys()], [base + 'adapters/manifest.yaml', base + 'knowledge/manifest.yaml']);
        assert.deepEqual(extensionVerifierKnowledgeFiles(both), [...rules.keys(), ...navigation.keys()].sort());
        assert(!JSON.stringify(both).includes('# project R1'), '只签身份，正文按需取');
        assert(renderExtensionVerifierKnowledge(both).includes(base + 'knowledge/facts.md'));
        const routes = renderExtensionKnowledgeRoutes(loadInstanceExtensions(root), root);
        assert(routes.includes(base + 'knowledge/manifest.yaml') && !routes.includes('facts.md'), '主入口只给找法');

        write(path.join(plugin, 'adapters/facts.md'), '# company R1 revised');
        assert(!sameExtensionVerifierKnowledge(both, read()), '同路径换版');
        write(path.join(plugin, 'adapters/facts.md'), '# company R1');
        assert(sameExtensionVerifierKnowledge(both, read()));
        write(path.join(plugin, 'adapters/manifest.yaml'), index(['facts.md', true], ['later.md', true]));
        assert(!sameExtensionVerifierKnowledge(both, read()), '此前未启用的条款扩大适用');

        write(path.join(plugin, 'adapters/manifest.yaml'), index(['facts.md', true], ['.env', true], ['gone.md', true]));
        write(path.join(plugin, 'adapters/.env'), 'fictional hidden token');
        const partial = read();
        assert.deepEqual(partial.bindings[0].indexes![0].entries.map(entry => [entry.path, !!entry.sha256, !!entry.reason]),
          [[base + 'adapters/facts.md', true, false], [base + 'adapters/.env', false, true], [base + 'adapters/gone.md', false, true]]);
        assert(!extensionVerifierKnowledgeFiles(partial).some(file => file.endsWith('.env')));

        fs.rmSync(path.join(plugin, 'knowledge/manifest.yaml'));
        assert.match(indexes()[1].reason!, /同目录仍有项目原件/);
        assert.equal(indexes()[0].entries[0].sha256, createHash('sha256').update('# company R1').digest('hex'));
        fs.rmSync(path.join(plugin, 'protocol.md'));
        const lost = read();
        assert.equal(lost.bindings[0].enabled, false);
        assert(extensionVerifierKnowledgeFiles(lost).includes(base + 'adapters/facts.md'), '规约入口丢失不遮蔽已签条目');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    name: 'Feature 阶段仅接收自己时点的知识，项目入口独立',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-knowledge-'));
      try {
        putPlugin(root, 'runtime', { declaration: { bindings: {
          coding: { at: FEATURE_AUTHOR_AT, phase: 'coding', kind: 'knowledge', ref: 'knowledge/coding.md' },
          review: { at: FEATURE_AUTHOR_AT, phase: 'review', kind: 'knowledge', ref: 'knowledge/review.md' },
          project: { at: 'project.entry@1', kind: 'knowledge', ref: 'knowledge/project.md' },
          policy: { at: 'request.delivery@1', purpose: 'rule', kind: 'action', ref: 'policy.mjs' },
          story: { at: 'request.delivery@1', purpose: 'author', kind: 'knowledge', ref: 'story.md', document: 'AR/story.md',
            publication_before_construction: true, write_paths: [{ path: 'AR/figures', match: 'directory', purpose: '本地图' }] },
          tool: { at: 'request.delivery@1', purpose: 'tool', kind: 'action', ref: 'tool.mjs' },
          validator: { at: 'request.delivery@1', purpose: 'check', kind: 'action', ref: 'validate.mjs', validation_inputs: ['checks.md'] },
          reader: { at: 'request.delivery@1', purpose: 'review', kind: 'knowledge', ref: 'reader.md' },
        } }, files: { 'knowledge/coding.md': '# coding', 'knowledge/review.md': '# review', 'knowledge/project.md': '# project',
          'policy.mjs': 'export default () => ({status:"success"})', 'story.md': '# story', 'reader.md': '# reader',
          'tool.mjs': 'export default () => ({status:"success"})', 'validate.mjs': 'export default () => ({status:"success"})', 'checks.md': '# checks' } });
        const bundle = loadInstanceExtensions(root);
        assert.deepStrictEqual(bundle.errors, []);
        const coding = renderExtensionPhaseInputs(bundle, 'coding', root);
        const review = renderExtensionPhaseInputs(bundle, 'review', root);
        assert(coding.includes('coding.md') && !coding.includes('review.md') && !coding.includes('project.md'));
        assert(review.includes('review.md') && !review.includes('coding.md') && !review.includes('project.md'));
        assert(!coding.includes('story.md') && !coding.includes('policy.mjs') && !review.includes('reader.md') && !review.includes('tool.mjs'));
        assert(![coding, review].some(prompt => prompt.includes('validate.mjs') || prompt.includes('checks.md')));
        assert.strictEqual(renderExtensionPhaseInputs(bundle, 'catalog', root), '');
        assert.deepStrictEqual(checkExtensionBindingProduces({ bundle, projectRoot: root, phase: 'coding', at: FEATURE_AUTHOR_AT }), []);
        const story = inspectInstanceExtensions(root, FRAMEWORK_ROOT).rows.find(row => row.bindingId === 'story');
        assert.strictEqual(story?.document, 'AR/story.md');
        assert.deepStrictEqual(story?.writePaths, [{ path: 'AR/figures', match: 'directory', purpose: '本地图', delivery: 'local' }]);
        const validator = inspectInstanceExtensions(root, FRAMEWORK_ROOT).rows.find(row => row.bindingId === 'validator');
        assert.strictEqual(validator?.type, 'design_action');
        assert.strictEqual(validator.state, 'scheduled');
        assert.deepStrictEqual(validator.validationInputs, ['checks.md']);
        assert.strictEqual(bundle.bindings.find(binding => binding.id === 'story')?.publicationBeforeConstruction, true);
        const manifestFile = path.join(root, 'doc/extensions/runtime/manifest.yaml');
        const malformed = YAML.parse(fs.readFileSync(manifestFile, 'utf8'));
        malformed.bindings.story.publication_before_construction = 'true';
        malformed.bindings.reader.publication_before_construction = true;
        write(manifestFile, YAML.stringify(malformed));
        const invalid = loadInstanceExtensions(root);
        assert.match(invalid.bindings.find(binding => binding.id === 'story')?.issue ?? '', /须为布尔值/);
        assert.match(invalid.bindings.find(binding => binding.id === 'reader')?.issue ?? '', /仅交付用途 author/);
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    name: 'M7 usage 仅人读：未知 artifact 按普通 produces，不冒充 seam consumer/validator',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-m7-honesty-'));
      const output = path.join(root, 'doc/requirements/not-a-seam.json');
      write(output, '{}\n');
      manifest(root, [
        '    claimed-m7:', '      tool: story.fetch', '      required: true',
        '      produces: [doc/requirements/not-a-seam.json]',
        '      usage: produces requirement-source-materialization@1 before /component-design',
      ].join('\n'), [['coding', FEATURE_AUTHOR_AT, 'claimed-m7']]);
      const bundle = loadInstanceExtensions(root);
      const checks = checkExtensionBindingProduces({ bundle, projectRoot: root, phase: 'coding', at: FEATURE_AUTHOR_AT });
      assert(checks.length === 1 && checks[0].status === 'PASS' && !checks[0].description.includes('requirement-source-materialization'));
      const inspection = inspectInstanceExtensions(root, FRAMEWORK_ROOT);
      const row = inspection.rows.find(item => item.type === 'mcp_action');
      assert(row && !row.consumer.includes('/component-design') && row.consumer === 'manifest 声明的下游', JSON.stringify(row));
      const explicit = checkMaterializationOnly(root, 'ledger-app-blueprint', output);
      assert(explicit.issues.some(item => item.id === 'materialization_schema_invalid' || item.id === 'materialization_artifact_invalid'));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: '随包 extension M7 manifest 过 loader，并由真实 artifact 派生两条 seam consumer',
    run: () => {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-m7-sample-'));
      const root = path.join(temp, 'project');
      fs.cpSync(BLUEPRINT_FIXTURE, root, { recursive: true });
      const sample = YAML.parse(fs.readFileSync(path.join(SAMPLES, 'extension-m7-manifest.yaml'), 'utf8'));
      putPlugin(root, sample.name, { declaration: sample, files: { 'skills/requirement-input/SKILL.md': '# Requirement input' } });
      fs.mkdirSync(path.join(root, 'doc/requirements'), { recursive: true });
      fs.mkdirSync(path.join(root, 'doc/reviews'), { recursive: true });
      fs.copyFileSync(path.join(SAMPLES, 'requirement-source-materialization.valid.json'), path.join(root, 'doc/requirements/ledger.materialization.json'));
      fs.copyFileSync(path.join(SAMPLES, 'blueprint-review-feedback.valid.json'), path.join(root, 'doc/reviews/ledger.feedback.json'));
      const bundle = loadInstanceExtensions(root);
      assert(bundle.errors.length === 0, JSON.stringify(bundle.errors));
      assert(Object.keys(bundle.plugins[sample.name].mcpActions).length === 2, JSON.stringify(bundle.errors));
      const inspection = inspectInstanceExtensions(root, FRAMEWORK_ROOT);
      assert(inspection.rows.some(row => row.consumer.includes('requirement-source-materialization seam')), 'materialization consumer');
      assert(inspection.rows.some(row => row.consumer.includes('blueprint-review-feedback seam')), 'feedback consumer');
      fs.rmSync(temp, { recursive: true, force: true });
    },
  },
  {
    name: '真实作者动作的 required/optional 产物按缺失级别报告',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-produces-'));
      manifest(root, [
        '    required-action:', '      tool: host.required', '      required: true', '      severity: BLOCKER',
        '      produces: [doc/required.json]', '      usage: required', '    optional-action:',
        '      tool: host.optional', '      required: false', '      produces: [doc/optional.json]', '      usage: optional',
      ].join('\n'), [['coding', FEATURE_AUTHOR_AT, 'required-action'], ['coding', FEATURE_AUTHOR_AT, 'optional-action']]);
      const bundle = loadInstanceExtensions(root);
      const before = checkExtensionBindingProduces({ bundle, projectRoot: root, phase: 'coding', at: FEATURE_AUTHOR_AT });
      assert(before.some(item => item.status === 'FAIL' && item.severity === 'BLOCKER'));
      assert(before.some(item => item.status === 'SKIP' && item.severity === 'MINOR'));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'M7 materialization produces 复用既有校验：PASS 后改坏 source_sha256 即 FAIL',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-materialization-'));
      fs.mkdirSync(path.join(root, 'requirements'), { recursive: true });
      fs.copyFileSync(path.join(BLUEPRINT_FIXTURE, 'requirements', 'ledger.md'), path.join(root, 'requirements', 'ledger.md'));
      const output = path.join(root, 'doc/requirements/ledger.materialization.json');
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.copyFileSync(path.join(SAMPLES, 'requirement-source-materialization.valid.json'), output);
      manifest(root, [
        '    materialize-story:', '      tool: story.fetch', '      required: true',
        '      produces: [doc/requirements/ledger.materialization.json]', '      usage: component design 前拉料',
      ].join('\n'), [['coding', FEATURE_AUTHOR_AT, 'materialize-story']]);
      const bundle = loadInstanceExtensions(root);
      const pass = checkExtensionBindingProduces({ bundle, projectRoot: root, phase: 'coding', at: FEATURE_AUTHOR_AT });
      assert(pass.length === 1 && pass[0].status === 'PASS', pass[0]?.details);
      const inspection = inspectInstanceExtensions(root, FRAMEWORK_ROOT);
      assert(inspection.rows.some(row => row.consumer.includes('/component-design') && row.consumer.includes('requirement-source-materialization')));
      const bad = JSON.parse(fs.readFileSync(output, 'utf8'));
      bad.items[0].source_sha256 = `sha256:${'0'.repeat(64)}`;
      write(output, JSON.stringify(bad, null, 2));
      const fail = checkExtensionBindingProduces({ bundle, projectRoot: root, phase: 'coding', at: FEATURE_AUTHOR_AT });
      assert(fail[0].status === 'FAIL' && fail[0].details?.includes('materialization_source_hash_mismatch'));
      fs.rmSync(root, { recursive: true, force: true });
    },
  },
  {
    name: 'M7 feedback produces 复用既有校验：PASS 后移除 authority 即 FAIL',
    run: () => {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-feedback-'));
      const root = path.join(temp, 'project');
      fs.cpSync(BLUEPRINT_FIXTURE, root, { recursive: true });
      const output = path.join(root, 'doc/reviews/ledger.feedback.json');
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.copyFileSync(path.join(SAMPLES, 'blueprint-review-feedback.valid.json'), output);
      manifest(root, [
        '    submit-feedback:', '      tool: story.feedback', '      required: true',
        '      produces: [doc/reviews/ledger.feedback.json]', '      usage: 评审反馈回灌',
      ].join('\n'), [['review', FEATURE_AUTHOR_AT, 'submit-feedback']]);
      const bundle = loadInstanceExtensions(root);
      const pass = checkExtensionBindingProduces({ bundle, projectRoot: root, phase: 'review', at: FEATURE_AUTHOR_AT });
      assert(pass.length === 1 && pass[0].status === 'PASS', pass[0]?.details);
      const bad = JSON.parse(fs.readFileSync(output, 'utf8'));
      delete bad.items.find((item: { kind: string }) => item.kind === 'authoritative_ruling').authority;
      write(output, JSON.stringify(bad, null, 2));
      const fail = checkExtensionBindingProduces({ bundle, projectRoot: root, phase: 'review', at: FEATURE_AUTHOR_AT });
      assert(fail[0].status === 'FAIL' && fail[0].details?.includes('review_feedback_authority_insufficient'));
      fs.rmSync(temp, { recursive: true, force: true });
    },
  },
  {
    name: '同一文件的多条绑定合并为单个知识输入，同时保留 verifier 原文与清单指纹',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-phase-knowledge-'));
      try {
        const binding = { at: FEATURE_AUTHOR_AT, phase: 'coding', kind: 'knowledge', ref: 'knowledge/coding.md' };
        putPlugin(root, 'runtime', { declaration: { bindings: { one: binding, two: binding } }, files: { 'knowledge/coding.md': '# coding' } });
        const bundle = loadInstanceExtensions(root);
        assert.deepStrictEqual(bundle.errors, []);
        const knowledge = assembleKnowledge({ projectRoot: root, frameworkRoot: FRAMEWORK_ROOT,
          subject: 'feature', role: 'author', phase: 'coding', extensionBundle: bundle });
        const entry = knowledge.entries.filter(item => item.kind === 'extension');
        assert.strictEqual(entry.length, 1);
        assert.strictEqual(entry[0].content, '# coding');
        assert.deepStrictEqual(phaseExtensionMaterialFiles(bundle, root, 'coding'), [
          'doc/extensions/manifest.yaml', 'doc/extensions/runtime/knowledge/coding.md', 'doc/extensions/runtime/manifest.yaml',
        ]);
        assert.deepStrictEqual(phaseExtensionMaterialFiles(bundle, root, 'catalog'), []);
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
];

export function runAll(): UnitCaseResult[] {
  return cases.map(item => {
    const endUnitCase = beginUnitCase(item.name);
    if (!endUnitCase) return discoveryResult(item.name);
    try { item.run(); return { name: item.name, ok: true }; }
    catch (error) { return { name: item.name, ok: false, error: (error as Error).stack }; } finally { endUnitCase(); }
  });
}
