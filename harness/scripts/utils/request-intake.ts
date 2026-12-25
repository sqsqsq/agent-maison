import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { execFileSync } from 'child_process';
import { diffChangedFilesWithStatus } from './git-diff';
import { resolveDeliveryPolicy, type DeliveryFacts, type DeliveryPolicy, type DeliveryScale } from './execution-scope';
import { realProjectPath, isInsideProjectRoot } from './project-relative-path';
import { loadFrameworkConfig, featuresDirPath, relFeaturesDir } from '../../config';
import { readProjectStructure } from './project-structure';
import { featureRelativePath } from './feature-identity';
import type { ConfirmedArchiveVersion } from './publication-archive';

interface QuestionAnswer {
  callId: string;
  callSeq: number;
  resultSeq: number;
  question: { id: string; question: string; options?: { label: string; description?: string }[] };
  selected: string[];
  custom?: string;
}
interface NativeMessage { answer?: QuestionAnswer; id: string; role: string; text: string; at?: string; line: number; origin?: { store?: string; parentId?: string } }
interface NativeRead { path: string; content: string; complete: boolean; exact?: boolean }
interface NativeOrigin { store?: string; parentId?: string; partId?: string; callId?: string; callSeq?: number; resultSeq?: number }
interface NativeTool { name: string; input: unknown; output: string; line: number; resultLine?: number; error?: boolean; completed?: boolean; startedTime?: number; completionTime?: number; read?: NativeRead; readExact?(): NativeRead | undefined; origin?: NativeOrigin }
interface NativeAssociation { line: number; origin?: NativeOrigin; detail: string }
interface NativeSession { file: string; sessionId: string; cwd: string; request: NativeMessage; messages: NativeMessage[]; tools: NativeTool[]; associations?: NativeAssociation[]; userControlVerified?: boolean; gaps?: string[]; origin?: { store?: string } }
const native = require('../../../agents/shared/native-request.cjs') as {
  currentNativeSession(env?: NodeJS.ProcessEnv, projectRoot?: string): { file?: string; cwd?: string; gap?: string };
  samePath(left: string, right: string): boolean;
  toolSucceeded(tool: NativeTool): boolean;
  toolCompletedBefore(tool: NativeTool, message: NativeMessage | number): boolean;
  readNativeSession(reference: string, projectRoot: string): NativeSession;
  userControl(message: string): { exempt: boolean; session: boolean; revoke: boolean; fixed?: string; excluded: string[]; included: string[];
    transport?: 'attended' | 'unattended'; fullDiffAttribution?: boolean };
  editedPaths(tools: NativeTool[], candidates?: boolean): string[];
  toolInput(tool: NativeTool): string;
  productTarget(root: string, frameworkRoot: string, file: string, known?: boolean): boolean;
};

export function nativeUserDigest(user: { text: string; answer?: QuestionAnswer }): string {
  return 'sha256:' + crypto.createHash('sha256').update(user.answer
    ? require('./evidence-bytes').stableStringify([user.answer, user.text]) : user.text).digest('hex');
}

export interface RequestIntake {
  user_control_verified?: false;
  session_ref: string;
  session_id: string;
  user: { id: string; text: string; at?: string; line: number; answer?: QuestionAnswer };
  user_messages?: Array<{ id: string; text: string; at?: string; line: number; answer?: QuestionAnswer }>;
  design_intent?: AcceptedDesignIntent;
  boundary: { origin_user_id: string; explanation: string; source_line: number };
  /** Readable on old carriers. Ordinary intake no longer collects a read inventory. */
  front_door_loaded?: boolean;
  source_reads?: string[];
  control: { exempt: boolean; scope: 'request' | 'session'; fixed?: DeliveryScale; excluded: string[]; sources: string[]; full_diff_attribution?: boolean;
    transport?: { mode: 'attended' | 'unattended'; source: string } };
  facts: DeliveryFacts;
  policy: DeliveryPolicy;
  baseline: { base?: string; head: 'WORKTREE'; source: 'captured' | 'reflog' | 'unknown'; detail: string; initial_dirty: string[] | 'unknown'; preimages?: Record<string, { content: string; source_line: number }>; initially_absent?: string[]; dirty_digests?: Record<string, string | null>; dirty_digests_at?: 'prepare' };
  explicit_targets?: string[];
  targets: string[];
  attribution_unknown: string[];
  attribution_disclosures?: Array<{ path: string; reason: string }>;
  source_results?: Array<{ detail: string; paths: string[] }>;
  content_fingerprint: string;
  gaps: string[];
}

export interface DesignIntentProposal {
  user_id: string;
  session_ref?: string;
  source?: { plugin_id?: string; locator: string };
  publication: 'unspecified' | 'none' | 'local' | 'archive';
  review_required?: true;
  archive_locator?: string;
  archive_override?: { revision: string; sha256: string };
  design_only?: true;
  source_only?: true;
  /** 实际成文或外写提供方，及入口知识据以判断的用户原话片段。 */
  publication_provider?: string;
  publication_quote?: string;
  preview_only?: true;
  review_declined?: true;
  named_attachments?: { source_ref: string; purpose: string; quote: string }[];
  construction_waits_for_approval?: boolean;
  publication_waits_for_approval?: boolean;
  publication_before_construction?: boolean;
  archive_before_construction?: boolean;
  /** true 是只核收现有成果，作者只读；false 是用户已同意按差距修改。 */
  receive_only?: boolean;
  /** 现有成果出自哪份原请求。同一主体有多份已了结的原请求时才需要指明。 */
  original_request?: string;
}

/** 四项先后条件互不推导：施工待批、成文待批、先交正式稿、先归档读回。 */
const orderConditions = ['construction_waits_for_approval', 'publication_waits_for_approval', 'publication_before_construction', 'archive_before_construction'] as const;
type OrderCondition = typeof orderConditions[number];
interface DesignIntentEvidence { session_ref: string; user_id: string; quote: string }
type IntentCondition = OrderCondition | 'publication' | 'publication_provider' | 'preview_only' | 'review_declined' | 'platform_declined' | 'receive_only';

export interface AcceptedDesignIntent extends Omit<DesignIntentProposal, 'user_id' | 'session_ref' | 'source' | 'archive_locator' | 'publication_quote' | 'named_attachments' | 'receive_only' | OrderCondition>,
  Partial<Record<OrderCondition, true>> {
  blueprint_id: string;
  source?: { plugin_id: string; locator: string };
  /** 用户不许再访问外部平台。只由原话成立，到用户再要求归档、核实结果或明说可以访问为止。 */
  platform_declined?: true;
  receive_only?: true;
  /** 本单从受理起就只办成果核收，不含设计和工程。 */
  publication_only?: true;
  evidence: DesignIntentEvidence;
  archive_evidence?: DesignIntentEvidence;
  /** 受理覆盖确认时本地已有的那一版，确认只管它。只在原请求内部使用。 */
  archive_version?: ConfirmedArchiveVersion;
  review_evidence?: DesignIntentEvidence;
  /** 每项条件各自的出处，quote 是该条用户消息的全文或其中片段。更正省略某项时原出处随条件保留。 */
  condition_evidence?: Partial<Record<IntentCondition, DesignIntentEvidence>>;
  named_attachments?: { source_ref: string; purpose: string; evidence: DesignIntentEvidence }[];
}

const designPluginId = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const nonblank = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

export function parseDesignIntent(value: unknown): DesignIntentProposal | undefined {
  if (value === undefined) return undefined;
  const input = (typeof value === 'string' ? JSON.parse(value) : value) as DesignIntentProposal;
  if (!input || typeof input !== 'object' || !nonblank(input.user_id) || /[#\r\n\0]/.test(input.user_id)
    || input.session_ref !== undefined && (!nonblank(input.session_ref) || !input.session_ref.includes('#'))
    || !['unspecified', 'none', 'local', 'archive'].includes(input.publication)
    || (input.publication === 'archive' ? !nonblank(input.archive_locator) : input.archive_locator !== undefined)
    || input.archive_override !== undefined && (input.publication !== 'archive' || !input.archive_override
      || !nonblank(input.archive_override.revision) || /[\r\n\0]/.test(input.archive_override.revision)
      || typeof input.archive_override.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.archive_override.sha256))
    || input.source !== undefined && (!input.source || !nonblank(input.source.locator) || input.source.locator !== input.source.locator.trim()
      || /[\r\n\0]/.test(input.source.locator) || input.source.plugin_id !== undefined && (!nonblank(input.source.plugin_id) || !designPluginId.test(input.source.plugin_id)))
    || input.design_only !== undefined && input.design_only !== true
    || input.review_required !== undefined && input.review_required !== true
    || input.publication_provider !== undefined && (!nonblank(input.publication_provider) || !designPluginId.test(input.publication_provider))
    || input.publication_quote !== undefined && !nonblank(input.publication_quote)
    || input.preview_only !== undefined && (input.preview_only !== true || !input.publication_quote || !['unspecified', 'local'].includes(input.publication))
    || input.review_declined !== undefined && (input.review_declined !== true || input.review_required)
    || input.named_attachments !== undefined && (!Array.isArray(input.named_attachments)
      || !input.named_attachments.every(item => item && nonblank(item.source_ref) && nonblank(item.purpose) && nonblank(item.quote)))
    || orderConditions.some(key => input[key] !== undefined && typeof input[key] !== 'boolean')
    || input.receive_only !== undefined && (typeof input.receive_only !== 'boolean' || !['local', 'archive'].includes(input.publication) || !!input.preview_only || !!input.design_only)
    || input.original_request !== undefined && (!input.receive_only || !nonblank(input.original_request))
    || input.source_only !== undefined && (input.source_only !== true || input.publication !== 'unspecified' || input.design_only || input.review_required
      || input.review_declined || input.preview_only || input.publication_provider || input.named_attachments || input.receive_only !== undefined || orderConditions.some(key => input[key]))) {
    throw new Error('--design-intent 需要原生 user_id、publication 及本单的合法来源指认。');
  }
  return input;
}

const designQuoteEnds: Record<string, string> = { '“': '”', '‘': '’', '「': '」', '『': '』', '«': '»', '＂': '＂', '"': '"', "'": "'" };
const designQuotedSpans = /(?<backticks>`+)[\s\S]*?\k<backticks>|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|«[^»]*(?:»|$)|＂[^＂]*(?:＂|$)|"(?:\\.|[^"\\\r\n])*(?:"|$)|(?<![A-Za-z])'(?:\\.|[^'\\\r\n])*(?:'|$)/gmu;
// For locator evidence, a longer run inside a code span cannot close the span.
const designLocatorQuotedSpans = new RegExp(
  /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|/.source + designQuotedSpans.source, designQuotedSpans.flags);

function authoredMarkdownProse(text: string): string {
  return text.replace(/^ {0,3}(`{3,}|~{3,})[^\r\n]*(?:\r?\n|$)[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm, '\n')
    .replace(/^[\x20\t]*(?:>|&gt;).*|^(?: {4}|\t).*/gm, '\n');
}

export function unquotedDesignText(text: string, locator?: string): string {
  const prose = authoredMarkdownProse(text);
  if (locator === undefined) return prose.replace(designQuotedSpans, '\n');
  return prose.replace(designLocatorQuotedSpans, (span: string, backticks?: string) => {
    const open = backticks ?? span[0];
    const close = backticks ?? designQuoteEnds[open];
    return close && span === `${open}${locator}${close}` ? span : '\n';
  });
}

