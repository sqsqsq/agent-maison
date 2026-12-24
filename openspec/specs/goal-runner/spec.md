# goal-runner Specification

## Purpose
Goal manages the original request, its authorized work units, and independent evidence for the current candidate. The current work-unit requirements govern requests created in this release. Historical phase requirements describe their recorded protocol and the corresponding explicit harness tools.
## Requirements

### Requirement: Goal runner orchestrates feature phases deterministically

The heading identifies the historical capability. New requests SHALL use one work-unit loop in `GoalPhaseRuntime`, with a dedicated author context and exact native session identity for each construction unit. Spec, plan, coding, review, UT and testing identify applicable methods or check families. Phase closure confers no dispatch authority. The current disposition SHALL retain missing conditions and determine completion from actual evidence.

In authorized single-result and formal CU construction, the dedicated author SHALL carry the unit's delivery responsibility and MAY choose authorized self-checks, request independent verification with `verify: "all"` or a list of original commitment numbers, or question a current satisfied result with `challenge` carrying `expectation`, `reason` and `evidence`. The attended session MAY coordinate and relay user input while the issued writer retains the write boundary. Maison SHALL dispatch formal verification to its independent read-only context. The owner SHALL receive scoped judgments, actual tool failures and rejection reasons with locations for the original material, then choose how to proceed within the existing authorization.

`deliver: false` SHALL keep the author's return in investigation. Each independent request SHALL state its original commitment numbers and ask for a result for each, with evidence gaps identified separately. For delivery, the same completion reader SHALL require coverage of every applicable commitment and required check on the final candidate, taking account of outstanding evidence gaps and open challenges. Applicable findings and originals from prior scopes remain usable. Direct changes, verification-only requests and parent assembly SHALL retain their own entry and applicable completion conditions.

Managed UT feedback SHALL expose available named case locations from registered current results. When an independent verdict relies on UT, it SHALL cite a current case result or a locatable assertion that distinguishes the promised behavior. Aggregate counts describe execution.

Enforcement: `harness/scripts/goal-phase-runtime.ts`, `harness/scripts/utils/work-unit-construction.ts`, `harness/scripts/utils/work-unit-completion.ts`, `harness/scripts/utils/independent-request-observations.ts`

#### Scenario: A unit repairs and verifies its current gap
- **WHEN** current evidence identifies an authorized product repair
- **THEN** the original unit author receives the finding, evidence and closing condition, decides how to address it, and completion depends on the verified requested endpoint

#### Scenario: An owner requests partial verification during construction
- **WHEN** an author requests selected original commitment numbers before offering the candidate for delivery
- **THEN** the independent context SHALL return results for those numbers to the same author and preserve unaffected results and final coverage requirements

#### Scenario: An owner challenges a current satisfied result
- **WHEN** the owner identifies a satisfied result and refers the independent verifier to specific evidence or a user source
- **THEN** the independent verifier SHALL re-examine the originals and may uphold the result, explicitly withdraw it to missing evidence, or report a supported counterexample
- **AND** an omitted result, unreadable return or stale verdict SHALL NOT by itself withdraw a current satisfaction

#### Scenario: Required evidence is unavailable
- **WHEN** current required evidence is unknown and no independent repair or executable producer is available
- **THEN** the run waits with the concrete missing producer or object condition and does not manufacture PASS or no-progress

#### Scenario: Source names refer to different objects

- **WHEN** sources use a name for different objects, or use different names for one object, and the readings could change product behavior
- **THEN** the independent verifier SHALL state each source-supported reading, its complete observable outcome, shared requirements, and the evidence for the chosen reading before comparing the design
- **AND** for a page it SHALL record the title shown by the source or distinguish the page using sourced visible evidence when the title is absent or unknown
- **AND** a satisfied result SHALL establish the shared requirements and one complete source-supported reading. A counterexample SHALL show a violation of a shared requirement or facts that rule out every supported reading. Unresolved identity or an unavailable observation needed to establish a remaining reading SHALL be reported as missing evidence
- **AND** while that request is active, a verified user ruling SHALL update the affected commitment's interpretation and retain its other applicable requirements and evidence

#### Scenario: An active request receives an associated supplement

- **WHEN** a related user supplement is accepted while the original request is active
- **THEN** a substantive correction SHALL change the applicable original commitment numbers, and still-applicable evidence SHALL remain available
- **AND** reuse of same-candidate conclusions SHALL require the independent verifier to confirm explicitly during design comparison that the supplement affects no commitment. The original candidate and evidence SHALL remain valid. Undeclared impact SHALL retain the existing verification requirements

#### Scenario: A correction arrives after delivery

- **WHEN** a user correction arrives after the original request was delivered
- **THEN** status and continuation SHALL preserve that delivery's result for the delivered candidate and the rulings effective at delivery. A later correction SHALL stay outside the old run, and the entry SHALL explain that it was not incorporated
- **AND** continuing or querying the old run SHALL NOT reopen it, register the correction as an old source, or dispatch an author or verifier. A new request for the correction SHALL verify the changed scope

#### Scenario: A driver exits with an independent result still to deliver

- **WHEN** the result is already persisted and its feedback has not reached the single active unit author
- **THEN** an attended session SHALL receive that feedback on the next request for work and a resumed unattended driver SHALL continue the same unit using the existing execution records
- **AND** duplicate receipt SHALL NOT start another concurrent writer or count as a new opportunity to make progress

#### Scenario: A necessary observation is missing after a valid tool execution

- **WHEN** a current candidate has valid tool evidence and the independent result still lacks a necessary observation with no author action
- **THEN** an explicit continuation SHALL request a new independent observation route and reuse applicable current tool evidence
- **AND** an already running invocation SHALL keep its existing request and fence

#### Scenario: A verification-only request observes a counterexample

- **WHEN** the independent verification has actual current evidence for the requested outcome
- **THEN** the verification endpoint SHALL report the observation, including any confirmed counterexample, and product completion SHALL retain the current disposition
- **AND** unavailable required observations SHALL remain open, and neither verification target SHALL dispatch an author or automatically initiate repair

#### Scenario: One local design decision obstructs an admitted CU

- **WHEN** a CU construction author traces a current difference to a local decision within the admitted design and gives the observation that would close it
- **THEN** the authorized design writer SHALL receive the affected decision and evidence, and publication SHALL reconcile the CU before the original native author continues

### Requirement: A single-result delivery constructs in the product layer and converges on outcomes

A single-result initial request that the user asked to have delivered, with no named files, no design-only intent, no exemption and no verification-only phase list, SHALL let its construction author write the product layer minus protected paths; every other request SHALL keep its original boundary. The single-result author SHALL revise derived design details itself and list them as `local_design`; the requirement page and the final report SHALL list every such adjustment with the author return it came from, while the issued blueprint and review draft stay unchanged. Construction tools SHALL check the files the author actually changed. Default UT targets SHALL include the tests the author wrote and applicable named tests. An explicit restriction by the user SHALL limit the targets. Mentioning a test file alone SHALL leave other authorized tests available. When the author changed nothing, compile and testing SHALL check the whole product layer and UT SHALL use the selected existing tests within that layer. A verified delivery SHALL close out the original request's applicable accompanying-deliverable obligation; an external write requires the accepted user's explicit authorization. The expectation-source registration and acceptances that no device case selected this time SHALL only navigate and SHALL NOT decide a tool verdict or exit code. Open defects already offered SHALL be accounted by index: the verifier closes them in `closed` or keeps them in `open`, and an unaccounted one stays open. A newly reported defect SHALL merge with an open one only when location, wrong behavior, consequence and close condition are all identical; otherwise it SHALL join as a new claim. The author MAY dispute an open defect with facts, and the next independent check SHALL settle it. Progress SHALL be judged on promise states, substantive tool observations, authority and the open-defect count; rewording, line drift, new invocation IDs or added defects SHALL NOT count as progress. An unreadable return SHALL go back once to the session that produced it. Tool rejection SHALL preserve independently executable selections and report the actual reasons for the rejected items.

Enforcement: `harness/scripts/goal-phase-runtime.ts`, `harness/scripts/utils/work-unit-construction.ts`, `harness/scripts/utils/work-unit-completion.ts`, `harness/scripts/utils/work-unit-tools.ts`, `harness/scripts/utils/request-phase.ts`

#### Scenario: An unnamed delivery writes the product layer

- **WHEN** a single-result delivery names no files and the author edits an existing page and a shared utility in the product layer
- **THEN** those writes SHALL NOT be recorded as write violations, and a write to a protected path SHALL still be recorded

#### Scenario: A reworded defect is not progress

- **WHEN** the verifier restates the same open defects in new words for two rounds after the author had the feedback, and promise states and tool observations are unchanged
- **THEN** the run SHALL pause with `no_progress_guard` and keep the candidate and every open item

#### Scenario: An invalid device plan returns to its verifier

- **WHEN** the device plan rendered from the verifier's cases fails the plan or step checks
- **THEN** the verifier SHALL receive the actual reasons in the same session for correctable selection errors, a still invalid testing item SHALL be recorded as not executed, and the owner's feedback SHALL retain the reason without asserting a product defect

#### Scenario: An author who changed nothing still gets tools

- **WHEN** the author changed no file and the verifier selects compile, testing and UT with one existing test in the product layer
- **THEN** compile and testing SHALL run against the whole product layer and UT against that test only; with no test selected, UT SHALL report that it has no file to check

#### Scenario: A Goal without a native intake completes without archiving

- **WHEN** a single result started from the Goal manifest requirement, with no native intake and so no publication request, passes delivery verification
- **THEN** the run SHALL end `COMPLETED` without an archive closeout, while a delivery with an authorized archival obligation SHALL complete that obligation at its applicable requested endpoint

#### Scenario: A managed trivial request must deliver an accompanying deliverable

- **WHEN** the original request is verified as trivial and the user or an adopted project rule requires an accompanying deliverable
- **THEN** Goal SHALL consume the same prepared original-request publication decision as the public direct entry; the trivial construction MAY proceed with its original basis and scope without manufacturing a formal blueprint or CU
- **AND** the original request SHALL deliver it locally using the real request, targets and observable expectations, and SHALL write externally only under explicit authorization

#### Scenario: Construction and the accompanying deliverable proceed separately

- **WHEN** an accompanying deliverable is required and construction is otherwise permitted
- **THEN** Goal SHALL continue construction under the original authorization while the deliverable or its external write is unfinished, unless the user explicitly asked for one of them first
- **AND** when the user only asked to receive the deliverable first, already authorized construction SHALL continue once it is delivered without a further confirmation
- **AND** construction SHALL wait for the external write only when the user explicitly asked to archive before construction
- **AND** a multi-CU parent SHALL close out one deliverable for the original request, and a direct continuation of an existing Goal SHALL return to that owner instead of dispatching a competing writer

#### Scenario: The deliverable is handed over while construction waits for approval

- **WHEN** the user asked to approve construction first, the deliverable itself is authorized and its actual basis is ready
- **THEN** Goal SHALL check, review and locally accept the deliverable and present its version, location, pending construction scope and release condition, without signing construction, changing product code or writing externally
- **AND** accepting the deliverable SHALL NOT approve construction unless the user stated that arrangement beforehand, and the whole request SHALL remain incomplete
- **AND** a deliverable finding that needs product code changes SHALL stay with its construction owner until approval, while writing and design corrections within existing authority MAY continue
- **AND** when only the user's approval is outstanding, Goal SHALL report that waiting condition without repeatedly dispatching work; after approval it SHALL resume the original construction and SHALL NOT rewrite or review again an unchanged deliverable

#### Scenario: A managed original request needs to recover a publication-only source

- **WHEN** an ongoing original Goal's current accompanying-deliverable obligation depends on an accepted original that is missing or stale, while its engineering sources remain valid
- **THEN** the original Goal's source preparation SHALL continue the applicable authorized acquisition and retain the publication gap until the actual source is available
- **AND** valid engineering sources and current independent results SHALL be retained when acquisition establishes the same engineering content, source identities and roles; publication-only files SHALL NOT become missing engineering text inputs
- **AND** an unchanged publication result SHALL NOT be reused on a changed applicable source; a read-only query or request with no publication duty SHALL NOT dispatch a publication-only acquisition
- **AND** a completed historical Goal SHALL preserve its delivery-time facts and MAY report current inapplicability on read-only inspection; new delivery after such a change SHALL proceed through a new user request without automatically reopening the completed Goal

#### Scenario: The managed original request recovers a failed deliverable collection or formal check

- **WHEN** the current deliverable author's actual handback contains a correctable collection discrepancy, or an adopted current formal check establishes a counterexample in the deliverable
- **THEN** the original Goal's publication coordinator SHALL deliver the actual structured finding and closing condition to the original authorized author, retain the existing work and require the affected current result to be corrected and rechecked
- **AND** an original native author may resume or be reconstructed under the same role, actual request, deadline and authority; the current finding and still-open independent issues SHALL remain available across either transport
- **AND** a check script failure, missing evidence or unauthorized action SHALL use its actual continuation rather than invent a business counterexample; an adopted formal check SHALL be run on the current accepted draft before applicable independent review and final publication
- **AND** repeated collection and formal check discrepancies without relevant actual improvement SHALL follow the original machine-correction no-progress behavior, retaining the actual corrective opportunities across managed handbacks, re-entry and takeover, and the existing engineering and publication originals and their verified disposition; a genuine relevant improvement or verified new basis SHALL permit continuation on the original request, while replaying the same handback or continuing an unchanged paused publication SHALL NOT dispatch duplicate author work

#### Scenario: Current engineering knowledge becomes available to an existing verifier

- **WHEN** a single-result, CU or parent composition obtains its applicable independent engineering judgment
- **THEN** the actual verifier request SHALL identify the current shared knowledge selected for its original project, design and applicable engineering phases, including the already required and actual selected checking scope
- **AND** that independently signed knowledge SHALL be read under the existing authority, without importing author conclusions or executing extension author actions; the original first user-expectation signing SHALL preserve its actual scope
- **AND** the verifier SHALL consider the actual relevance of the knowledge, keep existing user commitment identity and convey concrete evidence-backed differences and closing conditions through the existing independent feedback
- **AND** a numbered engineering verdict MAY cite a current signed selected and enabled knowledge original in `evidence` using actual lines, a verbatim locator or a JSON Pointer; the coordinator SHALL verify its current selection, provider version, signed path, digest and locator and project verified references as auxiliary `knowledge_evidence`, which MUST NOT substitute for product observations, tool executions, test results or user commitment evidence; host and plugin manifest locations and selection information provide navigation only, and unsigned originals MUST NOT establish a formal observation

#### Scenario: Current knowledge invalidates a previous independent completion result

- **WHEN** an active original request has a previous independent judgment but the related effective knowledge selection, provider version, applicability scope or actual original changes
- **THEN** the current completion readers SHALL withhold stale satisfactions and closures, and the existing original verifier role SHALL examine the affected candidate and knowledge again
- **AND** the original verified user rulings and actual counterexamples SHALL remain available; knowledge selection changes alone SHALL neither change product candidate identity nor invalidate unrelated verified tool executions
- **AND** if the affected result belongs to an existing CU or parent composition, the original unit or composition SHALL be re-evaluated on its actual scope, preserving unaffected siblings, actual engineering evidence and formal ownership
- **AND** an already completed sealed historical Goal SHALL retain the earlier delivery facts, may report current inapplicability on read, and SHALL NOT be reopened by a later knowledge change

#### Scenario: A required review of the deliverable returns a concrete finding

- **WHEN** the managed original request requires an independent review of its current accompanying deliverable and the reader returns a concrete counterexample or missing necessary observation
- **THEN** Goal SHALL use the same publication record and actual independent result as the direct entry, and SHALL preserve the valid current engineering work and the unresolved deliverable condition
- **AND** a confirmed writing difference SHALL return to the original author; a purely missing observation SHALL retain the concrete evidence and continuation required to obtain it
- **AND** if the original author needs the authorized design or construction owner to investigate or correct a discrepancy, the current original-request loop SHALL transport the complete findings and actual evidence to that owner and continue with the corresponding verified response

#### Scenario: A deliverable finding reaches an already completed construction unit

- **WHEN** a managed trivial or regular single-result request reaches publication closeout and the original author returns an actual discrepancy concerning implementation that was previously judged complete
- **THEN** the existing original construction loop SHALL deliver the current publication feedback to the same authorized construction owner, even when a previous completion result is still recorded
- **AND** the signed work input SHALL carry the actual `publication_feedback` and the owner's handback SHALL supply actual explanation or repair evidence for that invocation
- **AND** the affected existing commitments and applicable checks SHALL be re-evaluated on the current candidate before the deliverable is closed out, retaining unrelated valid evidence

#### Scenario: One completed CU owns a parent deliverable finding

- **WHEN** a parent request's deliverable reveals a concrete unmet duty in an existing CU or shared design contract after its former children have been judged complete
- **THEN** the parent SHALL use its original publication feedback and formal design or write ownership to deliver that feedback to the original relevant CU or the authorized parent design owner before final closure
- **AND** the original authorized owner SHALL investigate, repair or give evidence-supported explanation; the relevant CU results and parent composition obligations SHALL be re-evaluated where affected, and current unaffected conclusions SHALL be retained
- **AND** the original request SHALL continue the same deliverable and applicable review with the verified response; a design-only request SHALL retain its design-only authorization
- **AND** the existing owner, cancellation, deadline and no-progress behavior SHALL govern the same request throughout its continuation

### Requirement: Independent failures, takeover and per-requirement results are reported from the originals

An independent call that fails SHALL be reported with its role, invoke ID, exit code and its own diagnostic text, together with whether the design has been handed back and whether construction has started. The status text, `goal-report.json` and the same-source `goal-report.md` SHALL state the same cause. When the runner itself fails, the run SHALL end `INTERRUPTED` and the same places, the requirement page and the status wait SHALL read it as a runner interruption carrying the runner's own error, until a later start of that run supersedes it. When a framework fault blocks the formal path, the main session MAY take over construction only after the original author has ended or released write access, within the original authorization and without a concurrent writer; the taking-over author and its subagents SHALL NOT sign independent acceptance, and the formal run SHALL keep its incomplete conclusion. Tool results SHALL land under the requirement or CU actually verified, at `<step>/reports/<execution>/`, and a generated requirement `README.md` SHALL be rebuilt from the originals after each result lands; it SHALL be a projection only.

