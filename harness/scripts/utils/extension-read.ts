import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { clearFrameworkConfigCache, featuresDirPath, loadFrameworkConfig, relFeaturesDir } from '../../config';
import { checkCanonicalComponentBlueprint } from '../check-component-blueprint';
import { designRequestFiles, type PreparedDesignRequest } from './automatic-request';
import { isBlockingCheck, isRequiredCheckGap } from './check-disposition';
import { asRecord, asRecords, type BlueprintRecord } from './component-blueprint-model';
import { componentBlueprintPath } from './component-blueprint-path';
import { validateBlueprintReviewPublication } from './blueprint-host-seams';
import { readRequestRevision } from './content-impact';
import { currentScopeItems, resolveCurrentScopeSource } from './blueprint-requirement-traceability';
import { blueprintReviewPath } from './blueprint-review-materialization';
import { deriveChangeUnitFeatureId, enumerateCanonicalChangeUnits, loadCanonicalChangeUnit, type LoadedChangeUnit } from './change-unit-path';
import { retiredChangeUnitIds } from './component-closure-inputs';
import { currentOriginalDelivery, originalDeliveryForManifest, readOriginalDeliveryActivity, type DeliveryRunFacts } from './delivery-origin';
import { compactPublicationBound, describeDesignPublication, readPublicationCompletion, readPublicationRecord, readPublicationStatus,
  type DesignPublicationRequest } from './design-publication';
import { stableStringify } from './evidence-bytes';
import { inspectInstanceExtensions } from './extension-inspect';
import { classifyFeatureId, featureRelativePath } from './feature-identity';
import { isInitialDesignManifest, loadGoalRunManifestFromRun, type GoalRunManifest, type InitialDesignGoalManifest } from './goal-manifest';
import { loadAuthoritativeEvents, resolveEffectiveRunEnd, type GoalRunEvent } from './goal-runner-phase';
import { initialDesignRequestOptions, initialDesignVerificationOnly, projectInitialDesignDelivery } from './initial-design-delivery';
import { isInsideProjectRoot, realProjectPath } from './project-relative-path';
import { readProjectStructure } from './project-structure';
import { archiveOperationId, remoteBaseline } from './publication-archive';
import { publicationDraftFileIdentities } from './publication-artifacts';
import { askedItems, asksNothing, designIntentHasToken, isProductTarget, locatorLikes, requestStartFromReflog, requestTargetFingerprint, unquotedDesignText } from './request-intake';
import { readExecutionRequestOriginal, type SessionExecutionRequest } from './session-execution-handoff';
import { namedStepReportDir } from './standalone-report-dir';
import { authorChanges, parseQualityReview, qualityKey, readCurrentWorkUnitTools, readWorkUnitCompletion, readWorkUnitConstructionEvidence,
  type QualityDefect, type WorkUnitEvidenceResult } from './work-unit-completion';
import type { WorkUnitToolObservation } from './work-unit-tools';

/** Synchronous, read-only facts for installed extensions. Nothing here prepares, activates, locks, writes or dispatches. */
type Status = 'missing' | 'invalid' | 'stale' | 'unavailable';
type Issue = { code: string; message: string; path?: string };
export type ExtensionReadReply = { status: 'ok'; data: unknown } | { status: Status; reason: string; issues?: Issue[] };
type Query = Record<string, unknown> & { kind: string };
type FileRef = { path: string; sha256: string };

class ReadStop extends Error {
  constructor(readonly status: Status, message: string, readonly issues?: Issue[]) { super(message); }
}
function stop(status: Status, reason: string, issues?: Issue[]): never { throw new ReadStop(status, reason, issues); }
const detail = (error: unknown) => String((error as Error)?.message ?? error).split(/\r?\n/)[0];
const codeOf = (error: unknown) => (error as { code?: string })?.code;
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const present = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const textOrNull = (value: unknown) => present(value) ? value : null;
const refs = (rows: readonly FileRef[]) => rows.map(({ path: file, sha256 }) => ({ path: file, sha256 }));

/** One query's view of the originals it consumed; a differing re-read makes the answer stale. */
class Reading {
  private readonly held = new Map<string, string | null>();
  constructor(readonly root: string, readonly frameworkRoot: string) {}
  rel(file: string) { return path.relative(this.root, file).split(path.sep).join('/'); }
  private identity(file: string): string | null {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat) return null;
    return digest(stat.isDirectory() ? stableStringify(this.listing(file)) : fs.readFileSync(file));
  }
  private listing(dir: string): unknown[] {
    return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1).map(entry => {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) return [entry.name, this.listing(file)];
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      return [entry.name, stat?.size ?? null, stat?.mtimeMs ?? null];
    });
  }
  hold(file: string): string { if (!this.held.has(file)) this.held.set(file, this.identity(file)); return file; }
  json(file: string): unknown { return JSON.parse(fs.readFileSync(this.hold(file), 'utf8')); }
  changed(): string[] { return [...this.held].flatMap(([file, identity]) => this.identity(file) === identity ? [] : [this.rel(file)]); }
  /** Host locations never leave through a reason or a projected message. */
  public<T>(value: T): T {
    if (typeof value === 'string') {
      return [this.root, this.frameworkRoot].flatMap(root => [root, root.split(path.sep).join('/')])
        .reduce<string>((text, root) => text.split(root + path.sep).join('').split(root + '/').join('').split(root).join('.'), value) as T;
    }
    if (Array.isArray(value)) return value.map(item => this.public(item)) as T;
    return value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.public(item)])) as T : value;
  }
}

const FIELDS: Record<string, { required?: string[]; optional?: string[] }> = {
  extension: { required: ['plugin_id'] },
  feature: { required: ['feature'] },
  blueprint: { required: ['blueprint_id'] },
  requests: { optional: ['plugin_id', 'feature', 'locator', 'request_file', 'include_mismatched'] },
  delivery: { required: ['request_file'], optional: ['subject_id'] },
  activities: { optional: ['feature', 'run_id', 'request_file', 'report_file'] },
  interaction: { required: ['plugin_id', 'subject_ref', 'basis'], optional: ['request_file', 'operation_ref', 'operation_quote', 'question_ref', 'reply_ref', 'message_ref', 'message_quote'] },
};

function parseQuery(value: unknown): Query {
  const query = asRecord(value);
  const kind = Object.keys(FIELDS).find(name => name === query?.kind);
  if (!query || !kind) stop('invalid', '只读查询须是带已支持 kind 的对象。');
  const { required = [], optional = [] } = FIELDS[kind];
  const given = Object.keys(query).filter(key => key !== 'kind' && query[key] !== undefined);
  const has = (key: string) => given.includes(key);
  const valid = (key: string) => key === 'include_mismatched' ? typeof query[key] === 'boolean'
    : [...required, ...optional].includes(key) && present(query[key]) && !/[\0\r\n]/.test(query[key] as string);
  const wrong = [...given.filter(key => !valid(key)), ...required.filter(key => !has(key))];
  if (kind === 'requests' && !has('feature') && !has('locator') && !has('request_file')) wrong.push('feature|locator|request_file');
  if (kind === 'activities' && !['feature,run_id', 'report_file', 'request_file'].includes([...given].sort().join())) wrong.push('request_file|feature+run_id|report_file');
  if (kind === 'interaction') {
    const locating = query.basis === 'operation';
    if (locating ? has('request_file') || has('operation_ref') : has('request_file') === has('operation_ref')) wrong.push('request_file|operation_ref');
    if (has('operation_quote') && !locating) wrong.push('operation_quote');
    if (query.basis === 'reply' ? !has('question_ref') : !['origin', 'operation', 'statement'].includes(String(query.basis)) || has('question_ref') || has('reply_ref')) {
      wrong.push('basis|question_ref|reply_ref');
    }
    if (query.basis === 'statement' ? has('message_ref') === has('message_quote') : has('message_ref') || has('message_quote')) wrong.push('message_ref|message_quote');
  }
  if (wrong.length) stop('invalid', `查询字段缺失、多余或类型不符：${[...new Set(wrong)].join('、')}。`);
  return Object.fromEntries([['kind', kind], ...given.map(key => [key, query[key]])]) as Query;
}

// ---------------------------------------------------------------- extension, feature, blueprint

function readExtension(reading: Reading, query: Query) {
  const inspect = () => inspectInstanceExtensions(reading.root, reading.frameworkRoot, { ability: String(query.plugin_id), readonly: true });
  reading.hold(path.join(reading.root, 'framework.config.json'));
  const before = inspect();
  if (before.extensionRoot) reading.hold(path.resolve(reading.root, before.extensionRoot, String(query.plugin_id)));
  const { extensionRoot, manifest, installations, rows, findings, manifestErrors } = inspect();
  return reading.public({ extensionRoot, manifest, installations, rows, findings, manifestErrors });
}

function readFeature(reading: Reading, query: Query) {
  const feature = String(query.feature);
  let identity: ReturnType<typeof classifyFeatureId>;
  let dir: string;
  try {
    identity = classifyFeatureId(feature);
    const expected = `${relFeaturesDir(reading.root)}/${featureRelativePath(feature)}`;
    dir = reading.rel(realProjectPath(reading.root, expected, 'Feature'));
    if (dir !== expected) throw new Error('Feature 名称不是工程内的规范目录。');
  } catch (error) { return stop('invalid', detail(error)); }
  if (identity.kind !== 'cu') return { feature, kind: 'feature', dir, blueprint_id: null, change_unit_id: null, design_refs: [], blueprint_ref: null };
  let loaded: LoadedChangeUnit;
  try {
    reading.hold(path.join(reading.root, dir, 'change-unit.yaml'));
    loaded = loadCanonicalChangeUnit(reading.root, identity.blueprintId, identity.changeUnitId);
  } catch (error) { return stop(codeOf(error) === 'change_unit_missing' ? 'missing' : 'invalid', detail(error)); }
  return { feature, kind: 'cu', dir, blueprint_id: identity.blueprintId, change_unit_id: identity.changeUnitId,
    design_refs: loaded.changeUnit.design_refs ?? [], blueprint_ref: loaded.changeUnit.component_blueprint_ref ?? null };
}

type Located = { ref: string; where: string; provenance: unknown; design: boolean };
function blueprintReferences(blueprint: BlueprintRecord): { support: Located[]; conflicts: Located[] } {
  const support: Located[] = [];
  const conflicts: Located[] = [];
  const put = (list: Located[], ref: unknown, where: string, provenance: unknown = null, design = false) => {
    if (present(ref)) list.push({ ref: ref.trim(), where, provenance, design });
  };
  const own = (list: Located[], value: BlueprintRecord, where: string, design = false) =>
    put(list, asRecord(value.provenance)?.source_ref, where, value.provenance ?? null, design);
  const each = (value: unknown, where: string, id: string, visit: (item: BlueprintRecord, at: string) => void) =>
    asRecords(value).forEach((item, index) => visit(item, `${where}[${item[id] ?? index}]`));
  const cited = (item: BlueprintRecord, at: string) => put(support, item.source_ref ?? asRecord(item.provenance)?.source_ref, at, item.provenance ?? null);
  const design = (item: BlueprintRecord, at: string) => own(support, item, at, true);
  const discovery = asRecord(blueprint.discovery);
  const choices = asRecord(blueprint.decisions_and_gaps);
  own(support, blueprint, 'provenance');
  each(asRecord(discovery?.inputs)?.current_scope_items, 'discovery.inputs.current_scope_items', 'item_id', cited);
  each(discovery?.requirement_traceability, 'discovery.requirement_traceability', 'item_id', cited);
  each(blueprint.design_views, 'design_views', 'view_id', (view, at) => {
    each(view.nodes, `${at}.nodes`, 'node_id', design);
    asRecords(view.runtime_data_flows).forEach((flow, index) => design(flow, `${at}.runtime_data_flows[${index}]`));
  });
  each(blueprint.relations, 'relations', 'relation_id', design);
  each(choices?.decisions, 'decisions_and_gaps.decisions', 'decision_id', design);
  each(choices?.gaps, 'decisions_and_gaps.gaps', 'gap_id', design);
  each(blueprint.contracts, 'contracts', 'contract_id', design);
  asRecords(discovery?.conflicts).forEach((conflict, index) => {
    const at = `discovery.conflicts[${index}]`;
    own(conflicts, conflict, at);
    (Array.isArray(conflict.sources) ? conflict.sources : []).forEach((source, position) => {
      const record = asRecord(source);
      put(conflicts, record ? record.source_ref ?? asRecord(record.provenance)?.source_ref : source, `${at}.sources[${position}]`);
    });
  });
  return { support, conflicts };
}

