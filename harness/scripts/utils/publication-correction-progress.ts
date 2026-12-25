import { createHash } from 'crypto';
import { stableStringify } from './evidence-bytes';
import type { PhaseInvocationSnapshot } from './phase-write-boundary';
import type { PublicationCollectionFinding, PublicationReadyReply, PublicationWriteScope } from './publication-artifacts';
import type { PublicationValidationResult } from './publication-validation';

interface NativeIssue {
  id: string;
  kind: string;
  target: string;
  /** Files named by a provider difference that did not exist when it was reported. */
  missing?: string[];
}

interface ValidationIssues {
  ids: string[];
  checked: string[];
  acceptance: string[];
  identities: Record<string, string[]>;
  missing_counts: Record<string, number>;
  unknown_missing: number;
}

/** The unresolved machine facts and credits for distinct, actually demonstrated improvements. */
export interface PublicationCorrectionProgress {
  basis_sha256: string;
  unsuccessful: number;
  closed: string[];
  collector?: NativeIssue[];
  native_best?: Record<string, number>;
  validator?: ValidationIssues;
  validator_scope?: string;
  last_author?: string;
  pending?: { author: string; offered: boolean; improved: boolean };
}

const hash = (value: unknown) => createHash('sha256').update(stableStringify(value)).digest('hex');
const sorted = (values: string[]) => [...new Set(values)].sort();
const comparable = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
const plainPath = (value: string) => comparable(value.split('#', 1)[0].replace(/\\/g, '/'));
const nativeGroups = ['described', 'missing_document', 'missing_resource', 'missing_receipt_file', 'missing_editor_resource',
  'duplicate_editor_source', 'empty_editor_source', 'missing_editor_source', 'misplaced_production', 'undisclosed_resource', 'missing_attachment'];

export function currentCorrectionProgress(previous: PublicationCorrectionProgress | undefined, basis: string): PublicationCorrectionProgress {
  return previous?.basis_sha256 === basis ? previous : { basis_sha256: basis, unsuccessful: 0, closed: [] };
}

function noteClosures(progress: PublicationCorrectionProgress, current: string[], previous: string[], closed: string[]) {
  const known = new Set(progress.closed);
  const regression = current.some(id => known.has(id) && !previous.includes(id));
  const improved = closed.some(id => !known.has(id)) && !regression;
  for (const id of closed) known.add(id);
  progress.closed = [...known].sort();
  return { improved, regression, sameIssues: current.length === previous.length && current.every(id => previous.includes(id)) };
}

/** A provider difference is identified by its actual files, kind and close condition; reworded explanations and moved lines are not new facts. */
function collectorIssues(failure: PublicationCollectionFinding, present: (file: string) => boolean): NativeIssue[] {
  const repeated = new Map<string, number>();
  const described = failure.described.map(({ kind, evidence, close_condition }) => {
    const files = sorted(evidence.map(plainPath));
    const key = hash({ kind, files, close_condition });
    const position = repeated.get(key) ?? 0;
    repeated.set(key, position + 1);
    const missing = files.filter(file => !present(file));
    return { id: `collector:${key}:${position}`, kind: 'described', target: files.join('、'), ...(missing.length ? { missing } : {}) };
  });
  const native = failure.issues.flatMap(issue => issue.targets.map(file => {
    const target = plainPath(file);
    return { id: 'collector:' + hash({ kind: issue.kind, target }), kind: issue.kind, target };
  }));
  return [...new Map([...described, ...native].map(issue => [issue.id, issue])).values()];
}

