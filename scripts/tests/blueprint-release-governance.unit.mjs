// 官方历史治理断言：P1 蓝图计划及其归档任务把整仓发布门禁委托给 m5/MG，P1 自身不执行、不宣称。
// 读取官方计划与 OpenSpec 归档，不随 DevKit 发出；蓝图运行行为由公共套件 component-blueprint 验证。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('P1 release semantics fixture keeps whole-repo release gates delegated', () => {
  const plansDir = path.join(repo, '.cursor/plans');
  const planName = fs.readdirSync(plansDir).find(name => name.includes('P1_App部件发现蓝图与调和'));
  assert.ok(planName, 'P1 plan 未找到');
  const plan = fs.readFileSync(path.join(plansDir, planName), 'utf8');
  const tasks = fs.readFileSync(path.join(repo, 'openspec/changes/archive/2026-09-04-app-component-blueprint-and-reconciliation/tasks.md'), 'utf8');
  const releaseContract = `${plan}\n${tasks}`;
  assert.ok(plan.includes('version: 3.1.0'), 'P1 plan 窗口版本不符');
  assert.ok(!/status:\s*(pending|in_progress)|- \[ \] 6\.6/.test(releaseContract), 'P1 release 待办状态应与 m5/MG 批次收口事实一致');
  for (const phrase of ['总计划 m5/MG', 'P1 不执行、不勾选、不宣称']) assert.ok(releaseContract.includes(phrase), `缺 release 委托声明：${phrase}`);
  for (const command of ['node scripts/check-plan-version.mjs --release', 'npm run release:verify']) {
    assert.ok(releaseContract.includes(command), `委托命令未显式披露：${command}`);
  }
  assert.match(tasks, /6\.6[^\n]*整仓[\s\S]*?P1 不执行、不勾选、不宣称/, 'tasks 未冻结 release 边界');
});