function readBlueprint(reading: Reading, query: Query) {
  const id = String(query.blueprint_id);
  let checked: ReturnType<typeof checkCanonicalComponentBlueprint>;
  try {
    reading.hold(componentBlueprintPath(reading.root, id));
    checked = checkCanonicalComponentBlueprint(reading.root, id);
  } catch (error) { return stop(codeOf(error) === 'component_blueprint_missing' ? 'missing' : 'invalid', detail(error)); }
  const { blueprint } = checked;
  const issues: unknown[] = reading.public(checked.issues);
  let units: LoadedChangeUnit[] = [];
  try {
    const retired = retiredChangeUnitIds(reading.root, id);
    units = enumerateCanonicalChangeUnits(reading.root, id).filter(unit => !retired.has(String(unit.changeUnit.change_unit_id)));
  } catch (error) { issues.push({ id: 'change_units_unreadable', severity: 'BLOCKER', path: '$', message: reading.public(detail(error)) }); }
  const resolved = (ref: string) => {
    try {
      const { source_sha256 } = resolveCurrentScopeSource(reading.root, ref);
      reading.hold(path.resolve(reading.root, ref.split('#', 1)[0]));
      return { sha256: source_sha256.replace(/^sha256:/, '') };
    } catch (error) { return { sha256: null, issue: reading.public(detail(error)) }; }
  };
  const list = (rows: Located[]) => rows.map(({ ref, ...row }) => ({ path: ref, ...row, ...resolved(ref) }));
  const references = blueprintReferences(blueprint);
  const review = reading.hold(blueprintReviewPath(reading.root, id));
  const text = fs.existsSync(review) ? fs.readFileSync(review) : undefined;
  const reviewIssues = text ? reading.public(validateBlueprintReviewPublication(text.toString('utf8'), reading.root, id)) : [];
  return {
    canonical_path: reading.rel(checked.canonicalPath), blueprint,
    blueprint_ref: { artifact: 'component-blueprint@1', component_id: blueprint.component_id, blueprint_id: id, revision: blueprint.revision,
      source_fingerprint: blueprint.source_fingerprint, artifact_sha256: checked.artifactSha256, target: { kind: 'blueprint', id } },
    admitted: !checked.issues.some(issue => issue.severity === 'BLOCKER'), issues,
    projection: { status: !text ? 'missing' : reviewIssues.length ? 'stale' : 'valid', path: reading.rel(review), sha256: text ? digest(text) : null, issues: reviewIssues },
    units: units.map(({ canonicalPath, changeUnit }) => {
      reading.hold(canonicalPath);
      const unit = String(changeUnit.change_unit_id);
      return { id: unit, feature: deriveChangeUnitFeatureId(id, unit), design_refs: changeUnit.design_refs ?? [] };
    }),
    sources: currentScopeItems(blueprint).map(item => ({ item_id: String(item.item_id), path: String(item.source_ref), ...resolved(String(item.source_ref)),
      kind: item.kind, provenance: item.provenance ?? null, where: `discovery.inputs.current_scope_items[${item.item_id}]` })),
    support: list(references.support), conflicts: list(references.conflicts),
  };
}

// ---------------------------------------------------------------- requests

export interface RequestRow {
  request_file: string; subject_id: string; locator: string | null; design_target: string | null; origin_feature: string | null;
  origin_request: string | null; target_matches: boolean; output_root: string | null; plugin_id: string | null;
  recorded_document_sha256: string | null; match_reason: string; pending_operation_id: string | null; pending_unknown_reason: string | null;
}

/** A carrier of another phase is not a candidate; an unreadable one makes the enumeration itself unreliable. */
function requestCarrier(reading: Reading, file: string): BlueprintRecord | undefined {
  const doc = asRecord(reading.json(file));
  if (!doc) throw new Error('原请求不是有效对象。');
  return doc.phase === 'component-design' ? doc : undefined;
}

function publicationState(reading: Reading, requestFile: string): BlueprintRecord {
  const file = reading.hold(path.join(path.dirname(requestFile), 'publication.json'));
  const state = fs.existsSync(file) ? asRecord(reading.json(file)) : {};
  if (!state) throw new Error('记录不是有效对象');
  return state;
}

function requestRow(reading: Reading, file: string, doc: BlueprintRecord): RequestRow {
  const intent = asRecord(asRecord(doc.intake_context)?.design_intent);
  const external = asRecord(doc.external_source) ?? asRecord(intent?.source);
  const target = textOrNull(doc.design_target);
  let originFeature: string | null = null;
  if (present(doc.origin_request)) try {
    originFeature = textOrNull(asRecord(reading.json(realProjectPath(reading.root, doc.origin_request, '原 Goal')))?.feature);
  } catch { /* The missing original identity stays null; an exact delivery read reports it. */ }
  const targetSubject = () => {
    const id = target?.split('/').at(-3);
    try { return id && reading.rel(componentBlueprintPath(reading.root, id)) === target ? id : null; } catch { return null; }
  };
  const row: RequestRow = { request_file: reading.rel(file),
    subject_id: textOrNull(asRecord(asRecord(doc.blueprint)?.ref)?.blueprint_id) ?? textOrNull(intent?.blueprint_id) ?? targetSubject() ?? originFeature ?? '',
    locator: textOrNull(external?.locator), design_target: target, origin_feature: originFeature, origin_request: textOrNull(doc.origin_request),
    target_matches: false, output_root: null, plugin_id: textOrNull(external?.plugin_id), recorded_document_sha256: null,
    match_reason: '与所给条件不符', pending_operation_id: null, pending_unknown_reason: null };
  try {
    const state = publicationState(reading, file);
    row.output_root = textOrNull(state.output_root);
    row.recorded_document_sha256 = textOrNull(asRecord(asRecord(state.draft)?.document)?.sha256);
    if (state.pending !== undefined) {
      const payload = asRecord(asRecord(state.pending)?.payload);
      if (!payload) throw new Error('待办缺少原载荷');
      row.pending_operation_id = archiveOperationId(payload as never);
    }
  } catch (error) { row.pending_unknown_reason = `本单出版记录无法核实，外写待办未知：${reading.public(detail(error))}`; }
  return row;
}

function allRequests(reading: Reading): RequestRow[] {
  const problems: Issue[] = [];
  const files = designRequestFiles(reading.root, (dir, error) => problems.push({ code: 'request_root_unreadable', message: reading.public(detail(error)), path: reading.rel(dir) }));
  const rows = files.flatMap(file => {
    try { const doc = requestCarrier(reading, file); return doc ? [requestRow(reading, file, doc)] : []; }
    catch (error) { problems.push({ code: 'request_unreadable', message: reading.public(detail(error)), path: reading.rel(file) }); return []; }
  });
  if (problems.length) stop('unavailable', '有原请求无法读取，不能据此认定没有候选或外写待办。请先恢复所列位置。', problems);
  return rows;
}

function exactRequest(reading: Reading, requestFile: string): { file: string; doc: BlueprintRecord; row: RequestRow } {
  let file: string;
  try { file = realProjectPath(reading.root, requestFile, '原请求'); } catch (error) { return stop('invalid', detail(error)); }
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) stop('missing', `原请求不存在：${requestFile}`);
  let doc: BlueprintRecord | undefined;
  try { doc = requestCarrier(reading, file); } catch (error) { return stop('invalid', `原请求无法读取：${detail(error)}`); }
  if (!doc) return stop('invalid', '所给文件不是设计原请求。');
  return { file, doc, row: requestRow(reading, file, doc) };
}

function readRequests(reading: Reading, query: Query) {
  const { plugin_id: plugin, feature, locator } = query as Record<string, string | undefined>;
  let subject = feature;
  if (feature) try { const identity = classifyFeatureId(feature); if (identity.kind === 'cu') subject = identity.blueprintId; }
  catch (error) { stop('invalid', detail(error)); }
  const judged = (row: RequestRow): RequestRow => (!subject || row.subject_id === subject || row.origin_feature === subject)
    && (!locator || row.locator === locator) && (!plugin || row.plugin_id === plugin || row.plugin_id === null && !locator)
    ? { ...row, target_matches: true, match_reason: [locator && '外部目标一致', subject && '主体一致'].filter(Boolean).join('，') || '明确指定的原请求' } : row;
  if (!query.request_file) {
    const items = allRequests(reading).map(judged);
    return { items: query.include_mismatched ? items : items.filter(row => row.target_matches) };
  }
  const chosen = judged(exactRequest(reading, String(query.request_file)).row);
  if (!chosen.target_matches && !query.include_mismatched) stop('invalid', '所给原请求与指定的主体、外部目标或提供方不符。');
  if (!chosen.subject_id) stop('invalid', '原请求没有可核实的主体。');
  // Selecting one request must not hide another root's unsettled external write to the same target.
  const others = chosen.locator ? allRequests(reading).filter(row => row.request_file !== chosen.request_file && row.locator === chosen.locator
    && row.plugin_id === chosen.plugin_id && (row.pending_operation_id || row.pending_unknown_reason)) : [];
  return { items: [chosen, ...others.map(row => ({ ...judged(row), match_reason: '同一提供方与外部目标的另一原请求尚有外写待办' }))] };
}

// ---------------------------------------------------------------- delivery

interface Owned { row: RequestRow; doc: BlueprintRecord; input: DesignPublicationRequest; manifest?: InitialDesignGoalManifest }

function holdRun(reading: Reading, manifest: GoalRunManifest): void {
  for (const name of ['manifest.json', 'events.jsonl']) reading.hold(path.resolve(reading.root, manifest.report_dir, name));
}

function ownedRequest(reading: Reading, requestFile: string, subjectId?: string): Owned {
  const { file, doc, row } = exactRequest(reading, requestFile);
  const subject = row.subject_id || subjectId;
  if (!subject) return stop('invalid', '原请求没有可核实的主体。');
  if (subjectId && subjectId !== subject) stop('invalid', '所给主体与原请求不符。');
  let manifest: InitialDesignGoalManifest | undefined;
  if (row.origin_request) try {
    const raw = asRecord(reading.json(realProjectPath(reading.root, row.origin_request, '原 Goal')));
    const loaded = loadGoalRunManifestFromRun(reading.root, String(raw?.run_id), { feature: String(raw?.feature) });
    if (!isInitialDesignManifest(loaded) || loaded.feature !== subject) throw new Error('原 Goal 与原请求主体不符。');
    manifest = currentOriginalDelivery(reading.root, loaded);
    holdRun(reading, manifest);
  } catch (error) { return stop('invalid', `原请求记录的 Goal 无法核实：${detail(error)}`); }
  return { row: { ...row, subject_id: subject, target_matches: true, match_reason: '明确指定的原请求' }, doc, manifest,
    input: { projectRoot: reading.root, frameworkRoot: reading.frameworkRoot, blueprintId: subject, requestFile: reading.rel(file) } };
}

