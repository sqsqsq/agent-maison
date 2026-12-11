import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { featureFilePath, relFeaturesDir } from '../../config';
import { resolveProbeFrameworkRoot } from '../../repo-layout';
import { buildGoalManifestFromInput, buildInitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { readRequestExecutionInputs } from '../../scripts/utils/request-execution-inputs';
import { captureWorkUnitCandidate } from '../../scripts/utils/work-unit-completion';
import { workUnitToolDir, type WorkUnitToolObservation, type WorkUnitToolOperation } from '../../scripts/utils/work-unit-tools';

const FIXTURE_REQUIREMENT = '显示 AddCardEntryPage';

function write(file: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function runWorkUnitFixture(root: string, feature: string, runId: string, origin?: { feature: string; run_id: string }, started = true, requestedPhases: string[] = []) {
  const dir = featureFilePath(root, feature, `goal-runs/${runId}`);
  const rel = path.relative(root, dir).replace(/\\/g, '/');
  const raw = {
    feature, run_id: runId, report_dir: rel, requirement: FIXTURE_REQUIREMENT, adapter: 'codex', created_at: '2026-12-06T00:00:00Z',
    ...(origin ? { delivery_origin: origin } : { initial_design: { completion_target: 'feature', requested_results: [FIXTURE_REQUIREMENT], requested_phases: requestedPhases } }),
  };
  const manifest = origin ? buildGoalManifestFromInput({ ...raw, start_phase: 'work-unit-author', end_phase: 'work-unit-author' }, { projectRoot: root, featuresDir: relFeaturesDir(root) })
    : buildInitialDesignGoalManifest(raw, { projectRoot: root, featuresDir: relFeaturesDir(root) });
  createGoalRun({ projectRoot: root, manifest, chain: origin ? ['work-unit-author'] : [], forceFresh: true });
  const emit = (event: Record<string, unknown>) => fs.appendFileSync(path.join(dir, 'events.jsonl'), JSON.stringify({
    ts: '2026-12-06T00:00:00Z', run_id: runId, ...event,
  }) + '\n');
  emit({ type: 'run_start', dry_run: false });
  if (started) emit({ type: 'work_unit_start', phase: 'work-unit-author' });
  return { root, feature, runId, dir, emit, tools: new Map<string, WorkUnitToolObservation>() };
}

export function recordFixtureTool(unit: ReturnType<typeof runWorkUnitFixture>, invokeId: string, operation: 'compile' | 'ut' | 'testing', actual: string | object,
  successful = true, targets = ['src/index.ets'], packageFile?: string, authority?: {
    plan?: string; tests?: string[]; selection?: WorkUnitToolOperation; conclusiveFailure?: boolean; checks(original: string): object[];
  }, texts?: Record<string, string | Buffer>) {
  const candidate = captureWorkUnitCandidate(unit.root, unit.feature, unit.runId, authority?.plan ? [authority.plan] : authority?.tests);
  const locator = path.relative(unit.root, path.join(workUnitToolDir(unit.root, unit.feature, unit.runId, operation, invokeId), 'actual.json')).split(path.sep).join('/');
  const bytes = JSON.stringify(typeof actual === 'string' ? { observation: actual } : actual);
  write(path.join(unit.root, locator), bytes);
  const binding = readRequestExecutionInputs(unit.root, resolveProbeFrameworkRoot(unit.root), operation, targets);
  assert(binding, `no actual execution inputs for ${operation}: ${targets.join(', ')}`);
  const common = { invoke_id: invokeId, phase: operation, candidate_sha256: candidate, work_unit_evidence_tool: operation };
  const inputs = authority?.plan ? [{ path: authority.plan, sha256: digest(fs.readFileSync(path.join(unit.root, authority.plan))) }] : [];
  unit.emit({ type: 'harness_start', ...common, ...(authority ? { work_unit_subject: {
    inputs, tests: authority.tests ?? [], selection: authority.selection ?? { test_plan: authority.plan },
  } } : {}) });
  const tool = { operation, invoke_id: invokeId, executed: true, successful, conclusive_failure: authority?.conclusiveFailure ?? !successful, detail: bytes,
    evidence: [{ path: locator, sha256: digest(bytes) }, ...inputs], observations: [{ path: locator, sha256: digest(bytes) }], binding: { targets, execution_sha256: binding.sha256,
      ...(packageFile ? { artifacts: [{ path: packageFile, sha256: digest(fs.readFileSync(path.join(unit.root, packageFile))) }] } : {}) },
  };
  if (authority) {
    const report = path.posix.join(path.posix.dirname(locator), 'script-report.json');
    const content = JSON.stringify({ checks: authority.checks(locator) });
    write(path.join(unit.root, report), content);
    tool.evidence.push({ path: report, sha256: digest(content) });
  }
  // Text originals the tool left beside its report, such as each case's tab-separated list of the screen texts.
  for (const [name, content] of Object.entries(texts ?? {})) {
    const file = path.posix.join(path.posix.dirname(locator), name);
    write(path.join(unit.root, file), content);
    tool.evidence.push({ path: file, sha256: digest(content) });
    tool.observations.push({ path: file, sha256: digest(content) });
  }
  unit.tools.set(invokeId, tool);
  unit.emit({ type: 'harness_end', ...common, work_unit_tool_result: tool });
  return locator;
}
