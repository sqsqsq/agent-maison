import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { componentBlueprintPath, loadCanonicalBlueprint } from './component-blueprint-path';
import { asRecord } from './component-blueprint-model';
import { declaredFormalRequirementItems, materializedScopeItems, validateRequirementSourceMaterialization } from './blueprint-host-seams';
import { isInsideProjectRoot, realProjectPath } from './project-relative-path';
import { releaseLock, tryAcquireLock } from './goal-run-lock';
import { currentScopeItems, sameCurrentScopeItem, type CurrentScopeItem } from './blueprint-requirement-traceability';
import { designIntentHasUnquotedToken, namesOwnAction, unquotedDesignText, type AcceptedDesignIntent, type DesignIntentProposal, type RequestIntake } from './request-intake';
import { DESIGN_SOURCE_TIMING, resolveDesignExtensionBindings, runDesignExtensionAction } from './design-extension-action';
import { stableStringify } from './evidence-bytes';
import { publicationOriginalIdentity, type PublicationOriginalIdentity } from './publication-originals';
import { remoteBaseline, type RemoteBaseline } from './publication-archive';

interface ExternalDesignSelection { plugin_id: string; locator: string; user_id: string }
interface SourceWait { reason: string; unlock_condition: string }
/** 主会话只给定位。结论由框架核实，不从这里读取。 */
interface SourceInteractionLocator { basis: 'origin' | 'reply' | 'statement'; question_ref?: string; reply_ref?: string; message_ref?: string }
/** selection_sha256 是提供方自己算的材料选用版本，框架只比较是否相同，不解释内容。 */
export interface SourceInteractionInput extends SourceInteractionLocator { selection_sha256?: string }
interface SourceInteractionFact extends SourceInteractionLocator { origin_ref: string; subject_ref: string; excerpt: string; question_excerpt?: string }

export interface ExternalDesignSource extends ExternalDesignSelection {
  materialization?: string;
  material_sources?: string[];
  materialization_sha256?: string;
  materialization_content_sha256?: string;
  publication_sources?: PublicationOriginalIdentity[];
  publication_batch?: PublicationOriginalIdentity;
  replaced_materialization?: { path: string; sha256: string };
  remote_baseline?: RemoteBaseline;
  missing_materials?: Array<{ kind: string; reason: string }>;
  waiting?: SourceWait;
  /** 最近一次成功取材所依据的已核委托、答复或发言。 */
  interaction?: SourceInteractionFact;
  /** 最近一次成功核收所用的材料选用版本。 */
  selection_sha256?: string;
  /** 已要求、尚未成功核收的新选择：换过的已核原话、选用版本，以及上一次没能取成的原因。 */
  pending_selection?: { selection_sha256?: string; interaction?: SourceInteractionFact } & Partial<SourceWait>;
}

type OriginalRole = 'engineering' | 'auxiliary' | 'publication';
/** 一份已交回的材料。转换件和分片另带它们声明的原件，位置都相对所在批次。 */
interface BatchOriginal { role: OriginalRole; copies: Array<{ place: string; sha256: string }> }

interface SourceContext {
  projectRoot: string;
  frameworkRoot: string;
  blueprintId: string;
  requestFile: string;
  reportDir: string;
  intake?: Pick<RequestIntake, 'design_intent'>;
}

const pluginId = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const externalSourceDir = 'external-source';
const sha256 = /^[0-9a-f]{64}$/;
const relative = (root: string, file: string) => path.relative(root, file).replace(/\\/g, '/');
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const present = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
export function resolveDesignSourceSelection(context: Pick<SourceContext, 'projectRoot' | 'frameworkRoot'>,
  proposed: DesignIntentProposal['source'], quote: string, prior?: AcceptedDesignIntent['source']): AcceptedDesignIntent['source'] {
  if (!proposed) return prior;
  const { locator, plugin_id } = proposed;
  const bindings = resolveDesignExtensionBindings(context.projectRoot, DESIGN_SOURCE_TIMING, undefined, context.frameworkRoot);
  const named = [...new Set(bindings.map(binding => binding.ability).filter(id => designIntentHasUnquotedToken(quote, id)))];
  const enabled = [...new Set(bindings.filter(binding => binding.kind === 'action' && binding.enabled).map(binding => binding.ability))];
  if (named.length > 1 || named.length === 1 && plugin_id && plugin_id !== named[0]) {
    throw new Error('取材指认与原话点名的提供方不一致。');
  }
  const selected = named[0] ?? (plugin_id && designIntentHasUnquotedToken(quote, plugin_id) ? plugin_id : undefined)
    ?? (prior?.locator === locator ? prior.plugin_id : undefined) ?? (enabled.length === 1 ? enabled[0] : undefined);
  if (!selected) throw new Error(enabled.length ? '当前有多个取材提供方，请在原请求明确使用的插件。' : '当前缺少已启用的取材提供方；启用绑定后续办本单。');
  if (plugin_id && plugin_id !== selected) throw new Error('取材指认与已核提供方不一致。');
  return { plugin_id: selected, locator };
}