/** The only place that decides what the current result owes and whether the original request is finished. */
function currentDelivery(reading: Reading, { input, manifest }: Owned) {
  let record: NonNullable<ReturnType<typeof readPublicationRecord>>;
  try { record = readPublicationRecord(input)!; } catch (error) { return stop('invalid', `本单请求或出版记录无法核实：${detail(error)}`); }
  const { prepared, state, basis, selection, operation, readback } = record;
  const intent = prepared.intake?.design_intent;
  const draft = state.draft;
  for (const file of [draft?.document.path, ...draft?.resources.map(item => item.path) ?? [],
    ...draft?.editor_sources.map(item => item.source.split('#', 1)[0]) ?? [], operation?.receipt]) if (file) reading.hold(path.resolve(reading.root, file));

  let described: ReturnType<typeof describeDesignPublication>;
  try { described = describeDesignPublication(input); } catch { /* The status below carries the reason. */ }
  let status: ReturnType<typeof readPublicationStatus> | undefined;
  let reason: string | undefined;
  try { status = readPublicationStatus(input); reason = status.reason; } catch (error) { reason = detail(error); }
  const shown = reason ? { reason: reading.public(reason) } : {};
  const previewFile = !draft && described?.document ? path.resolve(reading.root, described.document) : undefined;
  const preview = previewFile && fs.statSync(previewFile, { throwIfNoEntry: false })?.isFile()
    ? { path: described!.document!, sha256: digest(fs.readFileSync(reading.hold(previewFile))) } : undefined;
  let views: FileRef[] = [];
  if (draft) {
    try { views = refs(publicationDraftFileIdentities(reading.root, draft).slice(1 + draft.resources.length + draft.editor_sources.length)); }
    catch { /* A missing view already makes local_current false. */ }
  }
  const publication = {
    plugin_id: draft && state.provider || described?.plugin_id || null,
    mode: described?.mode ?? state.decision?.mode ?? (intent?.publication === 'local' || intent?.publication === 'archive' ? intent.publication : 'none'),
    required: status ? status.required : null, bindings_ready: described?.bindings_ready === true, preview_only: !!preview || !!draft && intent?.preview_only === true,
    local_current: status?.local_current === true, complete: status?.complete === true, ...shown,
    review: status ? reading.public(status.review) : { required: null, verdict: state.review?.verdict.status ?? null, current: false, ...shown },
    document: draft ? refs([draft.document])[0] : preview ?? null, resources: refs(draft?.resources ?? []), editor_sources: draft?.editor_sources ?? [], view_paths: views,
    attachments: selection?.attachments ?? [], attachment_uses: selection?.attachment_uses ?? [],
    expected_references: selection?.expected_references ?? null, requires_reference_evidence: selection?.requires_reference_evidence ?? null,
    archive_pending: !!state.pending, operation_id: operation ? archiveOperationId(operation.payload) : null,
    baseline: remoteBaseline(operation?.payload.baseline) ?? null, receipt: operation && readback ? operation.receipt : null, remote_version: readback ?? null,
  };

  const target = intent?.source_only ? 'source' : intent?.publication_only ? 'publication' : manifest && initialDesignVerificationOnly(manifest) ? 'verification' : intent?.design_only ? 'design' : 'delivery';
  const request: { complete: boolean | null; target: string; next_action: string | null; reason?: string; owner?: string; unlock_condition?: string } = {
    complete: null, target, next_action: null };
  let projected: ReturnType<typeof projectInitialDesignDelivery> | undefined;
  if (manifest) try {
    projected = projectInitialDesignDelivery({ projectRoot: reading.root, frameworkRoot: reading.frameworkRoot, manifest });
    const wait = projected.publication;
    const guidance = projected.recovery?.halt_guidance;
    Object.assign(request, { complete: projected.complete, next_action: projected.next_action,
      reason: wait?.reason ?? projected.interruption ?? (projected.issues.join('；') || projected.halt_reason),
      owner: wait?.wait_kind === 'human' || projected.recovery?.run_wait_kind === 'human' ? 'user'
        : [...new Set(projected.current_disposition.completionBlocking.map(problem => problem.owner))].join('、'),
      unlock_condition: wait?.unlock_condition ?? (typeof guidance === 'string' ? guidance : undefined) });
  } catch (error) { request.reason = `原运行的整单结论无法核实：${detail(error)}`; }
  else if (status?.required && !status.complete) Object.assign(request, { complete: false, next_action: record.delivered ? 'new_request' : 'resume_publication', reason: publication.reason });
  else if (target === 'design' && status && basis?.design || target === 'publication' && status?.required) request.complete = true;
  else request.reason = prepared.originGap ?? publication.reason ?? '直办请求没有可据以认定整单完成的工程原件。';
  // Approval is the next step only once nothing before construction is still owed.
  if (intent?.construction_waits_for_approval && target === 'delivery' && request.complete !== true
    && (publication.local_current || publication.required === false) && (!manifest || basis?.design)) Object.assign(request, { complete: false,
    next_action: 'await_construction_approval', owner: 'user', reason: '本单要求先批准再施工，尚未取得施工批准。', unlock_condition: '有权人在原请求中明确批准本单施工。' });
  return { record, publication, projected, output_root: described?.output_root ?? state.output_root ?? null,
    request: reading.public(Object.fromEntries(Object.entries(request).filter(([, value]) => value !== undefined && value !== '')) as typeof request) };
}

function publicSource(source: PreparedDesignRequest['externalSource']) {
  if (!source) return null;
  const baseline = remoteBaseline(source.remote_baseline);
  return { plugin_id: source.plugin_id, locator: source.locator, ...(source.materialization ? { materialization: source.materialization } : {}),
    ...(baseline ? { remote_baseline: baseline } : {}), material_sources: source.material_sources ?? [],
    publication_sources: refs(source.publication_sources ?? []), missing_materials: (source.missing_materials ?? []).map(({ kind, reason }) => ({ kind, reason })) };
}

const INTENT_FIELDS = ['blueprint_id', 'source', 'publication', 'review_required', 'archive_override', 'design_only', 'source_only',
  'publication_provider', 'preview_only', 'review_declined', 'named_attachments', 'receive_only', 'publication_only', 'original_request',
  'publication_waits_for_approval', 'publication_before_construction', 'archive_before_construction', 'construction_waits_for_approval'];

function readDelivery(reading: Reading, query: Query) {
  const owned = ownedRequest(reading, String(query.request_file), query.subject_id as string | undefined);
  const { record: { prepared, basis }, publication, output_root, request } = currentDelivery(reading, owned);
  const { manifest, row, input } = owned;
  const intake = prepared.intake;
  const intent = asRecord(intake?.design_intent);
  return {
    ...row, output_root,
    origin: { session_ref: intake?.session_ref ?? null, user_id: intake?.user.id ?? null, source_only: intent?.source_only === true },
    origin_gap: prepared.originGap ? reading.public(prepared.originGap) : null, created_at: manifest?.created_at ?? intake?.user.at ?? null,
    verification_only: !!manifest && initialDesignVerificationOnly(manifest),
    owner_run: manifest ? { feature: manifest.feature, run_id: manifest.run_id } : null, targets: intake?.targets ?? [],
    policy: intake ? { selected: intake.policy.selected, blueprint: intake.policy.blueprint } : null,
    design_intent: intent ? Object.fromEntries(INTENT_FIELDS.flatMap(key => intent[key] === undefined ? [] : [[key, key === 'named_attachments'
      ? asRecords(intent[key]).map(({ source_ref, purpose }) => ({ source_ref, purpose })) : intent[key]]])) : null,
    external_source: publicSource(prepared.externalSource), source_refs: prepared.sourceRefs, material_sources: prepared.materialSources ?? [],
    current_scope_items: prepared.currentScopeItems, formal_requirement_items: prepared.formalRequirementItems ?? [],
    compact_bound: compactPublicationBound(input), basis: basis ?? null, publication, request,
  };
}

// ---------------------------------------------------------------- activities

type Actor = { agent: string | null; model: string | null };
interface Activity {
  feature: string | null; run_id: string | null; invoke_id: string | null;
  role: 'design' | 'design_review' | 'work' | 'verify' | 'publication_author' | 'publication_receipt' | 'publication_review' | 'tool'; operation?: string; subject_ref: string;
  started_at: string | null; ended_at: string | null; actor: Actor; framework_version: string | null; plugin_version: string | null; timing_gap?: string;
}
/** One invocation contributes once per role, however many runs or children lead to it. */
const distinctCalls = (rows: readonly Activity[]) => rows.filter((row, index) => !row.invoke_id || index === rows.findIndex(item => item.invoke_id === row.invoke_id
  && item.run_id === row.run_id && item.role === row.role));
const nobody: Actor = { agent: null, model: null };
const iso = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const actorOf = (context: unknown): Actor => ({ agent: textOrNull(asRecord(context)?.adapter), model: textOrNull(asRecord(context)?.adapterModel) });
const posix = (file: string) => file.replace(/\\/g, '/');
const writtenRows = (event: GoalRunEvent, phase: string | undefined): BlueprintRecord[] => {
  const row = event as unknown as BlueprintRecord;
  return [...asRecords(row.owned), ...asRecords(row.produced), ...asRecords(row.observations).filter(item => item.owner === phase)].filter(item => present(item.path));
};

/** Actual boundaries and executor of one invocation, from its own events and issued original. */
function invocation(reading: Reading, run: DeliveryRunFacts, invokeId: string, kind: 'agent_invoke' | 'harness' = 'agent_invoke') {
  const started_at = iso(run.events.find(event => event.type === `${kind}_start` && event.invoke_id === invokeId)?.ts);
  const ended_at = iso([...run.events].reverse().find(event => event.type === `${kind}_end` && event.invoke_id === invokeId)?.ts);
  let actor = nobody;
  if (kind === 'agent_invoke') try {
    actor = actorOf(readExecutionRequestOriginal(path.resolve(reading.root, run.manifest.report_dir), invokeId, run.events)?.request.context);
  } catch { /* An unprovable executor stays unknown. */ }
  return { started_at, ended_at, actor, ...(started_at && ended_at ? {} : { timing_gap: '该次调用缺少完整的起止事件。' }) };
}

function activity(run: DeliveryRunFacts | undefined, feature: string | null, role: Activity['role'], subject_ref: string, extra: Partial<Activity>): Activity {
  return { feature, run_id: run?.manifest.run_id ?? null, invoke_id: null, role, subject_ref, started_at: null, ended_at: null, actor: nobody,
    framework_version: null, plugin_version: null, ...extra };
}

type AuthorCall = { run: DeliveryRunFacts; id: string };
type Written = { file: string; call: AuthorCall; pre?: string | null; post?: string | null };
const authorWrites = (run: DeliveryRunFacts): Written[] => run.events.flatMap(event => event.type !== 'phase_write_observed' || event.phase !== 'work-unit-author' || !event.invoke_id
  ? [] : writtenRows(event, event.phase).map(row => ({ file: posix(row.path as string), call: { run, id: event.invoke_id! },
    pre: row.pre_sha256 as string | null | undefined, post: row.post_sha256 as string | null | undefined })));
const digestOf = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? digest(fs.readFileSync(file)) : null;

/**
 * The states one delivered file still rests on, each with the call that wrote it. Coming back to an earlier state discards
 * everything written since; a state no call recorded writing stays as a step without a call.
 */
function adoptedSteps(writes: readonly Written[], delivered: string | null): Array<{ call?: AuthorCall }> {
  const steps: Array<{ state?: string | null; call?: AuthorCall }> = [{ state: writes[0]?.pre }];
  const reach = (state: string | null | undefined, call?: AuthorCall) => {
    const at = steps.findIndex(step => step.state === state);
    if (at < 0) steps.push({ state, call }); else steps.length = at + 1;
  };
  for (const { pre, post, call } of writes) { reach(pre); reach(post, call); }
  reach(delivered);
  return steps.slice(1);
}

