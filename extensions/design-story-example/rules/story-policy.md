# 演示项目 Story 规则

宿主显式启用 `story-policy` 后，应用以下示例规则。由 Maison 核实原请求来源、实际规模及归档授权。规则中的 `review_required` 在纯正文演示中关闭。

```json
{
  "required_locators": ["DEMO-7", "DEMO-8", "DEMO-42", "DEMO-43"],
  "local_by_scale": {"trivial": false, "small": false, "medium": true, "complex": true},
  "review_required": false
}
```
