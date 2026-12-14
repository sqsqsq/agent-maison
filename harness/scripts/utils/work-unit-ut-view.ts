import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { resolveProbeFrameworkRoot } from '../../repo-layout';
import { realProjectPath } from './project-relative-path';
import { workUnitToolCurrent, type WorkUnitToolObservation } from './work-unit-tools';

/** Index the named cases present in signed native results. The verifier chooses the relevant cases. */
export function renderUtCaseLocations(projectRoot: string, tool: WorkUnitToolObservation): string {
  if (tool.operation !== 'ut' || !tool.executed || !tool.observations?.length
    || !workUnitToolCurrent(projectRoot, resolveProbeFrameworkRoot(projectRoot), tool, false)) return '';

  const signed = new Map(tool.evidence.map(ref => [ref.path, ref.sha256]));
  const sections: string[] = [];
  for (const ref of tool.observations) {
    if (!/\.json$/iu.test(ref.path) || signed.get(ref.path) !== ref.sha256) continue;
    try {
      const file = realProjectPath(projectRoot, ref.path, 'UT 原件');
      const bytes = fs.readFileSync(file);
      if (createHash('sha256').update(bytes).digest('hex') !== ref.sha256) continue;
      const result = JSON.parse(bytes.toString('utf8'))?.testResult;
      const cases = ['passed_tests', 'failures'].flatMap(key => {
        const rows: unknown = result?.[key];
        if (!Array.isArray(rows)) return [];
        return rows.flatMap((row, index) => {
          const test = typeof row?.test === 'string' ? row.test.replace(/\s+/gu, ' ').trim() : '';
          if (!test || test === '<unknown>') return [];
          const suite = typeof row.suite === 'string' ? row.suite.replace(/\s+/gu, ' ').trim() : '';
          return [`  #/testResult/${key}/${index} ${suite ? suite + ' / ' : ''}${test}`];
        });
      });
      if (cases.length) sections.push(ref.path, ...cases);
    } catch { /* Missing or unreadable originals have no locator to display. */ }
  }
  return sections.length ? ['UT 具名用例索引。文件路径与下方 JSON Pointer 可合并引用。按承诺核对相应用例的实际结果。', ...sections].join('\n') : '';
}
