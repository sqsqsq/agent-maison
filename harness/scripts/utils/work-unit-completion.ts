import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { featureDeviceTestPaths, featureFilePath, featurePhaseReportsDir, relFeaturesDir, resolveFeatureArtifact } from '../../config';
import { resolveProbeFrameworkRoot } from '../../repo-layout';
import { readInvokeFinalText, supportsProviderSessionResume } from './agent-invoke';
import { type CurrentDisposition, type CurrentDispositionProblem, resolveCurrentDisposition } from './check-disposition';
import type { ChangeUnitArtifact } from './change-unit-model';
import { asChangeUnitArtifact, enumerateCanonicalChangeUnits, loadCanonicalChangeUnit } from './change-unit-path';
import { originalDeliveryForManifest, readOriginalDeliveryRuns } from './delivery-origin';
import { tryParseCuFeatureId } from './feature-identity';
import { classifyGoalRunsDir } from './goal-runner-phase';
import { isInitialDesignManifest, loadGoalRunManifestFromRun, type GoalRunManifest, type InitialDesignGoalManifest } from './goal-manifest';
import { filterAuthoritativeEvents, loadEventsJsonlStrict, type GoalRunEvent } from './goal-runner-phase';
import { capturePhaseInvocationSnapshot, phaseWriteConflictProblems } from './phase-write-boundary';
import { isInsideProjectRoot, realProjectPath } from './project-relative-path';
import { acceptedSessionReport, handbackInvocationCompleted, readExecutionRequestOriginal, verifiedReadonlyReturn, type HandoffReference } from './session-execution-handoff';
import { stableStringify } from './evidence-bytes';
import { WORK_UNIT_REPORT_PHASES, workUnitToolCurrent, workUnitToolDir, type WorkUnitToolObservation, type WorkUnitToolOperation } from './work-unit-tools';
import { requirementHomePath } from './requirement-home';
import { resolveArtifact, resolveToolScreenshot, SCREEN_ARTIFACT_KINDS } from './hylyre-artifact-resolution';
import { reduceCase } from './hylyre-crossrow-verifier';
import { loadHylyreOutputSchema } from './hylyre-contract-schema';
import { validateLiteSchema } from './lite-json-schema';
import type { ArtifactRefV1, CaseResultV1 } from './hylyre-result-protocol';
import type { CheckResult } from './types';
import type { ExpectationCorrection, IndependentRequestExpectation, RequestSource } from './independent-request-observations';
import { rebuildableSource, requestBuildInputRoots } from './request-execution-inputs';
import { isProductTarget } from './request-intake';

export { rebuildableSource } from './request-execution-inputs';

export type WorkUnitExpectation = IndependentRequestExpectation;

export interface WorkUnitEvidenceResult {
  expectation: WorkUnitExpectation;
  expectation_number?: number;
  status: 'satisfied' | 'counterexample' | 'missing_evidence';
  actual: string;
  evidence: string[];
  required_tools?: string[];
  author_action?: boolean;
}

type ExpectationOwner = 'combination' | 'unassigned' | { change_unit_id: string };

export interface WorkUnitCompletion extends CurrentDisposition {
  runId: string;
  candidateSha256?: string;
  workUnitResults: WorkUnitEvidenceResult[];
  verificationComplete: boolean;
  /** Open defects from the independent read-through that have consequences but no expectation number. */
  qualityDefects?: QualityDefect[];
  /** Non-blocking read-through suggestions; they never start a repair round. */
  qualitySuggestions?: string[];
}

export type QualityConsequence = 'correctness' | 'authorization' | 'budget' | 'recovery';
const CONSEQUENCES: readonly QualityConsequence[] = ['correctness', 'authorization', 'budget', 'recovery'];
export interface QualityDefect {
  location: string; consequence: QualityConsequence; counterexample: string; evidence: string[]; close_condition: string;
  /** The author disputed it with facts and the verifier kept it open without new facts: open and reported, not sent back. */
  held?: true;
  /** The verifier's new facts answering the author's dispute; they go back to the author with the defect. */
  reply?: string;
}
export interface QualityReview {
  coverage: { read: string[]; unread: Array<{ path: string; reason: string }> };
  defects: QualityDefect[]; suggestions: string[]; demoted: number; closed: number[];
  /** Offered defects the verifier found still open, by index; `facts` answers the author's dispute with something new. */
  open: Array<{ defect: number; facts?: string }>;
}

/**
 * Only a literally identical claim is the same claim: location, wrong behavior, consequence and close condition all equal.
 * Anything else is a new claim; an occasional near-duplicate is the price of never swallowing a different error.
 */
export function qualityKey(defect: Pick<QualityDefect, 'location' | 'consequence' | 'counterexample' | 'close_condition'>): string {
  return stableStringify([defect.location.trim(), defect.counterexample.trim(), defect.consequence, defect.close_condition.trim()]);
}

/**
 * One reader for every construction return (author and verifier): the whole reply, else its last fenced block,
 * else an object closing the reply. Explanatory prose around the JSON is allowed.
 */
export function readReplyObject(text: string | undefined): { value?: Record<string, unknown>; problem?: string } {
  const body = text?.trim();
  if (!body) return { problem: '交回为空' };
  const fenced = [...body.matchAll(/\x60{3}[^\n\x60]*\n([\s\S]*?)\x60{3}/g)].map(match => match[1]).reverse();
  const closing: string[] = [];
  for (let at = body.lastIndexOf('\n{'); at > 0; at = body.lastIndexOf('\n{', at - 1)) closing.push(body.slice(at + 1));
  const parse = (source: string): Record<string, unknown> | string => {
    try {
      const parsed = JSON.parse(source) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : '顶层不是 JSON 对象';
    } catch (error) { return (error as Error).message; }
  };
  for (const item of [body, ...fenced, ...closing]) {
    const value = parse(item);
    if (typeof value !== 'string') return { value };
  }
  // Where and why: the reply's own last JSON block when it has one, else the whole reply.
  return { problem: parse(fenced[0] ?? body) as string };
}

/** Read the verifier's `review` block. A defect without a concrete counterexample or close condition stays a suggestion. */
export function parseQualityReview(text: string | undefined): QualityReview | undefined {
  const parsed = readReplyObject(text).value?.review;
  const review = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  if (!review) return undefined;
  const textOf = (value: unknown) => typeof value === 'string' ? value.trim() : '';
  const list = (value: unknown) => Array.isArray(value) ? value : [];
  const coverage = (review.coverage && typeof review.coverage === 'object' ? review.coverage : {}) as Record<string, unknown>;
  const defects: QualityDefect[] = [];
  const suggestions = list(review.suggestions).map(textOf).filter(Boolean);
  let demoted = 0;
  for (const row of list(review.defects)) {
    const item = (row && typeof row === 'object' ? row : {}) as Record<string, unknown>;
    const defect = { location: textOf(item.location), consequence: textOf(item.consequence) as QualityConsequence,
      counterexample: textOf(item.counterexample), close_condition: textOf(item.close_condition),
      evidence: list(item.evidence).map(textOf).filter(Boolean) };
    if (defect.location && defect.counterexample && defect.close_condition && CONSEQUENCES.includes(defect.consequence)) defects.push(defect);
    else if (defect.location || defect.counterexample) { demoted += 1; suggestions.push([defect.location, defect.counterexample].filter(Boolean).join('：')); }
  }
  return { coverage: { read: list(coverage.read).map(textOf).filter(Boolean),
    unread: list(coverage.unread).flatMap(entry => {
      const row = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
      return textOf(row.path) ? [{ path: textOf(row.path), reason: textOf(row.reason) }] : [];
    }) }, defects, suggestions, demoted, closed: list(review.closed).filter((value): value is number => Number.isInteger(value)),
    open: list(review.open).flatMap(entry => {
      const row = (entry && typeof entry === 'object' ? entry : { defect: entry }) as Record<string, unknown>;
      return Number.isInteger(row.defect) ? [{ defect: row.defect as number, ...(textOf(row.facts) ? { facts: textOf(row.facts) } : {}) }] : [];
    }) };
}

/**
 * How one review accounts for the open defects it was offered: each index closed or still open, the rest unaccounted
 * and unchanged. A listed defect identical to an offered claim is that claim repeated; any other listed defect is new.
 */
export function accountOffered(offered: readonly QualityDefect[], quality: QualityReview): {
  closed: number[]; open: Map<number, string | undefined>; unaccounted: number[]; added: QualityDefect[];
} {
  const closed = [...new Set(quality.closed)].filter(index => offered[index]);
  const open = new Map(quality.open.filter(item => offered[item.defect] && !closed.includes(item.defect)).map(item => [item.defect, item.facts] as const));
  const added: QualityDefect[] = [];
  for (const defect of quality.defects) {
    const index = offered.findIndex((item, at) => !closed.includes(at) && qualityKey(item) === qualityKey(defect));
    if (index < 0) added.push(defect);
    else if (!open.has(index)) open.set(index, undefined);
  }
  return { closed, open, unaccounted: offered.flatMap((_, index) => closed.includes(index) || open.has(index) ? [] : [index]), added };
}

