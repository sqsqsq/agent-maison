# AgentMaison 3.1.0 发布说明

**对比版本**　3.0.0

**交接状态**　3.1.0 的 Extension 与 Story 配套重构已形成同号候选，完成本地全量回归、打包校验和同包消费者冒烟。受控入口联验已通过，新增真实独审错图返修场景尚未完成独立复验，本批 `6cbed747` 暂不作最终交接，等待修正后重新构建与验证。尚未正式晋升及对外发布。此前同号构建 `8a754522` 已列入历史收据。

| 当前候选身份 | 实际结果 |
| --- | --- |
| 版本 | `3.1.0` |
| 本批受验文件 | `framework-3.1.0-candidate.zip` 与同批 `framework-3.1.0-candidate.manifest.json` |
| 构建来源 `source_commit` | `6cbed747dbdd529afb7a77b4b301bdae513b962d` |
| 包内清单文件数 | 1,144 |
| ZIP 大小 | 4,022,895 字节 |
| ZIP SHA-256 | `25d50529447129386621413b40bb4893bf9fa418a42bde5187b15836c4a4428b` |
| 包内 `RELEASE-MANIFEST.json` SHA-256 | `f16289a8f541d21adbe9e186b7dbde527ed6875f06d33a99a6c1ccc69e094cf0` |
| 同批外侧清单 SHA-256（构建完成时） | `a638216d6bb963d117bb2a39f66eebd81d5a8697a0461347a2f35b805d07fbde` |
| 包内 `built_at`（UTC） | `2026-12-19T20:17:37.902Z` |
| 外侧 `createdAt`（UTC） | `2026-12-19T20:17:38.991Z` |

