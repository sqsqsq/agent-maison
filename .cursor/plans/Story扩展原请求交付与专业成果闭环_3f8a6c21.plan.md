---
name: Story 扩展原请求交付与专业成果闭环
version: 3.1.0
overview: >-
  在同一个原始开发请求内按宿主已采用的企业规则确定业务稿义务，支持微型直接办理和受管办理，
  由专用作者在本单授权内制作实际正文与资源，按要求独立审读同版成果并把需要修正的问题交回原责任方，
  仅按用户明确的同单归档授权执行并逐项读回。直接重构未对外分发的 3.1.0 Story 接入约定，
  与 DevOps 配套验证，保留原工程交付、权限与恢复口径。
todos:
  - id: b1-intent-and-policy
    content: 第一批（反馈1）分清用户文稿原意、宿主规则以及原单有效出版决定，打通直接与 Goal 前门并提供规则输入输出及复用反例。
    status: completed
  - id: b1-publication-basis
    content: 第一批（反馈2）让纯本地绑定独立于归档动作并建立微型原请求、真实依据和交付位置，接通直接与受管的本单交付、顺序和无蓝图归档。
    status: completed
  - id: b1-sample
    content: 第一批同步清单、现行协议和样例，验证联验01–09及原授权与无插件对照。
    status: completed
  - id: b2-write-and-tool
    content: 第二批（反馈4）核准正文与资源的实际写域，接通同次专业作者按需调用、观察与修正，核两条运输、子进程权界和截止。
    status: completed
  - id: b2-artifacts-and-archive
    content: 第二批用实际引用关系定义整稿及应传子集，更新归档身份、回执、附件读回和中断恢复，验证10–12、14a/b生产与查看、19–20。
    status: completed
  - id: b3-review-and-handback
    content: 第三批（反馈3）接通整稿独立审读、原作者复验及 N1 依据问题交回，直接和 Goal 入口恢复原任务与有效授权，验证13–18和首次外写顺序。
    status: completed
  - id: public-contract
    content: 按实际接线更新公开接入文档、OpenSpec现行规格、官方样例与相关测试，保留既有插件管理及原生工程结果消费。
    status: completed
  - id: maison-candidate
    content: 完成Maison正式全量、同ZIP校验和consumer lifecycle smoke，提供可安装候选、样例及模拟联验依据。
    status: in_progress
  - id: paired-validation
    content: 配套DevOps使用同一受验ZIP在隔离宿主联验，记录实际模型、真实平台及独立golden结论、缺口，并在正式晋升前核实发布说明和计划完成条件。
    status: pending
---

# Story 扩展原请求交付与专业成果闭环

## 1. 目标、版本与责任

项目正式采用企业单据成文要求时，用户只需要沿正常入口说一次“开发 AR-123”，按实际规模完成工程工作并取得本单正确的本地业务结果。只有明确授权本单归档时才允许写入平台。采用独审的项目在正式签收与首次外写前须取得当前整稿的适用独立结果。专业作者要能自己查看和修正实际产物，包括发现依据冲突时从原任务得到事实后继续。

范围与验收来源为[3.1.0 分支目标](../goals/Extension_3.1.0_交付范围与演进边界.md)、[现状与联验依据](../verification/Extension_3.1.0_现状与联验依据.md)及[检视意见处理](../reviews/Extension_Claude检视回复_20261219.md)。联验依据 §2 表的 01–20 为场景编号真源，外部协作回复为该表当时的快照。四项 DevOps 反馈的业务口径以这些已确认材料为准。本计划细化 M1、M2、P1、N1 及 N2–N8。N9 关于主干现行阻断和证据机制的核对由主干承接，本分支仅使用已有核验能力。

在 `Br_release_3.1.0` 内保留 `3.1.0` 版本号。`8a754522` 对应的旧本地构建尚未对外分发，作为历史基线保留。配套插件、清单、脚本载荷、回执和新版新请求直接使用一套新契约。无需旧插件、旧 Feature 或旧 run 迁移与续跑。`component-blueprint.review.md`、工程检查、CU 接收与组合作业、源材料权威、原始授权、外部写入与恢复仍沿 Maison 现行链路。既有插件安装、启停、在途保护、客户端桥、独立 `/story` 入口继续使用，`/story init` 只取材。

| 责任 | 本轮产出 |
|---|---|
| Maison 原请求负责人及协调器 | 确定原始请求、实际规模、宿主选择、交付终点与用户授权。以同一 `publication.json` 接进既有工作循环，确定当前成果与独立结果适用性，把问题直接交给有权方，核实实际写域和外写读回。 |
| DevOps | 提供企业规则及出处、稿件声明与专业知识、需要的本地生产和查看方法、获准平台侧适配。编号含义、模板、图义、审稿方法、平台凭据、备份、条件写、逐项读回由插件/宿主管理。 |
| Story 专用作者 | 负责整单稿件，在委派范围内改正文、图源、调用及复看专业工具，自主决定方法。事实不足或依据冲突需要原责任方时交回具体问题，可留半稿。 |
| 独立方 | 根据原始来源、有效裁决与最终实物给出能够复验的整稿判断。需要纠正时提供一次完整意见和关闭条件。写作者与其自行委派的子代理属于作者侧。 |

一个原请求对应一次有效规则决定和一份整单 Story。多 CU 提供各自工程事实，父层组合实际成果。框架本轮无需通用工具平台、任意跨角色委派、逐章门禁、插件流程编排或统一工程候选的新机制。可编辑业务稿不产生新工程要求。前向承接通用实现及公开契约由 3.2.0 主干另按分支规则核对，3.1.0 不等长期演进或 RSI 实证。

## 2. 第一批：本单规则、真实依据及出版入口（01–09）

### 2.1 分开用户原意、规则和执行决定

**问题。** [request-intake.ts](../../harness/scripts/utils/request-intake.ts) 已接受原生消息后拒绝重新解释。现行 `publication=none` 混合了没提及、不要稿和不归档三种含义。[design-publication.ts](../../harness/scripts/utils/design-publication.ts) 在选绑定前直接跳过；[goal-phase-runtime.ts](../../harness/scripts/goal-phase-runtime.ts) 的 `closeoutPublication` 也提前按此跳过。因此不能只给作者注入企业知识。

重构 `DesignIntentProposal` / `AcceptedDesignIntent` 的 `publication` 枚举为 `unspecified | none | local | archive`。`none` 专指明确不要稿，`local` 指明确要稿或只要本地稿，`archive` 沿用同单 `archive_locator` 和覆盖确认的原话核权。对新请求“开发 AR-123，不上传”，未明确要稿时用 `unspecified`，原文中的不上传仍保留在真实 `evidence`。已有 `archive` 的请求若后来真实撤回上传，须沿较新同单原话改为适用的 `local`（仍明确要稿）、`none`（明确不要稿）或 `unspecified`（由规则决定），同时清除先前生效的 `archive_locator`/`archive_override` 等外写授权。已记录的旧 `pending` 操作仍保留恢复所需身份。仅与归档无关的补充消息保留原有真实授权；同一消息不能重新解释，插件不能产生外写授权。`source_only: true` 配 `publication: unspecified`，在取得材料后先于规则和派写退出（同步修改 `parseDesignIntent` 的组合检查）。`design_only`、施工批准、用户豁免及显式档位沿现有逻辑。明确要求独审由原入口沿已核用户原话接收可选 `review_required: true`，其效力仅限本次业务稿。

**新增规则能力。** 在既有插件 bindings 中增 `story.publication_requirement@1`，project scope，`kind: action`，包内普通 `.mjs`，首装默认关闭。实际消费者是原请求出版决定，使用现有 `resolveDesignExtensionBindings` 及 `runDesignExtensionAction` 的绑定选择、启用、执行超时、结果限制、待升级和在途管理。宿主通过现有选择显式启用此规则绑定并采用有出处的规则，安装插件或默认启用知识/取材等绑定不能产生本地成文或独审义务。无需另建规则注册表。加载器把专用时点禁止覆盖到其它时点，[时点表](../../specs/lifecycle-hooks-schema.yaml)、[清单 schema](../../specs/instance-extension-manifest.schema.yaml)、`ExtensionBinding`、绑定检查器与 [公开协议](../../docs/evolution/extension-protocol-v1.md) 同时更新。规则是本地只读判断，不能派工、写业务稿、访问平台或改变分档。规则调用在已核来源与分档、最终跳过/派写以前，限原需求一次有效输入，CU 不各自判断。

