import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import * as YAML from 'yaml';
import { asRecord } from './component-blueprint-model';
import { stableStringify } from './evidence-bytes';
import { projectRootDriveSpellings, realProjectPath } from './project-relative-path';
import { resolveDesignExtensionBindings, extensionActionInputs } from './design-extension-action';
import type { ExtensionBinding } from './types';
import type { PublicationDraft, PublicationFile } from './publication-artifacts';
import type { PublicationFinding } from './publication-review';

export type PublicationValidationChoice = { plugin: string; binding: string };
export type PublicationValidationAcceptance = { kind: 'none' | 'bound' | 'from_sources'; ids: string[] };
export interface PublicationValidationResult {
  status: 'pass' | 'findings';
  checked: string[];
  applicable_acceptance_ids: string[];
  evidence_refs: string[];
  findings: PublicationFinding[];
  no_applicable_reason?: string;
  scope_reason?: string;
}
export interface PublicationValidationState {
  adopted: PublicationValidationChoice;
  result?: { scope_sha256: string; implementation: ReturnType<typeof publicationValidationImplementation>; validation: PublicationValidationResult };
}

const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const relative = (root: string, file: string) => path.relative(root, file).replace(/\\/g, '/');
const nonempty = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(nonempty) && new Set(value).size === value.length;

export function selectPublicationValidation(root: string, frameworkRoot: string, plugin: string, prior?: PublicationValidationState) {
  const selected = resolveDesignExtensionBindings(root, 'check', plugin, frameworkRoot).filter(binding => binding.selected);
  if (selected.length > 1) throw new Error('本单同一提供方有多个已采用的专业检查，请确定唯一绑定。');
  const binding = selected[0];
  if (!binding) {
    if (prior) throw new Error(`本单已采用的专业检查 ${prior.adopted.plugin}:${prior.adopted.binding} 目前不可用。`);
    return undefined;
  }
  return { binding, adopted: { plugin: binding.ability, binding: binding.id } };
}

function actionImplementation(root: string, binding: ExtensionBinding, script: string) {
  const manifest = asRecord(YAML.parse(fs.readFileSync(path.join(binding.rootDir, 'manifest.yaml'), 'utf8')));
  if (!nonempty(manifest?.version)) throw new Error('本单已采用提供方的版本不可核实。');
  return { plugin: binding.ability, binding: binding.id, version: manifest.version, ref: binding.ref,
    script: { path: relative(root, script), sha256: hash(fs.readFileSync(script)) } };
}

export function publicationValidationImplementation(root: string, binding: ExtensionBinding) {
  if (!binding.enabled || binding.kind !== 'action' || binding.resource !== 'hook_script' || !binding.absPath) {
    throw new Error(`本单已采用的专业检查不可用：${binding.ability}:${binding.id} ${binding.reason ?? ''}`);
  }
  return { ...actionImplementation(root, binding, binding.absPath), validation_inputs: extensionActionInputs(root, binding) };
}

/** Host paths may differ only by drive spelling between two observations of the same signed scope. */
function signedScope(projectRoot: string, fingerprint: (project_root: string) => string) {
  const scope_sha256 = fingerprint(projectRoot);
  return { scope_sha256, matchesScope: (recorded: string) => recorded === scope_sha256
    || projectRootDriveSpellings(projectRoot).slice(1).some(spelling => fingerprint(spelling) === recorded) };
}

export function publicationArtifactMaterial(root: string, draft: PublicationDraft) {
  const views = [...new Set(draft.view_paths)].sort().map(file => {
    try { return { path: file, sha256: hash(fs.readFileSync(realProjectPath(root, file, '本单查看入口'))) }; }
    catch { return { path: file, sha256: null }; }
  });
  const actualViews = views.filter((view): view is PublicationFile => view.sha256 !== null);
  return { document: draft.document, resources: draft.resources, editor_sources: draft.editor_sources, views, actualViews };
}

interface ValidationMaterial {
  project_root: string;
  plugin_id: string;
  subject_id: string;
  request_file: string;
  basis: unknown;
  rule_refs: PublicationFile[];
  sources: PublicationFile[];
  acceptance: PublicationValidationAcceptance;
  current_scope_items?: unknown;
}

