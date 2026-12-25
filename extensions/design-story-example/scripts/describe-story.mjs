import { realpathSync } from 'node:fs';
import path from 'node:path';
import { waiting } from './simulator.mjs';
import { describeReferences, displayRequirements, filePart, imageKind, inlineFigures, isHash, readSignedFile, samePath } from './story-content.mjs';

const stem = ref => path.posix.parse(ref).name.toLowerCase();

/** 只解析签入的正文、正式资源和查看件，不启动制图、不扫描目录，也不判定通过。 */
export default function describeStory(input) {
  try {
    if (input.plugin_id !== 'design-story-example' || !isHash(input.scope_sha256)) throw new Error('解析范围无效');
    const root = realpathSync(input.project_root);
    const document = input.document.path;
    const body = readSignedFile(root, input.document).toString('utf8');
    const { references, findings } = describeReferences({ body, document, resources: input.resources,
      sources: [...input.sources, ...input.rule_refs].map(file => file.path) });

    const figures = inlineFigures(body, document).map(figure => ({ ...figure, source_refs: [figure.subject], views: [] }));
    for (const resource of input.resources) {
      const kind = imageKind(readSignedFile(root, resource));
      if (!kind) continue;
      const editor = input.editor_sources.find(relation => samePath(relation.resource, resource.path));
      figures.push({ subject: resource.path, kind, source_refs: [resource.path, ...(editor ? [editor.source] : [])],
        views: [{ path: resource.path, association: 'object', native_only: kind === 'svg' }],
        labels: references.filter(reference => reference.image && samePath(reference.to, resource.path)).map(reference => reference.label).filter(Boolean) });
    }
    const originals = input.sources.map(file => filePart(file.path));
    const views = input.view_paths.filter(view => !originals.some(file => samePath(file, view.path)) && imageKind(readSignedFile(root, view)) === 'image');
    const viewName = ({ subject }) => subject.includes('#') ? subject.split('#')[1] : stem(subject);
    const requested = displayRequirements(figures, input.user_messages);
    const subjects = figures.map(figure => {
      const requirements = [...requested.get(figure.subject),
        ...(input.display_required ? [`已采用规则明确要求实际显示：${input.rule_refs.map(ref => ref.path).join('、')}`] : []),
        ...(figure.kind === 'image' ? ['最终交付本身为位图，实际图义需要核对该正式图。'] : [])];
      if (figure.kind !== 'image') {
        for (const view of views) {
          if (figure.views.some(file => samePath(file.path, view.path))) continue;
          const named = figures.filter(candidate => viewName(candidate) === stem(view.path));
          if (!named.length || named.includes(figure)) figure.views.push({ path: view.path, association: named.length === 1 ? 'identified' : 'reported', native_only: false });
        }
      }
      return { subject: figure.subject, source_refs: figure.source_refs, source_allowed: figure.kind !== 'image', views: figure.views,
        display_required: requirements.length > 0, requirements };
    });
    return { status: 'success', scope_sha256: input.scope_sha256, references: references.map(({ from, to }) => ({ from, to })),
      subjects, requires_reference_evidence: references.some(reference => reference.formal), findings };
  } catch {
    return waiting('demo_description_input_unavailable', '请核对本次签入的实际正文、资源与查看件摘要后续办。');
  }
}
