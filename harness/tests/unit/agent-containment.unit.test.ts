import { runUnitCasesAsync } from '../utils/unit-cases';
// ============================================================================
// agent-containment.unit.test.ts — plan c6a9e4d2 t2/t3（Windows containment +
// controlled takeover 的 Node 侧契约）
// ============================================================================
// 覆盖：
//   · guardian 调用装帧（token 明文进 argv / AgentJson 往返 / 平台门）
//   · Windows command line 转义（P1-7：标准 quoting；cmd shim **解包**到 direct
//     目标——二轮 review：%VAR% 在 cmd /C 引号内仍会展开且 %% 转义不可靠，故
//     不再经 cmd 执行；解包失败 fail-closed）
//   · 接管对账矩阵（P0-1 **逐一对账全部未闭合绑定** / orphan_reclaimed 闭合 /
//     P1-4 legacy 只认未闭合 invoke；二轮 review P0：identify null ≠ 死亡证明，
//     死亡判定走独立 PID existence 通道）
//   · goal-supervise 受控 force 行为测试（进程内 main + 注入探针/spawn）
//   · 真实进程行为：经真实 guardian 的 argv 回显无损；真实活进程 + identify 恒
//     null 不得误判死亡
// ============================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import nodeAssert from 'assert';
import { spawnSync } from 'node:child_process';
import { invokeAgentHeadless } from '../../scripts/utils/agent-invoke';
import { GoalPhaseRuntime, __testing_setInvokeAgent } from '../../scripts/goal-phase-runtime';
import { createWorkUnitExecutionContext } from '../../scripts/utils/goal-phase-executor';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import { prepareInitialDesignRun } from '../../scripts/utils/initial-design-delivery';
import { capturePhaseInvocationSnapshot, type PhaseWriteBoundaryResolution } from '../../scripts/utils/phase-write-boundary';
import { capturePhaseBinding, writePhaseExecutionRequestMaterial } from '../../scripts/utils/session-execution-handoff';
import { clearFrameworkConfigCache } from '../../config';
import { withRuntimeTest } from '../utils/runtime-test-control';
import { WORKER_TEMP_CLEANUP } from '../utils/unit-suite-processes';
import {
  buildGuardianInvocation,
  decodeAgentJson,
  encodeAgentJson,
  guardianToken,
  quoteWindowsArg,
  buildDirectCommandLine,
  unpackCmdShim,
  resolveAgentCommand,
} from '../../scripts/utils/agent-containment';
import {
  awaitGuardianGone,
  findUnclosedGuardianBounds,
  identifyWithRetry,
  pidExists,
  reconcileGuardianOwnership,
  unclosedAgentInvokeCount,
  hasAnyGuardianBoundEvent,
  terminateGuardianProcessOnly,
  __testing_setPidProbeExecutor,
  type GuardianBoundRecord,
} from '../../scripts/utils/goal-containment-reconcile';
import type { ProcessProbe } from '../../scripts/utils/device-session';

export interface UnitCaseResult {
  name: string;
  ok: boolean;
  error?: string;
}

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

/** 可控探针：按表返回身份（默认 pid 不存在）。 */
function makeProbe(
  table: Record<number, { startedAtMs: number; executable: string; commandLine?: string } | null> = {},
): ProcessProbe {
  return {
    identify(pid: number) {
      const hit = table[pid];
      if (!hit) return null;
      const out: { pid: number; startedAtMs: number; executable: string; commandLine?: string } = {
        pid,
        startedAtMs: hit.startedAtMs,
        executable: hit.executable,
      };
      if (hit.commandLine !== undefined) out.commandLine = hit.commandLine;
      return out;
    },
    killTree() {
      return true;
    },
  };
}

function bound(partial: Partial<GuardianBoundRecord> = {}): Record<string, unknown> {
  return {
    ts: '2026-08-18T00:00:00.000Z',
    type: 'agent_process_bound',
    phase: 'coding',
    invoke_id: 'i1',
    run_id: 'r1',
    pid: 4242,
    started_at_ms: 1723953600000,
    executable: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    token: 'r1/i1',
    ...partial,
  };
}

const EXE = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

/** npm 风格 shim 的两种标准形态（内联真实文本，2026-08-19 宿主实测） */
const SHIM_EXE_FORM = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0
"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*
`;
const SHIM_NODE_FORM = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@fission-ai\\openspec\\bin\\openspec.js" %*
`;

