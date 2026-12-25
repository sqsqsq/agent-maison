import path from 'node:path';
import {
  demoCase, fixture, projectFile, remoteTicket, sha256, simulatedLatency, simulator, versionOf, waiting, writeAtomic, writeJson,
} from './simulator.mjs';

export default async function fetchSource({
  project_root: projectRoot, plugin_id: pluginId, locator, blueprint_id: blueprintId, component_id: componentId, material_dir: materialDir,
}) {
  const example = demoCase(locator);
  if (!example) return waiting('demo_ticket_missing', '请核对本次请求中的演示单号 DEMO-7、DEMO-8、DEMO-42 或 DEMO-43。');
  const { controls, ticket } = simulator(projectRoot, locator);
  if (controls.read_credential === false) return waiting('demo_read_credential_missing', '请通过宿主替身启用取材访问，再续办原请求。');
  const publicationVersion = locator === 'DEMO-43' ? controls.publication_originals : undefined;
  if (publicationVersion !== undefined && !['v1', 'v2'].includes(publicationVersion)) {
    return waiting('demo_publication_originals_invalid', '请将 DEMO-43 的演示出版原件版本设为 v1 或 v2，再沿原请求继续。');
  }
  await simulatedLatency(controls, 'fetch_delay_ms');

  const relative = name => path.posix.join(materialDir, name);
  const write = (name, bytes) => writeAtomic(projectFile(projectRoot, relative(name)), bytes);
  const originalRef = relative('original-requirement.md');
  write('original-requirement.md', example.original);
  const observedAt = new Date().toISOString();
  const missingMaterials = [];
  const materialSources = [];
  const materialNames = publicationVersion ? [...example.materials, 'publication-reading.md'] : example.materials;
  for (const name of materialNames) {
    if (controls.unavailable_materials?.includes(name)) {
      missingMaterials.push({ kind: name, reason: '演示平台当前未返回这份辅助材料。' });
      continue;
    }
    write(name, fixture(name));
    materialSources.push(relative(name));
  }

  const publicationSources = [];
  if (publicationVersion) {
    const originals = [
      ['enterprise-original.docx', publicationVersion === 'v2' ? 'enterprise-original-v2.docx' : 'enterprise-original.docx'],
      ['publication-reference.png', 'publication-reference.png'],
    ];
    for (const [name, source] of originals) {
      if (controls.unavailable_materials?.includes(name)) {
        missingMaterials.push({ kind: name, reason: '演示平台当前未返回这份出版原件。' });
        continue;
      }
      write(name, fixture(source));
      publicationSources.push(relative(name));
    }
  }

  const materialization = relative('materialization.json');
  const sourceRevision = 'original-v1';
  writeJson(projectFile(projectRoot, materialization), {
    artifact: 'requirement-source-materialization@1',
    blueprint_id: blueprintId,
    component_id: componentId,
    producer: { provider_id: pluginId, materialized_at: observedAt },
    items: [{
      item_id: locator + '-request', kind: 'requirement',
      source_ref: originalRef, source_revision: sourceRevision, source_sha256: 'sha256:' + sha256(example.original),
      provenance: {
        source_kind: 'demo-ticket-original', source_ref: originalRef, source_revision: sourceRevision,
        observed_at: observedAt, evidence_strength: 'authoritative', extraction_method: 'design-story-example',
      },
      authority: { owner: 'demo-product', formality: example.formality },
    }],
  });
  return {
    status: 'success', materialization, material_sources: materialSources,
    ...(publicationSources.length ? { publication_sources: publicationSources } : {}),
    remote_baseline: versionOf(remoteTicket(ticket, example, controls)),
    ...(missingMaterials.length ? { missing_materials: missingMaterials } : {}),
  };
}
