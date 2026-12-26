# Harness Gates Specification

## Purpose

Define the acceptance gates that MUST pass when AgentMaison publishable content
(`skills/`, `specs/`, `harness/`, etc.) is modified.
## Requirements

### Requirement: Source repository uses one complete test gate

Candidate build and formal release SHALL use the source repository root
`npm test` without selection. Development SHALL have one accepted full run when
the whole task is first handed over, or rely on the run inside the candidate
build when the task includes one. Work in progress and narrow changes after that
run use filtered runs of the affected suites. Another full run follows a fix for
a regression that a full run exposed, a change to shared contracts, runtime,
build or test infrastructure that those suites do not cover, or a change whose
reach is unclear. A full run MUST typecheck once, discover
every valid unit, profile, fixture and root tool test, and execute every
registered case in one global worker budget. A parent watchdog MUST enforce
30,000 ms for each case, including its preparation and cleanup. A full run MUST
fail at 30 minutes if work remains.

#### Scenario: Full report requires complete execution
- **WHEN** an unfiltered root `npm test` runs
- **THEN** it SHALL match registered and completed identities by name and count
- **AND** loading and worker errors, missing, duplicate, skipped, failed or timed-out cases SHALL preclude a passing report
- **AND** a passing report requires equal start and end input snapshots

#### Scenario: A test worker stops after reporting some results
- **WHEN** a supervised suite times out, exits abnormally, or fails cleanup
- **THEN** results already received SHALL remain available with their original diagnostics
- **AND** cases without a result SHALL be distinguished as ended, interrupted or not started
- **AND** the registered count SHALL equal passes plus failures plus cases without results
- **AND** a late runtime failure SHALL revise the corresponding result where attributable, and suite errors SHALL preclude a passing report even if all case results are present

#### Scenario: Cases time out in a development run
- **WHEN** cases time out in a full run
- **THEN** every unfinished case, missing result and suite error put down to the timeouts SHALL belong to a suite where a case timed out
- **AND** for development acceptance each of those suites MAY be rerun in full, on the same tested content and under the same limits, when nothing indicates that the change slowed them down
- **AND** a case that still times out alone, or times out again within the same task, SHALL be investigated before hand-over, and a slowdown caused by the change SHALL be fixed
- **AND** any other failure SHALL be handled on its own, and the full report SHALL stay failed and MUST NOT serve as candidate or release evidence

#### Scenario: Only development records change during a run
- **WHEN** the only tested inputs that change during a full run are plans or records under `.cursor/`
- **THEN** for development acceptance that change is covered by `check-plan-version` and filtered runs of every suite that reads a changed file
- **AND** any other failure SHALL be handled on its own, and the full report SHALL stay failed and MUST NOT serve as candidate or release evidence

#### Scenario: Filter selects suites for local diagnosis
- **WHEN** `npm test -- --filter <suite-name>` runs
- **THEN** it SHALL run all cases in suites whose names contain that literal string
- **AND** no matches SHALL fail and filtered runs MUST leave the full report untouched

#### Scenario: Profile selects one platform by file location
- **WHEN** `npm test -- --profile <id>` runs
- **THEN** it SHALL run every unit and fixture suite located under `profiles/<id>/`, and no other suite
- **AND** an unknown profile or one without tests SHALL fail and the run MUST leave the full report untouched

> **Enforced by:** `AGENTS.md`, `package.json`, `harness/package.json`, `harness/tests/`, `harness/tests/unit/test-infrastructure.unit.test.ts`

### Requirement: Consumer release npm test uses check global phases

The consumer `npm test` script MUST be redefined to `check:global` (catalog + glossary + docs),
matching S3 `run-global-phases` behavior. In the release zip, `harness/tests/` is excluded
from the artifact. The release package MUST leave the source repository's test runner out.

#### Scenario: Release harness package has consumer test semantics
- **WHEN** `npm run release:verify` inspects the staged or extracted release artifact
- **THEN** `harness/package.json` MUST contain `check:global`, and `scripts.test` MUST equal `npm run check:global`

> **Enforced by:** `scripts/release-pack-rules.mjs`, `scripts/verify-release-pack.mjs`

### Requirement: Harness resolves project checks and named requests

The harness SHALL execute global checks from the active workflow. Review, business UT, and device testing SHALL consume the named request and its actual tool evidence. Compile and architecture checking SHALL be callable through `compile`. The feature phase runner and the `spec` and `plan` checkers SHALL be retired.

#### Scenario: Run a selected project check
- **WHEN** a consumer requests `harness-runner --phase docs`
- **THEN** the configured project checker SHALL report the selected document results

#### Scenario: Run a named device request
- **WHEN** a consumer passes `--phase testing --request-file <request> --report-dir <reports>`
- **THEN** the runner SHALL use the profile request provider, retain the original tool results, and stop at the named request endpoint

### Requirement: Architecture judgement never passes what it could not decide

The architecture check SHALL read the actual references of the applicable source files
through the active profile, resolve each one to a real module first and then to its
declared layer, and apply the declared outer, same-layer and inner rules. A violation
SHALL be `FAIL`. Source that no reader could analyse, a reference whose target is
unknown, a file outside every known module, a module without a verifiable layer, and a
same-layer `dag` walk that met any of these SHALL be `WARN` with the file named, even
when other files were analysed cleanly. Without a declared `architecture` the check
SHALL be `SKIP` and state that constraints are not enabled. Only a check that decided
every applicable reference SHALL be `PASS`.

#### Scenario: A static require breaks the layer rule
- **WHEN** `ui` may not depend on `service` and a `ui` module's `.cjs` file contains `require("../other/index.js")` into a `service` module
- **THEN** `inter_module_dependency` SHALL be `FAIL`, the same as for a static import

#### Scenario: One of two named sources cannot be read
- **WHEN** `compile --architecture-only` names a JavaScript file and a Java file and the active profile reads only the former
- **THEN** both checks SHALL be `WARN` and name the Java file, and the command SHALL NOT report success
- **AND** images, documents and an ordinary build SHALL NOT be affected

#### Scenario: A same-layer dag cannot be fully walked
- **WHEN** Pay imports Other in a `dag` layer and Other contains `import(name)`
- **THEN** the check SHALL report that absence of a cycle is unproven instead of `PASS`

> **Enforced by:** `harness/scripts/utils/architecture-checks.ts`, `harness/scripts/utils/source-imports.ts`,
> `harness/scripts/compile.ts`, `harness/tests/unit/generic-coding-host.unit.test.ts`,
> `profiles/hmos-app/harness/tests/unit/project-structure.unit.test.ts`

### Requirement: Validation follows the changed development boundary

Release membership, sanitizer or packer changes MUST receive targeted release
verification proving developer tools do not leak into consumer artifacts. Pure
plan, goal and OpenSpec prose changes SHALL use their corresponding validation
and diff/LF checks; they MUST NOT require another business full test run or pack
solely because development documentation changed.

#### Scenario: Release membership changes are verified
- **WHEN** a change modifies release inclusion, exclusion or package sanitization
- **THEN** the corresponding release verification MUST confirm developer-only paths and scripts are absent

#### Scenario: Development prose uses its own validation
- **WHEN** only a development plan, goal or OpenSpec document changes
- **THEN** the corresponding document validation and diff/LF checks SHALL be required
- **AND** no new business full execution is required solely for those text changes

> **Enforced by:** `scripts/verify-release-pack.mjs`, `scripts/release-excludes.json`

### Requirement: check-init probe phase is read-only

The init inspection harness MUST NOT perform filesystem writes during probe.
Writes previously done in check-init (deprecated cleanup, auto_overwrite sync)
MUST be delegated to init-orchestrate approved tasks.

check-init MUST NOT read, diagnose, create, or modify the host project's
`.gitignore` in any phase. The inspection table SHALL NOT contain a `.gitignore`
inspection row, and no replacement inspection, advisory, or always-SKIP
placeholder MAY be introduced for it. `check-init.ts` SHALL NOT import
canonical-gitignore helpers, expose `gitignore_sync` on its report, or export
gitignore parsing/coverage/advisory helpers from `__testing`.

#### Scenario: check-init probe does not write gitignore
- **WHEN** harness init phase runs against a project root without `.gitignore`
- **THEN** the probe completes without creating, reading, or modifying `.gitignore`,
  and the inspection table contains no `.gitignore` row at all

#### Scenario: No compatibility shell replaces the removed inspection
- **WHEN** the inspection table is enumerated after this change
- **THEN** it MUST NOT contain any inspection whose target is the host `.gitignore`,
  under the old index or any renamed/always-SKIP successor

> **Enforced by:** `harness/scripts/check-init.ts`,
> `harness/scripts/utils/init-task-planner.ts`

### Requirement: Init and setup registry is select-only

`confirmation-registry.yaml` entries for init/setup orchestration MUST NOT
expose `value: custom` or options that collect free-text paths or profile name
strings. Lint MUST fail such entries.

#### Scenario: init.project_profile has preset options only
- **WHEN** `check-skills-confirmation-ux.ts` lints the registry
- **THEN** `init.project_profile` MUST NOT include `value: custom`,
  `init.toolchain_path` MUST NOT be present, `init.populated_diff` MUST NOT
  be present, and `init.adapter` MUST NOT be present

#### Scenario: init.setup portable has no legacy Q1/y channels
- **WHEN** lint scans init/setup registry entries
- **THEN** `portable` / `portable_menu` MUST NOT contain `Q1=`, `all=y`,
  `all=n`, or bare `y=` / `N=` shorthands

### Requirement: Init setup prompts forbid architecture free-text questionnaires

`skills/project/framework-init/prompts/**` and `templates/**` MUST NOT instruct
agents to collect architecture DSL fields via conversational questionnaires
(fully custom flows, field-by-field collection, sublayer follow-up prompts).

#### Scenario: architecture preset docs use select-or-stop only
- **WHEN** `check-skills-confirmation-ux.ts` lints init prompts and templates
- **THEN** files MUST NOT contain interactive patterns such as
  `完全自定义`, `收集字段`, `手工拼装 JSON`, `逐项确认`, `追加问卷`,
  or `继续追问` (except lines explicitly marked as forbidden anti-patterns)

> **Enforced by:** `skills/project/framework-init/prompts/**`,
> `skills/project/framework-init/templates/**`,
> `skills/reference/user-confirmation-ux.md`,
> `harness/scripts/check-skills-confirmation-ux.ts`

### Requirement: hmos-app profile accepts HSP as library module format

The system SHALL treat `HSP` as a valid value for
`doc/module-catalog.yaml > modules[].format` and for design `contracts.yaml >
modules[].format` when the active project profile is `hmos-app`, equivalent to
`HAR` for library export and freshness checks.

#### Scenario: Catalog format_value_valid accepts HSP
- **WHEN** harness-runner executes the `catalog` phase against an hmos-app project
- **AND** `doc/module-catalog.yaml` contains a module with `format: HSP`
- **THEN** `check-catalog.ts` MUST NOT emit `format_value_valid` FAIL for that module
- **AND** `format_value_valid` allowed values MUST be sourced from
  `profiles/hmos-app/profile.yaml > catalog_allowed_module_formats` (including `HSP`)

#### Scenario: HSP modules participate in library export checks
- **WHEN** an hmos-app catalog module has `format: HSP`
- **AND** the module has a resolvable `oh-package.json5 main` export entry
- **THEN** `entry_file_matches_oh_package_main` and `key_exports_fresh_vs_index` MUST
  evaluate that module the same as a `format: HAR` library module
- **AND** coding phase `har_index_export` MUST evaluate contracts modules with
  `format: HSP` the same as `format: HAR`

#### Scenario: Other profiles unchanged
- **WHEN** the active project profile is not `hmos-app` (e.g. `generic`)
- **THEN** this requirement MUST NOT imply global framework support for `HSP`
- **AND** that profile's own `catalog_allowed_module_formats` SSOT remains authoritative

> **Enforced by:** `profiles/hmos-app/profile.yaml`, `profiles/hmos-app/harness/har-export-resolve.ts`,
> `profiles/hmos-app/harness/catalog-entry-file-har.ts`, `profiles/hmos-app/harness/catalog-key-exports-har.ts`,
> `profiles/hmos-app/harness/coding-host-rules.ts`, `harness/scripts/check-catalog.ts`

### Requirement: Workflow manifest supports goal transition fields

The system SHALL extend `specs/workflow-schema.json` and `workflow-loader` to accept optional `transition_policy` and `auto_chain` on workflow manifests.

Enforcement: `specs/workflow-schema.json`, `harness/workflow-loader.ts`, `workflows/spec-driven.workflow.yaml`

#### Scenario: Spec-driven workflow loads transition_policy

- **WHEN** `spec-driven.workflow.yaml` includes `transition_policy: manual`
- **THEN** workflow-loader MUST parse it without validation error

### Requirement: Phase transition policy supports goal_mode resolution

Explicit standalone phase tools and historical records MAY consume phase-policy behavior. New original-request and formal-CU construction SHALL use the shared work-unit disposition to dispatch and continue.

Enforcement: `harness/scripts/utils/phase-transition-policy.ts`

#### Scenario: INCOMPLETE with deferrable block continues when allowed

- **WHEN** classifyPhaseVerdict receives INCOMPLETE with deferrable blocking_class per dependency_policy
- **THEN** it MUST return `defer_external_and_continue_if_allowed`

### Requirement: Screen-locked device produces the existing external-block contract