export function checkDesignSourceTransport(value: string | undefined, source?: AcceptedDesignIntent['source']): void {
  if (value !== undefined && (!source || value !== `${source.plugin_id}:${source.locator}`)) {
    throw new Error('--external-source 与已核用户取材指认不一致；须由原请求入口提交 --design-intent。');
  }
}

export function parseSourceInteraction(value: unknown): SourceInteractionInput | undefined {
  if (value === undefined) return undefined;
  const input = asRecord(typeof value === 'string' ? JSON.parse(value) : value);
  if (!input || !['origin', 'reply', 'statement'].includes(String(input.basis))
    || !Object.entries(input).every(([key, item]) => ['basis', 'question_ref', 'reply_ref', 'message_ref', 'selection_sha256'].includes(key) && present(item))) {
    throw new Error('--source-interaction 只接受 basis、question_ref、reply_ref、message_ref 定位和 selection_sha256。');
  }
  if (input.selection_sha256 !== undefined && !sha256.test(String(input.selection_sha256))) throw new Error('selection_sha256 须为 64 位小写十六进制。');
  return input as unknown as SourceInteractionInput;
}

const interactionLocator = ({ basis, question_ref, reply_ref, message_ref }: SourceInteractionLocator): SourceInteractionLocator =>
  ({ basis, ...(question_ref ? { question_ref } : {}), ...(reply_ref ? { reply_ref } : {}), ...(message_ref ? { message_ref } : {}) });

/** 与公开 interaction 查询同一核实。没有给定位时沿用本单已核的定位，仍没有就核原委托。当前进程无权核实时，才用本单留存的已核事实。 */
function readSourceInteraction(context: SourceContext, source: ExternalDesignSelection, given?: SourceInteractionLocator, known?: SourceInteractionFact) {
  const { readExtensionQuery } = require('./extension-read') as typeof import('./extension-read');
  const reply = readExtensionQuery(context.projectRoot, context.frameworkRoot, { ...interactionLocator(given ?? known ?? { basis: 'origin' }),
    kind: 'interaction', plugin_id: source.plugin_id, subject_ref: source.locator, request_file: relative(context.projectRoot, context.requestFile) });
  return reply.status === 'unavailable' && known && !given ? { status: 'ok' as const, data: known, retained: true }
    : reply as Exclude<typeof reply, { status: 'ok' }> | { status: 'ok'; data: SourceInteractionFact };
}

function componentId(context: SourceContext): string {
  const file = componentBlueprintPath(context.projectRoot, context.blueprintId);
  if (!fs.existsSync(file)) return context.blueprintId;
  const current = loadCanonicalBlueprint(context.projectRoot, context.blueprintId, { allowUnboundDraft: true }).blueprint.component_id;
  if (current === undefined) return context.blueprintId;
  if (!present(current)) throw new Error('canonical 蓝图既有 component_id 无效');
  return current;
}

function sourceDirectory(context: SourceContext, source: ExternalDesignSelection): string {
  const expected = path.join(context.reportDir, externalSourceDir, digest(JSON.stringify([source.plugin_id, source.locator])).slice(0, 24));
  const directory = realProjectPath(context.projectRoot, relative(context.projectRoot, expected), '本次取材目录');
  if (path.relative(expected, directory)) throw new Error('本次取材目录不得转向其它工作空间');
  return directory;
}

function materialFile(root: string, directory: string, filename: unknown, description: string): string {
  if (!present(filename)) throw new Error(`${description} 缺少项目内路径`);
  const file = realProjectPath(root, filename, description);
  if (file === directory || !isInsideProjectRoot(directory, file) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`${description} 不在本次调用的取材目录或尚不可读`);
  }
  return file;
}

