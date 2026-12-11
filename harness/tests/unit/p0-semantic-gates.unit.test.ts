import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { evaluateAcceptanceFlowStructure, projectAcceptanceFlows, type AcceptanceCriterion } from '../../scripts/utils/p0-semantic-gates';
import { runUnitCases } from '../utils/unit-cases';

const text = '保存完成后显示确认页';
const criterion: AcceptanceCriterion = { id: 'AC-1', priority: 'P0', ut_layer: 'device', linked_flow: 'save',
  checkpoint: { pre_screen: 'editing', action: { type: 'tap', target_element_id: 'submit' },
    post_screen: 'confirmed', required_element_ids: ['confirmation'] },
  requirement_ref: { source_path: 'request.md', snippet: text },
};

export function runAll() {
  return runUnitCases([
    { name: 'current typed flow validates its checkpoint and verbatim source', run() {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-p0-blueprint-'));
      try {
        fs.writeFileSync(path.join(root, 'request.md'), text);
        const read = (input: AcceptanceCriterion, screens = ['editing', 'confirmed']) =>
          evaluateAcceptanceFlowStructure(root, { criteria: [input], flows: { save: screens } })[0];
        assert.equal(read(criterion).status, 'PASS');
        const invalid = read({ ...criterion, requirement_ref: { ...criterion.requirement_ref, snippet: '保存后重新开始' } });
        assert.equal(invalid.status, 'FAIL');
        assert.match(invalid.details ?? '', /引文/);
        const unowned = read(criterion, ['editing', 'intermediate', 'confirmed']);
        assert.equal(unowned.status, 'FAIL');
        assert.match(unowned.details ?? '', /跳边/);
        assert.equal(evaluateAcceptanceFlowStructure(root, undefined)[0].status, 'SKIP');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    } },
    { name: 'a unique typed checkpoint chain derives a flow and competing branches stay unresolved', run() {
      const next = { ...criterion, id: 'AC-2', checkpoint: { ...criterion.checkpoint,
        pre_screen: 'confirmed', post_screen: 'listing' } };
      assert.deepEqual(projectAcceptanceFlows([criterion, next]), { save: ['editing', 'confirmed', 'listing'] });
      const competing = { ...next, id: 'AC-3', checkpoint: { ...next.checkpoint, post_screen: 'account' } };
      assert.deepEqual(projectAcceptanceFlows([criterion, next, competing]), {});
    } },
  ]);
}
