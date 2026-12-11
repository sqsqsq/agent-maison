import { runUnitCasesAsync } from '../utils/unit-cases';
// goal-runner-detach.unit.test.ts — `--detach` launcher argv/run-id + orphan guard

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, spawnSync } from 'child_process';
import {
  buildDetachedChildArgv,
  evaluateForegroundSurvival,
  main as runGoalRuntime,
  resolveDetachedPreloadPath,
  resolveOrphanedIncompleteRun,
  waitForDetachedStartup,
} from '../../scripts/goal-runner';
import { buildInitialDesignGoalManifest, newRunId, resolveRawRunInput } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { FEATURE_LOCK_NAME } from '../../scripts/utils/goal-run-lock';
import type { UnitCaseResult } from '../run-unit';
import { withRuntimeTest } from '../utils/runtime-test-control';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

function mkFeatureRunsDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'goal-orphan-'));
}

function writeFeatureLock(dir: string, rec: Record<string, unknown>): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, FEATURE_LOCK_NAME), JSON.stringify(rec), 'utf-8');
}

function writeRunEvents(dir: string, runId: string, events: Array<Record<string, unknown>>): void {
  const manifest = buildInitialDesignGoalManifest({ feature: 'demo', run_id: runId, adapter: 'codex', requirement: 'Keep the original delivery',
    initial_design: { completion_target: 'feature', requested_results: ['Keep the original delivery'], requested_phases: [] } }, { projectRoot: dir });
  const { eventsPath } = createGoalRun({ projectRoot: dir, manifest, chain: [] });
  fs.appendFileSync(eventsPath, events.map(event => JSON.stringify({ ts: new Date().toISOString(), run_id: runId, ...event })).join('\n') + '\n');
  const lock = JSON.parse(fs.readFileSync(path.join(dir, FEATURE_LOCK_NAME), 'utf8'));
  writeFeatureLock(dir, { ...lock, report_dir: manifest.report_dir, run_mode: 'authoritative' });
}

/** Stale-by-heartbeat lock: same host + alive pid + very old updated_at. */
function staleLock(runId: string): Record<string, unknown> {
  const old = new Date(Date.now() - 1000 * 60 * 60 * 4).toISOString(); // 4h ago > 90m TTL
  return {
    ownerId: 'o1',
    // plan e7c2a4d8 T1e：同机活 pid 永不判 stale（heartbeat 超时只 busy）——stale
    // fixture 须用已消失的 pid（owner 进程退出才是孤儿语义）。
    pid: 999999999,
    hostname: os.hostname(),
    started_at: old,
    updated_at: old,
    run_id: runId,
  };
}

