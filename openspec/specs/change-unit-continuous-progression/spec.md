# change-unit-continuous-progression Specification

## Purpose
定义 Change Unit 最小契约、蓝图设计切片消费、设计可施工门、Feature ID-only 施工映射、ready/blocker 派生、既有 Goal Mode 单并发连续推进与滚动重派生；不建立跨单元运行或完成权威。
> 动态工作流 g1 已对齐目标规范；新协议的生产接线与验收由 P1–P7 分别完成。
> 本次规范修改不表示动态运行能力已上线，旧运行仍依出生协议兼容。
## Requirements
### Requirement: Canonical Change Unit identity has one blueprint owner

凡归属复杂能力蓝图的 Change Unit MUST 使用 `change-unit@1` canonical YAML，唯一位置为该次演进工作区内的 `<features_dir>/<blueprint_id>/<change_unit_id>/change-unit.yaml`（`<features_dir>` 即 `paths.features_dir`，默认 `doc/features`，经既有配置解析；文件名固定为 `change-unit.yaml`，目录名即 `change_unit_id`）。该目录同时就是该 CU 派生 Feature 的施工目录，CU 契约与其 phase-scoped 施工产物同目录内聚。`blueprint_id` 与 `change_unit_id` MUST 是安全单路径段（`^[A-Za-z0-9][A-Za-z0-9._-]*$`，拒绝 `.`、`..` 与分隔符），`change_unit_id` MUST NOT 为保留名 `blueprint`；loader MUST 由 `(blueprint_id, change_unit_id)` 两个 identity 经 `paths.features_dir` 确定性解析精确路径，不接受调用方任意 path，不读取或回退已废止的 `blueprint/component/<component_id>/change-units/` 根路径，不扫描 legacy 目录，不新增全局 registry。按蓝图装载单元集合时只允许枚举**同一工作区**下含 `change-unit.yaml` 的子目录（跳过保留目录 `blueprint/`），按目录名稳定排序，且每个 YAML 根 `change_unit_id` MUST 等于其目录名；另一 `blueprint_id` 工作区的 CU MUST NOT 进入该集合。

根 `blueprint_id`/`change_unit_id` MUST 与 path 段一致，根 `component_id` MUST 与 owner 蓝图的 `component_id` 一致，并包含正整数 `revision`。`component_blueprint_ref` MUST 指向 `target.kind: blueprint`，其 `blueprint_id` MUST 等于根 `blueprint_id`，因此一个 CU MUST 只归属一份蓝图。`ChangeUnitRef` MUST 包含必填 `blueprint_id`、`component_id`、`change_unit_id`、正整数 `revision` 与 `artifact_sha256`；`component_id` 只做所有权与一致性核验，不充当路径键或 CLI 定位参数，CLI `check-change-unit` 与 Skill 命令以 `--blueprint <blueprint_id> --unit <change_unit_id>` 定位。根 `provenance` MUST 复用 P1 的 `source_kind/source_ref/source_revision?/observed_at/evidence_strength/extraction_method` 结构并指向正式蓝图/权威输入：`source_ref` MUST 是 owner blueprint canonical ref 或已由该 P1 blueprint 收录的来源；外部来源若声明 `authoritative`，MUST 位于 P1 authoritative provenance 覆盖下。Provider 身份不得冒充权威来源。根对象 MUST NOT 含可手改 `execution.feature_id`、`status`、`ready`、`completed`、P2 选择队列或 P3 closure 字段；蓝图 MUST NOT 反向登记 CU 运行状态。

P2 SHALL 以 `cu-` + `base64url(UTF-8(blueprint_id + "\0" + change_unit_id))` 派生唯一的**逻辑** Feature identity（events/receipt/reports/manifest 全框架引用的全局键），不接受 authored override；其**物理**施工目录是 `<features_dir>/<blueprint_id>/<change_unit_id>`，即 CU canonical YAML 所在目录。逻辑 identity 到物理路径 MUST 只经 `feature-artifact-layout` 规定的唯一 Feature 路径 SSOT 解析，P2 不得自行拼接。安全 identity 不含 NUL 且 base64url 可逆，因此不同 CU identity MUST NOT 复用同一 Feature；不同 `blueprint_id` 工作区允许使用相同 `change_unit_id`，其逻辑 identity 与物理路径均不冲突。以 `cu-` 开头但 payload 非法（不可解码、缺唯一 NUL、段非安全路径、re-derive 不等）的 identity MUST fail-closed，MUST NOT 回退为平铺 Feature。

CU 目录与 Feature 目录合一后，派生 Feature 绑定 MUST 按以下状态判定：目录只含 `change-unit.yaml` → `available`（CU 已立、未开工）；含 `change-unit.yaml` 与部分 phase-scoped 施工产物、尚无 `contracts.yaml` → `in_progress`（合法：spec 完成、plan 进行中、contracts 尚未形成）；含 `contracts.yaml` → 校验其中 `change_unit.change_unit_ref` 与本 CU identity，得 `matched` 或 `conflict`；工作区子目录含 Feature 施工产物但缺 `change-unit.yaml` → 孤儿 Feature，MUST fail-closed；无任何已知 Feature 标志的辅助目录 → 忽略。`conflict` 与孤儿状态下 identity gate MUST fail-closed，不得接管。

#### Scenario: Canonical CU resolves deterministically

- **WHEN** consumer 以 `blueprint_id=ledger-evolution`、`change_unit_id=cu-ledger-write` 装载 CU
- **THEN** loader 只读取 `<features_dir>/ledger-evolution/cu-ledger-write/change-unit.yaml`，并校验 path/YAML identity（blueprint_id、change_unit_id）、owner 蓝图 `component_id` 一致与唯一 blueprint owner

#### Scenario: Manual status ledger is rejected

- **WHEN** CU YAML 自报 `ready: true`、`status: done` 或 `component_closure: pass`
- **THEN** schema/validator 必须 fail-closed，且这些字段不得影响 ready、完成或 closure 结论

#### Scenario: Duplicate Feature identity cannot be authored

- **WHEN** 两个 CU 试图通过 `execution.feature_id` 指向同一 Feature，或派生 Feature 目录的 `contracts.yaml` 已绑定另一 CU 的 `change_unit_ref`
- **THEN** schema 拒绝 override 或 identity gate 报绑定冲突；不得让两个 CU 共享一份完成事实

#### Scenario: Same change_unit_id in two workspaces does not collide

- **WHEN** 工作区 `ledger-evolution` 与 `ledger-evolution-2` 各有一个 `change_unit_id=cu-ledger-write` 的 CU
- **THEN** 两者派生的逻辑 Feature identity 不同、物理目录不同，互不可见；枚举任一工作区的 CU 集合 MUST NOT 含另一工作区的单元

#### Scenario: Construction in progress without contracts is legal

- **WHEN** CU 目录含 `change-unit.yaml` 与 `spec/spec.md`，尚无 `contracts.yaml`
- **THEN** 绑定状态为 `in_progress`，loader/identity gate MUST NOT 报 conflict；该 CU 仍可被当前 Goal run 恢复

#### Scenario: Orphan Feature inside a workspace fails closed

- **WHEN** 工作区子目录含 phase-scoped 施工产物但缺 `change-unit.yaml`
- **THEN** 枚举与 identity gate MUST fail-closed 并定位该目录，不得把它当作平铺 Feature 或静默忽略

#### Scenario: Invalid cu- payload fails closed

- **WHEN** 某 Feature identity 以 `cu-` 开头但 base64url 不可解码、缺唯一 NUL 分隔、段含分隔符或 re-derive 结果不等
- **THEN** 路径解析 MUST 报错定位，不得回退为 `<features_dir>/<identity>` 平铺目录

#### Scenario: Retired CU root path is never consulted

- **WHEN** 仅存在旧根 `blueprint/component/<component_id>/change-units/<change_unit_id>.yaml` 而工作区 CU 缺失
- **THEN** loader MUST 报 canonical Change Unit 缺失，不回退、不扫描

> **Enforced by (P2 implementation):** `harness/schemas/change-unit.schema.json`, `harness/scripts/utils/change-unit-path.ts`, `harness/scripts/utils/change-unit-validator.ts`

### Requirement: Change Unit minimum contract proves an independent bounded transformation

CU MUST 声明非空 `purpose`、至少一个 `provides`、至少一个 `design_ref`、`touches` 及所有权、`preserved_invariants`、`target_predicates`、`verification_refs`、非空 `safe_intermediate_state` 和 `priority`。`preconditions`、`requires`、`blockers` 允许在语义确实不存在时为空；需要前置或 blocker 却以空数组绕过 MUST 阻塞。CU MUST 定义稳定 `predicate_id`/`provide_id`、相关 design refs 和验证义务，但 MUST NOT 在 Feature plan 产生前要求或编造文件、符号、测试落点。

单元 MUST 能解释独立合入后为何可构建、兼容、受控隐藏或可恢复，且每项 target predicate MUST 有本单元 provide 与 verification obligation。CU design gate 只裁决该定义是否可施工；具体文件/符号/测试映射由 Feature mapping gate 负责。无法形成安全中间态、必须依赖未来单元才可解释当前正确性的工作 MUST 合并或重新拆分，不得取得设计可施工或 completion 资格。

#### Scenario: Vertical unit has a safe intermediate state