interface WorkUnitConstructionEvidence extends WorkUnitCompletion {
  childRuns?: ReadonlyMap<string, string>;
  combinationResults?: WorkUnitEvidenceResult[];
}

type WorkUnitRunEvent = GoalRunEvent & {
  candidate_sha256?: string;
  original?: HandoffReference;
  work_unit_evidence_tool?: string;
  work_unit_tool_result?: WorkUnitToolObservation;
  work_unit_subject?: { tests?: string[]; origin_request?: string; inputs?: HandoffReference[]; selection?: { test_plan?: string; device_plan?: unknown[] } };
  completion_target?: string;
  required_operations?: string[];
};

function sha256(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function fileMatches(root: string, ref: HandoffReference): boolean {
  try {
    const file = fs.realpathSync(path.resolve(root, ref.path));
    return isInsideProjectRoot(fs.realpathSync(root), file) && sha256(fs.readFileSync(file)) === ref.sha256;
  } catch { return false; }
}

function expectationKey(item: WorkUnitExpectation): string {
  return stableStringify(item);
}

function eventsForRun(runDir: string): WorkUnitRunEvent[] {
  const events = loadEventsJsonlStrict(path.join(runDir, 'events.jsonl'));
  if (events.corruptLines.length) throw new Error('当前 run 的原始事件不可读取');
  return filterAuthoritativeEvents(events.events);
}

function candidateInputs(projectRoot: string, feature: string): { paths: string[]; binding?: string } | undefined {
  const identity = tryParseCuFeatureId(feature);
  if (!identity) return undefined;
  const loaded = loadCanonicalChangeUnit(projectRoot, identity.blueprintId, identity.changeUnitId);
  const unit = asChangeUnitArtifact(loaded.changeUnit);
  const paths = new Set<string>();
  const visited = new Set<string>();
  const dependencies: Array<{ unit: string; requires: string[][]; provides: string[] }> = [];
  function include(current: ChangeUnitArtifact): void {
    if (visited.has(current.change_unit_id)) return;
    visited.add(current.change_unit_id);
    dependencies.push({ unit: current.change_unit_id,
      requires: current.requires.map(item => [item.from_change_unit_id, item.provide_id]).sort(),
      provides: current.provides.map(item => item.provide_id).sort() });
    for (const touch of current.touches) {
      for (const ref of touch.write_refs) {
        const rel = ref.replace(/^planned:/, '').split('#')[0];
        if (rel && !rel.includes(':') && isInsideProjectRoot(projectRoot, path.resolve(projectRoot, rel))) paths.add(rel);
      }
    }
    for (const item of current.requires) {
      const dependency = loadCanonicalChangeUnit(projectRoot, identity!.blueprintId, item.from_change_unit_id);
      include(asChangeUnitArtifact(dependency.changeUnit));
    }
  }
  include(unit);
  if (!paths.size) throw new Error('正式 CU 未提供可定位的候选文件');
  const binding = stableStringify(dependencies.sort((left, right) => left.unit.localeCompare(right.unit)));
  return { paths: [...paths], binding };
}

/** Hash product bytes and test inputs the actual unit can change. The built/install object remains in tool evidence. */
function singleRequestProductRoots(projectRoot: string, roots: string[]): string[] | undefined {
  // Ignored build outputs are not candidate bytes: a tool's own build must not change the candidate it is checking.
  const listed = (...roots: string[]) => {
    const git = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...roots], {
      cwd: projectRoot, windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
    return git.status === 0 ? git.stdout.split('\0').filter(Boolean) : undefined;
  };
  const productDirs = roots.some(root => fs.statSync(path.resolve(projectRoot, root), { throwIfNoEntry: false })?.isDirectory());
  if (productDirs) return listed(...roots) ?? roots;
  return listed()?.filter(file => roots.includes(file) || isProductTarget(projectRoot, resolveProbeFrameworkRoot(projectRoot), file));
}

function readCandidate(projectRoot: string, feature: string, runId: string, plannedInputs: readonly string[] = []) {
  const unit = candidateInputs(projectRoot, feature);
  const featureDirectory = path.relative(projectRoot, featureFilePath(projectRoot, feature, '')).replace(/\\/g, '/');
  const featuresDirectory = relFeaturesDir(projectRoot).replace(/\\/g, '/');
  const testInputDirs = ['testing', 'device-testing', 'ut'].map(dir => `${featureDirectory}/${dir}`);
  const generatedTestReport = resolveFeatureArtifact(projectRoot, feature, 'test-report.md').actualPath;
  // Step result trees and the generated home page are outputs of verification, not candidate input.
  // Author-owned tests, plans, cases and assertions beside them stay in the candidate.
  const generatedResults = [...WORK_UNIT_REPORT_PHASES.map(phase => featurePhaseReportsDir(projectRoot, feature, phase)),
    requirementHomePath(projectRoot, feature)].map(file => path.relative(projectRoot, file).replace(/\\/g, '/'));
  const runtimeExcluded = ['framework', 'framework.local.json', '.codex', '.cursor', '.claude', '.maison', generatedTestReport,
    '.hylyre', 'tmp_hypium', 'doc/app-snapshot-cache', ...generatedResults,
    ...testInputDirs.map(dir => `${dir}/trace.json`)];
  const runDir = featureFilePath(projectRoot, feature, `goal-runs/${runId}`);
  const framework = resolveProbeFrameworkRoot(projectRoot);
  const declared = requestBuildInputRoots(projectRoot, framework);
  const productRoots = unit ? [...unit.paths, ...declared.filter(file => !fs.statSync(path.resolve(projectRoot, file), { throwIfNoEntry: false })?.isDirectory())]
    : singleRequestProductRoots(projectRoot, declared);
  const product = (file: string) => declared.some(root => file === root || file.startsWith(root + '/')) || isProductTarget(projectRoot, framework, file);
  const events = eventsForRun(runDir);
  const observedProduct = unit ? [] : authorChanges(projectRoot, events).map(write => write.path).filter(product);
  const tests = featureDeviceTestPaths(projectRoot, feature);
  const rel = (file: string) => path.relative(projectRoot, file).replace(/\\/g, '/');
  const standardPlans = new Set([rel(tests.topPlan.actualPath), rel(tests.topPlan.canonicalPath), rel(tests.stableDerivedPlan)]);
  const issuedInputs = events.flatMap(event => {
    const subject = event.work_unit_subject;
    if (event.type !== 'harness_start' || !subject) return [];
    const generatedPlan = event.phase === 'testing' && event.invoke_id && subject.selection?.device_plan?.length
      ? rel(path.join(workUnitToolDir(projectRoot, feature, runId, 'testing', event.invoke_id), 'independent-test-plan.md')) : undefined;
    return [...subject.tests ?? [], ...subject.inputs?.filter(ref => ref.path !== subject.origin_request && ref.path !== generatedPlan).map(ref => ref.path) ?? []];
  });
  const selected = new Set([...plannedInputs, ...issuedInputs].flatMap(file => {
    try {
      const located = rel(realProjectPath(projectRoot, file, 'candidate test input'));
      return located.startsWith('framework/') ? [] : [located];
    } catch { return []; }
  }));
  const actualInput = (file: string) => standardPlans.has(file) || selected.has(file)
    || testInputDirs.some(dir => file.startsWith(dir + '/') && /\.(?:test|spec)\.(?:[cm]?[jt]sx?|ets)$/iu.test(file));
  const roots = [...productRoots ?? [], ...testInputDirs, ...standardPlans, ...observedProduct, ...selected];
  const snapshot = capturePhaseInvocationSnapshot({ projectRoot, protectedRoots: roots, executionRole: 'author' }, {
    wholeProject: !productRoots, runtimeExcluded, includeFiles: [...selected], strictRead: true,
  });
  if (snapshot.failureReason) throw new Error(snapshot.failureReason);
  const rebuildable = rebuildableSource(projectRoot, framework);
  const entries = snapshot.entries.filter(entry => actualInput(entry.path)
    || !(entry.path === featuresDirectory || entry.path.startsWith(featuresDirectory + '/')) && (!!productRoots || product(entry.path))
      && !(entry.kind === 'file' && rebuildable(entry.path, entry.sha256)));
  return { sha256: sha256(JSON.stringify([unit?.binding, entries])), files: new Set(entries.filter(entry => entry.kind === 'file').map(entry => entry.path)) };
}

function gitIgnored(projectRoot: string, files: readonly string[]): Set<string> {
  if (!files.length) return new Set();
  const git = spawnSync('git', ['check-ignore', '-z', '--stdin'], { cwd: projectRoot, input: files.join('\0'), windowsHide: true,
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return new Set(git.status === 0 ? git.stdout.split('\0').filter(Boolean) : []);
}

/**
 * The files this unit's author changed in its own windows after `since`: its owned writes, and the writes a refused return
 * made inside the author's own domains, which stay on disk and in the candidate (real run dev3). Git-ignored paths and files
 * the profile regenerates on every build are build state, not changes. The one reading behind the candidate, tool targets,
 * the verifier's read-through list and default UT targets.
 */
export function authorChanges(projectRoot: string, events: readonly GoalRunEvent[], since = 0): Array<{ path: string; how: string }> {
  const rows = events.slice(since).flatMap(event => {
    if (event.type !== 'phase_write_observed' || event.phase !== 'work-unit-author') return [];
    const { owned, observations } = event as { owned?: unknown; observations?: unknown };
    const own = (Array.isArray(observations) ? observations : []).filter(row => row?.owner === event.phase
      && Array.isArray(row.roles) && row.roles.some((role: { kind?: unknown }) => role?.kind === 'source' || role?.kind === 'artifact'));
    return [...Array.isArray(owned) ? owned : [], ...own].flatMap(row => typeof row?.path === 'string'
      && isInsideProjectRoot(projectRoot, path.resolve(projectRoot, row.path)) ? [{ path: String(row.path), how: String(row.how ?? 'modified') }] : []);
  });
  const latest = [...new Map(rows.map(row => [row.path, row])).values()];
  const ignored = gitIgnored(projectRoot, latest.map(row => row.path));
  const rebuildable = rebuildableSource(projectRoot);
  return latest.filter(row => !ignored.has(row.path) && !rebuildable(row.path));
}

/** A released author's tool targets: the files it changed that still exist. */
export function authorToolTargets(projectRoot: string, events: readonly GoalRunEvent[]): string[] {
  return authorChanges(projectRoot, events).map(write => write.path).filter(file => fs.existsSync(path.resolve(projectRoot, file))).sort();
}

/**
 * A released single result's tools check what its author changed. With no change of this run's author still present
 * (the product already holds, or a later run checks an earlier run's change), compile and testing check the whole
 * released layer; UT runs the existing tests the verifier selected inside that layer, without a coverage duty on source
 * nobody changed, and reports a missing target when it selected none there.
 */
export function releasedToolTargets(projectRoot: string, events: readonly GoalRunEvent[],
  tool: { operation: string; test_targets?: readonly string[] }, layer: readonly string[]): string[] {
  const changed = authorToolTargets(projectRoot, events);
  if (changed.length) return changed;
  // ponytail: the whole-layer fallback lists every layer file in the tool subject; record directories instead if a huge layer makes events heavy.
  if (tool.operation !== 'ut') return [...layer];
  const inLayer = (file: string) => layer.some(root => file === root || file.startsWith(root.replace(/\/+$/, '') + '/'));
  return (tool.test_targets ?? []).map(file => file.replace(/\\/g, '/')).filter(inLayer);
}

export function captureWorkUnitCandidate(projectRoot: string, feature: string, runId: string, plannedInputs?: readonly string[]): string {
  return readCandidate(projectRoot, feature, runId, plannedInputs).sha256;
}

function rootInputs(projectRoot: string, manifest: InitialDesignGoalManifest) {
  const { readIndependentRequestExpectations, readIndependentDesignComparison, applyExpectationCorrections } = require('./independent-request-observations') as typeof import('./independent-request-observations');
  const expected = readIndependentRequestExpectations(projectRoot, manifest);
  const comparison = expected && readIndependentDesignComparison(projectRoot, manifest);
  const expectations = [...expected?.items ?? []];
  const corrections = comparison?.corrections ?? [];
  const applied = new Set<string>();
  applyExpectationCorrections(expectations, expectations.map((_, number) => number), corrections, applied);
  const units = enumerateCanonicalChangeUnits(projectRoot, manifest.feature).map(item => asChangeUnitArtifact(item.changeUnit));
  const ownership = units.length ? comparison?.ownership : undefined;
  const owners = new Map<number, ExpectationOwner>();
  const repeated = new Set<number>();
  for (const item of ownership ?? []) {
    if (owners.has(item.expectation)) repeated.add(item.expectation);
    const owner = item.owner;
    owners.set(item.expectation, typeof owner === 'string' || units.some(unit => unit.change_unit_id === owner.change_unit_id)
      ? owner : 'unassigned');
  }
  for (const index of repeated) owners.set(index, 'unassigned');
  return { expectations, owners, units, applied, corrections, sources: expected?.sources ?? [],
    verifierSession: comparison?.providerSessionId ?? expected?.providerSessionId };
}

export function readWorkUnitExpectations(projectRoot: string, feature: string, runId: string) {
  try {
    const manifest = loadGoalRunManifestFromRun(projectRoot, runId, { feature });
    const origin = originalDeliveryForManifest(projectRoot, manifest);
    const current = origin && rootInputs(projectRoot, origin);
    if (!origin || !current?.expectations.length) return { ...resolveWorkUnitCriteria([], [], [], [], new Set(), []), missing: ['缺原始用户来源的独立可观察预期'] };
    const identity = tryParseCuFeatureId(feature);
    const numbers = current.expectations.flatMap((_item, number) => {
      const owner = current.owners.get(number);
      const applicable = identity ? owner && typeof owner !== 'string' && owner.change_unit_id === identity.changeUnitId
        : !current.units.length || owner === 'combination';
      return applicable ? [number] : [];
    });
    const runDir = path.resolve(projectRoot, manifest.report_dir);
    return { ...resolveWorkUnitCriteria(numbers.map(number => current.expectations[number]), numbers, current.sources,
      readWorkUnitJudgments(manifest, eventsForRun(runDir), runDir), current.applied, current.corrections, current.verifierSession),
      missing: identity && !numbers.length ? ['正式 CU 缺其负责的独立预期归属'] : [], root: { feature: origin.feature, runId: origin.run_id } };
  } catch (error) {
    return { ...resolveWorkUnitCriteria([], [], [], [], new Set(), []), missing: [String(error)] };
  }
}

function missingEvidence(expectation: WorkUnitExpectation, actual: string): WorkUnitEvidenceResult {
  return { expectation, status: 'missing_evidence', actual, evidence: [] };
}

interface ToolFact {
  tool: WorkUnitToolObservation;
  candidate: string;
  index: number;
}

function readActualTools(projectRoot: string, events: readonly WorkUnitRunEvent[]): Map<string, ToolFact> {
  const started = new Map<string, { operation: string; candidate: string }>();
  const tools = new Map<string, ToolFact>();
  const frameworkRoot = resolveProbeFrameworkRoot(projectRoot);
  for (const [index, event] of events.entries()) {
    const id = event.invoke_id, operation = event.work_unit_evidence_tool;
    const candidate = event.candidate_sha256;
    if (!id || !operation || !candidate || event.phase !== operation) continue;
    if (event.type === 'harness_start') started.set(id, { operation, candidate });
    const start = started.get(id);
    if (event.type !== 'harness_end' || start?.operation !== operation || start.candidate !== candidate) continue;
    const tool = event.work_unit_tool_result;
    if (tool?.operation !== operation || tool.invoke_id !== id || !tool.executed || !Array.isArray(tool.evidence) || !tool.evidence.length) continue;
    if (tool.observations?.some(observation => !tool.evidence.some(ref => ref.path === observation.path && ref.sha256 === observation.sha256))) continue;
    if (workUnitToolCurrent(projectRoot, frameworkRoot, tool, false)) tools.set(id, { tool, candidate, index });
  }
  return tools;
}

interface EvidenceObservation { ref: string; value: unknown; artifacts?: string[]; nativeCase?: CaseResultV1 }
type DeviceScreenshot = HandoffReference & { caseId: string };
type DeviceCaseFile = { caseId?: string; status: CheckResult['status'] };

function readableToolObservations(projectRoot: string, tool: WorkUnitToolObservation): Set<string> {
  return new Set(tool.observations?.filter(ref => fileMatches(projectRoot, ref)).map(ref => ref.path));
}

function artifactDescriptor(value: unknown): value is ArtifactRefV1 {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.kind === 'string' && (SCREEN_ARTIFACT_KINDS.has(record.kind)
    || 'path' in record && 'sha256' in record);
}

function observationAt(projectRoot: string, ref: string, files: ReadonlySet<string>, toolOriginal = false,
  screenshots: ReadonlyMap<string, DeviceScreenshot> = new Map()): EvidenceObservation | undefined {
  const separator = ref.indexOf('#');
  const file = ref.slice(0, separator < 0 ? ref.length : separator).replace(/\\/g, '/');
  if (!files.has(file)) return;
  if (/\.png$/iu.test(file)) {
    const screenshot = screenshots.get(file);
    if (separator >= 0 && ref.slice(separator + 1) !== screenshot?.caseId) return;
    return screenshot && resolveToolScreenshot(projectRoot, screenshot) ? { ref, value: screenshot.sha256 } : undefined;
  }
  if (separator < 1 || separator === ref.length - 1) return;
  const locator = ref.slice(separator + 1);
  try {
    const original = path.resolve(projectRoot, file);
    const content = fs.readFileSync(original, 'utf8');
    if (!locator.startsWith('/')) {
      if (toolOriginal && path.extname(file) === '.json') return;
      // A verifier quotes the original verbatim, or names lines `L12`/`L12-L14`, optionally with a wrapped quote such as
      // `L12 \`text\`` (spaces for tabs) and an unwrapped note after. A bare quote must appear in the file and a quote
      // after lines within those lines, whitespace aside; lines without a wrapped quote read back as written; a paraphrase
      // never does. No line drift is tolerated: the verifier cites the same immutable original it read (plan 0dad87e7).
      const squash = (text: string) => text.replace(/\s+/g, ' ').trim();
      const found = (quoted: string, within: string) => {
        const quote = squash(quoted);
        return quote && squash(within).includes(quote) ? { ref: `${file}#${locator}`, value: quote } : undefined;
      };
      const lines = /^L(\d+)(?:-L?(\d+))?(?![\w-])/.exec(locator);
      if (!lines) return found(/`([^`]*)`/.exec(locator)?.[1] ?? locator.trim().replace(/^["'“「]+|["'”」]+$/g, ''), content);
      const [first, last] = [Number(lines[1]), Number(lines[2] ?? lines[1])];
      const rows = content.split(/\r?\n/);
      const text = first >= 1 && last >= first && last <= rows.length ? rows.slice(first - 1, last).join('\n') : '';
      const rest = locator.slice(lines[0].length);
      const wrapped = /`([^`]*)`/.exec(rest) ?? /"([^"]*)"|“([^”]*)”|「([^」]*)」|'([^']*)'/.exec(rest);
      if (wrapped) return found(wrapped.slice(1).find(part => part !== undefined) ?? '', text);
      return text.trim() ? { ref: `${file}#${locator}`, value: text } : undefined;
    }
    const artifacts = new Set<string>();
    let nativeCase: CaseResultV1 | undefined;
    const verifyDescriptor = (artifact: ArtifactRefV1): boolean => {
      const resolved = resolveArtifact(original, artifact);
      if (!resolved.ok || (artifact.bytes !== undefined && fs.statSync(resolved.absolutePath).size !== artifact.bytes)) return false;
      artifacts.add(path.relative(projectRoot, resolved.absolutePath).replace(/\\/g, '/'));
      return true;
    };
    const nestedArtifactsValid = (value: unknown): boolean => {
      if (artifactDescriptor(value)) return verifyDescriptor(value);
      return !value || typeof value !== 'object' || Object.values(value).every(nestedArtifactsValid);
    };
    let value: unknown = JSON.parse(content);
    const observeCase = (object: unknown): void => {
      if (!object || typeof object !== 'object') return;
      const row = object as Record<string, unknown>;
      if (typeof row.id === 'string' && Array.isArray(row.steps) && typeof row.expected_check_mode === 'string') nativeCase = row as unknown as CaseResultV1;
    };
    for (const key of locator.slice(1).split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'))) {
      if (!value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, key)) return;
      if (toolOriginal && artifactDescriptor(value) && !verifyDescriptor(value)) return;
      if (toolOriginal) observeCase(value);
      value = (value as Record<string, unknown>)[key];
    }
    if (value !== null && value !== '' && value !== undefined && (!toolOriginal || nestedArtifactsValid(value))) {
      if (toolOriginal) observeCase(value);
      return { ref: `${file}#${locator}`, value, ...(artifacts.size ? { artifacts: [...artifacts] } : {}),
        ...(nativeCase ? { nativeCase } : {}) };
    }
  } catch { /* An unresolved locator supplies no observation. */ }
}

function nativeStepCaptureFiles(projectRoot: string, check: CheckResult, caseId: string, observations: ReadonlyMap<string, HandoffReference>): string[] {
  const caseFile = (check.structured as { request_device_case_source?: { original?: string } } | undefined)?.request_device_case_source?.original;
  if (!caseFile || !check.affected_files?.includes(caseFile)) return [];
  const metadata = path.posix.join(path.posix.dirname(caseFile), 'device-test-run.meta.json');
  if (!check.affected_files.includes(metadata)
    || [caseFile, metadata].some(file => {
      const ref = observations.get(file);
      return !ref || !fileMatches(projectRoot, ref);
    })) return [];
  try {
    const original = path.resolve(projectRoot, caseFile);
    const actual = JSON.parse(fs.readFileSync(original, 'utf8')) as CaseResultV1;
    const { failure_dir: folder } = JSON.parse(fs.readFileSync(path.resolve(projectRoot, metadata), 'utf8')) as { failure_dir?: string };
    if (actual.id !== caseId || !Array.isArray(actual.steps) || !folder) return [];
    const captureDir = fs.realpathSync(path.resolve(projectRoot, folder));
    if (!isInsideProjectRoot(fs.realpathSync(path.dirname(original)), captureDir)) return [];
    // The native failure capture reports paths relative to its recorded capture directory.
    const anchor = path.join(captureDir, path.basename(original));
    return actual.steps.flatMap(step => step.device_session === true && step.outcome.status === 'failed'
      ? step.artifacts.flatMap(artifact => {
        if (!SCREEN_ARTIFACT_KINDS.has(artifact.kind)) return [];
        const resolved = resolveArtifact(anchor, artifact);
        if (!resolved.ok || artifact.bytes !== undefined && fs.statSync(resolved.absolutePath).size !== artifact.bytes) return [];
        const relative = path.relative(fs.realpathSync(projectRoot), resolved.absolutePath).replace(/\\/g, '/');
        return observations.get(relative)?.sha256 === resolved.sha256 ? [relative] : [];
      }) : []);
  } catch { return []; }
}

/** Only registered case originals and their actual native step captures belong to a case. */
function deviceCaseFiles(projectRoot: string, tool: WorkUnitToolObservation): Map<string, DeviceCaseFile> {
  const report = tool.evidence.find(ref => ref.path.endsWith('/script-report.json'));
  if (tool.operation !== 'testing' || !report || !fileMatches(projectRoot, report)) return new Map();
  const observations = new Map((tool.observations ?? []).map(ref => [ref.path, ref]));
  try {
    const { checks } = JSON.parse(fs.readFileSync(path.resolve(projectRoot, report.path), 'utf8')) as { checks?: CheckResult[] };
    return new Map((checks ?? []).flatMap(check => {
      const caseId = (check.structured as { request_device_case?: { tc_id?: string } } | undefined)?.request_device_case?.tc_id;
      if (check.id !== 'request_device_native') return [];
      const captures = caseId ? nativeStepCaptureFiles(projectRoot, check, caseId, observations) : [];
      const files = [...check.affected_files ?? [], ...captures];
      return files.map(file => [file, { caseId, status: check.status }] as const);
    }));
  } catch { return new Map(); }
}

function deviceScreenshots(tool: WorkUnitToolObservation, files: ReadonlyMap<string, DeviceCaseFile>): Map<string, DeviceScreenshot> {
  return new Map((tool.observations ?? []).flatMap(ref => {
    const caseId = files.get(ref.path)?.caseId;
    return caseId && /\.png$/iu.test(ref.path) ? [[ref.path, { ...ref, caseId }] as const] : [];
  }));
}

/** A screenshot belongs to the case that actually emitted it in this device tool return. */
export function workUnitDeviceScreenshots(projectRoot: string, tool: WorkUnitToolObservation): Map<string, DeviceScreenshot> {
  return deviceScreenshots(tool, deviceCaseFiles(projectRoot, tool));
}

/** Read only the originals of the case conclusions the provider could actually establish. */
function deviceCaseOriginals(observed: ReadonlySet<string>, files: ReadonlyMap<string, DeviceCaseFile>, includeFailure: boolean): Set<string> {
  return new Set([...observed].filter(file => {
    const status = files.get(file)?.status;
    return status === 'PASS' || includeFailure && status === 'FAIL';
  }));
}

export interface WorkUnitAuthorityObservation {
  operation: 'ut' | 'testing';
  inputPath: string;
  caseId: string;
}

function nativeVerificationPassed(item: CaseResultV1, frameworkRoot: string): boolean {
  const schema = loadHylyreOutputSchema(frameworkRoot);
  if (!schema.ok || validateLiteSchema(item, { $ref: '#/$defs/caseResultV1', $defs: schema.schema.$defs }).length) return false;
  const reduced = reduceCase(item);
  return reduced.execution === 'completed' && reduced.verification === 'passed' && reduced.evidence === 'complete'
    && item.execution === reduced.execution && item.verification === reduced.verification && item.evidence === reduced.evidence;
}

/** Projects the authority input and case that the actual provider executed and the verifier cited. */
export function readWorkUnitAuthorityObservations(projectRoot: string, feature: string, runId: string,
  results: readonly WorkUnitEvidenceResult[]): WorkUnitAuthorityObservation[] {
  const run = loadGoalRunManifestFromRun(projectRoot, runId, { feature });
  const events = eventsForRun(path.resolve(projectRoot, run.report_dir));
  const toolFacts = readActualTools(projectRoot, events);
  const references = [...new Set(results.filter(item => item.status === 'satisfied').flatMap(item => item.evidence))];
  const frameworkRoot = resolveProbeFrameworkRoot(projectRoot);
  return [...toolFacts].flatMap(([id, { tool }]) => {
    if (!tool.successful || tool.operation === 'compile' || !tool.binding) return [];
    const subject = events.find(event => event.type === 'harness_start' && event.invoke_id === id)?.work_unit_subject;
    const reportFile = path.join(workUnitToolDir(projectRoot, feature, runId, tool.operation, id), 'script-report.json');
    const reportPath = path.relative(projectRoot, reportFile).replace(/\\/g, '/');
    if (!subject || !tool.evidence.some(item => item.path === reportPath)) return [];
    const { checks } = JSON.parse(fs.readFileSync(reportFile, 'utf8')) as { checks?: CheckResult[] };
    const originals = readableToolObservations(projectRoot, tool);
    const screenshots = workUnitDeviceScreenshots(projectRoot, tool);
    const cited = references.flatMap(ref => observationAt(projectRoot, ref, originals, true, screenshots) ?? []);
    const citingFiles = new Set(cited.map(item => item.ref.split('#')[0]));
    const nativeByFile = new Map<string, Set<string>>();
    if (tool.operation === 'testing') {
      for (const item of cited) {
        const file = item.ref.split('#')[0];
        const native = item.nativeCase;
        if (!native || !nativeVerificationPassed(native, frameworkRoot)) continue;
        const caseIds = nativeByFile.get(file) ?? new Set<string>();
        caseIds.add(native.id);
        nativeByFile.set(file, caseIds);
      }
    }
    return (checks ?? []).flatMap((check): WorkUnitAuthorityObservation[] => {
      if (check.status !== 'PASS') return [];
      if (tool.operation === 'testing' && check.id === 'request_device_native') {
        const record = check.structured as { request_device_case?: { tc_id?: string }; request_device_case_source?: { test_plan?: string; original?: string } } | undefined;
        const source = record?.request_device_case_source;
        const caseId = record?.request_device_case?.tc_id;
        if (typeof source?.test_plan !== 'string' || typeof caseId !== 'string' || typeof source.original !== 'string'
          || !originals.has(source.original) || !check.affected_files?.includes(source.original)) return [];
        const plan = subject.selection?.device_plan?.length ? path.posix.join(path.posix.dirname(reportPath), 'independent-test-plan.md') : subject.selection?.test_plan;
        if (!plan || path.resolve(projectRoot, plan) !== path.resolve(projectRoot, source.test_plan)) return [];
        const input = subject.inputs?.find(item => item.path === source.test_plan);
        if (!input || !tool.evidence.some(ref => ref.path === input.path && ref.sha256 === input.sha256)) return [];
        return nativeByFile.get(source.original)?.has(caseId) ? [{ operation: 'testing', inputPath: source.test_plan, caseId }] : [];
      }
      if (tool.operation !== 'ut' || check.id !== 'request_ut_native') return [];
      const targets = tool.binding?.targets ?? [];
      const sources = (check.structured as { request_ut_sources?: Array<{ file: string; cases: string[] }> })?.request_ut_sources;
      if (!Array.isArray(sources) || !check.affected_files?.some(file => citingFiles.has(file))) return [];
      return sources.flatMap(source => subject.tests?.includes(source.file) && targets.includes(source.file) && Array.isArray(source.cases)
        ? source.cases.map(caseId => ({ operation: 'ut', inputPath: source.file, caseId })) : []);
    });
  });
}

interface IndependentResult {
  expectation?: number;
  status?: WorkUnitEvidenceResult['status'];
  actual?: string;
  evidence?: string[];
  required_tools?: string[];
  author_action?: boolean;
  failed_assumptions?: string[];
  source_requirements?: string[];
}

interface IndependentMaterial {
  candidate_sha256?: string;
  required_operations?: WorkUnitToolObservation['operation'][];
  expectations?: WorkUnitExpectation[];
  expectation_numbers?: number[];
  selection?: true;
  author_unavailable?: Array<{ expectation: number; attempted: string; reason: string }>;
  tools?: WorkUnitToolObservation[];
  open_defects?: QualityDefect[];
  /** Indices of open_defects the author disputed with facts before this check. */
  disputed?: number[];
}

function parseIndependentResults(text: string): IndependentResult[] {
  const rows = readReplyObject(text).value?.results;
  return Array.isArray(rows) ? rows.filter(item => item && typeof item === 'object') : [];
}

export function selectedWorkUnitToolRows(value: unknown): Array<Record<string, unknown> & Pick<WorkUnitToolOperation, 'operation'>> {
  const rows = Array.isArray(value) ? value : [value];
  return rows.filter((row): row is Record<string, unknown> & Pick<WorkUnitToolOperation, 'operation'> =>
    row && typeof row === 'object' && !Array.isArray(row) && (row.operation === 'compile' || row.operation === 'ut' || row.operation === 'testing'));
}

interface WorkUnitJudgment {
  id: string;
  index: number;
  original: HandoffReference;
  output: string;
  material: IndependentMaterial;
  session: string;
  adapter: string;
  rebuiltFrom?: string;
}

function readWorkUnitJudgments(manifest: GoalRunManifest, events: readonly WorkUnitRunEvent[], runDir: string): WorkUnitJudgment[] {
  const authorSessions = new Set(events.filter(event => event.phase === 'work-unit-author').map(event => event.provider_session_id).filter(Boolean));
  const completedVerifiers = new Map<string, WorkUnitRunEvent>();
  const handled = new Set<string>();
  const judgments: WorkUnitJudgment[] = [];
  for (const [index, event] of events.entries()) {
    const id = event.invoke_id;
    if (!id) continue;
    if (event.type === 'agent_invoke_end' && event.phase === 'work-unit-verifier') completedVerifiers.set(id, event);
    if (event.type !== 'work_unit_evidence' || !event.candidate_sha256 || handled.has(id)
      || !event.original || !fileMatches(runDir, event.original)) continue;
    const end = completedVerifiers.get(id);
    const settled = events.find(item => item.type === 'agent_process_settled' && item.invoke_id === id);
    const verifierSession = end?.provider_session_id ?? settled?.provider_session_id;
    if (!end || !verifierSession || authorSessions.has(verifierSession)) continue;
    try {
      const issued = readExecutionRequestOriginal(runDir, id, [...events]);
      const saved = issued?.request.context.workInput?.material.segments.at(-1) as IndependentMaterial | undefined;
      if (!issued || issued.request.context.phase !== 'work-unit-verifier' || issued.request.write_boundary?.executionRole !== 'verifier'
        || issued.request.context.feature !== manifest.feature || issued.request.context.runId !== manifest.run_id
        || saved?.candidate_sha256 !== event.candidate_sha256 || !Array.isArray(saved.expectations)
        || !Array.isArray(saved.tools) || !Array.isArray(saved.required_operations)
        || issued.request.context.provider_session_id && authorSessions.has(issued.request.context.provider_session_id)
        || !handbackInvocationCompleted(runDir, issued, end, events)
        || !verifiedReadonlyReturn(runDir, issued, end, events)) continue;
      const output = fs.readFileSync(path.resolve(runDir, event.original.path), 'utf8');
      const issuedDirectory = path.resolve(runDir, path.dirname(issued.reference.path));
      if (path.resolve(runDir, event.original.path) !== path.join(issuedDirectory, 'construction-output.txt')) continue;
      const received = acceptedSessionReport(runDir, issued, events)?.report.details;
      const archive = path.join(issuedDirectory, 'design-result.json');
      const archived = received === undefined && fs.existsSync(archive) ? (JSON.parse(fs.readFileSync(archive, 'utf8')) as {
        outcome?: { ok?: boolean; invokeId?: string; output?: string };
      }).outcome : undefined;
      const terminal = received ?? (archived?.ok && archived.invokeId === id ? archived.output : undefined)
        ?? readInvokeFinalText('', path.join(issuedDirectory, 'agent-output.log'), issued.request.context.adapter);
      if (output !== terminal) continue;
      const context = issued.request.context;
      const startIndex = events.findIndex(item => item.type === 'agent_invoke_start' && item.invoke_id === id);
      const previous = startIndex > 0 ? events.slice(0, startIndex).reverse().find(item => item.type === 'agent_invoke_end'
        && item.phase === 'work-unit-verifier') : undefined;
      const failedResume = !context.provider_session_id && previous?.invoke_id && previous.status !== 'passed'
        && 'nativeSessionRebuildReason' in previous && previous.nativeSessionRebuildReason
        ? readExecutionRequestOriginal(runDir, previous.invoke_id, events)?.request.context : undefined;
      const rebuiltFrom = failedResume?.provider_session_id && failedResume.adapter === context.adapter && failedResume.adapterModel === context.adapterModel
        && failedResume.runId === context.runId && failedResume.feature === context.feature
        && stableStringify(failedResume.workInput?.material.segments.at(-1)) === stableStringify(saved) ? failedResume.provider_session_id : undefined;
      judgments.push({ id, index, original: event.original, output, material: saved, session: verifierSession, adapter: context.adapter,
        rebuiltFrom });
      handled.add(id);
    } catch { continue; }
  }
  return judgments;
}

function resolveWorkUnitCriteria(expectations: WorkUnitExpectation[], numbers: number[], sources: RequestSource[], judgments: WorkUnitJudgment[],
  applied: Set<string>, designCorrections: readonly ExpectationCorrection[], verifierSession?: string) {
  const { readExpectationCorrections, applyExpectationCorrections, expectationFromCorrection } = require('./independent-request-observations') as typeof import('./independent-request-observations');
  const correctedAt = new Map<number, number>();
  const changes = new Map(designCorrections.filter(item => numbers.includes(item.expectation)).map(item => [item.expectation, item]));
  const returns = judgments.map(judgment => {
    const { material, output, index, session, adapter, rebuiltFrom } = judgment;
    const supplied = material.expectation_numbers ?? numbers;
    const sameNumbers = stableStringify(numbers) === stableStringify(supplied);
    const prior = [...expectations];
    const reply = readReplyObject(output).value;
    const { changes: proposed, invalid } = readExpectationCorrections(reply?.corrections, sources, numbers);
    const sameBasis = sameNumbers && stableStringify(material.expectations) === stableStringify(prior);
    const canCorrect = sameBasis
      && (!verifierSession || !supportsProviderSessionResume(adapter) || session === verifierSession
        || rebuiltFrom === verifierSession);
    const revised = canCorrect ? applyExpectationCorrections(expectations, numbers, proposed, applied) : [];
    if (canCorrect && verifierSession && rebuiltFrom === verifierSession) verifierSession = session;
    for (const number of revised) {
      correctedAt.set(number, index);
      changes.set(number, proposed.find(item => item.expectation === number)!);
    }
    for (const item of proposed) {
      const at = numbers.indexOf(item.expectation);
      if (stableStringify(expectations[at]) !== stableStringify(expectationFromCorrection(prior[at], item))) invalid.add(item.expectation);
    }
    const selectedOperations = selectedWorkUnitToolRows(reply?.tools).map(tool => tool.operation);
    const awaitingFinal = material.selection === true && (revised.length > 0 || !!material.required_operations?.length || selectedOperations.length > 0);
    // Rows retain the exact criteria that were issued, except for a grounded correction on this same return.
    return { ...judgment, revised, invalid, sameBasis, awaitingFinal, selectedOperations, numbers: supplied, expectations: material.expectations!.map((item, at) =>
      sameNumbers && revised.includes(numbers[at]) ? expectations[at] : item) };
  });
  return { expectations, numbers, sources, verifierSession, correctedAt, corrections: [...changes.values()], judgments: returns };
}

function readActualResults(projectRoot: string, events: readonly WorkUnitRunEvent[], criteria: ReturnType<typeof resolveWorkUnitCriteria>,
  currentCandidate: ReturnType<typeof readCandidate>): { results: WorkUnitEvidenceResult[]; missingOperations: string[]; verificationComplete: boolean;
    qualityDefects: QualityDefect[]; qualitySuggestions: string[] } {
  const openDefects = new Map<string, QualityDefect>();
  const closedOn = new Map<string, string | undefined>();
  const suggestions = new Set<string>();
  const { sha256: candidate, files } = currentCandidate;
  const results = new Map<number, { result: WorkUnitEvidenceResult; observations: EvidenceObservation[]; observedAt: number;
    superseded?: boolean; failedSource?: boolean; candidate?: string; provisionalSelection?: number }>();
  const { numbers, expectations, correctedAt } = criteria;
  const corrections = new Map(criteria.corrections.map(item => [item.expectation, item]));
  const actualTools = readActualTools(projectRoot, events);
  const caseFiles = new Map<number, Map<string, DeviceCaseFile>>();
  const successfulOperations = new Set<WorkUnitToolObservation['operation']>();
  const observedOperations = new Set<WorkUnitToolObservation['operation']>();
  const currentJudgments = criteria.judgments.filter(judgment => judgment.material.candidate_sha256 === candidate);
  const selectedNumbers = new Set(currentJudgments.filter(judgment => judgment.awaitingFinal).flatMap(judgment => judgment.numbers));
  const requiredOperations = (currentJudgments.at(-1) ?? criteria.judgments.at(-1))?.material.required_operations ?? [];
  const selections = new Map<number, { index: number; finalized: boolean; operations: WorkUnitToolOperation['operation'][] }>();
  for (const { index, original, material, output, invalid, sameBasis, awaitingFinal, selectedOperations, numbers: supplied, expectations: issued } of criteria.judgments) {
    const judgingCurrentCandidate = material.candidate_sha256 === candidate;
    if (judgingCurrentCandidate && material.selection) {
      for (const number of supplied) {
        const prior = selections.get(number);
        if (awaitingFinal) selections.set(number, {
          index: prior && !prior.finalized ? prior.index : index, finalized: false, operations: selectedOperations,
        });
        else if (prior) prior.operations = [];
      }
    }
    const response = parseIndependentResults(output);
    const quality = parseQualityReview(output);
    if (quality) {
      // Only the verifier closes a defect, re-checked against its original close condition on a later candidate.
      // Each offered claim stays open until the verifier closes its index; new claims always join (plan 0dad87e7 实施记录).
      const offered = Array.isArray(material.open_defects) ? material.open_defects : [];
      const disputed = new Set(Array.isArray(material.disputed) ? material.disputed : []);
      const account = accountOffered(offered, quality);
      for (const index of account.closed) {
        closedOn.set(qualityKey(offered[index]), material.candidate_sha256);
        openDefects.delete(qualityKey(offered[index]));
      }
      // A dispute the verifier keeps open without new facts is held: open and reported, not sent back to the author.
      for (const [index, offeredClaim] of offered.entries()) {
        const facts = account.open.get(index);
        const known = openDefects.get(qualityKey(offeredClaim));
        if (!known || account.closed.includes(index) || !facts && !disputed.has(index)) continue;
        const { held: _held, reply: _reply, ...claim } = known;
        openDefects.set(qualityKey(claim), facts ? { ...claim, reply: facts } : { ...claim, held: true });
      }
      // The identical claim raised again on the candidate it was closed on stays closed; a different candidate can bring it back.
      for (const defect of account.added) if (!openDefects.has(qualityKey(defect))
        && closedOn.get(qualityKey(defect)) !== material.candidate_sha256) openDefects.set(qualityKey(defect), defect);
      for (const suggestion of quality.suggestions) suggestions.add(suggestion);
    }
    const tools = new Map(material.tools!.flatMap(item => {
      const fact = actualTools.get(item.invoke_id);
      if (!fact || fact.index >= index || fact.candidate !== material.candidate_sha256) return [];
      if (stableStringify(item) !== stableStringify(fact.tool)) return [];
      if (judgingCurrentCandidate || !selectedNumbers.size) {
        if (fact.tool.successful) successfulOperations.add(fact.tool.operation);
        if (fact.tool.successful || fact.tool.conclusive_failure) observedOperations.add(fact.tool.operation);
      }
      return [[item.invoke_id, fact] as const];
    }));
    const occurrences = new Map<number, number>();
    for (const row of response) if (typeof row.expectation === 'number') occurrences.set(row.expectation, (occurrences.get(row.expectation) ?? 0) + 1);
    for (const row of response) {
      if (typeof row.expectation !== 'number' || occurrences.get(row.expectation) !== 1
        || typeof row.actual !== 'string' || !row.actual.trim() || !Array.isArray(row.evidence)) continue;
      // Older results use their original local positions. New requests carry the request-wide number explicitly.
      const number = material.expectation_numbers ? row.expectation : supplied[row.expectation];
      const at = supplied.indexOf(number);
      const expectation = issued[at];
      const current = expectations[numbers.indexOf(number)];
      if (invalid.has(number) || !expectation || !current) continue;
      const superseded = index < (correctedAt.get(number) ?? -1);
      if (superseded) {
        if (!sameBasis || row.status !== 'counterexample' || material.candidate_sha256 !== candidate) continue;
        // A correction can retire a counterexample when the original failure was confined to discarded model assumptions.
        const failed = row.failed_assumptions;
        if (Array.isArray(failed) && failed.length && failed.every(item => expectation.model_assumptions?.includes(item)
          && !current.model_assumptions?.includes(item))) continue;
      } else if (expectationKey(expectation) !== expectationKey(current)) continue;
      const prior = results.get(number);
      const selection = selections.get(number);
      if (judgingCurrentCandidate && !awaitingFinal && selection
        && (row.status === 'satisfied' || row.status === 'counterexample' || row.status === 'missing_evidence')) selection.finalized = true;
      if (awaitingFinal && row.status === 'satisfied' && prior?.result.status === 'satisfied'
        && prior.candidate === material.candidate_sha256 && prior.provisionalSelection === undefined) continue;
      const named = Array.isArray(row.required_tools) ? row.required_tools : [];
      const canUseSource = material.candidate_sha256 === candidate && named.every(id => tools.get(id)?.tool.operation === 'compile');
      const eligibleTools = [...tools].filter(([id, { tool }]) => (!named.length || named.includes(id)) && tool.operation !== 'compile'
        && (tool.successful || tool.operation === 'testing' && tool.executed || tool.conclusive_failure && row.status === 'counterexample'));
      const toolOriginals = eligibleTools.map(([, fact]) => {
        const cases = caseFiles.get(fact.index) ?? deviceCaseFiles(projectRoot, fact.tool);
        caseFiles.set(fact.index, cases);
        const originals = readableToolObservations(projectRoot, fact.tool);
        return { fact,
          files: fact.tool.operation === 'testing' && !fact.tool.successful && !(fact.tool.conclusive_failure && row.status === 'counterexample')
            ? deviceCaseOriginals(originals, cases, row.status === 'counterexample') : originals,
          screenshots: deviceScreenshots(fact.tool, cases) };
      });
      const observationsByReference = row.evidence.map(reference => {
        if (typeof reference !== 'string') return [];
        const related = toolOriginals.flatMap(({ fact, files: originals, screenshots }) => {
          // A satisfied claim from a failed device run may cite only a case whose own steps and native assertions passed.
          const found = observationAt(projectRoot, reference, originals, true, screenshots);
          return found ? [{ ...found, index: fact.index }] : [];
        });
        if (related.length || !canUseSource) return related;
        const source = observationAt(projectRoot, reference, files);
        return source ? [{ ...source, index: -1 }] : [];
      });
      const observed = observationsByReference.flat();
      const observedAt = Math.max(-1, ...observed.map(item => item.index));
      const observations = [...new Map(observed.map(({ ref, value }) => [ref, { ref, value }])).values()]
        .sort((left, right) => left.ref.localeCompare(right.ref));
      const missingToolObservations = row.status === 'satisfied' ? [...new Set(named)].filter(id => {
        const fact = tools.get(id);
        return fact && fact.tool.operation !== 'compile' && !observed.some(item => item.index === fact.index);
      }) : [];
      const explicit = observed.length > 0 && named.every(ref => tools.has(ref)) && !missingToolObservations.length;
      // Only this candidate's verdict can settle its selected promise, even when another candidate's tool original still reads back.
      if (!judgingCurrentCandidate && selectedNumbers.has(number) && !(explicit && row.status === 'counterexample')) continue;
      const scopedAuthorDecision = typeof row.author_action === 'boolean' && material.author_unavailable?.some(note => note.expectation === number);
      const confirmed = row.source_requirements;
      const reinterpreted = prior?.superseded && !prior.failedSource && corrections.get(number)?.misread_condition
        && current.source_requirements?.length && Array.isArray(confirmed) && current.source_requirements.every(requirement => confirmed.includes(requirement));
      const facts = (items: EvidenceObservation[]) => stableStringify([...new Set(items.map(item => stableStringify(item.value)))].sort());
      const freshObservation = prior && observedAt > prior.observedAt && facts(observations) !== facts(prior.observations);
      const unreadHints = row.evidence.filter((reference, at) => !observationsByReference[at].length).map(String);
      const actual = unreadHints.length ? `${row.actual}\n（未读回的辅助引用，仅作提示：${unreadHints.join('；')}）` : row.actual;
      if (explicit && row.status === 'counterexample') {
        if (prior && !scopedAuthorDecision && stableStringify(prior.observations) === stableStringify(observations)) continue;
        if (prior?.result.status === 'satisfied' && observedAt < prior.observedAt) continue;
      } else if (!(explicit && row.status === 'satisfied' && (prior?.result.status !== 'counterexample' || freshObservation || reinterpreted))) {
        // An unproven claim keeps its own readback problem as missing evidence.
        const unread = [...unreadHints, ...named.filter(ref => !tools.has(ref)).map(ref => `调用 ${ref}`)];
        const claimed = row.status === 'counterexample';
        const missingDetail = missingToolObservations.length
          ? `必需工具调用缺可定位且可复核的当前原件：${missingToolObservations.join('；')}`
          : '缺可定位且可复核的当前候选业务观察';
        const replacesProvisional = !material.selection && row.status === 'missing_evidence' && judgingCurrentCandidate
          && prior?.candidate === candidate && prior.provisionalSelection !== undefined && prior.provisionalSelection === selection?.index;
        if (!prior || prior.result.status === 'missing_evidence' || replacesProvisional) results.set(number, { observedAt: -1, observations: [], result: {
          ...missingEvidence(current, row.status === 'missing_evidence' ? row.actual
            : claimed ? `${row.actual}\n原件定位未能读回：${unread.join('；') || '未给出原件'}` : missingDetail),
          ...(row.status === 'missing_evidence' && row.author_action === true ? { author_action: true } : {}),
        } });
        continue;
      }
      if (row.status === 'satisfied' || row.status === 'counterexample') results.set(number, { observations,
        candidate: material.candidate_sha256,
        provisionalSelection: row.status === 'satisfied' && awaitingFinal && judgingCurrentCandidate ? selection?.index : undefined,
        superseded, failedSource: row.status === 'counterexample' && Array.isArray(row.source_requirements)
          && !!expectation.source_requirements?.some(item => row.source_requirements?.includes(item)),
        observedAt: Math.max(observedAt, prior?.observedAt ?? -1), result: {
        expectation: current, status: row.status, actual,
        ...(row.status === 'counterexample' && scopedAuthorDecision ? { author_action: row.author_action } : {}),
        evidence: [original.path, ...new Set(observed.flatMap(item => [item.ref, ...item.artifacts ?? []]))],
      } });
    }
  }
  const outcomes = expectations.map((expectation, at) => {
    const number = numbers[at];
    const entry = results.get(number);
    const selection = selections.get(number);
    const pending = selection && !selection.finalized && entry?.provisionalSelection === selection.index;
    const result = pending ? missingEvidence(expectation, '已选取核验操作，缺同一候选的独立终判')
      : entry?.result ?? missingEvidence(expectation, '缺当前候选的独立验收原件');
    return { ...result, expectation_number: number };
  });
  const pendingOperations = [...selections.values()].filter(selection => !selection.finalized).flatMap(selection => selection.operations);
  const operations = [...new Set([...requiredOperations, ...pendingOperations])];
  return { results: outcomes, qualityDefects: [...openDefects.values()], qualitySuggestions: [...suggestions],
    missingOperations: operations.filter(operation => !successfulOperations.has(operation)),
    verificationComplete: outcomes.length > 0 && outcomes.every(result => result.status !== 'missing_evidence')
      && operations.every(operation => observedOperations.has(operation)) };
}

export function readWorkUnitOwnedRuns(projectRoot: string, original: InitialDesignGoalManifest): ReadonlyMap<string, string> {
  const scoped = readOriginalDeliveryRuns(projectRoot, original).filter(run => !isInitialDesignManifest(run.manifest));
  scoped.sort((left, right) => String(left.manifest.created_at).localeCompare(String(right.manifest.created_at))
    || left.manifest.run_id.localeCompare(right.manifest.run_id));
  return new Map(scoped.map(({ manifest }) => [manifest.feature, manifest.run_id]));
}

export function readCurrentWorkUnitOwnedRuns(projectRoot: string, feature: string): ReadonlyMap<string, string> | undefined {
  const runId = currentRunId(projectRoot, feature);
  if (!runId) return;
  const manifest = loadGoalRunManifestFromRun(projectRoot, runId, { feature });
  if (isInitialDesignManifest(manifest)) return readWorkUnitOwnedRuns(projectRoot, manifest);
}

function problemFor(result: WorkUnitEvidenceResult, owner = 'construction'): CurrentDispositionProblem[] {
  if (result.status === 'satisfied') return [];
  const { source_ref, initial_state, action, expected_result, close_condition } = result.expectation;
  return [{ phase: owner, id: result.status === 'counterexample' ? 'open_finding' : 'required_check_conclusion',
    action: result.status === 'counterexample' || result.author_action ? 'repair' : 'verify', affects: 'completion', severity: 'BLOCKER', owner,
    detail: `${source_ref}；初态 ${initial_state}；执行 ${action}；预期 ${expected_result}；实际 ${result.actual}；关闭条件 ${close_condition}`,
    evidence: result.evidence }];
}

/** An open read-through defect keeps the same completion reader incomplete, without a made-up expectation. */
export const HELD = '；作者有据不同意，独立方维持且未给新事实，留在报告、不再交回作者';
function qualityProblem(defect: QualityDefect): CurrentDispositionProblem {
  return { phase: 'construction', id: 'open_finding', action: 'repair', affects: 'completion', severity: 'BLOCKER', owner: 'construction',
    detail: `通读缺陷 ${defect.location}（${defect.consequence}）：${defect.counterexample}；关闭条件 ${defect.close_condition}${defect.held ? HELD : ''}`, evidence: defect.evidence };
}

function missingProblem(detail: string, owner = 'construction'): CurrentDispositionProblem {
  return { phase: owner, id: 'required_check_conclusion', action: 'verify', affects: 'completion', severity: 'BLOCKER', owner, detail };
}

function currentRunId(projectRoot: string, feature: string): string | undefined {
  const { deliveryCycleView, supersededRunIds } = require('./goal-run-creation') as typeof import('./goal-run-creation');
  const runs = classifyGoalRunsDir(featureFilePath(projectRoot, feature, 'goal-runs'));
  if (!runs.runs.length) return undefined;
  const superseded = supersededRunIds(deliveryCycleView(projectRoot, feature).siblings, false);
  return runs.runs.filter(id => !superseded.has(id)).at(-1);
}

/** Evidence input for the formal assembly evaluator, which contributes the remaining root conditions. */
export function readWorkUnitConstructionEvidence(projectRoot: string, feature: string, runId?: string): WorkUnitConstructionEvidence | undefined {
  runId ??= currentRunId(projectRoot, feature);
  if (!runId) return undefined;
  const runDirectory = featureFilePath(projectRoot, feature, `goal-runs/${runId}`);
  const manifestFile = path.join(runDirectory, 'manifest.json');
  if (!fs.existsSync(manifestFile)) return undefined;
  const inputEvents = loadEventsJsonlStrict(path.join(runDirectory, 'events.jsonl'));
  const events: WorkUnitRunEvent[] = filterAuthoritativeEvents(inputEvents.events);
  const start = events.find(event => event.type === 'work_unit_start');
  const started = !!start;
  if (!started) {
    const raw: GoalRunManifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    if (!isInitialDesignManifest(raw) || !enumerateCanonicalChangeUnits(projectRoot, feature).length) return undefined;
  }
  if (inputEvents.corruptLines.length) throw new Error('当前 run 的原始事件不可读取');
  const manifest = loadGoalRunManifestFromRun(projectRoot, runId, { feature });
  const origin = originalDeliveryForManifest(projectRoot, manifest);
  const problems: CurrentDispositionProblem[] = [];
  let candidate: string | undefined;
  let results: WorkUnitEvidenceResult[] = [];
  let verificationComplete = false;
  let parent = false;
  let childRuns: ReadonlyMap<string, string> | undefined;
  let combinationResults: WorkUnitEvidenceResult[] | undefined;
  let quality: Pick<WorkUnitCompletion, 'qualityDefects' | 'qualitySuggestions'> = {};

  if (isInitialDesignManifest(manifest) && origin) {
    const { expectations, owners, units } = rootInputs(projectRoot, origin);
    if (units.length) {
      parent = true;
      const { deriveChangeUnitReadySet } = require('./change-unit-ready-set') as typeof import('./change-unit-ready-set');
      childRuns = readWorkUnitOwnedRuns(projectRoot, origin);
      const ready = deriveChangeUnitReadySet(projectRoot, feature, { completion: { ownedRuns: childRuns } });
      const children = new Map(ready.units.map(unit => [unit.changeUnit.change_unit_id, unit.completion.workUnit]));
      if (!expectations.length) problems.push(missingProblem('缺原始用户来源的独立可观察预期', 'component-design'));
      for (const unit of ready.units) {
        const child = unit.completion.workUnit;
        const id = unit.changeUnit.change_unit_id;
        if (!child?.completionEligible) {
          problems.push(...(child?.completionBlocking.length ? child.completionBlocking : [missingProblem(
            `CU ${id} 尚无当前候选完成证据${unit.completion.reasons.length ? `：${unit.completion.reasons.join('；')}` : ''}`, id)]));
        }
        for (const blocker of unit.blockers) if (blocker.id !== 'change_unit_completion_incomplete') {
          problems.push(missingProblem(`CU ${id}：${blocker.message}`, id));
        }
      }
      const rootExpectations = expectations.filter((_item, index) => owners.get(index) === 'combination');
      if (started && rootExpectations.length) {
        try {
        const current = readCandidate(projectRoot, feature, runId);
        candidate = current.sha256;
        const observed = readActualResults(projectRoot, events, readWorkUnitExpectations(projectRoot, feature, runId), current);
          results = observed.results;
          combinationResults = observed.results;
          verificationComplete = observed.verificationComplete;
          problems.push(...observed.missingOperations.map(operation => missingProblem(`缺当前候选的 ${operation} 实际检查`, 'component-closure')));
        } catch (error) { problems.push(missingProblem(String(error), 'component-closure')); }
      }
      results = expectations.map((expectation, index) => {
        const owner = owners.get(index);
        if (owner && typeof owner !== 'string' && children.has(owner.change_unit_id)) {
          const result = children.get(owner.change_unit_id)?.workUnitResults.find(item => item.expectation_number === index)
            ?? missingEvidence(expectation, `CU ${owner.change_unit_id} 缺同一承诺的当前验收证据`);
          if (!children.get(owner.change_unit_id)?.completionBlocking.length) problems.push(...problemFor(result, owner.change_unit_id));
          return result;
        }
        const combined = owner === 'combination';
        const result = results.find(item => item.expectation_number === index)
          ?? missingEvidence(expectation, combined ? '跨 CU 组合结果尚无实证' : '承诺尚无负责的正式 CU，交回原设计责任方');
        problems.push(...problemFor(result, combined ? 'component-closure' : 'component-design'));
        return result;
      });
      verificationComplete = verificationComplete && results.every(item => item.status !== 'missing_evidence');
    } else if (!started) return undefined;
  } else if (!started) return undefined;

  if (start?.completion_target === 'direct') {
    try {
      candidate = captureWorkUnitCandidate(projectRoot, feature, runId);
      const tools = [...readActualTools(projectRoot, events).values()].filter(fact => fact.candidate === candidate).map(fact => fact.tool);
      const applicable = start.required_operations?.length ? start.required_operations : ['compile'];
      verificationComplete = true;
      for (const operation of applicable) {
        const current = tools.filter(tool => tool.operation === operation).at(-1);
        if (!current?.successful) problems.push(missingProblem(current?.detail ?? `缺当前候选的 ${operation} 实际检查`));
        if (!current?.successful && !current?.conclusive_failure) verificationComplete = false;
      }
    } catch (error) { problems.push(missingProblem(String(error))); }
  } else if (!parent) {
    const inputs = readWorkUnitExpectations(projectRoot, feature, runId);
    for (const detail of inputs.missing) problems.push(missingProblem(detail));
    try {
      const current = readCandidate(projectRoot, feature, runId);
      candidate = current.sha256;
      const observed = readActualResults(projectRoot, events, inputs, current);
      results = observed.results;
      quality = { qualityDefects: observed.qualityDefects, qualitySuggestions: observed.qualitySuggestions };
      problems.push(...observed.qualityDefects.map(qualityProblem));
      verificationComplete = observed.verificationComplete;
      problems.push(...observed.missingOperations.map(operation => missingProblem(`缺当前候选的 ${operation} 实际检查`)));
    } catch (error) {
      results = inputs.expectations.map(item => missingEvidence(item, String(error)));
      if (!results.length) problems.push(missingProblem(String(error)));
    }
    problems.push(...results.flatMap(result => problemFor(result)));
  }
  const writeConflicts = phaseWriteConflictProblems(projectRoot, events, { feature, runId });
  problems.push(...writeConflicts);
  return { ...resolveCurrentDisposition({ endpoint: 'feature-completion', phases: [], additionalProblems: problems }), runId,
    ...(candidate ? { candidateSha256: candidate } : {}), ...(childRuns ? { childRuns } : {}),
    ...(combinationResults ? { combinationResults } : {}), ...quality, workUnitResults: results,
    verificationComplete: verificationComplete && writeConflicts.length === 0 };
}

/** The common delivery outcome joins current observations and the formal component assembly, when applicable. */
export function readWorkUnitCompletion(projectRoot: string, feature: string, runId?: string): WorkUnitCompletion | undefined {
  const evidence = readWorkUnitConstructionEvidence(projectRoot, feature, runId);
  if (!evidence) return;
  const { childRuns, combinationResults: _combinationResults, ...current } = evidence;
  if (!childRuns || !current.completionEligible) return current;
  const { evaluateComponentClosure } = require('./component-closure-validator') as typeof import('./component-closure-validator');
  try {
    const closure = evaluateComponentClosure(projectRoot, feature, { constructionEvidence: evidence });
    return { ...current, ...closure.currentDisposition };
  } catch (error) {
    return { ...current, ...resolveCurrentDisposition({ endpoint: 'feature-completion', phases: [], additionalProblems: [
      ...current.problems, missingProblem(`正式组装无法核验：${String(error)}`, 'component-closure'),
    ] }) };
  }
}
