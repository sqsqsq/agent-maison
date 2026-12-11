import * as fs from 'node:fs';
import * as path from 'node:path';
import YAML from 'yaml';
import { resolveFeatureArtifact } from '../../config';
import { BLUEPRINT_PROJECTION_FILES, deriveBlueprintSkillInput } from '../../scripts/utils/blueprint-skill-projection';

/** Seeds explicit historical inputs for tests of consumers that accept user-provided files. */
export function seedHistoricalProjection(projectRoot: string, feature: string, frameworkRoot: string, _prior?: unknown,
  phase?: 'spec' | 'plan'): string[] {
  const projection = deriveBlueprintSkillInput(projectRoot, feature, frameworkRoot, phase === 'spec' ? 'acceptance' : 'contracts');
  if (projection.state === 'invalid') throw new Error(projection.detail);
  return Object.entries(projection.artifacts ?? {}).flatMap(([artifact, content]) => {
    if (phase === 'spec' && artifact !== 'acceptance@1' || phase === 'plan' && artifact === 'acceptance@1') return [];
    const name = BLUEPRINT_PROJECTION_FILES[artifact];
    if (!name) return [];
    const file = resolveFeatureArtifact(projectRoot, feature, name).canonicalPath;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, YAML.stringify(content));
    return [file];
  });
}
