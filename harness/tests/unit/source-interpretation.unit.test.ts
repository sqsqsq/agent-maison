import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { clearFrameworkConfigCache } from '../../config';
import { resolveProbeFrameworkRoot } from '../../repo-layout';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import { writeInitialDesignGoalReport } from '../../scripts/utils/initial-design-delivery';
import * as observations from '../../scripts/utils/independent-request-observations';
import { continuationSourceBindings, type IndependentRequestExpectation, type RequestSource } from '../../scripts/utils/independent-request-observations';
import { captureWorkUnitCandidate, readWorkUnitCompletion, readWorkUnitExpectations } from '../../scripts/utils/work-unit-completion';
import { runWorkUnitConstruction } from '../../scripts/utils/work-unit-construction';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { runWorkUnitFixture } from '../utils/work-unit-tool-fixture';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const evidenceBoundary = '证据只能证明实际核到的事实。源码可证明实现，UT 可证明实跑断言。用户要求的是操作后的可见反馈时，须有该操作确已发生和界面实际响应的证据。仅凭已有状态、源码推断或逻辑 UT 仍缺证。关闭条件不能缩小用户要求的动作和结果。';

function recordVerdict(unit: ReturnType<typeof runWorkUnitFixture>, id: string, output: object,
  options: { userSources?: string[]; selection?: true } = {}): void {
  const phase = 'work-unit-verifier';
  const candidate = captureWorkUnitCandidate(unit.root, unit.feature, unit.runId);
  const current = readWorkUnitExpectations(unit.root, unit.feature, unit.runId);
  const dir = `phases/${phase}/${id}`;
  fs.mkdirSync(path.join(unit.dir, dir), { recursive: true });
  const request = JSON.stringify({ invoke_id: id, context: { feature: unit.feature, runId: unit.runId, runDir: unit.dir, phase, adapter: 'codex',
    workInput: { material: { segments: [{ candidate_sha256: candidate, required_operations: [], tools: [], expectations: current.expectations,
      expectation_numbers: current.numbers, ...(options.userSources ? { user_sources: options.userSources } : {}),
      ...(options.selection ? { selection: true } : {}) }] } } }, write_boundary: { executionRole: 'verifier' } });
  const input = `${dir}/request-e1.json`;
  fs.writeFileSync(path.join(unit.dir, input), request);
  unit.emit({ type: 'agent_invoke_start', phase, invoke_id: id, handoff_request: { path: input, sha256: hash(request) } });
  unit.emit({ type: 'agent_invoke_end', phase, invoke_id: id, provider_session_id: 'independent', status: 'passed', exit_code: 0,
    readonly_enforced: true, completion_observed: true });
  const native = JSON.stringify(output);
  const verdict = `${dir}/construction-output.txt`;
  fs.writeFileSync(path.join(unit.dir, dir, 'design-result.json'), JSON.stringify({ outcome: { ok: true, invokeId: id, output: native } }));
  fs.writeFileSync(path.join(unit.dir, verdict), native);
  unit.emit({ type: 'work_unit_evidence', phase, invoke_id: id, candidate_sha256: candidate, original: { path: verdict, sha256: hash(native) } });
}

