import * as fs from 'fs';
import * as path from 'path';
import type { ArchitectureDsl } from '../../config';

/** 随鸿蒙平台发布的五层示例。架构约束没有默认值，用到分层规则的用例要像宿主一样把它写进配置。 */
export const fiveLayers = (): ArchitectureDsl => JSON.parse(fs.readFileSync(
  path.resolve(__dirname, '../../../profiles/hmos-app/skills/framework-init/templates/preset-5-layer.sample.json'), 'utf8'));

/** 只有一层的完整约束：给只要求配置有效、不核对分层的用例。 */
export const oneLayer = (id = 'src', intra_layer_deps: 'dag' | 'forbid' = 'dag'): ArchitectureDsl => ({
  outer_layers: [{ id, can_depend_on: [], intra_layer_deps }], module_inner_layers: ['shared', 'data', 'domain', 'presentation'],
  inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets' });