hmos-app profile 的 UT 失败分类 MUST 对设备锁屏产出 `blocking_class='externalBlocked'` 与 `failure_kind='device_blocked'`，从而落入既有 `DEFAULT_DEPENDENCY_POLICY` 的可 defer 契约。MUST NOT 停留在默认的 `toolchain:false` 分支（该分支会使上层兜底为 `code_regression`）。

精确原因 MUST 只保留在 blocker 的 `details_excerpt` 或既有 HDC diagnosis 中。MUST NOT 新增 summary 顶层字段（`summary.schema.json` 为 `additionalProperties:false`，且该原因仅供人读，不应扩大协议面）。

上游 verdict gate 的环境层指引措辞 MUST 表述为「请人解锁真机」，MUST NOT 使用可被 agent 读作自我指令的「解锁真机」。

#### Scenario: 锁屏归入设备阻断
- **WHEN** `aa test` 因屏幕锁定失败
- **THEN** CheckResult 带 `blocking_class='externalBlocked'` 与 `failure_kind='device_blocked'`

#### Scenario: 混合失败不整体 defer
- **WHEN** 同一 phase 内模块 A 因锁屏失败、模块 B 用例真实失败
- **THEN** MUST NOT 整体判 defer；模块 B 的真实失败仍须 FAIL（设备问题不得掩盖代码问题）

### Requirement: Emulator-backed testing cannot claim a full pass

testing 阶段结论 MUST 由 runner 依可信 device session 派生：当 `target_kind ∈ {emulator, unknown}` 时，**无论 agent summary 声称什么**，最终结论 MUST 封顶为 PARTIAL/DEFERRED，MUST NOT 判定整体 READY/COMPLETED。ut 阶段允许在模拟器上取得 PASS。

该封顶 MUST NOT 依赖 agent 自报（自报即可绕过）。

#### Scenario: 模拟器 testing 不得冒充真机通过
- **WHEN** testing 在托管模拟器上执行且 agent summary 自报 PASS
- **THEN** runner 依 device session 将结论降为 PARTIAL/DEFERRED

#### Scenario: unknown 不被推断为真机
- **WHEN** `target_kind` 无法由正面证据确认
- **THEN** 记 `unknown` 并按模拟器同等封顶处理

### Requirement: Summary 1.2 distinguishes verified closure, assurance, and capability provenance
`harness/schemas/summary.schema.json` and mirrored TypeScript readers SHALL support
summary 1.2 with `assurance`, normalized `capability_resolutions`, and a
capability-resolution contract fingerprint in addition to versioned
`closure_commit@1`. Each resolution SHALL preserve source-attempt provenance needed to
verify freshness. Full-track closure SHALL require the commit marker, valid manifest,
PASS-compatible projected verdict, and the existing blocker constraints.

`summary.depth` and quality-depth protocol fields SHALL NOT coexist with assurance in
3.0.0 persisted output. Legacy summaries without the new protocol SHALL be
non-qualifying until regenerated or explicitly validating-migrated.

#### Scenario: Summary contains a derive fallback after absent artifact
- **WHEN** a phase resolves a derive source after an earlier artifact attempt is absent
- **THEN** summary capability resolution data SHALL retain the absent attempt and selected derive provenance

#### Scenario: Summary has blocked capability
- **WHEN** an applicable fail-policy capability is blocked
- **THEN** summary projection SHALL be at least INCOMPLETE and closure finalization SHALL reject PASS closure

### Requirement: Phase-state persistence is strict during closure
The standalone phase finalizer MUST treat `.current-phase.json` write failure as a failed finalization rather than logging a warning and publishing closed summary state.

#### Scenario: Current-phase state cannot be persisted
- **WHEN** strict phase-state writing fails after evidence artifacts are staged
- **THEN** the finalizer MUST stop before canonical summary commit

### Requirement: Harness output includes deterministic next-step guidance

Feature-scope phase checks SHALL append a bounded next-step block outside the `HARNESS_SUMMARY` machine block and SHALL end with a single `NEXT:` line naming the action to take, the check id and the path or step to change. Failures-only output SHALL remain the default.

Enforcement: `harness/harness-runner.ts`, `harness/scripts/assess.ts`

#### Scenario: A failing run tells the agent what to do

- **WHEN** a feature phase check exits with one BLOCKER
- **THEN** the last line SHALL read `NEXT: 修 <check id> 见 <path或step>，然后重跑本 harness`

### Requirement: Capability-resolution freshness participates in evidence closure
The standalone phase finalizer SHALL add only project-local applicability-provider and every
actual source-attempt dependency through the resolving or invalid terminating attempt
to phase evidence manifest inputs. The existing missing-file representation SHALL be
used for absent paths. The contract fingerprint SHALL remain in the report, summary,
and closure identity, but a framework contract file path MUST NOT enter a consumer
feature manifest or make historical feature closure stale.

> **Enforced by:** `harness/scripts/utils/phase-evidence-manifest.ts`,
> `harness/scripts/utils/gate-fingerprint.ts`,
> `harness/scripts/utils/phase-closure-finalizer.ts`, and fixtures.

#### Scenario: Missing high-priority source appears after closure
- **WHEN** a project-local source recorded missing before a selected fallback becomes present
- **THEN** evidence validation SHALL fail freshness and closure SHALL become stale

#### Scenario: Framework contract is upgraded after consumer closure
- **WHEN** a consumer feature has a closed phase and its framework contract file changes
- **THEN** the feature manifest SHALL remain fresh; the recorded contract fingerprint remains historical closure provenance

### Requirement: Capability outcomes project only blocked states into the quality lattice
Quality-axis derivation SHALL consume the pre-check capability report. Pruned states
SHALL remain explicit only in assurance, resolution provenance, report disclosure, and
assess observed degradations; they SHALL NOT alter a mapped axis, its resolution, phase
advance, closure, release readiness, or completion status. Blocked states SHALL force
release BLOCKED and a projected verdict of at least INCOMPLETE regardless of visual/asset
advance exemptions. The mapped axis SHALL become UNVERIFIED **unless** it already carries
a deterministic FAIL, which SHALL be preserved; the projected verdict SHALL NOT downgrade
an existing FAIL to INCOMPLETE. An explicit minimum assurance floor MAY produce an
assess gap for a pruned degradation but MUST NOT weaken blocked projections.

#### Scenario: Pruned asset capability leaves quality axes unchanged
- **WHEN** an applicable asset capability is pruned
- **THEN** its quality axes, projected verdict, release readiness, and completion status
  SHALL equal the same check set with no pruned capability report
#### Scenario: Blocked capability cannot use visual advance exemption
- **WHEN** a blocked visual capability is otherwise in an advance-exempt axis and its
  axis does not already carry a deterministic FAIL
- **THEN** the mapped axis SHALL be UNVERIFIED and projected verdict SHALL be at least INCOMPLETE

### Requirement: Runtime capability consumption is checked after phase execution
After a checker produces its results, the phase runner or checker finalization SHALL
invoke a pure capability-consumption assertion. It SHALL require exactly one same-ID
check for each active resolved capability, zero for all other capability states, and
contract-owned axis mapping for every capability-backed check.

#### Scenario: Duplicate check IDs for a resolved capability
- **WHEN** a resolved capability produces two same-ID check results
- **THEN** phase finalization SHALL fail the runtime consumption assertion

### Requirement: Request reports preserve capability gaps

A named request SHALL report actual native and framework execution gaps distinctly from a reported product failure. Independent verification SHALL keep each required unverified result visible.

Enforcement: `harness/scripts/utils/request-phase.ts`, `harness/scripts/utils/work-unit-tools.ts`, `harness/scripts/utils/work-unit-completion.ts`

#### Scenario: A producer cannot initialize its tool
- **WHEN** the scoped request is valid and the native tool did not execute
- **THEN** the report retains the actual cause and gives no product pass

### Requirement: Named device testing retains native failure responsibility

When device testing uses the current candidate, the profile SHALL bind the selected package to the actual installation. For a verification-only Goal, a replacement install SHALL require the recorded original-user authorization for the bound candidate, application package and device. When execution verifies an authorized installed object, the profile SHALL bind that installed object and preserve its installation. Neither a UI case nor a UT action may replace it. The profile SHALL report the affected observation as missing evidence when it requires an unauthorized replacement. Actual native failures, unavailable equipment and missing observations SHALL be reported distinctly and link to their original result.

Enforcement: `profiles/hmos-app/harness/providers/device-test-request.ts`, `harness/scripts/utils/work-unit-tools.ts`

#### Scenario: A locked device prevents the case from running
- **WHEN** the device provider reports a locked device before a native assertion runs
- **THEN** the report retains the device failure and leaves the affected assertion unverified.

#### Scenario: A device UT would replace an installation the user asked to keep
- **WHEN** the selected device UT requires installing a test module over the authorized installed application
- **THEN** the provider SHALL preserve the installed application and report missing evidence for that UT, without crediting a native execution it did not perform

### Requirement: hmos-app generated-source classifier contract

hmos-app profile MUST 提供生成物分类器：路径判据 MUST 限定到根 build-profile.json5 声明的模块根；内容判据 MUST 为模板结构白名单加四常量逐值等值（HAR_VERSION 取该模块根oh-package.json5 version；BUILD_MODE_NAME/DEBUG 与冻结 buildMode 互相一致；TARGET_NAME按模块 targets 与冻结 product 推导，无显式声明回落 'default'）；MUST NOT 做字节等值比对（hvigor 版本间模板注释措辞可漂移）。

#### Scenario: 常量与冻结配置逐值一致才降级
- **WHEN** 文件为纯模板且 HAR_VERSION/BUILD_MODE_NAME/DEBUG/TARGET_NAME 与冻结配置推导
  完全一致
- **THEN** 分类为合法生成物；任一值不符则不是

### Requirement: Check errors preserve producer responsibility

Global and named request check failures SHALL explain the actual reason and retain the named result. A native capability or framework failure SHALL be reported with the original error and SHALL preserve the scope of any other executable work.

#### Scenario: A required device is unavailable
- **WHEN** a requested native device tool cannot connect to an authorized device
- **THEN** the tool evidence SHALL retain the cause and the independent delivery SHALL identify the specific missing observation

Enforcement: `harness/scripts/utils/request-phase.ts`, `harness/scripts/utils/work-unit-tools.ts`

### Requirement: Agent-authored YAML shape deviations produce structured FAILs, never crashes

Checkers consuming agent-writable YAML/JSON fields (per the source-artifact→loader→field→consumer inventory: ui-spec.yaml assets/screens trees, visual-parity.yaml mappings, asset-crop-vl.yaml entries, contracts/acceptance/use-cases collections) SHALL iterate via a shared `asArray()` guard so that non-array truthy values (`{}`, `""`, nested dicts) or a null parse cannot throw. Each guarded site SHALL be paired with a shape validation that reports a structured FAIL (expected shape + minimal valid sample); an invalid shape passing silently is a defect.

Enforcement: `profiles/hmos-app/harness/*` inventory sites, shared `asArray` util

#### Scenario: Dict-shaped assets fail with guidance instead of crashing

- **WHEN** an agent writes `assets: {}` (or `mappings.components` as a dict) into ui-spec.yaml / visual-parity.yaml
- **THEN** the affected checker SHALL emit a structured FAIL describing the expected list shape and SHALL NOT throw `[Harness 内部错误]`

#### Scenario: Invalid shapes are not silently washed

- **WHEN** `asArray()` converts a non-array value to an empty list at a guarded site
- **THEN** the paired shape validation SHALL still surface a FAIL for that field (coverage asserted by the fixture matrix: `{}`, `""`, nested dict, parse-null)

### Requirement: Evidence-tiered hvigor error classification

hvigor build 链失败 MUST 按错误码结构化分类：00303217 MUST 归 sdk_home_missing_or_invalid（并提示 framework 调用链已自动派生 DEVECO_SDK_HOME）；00303168 MUST 归 sdk_component_missing（中性事实）；仅当同时取得 SDK manifest 格式/SDK 版本/hvigor 版本证据时才 MAY 升级为 sdk_layout_or_version_incompatible_suspected 并给出装配套 SDK/降级 hvigor/IDE 编译三选一指引。诊断 MUST 头部化（details 首行 ≤180 字，经共享 diagnostic util），构建日志移后。

#### Scenario: 无证据不得断言不兼容
- **WHEN** hvigor 报 00303168 而 SDK manifest/版本证据未取得
- **THEN** 诊断输出 sdk_component_missing 与取证指引，不得出现"版本不兼容"断言

#### Scenario: 诊断不埋日志尾
- **WHEN** compile 失败 details 含 5KB 构建日志
- **THEN** 首行即结构化诊断头（错误码+归类+下一步），日志在其后

> **Enforced by:** `profiles/hmos-app/harness/hvigor-runner.ts`, 共享 diagnostic util

### Requirement: Summary blockers carry scalar actionability from a single registry

