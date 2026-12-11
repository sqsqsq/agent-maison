import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { clearFrameworkConfigCache, loadFrameworkConfig } from '../../config';
import { loadResolvedProfile } from '../../profile-loader';
import checker from '../../scripts/check-review';
import { prepareExplicitRequest } from '../../scripts/utils/capability-resolution-entry-input';
import { resolveRequestInputs } from '../../scripts/utils/capability-resolution';
import { SpecLoader } from '../../scripts/utils/spec-loader';
import type { RequestCheckContext } from '../../scripts/utils/types';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { fixture } from './request-entry.unit.test';

function reportWith(verdict: string, blockers: number): string {
  const rows = Array.from({ length: blockers }, (_, index) =>
    `| CR-00${index + 1} | BLOCKER | 逻辑错误 | 重现不符合请求的实际值 | src/value.js | 修复返回值 |`);
  return [
    '# Review',
    '## 审查范围', 'src/value.js',
    '## 审查方法', '对照当前请求及目标源码',
    '## 问题清单',
    '| 编号 | 严重程度 | 分类 | 问题描述 | 涉及文件 | 修复建议 |',
    '|---|---|---|---|---|---|',
    ...rows,
    '## 问题统计', '| 严重程度 | 数量 |', '|---|---|', `| BLOCKER | ${blockers} |`, '| MAJOR | 0 |', '| MINOR | 0 |',
    '## 修复建议', '见问题清单',
    '## 结论', '**审查结论**: ' + verdict,
  ].join('\n');
}

async function checkNamedReview(report?: string) {
  const { root, framework, options } = fixture('review');
  try {
    const request = prepareExplicitRequest(options);
    if (report) {
      fs.mkdirSync(path.dirname(request.inputs.review_report), { recursive: true });
      fs.writeFileSync(request.inputs.review_report, report, 'utf8');
    }
    const ctx: RequestCheckContext = {
      subject: 'request', request, reportDir: request.reportDir, phase: 'review', projectRoot: root,
      frameworkRoot: framework, frameworkRel: 'framework', harnessRoot: path.join(framework, 'harness'),
      phaseRule: new SpecLoader(root, undefined, undefined, framework).loadPhaseRule('review'),
      resolvedProfile: loadResolvedProfile(root, loadFrameworkConfig(root), framework),
      resolvedInputs: resolveRequestInputs(root, framework, request),
      factsContext: { subject: { request_sha256: request.request_sha256, report_dir: request.reportDir },
        first_phase: 'review', source_paths: request.targets.files, required_input_snippets: [] },
    };
    return await checker.check(ctx);
  } finally { fs.rmSync(root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
}

export function runAll() {
  return runUnitCasesAsync([
    { name: 'named review reports its own missing report', async run() {
      const checks = await checkNamedReview();
      assert(checks.some(check => check.id === 'review_report_exists' && check.status === 'FAIL'));
    } },
    { name: 'named review accepts the format of a negative verdict backed by original findings', async run() {
      const checks = await checkNamedReview(reportWith('不通过', 2));
      assert(checks.some(check => check.id === 'conclusion_with_verdict' && check.status === 'PASS'));
      assert(checks.some(check => check.id === 'CR-001' && check.status === 'FAIL'));
      assert(checks.some(check => check.id === 'CR-002' && check.status === 'FAIL'));
    } },
    { name: 'an open mandatory issue blocks named review even with a positive report heading', async run() {
      const checks = await checkNamedReview(reportWith('通过', 1));
      assert(checks.some(check => check.id === 'CR-001' && check.status === 'FAIL' && check.severity === 'BLOCKER'));
    } },
  ]);
}