/** Accepted engineering work, independent judgments and executed checks behind the current candidate of one run. */
function workActivities(reading: Reading, run: DeliveryRunFacts, runs: readonly DeliveryRunFacts[]): Activity[] {
  const { feature, run_id: runId } = run.manifest;
  const current = readWorkUnitConstructionEvidence(reading.root, feature, runId);
  const subject = current?.candidateSha256;
  if (!current || !subject) return [];
  const rows: Activity[] = [];
  const seen = new Set<string>();
  const add = (role: Activity['role'], candidate: string, { run: holder, id }: AuthorCall, operation?: string) => {
    if (seen.has(stableStringify([role, holder.manifest.run_id, id]))) return;
    seen.add(stableStringify([role, holder.manifest.run_id, id]));
    rows.push(activity(holder, feature, role, candidate, { invoke_id: id, ...(operation ? { operation } : {}),
      ...invocation(reading, holder, id, role === 'tool' ? 'harness' : 'agent_invoke') }));
  };

  // An audited predecessor of this run wrote part of the same candidate; a later run has not been accepted by this one.
  const lineage = runs.filter(item => item.manifest.feature === feature && String(item.manifest.created_at) <= String(run.manifest.created_at))
    .sort((a, b) => String(a.manifest.created_at).localeCompare(String(b.manifest.created_at)));
  const writes = lineage.flatMap(authorWrites);
  const steps = !current.completionEligible ? [] : authorChanges(reading.root, lineage.flatMap(item => item.events)).flatMap(change =>
    adoptedSteps(writes.filter(write => write.file === posix(change.path)), digestOf(path.resolve(reading.root, change.path))));
  const authors = steps.flatMap(step => step.call ?? []);
  for (const call of authors) add('work', subject, call);
  if (steps.some(step => !step.call)) rows.push(activity(run, feature, 'work', subject, { timing_gap: '已交付内容中有一处改动没有可归属的作者调用。' }));

  /** The issued original survives a lost start event, so what a call was given does not depend on its timing. */
  const issued = ({ run: holder, id }: AuthorCall, phase: string) => {
    const dir = path.resolve(reading.root, holder.manifest.report_dir);
    try {
      const request = readExecutionRequestOriginal(dir, id, holder.events)?.request
        ?? JSON.parse(fs.readFileSync(path.join(dir, 'phases', phase, id, 'request-e1.json'), 'utf8')) as SessionExecutionRequest;
      return asRecord(request.context.workInput?.material.segments.at(-1));
    } catch { return undefined; }
  };
  const originals = lineage.flatMap(holder => holder.events.flatMap(event => {
    const original = asRecord((event as unknown as BlueprintRecord).original);
    if (event.type !== 'work_unit_evidence' || !event.invoke_id || !event.candidate_sha256 || !original || !present(original.path)) return [];
    const file = path.resolve(reading.root, holder.manifest.report_dir, original.path);
    const bytes = fs.existsSync(file) ? fs.readFileSync(file) : undefined;
    return bytes && digest(bytes) === original.sha256
      ? [{ call: { run: holder, id: event.invoke_id }, path: original.path, candidate: event.candidate_sha256, text: bytes.toString('utf8') }] : [];
  }));
  /** Each accepted conclusion names, or literally contains, the independent original it comes from. */
  const judged = (holder: DeliveryRunFacts, candidate: string, results: readonly WorkUnitEvidenceResult[], defects: readonly QualityDefect[]) => {
    const own = originals.filter(original => original.call.run === holder);
    return [...results.filter(result => result.status !== 'missing_evidence').map(result => own.filter(original => result.evidence.includes(original.path))),
      ...defects.map(defect => own.filter(original => original.candidate === candidate
        && parseQualityReview(original.text)?.defects.some(item => qualityKey(item) === qualityKey(defect))))];
  };
  const checked = (holder: DeliveryRunFacts, candidate: string, tools: readonly WorkUnitToolObservation[]) => {
    for (const tool of tools) if (tool.executed && (tool.successful || tool.conclusive_failure) && !tool.observation_only && ['ut', 'testing'].includes(tool.operation)) {
      add('tool', candidate, { run: holder, id: tool.invoke_id }, tool.operation);
    }
  };
  const listed = <T>(value: unknown) => (Array.isArray(value) ? value : []) as T[];
  // A parent with child units judges only their combination; each child's own run reports its own results.
  const conclusions = judged(run, subject, current.childRuns ? current.combinationResults ?? [] : current.workUnitResults, current.qualityDefects ?? []);
  if (conclusions.some(found => !found.length)) rows.push(activity(run, feature, 'verify', subject, { timing_gap: '已采信的独立结论没有可归属的核验调用。' }));
  // The findings and checks an adopted rework was issued with were accepted on the candidate it started from.
  for (const call of authors) {
    const material = issued(call, 'work-unit-author');
    if (!material || !present(material.candidate_sha256)) continue;
    conclusions.push(...judged(call.run, material.candidate_sha256, listed(material.feedback), listed(material.quality_feedback)));
    checked(call.run, material.candidate_sha256, [...listed<WorkUnitToolObservation>(material.tool_feedback), ...listed<WorkUnitToolObservation>(material.self_checks)]);
  }
  for (const { call, candidate } of conclusions.flat()) {
    add('verify', candidate, call);
    if (candidate !== subject) checked(call.run, candidate, listed(issued(call, 'work-unit-verifier')?.tools));
  }
  checked(run, subject, readCurrentWorkUnitTools(reading.root, feature, runId, run.events, subject).filter(tool => tool.successful));
  return rows;
}

/** Accepted design and signed publication of the original request. */
function requestActivities(reading: Reading, owned: Owned, current: ReturnType<typeof currentDelivery>, runs: readonly DeliveryRunFacts[]): Activity[] {
  const { input, manifest } = owned;
  const feature = input.blueprintId;
  const { prepared, state, basis } = current.record;
  const run = runs.find(item => item.manifest.run_id === manifest?.run_id && item.manifest.feature === feature);
  const rows: Activity[] = [];
  /** A direct request keeps its issued originals beside the request instead of in a run's events. */
  const direct = (id: string) => {
    for (const phase of ['design-publication-author', 'design-publication-verifier']) try {
      const issued = asRecord(JSON.parse(fs.readFileSync(path.join(reading.root, path.dirname(input.requestFile), 'publication-author', 'phases', phase,
        path.basename(id), 'request-e1.json'), 'utf8')));
      return { started_at: iso(issued?.issued_at), actor: actorOf(issued?.context), timing_gap: '直办调用没有独立的结束时间记录。' };
    } catch { /* Not this role's invocation. */ }
    return { timing_gap: '该次调用缺少完整的起止记录。' };
  };
  const add = (role: Activity['role'], subject: string, id: string | undefined, gap: string, extra: Partial<Activity> = {}) => {
    const holder = id ? runs.find(item => item.events.some(event => event.type === 'agent_invoke_start' && event.invoke_id === id)) : undefined;
    rows.push(activity(holder ?? run, feature, role, subject,
      { ...(id ? { invoke_id: id, ...(holder ? invocation(reading, holder, id) : direct(id)) } : { timing_gap: gap }), ...extra }));
  };

  const policy = prepared.intake?.policy.blueprint;
  let blueprint: BlueprintRecord | undefined;
  // A Goal started from requirement text has no native intake; its design is still that Goal's full design.
  if (policy === 'full' || !policy && manifest) try {
    const checked = checkCanonicalComponentBlueprint(reading.root, feature);
    if (!checked.issues.some(issue => issue.severity === 'BLOCKER')) blueprint = checked.blueprint;
  } catch { /* No admitted design contributes nothing. */ }
  const summary = asRecord(blueprint?.review_summary);
  const admitted = asRecord(summary?.admission)?.status === 'pass';
  if (admitted || policy === 'compact' && compactPublicationBound(input)) {
    const subject = admitted ? String(blueprint!.revision)
      : digest(stableStringify(basis?.acceptance_ids ?? asRecord(owned.doc.blueprint)?.acceptance_ids ?? [])).slice(0, 16);
    const authors = new Set((run?.events ?? []).flatMap(event => event.type === 'phase_write_observed' && event.phase === 'initial-design-author'
      && event.invoke_id && writtenRows(event, 'initial-design-author').length ? [event.invoke_id] : []));
    for (const id of authors.size ? authors : [undefined]) add('design', subject, id, '已采用的设计没有可归属的具体作者调用。');
    const questioning = asRecord(summary?.questioning);
    const source = textOrNull(questioning?.source) ?? textOrNull(asRecord(questioning?.source)?.path) ?? '';
    if (admitted && questioning) add('design_review', subject,
      /phases\/(?:initial-design-questioning|design-repair-questioning)\/([^/]+)\//.exec(source.replace(/\\/g, '/'))?.[1], '已采信的独立设计质询没有可归属的具体调用。');
  }
  const { publication } = current;
  if (publication.required && publication.local_current && state.draft) {
    const signed = { plugin_version: state.decision?.rule?.version ?? null };
    add(state.author?.received ? 'publication_receipt' : 'publication_author', state.draft.document.sha256, state.draft.author_invocation, '已签收的成文没有可归属的具体作者调用。', signed);
    if (publication.review.verdict === 'ready' && publication.review.current) add('publication_review', state.draft.document.sha256, state.review!.invoke_id, '', signed);
  }
  return rows;
}

const { editedPaths } = require('../../../agents/shared/native-request.cjs') as { editedPaths(tools: readonly NativeTool[]): string[] };

const lf = (text: string) => text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
/** The exact texts an in-place edit replaced; a whole-file write, a deletion or a move has none. */
function replacements(tool: NativeTool, holds: (name: string) => boolean): Array<{ from: string; to: string; all: boolean }> | undefined {
  const input = asRecord(tool.input);
  const edits = Array.isArray(input?.edits) ? asRecords(input.edits) : input ? [input] : [];
  const pairs = edits.map(item => ({ from: item.old_string ?? item.oldString, to: item.new_string ?? item.newString, all: (item.replace_all ?? item.replaceAll) === true }));
  if (pairs.length && pairs.every(pair => typeof pair.from === 'string' && typeof pair.to === 'string')) return pairs.map(({ from, to, all }) => ({ from: lf(String(from)), to: lf(String(to)), all }));
  const script = present(input?.patch) ? input.patch : typeof tool.input === 'string' ? tool.input : '';
  const wrapped = /\btools\.apply_patch\(\s*("(?:\\.|[^"\\])*")\s*\)/.exec(script);
  const sections = lf(wrapped ? JSON.parse(wrapped[1]) : script).split(/^\*\*\* (?=(?:Add|Update|Delete) File: )/m).slice(1).filter(section => holds(/: (.+)/.exec(section)![1].trim()));
  if (!sections.length || sections.some(section => !section.startsWith('Update') || /^\*\*\* Move to: /m.test(section))) return undefined;
  return sections.flatMap(section => section.split(/^@@.*\n?/m).slice(1).map(hunk => {
    const lines = hunk.replace(/\n$/, '').split('\n').filter(line => !line.startsWith('*** '));
    const side = (other: string) => lines.filter(line => !line.startsWith(other)).map(line => line.slice(1)).join('\n');
    return { from: side('+'), to: side('-'), all: false };
  }));
}
/** Replays one edit forwards, or takes it back; undefined when the text does not show exactly where it was. */
function replay(text: string, pairs: ReturnType<typeof replacements>, back = false): string | undefined {
  if (!pairs) return undefined;
  for (const { from, to, all } of back ? [...pairs].reverse() : pairs) {
    const [old, next] = back ? [to, from] : [from, to];
    const parts = old ? text.split(old) : [];
    if (parts.length !== 2 && !(all && !back && parts.length > 2)) return undefined;
    text = parts.join(next);
  }
  return text;
}

/** Whether these edits left the file different from what the request found, which may already hold the person's own uncommitted work.
 * Shown by a complete read before the first edit, or by taking the edits back from today's text; undefined when neither can show it. */
function netChange(reading: Reading, session: NativeSession, edits: readonly NativeTool[], file: string, committed: boolean): boolean | undefined {
  const holds = (name: string) => reading.rel(path.resolve(reading.root, name)) === file;
  const touches = (tool: NativeTool) => editedPaths([tool]).some(holds);
  const target = path.resolve(reading.root, file);
  const now = fs.existsSync(target) ? lf(fs.readFileSync(target, 'utf8')) : undefined;
  const first = edits.find(touches)!;
  let seen = false;
  let found: string | undefined;
  for (const tool of session.tools.filter(item => item.line < first.line)) {
    if (tool.read && native.toolSucceeded(tool) && holds(tool.read.path)) { seen = true; if (tool.read.complete) found = lf(tool.read.content); }
    else if (touches(tool)) {
      seen = true;
      const content = asRecord(tool.input)?.content;
      found = /^write$/i.test(tool.name) && typeof content === 'string' ? lf(content) : found === undefined ? undefined : replay(found, replacements(tool, holds));
    }
  }
  // Clients refuse to overwrite an existing file nobody read, so an unread and uncommitted one was created here.
  if (!seen && !committed && (/^write$/i.test(first.name) ? !/updated|overw/i.test(first.output) : String(asRecord(first.input)?.patch ?? first.input).includes('*** Add File: '))) return now !== undefined;
  if (now === undefined) return true;
  if (found === undefined) {
    found = now;
    for (const tool of session.tools.filter(item => item.line >= first.line && touches(item)).reverse()) if (found !== undefined) found = replay(found, replacements(tool, holds), true);
  }
  // One client omits the last newline from what it reads.
  return found === undefined ? undefined : found.replace(/\n+$/, '') !== now.replace(/\n+$/, '');
}

/** One formal compile or check report: who asked for it, which bytes it read and whether it passed. It never proves an edit by itself. */
interface ProducerReport {
  ref: FileRef; producer: 'compile' | 'check'; completed_at: string | null; passed: boolean;
  intake?: BlueprintRecord; request?: string; bound: string[]; current: boolean;
}

function unsettled(reason: string, paths: readonly string[]): never {
  return stop('unavailable', `${reason}归属未核实，不能当作独立改动，也不能当作没有改动。`, paths.map(file => ({ code: 'ownership_unverified', message: '归属待核', path: file })));
}

function producerReport(reading: Reading, reportFile: string): ProducerReport {
  let file: string;
  try { file = realProjectPath(reading.root, reportFile, '检查报告'); } catch (error) { return stop('invalid', detail(error)); }
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) stop('missing', `检查报告不存在：${reportFile}`);
  let doc: BlueprintRecord | undefined;
  try { doc = asRecord(reading.json(file)); } catch (error) { return stop('invalid', `检查报告无法读取：${detail(error)}`); }
  const execution = asRecord(doc?.execution);
  const ref = { path: reading.rel(file), sha256: digest(fs.readFileSync(file)) };
  const completed_at = iso(doc?.timestamp);
  const same = (rows: BlueprintRecord[]) => rows.every(row => present(row.path) && digestOf(reading.hold(path.resolve(reading.root, row.path))) === (row.sha256 ?? null));
  try {
    if (path.basename(file) === 'compile-report.json' && Array.isArray(doc?.checks) && execution) {
      const checks = doc.checks as Parameters<typeof isBlockingCheck>[0][];
      const intake = asRecord(doc.intake_context);
      const bound = (Array.isArray(intake?.targets) ? intake.targets : []).filter(present);
      for (const target of bound) reading.hold(path.resolve(reading.root, target));
      return { ref, producer: 'compile', completed_at, intake, bound, ...(present(doc.request_file) ? { request: doc.request_file } : {}),
        passed: execution.executed === true && execution.exitCode === 0 && checks.length > 0 && !checks.some(check => isBlockingCheck(check) || isRequiredCheckGap(check)),
        current: requestTargetFingerprint(reading.root, bound) === intake?.content_fingerprint };
    }
    const evidence = asRecord(doc?.evidence);
    if (path.basename(file) === 'summary.json' && doc?.subject === 'request' && present(doc.request_file) && present(evidence?.script_report)) {
      const carrier = asRecord(reading.json(realProjectPath(reading.root, doc.request_file, '检查的请求')));
      const request = carrier?.phase === 'component-design' ? doc.request_file : textOrNull(carrier?.origin_request);
      const targets = asRecords(doc.targets);
      const intake = asRecord(carrier?.intake_context);
      return { ref, producer: 'check', completed_at, intake, bound: targets.map(row => String(row.path)), ...(request ? { request } : {}),
        passed: doc.completion_target === 'request' && doc.verdict === 'PASS',
        current: doc.request_origin === `${intake?.session_id}#${asRecord(intake?.user)?.id}`
          && same([...targets, { path: evidence.script_report, sha256: evidence.script_report_sha256 }]) };
    }
  } catch (error) { return stop('invalid', `检查报告的原件无法核实：${detail(error)}`); }
  return stop('invalid', '所给文件不是正式的编译或检查报告。');
}