- 外部请求固定已验证的 `external_source.plugin_id` 与 locator，源插件没有采用该规则时沿旧默认，明确需要稿但源包没有成文能力时说明缺口。本地请求按同一宿主已启用选择确定规则提供方，用户确有点名时据原话，唯一候选可自动选。多个已选候选无法唯一确定时直接沿原请求澄清，避免逐包试跑。区分未配置、未启用与宿主已经选中但资源不可用。已选中的必需规则暂不可用时保留恢复条件。规则无需外部写权限。
- **异步前门必须覆盖没有 `design_intent` 的本地请求。** `design-delivery-entry.ts` 的 `prepareDesignDeliverySource` 目前在 `!supplied && !known.intake?.design_intent` 时返回，遗漏宿主已采纳规则的普通直改或受管本地请求。读取真实 intake 和宿主实际绑定选择后，若无意图但已启用并选中本单规则，且请求不属只取材、原豁免或只核验，仍用 `prepareDesignRequestWithSource` 准备原 `request.json`，以 `unspecified` 为默认用户原意，取得本次实际规模后运行所选规则并将结果保存到同目录的 `publication.json`。即使结果免交也沿原 request 复用。 `goal-mode-entry.ts` 新开前门、`goal-phase-runtime.ts` 的两个公共准备调用点都将该准备结果传给选路和原 Goal，即使 `prepared.intake.design_intent` 不存在。`designDeliveryNextStep` 保持同步只读，只消费准备好的决定，无须在投影内执行异步脚本。无插件或规则未启用、无明确成文意图时保持旧早退，不建额外记录。
- 规则输入使用既有受理原件和 `DeliveryPolicy.selected`，档位保持 `trivial | small | medium | complex | unknown`（unknown 按既有实际选路及真实用户控制处理）。来源未核或取材后事实尚未核实先沿原入口补事实，规则不能将 unknown 任意定成另一档。将已生效的稿件意图、范围、令牌之外的单号/来源身份、规则实际需要的本地原件和固定用户控制传递。提供方编号、适用情况及尺度对照无须进框架。
- 示例输入中的原话引用、来源引用皆由框架核定。真实项目允许规则返回本单不适用，此时明确要稿仍按实际选择找写作提供方。不能把规则执行错误表示成不适用。

```json
{
  "project_root": "D:/host", "request_file": "doc/reports/request/r1/component-design/request.json",
  "subject_id": "ar-123", "source": {"plugin_id":"devops","locator":"AR-123"},
  "scale": "trivial", "intent": {"publication":"unspecified"},
  "user_messages": [{"id":"u1","text":"开发 AR-123，不上传"}],
  "source_refs": ["doc/reports/request/r1/component-design/external-source/.../description.txt"],
  "material_sources": []
}
```

```json
{"status":"success","required":true,"review_required":true,
 "reason":"项目采用的 AR 单均需业务稿及独审", "rule_refs":["rules/story-policy.md#ar"]}
```

`required: false` 表示适用本单但免交。`rule_refs` 指所选提供方包内或宿主实际采纳的项目规则原件，按现有项目路径和资源解析访问，说明规则版本/出处，未取得必须的规则或其出处时返回现有 `waiting/failed + reason + unlock_condition`。独审由明确企业规则或真实用户要求生效，可对明确要稿而按规则免交的请求生效。仅配置审稿知识不会强制独审。

协调器依据下表组合 `mode`（仍为原消费端的 `none | local | archive`）与 `review_required`，其中实际审稿只针对成文的本单。只有当前真实、明确的同单 `archive` 授权允许新外写。

| 用户原意 | 适用规则 | 有效决定 |
|---|---|---|
| unspecified | 必交 | local |
| unspecified | 免交 / 无已采纳规则 | none |
| none | 必交 | 出示依据并沿原请求取得有权豁免或澄清，未裁决保留该交付缺口 |
| none | 免交 / 无已采纳规则 | none |
| local | 适用已核规则或无已采纳规则 | local |
| archive | 适用已核规则或无已采纳规则，且同单归档获准 | archive |
| source_only / 明确豁免 Maison 原请求 | 沿现有真实豁免范围 | 原终点；只取材不调用规则、派写或外写 |

**保存与消费。** 原 request writer 继续拥有用户意图。`publication.json` 在原请求文件同目录，由出版协调器/同一前门在既有 publication 锁下原子更新一个 `decision`，至少含 `input_sha256`、`rule`（plugin/binding 及实际规则版本与 `rule_refs`、要求、理由，或明示无规则）、`mode`、`review_required`，必要时保存尚未解决的 `reason/unlock_condition`。`input_sha256` 基于当前已核原话、相关有效补充、来源/规则所读事实、当前规模、实际选择和相关包/规则内容，过滤与规则实际判断无关的日志或控制内容。规则返回其实际读取的项目规则原件，存实际摘要用于复用。输入没有改变时，前门、Goal、直接交付命令、父层和恢复共同使用同一决定。仍在履约时，来源、规模、有效用户更正或已采纳规则确实改变则重算，保留已有成果和远端操作。原已知必交规则暂不可用时，不能自动免交。原决定由 `describeDesignPublication` 只读投影，签收后纯查询或 inspect 不调用本地规则脚本、不写记录。正常执行入口需要当前决定才按需准备，受管启动与 runtime 重入、直接 `--prepare-source` 的调用者共同消费。首次普通无规则、无成文意图请求无须创造出版记录或调用插件。

### 2.2 正文声明、真实规模和依据

**解耦。** 复用 `component-design.after_design_completion@1` 作为本单业务稿知识与归档的公开绑定（描述改为本单出版，不再局限设计完成）。将 `document` 从归档 action 移到同包 Story knowledge，选择知识无需 archive action。绑定中增加可选 `write_paths`（第二批使用），默认仅正文。归档 action 在本单归档实际需要时才解析有效资源、检查凭据和执行。即使归档 action 未安装、停用或运行资源缺失，纯本地稿仍能写、独审和签收。外部请求由原供应包提供正文/所需能力，本地稿由可用确定的同包提供方负责。规则与稿件选择保持同一原单，不跨包拼装身份。知识缺失且明确需要稿时报告实际待续条件。用真实规则启用所需独审，而非要求所有装了插件的项目审读。

**共用真实依据。** 拆开现有 `designBasis` 的验证与 `publicationBasis` 的形状。原请求在选择 Story 前仍由 `prepareDesignRequestWithSource` / `prepareDesignRequest` 建立。`publicationBasis` 用 `kind` 表示真实依据：

| kind | 校验与输入 |
|---|---|
| `trivial` | 已核业务原消息及有效补充、实际取材原件（如有）、原请求已核 targets 路径、可观察预期及必要的当前事实（包括与成文有关的目标内容字节）。沿现有直接前门和受管 `InitialDesignObservation.request`/`initialRequestWriteTargets` 核维持微型。收尾可读实际改动与适用检查结果，前置归档时明确标为预期。日志和单纯检查执行时间不计入成文依据。正文已准确描述获准并实现的结果且后续事实未推翻或增加其中承诺时，不因施工完成或日志增加自动重写、独审、上传；发现实际矛盾或明确应交新增事实时才核相应差异。无需蓝图、虚假 acceptance ID 或 CU。 |
| `compact` | 复用正式短蓝图 ref、当前 revision、摘要及适用 acceptance ids 校验；同版业务依据按既有 reviewer 文档/投影。 |
| `full` | 复用完整设计准入、当前本单来源与正式 blueprints 校验以及同版人读稿。多 CU 使用父层实际来源和正式依据，不按子单生产 Story。 |

共用字段传 `request_file`、稳定本单 subject ID（沿既有 `blueprintId` 参数定位原请求，微型不声称该文件/蓝图存在）、当前 `basis.kind`、`basis.sha256`；`compact/full` 额外含 `design: {revision, sha256, review_sha256}`，`compact` 含现有 `acceptance_ids`。微型无 `design`。`basis.sha256` 由协调器对批准的业务来源条目、用户有效更正和能够影响稿件的设计或微型事实计算。直接读来源和结构化事实，提供原件路径和明确预期/实测区分。作者或 reviewer 不得自行选择旧依据。作者工作前后重读有效依据、路径身份和字节，真实变化后保留稿件但复核适用性。