function hasExactDesignToken(text: string, token: string): boolean {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9_-])(?<![A-Za-z0-9_-]\\.)${escaped}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9_-])`, 'u').test(text);
}

export function designIntentHasUnquotedToken(text: string, token: string): boolean {
  return hasExactDesignToken(unquotedDesignText(text), token);
}

export function designIntentHasToken(text: string, locator: string): boolean {
  return hasExactDesignToken(unquotedDesignText(text, locator), locator);
}

function designIntentUser(session: NativeSession, origin: NativeMessage, userId: string): NativeMessage | undefined {
  if (session.userControlVerified === false || session.gaps?.some(gap => gap.includes('history_base'))) return undefined;
  const matches = session.messages.filter(message => message.role === 'user' && !message.answer && message.id === userId && message.line >= origin.line);
  return matches.length === 1 ? matches[0] : undefined;
}

function validateDesignIntentQuote(proposal: DesignIntentProposal, quote: string, locator?: string, blueprintId?: string): void {
  if (locator && !designIntentHasToken(quote, locator)) {
    throw new Error('已核用户原话未在正文逐字写出同一编号，无法指向本单。请沿原请求在真实用户正文中直接写出编号，或用成对的行内引号或反引号只包住编号。');
  }
  if (!locator && blueprintId && !designIntentHasUnquotedToken(quote, blueprintId)) {
    throw new Error('已核用户原话未逐字、未引用地指向本单。请沿原请求使用在正文直接写出同一蓝图 ID 的真实用户消息。');
  }
  const prose = unquotedDesignText(quote);
  // 没有指明片段时只认本框架自己的外写用语；业务正文里的“上传”不能当成外写授权。
  const named = proposal.publication === 'archive' && proposal.publication_quote ? authoredClause(quote, proposal.publication_quote, locator) : undefined;
  if (proposal.publication === 'archive' && archiveCheckOnly.test(prose)) throw new Error('原话只要求核实旧归档的结果或暂不补传，不是新的外写授权。请按 publication:"local" 受理，本次只查原操作。');
  if (proposal.publication === 'archive' && (withdrawsArchive(prose) || !(named
    ? named.settled && requestsArchive(named.sentence, archiveTerm) : requestsArchive(quote, /归档|送审/u)))) {
    throw new Error('归档指认缺少未引用的用户原话“归档”或“送审”，或 publication_quote 不是要求外写的原话。询问、举例、有条件的说法、转述旧话和只查结果都不授权外写。');
  }
  if (proposal.archive_override) {
    const approval = /(?:同意|确认|授权)[^。！？!?；;]*覆盖|覆盖[^。！？!?；;]*(?:同意|确认|授权)/.test(prose);
    const refusal = /(?:不(?:再|予)?\s*(?:同意|确认|授权)|拒绝|不要|不得|禁止|未经同意)[^。！？!?；;]*覆盖|覆盖[^。！？!?；;]*(?:不同意|拒绝)/.test(prose);
    if (!approval || refusal || !hasExactDesignToken(quote, proposal.archive_override.revision)
      || !hasExactDesignToken(quote, proposal.archive_override.sha256)) {
      throw new Error('覆盖冲突须在真实用户原话核对明确同意、远端版本和摘要。');
    }
  }
}

const archiveRefusal = /(?:不(?:再|用|必|需要|要)?|无需|撤回|取消|禁止|拒绝|停止)\s*(?:本单|本次|此次|继续|重新|再|进行|执行|对外|远端|平台)?\s*(?:归档|送审|上传|回传)|(?:归档|送审|上传|回传)[^。！？!?；;]{0,8}(?:取消|撤回)/gu;
/** 只核旧结果或暂不补传的话不授权外写，也不撤回“归档读回后再开工”的约定。 */
const archiveCheckOnly = /(?:只|仅)(?:需|用|要|是)?\s*(?:先)?\s*(?:核实|核对|核查|查询|查|确认|看)[^。！？!?；;，,]*(?:归档|送审|上传|回传)[^。！？!?；;，,]*(?:结果|状态|情况|是否)|(?:不(?:用|要|必|需要)?|别|暂缓)\s*(?:先|再|自动|继续)?\s*(?:补传|续传|补发)/u;
const archiveTerm = /归档|送审|上传|回传/u;
/** 用户不许再碰外部平台，连只读核对也不行。须是分句开头的吩咐，“离线时不访问平台”说的是产品。 */
export const platformRefusal = /(?:^|[。！？!?；;，,\r\n])\s*(?:[A-Za-z][\w.-]*\s*)?(?:请|也|就|先|都|但|并|本单|本次|这次|现在|暂时|后续|以后|接下来|一律)*\s*(?:不(?:要|得|能|许|准|必|用|需要|再)?|别|勿|禁止|停止)\s*再?\s*(?:去)?(?:访问|连接?|联系|调用|碰)[^。！？!?；;，,]{0,4}(?:平台|远端|外网|外部系统)/u;
function withdrawsArchive(text: string): boolean {
  return text.search(archiveRefusal) >= 0 || platformRefusal.test(text);
}

const reviewTerm = '(?:独审|独立(?:审稿|审读|审阅|检视|评审|复核|审查))';
const refusesReview = (text: string, term: string) => new RegExp(String.raw`(?:无需|不用|不需要|不必|取消|撤回|不要|免(?:去|除)?)\s*(?:本单)?\s*${term}`, 'u').test(unquotedDesignText(text));
function requestsPublicationReview(text: string): boolean {
  return new RegExp(`${reviewTerm}|independent (?:review|reader)`, 'iu').test(unquotedDesignText(text)) && !refusesReview(text, reviewTerm);
}

const deferredApproval = /(?:等(?:待)?|待|未|没(?:有)?|(?:须|需|要)\s*(?:先)?(?:得到|获得|拿到|收到|经|由))\s*(?:得到|获得|拿到|收到|有了|另行)?\s*(?:我(?:的)?|用户(?:的)?|人工)?\s*(?:审批|批准|确认|授权|同意)|(?:审批|批准|确认|授权|同意)(?:通过)?(?:之后|以后|后再)|(?:另行|再次)\s*(?:审批|批准|确认|授权|同意)/u;
const questionOrCondition = /^(?:请问)|(?:^|[，,]\s*)(?:但(?:是)?\s*)?(?:如果|假如|若|倘若)|(?:是否|能否|可否|能不能|可不可以|[吗么]$)/u;
const refusalWord = /不(?:再|用|必|需要|要|写)|无需|(?:^|[请就先也，,\s])别|取消|撤回|拒绝|免交/u;
/** 拒绝外写不等于拒绝成文，去掉外写部分后仍有拒绝才算。 */
const refuses = (clause: string) => refusalWord.test(clause.replace(archiveRefusal, ''));
const unsettled = (clause: string) => questionOrCondition.test(clause.replace(/[？?]\s*$/u, '')) || /[？?]\s*$|(?:例如|比如|举例|示例)/u.test(clause);
const clausesOf = (text: string) => text.match(/[^。！？!?；;\r\n，,]+[？?]?/gu) ?? [];
const sentencesOf = (text: string) => text.match(/[^。！？!?；;\r\n]+[？?]?/gu) ?? [];
const afterApproval = new RegExp(`${deferredApproval.source}|(?:审批|批准|确认|授权|同意|认可)(?:通过)?后`, 'u');
const construction = '(?:施工|开工|动工|开发|实现|编码|写代码|改代码)';
/** 说的是框架自己办的事：外写、施工或独立审读。 */
export const namesOwnAction = new RegExp(`${archiveTerm.source}|${construction}|${reviewTerm}`, 'u');

const asksQuestion = /[？?]\s*$|[吗么呢]\s*[？?]?\s*$|没有?\s*[？?]?\s*$|请问|是否|能否|可否|可不可以|有没有|(\p{Script=Han})不\1|怎么|怎样|如何|什么|哪|为何|多久/u;
const checksArchive = /(?:核实|核对|核查|查询|查看|查|看看|看(?:一)?下|确认(?:一)?下|了解)(?:(?!后|再|并|然后|完|无误)[^，,]){0,12}(?:归档|送审|上传|回传)|(?:归档|送审|上传|回传)(?:了|过|好|完|成功|失败)?\s*的?\s*(?:结果|状态|情况|进度|进展|记录|回执|原因)/u;
/** 讲已经发生的、从前说过的，或产品里叫这个名字的功能。 */
const mentionsArchive = /已经?\s*(?:归档|送审|上传|回传)|(?:归档|送审|上传|回传)过|(?:上次|上回|昨天|刚才|之前|以前|此前|早就|曾经?)[^，,]{0,8}(?:说|提|讲|要求|讨论)|(?:上次|上回|昨天|早就|曾经?)[^，,]{0,6}(?:归档|送审|上传|回传)|说过|提[到过]|讨论|设想|打算|考虑|(?:归档|送审|上传|回传)\s*(?:按钮|功能|接口|页面|流程|方案)/u;
const conditional = /如果|假如|倘若|要是|万一|一旦|若(?!干)|的话|(?:没问题|没有问题|合适|满意|可行)[，,]?\s*(?:就|再|才)/u;

/** 有没有一句要求现在就外写的话。提到这个词不够：询问、举例、设条件、转述旧话、只查结果和另等批准都不算。 */
function requestsArchive(text: string, term: RegExp): boolean {
  return sentencesOf(unquotedDesignText(text)).some(sentence => {
    if (/[？?]\s*$|例如|比如|举例|示例[:：]/u.test(sentence)) return false;
    const clauses = clausesOf(sentence);
    // 同一句里没有说清等谁批什么的，按外写也在等。
    if (clauses.some(clause => afterApproval.test(clause) && !new RegExp(`${construction}|稿|成文`, 'u').test(clause))) return false;
    return clauses.some((clause, index) => term.test(clause) && !asksQuestion.test(clause) && !checksArchive.test(clause) && !mentionsArchive.test(clause)
      && !afterApproval.test(clause) && !conditional.test(clauses.slice(0, index + 1).join('，')));
  });
}

const waivedApproval = /不(?:用|必|需要|再)?等[^，,]{0,8}?(?:批准|确认|同意|归档|回执|读回)/gu;
/** 第 index 个分句说的事，是不是还在等批准或看条件。同一句里等的若是 others 说的另一件事，不算在等它。 */
function awaits(clauses: string[], index: number, others: RegExp): boolean {
  return afterApproval.test(clauses[index]) || conditional.test(clauses.slice(0, index + 1).join('，'))
    || clauses.some((clause, at) => at !== index && (afterApproval.test(clause) || at > index && conditional.test(clause) && /审批|批准|确认|授权|同意|允许|认可/u.test(clause))
      && (!others.test(clause) || at < index && /后\s*$/u.test(clause)));
}

const collects = '(?:核收|认收|收下)', accepts = '(?:签收|收件|验收|接收|(?<![验签接核])收稿)', receipt = `(?:${collects}|${accepts})`;
const receiptNoun = '(?!\\s*(?:报告|记录|回执|结果|结论|清单|证明|标准|条件|单|人|方))';
const asFormal = '(?:作为|当作?|定为|转为|算作?|就是)[^，,。]{0,8}正式';
/** “验收报告”“签收单”是文件的名字。后面指着现稿、前面有吩咐的才是动作；“请验收报告归档”要的是归档。 */
const receives = new RegExp([asFormal, `${collects}${receiptNoun}`,
  `(?<!的\\s*)${accepts}(?=\\s*(?:$|[A-Za-z]|一下|一遍|一次|下|后|完|并|再|为|成|了|吧|归档|送审|上传|回传|现有|当前|这|那|该|此|本|我|你|手|已|刚|最新|以上|上述))`,
  `(?:^\\s*(?=${receipt}${receiptNoun})|请(?:你|您)?|帮[我忙]|麻烦(?:你|您)?|先|重新|直接|并)\\s*${receipt}(?!(?:(?!并|后|再|完).)*(?:归档|送审|上传|回传))`].join('|'), 'u');
const noReceipt = new RegExp([
  `(?:不(?:再|用|必|需要|要|同意|许|能|得|想)?|无需|取消|撤回|拒绝|别|暂不|先不|已经?|此前|上次|之前)\\s*(?:(?:再|先|现在|急着)\\s*)*(?:[把将对][^，,]{0,12})?(?:正式)?(?:${receipt}|${asFormal})`,
  `${receipt}(?:过|(?:通过|完成|合格|好|完)?了?的|了(?=\\s*[^吧，,再就后\\s]))`,
  `(?:等|待|客户|甲方|对方|别人|同事|领导|(?<![帮给替为])我(?:们)?(?:自己|来|会|再|先|去|亲自|\\s)+)[^，,]{0,8}${receipt}`].join('|'), 'u');
/** 用户在正文里要求核收现有成果。只说归档、询问、设条件、另等批准、拒绝、说从前核收过的，或只提到这个词，都不算。 */
function requestsReceipt(text: string): boolean {
  const others = new RegExp(`${construction}|${archiveTerm.source}|改|修|补|写|调整|更新|润色|${receipt}[后完好]`, 'u');
  return sentencesOf(unquotedDesignText(text).replace(waivedApproval, '')).some(sentence => {
    const clauses = clausesOf(sentence);
    return clauses.some((clause, index) => receives.test(clause) && !noReceipt.test(clause) && !asksQuestion.test(clause) && !unsettled(clause) && !awaits(clauses, index, others))
      && !clauses.some(clause => asksQuestion.test(clause) && asksNothing(clause.replace(/不/gu, '')));
  });
}

const revises = '(?:改|修正|修订|修复|修(?=稿|一下)|补|更新|调整|重写|润色|完善)';
const byUser = new RegExp(`(?:(?<![帮给替为])我(?:们)?(?:自己|来|会|再|先|去|亲自|已经?|刚刚?|正在?|还|要|想|得|可以|马上|稍后|这边|\\s)*|(?:自己|自行|亲自|已经?|刚刚?)(?:自己|自行|亲自|已经?|都|全部|重新|\\s)*)(?:[把将按照][^，,]*)?(?:手动|手工|修)?${revises}`, 'u');
/** 用户同意由办理方改这份现稿。拒绝、自己改、问怎么改、补材料，以及只提到“修改意见”“改后的稿”，都不算。 */
function permitsRevision(sentence: string, stated: string): boolean {
  const clauses = clausesOf(sentence.replace(waivedApproval, ''));
  const others = new RegExp(`${construction}|${archiveTerm.source}|${receipt}|${revises}[完好]`, 'u');
  const permits = (clause: string) => {
    // “按上面的意见改稿”“改稿吧”里的稿是要改的东西，不是“修改稿”这份文件。
    const named = clause.replace(new RegExp(`((?:^|[按照][^，,]*(?:[说讲列提写指]出?的|[^，,按照看收对的修]))\\s*)修?${revises}(?:稿[件子]?)?(?=\\s*吧?\\s*$)`, 'u'), '$1改')
      .replace(/(?:修?改|修订|更新|调整|补充?)(?:[后过好完]?了?的|意见|建议|办法|方法|思路)|补充(?:说明|材料|依据|信息|资料|原件)|(?<!修|(?:[请你您]|帮我|麻烦|直接|重新|再|来|同意|允许|可以|授权|准许|批准|认可|^)\s*)(?:修?改|修订|更新|调整)(?:稿|版|方案|说明|记录|清单|材料|情况)|(?:的|最新|这次|本次)\s*(?:修改|更新|调整|改动)/gu, '');
    return (new RegExp(`(?:同意|允许|可以|授权|准许|批准|认可)[^，,]{0,16}${revises}`, 'u').test(named)
      || new RegExp(`(?:请|麻烦|帮|[给替]我|你|您|直接|就|按|照|[把将])[^，,]{0,16}${revises}|^\\s*(?!补)${revises}(?:吧|一下|成|为|掉)`, 'u').test(named) && !/了\s*$/u.test(named))
      && !new RegExp(`(?:不|没|未|别|勿|禁止|拒绝|停止|暂缓|无需)[^，,]{0,6}${revises}|(?:[不没未](?:有)?(?:同意|允许|可以|授权|准许|批准|认可)|禁止|拒绝)[^，,]*${revises}|(?:告诉|告知|解释|介绍|列出|给出|提供|讲讲|了解|知道|请教|[请再来]说明|说明(?:一下|下|需?要|如何|怎))(?![的了])[^，,]*${revises}`, 'u').test(clause)
      && !byUser.test(clause) && !asksQuestion.test(clause) && !unsettled(clause);
  };
  return clauses.some((clause, index) => stated.includes(clause.trim()) && permits(clause) && !awaits(clauses, index, others)
    && !clauses.slice(index + 1).some(next => /^(?:还是|算了|先|都|就|也|但)*(?:不(?:用|要|必|再|需要)?|别)(?:修?改|动)[了吧]*$/u.test(next.replace(/\s/gu, ''))));
}

const handlingWords = new RegExp(['(?:[\\w.-]+[/\\\\])+[\\w.-]+|[\\w-]+\\.[A-Za-z]\\w*', receipt, archiveTerm.source, revises, '特别简单|简单|小型|中型|复杂|普通|处理|办理|核对|核实|检查|查|试|跑|弄|搞|整理|修|收|放|传|发|备|齐|妥当?',
  '尽快|快点|赶紧|赶快|今天|明天|差距|缺口|成果|交付|交接|记录|文件|报告|说明|材料|资料|原件|依据|业务|需求|暂停|恢复|不需要|不[用要必]|无需|自己|自行|亲自|手动|手工|刚刚?|这下|[这本]次|这回|应该|(?:[一两]|\\d+\\s*)?[次遍]|重新?|再|又|还|是|都|也|只|仅|先|才|没?错|正确|无误|负责|辛苦|谢谢|完|过|现有|原有|手[头上]|上次|刚才|啊|哦|由|来|去|把|将|给|从|到|所有|全部|不|没'].join('|'), 'gu');
/** 明说成果该怎样。“重要”“会议纪要”里的“要”不算。 */
const demands = /(?:[改写换变]成|改为|写作|显示|展示)(?!的)|必?须|不能|不得|应[该当为是]|(?<![重主摘纪概提])要(?!求|你|您|再|重新)|要求\s*[:：]/u;
const handles = new RegExp(`^.{0,4}?(?:${receipt}|${archiveTerm.source}|处理|办理|核对|核实|检查)`, 'u');
/** 用户这句话有没有说出成果该是什么样。核收、归档、同意、重试、点名文件和“我改好了”只交代怎么办，不能拿来核对成果，加上“必须”“不能”也一样。
 * 明说了要怎样的，写在委托里还是后来补充都算；没有明说的，照抄委托里的话不算，只有说出新内容才算。 */
export function statesRequirement(text: string, commission: string, tokens: readonly string[] = []): boolean {
  const known = unquotedDesignText(commission);
  const content = (words: string) => words.replace(handlingWords, '').replace(new RegExp(filler, 'gu'), '').replace(/[\s\p{P}\p{S}]/gu, '');
  return clausesOf(tokens.reduce((prose, token) => prose.split(token).join(' '), unquotedDesignText(text))).some(clause => {
    if (byUser.test(clause.split(/[:：]/u).at(-1)!)) return false;
    const demand = demands.exec(clause);
    let fresh = clause;
    if (demand) {
      // 值写在引号里的，正文到“是”“写成”就断了。
      if (/(?:[改写换变]成|改为|写作|显示|展示|是)\s*$/u.test(clause)) return true;
      const asked = clause.slice(demand.index + demand[0].length);
      if (handles.test(asked) || !content(asked)) return false;
      fresh = clause.replace(demand[0], '');
    } else {
      // “图片都放好了”说的是进展。
      if (known.includes(clause.trim()) || receives.test(clause) || /[好完齐过]了\s*$/u.test(clause)) return false;
      fresh = clause.replace(/\p{Script=Han}{2,}/gu, words => {
        for (let size = words.length; size > 1; size--) for (let at = 0; at + size <= words.length; at++) {
          if (known.includes(words.slice(at, at + size))) return words.slice(0, at) + words.slice(at + size);
        }
        return words;
      });
    }
    return /\p{Script=Han}{2}|[A-Za-z0-9]/u.test(content(fresh));
  });
}

/** 这条消息只问归档结果，没有交代别的事。只核原操作并如实答复，不借机写稿、补审或改稿。 */
export function onlyAsksArchiveResult(text: string): boolean {
  const clauses = clausesOf(unquotedDesignText(text));
  const asks = (clause: string) => archiveTerm.test(clause) && !new RegExp(construction, 'u').test(clause) && (asksQuestion.test(clause) || checksArchive.test(clause));
  return clauses.some(asks) && !clauses.some(clause => !asks(clause) && !archiveCheckOnly.test(clause) && !refuses(clause)
    && new RegExp(`${construction}|写|改|补|更新|调整|稿|审|归档|上传|做`, 'u').test(clause));
}

/** 与本单只差数字的编号；写的是另一个就说的是另一单。 */
export function locatorLikes(text: string, locator?: string): RegExpMatchArray | null {
  return locator && /\d/u.test(locator)
    ? text.match(new RegExp(`(?<![A-Za-z0-9_-])${locator.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\d+/gu, '\\d+')}(?![A-Za-z0-9_-])`, 'gu')) : null;
}

/** 同一会话里接着原请求说的短答不必重抄编号。换单、外写授权、覆盖和点了另一单的话仍须指名。 */
function continuesRequest(proposal: DesignIntentProposal, text: string, locator?: string): boolean {
  return proposal.publication !== 'archive' && !proposal.archive_override && !proposal.source_only
    && !locatorLikes(unquotedDesignText(text), locator)?.some(found => found !== locator);
}

/** 用语由入口知识解释，这里只核片段真是用户写在正文里的话，并给出它所在的分句。
 * settled 为 false 表示它是提问、举例、只截了半句、说的是另一单或后文又改了口，不能据此改动已有条件。 */
function authoredClause(text: string, excerpt: string, locator?: string, later = ''): { clause: string; sentence: string; refusing: boolean; settled: boolean } {
  const fragment = excerpt.trim();
  const prose = authoredMarkdownProse(text);
  const quoted = [...prose.matchAll(designLocatorQuotedSpans)].map(span => [span.index, span.index + span[0].length]);
  let at = prose.indexOf(fragment);
  while (at >= 0 && quoted.some(([from, to]) => at >= from && at < to)) at = prose.indexOf(fragment, at + 1);
  if (at < 0) throw new Error('给出的原话片段不在本条真实用户消息的正文里，或只是引用。');
  const start = (separator: RegExp) => at - prose.slice(0, at).split(separator).at(-1)!.length;
  const rest = prose.slice(at + fragment.length);
  const end = at + fragment.length + (/[，,。！？!?；;\r\n]$/u.test(fragment) ? 0 : rest.search(/[，,。！!；;\r\n]|(?<=[？?])|$/u));
  const clause = prose.slice(start(/[，,。！？!?；;\r\n]/u), end);
  const sentence = prose.slice(start(/[。！？!?；;\r\n]/u), end);
  const refusing = refuses(clause);
  const object = fragment.replace(new RegExp(refusalWord.source, 'gu'), '').split(locator || '\n').join('').replace(/本单|[了\s\p{P}]/gu, '');
  const siblings = locatorLikes(sentence, locator);
  const corrected = clausesOf(prose.slice(end) + '\n' + later).some(next => refusing
    ? !refuses(next) && /要|需/u.test(next) && (/还是|仍/u.test(next) || !!object && next.includes(object)) : !!object && next.includes(object) && refuses(next));
  const whole = sentence + (/[。！？!?；;\r\n]$/u.test(sentence) ? '' : prose.slice(end).match(/^[^。！？!?；;\r\n]*[？?]?/u)![0]);
  return { clause, sentence: whole.trim(), refusing, settled: !!object && !unsettled(sentence) && !(siblings && siblings.at(-1) !== locator) && !corrected };
}

const grantsConstruction = new RegExp(String.raw`(?:批准|同意|确认|允许|授权|可以|开始|直接|继续|请|按)[^。]{0,10}${construction}(?=$|[\s了吧并和这本该])|${construction}吧`, 'u');
const grantsWriting = /(?:批准|同意|确认|允许|授权|可以|开始|直接|继续|请|现在)[^。]{0,10}(?:写(?!代码|明|清|错)|成文|成稿|撰写|起草|出稿|交稿|生成)/u;
/** 要解释、补料、核对或改稿，都不是批准。 */
const asksForWork = /说明|解释|介绍|讲讲|补(?:充|齐|上|一下)(?!后|完)|(?:修改|调整|更新|重写)(?!后|完|好|过)|改(?:成|为|一下|下|掉|回)|删(?:掉|除|去)|加上|换成|核对|核实|检查|查(?:一)?下|看(?:看|一下|下)|列出|提供|给(?:我|出)|写明|写清|为什么|为何|怎么|如何|(?<!没|没有)什么|哪/u;
const thisDraft = '(?:(?:这|该|本|此|当前|最新|正式|上述)(?:一)?(?:个|份|版)?的?)*(?:版本?|稿件?|稿子|内容|设计)?';
const approved = '(?:确认|同意|批准|认可|通过|可以|没问题|没有问题|行|OK)(?:了|过|无误)?(?:吧|啦)?';
/** 整个分句就是在认可这一版，不从“请……”“继续”这类话里推断。 */
const confirmsDraft = new RegExp(`^(?:好的?|嗯)?(?:我们?)?(?:已经?|都)?${approved}${thisDraft}(?:了|吧|啦)?$|^${thisDraft}(?:我们?)?(?:已经?|都|就)?${approved}$|^就?按照?(?:这|该|此|当前)[^，]{0,6}(?:来|做|走|办|执行|推进)吧?$|^就?以(?:这|该|此|当前)[^，]{0,6}为准$`, 'iu');
const bare = (clause: string) => clause.replace(/^\s*(?:[A-Za-z][\w.-]*(?=[\s\p{Script=Han}])|本单)?\s*的?/u, '').replace(/[\s\p{P}]/gu, '');
const approvesDraft = (clause: string) => confirmsDraft.test(bare(clause)) || confirmsDraft.test(clause.replace(/[\s\p{P}]/gu, ''));
/** 对交来的这版表示认可。同一条里还要解释、补料或改稿的，这版就没有定。 */
const reserves = /^\s*(?:但|不过|只是|除了?|还[有差缺要需得])|(?:要|需|得|再|先|请)\s*改|(?<!没有?[^，,]{0,4})问题$|不对|错了|缺|漏/u;
/** 只表态不点明稿件的短答，同一条里只能再带这些话；还说了别的，表态多半是在答那件事。 */
const smallTalk = /^(?:好的?|嗯|收到|谢谢|多谢|辛苦了?|继续吧?|开始吧?|往下(?:做|走)?吧?|我?看[过完]了?|(?:这版|稿件?|稿子|设计)?(?:也|都)?没有?(?:什么|别的|其他|其它)?(?:问题|意见|补充)了?)$/u;
/** elsewhere 是用户这句话之前刚被问到的别的事。这时只说“可以”答的是那件事，须点明稿件才算定稿。 */
const namesDraft = (clause: string, elsewhere?: string) => /稿|设计|蓝图/u.test(clause) || /版/u.test(clause) && !/版/u.test(elsewhere ?? '');
const settlesDraft = (text: string, elsewhere?: string) => {
  const clauses = clausesOf(unquotedDesignText(text));
  return approves(text, clause => approvesDraft(clause) && (namesDraft(clause, elsewhere) || elsewhere === undefined
    && clauses.every(other => approvesDraft(other) || grantsConstruction.test(other) || archiveTerm.test(other) || !bare(other) || smallTalk.test(bare(other)))))
    && !clauses.some(clause => (asksForWork.test(clause) || reserves.test(clause)) && !refuses(clause));
};
const startsNow = /(?:批准|同意|允许|授权|开始|直接|继续|现在就?|可以(?:开始|直接|继续|现在就?)?)\s*(?:施工|开工|动工|开发|编码|写代码)(?=$|[\s了吧])|(?:批准|同意|开始|直接|继续)\s*(?:实现|改代码)(?=$|[\s了吧])/u;
const startsConstruction = (text: string, elsewhere?: string) => approves(text, clause =>
  (elsewhere === undefined ? grantsConstruction : startsNow).test(clause) && !asksForWork.test(clause));

const draftTerm = new RegExp(`稿|版|设计|蓝图|${construction}`, 'u');
const wantsAnswer = /[？?]\s*$|吗|请(?!求)|麻烦|是否|能否|可否|要不要|等(?:您|你|待)|(?:确认|批准|同意)后/u;
/** 问这一版能不能定时会用到的字。去掉它们还剩下内容，问的就是别的事。 */
const filler = '(?:还有没有|有没有|还有|没有|有|没)?(?:问题|意见)|正式|附带|本地|当前|最新|这|该|本|此|上述|以上|个|份|版本?|稿件?|稿子|蓝图|设计|文档|内容|施工|开工|动工|开发|实现|编码|写代码|写|撰写|起草|成文|批准|同意|确认|认可|授权|允许|通过|可不可以|能不能|要不要|可以|是否|能否|可否|是不是|请问|请|麻烦|您|你|我们?|就|后|再|会|将|如果|若|的话|看[过完看]?|审阅|查看|回复|答复|告知|告诉|决定|等待?|现在|直接|马上|立即|立刻|开始|进入|进行|继续|仍|按|照|已经?|写好|改好|更新|完成|交付|交回|交给|交|放在|在|见|原请求|中|单|并|和|的|了|吗|么|呢|吧|好|行|对|一下';
const approvalWords = new RegExp(`[\\w./\\\\-]+|${filler}`, 'gu');
const asksOnlyApproval = (clause: string) => !clause.replace(approvalWords, '').replace(/[\s\p{P}]/gu, '');
/** 只在征求答复、没说答复什么：“可以吗”“请确认”。 */
export const asksNothing = (clause: string) => asksOnlyApproval(clause) && !draftTerm.test(clause);

/** 逐个找出展示内容里问到的事。按分句看，换行、逗号和句号不改变结果。
 * 问句自己没说明白的看它承接的话：about 每一组由近到远。“可以吗”只接前文；句中的“请确认，”前后都可能管到，两组须一致。 */
export function askedItems(text: string, mark: RegExp): Array<{ asks: string; about: string[][] }> {
  const clauses = (text.replace(/([:：])\s+/gu, '$1').replace(/——|\.(?=\s)/gu, '。').match(/[^。！？!?；;…|\r\n，,]+[。！？!?；;…|\r\n，,]*/gu) ?? []).filter(clause => clause.trim());
  return clauses.flatMap((asks, index) => {
    if (!mark.test(asks)) return [];
    const before = clauses.slice(0, index).reverse(), after = clauses.slice(index + 1);
    const about = !asksNothing(asks) ? [[...before, ...after]] : /[？?]|吗/u.test(asks) || /[。！!；;\r\n]\s*$/u.test(asks) ? [before] : [before, after.slice(0, 1)];
    return [{ asks, about }];
  });
}

/** 委托之后、用户这句话之前，最近一次问到他的如果不是稿件或施工，给出那段原文；没问过或问的就是这一版时为空。 */
function askedElsewhere(session: NativeSession, user: NativeMessage, since: number): string | undefined {
  const shown = [...session.messages.filter(message => message.role === 'assistant').map(({ line, text }) => ({ line, text })),
    ...session.tools.filter(tool => tool.name === 'AskUserQuestion' && !native.toolSucceeded(tool)).flatMap(tool => {
      const questions = (tool.input as { questions?: Array<{ question?: unknown }> } | undefined)?.questions;
      return Array.isArray(questions) ? questions.map(item => ({ line: tool.line, text: String(item?.question ?? '') })) : [];
    })]
    .filter(item => item.line > since && item.line < user.line && item.text.trim()).sort((a, b) => a.line - b.line);
  if (!shown.length) return undefined;
  const from = session.messages.filter(message => message.role === 'user' && message.line < shown.at(-1)!.line).at(-1)?.line ?? 0;
  const turn = shown.filter(item => item.line > from).map(item => unquotedDesignText(item.text)).filter(text => text.trim());
  const at = turn.map(text => askedItems(text, wantsAnswer).length > 0).lastIndexOf(true);
  if (at < 0) return turn.some(text => draftTerm.test(text)) ? undefined : turn.at(-1);
  // 问到几件事时须件件都是这一版；有一件是别的，或看不出问的是什么，就不能当作在问它。
  const aboutDraft = (clause?: string) => !!clause && asksOnlyApproval(clause) && draftTerm.test(clause);
  const items = askedItems(turn.slice(0, at + 1).join('\n'), wantsAnswer).slice(-askedItems(turn[at], wantsAnswer).length);
  return items.every(({ asks, about }) => aboutDraft(asks) || asksNothing(asks) && about.every((clauses, index) => {
    const nearest = clauses.find(clause => !asksNothing(clause));
    return aboutDraft(nearest) || index > 0 && !nearest;
  })) ? undefined : turn[at];
}

/** 放开限制须有用户现在就生效的明确原话；同一条里另有否定或“批准后再”就不算。 */
function approves(text: string, permits: (clause: string) => boolean): boolean {
  const withheld = new RegExp(`${deferredApproval.source}|(?:批准|确认|同意)后|不\\s*(?:同意|认可|确认|批准|通过|可以)|(?:不|别|禁止|拒绝|暂缓|停止)[^，,]{0,6}${construction}`, 'u');
  const clauses = clausesOf(unquotedDesignText(text)).map(clause => clause.replace(waivedApproval, ''));
  return clauses.some(clause => permits(clause) && !unsettled(clause)) && !clauses.some(clause => withheld.test(clause));
}

/** 用户明说施工不等前一项。句中只提归档的不放开交稿顺序，反之亦然。 */
function releasesConstructionOrder(text: string, archive: boolean): boolean {
  return unquotedDesignText(text).split(/[。！!；;\r\n]|(?<=[？?])/u).some(sentence => !unsettled(sentence)
    && new RegExp(construction, 'u').test(sentence) && new RegExp(`(?:不(?:用|必|需要|再)?|无需)等|并行|(?:直接|先)\\s*${construction}`, 'u').test(sentence)
    && !new RegExp(`(?:后|再|才)[^，,]{0,4}${construction}`, 'u').test(sentence)
    && /归档|送审|上传|回传|回执|读回/u.test(sentence) === archive);
}

/** Only an accepted instruction about this delivery can waive the provider's default order. */
export function permitsConstructionWhilePublishing(messages: readonly { text: string }[],
  subjectIds: readonly string[], publicationName?: string, publicationApprovalPending = false): boolean {
  const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const name = publicationName?.trim() && escaped(publicationName.trim());
  const qualifier = ['附带成果', '(?:正式|本地)?(?:成果|稿件)', ...(name ? [name] : [])].join('|');
  const activity = '(?:(?:' + qualifier + ')\\s*(?:写作|校验|独审|审读)|(?:正式|本地)?稿件|成文|写稿|独审|审读)';
  const noWait = '(?:不(?:用|必|需要|再)?|无需)等待?(?:本地)?' + activity;
  const subject = '(?:本单|我|我们)?';
  const permits = new RegExp('^' + subject + '(?:'
    + construction + '(?:可以|可)?' + noWait
    + '|' + activity + '(?:期间|时|过程中|同时|未完成时)(?:可以|可|允许|请)先?' + construction
    + '|(?:允许|同意|可以)?' + activity + '(?:与|和|同)' + construction + '(?:可以|可|允许)?并行'
    + '|(?:允许|同意|可以)先?' + construction + '[，,]' + noWait + ')$', 'iu');
  const afterPublication = new RegExp('(?:先|必须|须|等|待|未经).{0,12}' + activity
    + '.{0,12}(?:再|后|才能|才可|不得|不能|禁止|不许).{0,5}' + construction, 'iu');
  const refusal = new RegExp('^' + subject + '\\s*(?:请|并)?(?:不要|不得|不能|别|禁止|不许|不允许|不同意|不是说|没有说|没说|不代表)\\s*(?:让|在)?\\s*', 'u');
  const refusedWork = new RegExp('^(?:' + activity + '(?:期间|时|过程中|同时|未完成时))?(?:先|提前)?' + construction + '$', 'iu');
  const deniesApproval = /^(?:本单|我|我们)?\s*(?:并)?(?:不|没(?:有)?)(?:同意|允许|授权|批准)$/u;
  const waitsToPublish = new RegExp('^(?:本单)?(?:' + qualifier + '|' + activity + '|(?:正式|本地)?稿)\\s*(?:须|需)?等(?:待)?(?:我|用户|人工)?(?:批准|审批|确认|授权)(?:通过)?(?:之后|后)再(?:写|动笔|成文|审读)$', 'iu');
  const continuesWork = new RegExp('^(?:允许|同意|可以)?' + construction + '(?:仍)?照常(?:进行|继续)?$', 'u');
  const ids = subjectIds.map(escaped).join('|');
  const currentSubject = new RegExp('^(?:(?:请)?(?:开发|施工|实现|继续开发|更正|针对)\\s*)?(?:本单|本请求' + (ids ? '|' + ids : '') + ')$', 'iu');
  const isPermission = (text: string) => !/(?:归档|回执|读回|上传|送审)/u.test(text) && permits.test(text.replace(/\s+/gu, ''));
  for (const message of [...messages].reverse()) {
    // A colon carries the next line into its statement, including reported or expressly disavowed words.
    const prose = unquotedDesignText(message.text).replace(/([：:])(?:[ \t]*\r?\n)+[ \t]*/gu, '$1');
    const scoped = sentencesOf(prose).filter(sentence => !unsettled(sentence)).map(sentence => {
      const intro = /^([^：:]+)[：:](.+)$/u.exec(sentence);
      if (intro && currentSubject.test(intro[1].trim())) return intro[2].trim();
      const [lead, ...body] = clausesOf(sentence);
      return lead && body.length && currentSubject.test(lead.trim()) ? body.join('，').trim() : sentence.trim();
    });
    if (scoped.some(sentence => {
      if (afterPublication.test(sentence)) return true;
      const withdrawn = refusal.exec(sentence);
      if (!withdrawn) return false;
      const action = sentence.slice(withdrawn[0].length);
      return isPermission(action) || refusedWork.test(action.replace(/\s+/gu, ''));
    })) return false;
    const permitsDuringApproval = publicationApprovalPending && (scoped.some(sentence => {
      const [writing, work, extra] = clausesOf(sentence).map(clause => clause.trim());
      return !!work && !extra && waitsToPublish.test(writing) && continuesWork.test(work);
    }) || scoped.some(sentence => waitsToPublish.test(sentence)) && scoped.some(sentence => continuesWork.test(sentence)));
    if (scoped.some(isPermission) || permitsDuringApproval) return !scoped.some(sentence => deniesApproval.test(sentence));
  }
  return false;
}

function designIntentMessage(root: string, originSession: NativeSession, origin: NativeMessage, userId: string, reference?: string) {
  const session = reference ? native.readNativeSession(reference, root) : originSession;
  const sameSession = session.sessionId === originSession.sessionId && native.samePath(session.file, originSession.file);
  const user = designIntentUser(session, sameSession ? origin : session.request, userId);
  if (!user || reference && session.request.id !== user.id
    || !sameSession && !(Date.parse(user.at ?? '') > Date.parse(origin.at ?? ''))) {
    throw new Error('未核到本次原请求的真实用户消息指认。');
  }
  return { session, user, reference: `${session.file}#${user.id}` };
}

