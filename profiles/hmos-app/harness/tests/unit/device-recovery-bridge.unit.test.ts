import { beginUnitCase } from '../../../../../harness/tests/utils/unit-cases';
// ============================================================================
// device-recovery-bridge.unit.test.ts — 四个设备边界共用的就绪/恢复语义
//                                       （openspec device-readiness-and-completion t6）
// ----------------------------------------------------------------------------
// 三轮 review 的两条 P1 落成断言：
//   ① attempt 冻结后**不得**回落读实时配置（manual 模式跑到一半改配置就提权）；
//   ② 四个边界都必须在**操作前**做就绪保证，不只是失败后补救。
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { resolveAttemptCredentialRef } from '../../../../../harness/scripts/utils/device-readiness-deps';
import type { UnitCaseResult } from '../../../../../harness/tests/run-unit';

function run(results: UnitCaseResult[], name: string, fn: () => void): void {
  const endUnitCase = beginUnitCase(name);
  if (!endUnitCase) return;
  try {
    fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, error: (err as Error).stack ?? (err as Error).message });
  } finally { endUnitCase(); }
}
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}
function assertEq<T>(actual: T, expected: T, label: string): void {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

const PROFILE_HARNESS = path.join(__dirname, '..', '..');

/** 去注释后的可执行代码——源码级断言不得命中它自己的说明文字 */
function executableCode(file: string): string {
  return fs
    .readFileSync(file, 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter(l => !/^\s*(\/\/|\*)/.test(l))
    .join('\n');
}

function withEnv(vars: Record<string, string | undefined>, fn: () => void): void {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

export function runAll(): UnitCaseResult[] {
  const results: UnitCaseResult[] = [];

  run(results, '4c8 select-only binds manual permission before readiness without granting a new credential', () => {
    withEnv({ MAISON_DEVICE_ATTEMPT_FROZEN: '0', MAISON_DEVICE_CREDENTIAL_REF: undefined,
      HARNESS_HDC_TARGET: 'PHONE-X', MAISON_DEVICE_SESSION_ID: 'testing-i1' }, () => {
      assertEq(resolveAttemptCredentialRef(process.cwd()), null, 'select-only manual grant stays manual');
    });
  });

  run(results, 'P1：已冻结指定目标且无引用 → 即使项目后来授权也不回落', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-bound-manual-policy-fixture-'));
    const local = path.join(root, 'framework.local.json');
    const serial = 'PHONE-FIXTURE';
    try {
      fs.writeFileSync(local, JSON.stringify({ schema_version: '1.0', device: {
        unlock: { mode: 'credential', credential_ref: 'maison/device/PHONE-FIXTURE/v7' },
      } }), 'utf8');
      withEnv({ MAISON_DEVICE_ATTEMPT_FROZEN: undefined, MAISON_DEVICE_CREDENTIAL_REF: undefined,
        HARNESS_HDC_TARGET: serial, MAISON_DEVICE_SESSION_ID: 'frozen-manual-fixture' }, () => {
        assertEq(resolveAttemptCredentialRef(root), 'maison/device/PHONE-FIXTURE/v7', '先确认合成配置确实可读');
        withEnv({ MAISON_DEVICE_ATTEMPT_FROZEN: '1' }, () => {
          assertEq(resolveAttemptCredentialRef(root), null, '冻结未授权不回落配置');
        });
      });
    } finally {
      if (fs.existsSync(local)) fs.unlinkSync(local);
      fs.rmdirSync(root);
    }
  });


  run(results, 'P1：attempt 已冻结且已授权 → 用冻结的那个 ref，不重读配置', () => {
    withEnv(
      {
        MAISON_DEVICE_ATTEMPT_FROZEN: '1',
        HARNESS_HDC_TARGET: 'PHONE-X',
        MAISON_DEVICE_CREDENTIAL_REF: 'maison/device/PHONE-X/v7',
      },
      () => {
        assertEq(
          resolveAttemptCredentialRef(process.cwd()),
          'maison/device/PHONE-X/v7',
          '须用冻结快照（运行中轮换不得静默换版本）',
        );
      },
    );
  });

  run(results, '普通就绪读取当前项目策略，不能承接无绑定的旧引用', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-credential-policy-fixture-'));
    const local = path.join(root, 'framework.local.json');
    const current = 'maison/device/PHONE-X/v7';
    const inherited = { HARNESS_HDC_TARGET: 'PHONE-X', MAISON_DEVICE_CREDENTIAL_REF: 'maison/device/PHONE-X/v3' };
    const write = (unlock: { mode: 'manual' | 'credential'; credential_ref?: string }) =>
      fs.writeFileSync(local, JSON.stringify({ schema_version: '1.0', device: { unlock } }), 'utf8');
    try {
      write({ mode: 'manual' });
      assertEq(resolveAttemptCredentialRef(root, inherited), null, '未绑定引用不得覆盖 manual');
      write({ mode: 'credential', credential_ref: current });
      assertEq(resolveAttemptCredentialRef(root, inherited), current, '普通模式以当前策略为准');
      assertEq(resolveAttemptCredentialRef(root, { ...inherited, MAISON_DEVICE_ATTEMPT_FROZEN: '0' }), null,
        '缺会话的 select-only 不回落配置或旧引用');
      assertEq(resolveAttemptCredentialRef(root, { MAISON_DEVICE_ATTEMPT_FROZEN: '0',
        HARNESS_HDC_TARGET: 'PHONE-X', MAISON_DEVICE_SESSION_ID: 'testing-i1' }), null,
        '已选 manual 不因配置变化提权');
    } finally {
      if (fs.existsSync(local)) fs.unlinkSync(local);
      fs.rmdirSync(root);
    }
  });

  run(results, '**四个边界都走同一个桥**：不得再各自复制一份恢复代码', () => {
    const boundaries = [
      'hdc-runner.ts',
      'app-snapshot-warmup.ts',
      path.join('providers', 'device-test-install.ts'),
      path.join('providers', 'device-test-run.ts'),
    ];
    for (const rel of boundaries) {
      const code = executableCode(path.join(PROFILE_HARNESS, rel));
      assert(
        /device-recovery-bridge/.test(code),
        `${rel} 须经 device-recovery-bridge（此前四处各抄一份，三轮 review 各抓出一次不一致）`,
      );
      assert(
        !/frozenRef \|\| /.test(code),
        `${rel} 不得再有 "frozenRef || 读配置" 的回落（attempt 冻结会被绕过）`,
      );
      assert(
        !/ensureDeviceReadyAtRuntime\(\{/.test(code),
        `${rel} 不得再直接拼装恢复调用——语义只能有一处`,
      );
    }
  });

  run(results, 'P1：**操作前**就绪保证已接入（不只是失败后补救）', () => {
    const preBoundaries: Array<{ file: string; marker: RegExp }> = [
      { file: 'app-snapshot-warmup.ts', marker: /ensureReadyBefore\(opts\.projectRoot, serial\)/ },
      { file: path.join('providers', 'device-test-install.ts'), marker: /ensureReadyBefore\(opts\.projectRoot\)/ },
      { file: path.join('providers', 'device-test-run.ts'), marker: /ensureReadyBefore\(opts\.projectRoot, opts\.deviceSn\)/ },
    ];
    for (const b of preBoundaries) {
      const code = executableCode(path.join(PROFILE_HARNESS, b.file));
      assert(b.marker.test(code), `${b.file} 须在操作前调用 ensureReadyBefore`);
    }
  });

  run(results, 'P1：前检**确认阻断**时 blocked=true（不是只记日志然后照跑）', () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const recovery = require('../../../../../harness/scripts/utils/device-runtime-recovery') as typeof import('../../../../../harness/scripts/utils/device-runtime-recovery');
    /* eslint-enable @typescript-eslint/no-require-imports */

    // 锁屏 + 未登记凭据 → 确认为外部阻断
    const locked = recovery.ensureDeviceReadyAtRuntime({
      serial: 'PHONE-B',
      credentialRef: null,
      deps: {
        snapshot: () => ({ locked: true, keypad: [], cooldown: { state: 'not_cooldown', ruleId: 'test_clear' } }),
        wake: () => {},
        reveal: () => ({ ok: true, timedOut: false }),
        tap: () => {},
        settle: () => {},
      },
    });
    assertEq(locked.recovered, false, '锁屏未授权不得就绪');
    assertEq(locked.reason, 'unauthorized', '须归为 unauthorized（确认阻断）');

    // 判不出 → **不**算阻断（探测能力问题不能把好设备判死）
    const unknown = recovery.ensureDeviceReadyAtRuntime({
      serial: 'PHONE-B',
      credentialRef: null,
      deps: {
        snapshot: () => ({ locked: undefined, keypad: [], cooldown: { state: 'ambiguous', ruleId: 'test_unknown' } }),
        wake: () => {},
        reveal: () => ({ ok: true, timedOut: false }),
        tap: () => {},
        settle: () => {},
      },
    });
    assertEq(unknown.recovered, false, '判不出不得宣称就绪');
    assertEq(unknown.reason, 'unknown', '判不出须与"确认锁屏"区分——否则 uitest 不可用会误报设备阻断');
  });

  run(results, 'P1：**四个边界在 blocked 时设备命令零执行**（不是只记日志）', () => {
    // review 三轮：上一版四处都只 `logLines.push(note)` 然后照常 install/aa start。
    // 这里逐个边界断言"blocked 分支里没有设备命令，且有明确的阻断出口"。
    const boundaries: Array<{ file: string; blockedBranch: RegExp; forbidden: RegExp[] }> = [
      {
        file: path.join('providers', 'device-test-install.ts'),
        blockedBranch: /if \(preReady\.blocked\) \{[\s\S]*?\n    \} else \{/,
        forbidden: [/installCandidate\(/, /installHap\(/, /runHdc/],
      },
      {
        file: path.join('providers', 'device-test-run.ts'),
        blockedBranch: /let pre = preReady\.blocked[\s\S]*?runAaStartPreflight\(opts\.bundleName, pageName, opts\.deviceSn, logPath\);/,
        // 三元的 true 分支里不得出现真正的 aa start 调用
        forbidden: [],
      },
      {
        file: 'app-snapshot-warmup.ts',
        blockedBranch: /if \(preReady\.blocked\) \{[\s\S]*?\n  \}/,
        forbidden: [/runWarmupOnce\(/],
      },
      {
        file: 'hdc-runner.ts',
        blockedBranch: /if \(preReady\.blocked\) \{[\s\S]*?\n    \}\n  \}/,
        forbidden: [/installHap\(/, /runAaTest\(/],
      },
    ];
    for (const b of boundaries) {
      const code = executableCode(path.join(PROFILE_HARNESS, b.file));
      const m = b.blockedBranch.exec(code);
      assert(m !== null, `${b.file}：应能定位 blocked 分支（前检必须是硬前置）`);
      for (const bad of b.forbidden) {
        assert(!bad.test(m![0]), `${b.file}：blocked 分支内不得出现设备命令 ${bad}`);
      }
      // 阻断必须产出可被上游归类的结论，而不是静默继续
      assert(
        /device_locked|blocked/i.test(m![0]),
        `${b.file}：阻断须产出 device_locked 结论（供 externalBlocked/device_blocked 归类）`,
      );
    }

    // testing run 的三元分支：blocked 时走的是常量对象，不调 runAaStartPreflight
    const runCode = executableCode(path.join(PROFILE_HARNESS, 'providers', 'device-test-run.ts'));
    assert(
      /let pre = preReady\.blocked\s*\n\s*\? \{[\s\S]*?\}\s*\n\s*: runAaStartPreflight\(/.test(runCode),
      'testing run：blocked 时不得调用 runAaStartPreflight',
    );
    assert(
      /let lockedAndUnrecovered = preReady\.blocked;/.test(runCode),
      'testing run：前检阻断须直接进入 device_locked 分类',
    );
  });

  run(results, 'P1：install 前检**不可被卸载重装分支穿透**（上一版有两条穿透路径）', () => {
    const code = executableCode(path.join(PROFILE_HARNESS, 'providers', 'device-test-install.ts'));

    // ① 前检必须排在降级卸载**之前**——上一版 runUninstallOnce() 在前检之前就执行了
    const preIdx = code.indexOf('bridge.ensureReadyBefore(opts.projectRoot)');
    const guardedInstall = 'install = installCandidate(downgradeDetected && uninstallBefore)';
    const downgradeUninstallIdx = code.indexOf(guardedInstall);
    assert(preIdx >= 0, '应能定位前检调用');
    assert(downgradeUninstallIdx >= 0, '应能定位降级卸载分支');
    assert(
      preIdx < downgradeUninstallIdx,
      '前检必须排在降级卸载之前——否则明确阻断前已经把应用卸了',
    );

    // ② blocked 分支之后的**公共重试**不得再执行设备变更。
    //    上一版的穿透就在这里：`if (!install.ok && uninstallBefore && !uninstallAttempted)`
    //    在 blocked（install.ok=false）时照样 bm uninstall + installHap。
    const blockedBranch = /if \(preReady\.blocked\) \{[\s\S]*?\n    \} else \{/.exec(code);
    assert(blockedBranch !== null, '应能定位 blocked 分支');
    assert(!/installCandidate\(|installHap\(|runUninstallOnce\(/.test(blockedBranch![0]), 'blocked 分支内不得有设备命令');

    // 公共重试必须落在 else（设备可用）分支内，且额外排除 device_locked
    const elseIdx = code.indexOf('} else {\n      ' + guardedInstall);
    assert(elseIdx > 0, '设备可用分支应能定位');
    assert(
      /if \(!install\.ok && uninstallBefore && !uninstallAttempted\n\s*&& install\.diagnosis\?\.kind !== 'device_locked' && !install\.diagnosis\?\.systemSetup\) \{/.test(
        code.slice(elseIdx),
      ),
      '公共重试须排除 device_locked——恢复失败后设备还锁着，不得卸载重装',
    );
    // 该重试块**不得**出现在 blocked 分支可达的位置
    const retryIdx = code.indexOf("&& install.diagnosis?.kind !== 'device_locked' && !install.diagnosis?.systemSetup) {");
    assert(retryIdx > elseIdx && elseIdx > 0, '公共重试必须在"设备可用"分支之内');
  });

  run(results, 'a4e7c2f9 桥的两个出口都原样保留 reveal_failed 与执行事实（真正经过 profile bridge）', () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const recovery = require('../../../../../harness/scripts/utils/device-runtime-recovery') as {
      ensureDeviceReadyAtRuntime: unknown;
    };
    const bridge = require('../../device-recovery-bridge') as typeof import('../../device-recovery-bridge');
    /* eslint-enable @typescript-eslint/no-require-imports */

    // 桩在**运行期恢复**这一层，让本用例真正流经 bridge 自身的透传代码
    // （此前那条同名用例只直接调 ensureDeviceReadyAtRuntime，根本没经过桥）。
    const original = recovery.ensureDeviceReadyAtRuntime;
    recovery.ensureDeviceReadyAtRuntime = () => ({
      recovered: false,
      note: 'unlock_blocked:reveal_failed:timeout（零输入；timed_out=true error_code=ETIMEDOUT signal=SIGTERM status=none）',
      authorized: true,
      reason: 'unlock_failed',
      failureKind: 'reveal_failed',
      revealFact: { ok: false, timedOut: true, signal: 'SIGTERM', status: null, errorCode: 'ETIMEDOUT' },
    });
    try {
      withEnv({ HARNESS_HDC_TARGET: 'PHONE-STUB' }, () => {
        const pre = bridge.ensureReadyBefore(process.cwd());
        assertEq(pre.ready, false, 'reveal 失败不得放行');
        assertEq(pre.blocked, true, '确认锁着且没解开 ⇒ 外部阻断');
        assertEq(pre.failureKind, 'reveal_failed', '前检出口须带归因');
        assertEq(pre.revealFact?.errorCode, 'ETIMEDOUT', '前检出口须带 errorCode（不得只留在 note）');

        const rec = bridge.recoverAfterLockFailure(process.cwd());
        assertEq(rec.recovered, false, '后置恢复不得报成功');
        assertEq(rec.failureKind, 'reveal_failed', '**后置恢复出口**同样须保留归因');
        assertEq(rec.revealFact?.errorCode, 'ETIMEDOUT', '**后置恢复出口**同样须保留执行事实');
      });
    } finally {
      recovery.ensureDeviceReadyAtRuntime = original;
    }
  });

  run(results, 'P1：桥不可用时 recoverAfterLockFailure **不得**报 recovered:true', () => {
    const code = executableCode(path.join(PROFILE_HARNESS, 'device-recovery-bridge.ts'));
    // ensureReadyBefore 的 catch 返回 ready:true 只表示"没做检查"，
    // 若 recoverAfterLockFailure 照搬，调用方会误以为设备已恢复而重试原操作
    assert(
      /if \(\/检查不可用\/\.test\(r\.note\)\) return \{ recovered: false/.test(code),
      '桥不可用须回 recovered:false（否则后置恢复会把它解释成恢复成功并重试）',
    );
    assert(
      /if \(!r\.ready \|\| r\.blocked\) return \{ recovered: false/.test(code),
      '未就绪或确认阻断都不得报恢复成功',
    );
  });

  run(results, '桥：未指定目标时不动手（对未知设备操作比不操作更危险）', () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const bridge = require('../../device-recovery-bridge') as typeof import('../../device-recovery-bridge');
    /* eslint-enable @typescript-eslint/no-require-imports */
    withEnv({ HARNESS_HDC_TARGET: undefined }, () => {
      const pre = bridge.ensureReadyBefore(process.cwd(), null);
      assertEq(pre.ready, true, '无目标时不拦截正常流程');
      assert(/未显式指定目标/.test(pre.note), pre.note);
      const rec = bridge.recoverAfterLockFailure(process.cwd(), null);
      assertEq(rec.recovered, false, '无目标时不做恢复');
      assert(/不对未知目标做恢复/.test(rec.note), rec.note);
    });
  });

  return results;
}