Enforcement: `harness/scripts/utils/initial-design-delivery.ts`, `harness/scripts/utils/requirement-home.ts`, `harness/scripts/utils/work-unit-tools.ts`, `skills/project/goal-mode/SKILL.md`

#### Scenario: The independent expectation call fails while the design author succeeds

- **WHEN** the independent expectation call exits 1 with `unknown option '--patch'` and the concurrent design author hands back its blueprint
- **THEN** status, JSON, Markdown and the requirement page SHALL show that cause and that the design was handed back while construction has not started

#### Scenario: A takeover result is findable but not accepted

- **WHEN** the main session takes over after a framework fault and runs a named compile bound to the requirement
- **THEN** the result SHALL appear on the requirement page as a named execution, the conclusion SHALL read as not independently verified, and the formal run SHALL remain incomplete

### Requirement: Goal run evidence layer

The system SHALL persist each run under `{paths.features_dir}/<feature>/goal-runs/<run-id>/` (default `doc/features/<feature>/goal-runs/<run-id>/`) with `manifest.json`, `events.jsonl`, per-phase artifacts, and final `goal-report.{md,json}`. `manifest.feature` SHALL be required for new runs.

Enforcement: `harness/scripts/goal-runner.ts`, `harness/scripts/utils/goal-manifest.ts`, `harness/scripts/utils/goal-report-generator.ts`

#### Scenario: Resume requires feature or manifest

- **WHEN** user invokes goal-runner with `--resume <run-id>` without `--feature` and without `--manifest`
- **THEN** runner MUST exit non-zero with a message requiring `--feature` or `--manifest`

#### Scenario: Resume with feature loads single path

- **WHEN** user invokes goal-runner with `--resume <run-id> --feature <f>`
- **THEN** runner loads manifest from `{features_dir}/<f>/goal-runs/<run-id>/manifest.json` and continues from last incomplete phase

### Requirement: Goal runner preflight blocks invalid adapter capability

The system SHALL BLOCKER-fail preflight when `goal_capability` is missing, `unattended` contract is incomplete, `manifest.adapter` is not materialized, adapter entry artifacts are missing, headless CLI is not resolvable, or adapter provenance is `fallback` (no personal setup and no explicit/manifest adapter source).

Enforcement: `harness/scripts/goal-runner.ts`, `harness/scripts/utils/goal-preflight.ts`, `agents/adapter-schema.yaml`

#### Scenario: Missing goal_capability at runner start

- **WHEN** goal-runner starts with an adapter lacking `goal_capability`
- **THEN** preflight exits non-zero before any agent invocation

#### Scenario: Explicit adapter bypasses fallback personal-setup guard

- **WHEN** user invokes goal-runner with `--adapter cursor`, cursor is in `materialized_adapters`, and entry artifacts exist, without `framework.local.json`
- **THEN** preflight passes and runner may start (headless CLI resolvability still enforced)

#### Scenario: Fallback provenance blocks without personal setup

- **WHEN** goal-runner starts without `--adapter`/`--manifest`/`--resume`, no `framework.local.json`, and provenance resolves to `fallback`
- **THEN** preflight exits non-zero with guidance to run `check-personal-setup --ensure`

#### Scenario: Manifest resume provenance not blocked by missing local

- **WHEN** user invokes goal-runner with `--resume <run-id> --feature <f>` and manifest.adapter is materialized
- **THEN** preflight does not fail solely because `framework.local.json` is absent

### Requirement: Device readiness gate before agent_invoke_start

goal-runner MUST 在 capability preflight 之后、`agent_invoke_start` 之前执行**异步**设备就绪门。该门 MUST NOT 复用 `runInvokeCapabilityGate` 的同步实现与其固定 `verdict='FAIL'` + `await_human_capability_gap` 返回语义（后者装不下 boot 等待/解锁/复验，且设备不可用应走 `external_block` 而非静态 capability FAIL）。

执行范围 MUST 由 profile capability 或 `requires_device` 元数据派生，MUST NOT 永久硬编码 `phase === 'ut' || 'testing'`。

门返回三态：`READY`（注入目标后放行）、`BLOCKED`（`external_block`，无 invoke）、`AMBIGUOUS`（HALTED，无 invoke）。未取得 READY 时 MUST NOT 产生 `agent_invoke_start`。

目标 MUST 以 `{serial, targetKind, sessionId}` 经 `extraEnv` 注入子进程，MUST NOT 写入全局 `process.env`。

#### Scenario: 设备不可用不烧 agent 轮次
- **WHEN** 就绪门判定 BLOCKED
- **THEN** events.jsonl 无本 attempt 的 `agent_invoke_start`；结论走 `external_block`，非 capability FAIL

#### Scenario: 无设备需求的 phase 不触发本门
- **WHEN** phase 未声明 `requires_device`
- **THEN** 就绪门不执行，不探测设备、不启动模拟器

#### Scenario: System setup is covered by the lock screen
- **WHEN** the registered unlock flow reveals a focused system boot/upgrade guide window
- **THEN** the readiness gate and runtime bridge SHALL use the fresh unlocked sample and remain BLOCKED; a read-only probe SHALL NOT wake or unlock the device
- **AND** the shared focused-window observation SHALL be consumed by readiness, UT/testing diagnosis and recovery; background packages, historical logs and page text SHALL NOT establish this blocker

#### Scenario: System setup is discovered inside a phase
- **WHEN** UT or testing has not entered its target UI because the current focused window is the system guide
- **THEN** the runner SHALL reuse the phase-entry device gate and bounded condition wait before any defer-and-continue branch; the wait-start event and status views SHALL immediately show the user action
- **AND** recovery SHALL rerun the unfinished phase before dependent phases; timeout SHALL retain WAITING and the existing device_readiness probe, without fabricated PASS or budget reset
- **AND** existing assertion/crash evidence SHALL NOT be overwritten by a later guide observation

### Requirement: Device target immutability within an attempt

`agent_invoke_start` 之后，本 attempt 的 `{serial, target_kind}` MUST 冻结。运行期锁屏 MUST 只允许在**同一 serial** 上恢复并重试原操作一次；恢复失败时当前 attempt MUST 判 INCOMPLETE/`external_block`。切换到模拟器 MUST 只发生在下一 attempt 或 `--resume`，并从阶段起点重跑。

#### Scenario: 禁止真机跑一半热切模拟器
- **WHEN** 运行期真机恢复失败且模拟器策略启用
- **THEN** 当前 attempt 结束为 INCOMPLETE；模拟器仅在下一 attempt 由就绪门选择

### Requirement: In-invocation completion observation

Invocation completion MUST follow the adapter terminal contract or natural process exit. Codex SHALL consume turn.completed/turn.failed; Claude and CodeAgent SHALL consume their shared result envelope; Cursor SHALL request stream-json and require type=result/subtype=success/is_error=false with string result for success. Error result envelopes and non-zero natural exits MUST remain failures. Missing, partial or illegal events, mid-turn retries, silence, and summary PASS/closed MUST NOT establish completion.

A terminal event SHALL enter the existing bounded grace/kill settlement without exceeding the original absolute deadline. Natural process exit with inherited descendant pipes MUST settle through the existing bounded pipe cleanup. Cleanup MUST target only this invocation and MUST NOT terminate a runtime-managed emulator. Terminal parsing MUST NOT upgrade tool-event provenance, usage or image-read qualification.

Enforcement: harness/scripts/utils/agent-invoke.ts, harness/scripts/utils/codex-terminal-events.ts, harness/scripts/utils/claude-envelope.ts

#### Scenario: Work continues after a passing self-check
- **WHEN** an executor writes PASS/closed during a self-check and then edits the product
- **THEN** invocation SHALL continue until its terminal event or natural exit, preserving the later edit

#### Scenario: Agent ended but descendant retains its pipe
- **WHEN** terminal occurs or the agent naturally exits while an invocation descendant retains stdout
- **THEN** bounded cleanup SHALL settle the invocation without waiting for the long hard timeout or killing a runtime-managed emulator

### Requirement: Managed emulator session lifecycle

模拟器 MUST 由 runner 起停并置于 detached 独立进程组，MUST NOT 成为 agent 进程的子进程。会话 MUST 记入 `<report_dir>/device-session.json`（pid + 启动时间 + 可执行文件 + profile 四元组、目标 serial、`started_by_run`、启动状态）。

回收 MUST 只针对本 run 启动的实例：用户既有实例可作为 target，但 MUST NOT 被关闭。所有权 MUST 由四元组确认以防 PID 重用。

清理语义 MUST 诚实收窄：正常退出与 SIGINT/SIGTERM 时清理；runner 崩溃后 MUST NOT 假装自清，改由下次启动或 `--resume` 依 `device-session.json` 对账进行有界回收。

`target_kind` MUST 由正面证据判定——本 run 启动或可关联既有 Emulator profile/process 的 serial 判 `emulator`，经已验证 HDC 属性组合确认判 `physical`，其余判 `unknown`。MUST NOT 使用"不是已知模拟器故为真机"的反向推断。

#### Scenario: 崩溃残留由后续 run 对账回收
- **WHEN** runner 崩溃留下托管模拟器
- **THEN** 下次启动/`--resume` 依 session 文件确认所有权后有界回收；用户自起实例不受影响

### Requirement: Conditional early validation of declared product layers

当 phase chain 含 testing（或确需 product snapshot）时，goal-runner MUST 在 run/manifest 创建之后、**整个 run 的第一个 phase agent invocation 之前**用 `computeProductSourceSnapshotDetail` 检查产品源码目录快照。目录取自工程结构（平台构建声明的包、旧分层目录或平台源码目录）。至少一个目录存在且快照可读时，缺失目录按空目录处理；全部缺失时快照不可核实。校验失败 MUST 写 `phase_halt` 与 `run_end=HALTED`（MUST NOT 在建 run 前裸退，否则无可监控 run 且无法表达 resume）。`--resume` MUST 重检。调用前后的写界快照 MUST 继续覆盖全部产品源码目录，以发现新增和删除的源码。

#### Scenario: 部分声明层缺失
- **WHEN** chain 含 testing，五个声明层中一个目录缺失，其余四个可读取
- **THEN** 启动快照可用，运行器继续派发；缺失层后来新增的文件参与快照比较

#### Scenario: 全部声明层缺失
- **WHEN** chain 含 testing 且所有声明的产品层目录都不存在
- **THEN** run 建立后、spec 的 agent invocation 之前即 `run_end=HALTED`

#### Scenario: 无 testing 的链路不受影响
- **WHEN** chain 为 spec-only / plan-only / ut-only
- **THEN** 不执行该早检，不因永不访问的目录失败

### Requirement: Device-blocked failures reuse external_block classification

设备环境阻断（含锁屏）MUST 归入既有 `FailureKind` `external_block`，MUST NOT 落入 `code_regression`，MUST NOT 触发内容修复 retry。MUST NOT 为此新建平行分类体系。

#### Scenario: 锁屏不触发改码重试
- **WHEN** ut 因设备锁屏失败
- **THEN** goal 分类为 `external_block`，指引指向修环境而非改代码

### Requirement: Goal runner exposes a versioned reconciliation observation
The runner SHALL derive `ReconcileObservation@1` from authoritative events and process state, including phase outcomes, blocker actionability, deterministic defects, used budgets, repeated-round fingerprints, invalidatable phases, timeouts, interrupts, and API disconnects. Enforcement SHALL be implemented in a dedicated utility extracted from `harness/scripts/goal-runner.ts`.

#### Scenario: Existing action behavior is captured before rewiring
- **WHEN** boundary extraction runs against locked runner fixtures
- **THEN** emitted event, verdict, and action sequences SHALL remain unchanged

### Requirement: Attended and detached delivery share current execution facts

Attended and detached delivery SHALL consume the same current work-unit evidence, retain the original authorization and handback, and continue within the existing owner, budget and deadline.

Enforcement: `harness/scripts/goal-phase-runtime.ts`, `harness/scripts/utils/work-unit-construction.ts`, `harness/scripts/utils/work-unit-completion.ts`

#### Scenario: The attended author returns a signed result
- **WHEN** the same work unit is subsequently resumed detached
- **THEN** applicable conclusions and pending author feedback come from the same accepted originals

### Requirement: Process-level safety guards remain enforced by the driver

Explicit user deadlines and cancellation, concrete tool timeouts, native output-silence protection, bounded child cleanup, owner/fence validation, device gates, source-write protection, usage capture and detached survival SHALL remain enforced. Default total turns, per-phase content retries, default process wall limits and timeout-count escalation SHALL NOT control new execution. A timeout or interrupted invocation SHALL retain unknown work and originals rather than sign product completion.

Enforcement: `harness/scripts/goal-phase-runtime.ts`, `harness/scripts/utils/agent-invoke.ts`

#### Scenario: A concrete tool exceeds its actual grant
- **WHEN** a tool exceeds its explicitly granted timeout
- **THEN** existing bounded cleanup applies and the observed failure or unknown result reaches the shared current view without a synthetic successful tool end

### Requirement: Detached runner honors handoff mailbox at phase boundaries

The runner SHALL poll the run-bound handoff mailbox only at safe phase boundaries, validate the current epoch, quiesce cooperatively, and release projections without deleting `run-control@1`. For non-orphan owners, session↔process conversion MUST use this mailbox handoff. Only an `orphaned_session` MAY bypass mailbox handoff after explicit user authorization by using the existing `--force-resume` / `forceTakeoverRunOwner` epoch takeover; automated supervision MUST NOT trigger this exception.

Enforcement: `harness/scripts/goal-runner.ts`, `harness/scripts/utils/goal-run-control.ts`, `skills/project/goal-mode/SKILL.md`

#### Scenario: Session requests return from unattended mode

- **WHEN** a valid session-target handoff request is present after a phase boundary
- **THEN** the detached runner SHALL quiesce and permit the session owner to acquire the next epoch before any further phase starts

#### Scenario: User explicitly takes over an orphaned session as a process

- **WHEN** the session lease has expired into `orphaned_session` and the user authorizes `--force-resume --detach`
- **THEN** `forceTakeoverRunOwner` SHALL acquire `epoch+1` for the process without requiring a mailbox request, and the supervisor SHALL remain uninvolved

### Requirement: Loop and process fuses remain distinct

Business convergence SHALL use the existing completed comparable acceptance evaluation. Unknown evidence, an unended invocation, identical cached results or repeated metadata SHALL NOT manufacture a comparison or no-progress. Actual process safety guards and read-only monitor polling limits SHALL remain separate from business completion.

#### Scenario: Monitor polling limit ends
- **WHEN** a monitor reaches its read-only polling limit
- **THEN** it stops polling without terminating an otherwise active detached run

### Requirement: Headless goal runs pin an explicit adapter model

The runner SHALL resolve task-explicit selection before the exact launching foreground request configuration, freezing the complete native model ID, provider route and applicable reasoning settings in adapter_model_pin. All execution projections SHALL derive from this sole source. Formal IDs SHALL be precisely matched against native metadata or a native exact-selection contract, without framework fuzzy matching. A missing or unreplayable selection SHALL wait before paid requests. Old pin formats remain readable without rewriting their identity hashes; execution requires sufficient replay information. approved_models SHALL be ignored with one startup warning and SHALL NOT authorize substitution. Native model mismatch SHALL cancel the current invocation and prevent later dispatch or acceptance as passed.

Enforcement: `harness/scripts/goal-runner.ts`, `harness/scripts/utils/agent-invoke.ts`, `harness/scripts/utils/goal-manifest.ts`, `harness/scripts/utils/goal-manifest-cli.ts`

#### Scenario: Replay flags carry the pinned model

- **WHEN** a run is started with `--adapter-model <id>` and the effective adapter is codex/claude/codeagent/cursor/opencode
- **THEN** the formal phase invocation and the vision canary probe argv SHALL carry the model as `--model <id>` (codex/claude/codeagent/cursor) or `-m <id>` (opencode), and the resolveHeadlessInvokePlan call used only for binary validation SHALL NOT carry it

#### Scenario: Unsupported adapter fails fast on a pin

- **WHEN** `--adapter-model` is supplied, or the loaded manifest / successor inheritance carries an `adapter_model_pin`, and the effective adapter is chrys or generic
- **THEN** the run SHALL BLOCKER-fail during single-point pin adjudication, before any manifest identity computation or plan construction

#### Scenario: Missing selection waits before a paid request

- **WHEN** no `--adapter-model` is supplied, the loaded manifest has no `adapter_model_pin`, and no successor inheritance carries a pin
- **THEN** the launching request SHALL supply the binding or execution SHALL wait without a backend default

#### Scenario: Pin binds the canary receipt and its admissibility

- **WHEN** an explicit `--adapter-model` pin is present
- **THEN** the vision canary receipt SHALL record `model = complete binding projection`, and a canary SHALL only be admitted or skipped when its complete binding matches; observed mismatch SHALL stop execution but SHALL NOT become a pin source

### Requirement: Adapter model pin lifecycle is adjudicated at a single point

The final model pin SHALL be decided by exactly one pure function (`resolveFinalModelPin`) wired after adapter reconciliation and before manifest identity computation. Fresh, fresh-with-manifest, resume, force-resume, successor, and adapter-change authorization SHALL follow the documented matrix: a resume or manifest-bound drift requires `--override-manifest`; a resume that changes both adapter and model requires both `--override-adapter` and `--override-manifest`; `--force-resume` SHALL NOT bypass pin drift; a successor's explicit `--adapter-model` is a birth input that overrides the inherited value without `--override-manifest`, and a successor that changes adapter SHALL require `--override-adapter` with a new model. `adapter_model_pin` SHALL enter the manifest identity hash only when the key is present, so old manifests without the key remain compatible. Tampering with the pin value while stopped SHALL surface through the existing `manifest_identity_drift` path.

Enforcement: `harness/scripts/goal-runner.ts`, `harness/scripts/utils/goal-manifest-cli.ts`, `harness/scripts/utils/goal-manifest.ts`

#### Scenario: Resume with a drifted pin requires override-manifest

- **WHEN** a resume supplies `--adapter-model` differing from the frozen manifest pin (or adding a new pin) without `--override-manifest`
- **THEN** the run SHALL BLOCKER-fail during `resolveFinalModelPin`

#### Scenario: Resume replacing adapter and model requires both overrides