function readAcceptedDesignIntent(root: string, session: NativeSession, origin: NativeMessage, accepted: AcceptedDesignIntent): AcceptedDesignIntent {
  if (session.userControlVerified === false || !nonblank(accepted.blueprint_id) || !accepted.evidence
    || accepted.source && (!nonblank(accepted.source.plugin_id) || !designPluginId.test(accepted.source.plugin_id))) {
    throw new Error('本单已受理意图缺少可核原生用户证据。');
  }
  const conditions = accepted.condition_evidence ?? {};
  const proposal = parseDesignIntent({ user_id: accepted.evidence.user_id, session_ref: accepted.evidence.session_ref, source: accepted.source,
    publication: accepted.publication, publication_quote: conditions.publication?.quote, archive_override: accepted.archive_override,
    design_only: accepted.design_only, source_only: accepted.source_only, review_required: accepted.review_required,
    ...(accepted.publication === 'archive' ? { archive_locator: accepted.source?.locator } : {}) })!;
  const evidence = designIntentMessage(root, session, origin, proposal.user_id, proposal.session_ref);
  if (evidence.reference !== accepted.evidence.session_ref || evidence.user.text !== accepted.evidence.quote) {
    throw new Error('本单已受理意图的原生用户证据与原话不一致。');
  }
  const correction = evidence.reference !== `${session.file}#${origin.id}`;
  /** 受理时已核过它就是本单的短答，复读只再看它没有改指别处。 */
  const validateSubject = (value: DesignIntentProposal) => correction && native.samePath(evidence.session.file, session.file)
    && continuesRequest(value, evidence.user.text, accepted.source?.locator) ? validateDesignIntentQuote(value, evidence.user.text)
    : validateDesignIntentQuote(value, evidence.user.text, accepted.source?.locator, correction ? accepted.blueprint_id : undefined);
  if (accepted.review_required) {
    const review = accepted.review_evidence ?? accepted.evidence;
    const verified = designIntentMessage(root, session, origin, review.user_id, review.session_ref);
    if (verified.reference !== review.session_ref || verified.user.text !== review.quote || !requestsPublicationReview(review.quote)) {
      throw new Error('本单独审要求缺少明确真实用户原话。');
    }
  }
  if (accepted.publication === 'none' && !conditions.publication
    || (['publication_provider', 'preview_only', 'review_declined', 'platform_declined', 'receive_only', ...orderConditions] as const).some(key => accepted[key] && !conditions[key])
    || conditions.receive_only && !requestsReceipt(conditions.receive_only.quote)) {
    throw new Error('本单已受理条件缺少各自的真实用户原话。');
  }
  for (const item of [...Object.values(conditions), ...(accepted.named_attachments ?? []).map(attachment => attachment.evidence)]) {
    const verified = designIntentMessage(root, session, origin, item.user_id, item.session_ref);
    if (verified.reference !== item.session_ref || !verified.user.text.includes(item.quote)) throw new Error('本单已受理条件的原生用户证据与原话不一致。');
  }
  const archive = accepted.archive_evidence;
  if (archive) {
    if (accepted.publication !== 'archive') throw new Error('非归档意图不得保留外写授权。');
    const prior = designIntentMessage(root, session, origin, archive.user_id, archive.session_ref);
    if (prior.reference !== archive.session_ref || prior.user.text !== archive.quote || withdrawsArchive(unquotedDesignText(evidence.user.text))) {
      throw new Error('本单归档授权已经变化或不可核实。');
    }
    validateDesignIntentQuote(proposal, archive.quote, accepted.source?.locator);
    validateSubject({ ...proposal, publication: 'unspecified', publication_quote: undefined, archive_locator: undefined, archive_override: undefined });
  } else validateSubject(proposal);
  return accepted;
}