**N2 补充决定。** [automatic-request.ts](../../harness/scripts/utils/automatic-request.ts) 已物化部分原生消息，但有 `correctedId` 排除、Goal 控制来源差异及不含 request JSON 的旧 `currentBasis`。对当前有效业务依据使用 `PreparedDesignRequest` 的已核来源、`RequestIntake.user_messages`（含 `design_intent.evidence`）和相关有效 Goal 用户裁决。将其中需要作者或独立方知道的业务原话按原 `user-<hash>.txt` 稳定路径物化或利用已有同一原件，不把控制性修改伪装为新的正式产品需求。业务补充即使未改变来源文件/蓝图也须体现在稿件依据。单纯归档/暂停、续办、覆盖目标版本等与稿件语义无关的有效控制只进意图、规则相关输入及执行权限；不使旧正确稿无端重写。原请求文件仍作为只读保护对象，避免对整份可变 JSON 哈希。原始来源由独立角色直接读，不以作者摘要为真源。

### 2.3 入口与真实施工顺序（N4）

沿用原 `[component-design]` request 路径作为出版记录键。直接路径有适用义务时，用现有 `--prepare-source` 和 `prepareDesignRequest` 创建同一来源报告，当前 subject 与源/请求身份经既有校验。`publication.json` 记选定的 `output_root`，已存在由正式依据绑定的本单 Feature 目录时用该目录；无 Feature 身份的直接微型用该原请求报告目录（仅在实际需要 Story 时）作为本单资源根。该位置只属于本请求，无需创建形式上的蓝图、CU 或 Feature；远端单号仍取自原 `external_source`。例 `doc/reports/request/<intake-identity>/component-design/AR/story.md`。受管微型沿原 Goal 的实际本单目录；同一直接请求后来由 Goal 接续时沿原 `request_file`、`output_root` 和记录，禁止复制一个新 Story 任务。输出根由协调器根据已核当前原请求推导，不能由插件或随意 CLI 参数指定已有他单目录。

| 路径 | 实际接线与终点 |
|---|---|
| 直接微型 | §2.1 的异步 `prepareDesignDeliverySource` 支持外部来源和本地无 `design_intent`，有规则时准备原单并形成实际决定；`designDeliveryNextStep` 的 `direct_change` 同步投影须在这两种准备完成后仍能返回，当前 `!input.externalRequest` 限制需改。保留直接的 compile、适用 review/UT/testing，不因 Story 建 Goal。原主 Agent 获得同份决定、真实输出位置和 `--deliver-publication` 续办命令。若无实际前置依赖，工程动作之后、原请求最终答复前完成出版。明确归档读回前置时也提供施工前路径，归档内容注明预期。 |
| 直接正式设计 | `check-component-blueprint.ts` 在 `--prepare-source` 受理、短设计绑定或完整设计准入之后把适用的业务交付依赖交给原请求。普通只读检查保持只读；`--deliver-publication --request-file ... --blueprint <subject> --json` 在同一直接请求收尾或明确前置时执行，读取真实 `publicationBasis`。只设计按原终点。 |
| 受管 | `goal-mode-entry.ts` / `goal-runner` 共用准备结果，`readInitialDesignRequest` 读取已核微型/小型尺度，`goal-phase-runtime.ts` 的 `describeDesignPublication` 与 `closeoutPublication` 使用同一有效决定；去掉 `observed.request.frame==='trivial' && publishes` 的升档等待，仅保留真实“固定微型又明确要求正式设计”的冲突。写作/独审收尾接入 `continueRequestConstruction` 与 `continueInitialDesignConstruction` 的父层组合收口。只设计仍通过原请求出版收尾，无施工。 |
| 直接续办已有 Goal | `direct-design-publication.ts` 先核 `origin_request`，已有 Goal 返回/调用它的准确 `--next` 或原恢复入口，由既有所有权处理在途请求。不能在持有或抢得外层锁后作为独立直交付另派作者、归档或接收问题。已有 Goal 需由工作循环消费其未了事项与结果。 |

**施工顺序。** 单有本地要求（含审稿要求）、规则暂不可用、稿件业务文字错误都不是获准工程施工的前置依赖。默认先推进工程，收尾核业务交付。已有用户的先批准后施工、明确的首次归档读回前置、用户明确归档且沿现有前置归档约定办理、用户明确归档与施工独立等顺序继续执行，由真实原消息与现有构建顺序语义确定。只设计没有施工可授予。保留 `construction_released` 作为已核明确的施工先决条件的历史事实，不将其等同于本单最终业务稿签收。受管前置分支仅在有真实依赖时派写/独审/归档；若原话允许并行或施工独立，则不得因本地稿或平台等待卡住已准入施工。有真实前置依赖的未通过须保持原条件，不能降档绕开。原请求用户更正影响依赖时重读，不以旧放行状态扩展新权限。

### 2.4 第一批交付与反例

提供改接后的规则示例、`document` 新归属、只本地的无 archive 绑定例、微型真实依据示例和同单明确归档输入，先让模拟平台使用新版 `basis` 结构，第二批在同一结构内扩展实际资源与回执。新增的唯一专业规则决定解决已启用规则无法生效和多入口分歧，唯一正文声明解决纯本地被归档配置卡住，复用既有 publication 记录避免另造状态。按 §6 完成 01–09，其中 06/07 必须通过公共前门与收尾，不能用直接调用 coordinator 的单测证明真实入口已接通。旧基线的显式设计矛盾、无插件、先批准/归档和施工独立测试继续通过适用的新语义。

## 3. 第二批：实际成果、专业工具、同版附件（10–12、14a/b 生产、19–20）

### 3.1 同一授权给正文、必要图源和派生资源（M1）

在已选 Story knowledge 声明 `document` 与必要可选 `write_paths`，相对本单 `output_root`。`write_paths` 同时声明实际用途，`purpose` 说明业务用途，`delivery: production | local | archive` 表示生产输入、正式本地成果或正式且应归档的资源，省略时为 `local`。`match: exact | directory` 仅允许普通文件和本单专属子目录。正式成果可选 `required: true`，由实际引用或原请求明确承诺的文件也为必需项。应归档文件及命名由宿主已采用的提供方声明，精确项可指定 `remote_name`，目录项只允许专属正式应传目录，按声明的确定性命名（相对目录路径为名称）选实际文件。目录如需另行命名，应由 DevOps 已采纳规则确定具体文件映射并经同一协调器核对，不能让 Story 作者指定上传成员或远端文件名。不同用途的声明不得含混重叠。纯正文只需 `document`。每次委派基于该声明、原请求实际需要及用户限制形成既有 `domains`，具有正式归档用途的资源也只在本地获得写域，外写仍需原同单明确授权。

明确本单允许编辑哪处图义源并遵守一图一编辑源，独立图源或内嵌 Mermaid 任选 DevOps 的真实方式。其它派生图源不得反向覆盖唯一编辑源。生产临时文件、工具日志在本调用获准的临时位置（复用执行目录内专属 scratch），与正式成果目录、来源、审稿报告及回执分开，不进入交付身份。下面是已采用三张图的含图样例，精确声明两张应传图和一张仅本地图。纯正文样例无需这些声明。如果同一提供方同时支持纯正文与含图请求，宿主采用的规则与原请求实际需要决定本次适用的声明和必需项，框架在签发前据此核域，不能由作者在 ready 时免除规则已确定的义务。

```yaml
bindings:
  story-policy:
    at: story.publication_requirement@1
    kind: action
    ref: scripts/story-policy.mjs
    enabled_by_default: false
  story-writing:
    at: component-design.after_design_completion@1
    kind: knowledge
    ref: story-writing.md
    document: AR/story.md
    write_paths:
      - {path: AR/story-src/figures, match: directory, purpose: 独立图源, delivery: production}
      - {path: AR/figures/payment.svg, match: exact, purpose: 实际引用图, delivery: archive, remote_name: payment.svg, required: true}
      - {path: AR/figures/exception.svg, match: exact, purpose: 实际引用图, delivery: archive, remote_name: exception.svg, required: true}
      - {path: AR/figures/state.svg, match: exact, purpose: 实际引用图, delivery: local, required: true}
      - {path: AR/story-view.html, match: exact, purpose: 本地查看, delivery: local}
    enabled_by_default: true
  archive-story:
    at: component-design.after_design_completion@1
    kind: action
    ref: scripts/archive-story.mjs
    enabled_by_default: true
  story-render:
    at: story.local_tool@1
    kind: action
    ref: scripts/render-story.mjs
    enabled_by_default: true
  story-review:
    at: story.review@1
    kind: knowledge
    ref: story-review.md
    enabled_by_default: true
```