`CheckResult`/summary blockers SHALL support a scalar `actionability` field limited to `agent_fixable | human_only | toolchain_blocked` (no mixed value — mixed gate output is expressed by the existing separate blocker ids along the gate lifecycle). Resolution SHALL follow a single shared registry pure function (colocated with the failure classifier, reusing the existing toolchain id/blocking-class predicates — no third taxonomy) with the priority chain: explicit `actionability` on the check result → failure-kind/blocking-class compatibility mapping → default `agent_fixable`. The initial migration table SHALL at least map: `capture_completeness_external` → agent_fixable; `fidelity_deferrals_human_sign` and the awaiting-human-confirmation family (including `fidelity_capability_pregate`, `capability_missing_strong_intent`, `await_human_fidelity_tier`) → human_only; `capture_completeness_external_ocr_unavailable` and `blocking_class=device_toolchain` → toolchain_blocked. Summary mapping, runner retry-prompt projection, and reports SHALL consume the same registry; a drift test SHALL bind registry ↔ classifier ↔ schema.

Enforcement: `harness/scripts/utils/goal-failure-classifier.ts`, `harness/scripts/utils/summary-blockers.ts`, `harness/scripts/utils/types.ts`, `harness/schemas/summary.schema.json`

#### Scenario: an unregistered blocker keeps today's behavior

- **WHEN** a blocker id appears in no registry entry and carries no explicit actionability
- **THEN** it SHALL resolve to `agent_fixable` and the retry flow SHALL behave exactly as before this change

### Requirement: Gate guidance separates agent and operator audiences

Generic auto-guidance and per-gate suggestions delivered to the retrying agent SHALL contain only artifact-level actions; framework-internal mechanics (implementation lookups, memory-manifest injection routes) SHALL move to an `operator_note` field rendered in goal reports but excluded from the agent retry-prompt failure feedback. The retry feedback block SHALL end with an explicit red line against reading or modifying framework internals to pass gates. When the previous failure contained an unknown-schema-key BLOCKER, the next retry prompt SHALL append the legal key list generated from the schema SSOT (model-agnostic trigger).

Enforcement: `harness/scripts/utils/report-generator.ts`, `harness/schemas/summary.schema.json`, `harness/scripts/goal-runner.ts`

#### Scenario: the agent no longer gets sent into framework source

- **WHEN** a gate fails whose remediation note mentions the structured-ref-elements memory manifest
- **THEN** the retry prompt SHALL show only the artifact-level fix while the goal report carries the operator_note

### Requirement: Machine-readable personal-setup preflight exit

harness-runner 的 personal-setup 前置校验失败时 MUST 在退出前输出并持久化机读 HARNESS_PREFLIGHT 结果（含 code/capability/prerequisite/双出口指引），退出码非零语义不变；机器行为恒 MUST 为"输出结构化缺口 + 非零退出"——MUST NOT 读 stdin、MUST NOT 生成任何确认 receipt、MUST NOT 放行或绕过 phase。

#### Scenario: goal 侧可分类
- **WHEN** goal 链（或交互态）遭遇 deveco_toolchain_missing 类前置缺口
- **THEN** 存在机读 HARNESS_PREFLIGHT 产物供 goal-runner 分类为 await_human_capability_gap，而非裸 console.error

#### Scenario: 交互态双出口
- **WHEN** 交互态 agent 收到该 preflight 失败
- **THEN** 文案含双出口（引导安装默认 | 用户确认后诚实停止并 resume 恢复），且注明用户确认仅为知情记录、不构成任何授权

> **Enforced by:** `harness/harness-runner.ts`, `harness/scripts/utils/personal-setup-gate.ts`

### Requirement: Scope red lines survive small scale

`diff_within_scope` 与 spec 的 Scope 声明章节校验在 small 档 MUST 保持与 standard 一致，MUST NOT 随 scale 降级。

#### Scenario: small 档越界照拦
- **WHEN** small 档 feature 的实际交付触及原请求明确排除的模块，或已证实有未经授权的操作
- **THEN** `diff_within_scope` BLOCKER FAIL（与 standard 行为一致）

#### Scenario: 同工作区并行需求
- **WHEN** 另一个请求修改与本次验收无依赖的 out_of_scope 文件
- **THEN** 当前请求保持原范围和验收处置，报告披露本次未审查的路径

> **Enforced by:** `harness/scripts/goal-phase-runtime.ts`, `specs/phase-rules/coding-rules.yaml`

### Requirement: Receipt checks report explicit method evidence

The explicit receipt checker SHALL assess its requested method's actual verifier, trace, context and self-check evidence under the applicable evidence policy. Required evidence is checked, optional absence is a diagnostic and disabled evidence is marked inapplicable. Its result and location SHALL NOT govern dispatch, feedback continuation or completion of a new original-request or CU work unit.

#### Scenario: No phase receipt exists for a verified candidate

- **WHEN** a new work unit has no receipt but its independent results and applicable machine evidence satisfy its original promises on the current candidate
- **THEN** the completion coordinator SHALL accept the candidate and status, NEXT, assess, CU readiness and assembly SHALL read the same result

### Requirement: Two-layer evidence snapshot

receipt frontmatter 与 `.current-phase.json` MUST 记录 `evidence_policy_snapshot`，每凭证项含两栏：policy 档（`required|optional|off|not_applicable`）与 `validation_status`（`provided|missing|skipped_by_policy|not_applicable`）。快照 MUST 带 `policy_schema_version` 并与 C0 fail-safe 语义共用 schema。

#### Scenario: receipt 保留但 trace opt-in 关闭可稳定校验
- **WHEN** full×balanced 的 receipt 声明 trace policy=optional、validation_status=missing
- **THEN** 校验通过且组合判据机读可查，不依赖散文 N/A

> **Enforced by:** `harness/scripts/check-receipt.ts`, `harness/harness-runner.ts`

### Requirement: Work-unit completion consumes current candidate evidence

New original-request and CU completion SHALL read the same scoped independent expectations, actual candidate input and tool observations, independent handback, and applicable assembly facts. Completion SHALL use no phase receipt, fixed report bundle, phase closure status or legacy lite rule. A successful static source observation MAY satisfy its own promise. Tool success alone SHALL NOT substitute for a specific behavior.

#### Scenario: A referenced device screenshot is missing

- **WHEN** a result cites a trace descriptor whose actual image cannot be resolved or whose bytes disagree
- **THEN** the result SHALL remain missing evidence, while another item with current evidence may remain satisfied

#### Scenario: A citation reads back only what the cited text original holds

- **WHEN** the verifier cites a text original by a quote, or by lines `L3`/`L3-L5` optionally followed by a wrapped quote and an unwrapped note
- **THEN** a bare quote SHALL count only where it appears in that file, and a quote after lines only where it appears within those lines, whitespace aside; bare lines SHALL read back as written; the unwrapped note SHALL be ignored
- **AND** a paraphrase, a quote absent from the file or found only outside the named lines, a line out of range or an empty line SHALL NOT read back, and a JSON original SHALL be cited by pointer only

#### Scenario: A failed device run proves only its passed cases

- **WHEN** one case of a device run passes its own native checks and another fails, and a result claims an expectation satisfied from that run
- **THEN** the claim SHALL be accepted only when it cites an original of the passed case; citing the failed case SHALL leave it missing evidence, while a counterexample from the failed case SHALL stand

#### Scenario: A read-through defect has no expectation number

- **WHEN** the verifier, reading the unit's changed files in the same round, reports a defect with a location, a concrete counterexample, one of the four consequence classes and a close condition
- **THEN** completion SHALL remain incomplete and the defect SHALL return to the original author; only a later verifier result on a different candidate SHALL close it against its original close condition, the identical claim raised again on the candidate it was closed on SHALL NOT reopen it, and a finding without a counterexample or close condition SHALL be shown only as a suggestion
- **AND** a reported defect that differs from an open claim in location, wrong behavior, consequence or close condition SHALL stay a separate open claim; only an identical one SHALL merge with it

#### Scenario: Step results and the requirement page are not candidate input

- **WHEN** tool results land under the unit's step reports and the requirement page is rebuilt
- **THEN** the candidate identity SHALL stay unchanged, while an author test, plan or assertion beside those reports SHALL change it
- **AND** inside an author window, new step results and a page rebuild SHALL NOT be write-boundary conflicts; the page is a projection that each rebuild overwrites, not a guarded file
- **AND** an execution's own issued outputs under its execution directory SHALL be the only tool files held immutable; the author's own inputs to that execution (plans, cases) SHALL stay writable, and changing one SHALL only end the earlier evidence's currency

#### Scenario: Build state the author leaves behind is not candidate input

- **WHEN** the author's changes include paths Git ignores, or generated files the profile identifies as rewritten from its template by every build
- **THEN** those generated files SHALL stay out of the candidate identity wherever they sit, while a same-named file whose content does not match the template SHALL still count
- **AND** Git-ignored paths SHALL stay out of a single request's Git-listed product files and out of the author's changes, and so out of the tool targets, the verifier's read-through list and the default UT targets
- **AND** the unit's test input directories and a change unit's declared write scope SHALL count as a whole without Git-ignore filtering, and where the project is not a Git repository or Git cannot run, no Git-ignore filtering SHALL apply

### Requirement: Legacy phase id alias with warning

The harness SHALL accept legacy phase ids `prd` and `design` as aliases for
`spec` and `plan` respectively, normalizing them before check execution and
emitting a WARN on first use per run.

#### Scenario: Legacy prd phase id runs spec checks
- **WHEN** harness-runner is invoked with `--phase prd`
- **THEN** it MUST execute spec-phase checks and emit a deprecation WARN

#### Scenario: In-flight current-phase resumes with legacy id
- **WHEN** `.current-phase.json` contains `"phase": "plan"` after framework upgrade
- **THEN** goal-runner or harness MUST normalize to `plan` and continue without manual edit

### Requirement: Spec to plan traceability gate

The harness SHALL verify that structured non-functional, security, performance,
and DFX constraints declared in spec (`acceptance.yaml` or spec.md structured
blocks) have corresponding implementation entries in `plan.md` or
`contracts.yaml`.

#### Scenario: Missing plan mapping fails trace check
- **WHEN** spec declares a BLOCKER security constraint without a plan/contracts mapping
- **THEN** the spec→plan traceability check SHALL FAIL with severity BLOCKER

### Requirement: Check id alias for renamed gates

The harness SHALL resolve legacy check ids (`prd_p0_coverage`,
`scope_consistency_with_prd`, etc.) to renamed counterparts (`spec_p0_coverage`,
`scope_consistency_with_spec`) when reading `phase_rules_overlays` and
`compat.yaml` exempt patterns.

#### Scenario: Overlay references legacy prd check id
- **WHEN** an instance overlay keys `prd_p0_coverage` after rename
- **THEN** harness MUST apply the overlay to `spec_p0_coverage` and emit a WARN

### Requirement: UT phase detects host artifacts under harness root

The system SHALL detect when host project artifacts (especially UT-related trees
derived from `contracts.modules[].package_path`) are written under `ctx.harnessRoot`
instead of under `ctx.projectRoot`, and MUST report `harness_host_artifact_pollution`
as BLOCKER when any violation is found.

#### Scenario: Misplaced package_path under consumer harness
- **WHEN** `framework/harness/{package_path}/` exists on disk for a module declared in `contracts.yaml`
- **AND** harness-runner executes the `ut` phase for that feature
- **THEN** `check-ut.ts` MUST emit `harness_host_artifact_pollution` with status FAIL and severity BLOCKER
- **AND** details MUST include layout-resilient display paths and migration guidance

#### Scenario: Profile may extend pollution patterns
- **WHEN** the active project profile implements optional `collectHarnessPollutionExtras`
- **THEN** violations from profile extras MUST be merged with core contract-path violations
- **AND** any non-empty merged set MUST trigger BLOCKER (parallel merge, not sequential gates)

> **Enforced by:** `harness/scripts/check-ut.ts`, `harness/scripts/utils/harness-path-guard.ts`, `specs/phase-rules/ut-rules.yaml`

### Requirement: Shared layer must not contain platform tool names

The system MUST forbid `AskUserQuestion` and `AskQuestion` in publishable shared
layers (`skills/`, `profiles/`, `agents/shared/`, `templates/`). Platform tool
names SHALL only appear in adapter-specific directories (`agents/claude/**`,
`agents/cursor/**`, etc.).

#### Scenario: Skills directory lint passes
- **WHEN** `check-skills-confirmation-ux.ts` scans publishable shared layers
- **THEN** no file under `skills/`, `profiles/`, `agents/shared/`, or
  `templates/` MUST match `AskUserQuestion` or `AskQuestion`

> **Enforced by:** `harness/scripts/check-skills-confirmation-ux.ts`

### Requirement: Confirmation registry schema 2.0 completeness

The system SHALL require `confirmation-registry.yaml` to use `schema_version: "2.0"`
with complete `options` (or `matrix_options`) for all registered confirmation
entries, and MUST NOT contain deprecated `widget_hint` or `widget_options_ref`
fields.

#### Scenario: Registry lint rejects legacy fields
- **WHEN** confirmation UX lint runs against `confirmation-registry.yaml`
- **THEN** entries with class `enum|gate|freeform_approval|artifact_checkbox` MUST
  have non-empty `options` arrays and the file MUST NOT contain `widget_hint:` or
  `widget_options_ref:`

> **Enforced by:** `harness/scripts/check-skills-confirmation-ux.ts`,
> `skills/reference/confirmation-registry.yaml`

### Requirement: Interaction layer consumer smoke test

The system SHALL provide `harness/scripts/smoke-interaction-renderer.ts` that
validates both framework source templates and consumer-level artifact paths after
simulated init materialization.

#### Scenario: Smoke test passes in CI
- **WHEN** `npx ts-node harness/scripts/smoke-interaction-renderer.ts` runs from
  the framework repository