function materialReferences(context: SourceContext, directory: string, source: Pick<ExternalDesignSource, 'materialization' | 'material_sources'>, receiving = false) {
  const root = context.projectRoot;
  const file = materialFile(root, directory, source.materialization, '物化清单');
  const bytes = fs.readFileSync(file);
  const document: unknown = JSON.parse(bytes.toString('utf8'));
  const unverified = materializedScopeItems(document);
  const sourcePaths = new Set(unverified.map(item => materialFile(root, directory,
    typeof item.source_ref === 'string' ? item.source_ref.split('#', 1)[0] : undefined, '物化来源条目')));
  sourcePaths.add(file);
  const component = componentId(context);
  const problems = validateRequirementSourceMaterialization(document, { projectRoot: root, blueprintId: context.blueprintId, componentId: component });
  if (problems.length) throw new Error(problems.map(problem => `${problem.id} ${problem.path}`).join('；'));
  const items = materializedScopeItems(document) as unknown as CurrentScopeItem[];
  const materials = [...new Set((source.material_sources ?? []).map(value => materialFile(root, directory, value, '辅助材料')))];
  if (materials.some(material => sourcePaths.has(material))) throw new Error('正式范围条目及辅助材料的文件角色冲突');
  const materialSources = materials.map(material => relative(root, material));
  const materialIdentities = materials.map((material, index) => [materialSources[index], digest(fs.readFileSync(material))]);
  const bindingSha = digest(JSON.stringify([digest(bytes), materialIdentities]));
  const inBatch = (ref: string) => path.posix.relative(relative(root, directory), ref.replace(/\\/g, '/'));
  // Compare actual engineering authority and contents across freshly acquired batch directories, wherever the manifest names them.
  const manifest = asRecord(JSON.parse(bytes.toString('utf8'), (_key, value) => typeof value === 'string'
    && value.replace(/\\/g, '/').startsWith(relative(root, directory) + '/') ? inBatch(value) : value))!;
  const manifestItems = manifest.items as Record<string, unknown>[];
  const stableItems = manifestItems.map(item => {
    const { observed_at: _observedAt, ...provenance } = asRecord(item.provenance)!;
    return stableStringify({ ...item, provenance });
  }).sort();
  // The declared original only identifies the material. Its bytes are proven on receipt and stay pinned by the accepted
  // manifest, so losing it later is a publication gap at most, never an engineering one.
  if (receiving) for (const item of asRecord(document)!.items as Record<string, unknown>[]) {
    const origin = asRecord(item.origin);
    if (origin?.path !== undefined && origin.sha256 !== 'sha256:' + digest(fs.readFileSync(materialFile(root, directory, origin.path, '声明的原件')))) {
      throw new Error(`${String(item.item_id)} 声明的原件与 origin.sha256 不一致`);
    }
  }
  const originals: BatchOriginal[] = [...manifestItems.map((item): BatchOriginal => {
    const origin = asRecord(item.origin);
    return { role: 'engineering', copies: [{ place: String(item.source_ref).split('#', 1)[0], sha256: String(item.source_sha256).slice(7) },
      ...(present(origin?.path) ? [{ place: origin.path, sha256: String(origin.sha256).slice(7) }] : [])] };
  }), ...materialIdentities.map(([file, hash]): BatchOriginal => ({ role: 'auxiliary', copies: [{ place: inBatch(file), sha256: hash }] }))];
  const { materialized_at: _materializedAt, ...producer } = asRecord(manifest.producer) ?? {};
  const engineeringIdentity = stableStringify({ ...manifest, producer, items: stableItems,
    materials: materialIdentities.map(([file, hash]) => [inBatch(file), hash]).sort((a, b) => a[0].localeCompare(b[0])) });
  return { items, materialSources, componentId: component, bindingSha, contentSha: digest(bytes), formalItems: declaredFormalRequirementItems(document),
    engineeringIdentity, sourcePaths, originals };
}

export function readExternalDesignSource(value: unknown): ExternalDesignSource | undefined {
  if (value === undefined) return undefined;
  const record = asRecord(value);
  if (!record || !present(record.plugin_id) || !pluginId.test(record.plugin_id) || !present(record.locator) || !present(record.user_id)
    || record.materialization !== undefined && (!present(record.materialization) || !present(record.materialization_sha256) || !sha256.test(record.materialization_sha256))
    || record.materialization_content_sha256 !== undefined && (!present(record.materialization_content_sha256) || !sha256.test(record.materialization_content_sha256))
    || record.material_sources !== undefined && (!Array.isArray(record.material_sources) || !record.material_sources.every(present))
    || record.publication_sources !== undefined && (!Array.isArray(record.publication_sources) || !record.publication_sources.every(validPublicationIdentity))
    || record.publication_batch !== undefined && (!validPublicationIdentity(record.publication_batch) || !record.publication_sources)
    || record.interaction !== undefined && !present(asRecord(record.interaction)?.origin_ref)
    || record.selection_sha256 !== undefined && !sha256.test(String(record.selection_sha256))
    || record.pending_selection !== undefined && !validPendingSelection(asRecord(record.pending_selection))) {
    throw new Error('原 request 的 external_source 格式无效');
  }
  if (record.remote_baseline !== undefined && !remoteBaseline(record.remote_baseline)) {
    throw new Error('原 request 的外部归档基线格式无效');
  }
  return record as unknown as ExternalDesignSource;
}

function validPendingSelection(held?: Record<string, unknown>): boolean {
  return !!held && (held.selection_sha256 !== undefined || held.interaction !== undefined)
    && (held.selection_sha256 === undefined || sha256.test(String(held.selection_sha256))) && (held.interaction === undefined || present(asRecord(held.interaction)?.origin_ref));
}

function validPublicationIdentity(value: unknown): value is PublicationOriginalIdentity {
  const entry = asRecord(value);
  return !!entry && present(entry.path) && present(entry.sha256) && sha256.test(entry.sha256);
}