新增规则、受管工具和审稿知识的时点只服务实际原请求消费者（§2.1、§3.2、§4.1），不能覆盖为一般 phase hook。专业工具是所选包知识明确指向、作者按需使用的具体离线工具。已有原生调用能力的客户端直接使用获准工具，已证实的受管 DSH 缝通过 §3.2 接通。审稿知识需要规则或用户实际启用独审才触发消费。只 Markdown 时无需资源与工具声明或归档 action。`ref`、绑定选择、在途升级及启停沿既有插件管理。按受影响契约同步 `extension-loader.ts`、清单 schema、时点表和现行扩展协议，并逐一核实际消费者。

**同域签发与交回。** 以 `protectedDocument`/`realProjectPath`/`workUnitMayWritePath` 收编路径解析与权限判定。路径必须是本单根下普通文件或专属目录，物理解析后仍在该本单目录。拒绝绝对路径、穿越、混用他单、重解析目录/链接越界、与受保护输入及控制目录重叠。保留单链接文件要求以免改到其他输入。原 request、物化来源、蓝图、插件控制、独审意见、publication 状态/回执、其他需求和框架都不可写。不得给整棵 `AR/` 或项目写权。跨域重叠按现有禁止规则优先。精确文件与 `prefix`/目录 match 用现有 `WriteDomain` 语义映射。`publicationWriteGuard` 的 `domains`、`ownedPrefixes`、`includeFiles`、`immutableInputPaths` 与快照按全部授权位置生成，目录中新增/删除资源也可观察。`checkHandback` 改用同一 `workUnitWriteDisposition` + 既有 `phaseWriteWindows`/`invocationWriteConflicts`，不再仅比较一个正文路径。读已有来源不产生越界。受管恢复比较所有签发写域、当前真实变更和本次交回，不再只比第一个 `ownedPrefixes`。只比较当前实际产物所需输入和写窗口，既有恢复机制保留现场和处理越界。

### 3.2 作者真实可用的专业工具（N5）

**实际阻点与技术选择。** 已核受管 DSH 实际探针，Shell 和未登记工具不可调用，`read_image` 可取得图像，受管编辑对 run 外尚未按本单写域限制。与 `agents/deepseek-harness/managed-author-patch.yaml`、`managed-read-scope.cjs` 的 guard 相符。清单声明和提示命令不能补上受管调用。`design-extension-action.ts` 当前仅承载取材和归档，Node env 继承父进程。对本分支的 DSH 作者，直接补一个角色专用 native tool 并修正文件写域，同时复用现有 action 运输；无需等待外部插件来决定这条接线。

- 签发出版作者时把经批准的正文/资源 domains、所选包的工具说明、必要材料、临时位置及原截止放入现有 `writePhaseExecutionRequestMaterial` / `MAISON_MANAGED_WRITE_REQUEST` 所引用的调用上下文。受管原生文件 write/edit/apply_patch 对出版域真正调用现有 `workUnitMayWritePath` 处理物理路径，禁止域外写，包括 run 外的另一单。独立方只读。沿现有受管 guard 的凭据及私密输入屏蔽，普通工程作者保持原权限逻辑。
- 专用作者在同一委派内自行调用工具。已获准使用离线命令的 adapter 可运行所选包的具体工具，如 `node <selected-plugin>/scripts/render-story.mjs --input <获准图源> --output <获准实际引用图>`。包内零外部依赖的官方示例生成可查看 PNG/SVG 对照，便于不依赖内网平台的闭环验证。执行前核实际输入和输出，包目录只读，scratch 在本次批准位置。直接入口与受管入口均验证实际结果可回看。
- DSH 复用 `managed-read-scope.cjs` / `image-resource-tool.cjs` 的 native tool 注册与 guard 方式，只对已签 Story 作者注册 `story_tool(binding_id, input, output)`。`input`、`output` 为本次业务工具输入/输出文件路径（需要多个文件时用路径数组），由 guard 按实际只读范围及 `workUnitMayWritePath` 核物理位置。绑定只能选择原签发、当前仍有效的 `story.local_tool@1`，工具参数不含任意命令、外部地址或授权控制。读者用原生只读路径查看实际图，不注册这个写作工具。
- **从 .cjs 到 Harness 的窄运输。** DSH `.cjs` 用已发布 Harness 的 Node/ts-node 依赖执行一个专用 CLI 分支（复用 `check:component-blueprint --story-tool <binding-id> --tool-input <json>`），在本工具调用内等待输出，不另起作者或独立 Goal。该内部模式在原蓝图参数必填检查前分流，从继承的 `MAISON_MANAGED_WRITE_REQUEST` 引用重新核对当前原执行请求字节、`design-publication-author` 角色、当前本单/owner/invoke、原截止、已签具体工具与域，再解析核 input/output，复用 `runDesignExtensionAction` 以所选脚本运行 JSON 输入。该分支只读原签发材料，不重入正持有出版锁的 `deliverDesignPublication`，不接受另传项目根/任意工具执行参数扩权。传框架核定的 `project_root, request_file, output_root, document, allowed_writes, scratch_dir, deadline` 与具体输入输出路径；工具结果限量，经 CLI 返回 DSH 当前同一 native tool 调用，例如 `{status:'success', outputs:[".../AR/figures/payment.svg"], observations:["已生成"]}` 或既有等待/失败。取消或到期由原 native tool signal 传到桥进程，CLI 接信号取消 action，沿既有进程树终止及在途登记清理，不能留渲染子进程继续写。优先在调用内返回实际文件供 `read_image` 观察及后续编辑，工具若改正文引用须在同次委派中完成。其它 adapter 确有可复现调用缺口才考虑最窄接线，不预建代跑。
- 子进程权限按实际执行能力核定。安装启用的插件脚本是宿主信任的代码，现有 Node 或允许的离线命令运行在宿主账号。规则及本地工具不继承平台凭据或归档授权，凭据由平台脚本在宿主侧单独取得。框架传最小运行环境，调用前核输入/输出路径，应用已有在途登记、进程树取消、原 deadline 和输出界限。渲染进程不得改稿外来源、控制文件、插件包或他单。按现有写窗核对实际产出，说明运行权限及信任假设。文件快照或脚本自律并非 OS 隔离，不声称在执行前强制约束了任意宿主代码。若当前受管权限无法安全进行实际工具调用，按缺必要能力处置，不转入 unrestricted shell 自行补权。
- 查看直接使用实际引用的实物或它的可靠只读查看方式。若客户端只支持 PNG 等格式，作者可以在批准的 scratch 位置生成供查看的图像并读回，记录其实际源，不能把 Mermaid 源文本当成实际 SVG 显示。独立方直接对现有实物使用当前已有的只读查看能力，缺所需图像证据时交回具体缺口和恢复条件，不为 verifier 新增任何产品写权或要求反复重写正确稿件。区分工具成功、模型取得实际图像及判断图义三件事。原生 MCP 观察按其真实取得方式核实，不另建通用协议或事后补签证据。

收益对应 10、12、14a/b：作者可以根据自己真正看到的结果纠正，并将同一版成品交读者。无需另派固定后处理脚本或开放通用 Shell，不让纯正文/无插件多调用工具。

### 3.3 一份 Story 的实际对象和复用

专业作者通过既有调用的明确 `ready` 回报确认当前实物并提供定位和查看关系。此声明与 §4 的 handback 使用同一形状，第二批先实现 `ready`。协调器从宿主采用的正式路径声明与实际文件计算正式成果和应传子集，作者回报仅供定位和核对。示例：

```json
{"status":"ready", "document":"doc/features/ar-123/AR/story.md",
 "resources":["doc/features/ar-123/AR/figures/payment.svg",
              "doc/features/ar-123/AR/figures/exception.svg",
              "doc/features/ar-123/AR/figures/state.svg"],
 "editor_sources":[{"resource":"doc/features/ar-123/AR/figures/payment.svg",
                      "source":"doc/features/ar-123/AR/story-src/figures/payment.mmd"}],
 "view_paths":["doc/features/ar-123/AR/figures/payment.svg"]}
```