- **THEN** it MUST pass Phase A (claude source templates) and Phase B (tmpdir
  consumer smoke including deprecated artifact cleanup and generic bundle-root
  renderer relocation)

> **Enforced by:** `harness/scripts/smoke-interaction-renderer.ts`,
> `docs/operations/release-checklist.md`

### Requirement: Base summary is receipt-independent and atomic

独立 phase 工具的 writeRunSummary MUST 拆为 base 与 closure patch 两段：base summary MUST 不依赖任何 receipt 校验结果、MUST 为完整 schema-valid 快照（next_action 以"未闭环/等待 receipt"初值填充、closure_status=open）、MUST 原子写入；closure patch MUST 只更新 receipt_status/closure_status/next_action，MUST NOT 首建文件。进程在 patch 前中断时，磁盘上 MUST 仍是合法 open 态 summary。

#### Scenario: patch 前崩溃
- **WHEN** base summary 已写、closure patch 未执行时进程终止
- **THEN** summary.json 通过 schema 校验且 closure_status=open，不残留旧 closed 态

> **Enforced by:** `harness/harness-runner.ts`

### Requirement: Legal early failures publish the current base summary

After phase and Feature identity are valid and a safe report directory is available, scope-freeze, capability-input, and feature-artifact precheck failures SHALL use the existing script-report and base-summary writers before exiting non-zero. A thrown baseline or input-binding error SHALL become a current structured BLOCKER result; it SHALL NOT leave an earlier summary as the newest apparent phase result. Invalid invocation identity or an unsafe/unresolvable report location remains a direct non-zero diagnostic and MUST NOT force a report write.

#### Scenario: Capability input resolution throws after identity validation

- **WHEN** current facts-baseline or bound-input validation throws during a legal phase invocation
- **THEN** the harness SHALL write a current failing script report and open base summary containing that diagnostic, then exit non-zero

#### Scenario: Scope freeze resolution throws after identity validation

- **WHEN** the current Feature scope cannot be parsed or legally revised
- **THEN** the harness SHALL write a current `execution_scope_frozen` failure summary rather than leaving the preceding phase summary current-looking

> **Enforced by:** `harness/harness-runner.ts`, `harness/scripts/utils/report-generator.ts`

### Requirement: Process-integrity SSOT stays runner-side

新格式下预加载注入检测 SSOT MUST 为 runner 的 runProcessIntegrityPreflight CheckResult（BLOCKER 时 base summary 必 FAIL）；MUST NOT 新增 summary/trace 专用扫描；旧格式 receipt 兼容期 MUST 继续执行 script_harness.command 注入特征校验。

#### Scenario: 直启 harness 预加载注入
- **WHEN** NODE_OPTIONS 携带 --require 预加载启动 harness
- **THEN** process_integrity BLOCKER → base summary FAIL → 闭环不成立（不依赖 receipt 层扫描）

> **Enforced by:** `harness/harness-runner.ts`, `harness/scripts/utils/process-integrity.ts`, `harness/scripts/check-receipt.ts`

### Requirement: Personal setup gate covers catalog and glossary

`harness-runner` MUST evaluate personal setup before feature phases including
`catalog` and `glossary`. Exempt phases MUST be limited to `init` and `docs`.

#### Scenario: catalog phase requires personal setup
- **WHEN** harness-runner runs with `--phase catalog` and personal setup is incomplete
- **THEN** the runner exits non-zero before script harness unless internal init exempt applies

> **Enforced by:** `harness/harness-runner.ts`

### Requirement: Init internal global phases may bypass personal gate

When `HARNESS_INIT_INTERNAL_GLOBAL_RUN=1` is set, `harness-runner` MUST skip
personal setup gate **only** for `catalog` and `glossary` phases spawned from
`run-global-phases`. Other phases (e.g. `prd`, `coding`) MUST still run the gate
even if the env is set. This env MUST NOT be documented for ordinary phase entry.

#### Scenario: run-global-phases after init succeeds without local json
- **WHEN** `init-task-executor` runs `run-global-phases` with `HARNESS_INIT_INTERNAL_GLOBAL_RUN=1`
- **THEN** catalog/glossary/docs harness invocations proceed without personal gate failure

> **Enforced by:** `harness/scripts/utils/init-task-executor.ts`, `harness/harness-runner.ts`

### Requirement: check-personal-setup ensure mode

`check-personal-setup.ts --ensure` MUST deterministically ensure personal setup:
auto-write local when exactly one materialized adapter with entry exists;
return `needs_adapter_choice` when multiple; `no_materialized_adapter` when none.

#### Scenario: single materialized adapter auto ensured
- **WHEN** `--json --ensure` runs with fallback status and one materialized adapter with entry file
- **THEN** JSON has `ok: true`, `ensured: "auto_single_adapter"`, and `framework.local.json` is written

#### Scenario: zero materialized adapters
- **WHEN** `--json --ensure` runs with fallback and empty `materialized_adapters`
- **THEN** JSON has `ok: false`, `code: "no_materialized_adapter"`, no local file written

> **Enforced by:** `harness/scripts/check-personal-setup.ts`, `harness/scripts/utils/personal-setup-gate.ts`

### Requirement: Device observations prove the requested state change

Independent verification SHALL use the original request, observations for the actual interaction, and evidence from the selected candidate. A tool exit status SHALL NOT substitute for the requested behavior.

#### Scenario: A prerequisite confirmation was omitted from a real case
- **WHEN** the case passes even when the explicitly required intermediate confirmation is omitted
- **THEN** that case SHALL NOT prove the confirmation requirement

Enforcement: `harness/scripts/utils/work-unit-construction.ts`, `harness/scripts/utils/work-unit-tools.ts`

### Requirement: Review closure follows the disposition of mandatory findings

Review SHALL evaluate every open mandatory issue row regardless of the declared conclusion. The original independent Review SHALL address disputed findings against current evidence and route confirmed repair to the responsible owner. A valid independent disposition SHALL close a refuted finding by its bound identity. The existing classification column SHALL support 视觉保真. Under valid best_effort fidelity, non-critical visual MAJOR findings MAY be disclosed without coding repair. Pass and conditional pass SHALL both be accepted when only such findings remain, while raw counts and open states stay intact. Hard requirements, functional MAJOR and BLOCKER SHALL remain binding. Missing or corrupt fidelity SHALL NOT grant disclosure. Valid defer/excluded SHALL be verified against existing ref-elements, deferrals and requirement quotes. Wrong scope registration returns to spec. Review SHALL NOT write another visual debt ledger or pre-sign device visual PASS/release READY. Conditional-review authorization receipts and accepted-risk statements MUST NOT suppress candidates, advance review, or close the feature. A phase verifier PASS MUST NOT be consumed as product PASS.

Enforcement: `harness/scripts/check-review.ts`, `harness/scripts/utils/repair-candidates.ts`, `harness/harness-runner.ts`

#### Scenario: open MAJOR findings cannot be accepted away

- **WHEN** review has two current verified MAJOR findings and a legacy conditional authorization receipt
- **THEN** the findings SHALL route to their owner and review SHALL not close until a fresh review verifies resolution

### Requirement: Agent-authored feature YAML cannot crash the harness

The feature spec loader SHALL catch YAML syntax failures in `contracts.yaml`, `acceptance.yaml`, and `use-cases.yaml`, preserve the file name, parser code and available line/column in `shape_issues`, and continue the current harness run. The existing `feature_spec_shape` check SHALL emit a structured BLOCKER in the same run; a malformed file MUST NOT terminate the harness before summary generation.

Enforcement: `harness/scripts/utils/spec-loader.ts`, `harness/harness-runner.ts`

#### Scenario: Plain scalar containing colon-space is reported in the same run

- **WHEN** an acceptance `device_focus` plain scalar contains an unquoted `subtitle_position: below` and YAML reports `BLOCK_AS_IMPLICIT_KEY`
- **THEN** the current harness report contains an actionable `feature_spec_shape` failure naming `acceptance.yaml` and its line/column, while unrelated checks still execute

### Requirement: Build phases MUST NOT guess the compile form; unresolved stops via existing channels

coding、ut 与 device-testing 的构建入口 MUST 在参数装配前解析一次 product selection，
且解析结果 MUST 作为构建参数显式传给 hvigor（不得在装配内再次名称猜测），
同一 ProductSelection 对象 MUST 直接传给失败分类器与 details 生成器（内存传播，
MUST NOT 依赖 metaExtras 或 result 对象字段做运行时传播）。

source 优先级 MUST 为：`explicit_run`（本次调用显式参数）→ `confirmed_env`
（`HARNESS_DEVICE_TEST_PRODUCT` 等既有 env 覆盖；goal 冻结的 testing product 走同一入口）
→ `explicit_config`（config 值且 local 确认值逐字相等）→ `sole_candidate`
（build-profile.json5 单候选）→ `unresolved`。

名称启发式（`product`/`default`/首位）MUST NOT 产出选定值，仅供 `unresolved` 时的候选
展示排序。

`unresolved`（构建形态无法确定——**四种原因**：`multi_candidate_unconfirmed` 多候选且
config 值未确认 / `no_build_profile` build-profile.json5 缺失 / `empty_products`
存在但未声明 app.products / `unparseable_build_profile` 无法解析）MUST 停止并要求确认：
交互式 harness 出口产出既有 BLOCKER FAIL（复用 `externalBlocked` 语义，不新增 failure
kind、不新建停止机制），details MUST 如实说明原因并列出全部候选（后三种原因**没有真实
候选**，MUST NOT 用虚构 `default` 冒充 `sole_candidate`）；MUST NOT 以未捕获异常打崩
门禁脚本。goal 无人值守由 `goal-runner` 启动前置检查先行处理（见 goal-runner spec），
MUST NOT 跑到 coding 阶段中途才停。

失败归因在 source 非 `explicit_run`/`confirmed_env`/`explicit_config` 时，explanation
MUST 以首句声明编译形态未经确认。

#### Scenario: 多候选且未确认的宿主不再被猜测
- **WHEN** build-profile.json5 声明多个 product，config 无 `preferredProduct` 或未在本机确认
- **THEN** 构建入口 MUST 报告 `unresolved` 阻断（原因 + 候选 + 确认引导）
- **AND** MUST NOT 选 `product`/`default`/首位继续构建

#### Scenario: build-profile 缺失/为空/不可解析不得虚构 default
- **WHEN** build-profile.json5 缺失（或存在但未声明 product / 无法解析）
- **THEN** 构建入口 MUST 报告 `unresolved`（`no_build_profile` / `empty_products` /
  `unparseable_build_profile`，候选为空），MUST NOT 以虚构 `default` 当作 `sole_candidate` 继续构建

#### Scenario: 单候选与已确认工程行为不变
- **WHEN** build-profile.json5 只有一个 product，或 config 值与 local 确认值相等
- **THEN** 构建照常执行，且报告 MUST 包含 `编译形态：product=<X>（来源：<source>）；工程可选：<candidates>`

#### Scenario: 构建期间外部配置改变
- **WHEN** 构建执行过程中外部修改了 config/build-profile
- **THEN** 该次构建的分类与报告 MUST 继续使用构建前解析的 selection（MUST NOT 二次解析）

> **Enforced by:** `profiles/hmos-app/harness/product-selection.ts`,
> `profiles/hmos-app/harness/coding-host-rules.ts`,
> `profiles/hmos-app/harness/ut-host-impl.ts`,
> `profiles/hmos-app/harness/providers/device-test-build.ts`,
> `harness/scripts/check-testing.ts`,
> `harness/tests/unit/*`（product-selection / hvigor-build-verdict / detect-product 语义）

### Requirement: Frozen attempt context is identified by target and frozen marker together

判定「本 attempt 已冻结」MUST 同时要求 `MAISON_DEVICE_ATTEMPT_FROZEN=1` **与**
`HARNESS_HDC_TARGET` 非空——goal 的设备就绪门取得 READY 时经 `deviceEnvFor` **成组**注入
`{HARNESS_HDC_TARGET, MAISON_DEVICE_SESSION_ID, MAISON_DEVICE_ATTEMPT_FROZEN}`，
故单字段判据 MUST NOT 被当作冻结证据。

`MAISON_DEVICE_ATTEMPT_FROZEN=1` 但 `HARNESS_HDC_TARGET` 缺失 MUST 判为冻结上下文损坏并
**fail-closed**：MUST NOT 回落到「隐式选择唯一在线设备」，否则手工设置单个环境变量即可绕过
设备门。

冻结上下文命中时，普通模式入口前置 MUST 整体让路：MUST NOT 重新解析目标、MUST NOT 重新
查询设备策略、MUST NOT 覆盖已注入的 env。

#### Scenario: 只有冻结标记没有目标
- **WHEN** 环境中 `MAISON_DEVICE_ATTEMPT_FROZEN=1` 而 `HARNESS_HDC_TARGET` 为空
- **THEN** 入口前置 MUST 阻断并说明冻结上下文损坏
- **AND** MUST NOT 解析任何目标、MUST NOT 查询设备策略

#### Scenario: goal 注入的完整上下文不被二次处理
- **WHEN** goal 就绪门已注入 target/session/frozen 后 agent 自跑 harness
- **THEN** 入口前置 MUST 复用该目标且不重查策略

> **Enforced by:** `harness/scripts/utils/device-readiness-gate.ts`,
> `harness/tests/unit/device-readiness-gate.unit.test.ts`