**使用方式**　隔离复现该批联验时核对上述同批候选文件、来源提交和实际摘要。ZIP 自带顶层 `framework/`，与宿主集成后按 [安装与升级](#安装与升级) 初始化入口。插件独立分发并配套升级。以本版新建请求联验，最终交接待新候选验证通过后核对相应实物身份。

## 当前候选校验与联验

- 本次候选的仓根正式全量及类型检查通过。预编译 757 个测试与源码模块，318 个套件共 4,212 项登记、实际完成及通过，无失败、漏项、跳过、超时或基础设施失败。测试及构建输入来自同一受验来源。
- 同一 ZIP 的发布件完整性校验通过，包内清单所列 1,144 个文件及包身份、同批外侧清单一致。同源全量的类型检查已在构建链前部完成，后续包校验复用该结果。
- 同一 ZIP 的临时消费者 lifecycle smoke 通过，实际覆盖解包、CRLF 克隆、完整新包覆盖旧包后未提交的 M/D/?? 状态下 framework-init UPDATE 及全局检查，发布件自带的 `npm test` 在克隆副本通过。登记的 9 项中实际覆盖 2 项、已退役 7 项，退役项未计入实测通过。
- 同一候选安装在隔离消费者，使用独立分发的公开 Story 样例 1.2.0，通过真实入口、实际插件脚本和本地模拟平台的受控联验，核实无插件直办、微型本地成文、独审差距及缺证接续、图源修正复验、写后断连恢复、同版复用及正文不变时仅更新应传附件的读回。声明的本地专用图留在宿主。
- 另在同一候选的隔离消费者使用实际 DSH 客户端完成虚构单据 DEMO-43 的微型本地 Story。取材、作者渲染和查看实际图、独立读稿及本地签收均取得本次结果，未进行外部归档。宿主小改由联验环境准备；本次未运行编译、UT 或设备。实际审读遗漏了一处正文在审读完成后已过时的“待独立审读”表述。
- 同一候选搭配公开 Story 样例 1.2.1 的受控入口联验通过。进一步用受控首稿中的错图开展真实独审及返修：独立读者实际指出重复扣款反例，完整意见送达本单返修作者任务，真实作者修正付款图源及正文、重绘并查看新版，未受影响的资源保留。作者交回中带说明文字和有效 JSON 代码块，候选的交回解析未能识别该文本，交付停在等待状态，尚无修正版的独立复验及正式签收。没有发起外写。

本批候选具备同包仓内全量、包校验、临时消费者冒烟及上述已通过隔离场景的实证。真实错图返修仍待修正版独立复验，该场不计为正式交付完成。真实企业 DevOps 配套插件、实际远端联验及独立 consumer golden 仍待完成，正式发布门禁在候选晋升时核对。完整应用交付、四类自然语言请求的真实宿主覆盖及全客户端、多 CU 全面业务验收仍按各自实际结果核实。

## 已实现的入口和交付机制

| 用户要做什么 | 可使用的入口 |
| --- | --- |
| 工程编译 | `coding` 或 `npm run compile` |
| 局部审查 | `code-review`，需要正式报告时使用具名 review request |
| 补写、补跑业务单测 | `business-ut`；具名 UT request 沿本次测试载体及写入授权执行 |
| 实机验证 | `device-testing`，具名 testing request 按本次设备及操作授权执行 |

从 `framework/harness` 使用 [专项执行手册](docs/operations/request-harness.md) 中的明确命令时，可核对返回的目标与原件。以下为已接入的配套执行机制及使用边界。

- **按实际工作选择入口。** 特别简单的修改直接实施并运行适用检查。只做设计使用 `component-design`，`goal-mode` 是完整交付流程入口，当前候选未取得完整应用交付的真实宿主验收。进入设计的需求产出机器蓝图和同版八章人读稿。单结果沿原请求施工，多个独立结果按正式 Change Unit（CU）、依赖及父层组合条件推进。
- **同一负责人持续施工与取证。** 正式施工的专用作者可运用适配器提供的原生编辑、检索及协作能力，自选获准检查、请求整单或局部独立核验，并对已满足项作有据质疑。已有原件可在仍有效时复用。反例、缺失观察与拒收原因随原件定位回到同一负责人。
- **独立结论以用户来源和当前候选为准。** 预期由原始文字、参考图与有效裁决形成。独立方对照同版设计，并在当前候选上区分满足、有可核对的反例和缺必需证据。同一候选的旧源码反例发现误读时，可由独立方引用此前未采用的具体事实纠正。用户要求操作后的可见反馈时，需要对应实际动作与界面观察。
- **设计和人读稿。** 单结果施工中，已交回且可核实的蓝图修订可以同步由原蓝图生成的八章稿；原稿已被人工改写或无法安全同步时保留，并报告未更新。共享契约变更仍归相应设计责任方。
- **只核验与专项执行。** 使用 `--completion-target verification` 可核验源码候选或设备上已装对象，仅交独立判词和原件。已装对象保留原安装。源码候选的构建并覆盖安装须有原用户明确授权及可核实的应用包、设备，并在首次签发选择 `--verify-built-candidate-with-install`。只选检查不授予安装权限。具名局部实现、代码审查、业务 UT 和真机分别走 `coding`、`code-review`、`business-ut`、`device-testing`。精确执行具名 UT 清单使用单阶段的 `--test-target`。
- **DSH 受管执行及图片资源。** 明确选择受管模式的原请求可在 manifest 的 `unattended` 设置 `managed_execution_only: true`。DSH 后台调用仍可编辑获准文件、检索和协作，通过框架选择获准的编译与检查；普通终端及即席命令停用，已识别的私密配置、其它运行的受保护控制资料及未经授权的根外材料不进入原生文件读取范围。具有正式产品写域且签收用户原图的受管施工作者可使用 `crop_image`，按原始像素区域裁切 PNG/JPEG，可选缩放，输出 PNG 到获准产品路径；替换既有 PNG 需匹配当前文件摘要。独立核验保持只读。
- **设备和反馈。** 应用安装、设备 UT 和应用级真机检查各按原授权。授权覆盖安装不授予卸载、清数据等操作，设备就绪与策略内恢复沿现有受管入口。完整请求核对原图和同状态实际原件；具名单跑交原生步骤、断言及可取得的屏幕原件，版式由发起方核实。旧视觉档位、专用视觉认证和视觉 provider 配置退出交付链。
- **原请求及恢复。** 进行中，经核实关联的用户补充或裁决只调整受影响的预期。交付后提出的更正按新请求处理。可用的原生会话准确续接，必要时按有效授权和当前事实重建；恢复不重置用户明示截止；独立调用失败且无法继续时，需求报告保留第一手错误和当前未完成事项。
- **实例扩展及设计接入。** `/extension` 管理以插件为单位的清单 2.0，宿主选择与提供方资料各自保存。蓝图位于 `<features_dir>/<blueprint_id>/blueprint/`，CU 使用本蓝图的稳定引用和真实依赖。外部设计接缝及其准入见 [设计接入契约](docs/operations/component-design-host-adaptation.md)。
- **Story 的同单成文要求。** 用户未提稿件采用 `unspecified`，明确不要稿才采用 `none`；项目可显式启用 `story.publication_requirement@1`，在核实原请求、来源和实际规模后决定是否必须成文及独审。直接与受管流程共用本单决定，微型可凭真实改动事实交稿，无需蓝图或 CU。纯本地文稿亦可成文，取材单与归档授权分别核定。
- **专业成果及独立审读。** 写作知识声明 `document` 和适用 `write_paths`，有编辑源责任的资源声明 `editor_source_required: true`。原任务的受限作者可按需使用已授权的 `story.local_tool@1`，编辑本单正文及必要图源并查看实际输出。适用的独立审读由独立只读角色消费当前稿件、必要资源和业务依据及同包 `story.review@1` 知识。发现的稿件反例先回原业务作者，需工程或正式设计责任方时沿原请求交回；直接请求可提交事实回复续办，已有 Goal 沿原运行复核。
- **归档及恢复。** 只有明确同单授权才发起外写。归档核当前正文、宿主声明的应传附件子集、远端基线和实际读回；仅本地资源不随稿外发。写后断连先查原操作，撤回保留已发生或实际效果待核的旧操作，不授予新写权。配套 Story 插件及其清单和操作载荷采用本次新契约，内测时已接入的 Story 插件须使用提供方的相应新版。[Story 接入与示例](docs/operations/component-design-host-adaptation.md#7-story-类扩展的职责映射) · [Extension 接入协议](docs/evolution/extension-protocol-v1.md)

## 安装与升级

1. 当前联验比对同批候选清单中的 ZIP SHA-256，并核对包内 `RELEASE-MANIFEST.json` 的版本、`source_commit`。后续正式发布以正式晋升的同批文件为准。
2. 工程根已有旧 `framework/` 时先备份并移出。把已核的 ZIP 解压到工程根（压缩包自带顶层 `framework/`），确认 `<工程根>/framework/harness/harness-runner.ts` 存在。保留宿主源码和个人配置。
3. 从当前 adapter 触发 [framework-init](skills/project/framework-init/SKILL.md)。首次创建配置走 CREATE，已有可读取的 `framework.config.json` 时进入 UPDATE。由用户确认必要的工程配置与 adapter，程序物化现行入口，并备份清理可识别的旧 Maison 跳板。旧 `/spec`、`/plan` 和旧功能阶段执行入口已退役。
4. 框架依赖安装在实例的 `framework/harness/`，正常初始化由 Skill 处理。若需手工安装或自查，在实例工程运行以下命令。

```bash
cd framework/harness
npm install
npx ts-node harness-runner.ts --phase catalog
npx ts-node harness-runner.ts --phase glossary
npx ts-node harness-runner.ts --phase docs
```

首次接入或升级也按所选 adapter 检查 init。同为 3.1.0 的历史构建和当前候选须按来源提交、ZIP SHA-256 和包内 manifest SHA-256 区分，并按 UPDATE 刷新所选 adapter 的入口。开发仓全量项目测试由发布方执行，消费者可检查自己的实际工程。[接入说明](README.md) · [同版本更新及身份核对](MIGRATION.md#同版本更新及身份核对)

新版适用于升级后新建的需求。若需继续旧版需求，先由用户保留所需的旧记录、清理对应旧 Feature 目录，再使用原始需求、附件和有效裁决在新版重新发起。旧 run 不执行迁移或续跑。已配置的报告位置按当前配置读取；未显式配置 receipt/reports pattern 且自定义 `features_dir` 时，默认路径随之派生。旧版平铺扩展需要时按正常安装入口手工接入。已接入内测 Story 插件的宿主使用对应的新契约插件版本，通过 `/extension install <本地包目录>` 升级，并按项目需要核对规则、写作知识、工具、独审及归档绑定选择。[升级及扩展迁移](MIGRATION.md)

## 使用后三处快速自查

1. **包与入口。** 核对 ZIP、包内 manifest 的实际摘要以及来源提交。查看 framework-init 的 `framework_identity`、已物化 adapter 和 S4 摘要，确认本次入口已经刷新。版本号相同也做身份核对。
2. **本次请求范围。** 从实际入口核对原始需求、目标及授权。四类自然语言请求若未自动命中，可使用上表对应的 Skill 或具名命令。编译、审查、UT 和真机的准备回执可用于核实实际输入及允许动作；完成所选 adapter 的入口物化后，Goal 可用 `--dry-run` 只读预览。
3. **实际结果。** 具名专项查看该次返回的报告路径，核对实际编译、实际审查、UT 逐例或真机步骤与界面原件。Goal 查看需求首页及对应 run 中的 `goal-report.md`、`goal-report.json`，再核对所引工具原件及独立判词。反例、未测项、缺证及停机原因各按报告处理。

有人在场的 Goal 请求使用 `goal-mode-entry --prepare-run --run-mode attended`，沿返回的 `--next`、`execute_command` 和 `next_command` 接续。已在外部实际执行并取得原结果时才用 `--report-result` 交回。明确无人值守时使用 `goal-runner --detach`。

[统一入口](docs/operations/project-entry.md) · [Goal 手册](docs/operations/goal-mode-runbook.md) · [独立只核验与启动命令](skills/reference/goal-mode-operations.md#只核验的启动命令)

## 使用与验收边界

- 独立方的预期、取证选择及判词仍可能遗漏或误判，原始要求、报告中的未完项及可核实原件是用户判断是否接收交付的依据。
- 现有 profile 为 `hmos-app` 和 `generic`。实际编译、测试、设备及原生会话能力依当前工程、适配器和用户授权而定。受管 DSH 文件守卫限制其原生工具读取和写入，已授权的项目构建及测试仍会执行项目代码。
- 当前候选尚未取得真实企业 DevOps 配套插件、实际远端业务联验及独立 consumer golden 的通过记录。当前候选与下列历史构建各有独立实物身份及验收记录。

## 历史收据：2026-12-17 的同号本地构建

以下保留重构前 `8a754522` 的原收据与当时验证事实。当时的“本次正式包”等字样及校验结果仅指该次本地构建；该构建未正式对外分发，当前候选请核对页首的独立身份。

**发布状态**　3.1.0 正式包已在本地生成并通过 `release:all`。主线产品实现基线为 `1b3522ce`，实际构建来源见下表。源码及产物均未推送远端，发布件尚未对外分发。

| 本次正式包身份 | 实际结果 |
| --- | --- |
| 版本 | `3.1.0` |
| 发布文件 | `framework-3.1.0.zip` 与同批 `framework-3.1.0.manifest.json` |
| 构建来源 `source_commit` | `8a75452264fcd23c571ee73fd42e987d2f1d09b0` |
| 包内清单文件数 | 1,140 |
| ZIP 大小 | 3,951,563 字节 |
| ZIP SHA-256 | `c01c5da2a2e6476408d0d7cc06c1e8ec20c6a26689db683935bacec724fe7f61` |
| 包内 `RELEASE-MANIFEST.json` SHA-256 | `7886641280e9cd7e333c26e9319c8cab065611fd2570abe1948984302fe2fe57` |
| 外侧 `framework-3.1.0.manifest.json` SHA-256 | `62174c2daa102ee3f5430acda77c3cca51d4d077e9d8cdc24e603e6b6a55d5e7` |
| 包内 `built_at`（UTC） | `2026-12-17T04:06:54.100Z` |
| 外侧 `createdAt`（UTC） | `2026-12-17T04:06:54.999Z` |

**使用方式**　取得上述同批文件并核对来源提交及实际摘要。工程根已有 `framework/` 时先备份并移出，将 ZIP 解压到工程根后运行 `/framework-init`。首次创建配置走 CREATE，已有配置的升级走 UPDATE。旧开发包即使也标为 3.1.0，仍按本表的实际身份区分。新版适用于新建请求，旧需求按原始来源重新发起。详见 [安装与升级](#安装与升级)。

### 当时的正式包校验

- 本次 `release:all` 的发布版本门禁、根全量及类型检查通过。预编译 751 个测试与源码模块，315 个套件共 4,145 项全部实际执行并通过，无失败、漏项、跳过、超时或基础设施失败。
- 发布件校验以本次同一 ZIP 为对象，包内清单所列 1,140 个文件的字节摘要、包内清单和外侧清单身份均一致。同源全量的类型检查已在发布链前部完成，包校验复用该结果。
- 同 ZIP 的临时消费者 lifecycle smoke 通过。实际覆盖解包、CRLF 克隆、完整新包覆盖旧包后未提交的 M/D/?? 状态下 framework-init UPDATE 及全局检查，发布件自带的 `npm test` 在克隆副本通过。登记的 9 项中实际覆盖 2 项、退役 7 项、零待实现，退役项未计为实测通过。
- 另在本次同包的 `hmos-app` 临时消费者验证轻量入口。Profile 识别、runner `--list` 和初始化 CREATE 预览均 exit 0，预览列出 28 项任务。空基线上尚无已物化 adapter，Goal `--dry-run` 返回 1，提示先执行 `/framework-init`；该项没有完成预览。该组保持工程字节不变，未创建 Goal run，未启动模型或设备。

以上是本次正式包的仓内回归、包完整性及临时消费者实测记录。本次未执行真实需求、Agent 模型调用或真机操作。

本版已实现工程编译、局部审查、补测和实机验证入口。四类自然语言请求尚未在本次正式包的真实宿主中完整验收，各客户端自动选择正确入口尚无全面实证。本次正式包未实跑完整应用交付，多端和多 CU 的全面验证也未取得本包实证。

## 此前开发候选的证据

此前已校验的开发候选由源码 `0ff1f9bb834605f96d9ee3c454cefd2b7bba8868` 构建，对应 ZIP SHA-256 `71d6bd16dad6c44ac4816d7710381866d107423b19f8d84a1b26f80c72504cb1`，包内 manifest SHA-256 `833f800efd9de5a3da810f2d1b85c259d04cdc5c1502d3b8c36240e2db10669a`。其仓内全量 4,136/4,136、包内 1,140 个文件校验及同包消费者安装升级冒烟通过。这些数据仅对应该开发候选，不能登记为本次正式包的全量、业务回归或 consumer golden 结论。

## 历史记录：2026-09-04 的早期候选

下列记录仅对应当时未对外发布的早期候选及其本地临时消费者。文件名与本次本地正式包相同，包身份和验收结果属于早期候选。

首轮已执行 `cd harness && npm test`：typecheck 通过、unit 4205/4205、fixtures 46/46；发布脚本测试当时为 29/29，计数修复后的最终结果为 30/30；default/release plan 门与独立 `npm run release:verify` 通过。

P1/P2/P3 已于 2026-09-04 同步规格并归档，各自的 release task 按上述结果勾选。归档后 OpenSpec strict validation 为 37/37，Enforcement 路径校验通过；已有 e4/b9 蓝图 requirement 5/5 原样保留。P1 测试的 active-change 路径在归档后实测 95/96，改为确定的归档路径并核对终态后 96/96。

第三次 `npm run release:all` 在干净提交 `a7a6054bfdab30ad125bfb34a011164c531e38d2` 上完整通过：发布 plan 门 → typecheck → unit 4205/4205 → fixtures 46/46 → pack → 同 zip verify → 同 zip 临时消费者 smoke → 提升到本地 dist。未跳过发布 plan 门，verify 内部仅复用该链前置已通过的 typecheck。

消费者 smoke 完整执行安装、harness 依赖安装、提交、CRLF clone、克隆副本依赖安装、UPDATE 覆盖、发布件自带的全局检查与 Goal 场景；9 条登记用例中 8 条实测覆盖、1 条已登记退役、零待实现。UPDATE 的 M/D/?? 状态及五种 Git 状态下的 catalog 一致性、停放/恢复、supervisor 唤醒、截断链后继、源码漂移回 coding、崩溃恢复、build 失败有限重试和 head 失配恢复均通过。退役项是宿主 SCM 忽略配置，不计作实测通过；所有宿主均为临时 fixture。

| 产物字段 | 实际结果 |
|---|---|
| zip | `dist/framework-3.1.0.zip`（历史文件名） |
| sidecar | `dist/framework-3.1.0.manifest.json`（历史文件名） |
| 大小 | 5,768,094 bytes |
| zip SHA-256 | `26b037bedc87ecc2b82b89461970bbbed487dbb0ea739cae5d8d7a98a866295e` |
| 包内 manifest SHA-256 | `6fa658810b8b087d177d4aa7343a7f9dd0cfef2667333ffe19269cd82660d494` |
| source_commit | `a7a6054bfdab30ad125bfb34a011164c531e38d2` |
| built_at | `2026-09-04T12:13:42.368Z` |
| manifest 文件数 | 1210 |

当时已重新计算该 zip SHA-256 并与其 sidecar 比对，读取包内 manifest 确认 source_commit 与构建时 HEAD 一致；`.release-all-staging` 已不存在。最终记录提交仅更新开发文档，不改动该 zip 的发布内容。

当时的本地证据路径为 最终发布链日志（dist/validation-3.1.0/release-all.log）、首轮 harness（dist/validation-3.1.0/harness-baseline.log）、独立 release:verify（dist/validation-3.1.0/release-verify.log）、首次发布失败（dist/validation-3.1.0/release-all-attempt-1.log）、第二次发布失败（dist/validation-3.1.0/release-all-attempt-2.log）。

首次 `release:all` 在提交 `7105cffd` 上通过 typecheck、unit 4205/4205、fixtures 46/46，随后在打包规则测试失败：`collect: excludeRootDirs:temp count missing`。本轮移动日志后留下的空 `temp/m5/` 触发了错误的“目录存在即至少排除一个文件”断言。已将断言改为实际排除文件数一致性比较，保留 temp 排除规则与 zip 不得含 temp 的断言；新增空目录、非空目录和缺失排除规则回归，先红后绿，发布脚本测试 30/30。失败 staging 已清理，未进入消费者 smoke，也未产出正式 zip。修复后重跑完整发布链，不增加跳过门禁或续跑机制。

第二次 `release:all` 在提交 `37239f3a` 上通过同样的全量回归和 zip 校验，临时消费者安装、提交与 clone 成功，但 UPDATE 的全局 docs phase 失败，后续阶段未执行，staging 已清理。仓内 `npm run check:docs` 复现为 `doc_missing_role`：`docs/DOC_INVENTORY.yaml` 的 component-assets 条目缺必填 `role`。仅补齐该字段后，目标检查 exit 0、零 BLOCKER；未放宽 inventory schema。第三次发布链已验证修复后的完整 zip。

已观测的非阻断项：standalone docs 检查为 13 PASS、1 个 `doc_freshness` MAJOR/FAIL、零 BLOCKER、整体 PASS（exit 0），涉及 12 份文档的提交时间提示，未据此宣称文档语义已逐份核验，详见 docs 报告（dist/validation-3.1.0/docs-report.json）；Node 输出 DEP0190 弃用告警。临时消费者第一次 npm install 的 audit 请求发生 registry 超时，npm 安装仍 exit 0，详见 安装日志（dist/validation-3.1.0/npm-install-host.log）；本次不宣称依赖安全审计通过。
