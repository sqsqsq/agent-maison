import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openReviewIssues, readableIssueEvidence } from '../../scripts/utils/repair-candidates';
import { runUnitCases } from '../utils/unit-cases';

export function runAll() {
  return runUnitCases([
    { name: 'review issues keep their original identifier and files; a duplicate identifier cannot identify a repair', run() {
      const header = '## 问题清单\n\n| 编号 | 严重程度 | 分类 | 问题描述 | 涉及文件 | 修复建议 |\n|---|---|---|---|---|---|\n';
      const row = '| CR-001 | BLOCKER | 正确性 | 返回错误值 | src/value.ts | 修正返回值 |';
      const [issue] = openReviewIssues(header + row);
      assert.equal(issue.id, 'CR-001');
      assert.deepEqual(issue.files, ['src/value.ts']);
      assert.deepEqual(openReviewIssues(header + row + '\n' + row), []);
    } },
    { name: 'a missing cited line cannot qualify the original evidence file', run() {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-citation-'));
      try {
        fs.writeFileSync(path.join(root, 'result.txt'), 'actual result\n');
        assert.deepEqual(readableIssueEvidence(root, 'See `result.txt:50`.'), []);
        assert.equal(readableIssueEvidence(root, 'See `result.txt:1`.')[0]?.label, 'result.txt');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    } },
  ]);
}
