---
name: story
description: 演示单据的取材与原请求业务 Story 交付。
---

# Story

`/story init <演示单号>` 与“只拉取这张演示单的材料”共用 Maison 的原请求取材入口。按真实用户消息确定单号与 `user_id`，取得准确原生引用，使用当前本单 ID，运行宿主的公开命令：

```bash
npm --prefix framework/harness run check:component-blueprint -- --project-root "<宿主根>" --blueprint "<本单ID>" --prepare-source --session-ref "<原生用户引用>" --design-intent '<本次JSON>' --json
```

`init` 的 JSON 使用 `{"user_id":"<真实消息ID>","source":{"plugin_id":"design-story-example","locator":"<演示单号>"},"publication":"unspecified","source_only":true}`。读取实际返回的原件路径，取得材料即结束；等待时沿原请求及真实条件续办取材。

已受理的业务稿交付沿 `framework/docs/operations/project-entry.md` 使用本单确定的原请求及 `--deliver-publication`。继续原任务的 Story 不另起取材或回传；用户明确要求同单归档时，先沿原请求受理真实归档授权。涉及正式设计或施工时沿 Maison 统一入口。