- **WHEN** a resume supplies `--adapter-model` while also changing the effective adapter and lacks either `--override-adapter` or `--override-manifest`
- **THEN** the run SHALL BLOCKER-fail rather than partially authorize the change

#### Scenario: Successor may override the inherited pin at birth

- **WHEN** a successor run supplies an explicit `--adapter-model` over the inherited source pin
- **THEN** the explicit value SHALL win without `--override-manifest`, and a successor that changes adapter without `--override-adapter` plus a new model SHALL BLOCKER-fail

#### Scenario: Old manifest without the pin key stays compatible

- **WHEN** loading a manifest that has no `adapter_model_pin` key
- **THEN** identity computation SHALL not add the key, read-only access SHALL remain valid, while execution waits for authorized binding, and no drift shall be reported for the absent key

#### Scenario: Tampered pin surfaces as manifest identity drift

- **WHEN** a stopped run's `adapter_model_pin.value` is altered without touching the birth event baseline
- **THEN** the resume SHALL report `manifest_identity_drift` for the `adapter_model_pin` field

### Requirement: Build-generated source files are classified, not treated as violations

goal-runner 在 testing 阶段 invoke 前后快照 diff 的消费处（violation 裁决时刻，早于receipt/journal/gate）MUST 将变更逐项交由 profile 生成物分类器判定。三判据全中的条目MUST 降级为 `testing_generated_file_change` 事件（透明记录文件清单），MUST NOT halt、MUST NOT 进入 run 终止态（`--resume` 不受影响）：

1. 路径等于根 build-profile.json5 某 `modules[].srcPath + '/BuildProfile.ets'`（模块根，
   任意嵌套目录 MUST NOT 进入例外）；
2. 变化类型仅 added/modified（removed/type-changed MUST 维持 violation）；
3. 盘上现内容为合法 hvigor 模板结构（模板外零多余语句）且四常量值与 attempt 冻结配置
   推导结果逐值一致。

混合场景（真违规与生成物并存）MUST 维持 violation 与 halt，violation 事件的 `changed`
MUST 只列真违规，生成物 MUST 单列 `generated_changed` 字段。分类器不可用或判定异常时
MUST 全部按 violation 处理（fail-closed）。快照采集范围与算法 MUST NOT 因此改变。

#### Scenario: hvigor 合法重写模块根 BuildProfile.ets
- **WHEN** testing invoke 内 harness 构建重写三个模块根的 BuildProfile.ets，内容与冻结
  配置推导一致
- **THEN** 记 `testing_generated_file_change` 事件，不 halt，receipt/journal/gate 照常，
  同 run 后续 `--resume` 不被拒绝

#### Scenario: 篡改的 BuildProfile.ets 仍是违规
- **WHEN** 变更文件含模板外语句，或常量值与冻结配置推导不符，或文件被删除/变类型
- **THEN** 维持 `testing_write_violation` 终止态语义

### Requirement: Device-test build configuration is frozen per attempt

goal-runner MUST 在 testing attempt 开始时解析并冻结 {product, buildMode}，并经环境变量`HARNESS_DEVICE_TEST_PRODUCT`/`HARNESS_DEVICE_TEST_BUILD_MODE` 同发 agent 与 gate harness、直传生成物分类器（三方同源）。注入前 MUST 对目标键执行大小写无关清理后只写唯一大写键。agent 在其子进程内临时覆盖这两个变量属不受支持行为；生成物与冻结值不符MUST 判 violation（fail-closed）。

#### Scenario: agent 内临时覆盖不导致分类漂移
- **WHEN** agent 子进程内以不同 buildMode 触发构建，生成物常量与冻结配置不符
- **THEN** 分类器按冻结配置判定为 violation，不采用 agent 侧环境值

### Requirement: Device results are bound to the authorized object

A work unit SHALL use the actual device tool results for the candidate or explicitly authorized installed object. An accepted installed identity, actual executable plan, native assertion results and available case observations SHALL be retained in the same execution. Independent verification SHALL use those originals. Missing identity, a wrong package, and unavailable evidence SHALL leave the applicable result unverified.

On a new verification-only Goal request, `--verify-built-candidate-with-install` SHALL select building and testing the current source candidate with an authorized replacement install. The runtime MUST verify that the original user request explicitly authorizes both the build and replacement, and that the intended application package and authorized device can be bound. Selecting compile, UT, or testing, naming a package or device, and supplying the option are each insufficient to grant replacement. A request to keep the installed object SHALL preserve its installation. Ambiguous, conflicting, or missing authorization SHALL leave the affected observation without evidence. Applicable authorized checks SHALL continue.

Device cases SHALL use the authorized object for the entire execution. Device UT may load a test module from the same candidate only when the original request explicitly asks for device UT and grants replacement of that same application bundle. Keeping the installed object, granting replacement of the main application alone, or forbidding test-module installation SHALL forbid that UT installation. The affected UI or UT observation SHALL remain without evidence if its execution requires a prohibited replacement. The grant SHALL NOT authorize uninstallation or clearing data.

Enforcement: `profiles/hmos-app/harness/providers/device-test-request.ts`, `harness/scripts/utils/work-unit-tools.ts`, `harness/scripts/utils/work-unit-completion.ts`, `harness/scripts/utils/work-unit-construction.ts`, `skills/reference/device-testing-workflow-detail.md`

#### Scenario: Requested tools do not imply a replacement install

- **WHEN** a verification-only request specifies testing or a package and device without authorizing a build and replacement installation of the source candidate
- **THEN** the runtime SHALL perform no replacement on the strength of those selections and SHALL report the affected source-candidate observations as missing evidence if they require that install

#### Scenario: Source candidate verification includes a separately authorized device UT

- **WHEN** the original user requests device UT and explicitly authorizes replacement of the same bundle on the bound device without limiting the grant to the main application
- **THEN** the runtime MAY load that test module and SHALL credit the result only when the originals identify that candidate, object and device
- **AND** a request selecting only `ut` SHALL be able to reach the authorized build and device UT, with no UI testing obligation. A host-only UT profile SHALL keep its execution local

#### Scenario: An assertion and an end-of-case observation describe different states

- **WHEN** a valid native assertion records an intermediate state and the test later moves to another state
- **THEN** the assertion can establish the intermediate fact while the final image identifies the ending observation

#### Scenario: Visual originals establish the effect of a difference

- **WHEN** independent verification compares current observations and applicable user sources
- **THEN** satisfaction SHALL establish the shared requirements and one complete supported reading. An incorrect layout, a missing required image, or a new duplicate of an available reusable resource serving the same purpose SHALL be a counterexample when the originals establish a violation of a shared requirement or rule out every supported reading
- **AND** visual-only differences in color, rounding, font weight or other minor styling that leave layout and behavior intact SHALL default to suggestions. Explicit user requirements, including pixel-level fidelity, SHALL govern the affected details. Unavailable necessary observations SHALL be reported as missing evidence

### Requirement: Timeout attribution follows the freshness decision table

For a timed-out attempt the classifier SHALL apply, in order: stale summary → `agent_timeout`; fresh summary containing any integrity blocker → `framework_integrity_block`; fresh summary with a non-empty blocker set consisting entirely of `framework_bug` → `framework_bug`; otherwise (mixed or content-only) → `agent_timeout`. The all-framework_bug branch SHALL require `blockers.length > 0`.

Enforcement: `harness/scripts/utils/goal-failure-classifier.ts`

#### Scenario: Fresh integrity evidence is not masked by timeout

- **WHEN** an attempt is tree-killed at its timeout budget and the post-kill harness summary (stale_summary=false) contains a framework_drift blocker
- **THEN** classification SHALL be `framework_integrity_block` (halt) rather than `agent_timeout` (free retry)

### Requirement: Retry prompts carry continuation context decoupled from the content-retry budget

The runner SHALL derive continuation from the current phase's most recent attempt window independently of the retries counter. Whenever continuation is non-null, the prompt SHALL include prior-failure evidence matched to the cause. If the harness did not produce a readable summary, the runner SHALL include a bounded excerpt of the current attempt's harness error output and SHALL classify a parser/schema/artifact load failure as an artifact/gate failure rather than defaulting to `code_regression`. `harness_start`/`harness_end`/`phase_verdict` events SHALL carry `invoke_id`; legacy logs without it SHALL be windowed by event order.

An attempt that produced no failure fact SHALL NOT be given a failure attribution. The presence of a summary SHALL NOT by itself count as a failure fact: the summary SHALL additionally state a failure, meaning `verdict` is not `PASS` or `blockers` is non-empty; a summary without a `verdict` SHALL be treated as stating a failure (fail-closed). Independent runtime failure facts — timeout, API error, empty agent output, operator interrupt, agent failure, a non-zero harness exit, a closure finalization error, or actionable defects or unverified items — SHALL each remain sufficient on their own. When neither holds, the runner SHALL NOT emit `failure_kind_classified` on the `phase_verdict` event, SHALL NOT emit `phase_outcome.failure_kind`, and SHALL NOT synthesize a blocker signature. This SHALL apply to a round blocked from advancing, including a `PASS` round whose advance is blocked by an open closure and whose action is therefore `retry`; the round's `verdict`, `advance_blocked` and `action` SHALL be unchanged, and `advance_block_reason`, `assess_recommendation.reason` and the blocker list SHALL continue to be recorded.

Enforcement: `harness/scripts/goal-runner.ts`, `harness/scripts/utils/goal-runner-phase.ts`, `harness/scripts/goal-phase-runtime.ts`, `harness/scripts/utils/goal-failure-classifier.ts`

#### Scenario: YAML parse failure reaches the next attempt

- **WHEN** a spec harness exits before summary generation with `BLOCK_AS_IMPLICIT_KEY`
- **THEN** the next prompt includes that error and affected artifact context instead of generic source-code rollback guidance

#### Scenario: Resume into a fresh phase injects nothing

- **WHEN** the runner restarts with --resume and the current phase has no historical agent_invoke_start
- **THEN** continuation SHALL be null and the prompt SHALL contain no continuation blocks

#### Scenario: A closure-blocked PASS round carries no failure kind

- **WHEN** a phase attempt ends with `verdict=PASS`, an empty blocker list, a zero harness exit, no agent-level failure signal, and is held back with `advance_blocked=true` / `advance_block_reason=closure_open` so its action is `retry`
- **THEN** the `phase_verdict` event SHALL NOT carry `failure_kind_classified` and its `reconcile_observation.phase_outcome` SHALL NOT carry `failure_kind`
- **AND** the same event's `verdict`, `advance_blocked` and `action` SHALL be unchanged

#### Scenario: A PASS round with a runtime failure fact keeps its attribution

- **WHEN** a phase attempt reports `verdict=PASS` with no blockers but the agent timed out, failed, produced no output, or the harness exited non-zero
- **THEN** the attempt SHALL still be attributed and `failure_kind_classified` SHALL still be emitted

### Requirement: Dead runs never project as RUNNING

Liveness SHALL use actual invocation/tool events, their recorded grants and current owner/process observations. An unended harness exceeding its actual grant may be stalled; missing grants SHALL NOT be replaced by old default phase timeouts. Event-only history SHALL remain readable for liveness and elapsed time even if completion originals are missing. Liveness SHALL NOT establish business completion or seal a missing native/tool end.

Enforcement: `harness/scripts/utils/goal-progress.ts`

#### Scenario: An actually granted tool is dangling
- **WHEN** an unended harness has exceeded its recorded timeout and activity is stale
- **THEN** the projection reports the applicable liveness fault while business evidence remains unsatisfied

#### Scenario: A partial history has no timeout grant
- **WHEN** only historical activity events are available and no actual grant was recorded
- **THEN** elapsed activity remains readable, the deadline remains unknown, and no default manifest timeout is borrowed

### Requirement: Abnormal exit writes a terminal event

On any abnormal termination (catchable signal, uncaught exception, or process exit), the runner SHALL write `run_end{status:"INTERRUPTED"}` to `events.jsonl` synchronously and idempotently before releasing locks, so an interrupted run is never silent. A normal terminal `run_end` SHALL suppress the interrupted event. The projection SHALL treat `INTERRUPTED` as a terminal status and SHALL NOT apply freshness degradation to it.

Enforcement: `harness/scripts/goal-runner.ts`, `harness/scripts/utils/goal-progress.ts`

#### Scenario: Signal writes INTERRUPTED before async cleanup

- **WHEN** the runner receives a catchable signal (`SIGINT`/`SIGBREAK`) or crashes mid-run
- **THEN** `run_end{status:"INTERRUPTED"}` SHALL be appended (via `appendFileSync`) before any asynchronous tree-kill, and only once even if multiple exit hooks fire

#### Scenario: INTERRUPTED projects as terminal

- **WHEN** `events.jsonl` contains a `run_end{status:"INTERRUPTED"}`
- **THEN** projection SHALL report status `INTERRUPTED` and liveness `DONE`, and freshness degradation SHALL be a no-op

#### Scenario: Windows SIGBREAK is registered

- **WHEN** running on Windows where `SIGTERM` is not catchable
- **THEN** the runner SHALL register `SIGBREAK` (Ctrl-Break / console close) so a graceful host signal still writes the terminal event

### Requirement: Blocker actionability joins the decision ladder at a single position and splits timeouts in four steps

Aggregated blocker actionability SHALL enter the decision ladder after safety terminals and transient API handling, before content retry/no-progress and closure routing. Toolchain or genuine external blockers SHALL use their existing operator/external defer path. Agent-fixable blockers SHALL retry or produce trusted responsible-phase repair candidates. Quality blockers MUST NOT be classified `human_only`, parked for a signature, or routed to `await_human_gate_deferral`; required evidence gaps SHALL remain FAIL/UNVERIFIED or capability-missing according to whether capability was available. Timed-out attempts SHALL preserve the same distinction. Agent-written assumptions remain report-only and never authorize a transition.

Enforcement: `harness/scripts/goal-runner.ts`, `harness/scripts/utils/goal-failure-classifier.ts`, `harness/scripts/utils/quality-axes.ts`

#### Scenario: only a real toolchain blocker waits for the operator

- **WHEN** the only BLOCKER is an unavailable external toolchain capability
- **THEN** the runner SHALL use the existing external/operator path and SHALL not describe it as quality confirmation

#### Scenario: unsigned quality item no longer exists

- **WHEN** machine evidence for a required quality obligation is missing
- **THEN** the outcome SHALL be repair/evidence FAIL or capability defer, never `await_human_gate_deferral`

### Requirement: Attempt reporting uses four orthogonal axes

Halt reporting for no-progress-family reasons SHALL be synthesized from per-attempt records on four orthogonal axes — agent termination (timeout/exit0/error) × harness verdict (PASS/FAIL/unavailable) × transition (advanced/advance_blocked/halted/retried) × artifact delta (changed/unchanged/restored) — rendered as a per-attempt timeline; summaries SHALL NOT present overlapping axes as mutually exclusive counts.

Enforcement: `harness/scripts/utils/goal-report-generator.ts`, `harness/scripts/goal-runner.ts`

#### Scenario: the incident's i2 is reported on both axes instead of miscounted

- **WHEN** an attempt both timed out and produced a harness PASS blocked from advancing
- **THEN** the timeline SHALL show `timeout × PASS × advance_blocked` for that attempt and totals SHALL reconcile with the number of attempts

### Requirement: Observed adapter model is append-only telemetry

After each invocation the runner MAY parse the structured events file's init record through the shared envelope parser and append an `adapter_model_observed` event (`phase`, `invoke_id`, `adapter`, `model`, `source`); it SHALL NOT rewrite the frozen manifest or the pre-run `adapter_probe` event, SHALL NOT mint capability receipts for telemetry, and the observed model SHALL NOT feed vision-capability truth or any policy branch. Reports project the latest observation.

Enforcement: `harness/scripts/goal-runner.ts`

#### Scenario: the incident's MiniMax identity becomes visible without touching trust surfaces

- **WHEN** the events file's init record reports `"model":"MiniMax-M2.7"`
- **THEN** an `adapter_model_observed` event SHALL carry it while the manifest bytes and capability routing stay unchanged

### Requirement: Preflight before agent_invoke_start

goal-runner MUST 在每 phase 每 attempt 的 agent_invoke_start 事件之前执行共享工具链 preflight（初跑与 --resume 均重检）；探测到显式前置能力缺口（deveco_toolchain_missing / deveco_toolchain_capability_failed 类 prerequisite code）时 MUST NOT 产生 agent_invoke_start，MUST 直接写 run_end=HALTED 与 halt_reason=await_human_capability_gap 并以非零退出。该 halt MUST NOT 计入 CUMULATIVE_HALT_FAMILY（agent 未开跑，无累计语义）。

#### Scenario: 缺口不烧 agent 轮次
- **WHEN** phase 前置能力缺口存在且 goal-runner 启动该 phase attempt
- **THEN** events.jsonl 无本 attempt 的 agent_invoke_start；run_end=HALTED，halt_reason=await_human_capability_gap

#### Scenario: resume 重检
- **WHEN** 用户修好环境后 --resume
- **THEN** preflight 重检通过，attempt 正常产生 agent_invoke_start；仍缺口则再次首触 halt

#### Scenario: 运行后失败不入本通道
- **WHEN** ut/testing 运行后产生 ohos_test_sign_gap 等 failure_kind
- **THEN** 走既有 toolchain 失败分类语义，不触发 await_human_capability_gap

> **Enforced by:** `harness/scripts/goal-runner.ts`, `harness/scripts/utils/goal-runner-phase.ts`

### Requirement: Goal monitor provides bounded notification reads

The system SHALL provide `harness/scripts/goal-monitor.ts` as a read-only bounded monitor over goal run evidence. The monitor MUST read existing run evidence and live progress projection without starting, resuming, killing, or mutating a goal run.

Enforcement: `harness/scripts/goal-monitor.ts`, `harness/scripts/utils/goal-progress.ts`

#### Scenario: Phase verdict produces notification

- **WHEN** `events.jsonl` contains a `phase_verdict` event after the supplied `--since-event` cursor
- **THEN** `goal-monitor --markdown` SHALL emit one agent-facing notification containing the phase, verdict/action, current run status, next phase when available, and evidence paths

#### Scenario: Bounded timeout is no-op

- **WHEN** no notification-worthy event appears before `--max-seconds`
- **THEN** `goal-monitor` SHALL exit successfully with a no-op result and MUST NOT alter any goal run files

#### Scenario: Monitor timeout is harmless

