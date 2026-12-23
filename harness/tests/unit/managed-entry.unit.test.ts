import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { ENTRY_SECTIONS, entryWithSection, mergeEntry, renderEntry } from '../../scripts/utils/managed-entry';
import { buildAgentsTemplateVars, renderAgentsTemplate } from '../../scripts/utils/template-renderer';
import type { UnitCaseResult } from '../run-unit';

const repo = path.resolve(__dirname, '../../..');
const template = fs.readFileSync(path.join(repo, 'templates/AGENTS.md.template'), 'utf8');
const vars = buildAgentsTemplateVars({ project_name: 'demo', project_profile: { name: 'generic' }, materialized_adapters: ['codex'] },
  { entryFile: 'AGENTS.md', projectRoot: repo, frameworkRoot: repo });
const V1 = renderEntry(template, vars);
const V2 = renderEntry(`${template}\n新版多出的一句。\n`, vars);
/** 3.0.0 和更早的版本整份生成，没有任何标记。 */
const LEGACY = renderAgentsTemplate(template, vars);
const OWN = '# 我们自己的约定\n\n- 提交前先跑 lint\n';
const crlf = (text: string): string => text.replace(/\r?\n/g, '\r\n');

function written(result: ReturnType<typeof mergeEntry>, effect: 'created' | 'updated' | 'unchanged'): string {
  assert.equal(result.effect, effect, JSON.stringify(result).slice(0, 300));
  return (result as { content: string }).content;
}
function kept(result: ReturnType<typeof mergeEntry>, reason: RegExp): void {
  assert.equal(result.effect, 'conflict', JSON.stringify(result).slice(0, 300));
  assert.match((result as { reason: string }).reason, reason);
}

const cases: Array<{ name: string; run: () => void }> = [
  { name: '新文件直接写；宿主自有入口只在末尾接上受管段，再来一次不动；升级只换段内', run() {
    assert.equal(written(mergeEntry(undefined, V1), 'created'), V1);
    for (const own of [OWN, crlf(OWN), OWN.trimEnd()]) {
      const first = written(mergeEntry(own, V1), 'updated');
      assert(first.startsWith(own), '自有内容一字不改');
      if (own.includes('\r\n')) assert(!/[^\r]\n/.test(first), '沿用原文件换行');
      written(mergeEntry(first, V1), 'unchanged');
      const tail = '\n## 团队补充\n';
      const next = written(mergeEntry(first + tail, V2), 'updated');
      assert(next.startsWith(own) && next.endsWith(tail) && next.includes('新版多出的一句'));
      assert.equal(next.split('<!-- agent-maison:entry ').length, 2, '只有一段');
    }
    // 成员按 autocrlf 拉取时模板和片段都是 CRLF：同一段内容，不能算改动，更不能写出双回车
    const checkedOut = renderEntry(crlf(template), Object.fromEntries(Object.entries(vars).map(([key, value]) => [key, crlf(value)])));
    assert.equal(checkedOut, V1);
    written(mergeEntry(crlf(OWN + V1), checkedOut), 'unchanged');
    // 只是提到 framework 的自有文件不能当成我们生成的
    const mention = '# 约定\n\nframework/ 由 Maison 发布，不要手改。\n';
    assert(written(mergeEntry(mention, V1), 'updated').startsWith(mention));
  } },
  { name: '段内有手工改动或标记残缺就保留；用户同意后才换，段外内容仍在', run() {
    const edited = OWN + V1.replace('## 一、', '## 一（改）、') + '尾巴\n';
    assert.notEqual(edited, OWN + V1 + '尾巴\n');
    kept(mergeEntry(edited, V2), /手工改动/);
    const replaced = mergeEntry(edited, V2, { overwrite: true });
    const content = written(replaced, 'updated');
    assert((replaced as { replaced?: boolean }).replaced && content.startsWith(OWN) && content.endsWith('尾巴\n') && !content.includes('（改）'));
    const broken = V1.replace('<!-- /agent-maison:entry -->', '');
    kept(mergeEntry(broken, V2), /结束标记不见了/);
    written(mergeEntry(broken, V2, { overwrite: true }), 'updated');
  } },
  { name: '早先版本整份生成的入口：没改过就换成受管段；前后加过内容只换生成的部分；对不上就保留', run() {
    written(mergeEntry(written(mergeEntry(LEGACY, V1), 'updated'), V1), 'unchanged');
    const old = LEGACY.replace('## 一、', '## 旧标题一、');
    kept(mergeEntry(old, V1), /整份生成/);
    assert(!written(mergeEntry(old, V1, { former: () => [old] }), 'updated').includes('旧标题'), '和旧包生成的一致，说明没人改过');
    const extended = `${OWN}\n${old.trimEnd()}\n\n## 团队补充\n`;
    const next = written(mergeEntry(extended, V1, { former: () => [old] }), 'updated');
    assert(next.startsWith(OWN) && next.endsWith('\n\n## 团队补充\n') && !next.includes('旧标题'));
    written(mergeEntry(crlf(old), V1, { former: () => [old] }), 'updated');
  } },
  { name: '插件小段单独更新，不算手工改动；小段自己被改过时随整段更新原样留下', run() {
    const key = ENTRY_SECTIONS[0];
    const installed = entryWithSection(V1, key, '', '### 插件命令\n\n- /demo', false)!;
    assert(installed.includes('/demo'));
    const withPlugin = renderEntry(template, { ...vars, [key]: '### 插件命令\n\n- /demo' });
    written(mergeEntry(installed, withPlugin), 'unchanged');
    assert(written(mergeEntry(installed, V2), 'updated').includes('新版多出的一句'));
    const touched = installed.replace('- /demo', '- /demo（团队备注）');
    const next = written(mergeEntry(touched, V2), 'updated');
    assert(next.includes('（团队备注）') && next.includes('新版多出的一句'));
  } },
];

export function runAll(): UnitCaseResult[] {
  return cases.map(test => {
    const endUnitCase = beginUnitCase(test.name);
    if (!endUnitCase) return discoveryResult(test.name);
    try { test.run(); return { name: test.name, ok: true }; }
    catch (error) { return { name: test.name, ok: false, error: (error as Error).stack }; }
    finally { endUnitCase(); }
  });
}