/** Reuse this request's previously accepted manifest to identify scope superseded by acquisition. */
export function replacedMaterializationItems(context: SourceContext, source: ExternalDesignSource): CurrentScopeItem[] {
  return materializationItems(context, source.replaced_materialization);
}

function materializationItems(context: SourceContext, reference: ExternalDesignSource['replaced_materialization']): CurrentScopeItem[] {
  const prior = asRecord(reference);
  if (!present(prior?.path) || !present(prior.sha256) || !sha256.test(prior.sha256)) return [];
  try {
    const root = context.projectRoot;
    const base = path.join(context.reportDir, externalSourceDir);
    const file = materialFile(root, base, prior.path, '本单上次物化清单');
    const [providerDir, batch, ...rest] = path.relative(base, file).split(path.sep);
    if (!/^[a-f0-9]{24}$/.test(providerDir) || !batch.startsWith('batch-') || rest.length !== 1) return [];
    const bytes = fs.readFileSync(file);
    if (digest(bytes) !== prior.sha256) return [];
    const document = asRecord(JSON.parse(bytes.toString('utf8')));
    if (document?.blueprint_id !== context.blueprintId || document.component_id !== componentId(context)) return [];
    return materializedScopeItems(document) as unknown as CurrentScopeItem[];
  } catch { return []; }
}

function materializationToReplace(context: SourceContext, latest?: ExternalDesignSource): ExternalDesignSource['replaced_materialization'] {
  const previous = latest?.replaced_materialization;
  const acquired = latest?.materialization && latest.materialization_content_sha256
    ? { path: latest.materialization, sha256: latest.materialization_content_sha256 } : undefined;
  if (!previous || !acquired) return previous ?? acquired;
  try {
    const bound = currentScopeItems(loadCanonicalBlueprint(context.projectRoot, context.blueprintId, { allowUnboundDraft: true }).blueprint);
    const incoming = materializationItems(context, acquired);
    const contains = (item: CurrentScopeItem) => bound.some(actual => sameCurrentScopeItem(actual, item));
    if (incoming.length && incoming.every(contains) && !materializationItems(context, previous).some(contains)) return acquired;
  } catch { /* The earlier batch is still the source preparation basis while this draft is unresolved. */ }
  return previous;
}

function verifySelection(context: SourceContext, source: ExternalDesignSource) {
  const accepted = context.intake?.design_intent;
  if (accepted?.blueprint_id !== context.blueprintId || accepted.source?.plugin_id !== source.plugin_id || accepted.source.locator !== source.locator) {
    throw new Error('原外部来源未核到本单真实取材授权，准备来源后重验');
  }
}

function receivedBatch(context: SourceContext, source: ExternalDesignSource, manifest: string) {
  const batch = path.dirname(realProjectPath(context.projectRoot, manifest, '物化清单'));
  const directory = sourceDirectory(context, source);
  if (path.dirname(batch) !== directory || !path.basename(batch).startsWith('batch-')) throw new Error('物化清单不属于本次取材批次');
  return batch;
}

export function verifyExternalDesignSource(context: SourceContext, source: ExternalDesignSource) {
  verifySelection(context, source);
  // 已核的新选用还没取成时，旧批次照样留存，但不再是本单当前依据。
  const gap = source.pending_selection?.reason ? source.pending_selection : source.waiting;
  if (!source.materialization || source.pending_selection) throw new Error(gap
    ? `${source.plugin_id} ${gap.reason}。解除条件：${gap.unlock_condition}`
    : `${source.plugin_id} 尚未交回本单必需材料，准备来源后重验`);
  const batch = receivedBatch(context, source, source.materialization);
  const material = materialReferences(context, batch, source);
  if (material.bindingSha !== source.materialization_sha256
    || source.materialization_content_sha256 && source.materialization_content_sha256 !== material.contentSha) {
    throw new Error('已受理的取材清单或辅助材料已变，准备来源后重验');
  }
  return material;
}

export function currentSourceReferences(source: ExternalDesignSource, material: ReturnType<typeof verifyExternalDesignSource>) {
  const batch = path.posix.dirname(source.materialization!);
  const references = new Set([source.materialization!, ...material.materialSources, ...material.items.map(item => item.source_ref.split('#', 1)[0])]);
  return {
    references,
    otherBatch: (file: string) => file.split('/').includes(externalSourceDir) && !file.startsWith(batch + '/'),
  };
}

function publicationMaterials(root: string, directory: string, refs: unknown, engineering: Set<string>): PublicationOriginalIdentity[] {
  if (refs === undefined) return [];
  if (!Array.isArray(refs) || !refs.every(present)) throw new Error('publication_sources 必须为本批次文件路径数组');
  const identities = [...new Set(refs)].map(ref => {
    const actual = materialFile(root, directory, ref, `出版原件 ${ref}`);
    if (engineering.has(actual)) throw new Error(`出版原件与工程来源文件角色冲突：${ref}`);
    return publicationOriginalIdentity(root, ref);
  });
  return [...new Map(identities.map(identity => [identity.path, identity])).values()].sort((a, b) => a.path.localeCompare(b.path));
}