export function runAll() {
  return runUnitCasesAsync([{
    name: 'first issuance asks for attributable product items and only real attachment gaps',
    run() {
      const text = '仪表板显示每台机器的温度。温度低于阈值时同时显示警告。每次巡检结束，应用按 doc/exchange.md 自动生成记录。请实际运行导入兼容性检查并向我汇报。';
      const requirement = { source_ref: 'doc/request.md', text, sha256: hash(text) };
      const exchange = '交换记录使用 UTF-8。';
      const sources = [requirement, { source_ref: 'doc/exchange.md', text: exchange, sha256: hash(exchange) }];
      const prompt = observations.independentExpectationsInstruction(sources);
      const output = prompt.slice(prompt.indexOf('仅返回 JSON。'));
      assert.match(prompt, /依据已签发的用户原文、参考图、有效裁决和用户明确要求遵守的规范/u);
      assert.match(prompt, /保留有出处的技术约束和用户要求的验证方式/u);
      assert.match(prompt, /首签推导预期时，只读下方已签发的用户来源及用户明确指认的规范/u);
      assert.match(prompt, /产品技术约束写入判据，本次检查的验证方式由执行侧遵守/u);
      assert(prompt.includes(evidenceBoundary));
      assert.match(prompt, /来源未限定的默认值、内部命名、实现形式和取证手段不能成为用户关闭条件/u);
      assert.match(prompt, /明确且能同时成立的条件都要保留/u);
      assert.match(prompt, /对照和取证假设不增设产品要求/u);
      assert.match(prompt, /这些不得成为候选的关闭条件/u);
      assert.match(output, /items 数组只列候选产品应兑现的结果/u);
      assert.match(output, /产品自身承担的操作与产物列在 items[\s\S]*可简记在 interpretations[\s\S]*不为这些安排签发编号或关闭条件/u);
      assert.match(output, /items 每项含 [^。]*source_requirements（该项的可定位用户条件字符串数组，无可定位条件时可省略）/u);
      assert.match(output, /逐字摘录同一 source_ref 的文字要求/u);
      assert.match(observations.expectationCorrectionInstruction, /corrections 每项含 [^。]*source_requirements（该项的可定位用户条件字符串数组，无可定位条件时可省略）/u);
      assert.match(output, /未提供且未要求参考图时不列缺项/u);
      assert(prompt.endsWith(JSON.stringify(sources)));

      const image = { source_ref: 'doc/layout.png', sha256: `sha256:${hash('neutral image')}` };
      const missing = { source_ref: 'doc/threshold.png', missing: true as const };
      const withAttachments = observations.independentExpectationsInstruction([...sources, image, missing]);
      assert.match(withAttachments, /有可读参考图时，依据实际图面/u);
      assert.match(withAttachments, /确有出处却标记 missing 或实际无法读回的附件，保留已有依据的产品预期/u);
      assert(withAttachments.endsWith(JSON.stringify([...sources, image, missing])));
      assert.deepEqual(observations.requestImageInputs([...sources, image, missing]), [{ path: image.source_ref, sha256: hash('neutral image') }]);
    },
  }, {
    name: 'the signed readout preserves separate branch outcomes, required shared facts, and unknown observations',
    async run() {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'interpretation-branches-')));
      const restore = observations.readIndependentRequestExpectations;
      const restoreComparison = observations.readIndependentDesignComparison;
      try {
        const source = 'doc/requirement.md';
        const shared = '保留标签';
        const descriptions = [
          { view: '首个面板', state: '左侧，标签仍在', status: 'satisfied' },
          { view: '第二个面板', state: '右侧，标签仍在', status: 'satisfied' },
          { view: '第三个面板', state: '居中，两侧均未兑现', status: 'counterexample' },
          { view: '第四个面板', state: '左侧，但标签已丢失', status: 'counterexample' },
          { view: '第五个面板', state: '左侧已排除，右侧目标状态未取得', status: 'missing_evidence' },
          { view: '独立面板', state: '右侧，标签仍在', status: 'satisfied' },
        ];
        const sameVersion = '预览和下载均采用本次选定的版本';
        const sameSize = '切换版本不改变纸张大小';
        const versionChecks = [
          { conditions: [sameVersion], state: '本次选乙，预览和下载均为乙', status: 'satisfied' },
          { conditions: [sameVersion, sameSize], state: '本次选乙，预览为乙，下载仍为甲。此次操作后的纸张大小尚未核到', status: 'counterexample' },
          { conditions: [sameSize], state: '本次选乙，纸张仍为原来的尺寸', status: 'satisfied' },
          { conditions: [sameSize], state: '本次选乙，纸张大小也被切换', status: 'counterexample' },
        ];
        const text = `各面板可居左或居右，均须保留标签。独立面板明确居右。${sameVersion}。${sameSize}。`;
        const sources = [{ source_ref: source, text, sha256: hash(text) }];
        const panelExpectations = descriptions.map(({ view }, index) => ({ source_ref: source, initial_state: '已有标签', action: `打开${view}`,
          expected_result: index === 5 ? '右侧且保留标签' : '左侧或右侧，均须保留标签',
          close_condition: index === 5 ? '右侧完整可见且保留标签' : '左侧或右侧完整可见且保留标签', source_requirements: [shared] }));
        const expectations = [...panelExpectations, ...versionChecks.map(({ conditions }) => ({ source_ref: source,
          initial_state: '已使用版本甲且已有纸张大小设置', action: '选择版本乙', expected_result: conditions.join('。'),
          close_condition: conditions.join('。'), source_requirements: conditions }))];
        const observed = [...descriptions, ...versionChecks];
        const first = observations.independentExpectationsInstruction(sources);
        assert(first.endsWith(JSON.stringify(sources)));
        assert.match(first, /其它结果都正确时某结果仍可出错[\s\S]*能一起证明的可合写/u);
        assert.match(first, /一个错误会遮住其它结果，就把可分别判断和返修的结果写清/u);
        assert.match(first, /若来源要求几个结果彼此对应，证据要能认出这些结果来自同一次操作/u);
        assert.match(first, /证据要能认出这些结果来自同一次操作。本应互不影响的结果仍按原约束核对/u);
        assert.match(first, /不连续的原文分写为数组元素/u);
        assert(!first.includes(observations.expectationCorrectionInstruction));
        Object.assign(observations, {
          readIndependentRequestExpectations: () => ({ items: expectations, interpretations: ['前五个面板有两种有据读法。'],
            sources, invokeId: 'source', providerSessionId: 'independent' }),
          readIndependentDesignComparison: () => undefined,
        });
        fs.mkdirSync(path.join(root, 'src'));
        fs.writeFileSync(path.join(root, 'src/index.ets'), observed.map(({ state }, index) =>
          `export const observation${index} = ${JSON.stringify(state)};`).join('\n') + '\n');
        fs.writeFileSync(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] },
          modules: [{ name: 'panel', srcPath: './src' }] }));
        const unit = runWorkUnitFixture(root, 'panels', 'root-1');
        const issued = await runWorkUnitConstruction({
          projectRoot: root, frameworkRoot: resolveProbeFrameworkRoot(root), feature: unit.feature, runId: unit.runId, runDir: unit.dir,
          source: text, design: '', writeScope: '', allowRepair: false, allowAuthor: false, verifyOnly: true, requestedTools: [], allowedTools: [],
          history: () => loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl')), emit: unit.emit,
          async invoke(label, prompt, material) {
            assert.equal(label, 'work-unit-verifier');
            assert.deepEqual(material.expectations, expectations);
            assert(prompt.includes(JSON.stringify(sources)));
            assert(prompt.includes(observations.interpretationGuidance));
            assert(prompt.includes(evidenceBoundary));
            assert.match(prompt, /核对动作后的实际变化和后续处理采用的状态/u);
            assert.match(prompt, /证据要能认出这些结果来自同一次操作。本应互不影响的结果仍按原约束核对/u);
            assert.match(prompt, /一个观察可证多项，相关观察可合用/u);
            assert.match(prompt, /当前候选的有效证据须覆盖所有共同条件/u);
            assert.match(prompt, /共同条件有确证反例或所有有据读法均被排除即判反例/u);
            assert.match(prompt, /仍缺必要观察时判缺证/u);
            assert.match(prompt, /actual 写已核事实和缺口。已有反例也要说清它违反的要求及同编号还未核到的独立结果/u);
            assert.doesNotMatch(prompt, /继续施工/u);
            return { started: true, ok: true, handoff: true, detail: 'fixture handoff' };
          },
          async runTool() { throw new Error('The fixture stops at actual verifier issuance.'); },
        });
        assert.equal(issued.status, 'handoff');
        // These are independent handbacks over fixture originals. The reader verifies the originals and preserves the judgment.
        recordVerdict(unit, 'observed', { results: observed.map(({ state, status }, expectation) => ({ expectation, status,
          actual: state, evidence: [`src/index.ets#L${expectation + 1}`] })) });
        const current = readWorkUnitCompletion(root, unit.feature, unit.runId)!;
        assert.deepEqual(current.workUnitResults.map(({ status, actual }) => [status, actual]), observed.map(({ status, state }) => [status, state]));
        assert.equal(current.completionEligible, false);
        assert.deepEqual(current.completionBlocking.map(problem => problem.action), ['repair', 'repair', 'verify', 'repair', 'repair']);
      } finally {
        Object.assign(observations, { readIndependentRequestExpectations: restore, readIndependentDesignComparison: restoreComparison });
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  }, {
    name: 'a signed image correction can match user text containing the old reading as a substring',
    run() {
      const image = { source_ref: 'doc/toolbar.png', sha256: hash('signed neutral toolbar') };
      const old = '显示帮助图标';
      const anchor = '不显示帮助图标';
      const before = { source_ref: image.source_ref, initial_state: '工具栏已打开', action: '观察工具栏',
        expected_result: old, close_condition: old, source_requirements: [old] };
      const correction = { ...before, expectation: 0, source_anchor: anchor, misread_condition: old,
        reason: '根据已签发的图件纠正工具栏读法', expected_result: anchor, close_condition: anchor, source_requirements: [anchor] };
      const apply = (text: string) => {
        const items = [before];
        const sources = [image, { source_ref: 'doc/request.md', sha256: hash(text), text }];
        const parsed = observations.readExpectationCorrections([correction], sources, [0], items);
        const changed = observations.applyExpectationCorrections(items, [0], parsed.changes, new Set(), parsed.problems);
        return { changed, problem: parsed.problems.get(0), requirements: items[0].source_requirements };
      };
      assert.deepEqual(apply(`初次打开${anchor}。关闭面板时仍${anchor}。`), {
        changed: [0], problem: undefined, requirements: [anchor],
      });
      const protectedOccurrence = apply(`初次打开${anchor}。展开帮助时${old}。`);
      assert.deepEqual(protectedOccurrence.changed, []);
      assert.match(protectedOccurrence.problem!, /涉及可定位的用户文字或有效裁决/u);
      assert.deepEqual(protectedOccurrence.requirements, [old]);
    },
  }, {
    name: 'formal verification replaces only the signed image misread and preserves text and active rulings',
    run() {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'image-source-correction-')));
      const restore = observations.readIndependentRequestExpectations;
      const restoreComparison = observations.readIndependentDesignComparison;
      try {
        const source_ref = 'doc/preview.png';
        const wrong = '可用';
        const anchor = '不可用';
        const embeddedText = '顶部标题始终可见';
        const oldImage = `${embeddedText}，甲框${wrong}，两框之间有分隔线`;
        const correctedImage = `${embeddedText}，甲框${anchor}，两框之间有分隔线`;
        const otherImageFact = '乙框始终可用';
        const originalText = '保留底部标签';
        const text = `${embeddedText}。${originalText}。`;
        const note = '关闭控件始终可见';
        const ruling = { source_ref: 'native:related#close-button', text: note, sha256: hash(note), continuation: true as const };
        const sources = [{ source_ref, sha256: hash('signed neutral preview') },
          { source_ref: 'doc/request.md', text, sha256: hash(text) }, ruling];
        const before = { source_ref, initial_state: '已打开面板', action: '观察面板', expected_result: '第一区域可操作',
          close_condition: '第一区域可操作，保留其余布局', source_requirements: [oldImage, otherImageFact, originalText] };
        Object.assign(observations, {
          readIndependentRequestExpectations: () => ({ items: [before], interpretations: [], sources, invokeId: 'image-source', providerSessionId: 'independent' }),
          readIndependentDesignComparison: () => undefined,
        });
        fs.mkdirSync(path.join(root, 'src'));
        fs.writeFileSync(path.join(root, 'src/index.ets'), 'export const preview = true;\n');
        fs.writeFileSync(path.join(root, 'build-profile.json5'), JSON.stringify({ modules: [{ name: 'preview', srcPath: './src' }] }));
        const unit = runWorkUnitFixture(root, 'preview', 'root-1');
        const candidate = captureWorkUnitCandidate(root, unit.feature, unit.runId);
        const read = () => readWorkUnitExpectations(root, unit.feature, unit.runId);
        const current = () => readWorkUnitCompletion(root, unit.feature, unit.runId)!;
        const signed = { userSources: continuationSourceBindings(sources), selection: true as const };
        recordVerdict(unit, 'ruling', { corrections: [{ ...before, expectation: 0, source_ref: ruling.source_ref,
          source_anchor: note, reason: '用户明确补充关闭控件条件', close_condition: `${before.close_condition}，${note}` }] }, signed);
        const old = read().expectations[0];
        assert.deepEqual(old.source_requirements, [oldImage, otherImageFact, originalText, note]);

        const correction = { ...old, expectation: 0, source_anchor: anchor, misread_condition: wrong, reason: '重读图例后改正甲框状态',
          expected_result: '第一区域不可用', close_condition: `第一区域不可用，保留其余布局及标签。${note}`,
          source_requirements: [correctedImage, otherImageFact, originalText, note] };
        recordVerdict(unit, 'drops-side-fact', { corrections: [{ ...correction,
          source_requirements: [`${embeddedText}，甲框${anchor}`, otherImageFact, originalText, note] }] }, signed);
        assert.match(current().judgmentIssues!['drops-side-fact'].join('\n'), /只在旧条款中替换误读片段.*分隔线/u);
        recordVerdict(unit, 'rephrases-only', { corrections: [{ ...correction, source_anchor: '可 用',
          source_requirements: [oldImage.replace(wrong, '可 用'), otherImageFact, originalText, note] }] }, signed);
        assert.match(current().judgmentIssues!['rephrases-only'].join('\n'), /不能重述旧误读/u);
        for (const [id, clause] of [['protected-text', originalText], ['protected-ruling', note]] as const) {
          recordVerdict(unit, id, { corrections: [{ ...correction, misread_condition: clause,
            source_requirements: old.source_requirements!.map(item => item === clause ? anchor : item) }] }, signed);
          assert.match(current().judgmentIssues![id].join('\n'), /涉及可定位的用户文字或有效裁决/u);
        }
        const weakenedText = '顶部标题仅悬停时可见';
        recordVerdict(unit, 'protected-embedded-text', { corrections: [{ ...correction, source_anchor: weakenedText, misread_condition: embeddedText,
          source_requirements: [oldImage.replace(embeddedText, weakenedText), otherImageFact, originalText, note] }] }, signed);
        assert.deepEqual(read().expectations[0], old, 'a compound image clause still protects its verbatim user fragment');
        assert.match(current().judgmentIssues!['protected-embedded-text'].join('\n'), /涉及可定位的用户文字或有效裁决/u);
        recordVerdict(unit, 'same-image', { corrections: [correction] }, signed);
        const revised = read();
        assert.deepEqual(revised.numbers, [0]);
        assert.equal(revised.expectations[0].source_ref, source_ref);
        assert.deepEqual(revised.expectations[0].source_requirements, [correctedImage, otherImageFact, originalText, note]);
        assert.equal(revised.expectations[0].expected_result, correction.expected_result);
        assert.equal(current().candidateSha256, candidate);
        assert.equal(current().workUnitResults[0].status, 'missing_evidence', 'a corrected criterion cannot certify the candidate by itself');

      } finally {
        Object.assign(observations, { readIndependentRequestExpectations: restore, readIndependentDesignComparison: restoreComparison });
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  }, {
    name: 'a bound source correction replaces a mixed closeout criterion and rejudges the same candidate',
    run() {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'source-correction-')));
      const restore = observations.readIndependentRequestExpectations;
      const restoreComparison = observations.readIndependentDesignComparison;
      try {
        const source_ref = 'doc/request.md';
        const clause = '导出功能只包含已勾选的条目';
        const first = '点击导出后生成表格';
        const text = `#### 清单：\n- 4）${first}，${clause}。\n#### 执行安排\n运行结束后向我汇报。`;
        const processMisread = '候选运行产生交付回复';
        const criterion = { source_ref, initial_state: '勾选一条记录', action: '点击应用里的导出', expected_result: first,
          close_condition: `${first}，${clause}，${processMisread}`, source_requirements: [first, clause] };
        const sources = [{ source_ref, text, sha256: hash(text) }];
        Object.assign(observations, {
          readIndependentRequestExpectations: () => ({ items: [criterion], interpretations: [], sources,
            invokeId: 'signed-source', providerSessionId: 'independent' }),
          readIndependentDesignComparison: () => undefined,
        });
        fs.mkdirSync(path.join(root, 'src'));
        fs.writeFileSync(path.join(root, 'src/index.ets'), 'export const exportRows = (rows) => rows.filter(row => row.selected);\n');
        fs.writeFileSync(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] },
          modules: [{ name: 'sheet', srcPath: './src' }] }));
        const unit = runWorkUnitFixture(root, 'sheet', 'root-1');
        const read = () => readWorkUnitCompletion(root, unit.feature, unit.runId)!;
        const sameCandidate = captureWorkUnitCandidate(root, unit.feature, unit.runId);
        const evidence = ['src/index.ets#L1'];
        recordVerdict(unit, 'before-correction', { results: [{ expectation: 0, status: 'counterexample',
          actual: '产品选择记录后生成表格，运行尚未结束，交付回复未生成。', evidence }] });
        assert.equal(read().workUnitResults[0].status, 'counterexample');

        const correction = { ...criterion, expectation: 0, source_anchor: `清单4：“${first}”`, misread_condition: processMisread,
          reason: '交付回复属于运行侧。产品自己的表格及其记录范围仍须核对。', close_condition: `${first}，${clause}`,
          source_requirements: [first, `清单4：“${clause}”`] };
        recordVerdict(unit, 'different-section', { corrections: [{ ...correction, source_anchor: `执行安排4：“${first}”` }] });
        assert.match(read().judgmentIssues!['different-section'].join('\n'), /找不到锚点.*执行安排4/u);
        recordVerdict(unit, 'shortened-condition', { corrections: [{ ...correction, source_requirements: [first, '包含已勾选的条目'] }] });
        assert.match(read().judgmentIssues!['shortened-condition'].join('\n'), /漏列仍有效的用户条件.*只包含/u);
        assert.deepEqual(read().workUnitResults[0].expectation, criterion);

        recordVerdict(unit, 'corrected', { corrections: [correction] }, { selection: true });
        const updated = read();
        assert.equal(updated.candidateSha256, sameCandidate);
        assert.equal(updated.workUnitResults[0].expectation_number, 0);
        assert.equal(updated.workUnitResults[0].expectation.close_condition, correction.close_condition);
        assert.deepEqual(updated.workUnitResults[0].expectation.source_requirements, [first, clause]);
        assert.equal(updated.completionEligible, false);

        recordVerdict(unit, 'actual-rejudgment', { results: [{ expectation: 0, status: 'satisfied',
          actual: '应用生成的表格仅包含选中记录，未选记录未写入。', evidence, source_requirements: [first, clause] }] });
        const result = read();
        assert.equal(result.candidateSha256, sameCandidate);
        assert.equal(result.workUnitResults[0].status, 'satisfied');
        assert.equal(result.completionEligible, true);
      } finally {
        Object.assign(observations, { readIndependentRequestExpectations: restore, readIndependentDesignComparison: restoreComparison });
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  }, {
    name: 'a same-candidate ruling uses the signed source, preserves a shared condition, and reopens only the affected criterion',
    run() {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'source-interpretation-')));
      const restore = observations.readIndependentRequestExpectations;
      const restoreComparison = observations.readIndependentDesignComparison;
      try {
        const source = 'doc/requirement.md';
        const common = '保留已有筛选';
        const original = `面板打开时位于内容区一侧，同时${common}。可以关闭说明。`;
        const panel: IndependentRequestExpectation = { source_ref: source, initial_state: '已有筛选', action: '打开面板', expected_result: '面板完整位于左侧或右侧',
          close_condition: '面板完整位于任一侧，且保留已有筛选', source_requirements: [common] };
        const help: IndependentRequestExpectation = { source_ref: source, initial_state: '显示说明', action: '关闭说明', expected_result: '说明关闭', close_condition: '关闭后不显示说明' };
        const sources: RequestSource[] = [{ source_ref: source, text: original, sha256: hash(original) }];
        const note = '明确采用左侧。';
        const ruling: RequestSource = { source_ref: 'native:related#ruling', text: note, sha256: hash(note), continuation: true };
        Object.assign(observations, {
          readIndependentRequestExpectations: () => ({ items: [panel, help], interpretations: ['来源支持两支，暂选左侧。'], sources,
            pendingUserSources: sources.filter(item => item.continuation).map(item => item.source_ref), invokeId: 'source', providerSessionId: 'independent' }),
          readIndependentDesignComparison: () => undefined,
        });
        fs.mkdirSync(path.join(root, 'src'));
        fs.writeFileSync(path.join(root, 'src/index.ets'), 'export const layout = "right";\nexport const hideHelp = true;\n');
        fs.writeFileSync(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] },
          modules: [{ name: 'panel', srcPath: './src' }] }));
        const unit = runWorkUnitFixture(root, 'panel', 'root-1');
        const read = () => readWorkUnitCompletion(root, unit.feature, unit.runId)!;
        const candidate = captureWorkUnitCandidate(root, unit.feature, unit.runId);
        const prior = { expectation: 0, status: 'satisfied', actual: '面板在右侧，筛选保留，符合仍成立的右侧读法', evidence: ['src/index.ets#L1'] };
        const other = { expectation: 1, status: 'satisfied', actual: '说明关闭', evidence: ['src/index.ets#L2'] };
        recordVerdict(unit, 'partial-observation', { results: [{ ...prior, status: 'missing_evidence', actual: '排除左侧，尚缺右侧完整观察' }, other] });
        assert.equal(read().workUnitResults[0].status, 'missing_evidence');
        assert(read().completionBlocking.every(problem => problem.action === 'verify'));
        recordVerdict(unit, 'initial-verdict', { results: [prior, other] });
        assert.equal(read().completionEligible, true);
        const narrowed = { ...panel, expectation: 0, source_ref: ruling.source_ref, source_anchor: note, reason: '同一原请求的新裁决',
          expected_result: '面板完整位于左侧', close_condition: '面板完整位于左侧，且保留已有筛选' };
        recordVerdict(unit, 'unissued-ruling', { results: [], corrections: [narrowed] });

        sources.push(ruling);
        const userSources = continuationSourceBindings(sources);
        assert.match(read().reasons.join('\n'), /尚未核对原请求用户补充/u);
        assert.equal(read().workUnitResults[0].expectation.expected_result, panel.expected_result, 'later source cannot authorize an older handback');
        recordVerdict(unit, 'drops-shared-condition', { corrections: [{ ...narrowed, source_requirements: [note], close_condition: '面板完整位于左侧' }],
          results: [prior, other] }, { userSources });
        const refused = read();
        assert.equal(refused.workUnitResults[0].expectation.expected_result, panel.expected_result);
        assert.match(refused.judgmentIssues!['drops-shared-condition'].join('\n'), /订正未采信[\s\S]*漏列仍有效的用户条件 保留已有筛选/u);

        recordVerdict(unit, 'accepted-ruling', { corrections: [narrowed], results: [] }, { selection: true, userSources });
        const refreshed = read();
        assert.equal(refreshed.candidateSha256, candidate);
        assert.equal(refreshed.workUnitResults[0].status, 'missing_evidence');
        assert.equal(refreshed.workUnitResults[0].expectation.source_ref, source);
        assert.deepEqual(refreshed.workUnitResults[0].expectation.source_requirements, [common, note]);
        assert.equal(refreshed.workUnitResults[1].actual, other.actual);
        assert.equal(refreshed.workUnitResults[1].status, 'satisfied');

        const found = { ...prior, status: 'counterexample', actual: '实证面板在右侧，违反后续裁决的左侧要求' };
        recordVerdict(unit, 'updated-verdict', { results: [found, other] }, { userSources });
        const current = read();
        assert.deepEqual(current.workUnitResults.map(row => row.status), ['counterexample', 'satisfied']);
        assert.equal(current.verificationComplete, true);
        writeInitialDesignGoalReport(root, unit.dir, { kind: 'initial_design_delivery', feature: unit.feature, run_id: unit.runId, status: 'HALTED',
          stage: 'construction', complete: false, issues: current.reasons, activity: { calls: 0, active_ms: 0 },
          current_disposition: current, next_action: 'construction', event_count: 0 });
        const report = fs.readFileSync(path.join(unit.dir, 'goal-report.md'), 'utf8');
        assert(report.includes(found.actual) && report.includes('src/index.ets#L1'));
        assert(report.includes(other.actual));

        const title = '显示面板标题。';
        sources.push({ source_ref: 'native:related#title', text: title, sha256: hash(title), continuation: true });
        const leftWithTitle = { ...narrowed, source_ref: 'native:related#title', source_anchor: title, reason: '同一编号独立的标题要求',
          source_requirements: [common, note], close_condition: '左侧显示面板标题且保留筛选' };
        recordVerdict(unit, 'title-ruling', { corrections: [leftWithTitle] }, { selection: true, userSources: continuationSourceBindings(sources) });
        assert.deepEqual(read().workUnitResults[0].expectation.source_requirements, [common, note, title]);

        const newNote = '面板改用右侧。';
        const latest = { ...narrowed, source_ref: 'native:related#updated-ruling', source_anchor: newNote, reason: '用户明确改口',
          source_requirements: [common, title], expected_result: '面板完整位于右侧', close_condition: '右侧显示面板标题且保留筛选' };
        recordVerdict(unit, 'unissued-updated-ruling', { corrections: [latest] }, { selection: true, userSources: continuationSourceBindings(sources) });
        sources.push({ source_ref: latest.source_ref, text: newNote, sha256: hash(newNote), continuation: true });
        const newBindings = continuationSourceBindings(sources);
        assert.equal(read().workUnitResults[0].expectation.expected_result, narrowed.expected_result);
        assert.match(read().judgmentIssues!['unissued-updated-ruling'].join('\n'), /未随本次请求签发/u);
        recordVerdict(unit, 'ambiguous-replacement', { corrections: [{ ...latest, source_requirements: undefined }] }, { selection: true, userSources: newBindings });
        assert.match(read().judgmentIssues!['ambiguous-replacement'].join('\n'), /用 source_requirements 列明仍有效的条件/u);
        recordVerdict(unit, 'updated-ruling', { corrections: [latest] }, { selection: true, userSources: newBindings });
        const right = read();
        assert.equal(right.candidateSha256, candidate);
        assert.equal(right.workUnitResults[0].status, 'missing_evidence');
        assert.deepEqual(right.workUnitResults[0].expectation.source_requirements, [common, title, newNote]);
        assert.equal(right.workUnitResults[1].actual, other.actual);
        recordVerdict(unit, 'repeating-current-ruling', { corrections: [{ ...latest, source_requirements: undefined }] }, { userSources: newBindings });
        assert.deepEqual(read().judgmentIssues?.['repeating-current-ruling'], ['本次独立判词漏答的原承诺编号：0、1。']);
        recordVerdict(unit, 'replaying-old-ruling', { corrections: [{ ...narrowed, reason: '重复引用第一个裁决' }],
          results: [{ ...prior, actual: '右侧面板显示标题，保留筛选' }, other] }, { userSources: newBindings });
        const reread = read();
        assert.equal(reread.judgmentIssues?.['replaying-old-ruling'], undefined);
        assert.deepEqual(reread.workUnitResults[0].expectation.source_requirements, [common, title, newNote]);
        assert.deepEqual(reread.workUnitResults.map(row => row.status), ['satisfied', 'satisfied']);
      } finally {
        Object.assign(observations, { readIndependentRequestExpectations: restore, readIndependentDesignComparison: restoreComparison });
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  }]);
}