### Requirement: Quality judgment depends on independent current evidence

An accepted action permission SHALL allow the selected execution. It SHALL NOT close a product counterexample or fill a required evidence gap.

Enforcement: `harness/scripts/utils/work-unit-tools.ts`, `harness/scripts/utils/work-unit-completion.ts`

#### Scenario: A permitted check has a real failed assertion
- **WHEN** the authorization is valid and the native evidence contradicts the expected behavior
- **THEN** the actual finding remains unresolved

### Requirement: Explicit contract file references are validated

Project-relative contract references SHALL be parsed using the shared reference reader. A contract mention is navigation and SHALL NOT authorize writes. Authorization follows the original user request and its accepted restrictions.

#### Scenario: An explicit caller supplies a non-project path in a contract
- **WHEN** a file reference resolves outside the selected project
- **THEN** the reference reader SHALL report the invalid path

Enforcement: `harness/scripts/utils/contract-reference-closure.ts`

### Requirement: Goal phase gates consume a frozen runtime context

Every goal phase gate SHALL be invoked by `GoalPhaseRuntime` only after the applicable `PhaseExecutionContext` has been prepared and frozen. Attended and detached execution SHALL provide the same gate inputs for equivalent run/phase/attempt facts. A gate or executor MUST NOT discover the active run by scanning, reconstruct missing runtime facts from current HEAD/env/provider state, or write a competing phase decision.

Enforcement: `harness/scripts/goal-phase-runtime.ts`, `harness/harness-runner.ts`, `harness/scripts/utils/goal-in-session-driver.ts`, `harness/scripts/goal-runner.ts`

#### Scenario: Equivalent executor results enter identical gates

- **WHEN** attended and detached executors return equivalent results for the same frozen phase context
- **THEN** the runtime SHALL invoke the same gate path with equivalent inputs and derive the same verdict/backtrack/close semantics

#### Scenario: Executor cannot call a gate directly

- **WHEN** production structure is inspected
- **THEN** no `GoalPhaseExecutor` implementation SHALL import or invoke a phase check/harness entry directly

### Requirement: change phase gate

> **已退役（c2f7a91e）**：本条款描述的 lite 执行能力及专用实现已删除，当前发布件 MUST NOT 执行本退役条款；迁移边界见 `MIGRATION.md`。标题暂留作 `responsibility-dispatch-convergence` 的 REMOVED 源条款，归档时删除，不构成当前可用能力或实现保证。

`change` phase MUST 由 `check-change-lite.ts` 校验：change.md 章节存在性、scope 模块名对照 architecture/catalog 合法、验收与任务 checkbox 语法合规。

#### Scenario: scope 模块名不合法
- **WHEN** change.md 的 in_scope 模块不存在于 catalog/architecture
- **THEN** change phase BLOCKER FAIL

### Requirement: exit gate is the single lite checkpoint

> **已退役（c2f7a91e）**：本条款描述的 lite 执行能力及专用实现已删除，当前发布件 MUST NOT 执行本退役条款；迁移边界见 `MIGRATION.md`。标题暂留作 `responsibility-dispatch-convergence` 的 REMOVED 源条款，归档时删除，不构成当前可用能力或实现保证。

`exit` phase MUST 一次性执行：编译 + lint（profile provider）+ `diff_within_scope` + 验收 checkbox 全勾校验 +（acceptance 存在 unit 层条目时）UT。`diff_within_scope` 在 lite 下 MUST NOT 被豁免（不降档红线）。

#### Scenario: checkbox 未全勾
- **WHEN** exit 运行时 change.md 验收清单存在未勾项
- **THEN** exit FAIL，feature 不得判闭环

#### Scenario: acceptance 无 unit 条目
- **WHEN** feature 的验收清单不含 unit 层条目
- **THEN** exit 不强制 UT，其余检查照跑

### Requirement: Runner filters DAG by track

harness-runner MUST 按 feature 的 track（经 C0 `resolvePhaseChain`）过滤合法 phase 与 requires；对 lite feature 请求 full-only phase（如 plan）MUST 明确报错而非静默跑。

#### Scenario: lite feature 误跑 plan phase
- **WHEN** `--phase plan --feature <lite-feature>` 被执行
- **THEN** runner 报"phase 不在该 feature track 的合法集"并 exit 非零

> **Enforced by:** `harness/harness-runner.ts`, `harness/scripts/utils/runtime-policy.ts`

### Requirement: Goal-env source-mutation gating shares the review-closure baseline and never trusts self-reported approvals

In the goal environment the UT gate SHALL judge drift against the review closure attestation through the shared reconciliation and SHALL project the same tiered outcome as direct mode; self-reported approvals SHALL still carry no weight.

Enforcement: `harness/scripts/check-ut.ts`, `harness/scripts/utils/mutation-authorization.ts`, `harness/scripts/utils/goal-failure-classifier.ts`

#### Scenario: Goal-env drift is tiered, not halted

- **WHEN** one file drifted after review in a goal run
- **THEN** the gate SHALL report the file's tier and required verification instead of an unresolved halt

### Requirement: UT scope is independent of Git staging and honest about feature ownership

The hmos-app UT harness SHALL discover test files from the filesystem. Feature-scoped selection SHALL use explicit current-feature context paths and Git working paths as additive hints, and Git staging MUST NOT be required. Because AC, BD, and branch identifiers are feature-local, an `it()` tag by itself MUST NOT assign a filesystem test to the active feature. When no resolvable path hint exists, the harness SHALL retain the deterministic `scoped = all` fallback and report why it was used.

#### Scenario: Ignored test is explicitly declared by the active feature
- **WHEN** a filesystem-discovered `*.test.ets` file is ignored by Git and its path is declared in the active feature's context-exploration artifact
- **THEN** that file MUST appear in the scoped UT set without `git add`
- **AND** the scope diagnostics MUST identify the context path as its source

#### Scenario: Two features reuse the same local acceptance ID
- **WHEN** an old test and a current test both contain `[AC-01]` but only the current test has a current-feature Git or context path hint
- **THEN** the current test MUST be scoped
- **AND** the old test MUST NOT be added merely because its local tag equals the active feature's `AC-01`

#### Scenario: Consumer project is not a Git repository
- **WHEN** UT runs in a non-Git consumer project
- **THEN** filesystem discovery and explicit context scoping MUST still operate
- **AND** absent all path hints the harness MUST use `fallback:all` with a non-Git diagnostic rather than omit the tests

> **Enforced by:** `profiles/hmos-app/harness/ut-file-scope.ts`, `harness/scripts/utils/ut-it-blocks.ts`, `harness/scripts/check-ut.ts`

### Requirement: UT artifact loading distinguishes missing invalid and loaded inputs

The UT harness SHALL preserve and report the observation state of DAG, testability-audit, mock-plan, and coverage-evidence inputs. A candidate that exists but cannot be parsed or has an invalid root structure MUST produce a path-specific BLOCKER and MUST NOT be reported as missing, silently skipped, or collapsed into an empty evidence set. Diagnostics SHALL include the canonical path or probed directories and a bounded parser or validation error.

#### Scenario: DAG YAML is malformed
- **WHEN** a `*.dag.yaml` candidate exists in an archived or ephemeral DAG directory but YAML parsing fails
- **THEN** the UT report MUST identify that candidate path and parser failure as a BLOCKER
- **AND** downstream coverage output MUST NOT imply that no DAG path was searched

#### Scenario: Coverage evidence JSON is malformed
- **WHEN** the canonical `<features_dir>/<feature>/ut/reports/coverage-evidence.json` exists but is invalid JSON or has an invalid document shape
- **THEN** `ut_coverage_evidence_present` MUST report the exact canonical path and validation problem
- **AND** it MUST NOT describe the file as missing

#### Scenario: Optional UT machine artifact exists but is corrupt
- **WHEN** testability-audit or mock-plan exists but contains an unparseable YAML document or invalid root shape
- **THEN** the harness MUST surface the corrupt artifact as a BLOCKER even if a later consumer would otherwise treat an empty parse result as optional

> **Enforced by:** `harness/scripts/check-ut.ts`, `harness/scripts/utils/coverage-evidence.ts`, `harness/scripts/utils/ut-artifact-parse.ts`, `harness/scripts/utils/ut-artifact-validate.ts`

### Requirement: UT coverage gates report their actual evidence contracts

Each UT coverage gate SHALL state the evidence sources it actually evaluates and SHALL list the bounded set of relevant files or identifiers it inspected on failure. `acceptance_coverage` SHALL evaluate DAG linkage only and MUST NOT instruct the user to add or stage an `it()` case. `ut_case_per_unit_ac` and `ut_coverage_evidence_resolves` SHALL distinguish UT-tag, DAG, ac-coverage, and mapping attempts. `ut_coverage_evidence_present` SHALL require the canonical evidence file and MUST NOT suggest that another evidence source substitutes for presence.

#### Scenario: Tagged UT exists but DAG lacks linkage
- **WHEN** an in-scope test has `[AC-01]` but every loaded DAG omits `AC-01` from top-level and node-level linkage
- **THEN** `acceptance_coverage` MUST fail with a DAG-only explanation and the loaded DAG paths
- **AND** UT-tag-aware gates MAY independently pass from the tagged case

#### Scenario: Skill-authored mapping claims an unresolved source
- **WHEN** a coverage-evidence mapping exists but its declared source has no matching underlying UT tag, archived/ephemeral DAG linkage, or ac-coverage fact
- **THEN** `ut_coverage_evidence_mappings_complete` MUST identify the scope ID, declared source, and failed resolution reason

#### Scenario: AC and BD share the same numeric suffix
- **WHEN** acceptance contains `AC-01` and `BD-01` but a test name contains only `[AC-01]`
- **THEN** the harness MUST count evidence for `AC-01` only
- **AND** it MUST NOT treat `[AC-01]` as coverage for `BD-01`

#### Scenario: Boundary-only test uses a direct BD tag
- **WHEN** a test name starts with `[BD-01]` for a declared boundary
- **THEN** the traceability-name gate MUST accept it without requiring an unrelated AC or branch prefix
- **AND** documentation and gate suggestions MUST teach `[BD-<id>]` as a supported direct form

> **Enforced by:** `harness/scripts/check-ut.ts`, `harness/scripts/utils/ac-coverage-report.ts`, `harness/scripts/utils/coverage-evidence.ts`, `profiles/hmos-app/phase-rules-overlays/ut-rules.overlay.yaml`

### Requirement: UT feature rules only govern the feature-owned target set

The UT harness SHALL resolve a target responsibility set from explicit user targets (`MAISON_UT_TARGETS`) plus one trusted pre-agent baseline. For a goal run, the baseline MUST come only from the validated `manifest.run_base_sha` birth contract shared with the UI scope gate; `HARNESS_DIFF_BASE_REF`, `trace.start_commit`, bare `HEAD` and a legacy coding-base file MUST NOT override or replace a new-schema goal baseline. For a non-goal manual harness, `HARNESS_DIFF_BASE_REF` remains a supported explicit baseline. Feature-scoped rules (MockKit policy, traceability tags, import whitelist, coverage gates) MUST consume only this target set. Legacy content that existed at the baseline MUST NOT be forced into the active feature's mock-plan, contracts, or AC tags. Without a trusted required baseline the harness SHALL fail closed to full scoped accountability.

#### Scenario: Untouched legacy MockKit test no longer blocks the feature
- **WHEN** a legacy test file that exists at the trusted baseline imports MockKit and is swept into scope by module discovery or context mention
- **THEN** `ut_hypium_mockkit_policy` MUST NOT require the active feature's mock-plan or contracts to register it
- **AND** the exemption MUST be disclosed with the baseline anchor in the check details

#### Scenario: New cases added inside a legacy file are still governed
- **WHEN** the active feature adds new `it()` cases or new mock usages (counted as a multiset, so re-mocking an already-mocked method counts) inside a baseline-existing file
- **THEN** those additions MUST be governed by tag and MockKit rules at case level
- **AND** baseline-existing cases and mock usages in the same file MUST remain exempt

#### Scenario: Committed new tests are not laundered into legacy
- **WHEN** new UT files are committed after goal-run birth
- **THEN** the goal harness MUST compare them against the persisted `manifest.run_base_sha` rather than current HEAD, `trace.start_commit` or `HARNESS_DIFF_BASE_REF`
- **AND** it MUST include them in the target responsibility set

#### Scenario: Non-goal manual harness keeps its explicit env baseline
- **WHEN** UT is run manually outside goal orchestration with a valid `HARNESS_DIFF_BASE_REF`
- **THEN** the harness SHALL retain the existing env-baseline behavior

> **Enforced by:** `harness/scripts/utils/ut-target-resolver.ts`, `harness/scripts/utils/goal-run-baseline.ts`, `harness/scripts/check-ut.ts`, `harness/scripts/utils/ut-artifact-parse.ts`

### Requirement: Simulated diagnostics never outrank the real toolchain

When the profile provides a real compile capability, the simulated TypeScript check (`ut_tsc_compiles`) SHALL report errors as WARN-level diagnostics and the only compile BLOCKER SHALL be the real toolchain compile gate. Statically unresolvable mock usages SHALL be reported as WARN, never as proven violations. Only when the profile declares the real compile capability as SKIP may the simulated check remain a FAIL-level gate.

