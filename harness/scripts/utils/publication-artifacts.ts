import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { asRecord } from './component-blueprint-model';
import { parsePublicationReplyObject } from './publication-reply';
import { isInsideProjectRoot, realProjectPath, validateProjectRelativePath } from './project-relative-path';
import type { PhaseWriteDomain } from './repair-responsibility';
import type { ExtensionBinding, ExtensionPublicationWritePath } from './types';
import type { PublicationFinding } from './publication-review';

export interface PublicationFile { path: string; sha256: string }
export interface PublicationResource extends PublicationFile { remote_name?: string }
export interface PublicationEditorSource { resource: string; source: string; sha256: string }
export interface PublicationReadyReply { document?: string; resources?: string[]; editor_sources?: { resource: string; source: string }[]; view_paths?: string[] }
export interface PublicationDraft {
  basis: string;
  document: PublicationFile;
  resources: PublicationResource[];
  editor_sources: PublicationEditorSource[];
  view_paths: string[];
  author_invocation?: string;
}

export interface PublicationCollectionIssue {
  kind: 'missing_document' | 'missing_resource' | 'missing_receipt_file' | 'missing_editor_resource'
    | 'duplicate_editor_source' | 'empty_editor_source' | 'missing_editor_source' | 'misplaced_production' | 'undisclosed_resource' | 'missing_attachment';
  targets: string[];
}

/** Receipt differences that the author can address within the issued scope. */
export class PublicationCollectionFinding extends Error {
  readonly issues: PublicationCollectionIssue[] = [];
  /** Concrete differences located by the provider's own interpretation of the readable content. */
  described: PublicationFinding[] = [];
  /** False when the content could not be interpreted, so nothing may be concluded about earlier content differences. */
  contentChecked = false;
  /** The readable part of the receipt; never a received draft. */
  partial?: PublicationDraft;

  constructor(readonly findings: PublicationFinding[] = []) {
    super(findings.map(finding => finding.problem).join('；'));
  }

  append(other: PublicationCollectionFinding): void {
    this.findings.push(...other.findings);
    this.issues.push(...other.issues);
  }

  describe(findings: PublicationFinding[]): void {
    this.contentChecked = true;
    this.findings.push(...findings);
    this.described = findings.filter(finding => finding.kind === 'counterexample');
  }
}

function receiptFinding(problem: string, evidence: string[], close_condition: string, kind: PublicationCollectionIssue['kind'], targets: string[]) {
  const finding = new PublicationCollectionFinding([{ kind: 'counterexample', problem, evidence, close_condition }]);
  finding.issues.push({ kind, targets });
  return finding;
}

interface ScopedResource extends ExtensionPublicationWritePath { path: string }
export interface PublicationWriteScope {
  projectRoot: string;
  outputRoot: string;
  document: string;
  declarations: ScopedResource[];
  domains: PhaseWriteDomain[];
  sources: string[];
}

const relative = (root: string, file: string) => path.relative(root, file).replace(/\\/g, '/');
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const ordered = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const comparable = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
const within = (file: string, dir: string) => comparable(file) === comparable(dir) || comparable(file).startsWith(comparable(dir) + '/');

function physicalPath(root: string, file: string): string {
  const safe = validateProjectRelativePath(root, file, '本单成果资源');
  const requested = path.resolve(root, safe);
  const actual = realProjectPath(root, safe, '本单成果资源');
  if (relative(requested, actual) !== '') throw new Error(`成果资源不得经过重定向路径：${file}`);
  return actual;
}

function publicationFiles(root: string, file: string, directory: boolean): PublicationFile[] {
  const actual = physicalPath(root, file);
  const info = fs.lstatSync(actual, { throwIfNoEntry: false });
  if (!info) return [];
  if (directory) {
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`成果资源目录无效：${file}`);
    const result: PublicationFile[] = [];
    for (const name of fs.readdirSync(actual).sort(ordered)) {
      const child = `${file}/${name}`;
      const member = fs.lstatSync(path.resolve(root, child));
      result.push(...publicationFiles(root, child, member.isDirectory() && !member.isSymbolicLink()));
    }
    return result;
  }
  if (!info.isFile() || info.nlink !== 1 || info.isSymbolicLink()) throw new Error(`成果资源须为普通单链接文件：${file}`);
  return [{ path: file, sha256: hash(fs.readFileSync(actual)) }];
}

