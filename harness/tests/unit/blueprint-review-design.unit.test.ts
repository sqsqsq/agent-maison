import { runUnitCases } from '../utils/unit-cases';
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as YAML from 'yaml';
import { createBlueprintReviewDesignFixture } from '../fixtures/blueprint-review-design';
import { asRecord, asRecords, asStrings, BlueprintRecord } from '../../scripts/utils/component-blueprint-model';
import { loadCanonicalBlueprint, sha256Bytes } from '../../scripts/utils/component-blueprint-path';
import { loadCanonicalChangeUnit, asChangeUnitArtifact, createChangeUnitRef } from '../../scripts/utils/change-unit-path';
import { collectBlueprintReviewInputs } from '../../scripts/utils/blueprint-review-inputs';
import { renderBlueprintReviewMarkdown } from '../../scripts/utils/blueprint-review-projection';
import { loadBlueprintReviewSource, blueprintReviewDifferences, materializeBlueprintReview } from '../../scripts/utils/blueprint-review-materialization';
import { deriveBlueprintSkillInput, materializeBlueprintSkillInputs, selectBlueprintSkillContent, checkAuthoritativeContentAligned } from '../../scripts/utils/blueprint-skill-projection';
import { deriveDesignPreparationReadiness } from '../../scripts/utils/change-unit-design-preparation';
import { diagnoseBlueprintPresentationShape, validateComponentBlueprint } from '../../scripts/utils/component-blueprint-validator';
import { validateChangeUnit } from '../../scripts/utils/change-unit-validator';
import { validateCrossViewRelations } from '../../scripts/utils/blueprint-cross-view';
import { generateMermaidViewGraph, validateGeneratedBlueprintGraphs } from '../../scripts/utils/blueprint-graph-generator';
import { identityNeutralDigest } from '../../scripts/utils/identity-neutral-digest';
import { evaluateAcceptanceFlowStructure } from '../../scripts/utils/p0-semantic-gates';
import { featureFilePath } from '../../config';
import { SpecLoader } from '../../scripts/utils/spec-loader';
import { evaluateComponentClosure } from '../../scripts/utils/component-closure-validator';
import type { CheckContext, AcceptanceSpec } from '../../scripts/utils/types';
import { resolveIndependentDesignOwnership } from '../../scripts/utils/independent-request-observations';