function receiptObjectSatisfied(issue: NativeIssue, scope: PublicationWriteScope, ready: PublicationReadyReply, present: (file: string) => boolean, snapshot: PhaseInvocationSnapshot): boolean {
  const target = issue.target;
  if (issue.kind === 'described') {
    return !!issue.missing?.length && issue.missing.every(file => present(file) && (file === comparable(scope.document)
      || scope.declarations.some(declaration => declaration.delivery !== 'production'
        && (file === comparable(declaration.path) || declaration.match === 'directory' && file.startsWith(comparable(declaration.path) + '/')))));
  }
  if (issue.kind === 'missing_document' || issue.kind === 'missing_attachment') return true; // Rechecked in full by every scan with a readable entry.
  const listed = () => ready.resources?.some(file => comparable(file) === target) === true;
  if (issue.kind === 'undisclosed_resource') return present(target) && listed();
  if (issue.kind === 'missing_editor_resource') return present(target)
    && (listed() || scope.declarations.some(declaration => declaration.match === 'exact' && comparable(declaration.path) === target));
  if (issue.kind === 'missing_resource' || issue.kind === 'missing_receipt_file') {
    return present(target) || scope.declarations.some(declaration => declaration.match === 'directory' && comparable(declaration.path) === target
      && snapshot.entries.some(entry => entry.kind === 'file' && comparable(entry.path).startsWith(target + '/')));
  }
  const relations = (ready.editor_sources ?? []).filter(relation => plainPath(relation.resource) === target);
  if (issue.kind === 'missing_editor_source' || issue.kind === 'duplicate_editor_source') {
    // A complete collection scan checked the disclosed relation and its source, including actual content and authorization.
    return present(target) && relations.length === 1 && present(plainPath(relations[0].source));
  }
  return false;
}

export function observeCollectorFailure(progress: PublicationCorrectionProgress, failure: PublicationCollectionFinding, scope: PublicationWriteScope,
  ready: PublicationReadyReply, snapshot: PhaseInvocationSnapshot) {
  const previous = progress.collector ?? [];
  const present = (file: string) => snapshot.entries.some(entry => entry.kind === 'file' && comparable(entry.path) === file);
  const current = collectorIssues(failure, present);
  const currentIds = current.map(issue => issue.id);
  const best = progress.native_best ??= {};
  const count = (issues: NativeIssue[], group: string) => issues.filter(issue => issue.kind === group).length;
  if (!failure.contentChecked) {
    // Without a readable, interpreted entry nothing can be claimed about previous content differences and relations.
    best.missing_document = Math.min(best.missing_document ?? Infinity, count(current, 'missing_document'));
    progress.collector = [...new Map([...previous, ...current].map(issue => [issue.id, issue])).values()];
    return noteClosures(progress, currentIds, previous.map(issue => issue.id), []);
  }
  const closed = previous.filter(issue => {
    if (currentIds.includes(issue.id)) return false;
    const group = issue.kind;
    const remaining = count(current, group);
    const priorBest = best[group] ?? count(previous, group);
    // A verified object can close a real obligation even when its group previously had no outstanding issues.
    return remaining < priorBest || remaining <= count(previous, group) && receiptObjectSatisfied(issue, scope, ready, present, snapshot);
  });
  for (const group of nativeGroups) {
    const remaining = count(current, group);
    // An editor-source obligation arises when its actual resource exists. Before any such difference has
    // been observed, an empty group does not establish that the later obligations were already fulfilled.
    if (group === 'missing_editor_source' && best[group] === undefined && remaining === 0) continue;
    best[group] = Math.min(best[group] ?? Infinity, remaining);
  }
  progress.collector = current;
  return noteClosures(progress, currentIds, previous.map(issue => issue.id), closed.map(issue => issue.id));
}

export function observeCollectorPass(progress: PublicationCorrectionProgress): boolean {
  const previous = progress.collector ?? [];
  const best = progress.native_best ??= {};
  const closed = previous.filter(issue => best[issue.kind] !== 0).map(issue => issue.id);
  for (const group of nativeGroups) if (group !== 'missing_editor_source' || best[group] !== undefined) best[group] = 0;
  delete progress.collector;
  return noteClosures(progress, [], previous.map(issue => issue.id), closed).improved;
}