/** The same declarations are used to distinguish a named output from a named input, before issuing write authority. */
export function declaredPublicationOutputs(root: string, output: string, knowledge: ExtensionBinding) {
  const outputRoot = relative(root, output);
  const forbidden = ['blueprint', 'goal-runs', 'context', 'reports', 'sources', 'change-units', 'external-source', 'publication-author'];
  const qualify = (value: string, directory: boolean): string => {
    const rel = validateProjectRelativePath(output, value, '本单成果声明');
    const requested = path.resolve(output, rel);
    const local = relative(output, requested);
    const file = relative(root, requested);
    if (!local || !isInsideProjectRoot(output, requested) || forbidden.includes(local.split('/')[0].toLowerCase())
      || !directory && local.toLowerCase().endsWith('.receipt.json')) throw new Error(`本单成果资源越出专属业务位置：${value}`);
    return file;
  };
  const document = qualify(knowledge.document!, false);
  const declarations = (knowledge.writePaths ?? []).map(value => ({ ...value, path: qualify(value.path, value.match === 'directory') }));
  const paths = [document, ...declarations.map(item => item.path)];
  if (paths.some((file, index) => paths.slice(index + 1).some(other => within(file, other) || within(other, file)))) {
    throw new Error('本单成果入口及资源写域不得重叠。');
  }
  return { outputRoot, document, declarations };
}

export function resolvePublicationWriteScope(root: string, output: string, knowledge: ExtensionBinding, owner: string,
  sources: string[], excluded: string[], only: string[], protectedInputs: string[] = []): PublicationWriteScope {
  const { outputRoot, document, declarations } = declaredPublicationOutputs(root, output, knowledge);
  const protectedPaths = [...sources, ...protectedInputs, ...excluded];
  for (const declaration of [{ path: document, match: 'exact' }, ...declarations]) {
    const file = declaration.path;
    const directory = declaration.match === 'directory';
    const local = path.posix.relative(outputRoot, file);
    if (protectedPaths.some(input => within(file, input) || directory && within(input, file))) {
      throw new Error(`本单成果声明与受保护输入或用户限制重叠：${local}`);
    }
    if (only.length && !only.some(input => within(file, input))) throw new Error(`本单成果声明超出用户明确写入范围：${local}`);
    // Check existing directory members before issuing a prefix, including redirects and hard links.
    publicationFiles(root, file, directory);
  }
  const domains: PhaseWriteDomain[] = [
    { owner, kind: 'artifact', match: 'exact', path: document, source: '本单成果入口' },
    ...declarations.map(item => ({ owner, kind: 'artifact' as const, match: item.match === 'directory' ? 'prefix' as const : 'exact' as const,
      path: item.path, source: item.purpose })),
  ];
  return { projectRoot: root, outputRoot, document, declarations, domains, sources };
}

export function publicationReadyReply(output: string | undefined): PublicationReadyReply | undefined {
  try {
    const data = parsePublicationReplyObject(output);
    if (data?.status !== 'ready') return undefined;
    if (data.findings !== undefined && (!Array.isArray(data.findings) || data.findings.length)) return undefined;
    if (data.document !== undefined && typeof data.document !== 'string') return undefined;
    for (const key of ['resources', 'view_paths'] as const) {
      if (data[key] !== undefined && (!Array.isArray(data[key]) || !data[key].every(value => typeof value === 'string'))) return undefined;
    }
    if (data.editor_sources !== undefined && (!Array.isArray(data.editor_sources) || !data.editor_sources.every(value => {
      const row = asRecord(value);
      return typeof row?.resource === 'string' && typeof row.source === 'string';
    }))) return undefined;
    return data as PublicationReadyReply;
  } catch { return undefined; }
}

function disclosedFile(scope: PublicationWriteScope, file: string, scratch?: string): PublicationFile {
  if (!scope.domains.some(domain => domain.match === 'exact' ? comparable(file) === comparable(domain.path) : within(file, domain.path))
    && !(scratch && within(file, scratch))) throw new Error(`交回位置超出本单授权：${file}`);
  const found = publicationFiles(scope.projectRoot, file, false)[0];
  if (!found && scratch && within(file, scratch)) throw new Error(`临时查看文件缺失：${file}`);
  if (!found) throw receiptFinding(`交回文件缺失：${file}`, [scope.document, file], '补齐本次授权内的实际文件，或更正交回关系。', 'missing_receipt_file', [file]);
  return found;
}

const readyPath = (root: string, file: string): string => relative(root, physicalPath(root, file));

function isDeclaredPublicationResource(scope: PublicationWriteScope, file: string): boolean {
  return scope.declarations.some(declaration => declaration.delivery !== 'production' && (declaration.match === 'exact'
    ? comparable(declaration.path) === comparable(file) : within(file, declaration.path)));
}

interface CollectionFacts {
  /** Files this author actually created or changed and has not yet disclosed. */
  written?: readonly string[];
  /** Digests of separately received attachments, whose copies are not undisclosed production. */
  attached?: readonly string[];
  /** Originals the user named for the archive that have no copy with the same bytes, or several and nothing that tells which one is meant. */
  uncopied?: readonly { source_ref: string; purpose: string; candidates?: readonly string[] }[];
}