const frameworkRoot = path.resolve(__dirname, '../../..');
type Fixture = ReturnType<typeof createBlueprintReviewDesignFixture>;
function blueprint(f: Fixture): BlueprintRecord { return loadCanonicalBlueprint(f.root, 'ledger-app-blueprint').blueprint; }
function target(bp: BlueprintRecord, id: string): BlueprintRecord { return asRecords(bp.design_views).flatMap(v => [...asRecords(v.nodes), ...asRecords(v.runtime_data_flows)]).find(n => n.node_id === id || n.flow_id === id)!; }
function update(f: Fixture, mutate: (bp: BlueprintRecord) => void, bind = true): void { const bp = blueprint(f); mutate(bp); fs.writeFileSync(f.blueprintFile, YAML.stringify(bp)); if (bind) f.bind(); }
function render(f: Fixture): string { return loadBlueprintReviewSource(f.root, 'ledger-app-blueprint').markdown; }
const cases: Array<{ name: string; run(f: Fixture): void }> = [
  { name: 'focused independent comparison retains the other actual CU assignment and rechecks current design refs', run(f) {
    const bp = blueprint(f);
    const units = ['ledger-refresh', 'ledger-report'].map(id => asChangeUnitArtifact(loadCanonicalChangeUnit(f.root, 'ledger-app-blueprint', id).changeUnit));
    const firstAddress = units[0]!.design_refs.find(ref => ref.target.kind === 'node' && ref.target.view_id === 'development')!.target.id;
    const earlier = [
      { expectation: 0, design_ref: `view:development/node:${firstAddress}`, owner: { change_unit_id: 'ledger-refresh' } },
      { expectation: 1, design_ref: 'view:development/node:ledger-report-module', owner: { change_unit_id: 'ledger-report' } },
    ];
    const current = [{ ...earlier[1] }];
    assert.deepEqual(resolveIndependentDesignOwnership(2, bp, units, [current, earlier]).map(row => row.owner),
      [{ change_unit_id: 'ledger-refresh' }, { change_unit_id: 'ledger-report' }]);
    units[0]!.design_refs = units[0]!.design_refs.filter(ref => ref.target.id !== firstAddress);
    assert.deepEqual(resolveIndependentDesignOwnership(2, bp, units, [current, earlier]).map(row => row.owner),
      ['unassigned', { change_unit_id: 'ledger-report' }]);
  } },
  { name: 'eight chapters separate first-screen decisions and attention, show current original links and only valid formal CUs', run(f) {
    update(f, bp => {
      asRecord(bp.decisions_and_gaps)!.gaps = [{ gap_id: 'future-sync', label: '未来多进程同步', status: 'open_decision',
        needed_by: 'future-ledger-sync', owner: 'ledger-team', unlock_condition: '第二个进程明确消费已提交账目。' }];
      const choices = asRecords(asRecord(bp.decisions_and_gaps)!.decisions);
      choices.push({ decision_id: 'term-ledger', kind: 'terminology_mapping', term: '记账', canonical_module: 'ledger', extraction_method: 'headless_assumed' });
      asRecord(bp.decisions_and_gaps)!.decisions = choices;
    });
    const document = render(f);
    assert.deepStrictEqual([...document.matchAll(/^## (.+)$/gm)].map(match => match[1]), [
      '1 一页看懂', '2 用户怎么走（场景）', '3 谁负责什么（逻辑）', '4 跑起来是什么顺序（运行）',
      '5 代码落在哪（开发）', '6 装在哪、跑在哪（部署）', '7 怎么拆着做', '8 怎么算做完',
    ]);
    const intro = document.split('## 2 ')[0];
    assert.match(intro, /### 需要决定[\s\S]*未来多进程同步[\s\S]*future-ledger-sync/);
    assert.match(intro, /### 需要关注[\s\S]*核对 decision:seam-shape 的取舍[\s\S]*术语假定 · 记账/);
    const logical = document.split('## 3 ')[1].split('## 4 ')[0];
    assert.match(logical, /直接使用账目 Repository[\s\S]*提交与显示顺序不可统一/);
    assert.equal(document.split('提交与显示顺序不可统一').length - 1, 1);
    assert.match(document, /待定问题及解锁条件[\s\S]*第二个进程明确消费已提交账目/);
    const original = document.match(/\[打开设计原件\]\(([^)]+)\)/)![1];
    assert.equal(path.resolve(path.dirname(f.blueprintFile), decodeURIComponent(original)), f.blueprintFile);
    assert(!document.includes('独立质询原件'));
    assert(!document.includes(f.questioning.items[0].question));
    fs.unlinkSync(f.questioningPath);
    assert.equal(render(f), document);
    assert.doesNotMatch(document, /技术与追溯参考|#design-[a-f0-9]+|尚未拆分|评审说明需更新/);
    const withoutUnits = renderBlueprintReviewMarkdown(blueprint(f), 'sha256:no-units');
    assert.match(withoutUnits, /## 7 怎么拆着做\n\n蓝图未列出独立交付单元。\n\n## 8 怎么算做完/);
  } },
  { name: 'review tables omit only wholly empty optional columns and retain partial values and source links', run(f) {
    const chapter = (document: string, heading: string) => document.split(`### ${heading}\n`)[1]!.split(/^#{2,3} /m)[0]!;
    const bindings = (bp: BlueprintRecord) => asRecords(asRecord(target(bp, 'ledger-refresh-flow').use_cases)!.use_cases)[0]!;
    update(f, bp => {
      bindings(bp).ui_bindings = [
        { ui: 'LedgerPage', role: 'entry', user_actions: [{ trigger: '提交账目', calls: 'LedgerRepository.commit' }] },
        { ui: 'LedgerReportPanel', role: 'passive' },
      ];
    });
    const empty = render(f);
    assert(chapter(empty, '结果与恢复').includes('| 触发情形 | 用户看到什么 | 依据 |'));
    assert(chapter(empty, '界面与入口').includes('| 界面 | 用途 | 触发动作 |'));
    assert(!chapter(empty, '结果与恢复').includes('接下来能做什么'));
    assert(!chapter(empty, '界面与入口').includes('| 进入条件 |') && !chapter(empty, '界面与入口').includes('| 去向 |'));

    update(f, bp => {
      Object.assign(asRecords(bindings(bp).ui_bindings)[0]!, { entry_condition: ' ', preconditions: ['当前账号已登录'] });
      const recovery = asRecord(target(bp, 'ledger-refresh-flow').failure_recovery)!;
      recovery.persistence_failure = { retry: ' ', next_action: '返回账页后重新提交' };
    });
    const withEntry = render(f);
    assert(chapter(withEntry, '界面与入口').includes('| 界面 | 用途 | 触发动作 | 进入条件 |'));
    assert.match(chapter(withEntry, '界面与入口'), /\]\(\.\/component-blueprint\.yaml#L\d+\) \| [^|\n]* \| [^|\n]* \| 当前账号已登录 \|/);
    assert(!chapter(withEntry, '界面与入口').includes('| 去向 |'));
    const recovery = chapter(withEntry, '结果与恢复');
    assert(recovery.includes('| 接下来能做什么 | 依据 |'));
    assert.match(recovery, /\| 账目提交、发布与恢复 · 写入失败 \|  \| 返回账页后重新提交 \| \[恢复 · [^\]]+\]\(\.\/component-blueprint\.yaml#L\d+\) \|/);
    assert.match(recovery, /\| 账目提交、发布与恢复 · 订阅失败 \| [^|\n]+ \|  \| \[恢复 ·/);

    update(f, bp => {
      const item = asRecords(bindings(bp).ui_bindings)[0]!;
      item.preconditions = [' ', '\t'];
      item.destination = ' ';
      item.next = '回到账页';
    });
    const withDestination = chapter(render(f), '界面与入口');
    assert(withDestination.includes('| 界面 | 用途 | 触发动作 | 去向 |'));
    assert(withDestination.includes('| 回到账页 |') && !withDestination.includes('| 进入条件 |'));
  } },
  { name: 'readable decision titles preserve conditions, choices and reasons in their own columns', run(f) {
    update(f, bp => {
      const design = asRecord(bp.decisions_and_gaps)!;
      design.gaps = [
        { gap_id: 'gap.future-card-detail', status: 'open_decision', needed_by: 'card-detail', unlock_condition: '银行卡详情需求准入后确认结果页去向。' },
        { gap_id: 'gap.contacts-unknown', status: 'unknown', needed_by: 'future-customer-service' },
      ];
      design.decisions = [...asRecords(design.decisions),
        { decision_id: 'decision.write-timing', view_id: 'runtime', resolution: '验证码提交时写入数据库。', rationale: '结果页须等写入返回。' },
        { decision_id: 'decision.storage', view_id: 'logical', conclusion: '账目仍只在应用沙箱保存。', rationale: '账目仍只在应用沙箱保存。',
          alternatives: [{ option: '跨应用共享储存', rejected_reason: '超出本次范围' }] },
        { decision_id: 'decision.only-choice', view_id: 'logical', conclusion: '按月统计只读已提交账目。', alternatives: [{ option: '读取临时快照' }] },
        { decision_id: 'decision.only-reason', view_id: 'deployment', rationale: '账页运行在现有应用进程。', alternatives: [{ option: '另启进程' }] },
        { decision_id: 'decision.unlabeled', view_id: 'development', alternatives: [{ option: '后续评估共享实现' }] },
        { decision_id: 'asset-report', kind: 'component_asset_selection', target_ref: 'view:development/node:ledger-report-module',
          asset_resolution: 'custom', rationale: '现有索引没有匹配的报表实现。' },
      ];
      const reportNode = target(bp, 'ledger-report-module');
      delete reportNode.label;
      delete reportNode.name;
      delete reportNode.title;
      asRecord(bp.review_summary)!.must_review = [
        '复核提交和写入的顺序（见 decision.write-timing）',
        '复核本地存储（见 decision.storage）',
        'decision:decision.write-timing',
      ];
    });
    const document = render(f);
    const intro = document.split('## 2 ')[0]!;
    const shownDecisions = intro.split('### 需要关注')[0]! + document.slice(intro.length);
    const withoutTitles = shownDecisions.replace(/ "[^"\n]*"\)/g, ')');
    for (const id of ['gap.future-card-detail', 'gap.contacts-unknown', 'decision.write-timing', 'decision.storage', 'decision.only-choice',
      'decision.only-reason', 'decision.unlabeled', 'ledger-page-custom', 'asset-report']) {
      const sameLine = document.split('\n').some(line => line.includes(` "${id}")`) && /#L\d+ /.test(line));
      assert(sameLine && !withoutTitles.includes(id), id);
    }
    assert(intro.includes('[银行卡详情需求准入后确认结果页去向。]') && intro.includes('[待决定事项]'));
    assert(intro.includes('复核提交和写入的顺序（见 decision.write-timing）'));
    assert(intro.includes('复核本地存储（见 decision.storage）'));
    assert(!document.includes('#### 账目仍只在应用沙箱保存。'));
    const runtime = document.split('## 4 ')[1]!.split('## 5 ')[0]!;
    assert(runtime.includes('#### 验证码提交时写入数据库。\n\n结果页须等写入返回。'));
    assert.match(document, /\[账目仍只在应用沙箱保存。\]\(\.\/component-blueprint\.yaml#L\d+ "decision.storage"\) \| 账目仍只在应用沙箱保存。 \|/);
    assert.match(document, /\[按月统计只读已提交账目。\]\(\.\/component-blueprint\.yaml#L\d+ "decision.only-choice"\) \| 按月统计只读已提交账目。 \|/);
    assert.match(document, /\[账页运行在现有应用进程。\]\(\.\/component-blueprint\.yaml#L\d+ "decision.only-reason"\) \| 账页运行在现有应用进程。 \|/);
    assert.match(document, /\[设计取舍\]\(\.\/component-blueprint\.yaml#L\d+ "decision.unlabeled"\)/);
    assert.match(document, /\[账目刷新模块\]\(\.\/component-blueprint\.yaml#L\d+ "ledger-page-custom"\)/);
    assert.match(document, /\[ledger-report-module\]\(\.\/component-blueprint\.yaml#L\d+ "asset-report"\) \| 自定义实现 \|  \| 现有索引没有匹配的报表实现。 \|/);
    const pending = document.split('### 待定问题及解锁条件')[1]!;
    assert(pending.includes('| 解锁条件 |'));
    assert.match(pending, /\[待决定事项\]\(\.\/component-blueprint\.yaml#L\d+ "gap.future-card-detail"\) \| 待决 \| card-detail \|  \| 银行卡详情需求准入后确认结果页去向。 \|/);
  } },
  { name: 'authored graphs follow declared chapter order, preserve branches and groups, and put bad graph source at its original outlet', run(f) {
    update(f, bp => {
      const graphs = asRecords(bp.generated_graphs);
      bp.derived_results = [];
      delete graphs[0].label;
      graphs.push({ ...graphs[0], graph_id: 'broken-runtime', source_view_id: 'runtime', label: '坏图落在运行章', content: 'flowchart TD\nsubgraph MissingEnd\n A --> B\n',
        node_refs: ['view:runtime/flow:does-not-exist'] });
      bp.generated_graphs = graphs;
      graphs.push({ ...graphs[0], graph_id: 'manual-overview', source_view_id: 'unknown-role', label: '未知视图的图还可见', content: 'flowchart LR\n A --> B\n' });
    }, false);
    const bp = blueprint(f);
    const before = JSON.stringify(bp);
    const document = renderBlueprintReviewMarkdown(bp, 'sha256:graphs');
    const section = (start: number, end: number) => document.split(`## ${start} `)[1].split(`## ${end} `)[0];
    assert.match(section(1, 2), /未知视图的图还可见[\s\S]*没有可对应的视图（unknown-role）/);
    assert.match(section(2, 3), /看记一笔后跨消费者刷新的关系与去向[\s\S]*subgraph 账页结果[\s\S]*Submit -->\|成功\|[\s\S]*Submit -->\|失败\|/);
    assert.match(section(2, 3), /^1\. 本地有该月账目 · 选择已有月份 · 本地聚合后发布只读报表快照/m);
    assert.match(section(4, 5), /看 Repository 完成写入后怎样通知 Store 和账页。[\s\S]*sequenceDiagram[\s\S]*坏图落在运行章[\s\S]*缺少 end[\s\S]*无法落地[\s\S]*```text\nflowchart TD\nsubgraph MissingEnd/);
    assert.equal(document.split('sequenceDiagram').length - 1, 1);
    assert.equal(JSON.stringify(bp), before);
    const issues = validateGeneratedBlueprintGraphs(bp);
    assert(issues.length === 2 && issues.every(issue => issue.severity === 'WARN'), JSON.stringify(issues));
  } },
  { name: 'uses root declared modules and foreign keys, puts files and interactions in their chapters and links exact recovery rows', run(f) {
    update(f, bp => {
      Object.assign(asRecords(bp.contracts)[0], {
        module_dependencies: { WalletMain: ['AccountService', 'BankShared', 'Persistence', 'Settings', 'AccountService'] },
        table_schema: {
          database: 'wallet.db',
          tables: [
            { name: 'bank_card', primary_key: 'card_number', columns: [{ name: 'card_number', type: 'TEXT' }] },
            { name: 'card_transaction', primary_key: 'transaction_id', columns: [{ name: 'card_number', type: 'TEXT' }],
              constraints: ['FOREIGN_KEY(card_number) REFERENCES bank_card(card_number)'] },
            { name: 'other_table', columns: [{ name: 'card_number', type: 'TEXT' }] },
          ],
        },
      });
      const fileDecl = asRecord(target(bp, 'ledger-module').contracts)!;
      (fileDecl.files as string[]).push(asStrings(fileDecl.files)[0]);
      const recovery = asRecord(target(bp, 'ledger-refresh-flow').failure_recovery)!;
      Object.assign(recovery, { trigger: 'RDB 拒绝重复卡号', handling: '显示失败并保留旧卡', retry: '回到添加卡片页，重新发起' });
      const scenario = target(bp, 'add-entry-scenario');
      (scenario.path_variants as BlueprintRecord[]).push({ user_type: '唯一可选卡类型', difference: '仍可选到可用卡', next_action: '继续选卡' });
      // Distinct local IDs keep separate physical source lines.
      asRecords(asRecord(target(bp, 'ledger-report-module').acceptance)!.criteria)[0].id = 'AC-2';
    }, false);
    const document = render(f);
    assert.equal(document.split('m1 --> m2').length - 1, 1);
    assert.match(document, /m[0-9]+\["AccountService"\]/);
    assert.match(document, /\| card\\_transaction \| bank\\_card \| card\\_number → card\\_number \|/);
    assert.doesNotMatch(document, /\| other\\_table \| bank\\_card \|/);
    assert.match(document, /### 关键交互[\s\S]*\| 调用步骤 ·|\[调用步骤 ·/);
    assert.match(document, /### 结果与恢复[\s\S]*\| RDB 拒绝重复卡号 \| 显示失败并保留旧卡 \| 回到添加卡片页，重新发起 \|/);
    assert.match(document, /\| 唯一可选卡类型 \| 仍可选到可用卡 \| 继续选卡 \|/);
    assert.match(document, /### 账目刷新模块\n\n[\s\S]*<summary>[\s\S]*个文件）<\/summary>[\s\S]*LedgerFeature.ets/);
    const links = [...document.matchAll(/\[(AC-2|恢复 · [^\]]+|路径 · [^\]]+)\]\(\.\/component-blueprint\.yaml#L(\d+)\)/g)];
    const lines = fs.readFileSync(f.blueprintFile, 'utf8').split('\n');
    assert.equal(new Set(links.filter(link => link[1] === 'AC-2').map(link => link[2])).size, 2);
    for (const [, label, line] of links) assert.match(lines[Number(line) - 1],
      label === 'AC-2' ? /id: AC-2/ : label.startsWith('恢复') ? /recovery_id:/ : /user_type:/);
  } },
  { name: 'an unfinished journey arrow retains the source and falls back to declared steps', run(f) {
    const scenarios = (document: string) => document.split('## 2 ')[1]!.split('## 3 ')[0];
    const complete = scenarios(render(f));
    assert(complete.includes('```mermaid\nflowchart TD') && complete.includes('subgraph 账页结果'));
    assert(complete.includes('Submit -->|成功|') && complete.includes('Submit -->|失败|'));
    const firstStep = /^1\. 账号已登录 · 登录后打开账页 · 先读取持久快照，再建立重放订阅/m;
    assert.doesNotMatch(complete, firstStep);

    update(f, bp => { asRecords(bp.generated_graphs)[0]!.content = 'flowchart LR\nBegin -->'; }, false);
    const broken = scenarios(render(f));
    assert(broken.includes('流程图最后一条箭头缺少目标节点。'));
    assert(broken.includes('```text\nflowchart LR\nBegin -->\n```'));
    assert(!broken.includes('```mermaid\nflowchart LR\nBegin -->'));
    assert.match(broken, firstStep);
  } },
  { name: 'declared foreign keys distinguish qualified tables from their final column names', run(f) {
    const cases = [
      { table: 'bank_card', declaration: { columns: [{ name: 'card_number', references: 'bank_card.card_number' }] } },
      { table: 'wallet.bank_card', declaration: { columns: [{ name: 'card_number', references: 'wallet.bank_card.card_number' }] } },
      { table: 'wallet.bank_card', declaration: { columns: [{ name: 'card_number', references: 'wallet.bank_card(card_number)' }] } },
      { table: 'wallet.bank_card', declaration: { foreign_keys: [{ column: 'card_number', ref_table: 'wallet.bank_card', ref_column: 'card_number' }] } },
      { table: 'wallet.bank_card', declaration: { constraints: ['FOREIGN_KEY(card_number) REFERENCES wallet.bank_card(card_number)'] } },
    ];
    for (const { table, declaration } of cases) {
      update(f, bp => {
        asRecords(bp.contracts)[0]!.table_schema = { tables: [
          { name: table, primary_key: 'card_number', columns: [{ name: 'card_number' }] },
          { name: 'card_transaction', ...declaration },
          { name: 'unrelated_table', columns: [{ name: 'card_number' }] },
        ] };
      }, false);
      const markdown = render(f);
      const tableLabel = table.replace(/_/g, '\\_');
      assert(markdown.includes(`| card\\_transaction | ${tableLabel} | card\\_number → card\\_number |`), JSON.stringify(declaration));
      assert(!markdown.includes(`| unrelated\\_table | ${tableLabel} |`));
    }
  } },
  { name: 'relative details follow untouched canonical bytes, and same-source validation rejects an added fact', run(f) {
    const canonical = fs.readFileSync(f.blueprintFile, 'utf8');
    const before = render(f);
    fs.writeFileSync(f.blueprintFile, '# Canonical comment retained in line mapping\n' + canonical);
    f.bind();
    const source = loadBlueprintReviewSource(f.root, 'ledger-app-blueprint');
    const acLine = (markdown: string) => Number(markdown.match(/\[AC-2\]\(\.\/component-blueprint\.yaml#L(\d+)\)/)![1]);
    assert.equal(acLine(source.markdown), acLine(before) + 1);
    assert.deepStrictEqual(blueprintReviewDifferences(source.markdown, source), []);
    assert.equal(blueprintReviewDifferences(source.markdown.replace('所有消费者读取同一份已提交账目', '任意调用都强制自动写入'), source)[0].id, 'publication_projection_content_mismatch');
    const result = materializeBlueprintReview(f.root, 'ledger-app-blueprint');
    assert(['current', 'refreshed'].includes(result.status), JSON.stringify(result));
    assert.equal(fs.readFileSync(result.path, 'utf8'), source.markdown);
    assert.equal(fs.readFileSync(f.blueprintFile, 'utf8'), '# Canonical comment retained in line mapping\n' + canonical);
  } },
  { name: 'one rich fixture yields 4+1 detail, true shared/exclusive inheritance and read-only handoff', run(f) {
    const bp = blueprint(f); assert.deepStrictEqual(validateComponentBlueprint(bp, { projectRoot: f.root, questioning: { kind: 'draft', result: f.questioning } }).filter(i => i.severity === 'BLOCKER'), []);
    const publications = [f.feature, f.reportFeature].flatMap(feature => ['acceptance.yaml', 'contracts.yaml', 'use-cases.yaml'].map(name => featureFilePath(f.root, feature, name)));
    const publishedBytes = publications.map(file => fs.readFileSync(file));
    const ready = deriveDesignPreparationReadiness(f.root, 'ledger-app-blueprint'); assert(ready.ready, JSON.stringify(ready.perUnit));
    publications.forEach((file, index) => assert(fs.readFileSync(file).equals(publishedBytes[index]), 'readiness rewrote the original consumer publication: ' + file));
    for (const feature of [f.feature, f.reportFeature]) for (const name of ['spec.md', 'plan.md', 'spec/reports/summary.json', 'plan/reports/summary.json']) assert(!fs.existsSync(featureFilePath(f.root, feature, name)), name);
    for (const file of ['src/ledger/LedgerFeature.ets', 'src/ledger/LedgerReport.ets', 'src/ledger/LedgerShared.ets', 'test/ledger/LedgerFeature.test.ets', 'test/ledger/LedgerReport.test.ets']) assert(!fs.existsSync(path.join(f.root, file)), 'handoff generated a predicted product/test file: ' + file);
    const text = render(f);
    for (const needle of ['## 2 用户怎么走', '## 4 跑起来是什么顺序', '### 结果与恢复', '## 5 代码落在哪',
      '## 6 装在哪、跑在哪', '## 7 怎么拆着做', '## 8 怎么算做完', '账号隔离', '本地首次读取时间', '原子持久化成功后返回']) assert(text.includes(needle), needle);
    const loaded = loadCanonicalBlueprint(f.root, 'ledger-app-blueprint'); const inputs = collectBlueprintReviewInputs(f.root, loaded);
    assert.equal(inputs.sourceGaps.length, 0);
    for (const item of inputs.units) {
      assert.equal(item.digest, identityNeutralDigest(f.root, 'change-unit@1', item.unit));
      const selected = selectBlueprintSkillContent(bp, item.unit!);
      const own = item.id === 'ledger-refresh' ? '2' : '3';
      assert.deepStrictEqual(new Set(asRecords(selected.acceptance?.criteria).map(r => r.id)), new Set(['AC-1', 'AC-' + own]));
      assert((selected.contracts?.files as string[]).includes('src/ledger/LedgerShared.ets'));
      assert(!(selected.contracts?.files as string[]).includes(item.id === 'ledger-refresh' ? 'src/ledger/LedgerReport.ets' : 'src/ledger/LedgerFeature.ets'));
    }
    assert.equal(fs.readFileSync(path.join(frameworkRoot, 'docs/operations/samples/blueprint-review-projection.valid.md'), 'utf8'), text);
    for (const feature of [f.feature, f.reportFeature]) {
      const expected = deriveBlueprintSkillInput(f.root, feature, frameworkRoot, 'contracts');
      materializeBlueprintSkillInputs(f.root, feature, frameworkRoot);
      for (const [artifact, name] of [['contracts@1', 'contracts.yaml'], ['use-cases@1', 'use-cases.yaml']] as const) assert.deepStrictEqual(YAML.parse(fs.readFileSync(featureFilePath(f.root, feature, name), 'utf8')), expected.artifacts![artifact]);
      const parsed = new SpecLoader(f.root, undefined, undefined, frameworkRoot).loadFeatureSpec(feature);
      const field = parsed.contracts!.data_models.find(m => m.name === 'Amount')!.fields[0];
      assert.equal(field.description, '整数分的十进制字符串，禁止浮点金额；最大长度由获准接口定义。'); assert.equal(field.source_ref, 'contracts/ledger-api.yaml#/dtos/CreateEntryRequestV1/fields/0');
    }
  } },
  { name: 'P0 spec supplements actual UI keys from real projection, preserves authority and passes original flow gate', run(f) {
    const projected = deriveBlueprintSkillInput(f.root, f.feature, frameworkRoot, 'acceptance'); assert.equal(projected.state, 'resolved', projected.detail);
    materializeBlueprintSkillInputs(f.root, f.feature, frameworkRoot);
    const acceptance = YAML.parse(fs.readFileSync(featureFilePath(f.root, f.feature, 'acceptance.yaml'), 'utf8')) as AcceptanceSpec & BlueprintRecord;
    assert.equal(acceptance.source, (projected.value as AcceptanceSpec).source);
    const ac = acceptance.criteria.find(c => c.id === 'AC-2')! as unknown as BlueprintRecord; assert.equal(ac.linked_flow, undefined);
    const uiPath = featureFilePath(f.root, f.feature, 'ui-spec.yaml'); fs.writeFileSync(uiPath, YAML.stringify({ schema_version: '1.0', screens: [{ id: 'ledger-entry', elements: [{ id: 'submit-entry', type: 'button' }] }, { id: 'ledger-current', elements: [{ id: 'current-balance', type: 'text' }] }] }));
    const ui = YAML.parse(fs.readFileSync(uiPath, 'utf8'));
    fs.writeFileSync(path.join(f.root, 'ui-request.md'), '提交成功后账页显示新余额，重启后保持一致');
    Object.assign(ac, { linked_flow: 'ledger-submit', requirement_ref: { source_path: 'ui-request.md', snippet: '提交成功后账页显示新余额' }, checkpoint: { pre_screen: ui.screens[0].id, action: { type: 'touch', target_element_id: ui.screens[0].elements[0].id }, post_screen: ui.screens[1].id, required_element_ids: [ui.screens[1].elements[0].id] } });
    acceptance.flows = { 'ledger-submit': { screens: ui.screens.map((s: BlueprintRecord) => s.id) } };
    fs.writeFileSync(featureFilePath(f.root, f.feature, 'acceptance.yaml'), YAML.stringify(acceptance));
    const spec = new SpecLoader(f.root, undefined, undefined, frameworkRoot).loadFeatureSpec(f.feature);
    const ctx = { projectRoot: f.root, frameworkRoot, feature: f.feature, phase: 'spec', phaseRule: {}, featureSpec: spec } as CheckContext;
    const alignment = checkAuthoritativeContentAligned(ctx, 'acceptance'); assert(alignment.length > 0 && alignment.every(c => c.status === 'PASS'));
    assert(evaluateAcceptanceFlowStructure(f.root, f.feature, spec.acceptance).every(c => c.status === 'PASS'));
    spec.acceptance!.criteria.find(c => c.id === 'AC-2')!.expected_result = '允许显示未提交金额';
    assert(checkAuthoritativeContentAligned(ctx, 'acceptance').some(c => c.status === 'FAIL'));
    update(f, bp => { asRecords(asRecord(target(bp, 'ledger-module').acceptance)!.criteria).find(c => c.id === 'AC-2')!.checkpoint = { pre_screen: 'premature-ui' }; });
    const invalid = deriveBlueprintSkillInput(f.root, f.feature, frameworkRoot, 'acceptance'); assert.equal(invalid.state, 'invalid'); assert(invalid.codes?.includes('authority_acceptance_content_invalid'));
  } },
  { name: 'readiness checks declared malformed use_cases even when acceptance and contracts are absent', run(f) {
    update(f, bp => { for (const v of asRecords(bp.design_views)) for (const n of [...asRecords(v.nodes), ...asRecords(v.runtime_data_flows)]) { delete n.acceptance; delete n.contracts; }
      target(bp, 'ledger-refresh-flow').use_cases = { schema_version: '2', use_cases: [{ id: 'bad', coordinator: 'flow.run' }] }; });
    const projected = deriveBlueprintSkillInput(f.root, f.feature, frameworkRoot, 'acceptance'); assert.equal(projected.state, 'invalid'); assert(projected.codes?.includes('authority_construction_content_incomplete'), projected.detail);
    const ready = deriveDesignPreparationReadiness(f.root, 'ledger-app-blueprint'); const unit = ready.perUnit.find(u => u.changeUnitId === 'ledger-refresh')!; assert.equal(unit.verdict, 'blocked');
    assert.deepStrictEqual(unit.projectionIssues.map(i => i.kind), ['acceptance', 'contracts']);
    assert(unit.projectionIssues.every(i => i.codes?.includes('authority_construction_content_incomplete') && i.detail === projected.detail));
  } },
  { name: 'malformed field collection is diagnosed by the shared contract and remains blocked without rewriting authority', run(f) {
    update(f, bp => { asRecords(asRecord(target(bp, 'ledger-module').contracts)!.data_models)[0].fields = { malformed: true }; });
    const before = fs.readFileSync(f.blueprintFile);
    const projected = deriveBlueprintSkillInput(f.root, f.feature, frameworkRoot, 'contracts');
    assert.equal(projected.state, 'invalid'); assert(projected.codes?.includes('authority_projection_shape_invalid'));
    assert(projected.detail?.includes('$.data_models[0].fields') && projected.detail.includes('实际 object'), projected.detail);
    assert(!projected.detail?.includes('TypeError'), 'malformed artifact data must not become a checker exception');
    const ready = deriveDesignPreparationReadiness(f.root, 'ledger-app-blueprint'); const unit = ready.perUnit.find(u => u.changeUnitId === 'ledger-refresh')!;
    assert(!ready.ready && unit.verdict === 'blocked', JSON.stringify(unit));
    assert(unit.issueIds.includes('authority_projection_shape_invalid'));
    assert(unit.projectionIssues.some(issue => issue.kind === 'contracts' && issue.codes?.includes('authority_projection_shape_invalid') && issue.detail?.includes('$.data_models[0].fields')));
    assert(fs.readFileSync(f.blueprintFile).equals(before), 'diagnostics must preserve the malformed authority bytes');
  } },
  { name: 'default readiness checks canonical content while plan owns conflicting author use-cases', run(f) {
    const before = render(f); const source = loadBlueprintReviewSource(f.root, 'ledger-app-blueprint');
    fs.writeFileSync(featureFilePath(f.root, f.feature, 'use-cases.yaml'), YAML.stringify({ schema_version: '2', feature: f.feature, use_cases: [] }));
    assert.equal(render(f), before); assert.deepStrictEqual(blueprintReviewDifferences(before, loadBlueprintReviewSource(f.root, 'ledger-app-blueprint')), []);
    const ready = deriveDesignPreparationReadiness(f.root, 'ledger-app-blueprint'); const unit = ready.perUnit.find(u => u.changeUnitId === 'ledger-refresh')!; assert(ready.ready && unit.verdict !== 'blocked', JSON.stringify(unit));
    const projected = deriveBlueprintSkillInput(f.root, f.feature, frameworkRoot, 'contracts');
    assert.equal(projected.state, 'resolved', projected.detail);
    const spec = new SpecLoader(f.root, undefined, undefined, frameworkRoot).loadFeatureSpec(f.feature);
    const checks = checkAuthoritativeContentAligned({ projectRoot: f.root, frameworkRoot, feature: f.feature, phase: 'plan', phaseRule: {}, featureSpec: { ...spec, contracts: projected.value } } as CheckContext, 'contracts');
    assert(checks.some(check => check.status === 'FAIL' && check.repair_owner !== 'external'), JSON.stringify(checks));
    fs.appendFileSync(path.join(f.root, 'requirements/ledger.md'), '\n外部原文追加但尚未修订蓝图\n');
    assert.equal(render(f), before); assert.deepStrictEqual(blueprintReviewDifferences(before, loadBlueprintReviewSource(f.root, 'ledger-app-blueprint')), []);
    assert.equal(deriveBlueprintSkillInput(f.root, f.feature, frameworkRoot, 'acceptance').state, 'invalid');
    assert(source.inputs.units.every(u => u.binding === 'bound'));
  } },
  { name: 'shared object conflicts use actual authority_content_conflict; misplaced rows remain inherited', run(f) {
    update(f, bp => { const shared = target(bp, 'review-common'); asRecord(shared.contracts)!.module_dependencies = { ledger: ['different-dependency'] };
      (asRecord(shared.acceptance)!.criteria as BlueprintRecord[]).push(structuredClone(asRecords(asRecord(target(bp, 'ledger-module').acceptance)!.criteria)[0]));
      (asRecord(shared.contracts)!.files as string[]).push('src/ledger/LedgerFeature.ets'); });
    const conflict = deriveBlueprintSkillInput(f.root, f.reportFeature, frameworkRoot, 'contracts'); assert(conflict.codes?.includes('authority_content_conflict'), conflict.detail);
    update(f, bp => { delete asRecord(target(bp, 'review-common').contracts)!.module_dependencies; });
    const unit = asChangeUnitArtifact(loadCanonicalChangeUnit(f.root, 'ledger-app-blueprint', 'ledger-report').changeUnit); const selected = selectBlueprintSkillContent(blueprint(f), unit);
    assert(asRecords(selected.acceptance?.criteria).some(c => c.id === 'AC-2')); assert((selected.contracts?.files as string[]).includes('src/ledger/LedgerFeature.ets'));
    assert.equal(selected.contracts?.change_unit, undefined);
    assert(render(f).includes('AC-2'));
  } },
  { name: 'optional malformed presentation stays WARN and ready; zero CU still renders typed target details', run(f) {
    update(f, bp => { asRecord(bp.review_summary)!.goals = 'bad'; target(bp, 'report-scenario').journey_steps = { bad: true }; asRecords(bp.quality_attributes)[0].verification_refs = 1; });
    const issues = validateComponentBlueprint(blueprint(f), { projectRoot: f.root, questioning: { kind: 'draft', result: f.questioning } }); assert(issues.some(i => i.id === 'blueprint_presentation_shape_invalid')); assert(!issues.some(i => i.severity === 'BLOCKER'), JSON.stringify(issues));
    assert(deriveDesignPreparationReadiness(f.root, 'ledger-app-blueprint').ready);
    const loaded = loadCanonicalBlueprint(f.root, 'ledger-app-blueprint'); const draft = renderBlueprintReviewMarkdown(loaded.blueprint, loaded.artifactSha256);
    assert(!draft.includes('尚未拆分')); assert(draft.includes('AC-2'));
    assert.match(draft, /## 7 怎么拆着做\n\n蓝图未列出独立交付单元。\n\n## 8/);
  } },
  { name: 'pending CU stays outside the current construction chapter, exact bad supersedes remains a source gap', run(f) {
    update(f, bp => { bp.revision = Number(bp.revision) + 1; for (const r of asRecords(bp.derived_results)) r.input_revision = bp.revision; }, false);
    const pending = loadBlueprintReviewSource(f.root, 'ledger-app-blueprint');
    assert.match(pending.markdown, /## 7 怎么拆着做\n\n正式交付单元待完成当前蓝图绑定。\n\n## 8 怎么算做完/);
    assert(pending.inputs.units.every(unit => unit.binding === 'pending'));
    f.bind(); const cu = YAML.parse(fs.readFileSync(f.cuFiles[1], 'utf8'));
    cu.supersedes = { artifact: 'change-unit@1', component_id: 'ledger', blueprint_id: 'ledger-app-blueprint', change_unit_id: 'ledger-refresh', revision: 1, artifact_sha256: sha256Bytes(Buffer.from('wrong')) };
    fs.writeFileSync(f.cuFiles[1], YAML.stringify(cu));
    const source = loadBlueprintReviewSource(f.root, 'ledger-app-blueprint');
    assert(source.inputs.sourceGaps.length > 0);
    assert(source.inputs.units.find(unit => unit.id === 'ledger-report')?.binding === 'unresolved');
    assert.doesNotMatch(source.markdown, /^### ledger-report$/m);
  } },
  { name: 'pure selection preserves the original missing-target resolver code', run(f) {
    const unit = asChangeUnitArtifact(loadCanonicalChangeUnit(f.root, 'ledger-app-blueprint', 'ledger-refresh').changeUnit);
    const missing = structuredClone(unit); missing.design_refs[0].target.id = 'does-not-exist';
    assert.throws(() => selectBlueprintSkillContent(blueprint(f), missing), (error: unknown) => (error as { code: string }).code === 'component_blueprint_target_missing');
  } },
  { name: 'unknown canonical layer relevance keeps exact CU binding and declarations without inventing a digest', run(f) {
    update(f, bp => { (asRecord(bp.decisions_and_gaps)!.decisions as BlueprintRecord[]).push({ decision_id: 'layer-only', kind: 'architecture_impact', change: 'dependency_edge', from: '02-Feature', to: '04-Base', direction: 'add', rationale: '明确层许可', status: 'decided_with_authority', owner: 'architecture-owner', provenance: bp.provenance, verification_refs: ['verify:layer-edge'] }); });
    const loaded = loadCanonicalBlueprint(f.root, 'ledger-app-blueprint'); const inputs = collectBlueprintReviewInputs(f.root, loaded);
    assert.equal(inputs.sourceGaps.length, 0); assert(inputs.units.every(u => u.binding === 'bound' && u.digest === undefined && u.equivalenceUnavailable));
    const text = renderBlueprintReviewMarkdown(loaded.blueprint, loaded.artifactSha256, inputs); assert(!text.includes('中立等价证明')); assert(text.includes('### ledger-refresh')); assert(text.includes('AC-2'));
    fs.appendFileSync(path.join(f.root, 'doc/module-catalog.yaml'), '\n# 外部层归属仍不作为展示输入\n'); assert.equal(render(f), text);
    const strictBefore = identityNeutralDigest(f.root, 'change-unit@1', inputs.units[0].unit); assert(strictBefore); assert.equal(identityNeutralDigest(f.root, 'change-unit@1', inputs.units[0].unit), strictBefore);
  } },
  { name: 'materialized invalid projection preserves stage bytes while valid canonical identities advance; readiness returns to component-design', run(f) {
    for (const feature of [f.feature, f.reportFeature]) materializeBlueprintSkillInputs(f.root, feature, frameworkRoot);
    const files = [f.feature, f.reportFeature].flatMap(feature => ['acceptance.yaml', 'contracts.yaml', 'use-cases.yaml'].map(name => featureFilePath(f.root, feature, name))); const before = files.map(file => fs.readFileSync(file));
    const revisions = f.cuFiles.map(file => Number(YAML.parse(fs.readFileSync(file, 'utf8')).revision));
    update(f, bp => { bp.revision = Number(bp.revision) + 1; for (const r of asRecords(bp.derived_results)) r.input_revision = bp.revision; target(bp, 'ledger-refresh-flow').use_cases = 'bad use case'; }, false);
    const ready = deriveDesignPreparationReadiness(f.root, 'ledger-app-blueprint');
    assert.equal(ready.blueprintRefs.bumped.length, 2, JSON.stringify(ready.blueprintRefs));
    assert.deepStrictEqual(ready.blueprintRefs.skipped, []); assert(!ready.blueprintRefs.busy);
    f.cuFiles.forEach((file, i) => {
      const cu = YAML.parse(fs.readFileSync(file, 'utf8'));
      assert.equal(cu.revision, revisions[i] + 1);
      assert.deepStrictEqual(validateChangeUnit(cu, { projectRoot: f.root, canonicalPath: file }), []);
    });
    files.forEach((file, i) => assert(fs.readFileSync(file).equals(before[i]), file));
    const unit = ready.perUnit.find(u => u.changeUnitId === 'ledger-refresh')!;
    assert(!ready.ready && unit.verdict === 'blocked' && unit.issueIds.includes('authority_content_not_machine_structure'), JSON.stringify(ready));
    assert.equal(ready.nextEntry, 'component-design'); assert.equal(ready.entersConstruction, false);
    const ctx = { projectRoot: f.root, frameworkRoot, feature: f.feature, phase: 'plan', phaseRule: {},
      featureSpec: new SpecLoader(f.root, undefined, undefined, frameworkRoot).loadFeatureSpec(f.feature) } as CheckContext;
    const gate = checkAuthoritativeContentAligned(ctx, 'contracts');
    assert(gate.some(check => check.status === 'FAIL' && check.repair_owner === 'external' && check.details.includes('authority_projection_invalid')), JSON.stringify(gate));
  } },
  { name: 'real closure owns external consumed interface and relation on our side; local report has a deployment landing', run(f) {
    const bp = blueprint(f); assert.deepStrictEqual(validateCrossViewRelations(bp), []);
    const external = target(bp, 'ledger-service'); assert.equal(external.current_state, external.target_state); assert.equal(external.delta, undefined);
    assert.deepStrictEqual(target(bp, 'report-scenario').deployment_refs, ['view:deployment/node:local-report']);
    for (const [feature, unitId] of [[f.feature, 'ledger-refresh'], [f.reportFeature, 'ledger-report']]) {
      materializeBlueprintSkillInputs(f.root, feature, frameworkRoot);
      const loaded = loadCanonicalChangeUnit(f.root, 'ledger-app-blueprint', unitId); const cu = asChangeUnitArtifact(loaded.changeUnit);
      const file = featureFilePath(f.root, feature, 'contracts.yaml'); const contracts = YAML.parse(fs.readFileSync(file, 'utf8'));
      const implementation = 'planned:' + contracts.files.find((name: string) => name.startsWith('src/') && !name.endsWith('LedgerShared.ets'));
      const test = 'planned:' + contracts.files.find((name: string) => name.startsWith('test/'));
      // plan owns this Feature mapping; materialized design alone is not construction delivery.
      contracts.change_unit = { change_unit_ref: createChangeUnitRef(loaded),
        predicate_mappings: cu.target_predicates.map(p => ({ predicate_id: p.predicate_id, implementation_refs: [implementation], test_refs: [test] })),
        provide_mappings: cu.provides.map(p => ({ provide_id: p.provide_id, implementation_refs: [implementation], test_refs: [test] })),
        design_ref_mappings: cu.design_refs.map(ref => ({ design_ref: ref, implementation_refs: [implementation], verification_refs: [test] })) };
      fs.writeFileSync(file, YAML.stringify(contracts));
    }
    const evaluation = evaluateComponentClosure(f.root, 'ledger-app-blueprint');
    const expected = ['contract:create-entry-v1', 'relation:local-ledger-consumes-service', 'view:deployment/node:ledger-service'];
    for (const address of expected) { const rows = evaluation.closure.coverage_rows.filter(row => row.blueprint_refs.includes(address)); assert(rows.length, address); assert(rows.every(row => row.owner_change_unit_ids.includes('ledger-refresh')), JSON.stringify(rows)); }
    assert(!asRecords(bp.contracts).some(c => c.contract_id === 'operations-config'));
    // 只验真实责任闭包；本夹具没有施工/产品完成证据，P3 不应假 PASS。
    assert.equal(evaluation.closure.verdict, 'FAIL');
  } },
  { name: 'same node names across views never alias an external endpoint; invalid canonical graph is disclosed', run(f) {
    const bp = blueprint(f); const logical = asRecords(bp.design_views).find(v => v.view_id === 'logical')!;
    logical.nodes = [{ node_id: 'same', label: '甲"<节点>|', owner: 'one' }, { node_id: 'local', label: '乙', owner: 'one' }];
    bp.relations = [{ relation_id: 'foreign', from: 'view:development/node:same', to: 'view:logical/node:local', relation_type: 'foreign' }, { relation_id: 'local', from: 'view:logical/node:same', to: 'view:logical/node:local', relation_type: 'local' }];
    const graph = generateMermaidViewGraph(bp, 'logical'); assert.deepStrictEqual(graph.relation_refs, ['relation:local']); assert(!graph.content.includes('foreign')); assert(graph.content.includes('&quot;'));
    bp.generated_graphs = [graph]; assert(!validateGeneratedBlueprintGraphs(bp).some(i => i.id === 'blueprint_generated_graph_parse_failed'));
    update(f, actual => { asRecords(actual.generated_graphs)[0].content = 'sequenceDiagram\nparticipant invalid\nend'; });
    const document = render(f);
    assert(document.includes('图中 end 没有对应的分组或分支'));
    assert(document.includes('```text\nsequenceDiagram\nparticipant invalid\nend'));
  } },
];
export function runAll() {
  return runUnitCases(cases.map(({ name, run }) => ({
    name,
    run: () => {
      const fixture = createBlueprintReviewDesignFixture();
      try {
        run(fixture);
      } finally {
        fs.rmSync(fixture.root, { recursive: true, force: true });
      }
    },
  })));
}
