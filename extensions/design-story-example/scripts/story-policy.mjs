import { readFileSync } from 'node:fs';
import { waiting } from './simulator.mjs';

const ruleRef = 'rules/story-policy.md';

export default function storyPolicy({ source, scale }) {
  let rule;
  try {
    const text = readFileSync(new URL(`../${ruleRef}`, import.meta.url), 'utf8');
    rule = JSON.parse(/^```json\r?\n([\s\S]*?)\r?\n```$/m.exec(text)?.[1] ?? '');
    if (!Array.isArray(rule.required_locators) || !rule.local_by_scale || typeof rule.review_required !== 'boolean') {
      throw new Error('规则格式无效');
    }
  } catch {
    return waiting('demo_policy_unavailable', '请修复演示项目的 Story 规则原件后沿原请求继续。');
  }

  const decision = (required, reason) => ({
    status: 'success', required, review_required: rule.review_required, reason, rule_refs: [ruleRef],
  });
  if (source) {
    if (source.plugin_id !== 'design-story-example' || !rule.required_locators.includes(source.locator)) {
      return waiting('demo_policy_source_unknown', '请核对本单来源及演示项目已采用的单据规则。');
    }
    return decision(true, `演示项目规定 ${source.locator} 须形成业务 Story。`);
  }

  const required = Object.hasOwn(rule.local_by_scale, scale) ? rule.local_by_scale[scale] : undefined;
  if (typeof required !== 'boolean') {
    return waiting('demo_policy_scale_unknown', '请沿原请求核实本地需求的实际规模，以确定文稿义务。');
  }
  return decision(required, `演示项目规定本地 ${scale} 需求${required ? '须形成' : '可免交'}业务 Story。`);
}