- **WHEN** CU 包含一次可独立验证的账目写入主链，并声明写集 owner、不变量、目标谓词和恢复边界
- **THEN** validator 接受其有界变换契约，后续 design gate 仍须验证蓝图 refs 与施工投影

#### Scenario: Layer-only shell cannot stand alone

- **WHEN** CU 只创建无人消费的 Store/EventBus/接口，且把真实 consumer 与验证推迟到未来单元
- **THEN** safe-intermediate-state/target-predicate 门必须失败，不能因 YAML 字段齐全而放行

> **Enforced by (P2 implementation):** `harness/schemas/change-unit.schema.json`, `harness/scripts/utils/change-unit-validator.ts`, `harness/scripts/utils/change-unit-design-gate.ts`

### Requirement: Design refs resolve through the current canonical blueprint

`design_refs` MUST 统一使用 P1 `component_blueprint_ref`，可引用 blueprint、view/node、relation、flow、decision、contract；MUST NOT 新增 per-view refs 或复制蓝图正文。对于尚未完成 CU，owner ref 与所有 design refs 的 component、blueprint、revision、`source_fingerprint`、`artifact_sha256` MUST 完全一致并指向当前 canonical blueprint；每个 target MUST 经 P1 canonical schema/完整性门和 stable address index 真实解析。

尚未完成 CU 的蓝图 revision/source/artifact 任一不匹配、target 悬空、relation/decision/contract 不存在、或 hash 匹配但蓝图结构非法时，CU MUST 标为 stale/invalid 并退出 ready set。已完成 CU 保留原始 binding，并按 Reconciliation requirement 对当前稳定 target 做“整体 carry-forward 或不满足依赖”的派生；P2 MUST 自行重派生，不要求 P1 修改 ready set。

#### Scenario: Mixed blueprint revisions are rejected

- **WHEN** 尚未完成 CU 的 owner ref 指向 blueprint revision 3，但某个 flow design ref 仍绑定 revision 2
- **THEN** design gate 必须报告 stale identity mismatch，不得解析到“同名”当前 flow 后继续

#### Scenario: A dangling decision ref blocks execution

- **WHEN** design ref 指向 `decision:not-real`，当前 canonical blueprint 没有该稳定对象
- **THEN** CU 不得进入 Feature spec/plan/Goal Mode，错误必须定位该 ref

> **Enforced by (P2 implementation):** `harness/scripts/utils/component-blueprint-path.ts`, `harness/scripts/utils/blueprint-addressing.ts`, `harness/scripts/utils/change-unit-design-gate.ts`

### Requirement: Design constructability is derived from the current delta closure

设计可施工门 SHALL 从 CU target predicates、touches 和 design roots 结合蓝图 stable address index/cross-view/runtime links 派生当前 delta 的必需引用闭包，不接受 `design_ready: true` 自报。每个 touches 写集 MUST 映射到 development owner/node；每个被改变节点的 design basis relation/decision/contract、相关关键 scenario 步骤、适用视图和因 delta 改变的跨视图关系 MUST 在闭包中可解析。

当前闭包内 unknown、open decision、blocker、无权威依据决定或未准入外部契约 MUST 阻塞；闭包外远期 CU 的 open decision 在具有 owner/needed-by 时 MUST NOT 阻塞当前 CU。施工发现足以推翻蓝图的新事实 MUST 返回 blueprint reconciliation，不得由 Feature plan 首次发明部件级模型、主链或外部契约。

#### Scenario: Omitted changed cross-view relation blocks

- **WHEN** CU touches 的 development node 改变某 runtime flow owner，但 design refs 未包含蓝图已声明的对应 cross-view relation
- **THEN** derived closure 必须报告缺失关系，不能用“其它视图无关”自报绕过

#### Scenario: A future decision does not block the current slice

- **WHEN** 蓝图存在一个仅供远期报表 CU 的 open decision，具备 owner/needed-by，且不在当前 CU 的引用闭包
- **THEN** 当前 CU 可在其它门均通过时进入 ready set，该远期决定仍原样保留

> **Enforced by (P2 implementation):** `harness/scripts/utils/change-unit-design-gate.ts`, `harness/scripts/utils/blueprint-cross-view.ts`, `harness/scripts/utils/runtime-data-flow-check.ts`

### Requirement: Feature artifacts bind the exact Change Unit revision

归属 CU 的派生 Feature MUST 在机器施工契约中携带 `change_unit_ref`，至少包含 `artifact: change-unit@1`、`blueprint_id`、`component_id`、`change_unit_id`、正整数 revision 与 CU canonical YAML 原始字节 `artifact_sha256`。`contracts.yaml.change_unit` MUST 只按 canonical CU 的稳定 ID 保存施工映射：每个 `predicate_id`/`provide_id` 映射到真实 implementation/test refs，每个完整 `design_ref` 映射到 implementation/verification refs。Feature MUST NOT 复制或重新定义 CU purpose、predicate/provide 描述、verification obligation，也不得映射 canonical CU 中不存在的 ID。

适用的验收内容 SHALL 以引用方式解释 purpose、用户可见语义和目标谓词；需要补充设计时 `plan.md` SHALL 精确展开当前 delta。已有获准切片可提供完整施工投影时 MUST NOT 强制重跑 spec/plan 或生成占位文件，但上述 `contracts.yaml.change_unit` 机器映射 MUST 保持完整。CU design gate 负责 predicate/provide/design-ref/验证义务是否形成可施工设计；Feature mapping gate MUST 独立验证 canonical CU 中每个 required ID 都有具体文件/符号/测试落点且没有未知 ID。Feature 产物不得复制完整 review summary、全部 design views、全量 decisions/flows 或把 `contracts.yaml` 升级为第二蓝图。CU/派生 Feature/Goal Mode identity MUST 一致；CU revision/hash 变化后，旧 Feature mapping 即 stale。

#### Scenario: Feature projection is bound and minimal

- **WHEN** plan 阶段为 `cu-ledger-write` 生成施工产物
- **THEN** contracts 的 ID-only mappings 可精确追到 canonical CU 定义和真实文件/符号/测试，plan 解释当前 delta，且产物不复制 CU 定义或整份蓝图

#### Scenario: Feature cannot redefine a predicate

- **WHEN** contracts 为已有 `predicate_id` 复制一份不同描述，或映射一个 canonical CU 不存在的 predicate
- **THEN** Feature mapping gate 必须失败；修改定义只能发布新的 CU revision

#### Scenario: Old feature artifacts cannot satisfy a revised CU

- **WHEN** CU YAML 升至 revision 2 并改变字节 hash，而 Feature contracts/completion 仍绑定 revision 1
- **THEN** P2 必须把施工投影判为 stale，旧完成事实保留但不得满足 revision 2

> **Enforced by (P2 implementation):** `specs/artifact-schemas/contracts.schema.yaml`, `specs/artifact-schemas/use-cases.schema.yaml`, `harness/scripts/utils/change-unit-feature-projection.ts`, `harness/scripts/check-plan.ts`

### Requirement: Runtime flow construction projection preserves conditional closure

CU MUST 只保存 P1 runtime flow/design 的稳定 refs，不得新增或复制 `runtime_flow_slices`、trigger、mutation、publication、subscription、consumer 等运行时细节。Feature 施工阶段 SHALL 继续以既有 `contracts.state_management` 作为运行时事实唯一权威，并通过 `design_ref_mappings` 将其 owner、文件/符号和测试追到 P1 flow/node/relation/decision/contract 地址；use-case、plan 或 DAG 不得反向重定义这些事实。

对 CU-bound Feature，`use-cases.yaml` 的必需性 MUST 从 canonical CU/蓝图 refs、acceptance 与 `contracts.state_management` 机械派生，不接受 authored `required` boolean。存在任一事实即为必需：两个及以上有序用户/系统/外部步骤；失败、重试、恢复或补偿分支；同一状态有两个及以上消费者；生命周期、后台、定时或外部触发要求重建、恢复或新鲜度调和。`dag_required` MUST 独立从 unit/both 验证事实派生：目标跨至少两个有序实现/边界步骤、含分支/恢复/补偿，或运行时传播涉及多个 consumer 时，必须生成并链接对应 use-case/branch 的 ephemeral flow DAG；简单单步路径可继续使用直接 UT tags/AC coverage。

只读/首次加载 flow MUST NOT 为过门禁伪造 mutation/publication/subscription；一旦 `contracts.state_management` 声明 mutation，传播必须闭合到受影响 consumer；一旦声明 subscription，必须有当前快照/replay 与 cleanup；后台/外部写入必须有持久化和恢复裁决。

首次建立或重构共享运行时主链的 CU MUST 同时包含权威来源/持久化、状态 owner、发布或失效语义、至少一个真实 consumer 与可执行验证，不得拆出无消费者的空 Store/EventBus 横向单元。

#### Scenario: Read-only initial load stays honest

- **WHEN** 当前 CU 只实现首次加载与只读展示，蓝图 flow 没有 mutation 或 subscription
- **THEN** `contracts.state_management` 只需证明 load/owner/consumer/failure，不得制造虚假写入和订阅；若同时无多步/分支/共享/lifecycle 事实，use-case/DAG 可省略

#### Scenario: Publication without an affected consumer blocks