- **WHEN** a host shell or tool kills `goal-monitor` before it returns
- **THEN** the goal run SHALL remain unaffected because the monitor is read-only

### Requirement: Goal monitor uses stable event cursors

The system SHALL define `event_index` as the zero-based line index in `events.jsonl`. `goal-monitor --since-event <n>` SHALL only edge-notify on events with index greater than `<n>`, while still using the complete event stream to compute current status.

Enforcement: `harness/scripts/goal-monitor.ts`, `harness/scripts/utils/goal-progress.ts`

#### Scenario: Since-event filters old verdicts

- **WHEN** a run contains prior `phase_verdict` events at or before `--since-event`
- **THEN** `goal-monitor` MUST NOT emit those old verdicts as new edge notifications

#### Scenario: Cross-turn recovery summarizes current state

- **WHEN** an agent resumes monitoring without reliable in-memory `last_seen`
- **THEN** the monitor SHALL allow the agent to rebuild current state and recent verdicts from `events.jsonl` and live projection without requiring a persisted notified marker

### Requirement: Heartbeat notifications are throttled by event time

The system SHALL treat ACTIVE heartbeat summaries as notification-worthy only when the run has had no phase-changing event for at least `SOFT_STALL_MS = 10min` according to event/live snapshot timestamps, not according to the duration of the current monitor invocation.

Enforcement: `harness/scripts/goal-monitor.ts`, `harness/scripts/utils/goal-progress.ts`

#### Scenario: Short monitor does not trigger heartbeat by itself

- **WHEN** `goal-monitor --max-seconds 240` waits for a running phase with no phase verdict
- **THEN** the 240 second local wait alone MUST NOT produce a heartbeat notification unless the event-time threshold is already crossed

#### Scenario: Same-phase heartbeat deduplicates

- **WHEN** multiple monitor calls observe the same phase after a low-frequency heartbeat summary was already emitted for the same status window
- **THEN** subsequent calls MUST NOT emit duplicate heartbeat summaries unless the threshold boundary or material status summary changes

### Requirement: Hard liveness anomalies edge-notify once

The system SHALL surface hard liveness anomalies (`STALLED`, `ORPHAN_SUSPECTED`) as `goal-monitor` notifications, but MUST edge-trigger them: a given anomaly SHALL be emitted only when new evidence (a higher `event_index`) has appeared past `--since-event`. An orphaned or hard-stalled run whose event stream is frozen MUST NOT re-emit an identical liveness notification on every monitor call; subsequent calls SHALL fall through to the bounded no-op.

Enforcement: `harness/scripts/goal-monitor.ts`

#### Scenario: Stalled run notifies once then deduplicates

- **WHEN** a run is `STALLED`/`ORPHAN_SUSPECTED` with no newer events and the agent passes the previously returned `event_index` back as `--since-event`
- **THEN** the first call SHALL emit a `liveness` notification and a subsequent call with no newer events SHALL return a bounded no-op instead of repeating it

### Requirement: Completed phase durations stop at completion

The system SHALL project completed phase durations using an `ended_at` timestamp rather than current time. Normal `ended_at` SHALL come from the phase `phase_verdict.ts`; legacy or recovery gaps MAY fall back to the next phase `phase_start.ts` or `run_end.ts`.

Enforcement: `harness/scripts/utils/goal-progress.ts`

#### Scenario: Passed phase duration remains stable

- **WHEN** a phase has a `phase_start` and subsequent `phase_verdict`
- **THEN** `goal-status` and `goal-monitor` projections SHALL report that phase duration as `phase_verdict.ts - phase_start.ts`, regardless of the current time

#### Scenario: Running phase duration still grows

- **WHEN** the current phase has started but has not ended
- **THEN** progress projection SHALL continue reporting duration as current time minus the phase start time

### Requirement: Cursor headless invoke uses cursor-agent or agent with positional prompt

The system SHALL invoke Cursor goal phases via `cursor-agent` (fallback `agent`) with `-p`, passing the phase prompt as a positional argv element; it SHALL NOT use `cursor agent --print`. On Windows `.cmd` shims it SHALL use `cross-spawn` for spawn.

Enforcement: `harness/scripts/utils/agent-invoke.ts`, `agents/cursor/adapter.yaml`, `harness/package.json`

#### Scenario: Cursor plan uses positional prompt in argv

- **WHEN** goal-runner resolves headless plan for adapter `cursor`
- **THEN** invoke plan passes prompt as the final argv element (not via shell string concatenation)

#### Scenario: Headless CLI PATH check for structured adapters

- **WHEN** goal-runner preflight runs for adapter `claude`, `codex`, or `cursor`
- **THEN** preflight BLOCKER-fails if the headless binary is not resolvable on PATH

### Requirement: No non-final status carries bare COMPLETED semantics