#### Scenario: Legacy file fails simulated tsc but compiles for real
- **WHEN** a baseline-existing test file produces a TypeScript error under the simulated check while the real toolchain compiles the same module successfully
- **THEN** `ut_tsc_compiles` MUST be WARN with guidance not to modify legacy code for it
- **AND** the UT run MUST NOT be blocked by the simulated result

> **Enforced by:** `profiles/hmos-app/harness/ut-host-impl.ts`, `harness/scripts/check-ut.ts`

### Requirement: Suite failure ratchet uses an authorized baseline only

The UT execution gate SHALL exempt only non-target failures listed in an authorized suite failure baseline (placed by the user or sampled by orchestration before the agent acts). The current run MUST NOT create or grow the baseline; it MAY only shrink it when listed failures no longer occur. Target-case failures MUST never be exempted. Case-level failures MUST NOT short-circuit remaining selected modules, exemption MUST be decided before interpreting a non-zero test exit code, and a PASS verdict REQUIRES real execution results from every selected module. Feature verdict and suite health SHALL be reported as separate conclusions.

#### Scenario: No baseline means no exemption
- **WHEN** real execution reports failures and no authorized baseline file exists
- **THEN** all failures MUST be counted against the run (suite_health=UNKNOWN)
- **AND** the details MUST explain the two legitimate ways to establish a baseline

#### Scenario: Historic failure exempted, new regression still fails
- **WHEN** an authorized baseline lists a legacy failure and the current run reproduces it alongside one new non-target failure
- **THEN** the listed failure MUST be exempted and reported as suite_health=DEGRADED
- **AND** the new failure MUST fail the gate

> **Enforced by:** `harness/scripts/utils/ut-suite-baseline.ts`, `profiles/hmos-app/harness/ut-host-impl.ts`

### Requirement: Destructive device remediation requires user confirmation

When installation is rejected due to a version downgrade, the UT gate SHALL classify it as needing user confirmation, with a data-loss warning, and MUST NOT advise raising `app.versionCode`, uninstalling automatically, or setting uninstall environment variables from the UT chain (which has no uninstall executor). The shared low-level install diagnosis MUST stay scenario-neutral because the testing chain owns a controlled uninstall-retry channel.

#### Scenario: Runtime downgrade maps to confirmation, not toolchain
- **WHEN** preflight misses the downgrade and the real `hdc install` fails with a downgrade error
- **THEN** the failure MUST be classified `install_needs_confirmation`/`needsConfirmation` rather than a generic install/toolchain failure
- **AND** the suggestion MUST hand the decision to the user while preserving the fact that compilation passed

> **Enforced by:** `profiles/hmos-app/harness/device-install-diag.ts`, `profiles/hmos-app/harness/ut-hvigor-test-failure.ts`, `profiles/hmos-app/harness/hdc-runner.ts`

### Requirement: Executed StepResult assertion mismatches are machine-fixable facts consumed by the candidate route

The testing summary writer SHALL project a `p0_coverage_integrity` FAIL finding into an ordinary `RepairCandidate(category=coding)` only when an executed case has an authoritative Hylyre `StepResult` with `failure_kind=assertion` and `failure_code=assertion_mismatch`, and the existing machine conjunction for that finding holds. The projection SHALL retain the existing check id, TC list/gate details, stable item fingerprint, and `source_phase` — no `skip_reason_class` / `responsible_phase` agent-reported fields and no registration of the whole check into the check-id owner registry. Explicit-only or otherwise unexecuted findings with no `StepResult` SHALL remain testing-owned with zero coding candidates. Candidates SHALL NOT be cleared by a negative product conclusion: `report_validity` SHALL constrain only report free-text-derived (review) candidates; machine check / verifier-conjunction candidates SHALL survive `report_validity=FAIL`. External/toolchain machine signals SHALL keep suppressing candidates through the existing DEFERRED path; prose claiming "external" without a machine signal SHALL not create or suppress a coding route.

Enforcement: `harness/scripts/utils/repair-candidates.ts`, `harness/harness-runner.ts`

#### Scenario: a FAIL summary keeps an executed assertion-mismatch candidate

- **WHEN** `report_validity=FAIL` while an executed case's `p0_coverage_integrity` finding has the `StepResult`-backed `assertion + assertion_mismatch` route and three visual candidates exist in the same summary
- **THEN** the assertion-mismatch candidate and the visual candidates SHALL still be produced and assess SHALL backtrack to coding; only review free-text candidates SHALL be suppressed

### Requirement: Goal UI and UT gates share one baseline resolver

UI scope and UT target gates in a goal run SHALL consume the same `resolveGoalRunBaseline` result from `manifest.run_base_sha`. A new-schema run is identified by `run_created`; when that event exists, a missing or invalid manifest baseline required by the chain MUST fail and MUST NOT fall back to `coding-base.json`. Only a run without `run_created` and with both a valid authoritative legacy `run_start` and valid legacy anchor MAY use the legacy reader. Goal env construction SHALL remove inherited `HARNESS_DIFF_BASE_REF` and warn once; non-goal harness behavior remains unchanged.

Enforcement: `harness/scripts/utils/goal-run-baseline.ts`, `harness/scripts/utils/ui-scope-gate.ts`, `harness/scripts/utils/ut-target-resolver.ts`, `harness/scripts/utils/phase-state.ts`

#### Scenario: New run cannot fall back after base deletion

- **WHEN** a run has `run_created`, its required `manifest.run_base_sha` is deleted, and a valid-looking `coding-base.json` is present
- **THEN** both goal gates MUST fail the runtime-owned baseline contract and MUST NOT consult the legacy file

#### Scenario: Goal env baseline is ignored and scrubbed

- **WHEN** a goal run inherits `HARNESS_DIFF_BASE_REF`
- **THEN** baseline resolution SHALL still use the manifest, child gate env SHALL omit the variable, and startup SHALL emit at most one warning

### Requirement: Runtime-owned baseline failures are not agent repair work

Missing or corrupt `run_created`, invalid required `run_base_sha`, legacy-era ambiguity and goal diff unavailability caused by baseline resolution SHALL use the existing goal failure classifier and MUST be classified non-`agent_fixable`. They MUST NOT be returned to the content agent as a retry task or registered in a parallel taxonomy.

Enforcement: `harness/scripts/utils/goal-failure-classifier.ts`, `harness/scripts/utils/goal-run-baseline.ts`, `harness/scripts/goal-runner.ts`

#### Scenario: Missing birth fact halts outside the content loop

- **WHEN** a goal gate cannot obtain its required baseline because `run_created` or `run_base_sha` is missing/corrupt
- **THEN** the blocker SHALL be runtime-owned and non-`agent_fixable`, with no content retry consuming an agent attempt

### Requirement: One parse boundary decides contracts field legality

The contracts parser SHALL be the single authority that recognizes file-bearing `contracts.yaml` field names. The consumer relation SHALL be one-directional: every canonical field MUST have an identified production consumer, and a field whose only existence is the parser's own inventory MUST NOT be canonical. The converse MUST NOT hold — a consumer reading a non-canonical raw field does NOT make that field legal; such a read is a defect to be migrated onto the parse boundary, and the schema SHALL be extended only by a deliberate decision recorded here, never as a consequence of the read existing. The `navigation` section SHALL expose exactly one file-bearing field, `config_files: string[]`, naming navigation registration/configuration files; the retired speculative synonyms (`main_pages_file`, `route_map_file`, `page_registration_file`, `route_registration_file`, `page_files`, `route_files`, `pages[]`, `routes[]`) SHALL be treated as unknown file-like fields.

A downstream consumer MUST NOT re-interpret raw `contracts.navigation` fields. It SHALL consume the normalized reference view through a pure selector over the resolved closure, and a consumer declaration MUST NOT widen the set of legal contracts fields.

Enforcement: `harness/scripts/utils/contract-reference-closure.ts`, `harness/scripts/utils/types.ts`, `profiles/hmos-app/harness/coding-host-rules.ts`, `specs/artifact-schemas/contracts.schema.yaml`

#### Scenario: Retired navigation synonym is rejected

- **WHEN** `contracts.yaml` declares `navigation.main_pages_file` or `navigation.pages[].registration_file`
- **THEN** plan closure MUST report `unconsumed_file_field` for that source and MUST NOT resolve it into a reference

#### Scenario: Consumer reads navigation paths through the boundary

- **WHEN** the hmos-app coding host needs the navigation registration files
- **THEN** it SHALL select them by reference kind from the resolved closure, and a raw read of `contracts.navigation` outside the parse-boundary module SHALL fail the architecture guard

#### Scenario: Zero-consumer field stays rejected

- **WHEN** `contracts.yaml` carries a `registration_points` collection that no production code consumes
- **THEN** plan closure MUST keep reporting it as an unconsumed file-like field and MUST NOT normalize it into a supported alias

### Requirement: Unknown nested contracts containers cannot hide file references

The unconsumed-file-field detection MUST NOT depend on the outermost key matching the file-like name pattern. When an unknown field name does not match that pattern and its value is an object or array, the parser SHALL descend into the unknown subtree and report any file-like key carrying a file-like value as `unconsumed_file_field`, identifying the full source path. The descent MUST NOT be bounded by a nesting depth: a depth limit that silently stops is itself a fail-open, because burying the path deeper defeats the gate. Termination SHALL come from cycle detection over already-visited containers, not from truncation, and that protection SHALL cover **every** traversal on the rejection path — including the value-side file-like test — so that a self-referential YAML anchor cannot raise a stack overflow. An exception is the worst outcome available here: the closure runs during spec loading, so a throw aborts the load entirely and no structured `unconsumed_file_field` is ever produced. This descent SHALL remain rejection-only: it MUST NOT resolve references, MUST NOT authorize paths, and MUST NOT create a second interpretation of the document.

Enforcement: `harness/scripts/utils/contract-reference-closure.ts`, `harness/scripts/utils/contract-reference-closure.ts`

#### Scenario: File path nested under a non-file-like container

- **WHEN** `contracts.yaml` contains `navigation.routes[].file` or a deeper `navigation.groups[].tabs[].registration_file`
- **THEN** plan closure MUST report each as `unconsumed_file_field` with its full source path instead of silently ignoring it

#### Scenario: File path buried below any fixed nesting budget

- **WHEN** a file-like key carrying a repository path sits deeper than any implementation nesting budget under unknown containers
- **THEN** plan closure MUST still report it as `unconsumed_file_field` rather than return an empty issue set

#### Scenario: Self-referential anchor inside a file-like value

- **WHEN** a file-like key's value is a YAML structure that references itself through an anchor
- **THEN** the parser MUST still report `unconsumed_file_field` for that key and MUST NOT raise a stack overflow that aborts spec loading

#### Scenario: Rejection scan grants no authorization

- **WHEN** the nested scan encounters a file-like leaf
- **THEN** it SHALL only produce an invalid-reference issue and SHALL NOT add the path to the resolved reference set

### Requirement: Navigation registration verdicts never fake success with SKIP

The hmos-app `page_registration` structure check SHALL first determine whether the feature declares any `nav_destination` component. With no such component the check MAY SKIP. Once navigation destinations exist, an empty `navigation.config_files` declaration and a declared-but-unreadable registration file SHALL both be BLOCKER failures naming the gap; the check MUST NOT report SKIP for either. Only a readable registration set SHALL be adjudicated on its content.

Enforcement: `profiles/hmos-app/harness/coding-host-rules.ts`

#### Scenario: Navigation destinations without a registration declaration

- **WHEN** components declare `nav_destination` but `navigation.config_files` is empty
- **THEN** `page_registration` MUST fail as a missing registration declaration rather than skip

#### Scenario: Declared registration file is absent

- **WHEN** `navigation.config_files` names a file that cannot be read
- **THEN** `page_registration` MUST fail and name the unreadable path in the same run

### Requirement: Unconsumed file-like contract fields fail closure

The plan contract loader SHALL retain an explicit inventory of supported file-reference fields. Any structured contracts field outside that inventory whose key and value identify a materialized project file MUST produce an invalid-reference BLOCKER; it MUST NOT be silently ignored merely because the artifact schema permits compatibility properties.

Enforcement: `harness/scripts/utils/spec-loader.ts`, `harness/scripts/utils/contract-reference-closure.ts`, `harness/scripts/utils/contract-reference-closure.ts`

#### Scenario: Navigation route-map key is misspelled
- **WHEN** `contracts.yaml` contains `navigation.route_map: src/routes.ts` instead of the registered `route_map_file`
- **THEN** plan closure reports the source field as unconsumed/invalid and does not return an empty reference set

#### Scenario: Extension metadata contains no file path
- **WHEN** a compatibility extension contains scalar metadata that is not file-like
- **THEN** the extension remains accepted and does not gain file authorization

### Requirement: Direct-mode UT source-mutation gating is attestation-first and never accepts partial closure evidence as a downgrade licence

Outside the goal environment the UT gate SHALL still select its baseline by attestation availability and reconcile drift by per-file content hash. Its outcome SHALL be reclassification and tiered verification: production source changed during UT SHALL be reported as a coding change routed to compile and the related tests, with WARN and honest status, never a permanent BLOCKER. Unavailable closure evidence SHALL be reported as `review_closure_baseline_unavailable` WARN.

Enforcement: `harness/scripts/check-ut.ts`, `harness/scripts/utils/mutation-authorization.ts`

#### Scenario: UT touches production code

- **WHEN** a UT-phase edit modifies a production `.ets` file
- **THEN** the gate SHALL classify it as a coding change requiring compile plus related tests and SHALL not block closure permanently