function containsIdentity(text: string, id: string): boolean {
  const literal = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^A-Za-z0-9_-])${literal}(?![A-Za-z0-9_-])`).test(text);
}

function validationIssues(result: PublicationValidationResult): ValidationIssues {
  const checked = sorted(result.checked);
  const acceptance = sorted(result.applicable_acceptance_ids);
  const scopeIds = sorted([...checked, ...acceptance]);
  const groups = new Map<string, number>();
  const identified: Record<string, string[]> = {};
  const missingCounts: Record<string, number> = {};
  let unknownMissing = 0;
  for (const finding of result.findings) {
    const identities = scopeIds.filter(id => containsIdentity(finding.problem, id) || containsIdentity(finding.close_condition, id));
    const group = identities.length ? 'validator:identified:' + hash(identities) : 'validator:generic';
    if (identities.length) identified[group] = identities;
    if (finding.kind === 'missing_evidence') {
      if (identities.length) missingCounts[group] = (missingCounts[group] ?? 0) + 1;
      else unknownMissing++;
      continue;
    }
    // A checked or applicable ID establishes a concrete object. Without one, the actual number of outstanding
    // differences is reliable, but changing explanations, file names and evidence locations are not distinct accomplishments.
    groups.set(group, (groups.get(group) ?? 0) + 1);
  }
  const ids = [...groups].flatMap(([key, count]) => Array.from({ length: count }, (_, index) => `${key}:${index + 1}`));
  return { ids: sorted(ids), checked, acceptance, identities: identified, missing_counts: missingCounts, unknown_missing: unknownMissing };
}

export function observeValidation(progress: PublicationCorrectionProgress, scope: string, result: PublicationValidationResult) {
  const scopeChanged = !!progress.validator_scope && progress.validator_scope !== scope;
  if (scopeChanged) {
    // The actual adopted rule or its dependencies changed, which gives an authorized new factual basis for this check.
    progress.unsuccessful = 0;
    progress.closed = progress.closed.filter(id => !id.startsWith('validator:'));
    delete progress.validator;
  }
  progress.validator_scope = scope;
  const previous = progress.validator;
  const current = validationIssues(result);
  const comparableCoverage = !previous || previous.checked.every(check => current.checked.includes(check))
    && stableStringify(previous.acceptance) === stableStringify(current.acceptance);
  const proven = result.status === 'pass' || comparableCoverage && current.unknown_missing <= (previous?.unknown_missing ?? 0);
  const old = previous?.ids ?? [];
  const hasUnidentified = current.ids.some(id => id.startsWith('validator:generic:'));
  const newMissingIds = new Set(Object.entries(current.missing_counts).flatMap(([group, count]) =>
    count > (previous?.missing_counts?.[group] ?? 0) ? current.identities[group] : []));
  const missing = (id: string) => (previous?.identities?.[id.slice(0, id.lastIndexOf(':'))] ?? []).some(identity => newMissingIds.has(identity));
  const closed = proven ? old.filter(id => !current.ids.includes(id) && !missing(id) && (result.status === 'pass'
    || current.ids.length < old.length || !id.startsWith('validator:generic:') && !hasUnidentified)) : [];
  if (result.status === 'pass') delete progress.validator;
  else progress.validator = current;
  const change = noteClosures(progress, current.ids, old, closed);
  return { ...change, improved: scopeChanged || change.improved };
}

export function rememberCollectorPass(progress: PublicationCorrectionProgress, author: string, offered: boolean, improved: boolean): void {
  if (progress.pending?.author === author || progress.last_author === author) return;
  progress.pending = { author, offered, improved };
}

/** A single author handback can lead to both receipt and validation; consume its opportunity once. */
export function consumeCorrectionFailure(progress: PublicationCorrectionProgress, author: string, offered: boolean, improved: boolean,
  regression: boolean, exactRepeat: boolean): { paused: boolean; replay: boolean } {
  const pending = progress.pending?.author === author ? progress.pending : undefined;
  if (progress.last_author === author) return { paused: false, replay: exactRepeat };
  const handled = offered || !!pending?.offered;
  const advanced = !regression && (improved || !!pending?.improved);
  if (advanced) progress.unsuccessful = 0;
  else if (handled) progress.unsuccessful = Math.min(2, progress.unsuccessful + 1);
  progress.last_author = author;
  delete progress.pending;
  return { paused: handled && (exactRepeat || progress.unsuccessful >= 2), replay: false };
}

export function finishCorrectionCheck(progress: PublicationCorrectionProgress, improved: boolean): void {
  if (improved || progress.pending?.improved) progress.unsuccessful = 0;
  if (progress.pending) progress.last_author = progress.pending.author;
  delete progress.pending;
}

/** New files already reported as undisclosed stay the author's to list or remove; an unchanged repeat does not turn them into older files. */
export function undisclosedPublicationFiles(progress?: PublicationCorrectionProgress): string[] {
  return (progress?.collector ?? []).filter(issue => issue.kind === 'undisclosed_resource').map(issue => issue.target);
}
