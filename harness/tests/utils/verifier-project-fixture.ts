// ============================================================================
// verifier-project-fixture.ts — verifier 相关回归的共享工程夹具
// ============================================================================
// plan a9d4e7c2 T6（承接 e5b8c3f7 T5），plan d2f7a9c4 裁剪：
//   · makeVerifierProject / seedPhase：可跑 check-receipt 的最小 full-track 工程；
//   · buildInvocationPrompt：调用侧短 request JSON，直接调
//     scripts/utils/verifier-request.ts 产出，避免"测的是幻想中的格式"。
//
// **已随 SubagentStop hook 一并删除**：runVerifierHook / spawnVerifierRound /
// writeAgentTranscript / runVerifierRoundsConcurrently / writeCurrentPhaseState 等——
// 它们全部只为驱动那个 hook 而存在。报告现在由调用方写出，夹具见 verifier-evidence-fixture.ts。
// ============================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';


/** framework 源仓根（harness 的上一层）——gate 指纹与 hook 模板都锚在这里。 */
export const FRAMEWORK_SOURCE_ROOT = path.resolve(__dirname, '..', '..', '..');
export const HARNESS_ROOT = path.resolve(__dirname, '..', '..');
export function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

export function readJson(abs: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(abs, 'utf-8')) as Record<string, unknown>;
}

export function writeFile(abs: string, content: string): void {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

export function rmDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

export interface MakeProjectOptions {
  evidenceProfile?: 'balanced';
  /** 覆盖 reports_dir_pattern（路径口径回归用） */
  reportsDirPattern?: string;
  /** 磁盘配置里**不写** reports_dir_pattern（旧实例形态；TS 侧会注入默认值） */
  omitReportsDirPattern?: boolean;
}

/** 最小 full-track 工程：配置 + workflow 树 + git 基线。 */
export function makeVerifierProject(opts: MakeProjectOptions = {}): { root: string; sha: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verifier-identity-'));
  fs.mkdirSync(path.join(root, 'framework', 'harness', 'state'), { recursive: true });
  fs.mkdirSync(path.join(root, 'framework', 'workflows'), { recursive: true });
  fs.copyFileSync(
    path.join(FRAMEWORK_SOURCE_ROOT, 'workflows', 'spec-driven.workflow.yaml'),
    path.join(root, 'framework', 'workflows', 'spec-driven.workflow.yaml'),
  );
  writeFile(
    path.join(root, 'framework.config.json'),
    JSON.stringify(
      {
        schema_version: '1.1',
        project_name: 'verifier-identity-test',
        project_profile: { name: 'generic' },
        agent_adapter: 'claude',
        architecture: {
          outer_layers: [{ id: 'app', can_depend_on: [], intra_layer_deps: 'forbid' }],
          module_inner_layers: ['content'],
          inner_dependency_direction: 'upward',
          cross_module_exports_file: 'index.ts',
        },
        paths: {
          features_dir: 'doc/features',
          module_catalog: 'doc/module-catalog.yaml',
          glossary: 'doc/glossary.yaml',
          glossary_seed: 'doc/glossary-seed.txt',
          architecture_md: 'doc/architecture.md',
          docs_committed: false,
          state_file: 'framework/harness/state/.current-phase.json',
          receipt_dir_pattern: 'doc/features/<feature>/<phase>',
          ...(opts.omitReportsDirPattern
            ? {}
            : { reports_dir_pattern: opts.reportsDirPattern ?? 'doc/features/<feature>/<phase>/reports' }),
        },
        ...(opts.evidenceProfile ? { evidence_profile: opts.evidenceProfile } : {}),
      },
      null,
      2,
    ),
  );
  writeFile(path.join(root, 'README.md'), '# fixture\n');
  spawnSync('git', ['init', '-q'], { cwd: root, shell: false });
  spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root, shell: false });
  spawnSync('git', ['config', 'user.name', 'test'], { cwd: root, shell: false });
  spawnSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: root, shell: false });
  spawnSync('git', ['add', '-A'], { cwd: root, shell: false });
  spawnSync('git', ['commit', '-q', '-m', 'baseline'], { cwd: root, shell: false });
  const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf-8', shell: false });
  return { root, sha: (sha.stdout ?? '').trim() };
}

/**
 * 一律走**生产解析器**，不手拼。夹具自己拼一份路径就等于给测试装了第四份真源——
 * 那样自定义 `reports_dir_pattern` 的回归会两边一起错、一起绿（review P1-4）。
 */