- **WHEN** CU 投影了 mutation 和新 publication，但没有任何受影响 consumer 订阅、失效重查或其它可追溯传播路径
- **THEN** runtime construction gate 必须失败并定位 orphan publication/consumer 链

#### Scenario: Recovery facts mechanically require use-case and DAG

- **WHEN** unit/both 目标含跨两个实现步骤的后台恢复分支
- **THEN** use-case 与 ephemeral DAG 均为 BLOCKER 级必需，并链接该恢复 branch；作者不能用 `required: false` 降级

> **Enforced by (P2 implementation):** `specs/artifact-schemas/contracts.schema.yaml`, `harness/scripts/utils/types.ts`, `harness/scripts/utils/spec-loader.ts`, `harness/scripts/utils/change-unit-feature-projection.ts`, `harness/scripts/check-plan.ts`, `harness/scripts/check-ut.ts`

### Requirement: Requires, provides, and blockers are explicit construction facts

首版每个 `provides[]` 项 MUST 有部件内稳定 `provide_id`；每个 `requires[]` 项 MUST 显式声明精确 `provide_id` 与 `from_change_unit_id`。匹配 MUST 是同一 `blueprint_id` 工作区内的精确 identity 对账：`from_change_unit_id` 只在当前工作区的 canonical CU 集合中解析，另一 `blueprint_id` 工作区（含同一 `component_id` 的前次演进）的 CU 与其 provides MUST NOT 满足本工作区任何 requires；不得按名称相似、priority、实际执行顺序、plan `goal_requires` 或 capability seam 依赖推导。新演进依赖前次演进成果的唯一合法通道是 P1 discovery 从当前代码与归位真源重新发现当前态（总纲 §5.3）。

`blockers[]` MUST 包含 id、影响门槛、owner、原因、解除条件和 source refs；机器可观测解除条件 MUST 有 probe，只有真正需要人类判断/授权的 blocker 才允许没有 probe。`file_exists` probe MUST 使用通过既有 project-relative path 校验的工程内引用，工程外路径不得解除 blocker。blocker 的活动性 MUST 从 probe/权威事实重算，不接受 `resolved: true` 或手工 done 台账。

#### Scenario: Exact provider completion satisfies a require

- **WHEN** B requires A 的 `provide_id=ledger-storage@1`，A 声明同一 provide、A 的派生 Feature completion 经权威入口为 VALID，且 A 的全部历史 design target 在当前蓝图仍可解析并获准
- **THEN** B 的该施工前置满足；临时执行顺序、同名字段和未通过全量 target 重校验的历史 provide 不参与满足判断

#### Scenario: Dependency namespaces cannot cross-match

- **WHEN** CU require 只在 plan `goal_provides` 或 Maison provider seam 中出现，而没有显式 CU provider
- **THEN** require 保持未满足并阻塞，工具不得把三个命名空间合成一张图

> **Enforced by (P2 implementation):** `harness/scripts/utils/change-unit-dependencies.ts`, `harness/scripts/utils/change-unit-blockers.ts`, `harness/scripts/utils/change-unit-validator.ts`

### Requirement: Completion observation distinguishes absence from stale or invalid evidence

CU completion SHALL 先从 CU identity 派生 Feature identity，再独立验证真实 Goal run 的冻结执行范围、出生绑定与当前 CU 目标覆盖，解析 expected completion；MUST NOT 信任 completion artifact 自报的范围或按当前 workflow/track 重算新协议 expected chain。旧出生协议才沿既有 `resolveWorkflowSpec()`、`resolveFeatureTrack(loadFeatureTrackDecl())`、`featurePhasesFromWorkflow()` 兼容路径解析。

P2 adapter SHALL 从唯一完成评估入口 `assessFeature` 投影 `ABSENT|VALID|INCOMPLETE|INVALID`，但不持久化该结果。评估入口给出记录三态（`absent` / `ok` / `broken`）与逐义务 `covered|uncovered`：没有 completion projection，且既有 reducer/`run_end` 权威事实未表明成功跨过 completion 生成边界时，observation MUST 为 `ABSENT/not_completed`，覆盖从未启动、active、failed、paused 或 awaiting-human；若权威终局事实已声称完成但 projection/original 缺失，或记录为 `broken`（凭证不可信），observation MUST 为 `INVALID`；记录 `ok` 且 `complete` 时为 `VALID`；记录 `ok` 但存在 uncovered 义务或 blocking 世界事实时为 `INCOMPLETE`，并原样附 uncovered 清单（义务、责任阶段、`binding|evidence|result|unknown` 类别与原因）。输入过期（绑定 stale、复用证据失效、Feature↔CU 精确绑定失配）只表现为 uncovered 义务，MUST NOT 判成 `INVALID`。projection 存在时，P2 MUST 以独立验证的 expected scope（旧协议为 chain/track）调用评估入口，不另跑第二道投影门。

#### Scenario: Never-run Feature is absent, not corrupt

- **WHEN** a derived Feature has no run and no completion projection
- **THEN** completion observation is `ABSENT/not_completed`, so the CU may be considered for ready derivation if all other gates pass

#### Scenario: Valid completion uses independently verified scope

- **WHEN** a completion is valid for the real run's independently verified frozen scope and current CU target coverage
- **THEN** the adapter reports `VALID` only after `assessFeature` finds the record `ok` and every required obligation `covered` under those independently derived expectations

#### Scenario: Tampered or missing completed evidence is invalid

- **WHEN** a completion projection is tampered, or an authoritative terminal run claims completion but the required projection/original is missing
- **THEN** the adapter reports `INVALID`, not `ABSENT`, and the provider CU cannot satisfy downstream requires

#### Scenario: Changed inputs make obligations uncovered, not invalid

- **WHEN** a completed CU's blueprint pointers were bumped in place, or its acceptance input changed, while the completion record itself is intact
- **THEN** the adapter reports `INCOMPLETE` with the affected obligations `uncovered` (for example the plan obligation as `binding` when `contracts.yaml` `change_unit_ref` no longer matches the canonical CU), not `INVALID`

> **Enforced by (P2 implementation):** `harness/workflow-loader.ts`, `harness/scripts/utils/feature-track.ts`, `harness/scripts/utils/runtime-policy.ts`, `harness/scripts/utils/phase-transition-policy.ts`, `harness/scripts/utils/feature-assessment.ts`, `harness/scripts/utils/verify-feature-completion.ts`, `harness/scripts/utils/change-unit-completion.ts`

### Requirement: Ready set is derived from blueprint, blockers, and authoritative completion

P2 SHALL 每次从有效 CU artifacts、当前 blueprint identity、design gate、blocker probes、派生 Feature 的现有 Goal Mode run 状态与四态 completion observation 重建 gate-specific ready set。execution-ready CU MUST 绑定当前 blueprint revision、设计可施工、全部 requires 已由 `VALID` 且对当前蓝图仍有效的 provider CU 满足、无 design/execution blocker、且同一 `blueprint_id` 工作区没有应优先恢复的 active Goal run。`ABSENT` 表示首次/继续执行候选；`INCOMPLETE` 表示完成后修正候选，合法重执行范围只取评估入口给出的 uncovered 义务及其责任阶段；`INVALID` 表示证据完整性故障并阻塞，三者 MUST NOT 混成同一原因。

ready set MUST 只表示当前可选择，可以含多个单元，但 MUST NOT 表示并发授权。派生结果、报告或缓存 MUST 可删除后重建；provider 退出、蓝图/CU hash 变化或完成事实变化时 MUST stale 并重新派生。文件存在、Markdown 结论、CU 自报或未经验证的 completion MUST NOT 放行。

#### Scenario: Fake ready and fake done do not pass

- **WHEN** CU 自报 ready，或 Feature 目录存在 `feature-completion.json` 但评估入口判为 INCOMPLETE/INVALID
- **THEN** 该 CU 不得被视为完成或 ready，结果必须给出对应权威失败原因

#### Scenario: Multiple candidates remain a set

- **WHEN** 两个 CU 都满足 execution 前置且互无严格依赖
- **THEN** 两者都出现在 ready set；selector 最终只选择一个，且不得回写虚假依赖边

> **Enforced by (P2 implementation):** `harness/scripts/utils/change-unit-ready-set.ts`, `harness/scripts/utils/verify-feature-completion.ts`, `harness/scripts/utils/goal-progress.ts`

### Requirement: Execution-precedence cycles and silent stalls fail closed

由 `requires.from_change_unit_id` 派生的 execution-precedence 投影 MUST 无环。P2 SHALL 对该有向投影做确定性 cycle/SCC 检测，报告环成员和边，并阻止环内单元取得 ready；MUST NOT 对冲突、组合验证或描述性关系的概念并集误做同一环检。修复必须路由为冻结契约/可信 seed 或 fake、协调、合并/重拆 CU，不得靠写死执行顺序掩盖循环。

每个未完成目标 MUST 能追到 ready CU 或带 owner、门槛、解除条件和来源的合法 blocker。存在未完成目标但无 active run、无 ready CU、无合法 blocker时，P2 MUST 报 `silent_progress_stall`，不得把空集合解释为完成或进入 P3。

#### Scenario: Circular requires are rejected

- **WHEN** A requires B 的 provide，同时 B requires A 的 provide
- **THEN** execution-precedence 检测必须报告 A/B 环并不给任一 ready 资格

#### Scenario: Empty ready set is not completion