The run-level status enum SHALL distinguish `CHAIN_SLICE_COMPLETED` (this run's phase slice succeeded), `AWAITING_HUMAN_REVIEW` (pending must-review items, P0 waivers, fidelity caps, or missing receipts), `FEATURE_INCOMPLETE`, and `FEATURE_COMPLETED`. `FEATURE_COMPLETED` SHALL appear only when `verify-feature-completion` returns VALID. A truncated-chain run's report SHALL state the covered slice explicitly and point to the feature-level verdict. Enum naming SHALL be aligned with goal-mode-unattended-survival's terminal projection before implementation (shared types single point).

Enforcement: `harness/scripts/utils/goal-report-generator.ts`, `harness/scripts/goal-{runner,status}.ts`, goal-report schema

#### Scenario: truncated chain success does not read as feature completion

- **WHEN** a run with chain [ut, testing] finishes green while spec/plan/coding/review closures predate it
- **THEN** its status SHALL be CHAIN_SLICE_COMPLETED with an explicit slice annotation, and feature status SHALL come only from verify-feature-completion

### Requirement: Completion reads the independently established current candidate result

Work-unit completion SHALL recompute from original user commitments, the current candidate, native tool evidence and the independently accepted return. A missing or invalid required observation SHALL leave that outcome open.

Enforcement: `harness/scripts/utils/work-unit-completion.ts`, `harness/scripts/utils/feature-assessment.ts`

#### Scenario: A prior PASS references a changed candidate
- **WHEN** actual product or test inputs change
- **THEN** assessment reports the current evidence gap

### Requirement: Headless transport does not confer business authority

The task SHALL respect the original user authorization, even when its transport runs unattended. Assumptions recorded for audit SHALL NOT change a product result.

Enforcement: `harness/scripts/goal-phase-runtime.ts`, `harness/scripts/utils/goal-run-control.ts`, `harness/scripts/utils/headless-assumptions.ts`

#### Scenario: A detached tool asks to expand scope
- **WHEN** the necessary write falls outside the original or accepted scope
- **THEN** the original authorization still controls permission

### Requirement: Locked HarmonyOS devices use one bounded keypad reveal

设备就绪门的自动解锁 SHALL 固定执行 `wake → snapshot → reveal at most once → fresh snapshot → validate → input → verify`。只有当第一快照确认同一设备处于锁屏、无明确冷却且没有完整可信 PIN 键盘时才执行一次非秘密上滑；reveal 后 MUST 重新读取同源快照，MUST NOT 复用旧快照或以 sleep/多轮盲手势替代状态迁移。

Enforcement: `harness/scripts/utils/device-unlock-helper.ts`, `harness/scripts/utils/device-readiness-deps.ts`, `profiles/hmos-app/harness/device-recovery-bridge.ts`

#### Scenario: 时钟态经一次 reveal 展示 PIN 键盘

- **WHEN** wake 后快照确认锁屏、冷却状态为 `not_cooldown`，但 PIN 键盘不完整
- **THEN** helper 执行一次 reveal 并重新取快照
- **AND** 只有新快照通过全部 PIN 校验后才输入登记凭据

#### Scenario: Reveal 后仍不可信则零输入

- **WHEN** reveal 后快照仍缺键、重复数字、几何异常、锁屏身份不明，或冷却状态为 `cooldown`/`ambiguous`
- **THEN** helper 不输入任何凭据并返回稳定的阻塞 rule id

### Requirement: PIN and cooldown parsing are scoped and privacy-safe

HarmonyOS 锁屏 parser MUST 只在 `Digital_PSD_Input_Tip` 容器内识别 PIN 数字键，单键值 SHALL 优先读取 `originalText` 并在其为空时读取 `text`，且完整键盘 MUST 同时满足 0–9 唯一、bounds 有效和三列四行几何约束。时钟数字与 `numKeyBoard` 字母提示层 MUST NOT 成为 PIN 键。

冷却判定 MUST 只读取认证/Bouncer 子树并返回 `cooldown | not_cooldown | ambiguous`；通知子树和人脸识别失败提示 MUST NOT 造成冷却。任何 unlock outcome 及其在 `device_unlock_attempt`、`device_ready.notes`、`phase_halt.notes` 的投影 MUST NOT 包含 UI 原文、通知内容或凭据。

Enforcement: `harness/scripts/utils/device-readiness-deps.ts`, `harness/scripts/utils/device-unlock-helper.ts`, `harness/scripts/utils/device-readiness-gate.ts`

#### Scenario: 真机键盘 fixture 只产生十个可信键

- **WHEN** parser 读取脱敏真机 stable-keypad fixture
- **THEN** 识别结果恰含唯一 0–9 及其真实坐标
- **AND** `numKeyBoard` 的 ABC/DEF 等提示节点被忽略

#### Scenario: 时钟与人脸提示不触发输入或冷却

- **WHEN** parser 读取仅含锁屏时钟数字或人脸识别失败“重试”提示的 fixture
- **THEN** keypad 为空且 cooldown 为 `not_cooldown`

#### Scenario: 通知可疑词不泄露到任一事件出口

- **WHEN** 通知子树含 retry、disabled 或其他冷却相似词
- **THEN** 该文本不影响冷却判定
- **AND** `device_unlock_attempt`、`device_ready.notes` 与 `phase_halt.notes` 均不包含通知原文

### Requirement: Successful reveal is observable at the readiness gate

设备就绪门 SHALL 在同一次真实锁屏恢复中记录成功的 `device_unlock_attempt`，随后仅在复验设备已解锁时记录 `device_ready` 并允许 agent invocation。

reveal 手势的 velocity 与其命令超时 MUST 出自**同一处操作策略**，MUST NOT 是分散的独立字面量；velocity MUST 落在 HarmonyOS `uitest uiInput swipe` 的合法域内，超时 MUST 不低于既定下限。二者是否**相容**（手势能在超时内真正完成）MUST 由真机验收证明，MUST NOT 依赖 distance/velocity 的理论时长断言——事故组合（300 px/s + 5s）的理论值 3.07s 小于其超时却在真机上稳定耗时 5.2s，理论断言会放行它。

reveal 命令的执行结果 MUST 进入解锁事实链：设备命令执行事实 MUST 携带 `status`、`signal`、`timedOut` 与枚举化 `errorCode`，MUST NOT 只保留成败布尔。该事实 MUST NOT 携带 `error.message`（含本机绝对路径）、UI 原文、通知内容或凭据。

同一次 unlock attempt MUST 最多执行一次 reveal；reveal 失败 MUST NOT 在同一 attempt 内触发自动重滑。

Enforcement: `harness/scripts/utils/device-readiness-gate.ts`, `harness/scripts/utils/device-readiness-deps.ts`

#### Scenario: 真机自动 reveal 并解锁成功

- **WHEN** 已登记凭据的受支持真机从时钟锁屏态进入设备就绪门，自动 reveal 后识别到可信 PIN 键盘并解锁
- **THEN** 本次 gate 事件包含 `device_unlock_attempt` 且 outcome 为 `succeeded`
- **AND** 后续 `device_ready` 为 PASS，目标 serial 保持不变

#### Scenario: reveal 命令超时被终止

- **WHEN** reveal 手势命令未在其超时内完成并被信号终止
- **THEN** 执行事实记录 `timedOut` 与 `errorCode`，且该事实随解锁结论上浮
- **AND** 本次 attempt 不再发出第二次 reveal

### Requirement: Layout classification requires evidence that reveal succeeded

`layout_unsupported` MUST 只在 reveal **成功**之后、由其后的 UI 快照产生。reveal 未成功时，解锁链 MUST 立即以零输入退出并归因为 `reveal_failed`，MUST NOT 取用 reveal 之后的任何快照做布局结论，MUST NOT 进入重采样窗口。

`reveal_failed` 的判据 MUST 收窄为「reveal 命令自身执行失败或超时」，MUST NOT 吸纳凭据不可用、UI 未稳定或布局不支持等既有形态。其处置指向排查 hdc/设备连通性，MUST NOT 指向真机布局校准——该类归因及其在 `device_unlock_attempt`、`phase_halt` 的投影 MUST NOT 出现「真机校准」类指引。

`reveal_failed` 路径 MUST 为零输入：MUST NOT 发生任何 PIN 点击，MUST NOT 烧毁凭据版本。

Enforcement: `harness/scripts/utils/device-unlock-helper.ts`, `harness/scripts/utils/device-readiness-deps.ts`

#### Scenario: reveal 失败后快照恰为时钟页形态

- **WHEN** reveal 命令被超时终止，其后的 UI 快照呈现 `pin_container_not_found`（容器缺席、识别到 0 个数字键）
- **THEN** 解锁结论为 `reveal_failed` 而非 `layout_unsupported`
- **AND** note 不含「真机校准」指引，且未发生任何 PIN 点击

#### Scenario: reveal 成功后容器持续缺席

- **WHEN** reveal 成功执行，但跑满有界重采样窗口后 PIN 容器仍未出现
- **THEN** 解锁结论仍为 `layout_unsupported`，既有有界观察行为不变

#### Scenario: 归因原样贯通到消费面

- **WHEN** 解锁链以 `reveal_failed` 结束
- **THEN** `device_unlock_attempt.failure_kind` 与 `phase_halt.unlock_failure_kind` 均为 `reveal_failed`
- **AND** 运行期恢复与 profile 侧恢复桥原样透传该归因，不将其压平为处置枚举

### Requirement: Feedback converges through completed comparable observations

The current work unit SHALL keep the observed difference and its closure condition in the author handback. A change in timestamp or invocation identity alone SHALL NOT count as a new completed opportunity or improvement.

Enforcement: `harness/scripts/utils/work-unit-construction.ts`, `harness/scripts/utils/work-unit-completion.ts`, `harness/scripts/utils/goal-failure-classifier.ts`

#### Scenario: A replay has no new product evidence
- **WHEN** an earlier valid assessment is read again without a new author action or verified observation
- **THEN** the replay does not consume another attempt

### Requirement: WAITING-projected halts revalidate before re-invoking the agent

Legacy event streams whose latest halt projects `WAITING` MAY use the existing validation-only resume optimization only to re-run machine gates against unchanged settled invocation evidence. That optimization MUST NOT clear a repair fuse, accept a receipt/signature, or turn an unchanged quality result into PASS. New quality failures SHALL not emit WAITING projections; genuine external prerequisite states retain their existing resume eligibility. Any newer invalidation/backtrack window takes priority.

Enforcement: `harness/scripts/goal-runner.ts`, `harness/scripts/utils/adjudication.ts`

#### Scenario: legacy waiting visual halt revalidates but does not pass by resume

- **WHEN** a legacy visual WAITING halt is resumed with no new machine evidence
- **THEN** the gate MAY run without another agent invocation but SHALL reproduce the current FAIL/UNVERIFIED/defer result rather than release it

### Requirement: Supervisor respects run-control owner responsibility

The feature supervisor SHALL load and validate the selected run's `run-control@1` before entering the existing beacon × `run_disposition` decision core. Missing or corrupt control MUST fail closed. A handoff mailbox is conclusively complete only when the exported canonical handoff validator accepts its full shape, its run identity matches the selected run, and its status is `accepted` or `rejected`; valid pending/consumed, malformed, unknown, or mismatched mailboxes MUST be no-ops. Every session-owner state (`active`, `quiescing`, `released`, `orphaned_session`) MUST return without spawning and without appending run events. Only a process owner SHALL enter the existing decision core, and run terminality MUST remain derived solely from `run_disposition`, never from owner state or open-invocation counts.

Enforcement: `harness/scripts/goal-supervise.ts`, `harness/scripts/utils/goal-supervisor.ts`, `harness/scripts/utils/goal-run-control.ts`

#### Scenario: Released attended run remains attachable

- **WHEN** a run has `owner.kind=session`, `owner.state=released`, and its latest disposition is not terminal
- **THEN** a supervisor one-shot SHALL neither spawn a process nor append an event, and the attended bridge MAY reattach through normal owner CAS

#### Scenario: Orphaned session requires an operator

- **WHEN** a run has `owner.kind=session` and `owner.state=orphaned_session`
- **THEN** the supervisor MUST NOT add `--force-resume`, spawn, or write an event; only a user-authorized takeover MAY proceed

#### Scenario: Released process wakes through the existing core

- **WHEN** a process-owned released run projects external `WAITING` and its same-source condition probe becomes ready
- **THEN** the supervisor SHALL reach the existing decision core and resume according to that core without deriving terminality from `released`

#### Scenario: Malformed complete-looking mailbox fails closed

- **WHEN** a process-owned run contains a mailbox such as `{"status":"accepted"}` or a canonical-looking record bound to another run
- **THEN** the supervisor SHALL neither enter the recovery core nor spawn or append an event

### Requirement: Detached launcher resolves framework runtime independently of consumer cwd

The detached goal launcher SHALL resolve its TypeScript preload module to an absolute framework-owned path before starting the child with the consumer project as its working directory. Consumer project roots MUST NOT be required to install framework runtime dependencies.

After spawning, the launcher SHALL close its parent-owned log descriptor and unref the child, then perform one bounded startup confirmation of at most 30 seconds using the canonical manifest, only events appended after the launch baseline, the existing liveness beacon, and progress status. It SHALL distinguish authoritative `run_start`, a fast terminal `run_end`, child exit/spawn failure, and timeout while the child remains active. A pid or created directory alone SHALL NOT be reported as healthy; timeout SHALL NOT terminate an active child; early failure SHALL preserve the current `detach.log` tail and return non-zero.

`--attach-created` SHALL enter the shared raw run-input resolver as an existing-run identity. The detach parent SHALL reuse that exact run id and SHALL NOT inject a second `--run-id`; conflicts with `--resume`, CLI `--run-id`, manifest `run_id`, feature identity, owner transport, or attachability SHALL fail before phase work.

Enforcement: `harness/scripts/goal-runner.ts`, `harness/scripts/goal-supervise.ts`

#### Scenario: Supervisor resume starts from project root

- **WHEN** the supervisor spawns a detached resume with `cwd` equal to the consumer project root
- **THEN** the detached child SHALL load the framework TypeScript runtime and remain alive without resolving `ts-node/register/transpile-only` from the consumer root

#### Scenario: Detached startup times out while the child is alive

- **WHEN** the bounded launcher window ends without a new authoritative `run_start` but the child or matching liveness beacon is still alive
- **THEN** the launcher SHALL return `alive_timeout` without killing the child and SHALL provide the log/status diagnostic

#### Scenario: Detached attach preserves one identity

- **WHEN** a complete created run is launched with `--detach --attach-created <run-id>`
- **THEN** parent parsing, child argv, manifest, new run-start event, and owner acquisition SHALL all use `<run-id>`; no random second run directory or `--run-id` SHALL be created

### Requirement: Adapter terminal contracts close FAIL turns; absent contracts fall back to timeout honestly

When an adapter declares a machine-readable terminal event contract, the invoke layer SHALL consume
it and recognize **exactly two terminal states**. A `completed` terminal event SHALL set
`completion_observed` and enter the existing grace/kill settlement (mutually exclusive with the hard
timeout: hitting completion SHALL cancel the hard timeout). A `failed` terminal event SHALL set a
distinct `terminal_failure_observed` fact, SHALL NOT set `completion_observed`, SHALL NOT cancel the
hard wall-clock backstop, and SHALL normalize a zero exit code to non-zero so that
`agentFailed = exitCode !== 0 && completionObserved !== true` still reports failure.
Terminal failure SHALL take precedence over a completed terminal in either arrival order: after a
failure, completion cannot be established; if failure arrives after completion canceled the hard
timeout, the invoke layer SHALL revoke completion and restore the backstop at its original deadline.
The final invoke result SHALL never report both closure facts as true.

Any other event — including a top-level `error` event — is **diagnostic only**: it SHALL be recorded
as an excerpt on `agent_invoke_end` and SHALL NOT set `completion_observed`, SHALL NOT trigger
settlement or kill, and SHALL NOT feed the API-disconnect sentinel, the failure classifier, or retry
adjudication. Adapters without a terminal contract SHALL rely on natural exit plus the hard timeout;
no substitute signal SHALL be synthesized from receipts, silence, or output volume.

Enforcement: `harness/scripts/utils/codex-terminal-events.ts`, `harness/scripts/utils/agent-invoke.ts`,
`harness/scripts/goal-runner.ts`

#### Scenario: failure terminal event followed by a zero exit code

- **WHEN** the adapter emits its `failed` terminal event and the process then exits with code 0
- **THEN** the invoke result SHALL report `terminal_failure_observed`, SHALL NOT report
  `completion_observed`, SHALL NOT report `timed_out`, and SHALL surface a non-zero exit code

#### Scenario: a mid-turn error event is followed by a successful completion

- **WHEN** a top-level `error` event is emitted and the same turn later emits its `completed`
  terminal event
- **THEN** the run SHALL NOT kill the process on the `error`, SHALL close the invocation on the
  `completed` event with `completion_observed`, and SHALL record the error only as an
  `agent_invoke_end` diagnostic excerpt

#### Scenario: completed terminal fires before the failure terminal event

- **WHEN** the completed terminal first establishes completion and the same invocation later emits
  its `failed` terminal event
- **THEN** terminal failure SHALL revoke completion, restore the hard timeout at its original
  deadline, and the phase verdict SHALL report `agent_failed=true`

#### Scenario: failure terminal event arrives before a completed terminal match

- **WHEN** the invocation emits its `failed` terminal event and the completed terminal later matches
  during settlement grace
- **THEN** the completed terminal SHALL NOT establish completion, and the phase verdict SHALL report
  `agent_failed=true`

#### Scenario: an adapter with no terminal contract produces the same stream

- **WHEN** an adapter that declares no terminal contract emits output resembling another adapter's
  terminal events
- **THEN** the run SHALL NOT derive any closure fact from it and SHALL fall back to natural exit plus
  hard timeout

### Requirement: Terminal event evidence does not upgrade tool-call provenance

Consuming an adapter's terminal event stream SHALL NOT change that adapter's
`tool_event_provenance`. A structured terminal/usage stream on stdout is evidence that a turn ended
and how many tokens it consumed — it is **not** evidence that a tool call happened or that an image
input was injected. An adapter whose existing provenance is none SHALL remain absent from the critic
image-read parser registry and SHALL NOT be issued a verified receipt on the strength of terminal events. Existing independently verified tool parsers SHALL retain their qualification, and no new adapter
capability field SHALL be introduced for terminal parsing (per-adapter argv plus parser suffices).

Enforcement: `agents/codex/adapter.yaml`, `harness/scripts/utils/agent-invoke.ts`,
`harness/scripts/utils/critic-receipt-producer.ts`, `docs/operations/adapter-tool-event-provenance.md`

#### Scenario: terminal flag added without provenance upgrade

- **WHEN** the adapter's argv gains its terminal-event flag
- **THEN** `tool_event_provenance` SHALL remain `none`, the critic parser registry SHALL NOT gain the
  adapter, and no verified receipt SHALL be produced for it

### Requirement: Goal runtime owns formal closure and writes

Every goal-bound harness/check-receipt/sync-closure CLI SHALL produce check facts and proposals without finalizing phase or Feature completion. Successful intermediate checks SHALL leave closure open and identify runtime as formal closer. After executor settlement, runtime SHALL run the formal gate, validate its receipt, and call the existing finalizer. Independent non-goal phase entries SHALL retain their existing closure behavior.

All goal visual rounds SHALL enter the existing journal. Runtime SHALL replay before and after the formal gate using its current owner fence; replay SHALL be ordered and idempotent and preserve round decisions. Device evidence SHALL be composed once into the current pipeline holder and check proposal, consumed by native/legacy checks and verifier preview in the same gate, then committed by runtime before formal manifest/finalizer/collector reads. Current attempt/device/HAP/trace/window bindings SHALL be validated before commit. A legacy checkpoint SHALL remain WARN and SHALL NOT become native PASS. The old gate environment flag SHALL grant no formal writer or closure role.

Enforcement: harness/harness-runner.ts, harness/scripts/check-receipt.ts, harness/scripts/goal-phase-runtime.ts, harness/scripts/utils/phase-state.ts

#### Scenario: Self-set gate flag cannot grant formal writes
- **WHEN** a goal executor sets the former gate marker and runs passing checks
- **THEN** only proposals SHALL be produced; runtime SHALL own formal ledger/device evidence/closure commits

#### Scenario: Gate holder does not depend on a pre-deleted formal file
- **WHEN** prior formal evidence is deleted before a native or legacy gate
- **THEN** checks SHALL consume the current holder and runtime SHALL commit it before formal readers; invalid binding or commit failure SHALL remain failed/open

### Requirement: Liveness separates the work plane from the control plane

Liveness SHALL NOT let runner-authored heartbeats mask an agent that has stopped producing output.
When (a) an unclosed agent invocation exists, (b) the agent output log has not changed within the
soft-stall window, and (c) **this run's own** `adapter_probe` event declares `output_delivery` as
streaming, the run SHALL project the existing `SUSPECTED_STALL` liveness state. The declaration
SHALL be read from the run's recorded events, never re-interpreted from the current adapter
manifest, and a missing or unrecognized value SHALL be treated as unknown. Buffered and unknown
delivery SHALL NOT be downgraded, because their logs may legitimately stay silent. The progress
projection SHALL report the work-plane stall duration, in both the default status text and Markdown,
only while all three conditions hold; otherwise `agent_output_stalled_ms` SHALL be null and no stall
line SHALL be rendered. The duration is computed as now minus the agent output log mtime — it SHALL
NOT reuse the control-plane activity age, which includes heartbeats. This
projection is observation only: it SHALL NOT kill, recover, or retry, and SHALL NOT introduce a new
liveness state or a second reducer.

Enforcement: `harness/scripts/utils/goal-progress.ts`

#### Scenario: streaming adapter goes silent while heartbeats continue

- **WHEN** the agent output log has been unchanged past the soft-stall window, heartbeats are still
  being written, and the run's `adapter_probe` declared streaming delivery
- **THEN** liveness SHALL be `SUSPECTED_STALL` and the progress projection SHALL state how many
  minutes the agent output has been stalled

#### Scenario: buffered or undeclared delivery

- **WHEN** the same silence occurs but the run's `adapter_probe` declared buffered delivery, or
  declared nothing at all
- **THEN** liveness SHALL NOT be downgraded on that basis, `agent_output_stalled_ms` SHALL be null,
  and the status renderers SHALL NOT describe the agent output as stalled

#### Scenario: the invocation has already closed

- **WHEN** an old agent output log exceeds the soft-stall window but no unclosed invocation exists
- **THEN** `agent_output_stalled_ms` SHALL be null and the status renderers SHALL NOT describe the
  agent output as stalled

### Requirement: Timeout guidance states the transport and quality axes side by side

Retry guidance SHALL NOT assert that a timed-out attempt was "not a content failure" when the
harness for that **same invocation** already recorded a `FAIL` or `INCOMPLETE` verdict. The two axes
are orthogonal and both SHALL be stated: the transport fact (wall-clock timeout, partial artifacts on
disk, do not redo exploration) and the quality fact (the recorded verdict and its failure kind, whose
blocker evidence is real content feedback). The quality fact SHALL be scoped to the latest invocation
window only, so that an earlier attempt's stale failure is never presented as current. When the same
invocation produced no such verdict, the existing pure-timeout wording SHALL be preserved unchanged.
This requirement changes prompt wording only — no classifier, verdict, or retry-budget semantics.

Enforcement: `harness/scripts/goal-runner.ts`, `harness/scripts/utils/goal-runner-phase.ts`

#### Scenario: timed-out attempt whose harness recorded a content FAIL

- **WHEN** one invocation window contains `agent_invoke_end.timed_out=true` and a subsequent
  `phase_verdict` with `FAIL`/`INCOMPLETE` plus a harness failure kind
- **THEN** the retry prompt SHALL present both axes and SHALL NOT claim the attempt was not a content
  failure

#### Scenario: pure timeout with no verdict for that invocation

- **WHEN** the previous attempt timed out and no `FAIL`/`INCOMPLETE` verdict exists for that
  invocation window
- **THEN** the existing pure-timeout wording SHALL be used verbatim

### Requirement: No progress requires completed comparable actions

The work unit SHALL derive progress from actual feedback, completed author action and independent verification of the relevant result. Replayed reports and missing observations SHALL NOT count as a new comparable result.

Enforcement: `harness/scripts/utils/work-unit-construction.ts`, `harness/scripts/utils/work-unit-completion.ts`

#### Scenario: The author has not yet received feedback
- **WHEN** the current verification reports a counterexample
- **THEN** the work unit first delivers the difference and closing condition

### Requirement: Facts admission and within-attempt source changes use one entry

Before authorizing a phase executor, the runtime SHALL strictly validate existing facts through `resolveCapabilityResolutionEntryInput`, without pending-owner exemptions or replacing recorded source hashes with current bytes. A valid predecessor MAY have the same establishing phase and a different run identity; inheritance SHALL preserve its actual `established_by`, original facts provenance and baseline fingerprint/dependencies. Original closed-owner evidence must be valid before it is used. Missing source registration remains the existing automatic registration/WARN diagnosis; it SHALL NOT weaken an already recorded stale source or become a new provenance-only hard gate.

The existing `agent_invoke_start` SHALL retain the admitted `FactsInvocationContext`; `source_owners` for the current phase SHALL also satisfy its existing source write boundary. Executors receive that context through `PhaseExecutionContext`. CLI and finalizer consumers SHALL recover the exact run/phase/attempt event and the same scope revocation window, excluding out-of-chain labels and invalidated contexts. Granted source content changes SHALL require readable current targets and verified entry provenance. Registering an exact source row in the current phase delta SHOULD improve traceability; missing rows, including newly created or modified owned targets missing from the original declarations, SHALL disclose MAJOR/WARN with the existing check id rather than block the phase. An existing untouched target absent from Research SHALL retain the original coverage failure. Registration recognition SHALL normalize equivalent project-relative/absolute, slash and ./ paths and merge same-phase sections without changing existing manifest facts fingerprint semantics. Unrelated/unauthorized sources and non-source requirement/contracts/config dependencies SHALL retain strict original hash/exists checks. The original baseline SHALL NOT be rewritten to current hashes.

Current first-phase Research may exist before its first manifest. A stale/malformed baseline SHALL lead to actual source reconstruction at the first responsible phase; diagnostics SHALL identify facts and changed sources, rather than direct the actor to edit a capability contract. New establishing facts require schema 1.1; schema 1.0 inheritance requires an explicitly valid baseline. The finalizer SHALL re-enter the same admitted invocation to include newly established and gate-checked Research sources, while preserving its original baseline dependencies.

A new invoke in the same run and phase MAY re-admit its original validated baseline using completed `agent_invoke_start` contexts and real `phase_write_observed.owned` pre/post chains. Each completed authorized source transition SHALL connect from the original recorded hash through intervening observed writes to current bytes; original baseline hashes, fingerprint and provenance SHALL remain unchanged. An interrupted start without end/owned MAY instead carry its already validated, unrevoked facts context until the phase formally advances, when every changed dependency remains a readable current owned source within the existing write boundary and original evidence/environment/requirement integrity remains valid. A subsequent normal invocation end without new writes SHALL preserve this basis for remaining verifier work. A later real owned observation MAY bridge the interrupted write gap; once a source has an observed post hash, unobserved between-invoke drift SHALL again be rejected. Freshness recomputation MAY carry only those current-phase source paths already explained by this validated window, including through closed predecessors that consumed the pending source; it SHALL NOT apply a global owner exemption. A start label and current owner alone SHALL NOT establish admission. Current write authority SHALL be resolved again. Normal invocation end plus absence of an unclosed existing guardian binding establishes completion across platforms; product PASS/closed SHALL NOT be a prerequisite. Windows startup reconciliation SHALL close a bound guardian confirmed absent by emitting the existing `orphan_reclaimed` event with the actual run/invoke/pid and `guardian_gone` method; unverifiable or still-live bindings SHALL remain strict. Missing contexts, broken completed-write chains, revoked/backtracked windows, unrelated source drift, and any original environment/requirement/manifest-integrity failure SHALL retain the strict path. Current in-invoke self-checks SHALL still use the exact current start, without requiring a future post event. Independent entries without a run SHALL preserve their existing in-progress source behavior using entry-provided source owners and the existing write boundary in both admission and the final facts check, without synthesizing admission events or replacing recorded SHA values.

New coding source-only owned rows SHALL retain their original classification roles. `readRecordedRelatedHashes` SHALL exclude only those new coding rows with valid source/no-artifact roles, preserving the existing fresh continuation and legacy backtrack baseline semantics. Old rows without roles, coding artifact/mixed roles, UT source rows and observations SHALL keep their original consumers.

#### Scenario: A normal open phase continues without rebuilding its valid Research

- **WHEN** an invoke has ended after legitimate source edits and the next same-phase invoke completes review evidence or continues authorized work
- **THEN** the new exact start SHALL retain the original baseline after complete pre/post verification, including three or more writes
- **AND** unrelated between-invoke drift and missing/broken/invalidated evidence SHALL remain rejected, while budgets and current product checks remain effective

#### Scenario: Same-phase successor inherits valid facts

- **WHEN** coding starts in a successor with unchanged valid source/scope/environment evidence
- **THEN** it SHALL preserve the old canonical facts and original provenance, appending only current delta

#### Scenario: A legacy validation-only window cannot establish facts by implication

- **WHEN** `resumePostAgent` reuses a settled invocation whose start lacks a verifiable facts context and strict admission finds a stale baseline
- **THEN** its gate SHALL retain the existing facts-stale failure and require actual responsible reconstruction
- **AND** it SHALL NOT emit another start or recount the settled invocation; a later necessary real executor call SHALL consume the original remaining budget normally

### Requirement: Goal startup MUST resolve product selection once and halt on unresolved

goal run MUST 在**整个 run 的第一个 phase agent invocation 之前**（与
`declared_product_layer_missing` 同一时点模式，`--resume` 同样经过）MUST 解析一次 product
selection——当且仅当链路含需 product 的 phase（coding.compile / ut.* / device_test.*
任一非 skip）。解析按 profile 能力入口（profile 侧 `resolveProductSelection`），profile
不可用时跳过（generic 等无构建语义 profile 不受影响）。

解析结果 `unresolved`（构建形态无法确定——**四种原因**：`multi_candidate_unconfirmed`
多候选且 config 值未确认 / `no_build_profile` build-profile.json5 缺失 / `empty_products`
存在但未声明 app.products / `unparseable_build_profile` 无法解析；后三者**无真实候选**，
MUST NOT 以虚构 `default` 冒充 `sole_candidate`）
MUST 转既有 `phase_halt` 通道（不新建停止机制）：
`phase_halt{ phase: chain[0], halt_reason: 'product_selection_unresolved', verdict: 'FAIL' }`
+ `run_end{HALTED}` + 退出非零，halt_guidance MUST 含全部候选与统一确认引导
（`init.product_selection` / `record-product-selection` CLI / `HARNESS_DEVICE_TEST_PRODUCT`
env 三条路径）。

该检查 MUST 先于任何 phase 预算消耗；确认（config+local 双写）或 env 覆盖后 `--resume`
重检即放行。单候选与已确认工程 MUST 完全不受影响（零新增交互）。

#### Scenario: 多候选未确认的 goal run 在启动阶段停止
- **WHEN** 链路含 coding/ut/testing 且解析结果 `unresolved`
- **THEN** run MUST 在首个 phase agent invocation 前 HALT（`product_selection_unresolved`）
- **AND** MUST NOT 消耗任何 phase 尝试预算，MUST NOT 进入 coding 阶段中途才停

#### Scenario: 未确认值经 idempotent 确认后放行
- **WHEN** 用户经 `record-product-selection` 或 env 显式确认 product
- **THEN** 下一次 `--resume` 的启动前置检查 MUST 放行（`explicit_config` / `confirmed_env`）

> **Enforced by:** `harness/scripts/goal-runner.ts`
> （`product_selection_unresolved` 启动前置检查块）,
> `harness/tests/unit/goal-runner-*.unit.test.ts`

### Requirement: Windows headless agent invokes run inside a kill-on-close Job under a single-owner guardian

On Windows, a real (non-dry-run) headless agent invoke SHALL be launched by the PowerShell guardian
(`agent-guardian.ps1`, P/Invoke; zero added binaries) in this order: create the Job object with
`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` set, create the agent process suspended, assign it to the Job,
and only then resume it — there SHALL be no window in which the agent can execute user code outside
the Job. The guardian SHALL be the only long-lived holder of the Job handle (no handle copy to the
runner or the agent), SHALL wait on both the runner (SYNCHRONIZE) and the agent: a vanished runner
triggers `TerminateJobObject`, a killed guardian lets the OS close its handle (the last one → whole-
tree kill), and a normal finish closes the Job after the agent exits (residual descendants killed).
Agent stdout/stderr/stdin SHALL be inherited handle-wise so the runner's existing consumption pipes
keep working; the guardian SHALL never write to the agent's stdout. On Windows unattended the
failure to establish containment SHALL fail the invoke closed (no WARN-and-continue), and an
invoke whose guardian identity cannot be fully verified (process identity, executable, argv token)
SHALL also fail closed. Non-Windows / attended / dry-run behavior stays unchanged.

Enforcement: `harness/scripts/utils/agent-guardian.ps1`, `harness/scripts/utils/agent-containment.ts`,
`harness/scripts/utils/agent-invoke.ts`, `harness/scripts/goal-runner.ts`

#### Scenario: a hard-killed runner cannot leave an uncontained agent tree

- **WHEN** the runner process is hard-killed while the agent is running
- **THEN** the agent tree SHALL be terminated (guardian closes the Job; OS kill-on-close covers a
  killed guardian), leaving no surviving shell or CLI descendants

#### Scenario: containment setup failure on Windows unattended stops the invoke

- **WHEN** the guardian cannot create the Job, assign the suspended process, or resolve the agent
  binary
- **THEN** the invoke SHALL fail closed (non-zero exit, no agent resume, diagnostic on stderr), and
  the runner SHALL NOT continue as if the agent was contained

### Requirement: Controlled guardian takeover is identity-bound, event-sourced, and never guessed

Each Windows invoke SHALL record `agent_process_bound` (the guardian's ManagedProcessIdentity tuple:
pid, OS start time for strict equality, absolute executable path, and the explicit `run_id/invoke_id`
token carried in the guardian argv) and a closing `agent_process_settled` event. Resuming a run SHALL
reconcile unclosed bounds against a read-only process probe: a vanished guardian SHALL be treated as
Job-already-closed (no reclamation needed); a strictly matching live guardian SHALL be reclaimed only
after the old owner is confirmed dead and a new epoch is in effect, by terminating the guardian alone
so the Job closes and kills all descendants (no per-process tree kill), emitting `orphan_reclaimed`;
an identity mismatch or unverifiable command line SHALL be warned about without killing or blocking;
a matching guardian that cannot be terminated SHALL block the resume. A run with invoke history but
no `agent_process_bound` events at all (pre-3.0 legacy run) SHALL fail closed with a manual-cleanup
prompt. `goal-status` SHALL remain read-only: it may report unclosed invokes and guardian liveness
but SHALL never reclaim. `goal-supervise` SHALL keep backing off while the old owner (guardian) is
alive, SHALL refuse to raise legacy runs, and SHALL append `--force-resume` only after confirming the
old owner is dead (guardian gone), preserving the runner-side cooldown semantics.

Enforcement: `harness/scripts/utils/goal-containment-reconcile.ts`, `harness/scripts/goal-runner.ts`,
`harness/scripts/goal-supervise.ts`, `harness/scripts/utils/goal-progress.ts`

#### Scenario: resume on a legacy run without any bind events refuses safely

- **WHEN** a resume is attempted on a run whose events contain `agent_invoke_start` rows but no
  `agent_process_bound`
- **THEN** the runner SHALL refuse with a manual-cleanup BLOCKER (no guessing, no auto-reclaim) and
  the supervisor SHALL NOT auto-raise it

#### Scenario: a strictly matching leftover guardian is reclaimed as a unit

- **WHEN** a resume finds an unclosed bound whose guardian probe matches pid/start-time/executable
  and whose command line contains the recorded token, while the old owner is dead
- **THEN** the runner SHALL terminate that guardian only, rely on the Job close to kill the whole
  tree, confirm the guardian vanished, and record `orphan_reclaimed`

#### Scenario: status stays read-only

- **WHEN** a run has an unclosed bound and the operator runs `goal-status`
- **THEN** the snapshot SHALL report the unclosed invoke and guardian liveness and SHALL perform no
  reclamation side effect

### Requirement: no_progress_fuse halts on first touch without burning retries

`no_progress_fuse` SHALL be a first-class failure kind: classified from the blocker classification channel before the visual_diff id-prefix bucketing (the fuse blocker id starts with visual_diff and would otherwise be absorbed into visual_gap), halting on first touch with halt reason `no_progress_fuse` and never entering content retry accounting. The pre-existing coarse visual-gap signature halt SHALL remain as a backstop with its distinct halt reason; no human-confirmation path SHALL release either fuse in the same run.

Enforcement: `harness/scripts/utils/goal-failure-classifier.ts`, `harness/scripts/goal-runner.ts`

#### Scenario: fuse classification wins over prefix bucketing

- **WHEN** the testing summary carries a blocker with classification no_progress_fuse among other visual_diff blockers
- **THEN** classifyFailureKind SHALL return no_progress_fuse and the runner SHALL halt immediately

### Requirement: Structured adapter events preserve actual invocation records

The declared structured-event adapter transport SHALL retain the raw stdout event stream and stderr separately from the human-readable combined log. Independent image observations SHALL use the actual reference and candidate image.

Enforcement: `harness/scripts/utils/goal-adapter-capability.ts`, `harness/scripts/utils/agent-invoke.ts`, `harness/scripts/utils/work-unit-completion.ts`

#### Scenario: An attachment cannot be opened
- **WHEN** the event log exists but the independent reviewer cannot read the actual required image
- **THEN** the affected visual observation remains unverified

### Requirement: Applicable verification gaps return to their responsible unit

A current concrete counterexample or required evidence gap SHALL remain visible and reach the owner able to close it. Missing preparation SHALL NOT invalidate an independent observation for a different result.

Enforcement: `harness/scripts/utils/work-unit-construction.ts`, `harness/scripts/utils/work-unit-completion.ts`

#### Scenario: One of several observations is unavailable
- **WHEN** the current candidate has both a checked result and an unavailable required image
- **THEN** the two results retain their respective evidence and unverified state

### Requirement: Recovery diagnostics report the actual disposition

Progress, report, and terminal projection SHALL carry the latest stable recovery reason, current phase, owner/target phase, gap kind, normalized changed paths and safe pre/post hashes, suggested machine action, and budget/fingerprint facts. Capability defer, phase write violation, target absence, budget/fingerprint fuse, external prerequisite, and framework defect SHALL remain distinct. A generic `HALTED` summary MUST NOT be paraphrased as an unspecified external wait.

Enforcement: `harness/scripts/utils/goal-progress.ts`, `harness/scripts/utils/goal-report-generator.ts`, `harness/scripts/utils/run-state-reducer.ts`, `harness/scripts/goal-runner.ts`

#### Scenario: bc-openCard write violation is visible

- **WHEN** plan changes acceptance and recovery backtracks spec
- **THEN** status SHALL report plan write violation, spec owner, the exact path, and automatic spec revalidation rather than `rerun_phase:spec` or a generic external wait

### Requirement: Goal phases advance through one shared runtime

Attended and detached execution SHALL share `GoalPhaseRuntime` as one work-unit completion coordinator. It SHALL retain owner/epoch validation, actual author/independent invocation boundaries, runtime preparation, real tool requests and fences, formal producer writes, current disposition/evaluation, native recovery, handoff and terminal projection. Phase names SHALL describe check families and historical event labels, not a second author queue or lifecycle authority. No runner, driver, supervisor or executor MAY maintain a competing dispatcher or completion state.

Enforcement: `harness/scripts/goal-phase-runtime.ts`, `harness/scripts/utils/goal-phase-runtime.ts`, `harness/scripts/utils/goal-in-session-driver.ts`, `harness/scripts/utils/goal-supervisor.ts`

#### Scenario: Both presentations reuse the same work unit
- **WHEN** attended and detached presentation continue the same original request
- **THEN** each unit retains its own dedicated author context and the same completion coordinator while each actual check uses the original request/owner/fence

#### Scenario: A stale executor result cannot mutate evidence
- **WHEN** the owner epoch changes while an executor is running
- **THEN** the stale result cannot publish accepted reports, formal closure or lifecycle mutations

### Requirement: Canonical lifecycle has one production projection

`projectCanonicalLifecycle(events)` SHALL be a pure production projection that preserves, in order, every canonical `run_created`, `phase_start`, `phase_verdict`, `phase_halt`, `phase_backtrack_requested`, semantic `owner_handoff {from,to,outcome}`, and `run_end`. It SHALL normalize timestamp, PID, owner ID, invoke ID and epoch numeric differences and SHALL exclude executor-private `agent_invoke_*`, stdio request/response, adapter output and lease telemetry. Tests MUST consume this function rather than maintain a separate canonical-event list.

Enforcement: `harness/scripts/utils/goal-canonical-lifecycle.ts`, `harness/scripts/utils/goal-progress.ts`, `harness/scripts/utils/goal-runner-phase.ts`

#### Scenario: Equivalent modes have equal complete projections

- **WHEN** attended and detached runs receive equivalent executor outcomes across the same resolved chain
- **THEN** their canonical lifecycle projections SHALL be item-for-item equal after normalization

#### Scenario: Handoff remains canonical while transport stays private

- **WHEN** a run hands off between session and process owners
- **THEN** the projection SHALL preserve direction and outcome exactly once while excluding mailbox polling and lease telemetry

### Requirement: Runtime-owned facts precede every agent and gate

Before invoking an agent or a phase gate, `GoalPhaseRuntime` SHALL prepare and freeze every applicable runtime-owned fact, including goal/baseline context, fidelity and visual pins, goal/gate env scrub, receipt identity, testing device session/frozen configuration, and invocation write-boundary attribution. Missing or corrupt runtime-owned facts MUST fail as framework/runtime corruption and MUST NOT be delegated to the content agent for repair.

Enforcement: `harness/scripts/utils/goal-phase-runtime.ts`, `harness/scripts/utils/phase-state.ts`, `harness/scripts/utils/goal-failure-classifier.ts`, `harness/harness-runner.ts`

#### Scenario: Missing runtime evidence does not burn a content attempt

- **WHEN** an applicable runtime-owned precondition cannot be prepared before executor invocation
- **THEN** the runtime SHALL halt with non-agent actionability and SHALL NOT call the executor

### Requirement: Legacy private phase loops are absent at completion

After runtime migration, production SHALL contain exactly one phase advancement implementation. The previous `goal-runner` detached loop and attended driver's assess/advance/gate loop MUST be physically removed; compatibility wrappers MAY only delegate to `GoalPhaseRuntime`. A release or archive MUST fail structural verification while a second loop or executor-direct gate call remains.

Enforcement: `harness/tests/unit/goal-runtime-structural-acceptance.unit.test.ts`, `harness/scripts/goal-runner.ts`, `harness/scripts/utils/goal-in-session-driver.ts`

#### Scenario: Structure scan finds one loop

- **WHEN** the completed source tree is checked
- **THEN** it SHALL find the shared runtime as the sole phase loop, zero private driver loops and zero executor-to-gate call edges

### Requirement: Goal birth records its original run identity

A new Goal SHALL record the original request and normalized chain in the manifest and run_created. Recovery SHALL consume the original execution authority and evaluate current inputs independently of that birth metadata.

Enforcement: `harness/scripts/utils/goal-run-creation.ts`, `harness/scripts/goal-phase-runtime.ts`

#### Scenario: Current evidence changes after birth
- **WHEN** the run resumes with changed actual candidate inputs
- **THEN** the current judgment requires the applicable evidence for those inputs

### Requirement: Shared baseline resolution enforces birth presence and value

For a modern run, the creation validator and every shared baseline resolution path MUST compare both the presence and value of `run_base_sha` between the manifest and the single `run_created` birth fact. Missing-to-present, present-to-missing and present-to-different transitions MUST fail closed before any manifest baseline is returned to a gate. Startup drift authorization MUST NOT substitute for this shared validation.

Enforcement: `harness/scripts/utils/goal-run-creation.ts`, `harness/scripts/utils/goal-run-baseline.ts`, `harness/scripts/utils/goal-manifest.ts`

#### Scenario: Baseline is injected after a baseline-free birth

- **WHEN** a modern run's `run_created` omitted `run_base_sha` and the stopped manifest is later edited to add one
- **THEN** the shared baseline resolver rejects the run and MUST NOT return the injected SHA as trusted baseline

#### Scenario: Birth baseline is deleted or changed

- **WHEN** a modern run's birth fact contains a baseline and the manifest deletes it or changes its value
- **THEN** the shared creation/baseline validation rejects the run for birth-contract inconsistency

### Requirement: Dry-run executes under the reserved .dry subtree with zero external trust mutation

A dry-run SHALL use `goal-runs/.dry/<run_id>/` as its report_dir (same run_id, no derived identity, no ledger), keeping manifest/events/progress/phases/per-run lock fully separate from real runs (run-level files zero co-write; the feature serialization lock remains shared). All dry-run events SHALL carry `dry_run:true`. A dry-run SHALL perform zero external trust mutation: vision checkpoint drift comparison, reseal recovery, feature head/run checkpoint/HWM writes, legacy ledger migration, and the per-invoke/post-harness vision-ledger snapshots with their anchor events are all skipped (the dry invoke window neither reads the vision ledgers nor emits `vision_ledger_anchor` rows); `framework.local.json` adapter write-back and canary cache writes are forbidden (capability/config reads remain allowed). `--resume` SHALL never resolve into the `.dry` subtree, and run_id values starting with `.` or containing path separators SHALL be rejected. The detach parent and the main entry SHALL share one raw-input resolver (feature/run_id/manifest consistency: feature only in the manifest file is accepted; CLI-vs-manifest conflicts fail closed; parent and child derive the same `.dry` path).

Enforcement: `harness/scripts/goal-runner.ts`, `harness/scripts/utils/goal-manifest.ts`

#### Scenario: dry-run leaves the trust surface byte-identical

- **WHEN** a dry-run executes for a feature with existing vision trust anchors and `--override-adapter` is passed
- **THEN** the goal-checkpoints namespace, feature vision trust files and `framework.local.json` SHALL be byte-identical before and after the dry-run

#### Scenario: a dry-run and a real run share a run_id without co-writing

- **WHEN** a dry-run with run_id R completes and a real run with run_id R starts
- **THEN** the real run's `events.jsonl` SHALL contain no dry-run rows and its budget turn count SHALL not include dry invokes

### Requirement: Run projection uses authoritative execution records

Status, recovery and budget reads SHALL consume authoritative run records and distinguish dry-run sessions from actual execution.

Enforcement: `harness/scripts/utils/goal-runner-phase.ts`, `harness/scripts/utils/goal-run-creation.ts`, `harness/scripts/utils/goal-progress.ts`

#### Scenario: A dry run follows a live run
- **WHEN** the status reader folds the run ledger
- **THEN** simulated calls do not consume an execution grant

### Requirement: Same-host lock owners that are alive are never preempted on heartbeat timeout

A same-host lock whose recorded pid is still alive SHALL never be classified stale regardless of heartbeat age; acquisition SHALL return busy with an operator hint. Only a vanished pid (or the existing cross-host TTL semantics) allows takeover. Lock records SHALL carry `run_mode` (`authoritative`/`dry`) and the canonical `report_dir`; orphan recovery SHALL locate events via them — a stale dry owner SHALL never produce a `--resume` suggestion (the real run takes over through the normal stale-lock flow), and a legacy record (no `run_mode`) SHALL be classified by its events sessions: only-dry → treated as a stale dry orphan; any authoritative session → the existing resume guidance; indeterminate → manual disposition without guessing.

Enforcement: `harness/scripts/utils/goal-run-lock.ts`, `harness/scripts/goal-runner.ts`, `harness/scripts/utils/goal-progress.ts`

#### Scenario: a paused-but-alive runner is not stolen

- **WHEN** a same-host feature lock's owner pid is alive but its heartbeat is hours old
- **THEN** a new run SHALL be refused with a busy message naming the live owner, and no takeover occurs

#### Scenario: a crashed dry-run does not poison the next real run

- **WHEN** a dry-run child hard-crashes leaving a stale feature lock with `run_mode: dry`
- **THEN** a new real run SHALL start by taking over the stale lock without any `--resume` suggestion

### Requirement: Rule changes have an executable migration without rewriting historical completion

A changed review gate fingerprint SHALL invalidate current review coverage while a trustworthy historical completion MAY remain record-ok. A consumer requiring a current completion SHALL use the existing authorized successor entry with the original requirement, execute uncovered owners and necessary downstream revalidation, and obtain a new completion through the existing completion validator. Old completion bytes SHALL remain unchanged; no fingerprint whitelist, historical re-signing, migration CLI or automatic budget reset SHALL be introduced. In-flight mechanical --revalidate SHALL not issue a completion and SHALL retain semantic-not-reverified disclosures when prior semantic review is reused. Migration guidance SHALL state these executable steps and their cost.

#### Scenario: A completed snapshot has an obsolete review gate

- **WHEN** current review rules differ and the old completion is trustworthy
- **THEN** assessment SHALL report current review uncovered without modifying the historical original
- **AND** an authorized successor SHALL revalidate review, reuse fresh obligations, and generate a current valid completion in its own run directory
- **AND** genuine failures SHALL remain failures and migration invocations SHALL consume the existing budget

### Requirement: phase_halt overrides provisional verdicts in projection and rebuild

The progress projection SHALL consume `phase_halt` events: the halted phase becomes the current phase with status HALTED, overriding a same-phase provisional PASS (no "ut PASSED · current testing · run HALTED" split). Events-only outcome rebuilding SHALL let the latest `phase_halt` of a phase override its earlier terminal `phase_verdict` (carrying `halt_reason`/`halt_guidance`), so a halted phase is re-entered on resume even when `goal-report.json` is absent; a later terminal verdict (post-backtrack re-run) clears the stale halt.

Enforcement: `harness/scripts/utils/goal-progress.ts`, `harness/scripts/utils/goal-runner-phase.ts`

#### Scenario: a harness-PASS phase halted by the mutation gate is not rebuilt as advanced

- **WHEN** `phase_verdict{ut, advance, PASS}` is followed by `phase_halt{ut, unauthorized_source_mutation}` and `goal-report.json` is missing
- **THEN** the rebuilt outcome for ut SHALL be halted (guidance preserved) and resume SHALL re-enter ut

### Requirement: The runner has no dedicated P0-skip halt; P0 repair facts route through the candidate ladder

The goal runner SHALL NOT halt on P0 skips with a dedicated `await_human_p0_skip` branch, guidance, or failure kind, and the classifier SHALL NOT classify P0-skip blockers into a human-only family or the cumulative-halt family. The decision ladder SHALL be: safety/terminal conditions first (framework integrity, external prerequisites, operator interrupt, hard budgets); then trusted `repair_candidates` routed by assess to the responsible phase via the single `backtrack_to_phase` branch (reusing the existing backtrack budget, round fingerprint fuse, invalidation transaction, and `backtrack_target_absent`); then capability-missing defer where supported by real external evidence; otherwise ordinary content/evidence retry and fuse semantics. Quality blockers SHALL NOT fall through to `await_human_gate_deferral`. Historical events carrying `halt_reason=await_human_p0_skip` remain interpretable for diagnostics only and SHALL never influence driver decisions. No new resume/supersede/supervisor behavior and no second driver; the c6 process-control contracts remain untouched.

Enforcement: `harness/scripts/goal-runner.ts`, `harness/scripts/utils/goal-failure-classifier.ts`, `harness/scripts/utils/adjudication.ts`

#### Scenario: an unexecuted P0 explicit skip remains testing-owned

- **WHEN** testing fails with `p0_coverage_integrity` for an explicit skip that has no `StepResult`, no machine-proven capability absence, and no integrity/budget condition
- **THEN** the runner SHALL keep the finding testing-owned with zero automatic coding candidates; it SHALL NOT emit `phase_backtrack_requested(target=coding)`, `phase_halt(halt_reason=await_human_p0_skip)`, or a guessed WAITING/human quality disposition

#### Scenario: an executed assertion mismatch may backtrack to coding

- **WHEN** an executed testing case has an authoritative `StepResult` with `failure_kind=assertion` and `failure_code=assertion_mismatch` (and possibly visual candidates) in the summary, with no integrity/budget condition
- **THEN** the runner SHALL emit `phase_backtrack_requested(reason=repair_candidates, target=coding)` and SHALL NOT attribute that route to an explicit-only skip

#### Scenario: capability blockers defer without a quality signature

- **WHEN** a round has zero repair candidates and the remaining blocker is a machine-proven unavailable external capability
- **THEN** the runner SHALL use the existing capability/external defer path rather than a human quality gate

### Requirement: Fresh goal runs have one immutable birth contract

Attended and detached fresh runs SHALL use `createGoalRun` after actual scope resolution. A real active construction duty with a source grant in the shared write boundary SHALL freeze the exact 40-hex Git HEAD before publication, even when definition gaps temporarily shorten the birth check chain. Future owner names without actual source authorization SHALL NOT require a construction baseline. Creation SHALL publish manifest then exactly one `run_created` binding original identity and the baseline digest. Resume and attach SHALL validate those original facts and MUST NOT invent a missing birth event or silently replace the original baseline.

Enforcement: `harness/scripts/utils/goal-run-creation.ts`, `harness/scripts/utils/goal-manifest.ts`, `harness/scripts/goal-phase-runtime.ts`

#### Scenario: A construction grant exists behind an unfinished definition
- **WHEN** the original authorized scope includes an active implementation duty and actual source write domain while the birth chain currently contains only definition checks
- **THEN** creation freezes the actual HEAD before the unit author is invoked

#### Scenario: A genuinely documentation-only request has no source grant
- **WHEN** the actual original scope has no active construction source grant
- **THEN** creation may omit the Git baseline while still publishing its one immutable birth identity

### Requirement: Incomplete creation is isolated from runnable lifecycle state

A run directory whose manifest is present but whose valid one-time `run_created` event is absent, duplicated or inconsistent SHALL be classified `CREATION_INCOMPLETE`. It MUST NOT be attached, resumed or taken over by the supervisor; MUST NOT count as a HALTED/PARTIAL occupant or prevent a replacement fresh run; and MUST NOT enter normal progress projection. Diagnostics and cleanup SHALL reuse existing attach/resume errors and per-run trust GC rather than create a transaction state file.

Enforcement: `harness/scripts/utils/goal-run-creation.ts`, `harness/scripts/utils/goal-runner-phase.ts`, `harness/scripts/utils/goal-supervisor.ts`, `harness/scripts/utils/goal-progress.ts`

#### Scenario: Manifest-only residue does not occupy the feature

- **WHEN** creation crashes after writing `manifest.json` and before `run_created`
- **THEN** resume and supervisor attach SHALL reject that run as `CREATION_INCOMPLETE`, while a new fresh run for the feature remains eligible

### Requirement: Goal run base identity is write-once

`run_base_sha` SHALL participate in manifest identity when present and SHALL be write-once for the life of a run. `diffManifestIdentityFields` MUST report its addition, deletion or modification normally. Before any `authAll`, `--override-manifest` or field-level authorization is evaluated, `resolveManifestDriftDecision` MUST fail a change containing `run_base_sha` as `run_base_sha_write_once_violation`. While replaying `manifest_identity_rebase`, `resolveManifestIdentityBaseline` MUST prove every `to_fields` preserves the `run_created` birth digest; disappearance or mismatch is event-stream corruption and MUST stop replay without advancing the baseline.

Enforcement: `harness/scripts/utils/goal-manifest.ts`, `harness/scripts/goal-runner.ts`

#### Scenario: Override cannot change or remove the base

- **WHEN** a stopped run changes base A to B or removes `run_base_sha` and resumes with `--override-manifest`
- **THEN** drift SHALL remain visible and the run MUST fail `run_base_sha_write_once_violation`

#### Scenario: Historical rebase corruption is rejected

- **WHEN** a replayed `manifest_identity_rebase.to_fields` changes or removes the birth base digest
- **THEN** replay MUST fail as corrupt state and MUST NOT use any later rebase as a trustworthy baseline

#### Scenario: Other identity fields retain normal authorization

- **WHEN** an authorized non-base identity field changes while `run_base_sha` is preserved
- **THEN** the existing field/manifest override behavior SHALL remain available

### Requirement: Successors preserve lineage and rebaseline only at the management boundary

An automatic successor SHALL inherit the earliest trustworthy `run_base_sha` reachable through its audited lineage and MUST NOT re-read current HEAD. If no ancestor has a trustworthy baseline, automatic successor creation MUST fail closed. A deliberate baseline cut SHALL require paired `--supersede <old-run-id> --rebaseline-to <exact-40hex-sha>` outside goal execution, current HEAD equality, and absence of every `hasGoalExecutionSignal()` input even when the formal gate marker is set. Supervisor and executors MUST NOT construct `--rebaseline-to`. Audit SHALL write only the new run events: `run_created.rebaseline_from_run_id` and one `supersede` event binding target, superseding run, exact SHA and the run-created index/hash; old run events MUST remain unchanged.

Enforcement: `harness/scripts/goal-runner.ts`, `harness/scripts/utils/goal-manifest.ts`, `harness/scripts/utils/phase-state.ts`, `harness/scripts/utils/goal-supervisor.ts`, `harness/scripts/utils/agent-invoke.ts`

#### Scenario: Automatic successor does not launder ancestor commits

- **WHEN** repository HEAD advances after the original run and an automatic successor is created
- **THEN** the successor SHALL retain the earliest trustworthy lineage baseline rather than the new HEAD

#### Scenario: Formal gate marker does not authorize rebaseline

- **WHEN** a goal execution signal and `MAISON_GOAL_GATE_HARNESS=1` are both present with the paired management flags
- **THEN** creation MUST reject rebaseline because `hasGoalExecutionSignal()` remains true

#### Scenario: Manual rebaseline is single-writer audited

- **WHEN** the paired management command is run outside goal execution and HEAD equals the exact supplied SHA
- **THEN** the new run SHALL be created and contain both forward audit bindings while the target run's `events.jsonl` remains byte-for-byte unchanged

### Requirement: Compatibility recovery is part of the frozen actual chain

Any compatibility condition that requires an earlier owner phase SHALL be resolved before modern fresh creation and included in the ordered chain passed to `createGoalRun`. After `run_created`, birth identity MUST remain unchanged. Current execution SHALL derive from authorized obligations, valid proofs and existing revision/backtrack events; a target absent from the remaining queue MUST NOT be treated as unauthorized merely because it was previously satisfied. A genuinely unauthorized target retains the existing refusal. No independent mutable stage-state ledger SHALL be added.

Enforcement: `harness/scripts/goal-phase-runtime.ts`, `harness/scripts/utils/goal-run-creation.ts`

#### Scenario: Legacy fidelity state exists before a downstream fresh start
- **WHEN** a fresh modern run requests coding or review as its start while an inert legacy fidelity decision requires spec recovery
- **THEN** spec is included in both manifest and `run_created.phase_chain` before any phase executes

#### Scenario: Resume discovers an unrecorded recovery target
- **WHEN** a modern run resumes with a pending recovery target that is absent from its frozen birth chain
- **THEN** the runtime halts without executing, inserting or reordering that phase

### Requirement: Structural phase-runtime verification follows lifecycle authority

Release structural verification SHALL identify lifecycle advancement definitions, lifecycle-event writers, handoff transition writers and executor-to-gate call edges across production TypeScript. It MUST fail when a second production owner exists regardless of loop syntax.

Enforcement: `harness/tests/unit/goal-runtime-structural-acceptance.unit.test.ts`

#### Scenario: A second loop uses different syntax
- **WHEN** a compatibility driver regains phase advancement through recursion, array iteration or a differently named loop
- **THEN** structural verification fails from the competing authority/call edge rather than relying on a `while (!phaseDone)` literal

### Requirement: Goal scope gates ignore live diff-base overrides

Coding scope gates SHALL ignore `HARNESS_DIFF_BASE_REF` whenever `hasGoalExecutionSignal` is true. The live variable MAY retain its legacy non-goal diagnostic behavior, but it MUST NOT select the baseline of either an agent-side or formal goal gate.

Enforcement: `harness/scripts/goal-phase-runtime.ts`, `harness/scripts/utils/phase-state.ts`

#### Scenario: Goal agent resets the scrubbed variable
- **WHEN** a goal agent sets `HARNESS_DIFF_BASE_REF` before self-invoking the harness
- **THEN** the scope gate ignores the value and uses the frozen goal baseline path

#### Scenario: Non-goal diagnostic run supplies a base
- **WHEN** a direct non-goal harness invocation supplies `HARNESS_DIFF_BASE_REF`
- **THEN** the existing explicit-base diagnostic behavior remains available

### Requirement: Current integrity blockers halt without reviving framework Git adjudication

Current, machine-produced integrity blockers such as process preload injection SHALL continue to classify through the existing `framework_integrity_block` / framework-fault safety path and halt without asking an agent to tamper with framework or gate artifacts. Only a confirmed authorization violation or an actual authorized backtrack SHALL affect recovery. An observation of changed bytes alone SHALL NOT create a backtrack, and relevant input drift SHALL return the affected conclusion to its original owner for revalidation.

Framework Git state SHALL NOT produce an integrity blocker in a new run. New runs SHALL NOT produce `framework_integrity`, `framework_control_plane_dirty`, or any retired manifest/hash subtype. Historical summaries containing old `framework_integrity`, `framework_drift`, `framework_foreign_file`, manifest subtypes, or `integrity_subtypes` SHALL remain readable provenance and SHALL NOT be rewritten or used as current classification, halt, retry, continuation-prompt, or recovery input.

Current integrity classification SHALL recognize only the current producer `node_options_injection` with `process_injection` (including its top-level summary projection). Before a continuation reads a stored summary, retired framework integrity blockers SHALL be removed from the current-decision view. If nothing current remains, no prior failure context SHALL be injected; the phase SHALL revalidate with the current release. A stale/fresh historical framework summary SHALL never classify as `framework_integrity_block` and SHALL not fall through to code-regression guidance.

For every current attempt, the runner SHALL derive exactly one filtered `decisionSummary` from the raw summary. A summary not refreshed by that attempt SHALL have no current decision eligibility. Classification, blocking meta, affected files, effective blocker signature, no-progress/actionability, repair candidates, reconcile observation, retry prompt, and newly emitted phase event fields SHALL consume `decisionSummary` only. The raw summary MAY be retained for verdict/closure/visual receipt and historical rendering, but stale or retired rows SHALL NOT appear in a current signature, meta, repair/reconcile input, prompt, event field, or no-progress halt. Mixed historical+content summaries SHALL retain only the current content decision inputs.

When the current harness exits non-zero without a fresh summary, the runner SHALL preserve its current output diagnostic in the verdict/event/report and use that fact for the next retry prompt. It SHALL NOT reuse an earlier content failure or signature. Operator interruption, timeout, API disconnect, and no-output signals retain their existing priority; an otherwise unclassified current harness failure SHALL use the existing deterministic execution-failure route rather than being relabeled wholesale as a framework bug.

Guidance and goal reports SHALL be source-sensitive: current process integrity guidance SHALL describe the current blocker; historical subtype text MAY be shown as legacy provenance. Generic guidance SHALL NOT claim that a framework file list exists, require a host commit, or advertise allowlist/restore/redeploy as a universal resolution.

Enforcement: `harness/scripts/utils/goal-failure-classifier.ts`, `harness/scripts/goal-phase-runtime.ts`, `harness/scripts/utils/await-confirm-guidance.ts`, `harness/scripts/utils/goal-report-generator.ts`, `harness/scripts/utils/adjudication.ts`

#### Scenario: Process injection still halts

- **WHEN** a new summary contains `node_options_injection` with `blocking_class=integrity` and `classification=process_injection`
- **THEN** goal-runner SHALL preserve the existing integrity halt semantics

#### Scenario: Framework Git state creates no blocker

- **WHEN** the installed release is dirty, staged, committed, untracked, or non-Git
- **THEN** goal-runner SHALL receive no framework-Git integrity result and SHALL NOT halt for that state

#### Scenario: Historical framework integrity is readable

- **WHEN** a stored historical summary contains retired framework integrity classifications
- **THEN** parser/renderer MAY display them as legacy provenance, but classifier/continuation SHALL ignore them and revalidate the phase without halt or code-regression guidance

#### Scenario: Historical framework integrity cannot leak downstream

- **WHEN** a current attempt reads a legacy-only or legacy-plus-content summary
- **THEN** legacy integrity SHALL contribute no blocker signature, blocking meta, affected file, repair/reconcile input, phase event field, or no-progress halt; a mixed summary SHALL retain only the content contribution

#### Scenario: Stale content summary cannot direct a current failure

- **WHEN** the preceding attempt left a compilation-failure summary and the current harness exits non-zero without refreshing it
- **THEN** the old blocker ids, affected files, repair candidates, signature, reconcile input, and retry guidance SHALL be absent from the current decision; the current harness diagnostic SHALL appear in the event/report and subsequent retry prompt

#### Scenario: Runtime signals retain priority over a stale report

- **WHEN** a stale content summary coexists with a current operator interrupt, timeout, API disconnect, or no-output signal
- **THEN** the current runtime signal SHALL retain its established classification priority

#### Scenario: Downstream feature write recovers

- **WHEN** a phase changes an owner-resolvable feature artifact once and bytes are stable/readable
- **THEN** the runner SHALL invalidate trust and backtrack to the owner rather than treating it as a permanent framework-integrity halt

### Requirement: Windows headless binary resolution honors PATH/Spawnability truth per candidate name

On Windows, headless binary resolution SHALL iterate adapter candidate names in their existing
declared order, and within each name SHALL select the first candidate in `where.exe` output order
(or PATH-directory order as fallback) that is an explicitly supported and spawnable Windows
executable form — never preferring `.exe` across directories over an earlier `.cmd/.bat`, and never
accepting an extensionless POSIX (`#!/bin/sh`) or ELF shim merely because the file exists. Supported
forms SHALL be `.exe`, `.cmd/.bat` (spawned through the existing cross-spawn/containment path), and
extensionless files whose header is a native PE image (`MZ`). The resolution result SHALL carry
diagnostic shadowed-candidate info (found-but-skipped or lower-priority entries, bounded) for the
`adapter_probe` event; no CLI registry, lockfile, or version pin table SHALL be introduced.

Enforcement: `harness/scripts/utils/headless-binary-resolve.ts`, `harness/scripts/utils/agent-invoke.ts`

#### Scenario: npm codex.cmd precedes WindowsApps codex.exe in PATH order

- **WHEN** `where.exe codex` returns the npm shim (`codex.cmd`) before the WindowsApps `codex.exe`
  and the npm shim is a supported `.cmd` form
- **THEN** the resolver SHALL select the npm `codex.cmd` and SHALL NOT skip it to pick the later
  `.exe`

#### Scenario: extensionless POSIX/ELF shims are not spawnable Windows runtimes

- **WHEN** a `where.exe` hit has no extension and its file header is `#!/bin/sh` or ELF magic
- **THEN** the resolver SHALL skip it (recording it as shadowed) and continue to the next candidate
  in order; an extensionless hit with native PE header remains selectable as `bare`

### Requirement: New Goal requests share one delivery runtime

The attended and detached entry points SHALL preserve the same original requirement, owner context, deadline, and candidate verdict. Requests that need design SHALL use the common blueprint and human-readable design even when a profile has no dedicated design lens. A verification-only request SHALL retain its selected object, installation authorization and requested verification methods without authoring changes. Named tools SHALL return their own tool result.

#### Scenario: Generic profile starts from a requirement file
- **WHEN** an attended or detached user starts Goal with an original requirement and a generic profile
- **THEN** the runtime SHALL open the original source for independent expectations and route design and construction through the same original request

#### Scenario: Repeated verification requests retain the authorized methods
- **WHEN** a user repeats the same Goal with `--completion-target verification` and the same effective verification methods, subject and installation authorization
- **THEN** the existing run SHALL be reused
- **AND** a change to those authorized inputs SHALL require an explicit correction or new request identity before starting affected work

### Requirement: Delivery recovery preserves the run and narrows re-review to real materials

Unknown obligations SHALL hold their actual downstream consumers until the responsible owner supplies usable inputs. A confirmed design gap within existing full-feature authorization SHALL connect the real workflow owner through existing phase_chain/reused_phases/scope_revised, including UT-discovered use-case gaps. Fresh evidence SHALL remain reusable; request-only authorization SHALL NOT grow. Identity and cumulative budget SHALL remain unchanged. Re-review prompts SHALL consume the actual preceding report snapshot, current repair candidates, changed files and evidence status, disclose missing materials and check existing findings plus direct regressions. The diff SHALL be context, never a file-based gate filter, and optional visual differences SHALL use the shared review disposition.

#### Scenario: A UT design gap needs an owner outside the current chain

- **WHEN** UT discovers a real missing use-case definition and the complete-delivery run omitted plan because its prior design was reusable
- **THEN** the existing revision SHALL append plan to the same run and revalidate UT after its repair, preserving unaffected fresh coding/review evidence and consumed budget

### Requirement: Effective deferred decisions are shared context

Executor, verifier, visual provider and console SHALL receive the same deferred reference elements, original spec note, scope and source path in the existing goal brief. Deferred notes SHALL NOT be represented as user exclusion quotes or a new authority. Conflicting review opinions against an established valid scope SHALL be corrected by the report owner; implementation deviations SHALL return to coding; only erroneous scope registration, missing definitions or target changes SHALL return to the original design/spec owner. Existing verifier, strictness and debt handling SHALL remain authoritative.

Enforcement: `harness/scripts/utils/goal-brief.ts`, `harness/scripts/utils/report-generator.ts`, `harness/scripts/goal-phase-runtime.ts`

#### Scenario: A reference background shows more banks than the accepted scope

- **WHEN** spec defers the reference's bank-count difference and keeps the accepted twenty-bank contract
- **THEN** all brief consumers receive that decision and its source, and an expansion request is checked against that scope rather than automatically dispatched as a coding repair

### Requirement: Construction ownership precedes downstream contract consumption

While plan still owns an unsatisfied construction output, phase write attribution SHALL retain the existing artifact domains without granting source domains from that unfinished contract. After validated plan output is published through the existing scope revision, coding SHALL consume its effective binding using the existing strict reader. This SHALL NOT rewrite the birth manifest, accept an invalid contract or introduce a new rebind channel.

#### Scenario: Plan creates a previously absent construction contract

- **WHEN** contracts.yaml was absent at freeze time and plan creates it during the same run
- **THEN** plan retry SHALL retain its artifact write boundary
- **AND** coding SHALL read the newly validated contract only after the existing scope revision publishes its binding

### Requirement: Preserve unfinished delivery duties through recovery
A successor SHALL inherit the owners of unfinished required obligations, including stages temporarily omitted from the executable chain by definition gaps. Unknown evidence SHALL be re-derived from current inputs rather than promoted to an explicitly requested phase. Valid completed evidence and cumulative budget SHALL remain governed by the existing recovery rules.

Current satisfaction SHALL be projected once from obligations, applicable evidence and causal revision/backtrack history. A previous phase PASS SHALL NOT satisfy a later new or reopened repair duty. The same projection SHALL govern proof supplementation, live scheduling, resume and completion; recorded birth/revision fingerprints remain immutable identity facts. A fresh later PASS may close its repair. Normal downstream-owned test files and reports SHALL NOT invalidate unrelated upstream work. Runless delivery SHALL consume its existing feature revision and phase evidence, without creating a run-event ledger.

#### Scenario: Old PASS cannot discharge a newly discovered repair
- **WHEN** review adds a required plan repair after plan previously passed, or repeats a previously satisfied finding
- **THEN** the authorized plan owner is reopened through the existing recovery path, and old downstream proofs cannot prematurely close the repair
- **AND** unaffected spec evidence remains reusable and a new valid owner PASS is accepted

#### Scenario: Device parking cannot skip the unfinished UT
- **WHEN** UT remains device-blocked after the existing bounded wait
- **THEN** its parking outcome stops dependent testing; after recovery the unfinished UT runs first
- **AND** successful recovery within the wait does not emit a later stale parking event

#### Scenario: Exhausted delivery budget prevents successor creation
- **WHEN** the existing delivery-cycle fold has no usable time or turns after authorized budget overrides are applied
- **THEN** the public entry refuses before creating a successor directory and names the existing manifest and override path
- **AND** text and Markdown status show the same stop reason and elapsed/limit wall budget; running-session sleep remains counted

#### Scenario: Definition work temporarily hides implementation
- **WHEN** a full-delivery run has required coding/review duties held behind an unresolved definition
- **THEN** its successor retains those duties and schedules them after the definition becomes available
- **AND** a request-only task does not acquire unrelated phase authorization

### Requirement: Complete closure with the existing narrow retry
The runner SHALL use the existing closure-only attempt for missing verification or receipt work, without resending the complete stage assignment. Current valid verification SHALL be reused; real semantic failures SHALL retain their existing repair route and budget.

#### Scenario: PASS needs only verification and receipt
- **WHEN** a stage has passed its script checks but closure remains open
- **THEN** the retry receives the current summary/request and only the outstanding closure work
- **AND** the outer driver does not duplicate the stage executor's verifier or report writes

#### Scenario: Unattended terminal delivery
- **WHEN** the user requests unattended completion and a terminal report
- **THEN** the driver follows bounded monitor events while the runner handles supported recovery
- **AND** unsupported recovery or real authorization, budget, or external blockers are reported accurately without blind resume or manual product edits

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

### Requirement: Evidence freshness and repair ownership share effective facts

Stage gates, assess, resume and completion SHALL consume the same existing source ownership and authorized write observations. An owner advancing a declared source/resource/test output SHALL NOT invalidate upstream research merely because bytes changed; the owner still requires its own valid result. Definition gaps SHALL route to their producer. No-progress guidance SHALL retain actual causes, owners and recovery actions in the existing event/status/report fields.

#### Scenario: Coding updates declared resources
- **WHEN** coding modifies a resource in its authorized source set
- **THEN** gate and assess SHALL agree without rerunning spec/plan; unobserved or unauthorized changes and real definition changes SHALL retain invalidation

#### Scenario: The same trusted defect reopens an owner after its PASS
- **WHEN** a current repair candidate withdraws satisfaction after the owner has produced a PASS since the last recorded scope revision
- **THEN** revision merging SHALL preserve the new unmet duty rather than refill it from that earlier PASS
- **AND** after committing the scope, dispatch SHALL use the existing repair transaction to deliver the candidate identity and permit goal-based rejection or repair, retaining authorization, repetition and budget limits

#### Scenario: Supplementing an unkeyed construction declaration
- **WHEN** plan adds a needed entry symbol to an existing integration declaration with no stable row ID
- **THEN** comparison SHALL check the authority's declared fields and retain ordered-array semantics, allowing the non-conflicting supplement
- **AND** changed declared values or an expanded authorized file set SHALL still fail

### Requirement: Session handoff preserves original invocation lifecycle

会话 next/report SHALL 调用同一 GoalPhaseRuntime，交出请求 SHALL 为非终态控制结果，不写 executor_waiting/phase_halt/run_end。签发前 SHALL 保全原作者 instruction、适用写界和身份，并在可读取时记录字节观察，session phase_start SHALL 引用不可变原件；请求/报告只由共同 handoff writer 保存，不另建 pending 状态库。重领/重报/补 gate SHALL 不重计 attempt/预算，不重拍前态；同一 attempt 重签只换合法 fence，不移动原 invoke 时间。签发后的作者窗口 SHALL 计时至报告到达与原截止时间中的较早者；截止后返回 CLI 前的离开时间 SHALL 不计，真实返回 CLI、gate 与收尾仍按原口径计时。

#### Scenario: Last authorized invocation uses the remaining turn
- **WHEN** the last legal invocation has consumed the turn budget and reports a genuine result within the remaining verification reserve
- **THEN** runtime SHALL archive its facts and continue formal gate/finalizer under the original wall deadline without dispatching another model call

#### Scenario: Expired unconsumed request retains the original fence
- **WHEN** request deadline expired and run-control still carries the issuing owner/epoch with no later cancellation/takeover
- **THEN** next/report MAY close the window via existing agent_timeout semantics, preserving writes and elapsed consumption; it SHALL NOT invent process settlement, force takeover or verification priority

#### Scenario: Long formal gate is interrupted
- **WHEN** the host kills the report CLI after accepting execution but before gate completion
- **THEN** re-entry SHALL check the old harness process identity/termination or contain it, reuse the accepted report and resume only missing verification; it SHALL NOT run overlapping gates or call the author again

### Requirement: Out-of-chain repair uses the same handoff transport

Design author, independent questioning and verifier-format repair SHALL use the same issued-request/report mechanism under existing purpose labels, fence and budget. They SHALL NOT become workflow phases or invoke ordinary phase harness/receipt. Design draft/context SHALL survive re-entry; progress SHALL derive from issued calls, accepted reports and existing design repair/publish events. Published canonical content SHALL be reconciled after an interrupted event write, without publishing twice or discarding the original draft.

#### Scenario: Design repair crosses commands
- **WHEN** author, questioning and publication run across separate control commands
- **THEN** they SHALL remain the same transaction with original authority/snapshot and accumulated budget, and only the existing publication/rebind transaction SHALL update canonical artifacts

### Requirement: Completion and release project from one current disposition

Completion consumers SHALL derive the current result from the same applicable user commitments and candidate evidence. A current counterexample or required observation gap SHALL stay visible until verified. Release uses package identity and its external acceptance contract.

A satisfied result SHALL have at least one directly read-back observation from each non-compile invocation that the independent verifier declares required for that result.

An evidence selection that requires a follow-up judgment SHALL keep its satisfaction claims provisional until that judgment. An explicit evidence gap in the final judgment for the same candidate and selection cycle SHALL supersede provisional satisfaction without removing previously established satisfaction or a verified counterexample. A judgment for another candidate SHALL NOT settle the selected candidate's signed expectation numbers or outstanding verification operations.

#### Scenario: Current evidence contains a product counterexample
- **WHEN** the independent result identifies a violated user commitment with evidence of the current candidate
- **THEN** the original author SHALL receive the observed difference and closing condition

#### Scenario: A reused phase still carries a registered finding
- **WHEN** resume/reuse would skip a passed phase whose verified finding remains current (or whose verification format needs completing)
- **THEN** the existing candidate/responsibility path SHALL route the actual repair object to its legal owner; incomplete verification SHALL first return to the original independent verifier
- **AND** an unrelated scope revision, modifier PASS, refusal or noop SHALL NOT close the finding; only current independent evidence about that object may close it while retaining history

#### Scenario: Completion generation uses the verified chain
- **WHEN** the effective scope records a phase as reused while the executing run's replay chain omits it
- **THEN** the generated completion record SHALL carry the effective completion chain so record inspection and consumers agree

### Requirement: Invocation facts and failures are consumed across both transports

Validation-only eligibility SHALL derive from one shared judgment over real invocation facts: a valid process settlement (non-timeout, with `harness_end` for the same invoke) or an accepted session handoff report bound to its issue, plus absence of later execution, backtrack, invalidation or product verdict. A framework-bug or external-defer interruption projection SHALL count as the halt shape even without `phase_halt`; a normal FAIL SHALL NOT. Session and process wrappers SHALL only adapt which completion observation they supply, not decide business eligibility separately.

Device/UT execution SHALL write the existing goal invocation identity. On a same run/phase/attempt, same execution key and complete frozen execution facts, a recorded product failure SHALL be consumed by the formal gate without re-executing the device; tool/environment failures, missing facts, new attempts, input changes, `--force-device` and cleared obstacles SHALL still execute for real. A failed outcome SHALL NEVER enter the success-reuse candidate set and SHALL NOT be rewritten as success.

#### Scenario: Halted run lacks phase_halt
- **WHEN** the author settled normally and the harness ran, but the halt was recorded only as `phase_verdict(action=halt, failure_kind=framework_bug)`
- **THEN** resume SHALL derive validation-only eligibility and run the formal gate without a new author turn

#### Scenario: Formal gate repeats an author self-check failure
- **WHEN** the author's self-check already recorded a product failure for the same invocation and execution key with frozen artifacts
- **THEN** the formal gate SHALL read that failure and produce the same FAIL/defects without another device execution

#### Scenario: New input legitimately re-executes
- **WHEN** attempt, source/test/package/target/config or explicit force changes, or a known device block is cleared
- **THEN** the device SHALL execute again; the recorded failure SHALL NOT be consumed as current

### Requirement: Terminal work and actual session capability remain executable

The stage loop SHALL consume the same current disposition at its terminal boundary. Outstanding duties SHALL return to existing owner backtrack or condition recovery under the original scope and cumulative budget. The runner SHALL generate a required Feature completion original before sealing a successful run; generation failure SHALL retain recoverable work and SHALL NOT advertise Feature completion. Simulator or unknown targets SHALL enter existing device waiting when physical verification is required, and the shared readiness probe SHALL require positive physical evidence before rechecking the original gate.

#### Scenario: Session executor supplies real vision evidence
- **WHEN** an actual session executor can answer the vision canary and export native structured tool events
- **THEN** the runtime SHALL issue the existing request with purpose `vision_canary`, grade the report's original answer with the common grader and cache, and freeze current invocation tool materials with its accepted report
- **AND** reference signing SHALL consume these actual current materials; missing audit evidence SHALL remain unverified, and old process logs SHALL NOT be signed as session evidence

### Requirement: Explicit user deadlines and actual grants govern execution controls

Only an explicit `--user-deadline-at` / `user_deadline_at` UTC input SHALL establish a request deadline. Unfinished continuation SHALL inherit that deadline; old default wall/turn/retry fields SHALL NOT become a human deadline. The runtime SHALL refuse new native calls after that deadline or cancellation and preserve existing work, native identity and unsatisfied evidence. Concrete tools retain their actual timeouts and native calls retain output-silence protection; active authors have no default total runtime limit.

Progress and status SHALL prefer the actual invocation/tool grant recorded in events. Missing grants SHALL remain unknown, without falling back to a historical manifest's default phase timeout. Kill helpers and forced settlement SHALL keep their existing bounded cleanup contract. Call count and active runtime SHALL remain statistics, not new dispatch budgets.

Enforcement: `harness/scripts/goal-phase-runtime.ts`, `harness/scripts/utils/goal-manifest.ts`, `harness/scripts/utils/agent-invoke.ts`, `harness/scripts/utils/goal-progress.ts`

#### Scenario: An expired explicit deadline prevents dispatch
- **WHEN** the original UTC user deadline has passed
- **THEN** no new author or independent native invocation is recorded or dispatched, the original deadline is retained, and unfinished evidence does not become completion

#### Scenario: A live author exceeds a retired default wall limit
- **WHEN** an author is active, the explicit user deadline has not passed and no cancellation or native safety condition applies
- **THEN** old wall, turn, retry and phase-timeout defaults do not stop that author

#### Scenario: Cleanup remains bounded
- **WHEN** a process-tree termination helper fails to settle
- **THEN** the existing bounded kill and force-settlement path records the failure and preserves unknown work without inventing successful native completion

### Requirement: Native launch failures retain their actual cause

The runtime SHALL distinguish a refused native launch, unspawnable CLI or credential error from a product finding. A native launch failure SHALL preserve the real reason and the identity to which it applied.

Enforcement: `harness/scripts/utils/agent-invoke.ts`, `harness/scripts/goal-phase-runtime.ts`, `harness/scripts/goal-mode-entry.ts`

#### Scenario: An adapter rejects the model in use

- **WHEN** the native response proves the requested model is unavailable
- **THEN** the runner reports the model or adapter failure and preserves the original request and authorized recovery

### Requirement: Managed feedback and continuation preserve outstanding work

The runner SHALL preserve each supported result, counterexample and evidence gap, return tool facts to the requesting role, and keep authorization and actual execution distinct. A blocker SHALL affect only the work it prevents. The runner SHALL retain the original deadline, candidate, evidence and unfinished obligations when pausing.

#### Scenario: A shared external condition blocks remaining observations

- **WHEN** the responsible role reports a verified shared obstacle, the corresponding observations remain missing and no other work is actionable
- **THEN** the runner SHALL pause with the actual waiting category, affected items, original records and conditions for continuation
- **AND** it SHALL retain pending work and consume relevant new evidence before deciding whether to dispatch again

#### Scenario: Ownership is recovered after a pause

- **WHEN** the operator takes over, the supervisor restarts the process or an observer reads the current state
- **THEN** the runner SHALL preserve the previous progress decision and SHALL NOT infer a fresh retry or new authority
- **AND** a verified explicit retry or a manually requested `--retry-once` at an entry without verified native message provenance SHALL allow one new opportunity within the original scope
- **AND** a repeated native instruction SHALL NOT reopen the same work again

### Requirement: Managed HMOS execution binds the actual build and deployment

The HMOS profile SHALL distinguish known module scope, verified build inputs, signing availability and package provenance. It SHALL resolve installed dependencies from the physical package location, retain the active product and individual targets, and bind each applicable package to its full digest. The ordinary compile and module-specific UT tasks SHALL retain their configured scope.

#### Scenario: Compilation succeeded but a referenced signing configuration is missing

- **WHEN** the actual compilation succeeds with verified inputs and the product references an undeclared signing configuration
- **THEN** the compile result SHALL retain the successful execution, scope and missing signing facts
- **AND** the runner SHALL NOT infer a deployable package from a previous signed file

#### Scenario: One shared package changes

- **WHEN** a device run needs a local or remote HSP in addition to its HAPs
- **THEN** the installation and evidence SHALL cover the applicable group, independent of member order
- **AND** a changed or missing member SHALL invalidate the previous deployment evidence
- **AND** a successful current installation receipt MAY establish this round when device readback is unavailable, the authorized device and bundle match, all member bytes were checked and no contrary fact exists
- **AND** a previous receipt alone SHALL NOT establish the current installed state