`document` 必须等于声明正文。协调器枚举宿主声明为正式 `local/archive` 的专属文件或目录中的实际普通文件，兼顾声明的 `required` 项和正文实际引用。作者回报中的 `resources` 仅提供定位，漏列文件不影响框架枚举，虚构/越界文件不得计入成果或应传子集。已适用的应传精确项、声明必需项及真实引用逐项核实际存在性，缺失不能签收。`delivery: archive` 的对应实际文件由宿主采用的声明确定上传资格及名字，默认只有本地交付。目录中只保留本单正式产物，生产中间件和临时文件置于 `production`/scratch，不进入正式身份。`editor_sources` 说明实际编辑源与正式资源的关系，内嵌时指正文本身及图块位置。`view_paths` 只提供已存在可查看结果的入口。作者不能通过单次 ready 更改正式范围、附件成员、远端名或增加权限。检查配套 Story 文法中实际引用的本地文件存在性、相对地址和同单合法范围。纯正文可仅回报 `{"status":"ready"}`，协调器核实际正文，半稿、缺失或未知的回报不作为已就绪。所有必要文件的 path/digest 由框架从当前文件核实，不需要通用 Markdown/HTML 解释器。

`draft` 保存 `{basis, document:{path,sha256}, resources:[{path,sha256,remote_name?}], editor_sources, view_paths, author_invocation}`，其中 `resources` 是由宿主声明及实物确定的正式交付集合，只有应传项含由该声明确定的 `remote_name`。独立编辑源的内容若影响当前稿件是否正确生成，读者输入含此源与对应实际图，源发生实质变化时复核实际图是否仍一致。源/派生关系仅用于该稿件核验，无明确交付要求的生产输入不自动成为正式成果或归档项。核验对象依据当前 `basis` + `document` + 当前必要资源与实际所见，临时缓存、工具/审稿日志以及仅供生产的中间件不进入成果身份。排序、摘要和相等比较统一沿 `stableStringify`。若需要对照正式编辑源，记录其实际摘要及关系供审读适用性核对。只有实物、有效依据及审读范围相符时才能复用本地成果与审读。发现必要文件字节变化时保留可用部分，让作者按实际差异确认。

纯本地/含图都使用同一 `draft` 检查。只有正文时，行为接近原单文件；只换引用图时旧版结论不能继续放行。缓存/日志变化不会触发工程复验或重新写稿。工程核验沿原候选的实际文件/依据范围复用，文稿域不作为工程施工结果。作者未交回 ready、工具越界、必需图缺失或无法查看时不得签收完整稿；先按本单权限恢复/补足。

### 3.4 回传载荷、附件读回与恢复（M2）

`ArchivePayload` 继续由协调器核原同单归档授权、target、基线和当前必要实物后构造。退出旧 `design` 必填方案。`document` 与 `attachments` 表示实际要远端得到的完整集合；`basis` 是调用时真实成文依据，可为微型。统一 `ArchivePayload` 和实际身份计算，不混用旧回执。示例：

```json
{
  "locator":"AR-123", "subject_id":"ar-123", "request_file":"doc/reports/request/r1/component-design/request.json",
  "basis":{"kind":"trivial","sha256":"<64hex>"},
  "document":{"path":"doc/features/ar-123/AR/story.md","sha256":"<64hex>"},
  "attachments":[{"path":"doc/features/ar-123/AR/figures/payment.svg","remote_name":"payment.svg","sha256":"<64hex>"},
                 {"path":"doc/features/ar-123/AR/figures/exception.svg","remote_name":"exception.svg","sha256":"<64hex>"}],
  "baseline":{"revision":"r17","sha256":"<64hex>"}
}
```

`baseline.revision` 为平台版本标识，`sha256` 为目标现有 Story 正文和平台已关联的 Story 附件规范集合摘要，取材时即按这一实际对象核定，无须预知本次将生成哪些附件。以稳定 JSON 排序规范化 `[document.sha256, attachments[{remote_name,sha256}]]` 后取 SHA-256，附件无顺序语义，以 `remote_name` 去重排序。取材、冲突返回、写前检查和实际读回使用同一算法及同一远端范围。读回另存脱敏身份或证据位置。仅本地、生产或查看资源不因此上传，既有不属于本次应传子集的远端附件不得擅自删除或覆盖。备份及条件写核准确远端目标和基线，冲突确认仍绑定实际远端版本和摘要，既有 `revisedBaseline`、`archive_override` 消费和已核同单用户原话继续用新的真实摘要。

`operation_id = SHA256(stableStringify(normalized ArchivePayload))`，双方共用同一规范序列化及字段（样例含顺序不同的对象测试）。发送时在现有额外运输字段中带 `operation_id`, `project_root`, `output_root`, `receipt_path`, `recover_only`；脚本按传入 payload 重算 identity，防止仅靠 stdout 成功。持有本次 `pending` 的状态和回执比较仍复用既有 `publication.json`：

```json
{"operation_id":"<64hex>","payload":{"...":"原完整 ArchivePayload"},
 "expected_document_sha256":"<经平台引用转换后实际应写的正文摘要>",
 "readback":{"revision":"r18","sha256":"<实际集合摘要>",
   "document":{"sha256":"<实际远端正文摘要>"},
   "attachments":[{"remote_name":"payment.svg","sha256":"<实际附件摘要>"},
                  {"remote_name":"exception.svg","sha256":"<实际附件摘要>"}],
   "reference_evidence":"<实际核对远端必要引用可读的脱敏证据引用>"}}
```

若平台需要转换正文内附件引用，由 DevOps 依据该次已核 payload 的原文和已授权名称做确定性转换，保留本次真正应写正文的 `expected_document_sha256`。无需转换时等于 payload 正文摘要。上传和恢复使用同一操作身份与同一预期远端表示，读回实际远端正文和附件，并核转换后的必要引用能在实际远端看到相应附件，返回可核脱敏原件位置。平台适配承担转换正确性和远端可读性的验证，不能用本地文件或原摘要冒充已转换的远端结果。若某本地专用图在远端无获准资源可供读取，按真实远端交付范围处理引用或返回缺口，不能擅自上传这张图。

`readReceipt` 核同一完整 payload/operation id、实际 readback 的集合摘要与版本、`expected_document_sha256` 与实际读回正文一致，以及 payload 的逐项应传附件名/内容摘要是否匹配实际读回。归档稿涉及必要附件引用时须有该次远端可读性证据，无论是否发生引用转换。读回列目标实际管理范围的完整正文与附件，用于核集合摘要和后续基线，本次应传子集须逐项得到实际证明。必要附件缺项或错误、重复标识、预期/实际远端正文摘要不符或必要引用无法核实均不能成功。平台不能提供逐项实际身份时返回缺证。`extensions/design-story-example/scripts/fetch-source.mjs`、`archive-story.mjs`、`simulator.mjs` 与真正 DevOps 适配同步更新，包括平台替身版本、备份、操作次数、必要引用和附件读回。

**恢复顺序覆盖原动作。** 启动新远端副作用前先消费已有 `pending`/实际回执。中断后优先以原 `operation_id` 和原 payload 执行 `recover_only` 查询，查到已写则补完整读回；确证未写且当前授权、目标、需归档内容、基线、独审适用时才能继续原动作或按真实变化构造新动作。结果还不明时等待明确查证条件，不重复上传。旧动作期间稿件或附件变化时仍仅核旧动作的回执，不能用来签收新版。`recover_only` 不得产生平台新写入，撤回后可消费已有本地回执；若需要恢复查询且原只读权限仍有效可只查实际旧动作，任何新写均要求当前明确授权和期限。成功回执丢失按原操作恢复可得到实际证明，不能只因回执文件缺失让可恢复的任务永久停机。

**分清当前本地版本和已写远端子集。** 整稿审读和本地签收针对当前 `draft`。远端成功复用须核同一目标、有效授权及 `document.sha256 + attachments[remote_name,sha256]` 相同、远端引用转换约定仍相符且旧操作已确认，新的本地版本仍需适用的独审。只改本地专用图、稿件依据的解释或缓存而远端应交内容不变，不要求外写。变化的必要上传附件则需对新版一次真实读回。`construction_released` 记录先前已满足的施工条件，不替代当前远端完整性判断。写后断连与用户修改并发时，先完成以上恢复顺序，保留有效本地成果及其它工程结果。

## 4. 第三批：同版独审、原任务交回与自动续接（13–18，含 14a/b 的独立判断）

### 4.1 实际独立身份和读者对象（N7）