export const uncopiedAttachment = ({ source_ref, purpose, candidates }: NonNullable<CollectionFacts['uncopied']>[number]): string =>
  `${source_ref}（${purpose}${candidates ? `，已有多份同字节副本，不能确定用哪一份：${candidates.join('、')}` : '，尚无副本'}）`;

/** Physical facts only. What the entry file refers to or contains is interpreted by the provider, never inferred from its format here. */
export function collectPublicationDraft(scope: PublicationWriteScope, basis: string, ready: PublicationReadyReply,
  invokeId?: string, scratch?: string, facts: CollectionFacts = {}): PublicationDraft {
  const root = scope.projectRoot;
  const listed = new Set((ready.resources ?? []).map(file => comparable(readyPath(root, file))));
  const written = new Set((facts.written ?? []).map(comparable));
  if (ready.document !== undefined && comparable(readyPath(root, ready.document)) !== comparable(scope.document)) throw new Error('交回的成果入口与本单声明不一致。');
  const document = publicationFiles(root, scope.document, false)[0];
  const documentBytes = document && fs.readFileSync(path.resolve(root, document.path));
  if (!documentBytes?.toString('utf8').trim()) throw receiptFinding('本单成果入口缺失或无内容。', [scope.document], '在本单签发的成果入口位置交付非空实际内容。',
    'missing_document', [scope.document]);
  if (hash(documentBytes) !== document.sha256) throw new Error('读取期间本单成果入口已变化。');
  // With a readable entry, gather correctable differences while still checking the remaining hard constraints.
  const correction = new PublicationCollectionFinding();
  const check = (action: () => void): void => {
    try { action(); }
    catch (error) {
      if (!(error instanceof PublicationCollectionFinding)) throw error;
      correction.append(error);
    }
  };
  const resources: PublicationResource[] = [];
  const productionFiles = new Map<string, string>();
  const requiredEditorSources = new Set<string>();
  for (const declaration of scope.declarations) {
    const members = publicationFiles(root, declaration.path, declaration.match === 'directory');
    // A declared directory only bounds writing. Its members become formal by the author's own list; older unlisted files are left alone.
    const files = declaration.match === 'exact' || declaration.delivery === 'production' ? members : members.filter(file => listed.has(comparable(file.path)));
    const undisclosed = members.filter(file => !files.includes(file) && written.has(comparable(file.path)) && !facts.attached?.includes(file.sha256)).map(file => file.path);
    if (undisclosed.length) correction.append(receiptFinding(`本次新写或改动的文件未列入正式资源：${undisclosed.join('、')}`, [scope.document, ...undisclosed],
      '在 resources 补列本次实际正式资源，或删除不属于本次成果的新文件。', 'undisclosed_resource', undisclosed));
    if (!files.length && (declaration.required || declaration.delivery === 'archive' && declaration.match === 'exact')) {
      correction.append(receiptFinding(`本单必需成果资源缺失：${declaration.path}`, [scope.document, declaration.path], '在本轮声明的正式成果位置补齐必需资源。',
        'missing_resource', [declaration.path]));
    }
    if (declaration.delivery === 'production') {
      for (const file of files) productionFiles.set(comparable(file.path), file.path);
      continue;
    }
    for (const file of files) {
      if (declaration.editor_source_required) requiredEditorSources.add(file.path);
      resources.push({ ...file, ...(declaration.delivery === 'archive' ? {
        remote_name: archiveRemoteName(declaration, file.path),
      } : {}) });
    }
  }
  resources.sort((a, b) => ordered(a.path, b.path));
  if (facts.uncopied?.length) {
    const files = facts.uncopied.map(item => item.source_ref);
    correction.append(receiptFinding(`用户点名随传的原件缺少唯一对应的同字节副本：${facts.uncopied.map(uncopiedAttachment).join('、')}`, [scope.document, ...files],
      '在本单已声明的归档位置为每份原件各留一份与原件同名的同字节副本，不改原件和当前仍适用的正文。', 'missing_attachment', files));
  }
  const names = resources.flatMap(resource => resource.remote_name ? [resource.remote_name] : []);
  if (new Set(names).size !== names.length) throw new Error('本单应传附件名称重复。');
  const misplacedProduction = new Set<string>();
  for (const file of ready.resources ?? []) {
    const normalized = readyPath(root, file);
    if (resources.some(resource => comparable(resource.path) === comparable(normalized))) continue;
    const production = productionFiles.get(comparable(normalized));
    if (production) misplacedProduction.add(production);
    else if (isDeclaredPublicationResource(scope, normalized)) {
      correction.append(receiptFinding(`交回文件缺失：${file}`, [scope.document, normalized], '补齐实际正式资源或更正交回清单。', 'missing_resource', [normalized]));
    } else throw new Error(`交回的资源不在当前正式成果声明中：${file}`);
  }
  const editor_sources: PublicationEditorSource[] = [];
  for (const relation of ready.editor_sources ?? []) {
    check(() => {
      const resourcePath = readyPath(root, relation.resource);
      const resource = resources.find(candidate => comparable(candidate.path) === comparable(resourcePath));
      if (!resource && !isDeclaredPublicationResource(scope, resourcePath)) throw new Error(`编辑源的成果关系无效：${relation.resource}`);
      const [file, ...fragment] = relation.source.split('#');
      const sourceFile = readyPath(root, file);
      const source = disclosedFile(scope, sourceFile);
      if (!resource) throw receiptFinding(`编辑源关系的正式成果缺失或未列入正式资源：${resourcePath}`, [scope.document, resourcePath, source.path],
        `补齐并列出已声明的实际正式资源 ${resourcePath} 与编辑源关系，或移除不适用的交回关系。`, 'missing_editor_resource', [resourcePath]);
      const previous = editor_sources.find(value => value.resource === resource.path);
      if (previous) throw receiptFinding(`编辑源的成果关系重复：${resource.path}`, [...new Set([resource.path, previous.source, source.path])],
        `为 ${resource.path} 仅交回唯一真实编辑源关系。`, 'duplicate_editor_source', [resource.path]);
      const sourceBytes = fs.readFileSync(path.resolve(root, source.path));
      if (hash(sourceBytes) !== source.sha256) throw new Error(`编辑源核对期间已变化：${source.path}`);
      if (!sourceBytes.toString('utf8').trim()) throw receiptFinding(`编辑源无内容：${source.path}`, [resource.path, source.path],
        '补齐对应实际编辑源或更正编辑源关系。', 'empty_editor_source', [source.path]);
      editor_sources.push({ resource: resource.path, source: sourceFile + (fragment.length ? '#' + fragment.join('#') : ''), sha256: source.sha256 });
    });
  }
  const missingEditorSources = [...requiredEditorSources].filter(file => !editor_sources.some(relation => relation.resource === file));
  if (missingEditorSources.length) correction.append(receiptFinding(`本单已声明需要编辑源的成果缺少真实编辑源关系：${missingEditorSources.join('、')}`,
    [scope.document, ...missingEditorSources], '为每个对应实际正式资源交回唯一真实编辑源关系。', 'missing_editor_source', missingEditorSources));
  editor_sources.sort((a, b) => ordered(a.resource, b.resource));
  const views = [...new Set((ready.view_paths ?? []).map(file => readyPath(root, file)))].sort(ordered);
  const available: string[] = [];
  for (const file of views) check(() => { disclosedFile(scope, file, scratch); available.push(file); });
  if (misplacedProduction.size) {
    const files = [...misplacedProduction].sort(ordered);
    correction.append(receiptFinding(`已获准的制作件错列为正式成果：${files.join('、')}`, [scope.document, ...files],
      '更正 resources，仅列本单正式成果；实际编辑源保留在 editor_sources，相应查看件保留在 view_paths，已正确的实物无需修改。', 'misplaced_production', files));
  }
  const draft = { basis, document, resources, editor_sources, view_paths: available.filter(file => !scratch || !within(file, scratch)),
    ...(invokeId ? { author_invocation: invokeId } : {}) };
  if (!correction.findings.length) return draft;
  correction.message = correction.findings.map(finding => finding.problem).join('；');
  correction.partial = draft;
  throw correction;
}