- **WHEN** 所有 CU 均未完成、ready set 为空且没有合法 blocker
- **THEN** P2 必须报告静默停滞，不得宣称 component ready/closed

> **Enforced by (P2 implementation):** `harness/scripts/utils/change-unit-dependencies.ts`, `harness/scripts/utils/change-unit-ready-set.ts`

### Requirement: Selection is deterministic and first-version execution is single-concurrency

首版 selector SHALL 按较小整数 `priority` 优先、再按 `change_unit_id` Unicode code-point 升序稳定选择；priority 仅是选择提示，MUST NOT 推导或回写依赖。一次 progression 决策最多选择一个 CU；存在 active/awaiting-resume Goal run 时 MUST 返回 resume/wait，不启动另一个 CU。

P2 不提供多 writer/distributed lock 保证，不新增锁或常驻 scheduler。只有真实宿主证明并发收益且写集、迁移、共享环境、契约和恢复风险可控后，才能另行立项增加实际并发。

#### Scenario: Stable tie-break selects one

- **WHEN** ready set 含同 priority 的 `cu-b` 与 `cu-a`
- **THEN** selector 只选择 `cu-a`，`cu-b` 保持 ready，结果不生成 `cu-a -> cu-b` 关系

#### Scenario: Active Goal run prevents a second launch

- **WHEN** 当前部件任一 CU 已有未终局 Goal Mode run
- **THEN** progression 返回该 run 的恢复/等待动作，不调用另一 Feature

> **Enforced by (P2 implementation):** `harness/scripts/utils/change-unit-selection.ts`, `harness/scripts/utils/change-unit-progress-loop.ts`

### Requirement: Thin progression reuses Goal Mode facts and recovery

薄推进循环 MUST 只做“读取事实→派生→选择一个→调用既有 Goal Mode→重新读取”。选中 CU 的派生 Feature identity MUST 与 Goal manifest/Feature artifacts 一致；传给 Goal Mode 的 requirement MUST 绑定 canonical CU path/ref/hash，并要求 phase 读取正式 CU 与蓝图，而不是复制其正文。

单元完成 MUST 只认评估入口 `assessFeature().complete`（其中已含与当前 `change_unit_ref` 一致的施工契约核对）；失败、暂停、待人工、resume、retry 和 Feature 内 backtrack MUST 继续由既有 Goal Mode events/reducer/receipt/evidence 负责。循环中断后 MUST 可通过重读这些事实恢复，不得创建跨单元 checkpoint/ledger 或直接写 completion。

caller 返回 `completed` 后，薄循环 MUST 立即重读当前 CU completion；若结果不是 `VALID`，MUST 以 no-progress blocker 停止，且 MUST NOT 再次选择同一 CU。caller 返回值本身不得充当完成事实。

#### Scenario: Three dependent units progress continuously

- **WHEN** fixture 有 A→B→C 三个合法 CU，fake Goal Mode 每次为选中 Feature 产生可验证 completion
- **THEN** 薄循环依次派生并调用 A、B、C，每次只启动一个，且三次完成均由既有验证入口确认

#### Scenario: Failed unit stops the outer loop

- **WHEN** Goal Mode 对当前 CU 返回失败、暂停或 awaiting-human 且无 VALID completion
- **THEN** P2 停止选择新 CU，返回同一 run 的恢复/阻塞信息，不把失败投影成 provides 已满足

#### Scenario: Completed return without completion fact makes no progress

- **WHEN** caller 返回 `completed`，但重读后当前 CU completion 仍为 ABSENT、INCOMPLETE 或 INVALID
- **THEN** P2 立即返回 no-progress blocker，只调用该 CU 一次，不循环重启同一 Feature

> **Enforced by (P2 implementation):** `harness/scripts/utils/change-unit-progress-loop.ts`, `harness/scripts/goal-runner.ts`, `harness/scripts/utils/verify-feature-completion.ts`

### Requirement: Reconciliation re-resolves stable targets without a semantic diff engine

蓝图 revision、`source_fingerprint` 或 `artifact_sha256` 变化时，CU 的旧 blueprint binding/design gate/ready projection MUST stale；CU revision/hash 变化时，旧 Feature projection MUST stale。下游 SHALL 从新 identity 自行重新派生，P1 MUST NOT 创建、修改或移除 P2 ready set。

CU 身份规则 SHALL 区分未完成内容修订、仅指针调和与完成后新工作；普通再接受 MUST 继续拒绝已有路径，不是通用 upsert：

| 变化 | 处置 |
|---|---|
| 补证据、机械修复、验收/文案/蓝图输入变化，契约字段不变 | 同一 CU；评估入口给出的 uncovered 义务由 successor 按责任阶段补齐 |
| 蓝图升 admitted revision，且 carry-forward 通过 | 原位升版：三处身份指针（`component_blueprint_ref`、`design_refs[]`、`touches[].design_ref`）的 revision / `source_fingerprint` / `artifact_sha256` 改为当前蓝图值，CU `revision + 1`，`change_unit_id` 与契约字段不变 |
| carry-forward 失败 | 不升版；历史 provides 不满足依赖，路由 `reconcile_blueprint` 回 P1 调和或新建 CU |
| 同一未完成交付的未退役 CU，且无运行或运行已停住，修订职责/谓词/范围/设计引用 | consumer 内容修订入口保留 ID、Feature 和目录，框架 revision +1；运行中/锁竞争 busy，不写 |
| 曾完成现为 INCOMPLETE，仅补原义务证据或修正原实现 | 原同 Feature successor/责任恢复，保留完成事实，不改旧契约 |
| 完成后新增交付，或拆分/合并/归属迁移 | 新 change_unit_id，适用时以精确 supersedes 引用旧 CU；退役前身原字节保留 |

carry-forward SHALL 以历史 refs 的每个稳定 target `kind/id/view_id?` 构造当前 blueprint ref，并只复用当前 P1 resolver/admission：仅当全部 target 在当前有效蓝图中仍可解析且仍获准、无 unknown/open decision/blocker 时通过，整个 CU 的历史 provides 才 carry forward；carry-forward 只在同一 `blueprint_id` 内跨 revision 生效，另一 `blueprint_id` 工作区的历史 CU MUST NOT 参与任何 carry-forward 或依赖满足。任一 target 缺失、因替换而原 ID 不再解析、当前 disposition 为 unknown/open decision/blocker，或蓝图/相关设计未准入时，历史 provides MUST NOT 满足依赖，未来 CU MUST 阻塞并回到 P1 调和。

原位升版 MUST 只由唯一 consumer writer（设计准备段，在派生 readiness 前）执行：三处指针身份本就不一致的 CU 属契约变化，MUST 跳过；待写 CU MUST 先过 canonical 全量校验，任一失败整批不落盘；结果（升版与跳过及原因）MUST 对调用方可见，重复执行 MUST 无变化。精确引用解析器 MUST NOT 为此放宽。原位升版后 Feature 的 `change_unit_ref` 与 CU 不再一致，评估入口 SHALL 把它判为 plan 义务 uncovered（binding），由 successor 只补 uncovered 义务的责任阶段。已完成 CU 的 Goal Mode events/receipt/evidence/completion MUST 保留，MUST NOT 因重新规划改回 pending。

首期判定 MUST 是全有或全无的地址/准入重校验，不得假设 P1 存在 semantic diff、`invalidates` 或 decision-flip 引擎，也不得新增此类 registry/ledger。结果 MUST 可从正式产物和当前蓝图重建。`revises` 仅供旧数据读取，MUST NOT 再生成，也不承载任何行为。P2 MUST NOT 创建或修改 P3 closure 状态。

#### Scenario: Every historical target still resolves and remains admitted

- **WHEN** 蓝图升 revision 后，已完成 CU 的全部历史 target ID 在当前有效蓝图仍可解析且仍获准
- **THEN** 该 CU 的 provides 可整体 carry forward，同时保留完成事实

#### Scenario: Blueprint bump with every target resolving re-points the completed CU in place

- **WHEN** 蓝图升 admitted revision，已完成 CU 的全部 target 仍解析且获准，契约字段未变
- **THEN** 设计准备段把该 CU 三处指针原位升到当前蓝图、revision 加一、`change_unit_id` 不变；评估入口判 plan 义务 uncovered，successor 只补 uncovered 义务，不新建 CU、不重走全链

#### Scenario: Unfinished content revision preserves the change unit identity

- **WHEN** 同一未完成活动 CU 无运行或运行已停住，以旧精确 ChangeUnitRef 提交合法内容修订
- **THEN** consumer SHALL 在锁内重读完成/run/退役事实及引用，复用 schema、provenance、设计/角色/授权和依赖检查，经原子事务保留 ID/Feature/目录并 revision +1；无变化不增版，旧 ref 竞争或批次失败不写
- **AND** 旧业务产物 SHALL 保持原字节，停住 run SHALL 沿现有 cu:feature-binding 或合同 binding 缺口回 plan 更新映射/范围，保留出生 manifest、历史和累计预算，不手填最终结果

#### Scenario: Historical completion cannot be treated as unfinished

- **WHEN** CU 曾形成可信完成事实但当前 INCOMPLETE，成功终局缺投影，Feature completion 原件存在但投影缺失，或 completion/run 记录 broken/corrupt
- **THEN** 内容修订资格 MUST NOT 仅以 state 非 VALID 或文件缺失判定；原义务补证据走既有恢复，完成后新契约走新 CU，退役前身不得覆写