仅在规则或用户已确认 `review_required` 且当前 Story 需交付时，成稿 ready、资源实际可核后的适用审读先于正式本地成功和首次外写。复用 `independentVerifierSelection`、`invokeDesignOwner`、`independentNativeFinal`、`acceptedSessionReport`、`verifiedReadonlyReturn` 与既有只读调用/写窗检查，标签用 `design-publication-verifier`，不增加 workflow phase。`goal-phase-runtime.ts` 对 `DESIGN_PUBLICATION_AUTHOR` 的 review/执行交回归属特判（2683、2801、2870、3115–3130，以及 `invokeDesignOwner` 中输出和独立身份选择）须同时核新 label，并继续区分作者与读者。独立方使用真实签发的 `executionRole: verifier` 和当前实物输入，核准确独立 native final/accepted handback 与只读性。

直接入口无 Goal manifest 时，收窄现有 `independentVerifierSelection` 的参数至实际使用的 `{adapter, adapter_model_pin, user_deadline_at}`。用已有直接入口从原生请求核定的 adapter、`launchDesignPublicationModelPin` 的本单冻结身份及原截止作为默认选择输入，继续使用已配置的 `independent_verifier` 和已有同一读者恢复身份。直接读者单独签发 invocation、使用 `readonlyInvocation` 和 verifier 写窗，无作者 native session 或作者侧代理身份。已有独立判词确实覆盖同一实际 Story、来源、审查范围并有同一独立身份依据时可复用。设计准入的独立对照默认未见后来稿件。独立回复从准确当前 invocation 的 final/result 取得。

独立调用直接提供：当前业务原始输入及有效补充、规则要求和出处、适用的正式设计或无蓝图微型事实、实际当前正文和全部必需引用资源、必要编辑源/图义关系、查看入口与当前版本身份、DevOps `story.review@1` 知识及已有可核工程原件。审读一次整份 Story：业务含义、事实与预期区分、必要真实显示。对每个实质差距交回具体反例、原件与关闭条件；如无反例且所需实物实际可见给出通过。业务要求/审读范围由原话和已采纳项目规则界定，插件作者或审稿人不能增加本单硬要求。未提供查看必需实图的实际能力时给出缺口及恢复条件。真实独立读者可质疑语义和实物，无需按章打分、登记解锁或仅做格式检查。

建议沿现有独立结果取得/归档，只新增本单整稿的输出业务形状。例如：

```json
{"status":"needs_owner", "findings":[{
  "kind":"counterexample",
  "problem":"用户禁止重复付款，稿件却要求重新发起下单。",
  "evidence":["<已核用户原件>#第2段","<当前正文>#超时恢复","<实际引用图>"],
  "close_condition":"实际正文及图描述等待补写或使用原交易号查询，且所见与原话一致。"
}]}
```

独立结论区分满足、有可核对反例和缺必需证据。满足时返回 `{"status":"ready","findings":[]}`，存在反例返回 `needs_owner + findings` 交回实际问题。如果只有 `kind: missing_evidence`，如无法取得必需真实图像，返回 `waiting + findings` 并明确缺哪份原件、实际看了什么、通过何种现有能力/条件可继续。纯缺证应由有能力获取事实的角色补证并续独立方，不因现有稿件无已证实错误而强制退回作者改稿。有反例和缺证混合时，一次交齐反例和缺证，修正真实错误后仍须补核缺项。两类各保留实际原件、所见和关闭条件，无需固定三张表或逐章门禁。若读者意见缺少支持可提交有据质疑并按原件继续核实。无有效独立输出或调用失败属于执行故障。

由协调器核验 `draft` 当前整稿对象和 `basis` 等待期间未变，保存 `review` 于现有 publication state（`scope_sha256`，根据当前稿件、实际资源/必要源、业务依据及本次采用审稿范围和知识计算；独立 invocation 和实际报告引用；完整 verdict）。审稿结果、日志或临时资源自身变化不会改变稿件身份。启用时，已有独立结果不能覆盖新的必要图片、补充裁决、审稿范围；同版同范围则复用。已有独立结果需要保留或明确标失效，无需重启无关工程检查。

### 4.2 允许半稿交回和完整运输（N1）

现有 `DesignRepairInvokeOutcome` 已有 output，补两个运输保证使用同一内容。专用作者明确回报 §3.3 的 `ready`（纯正文只需 status，可含实物关系）或 `needs_owner`（问题、证据、关闭条件，可附半稿定位），须先核写窗。调用 `ok`、非空文件、回报缺失或无法解释均不能替代明确 ready，允许按原会话恢复回报或续写，不要求重写有效部分。原负责人能据实际问题推进时不进入人工等待。直接调用保留 `readInvokeFinalText` / 原生 final、调用身份和前后像。Goal `invokeDesignOwner` 的 `questioning || construction` 输出条件扩展到本单两种真实角色。attended `acceptedSessionReport` 也须保留同一完整业务结果及原件，复用 `design-result.json`/已有报告和实际 invoke 绑定。

`deliverDesignPublication` 在同一 publication 锁内核本单写窗、实际稿件资源和业务结果，原 `DesignPublicationResult` 增 `status: needs_owner` 与 `findings`、`next_command`、`request_file`，同一 `publication.json` 内保存当前 `feedback`（来自已交回的作者/独立调用身份、完整意见/引用、受验对象及下一处理需要），`review` 记录已有独立结果。纯缺证沿 `waiting` 携实际 findings、原因及续办条件。还没有 ready 的稿件可继续写作，不能签收，适用 ready + 独审通过后才可正式签收及归档。`needs_owner` 表示须由原请求责任方处理的实际未了问题。直接 CLI `check-component-blueprint --deliver-publication` 对 waiting、needs_owner 返回 1 并输出完整 JSON（供原主 Agent 消费），对 local/archived/skipped/released 等有效完成返回 0，取消仍返回 130，已有 Goal 的交接沿其既有非完成 transport 状态。保存反馈和材料、退出本次真实调用后释放 publication 锁和对应临时占用，外层 Goal 权属及 session handoff 遵循已有机制。

整稿反例默认完整交回同一 Story 作者任务处理、查证或有据质疑。作者若已明确需要原有责任方并回报 `needs_owner`，由原请求主人核当前授权与归属。在真实独立反例已明确指向正式依据/实现原件且从已有责任范围能直接确定接收方时可以直接送原有权方。纯缺证由能取得证据的角色处理。协调器运输实际问题和原件，实际负责人判断修法，无需根据业务关键词设置新路由。交回只有确定性未满足或所需证据缺失保持未完成，其他建议不成为完成门禁。

| 原入口／发现时机 | 消费与接续位置 |
|---|---|
| 无 Goal 的直接微型 | `check-component-blueprint --deliver-publication --json` 完整输出反馈/原 request 路径，`designDeliveryNextStep` / 原前台入口步骤要求原主 Agent 直接消费并按本单已有授权核对目标、实际改动/预期、原话，有事实即可续本命令。若再次查询/续办仍未收到解决事实则明确返回原问题，不能固定输出“交付完成”。 |
| 无 Goal 的直接正式设计 | 同一主 Agent 收件，沿原正规设计修订或真实用户裁决入口解决；无法修改正式依据时给其原权责方。可据原件补解释即可，无需改版。写作重新读已核原件。 |
| 受管微型/普通单结果 | `runPublication` 的 `needs_owner` 交还 `currentDesignWork` 原循环，包括施工前调用及 `continueRequestConstruction.finalizePublication` 的施工后收口。若需在原授权中调查或订正工程，将 `publication.json.feedback` 中尚未消费的具体问题传给原 `constructWorkUnit`（见下段实际载体与完成条件）。正式设计问题沿实际有权设计上下文处理，保留旧有效工程证据。 |
| 受管父层多 CU、只设计划定终点 | `continueInitialDesignConstruction` 的 closure 消费同一个父级 publication 反馈。既有正式契约归属/实际写域确定应由哪一原 CU 或父设计角色处理，沿原子调用和父层恢复（见下段）。原只设计请求无施工权。仍由父层整单结果收口。 |
| 从直接命令续办已有 Goal | 按 §2.3 将问题、实际原件及原 `origin_request` 返回准确原 Goal。已有签发执行先交回，不能建立第二原负责人，不额外派业务作者抢办或释放错误外层权属。 |

