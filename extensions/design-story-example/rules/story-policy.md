# 演示项目 Story 规则

宿主显式启用 `story-policy` 后，应用以下示例规则。由 Maison 核实原请求来源、实际规模及归档授权。DEMO-43 涉及已扣款业务恢复，项目要求整稿独立审读通过后才能正式交付，并要求核对本单正式图示的实际显示。其余演示单和本地需求由用户是否明确要求独审决定。没有列出显示要求的单据仍按原请求的适用要求办理。

```json
{
  "required_locators": ["DEMO-7", "DEMO-8", "DEMO-42", "DEMO-43"],
  "local_by_scale": {"trivial": false, "small": false, "medium": true, "complex": true},
  "review_required_locators": ["DEMO-43"],
  "display_required_locators": ["DEMO-43"]
}
```
