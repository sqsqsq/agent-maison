# 部件内设计阶段：宿主适配指南

## 新版 profile 接入

通用 profile 由原请求进入共同蓝图、八章与施工循环。已有领域 lens 的 profile 在同一通用设计上提供自己的视角和约束。两者都可从 `framework/harness` 运行 `npx ts-node scripts/goal-mode-entry.ts --prepare-run --run-mode attended --feature <请求 ID> --adapter <adapter> --requirement-file <原文>`，也可使用 `scripts/goal-runner.ts` 带相同目标、来源和 `--detach` 后台推进。手动只做设计时走 `component-design`。

外部或内网 profile 仍应提供实际产品根、源码种类、参与构建的工程配置和依赖输入，以及所需的原生编译、测试和装机能力。真机结果携带受测包身份、用例与步骤结论、当前图片或控件树及其明确归属。无设备或原生图片能力时对应观察保留缺口。

Maison 的 `spec/plan` 阶段执行、视觉分档与 provider 金丝雀、三份施工投影文件退出接口。扩展取材、评审发布、工件发布与第三方标识沿其各自声明；已有源码契约或具名测试计划可按授权明确传入。通用与专用视角共享仓内链路，真实外部 profile、设备及跨 CU 组合分别验证。

> **受众**：把自己的需求管理 / 评审 / 归档系统接到 AgentMaison 的**宿主工程开发者**。
>
> **定位**：这是宿主适配的**唯一人读入口**。它只串联解释三条接缝的方向、时点、责任和最小
> 接入流程；**精确字段真值在发布件内的 schema 与 checker 里**（本文逐条点名），本文不复制
> 出第二套可漂移的协议描述。
>
> **适用框架版本**：3.1+。
>
> **样例值都是示例，不是约定**：本文与 `samples/` 下所有样例中的 `ledger-app-blueprint`、
> `ledger`、`requirements/ledger.md`、各 `sha256:` 与 `revision` 都取自 framework 自己的
> 开发夹具，**接入时必须整体替换为你们工程的真实事实**——blueprint id、component id、项目内
> 来源路径、该路径下文件的实际原始字节 hash、被评审的实际 revision。样例的价值在于**形状与
> 失败语义**，不在于这些值。

---

## 1. Maison 与宿主的责任边界

AgentMaison 从 3.1 起把**部件演进蓝图**定位为需要设计的请求在当前架构部件内的设计权威。
微型直接改动保留原请求和实际预期。各档都可以另交一份由插件定义的附带成果，也可以不交。

创建、继续、查看、质询与调和设计都从
[`/component-design`](../../skills/project/component-design/SKILL.md) 进入，宿主无需调用内部 P1。
入口按请求和已有产物从未完成步骤继续：草稿继续设计与质询；只读不改 canonical，重入或重跑
checker 不自动升 revision；只有被接受的新事实、权威裁决或冲突解决才按既有规则修订。
用户要求完整交接时，admitted 且 0 CU 的蓝图经既有设计准备流程首次分解；已有 CU 复用，
不重复创建。局部请求不强制分解或交接；完整交接仍要求 admitted 蓝图、1..N canonical CU、
`design_refs`、readiness 与当前人读文档链接。两者均不自动启动施工或闭环。

上述停止点适用于直接设计请求。用户已授权正式完整交付时，原始需求从 Goal 公共入口进入同一 runtime，由它调用设计职责、真实独立质询与原检查/consumer，准入后沿 P2 接正常 CU；全部适用CU完成不代签原部件终点；同一root按原授权继续必要工作，原producer正式记录并重读校验closure、装配及独核证据；宿主不再先自行完成全部初始设计，也无需新增设计回调。原始材料、可信授权和显式用户截止跨设计/施工保持连续，真实activity沿原请求统计，运输能力及真实完成结论按 [统一入口](project-entry.md) 披露。

| 谁 | 负责什么 |
|---|---|
| **宿主** | 从需求系统获取、脱敏和物化原始材料；需要附带成果时，选装提供规则、写法、检查和平台读写的插件；把正式设计的评审结论按结构化格式送回 |
| **Maison** | 按请求和实际规模决定交付路径；核定本单要不要附带成果及原始授权，协调本地交付和获准的外写；需设计时沿原设计准入、实际 CU 与 readiness，输出确定性评审投影，被采纳的新事实或授权裁决沿既有规则调和 |

### 1.1 设计期内容与下游分工

设计 owner 在 canonical 蓝图完成 4+1：场景（+1）与旅程、逻辑边界和模型、运行顺序与分支/恢复、开发目录/文件与组件、适用部署落点和外部配套；同时写清选择与被否方案、质量属性、数据生命周期和验收。实读应能回答需求/范围、当前问题、工作方案、模块责任、选择依据、CU 交付与安全中间态、风险验收七问。详细程度取决于真实关切，不按行数压缩必要细节。

会被 CU 引用的设计目标在 canonical 蓝图记录适用的验收、契约与用例。已有设计承诺从各引用重新读取。无法从稳定引用推导的施工映射由 canonical CU 保存，修改范围沿原请求的授权和实际产品范围核对。

引用一个目标即整体继承其设计内容。共享目标放引用方共同承担的设计内容，各单元专属验收、文件和用例留在对应目标。输入读口只合并同一适用范围中的内容，同身份冲突须交回设计责任方。