**受管工程收口的实际载体。** `continueRequestConstruction` 在 `constructWorkUnit` 返回 complete 后才调用 `finalizePublication`。如果只返回到原循环，旧完成结论会再次短路。解决办法是在上述收口回原任务时，`constructWorkUnit` 从准确 `originalDeliveryForManifest` 的原 request 同目录读取未关闭 `publication.json.feedback` 并核其实际 invocation/依据。原责任方确定需要调查哪一已有工程义务，由现有原请求工作循环将完整反馈与 `designFeedback` 一起置于施工作者指令，同时在 `work-unit-construction.ts` 的 `ConstructionOptions` 与实际签发的 `AuthorInput`/workInput 增窄的 `publication_feedback`（`feedback_invoke_id`、问题、证据及关闭条件）。接受的本次施工作者 handback 据该内容提供实际处理说明和证据；这些身份与事实通过既有签发材料和 `acceptedSessionReport`/进程结果核，不另建派工记录。反馈来源和出版记录仍受保护，`allowAuthor`、`allowRepair`、正式设计归属、`writeTargets`、`authorityBasis` 沿原计算。

`runWorkUnitConstruction` 对尚未收到当前反馈的已完成单元，应在原有授权允许时至少把该内容投递给一次原施工作者，并核它实际收到；处理前跳过旧 `hasCurrentWholeJudgment` / `ownerDelivering` 的完成短路及 direct 分支旧 `completionEligible`/无 toolFeedback 提前出口（现有 945、1105、1124），不能只重新读取旧通过。仍有效的其它核验结果可复用。接回作者实际调查、修正或有据澄清后，按受影响的已有独立预期/适用检查和当前候选重核（旧通过若和现反例冲突，应针对该义务重新实际判断，即使候选字节未变）。微型可使用其真实改动预期和适用直接检查，不虚构 acceptance 编号。有真实源/工程缺陷才修正相应内容，实际核实无缺陷可以交回原件解释，授权不足或只核验则按实际有权方/续办条件处理。重核结果随 §4.2 的处理说明送回同一 Story 作者与适用独立方。尚未解决的反馈在新事实未增加时走现有 no-progress。

**多 CU 收口的同一反馈。** 父层 `continueInitialDesignConstruction` 在 `ready_for_component_closure` 及已有 `combined` 全满足的分支也可能短路。若未了问题根据正式 CU 契约/原写域明确归属于已有单元，父层在现有 `decision.activeRun`/原 delivery runs 中找到准确 CU run，沿既有 releaseOriginal/releaseController、`runCanonicalChild` 和 `run_id` 接续。即使旧 CU 当前 `VALID`，本次已证实的新差距也须在父 closure 前交给此原单元的有权处理，不能因 ready set 认为无活跃单元而跳过。父级 publication feedback 是唯一载体，按 `origin_request` 和正式责任归属把它传入该 `constructWorkUnit` 的同一 `publication_feedback` 字段，不人为改写 CU verdict 或伪造工程失败。按实际改变或矛盾重新验证该单元受影响的预期，父层以新的事实重核相关组合义务及 `writeCanonicalComponentClosure`；相关组合预期旧结果不应再次短路。若涉及父层公共契约、跨单元责任或权限，沿既有父设计修订和实际确认的 CU 归属再派，不能借 Story 扩写域。只设计仍以有权设计处理为终点。父层收到实际处理结果及重核证明后续同一 Story，保留其它 CU 已有效完成事实。

**问题处理结果必须进入下一次写作。** 处理方在原请求的既有结果/原件中记下本次问题的实际说明、所查证的依据或正式修正及其路径。协调器通过现有 `publication.json.feedback` 与下一次写作输入携带对应事实。消费形状为 `{feedback_invoke_id, explanation, evidence_refs:[...]}`，其中 `feedback_invoke_id` 指当前实际交回，`evidence_refs` 指已核原件/当前正式修正或处理方查证原件。直接入口允许在原 `--deliver-publication --request-file ...` 带同一 JSON（`--publication-response`）提交负责方的实际说明和可核依据，由协调器核该原请求与当前反馈，随当前 publication 记录保留并传入下一次调用。Goal 从原责任方的既有工作循环 handback 获取同一形状，不另设人工表单。说明与原件被投递给处理方和作者/适用读者，提交这段结果本身不能证明问题已经关闭。若原依据没变化但得到有效解释（例如证据证明重试仅查询原交易），仍把新事实交给同一写作任务并供读者复核，无须改蓝图版本。涉及要求、权限、正式设计或产品变化时沿原有责任阶段修订/验证。原授权不足的情形继续按已有用户裁决流程。独立判词的误读可经证据质疑后由有权独立方修订结论或要求补查。未通过的 `feedback` 不成为可复用成功，修正/补证后按实际新稿、结论适用性与反馈关闭条件复验。已解决且无实物/依据变化时不重复派发相同工作。

**准确恢复。** 同一任务有可恢复的原 provider 会话时使用准确的 `provider_session_id` / 既有 `supportsProviderSessionResume` 及原 adapter/model binding；不得把作者和独立方会话混用。若原生上下文无法恢复，仍从原请求记录、现有稿件/资源、有效依据与完整意见重建同一业务委派，保留原授权、原截止、取消以及当前 owner 所有权。`design-publication.ts` 原锁、`direct-design-publication.ts` 原入口身份检查、Goal 的 accepted session/原结果消费和现有 no-progress 处置负责保留已有效部分、重试与退出。重入优先核上次实际交回及全部写域，避免旧 invocation 依据过时或旧 feedback 未解决而复用。相同未解决问题且没有新增事实，沿原 no-progress 机制有界停在具体待续条件，避免新增固定返修次数。硬截止到期、用户取消、能力不可用、确需有权裁决则遵循现有真实停止边界。能在当前原请求内查证、修正并继续的情况，自动续写/复验直到原终点。

## 5. 公开契约、已有计划取舍和实施分界

本轮增量核原 [5d8c4b2a](Maison设计入口与内网需求插件职责重划_5d8c4b2a.plan.md) 中三项取舍（N6）。原“未明确要稿就直接跳过”调整为宿主已采纳的规则可补足未提及的本地稿要求。旧 DevOps reader 流程继续退役，启用项目独审时通过 Maison 既有独立体系对当前整稿一次完整判断。继续退出双向视图切换及交回后抢改正文，必要配套由专用作者在同一任务内按需产出。原计划历史状态保留，正式设计准入、先批准/归档的真实要求、原来源以及私有蓝图块和其它旧流程的退出仍按现行职责。新版本使用一套配套约定。

| 改造面 | 必须同步的实际文件/产物 |
|---|---|
| 受理与前门 | `harness/scripts/utils/request-intake.ts`、`automatic-request.ts`、`design-source-acquisition.ts`、`design-delivery-entry.ts`、`initial-design-delivery.ts`、`check-component-blueprint.ts`、`goal-mode-entry.ts`、`goal-phase-runtime.ts` 及原入口相关 `skills/project/*`、`skills/*` 的实际调用指引。 |
| 出版契约、工具与恢复 | `design-publication.ts`、`direct-design-publication.ts`、`design-extension-action.ts`、`harness/extension-loader.ts`、`harness/scripts/utils/types.ts`、`specs/instance-extension-manifest.schema.yaml`、`specs/lifecycle-hooks-schema.yaml`、既有 `extension-lifecycle.ts`/`extension-requests.ts`、`phase-write-boundary.ts`、`session-execution-handoff.ts` 和受管 adapter 实际消费。 |
| 独立执行 | `goal-phase-runtime.ts` 的 `invokeDesignOwner` 与两条 closeout、`direct-design-publication.ts`、现有 `independent-request-observations.ts` / `adapter-model.ts` / `agent-invoke.ts` 相关调用及 `design-repair-unattended.ts` 的结果保存。只读验证和既有完成语义沿实际调用。 |
| 对外配套 | `docs/evolution/extension-protocol-v1.md`、`docs/operations/project-entry.md`、`docs/operations/component-design-host-adaptation.md`、受影响的 `docs/concepts/extensibility.md`、现行 `openspec/specs/instance-extension-management/spec.md` 及实际引用该契约的 Goal 规格，以真实消费为准。更新 `extensions/design-story-example/` 的独立包清单、规则、工具/图文/审读知识、模拟取材/归档与测试，DevOps 仓配套承担真实平台适配。 |

清单格式可直接修订受影响 binding 字段及公开 schema；版本仍为 Maison 3.1.0。现有 manifest 2.0 的未受影响插件形状及宿主注册/选择结构不引入双读或额外版本分发。Story/DevOps 包自身更新版本，示例通过 `/extension install` 按实际配套声明验证。没有真实接通的功能不写入发布能力。所有新停机/判断复用既有实际等待、缺口和无进展设施；只为新业务结果增加必要的本单决定、实物摘要与回报，不新增全局状态、协议注册表或场外状态。若实现新增了字面 BLOCKER 或停机原因，按 AGENTS 现有静态守卫责任同步处理。