/** Only the independent request entry calls this. The proposal supplies an interpretation, never the evidence. */
export function acceptDesignIntent(input: { projectRoot: string; blueprintId: string; intake: RequestIntake; proposal: DesignIntentProposal;
  hasPreparedOriginal?: boolean; resolveSource: (quote: string) => AcceptedDesignIntent['source'];
  /** 当前正式稿及其适用独审落成的时刻，没有就是尚未交稿。 */
  publicationDeliveredAt?: () => number | undefined;
  /** 本会话没有受理过其它请求，短答不会有第二个去处。 */
  soleRequestInSession?: () => boolean;
  /** 另立核收前核清现有成果归谁：在办的抛错退回原请求，已了结的给出那份原请求。 */
  existingResultOrigin?: (chosen?: string) => string | undefined;
  /** 本地此刻可以核实的归档版本；还没有收过正式稿时没有。 */
  localArchiveVersion?: (named: NonNullable<AcceptedDesignIntent['named_attachments']>) => ConfirmedArchiveVersion | undefined; }): AcceptedDesignIntent {
  const { projectRoot, blueprintId, intake, proposal } = input;
  const session = native.readNativeSession(intake.session_ref, projectRoot);
  const prior = intake.design_intent;
  if (prior && prior.blueprint_id !== blueprintId) throw new Error('设计意图已经受理到其它蓝图，须回到原请求。');
  const evidence = designIntentMessage(projectRoot, session, session.request, proposal.user_id, proposal.session_ref);
  const { user } = evidence;
  const locator = proposal.source?.locator ?? prior?.source?.locator;
  const stated = proposal.publication_quote === undefined ? undefined : authoredClause(user.text, proposal.publication_quote, locator,
    (intake.user_messages ?? []).filter(message => evidence.reference === intake.session_ref && message.line > user.line).map(message => unquotedDesignText(message.text)).join('\n'));
  if (proposal.publication === 'local' && stated?.settled && stated.refusing) throw new Error('publication_quote 是拒绝，不能作为成稿要求。');
  // 没有明确拒稿原话的 none、只看初稿的预览，都不改原有成文义务。
  const proposedPublication = proposal.preview_only || proposal.publication === 'none' && !(stated?.settled && stated.refusing) ? 'unspecified' : proposal.publication;
  const reviewDeclined = proposal.review_declined && refusesReview(user.text, `(?:${reviewTerm}|审(?!批))`) || undefined;
  if (proposal.publication_provider && proposal.publication_provider !== prior?.publication_provider && !stated
    && !designIntentHasUnquotedToken(user.text, proposal.publication_provider)) {
    throw new Error('成稿提供方须由用户在正文点名，或以 publication_quote 给出选用它的原话。');
  }
  if (proposal.receive_only && !prior?.receive_only && !requestsReceipt(user.text)) throw new Error('核收现有成果须有用户在正文明确要求核收现稿的原话。只说归档不补办核收。');
  if (proposal.receive_only === false && prior?.receive_only && !(stated?.settled && !stated.refusing && permitsRevision(stated.sentence, stated.clause))) {
    throw new Error('本单只获准核收。改动现有成果须以 publication_quote 给出用户同意由办理方修改的原话。用户自己改、问怎么改或补材料时，仍按只核收办理。');
  }
  // 起始消息本身就是核收委托、又没有要求施工的，这张单子只办核收。其余情形只是在原请求里约定不改稿。
  const publicationOnly = prior ? prior.publication_only : proposal.receive_only && evidence.reference === intake.session_ref && !startsConstruction(user.text) || undefined;
  if (proposal.original_request && !publicationOnly) throw new Error('original_request 只用于另立的成果核收。');
  if (proposal.review_required && !prior?.review_required && !requestsPublicationReview(user.text)) throw new Error('本单独审要求缺少明确真实用户原话。');
  const retainedArchive = prior?.publication === 'archive' && !withdrawsArchive(unquotedDesignText(user.text)) && !archiveCheckOnly.test(unquotedDesignText(user.text))
    && !/归档|送审/.test(unquotedDesignText(user.text)) && !proposal.source_only && !proposal.archive_override
    && (proposedPublication === 'unspecified' || proposedPublication === 'archive');
  const validation = retainedArchive ? { ...proposal, publication: 'unspecified' as const, publication_quote: undefined, archive_override: undefined, archive_locator: undefined } : proposal;
  const short = !!prior && prior.evidence.session_ref !== evidence.reference && !proposal.source && native.samePath(evidence.session.file, session.file)
    && !designIntentHasToken(user.text, prior.source?.locator ?? blueprintId) && continuesRequest(validation, user.text, prior.source?.locator)
    && input.soleRequestInSession?.() === true;
  const validate = (target?: string, blueprint?: string) => validateDesignIntentQuote(validation, user.text, short ? undefined : target, short ? undefined : blueprint);
  if (!prior && evidence.reference !== intake.session_ref) {
    if (!input.hasPreparedOriginal || user.id !== evidence.session.messages.filter(message => message.role === 'user' && !message.answer).at(-1)?.id) {
      throw new Error('未核到本次原请求的真实用户消息指认。');
    }
    validate(proposal.source?.locator, blueprintId);
  }
  if (prior && prior.evidence.session_ref !== evidence.reference) {
    const old = designIntentMessage(projectRoot, session, session.request, prior.evidence.user_id, prior.evidence.session_ref);
    const after = native.samePath(evidence.session.file, old.session.file) ? user.line > old.user.line
      : Date.parse(user.at ?? '') > Date.parse(old.user.at ?? '');
    if (!after || user.id !== evidence.session.messages.filter(message => message.role === 'user' && !message.answer).at(-1)?.id) {
      throw new Error('设计意图更正须指向原请求之后最新的真实用户消息。');
    }
    validate(prior.source?.locator, blueprintId);
  }
  validate(proposal.source?.locator ?? prior?.source?.locator);
  const source = input.resolveSource(user.text);
  if (retainedArchive && (source?.locator !== prior.source?.locator || source?.plugin_id !== prior.source?.plugin_id)) {
    throw new Error('原归档授权不能用于其他外部目标。');
  }
  if (proposal.publication === 'archive' && proposal.archive_locator !== source?.locator) throw new Error('归档指认与本请求选用的编号不一致。');
  if (proposal.archive_override && (!prior?.source || prior.source.locator !== source?.locator || prior.source.plugin_id !== source.plugin_id
    || prior.evidence.session_ref === evidence.reference && !prior.archive_override)) throw new Error('覆盖确认须沿已受理的同一外部单提交较新的真实用户原话。');
  validate(source?.locator);
  if (proposal.source_only && !source) throw new Error('仅取材须明确指认外部单。');
  // 撤回外写后，原来随归档要求成立的成文仍在。
  const publication = retainedArchive ? 'archive' : proposedPublication === 'unspecified' && !proposal.source_only
    && prior ? prior.publication === 'archive' ? 'local' : prior.publication : proposedPublication;
  const current = (quote = user.text): DesignIntentEvidence => ({ session_ref: evidence.reference, user_id: user.id, quote });
  const conditions: Pick<AcceptedDesignIntent, OrderCondition | 'publication_provider' | 'preview_only' | 'review_declined' | 'platform_declined' | 'receive_only'> = {};
  const conditionEvidence: NonNullable<AcceptedDesignIntent['condition_evidence']> = {};
  if (publication !== 'unspecified') {
    const stood = publication === prior?.publication ? prior.condition_evidence?.publication : undefined;
    // 这句话自己就是新的归档要求时，上一句的片段证明不了它；没有另给片段的，由这句话的原文核。
    const basis = !retainedArchive && publication === proposedPublication && proposal.publication_quote ? current(proposal.publication_quote)
      : publication !== 'archive' || retainedArchive || stood?.session_ref === evidence.reference ? stood : undefined;
    if (basis) conditionEvidence.publication = basis;
  }
  const settle = <K extends keyof typeof conditions>(key: K, proposed: (typeof conditions)[K] | undefined, keep: boolean, quote?: string) => {
    const retained = keep ? prior?.[key] : undefined;
    const value = proposed ?? retained;
    if (value === undefined) return;
    conditions[key] = value;
    conditionEvidence[key] = value === prior?.[key] && prior?.condition_evidence?.[key] || current(quote);
  };
  const words = unquotedDesignText(user.text);
  settle('platform_declined', platformRefusal.test(words) || undefined, publication !== 'archive' && !onlyAsksArchiveResult(user.text)
    && !/(?:可以|允许|恢复|重新)[^。！？!?；;，,]{0,6}(?:访问|连接|查询)/u.test(words));
  if (!proposal.source_only) {
    const elsewhere = askedElsewhere(evidence.session, user, native.samePath(evidence.session.file, session.file) ? session.request.line : 0);
    settle('publication_provider', proposal.publication_provider, true, stated && proposal.publication_quote);
    // 临时看稿不改写原有义务；用户转为正式成稿、拒稿或放行施工时才结束。
    settle('preview_only', proposal.preview_only, proposedPublication === 'unspecified' && !startsConstruction(user.text, elsewhere), proposal.publication_quote);
    settle('review_declined', reviewDeclined, !proposal.review_required);
    settle('receive_only', proposal.receive_only || undefined, proposal.receive_only !== false);
    const withdrawn = { publication: publication === 'none', archive: publication === 'none' || withdrawsArchive(unquotedDesignText(user.text)) };
    const releases = (key: OrderCondition): boolean => {
      if (key === 'archive_before_construction') return releasesConstructionOrder(user.text, true);
      if (key === 'publication_before_construction') return releasesConstructionOrder(user.text, false);
      if (key === 'publication_waits_for_approval') {
        return !!stated && stated.settled && !stated.refusing
          && approves(stated.clause, clause => approvesDraft(clause) && (elsewhere === undefined || namesDraft(clause, elsewhere)) || grantsWriting.test(clause) && !asksForWork.test(clause));
      }
      // 约定“确认这版就开发”时，交稿后的确认即施工许可；约定施工另行批准的，认可稿件不能代替。
      if (conditions.publication_before_construction && !/另|单独|批准|审批/u.test(prior!.condition_evidence!.construction_waits_for_approval!.quote)) {
        const deliveredAt = input.publicationDeliveredAt?.();
        return deliveredAt !== undefined && Date.parse(user.at ?? '') > deliveredAt && (settlesDraft(user.text, elsewhere) || startsConstruction(user.text, elsewhere));
      }
      return startsConstruction(user.text, elsewhere);
    };
    // 顺序条件先定，施工批准再看它是否仍须等交稿。
    for (const key of [...orderConditions].reverse()) {
      const gone = key === 'archive_before_construction' ? withdrawn.archive : key !== 'construction_waits_for_approval' && withdrawn.publication;
      settle(key, proposal[key] || undefined, !gone && !(proposal[key] === false && prior?.[key] && releases(key)));
    }
  }
  const attachments = proposal.source_only ? [] : acceptNamedAttachments(projectRoot, user.text, proposal.named_attachments, prior?.named_attachments, current);
  // 只在首次受理时认定，重复受理和之后的催办沿用。同一句话里要求改稿的，确认说的是改后的稿。
  const confirmed = prior && (retainedArchive || prior.evidence.session_ref === evidence.reference) ? prior.archive_version
    : proposal.archive_override && !sentencesOf(unquotedDesignText(user.text)).some(sentence => permitsRevision(sentence, sentence))
      ? input.localArchiveVersion?.(attachments) : undefined;
  const originalRequest = prior ? prior.original_request : publicationOnly && input.existingResultOrigin?.(proposal.original_request);
  const accepted: AcceptedDesignIntent = { blueprint_id: blueprintId, publication,
    ...(publicationOnly ? { publication_only: true } : {}), ...(originalRequest ? { original_request: originalRequest } : {}),
    ...(source ? { source } : {}), ...(!proposal.source_only && (proposal.design_only ?? prior?.design_only) ? { design_only: true } : {}),
    ...(proposal.source_only ? { source_only: true } : {}),
    ...(!proposal.source_only && (proposal.review_required || prior?.review_required && !reviewDeclined) ? { review_required: true,
      ...(prior?.review_required && (prior.review_evidence || prior.evidence.session_ref !== evidence.reference)
        ? { review_evidence: prior.review_evidence ?? prior.evidence } : {}) } : {}),
    ...(retainedArchive ? { archive_evidence: prior.archive_evidence ?? prior.evidence, ...(prior.archive_override ? { archive_override: prior.archive_override } : {}) }
      : proposal.archive_override ? { archive_override: proposal.archive_override } : {}),
    ...(confirmed ? { archive_version: confirmed } : {}),
    ...conditions, ...(Object.keys(conditionEvidence).length ? { condition_evidence: conditionEvidence } : {}),
    ...(attachments.length ? { named_attachments: attachments } : {}),
    evidence: current() };
  if (prior?.evidence.session_ref === evidence.reference && JSON.stringify(prior) !== JSON.stringify(accepted)) {
    throw new Error('该原生用户消息已经受理，请用新的同单原话更正。');
  }
  return accepted;
}

