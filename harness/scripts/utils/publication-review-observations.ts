import * as fs from 'fs';
import { createHash } from 'crypto';
import { realProjectPath } from './project-relative-path';
import type { PublicationDraft, PublicationFile } from './publication-artifacts';
import type { PublicationFinding, PublicationObservation, PublicationVerdict } from './publication-review';
import type { PublicationReviewAccess } from './publication-review-access';
import type { PublicationSubject } from './publication-validation';

type ReviewView = PublicationSubject['views'][number] & PublicationFile;
/** A provider-located object with the current bytes of its viewing files. */
export type PublicationReviewSubject = Omit<PublicationSubject, 'views'> & { views: ReviewView[] };

export interface PublicationReviewProjection {
  document: PublicationFile;
  documentLines: number;
  subjects: PublicationReviewSubject[];
  evidence: string[];
}

interface ProjectionOptions {
  /** Objects from the provider's current description; a provider without one leaves only the declared files. */
  subjects?: readonly PublicationSubject[];
  displayRequired?: boolean;
  ruleRefs?: readonly PublicationFile[];
  sources?: readonly { path: string }[];
  views?: readonly PublicationFile[];
  knowledgePath?: string;
}

const samePath = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const filePart = (ref: string) => ref.split('#', 1)[0];

export function publicationReviewProjection(root: string, draft: PublicationDraft, options: ProjectionOptions): PublicationReviewProjection {
  const { document, resources, editor_sources } = draft;
  const bytes = fs.readFileSync(realProjectPath(root, document.path, '本单当前独审原件'));
  if (createHash('sha256').update(bytes).digest('hex') !== document.sha256) throw new Error(`本单独审原件实际版本已变化：${document.path}`);
  const views = options.views ?? [];
  const identities = new Map([...views, ...resources].map(file => [file.path, file.sha256]));
  const subjects = (options.subjects ?? []).map(subject => ({ ...subject,
    // An adopted display rule stands even when the provider omitted it for one of its objects.
    display_required: subject.display_required || options.displayRequired === true,
    requirements: options.displayRequired && !subject.display_required
      ? [...subject.requirements, `已采用规则明确要求实际显示：${options.ruleRefs?.map(ref => ref.path).join('、') || '本单成文规则'}`] : subject.requirements,
    views: subject.views.map(view => ({ ...view, sha256: identities.get(view.path)! })) }));
  const evidence = new Set([document.path, ...resources.map(file => file.path), ...editor_sources.flatMap(source => [source.source, filePart(source.source)]),
    ...views.map(view => view.path), ...[...options.ruleRefs ?? [], ...options.sources ?? []].flatMap(file => [file.path, filePart(file.path)]),
    ...(options.knowledgePath ? [options.knowledgePath] : [])]);
  return { document, documentLines: bytes.toString('utf8').split('\n').length, subjects, evidence: [...evidence] };
}

const fragmentOf = (ref: string) => ref.split('#', 2)[1];
/** Fragments that the provider signed as separate objects or their source. Any other fragment is an ordinary reading position. */
const objectLocators = (projection: PublicationReviewProjection) =>
  projection.subjects.flatMap(({ subject, source_refs }) => [subject, ...source_refs]).filter(ref => fragmentOf(ref));
const isObjectLocator = (projection: PublicationReviewProjection, ref: string) => objectLocators(projection).some(locator => samePath(locator, ref));

function knownRef(projection: PublicationReviewProjection, ref: string): boolean {
  const file = filePart(ref);
  const fragment = fragmentOf(ref);
  if (!projection.evidence.some(evidence => samePath(filePart(evidence), file))) return false;
  if (!fragment || isObjectLocator(projection, ref)) return true;
  if (samePath(file, projection.document.path)) {
    const lines = /^L(\d+)(?:-L?(\d+))?$/.exec(fragment);
    if (lines) return Number(lines[1]) >= 1 && Number(lines[2] ?? lines[1]) >= Number(lines[1])
      && Number(lines[2] ?? lines[1]) <= projection.documentLines;
  }
  // A number outside a signed family of numbered objects names an object that does not exist.
  const family = (value: string) => /^(.*\D)\d+$/.exec(value)?.[1].toLowerCase();
  return !family(fragment) || !objectLocators(projection).some(locator => samePath(filePart(locator), file) && family(fragmentOf(locator)) === family(fragment));
}

function refersTo(evidence: string[], ref: string, projection: PublicationReviewProjection): boolean {
  return evidence.some(candidate => samePath(filePart(candidate), filePart(ref))
    && (!isObjectLocator(projection, ref) || !isObjectLocator(projection, candidate) || samePath(candidate, ref)));
}