## 6. 验收与发布

以[本轮联验表及详细反例](../verification/Extension_3.1.0_现状与联验依据.md#cases)为维护真源。依赖关系为第一批（反馈 1、2）→ 第二批（反馈 4）→ 第三批（反馈 3）。批次只规定开发先后，产品运行时按实际依赖进行。下面为将 01–20 落到真实调用和测试的最小覆盖表，单元测试负责角色/权限/读回反例，集成测试必须证明实际消费者接通。

| 编号 | 测试位置（扩充现有测试，接真实入口）及观察 |
|---|---|
| 01–05 | `request-intake.unit.test.ts`、`design-extension-action.unit.test.ts`、`design-publication.unit.test.ts`。无插件/未启用零调用；外部微小/本地微小免交、实际中型、原请求多 CU，规则调用次数一次。用户明确要稿、未提写稿且不上传、已授权后真实撤回、明确拒绝冲突、免交、`source_only: true` 均验证实际 mode 和平台写次数。撤回不能隐式保留旧外写授权，原已发生动作仍可核。规则不可用/歧义保留具体恢复条件，已核补充影响决定时正确重算。 |
| 06–09 | 公共 `check-component-blueprint`、`goal-mode-entry` 与 `goal-runner` 的真实异步前门到 `designDeliveryNextStep`、受管 attended & unattended。重点增加无 `design_intent` 的本地微型新请求，从公共入口判为直改，规则启用则以原 request 调用一次并取得必交决定/实际稿件；关闭后零调用、无出版记录（01），不能用直接测试 coordinator 代替。外部直接和受管微型实际修改和获准 Story，无蓝图/CU/虚假条目。明确归档含微型真实依据，验证先读回/后施工的先决条件以及实际结果已符合预期时无重复归档。纯本地无 archive binding，明确 ready 正常，未知回报/半稿不签收。批准、施工独立、原豁免和正式设计冲突仍正确，本地稿等待不挡无依赖施工。 |
| 10–12 | `design-publication.unit.test.ts`、`extension-loader.unit.test.ts`、受管 DSH tool 实际 native 入口和 harness bridge 回传。作者在同次任务创建图源、调用工具、读图后再次修正；只读原件不报越界。实际尝试改来源、正式蓝图、独立意见/他单、子进程越界，确认不能作为合法成果/开始归档。验证 DSH 原生 edit 和 `story_tool` 两处实际域限制、私密输入、取消时桥和子进程终止、原 deadline、原生调用实际返回。 |
| 13–14b | 扩充 `design-publication.unit.test.ts` 的[原标题稿对照](../../harness/tests/unit/design-publication.unit.test.ts#L822)及受管、直接独立执行测试。启用独审的标题稿/错业务语义被独立意见拦在本地正式成功和首次外写前。图源错时改唯一编辑源并复看；源正确仅旧派生图错时正文和源字节不变，复看实际新版引用图。核读者真实身份及实物版本、只读 view；单纯缺图或无查看能力时 waiting 明确续办条件，零无意义的退作者；混合反例/缺证修正实际错误后仍需核缺项。 |
| 15–16 | `goal-phase-runtime.unit.test.ts`、`design-publication.unit.test.ts`、`work-unit-construction.ts` 的实际消费测试及直接 CLI/attended handback。分别在交回半稿、等待期间、已补事实但尚未重新派发处中断，进程/会话传同一实际内容。增加两个必须反例：受管单结果工程已有 complete 时在 Story 收尾发现具体实施遗漏，原施工作者签发材料实际出现 feedback、修正或查实后重核相应义务且 Story 复审；全部 CU 曾 VALID 时发现某 CU 的实际遗漏或父层公共契约矛盾，实际原 CU/父责任人收到该反馈，相关工程/组合结果重核而不重做其它 CU。必须检查实际验过的反馈和候选，不能仅断言 `needs_owner` 返回。另用原交易号接口原件澄清、设计与正文无变化，补件进入原作者上下文并继续，无强制改产品。直接 CLI 返回 feedback 和非零待续码，直接命令准确找回已有 Goal，两种传输均能接原作者、重复空反馈有界暂停。 |
| 17–18 | 同版查询不重复规则、写稿、渲染、审读和归档；只改日志/cache 不触发稿件或工程重跑。只改当前必需资源或有效依据时复核相应内容，没改工程结果可复用。 |
| 19–20 | `design-publication.unit.test.ts` 配套模拟平台及真实获准测试单。三张本地图仅声明的两张上传，名称取宿主声明，作者 ready 漏列/添加任意路径或外写名时仍按该声明核实实际文件及应传子集。必需附件缺失、真正远端引用无法阅读均不通过；换本地专用图只本地复核，只改应传附件时旧回执不足。写后断连、先查原操作、第三方版本冲突、旧回执/必要附件读回缺失、撤回后的零新增外写、硬截止和基线纠正，核实际调用及平台动作次数。 |

开发验证遵守仓根 AGENTS。生产改动每批执行 typecheck 与目标测试（可用 `npm test -- --filter <套件>`），按仓根 `npm test` 正式全量门禁收口。复用仍有效的全量结果，窄文字修订不重复全测。计划状态用 `node scripts/check-plan-version.mjs` 检查，现行 OpenSpec 有改动执行 `npm run openspec:validate`。

**Maison 可独立完成的候选交付。** 先在稳定的 3.1.0 源码完成实现、公开协议和发布内容。用官方样例、可控作者/读者、模拟平台及已有受管 adapter 的实际入口覆盖上述框架接线与反例，记录模拟和真实客户端各自看到的结果。运行 `npm run candidate:build`，该链自带一次正式全量、pack、同一 ZIP 校验和 consumer lifecycle smoke，尚未关闭的配套联验 plan 不阻塞候选构建。记录构建提交、ZIP SHA-256、包内与同批外侧清单，得到可安装的 `dist/candidates/framework-3.1.0-candidate.zip`。该字节可交 DevOps 接入联验，不能据此写成真实企业平台及正式发布已验。历史同号构建与测试不能替代本次候选的同源证明。

**需要配套方的真实验收与最终晋升。** DevOps 持对应插件版本与同一候选 ZIP，在隔离宿主按正常用户入口新起请求，真实平台外写仅限明确授权的测试单据。观察模型是否能拿到实际工具与图像结果、完整反馈是否抵达原角色并实际修正。M1 的 14a 和 14b 分别用真实配套工具、实际读者核各自原件。规则出处、实际档位、独审、写入次数及读回可脱敏交回，平台敏感原件和凭据留宿主。外部条件缺失时逐项记录未验的场景、具备的验证和具体恢复条件，Maison 候选 todo 可按已完成情况关闭，DevOps/真实远端未验项不能记为通过。预设读者意见只能证明反馈链路，模拟器只证明框架与模拟平台协议。

正式晋升由独立侧在安装同 ZIP 的实际候选上运行包内 consumer golden evaluator，使用独立保存的真实选定契约及评估报告。验证结论、dev-only 的 `RELEASE-NOTES-v3.1.0.md` 草稿和全部实际满足的 plan todo 在晋升前更新，本计划最后一个 todo 的完成依据是配套验收和真实 golden 等已取得的结果，正式晋升是后续既有发布操作，无需先晋升才能关 todo。执行 `npm run candidate:promote -- --evaluator-report <实际报告> --golden-contract <选定场外契约> [--source-root <保留来源>]`。候选原字节、正式全量与 smoke、真实 golden、源发布内容和 plan 门禁都由现有脚本核定。缺少真实 golden 或联验时保留该候选及明确未验状态，不伪造结果或标 eligible。只有 golden 等条件通过、仅 plan 门禁未过时才沿既有 eligible 语义，闭环后晋升**原 ZIP 字节**，据实际结果更新同号交付收据。若联验导致代码或任何发布内容改变，重新 build 并对新 ZIP 取得对应验证。`release:all` 只适用于在窗 plan 已完成门禁、所需正式联验能以其最终产出的同一 ZIP 实际完成的发布路径，不能用联验后的另打包替换受验 ZIP。发布件集成在宿主 `framework/`，可选插件通过既有安装入口，宿主仅在 `framework/harness` 安装其依赖。

**验收关闭条件。** 四项反馈在已确认场景得到同一新构建上的实际可核结果，必要原件、授权、读回和续接均可追查。无插件与既有正确授权、工程交付、宿主保护和原请求恢复无退化。计划实施记录按真实结论与外部缺口更新，3.2.0 只承接实际通用改动。
