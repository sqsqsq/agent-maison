import { runUnitCasesAsync } from '../utils/unit-cases';
// ============================================================================
// host-runtime-truth.unit.test.ts — plan c4e8a1f7
// 宿主运行边界真值：实际 CLI 选择、guardian 投影、硬失败共享分类、canary 判卷 SSOT、
// requirement source provenance 与共享参考图集合、refs receipt 期望分母。
// ----------------------------------------------------------------------------
// 覆盖（对照 plan §5 提交边界 + T4 事故回归）：
//  A. Windows 解析真值（纯函数级）——where 序首个受支持形态、shim/ELF 不入选、
//     PATH walk 不跨目录偏 .exe、shadowed 诊断。
//  B. guardian containment 失败投影正反例（[maison-guardian] + ASCII marker；纯 exit2 不投影）。
//  C. 共享硬失败分类——Codex 400 信封签名；普通 exit2/无诊断不误升。
//  D. canary 判卷 SSOT——echo+尾部真答卷签、纯 echo/独立盲声明/失败 invoke 不签。
//  E. requirement source provenance——text+sources 解析、manifest 字段、successor 去重追加。
//  F. 共享参考图集合——正文显式 ∪ source 直接父目录一层；空集才回退 ux-reference；
//     外部 source 不扫描；确定性排序。
//  G. verifyVlSigningChain 期望分母=共享集合（manifest 驱动；spec 漏一张 FAIL）。
// ============================================================================

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { UnitCaseResult } from '../run-unit';
import {
  probeCandidateForm,
  resolveHeadlessBinary,
  headlessBinarySpawnable,
} from '../../scripts/utils/headless-binary-resolve';
import { extractClaudeFinalResultText } from '../../scripts/utils/claude-envelope';
import {
  projectGuardianContainmentFailure,
} from '../../scripts/utils/agent-invoke';
import { resolveInvokeHardCliFailure } from '../../scripts/utils/agent-invoke';
import {
  resolveRequirementInput,
  buildGoalManifestFromInput,
  inheritSuccessorManifest,
  computeManifestIdentityFields,
  isInitialDesignManifest, loadGoalRunManifestFromRun,
} from '../../scripts/utils/goal-manifest';
import { resolveRequirementReferenceImages } from '../../scripts/utils/request-intake';
import { __testing_resetGoalRunnerSeams, __testing_setInvokeAgent } from '../../scripts/goal-runner';
import { setupMinimalHost } from '../utils/existing-goal-delivery-fixture';
import { clearFrameworkConfigCache } from '../../config';
import { writeLocalConfig } from '../../scripts/utils/framework-local-config';

import { withRuntimeTest } from '../utils/runtime-test-control';
import { prepareInitialDesignRun } from '../../scripts/utils/initial-design-delivery';
import { GoalPhaseRuntime } from '../../scripts/goal-phase-runtime';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

function mkTmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'host-runtime-truth-'));
}

function writePng(abs: string, size = 8): void {
  // 仅需"存在且是文件"——refs receipt hash 只读字节，不必是合法 PNG
  fs.writeFileSync(abs, Buffer.alloc(size, 1));
}

const CODEX_400_ENVELOPE = JSON.stringify({
  type: 'error',
  status: 400,
  error: {
    type: 'invalid_request_error',
    message: "The 'gpt-5.6-luna' model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again.",
  },
});

const FULL_ANSWER =
  'TOP_LEFT_COLOR=red\nTOP_RIGHT_COLOR=blue\nBOTTOM_LEFT_COLOR=green\nBOTTOM_RIGHT_COLOR=yellow\nTEXT_TOKEN=MAISON7X3Q';

// 2026-09-26 宿主 run 0457a6 coding-i17 原文：codex `exec --json` 的 stdout 把 400 信封放在
// turn.failed.error.message 的 JSON 字符串里（转义形态）；解析后的正文只在
// terminal_error_excerpt。字段经真实 scanner 产出，拼接方式与 agent-invoke 边界一致。
const HOST_MODEL_UNSUPPORTED_MESSAGE =
  "The 'gpt-6-sol' model is not supported when using Codex with a ChatGPT account.";
