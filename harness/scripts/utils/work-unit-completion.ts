import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { featureFilePath, loadFrameworkConfig, relFeaturesDir, resolveFeatureArtifact } from '../../config';
import { resolveProbeFrameworkRoot } from '../../repo-layout';
import { readInvokeFinalText } from './agent-invoke';
import { type CurrentDisposition, type CurrentDispositionProblem, resolveCurrentDisposition } from './check-disposition';
import { type ChangeUnitArtifact, blueprintRefAddress } from './change-unit-model';
import { asChangeUnitArtifact, enumerateCanonicalChangeUnits, inspectDerivedFeatureBinding, loadCanonicalChangeUnit } from './change-unit-path';
import { originalDeliveryForManifest, readOriginalDeliveryRuns } from './delivery-origin';
import { tryParseCuFeatureId } from './feature-identity';
import { classifyGoalRunsDir } from './fidelity-shared';
import { isInitialDesignManifest, loadGoalRunManifestFromRun, type GoalRunManifest, type InitialDesignGoalManifest } from './goal-manifest';
import { filterAuthoritativeEvents, loadEventsJsonlStrict, type GoalRunEvent } from './goal-runner-phase';
import { capturePhaseInvocationSnapshot, phaseWriteConflictProblems } from './phase-write-boundary';
import { isInsideProjectRoot } from './project-relative-path';
import { acceptedSessionReport, handbackInvocationCompleted, readExecutionRequestOriginal, verifiedReadonlyReturn, type HandoffReference } from './session-execution-handoff';
import { stableStringify } from './phase-evidence-manifest';
import { workUnitToolCurrent, workUnitToolRoot, type WorkUnitToolObservation } from './work-unit-tools';
import { resolveArtifact, SCREEN_ARTIFACT_KINDS } from './hylyre-artifact-resolution';
import { reduceCase } from './hylyre-crossrow-verifier';
import { loadHylyreOutputSchema } from './hylyre-contract-schema';
import { validateLiteSchema } from './lite-json-schema';
import type { ArtifactRefV1, CaseResultV1 } from './hylyre-result-protocol';
import type { CheckResult } from './types';

export interface WorkUnitExpectation {
  source_ref: string;
  initial_state: string;
  action: string;
  expected_result: string;
  close_condition: string;
}

