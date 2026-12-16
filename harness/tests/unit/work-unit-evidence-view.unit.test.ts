import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { renderPriorEvidence, renderToolEvidence } from '../../scripts/utils/work-unit-evidence-view';
import { sha256File } from '../../scripts/utils/evidence-bytes';
import type { CaseResultV1, StepResultV1 } from '../../scripts/utils/hylyre-result-protocol';
import { reduceCase } from '../../scripts/utils/hylyre-crossrow-verifier';
import type { WorkUnitToolObservation } from '../../scripts/utils/work-unit-tools';
import { runUnitCases } from '../utils/unit-cases';

function pathsIn(text: string): Map<string, boolean> {
  const paths = new Map<string, boolean>();
  const directories: string[] = [];
  for (const line of text.split('\n')) {
    const pathLine = /^( +)(.+)$/.exec(line);
    if (!pathLine) {
      directories.length = 0;
      continue;
    }
    const level = pathLine[1].length / 2 - 1;
    assert(level <= directories.length);
    directories.length = level;
    const entry = pathLine[2];
    if (entry.endsWith('/')) directories.push(entry);
    else paths.set(directories.join('') + entry.replace(/ \*$/u, ''), entry.endsWith(' *'));
  }
  return paths;
}

const refs = (paths: readonly string[]) => paths.map(path => ({ path, sha256: 'b'.repeat(64) }));
const toolDir = 'doc/features/sort-list/testing/reports/independent-device-tool';
const report = `${toolDir}/script-report.json`;
const screens = [
  `${toolDir}/TC-1/before-screenshot.png`, `${toolDir}/TC-1/before-ui-texts.txt`, `${toolDir}/TC-1/screenshot.png`,
  `${toolDir}/TC-1/ui-texts.txt`, `${toolDir}/TC-1/case-result.json`,
  `${toolDir}/TC-2/before-action/ui-dump.json`, `${toolDir}/TC-2/failed-step/screenshot.png`,
  `${toolDir}/TC-2/failed-step/ui-dump.json`, `${toolDir}/TC-2/case-result.json`,
];