const publicationOriginals = (manifest: string, sources: readonly PublicationOriginalIdentity[]) => sources.map((item): BatchOriginal =>
  ({ role: 'publication', copies: [{ place: path.posix.relative(path.posix.dirname(manifest), item.path), sha256: item.sha256 }] }));

/** A new batch may change bytes and roles, but must account for each previously accepted original:
 * at its stable place within the batch, or as the one same file that now serves another purpose. */
function omittedOriginals(required: readonly BatchOriginal[], known: readonly BatchOriginal[], incoming: readonly BatchOriginal[]): string[] {
  const holding = (batch: readonly BatchOriginal[], hash: string) => {
    // 阅读稿、分片和它们的原件是同一件，按声明的原件计。不同原件碰巧同字节时，仍分不清是哪一件。
    const same = batch.filter(item => item.copies.some(copy => copy.sha256 === hash)).map(item => ({ role: item.role, original: item.copies.at(-1)!.place }));
    return new Set(same.map(item => item.original)).size === 1 ? [...new Set(same.map(item => item.role))].sort().join() : undefined;
  };
  const places = new Set(incoming.flatMap(item => item.copies.map(copy => copy.place)));
  return [...new Set(required.filter(item => !item.copies.some(({ place, sha256: hash }) => {
    if (place && !place.startsWith('../') && places.has(place)) return true;
    const before = holding(known, hash), now = holding(incoming, hash);
    return !!before && !!now && before !== now;
  })).map(item => item.copies[0].place))];
}

/** 说某样东西不再使用：“说明不用了”“不再使用说明”“只用两张”。“不用归档”拒绝的是一个动作，不是材料。 */
const EXCLUDES = new RegExp([String.raw`(?:不(?:再|需要)*(?:用|要|需要|采用|使用)|别再?(?:用|要)|(?:去|撤|删|拿)掉|撤下|删除|移除|剔除|排除|弃用|作废)[了吧啦\s]*$`,
  String.raw`(?:不再|不要|别再?)(?:用|采用|使用)|不(?:采用|使用)`, String.raw`[只仅]需?(?:用|采用|使用|取|选)(?!\s*在?本地)`, String.raw`(?:去|撤|删|拿)掉[^的里中上]{1,12}$`].join('|'), 'u');
/** 已核的原话里有没有说哪些材料不再使用。只看有没有这层意思，不解释说的是哪一件。补充、答“不补了”、拒绝归档或施工，以及换一句原话定位，都不是撤件。 */
function dropsMaterial({ basis, excerpt, question_excerpt }: SourceInteractionFact): boolean {
  const clauses = (text: string) => unquotedDesignText(text).split(/[，,。！!；;\r\n]|[？?]/u).map(clause => clause.replace(/(?:不[要能得可]|别|勿)再?(?:去掉|漏|少|丢|落|删|撤)[^，,]*/gu, '').trim());
  const drops = (clause: string) => EXCLUDES.test(clause) && !namesOwnAction.test(clause);
  const said = clauses(excerpt);
  if (basis !== 'reply') return said.some(drops);
  const lines = (question_excerpt ?? '').split('\n'), asked = clauses(lines.join('\n').replace(/(?:[，,\s]*(?:可以|行|好|对))?吗?[？?]/gu, '？'));
  // 单答“不用了”，说的是问题里的事：问的是还补不补、要不要归档，就与撤件无关。
  const bare = /^(?:不(?:再|需要)*(?:用|要|需要)|算了)[了吧啦\s]*$/u, additive = asked.some(clause => /补|加|增/u.test(clause) || namesOwnAction.test(clause));
  return said.some(clause => drops(clause) && !(additive && bare.test(clause)))
    // 答“可以”认的是问题里的话，选了选项认的是那一项的说明。
    || /^(?:可以|好|是|对|行|同意|确认|嗯|没问题)/u.test(said[0]) && asked.some(drops)
    || lines.some(line => line.startsWith(`- ${excerpt.trim()}`) && clauses(line).some(drops));
}