#### Scenario: Running revision and changed provide promises stay bounded

- **WHEN** CU 运行中，或修订改变了被消费者引用的提供承诺
- **THEN** 运行中内容修订 MUST 返回 busy 且保持原字节；提供承诺变更 MUST 同批对齐受影响消费者或显式新 provide_id，MUST NOT 让旧 VALID 证明新承诺，也 MUST NOT 增加 provide 版本注册表

#### Scenario: Missing or unresolved historical target returns to P1

- **WHEN** 任一历史 target ID 缺失/被替换，或当前对象为 unknown、open decision、blocker 或未准入
- **THEN** 该 CU 不升版、字节不变，结果列出跳过原因；其 provides 不满足未来依赖，相关推进阻塞并请求 P1 调和；P2 不猜测语义等价

> **Enforced by (P2 implementation):** `harness/scripts/utils/change-unit-reconciliation.ts`, `harness/scripts/utils/change-unit-design-preparation.ts`, `harness/scripts/utils/change-unit-ready-set.ts`, `harness/scripts/utils/component-blueprint-path.ts`

### Requirement: First host evolution seam lands as one vertical Change Unit

P2 MUST apply host evolution seam rules only when the resolved P1 decision has `kind=evolution_candidate`, `status=decided_with_authority` and `human_decision=establish_seam`. A `keep_direct` candidate or ordinary decision MUST use ordinary CU constructability and exact dependency rules and MUST NOT be forced through contract/provider/consumer seam roles.

当 CU 首次落实明确获批的宿主演进接缝 decision 时，同一 CU MUST 覆盖稳定契约、首个真实 Provider、真实 Consumer 与契约测试，且具备真实 target predicates、touches 与 verification refs；空接口横向 CU MUST 被拒绝。后续 Provider MAY 是独立 CU，但 MUST 继续引用该权威 decision，并以精确 `requires.from_change_unit_id + provide_id` 消费已落地稳定契约。前置 CU MUST 引用同一 `human_decision=establish_seam` 的 evolution decision，且该 `provide_id` MUST 由其 contract predicate 单独绑定；被所有 predicates 共用的整单元 outcome 不得冒充稳定契约。P2 MUST NOT 以 priority、Consumer/Provider 描述字符串或仅有 `kind=evolution_candidate` 推断 Provider 演进顺序；若契约或 Consumer 必须变化，该 delta MUST 由当前获准 design/decision refs 明示，否则先触发蓝图调和、契约版本化或迁移裁决。

#### Scenario: First seam slice is complete

- **WHEN** 蓝图以 `human_decision=establish_seam` 批准把记账来源作为接缝且当前尚未落地
- **THEN** 首个 CU 同时施工 contract、首个真实来源 Provider、实际记账 Consumer 和 contract test，不能只提交 interface/factory

#### Scenario: Provider evolution is not inferred from prose or priority

- **WHEN** 两个 Provider CU 的 priority 或 Consumer 描述字符串暗示先后，但没有明确建缝 decision ref 与精确 contract require/provide 关系
- **THEN** P2 不得推断 Provider 演进；只有 `human_decision=establish_seam`、明确依赖和当前获准 design refs 参与接缝施工与调和裁决

#### Scenario: Keep-direct candidate follows ordinary construction

- **WHEN** CU 引用一个合法 `kind=evolution_candidate`、`human_decision=keep_direct` 的 decision
- **THEN** P2 MUST NOT 要求 contract/provider/consumer 纵切或后续 Provider seam dependency，只执行普通 design gate 与 exact dependency 校验

> **Enforced by (P2 implementation):** `harness/scripts/utils/change-unit-evolution-seam.ts`, `harness/scripts/utils/change-unit-design-gate.ts`, `harness/scripts/check-review.ts`

### Requirement: P2 capability seams have explicit provider lifecycle contracts

P2 稳定内核 MUST 只依赖以下 capability seams；首期每个 seam 只接一个静态内置 Provider，不建立动态 loader、registry 或插件包。Seam Card 如下：

| 接缝 | Definition | Consumer | Provider | required/optional | 缺失行为 | 替换、退出与冲突 | 权威、来源与冲突规则 |
|---|---|---|---|---|---|---|---|
| CU decomposition | 输入已准入 blueprint 与近期目标，只输出内存/临时报告中的候选；consumer 校验 schema、设计闭包、provenance 与来源权威后才写 canonical CU | P2 Skill/设计者 | 内置纵切拆分策略 | optional | 不自动拆分；人工/Agent 可直接提交候选并走同一 consumer validator，不得把缺失当已拆分 | 替换只影响未接受候选；退出清理候选/临时报告，不删除已接受 canonical CU；同一请求多 Provider 冲突即失败 | 蓝图/权威事实是来源，canonical CU provenance 复用 P1 结构；Provider 只可记入 extraction method，不得自称权威或直接写 canonical/完成事实 |
| Relation and ready analysis | 输入合法 CU、当前蓝图 identity、blocker probes 与既有 Goal Mode 完成事实，输出 dependencies/ready/blocker 派生 | progression core | 内置 exact requires/provides analyzer | required | 自动推进形成带 owner/解除条件 blocker，不自报 ready | 替换后所有派生结果失效重算；退出不删除 CU/完成事实；重复权威 analyzer fail-closed | CU/蓝图/Goal Mode facts 分别保持权威；analyzer 不写回任何真源，不跨三个依赖命名空间匹配 |
| Candidate selection | 输入 ready set，输出最多一个 selected 及解释 | thin progression loop | 内置 priority + stable id selector | required（自动推进） | ready set 可展示，但自动启动阻塞，不随机选择 | 替换只改变未来选择，不改依赖或历史；退出清理派生建议；重复权威 selector fail-closed | ready set 是 analyzer 派生；priority 来自 CU，实际顺序只进 Goal Mode 执行轨迹，冲突不得 last-write-wins |

required provider 缺失 MUST 形成结构化 blocker；optional provider 缺失 MUST 诚实降级。任何 provider MUST NOT 直接修改 canonical CU、Goal Mode events/receipt/evidence/completion；只有 consumer validator 可接受候选并原子写正式 CU。provider 退出时，未接受候选被清理，正式 CU 保留，派生 ready/建议失效重算。

#### Scenario: Optional decomposition provider is absent

- **WHEN** 自动拆分 provider 不可用，但仓内已有人工评审并通过 validator 的 CU artifacts
- **THEN** P2 可继续设计门与 ready 派生，同时明确没有自动拆分能力，不得丢弃正式 CU

#### Scenario: Provider exit removes only unaccepted candidates

- **WHEN** decomposition Provider 退出且同时存在临时候选与已被 consumer 接受的 canonical CU
- **THEN** 临时候选被清理，canonical CU 连同 provenance 保留；不得因 Provider 生命周期删除正式契约

#### Scenario: Required analyzer conflict fails closed

- **WHEN** 同一推进请求被接入两个都声称权威且结果冲突的 relation analyzer
- **THEN** consumer 必须拒绝推进并报告双方，不能按注册或调用顺序采用后者

> **Enforced by (P2 implementation):** 本 capability spec 的 Seam Card、`harness/scripts/utils/change-unit-provider-boundary.ts`, `skills/project/change-unit-progression/SKILL.md`

### Requirement: Design preparation accepts an admitted blueprint with zero change units

Design-only projection SHALL skip componentProjectionErrors because it depends on future plan design_ref_mappings; a legal typed UI design with a component index SHALL NOT require contracts.change_unit during readiness. Plan and later consumers SHALL preserve the full existing component mapping checks, and existing component selection design checks SHALL remain active without a replacement design gate.

P2 MUST 暴露一个**设计准备子流程**，关闭"首个 canonical CU 由谁创建"的责任空档。它 MUST 完全复用上表 `CU decomposition` Seam Card 的既有机制（provider 只产临时候选 → consumer validator 校验后写 canonical），MUST NOT 新增第二套 CU 写入机制、第二个状态机或新 CLI。

- **入口**：admitted blueprint。**初始 canonical CU 数量为 0 MUST 是合法入口**，MUST NOT 判为推进故障；推进决策 MUST 把该情形与"有 CU 但无 ready"区分开。
- **候选**：decomposition provider 或人工/Agent 设计者 MUST 只产出内存/临时报告中的候选，候选 provenance MUST 只记入 extraction method。作者 MUST 对照原请求、已确认范围及准入设计，先尝试一个能完成交付的 CU。多出的候选 MUST 在已有字段说明独立验收方及其结果、可观察结果或稳定契约及实际消费、安全合入和合并所失去的真实边界。技术单元 MUST 有稳定契约、实际消费者或可执行验证，并遵守安全中间态。自动预测 SHALL NOT 决定数量；用户明确的单 CU、分批与施工范围仍有效。
- **接受**：只有 consumer validator MAY 接受候选，且**全仓 MUST 只有一个 canonical CU 写入实现**——单候选接受 MUST 是批量接受的 1 元包装，MUST NOT 保留第二份 provenance/schema/design-gate/落盘逻辑；设计准备段只做入口/readiness 编排并委托该唯一 consumer。它 MUST 校验 schema、canonical identity、设计闭包（设计可施工门）、provenance 与来源权威，全部通过后 MUST **原子**写出 1..N canonical `change-unit@1`：任一候选不通过即整批拒绝且一个字节都不落盘；写入中途失败 MUST 回滚本批已落盘目标。

