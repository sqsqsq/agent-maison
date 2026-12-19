# 设计单据与 Story 归档样例

在隔离宿主中按 AgentMaison 发布件正常初始化项目，从宿主运行 `/extension install <本包绝对路径>`。前置取材、写作说明和回传动作默认启用，企业成文规则 `story-policy` 默认关闭。安装后可用 `/extension inspect design-story-example` 查看各绑定。包可独立分发，包含三个虚构单据和本地平台替身。

宿主采纳演示项目规则时，运行 `/extension enable design-story-example story-policy`。规则使用包内 [规则原件](rules/story-policy.md)，已采用的演示单全部要求本地 Story，本地特别简单或小型请求可免交，中型或复杂请求必须成文。写作知识声明 `AR/story.md`；本地写作无需启用回传动作。明确的文稿与归档要求仍沿同一原始请求核实。

从宿主 Agent 的原生入口发起真实请求。

- `/component-design card-pack-empty 用 design-story-example 的单号 DEMO-7 做设计并归档`。该单上游未分类，只涉及 WalletMain 卡包页面已有空态的局部交互。核对先取材并判档，之后短设计绑定原请求和验收，再写 Story 并读回。
- 「开发 DEMO-8，把 `src/title.ts` 里的提示错字按单据改掉」。该单只将「已扣款，请稍侯」更正为「已扣款，请稍候」，规则启用时取得本单正文，保持微型。分别经直接办理和受管入口发起新请求。明确追加同单归档的另一个新请求使用真实微型依据完成回传。
- 「用 design-story-example 的单号 DEMO-42，无人值守完成设计并归档」。该单明确跨部件，包含配置、超时恢复、指标去重和账号清理。核对完整设计已质询和准入，Story 作者读取同版评审和 YAML，经实际回传得到匹配的读回。若原话明确要求读回后才能施工，核对首次读回的时间早于施工派发。
- 「开发 DEMO-7，不上传」和「修复本地 ISSUE-206」分别观察外部小单与本地同规模请求的规则结果，另按实际证据将本地需求判为中型再观察。同一个宿主可关闭规则后对照，或明确要求本地稿、明确不要稿并核对规则冲突。「只取 DEMO-8 的材料」和 `/story init DEMO-8` 使用同一 `source_only: true, publication: unspecified` 入口，以取件为终点。
- 只要本地稿时，可执行 `/extension disable design-story-example archive-story` 并继续本地写作。该路径只读已有来源，不需要平台凭据。

归档正文为本请求已确定的输出根下 `AR/story.md`。微型直接办理可使用原请求报告目录作为输出根。第一次回传会在隔离宿主的 `doc/design-story-example-simulator` 保存原目标备份，并把新正文、已关联附件、版本和 `write_count` 落到对应演示单号的 JSON。核对同一 `operation_id`、完整原 `payload`、预期正文摘要以及实际读回正文、附件集合与版本摘要。纯正文回传 `attachments: []`，旧远端附件若存在仍保留，读回包含其实际摘要。集合基线使用 `SHA256(stableStringify([正文摘要, 按远端名称排序的附件摘要列表]))`。原需求从本包虚构数据回读，后续取材仍使用原需求。

需要验收恢复时，在宿主替身目录写入 `controls.json`。省略任意选项即用正常值。

| 设置 | 行为 |
|---|---|
| `{"read_credential":false}` | 取材或读回等待；恢复此开关后沿同一原请求继续 |
| `{"write_credential":false}` | 保留本地 Story 与已有结果，按原请求续办归档。若此前操作已写入，只读恢复仍可补读回 |
| `{"disconnect_after_write":true}` | 首次写成功后模拟断联；重入先读回并补回执，写入次数保持为一 |
| `{"fetch_delay_ms":35000,"archive_delay_ms":35000}` | 延迟模拟 I/O，用于宿主长调用、硬截止和取消验收 |
| `{"archive_readback_delay_ms":35000}` | 模拟写入后尚未读回的长等待，可在此时中断进程再续办 |
| `{"unavailable_materials":["management-console.json"]}` | DEMO-42 返回其他可用材料，同时报告缺失项 |

并发冲突可在取材后将同一模拟单据的 `revision` 和 `body` 改成第三方版本。继续原请求时应保留该版本并报告待处理条件。也可在宿主用 `/extension disable design-story-example archive-story` 关闭回传，核对可用的设计先完成，再启用绑定沿原入口续办。