export function publicationValidationMaterial(root: string, binding: ExtensionBinding, material: ValidationMaterial, draft: PublicationDraft, rule: unknown) {
  const implementation = publicationValidationImplementation(root, binding);
  const { document, resources, editor_sources, views, actualViews } = publicationArtifactMaterial(root, draft);
  const payload = { ...material, document, resources, editor_sources, view_paths: actualViews, validation_inputs: implementation.validation_inputs };
  const { scope_sha256, matchesScope } = signedScope(payload.project_root, project_root =>
    hash(stableStringify({ payload: { ...payload, project_root }, implementation, draft_basis: draft.basis, views, rule })));
  const input = { ...payload, scope_sha256 };
  const inputFiles = [...new Set([material.request_file, ...material.sources.map(file => file.path),
    ...material.rule_refs.map(file => file.path.split('#', 1)[0]), ...implementation.validation_inputs.map(file => file.path),
    implementation.script.path, document.path, ...resources.map(file => file.path),
    ...editor_sources.map(relation => relation.source.split('#', 1)[0]), ...views.map(file => file.path)])];
  const evidenceFiles = new Set(inputFiles.filter(file => file !== implementation.script.path));
  return { input, inputFiles, evidenceFiles, implementation, scope_sha256, matchesScope };
}

function parseFindings(value: unknown, evidence: (refs: string[]) => boolean): PublicationFinding[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const findings: PublicationFinding[] = [];
  for (const item of value) {
    const finding = asRecord(item);
    if (!finding || (finding.kind !== 'counterexample' && finding.kind !== 'missing_evidence') || !nonempty(finding.problem)
      || !strings(finding.evidence) || !finding.evidence.length || !evidence(finding.evidence) || !nonempty(finding.close_condition)) return undefined;
    findings.push({ kind: finding.kind, problem: finding.problem, evidence: finding.evidence, close_condition: finding.close_condition });
  }
  return findings;
}

export function parsePublicationValidationResult(result: Record<string, unknown>, material: ReturnType<typeof publicationValidationMaterial>): PublicationValidationResult | undefined {
  const validation = asRecord(result.validation);
  if (result.scope_sha256 !== material.scope_sha256 || !validation
    || (validation.status !== 'pass' && validation.status !== 'findings') || !strings(validation.checked)
    || !strings(validation.applicable_acceptance_ids) || !strings(validation.evidence_refs) || !validation.evidence_refs.length) return undefined;
  const { acceptance } = material.input;
  if (acceptance.kind === 'none' && validation.applicable_acceptance_ids.length
    || acceptance.kind === 'bound' && stableStringify([...validation.applicable_acceptance_ids].sort()) !== stableStringify([...acceptance.ids].sort())
    || acceptance.kind === 'from_sources' && !nonempty(validation.scope_reason)
    || !validation.checked.length && (!nonempty(validation.no_applicable_reason) || validation.status !== 'pass')) return undefined;
  const evidence = (refs: string[]) => refs.every(ref => {
    const file = ref.split('#', 1)[0];
    return material.evidenceFiles.has(file) && fs.statSync(realProjectPath(material.input.project_root, file, '本单专业检查原件'), { throwIfNoEntry: false })?.isFile();
  });
  if (!evidence(validation.evidence_refs)) return undefined;
  const findings = parseFindings(validation.findings, evidence);
  if (!findings) return undefined;
  if ((validation.status === 'pass') !== (findings.length === 0)) return undefined;
  return { status: validation.status, checked: validation.checked, applicable_acceptance_ids: validation.applicable_acceptance_ids,
    evidence_refs: validation.evidence_refs, findings, ...(nonempty(validation.scope_reason) ? { scope_reason: validation.scope_reason } : {}),
    ...(nonempty(validation.no_applicable_reason) ? { no_applicable_reason: validation.no_applicable_reason } : {}) };
}

export interface PublicationSubject {
  subject: string;
  source_refs: string[];
  source_allowed: boolean;
  views: { path: string; association: 'object' | 'identified' | 'reported'; native_only: boolean }[];
  display_required: boolean;
  requirements: string[];
}

/** The provider's own reading of one signed candidate. It locates objects and differences and never establishes a pass. */
export interface PublicationDescription {
  scope_sha256: string;
  references: { from: string; to: string }[];
  subjects: PublicationSubject[];
  requires_reference_evidence: boolean;
  findings: PublicationFinding[];
}

interface DescriptionMaterial {
  project_root: string;
  plugin_id: string;
  subject_id: string;
  request_file: string;
  output_root: string;
  user_messages: { id: string; text: string }[];
  document: PublicationFile;
  resources: PublicationDraft['resources'];
  editor_sources: PublicationDraft['editor_sources'];
  view_paths: PublicationFile[];
  sources: PublicationFile[];
  rule_refs: PublicationFile[];
  display_required: boolean;
}

