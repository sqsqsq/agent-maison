import { readFileSync } from 'node:fs';
import { waiting } from './simulator.mjs';

const ruleRef = 'rules/story-policy.md';

export default function storyPolicy({ source, scale }) {
  let rule;
  let displayLocators;
  try {
    const text = readFileSync(new URL(`../${ruleRef}`, import.meta.url), 'utf8');
    rule = JSON.parse(/^```json\r?\n([\s\S]*?)\r?\n```$/m.exec(text)?.[1] ?? '');
    displayLocators = rule.display_required_locators ?? [];
    if (!Array.isArray(rule.required_locators) || !rule.local_by_scale || !Array.isArray(rule.review_required_locators)
      || rule.review_required_locators.some(locator => !rule.required_locators.includes(locator))
      || !Array.isArray(displayLocators) || displayLocators.some(locator => !rule.review_required_locators.includes(locator))) {
      throw new Error('规则格式无效');
    }
  } catch {
    return waiting('demo_policy_unavailable', '请修复演示项目的 Story 规则原件后沿原请求继续。');
  }

  const decision = (required, reviewRequired, reason, displayRequired = false) => ({
    status: 'success', required, review_required: reviewRequired, reason, rule_refs: [ruleRef],
    ...(displayRequired ? { display_required: true } : {}),
  });
  if (source) {
    if (source.plugin_id !== 'design-story-example' || !rule.required_locators.includes(source.locator)) {
      return waiting('demo_policy_source_unknown', '请核对本单来源及演示项目已采用的单据规则。');
    }
    const reviewRequired = rule.review_required_locators.includes(source.locator);
    const displayRequired = displayLocators.includes(source.locator);
    return decision(true, reviewRequired, `演示项目规定 ${source.locator} 须形成业务 Story${reviewRequired ? '，并经整稿独立审读' : ''}${displayRequired ? '，核对本单正式图示的实际显示' : ''}。`, displayRequired);
  }

  const required = Object.hasOwn(rule.local_by_scale, scale) ? rule.local_by_scale[scale] : undefined;
  if (typeof required !== 'boolean') {
    return waiting('demo_policy_scale_unknown', '请沿原请求核实本地需求的实际规模，以确定文稿义务。');
  }
  return decision(required, false, `演示项目规定本地 ${scale} 需求${required ? '须形成' : '可免交'}业务 Story。`);
}