/** Whether any of these documents links the file, resolved from the document's own place in its batch. */
function linksFile(root: string, manifest: string, documents: readonly string[], place: string): boolean {
  const batch = path.posix.dirname(manifest);
  return documents.some(ref => {
    const file = ref.split('#', 1)[0], folder = path.posix.dirname(path.posix.relative(batch, file));
    return fs.readFileSync(path.join(root, file), 'utf8').split(/[\s()<>"']+/).some(target =>
      path.posix.join(folder, target) === place || path.posix.join(encodeURI(folder), target) === encodeURI(place));
  });
}

/** The separately acquired publication batch must still prove its own originals. */
export function verifyExternalPublicationSources(context: SourceContext, source: ExternalDesignSource): PublicationOriginalIdentity[] {
  verifySelection(context, source);
  if (!source.publication_sources?.length) return [];
  const root = context.projectRoot;
  const manifest = source.publication_batch?.path ?? source.materialization;
  if (!manifest) throw new Error('已受理出版原件缺少取材批次');
  const batch = receivedBatch(context, source, manifest);
  const file = materialFile(root, batch, manifest, '出版取材物化清单');
  const bytes = fs.readFileSync(file);
  if (digest(bytes) !== (source.publication_batch?.sha256 ?? source.materialization_content_sha256)) {
    throw new Error('已受理出版原件的取材批次已改变，准备来源后重验');
  }
  const document = asRecord(JSON.parse(bytes.toString('utf8')));
  if (document?.blueprint_id !== context.blueprintId || document.component_id !== componentId(context)) throw new Error('出版原件不属于本单');
  const engineering = new Set([file, ...materializedScopeItems(document).map(item =>
    realProjectPath(root, String(item.source_ref).split('#', 1)[0], '正式范围来源'))]);
  if (manifest === source.materialization) for (const ref of source.material_sources ?? []) {
    engineering.add(materialFile(root, batch, ref, '辅助材料'));
  }
  const actual = publicationMaterials(root, batch, source.publication_sources.map(entry => entry.path), engineering);
  if (stableStringify(actual) !== stableStringify(source.publication_sources)) {
    const changed = source.publication_sources.filter(entry => !actual.some(item => item.path === entry.path && item.sha256 === entry.sha256));
    throw new Error(`已受理出版原件已变化：${changed.map(item => item.path).join('、')}，准备来源后重验`);
  }
  if (source.waiting) throw new Error('本单出版来源仍有未完成的取材缺口');
  return actual;
}

export function publicationIdentity(source: ExternalDesignSource) {
  if (!source.publication_sources?.length) return '[]';
  const batch = path.posix.dirname(source.publication_batch?.path ?? source.materialization!);
  return stableStringify((source.publication_sources ?? []).map(item =>
    [path.posix.relative(batch, item.path), item.sha256]).sort());
}

export async function acquireExternalDesignSource(context: SourceContext & { intake?: RequestIntake }, input: {
  retained?: ExternalDesignSource; deadline?: string; signal?: AbortSignal;
  refreshPublication?: boolean;
  interaction?: SourceInteractionInput;
  /** 本单已由原 Goal 办理：只登记已核的新选择，由它续办时取材。 */
  recordOnly?: boolean;
  persist: (source: ExternalDesignSource) => void;
}): Promise<ExternalDesignSource | undefined> {
  const intent = context.intake?.design_intent;
  if (intent?.blueprint_id !== context.blueprintId || !intent.source) return undefined;
  const selected = { ...intent.source, user_id: intent.evidence.user_id };
  const sourceRoot = sourceDirectory(context, selected);
  const lockPath = path.join(sourceRoot, '.acquisition.lock');
  fs.mkdirSync(sourceRoot, { recursive: true });
  const lock = tryAcquireLock(lockPath, { run_mode: 'authoritative' });
  if (!lock) throw new Error(`${selected.plugin_id} 正在为同一原请求取材，等待该调用交回后接续`);
  try {
    const latest = fs.existsSync(context.requestFile)
      ? readExternalDesignSource(JSON.parse(fs.readFileSync(context.requestFile, 'utf8')).external_source) : input.retained;
    const retained = latest?.plugin_id === selected.plugin_id && latest.locator === selected.locator ? latest : undefined;
    let retainedEngineering: ReturnType<typeof verifyExternalDesignSource> | undefined;
    // 已送达的批次和尚未取成的新选择分开记：取成之前旧件原样留存，但不算新选择的交付。
    const held = retained?.pending_selection;
    const resumed = retained && { ...retained, ...selected };
    delete resumed?.pending_selection;
    let usable = false;
    if (resumed) try {
      retainedEngineering = verifyExternalDesignSource(context, resumed);
      if (input.refreshPublication) verifyExternalPublicationSources(context, resumed);
      usable = true;
    } catch { /* Reacquire invalid or unavailable inputs through the same request authority. */ }
    let interaction = input.interaction && (retained || input.recordOnly) ? readSourceInteraction(context, selected, input.interaction) : undefined;
    if (interaction && interaction.status !== 'ok') throw new Error(`本次答复未核实，已有取材记录保持不变：${interaction.reason}`);
    const located = (fact?: SourceInteractionLocator) => stableStringify(interactionLocator(fact ?? { basis: 'origin' }));
    const heldAt = located(held?.interaction ?? retained?.interaction), chosenAt = interaction?.status === 'ok' ? located(interaction.data) : heldAt;
    const reselected = chosenAt !== located(retained?.interaction);
    const selection = input.interaction?.selection_sha256 ?? (held && chosenAt === heldAt ? held.selection_sha256 : reselected ? undefined : retained?.selection_sha256);
    const changed = reselected || selection !== undefined && selection !== retained?.selection_sha256;
    if (resumed && (usable || input.recordOnly) && !changed) return { ...resumed, ...(interaction?.status === 'ok' ? { interaction: interaction.data } : {}) };
    const replaced = materializationToReplace(context, latest);
    const retainedPublicationBatch = retained?.publication_batch ?? (retained?.materialization && retained.materialization_content_sha256
      ? { path: retained.materialization, sha256: retained.materialization_content_sha256 } : undefined);
    const pending: ExternalDesignSource = retainedEngineering && resumed
      ? { ...resumed }
      : { ...selected, ...(retained?.remote_baseline ? { remote_baseline: retained.remote_baseline } : {}),
        ...(retained?.publication_sources?.length ? { publication_sources: retained.publication_sources,
          ...(retainedPublicationBatch ? { publication_batch: retainedPublicationBatch } : {}) } : {}),
        ...(retained?.interaction ? { interaction: retained.interaction } : {}),
        ...(retained?.selection_sha256 ? { selection_sha256: retained.selection_sha256 } : {}),
        ...(replaced ? { replaced_materialization: replaced } : {}) };
    if (!changed || !retainedEngineering) delete pending.waiting;
    const hold = () => {
      const fact = interaction?.status === 'ok' ? interaction.data : undefined;
      if (changed) pending.pending_selection = { ...(selection ? { selection_sha256: selection } : {}), ...(reselected ? { interaction: fact ?? held?.interaction } : {}) };
      else if (fact) pending.interaction = fact;
      else delete pending.interaction;
    };
    const wait = (reason: string, unlock_condition: string): ExternalDesignSource => {
      const value = { ...pending, ...(changed ? { pending_selection: { ...pending.pending_selection, reason, unlock_condition } } : { waiting: { reason, unlock_condition } }) };
      input.persist(value);
      return value;
    };
    if (interaction || changed) hold();
    if (input.recordOnly) return wait(reselected ? '用户已更改本单的材料选择，尚未按新的选择取材' : '本单材料的选用已换版，尚未按新的选用取材', '沿原 Goal 续办，由它按已核的新选择重新取材');
    if (intent.platform_declined) return wait('本单材料需要重新取得，但用户要求不再访问外部平台，本次没有访问', '用户在原请求中允许访问平台后，沿原请求重新取材');
    const bindings = resolveDesignExtensionBindings(context.projectRoot, DESIGN_SOURCE_TIMING, selected.plugin_id, context.frameworkRoot)
      .filter(binding => binding.kind === 'action');
    const enabled = bindings.filter(binding => binding.enabled);
    if (enabled.length !== 1) return wait(bindings.map(binding => [binding.id, binding.reason].filter(Boolean).join(' ')).join('；') || '本单缺少可执行的取材绑定',
      '在宿主扩展配置启用该提供方的唯一取材绑定，再续办本单');
    input.persist(pending);
    if (!interaction) {
      interaction = readSourceInteraction(context, selected, input.interaction, held?.interaction ?? retained?.interaction);
      if (changed && interaction.status !== 'ok') return wait(`新的材料选用没有核到对应的用户原话：${interaction.reason}`, '由主会话用 --source-interaction 交回仍有效的用户原话定位和同一选用版本后，续办原请求');
      hold();
    }
    const directory = fs.mkdtempSync(path.join(sourceRoot, 'batch-'));
    const cancellation = new AbortController();
    const signals: NodeJS.Signals[] = process.platform === 'win32' ? ['SIGINT', 'SIGTERM', 'SIGBREAK'] : ['SIGINT', 'SIGTERM'];
    const abort = () => cancellation.abort();
    const signal = input.signal ? AbortSignal.any([input.signal, cancellation.signal]) : cancellation.signal;
    for (const event of signals) process.once(event, abort);
    let result: Awaited<ReturnType<typeof runDesignExtensionAction>>;
    try {
      result = await runDesignExtensionAction(context.projectRoot, enabled[0], {
        project_root: context.projectRoot, plugin_id: selected.plugin_id, locator: selected.locator, request_ref: relative(context.projectRoot, context.requestFile),
        blueprint_id: context.blueprintId, component_id: componentId(context), material_dir: relative(context.projectRoot, directory),
        // 只供提供方在本机认出同一次委托的起点，不证明用户作过什么选择，也不写回请求。
        origin: { session_ref: context.intake?.session_ref ?? null, user_id: context.intake?.user.id ?? null, source_only: intent.source_only === true },
        interaction,
        selection_sha256: selection ?? null,
      }, { deadline: input.deadline, signal, frameworkRoot: context.frameworkRoot });
    } finally {
      for (const event of signals) process.off(event, abort);
    }
    if (result.status !== 'success') return wait(result.reason, result.unlock_condition);
    let completed: ExternalDesignSource;
    try {
      const received = { ...selected, ...(replaced ? { replaced_materialization: replaced } : {}),
        materialization: result.materialization, material_sources: result.material_sources,
        materialization_sha256: '0'.repeat(64), remote_baseline: pending.remote_baseline ?? result.remote_baseline ?? undefined,
        ...(interaction.status === 'ok' ? { interaction: interaction.data } : {}) };
      const source = readExternalDesignSource(received)!;
      const validated = materialReferences(context, directory, source, true);
      source.materialization = relative(context.projectRoot, materialFile(context.projectRoot, directory, source.materialization, '物化清单'));
      source.material_sources = validated.materialSources;
      source.materialization_sha256 = validated.bindingSha;
      source.materialization_content_sha256 = validated.contentSha;
      const engineering = new Set([...validated.sourcePaths, ...validated.materialSources.map(ref => realProjectPath(context.projectRoot, ref, '辅助材料'))]);
      if (result.publication_sources !== undefined) {
        source.publication_sources = publicationMaterials(context.projectRoot, directory, result.publication_sources, engineering);
      }
      // 只有用户明说不再使用，新的选择才可以少交。补充、换版和换一句原话定位都不免除旧件的着落，重试时也一样。
      const dropped = reselected && interaction.status === 'ok' && dropsMaterial(interaction.data);
      const accepted = !dropped && retained?.publication_sources?.length ? retained.publication_sources : [];
      if (accepted.length && !retainedPublicationBatch) throw new Error('此前受理的出版原件缺少取材批次');
      const required = accepted.length ? publicationOriginals(retainedPublicationBatch!.path, accepted) : [];
      // 旧工程批次已不可核时，说不清同字节的旧件有几份，不认换用途。
      const known = retainedEngineering ? [...required, ...retainedEngineering.originals] : [];
      // 文档换版后不再引用的随附图跟着文档走，其余工程材料都要有着落。
      const current = [...validated.items.map(item => item.source_ref), ...(source.publication_sources ?? []).map(item => item.path)];
      if (changed && !dropped && retainedEngineering) required.push(...retainedEngineering.originals.filter(item => item.role !== 'auxiliary'
        || !linksFile(context.projectRoot, retained!.materialization!, retainedEngineering.items.map(prior => prior.source_ref), item.copies[0].place)
        || linksFile(context.projectRoot, source.materialization!, current, item.copies[0].place)));
      const omitted = omittedOriginals(required, known, [...validated.originals, ...publicationOriginals(source.materialization, source.publication_sources ?? [])]);
      if (omitted.length && changed) throw new Error(`新的选用少交了此前受理的材料：${omitted.join('、')}。确实不再使用的，由用户明说哪份不用了，再带这句话的定位续办`);
      const publicationWaiting = omitted.length ? {
        reason: `本次取材未交回此前受理的出版来源：${omitted.join('、')}`,
        unlock_condition: '由取材提供方恢复确切出版原件后续办同一原请求',
      } : undefined;
      if (publicationWaiting && input.refreshPublication) throw new Error(publicationWaiting.reason);
      if (Array.isArray(result.missing_materials)) source.missing_materials = result.missing_materials.flatMap(value => {
        const item = asRecord(value);
        return present(item?.kind) && present(item.reason) ? [{ kind: item.kind, reason: item.reason }] : [];
      });
      if (publicationWaiting) {
        // This request currently needs engineering material only. Accept the
        // verified new engineering batch, retain the older publication
        // identities and leave their acquisition gap visible for any later publication.
        completed = { ...source, publication_sources: retained!.publication_sources, publication_batch: retainedPublicationBatch,
          waiting: publicationWaiting };
      } else if (retainedEngineering && retained && retainedEngineering.engineeringIdentity === validated.engineeringIdentity) {
        // Keep the already validated engineering paths and scope identities. Only the new
        // publication batch is consumed, even though the provider delivered a full batch.
        completed = { ...resumed!, publication_sources: source.publication_sources ?? [],
          publication_batch: { path: source.materialization!, sha256: source.materialization_content_sha256! } };
        if (source.missing_materials) completed.missing_materials = source.missing_materials;
        else delete completed.missing_materials;
        if (source.interaction) completed.interaction = source.interaction;
        else delete completed.interaction;
        delete completed.waiting;
      } else completed = source;
      const delivered = selection ?? (reselected ? undefined : retained?.selection_sha256);
      if (delivered) completed.selection_sha256 = delivered; else delete completed.selection_sha256;
    } catch (error) {
      return wait(`取材提供方交回的材料未通过身份、目录或原件哈希核验：${(error as Error).message}`, '由取材提供方修正本单物化结果后，再续办同一原请求');
    }
    input.persist(completed);
    return completed;
  } finally { releaseLock(lockPath, lock.ownerId); }
}