const archiveRemoteName = (declaration: ScopedResource, file: string): string => declaration.match === 'directory'
  ? path.posix.relative(declaration.path, file) : declaration.remote_name ?? path.posix.basename(file);

export function publicationResourceDeclaration(scope: Pick<PublicationWriteScope, 'declarations'>, file: string): ScopedResource | undefined {
  return scope.declarations.find(item => item.match === 'exact' ? comparable(item.path) === comparable(file) : within(file, item.path));
}

/** Every actual member of the archive area, whether or not it belongs to the current document. */
export function publicationArchiveFiles(scope: Pick<PublicationWriteScope, 'projectRoot' | 'declarations'>): (PublicationFile & { remote_name: string })[] {
  return scope.declarations.filter(item => item.delivery === 'archive').flatMap(item => publicationFiles(scope.projectRoot, item.path, item.match === 'directory')
    .map(file => ({ ...file, remote_name: archiveRemoteName(item, file.path) })));
}

export function publicationDraftFileIdentities(root: string, draft: PublicationDraft): PublicationFile[] {
  return [draft.document, ...draft.resources, ...draft.editor_sources.map(relation => ({ path: relation.source.split('#', 1)[0], sha256: relation.sha256 })),
    ...draft.view_paths.flatMap(file => publicationFiles(root, file, false))];
}