/** A provider without its own interpretation is received by its declarations alone, without an empty record. */
export function publicationDescriptionMaterial(root: string, binding: ExtensionBinding, payload: DescriptionMaterial) {
  if (!binding.describe) return undefined;
  const implementation = { ...actionImplementation(root, binding, path.join(binding.rootDir, binding.describe)), description_inputs: extensionActionInputs(root, binding) };
  const { scope_sha256, matchesScope } = signedScope(payload.project_root, project_root => hash(stableStringify({ payload: { ...payload, project_root }, implementation })));
  const inputFiles = [...new Set([payload.request_file, implementation.script.path, payload.document.path,
    ...[...implementation.description_inputs, ...payload.resources, ...payload.view_paths, ...payload.sources, ...payload.rule_refs].map(file => filePart(file.path)),
    ...payload.editor_sources.map(relation => filePart(relation.source))])];
  return { input: { ...payload, scope_sha256 }, inputFiles, implementation, scope_sha256, matchesScope };
}

const filePart = (ref: string) => ref.split('#', 1)[0];
const associations = ['object', 'identified', 'reported'];

export function parsePublicationDescription(result: Record<string, unknown>, material: NonNullable<ReturnType<typeof publicationDescriptionMaterial>>): PublicationDescription | undefined {
  const { input } = material;
  if (result.scope_sha256 !== material.scope_sha256 || !Array.isArray(result.references) || !Array.isArray(result.subjects)
    || typeof result.requires_reference_evidence !== 'boolean') return undefined;
  const objects = new Set([input.document.path, ...input.resources.map(file => file.path)]);
  const signed = new Set([...objects, ...input.editor_sources.map(relation => filePart(relation.source))]);
  const views = new Set([...input.resources, ...input.view_paths].map(file => file.path));
  const readable = new Set([...signed, ...views, ...[...input.sources, ...input.rule_refs].map(file => filePart(file.path))]);
  const references: PublicationDescription['references'] = [];
  const unresolved: PublicationDescription['references'] = [];
  for (const item of result.references) {
    const row = asRecord(item);
    if (!nonempty(row?.from) || !signed.has(filePart(row.from)) || !nonempty(row.to)) return undefined;
    (readable.has(filePart(row.to)) ? references : unresolved).push({ from: row.from, to: row.to });
  }
  const subjects: PublicationSubject[] = [];
  for (const item of result.subjects) {
    const row = asRecord(item);
    if (!nonempty(row?.subject) || !objects.has(filePart(row.subject)) || subjects.some(other => other.subject === row.subject)
      || !strings(row.source_refs) || !row.source_refs.every(ref => signed.has(filePart(ref))) || !row.source_refs.some(ref => filePart(ref) === filePart(row.subject as string))
      || typeof row.source_allowed !== 'boolean' || typeof row.display_required !== 'boolean' || !strings(row.requirements) || !Array.isArray(row.views)) return undefined;
    const actual: PublicationSubject['views'] = [];
    for (const value of row.views) {
      const view = asRecord(value);
      if (!nonempty(view?.path) || !views.has(view.path) || typeof view.native_only !== 'boolean' || !associations.includes(view.association as string)
        || view.association === 'object' && view.path !== row.subject) return undefined;
      actual.push({ path: view.path, association: view.association as PublicationSubject['views'][number]['association'], native_only: view.native_only });
    }
    subjects.push({ subject: row.subject, source_refs: row.source_refs, source_allowed: row.source_allowed, views: actual,
      display_required: row.display_required, requirements: row.requirements });
  }
  // A missing target can only be named, so each difference must also be anchored in material that was actually signed.
  const findings = parseFindings(result.findings, refs => refs.some(ref => readable.has(filePart(ref))));
  if (!findings) return undefined;
  // A real reference to an unlisted or missing file is a gap of this receipt; it neither adds the file nor passes silently.
  for (const { from, to } of unresolved) if (!findings.some(finding => finding.evidence.some(ref => filePart(ref) === filePart(to)))) {
    findings.push({ kind: 'counterexample', problem: `成果引用的目标未列入本次正式资源或获准来源：${to}`, evidence: [...new Set([from, to])],
      close_condition: `补齐并列出正式资源 ${filePart(to)}，或更正该引用。` });
  }
  return { scope_sha256: material.scope_sha256, references, subjects, requires_reference_evidence: result.requires_reference_evidence, findings };
}