const sends = /附(?:上|带|送|在|到|入)|附(?=\s*[\w./\\`“「"'])|随(?:稿|单|文|附|同)|(?:作为|当[作成]?|放[进到入在]|加[进到入])[^，,]{0,4}附件|[带捎]上|上传|传(?:上|到|过|给|出)|回传|外发|发(?:送|给|到|过)|(?:把|将|连同)[^，,]*(?:归档|送审|提交)|(?:一起|一并|一同)[^，,]{0,6}(?:归档|送审|提交|传|发|交)/u;
/** 省略了文件名的后半句，动作须落在句尾，否则说的是别的东西。 */
const sendsIt = /(?:一起|一并|一同|都|也|附件|随稿|随单|它|这[个份些])[^，,]*(?:附上|带上|传|传上去?|传过去|发|发过去|归档|送审)\s*(?:去|吧|了|即可|就行)?\s*$/u;
const neverSends = /(?:不(?:能|可以?|得|要|用|必|许|应该?|准|宜|再|需要?|允许)?|别|勿|禁止|严禁|避免|无需|无须)(?:(?!改|编辑|写入|动)[^，,]){0,8}(?:附|传|发送|外发|发给|归档|送审|随稿|带上|提交|对外|公开)/u;
const forReference = /(?:仅|只)(?:限|供|用[来于作]?|作为?|做|是|能|可以?|需)?[^，,]{0,6}(?:核对|参考|对照|核实|比对|校验|查看|查阅|阅读|自用|内部|本地|看)|内部(?:资料|文件|使用|材料)|保密|机密/u;

/** 用户对一份文件的随传态度。提到文件不等于要求外发；后半句的限制和前半句一起算，说了不传就以不传为准。 */
function attachmentStance(text: string, mentions: (clause: string) => boolean): 'send' | 'withhold' | undefined {
  let subject = false, send = false, withheld = false, reference = false;
  const plain = authoredMarkdownProse(text).replace(/[`“「"']([^\s`“”「」"'，。]+\.[A-Za-z0-9]+)[`”」"']/gu, ' $1 ');
  for (const sentence of sentencesOf(unquotedDesignText(plain))) {
    if (unsettled(sentence)) continue;
    let near = false, listing = false;
    for (const clause of clausesOf(sentence)) {
      const own = mentions(clause);
      const others = !own && references(clause).length > 0;
      if (own) { subject = true; near = true; } else if (others) subject = false;
      if (own) {
        const rest = references(clause).reduce((left, file) => left.replace(file, ''), clause).replace(/以及|还有|[和及与\s\p{P}]/gu, '');
        if (neverSends.test(clause) || refuses(clause) && !/改|编辑|写入/u.test(clause)) withheld = true;
        else if (sends.test(clause) || !rest && listing) send = true;
        else if (forReference.test(clause)) reference = true;
      } else if (subject && (near || /附件|文件|它|这[个份些]|该[份件]/u.test(clause)) && !/其他|其它|别的|其余|正文/u.test(clause)) {
        if (neverSends.test(clause)) withheld = true;
        else if (forReference.test(clause)) reference = true;
        else if (!reference && sendsIt.test(clause)) send = true;
      }
      listing = sends.test(clause) && !neverSends.test(clause) || listing && !clause.replace(/以及|还有|[\s\p{P}\w]/gu, '');
    }
  }
  return withheld ? 'withhold' : send ? 'send' : reference ? 'withhold' : undefined;
}

/** 用户要求随传的原件，只记谁点了哪一份。不授予成文、归档或施工，也不核收副本。 */
function acceptNamedAttachments(root: string, text: string, proposed: DesignIntentProposal['named_attachments'],
  prior: AcceptedDesignIntent['named_attachments'] = [], evidence: (quote: string) => DesignIntentEvidence): NonNullable<AcceptedDesignIntent['named_attachments']> {
  // 原话写了完整路径或只写文件名都算点名，但另一目录的同名文件不算。
  const mentions = (value: string, ref: string) => [ref, path.posix.basename(ref)].some(token => {
    const prose = unquotedDesignText(value, token).replace(/\\/gu, '/');
    return new RegExp(`(?<![A-Za-z0-9_./-])${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_/-]|\\.[A-Za-z0-9_-])`, 'u').test(prose)
      && namedRequestPaths(root, prose, { preserveInputPath: true }).get(token)?.role !== 'excluded';
  });
  if (proposed && !proposed.length) {
    if (!refuses(unquotedDesignText(text))) throw new Error('撤回全部随传附件缺少真实用户原话。');
    return [];
  }
  const stance = (ref: string) => attachmentStance(text, value => mentions(value, ref));
  const accepted = new Map(prior.filter(item => stance(item.source_ref) !== 'withhold').map(item => [item.source_ref, item]));
  for (const { source_ref, purpose, quote } of proposed ?? []) {
    const file = realProjectPath(root, source_ref, '用户点名的随传附件');
    const ref = path.relative(root, file).split(path.sep).join('/');
    const { clause, sentence, refusing, settled } = authoredClause(text, quote);
    if (refusing || !settled || !mentions(clause, ref) || stance(ref) !== 'send') throw new Error(`用户原话没有要求随传该原件：${source_ref}`);
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`用户点名的随传附件不可读：${source_ref}`);
    // 记下整句，截短的片段会丢掉后面的限制。
    accepted.set(ref, { source_ref: ref, purpose, evidence: evidence(sentence) });
  }
  return [...accepted.values()];
}

