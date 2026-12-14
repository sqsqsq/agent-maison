# Framework 3.1.0 发布说明

**状态**：本地开发中，尚未对外发布。文末保留较早候选的终验记录。
**早期候选验收日期**：2026-09-04
**对比基线**：Framework 3.0.0
**早期候选产物**：`dist/framework-3.1.0.zip` 与同名 `.manifest.json`。文末记录对应的包身份与终验结果。

开发中的 3.1.0 使用一条施工循环。特别简单的需求直接修改并运行适用检查。需要设计的需求生成机器蓝图和同版八章稿。单结果沿原请求施工，有多个独立交付结果时才拆正式 CU。各 CU 消费同一完成判据，父层负责依赖及真实组合验收。文末早期候选的包和终验日期保留，当前新版的正式宿主、稳定自提判据及真实多 CU 业务组合仍待验证。

## 消费者可见变化

- **统一请求入口与 `/component-design`**。正式请求从用户原话及真实授权进入，按实际影响确定是否需要设计和拆分。明确只要设计时可进入 `/component-design`，获得同版蓝图与八章稿。
- **完整交付与专项入口**。`goal-mode` 从原始来源执行完整交付，也可选择独立核验现有对象。局部实现、审查、具名 UT 和真机分别由 `coding`、`code-review`、`business-ut`、`device-testing` 执行。Maison 的 `/spec`、`/plan` 和旧功能阶段 runner 退出。未提供专用 design lens 的 profile 使用通用蓝图与同一施工循环。
- **独立只核验**。可核验当前源码候选或设备上的已装对象。两种都只交独立结论和原件，均不派作者或自动返修。已装对象保留当前安装。源码候选须有原用户的构建与覆盖安装授权，且绑定受权包和设备，才能通过首次签发的 `--verify-built-candidate-with-install` 安装。仅选择检查或点名包和设备不给予覆盖权限。UI 或设备 UT 无权换包时保留缺证。[只核验的授权与入口](docs/operations/goal-mode-runbook.md#只核验)
- **DSH 受管执行选择**。在原请求 manifest 设 `unattended.managed_execution_only: true`，可让后台作者使用原生编辑、检索和同权限协作，通过已有受管入口选择获准的编译和检查。本次调用的通用终端与外部执行入口停用，续接沿原授权。该选择约束模型可调用的工具，受管编译和测试仍会执行项目代码。
- **蓝图与验收**。机器蓝图保存设计、真实引用及外部契约。独立方从原始来源定可观察预期，对照同版设计一次，再在当前候选上核验。正式 CU 准入检查有效设计、写域和实际依赖。
- **真机原件与界面核验**。每例交回可取得的截图、控件树、原生步骤与断言。完整请求由独立方对照原图和同状态截图，按有效来源区分布局、图位、资源取用和轻微样式差异。具名单跑交回工具结果，由发起方核实版式。旧视觉档位、金丝雀和视觉 provider 配置退出执行。
- **进行中补充和交付后更正**。进行中按真实裁决重判受影响的承诺。只有独立方在设计对照时明确确认这条补充不影响任何承诺，才可沿用同一候选上的结论。原候选和原件仍须有效。影响未说明时沿原核验要求。交付后的更正按新请求只验改动处，原交付结果和当时有效裁决保留。
- **演进工作区**：蓝图位于 `<features_dir>/<blueprint_id>/blueprint/`，CU 与施工产物位于 `<features_dir>/<blueprint_id>/<change_unit_id>/`。同部件多次演进互不覆盖，跨蓝图不能满足依赖或继承完成事实。
- **连续推进与部件闭环**：CU 消费稳定 `design_refs`，ready set 从依赖、阻塞与真实完成事实派生；复用既有 Goal Mode 恢复。closure 核对需求、设计、实现、运行时边、组合证据及知识归位，单 CU 与多 CU 共用算法。
- **宿主适配接缝**：需求物化、评审发布、评审反馈保持各自方向和权责。发布件内的 `docs/operations/component-design-host-adaptation.md` 提供适配契约、样例与校验命令。
- **实例扩展**：通过 `/extension` 管理按插件组织的清单 2.0。宿主选择与提供方声明各自保存。知识和动作通过版本化时点投递，本地产物在实际使用前准备、就绪时复用，单包失败时其他插件仍可用。已删除包的受管本地残留可在下次管理或消费前清理。工程惯例、组件资产发现和选型继续进入蓝图、CU 和 review。

## 升级操作

1. 把校验后的 zip 解压到消费者工程，得到 `framework/`；仅在 `framework/harness/` 安装依赖。
2. 运行 `framework-init` UPDATE，物化统一入口及四个专项。备份清理可识别的 Maison 旧跳板，包括 `app-component-blueprint`、`spec` 和 `plan`。
3. 从统一入口发起新需求。升级后若要继续旧 Feature，由用户删除对应的旧 Feature 目录，再用原始需求在新版重新发起。旧 Feature 和 run 的迁移及续跑不在本版范围。
4. 自定义 `paths.features_dir` 且未显式配置 receipt/reports pattern 时，默认落点随 features_dir 派生。需要保留旧落点时显式配置 pattern。

旧版平铺扩展留在原处，运行时提示按需手工接入。维护者选择所需资源和包边界，再从干净的扩展根走正常安装流程。[实例扩展迁移说明](MIGRATION.md#310-实例扩展按插件组织与手工接入)

## 验收边界与后续

- 本次只验 Maison 仓内机制与临时消费者，未修改真实宿主；未执行 AI 记账、借款、保单业务验收、真实设备验收或 ClaudeCode + MiniMax 交互验收。
- G8 真实宿主语义验收仍待按 M6 契约提供材料并执行；临时 fixture 的 PASS 不替代这些证据。
- Service 透镜、跨部件自动交接和真实多 CU 并发不在本版；3.2.0 已登记的后续 plan 保持原状态。

## 早期候选终验记录

首轮已执行 `cd harness && npm test`：typecheck 通过、unit 4205/4205、fixtures 46/46；发布脚本测试当时为 29/29，计数修复后的最终结果为 30/30；default/release plan 门与独立 `npm run release:verify` 通过。

P1/P2/P3 已于 2026-09-04 同步规格并归档，各自的 release task 按上述结果勾选。归档后 OpenSpec strict validation 为 37/37，Enforcement 路径校验通过；已有 e4/b9 蓝图 requirement 5/5 原样保留。P1 测试的 active-change 路径在归档后实测 95/96，改为确定的归档路径并核对终态后 96/96。

第三次 `npm run release:all` 在干净提交 `a7a6054bfdab30ad125bfb34a011164c531e38d2` 上完整通过：发布 plan 门 → typecheck → unit 4205/4205 → fixtures 46/46 → pack → 同 zip verify → 同 zip 临时消费者 smoke → 提升到本地 dist。未跳过发布 plan 门，verify 内部仅复用该链前置已通过的 typecheck。

消费者 smoke 完整执行安装、harness 依赖安装、提交、CRLF clone、克隆副本依赖安装、UPDATE 覆盖、发布件自带的全局检查与 Goal 场景；9 条登记用例中 8 条实测覆盖、1 条已登记退役、零待实现。UPDATE 的 M/D/?? 状态及五种 Git 状态下的 catalog 一致性、停放/恢复、supervisor 唤醒、截断链后继、源码漂移回 coding、崩溃恢复、build 失败有限重试和 head 失配恢复均通过。退役项是宿主 SCM 忽略配置，不计作实测通过；所有宿主均为临时 fixture。

| 产物字段 | 实际结果 |
|---|---|
| zip | [framework-3.1.0.zip](dist/framework-3.1.0.zip) |
| sidecar | [framework-3.1.0.manifest.json](dist/framework-3.1.0.manifest.json) |
| 大小 | 5,768,094 bytes |
| zip SHA-256 | `26b037bedc87ecc2b82b89461970bbbed487dbb0ea739cae5d8d7a98a866295e` |
| 包内 manifest SHA-256 | `6fa658810b8b087d177d4aa7343a7f9dd0cfef2667333ffe19269cd82660d494` |
| source_commit | `a7a6054bfdab30ad125bfb34a011164c531e38d2` |
| built_at | `2026-09-04T12:13:42.368Z` |
| manifest 文件数 | 1210 |

已重新计算 zip SHA-256 并与 sidecar 比对，读取包内 manifest 确认 source_commit 与构建时 HEAD 一致；`.release-all-staging` 已不存在。最终记录提交仅更新开发文档，不改动该 zip 的发布内容。

本地完整证据见 [最终发布链日志](dist/validation-3.1.0/release-all.log)、[首轮 harness](dist/validation-3.1.0/harness-baseline.log)、[独立 release:verify](dist/validation-3.1.0/release-verify.log)、[首次发布失败](dist/validation-3.1.0/release-all-attempt-1.log)、[第二次发布失败](dist/validation-3.1.0/release-all-attempt-2.log)。

首次 `release:all` 在提交 `7105cffd` 上通过 typecheck、unit 4205/4205、fixtures 46/46，随后在打包规则测试失败：`collect: excludeRootDirs:temp count missing`。本轮移动日志后留下的空 `temp/m5/` 触发了错误的“目录存在即至少排除一个文件”断言。已将断言改为实际排除文件数一致性比较，保留 temp 排除规则与 zip 不得含 temp 的断言；新增空目录、非空目录和缺失排除规则回归，先红后绿，发布脚本测试 30/30。失败 staging 已清理，未进入消费者 smoke，也未产出正式 zip。修复后重跑完整发布链，不增加跳过门禁或续跑机制。

第二次 `release:all` 在提交 `37239f3a` 上通过同样的全量回归和 zip 校验，临时消费者安装、提交与 clone 成功，但 UPDATE 的全局 docs phase 失败，后续阶段未执行，staging 已清理。仓内 `npm run check:docs` 复现为 `doc_missing_role`：`docs/DOC_INVENTORY.yaml` 的 component-assets 条目缺必填 `role`。仅补齐该字段后，目标检查 exit 0、零 BLOCKER；未放宽 inventory schema。第三次发布链已验证修复后的完整 zip。

已观测的非阻断项：standalone docs 检查为 13 PASS、1 个 `doc_freshness` MAJOR/FAIL、零 BLOCKER、整体 PASS（exit 0），涉及 12 份文档的提交时间提示，未据此宣称文档语义已逐份核验，详见 [docs 报告](dist/validation-3.1.0/docs-report.json)；Node 输出 DEP0190 弃用告警。临时消费者第一次 npm install 的 audit 请求发生 registry 超时，npm 安装仍 exit 0，详见 [安装日志](dist/validation-3.1.0/npm-install-host.log)；本次不宣称依赖安全审计通过。