预检与接收 MUST 定位可判定的契约错误，例如不存在的蓝图目标、predicate 引用本 CU 未声明的 provide 或缺少验证引用。分解作者负责据原件判断独立交付和技术切片的实际价值。
- **重复接受 fail-closed**：目标 canonical 文件已存在时 MUST 拒绝，MUST NOT 覆盖。未完成内容修订 SHALL 使用上文显式 consumer 接点，不改变普通接受语义；蓝图升版造成的纯指针漂移仍由原位升版处理。
- **指针原位升版**：派生 readiness 前，设计准备段 MUST 按「Reconciliation re-resolves stable targets without a semantic diff engine」执行三处蓝图指针原位升版；它 MUST 复用同一 canonical 校验与同一落盘原语（整批校验后写、中途失败回滚），MUST NOT 改动契约字段，不构成第二套写入机制。
- **完整只读内容检查**：指针调和非 busy 后，readiness MUST 对全部未退役（包括已完成）且原设计判定 constructable 的 CU，复用 deriveBlueprintSkillInput 默认只读路径检查蓝图/CU 已声明的 acceptance/contracts/use_cases，MUST NOT 用阶段自产物反向判定设计合法性；阶段用例与当前投影的差异 SHALL 交原 plan 对齐门及定义缺口。三类内容 MUST 分别检查，另一类 absent 不得漏掉蓝图已声明的非法 use_cases；MUST 保持 validateChangeUnitDesign 原职责、不形成投影循环。absent MUST 披露“设计期未写入，将由 spec/plan 补”及责任，不新增缺字段门禁；invalid MUST 使用已有原因将 perUnit 判 blocked、交接 not-ready，不新增检查 ID、停机原因或持久状态。校验 MUST NOT 物化 sidecar/Feature 产物、写 phase PASS/receipt、选择或重启 CU。
- **终点**：派生 design gate / readiness 并返回后续施工入口。子流程 MUST **停在 selector 与 Goal Mode 执行之前**，MUST NOT 选择 CU、启动 run 或触碰 P3 closure。
- **施工段前提不放宽**：selector 与 Goal Mode 施工段 MUST 仍要求至少一个 canonical CU；设计准备段的入口放宽 MUST NOT 传导到施工段。

#### Scenario: Admitted blueprint with zero CUs enters design preparation

- **WHEN** 工作区有 admitted blueprint 但还没有任何 `change-unit.yaml`
- **THEN** 推进决策返回"需要设计准备"而不是 blocked 故障，且不选择任何 CU、不启动 Goal Mode

#### Scenario: A rejected candidate writes nothing

- **WHEN** 一批候选中任意一个未通过 schema、identity、设计闭包或 provenance 校验
- **THEN** 整批被拒绝，工作区内一个 canonical CU 文件都不产生

#### Scenario: A valid batch is written atomically

- **WHEN** 一批 N 个候选全部通过 consumer validator
- **THEN** N 个 canonical `change-unit@1` 一次性写出，随后可被既有枚举与 design gate 读取

#### Scenario: Single and batch acceptance share one writer

- **WHEN** 分别经单候选入口与批量入口接受候选
- **THEN** 两者 MUST 走同一 consumer 校验与落盘原语；provenance、canonical schema/identity、设计闭包门与原子写出 MUST NOT 存在第二份实现

#### Scenario: Accepting the same candidate twice fails closed

- **WHEN** 某候选的目标 canonical 路径已存在已接受的 CU
- **THEN** 接受必须失败并定位该路径，已有 canonical CU 与其 provenance 保持不变

#### Scenario: Construction still requires at least one CU

- **WHEN** 设计准备段尚未写出任何 canonical CU，调用方试图进入 selector 或 Goal Mode
- **THEN** 施工段入口必须拒绝并说明至少需要一个 canonical CU

#### Scenario: Declared invalid content is checked before construction

- **WHEN** 一类 typed 内容 absent，而同一 CU 已声明的 use_cases 形状或语义非法
- **THEN** readiness MUST 检查并返回原 invalid 原因，perUnit 为 blocked，不把非法声明当 absent，也不等 Goal run 首次发现

#### Scenario: Completed active units retain canonical checks while plan owns conflicting use-case outputs

- **WHEN** 未退役旧 CU 已完成且原设计 constructable，调和后手写 use-cases 与新权威投影仍冲突
- **THEN** 默认设计推导/readiness MUST 继续检查当前 canonical CU 与蓝图，不拿阶段用例反向判定设计非法；真实用例冲突 MUST 由 plan 的权威字段对齐门和既有定义缺口承担，不改文件、不跳过旧 CU、不擅自重启旧 run

#### Scenario: A stale stamped or author-owned stage file is not a canonical design conflict

- **WHEN** 当前 canonical 设计有效，保留的 use-cases 带过期 derive 来源戳，或为尚未按新设计重建的作者产物
- **THEN** 默认设计推导/readiness MUST 仅依赖蓝图与 CU；带戳文件 SHALL 经真实 artifact resolver 回 plan，作者产物 SHALL 经 plan 字段对齐及既有定义缺口回 plan，即使 contracts 已重建也不得漏掉用例差异。蓝图来源之间的真实冲突 SHALL 保持原设计检查，阶段作者产物的真实冲突 SHALL 保持 plan 对齐检查，materialize SHALL 不覆盖冲突文件

#### Scenario: Unproved Feature refresh preserves stage bytes without blocking canonical reconciliation

- **WHEN** canonical CU 已通过原位指针升版校验，但 Feature 未冻结、冻结后内容变更、来源戳不安全或无法证明完整内容仅身份变化
- **THEN** 合法 canonical 指针 MUST 照常升版，该 Feature 全部阶段文件 MUST 保留原字节；其它 CU MUST NOT 被该 Feature 拖回滚。旧 acceptance SHALL 回 spec，旧 contracts/use-cases SHALL 回 plan，使用既有定义/绑定缺口，不新增状态或原因码；充分证明时 SHALL 只更新身份并保留补充

#### Scenario: Current canonical invalidity and real write failures retain their original owner and transaction

- **WHEN** refresh 准备期当前设计投影不可用，或准备与写入期间依赖/CAS/真实 I/O 校验失败
- **THEN** 投影不可用 MUST 复核依赖后保留 Feature；真正无效的 canonical MUST 仍由 readiness/resolver 报设计 owner。依赖/CAS/写入失败 MUST 传播并按原事务回滚，不得 catch 任意异常冒充无 proof

> **Enforced by (P2 implementation):** `harness/scripts/utils/change-unit-design-preparation.ts`, `harness/scripts/utils/change-unit-provider-boundary.ts`, `harness/scripts/utils/change-unit-progress-loop.ts`, `skills/project/change-unit-progression/SKILL.md`, `skills/project/component-design/SKILL.md`

CU 接受成功、非 busy readiness、B1 发布后 SHALL 刷新人读文档；唯一 reconcileHeldBlueprintRefs MUST 在整批 bumped 成功后持锁刷新，覆盖运行中 reconcilePointerInRun。正文施工拆分 SHALL 从当前有效 CU 原字段生成，精确授权/继承/替代映射留同文档参考；蓝图 guide MUST NOT 反向绑定 CU 身份、修订或集合。自动物化 SHALL 零新增模型调用、不自动写 guide 或盖摘要。B1 agent 只在授权草稿允许位置修改；公开摘要命令只读 canonical，框架随后登记的根 provenance 参与摘要，当前公开流程 SHALL 保留原说明摘要、发布后提示需更新并回退当前事实，由后续 component-design 复核已发布 canonical 再记录摘要，不扩大修复白名单。文档失败或叙述缺口 MUST NOT 改变 accepted/readiness/bumped/recovered、回滚设计或新增 halt reason。结果 SHALL 分别报告文件与说明缺口，汇总最终生成状态与实际写入路径，不把外层未重写误报未交付。

#### Scenario: Stale owner pointer retains the unit contract
- **WHEN** 蓝图已改而 CU owner 指针待升版
- **THEN** 文档 SHALL 保留 CU 自身交付、依赖、约束、中间态与阻塞项，派生模块/链接标待升版、合并声明集合标“待指针升版后显示”，摘要不填假值；整批调和后 SHALL 自动刷新为当前绑定

#### Scenario: Explanation editing preserves construction semantics

- **WHEN** 只润色蓝图 review_summary.reader_guide 且 CU 或 Feature 引整份蓝图
- **THEN** identityNeutralDigest SHALL 仅在蓝图目标入口剔除该精确子树，业务摘要不变；文档精确 SHA/正文 MUST 变化，完整来源戳仍 SHALL 沿既有调和与安全刷新更新身份，不跳过实际消费检查
- **AND** 改 acceptance/contracts/use_cases/ordered_steps 等真实内容 SHALL 继续改变原摘要并使旧阶段产物过期，任意同名业务键及其它事实 MUST 保留

#### Scenario: Display failure does not halt construction recovery
- **WHEN** 文档写入失败或单 CU 来源不可解析
- **THEN** SHALL 保留 canonical 与原业务结论，披露来源缺口与重建入口；不得新增 halt reason