const cases: Array<{ name: string; run: () => void | Promise<void> }> = [
  {
    name: '桌面 Electron shim 经 invokeAgentHeadless+guardian 保留固定参数、环境、stdin 和 cwd',
    run: async () => {
      if (process.platform !== 'win32') return;
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-electron-$` space-'));
      const bin = path.join(root, 'bin');
      const cwd = path.join(root, 'work 中文');
      fs.mkdirSync(bin);
      fs.mkdirSync(cwd);
      const exe = path.join(root, 'Fake Harness.exe');
      const script = path.join(root, 'cli.js');
      const shim = path.join(bin, 'harness.cmd');
      const parentElectron = process.env.ELECTRON_RUN_AS_NODE;
      let failed = false;
      let originalError: unknown;
      try {
        process.env.ELECTRON_RUN_AS_NODE = '0';
        fs.copyFileSync(process.execPath, exe);
        fs.writeFileSync(script, `
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', data => { input += data; });
process.stdin.on('end', () => process.stdout.write(JSON.stringify({
  execArgv: process.execArgv, argv: process.argv.slice(1), cwd: process.cwd(), input,
  electron: process.env.ELECTRON_RUN_AS_NODE,
  nodeOptions: process.env.NODE_OPTIONS ?? null,
  trust: process.env.MAISON_HMAC_SHIM ?? null,
  headless: process.env.MAISON_GOAL_HEADLESS
})));
`, 'utf8');
        fs.writeFileSync(shim, [
          '@echo off', 'setlocal DisableDelayedExpansion',
          'set "ELECTRON_RUN_AS_NODE=1"',
          'set "node_options=--require must-not-load.cjs"',
          'set "MAISON_HMAC_SHIM=must-not-leak"',
          'set "MAISON_GOAL_HEADLESS=0"',
          '"%~dp0..\\Fake Harness.exe" --expose-internals "%~dp0..\\cli.js" %*',
          'exit /b %errorlevel%',
        ].join('\n'), 'utf8');
        const parsed = unpackCmdShim(shim);
        nodeAssert(parsed);
        nodeAssert.strictEqual(parsed.file, exe);
        nodeAssert.strictEqual(parsed.entryArgs[0], '--expose-internals');
        nodeAssert.strictEqual(path.resolve(parsed.entryArgs[1]!), script);
        nodeAssert.strictEqual(parsed.env?.ELECTRON_RUN_AS_NODE, '1');
        const args = ['--profile', 'headless', 'literal %PATH%', 'quoted"value', ''];
        const prompt = 'stdin 中文\n$` 和 %PATH% 都应原样传递';
        const result = await invokeAgentHeadless({
          argv: [shim, ...args], label: 'electron-shim-fixture',
          resolvedBinary: { path: shim, kind: 'cmd' }, useCrossSpawn: true,
          useStdin: true, stdin: prompt,
        }, cwd, { containment: { runId: 'desktop-shim', invokeId: 'fixed-args' }, timeoutMs: 15000 });
        nodeAssert.strictEqual(result.exitCode, 0, result.stderr || result.spawn_error?.message);
        const actual = JSON.parse(result.stdout);
        nodeAssert.deepStrictEqual(actual.execArgv, ['--expose-internals']);
        nodeAssert.strictEqual(actual.argv[0], script);
        nodeAssert.deepStrictEqual(actual.argv.slice(1), args);
        nodeAssert.strictEqual(actual.electron, '1');
        nodeAssert.strictEqual(actual.cwd, cwd);
        nodeAssert.strictEqual(actual.input, prompt);
        nodeAssert.strictEqual(actual.nodeOptions, null, 'shim 环境必须先经过 NODE_OPTIONS 清洗');
        nodeAssert.strictEqual(actual.trust, null, 'shim 环境不能回带信任锚');
        nodeAssert.strictEqual(actual.headless, '1', 'shim 不能覆盖强制 HEADLESS');
      } catch (error) {
        failed = true;
        originalError = error;
        throw error;
      } finally {
        if (parentElectron === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
        else process.env.ELECTRON_RUN_AS_NODE = parentElectron;
        try { await fs.promises.rm(root, WORKER_TEMP_CLEANUP); }
        catch (cleanupError) {
          const detail = `夹具清理失败（${exe}）：${String(cleanupError)}`;
          if (!failed) throw new Error(detail);
          const original = originalError instanceof Error ? originalError.stack ?? originalError.message : String(originalError);
          throw new Error(`${original}\n${detail}`);
        }
      }
    },
  },
  {
    name: 'shim 未知环境展开或固定参数展开继续 fail-closed',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-shim-unsupported-'));
      try {
        fs.writeFileSync(path.join(root, 'tool.exe'), 'MZ');
        const shim = path.join(root, 'tool.cmd');
        for (const body of [
          'set "MODE=%UNKNOWN%"\n"%~dp0tool.exe" %*',
          '"%~dp0tool.exe" "%UNKNOWN%\\cli.js" %*',
          '"%UNKNOWN%\\tool.exe" %*',
        ]) {
          fs.writeFileSync(shim, body, 'utf8');
          nodeAssert.strictEqual(unpackCmdShim(shim), null, body);
        }
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 't2: guardian 装帧——token 明文进 argv、AgentJson 往返无损、cwd 携带',
    run: () => {
      const spec = {
        argv: ['claude', '-p', '--output-format', 'stream-json'],
        cwd: 'D:\\proj',
        commandLine: '"C:\\x\\claude.exe" -p --output-format stream-json',
        appName: 'C:\\x\\claude.exe',
      };
      const inv = buildGuardianInvocation(spec, 777, 'runA/invB');
      if ('error' in inv) throw new Error(inv.error);
      const joined = inv.args.join(' ');
      assert(joined.includes('-Token'), 'argv 缺 -Token');
      assert(joined.includes('runA/invB'), 'token 未明文进 argv');
      assert(inv.file.toLowerCase().includes('powershell'), `file=${inv.file}`);
      const decoded = decodeAgentJson(inv.agentJsonEncoded);
      assert(decoded.argv.join('|') === spec.argv.join('|'), 'argv 往返失败');
      assert(decoded.cwd === spec.cwd, 'cwd 往返失败');
      assert(decoded.commandLine === spec.commandLine, 'commandLine 往返失败');
      assert(decoded.appName === spec.appName, 'appName 往返失败');
      assert(guardianToken('runA', 'invB') === 'runA/invB', 'token 合成不一致');
    },
  },
  {
    name: 't2: guardian 装帧——脚本必须随发布件齐备（containment 结构性可用）',
    run: () => {
      const scriptPath = path.join(__dirname, '../../scripts/utils/agent-guardian.ps1');
      assert(fs.existsSync(scriptPath), `guardian 脚本缺失：${scriptPath}`);
      const head = fs.readFileSync(scriptPath, 'utf-8');
      assert(head.includes('KILL_ON_JOB_CLOSE'), 'guardian 缺少 KILL_ON_JOB_CLOSE 语义');
      assert(head.includes('CREATE_SUSPENDED'), 'guardian 缺少 CREATE_SUSPENDED 语义');
      assert(head.includes('AssignProcessToJobObject'), 'guardian 缺少 assign-before-resume 语义');
      // P1-6：runner handle 必须先于 CreateProcess（guardian 不得在 agent resume
      // 后才按 PID 开 runner——有 PID 重用竞态）。定位**调用点**排除 DllImport
      // 声明顺序干扰。
      const callOpen = head.indexOf('[MaisonGuardian.Native]::OpenProcess');
      const callCreate = head.indexOf('[MaisonGuardian.Native]::CreateProcessW(');
      assert(callOpen >= 0 && callCreate >= 0, `调用点缺失 open=${callOpen} create=${callCreate}`);
      assert(callOpen < callCreate, 'runner OpenProcess 调用必须先于 CreateProcessW 调用');
    },
  },
  {
    name: 'P1-7: quoteWindowsArg 标准算法（空格/引号/尾部反斜杠/引号前反斜杠）',
    run: () => {
      const table: Array<[string, string]> = [
        ['plain', 'plain'],
        ['', '""'],
        ['a b', '"a b"'],
        ['a"b', '"a\\"b"'],
        ['a\\', '"a\\\\"'],
        ['a\\\\', '"a\\\\\\\\"'],
        ['a\\\\"b', '"a\\\\\\\\\\"b"'],
        ['C:\\Program Files\\claude.cmd', '"C:\\Program Files\\claude.cmd"'],
      ];
      for (const [input, expected] of table) {
        const actual = quoteWindowsArg(input);
        assert(actual === expected, `quoteWindowsArg(${JSON.stringify(input)}) => ${actual}，期望 ${expected}`);
      }
      const direct = buildDirectCommandLine(['C:\\a b\\tool.exe', '--flag= x', 'plain']);
      assert(direct === '"C:\\a b\\tool.exe" "--flag= x" plain', `direct=${direct}`);
    },
  },
  {
    name: 'P1-7: cmd shim **解包**（二轮 review）——exe 形态 / node 形态 / 不支持形态 fail-closed',
    run: () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-shim-'));
      try {
        // exe 形态（claude.cmd 实测形态）→ 提取 exe 绝对路径，entryArgs=[]
        const exeShim = path.join(tmp, 'claude.cmd');
        fs.writeFileSync(exeShim, SHIM_EXE_FORM, 'utf-8');
        const nodeModules = path.join(tmp, 'node_modules', '@anthropic-ai', 'claude-code', 'bin');
        fs.mkdirSync(nodeModules, { recursive: true });
        fs.writeFileSync(path.join(nodeModules, 'claude.exe'), 'MZ stub', 'binary');
        const exeUnpacked = unpackCmdShim(exeShim);
        if (!exeUnpacked) throw new Error('exe 形态 shim 解包失败');
        assert(exeUnpacked.file.toLowerCase().endsWith('claude.exe'), `file=${exeUnpacked.file}`);
        assert(exeUnpacked.entryArgs.length === 0, 'exe 形态无 entry args');

        // 传统 node 形态（openspec.cmd 实测形态；dp0 无 node.exe → _prog=node → PATH）
        const nodeShim = path.join(tmp, 'openspec.cmd');
        fs.writeFileSync(nodeShim, SHIM_NODE_FORM, 'utf-8');
        const openspecJs = path.join(tmp, 'node_modules', '@fission-ai', 'openspec', 'bin', 'openspec.js');
        fs.mkdirSync(path.dirname(openspecJs), { recursive: true });
        fs.writeFileSync(openspecJs, 'console.log("x")', 'utf-8');
        const nodeUnpacked = unpackCmdShim(nodeShim);
        if (!nodeUnpacked) throw new Error('node 形态 shim 解包失败');
        assert(/node(\.exe)?$/i.test(nodeUnpacked.file), `node 形态 file 应为 node：${nodeUnpacked.file}`);
        assert(fs.existsSync(nodeUnpacked.file), 'resolved node 必须存在');
        assert(nodeUnpacked.entryArgs.length === 1 && nodeUnpacked.entryArgs[0].endsWith('openspec.js'),
          `entry=${nodeUnpacked.entryArgs.join(',')}`);

        // 不支持形态（自定义 bat：无 %* 引用行）→ null（fail-closed）
        const weird = path.join(tmp, 'weird.bat');
        fs.writeFileSync(weird, '@echo off\nchcp 65001 >nul\necho hello\n', 'utf-8');
        const bad = unpackCmdShim(weird);
        assert(bad === null, '不支持形态必须解包失败（fail-closed）');
      } finally {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort */ }
      }
    },
  },
  {
    name: 'P1-7: resolveAgentCommand——exe direct；裸 claude 经 shim 解包为 claude.exe direct（无 cmd 包裹）',
    run: () => {
      if (process.platform !== 'win32') return;
      const r = resolveAgentCommand(['claude', '--version']);
      if ('error' in r) throw new Error(r.error);
      assert(r.appName.toLowerCase().endsWith('claude.exe'), `应解包到 claude.exe：${r.appName}`);
      assert(!r.appName.toLowerCase().endsWith('cmd.exe'), '不得再经 cmd /C 包裹');
      const r2 = resolveAgentCommand([EXE, '-NoProfile', '-Command', 'x']);
      if ('error' in r2) throw new Error(r2.error);
      assert(r2.appName.toLowerCase() === EXE.toLowerCase(), `appName=${r2.appName}`);
      const r3 = resolveAgentCommand(['definitely-not-a-real-cmd-xyz-12345']);
      assert('error' in r3, '不可解析 binary 必须显式报错（fail-closed）');
    },
  },
  {
    name: 't3: 对账矩阵——无 invoke / 已 settled 闭合 → 无未闭合绑定',
    run: () => {
      const r1 = reconcileGuardianOwnership(
        [{ type: 'run_start' }, { type: 'run_end', status: 'COMPLETED' }],
        makeProbe({}),
      );
      assert(r1.kind === 'no_unclosed_bounds', `r1=${r1.kind}`);
      const r2 = reconcileGuardianOwnership(
        [bound({}), { ...bound(), type: 'agent_process_settled' }],
        makeProbe({}),
      );
      assert(r2.kind === 'no_unclosed_bounds', `r2=${r2.kind}`);
      assert(findUnclosedGuardianBounds([]).length === 0, '空 events 无未闭合');
    },
  },
  {
    name: '3f8a6c21: old settled facts close only uniquely identified run histories',
    run: () => {
      const settled = { type: 'agent_process_settled', invoke_id: 'i1' };
      assert(findUnclosedGuardianBounds([bound(), settled]).length === 0, 'single-run old settled must close its bound');
      assert(findUnclosedGuardianBounds([bound(), { ...settled, run_id: 'other' }]).length === 1, 'explicit other run cannot close');
      assert(findUnclosedGuardianBounds([bound(), bound({ run_id: 'r2' }), settled]).length === 2, 'ambiguous old settled cannot close either run');
      assert(findUnclosedGuardianBounds([bound(), { ...settled, invoke_id: 'i2' }]).length === 1, 'other invocation cannot close');
      assert(findUnclosedGuardianBounds([bound()]).length === 1, 'an actual unclosed bound remains open');
    },
  },
  {
    name: 't3: orphan_reclaimed 也是闭合事件（reclaimed 后不再进入对账）',
    run: () => {
      const events = [
        bound({}),
        { ...bound(), type: 'orphan_reclaimed', method: 'terminate_job_owner' },
      ];
      assert(findUnclosedGuardianBounds(events).length === 0, 'orphan_reclaimed 未闭合 bound');
      const r = reconcileGuardianOwnership(
        events,
        makeProbe({ 4242: { startedAtMs: 1723953600000, executable: EXE, commandLine: 'powershell -Token r1/i1' } }),
        () => true,
      );
      assert(r.kind === 'no_unclosed_bounds', `reclaimed 后仍有处置：${r.kind}`);
    },
  },
  {
    name: 'P1-4: legacy 只认未闭合 invoke——已闭合旧 run 可正常恢复；未闭合旧 invoke 仍 fail-closed',
    run: () => {
      const closedLegacy = [
        { type: 'run_start' },
        { type: 'agent_invoke_start', phase: 'coding', invoke_id: 'i9' },
        { type: 'agent_invoke_end', phase: 'coding', invoke_id: 'i9', exit_code: 1 },
      ];
      assert(unclosedAgentInvokeCount(closedLegacy) === 0, '闭合 invoke 不得计入未闭合');
      assert(hasAnyGuardianBoundEvent(closedLegacy) === false, 'legacy 前提错误');
      const r = reconcileGuardianOwnership(closedLegacy, makeProbe({}));
      assert(r.kind === 'no_unclosed_bounds', `闭合旧 run 应可恢复：${r.kind}`);

      const openLegacy = [
        { type: 'run_start' },
        { type: 'agent_invoke_start', phase: 'coding', invoke_id: 'i9' },
      ];
      assert(unclosedAgentInvokeCount(openLegacy) === 1, '未闭合 invoke 计数错误');
      const r2 = reconcileGuardianOwnership(openLegacy, makeProbe({}));
      assert(r2.kind === 'legacy_run', `未闭合旧 invoke 应 legacy：${r2.kind}`);
      const recovered = [
        { type: 'run_start' },
        { type: 'agent_invoke_start', phase: 'coding', invoke_id: 'i9' },
        { type: 'agent_invoke_recovered', phase: 'coding', invoke_id: 'i9' },
      ];
      assert(unclosedAgentInvokeCount(recovered) === 0, 'recovered 应闭合 invoke');
    },
  },
  {
    name: 'P0-1: 多个未闭合 guardian **逐一对账**——old 匹配存活 + new 消失两项都返回，不只看最后一个',
    run: () => {
      const events = [
        bound({ invoke_id: 'old-invoke', pid: 1111, started_at_ms: 1111000, token: 'r1/old-invoke' }),
        bound({ invoke_id: 'new-invoke', pid: 2222, started_at_ms: 2222000, token: 'r1/new-invoke' }),
      ];
      const probe = makeProbe({
        1111: { startedAtMs: 1111000, executable: EXE, commandLine: 'powershell -Token r1/old-invoke -AgentJson AAA' },
        // 2222 identify null（配合 existsProbe 只承认 1111 → 2222 判 gone）
      });
      const r = reconcileGuardianOwnership(events, probe, (pid) => pid === 1111);
      assert(r.kind === 'outcomes', `kind=${r.kind}`);
      if (r.kind !== 'outcomes') return;
      assert(r.items.length === 2, `应逐一对账 2 条，实得 ${r.items.length}`);
      const kinds = r.items.map((i) => i.kind);
      assert(kinds.includes('guardian_alive_matching'), `old 未被识别为匹配存活：${kinds.join(',')}`);
      assert(kinds.includes('guardian_gone'), `new 未被识别为已消失：${kinds.join(',')}`);
    },
  },
  {
    name: '二轮 review P1: 经真实 guardian 的 argv 回显无损（%VAR%/空/空格/引号/尾反斜杠/&|<>^()!）',
    run: () => {
      if (process.platform !== 'win32') return;
      const { spawn } = require('child_process') as typeof import('child_process');
      const script = `const d = JSON.stringify(process.argv.slice(1)); require('fs').writeFileSync(process.env.MAISON_ECHO_OUT, d);`;
      const echoOut = path.join(os.tmpdir(), `maison-echo-${process.pid}.json`);
      process.env.MAISON_ECHO_OUT = echoOut;
      try {
        const argv = [
          'a%MAISON_QTEST%b', '', 'sp ace', 'q"uote', 'trailing\\',
          'a&b|c<d>e^f(g)!h', 'C:\\Program Files\\x',
        ];
        const nodeExe = process.execPath;
        const resolved = resolveAgentCommand([nodeExe, '-e', script, ...argv]);
        if ('error' in resolved) throw new Error(resolved.error);
        const spec = {
          argv: [nodeExe, '-e', script, ...argv],
          cwd: os.tmpdir(),
          commandLine: resolved.commandLine,
          appName: resolved.appName,
        };
        const enc = encodeAgentJson(spec);
        const g = spawn('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-File', path.join(__dirname, '../../scripts/utils/agent-guardian.ps1'),
          '-RunnerPid', String(process.pid), '-Token', 'echo/t1', '-AgentJson', enc,
        ], { cwd: os.tmpdir(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        g.stderr.on('data', (d: Buffer) => console.error('GERR ' + String(d)));
        const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
        let waited = 0;
        while (!fs.existsSync(echoOut) && waited < 20000) {
          Atomics.wait(sleepBuf, 0, 0, 200);
          waited += 200;
        }
        if (!fs.existsSync(echoOut)) throw new Error('回显未落盘（guardian 链失败）');
        const echoed = JSON.parse(fs.readFileSync(echoOut, 'utf-8')) as string[];
        for (let i = 0; i < argv.length; i++) {
          if (echoed[i] !== argv[i]) {
            throw new Error(`argv[${i}]=${JSON.stringify(echoed[i])} ≠ 期望 ${JSON.stringify(argv[i])}`);
          }
        }
        assert(!echoed.includes('EXPANDED'), `%MAISON_QTEST% 被展开：${JSON.stringify(echoed)}`);
      } finally {
        delete process.env.MAISON_ECHO_OUT;
        try { fs.rmSync(echoOut, { force: true }); } catch { /* best-effort */ }
      }
    },
  },
  {
    name: '二轮 review P0: 真实活进程 + identify 恒 null → 未证明死亡（不判 gone、不 HALT 放行）',
    run: () => {
      if (process.platform !== 'win32') return;
      const { spawn } = require('child_process') as typeof import('child_process');
      const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000);'], {
        stdio: 'ignore', windowsHide: true,
      });
      const pid = child.pid!;
      try {
        const blindProbe: ProcessProbe = {
          identify() {
            return null;
          },
          killTree() {
            return true;
          },
        };
        // 1) awaitGuardianGone 默认通道（独立 PID existence）必须判「未消失」
        const gone = awaitGuardianGone(pid, pidExists, 3, 50);
        assert(gone === false, '活进程不得被误判为已死亡');
        // 2) reconcile classify：进程存在 + identify null → identity_unverifiable，非 gone
        const events = [bound({ pid, started_at_ms: Date.now() - 1000, token: 'r1/i9' })];
        const r = reconcileGuardianOwnership(events, blindProbe, pidExists);
        assert(r.kind === 'outcomes', `kind=${r.kind}`);
        if (r.kind !== 'outcomes') return;
        assert(r.items[0].kind === 'guardian_identity_unverifiable',
          `identify null 但进程活：不得判 gone，实得 ${r.items[0].kind}`);
        // 3) 确认 destroy 后同一探测链判定消失（正路径仍通）
        child.kill('SIGKILL');
        const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
        let dead = false;
        for (let i = 0; i < 40 && !dead; i++) {
          Atomics.wait(sleepBuf, 0, 0, 100);
          dead = !pidExists(pid);
        }
        assert(dead, '真实死亡必须被确定性捕获');
      } finally {
        try { child.kill('SIGKILL'); } catch { /* already dead */ }
      }
    },
  },
  {
    name: 't3: 对账矩阵——guardian 确定性不存在（existsProbe=false）→ guardian_gone',
    run: () => {
      const r = reconcileGuardianOwnership([bound({})], makeProbe({}), () => false);
      assert(r.kind === 'outcomes', `kind=${r.kind}`);
      if (r.kind !== 'outcomes') return;
      assert(r.items[0].kind === 'guardian_gone', `kind=${r.items[0].kind}`);
      // 存在但 identify 全 null → 也不得 gone（CIM 不可得 ≠ 死亡）
      const r2 = reconcileGuardianOwnership([bound({})], makeProbe({}), () => true);
      assert(r2.kind === 'outcomes' && r2.items[0].kind === 'guardian_identity_unverifiable',
        `CIM null+进程存在 不得判 gone：${r2.kind}`);
    },
  },
  {
    name: 't3: 对账矩阵——四元组严格匹配且存活 → guardian_alive_matching（仅此可回收）',
    run: () => {
      const probe = makeProbe({
        4242: {
          startedAtMs: 1723953600000,
          executable: EXE,
          commandLine: 'powershell.exe -File agent-guardian.ps1 -RunnerPid 9 -Token r1/i1 -AgentJson AAAA',
        },
      });
      const r = reconcileGuardianOwnership([bound({})], probe, () => true);
      assert(r.kind === 'outcomes', `kind=${r.kind}`);
      if (r.kind !== 'outcomes') return;
      assert(r.items[0].kind === 'guardian_alive_matching', `kind=${r.items[0].kind}`);
    },
  },
  {
    name: 'M4: 完整身份不可读时仅不同的已知创建时间排除旧绑定，同值/未知仍等待且绝不回收',
    run: () => {
      for (const startedAtMs of [undefined, null, 0, NaN, Infinity, 1723953600000, 1723953601000]) {
        let killed = false;
        const probe: ProcessProbe = {
          identify: () => null,
          ...(startedAtMs === undefined ? {} : { readStartedAtMs: () => startedAtMs }),
          killTree: () => { killed = true; return true; },
        };
        const result = reconcileGuardianOwnership([bound({})], probe, () => true);
        assert(result.kind === 'outcomes', `kind=${result.kind}`);
        if (result.kind !== 'outcomes') return;
        const item = result.items[0];
        assert(item.kind === 'guardian_identity_unverifiable', `partial identity must never authorize recovery: ${item.kind}`);
        if (item.kind !== 'guardian_identity_unverifiable') return;
        assert(Boolean(item.identity_mismatch) === (startedAtMs === 1723953601000), `unexpected mismatch for ${startedAtMs}`);
        assert(!killed, 'creation time alone must never authorize a kill');
      }
    },
  },
  {
    name: 't3: 对账矩阵——PID 重用/可执行文件不符/命令行不可读/缺 token 均不可回收',
    run: () => {
      const exists = (): boolean => true;
      const r1 = reconcileGuardianOwnership(
        [bound({})],
        makeProbe({ 4242: { startedAtMs: 999999999999, executable: EXE, commandLine: '-Token r1/i1' } }),
        exists,
      );
      if (r1.kind !== 'outcomes' || r1.items[0].kind !== 'guardian_identity_unverifiable') {
        throw new Error(`PID 重用未拒：${r1.kind}`);
      }
      assert(r1.items[0].identity_mismatch === true, 'a reused PID rules out the prior binding without authorizing containment');
      const r2 = reconcileGuardianOwnership(
        [bound({})],
        makeProbe({ 4242: { startedAtMs: 1723953600000, executable: 'C:\\evil\\fake.exe', commandLine: '-Token r1/i1' } }),
        exists,
      );
      if (r2.kind !== 'outcomes' || r2.items[0].kind !== 'guardian_identity_unverifiable') {
        throw new Error(`exe 不符未拒：${r2.kind}`);
      }
      const r3 = reconcileGuardianOwnership(
        [bound({})],
        makeProbe({ 4242: { startedAtMs: 1723953600000, executable: EXE } }),
        exists,
      );
      if (r3.kind !== 'outcomes' || r3.items[0].kind !== 'guardian_identity_unverifiable') {
        throw new Error(`命令行不可读未拒：${r3.kind}`);
      }
      const r4 = reconcileGuardianOwnership(
        [bound({})],
        makeProbe({ 4242: { startedAtMs: 1723953600000, executable: EXE, commandLine: 'powershell -OtherToken' } }),
        exists,
      );
      if (r4.kind !== 'outcomes' || r4.items[0].kind !== 'guardian_identity_unverifiable') {
        throw new Error(`缺 token 未拒：${r4.kind}`);
      }
    },
  },
  {
    name: 'P0-2: identifyWithRetry 有界重试（CIM 渐进可见）',
    run: () => {
      let calls = 0;
      const probe: ProcessProbe = {
        identify() {
          calls += 1;
          if (calls < 3) return null;
          return { pid: 1, startedAtMs: 1723953600000, executable: EXE, commandLine: '-Token t' };
        },
        killTree() {
          return true;
        },
      };
      const hit = identifyWithRetry(1, probe, 5, 1);
      assert(hit !== null, '第 3 次应可见');
      assert(calls === 3, `应恰好重试到第 3 次，实得 ${calls}`);
      let neverCalls = 0;
      const neverProbe: ProcessProbe = {
        identify() {
          neverCalls += 1;
          return null;
        },
        killTree() {
          return true;
        },
      };
      const miss = identifyWithRetry(2, neverProbe, 4, 1);
      assert(miss === null, '始终不可见应返回 null');
      assert(neverCalls === 4, `应恰好尝试 4 次，实得 ${neverCalls}`);
    },
  },
  {
    name: '三轮 review P0: pidExists 探针失败/超时 → 保守存疑（活进程不得判死亡）',
    run: () => {
      try {
        // spawnSync 启动失败形态（error + status=null + 空 stdout）→ 必须 true
        __testing_setPidProbeExecutor(() => ({ error: new Error('spawn ENOENT'), status: null, stdout: '' }));
        assert(pidExists(12345) === true, 'error 形态必须保守存疑');
        // 超时形态（status=null，无 error）→ 必须 true
        __testing_setPidProbeExecutor(() => ({ status: null, stdout: '' }));
        assert(pidExists(12345) === true, 'status=null 超时形态必须保守存疑');
        // status=1 属「查询完成但非零」——与脚本执行失败同形（策略拦截/cmdlet 异常
        // 都 exit 1），**不得**当作不存在证明 → 保守存疑
        __testing_setPidProbeExecutor(() => ({ status: 1, stdout: '' }));
        assert(pidExists(12345) === true, 'status=1 + 空输出必须保守存疑');
        __testing_setPidProbeExecutor(() => ({ status: 1, stdout: 'ABSENT' }));
        assert(pidExists(12345) === true, '非零退出即使 stdout=ABSENT 也保守存疑');
        // 四轮 review P0：显式 ABSENT 契约——只有 status=0 + stdout 精确 ABSENT 才判不存在
        __testing_setPidProbeExecutor(() => ({ status: 0, stdout: 'ABSENT' }));
        assert(pidExists(12345) === false, 'status=0 + ABSENT → 确定性不存在');
        __testing_setPidProbeExecutor(() => ({ status: 0, stdout: 'PRESENT:12345' }));
        assert(pidExists(12345) === true, 'status=0 + PRESENT:<pid> → 存在');
        // 畸形/空输出（status=0）→ 无法确定性否定 → 保守存疑
        __testing_setPidProbeExecutor(() => ({ status: 0, stdout: '' }));
        assert(pidExists(12345) === true, 'status=0 空输出必须保守存疑');
        __testing_setPidProbeExecutor(() => ({ status: 0, stdout: 'garbage!!' }));
        assert(pidExists(12345) === true, '畸形输出必须保守存疑');
        __testing_setPidProbeExecutor(() => ({ status: 0, stdout: '99999' }));
        assert(pidExists(12345) === true, '非 ABSENT 输出（旧形态 PID 行）保守存疑');
      } finally {
        __testing_setPidProbeExecutor(null);
      }
    },
  },
  {
    name: '三轮 review P0: 真实活进程 + 探针执行失败 → pidExists 仍 true（不误判死亡）',
    run: () => {
      if (process.platform !== 'win32') return;
      const { spawn } = require('child_process') as typeof import('child_process');
      const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000);'], {
        stdio: 'ignore', windowsHide: true,
      });
      const pid = child.pid!;
      try {
        try {
          __testing_setPidProbeExecutor(() => ({ error: new Error('spawn ENOENT'), status: null, stdout: '' }));
          assert(pidExists(pid) === true, '探针启动失败不得把活进程判死亡');
          __testing_setPidProbeExecutor(() => ({ status: null, stdout: '' }));
          assert(pidExists(pid) === true, '探针超时不得把活进程判死亡');
        } finally {
          __testing_setPidProbeExecutor(null);
        }
        // 默认执行器（真实 Get-Process）→ 活进程 = 存在
        assert(pidExists(pid) === true, '默认探针须确认活进程存在');
      } finally {
        try { child.kill('SIGKILL'); } catch { /* already dead */ }
      }
    },
  },
  {
    name: 't3: 终止只发单进程（taskkill 无 /T）+ 杀后确认消失契约',
    run: () => {
      if (process.platform !== 'win32') return;
      assert(terminateGuardianProcessOnly(0) === false, 'pid=0 必须拒绝');
      const gone = awaitGuardianGone(99999999, pidExists, 2, 10);
      assert(gone, '不存在进程应确认消失');
    },
  },
  {
    name: 't3: goal-runner 接线——resume 对账逐项处置（legacy force 路径/settled 条件/收口）',
    run: () => {
      const src = fs.readFileSync(path.join(__dirname, '../../scripts/goal-phase-runtime.ts'), 'utf-8');
      assert(src.includes('reconcileGuardianOwnership(priorEvents.filter(event => !event.work_unit_evidence_tool), defaultProcessProbe())'),
        'resume 应对账 agent 并将活工具留给当前工具读口');
      assert(src.includes("type: 'orphan_reclaimed'"), 'orphan_reclaimed 事件缺失');
      assert(src.includes('terminateGuardianProcessOnly'), '匹配终止（单进程）未接线');
      assert(src.includes("type: 'agent_process_bound'"), 'agent_process_bound 事件缺失');
      assert(src.includes("type: 'agent_process_settled'"), 'agent_process_settled 事件缺失');
      assert(src.includes('for (const item of reconcile.items)'), '多未闭合逐项处置缺失');
      assert(src.includes("type: 'legacy_run_override'"), 'legacy force 确认事件缺失');
      // 真实绑定失败或未确认退出的调用不能被标记为 settled。
      assert(src.includes('onChildExit: () => { childExited = true;'), '实际child退出观察必须保留');
      const settledSites = [...src.matchAll(/type: 'agent_process_settled'/g)];
      assert(settledSites.length > 0, '运行器须保留真实子进程收尾事实');
      for (const site of settledSites) {
        const before = src.slice(Math.max(0, site.index! - 180), site.index);
        assert(/if \(childExited && !containmentError\) emit\(\{\s*$/.test(before),
        `settled 未排除真实绑定失败/未执行调用：${site.index}`);
      }
      assert(src.includes("concludeStartupBlocker('legacy_run_requires_manual_cleanup'"), 'legacy BLOCKER 未收口');
      assert(src.includes("concludeStartupBlocker('guardian_termination_failed'"), '杀不死 BLOCKER 未收口');
      const tools = fs.readFileSync(path.join(__dirname, '../../scripts/utils/work-unit-tools.ts'), 'utf8');
      assert(tools.includes('killProcessTree(child.pid)'), '工具作者取消时仍终止当前运行工具树');
    },
  },
  {
    name: 'reclaiming a formal work-unit author records both returned bytes and confirmed writes outside its authority',
    async run() {
      if (process.platform !== 'win32') return;
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-reclaimed-author-')));
      const frameworkRoot = path.resolve(__dirname, '../../..');
      const priorTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
      process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(root, '.trust');
      let newAttempts = 0;
      try {
        fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({ schema_version: '1.1',
          project_name: 'Reclaimed author', active_workflow: 'obligation-driven', project_profile: { name: 'hmos-app' },
          materialized_adapters: ['codex'] }));
        fs.writeFileSync(path.join(root, 'framework.local.json'), JSON.stringify({ schema_version: '1.0', agent_adapter: 'codex' }));
        fs.writeFileSync(path.join(root, 'AGENTS.md'), '# Reclaimed author fixture\n');
        fs.mkdirSync(path.join(root, 'src'), { recursive: true });
        const allowed = 'src/value.ts', original = 'src/original.ts';
        fs.writeFileSync(path.join(root, allowed), 'export const value = 41;\n');
        fs.writeFileSync(path.join(root, original), 'export const original = 42;\n');
        const feature = 'reclaimed-author', runId = 'reclaimed-run', phase = 'work-unit-author', invokeId = 'work-unit-author-i1';
        const { manifest, runDir } = prepareInitialDesignRun({ projectRoot: root, frameworkRoot, feature, runId, adapter: 'codex',
          requirement: '把 value 改为 42 并核对结果，保留原契约。' });
        const control = ensureRunControl(runDir, runId);
        const owner = casAcquireRunOwner(runDir, runId, control.current_epoch, { kind: 'process', owner_id: 'old-owner', pid: process.pid });
        if (!owner.ok) throw new Error('could not acquire the old run owner');
        const issuedAt = new Date().toISOString();
        const boundary: PhaseWriteBoundaryResolution = {
          projectRoot: root, feature, executionRole: 'author', phaseOrder: [], diagnostics: [], unresolvedSourcePhases: [],
          domains: [{ path: allowed, owner: phase, match: 'exact', kind: 'source', source: 'original request' }],
          protectedRoots: ['src'], immutableInputPaths: [original],
        };
        const options = { includeFiles: [allowed, original], ownedPrefixes: [allowed], runtimeExcluded: [manifest.report_dir] };
        const context = createWorkUnitExecutionContext({
          projectRoot: root, frameworkRoot, runDir, reportDir: manifest.report_dir, feature, runId, workflowId: 'obligation-driven',
          track: 'full', chain: [phase], phase, attemptId: invokeId, owner: { ...owner.token, kind: 'process' },
          adapter: 'codex', adapterModel: 'gpt-test', runtimeFacts: { receiptRequired: false, resume: false, successor: false },
          childEnv: {}, workInput: { material: { purpose: phase, segments: [] } },
        });
        const issued = writePhaseExecutionRequestMaterial({
          context, invokeId, purpose: phase, issuedAt, gateTimeoutMs: 0, cleanupReserveMs: 0, timeoutMs: 0,
          preSnapshot: capturePhaseInvocationSnapshot(boundary, options), writeBoundary: boundary, snapshotOptions: options,
        });
        const binding = capturePhaseBinding(runDir, issued);
        if (!binding) throw new Error('could not capture actual author input binding');
        const script = [
          "const fs = require('node:fs');",
          "fs.writeFileSync(process.argv[1], 'export const value = 42;\\n');",
          "fs.writeFileSync(process.argv[2], 'export const original = 99;\\n');",
          "console.log(JSON.stringify({type:'item.completed',item:{type:'file_change',status:'completed',changes: process.argv.slice(1).map(path=>({path}))}}));",
        ].join('\n');
        const oldProcess = spawnSync(process.execPath, ['-e', script, path.join(root, allowed), path.join(root, original)],
          { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 8_000 });
        nodeAssert.equal(oldProcess.status, 0, oldProcess.stderr);
        fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), oldProcess.stdout);
        const ledger = path.join(runDir, 'events.jsonl');
        const append = (event: Record<string, unknown>) => fs.appendFileSync(ledger, JSON.stringify({ run_id: runId, ts: issuedAt,
          owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch, ...event }) + '\n');
        append({ type: 'run_start', phase_chain: [phase] });
        append({ type: 'agent_invoke_start', phase, purpose: phase, invoke_id: invokeId, handoff_request: issued.reference, command: 'headless' });
        append({ type: 'agent_process_bound', phase, invoke_id: invokeId, binding_snapshot: binding, pid: oldProcess.pid,
          started_at_ms: Date.parse(issuedAt), executable: process.execPath, token: `${runId}/${invokeId}` });
        releaseRunOwner(runDir, owner.token);
        __testing_setInvokeAgent(async () => {
          newAttempts++;
          throw new Error('the original author write must be reconciled before another invocation');
        });
        const code = await withRuntimeTest({ root }, () => new GoalPhaseRuntime({
          args: ['--feature', feature, '--resume', runId, '--foreground-ok'],
          layout: { kind: 'standalone', projectRoot: root, frameworkRoot, frameworkRel: '' },
          authorization: { mode: 'goal_mode', autonomyAuthorized: true },
        }).run());
        const events = loadAuthoritativeEvents(ledger);
        nodeAssert.equal(code, 1, JSON.stringify(events.slice(-6)));
        nodeAssert.equal(newAttempts, 0);
        nodeAssert.equal(events.filter(event => event.type === 'agent_invoke_start').length, 1);
        const observed = events.find(event => event.type === 'phase_write_observed' && event.invoke_id === invokeId);
        const forbidden = events.find(event => event.type === 'phase_write_violation' && event.invoke_id === invokeId);
        nodeAssert(observed && 'owned' in observed && 'observations' in observed
          && forbidden && 'violations' in forbidden, JSON.stringify(events.slice(-6)));
        const violations = forbidden.violations as Array<{ path: string; authority_confirmed: boolean; window: string }>;
        nodeAssert(violations.some(write => write.path === original && write.authority_confirmed && write.window === 'execution_window'));
        nodeAssert.deepEqual(observed.owned, []);
        nodeAssert((observed.observations as Array<{ path: string }>).some(write => write.path === allowed));
        nodeAssert(events.some(event => event.type === 'orphan_reclaimed' && event.invoke_id === invokeId));
        nodeAssert.equal(events.at(-1)?.halt_reason, 'unauthorized_source_mutation');
        nodeAssert.equal(fs.readFileSync(path.join(root, allowed), 'utf8'), 'export const value = 42;\n');
        nodeAssert.equal(fs.readFileSync(path.join(root, original), 'utf8'), 'export const original = 99;\n');

        fs.writeFileSync(path.join(root, original), 'export const original = 42;\n');
        let resumed = false;
        const resumedCode = await withRuntimeTest({ root }, () => new GoalPhaseRuntime({
          args: ['--feature', feature, '--resume', runId, '--foreground-ok'],
          layout: { kind: 'standalone', projectRoot: root, frameworkRoot, frameworkRel: '' },
          authorization: { mode: 'goal_mode', autonomyAuthorized: true },
          sessionHandoff: { onRequest: () => { resumed = true; } },
        }).run());
        nodeAssert.equal(resumedCode, 3, JSON.stringify(loadAuthoritativeEvents(ledger).slice(-6)));
        nodeAssert(resumed, 'the original run should issue its next real work after the protected file is restored');
        nodeAssert.equal(newAttempts, 0);
        nodeAssert.equal(fs.readFileSync(path.join(root, allowed), 'utf8'), 'export const value = 42;\n');
      } finally {
        __testing_setInvokeAgent(null);
        clearFrameworkConfigCache();
        if (priorTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
        else process.env.MAISON_GOAL_CHECKPOINT_DIR = priorTrust;
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'P1-3: goal-supervise 受控 force 行为测试——guardian gone 拉起带 --force-resume；owner 存活不拉起',
    run: async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-sup-force-'));
      const featDir = path.join(tmp, 'doc/features/f1');
      const runDir = path.join(featDir, 'goal-runs/20260101T000000Z');
      prepareInitialDesignRun({ projectRoot: tmp, frameworkRoot: path.resolve(__dirname, '../../..'), feature: 'f1',
        adapter: 'generic', runId: '20260101T000000Z', requirement: '完成此请求并核验结果。' });
      const birth = fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8');
      const writeEvents = (rows: Array<Record<string, unknown>>): void => {
        fs.writeFileSync(
          path.join(runDir, 'events.jsonl'),
          birth + rows.map((r) => JSON.stringify(r)).join('\n') + '\n',
          'utf-8',
        );
      };
      const writeControl = (
        kind: 'process' | 'session',
        state: 'active' | 'quiescing' | 'released' | 'orphaned_session',
      ): void => {
        fs.writeFileSync(path.join(runDir, 'run-control.json'), JSON.stringify({
          schema: 'run-control@1',
          run_id: '20260101T000000Z',
          current_epoch: 1,
          owner: {
            kind, owner_id: `test-${kind}`, epoch: 1, state,
            ...(kind === 'process'
              ? { pid: process.pid, hostname: os.hostname() }
              : { lease_expires_at: new Date(Date.now() + 60_000).toISOString() }),
          },
          updated_at: new Date().toISOString(),
        }, null, 2) + '\n', 'utf-8');
      };
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const supervise = require('../../scripts/goal-supervise') as typeof import('../../scripts/goal-supervise');
      const eventsPath = path.join(runDir, 'events.jsonl');
      const base = [
        { ts: '2026-01-01T00:00:00.000Z', type: 'run_start' },
        { ts: '2026-01-01T00:01:00.000Z', type: 'phase_verdict', phase: 'work-unit-author', verdict: 'PASS', action: 'advance' },
        { ts: '2026-01-01T00:02:00.000Z', type: 'phase_halt', phase: 'coding', halt_reason: 'backtrack_limit' },
        { ts: '2026-01-01T00:03:00.000Z', type: 'run_end', status: 'HALTED', halt_reason: 'backtrack_limit' },
      ];
      const prevArgv = process.argv;
      const runCli = async (): Promise<number> => {
        process.argv = ['node', 'goal-supervise.ts', '--feature', 'f1', '--project-root', tmp, '--run-id', '20260101T000000Z'];
        try {
          return await supervise.__testing_main();
        } finally {
          process.argv = prevArgv;
        }
      };
      try {
        writeControl('process', 'released');
        // 场景 1：未闭合 bound + probe 匹配身份 + PID existence 注入（存在）→ owner 存活 → 不拉起
        writeEvents([
          ...base,
          {
            ts: '2026-01-01T00:04:00.000Z', type: 'agent_process_bound', phase: 'coding',
            invoke_id: 'i1', run_id: '20260101T000000Z', pid: 5555, started_at_ms: 5555000,
            executable: EXE, token: '20260101T000000Z/i1',
          },
        ]);
        supervise.__testing_setProcessProbe(makeProbe({
          5555: { startedAtMs: 5555000, executable: EXE, commandLine: 'powershell -Token 20260101T000000Z/i1' },
        }));
        supervise.__testing_setPidExists(() => true);
        let spawned = 0;
        supervise.__testing_setSpawnImpl(() => {
          spawned += 1;
          return { pid: 12345, unref() {} };
        });
        const c1 = await runCli();
        assert(spawned === 0, `owner 存活不得 spawn runner（spawned=${spawned}）`);
        const rowsAfter1 = fs.readFileSync(eventsPath, 'utf-8').trim().split('\n')
          .map((l) => JSON.parse(l) as { type?: string; action?: string });
        assert(rowsAfter1.some((e) => e.type === 'supervisor_observation' && e.action === 'owner_alive'),
          'owner 存活须落 owner_alive 观察');
        assert(c1 === 0, `owner_alive 应 exit 0，实得 ${c1}`);
        supervise.__testing_setProcessProbe(null);
        supervise.__testing_setPidExists(null);

        // 场景 2：guardian gone（存在性否定）→ 拉起并**带 --force-resume**（P1-3 统一追加）
        writeEvents([
          ...base,
          { ts: '2026-01-01T00:05:00.000Z', type: 'resume', start_index: 1, start_phase: 'coding' },
          { ts: '2026-01-01T00:06:00.000Z', type: 'run_end', status: 'HALTED', halt_reason: 'backtrack_limit' },
        ]);
        fs.rmSync(path.join(runDir, 'liveness.json'), { force: true });
        const spawnedArgv: string[][] = [];
        supervise.__testing_setSpawnImpl((_file, args) => {
          spawnedArgv.push(args);
          return { pid: 12345, unref() {} };
        });
        const c2 = await runCli();
        assert(c2 === 0, `场景 2 exit=${c2}`);
        assert(spawnedArgv.length === 1, `场景 2 应 spawn 一次 runner（实得 ${spawnedArgv.length}）`);
        const flat = spawnedArgv[0].join(' ');
        assert(flat.includes('--force-resume'), `拉起参数缺 --force-resume：${flat}`);
        assert(flat.includes('--resume'), `拉起参数缺 --resume：${flat}`);
      } finally {
        supervise.__testing_setSpawnImpl(null);
        supervise.__testing_setProcessProbe(null);
        supervise.__testing_setPidExists(null);
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort */ }
      }
    },
  },
  {
    name: 'goal-supervise owner 边界：session 全状态零事件；process/released 的 WAITING probe 可恢复',
    run: async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-sup-owner-'));
      const runId = '20260101T000000Z';
      const runDir = path.join(tmp, 'doc/features/f1/goal-runs', runId);
      const eventsPath = path.join(runDir, 'events.jsonl');
      prepareInitialDesignRun({ projectRoot: tmp, frameworkRoot: path.resolve(__dirname, '../../..'), feature: 'f1',
        adapter: 'generic', runId, requirement: '完成此请求并核验结果。' });
      const birth = fs.readFileSync(eventsPath, 'utf8');
      const supervise = require('../../scripts/goal-supervise') as typeof import('../../scripts/goal-supervise');
      const writeControl = (kind: 'process' | 'session', state: string): void => {
        fs.writeFileSync(path.join(runDir, 'run-control.json'), JSON.stringify({
          schema: 'run-control@1', run_id: runId, current_epoch: 1,
          owner: {
            kind, owner_id: `owner-${kind}`, epoch: 1, state,
            ...(kind === 'process'
              ? { pid: process.pid, hostname: os.hostname() }
              : { lease_expires_at: new Date(Date.now() + 60_000).toISOString() }),
          },
          updated_at: new Date().toISOString(),
        }, null, 2) + '\n', 'utf-8');
      };
      const runCli = async (): Promise<number> => {
        const prevArgv = process.argv;
        process.argv = ['node', 'goal-supervise.ts', '--feature', 'f1', '--project-root', tmp, '--run-id', runId];
        try { return await supervise.__testing_main(); }
        finally { process.argv = prevArgv; }
      };
      try {
        let spawned = 0;
        supervise.__testing_setSpawnImpl(() => {
          spawned += 1;
          return { pid: 12345, unref() {} };
        });
        const sessionEvents = [
          { ts: '2026-01-01T00:00:00.000Z', type: 'run_start' },
          { ts: '2026-01-01T00:01:00.000Z', type: 'phase_backtrack_requested', phase: 'coding', run_disposition: 'RECOVERY_PENDING' },
        ];
        for (const state of ['active', 'quiescing', 'released', 'orphaned_session']) {
          fs.writeFileSync(eventsPath, birth + sessionEvents.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf-8');
          writeControl('session', state);
          const before = fs.readFileSync(eventsPath, 'utf-8');
          const code = await runCli();
          assert(code === 0, `session/${state} exit=${code}`);
          assert(fs.readFileSync(eventsPath, 'utf-8') === before, `session/${state} 不得写事件`);
        }
        assert(spawned === 0, `session owner 不得 spawn（${spawned}）`);

        for (const controlCase of ['missing', 'corrupt'] as const) {
          fs.writeFileSync(eventsPath, birth + sessionEvents.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf-8');
          const controlPath = path.join(runDir, 'run-control.json');
          if (controlCase === 'missing') fs.rmSync(controlPath, { force: true });
          else fs.writeFileSync(controlPath, '{"schema":"broken"}\n', 'utf-8');
          const before = fs.readFileSync(eventsPath, 'utf-8');
          const code = await runCli();
          assert(code === 0, `${controlCase} run-control exit=${code}`);
          assert(fs.readFileSync(eventsPath, 'utf-8') === before, `${controlCase} run-control 不得写事件`);
          assert(spawned === 0, `${controlCase} run-control 不得 spawn`);
        }

        writeControl('process', 'released');
        fs.writeFileSync(path.join(runDir, 'handoff-request.json'), JSON.stringify({ status: 'pending' }), 'utf-8');
        const beforeHandoff = fs.readFileSync(eventsPath, 'utf-8');
        const handoffCode = await runCli();
        assert(handoffCode === 0, `pending handoff exit=${handoffCode}`);
        assert(fs.readFileSync(eventsPath, 'utf-8') === beforeHandoff, 'pending handoff 不得写事件');
        assert(spawned === 0, 'pending handoff 不得 spawn');
        for (const status of ['accepted', 'rejected']) {
          fs.writeFileSync(path.join(runDir, 'handoff-request.json'), JSON.stringify({ status }), 'utf-8');
          const beforeMalformed = fs.readFileSync(eventsPath, 'utf-8');
          const malformedCode = await runCli();
          assert(malformedCode === 0, `malformed ${status} handoff exit=${malformedCode}`);
          assert(fs.readFileSync(eventsPath, 'utf-8') === beforeMalformed,
            `malformed ${status} handoff 不得写事件`);
          assert(spawned === 0, `malformed ${status} handoff 不得 spawn`);
        }
        fs.rmSync(path.join(runDir, 'handoff-request.json'), { force: true });

        fs.writeFileSync(eventsPath, birth + [
          JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', type: 'run_start' }),
          JSON.stringify({
            ts: '2026-01-01T00:01:00.000Z', type: 'phase_halt', phase: 'coding',
            run_disposition: 'WAITING', run_wait_kind: 'external', probe: 'storage_ready',
          }),
        ].join('\n') + '\n', 'utf-8');
        writeControl('process', 'released');
        supervise.__testing_setConditionProbe(() => ({ ready: true, reason: 'ready' }));
        const processCode = await runCli();
        assert(processCode === 0, `process/released exit=${processCode}`);
        assert(spawned === 1, `process/released + ready probe 应 spawn 一次（${spawned}）`);
      } finally {
        supervise.__testing_setSpawnImpl(null);
        supervise.__testing_setConditionProbe(null);
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
];

export function runAll(): Promise<UnitCaseResult[]> {
  return runAllAsync();
}

export async function runAllAsync(): Promise<UnitCaseResult[]> {
  return runUnitCasesAsync(cases);
}

if (require.main === module) {
  void runAllAsync().then((r) => {
    for (const x of r) {
      console.log(x.ok ? `PASS ${x.name}` : `FAIL ${x.name}: ${x.error}`);
    }
    process.exit(r.every((x) => x.ok) ? 0 : 1);
  });
}