export function runAll() {
  return runUnitCases([{
    name: 'device observations retain both action screens and failure captures under their own case paths',
    run() {
      const detail = `点按列标题后排序方向错误；TC-2 等待工具栏超时，未取得操作后结果；原件 ${report}`;
      const input = `${toolDir}/independent-test-plan.md`;
      const artifact = 'build/phone/sort-list.hap';
      const target = 'src/feature/SortList.ets';
      const testing: WorkUnitToolObservation = { invoke_id: 'independent-device-tool', operation: 'testing', executed: true,
        successful: false, conclusive_failure: true, detail, evidence: refs([report, input, ...screens]), observations: refs(screens),
        binding: { targets: [target], execution_sha256: 'a'.repeat(64), artifacts: refs([artifact]) } };
      const view = renderToolEvidence([testing]);
      assert.match(view, /testing independent-device-tool（实跑失败）/u);
      assert(view.includes(detail));
      assert(view.includes(report));
      assert.match(view, /TC-1\/\n +before-screenshot\.png \*[\s\S]*TC-2\/\n[\s\S]*failed-step\/\n +screenshot\.png \*/u);
      assert.deepEqual(pathsIn(view), new Map([[report, false], [input, false], ...screens.map(path => [path, true] as const),
        [target, false], [artifact, false]]));
      assert(!view.includes(testing.binding!.execution_sha256));
      assert(view.length < JSON.stringify([testing]).length);
    },
  }, {
    name: 'device cases expose paired capture times, observed conditions and execution gaps from registered originals',
    run() {
      const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-device-view-'));
      try {
        const originals: WorkUnitToolObservation['evidence'] = [];
        const write = (file: string, text: string, observed = true) => {
          const abs = path.join(projectRoot, file);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, text);
          const ref = { path: file, sha256: sha256File(abs)! };
          if (observed) originals.push(ref);
          return ref;
        };
        const step = (index: number, kind: string, role: StepResultV1['role'], outcome: StepResultV1['outcome'],
          artifacts: StepResultV1['artifacts'] = []): StepResultV1 => ({
          index, kind, role, outcome, artifacts, device_session: outcome.status !== 'blocked', duration_ms: 12,
          selector: null, diagnostic: null, extensions: {},
        });
        const selector = (kind: string, value: string): NonNullable<StepResultV1['selector']> => ({
          request: { kind, value }, resolution: { state: 'unique', candidate_count: 1, selected: null, candidates: [] },
        });
        const action = (index: number, operation: string, target: StepResultV1['selector'] = null, facts?: Record<string, unknown>): StepResultV1 => ({
          ...step(index, operation, 'action', { status: 'passed', observation: { kind: 'action', operation, performed: true, facts } }),
          selector: target,
        });
        const presence: StepResultV1 = { ...step(2, 'wait_for', 'assertion', {
          status: 'passed', observation: { kind: 'assertion', assertion_type: 'presence', matched: true },
        }), selector: { request: { kind: 'composite', value: 'option', constraints: { primary: 'by_id', enabled: true, selected: false } },
          resolution: { state: 'unique', candidate_count: 1, selected: { id: 'option' }, candidates: [] } } };
        const property = step(3, 'get_component_property', 'action', {
          status: 'passed', observation: { kind: 'action', performed: true, facts: { property: 'checked', value: true } },
        });
        const caseRecord = (id: string, steps: StepResultV1[], before: string[], after: string[], lastAction: number | undefined,
          changes: string[]) => {
          const dir = `${toolDir}/${id}`;
          const actual = { id, steps, expected_check_mode: 'disabled_by_flag' } as const;
          const reduced = reduceCase(actual as CaseResultV1);
          const original = write(dir + '/case-result.json', JSON.stringify({ ...actual, ...reduced })).path;
          const input = write(dir + '/request-steps.json', '[]').path;
          const head = write(dir + '/before-action/request-steps.json', '[]').path;
          return { id: 'request_device_native', status: reduced.execution === 'completed' ? 'PASS' : 'FAIL',
            details: '', affected_files: [original, input, head, ...before, ...after],
            structured: { request_device_case: { tc_id: id }, request_device_case_source: { original },
              request_device_screen_facts: { ...(lastAction === undefined ? {} : { last_action: { step: lastAction, operation: 'touch' } }), before, after,
                comparison: { changes, screenshot_identical: false } } } };
        };
        const pictures = (id: string, before: string) => {
          const dir = `${toolDir}/${id}`;
          return [
            [write(dir + '/before-screenshot.png', before).path, write(dir + '/before-ui-dump.json', '{}').path],
            [write(dir + '/screenshot.png', 'same final screen').path, write(dir + '/ui-dump.json', '{}').path],
          ];
        };
        const [aBefore, aAfter] = pictures('PAIR-A', 'first row marked');
        const [bBefore, bAfter] = pictures('PAIR-B', 'second row marked');
        assert.equal(sha256File(path.join(projectRoot, aAfter[0])), sha256File(path.join(projectRoot, bAfter[0])));
        assert.notEqual(sha256File(path.join(projectRoot, aBefore[0])), sha256File(path.join(projectRoot, bBefore[0])));
        const a = caseRecord('PAIR-A', [action(0, 'touch', selector('by_id', 'first_option')), action(1, 'wait'),
          action(2, 'touch', selector('by_id', 'confirm'))], aBefore, aAfter, 3, ['页面已切换']);
        const b = caseRecord('PAIR-B', [action(0, 'input', selector('by_id', 'filter_field'), { text: 'private-input-value' }),
          action(1, 'touch', selector('by_text', 'private-predicate-text')), presence, property,
          action(4, 'get_component_property', selector('by_id', 'token:private-query-key'), { property: 'text', value: 'private-query-value' })], bBefore, bAfter, 2,
          ['控件树报告的页面路径不同，未逐项对比控件']);

        const failed = write(`${toolDir}/STOP/failures/step-1.png`, 'failed action');
        const unregistered = write(`${toolDir}/STOP/screenshot.png`, 'unregistered image', false);
        const failedStep = { ...step(1, 'touch', 'action', { status: 'failed', failure: { domain: 'selector', code: 'selector.not_found' } },
          [{ kind: 'screenshot', path: 'step-1.png', sha256: failed.sha256 }]), selector: selector('by_id', 'record_123456789') };
        const stop = caseRecord('STOP', [action(0, 'touch'), failedStep, step(2, 'wait_for', 'assertion', {
          status: 'blocked', cause: { type: 'prior_step', step_index: 1 },
        }), { ...step(3, 'touch', 'action', { status: 'blocked', cause: { type: 'prior_step', step_index: 1 } }),
          selector: selector('by_id', 'planned_only_target') }],
        [], [unregistered.path], 4, ['无变化']);
        const early = { id: 'request_device_native', details: '设备操作前拒绝', structured: { request_device_case: { tc_id: 'EARLY' } } };
        const unknownScreen = write(`${toolDir}/UNKNOWN/screenshot.png`, 'screen without a verified step');
        const unknown = caseRecord('UNKNOWN', [], [], [unknownScreen.path], undefined, ['无对比']);
        const other = write(`${toolDir}/PAIR-A/runtime.log`, 'late supplementary report');
        const tool: WorkUnitToolObservation = { invoke_id: 'device-tool', operation: 'testing', executed: true, successful: false,
          conclusive_failure: true, detail: '已交回部分用例', observations: originals,
          evidence: [write(report, JSON.stringify({ checks: [a, b, stop, early, unknown] }), false), ...originals] };
        const view = renderToolEvidence([tool], projectRoot);
        assert.match(view, /每个 #\/steps\/… 分别接到同例 case-result\.json 路径后引用/u);
        assert.match(view, /画面只证明采集时的状态，判断变化需能区分前后/u);
        const fromA = view.slice(view.indexOf('PAIR-A 原件目录'), view.indexOf('PAIR-B 原件目录'));
        const fromB = view.slice(view.indexOf('PAIR-B 原件目录'), view.indexOf('STOP 原件目录'));
        const stopped = view.slice(view.indexOf('STOP 原件目录'), view.indexOf('EARLY 缺'));
        assert.match(fromA, /无原生断言，原生核验无结论\n#\/steps\/0 touch by_id=first_option 已执行\n#\/steps\/1 wait 计时结束\n#\/steps\/2 touch by_id=confirm 已执行/u);
        assert.match(fromA, /步骤原件 case-result\.json \*\n步骤输入 before-action\/request-steps\.json、request-steps\.json（可定位计划，不能证明已执行）/u);
        assert.doesNotMatch(view, /request-steps\.json \*/u);
        assert.match(fromA, /前屏（第 3 步前） before-screenshot\.png \*、before-ui-dump\.json \*。末次计划操作 touch case-result\.json#\/steps\/2（已执行）\n末屏（该操作后结束） screenshot\.png \*、ui-dump\.json \*/u);
        assert.match(fromA, /原报告未区分页面路径不同与结构变化，无法可靠逐项对比/u);
        assert.match(fromB, /#\/steps\/0 input by_id=filter_field 已执行\n#\/steps\/1 touch by_text 已执行\n#\/steps\/2 wait_for by_id=option（条件 enabled=true、selected=false） 所写存在条件成立\n#\/steps\/3 读取控件属性 checked=true/u);
        assert.match(fromB, /#\/steps\/4 读取控件属性 text（值见原生步骤）/u);
        assert.doesNotMatch(view, /private-input-value|private-predicate-text|record_123456789|planned_only_target|private-query/u);
        assert.match(fromB, /前屏（第 2 步前） before-screenshot\.png[^\n]*末次计划操作 touch case-result\.json#\/steps\/1（已执行）\n末屏（用例结束） screenshot\.png[^\n]*最后到达 get_component_property case-result\.json#\/steps\/4/u);
        assert.match(fromB, /控件树报告的页面路径不同，未逐项对比控件/u);
        assert.match(stopped, /#\/steps\/1 touch 失败（selector\.not_found）\n#\/steps\/2 wait_for 阻塞未执行\n#\/steps\/3 touch 阻塞未执行/u);
        assert.match(stopped, /前屏（第 4 步前） （无可读截图）。末次计划操作 touch case-result\.json#\/steps\/3（未执行）\n末屏（用例结束） （无可读截图）。最后到达 touch case-result\.json#\/steps\/1（失败）/u);
        assert.match(stopped, /失败步骤原件 #\/steps\/1 failures\/step-1\.png \*/u);
        assert.match(view, /EARLY 缺可读的登记步骤原件及可核实的画面时点。 设备操作前拒绝/u);
        assert.doesNotMatch(stopped, /截图文件字节不同/u);
        assert.match(view, /末屏（未核实到达时点） screenshot\.png \*/u);
        assert.match(view, /完整对照见对应检查下 \/structured\/request_device_screen_facts\/comparison/u);
        assert.match(fromB, /两屏对照 .*详见 #\/checks\/1/u);
        for (const [section, entry] of [[fromA, a], [fromB, b], [stopped, stop]] as const) {
          const original = entry.structured.request_device_case_source.original;
          const stored: CaseResultV1 = JSON.parse(fs.readFileSync(path.join(projectRoot, original), 'utf8'));
          const fragments = [...section.matchAll(/#\/steps\/(\d+)(?=[、 。\n（]|$)/gu)].map(([, index]) => Number(index));
          assert.deepEqual([...new Set(fragments)].sort(), stored.steps.map(step => step.index));
          for (const index of fragments) assert.equal(stored.steps[index]?.index, index);
        }
        const outline = pathsIn(view);
        const indexed = new Set([...a.affected_files, ...b.affected_files]);
        assert.deepEqual(outline, new Map([[report, false],
          ...originals.filter(ref => !indexed.has(ref.path)).map(ref => [ref.path, !ref.path.endsWith('/request-steps.json')] as const)]));
        assert.equal(outline.get(failed.path), true);
        assert.equal(outline.get(unknownScreen.path), true);
        assert.equal(outline.get(other.path), true);
        assert(!outline.has(unregistered.path));

        fs.writeFileSync(path.join(projectRoot, aBefore[0]), 'changed outside the recorded tool run');
        const reused = renderToolEvidence([tool], projectRoot);
        assert.match(reused, /前屏（第 3 步前） before-ui-dump\.json \*（无可读截图）/u);
        assert.match(reused, /前屏（第 2 步前） before-screenshot\.png \*/u);
        assert.equal(pathsIn(reused).get(aBefore[0]), true);
      } finally { fs.rmSync(projectRoot, { recursive: true, force: true }); }
    },
  }, {
    name: 'one return expands each distinct target set once and points later tools to its first owner',
    run() {
      const first = ['src/b.ts', 'src/a.ts'];
      const other = ['src/b.ts', 'src/c.ts'];
      const tool = (invoke_id: string, operation: WorkUnitToolObservation['operation'], targets: string[]): WorkUnitToolObservation => ({
        invoke_id, operation, executed: true, successful: true, detail: `${invoke_id} detail`, evidence: [],
        binding: { targets, execution_sha256: invoke_id },
      });
      const view = renderToolEvidence([
        tool('compile-first', 'compile', first), tool('ut-same', 'ut', [...first].reverse()),
        tool('testing-other', 'testing', other), tool('ut-other', 'ut', [...other].reverse()),
      ]);
      assert.equal((view.match(/^受测目标$/gmu) ?? []).length, 2);
      assert.match(view, /ut ut-same（执行通过）\nut-same detail\n受测目标同 compile-first/u);
      assert.match(view, /ut ut-other（执行通过）\nut-other detail\n受测目标同 testing-other/u);
      assert.deepEqual([...pathsIn(view.slice(0, view.indexOf('ut ut-same'))).keys()].sort(), [...first].sort());
      assert.deepEqual([...pathsIn(view.slice(view.indexOf('testing testing-other'), view.indexOf('ut ut-other'))).keys()].sort(), [...other].sort());
      assert.match(renderToolEvidence([tool('ut-alone', 'ut', first)]), /\n受测目标\n/u);
    },
  }, {
    name: 'a single observation stays directly usable and skipped or partial tools keep their actual reasons',
    run() {
      const screenshot = `${toolDir}/ui-dump.json`;
      const partial: WorkUnitToolObservation = { invoke_id: 'partial', operation: 'testing', executed: true, successful: false,
        detail: '首项工具操作已完成，另一项缺安装回执', evidence: refs([report, screenshot]), observations: refs([screenshot]) };
      const refused: WorkUnitToolObservation = { invoke_id: 'read-only', operation: 'testing', executed: false, successful: false,
        detail: '当前原请求未授权设备清除数据', evidence: [] };
      const view = renderToolEvidence([partial, refused]);
      assert(view.includes(`${screenshot} *`));
      assert(view.includes(partial.detail) && view.includes(refused.detail));
      assert.match(view, /testing partial（已执行，结论不完整）/u);
      assert.match(view, /testing read-only（无可采信的执行）/u);
      assert.doesNotMatch(view, /执行通过|实跑失败/u);
      assert.deepEqual(pathsIn(view), new Map([[report, false], [screenshot, true]]));
    },
  }, {
    name: 'historical locations stay on their own candidate and retain explicit gaps and reuse status',
    run() {
      const selection = 'doc/features/sort-list/goal-runs/run/phases/work-unit-verifier/select/design-result.json';
      const ut = 'doc/features/sort-list/ut/reports/unit/actual.json';
      const direct = `${toolDir}/ui-dump.json`;
      const prior = { candidate: 'previous-candidate', selection,
        tools: [{ operation: 'testing', expired: true, originals: [report, direct, ...screens, report] },
          { operation: 'ut', expired: false, originals: [ut] }],
        missing: [{ expectation: 0, missing: '未观察到列表末尾的数量' }],
      };
      const view = renderPriorEvidence(prior);
      assert(view.includes(`历史候选 ${prior.candidate}`) && view.includes(selection));
      assert.match(view, /testing（原件对当前候选已过期）[\s\S]*ut（仍可用于当前候选）/u);
      assert.match(view, /历史缺证 0 未观察到列表末尾的数量/u);
      assert(view.includes(direct) && view.includes(ut));
      assert.deepEqual(pathsIn(view), new Map([report, direct, ...screens, ut].map(path => [path, false])));
      assert(view.length < JSON.stringify(prior).length);
    },
  }]);
}
