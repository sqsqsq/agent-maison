# workflow-tracks Specification

## Purpose
TBD - created by archiving change feature-track. Update Purpose after archive.
> 动态工作流 g1 已对齐目标规范；新协议的生产接线与验收由 P1–P7 分别完成。
> 本次规范修改不表示动态运行能力已上线，旧运行仍依出生协议兼容。

## Requirements
### Requirement: Feature phase track membership is explicit for lite

旧协议兼容读取中，workflow schema 1.1 中 `scope: feature` 的 phase 缺省 MUST 只属于 `["full"]`；lite 成员资格 MUST 显式标注 `tracks`。`scope: global` 的 phase 缺省对全 track 适用。

#### Scenario: fork workflow 新 phase 不漏入 lite
- **WHEN** 旧协议 fork workflow 新增未标注 `tracks` 的 feature phase
- **THEN** 该 phase 只出现在 full 链，lite 链不包含它

> **Enforced by:** `specs/workflow-schema.json`, `harness/workflow-loader.ts`

### Requirement: Per-track requires and auto_chain are explicit

仅在旧协议解析中，同一 phase 在不同 track 下依赖不同时 MUST 用 `requires_by_track` 声明；存在 lite-only phase 的 workflow MUST 显式声明 `auto_chain_by_track.lite`。C0 `resolvePhaseChain` MUST 只做链与 DAG/tracks 的一致性校验，MUST NOT 隐式推导。

#### Scenario: coding 分轨依赖
- **WHEN** 旧协议 spec-driven workflow 下 lite track 解析 coding 的依赖
- **THEN** 得到 `[change]`（来自 requires_by_track.lite）而非 `[plan]`

#### Scenario: 缺显式 lite 链即 FAIL
- **WHEN** 旧协议 workflow 含 `tracks: ["lite"]` 的 phase 但缺 `auto_chain_by_track.lite`
- **THEN** loader 校验 FAIL，拒绝加载

> **Enforced by:** `harness/workflow-loader.ts`, `harness/scripts/utils/runtime-policy.ts`

### Requirement: Schema version 1.1 with 1.0 compatibility

workflow-loader MUST 同时接受 `schema_version: "1.0"`（全量视作 full 单轨，分轨字段出现即 FAIL）与 `"1.1"`。

#### Scenario: 旧 workflow 零变化
- **WHEN** 消费者实例仍用 1.0 workflow
- **THEN** 加载行为与升级前逐一等值

> **Enforced by:** `harness/workflow-loader.ts`

### Requirement: New requests compose obligations instead of selecting tracks

新请求默认 MUST 使用 obligation-driven，并在蓝图前消费统一前门的七项事实与真实用户覆盖。特别简单 MUST 走直接修改，小型 MUST 经同协议短蓝图及原 request 完成适用工作，无 CU、独立设计质询和独立评审文件；中型、复杂及获准完整交付的 unknown MUST 进入同一完整设计准备，CU 边界待定。执行范围 MUST 根据原请求终点、未满足义务与有效事实确定；workflow 预设顺序 MUST NOT 自动成为全部必跑义务。新任务 MUST NOT 使用 change/exit 或恢复 lite/full 轨；fork/extension 未知职责 MUST 报 unknown 或缺口。项目级 Skill MUST 可在自身输入和授权满足时独立调用。

前门的 Q1 为是时 MUST 说明两种均遵守需求和既有约束的做法会改变的可观察用户结果或其它模块契约。提供相同用户行为、契约与可验结果的模块内局部选择 SHALL 计入现有「做法唯一」事实。明确要求重启读回时，候选做法 MUST 能满足该结果。四档预测及原依据 MUST 保留，自动预测 MUST NOT 为 CU 接收设定数量或因实际接受数量而改写。

#### Scenario: Equivalent full design under different predictions
- **WHEN** 已获准完整交付的请求具有相同设计与交付证据，而自动预测分别为中型、复杂或 unknown
- **THEN** MUST 沿同一完整设计、独立质询、候选接收与适用验证，接受数量由实际交付边界和明确用户约束决定

#### Scenario: Existing design supports a logic repair
- **WHEN** 正式需求已通过蓝图准入且验收/施工投影有效，仅需实现、审查和单元证据
- **THEN** 范围 MUST 可为 coding → review → ut，不补造 spec/plan/testing 或空报告

#### Scenario: Unknown extension obligation
- **WHEN** extension 声明无法解析的职责
- **THEN** 范围 MUST 保留 unknown 与责任方，MUST NOT 默认省略或自动执行未知阶段

> **Enforced by (planned P2/P6/P7):** `harness/scripts/utils/runtime-policy.ts`、
> `harness/workflow-loader.ts`、`workflows/obligation-driven.workflow.yaml`；旧 spec-driven 定义只供原出生协议兼容。

### Requirement: Workflow steps stay visible without per-step dispatch

workflow 的步骤名 MUST 用于让用户看到预计与实绩，MUST NOT 成为按步骤换冷会话、步骤之间冻结、签发或否决的依据。退役的只是这类轮派与关卡，工作步骤、独立结果和实际工具前提 MUST 保留。作者在蓝图交回时 MAY 附一段预计安排，它只作解释，MUST NOT 进入候选身份、授权、必做项或完成判定；缺省或与实际经过不一致都不派工、不停机。每次实际执行 MUST 落在被验需求或 CU 的 `<步骤>/reports/<执行>/`，需求首页 MUST 只从原件重建。

#### Scenario: The author changes order after new facts
- **WHEN** 作者预计先 UT 后实现，实际先改实现再补 UT
- **THEN** 首页 MUST 同时显示该预计段和两次真实执行原件，MUST NOT 因顺序不同而阻断或派工

#### Scenario: Only a named tool runs without a design
- **WHEN** 请求只发起专项工具、没有设计交回
- **THEN** 首页 MUST 显示本需求没有走设计，MUST NOT 伪造预计安排