六类可选表达为背景/目标/范围、被否方案、术语含义、场景旅程、部署参与方/上线协同、质量属性/数据生命周期，位置与形状见 [P1 写作约定](../../skills/reference/app-component-blueprint-workflow.md#2-写入同一蓝图)。真正缺失每节一行集中提示，明确未知/不适用分别保留；形状错误由原 validator 给 WARN，不增加缺字段门禁、不改 schema。模型字段的可选 `description/source_ref` 沿现有加载/投影透传，展示保留有值事实、真实非法形状如实说明；来源只引用设计期已有材料，不把未来施工文件当输入。

设计里的真机验收写明动作、目标状态和所见。工具用当前设备取得原生执行、截图和控件树，独立方核对用户原图与该状态。缺真实元素或界面依据时，保留实际观察缺口。编译、UT、真机专项按需从当前蓝图与正式 CU 读取各自输入。

标题与本次改变分别写 review_summary.title/summary，概述末在既有叙述中连起总体方案；通用决策选择写 conclusion、rationale 解释原因。术语含义取自 glossary 原词条，实际消歧写入 `terminology_mapping` 决定，`sample_usage` 用于对照用法；需求所指已有页面/入口在发现时按相关标题资源真实使用位置、路由/入口链及必要前序需求消歧，不要求三类齐全、不全仓盘点或启动编译/设备。把结论写在实际采用的设计位置并链接原件，canonical_module 仍指模块、不能填页面类名，不新增页面表或字段。代码识别当前对象，不取代当前目标要求；证据足够自主据证定，不足/冲突才如实假定或 unknown 并沿原待确认机制处理，不靠循环理由或冒称已调和/已确认。新页面及授权内自主选择如实称方案，不冒充已有事实、不一律要求用户确认，原术语确认规则不变；模型字段 description 表达约束/单位。运行章简述发布和恢复，完整载荷、处理与重试规则，以及根 `contracts[].table_schema` 的列、约束、默认值和编码沿同版 YAML 链接查看。

设计 owner/App lens/独立质询沿现有问题检查存储的库名/版本、安全级别/是否加密、主键唯一、升级及敏感字段（table_schema + data_domains.security + 既有叙述）；逐项核真实依赖失败与用户中断，已有 selection/OTP 等内容归 boundaries/failure_recovery，真缺才补，不为 mock 编外部故障。错误/幂等键、涉及跨会话重复卡时的策略与主键明确；quality_attributes 对兼容、安全隐私、UX 深浅色/无障碍、打点/性能给实际结论，不涉及给理由，不凑量化阈值。决定与 generated_graphs 使用现有 label 写中文名称，稳定 decision_id/graph_id 不变；缺 label 沿原回退，不自动翻译或新增检查。App 根问题与独立质询的回答使用中文，代码/API 名可保留。这些不增加机器字段/scope/阻断，也不降级现有 typed、来源、授权及 P0 检查。

作者在 `contracts.state_management[].ordered_steps` 写真实调用者、返回、等待、失败分支和后续动作。复杂时序在 `generated_graphs` 记录，`label` 写一句看点，`source_view_id` 指定正文位置。两方简单交互由短表展示。真实字段和签名通过同版 YAML 链接查看。具体选图规则见 [P1 工作流](../../skills/reference/app-component-blueprint-workflow.md#完整调用设计与时序图)。

物理表结构仍按已发布根 `contracts[].table_schema` 约定承载。其它结构位置误写该键时，仅 WARN 指明实际路径及正确位置，作者沿原设计责任修正；不自动搬数据、不扩节点挂载兼容/字段别名/schema、不影响 admission/readiness。合法根级单表/库级不报错位，未声明不告缺失，说明/引用/代码字符串中的同名词不算声明；其它独立 BLOCKER 保持原规则。

八章正文说明方案、角色、调用和验收，文件组可展开。精确条目用相对链接打开同版蓝图和 CU。

同一未完成交付的活动 CU 在无运行或已停住时通过既有正式修订接点提交精确旧引用与候选。读口按当前 canonical 内容派生局部契约和适用验证。运行中的单元处理完现有调用和写权后再接对应修订，原请求和有用原件继续保存。

纯文字修订同样遵守上述资格，保持原职责、提供项、依赖与写集。当前没有 CU 内容修订 CLI，使用既有 `reviseChangeUnitContent` API；临时候选与调用示例见[未完成 CU 内容修订](../concepts/blueprint-design-inputs.md#未完成-cu-内容修订)。不得用 `--accept-candidates` 重复接受或直接覆盖 canonical。

### 1.2 部署视图与外部参与方

deployment 是否适用依据部件固有的运行拓扑：平台、进程、独立持久化和外部边界；不随单次需求切换。适用性与本次 `evolution_impact` 正交，适用 deployment 仍进入已有独立质询；不适用保留依据。适用时所有场景（含纯本地场景）的 `deployment_refs` 都要指向本部件实际运行节点，外部节点不能代替本部件落点。

云服务、HA、配置台等外部节点只记录当前事实，`current_state = target_state`，不声明变化。蓝图根级 contracts 只登记本部件实际消费/提供的接口，由消费 CU 的 `design_refs` 认领契约及指向外部节点的 relation，并承担本部件这一侧的证据。外部方自己的施工中本部件不消费的部分，阻挡切片时用既有 gap 与 CU blocker 说明解除条件，其余写 `coordination/rollout`，不建根级 contract、不冒充本部件 CU 已完成外部施工。rollout 表示配套顺序，不转成 `requires` 或执行授权。

Maison 从真实用户请求传递外部编号，不解释它的含义，并决定本请求何时取材及交付。编号的含义、
凭据、端点、外部系统权限和实际写入协议由宿主解释。Maison 核对以下项目材料：

- **项目内相对路径**的 `source_ref`（可带 `#fragment`）
- 该路径下文件的**原始字节 sha256**
- `provenance`（来源种类 / 证据强度 / 提取方式 / 观测时间）
- `authority`（谁为这份材料负责、上游是否显式标为正式需求）

### 1.3 工程共享知识与独立核验

项目已采纳的工程事实、规则和术语可作为共同查阅的知识文件，声明于现有 `project.entry@1`、`component-design.before_discovery@1` 或相关阶段的 `feature.before_phase_work@1`。把作者操作步骤、附带成果的写作说明和私密资料分开，避免独立方从作者提示取得预先给定的结论。独立用户预期仍先从实际用户来源与明确指认的规范形成；在现役设计对照（含实际修复发布后的必要复核）和实际工程核验中，独立方另从宿主当前选定的真实知识位置自行查证。没有附带成果的工程请求同样可以使用这些原件。

以下两个文件组成一个可独立安装的最小示例包。项目采用的具体规则和适用场景应由宿主明确维护。

`manifest.yaml`

```yaml
schema_version: "2.0"
kind: plugin
name: finance-guidance
version: "2.0.0"
bindings:
  coding-guidance:
    at: feature.before_phase_work@1
    phase: coding
    kind: knowledge
    ref: rules.md
    enabled_by_default: false
```

`rules.md`

```markdown
# 付款恢复

本地演示项目中，付款恢复失败时保留原错误码 E1，供后续按原交易号查询。
本规则仅适用于该付款恢复路径。
```

在隔离宿主以真实授权安装此包，执行 `/extension enable finance-guidance coding-guidance`，从正常入口发起付款恢复改造请求，并说明本场只办理工程。受控对照中可让设计作者漏掉 E1 的规定。核实际设计对照及适用工程独立签发是否提供当前绑定身份、真实规则路径和摘要，再核独立方有否实际读取并指出当前设计或产品的可核对差距。存在已签用户编号时沿其处理；确无该编号的设计问题可以按实际 `knowledge_findings` 交还作者。在原权限内查明事实、处理正确性或有据说明不适用。字段例子和实际角色范围见[工程独立核验的共享知识](../evolution/extension-protocol-v1.md#工程独立核验的共享知识)。

施工独核可以在编号判词的 `evidence` 中引用已签的 `doc/extensions/finance-guidance/rules.md#L3`，读回成功后该引用作为辅助规则依据记录；当前产品是否实际保留 E1，仍须由符合该编号的真实产品证据核实。插件及宿主清单用于定位选择和来源。

对照保留同一规则文件，仅停用绑定（`/extension disable finance-guidance coding-guidance`），或同路径更正规则内容。仍在办理的原请求须按当前选择和原件重核受影响的独立结论，已采信的用户事实和真实工程反例继续有效。同候选上的其它有效检查可以复用；原本无独立核验的特别简单直改不为此新增阶段。若已选原件缺失，记录实际缺口并根据该规则对本单的必要性处理。

再对照已有正式 CU 绑定且确实需要修订共享设计的场景。原有权设计职责沿既有修订事务发布实际变更，之后由现役独立对照核当前共享知识和真实修复发布后的设计，原先仍适用的意见无需重复交回。普通作者完成一次无关修订或继续说明已有意见时，核是否沿原结论复用。原件能查阅和当前知识状态不同于已实际读懂、业务判断正确和交付完成，受控输出用于验证签发与接续路径。

---

## 2. 三条接缝一览

三条接缝**方向不同、owner 不同、彼此独立**。特别注意 publication 与 feedback 方向相反，
**不是**同一条接缝的两半，不要用一个 provider 同时做两件事。

| # | 接缝 | 方向 | 触发时点 | 生产者 | 消费者 | required/optional |
|---|---|---|---|---|---|---|
| 1 | `requirement-source-materialization` | **宿主 → Maison** | 本请求首次选路和绑定来源前 | 宿主取材脚本 | Maison 统一前门和蓝图 builder | 外部来源 **required**（见 §3.0） |
| 2 | `blueprint-review-publication` | **Maison → 宿主** | 设计交付同版评审稿时；原请求需要附带成果时一并办理，含微型请求 | Maison 确定性 renderer、受限的成果作者与外写协调器 | 设计读者、宿主外写适配器 | 评审稿随设计交付；附带成果按本单决定，外写按明确授权 |
| 3 | `blueprint-review-feedback` | **宿主 → Maison** | 评审产生结论**之后** | 宿主评审系统 / 评审人 adapter | Maison 既有 reconciliation | **optional** |

```text
原用户请求 → ① 需要时取材物化 → 统一前门判档，并确定要不要附带成果
  → 微型直接办理 / 短设计正式绑定 / 完整设计准入
  → ② 按原请求施工，交付设计评审稿和需要的附带成果；两者分别推进，获准的外写核对读回
  → ③ 宿主评审反馈 → Maison 原设计责任方调和
```

---

## 3. 接缝 1：requirement-source-materialization（宿主 → Maison）

### 3.0 什么时候必须用这条接缝

先由统一前门按真实用户原话定位请求和外部材料，再执行本请求的取材绑定。验证材料后依据七项事实确定特别简单、短设计或完整设计路径，并确定要不要附带成果。小型保留已绑定的原 request 与验收来源；完整设计沿原质询和准入处理。特别简单的本地或外部请求保留原用户来源和可核改动依据。[统一前门](project-entry.md)

**单一判据**：每项进入蓝图的当前需求最终必须形成**至少一个合法 `currentScopeItem`**（项目内可解析
`source_ref` + 原始字节 hash + provenance + authority）。达成方式有两条，**都合法、产出同一
形状**：

| 输入来自 | 走哪条 |
|---|---|
| 你们的需求系统 / 外部 provider | **必须**用本节的 `requirement-source-materialization@1` 文件接缝 |
| 直接人工、inline、或已在项目内的本地文件 | 由蓝图 builder 直接规范化为同一 `currentScopeItem`，**不必额外制造一份 provider manifest** |

也就是说：**小正式需求由人直接给需求文本时，不需要为此多产一个 JSON**；这条接缝是给"有宿主
provider 参与"的场景用的。但两条路径都**不得无来源、凭模型转述**生成 scope item。

### 3.1 契约与校验入口

| 项 | 值 |
|---|---|
| 发布件内 schema（SSOT） | `framework/harness/schemas/requirement-source-materialization.schema.json` |
| artifact 标识 | `requirement-source-materialization@1` |
| 校验入口 | `check:component-blueprint` 的 `--materialization <path>` 模式（**没有新的顶层 CLI**） |
| 来源解析 | 复用既有 `resolveCurrentScopeSource`：项目相对路径 + 原始字节 hash |

```bash
cd framework/harness
npm run check:component-blueprint -- \
  --project-root <宿主工程根> \
  --blueprint <blueprint-id> \
  --materialization doc/requirements/ledger-materialization.json \
  --json
```

### 3.2 你要产出什么

宿主把需求材料**落到项目内**（例如 `doc/requirements/<name>.md`），再产出一份物化清单指向
它们。清单每一项对应蓝图里的一个 `current_scope_item`：

| 字段 | 含义 | 必填 |
|---|---|---|
| `item_id` | 稳定 id，跨 revision 保持同一语义身份 | ✅ |
| `kind` | `requirement` / `goal` / `invariant` / `high_risk` | ✅ |
| `source_ref` | **项目内相对路径**，可带 `#fragment` 定位片段 | ✅ |
| `source_sha256` | 该文件**原始字节**的 `sha256:<64 hex>` | ✅ |
| `source_revision` | 你们系统里的版本标识（可选，**不能替代内容 hash**） | — |
| `origin.path` + `origin.sha256` | 这条材料由哪份原件转换、改链或分片而来。路径在本批取材目录内，摘要写成 `sha256:<64 hex>`，两项成对填写。换用途后凭它认回同一原件，不扩大范围或读取权限 | — |
| `provenance` | `source_kind` / `source_ref` / `observed_at` / `evidence_strength` / `extraction_method` | ✅ |
| `authority.owner` | 谁为这份材料负责 | ✅ |
| `authority.formality` | `formal_requirement` / `non_formal_maintenance` / `unspecified` | ✅ |

> `provenance.source_ref` 必须与顶层 `source_ref` 逐字一致。
>
> `authority.formality` 为 `formal_requirement` 时，上游分类具有权威性。`unspecified`
> 始终保留原值。原用户明确指定用这项材料做设计时已确认用途；只有仍会影响范围或交付的缺口才需要确认。

工程需要的辅助材料由取材 action 返回 `material_sources`，只供附带成果查阅的原件用可选的 `publication_sources` 返回，不会成为工程需求。见[成果依据的指定与续办](#成果依据的指定与续办)。

### 3.3 失败行为（照此实现你的 adapter）

| 情况 | Maison 行为 |
|---|---|
| 正式需求**缺**物化材料 | 结构化 **blocker**（带 owner 与解除条件）；**不会**凭转述补造 scope item |
| `source_ref` 在项目内解析不到 / 不是文件 | `materialization_source_unresolvable` |
| 带 `#fragment` 但文件里找不到该片段 | `materialization_source_unresolvable` |
| 声明 `source_sha256` ≠ 文件实际原始字节 | `materialization_source_hash_mismatch`，**同时报告两值**，不按任一侧取胜 |
| 同一 `item_id` 出现两份不同字节 | `materialization_source_conflict`，**fail-closed**，禁止 last-write-wins |
| `blueprint_id` / `component_id` 与目标工作区不一致 | `materialization_blueprint_mismatch` / `materialization_component_mismatch`（跨工作区材料不得混用） |
| 缺 `authority.owner` | `materialization_authority_missing` |

### 3.4 随包样例

- 有效：[`samples/requirement-source-materialization.valid.json`](samples/requirement-source-materialization.valid.json)
- 无效（hash 冲突）：[`samples/requirement-source-materialization.invalid-hash.json`](samples/requirement-source-materialization.invalid-hash.json)

---

## 4. 接缝 2：blueprint-review-publication（Maison → 宿主）

### 4.1 契约与校验入口

| 项 | 值 |
|---|---|
| 发布件内 schema（SSOT） | **复用** `framework/harness/schemas/app-component-blueprint.schema.json`（**没有平行的 publication schema**） |
| renderer | `framework/harness/scripts/utils/blueprint-review-projection.ts`（确定性、单向派生） |
| 产物 | 工作区内 `<features_dir>/<blueprint_id>/blueprint/component-blueprint.review.md` |
| 生成与校验入口 | `check:component-blueprint --write-review` 默认本地生成；`--projection <path>` 同源校验 |

```bash
npm run check:component-blueprint -- \
  --project-root <宿主工程根> \
  --blueprint <blueprint-id> \
  --projection doc/features/<blueprint-id>/blueprint/component-blueprint.review.md
```

### 4.2 你拿到什么

默认本地文档由 Maison 生成：

```bash
npm run check:component-blueprint -- --project-root <宿主工程根> --blueprint <blueprint-id> --write-review --json
```

写入 resolver 定位的蓝图同目录，不支持第二输出路径。当前可解析、身份有效的蓝图即可生成，含仅定稿蓝图、尚无 CU 的评审交付；草稿显示真实准入与缺口，不要求先通过含质询结果的完整准入。checker FAIL 与 review_document current/refreshed 分别报告：非零退出码不等于未生成，生成成功不等于准入通过；真正解析/来源错误及其它 BLOCKER 仍按原规则处理。无参 checker 只读展示文档当前/过期/缺失及重建命令；`--write-review` 不与材料模式混用。内容变化后的调用结束前重建，包含局部修改、草稿和质询写回；不升 revision、不重签或重做设计。接受、readiness、整批持锁指针调和与 B1 自动刷新；文档失败只披露和重建，不影响原业务结论。

设计作者在承担行为的原目标写事实和取舍，依 [P1 工作流](../../skills/reference/app-component-blueprint-workflow.md#按评审问题写说明) 渲染并打开成稿。现场使用原件和当前格式，由 `--write-review --json` 或 `--projection` 校验。

主 agent 把评审稿位置和八问写进独立质询任务。独立方先据用户原文、参考图和真实裁决辨明对象和预期，再读八章正文与宿主原件。

作者采纳建议前核原需求和授权。数据交接、跳转或清栈修订须沿原承载同步步骤、分支、图与状态。返修先核源，再读受影响正文、图及消费者。

渲染结果与准入分别报告。坏图在原处说明，无法绘制时保留图源。

投影是 Markdown，头部 frontmatter 精确绑定蓝图身份和当前有效 CU 内容：

```yaml
---
derived_from:
  artifact: component-blueprint@1
  component_id: <…>
  blueprint_id: <…>
  revision: <n>
  source_fingerprint: sha256:<…>
  artifact_sha256: sha256:<…>
  change_units:
    - change_unit_id: <unit-id>
      binding: bound
      identity_neutral_digest: <digest> # 仅 canonical 能确定原架构相关集合时提供
projection: component-blueprint-review@15
---
```

正文依次展示一页看懂、场景、逻辑、运行、开发、部署、施工拆分与验收。精确明细用相对路径和原始 YAML 行号定位。

参考 G 节的独立质询按本蓝图及已有 CU 的有效调用原件逐 scope 重建：仍为 blocker 的问题与依据、待人决定项直接列出；曾被否定而后续明确关闭的 scope，在两次质询所读作者内容有变化时保留原问题与复核结果，称“改稿后关闭”，只说明先后顺序，不逐题归因到具体改动。作者内容未变即关闭的 scope 仅呈现去重后的撤回数量及相关有效原件相对链接；例行覆盖项留在最近有效原件。逐 scope 核对实际独立调用、原报告和当前签发材料。漏项、未完成、失去独立性或不可解析的交回不能证明对应问题关闭。无关并发变动保留为观察。依赖发生变化时，只把相关问题交原责任方重核。完整提示、输出、被审稿和格式错误原文继续保存在原 goal-runs 调用目录，不新增问题台账，不参与准入；无关联 run 时仍展示蓝图已有未决项，并说明缺原件、无法确认历史关闭或撤回。原件发生有效变化后沿同一 `--write-review` 入口刷新，原件差异由既有全文比较提示重建，不升蓝图 revision。

Maison 收集当前精确绑定正式 CU 的目的、交付、依赖和安全中间态。施工使用由实际 design_refs 绑定的 typed 内容，评审稿用于阅读。

单元格统一取值保留 string/number/bool/list，false/0 非空；已知业务键用专用格式，陌生业务键一层键值、不递归 dump，深层已有声明暂未展开如实说明。直接数组和业务对象的数组值支持一层扁平记录：业务键值为字符串、数字、布尔值或 null 时，按原顺序逐项显示“键：值”，记录间清楚分隔；仅深层对象/数组成员保留占位，同数组其它扁平成员不丢，不递归展开或特判 errors 别名。标量数组、显式空字符串、null、空集合及原 Markdown 转义/链接保护保持。按所在结构排除机制元数据，来源/验证引用保留；不产空表/整空列，每节一行集中源缺项，缺失不冒充不适用。

作者图按 `source_view_id` 归入正文，图前的 `label` 讲清看点，分支使用同一业务名称并走到终态。跨视图关系、模块依赖、表的键引用和目录只取真实声明。

相同 DTO/模型需核字段/语义/约束/来源后复用，保留 nullable 与 required 等差异；UI/恢复/验收/写集只主责处完整展示，其余链接，并保留每 CU 精确范围和多源关联，不全局删同值列。显式空对象/数组为“无”，false/0 保真，缺项汇总仅处理 renderer 标记、不改作者文本；框架枚举按消费字段中文化，未知值/API/自由状态原样。

页面清单来自 components.kind/useCases.ui_bindings；界面说明旁按精确 source_refs 配对应已登记截图，每张图片一次，追溯表等其它位置链接；journey_steps 中完成后去向文本保留。renderer 不自动推断页面导航图：navigation 只有 config_files，不从共享动作连页面边或由文字去向推路由；作者旅程总览只表达已明确的顺序。renderer 只输出已登记图片引用，不读外部图像字节作新设计事实/绑定输入。验证 A 是 canonical/CU/图片原样隔离副本、只验证展示；B 另存明确补完整调用步骤及派生图的设计变体，验证生成/质询和真实 Mermaid 预览，不混入 A、不声称原样副本凭空四图。原宿主不执行会写指针/文档的 readiness；用户集成发布件后在原工作区定向补时序、按既有修订复检文档/readiness，保留其它有效设计、不重置重做。设计专项不代替后续施工端到端验收。

已有图各展示一次，无法归属的图在总览说明。可确定的图问题原位诊断，真实设计与准入由原规则判断。

owner 指针待升版时保留 CU 自身契约，模块/设计链接待绑定，合并集合标“待指针升版后显示”，不填假摘要、不承诺 carry-forward。当前精确绑定的 CU 若某层级相关性须靠外部 catalog 才能确定，则省略中立摘要，精确绑定与声明集合仍展示；原摘要算法/字段不变，不把省略变成新增来源缺口或阻断。单项坏 CU 不妨碍其余设计展示，缺口附 id/路径/原因；生成成功不等于来源完整或准入通过。内部刷新与外层补生成按整个尝试最终状态汇总，实际写入路径保留。

### 4.3 交接 readiness 的独立结论

指针调和非 busy 后，readiness 对全部未退役（含已完成旧 CU）且原设计判定 constructable 的单元，复用 `deriveBlueprintSkillInput` 默认只读模式完整检查 canonical acceptance/contracts/use_cases。另一类 absent 不漏掉已声明的坏 use_cases；Feature 的阶段用例不反向参与设计投影，未对齐当前设计时由既有定义缺口和 plan 对齐门交 plan 重建。absent 提示“设计期未写入，将由 spec/plan 补”并明确责任，不新增缺字段机器门禁；canonical 已声明的坏形状、来源、写集或冲突为 invalid，复用原原因使 perUnit blocked/not-ready，不等运行中再首次发现。

校验按当前设计和 canonical CU 身份推导施工输入，结果只表示本次设计交接和已验证条件。真实缺口回原负责方，真实写入失败或并发变化沿接收事务处理。

designOnly 不调用依赖未来 plan.design_ref_mappings 的 componentProjectionErrors；合法组件索引/typed UI 设计无需提前写 change_unit。plan 及后续组件映射检查完整保留，组件选型设计仍经原门，不新增替代检查。

### 4.4 铁律：投影相对蓝图与 CU 零新事实

- 投影由 canonical 蓝图和 CU 单向确定性派生。附带成果是另一份文件，由插件定义内容，不改变设计权威。
- 宿主仍可附 spec 等附件；部件设计权威继续在蓝图，CU 保持施工契约职责。
- 同一收集/renderer 全文比对，蓝图变化为 `publication_derived_from_mismatch`，CU 集合/内容变化为 `publication_change_units_mismatch`，旧格式为 `publication_projection_format_stale`；可同时报告。相同来源/格式正文不同为 `publication_projection_content_mismatch`，不推断新增事实或格式升级。来源缺口为 `publication_change_units_unresolved`，不能声称来源完整。
- 上述差异从当前 canonical 重建即可；旧 @1 格式不用修改 canonical revision。外写适配器不可用时，本地文档仍交付；用户明确要求归档时保留待办与恢复条件。

微型依据核定、短设计绑定或完整设计准入后，就可以按本单决定办理附带成果，不必等施工获准。宿主负责目标系统的备份、条件写及读回。[附带成果类扩展的职责映射](#7-附带成果类扩展的职责映射)

### 4.5 随包样例

- 有效：[`samples/blueprint-review-projection.valid.md`](samples/blueprint-review-projection.valid.md)
- 历史无效样例（投影新增设计事实，保留旧格式，单独校验同时报格式过期）：[`samples/blueprint-review-projection.invalid-added-fact.md`](samples/blueprint-review-projection.invalid-added-fact.md)；当前正文新增事实反例由测试在当前有效投影上追加事实后验证。

完整样例由一个充实的框架表达夹具生成，展示两个 CU 共享/专属目标与 4+1 细节；它不是真实需求，不能替代宿主下一项正式需求从设计写作、只读校验到下游实际投影消费的验收。

---

## 5. 接缝 3：blueprint-review-feedback（宿主 → Maison）

### 5.1 契约与校验入口

| 项 | 值 |
|---|---|
| 发布件内 schema（SSOT） | `framework/harness/schemas/blueprint-review-feedback.schema.json` |
| artifact 标识 | `blueprint-review-feedback@1` |
| 校验入口 | `check:component-blueprint` 的 `--feedback <path>` 模式（reconciliation intake） |

```bash
npm run check:component-blueprint -- \
  --project-root <宿主工程根> \
  --blueprint <blueprint-id> \
  --feedback doc/reviews/ledger-r2-feedback.json
```

### 5.2 四类反馈必须显式区分

| `kind` | 含义 | 额外要求 | 能否成为设计权威 | 校验通过后是什么 |
|---|---|---|---|---|
| `opinion` | 意见 | — | ❌ | 只记录，**不进入 reconciliation** |
| `fact_supplement` | 事实补充 | 必须带 `evidence_refs` | ❌（作为证据被消费） | **事实候选**——可进入 reconciliation |
| `suggestion` | 建议 | — | ❌ | 只记录，**不进入 reconciliation** |
| `authoritative_ruling` | **授权裁决** | 必须同时带 `authority`（`owner` + `role`）与 `decision`（`verdict` ∈ accept/reject/amend + `rationale`） | ✅ | **裁决候选**——可进入 reconciliation |

**只有** `authoritative_ruling` 且 authority、`source_revision`、决策语义三者齐备，才能进入
`decided_with_authority`。缺任一项 → `review_feedback_authority_insufficient`，只能记为
意见 / 建议。非 `authoritative_ruling` 携带 `decision` → `review_feedback_non_ruling_carries_decision`。

> **校验通过 ≠ 已被接受。** `--feedback` 只判**候选资格**：它没有"Maison 已接受"这个输入，
> 因此不会、也不能声称任何反馈已被采纳或已升 revision。是否接受由蓝图的 write owner 裁决。

### 5.3 被**接受的**反馈产生新 revision，不回写旧 revision

```text
revision N（被评审）
   │
   ├── opinion / suggestion ──────────────▶ 只记录，永不进入 reconciliation
   │
   ├── fact_supplement（带 evidence）─┐
   └── authoritative_ruling（authority + source_revision + decision）─┤
                                      │  ← intake 到此为止：**只判候选资格**
                                      ▼
                          蓝图 write owner 裁决是否接受
                                      │（接受）
                                      ▼
                          经既有 reconciliation ──▶ revision N+1
                             · 受影响的 P1 派生结论标 stale 并按新 revision 重算
                             · revision N 原样保留为历史，不被修改
```

**`--feedback` 的输出是候选，不是结果**：`authoritativeRulingCandidateIds` /
`factSupplementCandidateIds` / `requiresReconciliation`。它们表示"够格进入 reconciliation"，
**不表示已被接受、更不表示已升 revision**。未被接受的候选不改变任何 revision。

- `source_revision` 必须指向**当前** canonical revision；指向旧 revision →
  `review_feedback_stale_source_revision`（这正是"不得回写旧 revision"的机器表达）；
- `target_ref` 必须能在该 revision 内解析为蓝图稳定地址（`view:` / `view:…/node:` /
  `relation:` / `decision:` / `contract:` / `view:runtime/flow:` 等）；否则
  `review_feedback_target_unresolvable`。

### 5.4 随包样例

- 有效：[`samples/blueprint-review-feedback.valid.json`](samples/blueprint-review-feedback.valid.json)
- 无效（authority 不足却声称裁决）：[`samples/blueprint-review-feedback.invalid-authority.json`](samples/blueprint-review-feedback.invalid-authority.json)

---

## 6. 两条最小接入流程

### 6.1 单 CU 正式需求（最常见）

```text
1. 请求：/component-design <blueprint-id> 用 <提供方> 的 <外部编号> 做设计
2. 前门选择提供方 → 宿主拉取/脱敏/物化 → Maison 核身份、条目和哈希    ← 接缝 1
3. Maison 结合已验证的来源判档
4. 本例需要完整设计
     · 完成 4+1 与目标上的 acceptance/contracts/use_cases → 独立质询 → 调和 → admitted
       （按真实影响展开必要细节；未触发的义务是空集，不用空章节凑）
     · 设计准备子流程：0 CU 入口 → 1 个候选 → validator 原子写 1 个 canonical CU
     · 默认只读 readiness 完整校验 → 返回当前人读文档链接与独立交接结论
5. 按原请求交付，同版评审稿默认本地生成；需要附带成果时一并交付，获准外写时核读回   ← 接缝 2
6. 本单还有施工授权时，按实际先决条件推进施工并核对闭环
7. 本单另有评审结论时由宿主反馈，已采纳的权威修改产生新 revision     ← 接缝 3
```

### 6.2 多 CU 正式需求

与 6.1 相同，差别在第 4 步蓝图内部会**额外触发**条件式设计义务：

- **CU 边界与关系分析**：真实依赖、共享资源、可并行性、独立性。**只有事实要求时**才写
  `requires` 与顺序约束——不得为了记录"我想先做 A 再做 B"伪造依赖边（顺序意图放优先级）；
- **共享部件级决策**（数据真源、状态 owner、外部契约、迁移顺序）：**只在蓝图裁决一次**，各
  CU 通过 `design_refs` 消费，不在多个 Feature plan 里各裁一次；
- **组合闭环义务**：当"各 CU 单独绿了仍不能证明整体完成"时，closure 追加真实组装与组合证据。

设计准备子流程一次接受整批候选并**原子**写出 N 个 canonical CU：任一候选不通过就整批拒绝、
一个字节都不落盘。施工阶段仍是**单并发**——一次一个 CU。

---

## 7. 附带成果类扩展的职责映射

有的团队要求每张单除了工程，还要交一份给别人看或给别的系统用的成果，例如交接说明、发布配置或测试方案。Maison 把它当作原请求里一份可选的**附带成果**，由一个主文件和若干资源组成。它叫什么、用什么格式、写哪些内容，由插件决定。

| 谁 | 负责什么 |
|---|---|
| 插件 | 取材脚本、是否必交的规则和出处、写作说明、专业工具、内容解析、专业检查、审读方法、外部平台的写入和读回 |
| Maison | 核对用户原话和授权，判断本单走到哪一步，签发作者与独立读者，收件、签收、问题交回、中断恢复和整单完成判断 |
| 宿主项目 | 选装哪个插件、启用哪些绑定、凭据，以及项目自己的知识 |

| 宿主能力 | 接入位置 |
|---|---|
| 从需求系统、管理台或接口平台取材并脱敏 | `component-design.before_source_binding@1` 的动作 |
| 是否必交、是否须审读的规则 | `request.delivery@1`，`purpose: rule` |
| 写作说明、成果入口和资源位置 | `purpose: author`，用 `document` 和 `write_paths` 声明，需要时用 `describe` 解析引用和待核对象 |
| 生成、渲染等本地专业工具 | `purpose: tool` |
| 对最终稿做固定专业检查 | `purpose: check` |
| 独立读者的审读说明 | `purpose: review` |
| 写到外部平台并读回 | `purpose: external_write` |
| 通用设计、验收和施工 | `/component-design` 的正式蓝图和 CU，不放进插件 |
| 评审反馈 | `blueprint-review-feedback@1`，见[接缝 3](#5-接缝-3blueprint-review-feedback宿主--maison) |

字段、输入输出和返回格式见[接入协议](../evolution/extension-protocol-v1.md#原请求交付的脚本接口)。

### 7.1 最小插件和独立示例

只需要一份本地文件时，一条作者说明就够了，不需要工具、检查、外写或平台凭据。

```yaml
schema_version: "2.0"
kind: plugin
name: release-config
version: "1.0.0"
bindings:
  config-author:
    at: request.delivery@1
    purpose: author
    kind: knowledge
    ref: author.md
    document: release/config.yaml
    enabled_by_default: true
```

`author.md` 写清这份 YAML 需要哪些字段、取值从哪里来。安装后，用户在原请求里说“同时交一份发布配置”，作者就会在本单输出目录写 `release/config.yaml`。没有说要、也没有规则要求时，不会写。

更完整的做法可以看独立示例 `design-story-example`。它是单独分发的演示插件，不在 Maison 发布件里，用模拟平台演示取材、规则、写作、带图资源、检查、审读和外写。里面的编号、规则和平台都是虚构的，不能当作 Maison 自带的要求。

```text
/extension install <design-story-example 包目录>
/extension enable design-story-example story-policy
```

用本插件提供的编号发起请求时，直接在原话里写清编号和要做的事，例如“用 design-story-example 的 DEMO-42 做设计，只交本地稿”。各场景的步骤见示例自己的 README。

### 7.2 安装、启用和停用

| 现场 | 结果 |
|---|---|
| 没装、装了没启用、整体停用或已卸载 | 普通工程照常办理。不调用插件，不要求安装，也不会说本单已经免交 |
| 只有知识，没有作者说明 | 知识可以查阅，不产生交付义务 |
| 启用带随包必需规则的插件 | 从下一个适用的开发或正式设计请求起，先判断本单是否必须交附带成果，包括微型任务 |
| 规则判断必须交，但作者说明、检查或审读说明被关掉或损坏 | 只有附带成果等待，说明缺哪一项、怎样恢复。与它无关的工程继续 |
| 插件已启用，但随包必需规则被关掉或读不了 | 说明无法判断本单要不要交成果，以及怎样恢复，不会当作不需要 |
| 升级时，宿主曾明确关掉的规则变成必需 | 保留原选择并报告冲突，由有权的人决定，不会自动打开 |
| 停用前已有未完成的义务或结果未知的外写 | 仍能在原请求里查到，不会随停用消失 |

用户明确点名要某份成果，但当前没有插件能做时，照实说明缺什么。

### 7.3 一张单会停在哪里

用户说到哪里，就做到哪里。各种请求的停止点见[统一入口](project-entry.md#本单附带成果决定)，宿主接入时重点核对下面几项。

- **施工等批准时，先交正式稿。** 用户说“先给我正式稿，确认后再开发”，依据齐全就写稿、检查和审读，把本地文件、版本、待批范围和批准后会做什么交给用户。批准前不改代码，不外写。这时整张单没有完成。
- **认可稿件不等于批准施工。** 只有事先约定“确认这版就开发”，确认稿件才同时放行施工。批准后稿件没变，就不重写、不重审。
- **只说先交稿、没说要确认时**，稿件交到后按原有施工许可继续，不再多等一次批准。
- **明确说写稿也要等批准时**，不写稿。
- **施工前评审材料先完成本地签收。** 原请求要求交付且所选作者声明前置时，在适用设计准入、独立对照后办理成文、适用检查和同版独审。微型按已核原话和可观察预期在动码前成文。用户明确允许独立施工时，已授权并且无需等待稿件的工作可先做，保留签收义务。工程外部条件或授权未满足时，已签收稿件仍可查询。
- **外写不挡施工。** 只有用户明确说“先归档再施工”，才等有效读回后开工，而且仍需要施工许可。

已有蓝图时，成果以正式设计为依据；微型任务以原话、改动对象和实际结果为依据，不会为了写稿补建蓝图或编造验收编号。多 CU 的父请求只交一份附带成果。缺少必需的设计时，只交稿的请求会报告缺口，不会自行开始设计或施工。

成果写在准备结果给出的 `publication.output_root` 下。直接办理按 `steps` 继续；已有 Goal 时回到原 Goal。完整命令见[直接办理](project-entry.md#直接办理取材与附带成果)。

#### 成果依据的指定与续办

用户可以在原话里直接点名参考文件，例如“参考 doc/req/a.png，但不能修改它”。Maison 按原话区分参考文件、修改目标和输出目标，不会把同一目录下没有点名的文件一起算进来。

外部材料由取材脚本按用途分开返回：正式需求进物化清单，工程辅助材料放 `material_sources`，只供成果写作和审读的原件放 `publication_sources`。只供成果使用的原件不会变成工程需求。

直接办理时外部材料缺失，用原请求重新取材：

```sh
npm --prefix framework/harness run check:component-blueprint -- --project-root "<宿主根>" --blueprint "<本单ID>" --request-file "<原请求路径>" --prepare-source --json
```

本地点名的文件丢失时，恢复原位置的文件，或让用户更正后继续。已有 Goal 时由原 Goal 续办。只有成果依据变化时，重核成果和审读，仍有效的工程结果保留。重取规则见[取材用途](../evolution/extension-protocol-v1.md#取材用途成果依据及换版)。

### 7.4 带资源的成果

主文件以外的位置用 `write_paths` 声明，并说明是制作文件、本地资源还是可以外写的资源。目录声明只表示“允许写在这里”，不表示目录里的文件都会交付或上传。

作者在同一次任务里可以写主文件、调用已启用的专业工具、打开生成结果核对，再修改。受管 DSH 作者使用 `extension_tool`；其他客户端按写作说明运行获准的本地命令；没有工具时，作者仍可以直接编辑获准的文件。工具成功只说明文件生成了，内容是否正确要看实际结果。

Maison 按声明和实物核对收件，不根据文件名或后缀猜用途。漏报、误报、缺编辑源和引用失效会一次交回给原作者，改对就能继续。越界写入直接拒收。目录里以前留下的文件不会被收走、删除或上传。

主文件引用了其他文件，或包含需要逐项核对的对象时，插件须提供 `describe` 说明这些关系。Maison 不会自己猜某种格式里的引用写法。

### 7.5 正式检查

作者可以随时用工具自查。需要固定检查最终稿时，插件提供 `check`，由宿主明确启用：

```text
/extension enable <插件ID> <检查绑定ID>
```

| 检查结果 | 怎么继续 |
|---|---|
| 合格 | 继续审读或签收。检查合格不代替审读 |
| 发现实际问题 | 连同位置和关闭条件交回原作者，改后重查 |
| 只缺证据 | 先补证据，不要求作者改对的内容 |
| 脚本出错、超时或结果无效 | 按运行故障处理，不算合格，也不算成果有问题 |
| 本单没有正式验收编号 | 跳过编号要求，其他适用检查照常做 |
| 规则本身有问题 | 作者说明依据，交有权处理规则的人 |

作者改过但问题没有减少时，按原有的无进展规则暂停，并保留现稿和具体问题。补齐一部分仍算进展，可以继续。字段见[收件纠错与正式检查](../evolution/extension-protocol-v1.md#收件纠错与正式检查)。

### 7.6 独立审读和问题交回

用户要求独立审读，或规则返回 `review_required: true` 时，由没有参与写作的独立读者审读。读者看当前成果、用户来源、正式依据、规则和审读说明，不看作者的自评。

| 读者结论 | 含义 |
|---|---|
| `ready` | 当前这一版通过。成果或依据变化后要重核 |
| `needs_owner` | 有具体问题，附位置和关闭条件 |
| `waiting` | 证据不够，写明缺什么。已有问题会同时交回 |

用户明确要求看实际效果时，只核对源文件不够，必须看到同一版的显示结果。文本模型不能声称看过图片。作者看过、工具执行成功或摘要一致，都不能代替独立读者实际查看。

问题按归属交回：

| 问题 | 谁处理 |
|---|---|
| 只是稿件写错 | 原作者 |
| 只缺读者需要的证据 | 能补证的人，补齐后由读者继续，不重写稿件 |
| 正式设计有误 | 设计责任方，按正式修订办理 |
| 实现有误 | 原工程单元；施工没批准时先保留，批准后再改 |
| 影响多个 CU 或公共契约 | 父请求 |

直接办理时，处理人用返回的 `feedback_invoke_id` 和实际依据提交答复，命令见[问题交回与续办](project-entry.md#附带成果问题交回与续办)。答复不等于问题关闭，还要由原读者或相应责任方核对。

### 7.7 授权、外写与恢复

外写必须同时满足四个条件：用户对这张单和这个目标给出授权，本地成果已签收，要求的审读仍有效，远端版本与已知基线一致，或平台已证实目标不存在。安装插件、启用外写绑定、规则要求必交，都不等于授权。

- 插件凭据只交给取材和外写进程，不进入作者材料、成果或回执。
- 用户可以点名随成果一起发送的附件。它们不必被主文件引用，但每一件都要有原件、用途和读回结果。
- 平台没有可靠的条件写时不外写，本地成果和归档待办保留。请插件适配方补上平台的条件写或等效保护。
- 结果未知时，先用原操作只读核对，不重新发送。部分成功时，只补已经确认没写的部分。用户只要求核实旧结果时，查清后也不补发。
- 远端被别人改过时停下来，说明当前版本，由用户决定是否覆盖。
- 用户撤回授权后不再新写。已发出的部分以读回为准，不能说成已经撤销。
- 归档完成后正文或附件又改了，不会自动重传，要用户再要求一次归档。旧回执也不能证明新稿已经外写。
- 用户只问归档结果时，只核原操作，不改稿。用户不许访问平台时，只按本地记录说明。

外写失败不影响已经有效的设计、本地成果和工程结果。载荷、回执和逐件状态见[外写、部分成功与读回](../evolution/extension-protocol-v1.md#外写部分成功与读回)。

### 7.8 查询当前状态

插件用稳定只读入口 `framework/harness/extension-read.cjs` 查询安装、设计、请求和交付状态，不要读取内部状态文件。它的查询种类见[稳定只读入口](../evolution/extension-protocol-v1.md#稳定只读入口)。

只问“这份成果还是审过的那一版吗”，也可以在宿主根运行：

```sh
npm --prefix framework/harness run --silent check:component-blueprint -- --project-root "<宿主工程绝对路径>" --request-file "<工程相对的原请求路径>" --publication-status --json
```

| 现场 | 结果 |
|---|---|
| 当前成果和审读依据都没变，其他义务已完成 | `review.current: true`，`complete: true` |
| 审过以后换了同名资源 | `review.verdict` 仍为 `ready`，`review.current: false` |
| 审过的版本没变，只缺外写回执 | `review.current: true`，`complete: false` |
| 还没审，或读者缺证、发现问题 | `review.current: false`，`verdict` 照实显示 |
| 本单不需要附带成果 | `required: false`，`complete: true`，`review.current: false` |

两种查询都只读本地原件，不会补写回执、派人或推进工作。查询结果也不能当作下一次外写的许可。

发布件内另附 [design-notes](samples/design-notes/)，演示设计前的作者知识和动作；[extension-m7-manifest.yaml](samples/extension-m7-manifest.yaml) 演示 MCP 材料与评审反馈声明。

---

## 8. 适配检查清单

在宣称"宿主已接入"之前，逐项验证：

- [ ] 物化清单通过 `--materialization` 校验（正例 PASS）
- [ ] 故意改一个 `source_sha256` → 校验 FAIL 且**同时报告声明值与实际值**
- [ ] 故意让同一 `item_id` 出现两份不同字节 → fail-closed，不是后写取胜
- [ ] 点名外部材料的请求在首次选路前实际完成取材。必需材料失败时报告责任与恢复条件，本地需求仍沿原入口
- [ ] 评审投影通过 `--projection` 校验（正例 PASS）
- [ ] 新需求实读 4+1 各视图与模型/接口/步骤/分支/验收子表，七问能由实际内容回答，图表关系与 CU 一致
- [ ] 两 CU 引用共享/专属目标时，各自实际继承的验收与 files 可核对，对象冲突没有被逐键拼接或隐藏
- [ ] readiness 的默认完整检查与文档声明集合分别报告；后续 spec/plan 实际消费同源 typed 内容，来源戳与规范化物化内容可核对
- [ ] 适用的 P0 真机 UI 关联来自真实 ui-spec，只补缺键且保留原验收预期；表达夹具不代替这项真实宿主证据
- [ ] 在投影里加一句 canonical 中不存在的设计结论 → 校验 FAIL
- [ ] 没有安装或启用插件，也没有明确要附带成果时，普通请求不写成果、不外写，工程照常完成
- [ ] 启用随包必需规则后，纯本地和带外部编号的请求都先判断一次是否必交；多 CU 和反复查询不重复判断
- [ ] 只取材、只查询、只核验、只设计、只预览、只交稿分别停在对应终点，不顺手施工或外写
- [ ] 施工待批时先收到正式稿、版本、待批范围和解除条件；批准前工程源码和测试没有改动，整单不报完成；批准后同版稿件不重写、不重审
- [ ] 只认可稿件、没有事先约定时，不会开始施工
- [ ] 主文件不是 Markdown 也能签收，例如一份 YAML；无须生成占位说明文件
- [ ] 用户点名的参考文件进入作者和读者的只读材料；没有点名的同级文件不会进入；原件丢失时如实报告缺口
- [ ] 只供成果使用的外部原件换版后，只重核成果；工程来源同时变化时，工程按原规则重核
- [ ] 作者能在同一任务内写文件、调用工具、查看和修改；越界输入或输出被拒绝
- [ ] 引用失效、缺件、误报和缺编辑源一次交回原作者；补齐一部分后，下次只报剩余问题；反复没有改善时暂停
- [ ] 正式检查默认关闭，启用后检查最终稿；脚本故障不算合格，也不算成果有问题
- [ ] 要求独立审读时，裸 `ready`、漏看对象或只核源的结论不能代替要求的实际查看；问题和缺证同时存在时一次交齐
- [ ] 只缺证据时保留现稿，补证后由读者继续；换版后重新核对
- [ ] 稿件问题、设计问题和工程问题分别回到有权处理的人；答复本身不关闭问题
- [ ] 没有本单授权时外写为零；部分成功只补确认没写的部分；结果未知时先核原操作；撤回授权后不新写
- [ ] 点名但未被引用的附件逐件读回；远端原有的其他附件保留
- [ ] 状态查询分别显示历史审读结论、当前是否适用、成果义务和整单完成，查询前后文件没有变化
- [ ] 反馈清单通过 `--feedback` 校验（正例 PASS）
- [ ] 去掉 `authority` 后仍标 `authoritative_ruling` → 校验 FAIL
- [ ] 把 `source_revision` 改成旧 revision → 校验 FAIL
- [ ] 合法授权裁决走完 reconciliation 后，产生的是**新** revision，旧 revision 字节未变

## 9. 验证命令速查

```bash
cd framework/harness

# 蓝图本体
npm run check:component-blueprint -- --project-root <root> --blueprint <id>

# 接缝 1
npm run check:component-blueprint -- --project-root <root> --blueprint <id> --materialization <path> --json

# 接缝 2
npm run check:component-blueprint -- --project-root <root> --blueprint <id> --projection <path> --json

# 接缝 3
npm run check:component-blueprint -- --project-root <root> --blueprint <id> --feedback <path> --json

# CU 与闭环
npm run check:change-unit      -- --project-root <root> --blueprint <id> --unit <cu-id>
npm run check:component-closure -- --project-root <root> --blueprint <id>
```

`--json` 输出含 `status`、`host_seam_modes`（本次评估了哪几条接缝）与 `issues[]`。

## 10. 常见错误

| 症状 | 真因 | 处理 |
|---|---|---|
| `materialization_source_unresolvable` | `source_ref` 用了绝对路径、项目外路径，或 `#fragment` 在文件里不存在 | 改成项目内相对路径；fragment 必须是文件内真实出现的文本 |
| `materialization_source_hash_mismatch` | 物化后又改了文件，hash 没重算 | 重算 hash；不要用 `source_revision` 顶替内容 hash |
| `materialization_authority_missing` | 只填了 `formality` 没填 `owner` | 两者都要——`owner` 是"谁负责"，`formality` 是"上游怎么分类" |
| `publication_projection_content_mismatch` | 相同来源和格式的评审投影正文不同 | 从 canonical 蓝图和 CU 重建 Maison 评审稿 |
| `publication_change_units_mismatch` / `publication_projection_format_stale` | CU 内容/集合或 renderer 格式变更 | 执行 --write-review，无需改 canonical revision |
| `publication_derived_from_mismatch` | 用了旧 revision 的投影，或手改了 frontmatter | 重新生成投影 |
| `review_feedback_authority_insufficient` | 评审系统只给了"同意/不同意"，没有 owner+role 或没有 rationale | 补齐；补不齐就老实标成 `opinion` |
| `review_feedback_stale_source_revision` | 评审是针对 revision N 做的，期间蓝图已到 N+1 | 反馈必须针对当前 revision；先重新评审，或让裁决方确认在新 revision 上仍成立 |
| `review_feedback_target_unresolvable` | `target_ref` 用了展示标题而不是稳定地址 | 从投影正文里取稳定 id（`view:…`、`view:…/node:…`、`relation:…`、`decision:…`、`contract:…`） |
| 蓝图校验报 `blueprint_evolution_impact_no_changed_view` | 所有视图都标了 `verified_unchanged` | 本次不构成演进——要么它其实不是正式需求，要么漏标了真正改动的视图 |
| 蓝图校验报 `blueprint_view_unchanged_masks_change` | 视图标了 `verified_unchanged`，里面却有节点声明了本次 delta | 把该视图改回 `changed`，或修正节点 |

---

## 11. 明确不在本文范围

本文不涉及任何内网敏感实现。内网编号的格式和关联规则、访问 token、URL、真实写入接口和平台权限机制由宿主维护。Maison 只传递外部编号，并核对本单交付证据。

组件库存接入沿 [组件资产 SSOT](../concepts/component-assets.md)：所有蓝图增加静态 optional component-assets Seam Card，changed development 的 UI 节点经五级选型 decision 接入原 CU design_refs。宿主只提供可选 index/catalog 输入，不另建 provider registry；无资产时按 UI 维度和 needed_by 如实保留 unknown/gap。

项目的 `architecture` 可以不配置：不配置时蓝图、目录和术语都不要求写层，`add_module` 只需名字和决策依据；`move_module`、`dependency_edge` 改的是架构规则，须先有完整约束。宿主若曾依赖框架代填的五层，升级后需自行写明，见 [MIGRATION](../../MIGRATION.md)。

development 节点的模块身份：3.1.0 起 `applicable` + `changed` 的 development 视图中每个节点都须填 `module`（module-catalog 模块，或本蓝图 `architecture_impact` 的 add_module / move_module / retire_module 决策声明的模块；`owner` 仍只表示责任方）。宿主在途蓝图升级后须补该字段，否则 P1 报 `blueprint_node_module_missing`（填了但不是获准模块报 `blueprint_node_module_unadmitted`）。CU 的可修改模块集合由 `touches` 指向节点的 `module` 派生，spec/plan 只投影。