/** What this request itself changed: its own successful edits, still present in the exact bytes the passed report read. */
function reportedChanges(reading: Reading, report: ProducerReport): string[] {
  const { intake, bound } = report;
  if (!intake || !present(intake.session_ref)) return unsettled('报告没有可核的原生请求来源。', [report.ref.path]);
  if (!report.passed) stop('invalid', '报告所记检查没有实际执行通过，不能证明完成。');
  if (!report.current) stop('stale', '报告核对过的文件其后已变化，请对当前内容重新检查。');
  let session: NativeSession;
  try { session = native.readNativeSession(intake.session_ref, reading.root); }
  catch (error) { return unsettled(`报告的原生会话无法核实：${detail(error)}。`, [report.ref.path]); }
  if (session.request.text !== asRecord(intake.user)?.text) stop('invalid', '报告记录的用户原话与原生会话不符。');
  const mine = new Set([session.request.id, ...asRecords(intake.user_messages).map(message => message.id)]);
  const users = session.messages.filter(message => message.role === 'user');
  const edits = session.tools.filter(tool => mine.has((tool.origin as { parentId?: string } | undefined)?.parentId ?? users.filter(user => user.line <= tool.line).at(-1)?.id));
  const structure = readProjectStructure(reading.root, { frameworkRoot: reading.frameworkRoot });
  const base = requestStartFromReflog(reading.root, String(asRecord(intake.user)?.at)) ?? 'HEAD';
  const unproven: string[] = [];
  const files = [...new Set(editedPaths(edits).map(file => reading.rel(path.resolve(reading.root, file))))].filter(file => {
    try { if (!isProductTarget(reading.root, reading.frameworkRoot, file, bound, structure)) return false; } catch { return false; }
    const changed = netChange(reading, session, edits, file, !!readRequestRevision(reading.root, base, file));
    if (changed === undefined) unproven.push(file);
    return changed;
  }).sort();
  if (unproven.length) unsettled('这些文件在本次请求开始时的内容无法核实，可能含有用户原有的未提交修改。', unproven.sort());
  if (!files.length) stop('missing', '本次请求没有可核的实际工程改动。授权目标、检查范围和检查通过都不能代替实际改动。');
  const outside = files.filter(file => !bound.includes(file));
  if (outside.length) stop('invalid', '有实际改动不在报告核对过的文件内，请把它们列为目标后重新检查。', outside.map(file => ({ code: 'change_not_checked', message: '报告未核对这份改动', path: file })));
  return files;
}

type Selection = { request_file: string } | { feature: string; run_id: string };

/** The formal request this report was made for, by its own link or by the same person's message in the same conversation. */
function reportRequest(reading: Reading, { ref, request, intake }: ProducerReport, requests: ReadonlyArray<{ file: string; intake?: BlueprintRecord }>): Selection | undefined {
  if (request) return { request_file: request };
  const ids = (value?: BlueprintRecord) => [asRecord(value?.user)?.id, ...asRecords(value?.user_messages).map(message => message.id)];
  if (!present(intake?.session_id) || !present(asRecord(intake.user)?.id)) return unsettled('报告没有可核的原生请求来源。', [ref.path]);
  const same = requests.filter(item => item.intake?.session_id === intake.session_id
    && (ids(intake).includes(asRecord(item.intake?.user)?.id) || ids(item.intake).includes(asRecord(intake.user)!.id)));
  if (same.length > 1) unsettled('同一条用户请求对应多张原请求。', same.map(item => item.file));
  return same[0] && { request_file: same[0].file };
}

/** Files a run was asked for, wrote or checked. */
const runFiles = (events: readonly GoalRunEvent[]): string[] => events.flatMap(event => {
  const inputs = asRecord((event as unknown as BlueprintRecord).work_unit_subject)?.inputs;
  return [...(Array.isArray(inputs) ? inputs as unknown[] : []).map(input => typeof input === 'string' ? input : asRecord(input)?.path), ...event.work_unit_tool_result?.binding?.targets ?? []]
    .filter((file): file is string => present(file) && !path.isAbsolute(file));
});

const directReportFile = (reading: Reading, requestFile: string) =>
  reading.rel(path.join(namedStepReportDir(reading.root, requestFile, 'compile'), 'compile-report.json'));

/** Work already under a request keeps that owner, even when the caller shows only a report about the same files. */
function filesHolder(reading: Reading, report: ProducerReport, files: readonly string[],
  requests: ReadonlyArray<{ file: string; row: RequestRow; intake?: BlueprintRecord }>): Selection | undefined {
  const at = Date.parse(report.completed_at ?? '');
  const held = (list: readonly unknown[]) => list.some(file => present(file) && files.includes(posix(file)));
  const targets = (intake?: BlueprintRecord) => Array.isArray(intake?.targets) ? intake.targets : [];
  const directories = (dir: string) => !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => path.join(dir, entry.name));
  const owners = new Map<string, Selection>();
  const unsure = new Set<string>();
  const read = (item: GoalRunManifest) => loadAuthoritativeEvents(path.resolve(reading.root, item.report_dir, 'events.jsonl'));
  // ponytail: reads every run's events once per report query; keep an index only if a project's run count makes this slow.
  for (const dir of directories(featuresDirPath(reading.root)).flatMap(unit => [unit, ...directories(unit)]).flatMap(unit => directories(path.join(unit, 'goal-runs')))) {
    const manifestFile = path.join(dir, 'manifest.json');
    if (fs.existsSync(manifestFile)) try {
      const manifest = loadGoalRunManifestFromRun(reading.root, path.basename(dir), { feature: String(asRecord(reading.json(manifestFile))?.feature) });
      const owner = originalDeliveryForManifest(reading.root, manifest) ?? manifest;
      if (isInitialDesignManifest(owner) && initialDesignVerificationOnly(owner)) continue;
      const events = read(manifest);
      const origin = path.relative(reading.root, path.resolve(reading.root, owner.report_dir, 'manifest.json')).split(path.sep).join('/');
      if (!held([...runFiles(events), ...events.flatMap(event => event.type === 'phase_write_observed' ? writtenRows(event, event.phase).map(row => row.path) : []),
        ...requests.filter(item => item.row.origin_request === origin).flatMap(item => targets(item.intake))])) continue;
      const end = resolveEffectiveRunEnd(owner === manifest ? events : read(owner));
      const until = String(end?.status).endsWith('COMPLETED') ? Date.parse(String(end!.ts)) : Infinity;
      if (at > until || at < Date.parse(String(manifest.created_at))) continue;
      if (Number.isFinite(at)) owners.set(origin, { feature: owner.feature, run_id: owner.run_id }); else unsure.add(origin);
    } catch { unsure.add(reading.rel(manifestFile)); }
  }
  /** A direct request whose own check passed before this work was asked for no longer holds its files. */
  const finished = (requestFile: string) => {
    try {
      const own = producerReport(reading, directReportFile(reading, requestFile));
      return own.passed && Date.parse(own.completed_at ?? '') < Date.parse(String(asRecord(report.intake?.user)?.at));
    } catch { return false; }
  };
  for (const { file, row, intake } of requests) if (!row.origin_request && held(targets(intake)) && !(at < Date.parse(String(asRecord(intake?.user)?.at)))
    && !['design_only', 'source_only', 'publication_only'].some(key => asRecord(intake?.design_intent)?.[key]) && !finished(file)) unsure.add(file);
  if (unsure.size || owners.size > 1) unsettled('这些请求或运行可能拥有同一改动，或其记录无法核对。', [...owners.keys(), ...unsure]);
  return [...owners.values()][0];
}