function displayAccess(view: ReviewView, access?: PublicationReviewAccess): 'native' | 'signed' | undefined {
  if (access?.capability === 'text-only') return undefined;
  const latest = access?.images.filter(image => samePath(image.path, view.path)).at(-1);
  if (latest) return latest.sha256 === view.sha256 && latest.read === 'success' ? 'native' : undefined;
  if (view.native_only) return undefined;
  return access?.signedImages.some(image => samePath(image.path, view.path) && image.sha256 === view.sha256) ? 'signed' : undefined;
}

function concreteFinding(text: string): boolean {
  return !/^(?:(?:已(?:查看|观察|核对|检查|审读)|看过|已阅|正确|通过|无问题|满足|ok|pass|reviewed|looks good)[。.!！,，\s]*)+$/i.test(text.trim());
}

const normalizedFinding = (finding: string) => finding.replace(/[\s。.!！,，]/g, '').toLowerCase();

function actualDisplay(subject: PublicationReviewSubject, observation: PublicationObservation, verdict: PublicationVerdict,
  projection: PublicationReviewProjection, access?: PublicationReviewAccess): boolean {
  return subject.views.some(view => {
    if (!observation.evidence.some(ref => samePath(ref, view.path)) || !displayAccess(view, access)) return false;
    if (view.association !== 'reported') return true;
    // For an unbound viewing file, repeated generic statements cannot establish different objects' correspondence.
    return !(verdict.observations ?? []).some(other => other.basis === 'display' && !samePath(other.subject, subject.subject)
      && projection.subjects.some(item => samePath(item.subject, other.subject)) && other.evidence.some(ref => samePath(ref, view.path))
      && normalizedFinding(other.finding) === normalizedFinding(observation.finding));
  });
}

function needsDisplay(subject: PublicationReviewSubject, projection: PublicationReviewProjection, access?: PublicationReviewAccess): boolean {
  if (subject.display_required || !subject.source_allowed) return true;
  return subject.views.some(view => {
    if (view.association === 'reported' && projection.subjects.filter(item => item.views.some(candidate => samePath(candidate.path, view.path))).length > 1) return false;
    const available = displayAccess(view, access);
    return available === 'native' || available === 'signed' && access?.capability === 'image';
  });
}

export function publicationReviewObservationIssues(projection: PublicationReviewProjection, verdict: PublicationVerdict,
  access?: PublicationReviewAccess): PublicationFinding[] {
  if (verdict.status !== 'ready') return [];
  const findings: PublicationFinding[] = [];
  if (verdict.invalid_observations) findings.push({ kind: 'missing_evidence', problem: '独立观察回报缺必要字段或结构不可核。',
    evidence: [projection.document.path], close_condition: '以 observations 数组交回每项 subject、basis、evidence、finding 的完整当前观察。' });
  const checked = new Map<string, Set<PublicationObservation['basis']>>();
  for (const observation of verdict.observations ?? []) {
    const subject = projection.subjects.find(item => samePath(item.subject, observation.subject));
    const invalidRefs = [...new Set([observation.subject, ...observation.evidence].filter(ref => !knownRef(projection, ref)))];
    // A source statement about another signed file is allowed as extra evidence; it covers no object.
    const statement = !subject && observation.basis === 'source' && refersTo(observation.evidence, observation.subject, projection);
    const related = subject && subject.source_refs.every(ref => refersTo(observation.evidence, ref, projection));
    const valid = !invalidRefs.length && concreteFinding(observation.finding) && (statement || subject && related && (observation.basis === 'source'
      ? subject.source_allowed : actualDisplay(subject, observation, verdict, projection, access)));
    if (valid) {
      if (subject) {
        const bases = checked.get(subject.subject) ?? new Set();
        bases.add(observation.basis);
        checked.set(subject.subject, bases);
      }
    } else {
      const detail = invalidRefs.length ? `无效引用：${invalidRefs.join('、')}` : `回报依据：${observation.evidence.join('、')}`;
      findings.push({ kind: 'missing_evidence', problem: `独立观察的对象或依据不可核实：${observation.subject} (${observation.basis})，${detail}`,
        evidence: [subject?.subject ?? projection.document.path], close_condition: '指向当前实际对象、获准同版原件与具体核对所见，修正无法支持该结论的依据。' });
    }
  }
  for (const subject of projection.subjects) {
    const bases = checked.get(subject.subject);
    const display = needsDisplay(subject, projection, access);
    if (bases?.has('display') || !display && bases?.has('source')) continue;
    findings.push({ kind: 'missing_evidence', problem: display ? `当前成果对象缺必要实际显示观察：${subject.subject}`
      : `当前成果对象缺业务含义观察：${subject.subject}`, evidence: [subject.subject],
      close_condition: display ? '取得并核对当前实际显示，交回该对象的具体所见及同版依据。' : '直接核当前最终表达的业务关系，交回该对象的具体结论及实际原件定位。' });
  }
  return findings;
}