> **Enforced by:** harness/scripts/utils/change-unit-design-preparation.ts、harness/scripts/utils/design-repair-unattended.ts、harness/scripts/utils/goal-phase-runtime.ts

### Requirement: CU-bound lite Features reuse the contracts change_unit sidecar

> **已退役（c2f7a91e）**：本条款描述的 lite 执行能力及专用实现已删除，当前发布件 MUST NOT 执行本退役条款；迁移边界见 `MIGRATION.md`。标题暂留作 `responsibility-dispatch-convergence` 的 REMOVED 源条款，归档时删除，不构成当前可用能力或实现保证。

CU-bound lite Feature MUST 使用与 full 轨**同一个** `contracts.yaml.change_unit` sidecar 承载机器映射：`change_unit_ref` 与 `predicate_mappings` / `provide_mappings` / `design_ref_mappings` 三组映射。MUST NOT 在 `change.md` 发明降维映射协议——Markdown 与 `contracts.yaml` 两套真源被明确拒绝。

- lite **只**表示施工阶段更少、叙述文档规模更小，MUST NOT 表示可省略 CU 闭环所需的机器契约；
- sidecar 的**最小必填面** = `change_unit` 段（`change_unit_ref` 必填，三组 mappings 字段必须存在，可为空数组）。full 轨专用段（`state_management` 等运行时施工权威）按 lite 语义裁决：lite 轨不触发 runtime flow 施工投影时 MAY 为空；一旦 CU 的 `design_refs` 指向 runtime flow 节点，既有运行时投影义务 MUST 照常生效，不因 lite 而豁免；
- 绑定状态判定（`available` / `in_progress` / `matched` / `conflict`）MUST 识别 lite Feature：只有 `change.md`/`feature.yaml` 等施工标志而无 `contracts.yaml` → `in_progress`；有 sidecar → 按 `change_unit_ref` 身份判 `matched` 或 `conflict`；
- **缺 sidecar 时的裁决 MUST 按 Feature identity 分流**：identity 非 `cu-` 派生的普通 Feature → 投影不适用、零结果、既有行为不变；**合法 `cu-` identity 且 canonical CU 存在 → MUST BLOCKER**（CU-bound Feature 必须有 sidecar 承载机器映射）；合法 `cu-` identity 但 canonical CU 不存在 → MUST BLOCKER 并路由回调和；非法 `cu-` payload → 按既有 identity 规则 fail-closed。lite 轨没有强制 `contracts.yaml` 的阶段前置，若在缺 sidecar 时一律判"不适用"，CU-bound lite MUST 会一路假绿到闭环；
- sidecar 的三组映射 MUST 逐条覆盖 canonical CU 的 `target_predicates` / `provides` / `design_refs` 集合；**只有 canonical 集合本身为空时对应数组才能为空**，MUST NOT 以空数组冒充已映射；
- CU sidecar 校验 MUST 在 lite 轨**冻结施工契约的阶段**（`change`）就生效，MUST NOT 推迟到 `coding`；P3 对 lite CU 的 closure 消费 MUST 与 full 同构，MUST NOT 引入第二套 mapping schema。

#### Scenario: A CU-bound lite Feature is validated at its first phase

- **WHEN** 一个 lite Feature 携带 `contracts.yaml.change_unit` sidecar 并运行 `change` 阶段门禁
- **THEN** CU→Feature ID-only 投影校验在该阶段执行；映射错误在 coding 之前就被抓住

#### Scenario: A CU-bound Feature without a sidecar fails closed

- **WHEN** 一个由 canonical CU 派生（identity 以 `cu-` 编码）的 Feature 没有 `contracts.yaml.change_unit` sidecar
- **THEN** 投影校验 MUST 判为适用并 BLOCKER 失败，MUST NOT 返回"不适用"静默放行；诊断 MUST 指出缺的是 CU-bound Feature 的机器映射真源

#### Scenario: A plain lite Feature is unaffected

- **WHEN** 一个不属于任何蓝图的普通 lite Feature 没有 `contracts.yaml`
- **THEN** CU 投影不适用、不产生任何结果，既有 lite 行为不变

#### Scenario: Lite does not get a reduced mapping protocol

- **WHEN** 某实现试图用 `change.md` frontmatter 或正文承载 `change_unit_ref` 与映射
- **THEN** 违反本契约——lite 与 full 共用同一 sidecar 真源


### Requirement: A single-CU blueprint is a normal forward path

蓝图只分解出**一个** Change Unit MUST 是正常正向路径，MUST NOT 被判为退化、异常或"应当合并成普通 Feature"：枚举 1 个 CU、ready set 单候选、单并发推进、完成后交给 P3 评估，全部沿用既有算法。

推进过程中发现第二个 Change Unit MUST 按**正常蓝图调和追加单元**处理——它 MUST NOT 被建模为档位升级、协议迁移或蓝图类型变更；已完成单元的事实 MUST 保留，MUST NOT 因追加单元被抹去或重算为 pending。

#### Scenario: One CU progresses and hands off

- **WHEN** 工作区只有一个 canonical CU 且其 completion 为 VALID
- **THEN** 推进循环返回 `ready_for_component_closure`，不因"只有一个单元"拒绝或额外要求

#### Scenario: A second CU appears mid-progression

- **WHEN** 单 CU 推进过程中蓝图调和追加了第二个 CU
- **THEN** 新单元经同一 consumer validator 写入并进入同一 ready 派生；不产生升级动作、迁移器或第二套协议，已完成单元保持完成

> **Enforced by (P2 implementation):** `harness/scripts/utils/change-unit-ready-set.ts`, `harness/scripts/utils/change-unit-progress-loop.ts`, `harness/scripts/utils/change-unit-design-preparation.ts`

### Requirement: Compatibility and P2/P3 boundaries remain explicit

无 `change_unit_ref` 的既有独立 Feature MUST 保持现有 spec/plan/Goal Mode 行为，不因 P2 缺蓝图而失败；它在显式归属前 MUST NOT 参与 Component closure。P2 SHALL 输出 `ready_for_component_closure` 作为“没有未完成 CU 且当前事实可交给 P3 评估”的派生动作，但 MUST NOT 宣称 closure pass、创建 closure artifact 或聚合跨单元覆盖。

P2 MUST NOT 创建跨单元 ledger、常驻 daemon、全局事件日志、第二恢复目录、通用图执行器或动态 provider 系统。framework fixture 通过只证明机械契约；真实宿主语义验收必须使用 AI 记账真实蓝图、真实依赖 CU、真实 build/test/evidence。

#### Scenario: Legacy standalone Feature remains valid

- **WHEN** 消费者运行一个不属于复杂能力蓝图的既有小 Feature
- **THEN** 其现有 Goal Mode/phase 门行为不变，P2 不要求补造 CU；该 Feature 也不会被 P3 当作某蓝图单元

#### Scenario: Last CU completion is not component closure

- **WHEN** 当前蓝图所有登记 CU 都有 VALID completion
- **THEN** P2 只返回可进入 P3 评估，不能自行宣称目标/风险/跨视图/运行时边已经全部闭环

> **Enforced by (P2 implementation):** `harness/scripts/utils/change-unit-progress-loop.ts`, `skills/project/change-unit-progression/SKILL.md`; P3 enforcement 由后续独立 change 承担

### Requirement: CU roots and forecasts retain their distinct responsibilities

CU touches and development nodes SHALL identify the planned slice, not an exhaustive implementation permission list. The existing resolver SHALL retain blueprint identity checks and architecture obligations. Necessary changes outside predicted modules SHALL be disclosed to independent review with necessity, impact and regression evidence; real public-contract or architecture changes still return to their owner.

Normal single/batch acceptance and content revision SHALL validate the full dependency closure derived from the author's selected roots. They MUST preserve those explicit selections without adding dependency references. Authors select delivery targets and substantive decisions; dependent context is derived when needed, never copied into canonical `design_refs`. Open decisions, conflicts, missing targets and wrong identities SHALL NOT be made constructable by omitting a dependency from the explicit selection.

Dependency traversal SHALL NOT select delivery content or assign construction ownership on behalf of a CU. Only explicitly selected `design_refs` contribute inherited content and direct ownership. This distinction MUST remain when a previously content-free dependency later gains `acceptance`, `contracts`, or `use_cases`. The full derived closure SHALL still be checked for resolvable authority and unresolved decisions. Existing selections MUST NOT be silently removed or filtered by touches or predicate identifiers; ownership corrections SHALL use the existing design-owner and CU-content revision path.

Whole-batch acceptance, content revision and design readiness SHALL require an explicit owner for every required non-fact design obligation derived by P3. Design preparation and P3 SHALL share that derivation, including changed nodes and runtime flows, relations, decisions, contracts and current requirement carriers. One appropriate active CU is sufficient; a CU MUST NOT be forced to claim another CU's entire transitive closure. Exact retired units MUST NOT supply ownership. Missing ownership SHALL return the existing `change_unit_design_closure_incomplete` finding to the design author before construction, and unpublished design repairs SHALL check their proposed CU set before publication. No inferred references or ownership ledger SHALL be persisted. Feature design mappings and coverage SHALL continue to require evidence for each explicitly declared owner.

#### Scenario: Implementation needs another predicted-outside module
- **WHEN** actual implementation affects another module within the original request
- **THEN** the module-list difference alone SHALL NOT invalidate projection; public contracts and architecture permission SHALL still be checked