/** Direct engineering work: edits have a start but no provable span, and the check's own duration is not theirs. */
function directWork(reading: Reading, feature: string | null, report: ProducerReport, files: readonly string[]) {
  return {
    row: activity(undefined, feature, 'work', requestTargetFingerprint(reading.root, files), { timing_gap: '没有可证的编码起止时间。检查耗时不是编码耗时。' }),
    report: { ...report.ref, producer: report.producer, completed_at: report.completed_at,
      changed_files: files.map(file => ({ path: file, sha256: digestOf(path.resolve(reading.root, file)) })) },
  };
}

function readActivities(reading: Reading, query: Query) {
  if (!query.report_file) return ownedActivities(reading, query);
  const report = producerReport(reading, String(query.report_file));
  const requests = allRequests(reading).map(row => ({ file: row.request_file, row, intake: asRecord(requestCarrier(reading, path.resolve(reading.root, row.request_file))?.intake_context) }));
  const linked = reportRequest(reading, report, requests);
  if (linked) return ownedActivities(reading, linked, report);
  const files = reportedChanges(reading, report);
  const holder = filesHolder(reading, report, files, requests);
  if (holder) return ownedActivities(reading, holder);
  const work = directWork(reading, null, report, files);
  return { feature: null, run_id: null, request_file: null, owner_run: null, status: 'INDEPENDENT', complete: null, verification_only: false,
    created_at: iso(asRecord(report.intake?.user)?.at), first_start_ms: null, first_event_at: null, actor: nobody, candidate_inputs: report.bound,
    child_read_error: null, activities: [work.row], parent_intervals: [], report: work.report };
}

/** A request without a Goal is worked on in its own conversation; only its formal report can show that work finished. */
function requestReport(reading: Reading, { input, manifest }: Owned, given?: ProducerReport) {
  const file = directReportFile(reading, input.requestFile);
  if (!given && !fs.existsSync(path.resolve(reading.root, file))) return undefined;
  try {
    const report = given ?? producerReport(reading, file);
    // Once a run owns the request, only work finished before that run began is not its own.
    if (manifest && !(Date.parse(report.completed_at ?? '') < Date.parse(String(manifest.created_at)))) return undefined;
    return directWork(reading, input.blueprintId, report, reportedChanges(reading, report));
  } catch (error) {
    if (given && !manifest) throw error;
    return undefined;
  }
}

function ownedActivities(reading: Reading, query: Record<string, unknown>, given?: ProducerReport) {
  let manifest: GoalRunManifest | undefined;
  let owned: Owned | undefined;
  if (query.request_file) { owned = ownedRequest(reading, String(query.request_file)); manifest = owned.manifest; }
  else {
    try {
      const submitted = loadGoalRunManifestFromRun(reading.root, String(query.run_id), { feature: String(query.feature) });
      manifest = originalDeliveryForManifest(reading.root, submitted) ?? submitted;
    } catch (error) { return stop(codeOf(error) === 'ENOENT' ? 'missing' : 'invalid', `所给运行无法核实：${detail(error)}`); }
    if (isInitialDesignManifest(manifest)) {
      const { requestFile } = initialDesignRequestOptions(reading.root, reading.frameworkRoot, manifest);
      if (fs.existsSync(path.resolve(reading.root, requestFile))) owned = ownedRequest(reading, requestFile);
    }
  }
  const original = manifest && isInitialDesignManifest(manifest) ? manifest : undefined;
  let childError: string | null = null;
  let first: number | null = null;
  let runs: DeliveryRunFacts[] = [];
  if (manifest) {
    holdRun(reading, manifest);
    runs = [{ manifest, events: loadAuthoritativeEvents(path.resolve(reading.root, manifest.report_dir, 'events.jsonl')) }];
    if (original) try {
      const delivery = readOriginalDeliveryActivity(reading.root, original);
      if (delivery) { runs = delivery.runs; first = delivery.firstAuthoritativeStartMs; }
      for (const run of runs) holdRun(reading, run.manifest);
    } catch (error) { childError = reading.public(detail(error)); }
  }
  const events = runs[0]?.events ?? [];
  const end = resolveEffectiveRunEnd(events);
  const current = owned && currentDelivery(reading, owned);
  const direct = owned && requestReport(reading, owned, given);
  const activities = [...current ? requestActivities(reading, owned!, current, runs) : [], ...direct ? [direct.row] : []];
  for (const run of runs) {
    // The original run aggregates its children; only its own construction calls make it a contributor.
    if (isInitialDesignManifest(run.manifest) && !run.events.some(event => String(event.phase).startsWith('work-unit-'))) continue;
    try { activities.push(...workActivities(reading, run, runs)); } catch (error) { childError ??= reading.public(detail(error)); }
  }
  const candidates = new Set([...current?.record.prepared.intake?.targets ?? [], ...runs.flatMap(run => runFiles(run.events))]);
  return {
    feature: manifest?.feature ?? owned!.input.blueprintId, run_id: manifest?.run_id ?? null, request_file: owned?.row.request_file ?? null,
    owner_run: original ? { feature: original.feature, run_id: original.run_id } : null,
    status: current?.projected?.status ?? (manifest ? String(end?.status ?? 'RUNNING') : 'DIRECT'),
    complete: current ? current.request.complete : readWorkUnitCompletion(reading.root, manifest!.feature, manifest!.run_id)?.completionEligible ?? null,
    verification_only: original ? initialDesignVerificationOnly(original) : asRecord(end)?.completion_target === 'verification',
    created_at: manifest?.created_at ?? current?.record.prepared.intake?.user.at ?? null, first_start_ms: first,
    first_event_at: events.map(event => iso(event.ts)).find(Boolean) ?? null,
    actor: { agent: manifest?.adapter ?? null, model: manifest?.adapter_model_pin?.value ?? null },
    candidate_inputs: [...candidates].sort(), child_read_error: childError, activities: distinctCalls(activities),
    parent_intervals: runs.flatMap(run => run.events.flatMap(event => {
      if (event.type !== 'agent_invoke_start' || !event.invoke_id) return [];
      const start_ms = Date.parse(String(event.ts));
      const end_ms = Date.parse(String(run.events.find(item => item.type === 'agent_invoke_end' && item.invoke_id === event.invoke_id)?.ts));
      return end_ms >= start_ms ? [{ run_id: run.manifest.run_id, start_ms, end_ms }] : [];
    })), report: direct?.report ?? null,
  };
}

// ---------------------------------------------------------------- interaction

interface NativeMessage { id: string; role: string; text: string; line: number; at?: string; prompt_id?: string }
interface NativeTool { name: string; input: unknown; output: string; line: number; at?: string; resultLine?: number; error?: boolean; completed?: boolean; origin: { store: string; callId: string }; read?: { path: string; content: string; complete: boolean } }
interface NativeSession { file: string; sessionId: string; request: NativeMessage; messages: NativeMessage[]; tools: NativeTool[]; userControlVerified?: false; gaps?: string[] }
/** Lines order one conversation; only real time orders two. */
interface Placed { session: NativeSession; line: number; at?: string }
interface Said extends Placed { id: string; text: string }
interface Asked extends Said { tool?: NativeTool; options?: string }
const native = require('../../../agents/shared/native-request.cjs') as {
  currentNativeSession(env: NodeJS.ProcessEnv, root: string): { file?: string; gap?: string };
  siblingNativeSession(sessionId: string, env: NodeJS.ProcessEnv, root: string): { file?: string; gap?: string };
  readNativeSession(reference: string, root: string): NativeSession;
  toolSucceeded(tool: NativeTool): boolean;
};
const { hasGoalExecutionSignal } = require('../../../agents/shared/goal-execution-signal.cjs') as { hasGoalExecutionSignal(env: NodeJS.ProcessEnv): boolean };

const CORRECTION = /更正|纠正|改成|改为|改用|换成|说错|撤回|收回|取消|作废|不算数|\b(?:correction|instead)\b/i;
const LOOKS_BACK = /刚才|刚刚|前面|之前|上一|上个|那个问题/;
const CREDENTIAL = /(?:password|passwd|secret|token|api[_-]?key|密码|口令|令牌|密钥)\s*[:=：]\s*\S|\bBearer\s+\S{8}|\bsk-[A-Za-z0-9_-]{8}/i;
const separable = (text: string, limit = 4000) => text.length <= limit && !CREDENTIAL.test(text);

/** What the person actually said: client envelopes, quotations and examples are not their own statement. */
function spoken(text: string): string {
  // A typed slash command reaches the transcript inside an envelope; its name and arguments are the person's words.
  const typed = /^\s*<command-(?:name|message)>/.test(text) && /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1].trim();
  const own = (typed ? `${/<command-name>([^<]*)/.exec(text)?.[1].trim() ?? ''} ${typed}` : text)
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').replace(/```[\s\S]*?```/g, '')
    .split(/\r?\n/).filter(line => !/^\s*>/.test(line)).join('\n').trim();
  return /^<[a-z][\w-]*[\s>]/i.test(own) || /^\[Request interrupted|^(?:例如|比如|举例|示例)/i.test(own) || !unquotedDesignText(own).trim() ? '' : own;
}