const cases: Array<{ name: string; run: () => void | Promise<void> }> = [
  {
    name: 'detach preload is absolute and loads from a dependency-free consumer cwd',
    run: () => {
      const consumerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-detach-cwd-'));
      try {
        const preload = resolveDetachedPreloadPath();
        assert(path.isAbsolute(preload), `preload must be absolute: ${preload}`);
        const result = spawnSync(process.execPath, ['-r', preload, '-e', 'process.stdout.write("ready")'], {
          cwd: consumerRoot,
          encoding: 'utf-8',
          timeout: 30_000,
          windowsHide: true,
        });
        assert(result.status === 0, `preload failed from consumer cwd: ${result.stderr ?? ''}`);
        assert(result.stdout === 'ready', `unexpected child output: ${result.stdout ?? ''}`);
      } finally {
        fs.rmSync(consumerRoot, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'buildDetachedChildArgv: fresh run drops --detach, adds --detached-child + --run-id',
    run: () => {
      const raw = ['--feature', 'bc', '--requirement', 'x', '--adapter', 'chrys', '--detach'];
      const out = buildDetachedChildArgv(raw, '20260101T000000Z', { resume: false });
      assert(!out.includes('--detach'), out.join(' '));
      assert(out.includes('--detached-child'), out.join(' '));
      const i = out.indexOf('--run-id');
      assert(i >= 0 && out[i + 1] === '20260101T000000Z', out.join(' '));
      // original args preserved
      assert(out.includes('--feature') && out[out.indexOf('--feature') + 1] === 'bc', out.join(' '));
      assert(out.includes('--adapter') && out[out.indexOf('--adapter') + 1] === 'chrys', out.join(' '));
    },
  },
  {
    name: 'buildDetachedChildArgv: resume run does NOT add --run-id (id carried by --resume)',
    run: () => {
      const raw = ['--resume', '20260101T010101Z', '--feature', 'bc', '--detach', '--force-resume'];
      const out = buildDetachedChildArgv(raw, '20260101T010101Z', { resume: true });
      assert(!out.includes('--detach'), out.join(' '));
      assert(out.includes('--detached-child'), out.join(' '));
      assert(!out.includes('--run-id'), `resume must not inject --run-id: ${out.join(' ')}`);
      assert(out.includes('--resume') && out[out.indexOf('--resume') + 1] === '20260101T010101Z', out.join(' '));
      assert(out.includes('--force-resume'), out.join(' '));
    },
  },
  {
    name: 'buildDetachedChildArgv: pre-existing --run-id is replaced canonically',
    run: () => {
      const raw = ['--feature', 'bc', '--run-id', 'STALE', '--detach'];
      const out = buildDetachedChildArgv(raw, 'CANON', { resume: false });
      const occurrences = out.filter((a) => a === '--run-id').length;
      assert(occurrences === 1, `exactly one --run-id expected: ${out.join(' ')}`);
      assert(!out.includes('STALE'), `stale run-id value must be dropped: ${out.join(' ')}`);
      assert(out[out.indexOf('--run-id') + 1] === 'CANON', out.join(' '));
    },
  },
  {
    name: '6fd6c8c1: 父入口把无人值守选择转成共同授权输入并透传（--detached-child 本身不授权）',
    run: () => {
      const fresh = buildDetachedChildArgv(['--feature', 'bc', '--detach'], 'R1', { resume: false });
      assert(fresh.filter(a => a === '--authorize-autonomy').length === 1, fresh.join(' '));
      assert(fresh.includes('--detached-child'), fresh.join(' '));
      const resume = buildDetachedChildArgv(['--resume', 'R1', '--detach', '--authorize-autonomy'], 'R1', { resume: true });
      assert(resume.filter(a => a === '--authorize-autonomy').length === 1, '已显式授权不得重复注入');
      const plain = buildDetachedChildArgv(['--feature', 'bc'], 'R1', { resume: false });
      assert(!plain.includes('--detach'), plain.join(' '));
      const policy = require('../../scripts/utils/runtime-policy').resolveTaskAutomationPolicy as (
        input: { fullDelivery: boolean; autonomyAuthorized?: boolean },
      ) => { automaticDesignRepair: boolean; source: string };
      assert(policy({ fullDelivery: true }).automaticDesignRepair === false, '无共同授权时不得自动化设计修订');
      const authorized = policy({ fullDelivery: true, autonomyAuthorized: true });
      assert(authorized.automaticDesignRepair === true && authorized.source === 'session_authorization', '共同授权输入生效');
      assert(policy({ fullDelivery: false, autonomyAuthorized: true }).automaticDesignRepair === false, '授权不把单职责请求升级为完整交付');
    },
  },
  {
    name: 'P2-T9 detach startup handshake distinguishes early exit, ready, terminal, and alive timeout',
    run: async () => {
      const script = `
        const fs=require('fs'),path=require('path');
        const [dir,id,mode]=process.argv.slice(1);
        if(mode==='early') process.exit(7);
        else if(mode==='timeout') setTimeout(()=>process.exit(0),1000);
        else setTimeout(()=>{
            fs.mkdirSync(dir,{recursive:true});
            fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({run_id:id}));
            const events=[{type:'run_start',run_id:id}];
            if(mode==='terminal') events.push({type:'run_end',status:'CHAIN_SLICE_COMPLETED'});
            fs.writeFileSync(path.join(dir,'events.jsonl'),events.map(JSON.stringify).join('\\n')+'\\n');
            setTimeout(()=>process.exit(0),200);
          },20);
      `;
      const run = async (mode: string) => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), `goal-detach-startup-${mode}-`));
        const rel = 'doc/features/demo/goal-runs/run-1';
        const dir = path.join(root, ...rel.split('/'));
        fs.mkdirSync(dir, { recursive: true });
        const child = spawn(process.execPath, ['-e', script, dir, 'run-1', mode], { stdio: 'ignore', windowsHide: true });
        let childError: string | undefined;
        child.once('error', error => { childError = error.message; });
        try {
          const result = await waitForDetachedStartup({
            projectRoot: root, reportDirRel: rel, runId: 'run-1', baselineEventCount: 0,
            childExitCode: () => child.exitCode, childError: () => childError,
            childAlive: () => child.exitCode === null,
            timeoutMs: mode === 'timeout' ? 60 : 2_000, pollMs: 5,
          });
          if (mode === 'early') assert(result.state === 'failed' && result.detail.includes('exit=7'), JSON.stringify(result));
          if (mode === 'ready') assert(result.state === 'ready', JSON.stringify(result));
          if (mode === 'terminal') assert(result.state === 'terminal' && result.status === 'CHAIN_SLICE_COMPLETED', JSON.stringify(result));
          if (mode === 'timeout') {
            assert(result.state === 'alive_timeout', JSON.stringify(result));
            assert(child.exitCode === null, 'startup timeout must not kill an active child');
          }
        } finally {
          if (child.exitCode === null) child.kill();
          fs.rmSync(root, { recursive: true, force: true });
        }
      };
      for (const mode of ['early', 'ready', 'terminal', 'timeout']) await run(mode);
    },
  },
  {
    name: 'P2-T12 attach-created keeps one run identity through parent parsing and child argv',
    run: async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-attach-created-'));
      try {
        fs.writeFileSync(path.join(root, 'same.yaml'), 'feature: demo\nrun_id: existing\n');
        fs.writeFileSync(path.join(root, 'other.yaml'), 'feature: demo\nrun_id: other\n');
        for (const args of [
          { feature: 'demo', 'attach-created': 'existing' },
          { feature: 'demo', 'attach-created': 'existing', 'run-id': 'existing' },
          { manifest: 'same.yaml', 'attach-created': 'existing' },
        ]) {
          const raw = resolveRawRunInput(args, root);
          assert(raw.isResume && raw.runId === 'existing', JSON.stringify(raw));
          const child = buildDetachedChildArgv(['--feature', 'demo', '--attach-created', 'existing', '--detach'], raw.runId!, { resume: raw.isResume });
          assert(child.includes('--attach-created') && child[child.indexOf('--attach-created') + 1] === 'existing', child.join(' '));
          assert(!child.includes('--run-id'), `attach child must not gain a second identity: ${child.join(' ')}`);
        }
        for (const bad of [
          { feature: 'demo', 'attach-created': 'existing', resume: 'existing' },
          { feature: 'demo', 'attach-created': 'existing', 'run-id': 'other' },
          { manifest: 'other.yaml', 'attach-created': 'existing' },
        ]) {
          let threw = false;
          try { resolveRawRunInput(bad, root); } catch { threw = true; }
          assert(threw, `identity conflict accepted: ${JSON.stringify(bad)}`);
        }
        let rejected: unknown;
        try { await withRuntimeTest({ root }, () => runGoalRuntime({ args: ['--attach-created', 'existing', '--feature', 'demo', '--runtime-executor', 'detached', '--runtime-owner', 'session'] })); }
        catch (error) { rejected = error; }
        assert(String(rejected).includes('runtime owner, executor'), `wrong owner/transport accepted: ${String(rejected)}`);
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    name: 'newRunId: 时间戳+6hex 随机后缀（六轮 P1：同秒跨工程不碰撞）',
    run: () => {
      const id = newRunId();
      assert(/^\d{8}T\d{6}Z-[0-9a-f]{6}$/.test(id), `unexpected run_id format: ${id}`);
      assert(newRunId() !== newRunId() || newRunId() !== id, '随机后缀应使同秒生成互异');
    },
  },
  {
    name: 'resolveOrphanedIncompleteRun: no feature.lock → null (clean fresh start)',
    run: () => {
      const dir = mkFeatureRunsDir();
      try {
        assert(resolveOrphanedIncompleteRun(dir) === null, 'expected null');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'resolveOrphanedIncompleteRun: stale lock + incomplete run → guides resume',
    run: () => {
      const dir = mkFeatureRunsDir();
      try {
        const runId = '20260101T000000Z';
        writeFeatureLock(dir, staleLock(runId));
        writeRunEvents(dir, runId, [
          { type: 'run_start' },
          { type: 'agent_invoke_start', phase: 'work-unit-author' },
        ]); // no run_end → incomplete
        const r = resolveOrphanedIncompleteRun(dir, dir);
        assert(r !== null && r.runId === runId, JSON.stringify(r));
        assert(typeof r!.reason === 'string' && r!.reason.length > 0, 'reason expected');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'resolveOrphanedIncompleteRun: stale lock + COMPLETED run → null (leftover lock only)',
    run: () => {
      const dir = mkFeatureRunsDir();
      try {
        const runId = '20260101T010101Z';
        writeFeatureLock(dir, staleLock(runId));
        writeRunEvents(dir, runId, [
          { type: 'run_start' },
          { type: 'run_end', status: 'COMPLETED' },
        ]);
        assert(resolveOrphanedIncompleteRun(dir, dir) === null, 'completed run must not block fresh start');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'resolveOrphanedIncompleteRun: a recoverable interruption resumes the same request',
    run: () => {
      const dir = mkFeatureRunsDir();
      try {
        const runId = '20260101T011111Z';
        writeFeatureLock(dir, {
          ownerId: 'interrupted-author', pid: 999999, hostname: os.hostname(),
          started_at: '2026-01-01T01:11:11.000Z', updated_at: '2026-01-01T01:11:11.000Z', run_id: runId,
        });
        writeRunEvents(dir, runId, [
          { type: 'run_start' },
          { type: 'run_end', status: 'HALTED', run_disposition: 'RECOVERY_PENDING' },
        ]);
        const resolved = resolveOrphanedIncompleteRun(dir, dir);
        assert(resolved?.runId === runId, `recoverable interruption lost its run: ${JSON.stringify(resolved)}`);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'resolveOrphanedIncompleteRun: fresh/live lock → null (acquireGoalLocks handles)',
    run: () => {
      const dir = mkFeatureRunsDir();
      try {
        const now = new Date().toISOString();
        writeFeatureLock(dir, {
          ownerId: 'o1', pid: process.pid, hostname: os.hostname(),
          started_at: now, updated_at: now, run_id: '20260101T020202Z',
        });
        assert(resolveOrphanedIncompleteRun(dir) === null, 'live lock must not trigger orphan guard');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'evaluateForegroundSurvival: blocks foreground unattended run without --detach',
    run: () => {
      const ev = evaluateForegroundSurvival;
      // OS-detached child and dry-run are always fine
      assert(ev({ detachedChild: true, dryRun: false, foregroundOk: false, approvalMode: 'never' }) === 'ok', 'detached child → ok');
      assert(ev({ detachedChild: false, dryRun: true, foregroundOk: false, approvalMode: 'never' }) === 'ok', 'dry-run → ok');
      // real unattended (approval_mode=never) foreground without --detach → block
      assert(ev({ detachedChild: false, dryRun: false, foregroundOk: false, approvalMode: 'never' }) === 'block', 'foreground never → block');
      // --foreground-ok downgrades the block to a warning
      assert(ev({ detachedChild: false, dryRun: false, foregroundOk: true, approvalMode: 'never' }) === 'warn', 'foreground-ok → warn');
      // non-never (interactive) foreground is not blocked
      assert(ev({ detachedChild: false, dryRun: false, foregroundOk: false, approvalMode: 'on-request' }) === 'ok', 'on-request → ok');
      assert(ev({ detachedChild: false, dryRun: false, foregroundOk: false, approvalMode: undefined }) === 'ok', 'undefined approval → ok');
    },
  },
  {
    name: 'detach parent runs shared fresh continuation preflight before creating report dir/log',
    run: () => {
      const source = fs.readFileSync(path.resolve(__dirname, '../../scripts/goal-phase-runtime.ts'), 'utf8');
      const start = source.indexOf('async function runDetachLauncher');
      const normalized = source.indexOf('normalizeSupersedeTargets(argv.supersede)', start);
      const preflight = source.indexOf('evaluateFreshRunContinuation({', start);
      const mkdir = source.indexOf('fs.mkdirSync(reportDirAbs', start);
      assert(start >= 0 && normalized > start && preflight > normalized && mkdir > preflight, 'detach parent 必须归一化重复 supersede 并先判 continuation，再创建空 run 目录/log');
      assert(source.indexOf('successor_of: supersedeTargets[0]', start) > normalized, 'detach parent 必须把数组 supersede 的规范首项传给共享 guard');
    },
  },
];

export async function runAll(): Promise<UnitCaseResult[]> {
  return runUnitCasesAsync(cases);
}