const scales: Record<string, DeliveryScale> = { 特别简单: 'trivial', 小型: 'small', 中型: 'medium', 复杂: 'complex' };
export function nativeFixedScale(value?: string): DeliveryScale | undefined { return value ? scales[value] : undefined; }
const labels: Record<keyof DeliveryFacts, string> = { design_tradeoff: 'Q1', unclosed_impact: 'Q2', irreversible_data: 'Q3', dependent_results: '依赖结果', cross_component: '跨部件', expectations_clear: '预期明确', unique_approach: '做法唯一' };
function git(root: string, args: string[]): string { return execFileSync('git', args, { windowsHide: true, cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
function nativePath(root: string, file: string): string {
  return realProjectPath(root, path.relative(root, path.resolve(root, file)).replace(/\\/g, '/'), 'native source');
}

function toolLocation(tool: NativeTool): string {
  const start = tool.origin?.callSeq !== undefined ? `seq=${tool.origin.callSeq}` : tool.origin?.partId ? `part=${tool.origin.partId}` : `行 ${tool.line}`;
  const end = tool.origin?.resultSeq !== undefined ? `，结果 seq=${tool.origin.resultSeq}` : tool.resultLine ? `，结果行 ${tool.resultLine}` : '';
  return `${tool.name} ${start}${tool.origin?.callId ? ` ID=${tool.origin.callId}` : ''}${end}`;
}

/** A caller that asks about many files reads the structure once and passes it in. */
export function isProductTarget(root: string, frameworkRoot: string, file: string, explicit: string[] = [],
  structure = readProjectStructure(root, { frameworkRoot })): boolean {
  const abs = realProjectPath(root, file, 'product target');
  const rel = path.relative(root, abs).replace(/\\/g, '/');
  if (isInsideProjectRoot(frameworkRoot, abs) || isInsideProjectRoot(path.join(root, '.git'), abs)
    || isInsideProjectRoot(featuresDirPath(root), abs) || /^(?:\.cursor|\.codex|\.claude|\.cac|\.opencode)\//.test(rel)) return false;
  if (/^doc\/(?:reports|runs)\//.test(rel)) return false;
  return native.productTarget(root, frameworkRoot, file, explicit.includes(rel) || structure.holds(rel));
}

/** Reconstruct only from this worktree's complete raw HEAD reflog. */
export function requestStartFromReflog(root: string, at: string): string | undefined {
  const second = Math.floor(Date.parse(at) / 1000);
  if (!Number.isFinite(second)) return;
  try {
    const file = git(root, ['rev-parse', '--git-path', 'logs/HEAD']);
    const rows = fs.readFileSync(path.resolve(root, file), 'utf8').trim().split('\n').map(line => {
      const match = /^([a-f0-9]{40}) ([a-f0-9]{40}) .+ <[^<>]*> (\d+) [+-]\d{4}(?:\t.*)?$/.exec(line.replace(/\r$/, ''));
      return match ? { old: match[1], head: match[2], at: Number(match[3]) } : undefined;
    });
    if (!rows.length || rows.some(row => !row)) return;
    const valid = rows as Array<{ old: string; head: string; at: number }>;
    const before = valid.filter(row => row.at <= second);
    if (!before.length || valid.some(row => row.at === second)) return;
    const chosen = before.at(-1)!;
    const tail = valid.slice(valid.indexOf(chosen));
    if (tail.some((row, i) => i > 0 && (row.old !== tail[i - 1].head || row.at < tail[i - 1].at))
      || tail.at(-1)!.head !== git(root, ['rev-parse', 'HEAD'])) return;
    return git(root, ['rev-parse', '--verify', `${chosen.head}^{commit}`]);
  } catch { return; }
}

const referencePattern = /(?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|\/)?[\p{L}\p{N}_@.\-/\\]+\.[a-zA-Z0-9]+/gu;

function references(text: string): string[] {
  return [...new Set([
    ...[...text.matchAll(/`([^`\r\n]+\.[\p{L}\p{N}]+)`/gu)].map(match => match[1]),
    ...[...text.matchAll(referencePattern)].map(match => match[0]),
  ])];
}

function projectReferences(root: string, text: string): string[] {
  return [...new Set(references(text).flatMap(file => {
    try { return [path.relative(root, nativePath(root, file)).replace(/\\/g, '/')]; } catch { return []; }
  }))];
}

function readableReferences(root: string, text: string): string[] {
  return projectReferences(root, text).filter(file => {
    try {
      const absolute = nativePath(root, file);
      fs.accessSync(absolute, fs.constants.R_OK);
      return fs.statSync(absolute).isFile();
    } catch { return false; }
  });
}

/** A question can bind a short answer only when its object uniquely identifies this request. */
function questionBelongs(question: string, origin: NativeMessage, others: NativeMessage[], root: string, targets: string[]): boolean {
  const target = unquotedDesignText(question);
  const originals = [origin.text, ...targets];
  if (hasExactDesignToken(target, origin.id)) return true;
  const matches = (text: string) => {
    const subject = unquotedDesignText(text).trim().replace(/[。！？!?]+$/u, '');
    if (subject && target.includes(subject)) return true;
    if (projectReferences(root, target).some(file => projectReferences(root, text).includes(file))) return true;
    const spans = target.match(/[\p{Script=Han}]{4,}|\bAC-\d+\b/gu) ?? [];
    return spans.some(span => span.startsWith('AC-') ? text.includes(span)
      : Array.from({ length: span.length - 3 }, (_, index) => span.slice(index, index + 4)).some(part => text.includes(part)));
  };
  return originals.some(matches) && !others.some(user => user.id !== origin.id && matches(user.text));
}

export function isContinuationOnly(text: string, originId: string): boolean {
  const action = text.trim().split(originId).join('').replace(/[。！!\s]+$/u, '').trim();
  return /^(?:请\s*)?(?:(?:继续|接着|恢复|重试|补跑)\s*(?:原(?:请求|任务|运行|run)|本(?:次|轮)?(?:请求|任务)|当前(?:请求|任务)|做|跑|执行|推进|验收|交付|施工)?|(?:please\s+)?(?:continue|resume)(?:\s+(?:the\s+)?(?:original|current)?\s*(?:request|task|run))?)$/iu.test(action);
}

const separateRequest = /(?:另外|另一个|新请求|新任务|separate request|new task)/i;

/** Only an actual user reference that disambiguates this request can extend it. */
function refersToRequest(message: NativeMessage, origin: NativeMessage, earlier: NativeMessage[], root: string, targets: string[]): boolean {
  if (!/(?:纠正|更正|继续|刚才|原请求|原任务|原验收|仍然|仍未|还是|接着|补跑|补验|恢复|correction|continue|still)/i.test(message.text)
    || separateRequest.test(message.text)) return false;
  if (message.text.includes(origin.id) && !/(?:引用|举例|example|quote)/i.test(message.text)) return true;
  const candidates = new Set([...projectReferences(root, origin.text), ...targets]);
  if (projectReferences(root, message.text).some(file => candidates.has(file)
    && !earlier.some(other => other.id !== origin.id && projectReferences(root, other.text).includes(file)))) return true;
  const text = origin.text + ' ' + targets.join(' ');
  const businessPhrases = message.text.replace(/刚才|原请求|原任务|原验收|继续|纠正|更正|还是|仍然|还是|还有/g, ' ')
    .match(/[\p{Script=Han}]{4,}|\bAC-\d+\b/gu) ?? [];
  return businessPhrases.some(phrase => {
    const anchors = phrase.startsWith('AC-') ? [phrase] : Array.from({ length: phrase.length - 3 }, (_, index) => phrase.slice(index, index + 4));
    return anchors.some(anchor => text.includes(anchor)
      && !earlier.some(other => other.id !== origin.id && other.text.includes(anchor)));
  });
}

function compareFullAttribution(root: string, frameworkRoot: string, origin: NativeMessage, tools: NativeTool[], targets: string[]) {
  const permittedGit = (tool: NativeTool, command: RegExp) => {
    const input = tool.input as { cwd?: string; workdir?: string };
    return native.toolSucceeded(tool) && native.samePath(input?.cwd ?? input?.workdir ?? root, root) && command.test(native.toolInput(tool).trim());
  };
  const capture = tools.find(tool => permittedGit(tool, /^git rev-parse (?:--verify )?HEAD$/) && /^[\da-f]{40}$/i.test(tool.output.trim()));
  const status = tools.find(tool => permittedGit(tool, /^git status(?:\s+(?:--porcelain(?:=v1)?|--short|-s|--untracked-files=all|-uall))+$/));
  const base = capture?.output.trim() ?? (origin.at ? requestStartFromReflog(root, origin.at) : undefined);
  if (!base || !status) return { unresolved: [], gaps: ['完整 diff 归属缺少可信的开工提交、状态或作者原件'] };
  const diff = diffChangedFilesWithStatus({ projectRoot: root, baseRef: base });
  if (!diff.executed) return { unresolved: [], gaps: [`完整 diff 归属缺少可核比较范围：${diff.error}`] };
  const disclosures: NonNullable<RequestIntake['attribution_disclosures']> = [];
  const structure = readProjectStructure(root, { frameworkRoot });
  const unresolved = diff.entries.filter(entry => {
    const file = entry.path;
    try {
      if (!isProductTarget(root, frameworkRoot, file, targets, structure)) return false;
      const writes = tools.filter(tool => native.editedPaths([tool], true).some(candidate => {
        try { return nativePath(root, candidate) === nativePath(root, file); } catch { return false; }
      }));
      const write = writes.at(-1);
      if (!write || !native.toolSucceeded(write) || !native.toolCompletedBefore(status, write.line)
        || capture && !native.toolCompletedBefore(capture, write.line) || entry.oldPath) return true;
      const openingStatus = status.output.split(/\r?\n/).filter(Boolean);
      if (openingStatus.some(row => row.slice(3).replace(/\\/g, '/').includes(file))) return true;
      const input = write.input as { content?: string };
      if (!/^write$/i.test(write.name) || typeof input?.content !== 'string'
        || !fs.readFileSync(nativePath(root, file)).equals(Buffer.from(input.content))) return true;
      disclosures.push({ path: file, reason: `开工比较 ${base}，${toolLocation(write)} 成功写入的字节与现文件一致` });
      return false;
    } catch { return true; }
  }).map(entry => entry.path);
  return { unresolved, disclosures, gaps: unresolved.length ? [`完整 diff 归属缺少可信的开工状态与作者原件：${unresolved.join('、')}`] : [] };
}

export function resolveRequestSessionReference(requested?: string, projectRoot?: string): { sessionRef?: string; gap?: string } {
  if (requested) return { sessionRef: requested };
  const located = native.currentNativeSession(process.env, projectRoot);
  if (located.file && located.cwd && projectRoot) {
    if (!native.samePath(located.cwd, projectRoot)) return { gap: '当前精确原生线程不属于本项目目录或目录无法核实；仅可核本次显式局部目标' };
  }
  return located.file ? { sessionRef: located.file } : { gap: located.gap };
}

/** Only the publication status reader uses this scope. It has no effect on request acceptance or execution. */
export interface PublicationReviewReadScope {
  omittedRelated: boolean;
  sourceGaps: string[];
}

export function readRequestIntake(options: { projectRoot: string; frameworkRoot: string; sessionRef?: string; explicitTargets?: string[]; previous?: RequestIntake;
  relatedUserAllowed?: (session: { id: string; file: string }, user: NativeMessage) => boolean;
  currentSources?: (intent: AcceptedDesignIntent) => ReturnType<typeof import('./design-source-acquisition').currentSourceReferences> | undefined;
  publicationReviewScope?: PublicationReviewReadScope }): RequestIntake {
  const root = fs.realpathSync(options.projectRoot);
  if (options.publicationReviewScope && (!options.previous?.session_ref || !options.previous.user)) throw new Error('本单尚无可核的已受理原生用户定位。');
  const location = resolveRequestSessionReference(options.sessionRef ?? options.previous?.session_ref, root);
  if (!location.sessionRef) throw new Error(location.gap);
  const session = native.readNativeSession(location.sessionRef, root);
  const allUsers = session.messages.filter(message => message.role === 'user');
  if (new Set(allUsers.map(user => user.id)).size !== allUsers.length) throw new Error('原生用户消息 ID 重复，无法确定补充归属');
  const selected = session.request;
  const priorUsers = allUsers.filter(user => user.line < selected.line);
  const relatedTo = (user: NativeMessage, source: NativeMessage, earlier: NativeMessage[], targets: string[]) => {
    if (separateRequest.test(user.text)) return false;
    const others = earlier.filter(other => !other.answer && other.id !== source.id && !isContinuationOnly(other.text, source.id));
    const isCurrent = (line: number) => source.line < line && !others.some(other => other.line > line);
    const questionForSource = (question: string) => {
      if (!unquotedDesignText(question).trim()) return false;
      if (others.some(other => hasExactDesignToken(question, other.id))) return false;
      if (others.length) {
        return questionBelongs(question, source, others, root, targets);
      }
      return true;
    };
    if (user.answer) {
      const call = session.tools.find(tool => tool.origin?.callSeq === user.answer!.callSeq && tool.origin?.callId === user.answer!.callId);
      return !!call && isCurrent(call.line) && questionForSource(user.answer.question.question);
    }
    if (refersToRequest(user, source, earlier, root, targets)) return true;
    const preceding = session.messages.filter(item => item.line < user.line && item.role !== 'summary' && !item.answer).at(-1);
    if (preceding?.role !== 'assistant' || !isCurrent(preceding.line)
      || /[?？]/u.test(user.text) || !unquotedDesignText(user.text).trim()
      || projectReferences(root, user.text).some(file => !source.text.includes(file))) return false;
    const question = unquotedDesignText(preceding.text).trim();
    const lastQuestion = Math.max(question.lastIndexOf('?'), question.lastIndexOf('？'));
    const menu = /请选择[^\n]*[：:]\s*\d+[.)、]/u.test(question);
    if (lastQuestion < 0 && !menu) return false;
    const tail = question.slice(lastQuestion + 1).trim();
    if (tail && !menu && !/^(?:\d+[.)、]|[-*•])/u.test(tail)) return false;
    return questionForSource(question);
  };
  const previousReferences = location.sessionRef.includes('#') ? [] : priorUsers.filter(user => !user.answer && relatedTo(selected, user, priorUsers, []));
  const origin = previousReferences.length === 1 ? previousReferences[0] : selected;
  if (options.previous && (options.previous.session_id !== session.sessionId || options.previous.user.id !== origin.id || options.previous.user.text !== origin.text)) {
    throw new Error('原request不属于本次定位的真实用户请求');
  }
  const explicit = [...new Set((options.explicitTargets ?? options.previous?.explicit_targets ?? []).map(file =>
    path.relative(root, realProjectPath(root, file, 'target')).replace(/\\/g, '/')))].sort();
  const relatedUsers = new Set([origin.id]);
  const acceptedUserIds = new Set<string>();
  const acceptedIntentIds = new Set<string>();
  if (options.publicationReviewScope) {
    const previous = options.previous!;
    for (const message of [previous.user, ...previous.user_messages ?? []]) {
      const actual = allUsers.filter(user => user.id === message.id);
      if (actual.length !== 1 || actual[0].line < origin.line || actual[0].text !== message.text) {
        throw new Error('本单已受理的原生用户原件缺失或内容不一致。');
      }
      acceptedUserIds.add(message.id);
    }
    const intent = previous.design_intent;
    const fragments = [...Object.values(intent?.condition_evidence ?? {}), ...(intent?.named_attachments ?? []).map(item => item.evidence)];
    for (const evidence of [intent?.evidence, intent?.archive_evidence, intent?.review_evidence, ...fragments]) {
      if (!evidence || evidence.session_ref !== `${session.file}#${evidence.user_id}`) continue;
      const actual = allUsers.filter(user => user.id === evidence.user_id);
      if (actual.length !== 1 || (fragments.includes(evidence) ? !actual[0].text.includes(evidence.quote) : actual[0].text !== evidence.quote)) throw new Error('本单已受理意图依据的原生用户原件不可核。');
      acceptedIntentIds.add(evidence.user_id);
    }
  }
  for (const user of allUsers) {
    if (user.line <= origin.line) continue;
    const related = relatedTo(user, origin, allUsers.filter(other => other.line < user.line && !relatedUsers.has(other.id)), explicit);
    const retained = options.previous?.user_messages?.find(message => message.id === user.id);
    if (retained?.answer && JSON.stringify(retained.answer) !== JSON.stringify(user.answer)) throw new Error('提问或答复原件发生变化，需核实原始关联');
    const goalAllowed = (related || acceptedUserIds.has(user.id)) && (!options.relatedUserAllowed || options.relatedUserAllowed({ id: session.sessionId, file: session.file }, user));
    if (!options.publicationReviewScope) {
      if (goalAllowed) relatedUsers.add(user.id);
      continue;
    }
    if (goalAllowed && (acceptedUserIds.has(user.id) || related && acceptedIntentIds.has(user.id))) relatedUsers.add(user.id);
    else if (related && !acceptedIntentIds.has(user.id)) options.publicationReviewScope.omittedRelated = true;
  }
  const belongs = (record: NativeMessage | NativeTool | NativeAssociation): boolean => relatedUsers.has(record.origin?.store === 'opencode'
    ? record.origin.parentId ?? ('id' in record ? record.id : '') : allUsers.filter(user => !user.answer && user.line <= record.line).at(-1)?.id ?? '');
  const accepted = options.previous?.design_intent;
  let designIntent = accepted && readAcceptedDesignIntent(root, session, origin, accepted);
  const currentSources = designIntent?.source && options.currentSources?.(designIntent);
  const tools = session.tools.filter(tool => tool.line >= origin.line && belongs(tool));
  const facts = {} as DeliveryFacts;
  const factKeys = Object.keys(labels) as Array<keyof DeliveryFacts>;
  for (const key of factKeys) facts[key] = { value: 'unknown', reason: `${labels[key]}尚无带来源的调研判断`, sources: [] };
  const factLabel = new RegExp(`(${Object.values(labels).join('|')})\\s*[=:：]\\s*(是|否|未知|true|false|unknown)`, 'gi');
  for (const message of session.messages) {
    if (message.role !== 'assistant' || message.line < origin.line) continue;
    const matches = [...message.text.matchAll(factLabel)];
    if (!matches.length) continue;
    // A complete public judgment can identify the request by its verified batch.
    // Keep the intervening user's message and tools under the ordinary ownership rules.
    const associated = belongs(message);
    if (!associated && (!currentSources || matches.length < factKeys.length || message.origin?.store === 'opencode')) continue;
    const judgments: Array<[keyof DeliveryFacts, DeliveryFacts[keyof DeliveryFacts]]> = [];
    // A cited path in a judgment belongs to that judgment. A shared basis before
    // the labels or introduced explicitly after them can support the other labels.
    const last = matches.at(-1)!;
    const lastEnd = last.index! + last[0].length;
    const sharedStart = /[。；;\n]\s*[*_]*\s*(?:判(?:断|档)依据|共同依据|依据|来源)(?:[（(][^）)]*[）)])?\s*[:：]?/.exec(message.text.slice(lastEnd));
    const common = message.text.slice(0, matches[0].index) + (sharedStart ? message.text.slice(lastEnd + sharedStart.index) : '');
    const sharedSources = sharedStart ? readableReferences(root, common) : [];
    for (const [index, match] of matches.entries()) {
      const key = factKeys.find(id => labels[id].toLowerCase() === match[1].toLowerCase())!;
      const end = matches[index + 1]?.index ?? (sharedStart ? lastEnd + sharedStart.index : message.text.length);
      const line = message.text.slice(match.index, end);
      const cited = references(line);
      let sources = readableReferences(root, line);
      if (!cited.length) sources = readableReferences(root, references(common).length ? common : message.text);
      else if (!sources.length && cited.every(ref => sharedSources.some(file => path.posix.basename(file) === ref))) {
        sources = sharedSources.filter(file => cited.includes(path.posix.basename(file)));
      }
      const raw = match[2].toLowerCase();
      const value = !sources.length || raw === '未知' || raw === 'unknown' ? 'unknown' : raw === '是' || raw === 'true';
      judgments.push([key, { value, reason: line.trim(), sources }]);
    }
    if (!associated) {
      const cited = judgments.flatMap(([, fact]) => fact.sources);
      if (new Set(judgments.map(([key]) => key)).size !== factKeys.length
        || judgments.some(([, fact]) => !fact.sources.length)
        || !cited.some(file => currentSources!.references.has(file)) || cited.some(currentSources!.otherBatch)) continue;
    }
    for (const [key, judgment] of judgments) {
      // A sealed result can combine facts from several messages. Recheck only the accepted items.
      if (!associated && (options.relatedUserAllowed || options.publicationReviewScope)) {
        const retained = options.previous?.facts?.[key];
        if (retained?.value !== judgment.value || retained.reason !== judgment.reason
          || JSON.stringify(retained.sources) !== JSON.stringify(judgment.sources)) continue;
      }
      const { value, sources } = judgment;
      const previous = facts[key];
      if (previous.value !== 'unknown' && previous.value !== value && value !== 'unknown'
        && !sources.some(file => !previous.sources.includes(file)) && !/(?:纠正|更正|原(?:判断|事实).{0,8}(?:错误|有误))/.test(message.text)) continue;
      facts[key] = judgment;
    }
  }
  const boundary = { origin_user_id: origin.id, explanation: '已定位原始真实用户请求及其明确指向的补充', source_line: origin.line };
  let control: RequestIntake['control'] = { exempt: false, scope: 'request', excluded: [], sources: [] };
  const acceptedControl = options.publicationReviewScope ? options.previous!.control : undefined;
  const acceptedControls = acceptedControl && new Set(acceptedControl.sources);
  for (const message of allUsers) {
    if (session.userControlVerified === false) continue;
    const current = relatedUsers.has(message.id);
    const outsideRequest = message.line > origin.line && !current;
    const change = native.userControl(message.text);
    if (outsideRequest && options.publicationReviewScope) {
      // A session-wide opt-out or its revocation can be accepted without becoming a business message of this request.
      if (!change.session && !(change.revoke && control.scope === 'session')) continue;
      if (!acceptedControls?.has(`${session.file}#${message.id}`)) {
        options.publicationReviewScope.omittedRelated = true;
        continue;
      }
    }
    if (outsideRequest && options.relatedUserAllowed) continue;
    if (message.answer) {
      if (current && change.excluded.length) control = { ...control, excluded: [...new Set([...control.excluded, ...change.excluded])],
        sources: [...control.sources, `${session.file}#${message.id}`] };
      continue;
    }
    if (current && change.transport) control.transport = { mode: change.transport, source: `${session.file}#${message.id}` };
    if (current && change.fullDiffAttribution !== undefined) control.full_diff_attribution = change.fullDiffAttribution;
    if (change.revoke && (current || control.scope === 'session')) control = { ...control, exempt: false, sources: [...control.sources, `${session.file}#${message.id}`] };
    if (change.exempt && (change.session || current)) control = { ...control, exempt: true, scope: change.session ? 'session' : 'request', sources: [...control.sources, `${session.file}#${message.id}`] };
    if (current && (change.fixed || change.excluded.length)) control = { ...control, ...(change.fixed ? { fixed: scales[change.fixed] } : {}), excluded: [...new Set([...control.excluded, ...change.excluded])], sources: [...control.sources, `${session.file}#${message.id}`] };
    if (current && change.included.length) control = { ...control, excluded: control.excluded.filter(family => !change.included.includes(family)), sources: [...control.sources, `${session.file}#${message.id}`] };
  }
  // A completed Goal has its own signed user scope, which can exclude previously seen session-wide controls.
  if (!options.relatedUserAllowed && acceptedControl?.scope === 'session'
    && (control.scope !== 'session' || control.exempt !== acceptedControl.exempt)) {
    throw new Error('本单已受理的会话级控制原件尚不可核实。');
  }
  const legacyBaseline = options.previous?.baseline;
  const baseline: RequestIntake['baseline'] = {
    head: 'WORKTREE', source: legacyBaseline?.source ?? 'unknown',
    ...(legacyBaseline?.base ? { base: legacyBaseline.base } : {}),
    detail: '内容影响另用当前 HEAD 比较；保留原请求已记录的身份', initial_dirty: 'unknown',
  };
  const userWritePaths = requestWritePaths(root, allUsers.filter(user => relatedUsers.has(user.id)));
  const writeExclusions = [...userWritePaths].filter(([, write]) => write === 'excluded').map(([file]) => file);
  const comparable = (file: string) => process.platform === 'win32' ? file.toLowerCase() : file;
  const structure = readProjectStructure(root, { frameworkRoot: options.frameworkRoot });
  const targets = [...new Set([...explicit, ...projectReferences(root, origin.text).filter(file => {
    const value = comparable(file);
    if (writeExclusions.some(excluded => value === comparable(excluded) || value.startsWith(comparable(excluded) + '/'))) return false;
    try { return isProductTarget(root, options.frameworkRoot, file, [], structure) && fs.statSync(nativePath(root, file)).isFile(); } catch { return false; }
  })])].sort();
  const rejectedAssociations = (session.associations ?? []).filter(record => record.line >= origin.line && belongs(record));
  const source_results = [
    ...tools.filter(tool => !native.toolSucceeded(tool)).map(tool => ({
      detail: `${toolLocation(tool)} ${tool.error ? '执行失败' : '工具结果尚未配对'}`,
      paths: [...new Set([...projectReferences(root, native.toolInput(tool)), ...native.editedPaths([tool], true).flatMap(file => projectReferences(root, file))])],
    })),
    ...rejectedAssociations.map(record => ({ detail: record.detail, paths: [] })),
    ...(session.gaps ?? []).map(detail => ({ detail, paths: [] })),
  ];
  const { unresolved: attribution_unknown, disclosures, gaps } = control.full_diff_attribution
    ? compareFullAttribution(root, options.frameworkRoot, origin, tools, targets) : { unresolved: [], disclosures: undefined, gaps: [] };
  if (designIntent?.publication === 'archive') {
    const grant = designIntent.archive_evidence ?? designIntent.evidence;
    const granted = session.messages.find(message => message.id === grant.user_id && !message.answer);
    const revoked = allUsers.some(user => relatedUsers.has(user.id) && user.answer && withdrawsArchive(unquotedDesignText(user.text))
      && (granted ? user.line > granted.line : Date.parse(user.at ?? '') > Date.parse(designIntentMessage(root, session, origin, grant.user_id, grant.session_ref).user.at ?? '')));
    if (revoked) {
      designIntent = { ...designIntent, publication: 'local' };
      delete designIntent.archive_evidence;
      delete designIntent.archive_override;
    }
  }
  return { session_ref: `${session.file}#${origin.id}`, session_id: session.sessionId,
    ...(session.userControlVerified === false ? { user_control_verified: false as const } : {}),
    user: { id: origin.id, text: origin.text, at: origin.at, line: origin.line },
    user_messages: allUsers.filter(message => relatedUsers.has(message.id)).map(message => ({ id: message.id, text: message.text,
      at: message.at, line: message.line, ...(message.answer ? { answer: message.answer } : {}) })), boundary,
    ...(designIntent ? { design_intent: designIntent } : {}),
    control, facts, policy: resolveDeliveryPolicy(facts, control.fixed), baseline, explicit_targets: explicit, targets, attribution_unknown,
    ...(disclosures?.length ? { attribution_disclosures: disclosures } : {}),
    ...(source_results.length ? { source_results } : {}), content_fingerprint: requestTargetFingerprint(root, targets), gaps };
}

export function requestTargetFingerprint(root: string, targets: readonly string[]): string {
  return crypto.createHash('sha256').update(JSON.stringify([...new Set(targets)].sort().map(file => {
    const absolute = nativePath(root, file);
    return [file, fs.existsSync(absolute) && fs.statSync(absolute).isFile()
      ? crypto.createHash('sha256').update(fs.readFileSync(absolute)).digest('hex') : null];
  }))).digest('hex');
}

export function intakeIdentity(intake: RequestIntake): string {
  return crypto.createHash('sha256').update(`${intake.session_id}\n${intake.user.id}`).digest('hex').slice(0, 16);
}

export const REQUIREMENT_DOC_MAX_BYTES = 256 * 1024;

/**
 * 需求文本解引用：requirement 中出现的相对路径 token（存在、≤256KB、限 doc/ 与
 * features_dir 前缀）读入合并。事故对位：runner 只对 manifest 摘要做意图检测，
 * SSOT 文档从未被读过。
 */
export function dereferenceRequirementDocs(
  projectRoot: string,
  requirement: string | null | undefined,
  opts?: { featuresDirRel?: string; excludePrefixes?: string[] },
): { combined: string; resolvedPaths: string[] } {
  const base = typeof requirement === 'string' ? requirement : '';
  if (!base.trim()) return { combined: base, resolvedPaths: [] };
  const featuresDirRel = (opts?.featuresDirRel ?? 'doc/features').replace(/\\/g, '/');
  const allowedPrefixes = ['doc/', featuresDirRel.endsWith('/') ? featuresDirRel : `${featuresDirRel}/`];
  const excludedPrefixes = (opts?.excludePrefixes ?? []).map((p) => p.replace(/\\/g, '/'));
  const seen = new Set<string>();
  const parts = [base];
  const resolvedPaths: string[] = [];
  for (const [rel, { file: abs, role }] of namedRequestPaths(projectRoot, base)) {
    if (role === 'excluded' || !/\.(?:md|txt|yaml)$/iu.test(rel)) continue;
    if (seen.has(rel)) continue;
    seen.add(rel);
    if (!allowedPrefixes.some((p) => rel.startsWith(p))) continue;
    if (excludedPrefixes.some((p) => rel.startsWith(p))) continue;
    try {
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      if (fs.statSync(abs).size > REQUIREMENT_DOC_MAX_BYTES) continue;
      parts.push(fs.readFileSync(abs, 'utf-8'));
      resolvedPaths.push(rel);
    } catch {
      /* 不可读跳过 */
    }
  }
  return { combined: parts.join('\n\n'), resolvedPaths };
}

/**
 * 需求引文去除空白后须非空，并逐字出现在同样去除空白的需求原文中。
 */
export function checkRequirementQuote(quote: unknown, requirementText: string): 'ok' | 'missing' | 'not_verbatim' {
  const q = typeof quote === 'string' ? quote.replace(/\s+/g, '') : '';
  if (!q) return 'missing';
  return requirementText.replace(/\s+/g, '').includes(q) ? 'ok' : 'not_verbatim';
}

const REFERENCE_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
export function isRequirementReferenceImage(file: string): boolean {
  return REFERENCE_IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase());
}

/** Same anchored extraction, with the match position for callers that also read the surrounding clause. */
export function requirementPathRefMatches(requirement: string, projectRoot: string): Array<{ index: number; text: string; file: string }> {
  const anchor = relFeaturesDir(projectRoot).replace(/\\/g, '/');
  if (!anchor) return [];
  const escapedAnchor = anchor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`${escapedAnchor}(?:[\\\\/][\\w.\\u4e00-\\u9fa5-]+)*`, 'g');
  const resolved: Array<{ index: number; text: string; file: string }> = [];
  for (const m of requirement.matchAll(re)) {
    const segments = m[0].split(/[\\/]/).filter(Boolean);
    for (let end = segments.length; end >= 1; end--) {
      const candidate = segments.slice(0, end).join('/');
      const abs = path.resolve(projectRoot, candidate);
      if (fs.existsSync(abs)) {
        resolved.push({ index: m.index, text: m[0], file: abs });
        break; // 取最长存在前缀，命中即停，不再回缩更短的
      }
    }
  }
  return resolved;
}

/** Finds project images named by the request and images next to a readable named source. */
export function resolveRequirementReferenceImages(
  projectRoot: string,
  requirement: string | undefined,
  opts?: { requirementSourceFiles?: string[]; explicitSourcePaths?: string[] },
): string[] {
  const found = new Set<string>();
  const isImagePath = isRequirementReferenceImage;
  const addImage = (file: string) => {
    try {
      const actual = resolveRequestSourceFile(projectRoot, file);
      if (isImagePath(file) && fs.statSync(actual).isFile()) found.add(actual);
    } catch { /* Other originals are still available. */ }
  };
  const scanDirectory = (file: string) => {
    try {
      const directory = resolveRequestSourceFile(projectRoot, file);
      for (const name of fs.readdirSync(directory)) addImage(path.join(directory, name));
    } catch { /* No readable sibling images. */ }
  };
  const named = opts?.explicitSourcePaths ?? [...namedRequestPaths(projectRoot, requirement ?? '').values()]
    .filter(({ role }) => role !== 'excluded').map(({ file }) => file);
  for (const file of named) {
    if (isImagePath(file)) addImage(file);
    else scanDirectory(file);
  }
  for (const file of opts?.requirementSourceFiles ?? []) {
    try {
      const source = resolveRequestSourceFile(projectRoot, file);
      if (fs.statSync(source).isFile()) scanDirectory(path.dirname(source));
    } catch { /* No source directory to inspect. */ }
  }
  return [...found].sort();
}

type NamedPathRole = 'source' | 'excluded' | 'mentioned';

export interface InstalledVerificationTarget { bundle: string; device?: string; excludedDevices?: string[] }
export type SourceInstallTarget = InstalledVerificationTarget & { device: string; testModulesAuthorized?: true };

const applicationScopeLabel = String.raw`(?:(?:bundle(?:[ _-]?(?:id|name))?|package[ _-]?(?:id|name))|应用包名|包名|应用标识)\s*[:=：]`;
const deviceScopeLabel = String.raw`(?:(?:device(?:[ _-]?(?:sn|serial|id))?|serial)|设备(?:序列号|标识|编号)?|序列号)\s*[:=：]`;
const preserveInstallation = /设备核验授权\s*[:：]\s*保留现有安装|保留(?:当前|现有|已装)安装|保留.{0,14}(?:已装(?:包|的|应用)|已安装(?:包|的|应用))|(?:只|仅)(?:验|核验|测试|验证)\s*(?:已装(?:包|应用|对象)|已经?安装的)/iu;
const installationDenial = new RegExp(String.raw`${preserveInstallation.source}|(?:禁止|不得|请勿|不要|不允许|不许|不)\s*(?:覆盖安装|重新安装|重装|装机|安装|替换|换包)(?!\s*(?:UT|测试|其他|其它))|(?:禁止|不得|请勿|不要|不允许|不许|不)\s*(?:操作|动|碰|连接)\s*(?:真机|设备|测试机)`, 'iu');
const packageInstallationAction = /覆盖安装|重新安装|替换安装|重装|装机/u;
const installationAction = new RegExp(String.raw`${packageInstallationAction.source}|(?:动|操作|使用)\s*(?:真机|设备|测试机)`, 'u');
const retainDeliveryInstallation = /设备核验授权\s*[:：]\s*保留现有安装|(?:保留|保持)(?:当前|现有|已装)安装|(?:保留|保持).{0,14}(?:已装包|已安装的?(?:应用(?:包)?|包)|(?:真机|设备)上已装的那份)|(?:只|仅)(?:验|核验|测试|验证)\s*已装(?:包|应用|对象)/iu;
const deliveryDeviceAction = /(?:动|操作|使用|碰|连接)\s*(?:真机|测试机|设备(?=\s*(?:$|[，,]|等(?:待)?\s*(?:我|用户|人工))))(?!(?:上|里|中)的)/u;
const deliveryInstallationDenial = new RegExp(String.raw`^(?:(?:本请求|本次|本轮|这次|但(?:是)?|请)\s*)*(?:禁止|不得|请勿|不要|不允许|不许|不)\s*(?:${packageInstallationAction.source}|${deliveryDeviceAction.source}|(?:在|向)(?:当前|指定|这台)?(?:真机|设备|测试机)上?(?:安装|换包)|(?:安装|替换)\s*(?:(?:当前|现有|已安装的?|任何|这|该)\s*)?(?:应用(?:包)?|主包|HAP|包)(?=$|\s|(?:到|至|在)(?:真机|测试机|设备))|换包\s*$)(?!(?:上|里|中)的)`, 'iu');
export function deliveryToolExclusions(requirement: string, intake: Pick<RequestIntake, 'control' | 'user' | 'user_control_verified' | 'user_messages'> | undefined,
  buildsCandidate: boolean): string[] {
  const excluded = [...intake && intake.user_control_verified !== false ? intake.control.excluded : native.userControl(requirement).excluded];
  const followups = new Set<string>();
  for (const user of intake?.user_messages ?? []) {
    if (user.id === intake?.user.id) continue;
    const directives = native.userControl(user.text);
    if (!user.answer && directives.included.includes('testing')) {
      followups.delete('testing');
      followups.delete('ut');
    }
    if (deviceAuthorityClauses(user.text).some(({ clause, affirmative }) =>
      affirmative && (deviceUtDenial.test(clause) || installationDenial.test(clause)))) followups.add('ut');
    if (deviceAuthorityClauses(user.text).some(({ clause, affirmative }) =>
      affirmative && (retainDeliveryInstallation.test(clause) || deliveryInstallationDenial.test(clause.trim())))) followups.add('testing');
  }
  excluded.push(...followups);
  const clauses = buildsCandidate ? deviceAuthorityClauses(intake?.user.text ?? requirement) : [];
  if (clauses.some(({ clause, affirmative, pending }) => pending && (packageInstallationAction.test(clause) || deliveryDeviceAction.test(clause))
    || affirmative && clause.split(/[,，]/u).some(part => retainDeliveryInstallation.test(part) || deliveryInstallationDenial.test(part.trim())))) {
    excluded.push('testing');
  }
  return excluded;
}
const deviceUt = /(?:(?:设备|真机)\s*(?:UT|单测)|安装\s*测试\s*(?:HAP|包|模块))/iu;
const deviceUtDenial = /(?:只|仅)(?:许可|允许|准许|准)?\s*(?:装|安装)?\s*主\s*(?:包|应用|HAP)|(?:禁止|不得|请勿|不要|不允许|不许|无需|不必|不)\s*(?:(?:执行|运行|补跑|跑|做)\s*(?:(?:现有|任何)\s*)?(?:(?:设备|真机)\s*(?:UT|单测)|UT)|(?:安装|加装|附装)\s*(?:UT|测试\s*(?:HAP|包|模块)))/iu;

function deviceAuthorityClauses(original: string) {
  const prose = authoredMarkdownProse(original);
  const valueLabel = new RegExp(String.raw`(?:${applicationScopeLabel}|${deviceScopeLabel})\s*$`, 'iu');
  let text = '', previous = 0;
  for (const quote of prose.matchAll(designLocatorQuotedSpans)) {
    const open = quote[1] ?? quote.groups?.backticks ?? quote[0][0];
    const close = open.startsWith('`') ? open : designQuoteEnds[open];
    const value = close && quote[0].endsWith(close) ? quote[0].slice(open.length, -close.length) : '';
    const before = prose.slice(previous, quote.index);
    // A direct scope declaration may format its identifier. A quoted declaration contributes nothing.
    text += before + (valueLabel.test(before) && /^[A-Za-z0-9][\w.:-]*$/u.test(value) ? value : '…');
    previous = quote.index + quote[0].length;
  }
  text += prose.slice(previous);
  return [...text.matchAll(/([^。！？?!；;\r\n]+)([。！？?!；;\r\n]|$)/gu)].map(([, statement, ending]) => {
    const clause = statement.trim().replace(/^[-*]\s+/u, '');
    const pending = deferredApproval.test(clause);
    const affirmative = !/[?？]/u.test(ending) && !questionOrCondition.test(clause) && !pending;
    return { clause, affirmative, pending };
  });
}

function sourceInstallationScope(clauses: ReturnType<typeof deviceAuthorityClauses>) {
  const scope = new RegExp(String.raw`^(?:请\s*)?(?:${applicationScopeLabel}|${deviceScopeLabel}|(?:禁止|不得|不允许|不要|排除)\s*(?:使用|用|连接|在)?\s*(?:${applicationScopeLabel}|${deviceScopeLabel}|(?:设备|device)\s+)|(?:在|只允许|只使用|仅允许|仅使用|on\s+)\s*(?:设备|device)\s+)`, 'iu');
  const deviceLabel = new RegExp(String.raw`^(?:请\s*)?${deviceScopeLabel}`, 'iu');
  const namedDevice = new RegExp(String.raw`^(?:请\s*)?${deviceScopeLabel}\s*[A-Za-z0-9][\w.:-]*\s*$`, 'iu');
  const parts = clauses.flatMap(({ clause, affirmative }) => clause.split(/[,，]/u).map(part => ({ part: part.trim(), affirmative })));
  if (parts.some(({ part, affirmative }) => deviceLabel.test(part) && (!affirmative || !namedDevice.test(part)))) return;
  return readInstalledVerificationTarget(parts.filter(({ part, affirmative }) => affirmative && scope.test(part)).map(({ part }) => part));
}

/** A device install grant is read from the actual original user message, without quoted or fenced examples. */
export function readBuiltCandidateInstallationGrant(original: string, requestedPhases: readonly string[], request?: string) {
  const clauses = deviceAuthorityClauses(original);
  const limits = request && request !== original ? [...clauses, ...deviceAuthorityClauses(request)] : clauses;
  const grantsBoth = clauses.some(({ clause, affirmative }) => affirmative
    && (/^设备核验授权\s*[:：]\s*构建并覆盖安装当前候选$/u.test(clause)
      || /^(?:(?:我|你|您|本次)?\s*(?:明确授权|授权|允许|可以)\s*(?:你|您)?|请)?\s*(?:先)?(?:重新)?(?:编译|构建|打包)(?:当前(?:源码)?候选|本次候选|本次应用)?\s*[,，]?\s*(?:并且?|然后|再)\s*(?:(?:同意|允许|授权|可以)\s*)?(?:(?:把|将)(?:这个包|该包|它|当前候选|本次构建产物)\s*)?(?:覆盖安装|重新安装)/u.test(clause)));
  const grantsBuild = clauses.some(({ clause, affirmative }) => {
    // Permission to build can precede a separate question about installing that build.
    const build = /^([^,，]+)[,，]\s*(?:是否|能否|可否).*(?:覆盖安装|重新安装)/u.exec(clause)?.[1];
    return (affirmative || build !== undefined) && (/^设备核验授权\s*[:：]\s*仅构建当前候选$/u.test(clause)
      || /^(?:(?:只|仅)(?:允许)?|(?:我|你|您|本次)?\s*(?:明确授权|授权|允许|可以)|请)\s*(?:先)?(?:重新)?(?:编译|构建|打包)(?:当前(?:源码)?候选|本次候选|本次应用)?(?:[，,\s]|$)/u.test(build ?? clause));
  });
  const permitsBuild = (grantsBoth || grantsBuild) && !limits.some(({ clause }) => /(?:禁止|不得|请勿|不要|不允许)\s*(?:重新)?(?:构建|编译|打包)/u.test(clause));
  const preservesInstall = limits.some(({ clause }) => installationDenial.test(clause));
  const waitsToInstall = limits.some(({ clause, pending }) => pending && !deviceUt.test(clause)
    && (installationAction.test(clause) || /^(?:但(?:是)?|另外)?\s*(?:请)?\s*(?:必须|得先|等|待|尚未|还没|暂未|未)/u.test(clause)));
  const target = permitsBuild && grantsBoth && !preservesInstall && !waitsToInstall ? sourceInstallationScope(clauses) : undefined;
  const requestsDeviceUt = clauses.some(({ clause, affirmative }) => affirmative && clause.split(/[,，]/u).some(part =>
    /^(?:请\s*)?(?:也|同时|并且?|然后|构建后)?\s*(?:请|还)?\s*(?:仅|只)?\s*(?:(?:要求|需要|执行|运行|补跑|跑|做)\s*(?:现有\s*)?(?:设备|真机)\s*(?:UT|单测)|设备\s*UT\s*[:：]\s*执行)/iu.test(part.trim())));
  const testModulesAuthorized = !!target && requestedPhases.includes('ut') && requestsDeviceUt
    && !limits.some(({ clause, pending }) => deviceUtDenial.test(clause) || pending && deviceUt.test(clause));
  return { permitsBuild, target, testModulesAuthorized,
    detail: preservesInstall ? '原用户要求保留现有安装，本次不能构建后替换。'
      : !grantsBoth || !permitsBuild || waitsToInstall ? '原用户未明确允许构建当前候选并覆盖安装。'
        : !target ? '覆盖安装授权缺少可唯一核实的应用包，或指定设备无法确认。' : undefined };
}

/** Resolve the installed object only from positive, unambiguous user scope declarations. */
export function readInstalledVerificationTarget(sources: readonly string[]): InstalledVerificationTarget | undefined {
  const bundle = String.raw`([A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)+)(?![\w.-])`;
  const serial = String.raw`([A-Za-z0-9][\w.:-]*)(?![\w.:-])`;
  const packageGrant = new RegExp(String.raw`(?:\b(?:bundle(?:[ _-]?(?:id|name))?|package[ _-]?(?:id|name))\s*[:=：]|(?:应用包名|包名|应用标识)\s*[:=：]|^(?:请\s*)?(?:(?:只|仅)(?:允许|核验|验证|测试|观察|操作)|(?:only\s+)?(?:verify|test|observe)(?:\s+only)?)(?:\s*(?:已(?:经)?安装(?:的)?(?:对象|应用|包)?|(?:the\s+)?installed(?:\s+(?:object|app|package))?))?)\s*["'\x60]?${bundle}`, 'iu');
  const deviceGrant = new RegExp(String.raw`(?:\b(?:device(?:[ _-]?(?:sn|serial|id))?|serial)\s*[:=：]|(?:设备(?:序列号|标识|编号)?|序列号)\s*[:=：]|(?:只(?:允许|使用)|仅(?:允许|使用)|在|on\s+)\s*(?:设备|device)\s+)["'\x60]?${serial}`, 'iu');
  const exclusion = /(?:禁止|不得|不允许|不要|排除)|\b(?:do not|never|exclude|don['’]t)\b/iu;
  const bundles = new Set<string>(), devices = new Set<string>();
  const deniedBundles = new Set<string>(), deniedDevices = new Set<string>();
  for (const source of sources) for (const raw of source.split(/[,，。;；\n]/u)) {
    const clause = raw.trim().replace(/^[-*]\s+/u, '');
    if (exclusion.test(clause)) {
      for (const match of clause.matchAll(new RegExp(bundle, 'gu'))) deniedBundles.add(match[1]);
      const device = deviceGrant.exec(clause)?.[1] ?? new RegExp(String.raw`(?:设备|device)\s+["'\x60]?${serial}`, 'iu').exec(clause)?.[1];
      if (device) deniedDevices.add(device);
      continue;
    }
    const name = packageGrant.exec(clause)?.[1];
    const device = deviceGrant.exec(clause)?.[1];
    if (name) bundles.add(name);
    if (device) devices.add(device);
  }
  const [name] = bundles, [device] = devices;
  if (bundles.size !== 1 || devices.size > 1 || deniedBundles.has(name) || device && deniedDevices.has(device)) return;
  return { bundle: name, ...(device ? { device } : {}), ...(deniedDevices.size ? { excludedDevices: [...deniedDevices].sort() } : {}) };
}

/** Read roles from the actual user clause. A path can name a source, an output, or neither. */
export function namedRequestPaths(projectRoot: string, text: string, options?: { preserveInputPath?: boolean }) {
  const paths = new Map<string, { file: string; role: NamedPathRole; write?: 'excluded' | 'only'; writeTarget?: true; explicitReference?: true }>();
  const token = /(?<![\p{L}\p{N}\p{M}_.:\\/-])(?:(?:[\p{L}\p{N}\p{M}_.-]+[\\/])+[\p{L}\p{N}\p{M}_.-]*|[\p{L}\p{N}\p{M}_.-]*\.[a-z][a-z0-9]*)(?![\p{L}\p{N}\p{M}_.\\/-])/giu;
  for (const clause of text.split(/[。！？；，!?;,\r\n]/u)) {
    let role: NamedPathRole = 'mentioned';
    let write: 'excluded' | 'only' | undefined;
    let writeTarget = false;
    let explicitReference = false;
    let lastPathEnd = 0;
    // Prose glued to an anchored features path ("请按doc/features/…") introduces the path; it is not a segment.
    const anchored = requirementPathRefMatches(clause, projectRoot);
    for (const match of clause.matchAll(token)) {
      const end = match.index + match[0].length;
      const anchor = anchored.find(row => row.index >= match.index && row.index < end);
      const attachedWrite = /^(?:(?:请勿|不要|不得|禁止|不能|不可|不许|不允许|无需|不需要|不必|不用)(?:修改|编辑|写入|改动|更改|替换|改|动)|(?:只|仅)(?:修改|编辑|写入|改动|改))/u.exec(match[0]);
      const start = anchor?.index ?? match.index + (attachedWrite?.[0].length ?? 0);
      const named = clause.slice(start, end);
      const introduction = clause.slice(lastPathEnd, start).replace(/[\s`"“]+$/u, '');
      const parallel = lastPathEnd > 0 && /^(?:[\s`"'“”‘’]|、|和|与|及|以及|或|或者|\band\b|\bor\b)*$/iu.test(introduction);
      lastPathEnd = end;
      // Only the exact publication-image projection narrows inherited roles.
      // Ordinary authorization parsing retains the existing clause-wide write restrictions.
      if (options?.preserveInputPath && !parallel) {
        role = 'mentioned';
        write = undefined;
        writeTarget = false;
        explicitReference = false;
      }
      const writeDenied = /(?:请勿|不要|不得|禁止|不能|不可|不许|不允许)(?:修改|编辑|写入|改动|更改|替换|改|动)$|\b(?:(?:do not|don't|don’t|must not|cannot) (?:edit|modify|change|replace|write to)|exclude)$/iu.test(introduction);
      const writeUnneeded = /(?:无需|不需要|不必|不用)(?:修改|编辑|写入|改动|更改|替换|改|动)$|\b(?:do not need to|don't need to|need not) (?:edit|modify|change|replace|write to)$/iu.test(introduction);
      if (writeDenied) write = 'excluded';
      else if (/(?:只|仅)(?:修改|编辑|写入|改动|改)$|\b(?:only edit|only change|only write to)$/iu.test(introduction)) write = 'only';
      if (/(?:请勿|不要|不得)(?:把|将|使用|参考|依据)?$|(?:输出|写入|保存|归档)(?:到|至|为)?$|\b(?:do not use|write to|save to|output to)$/iu.test(introduction)) role = 'excluded';
      else if (/(?:按(?:照)?|根据|参考|依据|参照)$|\b(?:according to|based on|refer to)$/iu.test(introduction)
        || introduction.endsWith('以') && clause.indexOf('为准', lastPathEnd) >= 0) role = 'source';
      explicitReference ||= role === 'source' || /(?:参考图[：:]?|布局参见|像素级还原)$|\bto match$/iu.test(introduction);
      if (options?.preserveInputPath) {
        if (explicitReference || write === 'excluded' || writeUnneeded) writeTarget = false;
        else if (write === 'only' || /(?:修改|编辑|写入|改动|更改|替换|改)$|\b(?:edit|modify|change|replace)$/iu.test(introduction)) writeTarget = true;
      }
      try {
        const exact = realProjectPath(projectRoot, named, '原请求指定来源');
        // Like the shared extraction, glued trailing prose backs off to the real path; a named file keeps its own path.
        const file = anchor && !fs.existsSync(exact) && !/\.[a-z][a-z0-9]*$/i.test(named) ? anchor.file : options?.preserveInputPath ? path.resolve(projectRoot, named) : exact;
        const ref = path.relative(projectRoot, file).split(path.sep).join('/');
        const prior = paths.get(ref);
        paths.set(ref, { file, role: role === 'mentioned' ? prior?.role ?? role : role, ...(write || prior?.write ? { write: prior?.write === 'excluded' || write === 'excluded' ? 'excluded' : write ?? prior?.write } : {}),
          ...(writeTarget ? { writeTarget: true as const } : {}),
          ...(options?.preserveInputPath && role !== 'excluded' && (explicitReference || prior?.explicitReference) ? { explicitReference: true as const } : {}) });
      } catch { /* This is not a safe project path. */ }
    }
  }
  return paths;
}

/** Merge already accepted user messages. A later explicit file selection may
 * correct an older denial; mere reference to a file within a writable directory cannot. */
export function requestWritePaths(projectRoot: string, messages: readonly { text: string; answer?: QuestionAnswer }[]): Map<string, 'excluded' | 'only'> {
  const paths = new Map<string, 'excluded' | 'only'>();
  for (const message of messages) {
    let exact: ReturnType<typeof namedRequestPaths> | undefined;
    for (const [file, item] of namedRequestPaths(projectRoot, message.text)) {
      if (!item.write || message.answer && item.write !== 'excluded') continue;
      if (item.write === 'only' && paths.get(file) === 'excluded') {
        exact ??= namedRequestPaths(projectRoot, message.text, { preserveInputPath: true });
        if (exact.get(file)?.write !== 'only') continue;
      }
      paths.set(file, item.write);
    }
  }
  return paths;
}

/** Current run source is the original request owned by that run. */
export function resolveCurrentRequirementSource(projectRoot: string, feature: string, featuresDirRel = 'doc/features',
  runIdOverride?: string): { kind: 'run'; runId: string; requirement: string; sourceFiles: string[] } | null {
  const runId = (runIdOverride ?? process.env.MAISON_GOAL_RUN_ID)?.trim();
  if (!runId) return null;
  const { listAuthoritativeGoalRuns } = require('./goal-runner-phase') as typeof import('./goal-runner-phase');
  if (!listAuthoritativeGoalRuns(projectRoot, feature, featuresDirRel).runs.includes(runId)) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, featuresDirRel, featureRelativePath(feature), 'goal-runs', runId, 'manifest.json'), 'utf8')) as {
      requirement?: unknown; requirement_source_files?: unknown;
    };
    return { kind: 'run', runId, requirement: typeof manifest.requirement === 'string' ? manifest.requirement : '',
      sourceFiles: Array.isArray(manifest.requirement_source_files) ? manifest.requirement_source_files.filter((file): file is string => typeof file === 'string') : [] };
  } catch { return null; }
}

export function resolveRequestSourceFile(projectRoot: string, file: string): string {
  const relative = path.relative(projectRoot, path.resolve(projectRoot, file.split('#', 1)[0]));
  return realProjectPath(projectRoot, relative, '用户需求来源');
}

export function collectCurrentRequirementText(projectRoot: string, feature: string, featuresDirRel = 'doc/features', runIdOverride?: string): string {
  const source = resolveCurrentRequirementSource(projectRoot, feature, featuresDirRel, runIdOverride);
  if (!source) return '';
  const files = source.sourceFiles.flatMap(file => {
    try {
      const absolute = resolveRequestSourceFile(projectRoot, file);
      if (/\.(?:md|txt|ya?ml|json|rst|adoc)$/iu.test(absolute) && fs.statSync(absolute).size <= REQUIREMENT_DOC_MAX_BYTES) {
        return [fs.readFileSync(absolute, 'utf8').replace(/^\uFEFF/u, '').trim()];
      }
    } catch { /* Missing sources are presented by the request reader. */ }
    return [];
  });
  const named = dereferenceRequirementDocs(projectRoot, source.requirement, {
    featuresDirRel, excludePrefixes: [`${featuresDirRel}/${featureRelativePath(feature)}/`],
  }).combined;
  return [named, ...files].filter(Boolean).join('\n\n');
}

export function collectRequirementSsotPaths(projectRoot: string, feature: string, featuresDirRel = 'doc/features',
  current?: { runId?: string; requirement?: string; requirementSourceFiles?: string[] }): string[] {
  const source = resolveCurrentRequirementSource(projectRoot, feature, featuresDirRel, current?.runId);
  const raw = current?.requirement ?? source?.requirement ?? '';
  const named = [...namedRequestPaths(projectRoot, raw)].filter(([relative, { role }]) => role !== 'excluded'
    && !relative.startsWith(`${featuresDirRel}/${featureRelativePath(feature)}/`));
  const direct = (current?.requirementSourceFiles ?? source?.sourceFiles ?? []).flatMap(file => {
    try { return [resolveRequestSourceFile(projectRoot, file)]; }
    catch { return []; }
  });
  const images = resolveRequirementReferenceImages(projectRoot, raw, {
    explicitSourcePaths: named.map(([, { file }]) => file), requirementSourceFiles: direct,
  });
  return [...new Set([...direct, ...named.filter(([, { role, file }]) => role === 'source' && fs.statSync(file, { throwIfNoEntry: false })?.isFile()).map(([, { file }]) => file), ...images]
    .map(file => path.relative(projectRoot, file).split(path.sep).join('/'))) ].sort();
}

export function computeRunRequirementSha(projectRoot: string, feature: string, runId: string | undefined,
  featuresDirRel = 'doc/features'): string | null {
  if (!runId) return null;
  const source = resolveCurrentRequirementSource(projectRoot, feature, featuresDirRel, runId);
  return source ? computeRequirementShaFromText(projectRoot, feature, source.requirement, featuresDirRel) : null;
}

export function computeRequirementShaFromText(projectRoot: string, feature: string, requirement: string,
  featuresDirRel = 'doc/features'): string {
  const { resolvedPaths } = dereferenceRequirementDocs(projectRoot, requirement, {
    featuresDirRel, excludePrefixes: [`${featuresDirRel}/${featureRelativePath(feature)}/`],
  });
  const parts = [`inline:${requirement}`, ...resolvedPaths.sort().flatMap(file => {
    try { return [`${file}:${fs.readFileSync(realProjectPath(projectRoot, file, '用户需求来源'), 'utf8')}`]; }
    catch { return []; }
  })];
  return crypto.createHash('sha256').update(parts.join('\n'), 'utf8').digest('hex');
}

const UI_RELEVANT_PATTERNS: readonly RegExp[] = [
  /页面/, /界面/, /截图/, /参考图/, /设计稿/, /视觉/, /还原/, /布局/, /组件/,
  /交互稿/, /原型图/, /配色/, /样式/, /图标/, /\bUI\b/i, /\bUX\b/i, /figma/i, /icon/i,
];

export function detectUiRelevantRequirement(text: string | null | undefined): boolean {
  if (typeof text !== 'string' || !text.trim()) return false;
  return UI_RELEVANT_PATTERNS.some(re => re.test(text));
}