/** Claude-family clients return the person's choices as `"question"="answer"` in this one tool's result. */
function structuredAnswer(tool: NativeTool, question: string): string | undefined {
  const anchor = `"${question}"="`;
  const at = tool.output.indexOf(anchor);
  if (at < 0) return undefined;
  const rest = tool.output.slice(at + anchor.length);
  const ends = [...asRecords(asRecord(tool.input)?.questions).map(item => `, "${item.question}"="`), '. You can now continue']
    .map(marker => rest.indexOf(marker)).filter(index => index >= 0);
  return ends.length ? rest.slice(0, Math.min(...ends)).replace(/"$/, '').trim() || undefined : undefined;
}

const after = (a: Placed, b: Placed) => a.session === b.session ? a.line > b.line : !(Date.parse(a.at ?? '') <= Date.parse(b.at ?? ''));
const inOrder = (a: Placed, b: Placed) => a.session === b.session ? a.line - b.line : Date.parse(a.at ?? '') - Date.parse(b.at ?? '');
/** A forked conversation carries copies of the earlier one; the first listed session keeps its own. */
const distinct = <T extends Said>(items: T[]) => items.filter((item, index) =>
  !items.slice(0, index).some(other => other.session !== item.session && other.id === item.id && other.text === item.text)).sort(inOrder);

function statements(sessions: NativeSession[]): Said[] {
  return distinct(sessions.flatMap(session => session.messages.filter(message => message.role === 'user' && spoken(message.text))
    .map(({ id, line, at, text }) => ({ session, id, line, at, text }))));
}

/** Only what the client displayed to the person: assistant prose and its question tool, one entry for each sub-question. */
function shownQuestions(sessions: NativeSession[]): Asked[] {
  return distinct(sessions.flatMap((session): Asked[] => [
    ...session.messages.filter(message => message.role === 'assistant').map(({ id, line, at, text }) => ({ session, id, line, at, text })),
    ...session.tools.filter(tool => tool.name === 'AskUserQuestion' && ['claude', 'codeagent'].includes(tool.origin.store)).flatMap(tool =>
      asRecords(asRecord(tool.input)?.questions).flatMap((item, index) => present(item.question) ? [{ session, id: `${tool.origin.callId}:q${index + 1}`,
        line: tool.line, at: tool.at, text: item.question, tool,
        options: asRecords(item.options).map(option => `- ${[option.label, option.description].filter(present).join('：')}`).join('\n') }] : []))]));
}
/** 问句，其次是请用户答复的话。答复属于哪一单、主动说的话是不是在答复，都用这一套判断。 */
const ASKING = [/[?？]|吗|呢[。\s]*$|(?<!检查|核实|核对|确认|判断|查看)(?:是否|能否|可否|要不要|有没有|能不能|可不可以|需不需要)/u,
  /(?:请|麻烦|(?:等|待|需要?)(?:您|你))[^，,。]{0,16}(?:确认|回复|答复|回答|告诉|告知|说明|提供|选|指定|指明|决定|补充|补齐|给出|看看|过目|核对)|(?:告诉|告知|提供给)我/u];
/** “如有补充请告诉我”是客气话，没有在等答复。 */
const OFFERS = /[如若]果?(?:还|另)?(?:有|需)|随时|有(?:其他|别的|任何)?需要/u;
const prompts = (text: string) => ASKING.map(mark => askedItems(unquotedDesignText(text), mark)).find(found => found.length) ?? [];
const marked = (item: Asked) => !!item.tool || /[?？]/.test(unquotedDesignText(item.text));
const asks = (item: Asked) => marked(item) || prompts(item.text).some(({ asks: clause, about }) => !OFFERS.test(clause + (about[0]?.[0] ?? '')));
/** 接在问题后面的“请确认”还是在等同一个答复，不算另一个问题。 */
const asksAnew = (item: Asked) => marked(item) || asks(item) && prompts(item.text).some(({ asks: clause }) => !asksNothing(clause));
const candidate = (field: string, id: string, text: string) => `${field}=${id}${separable(text) ? `：${text.trim().slice(0, 80)}` : ''}`;
const shownText = (item: Asked) => item.options ? `${item.text}\n${item.options}` : item.text;

/** An identity, a whole displayed line, then any displayed fragment that fits exactly one question. */
function locateQuestion(asked: Asked[], wanted: string): Asked {
  const matched = [(item: Asked) => item.id === wanted, (item: Asked) => shownText(item).split(/\r?\n/).some(line => line.trim() === wanted),
    (item: Asked) => shownText(item).includes(wanted)].map(test => asked.filter(test)).find(items => items.length) ?? [];
  const questions = matched.length > 1 ? matched.filter(marked) : matched;
  if (questions.length === 1) return questions[0];
  if (!matched.length) return stop('invalid', '本次委托之后没有向用户展示过这个问题。命令输出和委托之前的问题都不算，请先把问题展示给用户，再核实其后的答复。');
  return stop('invalid', '所给定位对应多个已展示的问题，请改用 issues 中的一个 question_ref，或给出更长的问题原文。', (questions.length ? questions : matched).map(item => {
    const line = shownText(item).split(/\r?\n/).find(text => text.includes(wanted)) ?? item.text;
    return { code: 'question_candidate', message: candidate('question_ref', item.id, line) };
  }));
}

/** The one sentence that started this operation, taken from the conversation the caller is actually in. */
function currentOperation(here: NativeSession, subject: string, fragment: string | undefined) {
  const said = statements([here]);
  const matched = fragment ? said.filter(message => spoken(message.text).includes(fragment)) : said.slice(-1);
  if (matched.length !== 1) return stop('invalid', matched.length ? '有多条用户发言包含这段原话，请给出更长的委托原话。' : '当前会话没有这样一条用户发言，请给出本次委托的原话。');
  const [start] = matched;
  const previous = said[said.indexOf(start) - 1];
  const named = designIntentHasToken(start.text, subject);
  const answering = shownQuestions([here]).some(item => asks(item) && !(item.tool && native.toolSucceeded(item.tool)) && after(start, item) && (!previous || after(item, previous)));
  if (fragment ? !named && answering : !named || answering) stop('invalid', fragment ? '这句话是对已展示问题的回答，不是本次委托。请给出发起本次操作的那句原话。'
    : '最后一句用户发言没有写明办理对象，或紧接在一个询问之后，可能不是本次委托。请用 operation_quote 给出发起本次操作的那句原话。');
  const excerpt = spoken(start.text);
  return { basis: 'operation', operation_ref: `${here.sessionId}#${start.id}`, subject_ref: subject, subject_named: named, ...(separable(excerpt) ? { excerpt } : {}) };
}

const REFERRED = /(?:参考|参照|沿用|复用|借鉴|对照)(?:一下|了)?\s*[\w./-]+|(?<![改换])(?:用|拿|取)\s*[\w./-]+\s*(?=[的那这里])/gu;
const MOVES = /转(?:到|去|向|而)|切(?:到|换)|换(?:到|成|去)|接着|接下来|现在|下面|然后|改(?:办|做)|开始/u;
const ASIDE = /先(?:不|别|放|停|搁)|放(?:下|一放|着)|搁置|暂停|不管|完(?:了|成|毕)|结束|好了/u;
const NEW_TASK = /(?:办|做|看|处理|开发|转到|切到|换成?|帮我)[^，,。\n]{0,4}(?:另外?一个?|新的?|下一个?)\s*(?:需求|任务|请求|单子?|工单)/u;

/** The one thing the person said on their own, by its stable id or by words found in exactly one statement and not merely quoted there. */
function locateStatement(said: Said[], query: Query): Said {
  const id = textOrNull(query.message_ref), fragment = textOrNull(query.message_quote)?.trim() ?? '', own = unquotedDesignText(fragment);
  const found = said.filter(item => id ? item.id === id
    : own.trim() && spoken(item.text).includes(fragment) && unquotedDesignText(spoken(item.text)).includes(own));
  if (found.length === 1) return found[0];
  if (id) return stop('unavailable', '委托起点之后的用户发言里没有所给 message_ref。请在用户说这句话的会话里，沿它所属的那次委托核实。');
  return stop('invalid', found.length ? '有多条用户发言包含这段原话，请改用 issues 中的一个 message_ref，或给出更长的原话。'
    : '委托起点之后没有这样一句用户本人的发言。起点之前的话、引用、命令输出和模型的转述都不算。',
  found.map(item => ({ code: 'message_candidate', message: candidate('message_ref', item.id, spoken(item.text)) })));
}

/** Which piece of work a statement is about: this one, plainly another one, or undefined when it does not say. */
function topicReader(reading: Reading, subject: string, request?: RequestRow) {
  const names = [...new Set([subject, request?.locator, request?.subject_id].filter(present).map(name => name.toLowerCase()))];
  const others = new Set<string>();
  const commissions = new Set<string>();
  // Another request that cannot be read only leaves its identity unknown here; the wording still counts.
  for (const file of designRequestFiles(reading.root, () => {})) try {
    const doc = requestCarrier(reading, file);
    const row = doc && requestRow(reading, file, doc);
    if (!row || [row.locator, row.subject_id].some(name => present(name) && names.includes(name.toLowerCase())) || row.request_file === request?.request_file) continue;
    if (row.locator) others.add(row.locator.toLowerCase());
    commissions.add(String(asRecord(asRecord(doc.intake_context)?.user)?.id));
  } catch { /* See above. */ }
  const own = (text: string) => names.some(name => designIntentHasToken(text, name));
  const other = (text: string) => {
    const rest = text.replace(REFERRED, '');
    return [...others].some(name => designIntentHasToken(rest, name)) || names.some(name => locatorLikes(rest, name)?.some(found => !names.includes(found)
      && (/[a-z]/.test(name) || name.length > 4 && found.length === name.length)));
  };
  return (text: string, id?: string): 'own' | 'other' | undefined => {
    const body = unquotedDesignText(text.replace(/([`"'“‘「『])([\w./-]+)([`"'”’」』])/gu, ' $2 ')).toLowerCase();
    if (own(body)) return other(body) && body.split(/[。！？!?；;\r\n，,]/u).some(clause => own(clause) ? ASIDE.test(clause) : other(clause) && MOVES.test(clause)) ? 'other' : 'own';
    return other(body) || id && commissions.has(id) || NEW_TASK.test(body) ? 'other' : undefined;
  };
}

/** What a displayed question is about: the piece of work its asking clause names, else the nearest one it follows.
 * Questions that point at different work cannot be told apart, so they count as another's unless the answer itself names this one. */
function questionTopic(topic: ReturnType<typeof topicReader>, text: string): { asked?: 'own' | 'other'; nearby?: 'own' | 'other' } {
  const items = [...ASKING, /请|麻烦|告诉|告知|提供/u].map(mark => askedItems(text, mark)).find(found => found.length) ?? askedItems(text, /./u).slice(-1);
  const named = items.map(item => topic(item.asks));
  const kinds = new Set(items.flatMap((item, index) => named[index] ?? item.about.map(clauses => clauses.map(clause => topic(clause)).find(Boolean))).filter(Boolean));
  if (kinds.size > 1) return { nearby: 'other' };
  return { [named.some(Boolean) ? 'asked' : 'nearby']: [...kinds][0] };
}

/** 话里点到的具体东西：去掉办事用语和指代，剩下的名称和文件名。 */
function thingsIn(text: string, names: string[]): string[] {
  return names.reduce((left, name) => left.split(name).join(' '), text)
    .replace(/不对|不是|错了|[搞弄写说]错|算了|刚[才刚]|[我你它]们?|[这那](?:[一两几]?[份个张些次条])?|(?:不|别|勿|还|再|需)*(?:需要|要(?=[用加补选采])|采用|使用|用上?(?=[了吧\s]|$)|[加补选]上)|(?:不|别|勿)[用要加补选]?|增加|添加|补充|再[用加补选]|[也都再就先把将请了的吧吗呢]/gu, ' ')
    .match(/\p{Script=Han}+|[A-Za-z0-9][\w.-]*/gu)?.map(word => word.toLowerCase()) ?? [];
}
/** “会议纪要”和“纪要”是同一样东西，和“会议录音”不是。 */
const sameThing = (a: string, b: string) => a === b || /^\p{Script=Han}+$/u.test(a + b) && Math.min(a.length, b.length) > 1 && (a.includes(b) || b.includes(a));
/** 明说不用了。点了名的须是同一样东西，没点名的只有紧接着说才算。“会议纪要不用放正文”说的是怎么放，不是不用。 */
function takesBack(text: string, about: string[], names: string[], direct: boolean): boolean {
  const words = names.reduce((left, name) => left.split(name).join(' '), text);
  if (direct && /^\s*(?:不对|错了|[搞弄]错)/u.test(words)) return true;
  let things: string[] = [];
  return words.split(/[，,。！？!?；;\r\n]/u).some(clause => {
    const own = thingsIn(clause, []);
    if (own.length) things = own;
    const [, rest] = /(?:不|别|勿)(?:再|需要|要|用|必|采用|使用|选|加|补)*(.*)$/u.exec(clause) ?? [];
    return (/算了|[去撤删拿]掉|撤下|移除|删除|剔除/u.test(clause) || rest !== undefined && (/^\s*$|了\s*吧?\s*$/u.test(rest) || about.some(thing => rest.trim().toLowerCase().startsWith(thing))))
      && (things.length ? things.some(thing => about.some(other => sameThing(thing, other))) : direct);
  });
}

function interactionFact(reading: Reading, query: Query) {
  const subject = String(query.subject_ref);
  const plugin = String(query.plugin_id);
  if (hasGoalExecutionSignal(process.env) || process.env.MAISON_EXTENSION_ROOT) stop('unavailable', '受派角色和插件动作不能核实用户交互，请交回持有原交互的主会话办理。');
  const installation = inspectInstanceExtensions(reading.root, reading.frameworkRoot, { ability: plugin, readonly: true })
    .installations.find(item => item.ability === plugin);
  // The host alone verifies the user's words. The action still checks plugin readiness before running.
  if (installation?.state !== 'enabled' && installation?.state !== 'unverified') stop('unavailable', '所给提供方当前没有启用。');
  const located = native.currentNativeSession(process.env, reading.root);
  if (!located.file) return stop('unavailable', `当前客户端无法定位本次会话：${located.gap ?? '缺少原生会话标识'}`);
  const lost = (reason: string) => stop('unavailable', `委托所在会话无法核实：${reason}。已登记的材料和选择不受影响，请恢复该会话的记录或回到原会话，再用同一定位核实，不需要用户重新回答。`);
  const converse = (reference: string): NativeSession => {
    let session: NativeSession;
    try { session = native.readNativeSession(reference, reading.root); } catch (error) { return lost(detail(error)); }
    if (session.userControlVerified === false || session.gaps?.length) stop('unavailable', '当前客户端的会话记录不足以证明用户的实际发言。');
    return session;
  };
  const here = converse(located.file);
  if (query.basis === 'operation') return currentOperation(here, subject, textOrNull(query.operation_quote)?.trim());

  let recorded: { file: string; text: string | null } | undefined;
  let request: RequestRow | undefined;
  let start = String(query.operation_ref);
  if (query.request_file) {
    const { file, doc, row } = exactRequest(reading, String(query.request_file));
    let document: unknown;
    try { document = asRecord(asRecord(publicationState(reading, file).draft)?.document)?.path; } catch { /* The subject may still match the request itself. */ }
    if (row.plugin_id && row.plugin_id !== plugin) stop('invalid', '原请求选定的是另一个提供方。');
    if (![row.subject_id, row.locator, row.request_file, document].includes(subject)) stop('invalid', '所给办理对象与原请求不符。');
    const intake = asRecord(doc.intake_context);
    const user = asRecord(intake?.user);
    if (!present(intake?.session_ref) || !present(intake?.session_id) || !present(user?.id)) return stop('unavailable', '原请求没有可核的原生委托。');
    request = row;
    recorded = { file: intake!.session_ref.slice(0, intake!.session_ref.lastIndexOf('#')), text: textOrNull(user!.text) };
    start = `${intake!.session_id}#${user!.id}`;
  }
  const at = start.lastIndexOf('#');
  if (at < 1) stop('invalid', 'operation_ref 须是宿主先前交回的定位。');
  const [sessionId, messageId] = [start.slice(0, at), start.slice(at + 1)];
  const other = sessionId === here.sessionId ? undefined : recorded ?? native.siblingNativeSession(sessionId, process.env, reading.root);
  if (other && !other.file) return lost(('gap' in other && other.gap) || '缺少原生会话标识');
  const holder = other ? converse(`${other.file}#${messageId}`) : here;
  const message = holder.messages.find(item => item.role === 'user' && (item.id === messageId || item.prompt_id === messageId));
  if (!message) return lost('其中没有这条用户发言');
  const origin: Said = { ...message, session: holder };
  const commission = spoken(origin.text);
  if (!commission || recorded && recorded.text !== origin.text) stop('invalid', '所给起点不是本次委托的用户原话。');
  const sessions = holder === here ? [here] : [here, holder];
  const said = statements(sessions).filter(item => after(item, origin) && item.text !== origin.text);
  const corrects = (item: Said) => CORRECTION.test(unquotedDesignText(spoken(item.text)));
  const quote = (text: string) => separable(text) ? text : stop('unavailable', '相关原话过长或含敏感内容，无法只交付必要片段。请由主会话直接核对。');
  const named = (text: string) => designIntentHasToken(text, subject);
  const unlinked = () => stop('unavailable', '本次原话和问题都没有写明所给办理对象，无法证明二者有关。');
  const origin_ref = `${holder.sessionId}#${origin.id}`;

  if (query.basis === 'origin') {
    if (!query.request_file && !named(origin.text)) unlinked();
    if (said.some((item, index) => corrects(item) && (index === 0 && item.session === holder || named(item.text)))) stop('stale', '用户其后已更正原委托，请按更正后的原话核实。');
    return { basis: 'origin', origin_ref, subject_ref: subject, excerpt: quote(commission) };
  }

  const asked = shownQuestions(sessions).filter(item => after(item, origin));
  // One conversation can move on to other work, so whatever was said must still be about this commission.
  const topic = topicReader(reading, subject, request);
  const latest = (items: Said[]) => [...items].reverse().map(item => topic(spoken(item.text), item.id)).find(Boolean);
  const current = (at: Said, shown: Said[] = []) => {
    const talk = statements([at.session]).filter(item => item.line < at.line);
    const commissionAt = talk.findIndex(item => item.id === origin.id && item.text === origin.text);
    return latest([...talk.slice(commissionAt + 1), ...shown].sort(inOrder))
      ?? (commissionAt >= 0 || shownQuestions([at.session]).some(item => item.line < at.line && topic(item.text) === 'own') ? 'own' : 'other');
  };
  // Another conversation may be about anything, so its unnamed corrections count only once it has taken up this subject.
  const names = [subject, request?.locator, request?.subject_id].filter(present);
  const corrected = (fact: Said, about: string, beforeNext: (item: Said) => boolean) => said.some(item => after(item, fact)
    && (corrects(item) && (named(item.text) || LOOKS_BACK.test(item.text) || beforeNext(item))
      // 说的是另一单，就不动本单的选择。
      || (topic(spoken(item.text), item.id) ?? current(item)) !== 'other' && takesBack(unquotedDesignText(spoken(item.text)), thingsIn(unquotedDesignText(about), names), names, beforeNext(item)))
    && (named(item.text)
      || (item.session === fact.session || said.some(earlier => earlier.session === item.session && earlier.line < item.line && named(earlier.text)))));

  if (query.basis === 'statement') {
    const statement = locateStatement(said, query);
    const text = spoken(statement.text), about = topic(text, statement.id);
    if (!query.request_file && !named(origin.text) && !named(statement.text)) unlinked();
    const before = asked.filter(item => item.session === statement.session && after(statement, item));
    const leads = (item: Asked) => { const found = questionTopic(topic, item.text); return found.asked ?? found.nearby; };
    // 开场白之后用问答工具问的，工具答完就问完了；开场白问的是另一单时，它还在等答复。
    const answered = (item: Asked) => before.some(later => later.tool && native.toolSucceeded(later.tool) && (later === item || !item.tool && after(later, item) && leads(item) !== 'other'));
    const open = before.filter(item => asks(item) && !answered(item)).at(-1);
    const answer = open && said.find(item => item.session === open.session && after(item, open));
    // Until the assistant has gone on from an answer, what the person says still answers the question that was shown.
    if (open && !before.some(item => after(item, answer!)) && !(about === 'own' && questionTopic(topic, open.text).asked === 'other')) {
      stop('invalid', '这句话是在回答已展示的问题，请改用 basis:"reply"，带上 issues 中的 question_ref 和这句话的 reply_ref 核实。',
        [{ code: 'question_candidate', message: candidate('question_ref', open.id, open.text) }, { code: 'reply_candidate', message: candidate('reply_ref', statement.id, text) }]);
    }
    const last = before.at(-1);
    const led = last && !last.tool && prompts(last.text).length && !said.some(item => after(item, last) && after(statement, item)) ? leads(last) : undefined;
    if ((about ?? (led === 'other' ? led : current(statement, before))) === 'other') stop('invalid', '这句话办理的是另一对象，或看不出接续的是本单，不能算作本单的发言。');
    const mine = said.filter(item => after(item, statement) && topic(spoken(item.text), item.id) !== 'other');
    if (mine.some(item => item.session === statement.session && !asked.some(shown => after(shown, statement) && after(item, shown)))) {
      stop('stale', '用户紧接着又有发言，请以最后一句核实。它单独说不清时，再向用户澄清这一点。');
    }
    const next = asked.find(item => after(item, statement) && asksAnew(item));
    if (corrected(statement, text, item => (!next || after(next, item)) && mine.includes(item))) stop('stale', '用户其后已更正，请按更正后的原话核实。');
    return { basis: 'statement', origin_ref, subject_ref: subject, message_ref: statement.id, excerpt: quote(text) };
  }

  const question = locateQuestion(asked, String(query.question_ref).trim());
  if (!query.request_file && !named(origin.text) && !named(shownText(question))) unlinked();
  const next = asked.find(item => after(item, question) && asksAnew(item));
  const beforeNext = (item: Said) => !next || after(next, item);

  let reply: Said;
  if (question.tool && native.toolSucceeded(question.tool)) {
    const answer = structuredAnswer(question.tool, question.text);
    if (!answer) return stop('unavailable', '客户端交回的选择无法与所给问题逐题对应。');
    reply = { session: question.session, id: question.id.replace(/:q(?=\d+$)/, ':a'), text: answer, line: question.tool.resultLine ?? question.line, at: question.at };
    if (query.reply_ref && query.reply_ref !== reply.id) stop('invalid', '所给答复不属于这个问题。');
  } else {
    const answers = said.filter(item => item.session === question.session && after(item, question) && beforeNext(item));
    if (!answers.length) return next ? stop('invalid', '该问题未获答复便另有询问，其后的发言不能算作本题答复。') : stop('missing', '用户尚未回答所给问题。');
    const chosen = query.reply_ref ? answers.find(item => item.id === query.reply_ref) : answers.length === 1 ? answers[0] : undefined;
    if (!chosen) return query.reply_ref ? stop('invalid', '所给答复不属于这个问题。') : stop('invalid', '该问题之后有多条用户发言，请从 issues 中指明作答的那条 reply_ref。',
      answers.map(item => ({ code: 'reply_candidate', message: candidate('reply_ref', item.id, spoken(item.text)) })));
    // Once the assistant has gone on from an answer, a later remark stands by itself; only a correction undoes the answer.
    if (answers.some(item => after(item, chosen) && !asked.some(shown => after(shown, chosen) && after(item, shown)))) stop('stale', '用户紧接着又有发言，所给答复已不是最后的回答。');
    reply = { ...chosen, text: spoken(chosen.text) };
  }
  const lines = question.text.split(/\r?\n/);
  const askedAt = Math.max(0, lines.findIndex(line => /[?？]/.test(line)));
  const answered = question.tool ? undefined : latest(said.filter(item => item.session === question.session && after(item, question) && item.line <= reply.line));
  const worded = questionTopic(topic, question.text);
  if (answered === 'other' || (worded.asked ?? answered ?? worded.nearby ?? current(question)) === 'other') {
    stop('invalid', '这次问答当时办理的是另一对象，或所在会话没有写明接续本单，不能算作本单的答复。仍需用户答复时，请在问题里写明本单编号后再问。');
  }
  if (corrected(reply, `${question.text}\n${reply.text}`, beforeNext)) stop('stale', '用户其后已更正，请按更正后的原话核实。');
  const asking = [...lines.slice(askedAt), ...(question.options ? [question.options] : [])].join('\n').trim();
  return { basis: 'reply', origin_ref, subject_ref: subject, question_ref: question.id, reply_ref: reply.id,
    ...(separable(asking, 2000) ? { question_excerpt: asking } : {}), order: 'origin_before_question_before_reply', excerpt: quote(reply.text) };
}

/** The transcript grows while this very query runs, so compare the decided fact instead of the file. */
function readInteraction(reading: Reading, query: Query) {
  const fact = interactionFact(reading, query);
  if (stableStringify(interactionFact(reading, query)) !== stableStringify(fact)) stop('stale', '核实期间交互已变化，请重读同一问题。');
  return fact;
}

const READERS: Record<string, (reading: Reading, query: Query) => unknown> = { extension: readExtension, feature: readFeature, blueprint: readBlueprint,
  requests: readRequests, delivery: readDelivery, activities: readActivities, interaction: readInteraction };

export function readExtensionQuery(projectRoot: unknown, frameworkRoot: string, request: unknown): ExtensionReadReply {
  let reading: Reading | undefined;
  const stale = (changed: string[]): ExtensionReadReply => ({ status: 'stale', reason: '查询期间原件已变化，请重读同一选择。',
    issues: changed.map(file => ({ code: 'changed_while_reading', message: '读取期间已变化', path: file })) });
  try {
    const query = parseQuery(request);
    if (!present(projectRoot) || !fs.statSync(projectRoot, { throwIfNoEntry: false })?.isDirectory()) return { status: 'invalid', reason: '工程根不是可读目录。' };
    reading = new Reading(fs.realpathSync(projectRoot), frameworkRoot);
    clearFrameworkConfigCache();
    const data = READERS[query.kind](reading, query);
    const changed = reading.changed();
    return changed.length ? stale(changed) : { status: 'ok', data };
  } catch (error) {
    let changed: string[] = [];
    try { changed = reading?.changed() ?? []; } catch { /* Report the first failure. */ }
    if (changed.length) return stale(changed);
    const reason = reading ? reading.public(detail(error)) : detail(error);
    return error instanceof ReadStop ? { status: error.status, reason, ...(error.issues ? { issues: error.issues } : {}) }
      : { status: 'unavailable', reason: `只读查询未能完成：${reason}` };
  }
}
