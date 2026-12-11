import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { clearFrameworkConfigCache } from '../../config';
import { validateAttendedGoalContext } from '../../scripts/utils/attended-goal-context';
import { buildGoalManifestFromInput, writeGoalManifest } from '../../scripts/utils/goal-manifest';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { appendGoalEventFenced } from '../../scripts/utils/goal-in-session-evidence';

import type { UnitCaseResult } from '../run-unit';
import { writePhaseExecutionRequestMaterial } from '../../scripts/utils/session-execution-handoff';
import type { WorkUnitExecutionContext } from '../../scripts/utils/goal-phase-executor';

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

function withRun(run: (env: {
  root: string; runId: string; runDir: string;
  token: { run_id: string; owner_id: string; epoch: number };
  issuePhase: (phase: string, attemptId?: string) => void;
}) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'attended-context-'));
  const runId = '20260824T120000Z-test';
  try {
    fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({
      schema_version: '1.1', project_name: 'attended-context',
      paths: { features_dir: 'doc/features' },
    }, null, 2) + '\n', 'utf-8');
    clearFrameworkConfigCache();
    const manifest = buildGoalManifestFromInput({
      feature: 'demo', run_id: runId, requirement: 'manifest requirement', adapter: 'codex',
      requirement_source_files: ['doc/features/demo/原始需求.md'],
      unattended: { write_mode: 'full-access', approval_mode: 'never' },
    }, { projectRoot: root, runId });
    writeGoalManifest(manifest, root);
    const runDir = path.resolve(root, ...manifest.report_dir.split('/'));
    const control = ensureRunControl(runDir, runId);
    const acquired = casAcquireRunOwner(runDir, runId, control.current_epoch, {
      kind: 'session', owner_id: 'session-test', lease_ms: 60_000,
    });
    assert(acquired.ok, 'session owner acquisition failed');
    if (!acquired.ok) throw new Error('session owner acquisition failed');
    const issuePhase = (phase: string, attemptId = 'session-e1-round-1'): void => {
      appendGoalEventFenced(root, manifest, runDir, acquired.token, {
        type: 'phase_start', phase, attempt_id: attemptId,
        owner_id: acquired.token.owner_id, owner_epoch: acquired.token.epoch,
        driver: 'session', round: 1,
      });
    };
    issuePhase('spec');
    run({ root, runId, runDir, token: acquired.token, issuePhase });
  } finally {
    clearFrameworkConfigCache();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const cases: Array<{ name: string; run: () => void }> = [
  {
    name: 'exact run + feature + active session lease validates',
    run: () => withRun(({ root, runId, runDir, token }) => {
      const context = validateAttendedGoalContext({
        projectRoot: root, feature: 'demo', runId, phase: 'spec', attemptId: 'session-e1-round-1',
        ownerId: token.owner_id, ownerEpoch: token.epoch,
      });
      assert(context.manifest.requirement === 'manifest requirement', 'manifest not returned');
      assert(context.control.owner?.kind === 'session', 'session owner not returned');
      const originalIdentity = { projectRoot: root, feature: 'demo', runId, phase: 'spec', attemptId: 'session-e1-round-1',
        ownerId: token.owner_id, ownerEpoch: token.epoch, checkFamily: true };
      assert(validateAttendedGoalContext(originalIdentity).identity.phase === 'spec', 'the same-family legacy bridge retains its exact fenced issuance without a new carrier');
      let crossed = false;
      try { validateAttendedGoalContext({ ...originalIdentity, phase: 'coding' }); } catch { crossed = true; }
      assert(crossed, 'a carrier-less legacy bridge cannot borrow another checking family');
      const attemptId = 'current-unit-attempt', invokeId = 'work-unit-author-i1', issuedAt = new Date().toISOString();
      const execution: WorkUnitExecutionContext = {
        runId, feature: 'demo', workflowId: 'obligation-driven', track: 'full', chain: ['spec', 'coding'],
        phase: 'work-unit-author', attemptId, owner: { ...token, kind: 'session' }, projectRoot: root,
        frameworkRoot: path.join(root, 'framework'), runDir, reportDir: context.manifest.report_dir,
        adapter: 'codex', runtimeFacts: { receiptRequired: false, resume: false, successor: false }, childEnv: {},
      };
      const material = writePhaseExecutionRequestMaterial({ context: execution, invokeId, issuedAt,
        gateTimeoutMs: 0, cleanupReserveMs: 0, preSnapshot: null, writeBoundary: null });
      const actor = { type: 'agent_invoke_start', ts: issuedAt, phase: execution.phase, invoke_id: invokeId, attempt_id: attemptId,
        owner_id: token.owner_id, owner_epoch: token.epoch };
      const bound = { ...originalIdentity, attemptId, checkFamily: true };
      appendGoalEventFenced(root, context.manifest, runDir, token, actor);
      let unbound = false;
      try { validateAttendedGoalContext(bound); } catch { unbound = true; }
      assert(unbound, 'a bare actor start and unreferenced material cannot grant an attended execution window');
      appendGoalEventFenced(root, context.manifest, runDir, token, { ...actor, handoff_request: material.reference });
      assert(validateAttendedGoalContext(bound).identity.phase === execution.phase, 'the hash-bound machine issuance retains the actual unit actor');
      for (const invalid of [{ ...bound, attemptId: 'other-attempt' }, { ...bound, ownerEpoch: token.epoch + 1 }]) {
        let denied = false; try { validateAttendedGoalContext(invalid); } catch { denied = true; }
        assert(denied, 'a valid request cannot authorize another attempt or owner fence');
      }
      const materialFile = path.join(runDir, material.reference.path), bytes = fs.readFileSync(materialFile);
      fs.appendFileSync(materialFile, '\n');
      let changed = false; try { validateAttendedGoalContext(bound); } catch { changed = true; }
      assert(changed, 'a modified request cannot use the original issuance hash'); fs.writeFileSync(materialFile, bytes);
      appendGoalEventFenced(root, context.manifest, runDir, token, { type: 'agent_invoke_end', phase: execution.phase, invoke_id: invokeId });
      let returned = false; try { validateAttendedGoalContext(bound); } catch { returned = true; }
      assert(returned, 'a genuinely returned actor cannot reuse its execution window');
    }),
  },
  {
    name: 'feature mismatch fails closed',
    run: () => withRun(({ root, runId, token }) => {
      let threw = false;
      try { validateAttendedGoalContext({
        projectRoot: root, feature: 'other', runId, phase: 'spec', attemptId: 'session-e1-round-1',
        ownerId: token.owner_id, ownerEpoch: token.epoch,
      }); }
      catch { threw = true; }
      assert(threw, 'feature mismatch must throw');
    }),
  },
  {
    name: 'expired lease fails closed',
    run: () => withRun(({ root, runId, runDir, token }) => {
      const filePath = path.join(runDir, 'run-control.json');
      const control = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, any>;
      control.owner.lease_expires_at = new Date(Date.now() - 1).toISOString();
      fs.writeFileSync(filePath, JSON.stringify(control, null, 2) + '\n', 'utf-8');
      let threw = false;
      try { validateAttendedGoalContext({
        projectRoot: root, feature: 'demo', runId, phase: 'spec', attemptId: 'session-e1-round-1',
        ownerId: token.owner_id, ownerEpoch: token.epoch,
      }); }
      catch { threw = true; }
      assert(threw, 'expired lease must throw');
    }),
  },
  {
    name: 'wrong phase cannot borrow a valid owner fence',
    run: () => withRun(({ root, runId, token }) => {
      let message = '';
      try {
        validateAttendedGoalContext({
          projectRoot: root, feature: 'demo', runId, phase: 'testing',
          attemptId: 'session-e1-round-1', ownerId: token.owner_id, ownerEpoch: token.epoch,
        });
      } catch (error) { message = (error as Error).message; }
      assert(/phase\/attempt 未与当前签发记录精确匹配/.test(message), `wrong phase 未拒绝：${message}`);
    }),
  },
  {
    name: 'wrong attempt cannot borrow a valid issued phase',
    run: () => withRun(({ root, runId, token }) => {
      let message = '';
      try {
        validateAttendedGoalContext({
          projectRoot: root, feature: 'demo', runId, phase: 'spec',
          attemptId: 'forged-attempt', ownerId: token.owner_id, ownerEpoch: token.epoch,
        });
      } catch (error) { message = (error as Error).message; }
      assert(/phase\/attempt 未与当前签发记录精确匹配/.test(message), `wrong attempt 未拒绝：${message}`);
    }),
  },
  {
    name: 'old epoch context cannot borrow a reattached owner',
    run: () => withRun(({ root, runId, runDir, token }) => {
      releaseRunOwner(runDir, token);
      const next = casAcquireRunOwner(runDir, runId, token.epoch, {
        kind: 'session', owner_id: 'session-next', lease_ms: 60_000,
      });
      assert(next.ok, 'reattach failed');
      let threw = false;
      try {
        validateAttendedGoalContext({
          projectRoot: root, feature: 'demo', runId, phase: 'spec', attemptId: 'session-e1-round-1',
          ownerId: token.owner_id, ownerEpoch: token.epoch,
        });
      } catch { threw = true; }
      assert(threw, 'old epoch must fail after reattach');
    }),
  },
  {
    // plan e7a2c4f1 §3.7（G29）：身份判据不动，只把"模式误用"从租约话术里分出来。
    name: 'P3-T16 attended arguments in detached mode report a mode mismatch, not an expired lease',
    run: () => withRun(({ root, runId, runDir, token }) => {
      releaseRunOwner(runDir, token);
      // detached run：持柄者是 process，而不是 session
      const detached = casAcquireRunOwner(runDir, runId, token.epoch, {
        kind: 'process', owner_id: 'detached-runner-1', lease_ms: 60_000,
      });
      assert(detached.ok, 'detached owner acquisition failed');
      if (!detached.ok) throw new Error('detached owner acquisition failed');
      let message = '';
      try {
        validateAttendedGoalContext({
          projectRoot: root, feature: 'demo', runId, phase: 'spec', attemptId: 'session-e1-round-1',
          ownerId: detached.token.owner_id, ownerEpoch: detached.token.epoch,
        });
      } catch (error) { message = (error as Error).message; }
      assert(message.includes('模式不匹配'), `detached 下传 attended 参数须报模式不匹配：${message}`);
      assert(message.includes('detached'), `须点名当前模式：${message}`);
      assert(!/lease 已过期|租约.{0,4}过期|有效 lease/.test(message),
        `不得再把模式误用说成时效问题：${message}`);
      assert(message.includes('等待租约不会改变结果'),
        `须显式否掉"等一会儿租约就好了"这条误读：${message}`);
      for (const flag of ['--goal-attempt-id', '--goal-owner-id', '--goal-owner-epoch']) {
        assert(message.includes(flag), `须点名不该传的 attended 专用参数 ${flag}：${message}`);
      }
      // 判据本身没被放宽：仍然拒绝，绝不返回上下文
      let refused = false;
      try {
        validateAttendedGoalContext({
          projectRoot: root, feature: 'demo', runId, phase: 'spec', attemptId: 'session-e1-round-1',
          ownerId: detached.token.owner_id, ownerEpoch: detached.token.epoch,
        });
      } catch { refused = true; }
      assert(refused, 'detached 越权接管仍必须 fail-closed');
    }),
  },
  {
    name: 'P3-T16 反例：真正的 session 租约过期仍报租约，不被模式话术吞掉',
    run: () => withRun(({ root, runId, runDir, token }) => {
      const filePath = path.join(runDir, 'run-control.json');
      const control = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, any>;
      control.owner.lease_expires_at = new Date(Date.now() - 1).toISOString();
      fs.writeFileSync(filePath, JSON.stringify(control, null, 2) + '\n', 'utf-8');
      let message = '';
      try {
        validateAttendedGoalContext({
          projectRoot: root, feature: 'demo', runId, phase: 'spec', attemptId: 'session-e1-round-1',
          ownerId: token.owner_id, ownerEpoch: token.epoch,
        });
      } catch (error) { message = (error as Error).message; }
      assert(/lease 已过期或非法/.test(message), `session 租约过期须保留原判据与原文案：${message}`);
      assert(!message.includes('模式不匹配'), `session 模式不得被说成模式误用：${message}`);
    }),
  },
];

export function runAll(): UnitCaseResult[] {
  return cases.map((testCase) => {
    const endUnitCase = beginUnitCase(testCase.name);
    if (!endUnitCase) return discoveryResult(testCase.name);
    try { testCase.run(); return { name: testCase.name, ok: true }; }
    catch (error) { return { name: testCase.name, ok: false, error: (error as Error).message }; } finally { endUnitCase(); }
  });
}