export interface WorkUnitEvidenceResult {
  expectation: WorkUnitExpectation;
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
  work_unit_subject?: { tests?: string[]; inputs?: HandoffReference[]; selection?: { test_plan?: string; device_plan?: string } };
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
  return JSON.stringify([item.source_ref, item.initial_state, item.action, item.expected_result, item.close_condition]);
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
  function include(current: ChangeUnitArtifact): void {
    if (visited.has(current.change_unit_id)) return;
    visited.add(current.change_unit_id);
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
  const { component_blueprint_ref: _parent, revision: _revision, design_refs, touches, ...contract } = unit;
  const binding = JSON.stringify({ ...contract, design_refs: design_refs.map(blueprintRefAddress), touches: touches.map(touch => ({
    owner: touch.owner, design_ref: blueprintRefAddress(touch.design_ref), write_refs: touch.write_refs,
  })) });
  return { paths: [...paths], binding };
}

/** Hash product bytes and test inputs the actual unit can change. The built/install object remains in tool evidence. */
function singleRequestProductRoots(projectRoot: string): string[] | undefined {
  const layers = (loadFrameworkConfig(projectRoot).architecture?.outer_layers ?? []).map(layer => layer.id);
  if (layers.some(layer => fs.existsSync(path.resolve(projectRoot, layer)))) return [
    ...layers, 'framework.config.json', 'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock',
    'tsconfig.json', 'jsconfig.json', 'AppScope', 'build-profile.json5', 'hvigorfile.ts', 'hvigorfile.js', 'hvigor',
    'oh-package.json5', 'oh-package-lock.json5',
  ];
  const git = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--'], {
    cwd: projectRoot, windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  return git.status === 0 ? git.stdout.split('\0').filter(Boolean) : undefined;
}

function readCandidate(projectRoot: string, feature: string, runId: string) {
  const unit = candidateInputs(projectRoot, feature);
  const featureDirectory = path.relative(projectRoot, featureFilePath(projectRoot, feature, '')).replace(/\\/g, '/');
  const featuresDirectory = relFeaturesDir(projectRoot).replace(/\\/g, '/');
  const testInputDirs = ['testing', 'device-testing', 'ut'].map(dir => `${featureDirectory}/${dir}`);
  const generatedTestReport = resolveFeatureArtifact(projectRoot, feature, 'test-report.md').actualPath;
  const runtimeExcluded = ['framework', 'framework.local.json', '.codex', '.cursor', '.claude', '.maison', generatedTestReport,
    '.hylyre', 'tmp_hypium', 'doc/app-snapshot-cache',
    ...testInputDirs.map(dir => `${dir}/trace.json`)];
  const runDir = featureFilePath(projectRoot, feature, `goal-runs/${runId}`);
  const observedFiles = eventsForRun(runDir).flatMap(event => {
    if (event.type !== 'phase_write_observed' || event.phase !== 'work-unit-author' || !('owned' in event) || !Array.isArray(event.owned)) return [];
    return event.owned.flatMap(row => typeof row?.path === 'string' ? [row.path] : []);
  }).filter(file => isInsideProjectRoot(projectRoot, path.resolve(projectRoot, file)));
  const productRoots = unit?.paths ?? singleRequestProductRoots(projectRoot);
  const roots = [...productRoots ?? [], ...testInputDirs, ...observedFiles];
  const snapshot = capturePhaseInvocationSnapshot({ projectRoot, protectedRoots: roots, executionRole: 'author' }, {
    wholeProject: !productRoots, runtimeExcluded, strictRead: true,
  });
  if (snapshot.failureReason) throw new Error(snapshot.failureReason);
  const entries = snapshot.entries.filter(entry => !(entry.path === featuresDirectory || entry.path.startsWith(featuresDirectory + '/'))
    || testInputDirs.some(dir => entry.path.startsWith(dir + '/')));
  return { sha256: sha256(JSON.stringify([unit?.binding, entries])), files: new Set(entries.filter(entry => entry.kind === 'file').map(entry => entry.path)) };
}

export function captureWorkUnitCandidate(projectRoot: string, feature: string, runId: string): string {
  return readCandidate(projectRoot, feature, runId).sha256;
}

function rootInputs(projectRoot: string, manifest: InitialDesignGoalManifest) {
  const { readIndependentRequestExpectations, readIndependentDesignComparison } = require('./independent-request-observations') as typeof import('./independent-request-observations');
  const expected = readIndependentRequestExpectations(projectRoot, manifest);
  const units = enumerateCanonicalChangeUnits(projectRoot, manifest.feature).map(item => asChangeUnitArtifact(item.changeUnit));
  const ownership = units.length && expected ? readIndependentDesignComparison(projectRoot, manifest)?.ownership : undefined;
  const owners = new Map<number, ExpectationOwner>();
  const repeated = new Set<number>();
  for (const item of ownership ?? []) {
    if (owners.has(item.expectation)) repeated.add(item.expectation);
    const owner = item.owner;
    owners.set(item.expectation, typeof owner === 'string' || units.some(unit => unit.change_unit_id === owner.change_unit_id)
      ? owner : 'unassigned');
  }
  for (const index of repeated) owners.set(index, 'unassigned');
  return { expectations: expected?.items ?? [], owners, units };
}

export function readWorkUnitExpectations(projectRoot: string, feature: string, runId: string): {
  expectations: WorkUnitExpectation[]; missing: string[]; root?: { feature: string; runId: string };
} {
  try {
    const manifest = loadGoalRunManifestFromRun(projectRoot, runId, { feature });
    const origin = originalDeliveryForManifest(projectRoot, manifest);
    const current = origin && rootInputs(projectRoot, origin);
    if (!origin || !current?.expectations.length) return { expectations: [], missing: ['缺原始用户来源的独立可观察预期'] };
    const identity = tryParseCuFeatureId(feature);
    const expectations = current.expectations.filter((_item, index) => {
      const owner = current.owners.get(index);
      if (identity) return owner && typeof owner !== 'string' && owner.change_unit_id === identity.changeUnitId;
      return !current.units.length || owner === 'combination';
    });
    return { expectations, missing: identity && !expectations.length ? ['正式 CU 缺其负责的独立预期归属'] : [], root: { feature: origin.feature, runId: origin.run_id } };
  } catch (error) {
    return { expectations: [], missing: [String(error)] };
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
    if (workUnitToolCurrent(projectRoot, frameworkRoot, tool)) tools.set(id, { tool, candidate, index });
  }
  return tools;
}

interface EvidenceObservation { ref: string; value: unknown; artifacts?: string[]; nativeCase?: CaseResultV1 }

function artifactDescriptor(value: unknown): value is ArtifactRefV1 {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.kind === 'string' && (SCREEN_ARTIFACT_KINDS.has(record.kind)
    || 'path' in record && 'sha256' in record);
}

function observationAt(projectRoot: string, ref: string, files: ReadonlySet<string>, toolOriginal = false): EvidenceObservation | undefined {
  const separator = ref.indexOf('#');
  if (separator < 1 || separator === ref.length - 1) return;
  const file = ref.slice(0, separator).replace(/\\/g, '/');
  const locator = ref.slice(separator + 1);
  if (!files.has(file)) return;
  try {
    const original = path.resolve(projectRoot, file);
    const content = fs.readFileSync(original, 'utf8');
    if (!locator.startsWith('/')) {
      if (toolOriginal && path.extname(file) === '.json') return;
      return content.includes(locator) && locator.trim() ? { ref: `${file}#${locator}`, value: locator } : undefined;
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
    const reportFile = path.join(workUnitToolRoot(projectRoot, runId), id, 'script-report.json');
    const reportPath = path.relative(projectRoot, reportFile).replace(/\\/g, '/');
    if (!subject || !tool.evidence.some(item => item.path === reportPath)) return [];
    const { checks } = JSON.parse(fs.readFileSync(reportFile, 'utf8')) as { checks?: CheckResult[] };
    const originals = new Set(tool.observations?.map(item => item.path));
    const cited = references.flatMap(ref => observationAt(projectRoot, ref, originals, true) ?? []);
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
        const plan = subject.selection?.device_plan ? path.posix.join(path.posix.dirname(reportPath), 'independent-test-plan.md') : subject.selection?.test_plan;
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
}

interface IndependentMaterial {
  candidate_sha256?: string;
  required_operations?: WorkUnitToolObservation['operation'][];
  expectations?: WorkUnitExpectation[];
  tools?: WorkUnitToolObservation[];
}

function parseIndependentResults(text: string): IndependentResult[] {
  try {
    const fenced = text.match(/^\s*\x60{3}(?:json)?\s*([\s\S]*?)\x60{3}\s*$/)?.[1];
    const rows = (JSON.parse(fenced ?? text) as { results?: unknown }).results;
    return Array.isArray(rows) ? rows.filter(item => item && typeof item === 'object') : [];
  } catch { return []; }
}

function readActualResults(projectRoot: string, manifest: GoalRunManifest, events: readonly WorkUnitRunEvent[], expectations: WorkUnitExpectation[],
  currentCandidate: ReturnType<typeof readCandidate>): { results: WorkUnitEvidenceResult[]; missingOperations: string[]; verificationComplete: boolean } {
  const runDir = path.resolve(projectRoot, manifest.report_dir);
  const { sha256: candidate, files } = currentCandidate;
  const results = new Map<string, { result: WorkUnitEvidenceResult; observations: EvidenceObservation[]; observedAt: number }>();
  const expected = new Set(expectations.map(expectationKey));
  const authorSessions = new Set(events.filter(event => event.phase === 'work-unit-author').map(event => event.provider_session_id).filter(Boolean));
  const completedVerifiers = new Map<string, WorkUnitRunEvent>();
  const handled = new Set<string>();
  const actualTools = readActualTools(projectRoot, events);
  const successfulOperations = new Set<WorkUnitToolObservation['operation']>();
  const observedOperations = new Set<WorkUnitToolObservation['operation']>();
  let requiredOperations: WorkUnitToolObservation['operation'][] = [];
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
    let material: IndependentMaterial;
    let response: IndependentResult[];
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
      response = parseIndependentResults(output);
      material = saved;
    } catch { continue; }
    handled.add(id);
    requiredOperations = material.required_operations!;
    const tools = new Map(material.tools!.flatMap(item => {
      const fact = actualTools.get(item.invoke_id);
      if (!fact || fact.index >= index || fact.candidate !== material.candidate_sha256) return [];
      if (stableStringify(item) !== stableStringify(fact.tool)) return [];
      if (fact.tool.successful) successfulOperations.add(fact.tool.operation);
      if (fact.tool.successful || fact.tool.conclusive_failure) observedOperations.add(fact.tool.operation);
      return [[item.invoke_id, fact] as const];
    }));
    const occurrences = new Map<number, number>();
    for (const row of response) if (typeof row.expectation === 'number') occurrences.set(row.expectation, (occurrences.get(row.expectation) ?? 0) + 1);
    for (const row of response) {
      if (typeof row.expectation !== 'number' || occurrences.get(row.expectation) !== 1
        || typeof row.actual !== 'string' || !row.actual.trim() || !Array.isArray(row.evidence)) continue;
      const expectation = material.expectations![row.expectation];
      if (!expectation) continue;
      const key = expectationKey(expectation);
      if (!expected.has(key)) continue;
      const prior = results.get(key);
      const named = Array.isArray(row.required_tools) ? row.required_tools : [];
      const canUseSource = material.candidate_sha256 === candidate && named.every(id => tools.get(id)?.tool.operation === 'compile');
      const eligibleTools = [...tools].filter(([id, { tool }]) => (!named.length || named.includes(id)) && tool.operation !== 'compile'
        && (tool.successful || row.status === 'counterexample' && tool.conclusive_failure));
      const observationsByReference = row.evidence.map(reference => {
        if (typeof reference !== 'string') return [];
        const related = eligibleTools.flatMap(([, fact]) => {
          const found = observationAt(projectRoot, reference, new Set(fact.tool.observations?.map(ref => ref.path) ?? []), true);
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
      const explicit = observed.length > 0 && observationsByReference.every(matches => matches.length > 0) && named.every(ref => tools.has(ref));
      if (explicit && row.status === 'counterexample') {
        if (prior && stableStringify(prior.observations) === stableStringify(observations)) continue;
        if (prior?.result.status === 'satisfied' && observedAt < prior.observedAt) continue;
      } else if (!(explicit && row.status === 'satisfied' && (prior?.result.status !== 'counterexample' || observedAt > prior.observedAt))) {
        if (!prior || prior.result.status === 'missing_evidence') results.set(key, { observedAt: -1, observations: [], result: {
          ...missingEvidence(expectation, row.status === 'missing_evidence' ? row.actual : '缺可定位且可复核的当前候选业务观察'),
          ...(row.status === 'missing_evidence' && row.author_action === true ? { author_action: true } : {}),
        } });
        continue;
      }
      if (row.status === 'satisfied' || row.status === 'counterexample') results.set(key, { observations,
        observedAt: Math.max(observedAt, prior?.observedAt ?? -1), result: {
        expectation, status: row.status, actual: row.actual,
        evidence: [event.original.path, ...new Set(observed.flatMap(item => [item.ref, ...item.artifacts ?? []]))],
      } });
    }
  }
  const outcomes = expectations.map(expectation => results.get(expectationKey(expectation))?.result
    ?? missingEvidence(expectation, '缺当前候选的独立验收原件'));
  return { results: outcomes, missingOperations: requiredOperations.filter(operation => !successfulOperations.has(operation)),
    verificationComplete: outcomes.length > 0 && outcomes.every(result => result.status !== 'missing_evidence')
      && requiredOperations.every(operation => observedOperations.has(operation)) };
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
          const observed = readActualResults(projectRoot, manifest, events, rootExpectations, current);
          results = observed.results;
          combinationResults = observed.results;
          verificationComplete = observed.verificationComplete;
          problems.push(...observed.missingOperations.map(operation => missingProblem(`缺当前候选的 ${operation} 实际检查`, 'component-closure')));
        } catch (error) { problems.push(missingProblem(String(error), 'component-closure')); }
      }
      results = expectations.map((expectation, index) => {
        const owner = owners.get(index);
        if (owner && typeof owner !== 'string' && children.has(owner.change_unit_id)) {
          const result = children.get(owner.change_unit_id)?.workUnitResults.find(item => expectationKey(item.expectation) === expectationKey(expectation))
            ?? missingEvidence(expectation, `CU ${owner.change_unit_id} 缺同一承诺的当前验收证据`);
          if (!children.get(owner.change_unit_id)?.completionBlocking.length) problems.push(...problemFor(result, owner.change_unit_id));
          return result;
        }
        const combined = owner === 'combination';
        const result = results.find(item => expectationKey(item.expectation) === expectationKey(expectation))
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
      const identity = tryParseCuFeatureId(feature);
      if (identity) {
        const loaded = loadCanonicalChangeUnit(projectRoot, identity.blueprintId, identity.changeUnitId);
        const unit = asChangeUnitArtifact(loaded.changeUnit);
        const binding = inspectDerivedFeatureBinding(projectRoot, identity.blueprintId, identity.changeUnitId, unit.component_id);
        if (binding.status === 'conflict') throw new Error(binding.reason);
        if (binding.status === 'matched' && (binding.ref.revision !== unit.revision || binding.ref.artifact_sha256 !== loaded.artifactSha256))
          throw new Error('CU 施工投影与当前正式 CU 的身份或修订失配');
      }
      const current = readCandidate(projectRoot, feature, runId);
      candidate = current.sha256;
      const observed = readActualResults(projectRoot, manifest, events, inputs.expectations, current);
      results = observed.results;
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
    ...(combinationResults ? { combinationResults } : {}), workUnitResults: results,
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