### Requirement: Goal and single-phase verification consume the same signed request

Goal owns dispatch for its active work unit. Its attended driver SHALL execute or observe the original request, and its unattended runtime SHALL hold the original invocation. A standalone phase SHALL use the explicit `--execute-verifier` operation to execute and await the current request. Both entry points SHALL use the same input, write boundary and acceptance contract, and SHALL consume any valid current or equivalent result before a new dispatch.

A standalone waiter SHALL be able to rejoin the original invocation without reselection of its bound model. The runtime SHALL read the original `prompt_path`, and MAY prepend the signed review scope to the unmodified JSON. It SHALL accept the full report only after checking its subject and write boundary. A diagnostic request produced from a failing gate does not turn the product result into a pass.

#### Scenario: The waiter reconnects

- **WHEN** a standalone waiter expires or disconnects while its original worker still owns the current request
- **THEN** an identical invocation of the command SHALL observe the original bound execution and consume its accepted result without an additional model dispatch

#### Scenario: A signed scope precedes the request

- **WHEN** the runtime prepends the signed review scope to a verifier request
- **THEN** the seven prompt templates SHALL allow that scope and SHALL still require the untouched request fields, exact subject echo, complete report and single terminal block

### Requirement: Review gate validates convention coverage at MAJOR severity

The review phase SHALL register one conventions coverage rule at MAJOR severity. When activated, the deterministic checker SHALL validate unique asset, declaration and ledger ids before set comparisons; exact asset/ledger equality; verdict vocabulary; VIOLATION issue references; declaration membership; full-segment planned-location fulfillment against `contracts.files`; blueprint convention continuity; gate-ref existence in resolved phase rules; and the bidirectional gate-card/`GATE_DELEGATED` invariant. The checker MUST NOT read or compare another phase's current result and MUST NOT create a cross-report verdict authority.

#### Scenario: All convention representations agree

- **WHEN** asset ids, normalized declarations, blueprint refs, target files and review ledger satisfy every invariant
- **THEN** the review conventions rule SHALL pass without changing other review results

#### Scenario: Gate ref uses a known id in the wrong phase

- **WHEN** a gate card names an existing rule id under a phase where that id is not registered
- **THEN** the review conventions rule SHALL fail at MAJOR severity because gate identity is the `(phase, rule_id)` pair

#### Scenario: No asset and no declaration

- **WHEN** no conventions file exists and normalized contracts contain no declaration
- **THEN** the conventions rule SHALL skip and all pre-existing review behavior SHALL remain unchanged

> **Enforced by:** `specs/phase-rules/review-rules.yaml`, `harness/scripts/check-review.ts`, `harness/harness-runner.ts`, `harness/prompts/verify-review.md`

### Requirement: Review verifier receives conventions and target source together

When conventions are activated, the existing review context collector SHALL add the configured conventions file alongside contracts, acceptance, report and all target source files. When a Review phase verifier is enabled and a prompt is issued, the assembler SHALL include both the full conventions content and target source content. `verify-review.md` MUST describe the target-file-set scope and legacy advisory policy rather than treating a feature diff as review authority.

#### Scenario: Activated review prompt is assembled

- **WHEN** an enabled Review phase verifier assembles a prompt, the conventions file exists and contracts target a source file
- **THEN** the assembled review prompt SHALL contain both complete file contents for semantic assessment

#### Scenario: Historical coding diff report is mentioned

- **WHEN** review guidance refers to a coding-phase self-healing diff report as evidence
- **THEN** that narrow evidence reference MAY remain, but it MUST NOT redefine the review target set

#### Scenario: Target set contains source text and binary resources

- **WHEN** a Review phase verifier prompt covers text source files together with a PNG or other non-text resource
- **THEN** the existing collector SHALL retain the full text source and only a path reference for binary resources, without injecting decoded binary bytes or NUL into the verifier prompt

> **Enforced by:** `harness/harness-runner.ts`, `harness/scripts/utils/report-generator.ts`, `harness/prompts/verify-review.md`, `harness/tests/unit/verifier-production-routing.unit.test.ts`

### Requirement: UT coverage reports are semantically idempotent

The UT harness SHALL compare a newly derived `ac-coverage.json` with the existing report excluding only `generated_at`. When every coverage field is equal, it SHALL preserve the existing bytes and timestamp and SHALL use that preserved timestamp in the in-memory report. A real coverage change SHALL write the new report and timestamp. This rule SHALL NOT remove the report from phase evidence or globally ignore timestamps in verifier material.

Enforcement: `harness/scripts/utils/ac-coverage-report.ts`, `harness/scripts/check-ut.ts`

#### Scenario: An identical UT rerun preserves verifier material identity

- **WHEN** UT derives the same criteria, boundaries, tags and summary at a later clock time
- **THEN** `ac-coverage.json` SHALL remain byte-identical and SHALL NOT by itself change the verifier subject

#### Scenario: A coverage change advances verifier material identity

- **WHEN** a covered criterion, boundary or backing test tag changes
- **THEN** the report SHALL be rewritten and the verifier material SHALL observe the changed bytes

### Requirement: Current negative evidence is retained for independent verification

A real product failure SHALL remain in the actual report. The work unit SHALL use the relevant originals and share the counterexample and closing condition with the original author.

Enforcement: `harness/scripts/utils/work-unit-construction.ts`, `harness/scripts/utils/work-unit-completion.ts`, `harness/scripts/utils/request-phase.ts`

#### Scenario: An executed request fails in the product
- **WHEN** the original tool observation is available
- **THEN** the relevant independent result uses it and preserves the counterexample

### Requirement: The repair diagnosis next action is decided first and rendered with its paths

When a phase verifier diagnosis request has been issued and the current subject has no usable report text, `next_action` SHALL be `run_verifier_for_repair`. "Usable" SHALL mean more than a self-consistent terminal block: the checks that decide this diagnosis SHALL also be readable from the body — for UT the two candidate-required checks, for an enabled Review phase verifier the per-issue verification block. When they are missing, conflicting or placeholder, valid individually bound confirmed findings SHALL remain consumable while malformed rows are withheld; the round SHALL stay on this action and the NEXT line SHALL point at rewriting the report from the verifier's original reply, not at changing the product; falling back to the generic "fix the blockers" route makes the repeated harness re-read the same unusable body forever and produce no candidates. The diagnosis action SHALL take precedence over the generic failure route and the UT panel's `can_claim_done=false` route. Material and environment gaps SHALL retain their existing dispositions while independent work proceeds. It is an action string only — no new phase, no parallel state machine — and eligibility SHALL remain unchanged. Within the current attempt, runtime SHALL provide at most one automatic reply-format correction through the existing request/subject and adapter invocation path. The existing invocation-start event SHALL consume that opportunity across re-entry; calls and active time SHALL count toward the original budget, before product no-progress accounting. A second malformed reply SHALL retain the precise failure/owner route without another format retry. Legal refuted/unclear SHALL NOT be resubmitted for an adverse verdict. Once a usable report exists for the current subject, the action SHALL fall back to the ordinary failure routing so the recomputed repair candidates drive the owner.

The failure console SHALL render this action before the generic "non-PASS means fix the blockers" line, and SHALL name the request path, the report write path and the follow-up command. The follow-up SHALL distinguish the two orchestrations: under goal orchestration the dispatcher ends the round and returns, because the outer runner re-runs the gate harness and recomputes candidates; otherwise the dispatcher re-runs this phase's harness once. That distinction SHALL be derived from the actual orchestration context — a residual environment variable alone SHALL NOT be treated as proof that an outer runner exists, and when it cannot be confirmed the conservative "re-run it yourself" instruction SHALL be given. A readable run-control file is not that proof either: the invocation SHALL carry the attempt identity the orchestration injects alongside the run id, and the run's owner SHALL still be `active`. A `released`, `orphaned_session` or `quiescing` owner means nobody will recompute the candidates, so those SHALL fall back to the self-rerun instruction.

The goal failure feedback SHALL carry the same three instructions and SHALL NOT require candidates to exist or the phase to be closed before the round returns; an attended callback SHALL NOT report `passed` to compensate.

Enforcement: `harness/harness-runner.ts`, `harness/scripts/goal-runner.ts`, `agents/claude/templates/agents/phase-executor.md`, `agents/claude/templates/hooks/check-phase-completion.mjs`

#### Scenario: The UT completion panel does not swallow the diagnosis

- **WHEN** a UT diagnosis request is issued while `ut_run_status` reports `can_claim_done: NO`
- **THEN** `next_action` SHALL be `run_verifier_for_repair`

#### Scenario: The goal round does not run a second harness

- **WHEN** the round runs inside a confirmed goal agent invocation
- **THEN** the NEXT line SHALL tell the dispatcher to write the report and return, and SHALL NOT instruct it to re-run the phase harness

#### Scenario: A stale run id does not claim an outer rerun

- **WHEN** the environment still carries a run id whose run-control owner is `released`, `orphaned_session` or `quiescing`, or whose attempt identity is absent
- **THEN** the NEXT line SHALL give the self-rerun instruction

#### Scenario: An unreadable report body routes to a format repair

- **WHEN** the current subject's report has a self-consistent terminal block but its diagnosis-required checks cannot be read (missing, conflicting or placeholder)
- **THEN** `next_action` SHALL remain `run_verifier_for_repair`, the NEXT line SHALL instruct rewriting the report from the verifier's original reply, and no candidate SHALL be derived from that body

#### Scenario: The report arrives and the owner candidate appears

- **WHEN** the verifier's reply has been written verbatim for the current subject and the harness runs again over unchanged material
- **THEN** the subject SHALL be unchanged, the per-issue confirmations SHALL produce owner-routed repair candidates, `next_action` SHALL no longer be `run_verifier_for_repair`, and the product SHALL remain FAIL with `closure_status=open`

#### Scenario: A parseable review block still has unreadable issue rows

- **WHEN** a current diagnosis request exists but an open BLOCKER/MAJOR issue is missing, duplicated/conflicting, has an invalid verdict, or lacks evidence bound to that current issue
- **THEN** the shared row predicate SHALL withhold that candidate and name the precise issue and reason through the existing readiness signal and NEXT line; run_verifier_for_repair SHALL remain reachable for that actual request
- **AND** valid refuted or unclear entries SHALL retain their verdict and SHALL NOT be reissued merely to turn them into confirmed

#### Scenario: A carried subject cannot re-confirm a declined issue

- **WHEN** an issue was declined and the only stage verifier report belongs to a carried subject, or the stage verifier is disabled or has no eligible diagnostic evidence
- **THEN** no current phase verifier request SHALL be invented. The declined issue SHALL stay open until valid current evidence resolves it. NEXT SHALL disclose any applicable request eligibility gap and preserve the real open closure
- **AND** locally repairable eligibility gaps SHALL follow the existing phase checks, disabled user configuration SHALL NOT be changed automatically, and human sign-off SHALL NOT convert a real product FAIL into PASS

### Requirement: Normal-mode device phases, the ad-hoc device CLI and the standalone readiness entry resolve one target at entry and share it across the whole chain

普通模式（`harness-runner --phase <p>`）在 `phaseRequiresDevice(p, profile)` 为真时，MUST 在
**任何设备操作之前**（脚本 harness 执行前）完成设备前置：策略检查 → 目标解析 → 就绪。
就绪 MUST 复用与 goal 侧**同一个共享核心** `ensureDeviceReady`；MUST NOT 使用只读探针
（`probeDeviceReadiness`，不 wake/不解锁/不启动降级）替代，MUST NOT 直接调用运行期恢复
（`ensureDeviceReadyAtRuntime`，它要求已有 serial、不负责选目标）。

**同一道门 MUST 覆盖进程级的每一个设备入口**：普通模式的 `harness-runner`、即席设备 CLI
（`adhoc-device-test`）的 `--dump-ui-only` / 执行（`--plan` / `--steps-file`）/ `--observe-ui`
三个分支，以及独立就绪入口 `device-policy --ready`。这三类入口 MUST 共用**同一条接线实现**
（起门 → 打 notes → 登记托管回收 → 原子注入 env），MUST NOT 各抄一份——「回收登记必须早于
任何退出分支」这类纪律抄第二遍就会被抄漏。即席 CLI 的门 MUST 在该分支**第一个设备命令之前**
（`runAdhocDumpUi` / `resolveMainAbilityForBundle`）起，且 MUST 在不碰设备的 `ensureHylyreReady`
之后起（避免门刚解锁又在等待 pip 期间息屏）。门未通过时 MUST NOT 再发出任何设备命令；执行与
`--observe-ui` 分支 MUST 落既有 trace placeholder 并归 `error_kind='device_not_ready'`。
仅 derive（只给 `--steps`）与用法错误分支 MUST NOT 起门——它们不碰设备。即席 CLI MUST NOT
自建交互式四选一：`device_policy_unset` 时原文透传 `guidance` 后 fail-fast，与 harness-runner 同款。

**目标 MUST 只解析一次**，并 MUST 注入 `HARNESS_HDC_TARGET`，使后续 wake、解锁、`bm dump`、
install、`aa test` 全链共用同一 serial。解析优先级 MUST 为：显式 `HARNESS_HDC_TARGET` >
`device.target_serial` > 唯一在线设备；多台在线且无 `target_serial` MUST 走既有 AMBIGUOUS
停止求人。已显式设定的环境变量 MUST NOT 被覆盖。即席 CLI MUST 在门之后才读取设备目标，
MUST NOT 在起门之前读 `HARNESS_HDC_TARGET`——那正是「env 恒空 → 恢复桥整体跳过 → 已登记的
凭据永不被使用」的老形态。