#### Scenario: Only root references were supplied
- **WHEN** only delivery roots are supplied and required relations, decisions or contracts have no explicit owner in the proposed active CU set
- **THEN** the batch SHALL be rejected atomically with missing ownership addresses, including obligations outside all individual dependency closures
- **AND** the author may assign each obligation to one appropriate CU and resubmit through the same consumer
- **AND** acceptance SHALL publish exactly the authored references, while the other CUs need not repeat those claims

#### Scenario: A sibling owns a dependent contract
- **WHEN** CU B explicitly owns a contract that CU A only reaches as dependency context, and that contract later gains delivery content
- **THEN** CU A SHALL neither inherit the new content nor become its owner
- **AND** a new unclaimed obligation SHALL appear in design readiness instead of being silently assigned through dependency traversal

#### Scenario: Shared dependency reaches another CU's delivery target
- **WHEN** a selected storage target reaches a UI target through a shared contract, consumer relation, or scenario
- **THEN** its authority and unresolved decisions SHALL remain in the dependency checks
- **AND** its acceptance, files, and use cases SHALL NOT be inherited unless the CU explicitly selects that UI target
- **AND** explicitly selecting the target SHALL inherit its complete content without filtering individual acceptance identifiers or files

#### Scenario: A derived dependency is unresolved
- **WHEN** closure includes an open or conflicting decision
- **THEN** the CU SHALL NOT publish; the existing design owner recovery applies without silently authorizing a decision

> **Enforced by:** `harness/scripts/utils/change-unit-feature-projection.ts`, `harness/scripts/utils/change-unit-provider-boundary.ts`, `harness/scripts/utils/change-unit-design-preparation.ts`

### Requirement: Architecture impact decisions are effective before construction

For architecture_impact decisions relevant to a CU (referenced by its design_refs, or whose module or dependency endpoint touches the CU's modifiable modules or their layers), the shared `validateChangeUnitFeatureProjection` SHALL require `add_module`, `move_module` and `dependency_edge` decisions to be `decided_with_authority` and consistent with the current DSL; otherwise it reports `cu_architecture_impact_not_effective`. A `dependency_edge` SHALL be checked by operation using the existing `isOuterDepAllowed` / `isIntraLayerDepAllowed` helpers: `add` fails when the current DSL does not allow the edge, `remove` fails when the current DSL still allows it, and an endpoint that resolves to neither an admitted module nor a current outer layer id fails. `dsl_other` decisions SHALL never block; the phase checker surfaces them as the WARN `cu_architecture_dsl_other` for manual verification (direct projection, completion, ready-set and closure have no warning channel and only consume the blocking issues).

#### Scenario: Edge addition not yet applied to the DSL
- **WHEN** a decided dependency_edge with direction add names endpoints whose current DSL relation is not allowed
- **THEN** the projection SHALL fail and direct the user to change the DSL through the framework-init authorized paths

#### Scenario: Edge removal applied or not applied
- **WHEN** a decided dependency_edge with direction remove is already disallowed by the DSL
- **THEN** the projection SHALL pass
- **AND WHEN** the DSL still allows that edge, the projection SHALL fail as an unapplied removal

#### Scenario: Undecided architecture impact
- **WHEN** a relevant dependency_edge decision is still open_decision
- **THEN** the current CU SHALL NOT be constructable

#### Scenario: Manual config edit followed by UPDATE
- **WHEN** the maintainer edits `can_depend_on` or intra-layer policy in the config and the DSL now satisfies the decision
- **THEN** the projection SHALL pass without plan performing any DSL write
- **AND** the existing init UPDATE config write SHALL accept the edited DSL and keep it unchanged, without UPDATE itself rewriting it

> **Enforced by:** `harness/scripts/utils/change-unit-feature-projection.ts`, `harness/scripts/utils/component-assets.ts`, `harness/scripts/utils/config-builder.ts`, `specs/phase-rules/plan-rules.yaml`, `harness/tests/unit/change-unit-progression.unit.test.ts`, `harness/tests/unit/config-builder.unit.test.ts`


### Requirement: Fresh delivery uses the existing design handoff

When the component index file exists, the existing CU design closure SHALL include every `component_asset_selection` decision whose exact `target_ref` is in that closure. An empty index SHALL NOT disable this expansion; absent indexes SHALL preserve the existing explicit-reference rules. Unresolved decisions SHALL retain their existing disposition checks, and design-only validation SHALL NOT require future plan mappings.

Candidate rejection and readiness SHALL retain issue identifiers and expose their original messages, including missing design addresses. Acceptance SHALL NOT insert references or choose decisions for the author. CU-owned closure and touch errors SHALL use the existing design-owner route and identify the CU artifact; plan-owned mapping errors SHALL retain their plan repair route.

#### Scenario: Selection reference omitted from the candidate

- **WHEN** a CU references a node but omits an applicable selection decision
- **THEN** acceptance SHALL reject without writing canonical content and report the missing decision address
- **AND** the author can repair the candidate through the existing acceptance loop, including multiple decisions or a single decision shared by multiple components

#### Scenario: Previously accepted CU has an incomplete closure

- **WHEN** the plan checker discovers that a canonical CU omits a required selection reference
- **THEN** the existing design-owner halt and probe SHALL receive the issue instead of repeating plan
- **AND** the probe SHALL become ready only after the original issue is resolved through the existing CU revision path; stale bindings SHALL retain the existing successor rules

`check:change-unit` SHALL expose the existing design preparation consumer using mutually exclusive `--accept-candidates <file>` and `--readiness`, as specified in `complex-capability-meta-model`. Candidates SHALL remain the existing JSON `ChangeUnitCandidate[]`; the command SHALL preserve atomic acceptance, repeated acceptance rejection and canonical identity derivation. Readiness SHALL retain pointer reconciliation/document side effects and accepted facts on subsequent failure, and SHALL NOT start Goal or bypass ready-set/selector dependencies. Default `--unit` checking SHALL stay compatible; mixing it with the new operations SHALL be a usage error.

#### Scenario: Fresh delivery respects the existing handoff boundary

- **WHEN** candidates have been accepted but readiness is busy or fails
- **THEN** the command SHALL retain accepted identities and return a readiness retry without repeating acceptance
- **AND** ready ids SHALL come from the existing ready-set, excluding retired or dependency-blocked CUs

### Requirement: UT consumes the real target of a planned construction reference

UT SHALL strip planned: before the existing safe path/file/symbol validation for references required to exist. Existing targets SHALL pass without rewriting frozen canonical CU/contracts; absent or unsafe files and missing symbols SHALL still fail. Spec/plan references allowed to remain planned SHALL keep their prior semantics. A real plan-owned use-case definition gap discovered at UT SHALL use the existing repair owner, candidate and scope revision chain, rather than forcing a new run.

#### Scenario: A frozen planned file and symbol have materialized

- **WHEN** UT checks a planned file#symbol whose real safe file and symbol exist
- **THEN** it SHALL pass without changing contract bytes; removing that file or symbol SHALL still fail

### Requirement: Unattended original-scope design and architecture repair uses the existing owner chain

For an authorized original-scope complete delivery the runtime SHALL dispatch the design owner before retrying an incapable downstream stage. B1/B2 labels and the legacy personal opt-in SHALL NOT replace task authorization. Design/CU changes and all existing architecture_impact variants SHALL use drafts, isolated questioning, existing validation and writers, and re-evaluation. The current caller MAY lend its existing locks to the CU content consumer; unrelated live runs SHALL remain busy. Runtime publication SHALL preserve identity and unrelated configuration, and source/verification changes SHALL NOT reset accumulated budget.

If bindings remain valid, the same run SHALL continue; otherwise the existing continuation decision SHALL automatically select the successor, without an outer Agent or a human re-issuing the request. New effective input SHALL be distinguished from unchanged repeated failure using existing events and bounded recovery. Missing facts SHALL NOT be fabricated. Changes to original requirements or substantive acceptance, explicit prohibitions, secrets, irreversible external actions and user budget limits retain their real authority boundaries. Attended entry SHALL obtain autonomy only from the current non-persistent input retransmitted by the main Agent from a trusted original human grant; detached SHALL retain its existing complete-delivery authorization source. Unauthorized sessions SHALL keep existing confirmation rules.

#### Scenario: A CU lacks a required selection reference
- **WHEN** a design-owned failure occurs during an authorized complete-delivery task
- **THEN** the runner SHALL obtain a revised design/CU through the original consumer, validate and rebind it, and continue construction without asking the outer Agent to edit files

#### Scenario: A genuine authority boundary remains
- **WHEN** the repair would change the original product requirement or violate an explicit restriction
- **THEN** the request SHALL remain incomplete and report the concrete decision needed, without publishing a fabricated authorization

#### Scenario: A repair changes architecture permission
- **WHEN** a necessary original-scope dependency or module decision requires a new DSL value
- **THEN** the design owner SHALL provide the decision and candidate DSL, the existing init writer SHALL publish the validated configuration before construction, and questioning SHALL inspect the original request and both candidates

Enforcement: `harness/scripts/utils/design-repair-unattended.ts`, `harness/scripts/utils/change-unit-design-preparation.ts`, `harness/scripts/utils/init-task-executor.ts`, `harness/scripts/goal-phase-runtime.ts`