function hostModelUnsupportedInvoke(): { stdout: string; terminal_error_excerpt: string } {
  const inner = JSON.stringify({
    type: 'error', status: 400,
    error: { type: 'invalid_request_error', message: HOST_MODEL_UNSUPPORTED_MESSAGE },
  });
  const stdout = [
    JSON.stringify({ type: 'thread.started', thread_id: 'th-1' }),
    JSON.stringify({ type: 'turn.started' }),
    JSON.stringify({ type: 'error', message: inner }),
    JSON.stringify({ type: 'turn.failed', error: { message: inner } }),
  ].join('\n') + '\n';
  const { createCodexTerminalScanner } = require('../../scripts/utils/codex-terminal-events') as typeof import('../../scripts/utils/codex-terminal-events');
  const scanner = createCodexTerminalScanner();
  scanner.push(stdout);
  scanner.flush();
  const st = scanner.state();
  assert.ok(st.terminalFailureObserved && st.failureExcerpt, '夹具须经真实 scanner 判 turn.failed');
  const excerpt = [
    `turn.failed: ${st.failureExcerpt}`,
    ...st.errorExcerpts.map((e) => `error: ${e}`),
  ].join(' | ');
  return { stdout, terminal_error_excerpt: excerpt };
}

const cases: Array<{ name: string; run: () => void | Promise<void> }> = [
  // ==========================================================================
  // A. Windows 解析真值（纯文件头探测 + 顺序语义）
  // ==========================================================================
  {
    name: 'A probeCandidateForm：exe/cmd/bare-native(MZ)/shim(#!)/elf 判别',
    run: () => {
      const root = mkTmp();
      try {
        const exe = path.join(root, 'a.exe'); fs.writeFileSync(exe, Buffer.from('MZ...'));
        const cmd = path.join(root, 'a.cmd'); fs.writeFileSync(cmd, '@echo off\r\n');
        const native = path.join(root, 'native'); fs.writeFileSync(native, Buffer.from('MZ\x90\x00\x03'));
        const shim = path.join(root, 'shim'); fs.writeFileSync(shim, '#!/bin/sh\nexec node "$0" "$@"\n');
        const elf = path.join(root, 'elf'); fs.writeFileSync(elf, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01]));
        assert.strictEqual(probeCandidateForm(exe), 'exe');
        assert.strictEqual(probeCandidateForm(cmd), 'cmd');
        assert.strictEqual(probeCandidateForm(native), 'bare_native');
        assert.strictEqual(probeCandidateForm(shim), 'shim');
        assert.strictEqual(probeCandidateForm(elf), 'elf');
        assert.strictEqual(probeCandidateForm(path.join(root, 'missing')), 'missing');
        assert.strictEqual(headlessBinarySpawnable({ path: native, kind: 'bare' }), true);
        assert.strictEqual(headlessBinarySpawnable({ path: shim, kind: 'bare' }), false);
        assert.strictEqual(headlessBinarySpawnable({ path: elf, kind: 'bare' }), false);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'A PATH walk：前面目录 .cmd 胜出，不再跨目录偏好后置 .exe；extensionless shim 不入选',
    run: () => {
      if (process.platform !== 'win32') return;
      const root = mkTmp();
      const dirA = path.join(root, 'a');
      const dirB = path.join(root, 'b');
      fs.mkdirSync(path.join(dirA), { recursive: true });
      fs.mkdirSync(path.join(dirB), { recursive: true });
      // dirA：npm 形态 codex.cmd + POSIX shim codex（无扩展名）
      fs.writeFileSync(path.join(dirA, 'codex.cmd'), '@echo off\r\n');
      fs.writeFileSync(path.join(dirA, 'codex'), '#!/bin/sh\nexec codex.cmd\n');
      // dirB：WindowsApps 形态 codex.exe + ELF codex
      fs.writeFileSync(path.join(dirB, 'codex.exe'), Buffer.from('MZ'));
      fs.writeFileSync(path.join(dirB, 'codex'), Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
      const origPath = process.env.PATH;
      const origLocal = process.env.LOCALAPPDATA;
      try {
        process.env.PATH = `${dirA};${dirB};C:\\nonexistent`;
        process.env.LOCALAPPDATA = path.join(root, 'no-local');
        const r = resolveHeadlessBinary(['codex']);
        assert.ok(r, '应解析出候选');
        assert.ok(r!.path.toLowerCase().endsWith('codex.cmd'), `应选前面目录的 codex.cmd，实得 ${r!.path}`);
        assert.strictEqual(r!.kind, 'cmd');
        // 评审 P2：shadowed 应同时含**前置 shim** 与**后置 WindowsApps 候选**（完整优先级序列）
        assert.ok(r!.shadowed?.some(s => s.includes('(unsupported:shim)')), `应含前置 shim 诊断：${JSON.stringify(r!.shadowed)}`);
        assert.ok(r!.shadowed?.some(s => s.includes('(lower-priority)')), `应含后置 lower-priority 候选：${JSON.stringify(r!.shadowed)}`);
        assert.ok((r!.shadowed?.length ?? 0) <= 10, `shadowed 全局上限 10：${r!.shadowed?.length}`);
        // 单候选 name 内：extensionless shim 自身不能当选（除非 MZ native）
        const onlyShimDir = path.join(root, 'only-shim');
        fs.mkdirSync(onlyShimDir, { recursive: true });
        fs.writeFileSync(path.join(onlyShimDir, 'tool'), '#!/bin/sh\n');
        process.env.PATH = onlyShimDir;
        const r2 = resolveHeadlessBinary(['tool']);
        assert.strictEqual(r2, null, '纯 shim 不得当选');
      } finally {
        process.env.PATH = origPath;
        if (origLocal === undefined) delete process.env.LOCALAPPDATA;
        else process.env.LOCALAPPDATA = origLocal;
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'A bare-native（MZ）extensionless 文件可当选（Windows 原生执行形态）',
    run: () => {
      if (process.platform !== 'win32') return;
      const root = mkTmp();
      const dir = path.join(root, 'bin');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'nativebin'), Buffer.from('MZ\x90\x00'));
      fs.writeFileSync(path.join(dir, 'shim'), '#!/bin/sh\n');
      const origPath = process.env.PATH;
      const origLocal = process.env.LOCALAPPDATA;
      try {
        process.env.PATH = `${dir};C:\\nonexistent`;
        process.env.LOCALAPPDATA = path.join(root, 'no-local');
        const r = resolveHeadlessBinary(['nativebin', 'shim']);
        assert.ok(r && r.kind === 'bare' && r.path.endsWith('nativebin'), `应选 MZ native，实得 ${JSON.stringify(r)}`);
        assert.strictEqual(headlessBinarySpawnable(r), true);
        const r2 = resolveHeadlessBinary(['shim']);
        assert.strictEqual(r2, null, '纯 shim name 无受支持候选→null');
      } finally {
        process.env.PATH = origPath;
        if (origLocal === undefined) delete process.env.LOCALAPPDATA;
        else process.env.LOCALAPPDATA = origLocal;
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },

  // ==========================================================================
  // B. guardian containment 失败投影
  // ==========================================================================
  {
    name: 'B guardian 投影：CreateProcess/Assign/Resume + [maison-guardian] + exit2 → spawn_error；纯 exit2 不投影',
    run: () => {
      // error 5（Access denied）事故信封：guardian stderr 含稳定的 ASCII operation marker
      const cp = projectGuardianContainmentFailure(2,
        `[maison-guardian] CreateProcess(CREATE_SUSPENDED) 失败: 5（argv=...）\n`,
      );
      assert.ok(cp, 'CreateProcess 失败必须投影');
      assert.strictEqual(cp!.code, 'maison_guardian_containment_failed');
      const assign = projectGuardianContainmentFailure(2,
        '[maison-guardian] AssignProcessToJobObject 失败(agent 未放行): 5');
      assert.ok(assign && assign.code === 'maison_guardian_containment_failed', 'Assign 失败必须投影');
      const resume = projectGuardianContainmentFailure(2,
        '[maison-guardian] ResumeThread 失败: 6');
      assert.ok(resume && resume.code === 'maison_guardian_containment_failed', 'Resume 失败必须投影');
      // 负例：exit 2 但无 guardian 前缀 / 无 operation marker / exit≠2
      assert.strictEqual(projectGuardianContainmentFailure(2, 'error: something happened'), null);
      assert.strictEqual(projectGuardianContainmentFailure(1, '[maison-guardian] CreateProcess(CREATE_SUSPENDED) 失败: 5'), null, 'exit≠2 不投影');
      assert.strictEqual(projectGuardianContainmentFailure(2, '[maison-guardian] 其他诊断'), null, '无稳定 operation marker 不投影');
      assert.strictEqual(projectGuardianContainmentFailure(2, 'CreateProcess error 5'), null, '无 [maison-guardian] 前缀不投影（真实 agent 也可能打类似字样）');
    },
  },
  {
    name: 'B 投影后的 spawn_error 进入共享硬失败分类（guardian 早停判定）',
    run: () => {
      const proj = projectGuardianContainmentFailure(2,
        `[maison-guardian] CreateProcess(CREATE_SUSPENDED) 失败: 5（argv=...）`);
      const hard = resolveInvokeHardCliFailure({
        exitCode: 2,
        stdout: '',
        stderr: `[maison-guardian] CreateProcess(CREATE_SUSPENDED) 失败: 5（argv=...）`,
        spawn_error: proj!,
      });
      assert.ok(hard && /guardian containment 建立失败/.test(hard), `应判 guardian 硬失败：${hard}`);
      // 普通内容失败：无 guardian 诊断的 exit 2 → 不硬失败（保持既有 harness/retry）
      assert.strictEqual(resolveInvokeHardCliFailure({ exitCode: 2, stdout: 'partial产物', stderr: 'some error' }), null);
    },
  },

  // ==========================================================================
  // C. 共享硬失败分类（正式 invoke 与 canary 同一 SSOT）
  // ==========================================================================
  {
    name: 'C Codex 400 结构化信封（status=400 + invalid_request_error + requires newer Codex）→ 硬失败',
    run: () => {
      // 事故信封放 stderr（codex 会话命令错误输出）
      const hard = resolveInvokeHardCliFailure({
        exitCode: 1,
        stdout: 'some progress lines',
        stderr: `${CODEX_400_ENVELOPE}\n`,
      });
      assert.ok(hard && /Codex 模型兼容硬错误/.test(hard), `应命中 400 签名：${hard}`);
      // status=400 但非 requires-newer（其他模型服务 400）不误升
      const other400 = resolveInvokeHardCliFailure({
        exitCode: 1,
        stdout: '',
        stderr: JSON.stringify({ type: 'error', status: 400, error: { type: 'invalid_request_error', message: 'invalid model id' } }),
      });
      assert.strictEqual(other400, null, '其他 400 不误升（签名须含 requires a newer version of Codex）');
      // exit 0 不命中
      assert.strictEqual(resolveInvokeHardCliFailure({
        exitCode: 0, stdout: '', stderr: CODEX_400_ENVELOPE,
      }), null, 'exit0 不命中');
      // 无 400 的普通模型错误不命中
      assert.strictEqual(resolveInvokeHardCliFailure({
        exitCode: 1, stdout: '', stderr: 'error: 500 Internal Server Error',
      }), null);
    },
  },
  {
    name: 'C 宿主 400「model is not supported」（codex turn.failed 转义信封 + terminal_error_excerpt）→ 模型不可用硬失败，带原文与 --adapter-model 指引',
    run: () => {
      const host = hostModelUnsupportedInvoke();
      const hard = resolveInvokeHardCliFailure({
        exitCode: 1, stdout: host.stdout, stderr: '', terminal_error_excerpt: host.terminal_error_excerpt,
      });
      assert.ok(hard && /Codex 模型不可用硬错误/.test(hard), `应命中模型不可用签名：${hard}`);
      assert.ok(hard!.includes('--adapter-model'), `须给出钉模型指引：${hard}`);
      assert.ok(hard!.includes(HOST_MODEL_UNSUPPORTED_MESSAGE), `须带 400 原文：${hard}`);
      // 原文只在 excerpt：stdout 转义形态单独不命中（证明 excerpt 接线是承重的）
      assert.strictEqual(resolveInvokeHardCliFailure({
        exitCode: 1, stdout: host.stdout, stderr: '',
      }), null, 'stdout 转义信封单独不得命中');
      // exit 0 / timeout 不命中
      assert.strictEqual(resolveInvokeHardCliFailure({
        exitCode: 0, stdout: host.stdout, stderr: '', terminal_error_excerpt: host.terminal_error_excerpt,
      }), null);
      assert.strictEqual(resolveInvokeHardCliFailure({
        exitCode: 1, timed_out: true, stdout: host.stdout, stderr: '', terminal_error_excerpt: host.terminal_error_excerpt,
      }), null);
    },
  },
  // ==========================================================================
  // E. requirement source provenance
  // ==========================================================================
  {
    name: 'E resolveRequirementInput：inline→sources=[]；file→text+项目根相对 source；项目外→绝对路径',
    run: () => {
      const root = mkTmp();
      try {
        const inline = resolveRequirementInput({ requirement: 'inline req', projectRoot: root });
        assert.strictEqual(inline.text, 'inline req');
        assert.deepStrictEqual(inline.sources, []);
        fs.mkdirSync(path.join(root, 'doc', 'features', 'f', 'req'), { recursive: true });
        fs.writeFileSync(path.join(root, 'doc', 'features', 'f', 'req', '原始需求.md'), '需求正文', 'utf-8');
        const file = resolveRequirementInput({
          requirementFile: 'doc/features/f/req/原始需求.md',
          projectRoot: root,
        });
        assert.strictEqual(file.text, '需求正文');
        assert.deepStrictEqual(file.sources, ['doc/features/f/req/原始需求.md'], '项目内→项目根相对正斜杠');
        const outside = path.join(root, '..', 'outside-req.md');
        fs.writeFileSync(outside, '外部需求', 'utf-8');
        const ext = resolveRequirementInput({ requirementFile: outside, projectRoot: root });
        assert.deepStrictEqual(ext.sources, [outside], '项目外→保留绝对路径（只读正文不扫描）');
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'E manifest 保真持久化 + 条件入身份哈希 + successor 去重追加',
    run: () => {
      const root = mkTmp();
      try {
        const m = buildGoalManifestFromInput({
          feature: 'demo',
          requirement: 'req text',
          requirement_source_files: ['doc/features/demo/req/原始需求.md'],
          unattended: { write_mode: 'workspace-write', approval_mode: 'never' },
        }, { projectRoot: root, runId: 'run-1' });
        assert.deepStrictEqual(m.requirement_source_files, ['doc/features/demo/req/原始需求.md']);
        assert.ok(
          Object.prototype.hasOwnProperty.call(computeManifestIdentityFields(m), 'requirement_source_files'),
          'fresh manifest 来源列表须入身份哈希',
        );
        const legacy = buildGoalManifestFromInput({
          feature: 'demo',
          requirement: 'req text',
          unattended: { write_mode: 'workspace-write', approval_mode: 'never' },
        }, { projectRoot: root, runId: 'run-legacy' });
        assert.ok(
          !Object.prototype.hasOwnProperty.call(computeManifestIdentityFields(legacy), 'requirement_source_files'),
          '旧 manifest 无键不入哈希（resume 不误判漂移）',
        );
        // successor 继承 + 显式增量去重追加
        const successor = inheritSuccessorManifest(
          buildGoalManifestFromInput({
            feature: 'demo',
            requirement: '增量',
            requirement_source_files: ['doc/features/demo/req/增量.md'],
            unattended: { write_mode: 'workspace-write', approval_mode: 'never' },
          }, { projectRoot: root, runId: 'run-2' }),
          m,
          { round: [], drift: [] },
        );
        assert.deepStrictEqual(
          successor.requirement_source_files,
          ['doc/features/demo/req/原始需求.md', 'doc/features/demo/req/增量.md'],
          'successor 须继承源列表并去重追加显式增量',
        );
        // 继承后无显式增量：直接继承
        const pure = inheritSuccessorManifest(
          buildGoalManifestFromInput({
            feature: 'demo',
            requirement: '同需求',
            unattended: { write_mode: 'workspace-write', approval_mode: 'never' },
          }, { projectRoot: root, runId: 'run-3' }),
          m,
          { round: [], drift: [] },
        );
        assert.deepStrictEqual(pure.requirement_source_files, ['doc/features/demo/req/原始需求.md']);
        // 形状非法 fail-closed
        let threw = false;
        try {
          buildGoalManifestFromInput({
            feature: 'demo',
            requirement: 'req',
            requirement_source_files: 'not-array',
            unattended: { write_mode: 'workspace-write', approval_mode: 'never' },
          }, { projectRoot: root });
        } catch { threw = true; }
        assert(threw, '形状非法须 fail-closed');
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },

  // ==========================================================================
  // F. 共享参考图集合
  // ==========================================================================
  {
    name: 'F 单一发现集合：正文显式与 source 同目录一层图片，忽略旧目录和外源',
    run: () => {
      const root = mkTmp();
      try {
        const reqDir = path.join(root, 'doc', 'features', 'demo', 'req');
        const uxDir = path.join(root, 'doc', 'features', 'demo', 'ux-reference');
        fs.mkdirSync(reqDir, { recursive: true });
        fs.mkdirSync(uxDir, { recursive: true });
        const reqMd = path.join(reqDir, '原始需求.md');
        fs.writeFileSync(reqMd, '参考图归档在 doc/features/demo/req 目录。', 'utf-8');
        // source 同目录三张图（bc-openCard-1 事故形态）
        const img1 = path.join(reqDir, 'card-front.png');
        const img2 = path.join(reqDir, 'card-back.jpg');
        const img3 = path.join(reqDir, 'detail.webp');
        writePng(img1); writePng(img2); writePng(img3);
        // 目录内非图片 & 子目录图片不扫（一层、受支持扩展名）
        fs.writeFileSync(path.join(reqDir, 'notes.txt'), 'x');
        const sub = path.join(reqDir, 'sub');
        fs.mkdirSync(sub, { recursive: true });
        writePng(path.join(sub, 'nested.png'));
        // ux-reference 一张（union 非空时不得回退）
        writePng(path.join(uxDir, 'ux-only.png'));

        const reqText = fs.readFileSync(reqMd, 'utf-8');
        const found = resolveRequirementReferenceImages(root, reqText, {
          requirementSourceFiles: ['doc/features/demo/req/原始需求.md'],
        });
        const rel = found.map(p => path.relative(root, p).split(path.sep).join('/'));
        assert.deepStrictEqual(rel, [
          'doc/features/demo/req/card-back.jpg',
          'doc/features/demo/req/card-front.png',
          'doc/features/demo/req/detail.webp',
        ], '三张 source 同目录图 ∪ 正文显式路径，确定性排序，不含嵌套/ux-reference');
        const inlineOnly = resolveRequirementReferenceImages(root, '无任何路径');
        assert.deepStrictEqual(inlineOnly, [], '未点名参考图时不从旧目录取图');
        // 外部 source：不扫描其 sibling
        const outsideSrc = path.join(root, '..', 'external-req.md');
        const outsideDir = path.dirname(outsideSrc);
        fs.writeFileSync(outsideSrc, '外部需求');
        writePng(path.join(outsideDir, 'external-img.png'));
        const ext = resolveRequirementReferenceImages(root, '外部需求', {
          requirementSourceFiles: [outsideSrc],
        });
        assert.ok(!ext.some(p => p.endsWith('external-img.png')), '项目外 source 不得扫描 sibling');
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },

  // ==========================================================================
  // H. runner 集成回归（plan c4e8a1f7 T4 冻结计数）
  // ==========================================================================

  ...([
    { name: 'Codex 0.138 current model requires newer CLI', result: { exitCode: 1, stdout: '', stderr: CODEX_400_ENVELOPE },
      detail: 'Codex 模型兼容硬错误' },
    { name: 'Codex model unsupported by current account', result: { exitCode: 1, stderr: '', ...hostModelUnsupportedInvoke(),
      terminal_failure_observed: true }, detail: HOST_MODEL_UNSUPPORTED_MESSAGE, modelGuidance: true },
    { name: 'guardian CreateProcess is denied before child release', result: {
      exitCode: 2, stdout: '', stderr: '[maison-guardian] CreateProcess(CREATE_SUSPENDED) 失败: 5（argv=...）',
      spawn_error: { code: 'maison_guardian_containment_failed', message: '[maison-guardian] CreateProcess(CREATE_SUSPENDED) 失败: 5' },
    }, detail: 'guardian containment 建立失败', guardian: true },
  ]).map(scenario => ({
    name: 'H new delivery stops after one actual author transport failure: ' + scenario.name,
    async run() {
      const feature = 'transport-failure';
      const root = setupMinimalHost(feature);
      const previousTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
      const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
      const originalExpectations = observations.readIndependentRequestExpectations;
      const requirement = '银行卡申请提交后显示实际写卡结果，回到原来的添加卡片页。';
      let attempts = 0;
      try {
        const configFile = path.join(root, 'framework.config.json');
        const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
        fs.writeFileSync(configFile, JSON.stringify({ ...config, active_workflow: 'obligation-driven', project_profile: { name: 'hmos-app' } }));
        clearFrameworkConfigCache();
        process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(root, 'trust-cp');
        // The independent source read is already settled for this fixture. Only the author CLI gets the injected failure.
        Object.assign(observations, { readIndependentRequestExpectations: () => ({
          items: [{ source_ref: '#requirement', initial_state: '结果页', action: '完成', expected_result: '添加卡片页', close_condition: '页面标题匹配' }],
          interpretations: [], sources: [], invokeId: 'independent-1', providerSessionId: 'independent-sid',
        }) });
        writeLocalConfig(root, { schema_version: '1.0', agent_adapter: 'cursor' });
        const prepared = prepareInitialDesignRun({ projectRoot: root, frameworkRoot: REPO_ROOT, feature, adapter: 'cursor', requirement });
        __testing_setInvokeAgent(async () => {
          attempts++;
          return { ...scenario.result, command: 'controlled native CLI' } as Awaited<ReturnType<NonNullable<Parameters<typeof __testing_setInvokeAgent>[0]>>>;
        });
        const code = await withRuntimeTest({ root }, () => new GoalPhaseRuntime({
          args: ['--feature', feature, '--resume', prepared.manifest.run_id, '--foreground-ok'],
          layout: { kind: 'standalone', projectRoot: root, frameworkRoot: REPO_ROOT, frameworkRel: '' },
          authorization: { mode: 'goal_mode', autonomyAuthorized: true },
        }).run());
        const events = readEvents(prepared.runDir);
        const end = [...events].reverse().find(event => event.type === 'run_end');
        assert.equal(code, 1);
        assert.equal(attempts, 1, JSON.stringify(end));
        assert.equal(events.filter(event => event.type === 'agent_invoke_start').length, 1);
        assert(!events.some(event => event.type === 'harness_start' || event.failure_kind_classified === 'code_regression'));
        if (scenario.guardian) assert(!events.some(event => event.type === 'agent_process_bound'));
        assert.equal(end?.halt_reason, 'adapter_cli_hard_failure');
        assert(String(end?.error).includes(scenario.detail), JSON.stringify(end));
        if (scenario.modelGuidance) assert(String(end?.error).includes('--adapter-model'));
        const report = fs.readFileSync(path.join(prepared.runDir, 'goal-report.json'), 'utf8');
        assert(report.includes('adapter_cli_hard_failure') && report.includes(scenario.detail), report);
      } finally {
        Object.assign(observations, { readIndependentRequestExpectations: originalExpectations });
        __testing_resetGoalRunnerSeams();
        clearFrameworkConfigCache();
        if (previousTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
        else process.env.MAISON_GOAL_CHECKPOINT_DIR = previousTrust;
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  })),

  ...[
    { id: 'H2', title: 'fresh requirement-file birth binds the actual user source', supersede: false, manifest: false },
    { id: 'H3', title: 'successor inherits the original file and adds the explicit increment', supersede: true, manifest: false },
    { id: 'H4', title: 'fresh manifest override replaces the old requirement and its source', supersede: false, manifest: true },
    { id: 'H5', title: 'successor override inherits the original file, not the stale launch manifest source', supersede: true, manifest: true },
  ].map(({ id, title, manifest, supersede }) => ({
    name: `${id} public Goal: ${title}`,
    async run() {
      const feature = `request-source-${id.toLowerCase()}`;
      const root = setupMinimalHost(feature);
      const previousTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
      process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(root, '.trust');
      const original = '原需求要求列表在重新打开后保留已保存的条目。';
      const increment = '新增要求：保存失败后还可编辑该条目。';
      const stale = '未获采纳的说明：成功后清除已保存条目。';
      const originalFile = 'doc/原始需求.md', incrementFile = 'doc/增量.md', staleFile = 'doc/旧说明.md';
      const runId = feature + '-result';
      try {
        const config = path.join(root, 'framework.config.json');
        fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(fs.readFileSync(config, 'utf8')), active_workflow: 'obligation-driven' }));
        clearFrameworkConfigCache();
        for (const [file, text] of [[originalFile, original], [incrementFile, increment], [staleFile, stale]]) {
          fs.writeFileSync(path.join(root, file), text);
        }
        const args = ['--project-root', root, '--framework-root', REPO_ROOT, '--feature', feature, '--adapter', 'cursor', '--foreground-ok'];
        let prior: ReturnType<typeof prepareInitialDesignRun> | undefined;
        if (supersede) {
          prior = prepareInitialDesignRun({ projectRoot: root, frameworkRoot: REPO_ROOT, feature, runId: 'original',
            adapter: 'cursor', requirement: original, requirementSourceFiles: [originalFile] });
          fs.appendFileSync(path.join(prior.runDir, 'events.jsonl'), [
            { ts: '2026-08-24T00:00:00.000Z', type: 'run_start', run_id: prior.manifest.run_id },
            { ts: '2026-08-24T00:01:00.000Z', type: 'run_end', status: 'HALTED', run_id: prior.manifest.run_id },
          ].map(event => JSON.stringify(event)).join('\n') + '\n');
          args.push('--supersede', prior.manifest.run_id);
        }
        const expectedFile = supersede || manifest ? incrementFile : originalFile;
        args.push('--requirement-file', expectedFile);
        if (manifest) {
          const file = 'doc/launch.json';
          fs.writeFileSync(path.join(root, file), JSON.stringify({ feature, run_id: runId, adapter: 'cursor', requirement: stale,
            requirement_source_files: [staleFile], user_deadline_at: '2030-01-01T00:00:00.000Z' }));
          args.push('--manifest', file, '--override-manifest');
        } else args.push('--run-id', runId);
        await withRuntimeTest({ root }, () => new GoalPhaseRuntime({ args, executor: {
          async execute(context) {
            return { status: 'waiting', phase: context.phase, exitCode: 1, command: 'controlled-public-source-binding',
              stdout: '', stderr: '', details: 'stop after actual request birth' };
          },
        } }).run());
        const born = loadGoalRunManifestFromRun(root, runId, { feature });
        assert(isInitialDesignManifest(born));
        assert.deepEqual(born.requirement_source_files, supersede ? [originalFile, incrementFile] : [expectedFile]);
        assert(born.requirement?.includes(supersede || manifest ? increment : original));
        assert(!born.requirement?.includes(stale));
        if (prior) {
          assert.equal(born.successor_of, prior.manifest.run_id);
          assert(born.requirement?.includes(original));
          assert.deepEqual(loadGoalRunManifestFromRun(root, prior.manifest.run_id, { feature }).requirement_source_files, [originalFile]);
        }
        if (manifest) assert.equal(born.user_deadline_at, '2030-01-01T00:00:00.000Z');
      } finally {
        clearFrameworkConfigCache();
        if (previousTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
        else process.env.MAISON_GOAL_CHECKPOINT_DIR = previousTrust;
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  })),
];

function readEvents(reportDir: string): Array<Record<string, unknown>> {
  const p = path.join(reportDir, 'events.jsonl');
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf-8').split('\n').filter(Boolean).map((l) => {
    try { return JSON.parse(l) as Record<string, unknown>; } catch { return {}; }
  });
}

export async function runAll(): Promise<UnitCaseResult[]> {
  return runUnitCasesAsync(cases);
}

if (require.main === module) {
  void runAll().then((results) => {
    const failed = results.filter((r) => !r.ok);
    for (const r of results) {
      console.log(r.ok ? `PASS ${r.name}` : `FAIL ${r.name}: ${r.error}`);
    }
    process.exit(failed.length > 0 ? 1 : 0);
  });
}
