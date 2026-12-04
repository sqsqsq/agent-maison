# 设计单据与 Story 归档样例

在隔离宿主中按 AgentMaison 发布件正常初始化项目，从宿主运行 `/extension install <本包绝对路径>`。三个绑定默认启用，安装后可用 `/extension inspect design-story-example` 查看前置取材、写作说明和回传动作。包可独立分发，包含两个虚构单据和本地平台替身。

从宿主 Agent 的原生入口发起真实请求。

- `/component-design card-pack-empty 用 design-story-example 的单号 DEMO-7 做设计并归档`。该单上游未分类，只涉及 WalletMain 卡包页面已有空态的局部交互。核对先取材并判档，之后短设计绑定原请求和验收，再写 Story 并读回。
- 「用 design-story-example 的单号 DEMO-42，无人值守完成设计并归档」。该单明确跨部件，包含配置、超时恢复、指标去重和账号清理。核对完整设计已质询和准入，Story 作者读取同版评审和 YAML，经实际回传得到匹配的读回。若还要求实现，核对首次读回的时间早于施工派发。
- 将同一请求中的「做设计并归档」改成「做设计」作对照，或明确写「只要本地 Story」。同一个宿主也可用本地需求文件走不依赖插件的路径。

归档正文是本需求目录内的 `AR/story.md`。第一次回传会在隔离宿主的 `doc/design-story-example-simulator` 保存旧正文备份，并把新正文、版本和 `write_count` 落到 `DEMO-7.json` 或 `DEMO-42.json`。检查正文和回执中的读回版本、正文摘要。原需求从本包虚构数据回读，后续取材仍使用原需求。

需要验收恢复时，在宿主替身目录写入 `controls.json`。省略任意选项即用正常值。

| 设置 | 行为 |
|---|---|
| `{"read_credential":false}` | 取材等待；恢复此开关后沿同一原请求继续 |
| `{"write_credential":false}` | 保留本地设计和 Story，按原请求续办归档 |
| `{"disconnect_after_write":true}` | 首次写成功后模拟断联；重入先读回并补回执，写入次数保持为一 |
| `{"fetch_delay_ms":35000,"archive_delay_ms":35000}` | 延迟模拟 I/O，用于宿主长调用、硬截止和取消验收 |
| `{"archive_readback_delay_ms":35000}` | 模拟写入后尚未读回的长等待，可在此时中断进程再续办 |
| `{"unavailable_materials":["management-console.json"]}` | DEMO-42 返回其他可用材料，同时报告缺失项 |

并发冲突可在取材后将同一模拟单据的 `revision` 和 `body` 改成第三方版本。继续原请求时应保留该版本并报告待处理条件。也可在宿主用 `/extension disable design-story-example archive-story` 关闭回传，核对可用的设计先完成，再启用绑定沿原入口续办。