配置目标不在线时 MUST 阻断，或走**已授权的**模拟器降级（`existing|managed`）；
**MUST NOT 跳过检查后让 hdc 隐式选择另一台在线设备**。

策略 `code=device_policy_unset` 时 MUST 前脚本 fail-fast：原文透传 `guidance`、非零退出、
MUST NOT 调用任何 checker/provider、MUST NOT 发出任何设备命令。四选一文案 MUST 保持单一
真源在 `device-policy`，MUST NOT 在门内另抄一份。策略检查自身执行失败（凭据库不可读、配置
损坏）MUST 与 `device_policy_unset` 分开报告，MUST NOT 引导用户重新登记凭据。

**独立就绪入口 `device-policy --ready [--serial <sn>] [--json]`**（`npm run device:ready`）：
未处于冻结上下文时 MUST 走同一道入口门（`--serial` 经既有优先级写入 `HARNESS_HDC_TARGET` 后
再起门），MUST NOT 自建第二套目标解析。处于冻结上下文（`MAISON_DEVICE_ATTEMPT_FROZEN=1`）时
MUST NOT 调门——门在该上下文只会放行，回答不了「此刻是否就绪」；MUST 沿用冻结目标与冻结授权
（`resolveAttemptCredentialRef`，冻结且无 ref 即未授权，MUST NOT 回落读配置）并复用运行期恢复
`ensureDeviceReadyAtRuntime`。冻结路径 **MUST 只把 `recovered=true` 判成功**：`unauthorized`
与 `unlock_failed` 归 `ok=false, code='blocked'` 并原文透传 note；探测判不出（`reason='unknown'`）
**同样** MUST 归 `ok=false, code='blocked'`，其 `reason` MUST 如实说明无法确认锁屏状态，
MUST NOT 宣称设备确定锁住，也 MUST NOT 放行——桥对 `unknown` 的放行语义只属于**有后续操作
去验证**的调用方，独立命令没有后续操作。`--serial` 与冻结目标不一致时 MUST 拒绝
（`code='frozen_target_mismatch'`）且 MUST 零设备操作。恢复桥本身 MUST NOT 因此改变判定。

`--ready --json` MUST 沿用 `--check` 的**两段退出码契约**：判定完成（含 `ready`、
`device_policy_unset`、`ambiguous`、`blocked`、`frozen_target_mismatch`）一律退出 0，调用方看
`code`；**只有执行失败**（凭据库不可读、配置损坏、就绪核心抛出）MUST 非零退出且 stdout 无
JSON，stderr MUST 说明这不是「未配置」、不要据此重新登记。结果 MUST 带上实际目标
（`serial` / `target_kind`，未解析出目标为 null）与 `reused_frozen`。`ok=true` MUST 只被理解为
**本次调用**确认了该目标可用：该入口 MUST NOT 持有托管会话、MUST NOT 承诺跨命令继承目标
（后续入口各自起门重解析），这一边界 MUST 写在结果的 notes 里而不是新增字段。

判定分类 MUST 机器可读：门的失败返回 MUST 带一个可选 `code`（`device_policy_unset` /
`ambiguous` / `blocked`），使 JSON 消费方 MUST NOT 靠解析 `reason` 文案或重跑
`collectPolicyStatus` 来区分「策略没配」与「设备阻断」。

MUST NOT 为此新增 diagnosis kind、平行的 provider 局部门或第二套目标解析，MUST NOT 把即席
CLI 变成一个 phase（不新增 `phaseRequiresDevice('adhoc')`），MUST NOT 新增恢复状态机或跨命令
会话保持。profile 侧的运行期恢复桥 MUST 只消费入口注入的目标，MUST NOT 读取
`framework.local.json` 自行解析目标。

**编译跳过类环境开关 MUST NOT 用于免除本门**：它们只跳过编译，UT 的真机执行受独立开关
控制、testing 更不认编译开关，据此让路等于门形同虚设。

托管启动（`managed`）的模拟器 MUST 在本进程退出时按既有所有权四元组回收，且回收登记
MUST 早于任何失败退出分支——「实例已启动但未就绪」（boot 超时/仍锁屏）是普通的可执行清理
失败路径，晚登记即零凭证泄漏。就绪核心给出的孤儿实例身份 MUST 随失败结果一并交出。

冻结上下文 MUST **整组原子**注入：应用后进程内的 `MAISON_DEVICE_*` MUST 恰好等于本次
`deviceEnvFor` 的产出，未返回的键 MUST 被删除。MUST NOT 逐键「不存在才写」——继承而来的
陈旧 `MAISON_DEVICE_CREDENTIAL_REF` 会被运行期优先取用，形成「`manual` 策略下仍自动输入
PIN」的越权路径。

`HARNESS_HDC_TARGET` **同样 MUST 以门的解析结果为准**，MUST NOT 保留注入前的旧值：显式目标
的优先级在门的**输入阶段**已经兑现，未降级时写回的本就是同一值，而发生**已授权降级**时最终
目标是模拟器 serial。保留旧值会产出 `HARNESS_HDC_TARGET`（离线真机）与
`MAISON_DEVICE_TARGET_KIND=emulator` 并存的目标分裂——hdc 操作离线真机，而设备门与 testing
封顶都以为目标是模拟器。

#### Scenario: manual 策略下不得残留陈旧凭据引用
- **WHEN** 进程继承了 `MAISON_DEVICE_CREDENTIAL_REF` 而本次策略为 `manual`（本次不产出 ref）
- **THEN** 注入后该变量 MUST 不存在，运行期 MUST NOT 取到任何凭据引用

#### Scenario: 托管实例启动后未就绪
- **WHEN** 降级启动了托管模拟器但它未在预算内就绪，入口前置判定失败
- **THEN** 该实例的所有权身份 MUST 随失败结果交出，且 MUST 在进程退出前登记回收

#### Scenario: 显式目标离线后走已授权降级
- **WHEN** 显式 `HARNESS_HDC_TARGET` 指向的真机不在线，入口前置按已授权 `existing`/`managed` 降级到模拟器
- **THEN** 注入后的 `HARNESS_HDC_TARGET` MUST 等于该模拟器 serial，MUST NOT 保留离线真机
- **AND** `MAISON_DEVICE_TARGET_KIND` 与 testing 封顶判据 MUST 与该同一目标同源

#### Scenario: 需设备 phase 在策略不可用时零设备操作
- **WHEN** `phaseRequiresDevice` 为真且 `device-policy --check` 返回 `device_policy_unset`
- **THEN** harness-runner MUST 非零退出并透传四选一 guidance
- **AND** MUST NOT 执行任何 checker/provider，MUST NOT 发出 `hdc install` 或 `aa test`

#### Scenario: 配置目标离线且无授权降级
- **WHEN** `device.target_serial` 指向的设备不在线，另有一台其它设备在线，且 `emulator_fallback=disabled`
- **THEN** 入口前置 MUST 阻断，MUST NOT 把那台在线设备当作目标注入

#### Scenario: 解析结果贯通全链
- **WHEN** 入口前置取得 READY
- **THEN** `HARNESS_HDC_TARGET` MUST 被注入为该目标，且解锁链与 hdc 命令 MUST 使用同一 serial

#### Scenario: 即席执行在策略不可用时零设备命令
- **WHEN** 用户跑 `adhoc-device-test --bundle <id> --steps-file <p>` 而设备策略为 `device_policy_unset`
- **THEN** CLI MUST 在 `resolveMainAbilityForBundle` 之前阻断、原文透传 guidance 并非零退出
- **AND** MUST 落 `error_kind='device_not_ready'` 的 trace placeholder，MUST NOT 发出任何 `bm dump` / `aa` 命令

#### Scenario: 即席 derive 不起门
- **WHEN** 只给了 `--bundle` 与 `--steps`（仅推导步骤，不执行）
- **THEN** MUST NOT 起设备门、MUST NOT 唤醒或解锁任何设备

#### Scenario: 冻结上下文里的独立就绪判不出锁屏状态
- **WHEN** `--ready` 在 `MAISON_DEVICE_ATTEMPT_FROZEN=1` 下运行，运行期恢复返回 `recovered=false, reason='unknown'`
- **THEN** 结果 MUST 是 `ok=false, code='blocked'` 且 `reason` MUST 如实说明无法确认锁屏状态
- **AND** MUST NOT 宣称设备已锁，`--json` MUST 仍退出 0

#### Scenario: 冻结目标不可被 --serial 切换
- **WHEN** `--ready --serial <另一台>` 在冻结上下文中运行
- **THEN** 结果 MUST 是 `ok=false, code='frozen_target_mismatch'`，且 MUST 零设备操作（不 wake、不解锁、不探测）

> **Enforced by:** `harness/harness-runner.ts`,
> `harness/scripts/utils/device-readiness-gate.ts`,
> `harness/scripts/adhoc-device-test.ts`,
> `harness/scripts/device-policy.ts`,
> `profiles/hmos-app/harness/device-recovery-bridge.ts`,
> `harness/tests/unit/device-readiness-gate.unit.test.ts`,
> `harness/tests/unit/device-policy-cli.unit.test.ts`

### Requirement: One UT gate produces one ohosTest package per module

A single UT gate invocation SHALL build at most one ohosTest package for the same module, product and task. The build stage's successful results SHALL be handed to the test stage within the same invocation, and the test stage SHALL NOT re-invoke the build for a result it was handed. Only a build that passes the shared build-success predicate SHALL be handed over; a skipped or failed build SHALL NOT be presented as a produced package.

The compile log and metadata written by the build stage SHALL NOT be overwritten by a later stage of the same gate, and the device log of one ohosTest module SHALL NOT be overwritten by another module of the same round.

A caller that invokes the test helper directly without the build stage's results SHALL keep the previous behaviour, including its own internal build, and SHALL NOT take part in execution-key reuse.

Enforcement: `harness/scripts/check-ut.ts`, `harness/profile-host-loader.ts`, `profiles/hmos-app/harness/ut-host-impl.ts`, `profiles/hmos-app/harness/hvigor-runner.ts`, `profiles/hmos-app/harness/hdc-runner.ts`

#### Scenario: Two modules produce two builds, not four

- **WHEN** a UT gate compiles and then executes two ohosTest modules in one invocation
- **THEN** the gate SHALL spawn the ohosTest build task exactly once per module

#### Scenario: The build stage's log survives the test stage

- **WHEN** the test stage has finished for a module
- **THEN** that module's compile log and metadata SHALL still be the ones the build stage wrote

#### Scenario: A direct test-helper call is unchanged

- **WHEN** the test helper is called without the build stage's results
- **THEN** it SHALL run its own internal build as before and SHALL NOT reuse a same-key run

### Requirement: UT finalization consumes the same invocation failure without reexecution

The existing UT execution-key record MAY carry the issued goal_invocation run_id/phase/attempt_id. The formal gate SHALL consume a complete failed result from the same invocation and execution key without repeating device execution, still evaluating all current checks and retaining FAIL and the original frozen time/log. This is finalization, not successful execution reuse. Missing identity, incomplete artifacts, changed inputs, a new invocation or an explicit force-device request SHALL use the existing execution path. Old records and ordinary requests SHALL NOT acquire a new mandatory field or gate.

#### Scenario: Self-check already failed on the same inputs
- **WHEN** self-check and formal gate share the issued identity and key, and the frozen failure is complete and still applicable
- **THEN** the provider SHALL execute once; formal checks SHALL retain failure, without creating a second device attempt or rewriting the first result

#### Scenario: Setup clears while the same key and attempt are retained
- **WHEN** a read-only recheck no longer observes the original system setup blocker, including validation-only recovery retaining an attempt
- **THEN** the provider SHALL execute again and evaluate the new actual result; the old FAIL SHALL NOT act as a negative cache

#### Scenario: Unsigned package exists but execution produced no result
- **WHEN** failedAt is run with unsignedPresent=true and aa_test_no_result
- **THEN** the header SHALL describe confirmed device setup or unknown execution cause; it SHALL NOT claim signed HAP is missing
- **AND** genuine missing-package, signing and installation failures SHALL retain their evidence-based diagnostics

### Requirement: Managed device checks keep a current native execution result

The request provider SHALL validate the executable case, the tool and device prerequisites, native step results and the applicable package binding. A device check SHALL retain the observed assertion status and original facts. Incomplete execution, evidence, or package binding SHALL remain visible in the request report.

Evidence reuse SHALL depend on the executed input, current build and device identity, and the available evidence originals. A changed required input SHALL invalidate reuse.

Enforcement: `profiles/hmos-app/harness/providers/device-test-request.ts`, `profiles/hmos-app/harness/execution-key.ts`, `harness/scripts/utils/request-phase.ts`, `harness/scripts/utils/hylyre-result-protocol.ts`

#### Scenario: A native assertion fails after the case ran on the current package

- **WHEN** the actual device steps ran and the native assert observed a mismatch
- **THEN** the request result includes the failing assertion and its originals
- **AND** independent completion uses the applicable current evidence to decide the user outcome

#### Scenario: The device environment is unavailable

- **WHEN** a required device step cannot execute due to an unavailable authorized target
- **THEN** the request records the actual external gap
