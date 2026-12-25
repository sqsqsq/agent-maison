import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { realProjectPath } from './project-relative-path';
import type { ExternalDesignSource } from './design-source-acquisition';
import { namedRequestPaths, resolveRequirementReferenceImages, isRequirementReferenceImage, type RequestIntake } from './request-intake';

export interface PublicationOriginalIdentity {
  path: string;
  sha256: string;
}

const relative = (root: string, file: string) => path.relative(root, file).replace(/\\/g, '/');
const managedRead = require('../../../agents/deepseek-harness/managed-read-scope.cjs') as {
  authorizedProjectPath(root: string, run: undefined, file: string): boolean;
};

/** Raw originals have the same physical file restrictions as formal outputs and tools. */
export function publicationOriginalIdentity(root: string, ref: string): PublicationOriginalIdentity {
  const file = realProjectPath(root, ref, '出版原件');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (path.relative(path.resolve(root, ref), file) !== '' || !managedRead.authorizedProjectPath(root, undefined, file)
    || !stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    throw new Error(`出版原件不是本单可读的普通文件：${ref}`);
  }
  return { path: relative(root, file), sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex') };
}

export type RequestSourceRole = 'engineering' | 'auxiliary' | 'publication' | 'output' | 'excluded';

/** 工程准备、独立首签和成文取材共用的来源用途。用途只来自用户指认、取材批次的登记和实际收件，不看目录名或后缀。
 * 谁都没说明用途时返回 undefined，按普通发现处理。 */
export function requestSourceRole(file: string, known: {
  named?: ReadonlyMap<string, { role: string }>; engineeringRefs?: readonly string[]; external?: ExternalDesignSource; isOutput?: (file: string) => boolean;
}): RequestSourceRole | undefined {
  const { named, engineeringRefs = [], external, isOutput } = known;
  const listed = (refs?: readonly string[]) => refs?.some(ref => ref.split('#', 1)[0] === file) === true;
  if (named?.get(file)?.role === 'excluded') return 'excluded';
  if (listed(external?.material_sources)) return 'auxiliary';
  if (listed(engineeringRefs)) return 'engineering';
  if (listed(external?.publication_sources?.map(item => item.path))) return 'publication';
  if (isOutput?.(file)) return 'output';
  // 批次内每份原件都有登记，没登记的邻近文件不因同目录取得用途。
  const batches = [external?.materialization, external?.publication_batch?.path].flatMap(manifest => manifest ? [path.posix.dirname(manifest) + '/'] : []);
  return batches.some(batch => file.startsWith(batch)) ? 'excluded' : undefined;
}

export interface PublicationReferenceCandidate {
  path: string;
  required: boolean;
  explicitReference?: true;
}

/** 工程侧按文本读不了的原件只供成文查阅，按内容认，不列格式清单。 */
function isBinaryFile(file: string): boolean {
  try { return fs.statSync(file).isFile() && fs.readFileSync(file).includes(0); } catch { return false; }
}

/** Exact user references only. The engineering resolver may additionally discover sibling images. */
export function publicationReferenceCandidates(root: string, users: readonly { text: string }[], intake?: Pick<RequestIntake, 'targets' | 'explicit_targets'>): PublicationReferenceCandidate[] {
  const named = namedRequestPaths(root, users.map(user => user.text).join('\n'), { preserveInputPath: true });
  const explicit = new Set(intake?.explicit_targets ?? []);
  const referenceImages = new Set(resolveRequirementReferenceImages(root, undefined, {
    explicitSourcePaths: [...named.values()].filter(entry => entry.role !== 'excluded' && isRequirementReferenceImage(entry.file)).map(entry => entry.file),
  }).map(file => relative(root, file)));
  return [...named].flatMap(([ref, entry]) => {
    if (requestSourceRole(ref, { named }) === 'excluded' || entry.write === 'only' || entry.writeTarget || explicit.has(ref)) return [];
    const required = entry.role === 'source';
    const candidate: PublicationReferenceCandidate = { path: ref, required,
      ...(entry.explicitReference ? { explicitReference: true } : {}) };
    // Additional image formats remain ordinary read-only originals. Their
    // format does not grant an unsupported native image-reading capability.
    if (!isRequirementReferenceImage(ref)) return /\.(?:gif|bmp|svg)$/iu.test(ref) || entry.explicitReference && isBinaryFile(entry.file) ? [candidate] : [];
    // Keep explicit missing references and first-use mentioned references for diagnostics.
    return referenceImages.has(ref) || required || !fs.existsSync(entry.file)
      ? [candidate] : [];
  });
}
