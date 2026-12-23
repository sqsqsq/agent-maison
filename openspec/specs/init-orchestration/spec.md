# init-orchestration Specification

## Purpose
TBD - created by archiving change framework-init-orchestration-refactor. Update Purpose after archive.
## Requirements
### Requirement: Readonly probe produces task DAG

The system SHALL provide `init-task-planner.ts` that probes project state without
writing to disk and outputs an `InitTaskPlan` JSON with tasks, dependencies,
`allowed_actions`, and `skippable` flags.

#### Scenario: Probe does not mutate filesystem
- **WHEN** the planner runs against a fixture project root
- **THEN** no adapter artifacts, config, or backup directories MUST be
  created or modified during probe

> **Enforced by:** `harness/scripts/utils/init-task-planner.ts`,
> `harness/tests/unit/init-task-planner.unit.test.ts`

### Requirement: Init asks only what the project cannot answer

`InitTaskPlan` for project scope SHALL report the profile and project name it will use
with their source, every file the run would change (`changes`), and the questions that
need a user answer (`questions`). `questions` MUST be limited to an undetermined
profile, an unrecorded client list, and files whose content matches neither the current
template nor any earlier release kept in `.framework-backup/`. Profile options MUST come
from the `profiles/*/profile.yaml` present in the running framework. A profile that is
missing, duplicated or unreadable MUST be reported by name and MUST NOT be replaced by
another one. `changes` MUST be empty when nothing would be written.

#### Scenario: A new profile needs no init change
- **WHEN** a directory with a valid `profile.yaml` and matching `detect.signature_files` is added
- **THEN** S1 MUST offer it and MUST select it when it is the only match
- **AND** the written config MUST NOT contain another platform's layers, products or toolchain settings

#### Scenario: No match or several matches ask once
- **WHEN** no profile matches the project, or more than one does
- **THEN** `questions` MUST contain `init.project_profile` with every available profile
- **AND** `--execute --smart-auto` without an answer MUST exit non-zero without writing

#### Scenario: A repeated run is a no-op
- **WHEN** an initialized project is probed again with an unchanged framework
- **THEN** `questions` and `changes` MUST both be empty and S3 MUST NOT modify any project file

#### Scenario: Host edits are kept
- **WHEN** a managed file was edited by the host, or an entry file has host text around the Maison section
- **THEN** the edited file MUST be reported as a conflict and left unchanged unless its exact path is passed to `--overwrite`
- **AND** the entry file MUST be updated only inside the Maison section
- **AND** every replaced or removed file MUST be backed up first

#### Scenario: Existing documents survive a step-by-step run
- **WHEN** a document task resolves to `run`, including when its directory is changed in the same run
- **THEN** it MUST write to the path in the resulting config and MUST NOT replace an existing document with an empty skeleton
- **AND** supplied content MUST replace an existing document only at the path S1 reported, after a backup

> **Enforced by:** `harness/scripts/utils/init-project-facts.ts`,
> `harness/scripts/utils/init-task-planner.ts`, `harness/scripts/utils/init-task-executor.ts`,
> `harness/scripts/utils/managed-entry.ts`, `harness/tests/unit/init-host-journey.unit.test.ts`,
> `harness/tests/unit/init-task-executor.unit.test.ts`

### Requirement: A release is deployed from its own extracted directory

`harness/scripts/init-deploy.mjs` SHALL place an extracted release into the project's
`framework/` using only Node built-ins. It MUST verify the outer manifest, the in-package
manifest and every file before writing, and MUST decide by content, never by version
number. Without `--execute` it MUST NOT write. An existing `framework/` MUST be moved as a
whole to a directory newly created by that run under `.framework-backup/`. Host
configuration, entries, documents and plugins MUST NOT be touched. A failed or refused
deployment MUST exit non-zero and MUST NOT be reported as deployed.

`.framework-backup/` is shared with init and with the host. The tool MUST remove only
staging it can attribute to itself: the directory created by the current run, or one whose
`init-deploy.unfinished` record equals the manifest digest of the staged release beside it.
Directory names alone MUST NOT be used to clean up or to recover.

#### Scenario: Same version, different build
- **WHEN** the installed and the extracted release carry the same version but different content
- **THEN** the preview MUST show both identities and the host's own edits, and `--execute` MUST replace the directory

#### Scenario: Unrelated backups are left alone
- **WHEN** `.framework-backup/` contains host directories named `next` or `framework` without a matching record
- **THEN** a deployment MUST neither delete, move nor restore from them

#### Scenario: An interrupted replacement is resumed
- **WHEN** a previous run stopped after moving the old directory and before the new one was in place
- **THEN** the next run MUST restore the old directory first and then replace it
- **AND** a blocked rename MUST leave the original `framework/` in place

> **Enforced by:** `harness/scripts/init-deploy.mjs`,
> `harness/tests/unit/init-deploy.unit.test.ts`

### Requirement: Orchestrator accepts enum decision JSON only

The system SHALL provide `init-orchestrate.ts` that executes approved task plans
using decision JSON referencing only declared `task.id`, `action`, and `param`
values; unknown or dependency-violating decisions MUST be rejected.

#### Scenario: Unknown task id rejected
- **WHEN** execute receives a decision referencing `task.id` not in the plan
- **THEN** execution MUST fail without applying partial writes

> **Enforced by:** `harness/scripts/init-orchestrate.ts`

### Requirement: Side effects are explicit DAG tasks

Deprecated artifact cleanup and auto_overwrite sync MUST NOT run during probe;
they MUST run only as named tasks after plan approval. No host `.gitignore`
mechanism task exists in the plan at any stage.

#### Scenario: Mechanism sync only via orchestrate S3
- **WHEN** `probeInitTaskPlan` or `runInitProbe` runs on a project with drifted
  auto_overwrite hooks
- **THEN** hook files MUST remain unchanged; aligning them requires an approved
  S3 decision for `sync-auto-overwrite:*` or `materialize-adapter:<name>`

#### Scenario: Plan contains no gitignore mechanism task
- **WHEN** a CREATE or UPDATE plan is produced
- **THEN** it MUST NOT contain `ensure-gitignore` or any renamed successor task,
  including a non-executing placeholder entry

> **Enforced by:** `harness/scripts/utils/init-task-planner.ts`,
> `harness/scripts/init-orchestrate.ts`

### Requirement: Project probe ignores personal active adapter

For `--scope project`, the planner MUST derive adapter hint and
`materialized_adapters` from project config only. Merged
`framework.local.json` `agent_adapter` MUST NOT influence project init tasks.

#### Scenario: Local claude does not override materialized cursor
- **WHEN** project config has `materialized_adapters: ["cursor"]` and local config
  has `agent_adapter: "claude"`
- **THEN** `probeInitTaskPlan` MUST include `materialize-adapter:cursor` and
  MUST NOT include `materialize-adapter:claude`

> **Enforced by:** `harness/scripts/utils/init-task-planner.ts`,
> `harness/scripts/init-orchestrate.ts`,
> `harness/tests/unit/init-orchestrate-smoke.unit.test.ts`

### Requirement: S3 execution plan honors S2 materialized adapter selection

For `--execute` with `context.json`, the orchestrator MUST rebuild
`materialize-adapter:*` tasks from `materializedAdapters` or
`configWritePayload.materialized_adapters`. Readonly S1 probe MUST remain
unchanged when no context is supplied.

When `materialized_adapters` includes `generic` and project `paths` omits
`agent_bundle_root`, the orchestrator and executor MUST still materialize
`generic` using harness defaults (`.agents` / `bridge`). Personal/local
`agent_adapter` MUST NOT cause generic to be dropped from the S3 plan or
blocked solely because bundle root is unset on disk.

#### Scenario: CREATE with context cursor materializes cursor not generic
- **WHEN** `prepareInitExecutionPlan` runs on an empty project root with
  context `materializedAdapters: ["cursor"]`
- **THEN** the plan MUST include `materialize-adapter:cursor` and MUST NOT
  include `materialize-adapter:generic`

#### Scenario: CREATE with two adapters materializes both
- **WHEN** context lists `["claude", "cursor"]`
- **THEN** the plan MUST include both `materialize-adapter:claude` and
  `materialize-adapter:cursor`

#### Scenario: claude+generic without agent_bundle_root materializes generic at default .agents
- **WHEN** context lists `materializedAdapters: ["claude", "generic"]` and
  `configWritePayload.paths` has no `agent_bundle_root`, and personal/local
  config has `agent_adapter: "claude"`
- **THEN** `prepareInitExecutionPlanWithStaleIds` MUST include
  `materialize-adapter:generic` and MUST NOT list it in `staleMaterializeTaskIds`
- **AND** executing `materialize-adapter:generic` MUST write bundle skills under
  `.agents/skills/` (default bridge layout)

#### Scenario: Unknown decision task_id is rejected after reconcile
- **WHEN** `--execute` runs with a decision containing `totally-unknown-task`
  (not a stale `materialize-adapter:*` entry)
- **THEN** execution MUST fail validation and MUST NOT write project artifacts

#### Scenario: Non-stale materialize-adapter task_id is rejected
- **WHEN** `--execute` runs with a decision containing `materialize-adapter:evil`
  that is not in the S3 plan and not in the S1→S2 stale whitelist
- **THEN** execution MUST fail validation and MUST NOT write project artifacts

> **Enforced by:** `harness/scripts/utils/init-task-planner.ts`,
> `harness/scripts/init-orchestrate.ts`,
> `harness/tests/unit/init-orchestrate.unit.test.ts`,
> `harness/tests/unit/init-task-executor.unit.test.ts`

### Requirement: DAG execution propagates task failure

When an approved task fails during S3, dependent tasks MUST be skipped and MUST
NOT produce side effects.

#### Scenario: Dependent tasks skipped after failure
- **WHEN** `executeInitPlan` runs a task that throws and a downstream task lists
  the failed task in `deps`
- **THEN** the downstream entry MUST be `skipped` with a dependency message and
  MUST NOT invoke its executor

> **Enforced by:** `harness/scripts/init-orchestrate.ts`,
> `harness/tests/unit/init-orchestrate.unit.test.ts`

### Requirement: Execute performs no-side-effect preflight

The system SHALL run a no-side-effect preflight in `init-orchestrate.ts` before
`executeInitPlan` applies any project business or mechanism artifact writes. The
preflight MUST validate decision structure and enums, plan-relative decision JSON
(`validateDecisionJson`), and Skill-provided payload presence and legality for all
write-class tasks (`resolveTaskAction` not `skip` or `keep`).

When preflight fails, the orchestrator MUST NOT modify project business or
mechanism artifacts (including `framework.config.json`, adapter materialization,
and doc skeletons). It MAY write an audit run-log under
`framework/harness/reports/_global/init-orchestrate/<stamp>/`, MUST
emit a blocked run-log summary, and MUST exit non-zero. Whether the host ignores
that report directory is the host's decision and is not an init concern.

#### Scenario: Invalid decision structure rejected before reconcile
- **WHEN** `--execute` runs with a decision file missing `tasks` or with invalid
  `schema_version` / `scope` / `decision_mode`
- **THEN** the CLI MUST fail with a friendly error before `reconcileInitRunDecisionForPlan`
- **AND** MUST NOT throw an uncaught TypeError

#### Scenario: Unknown task_id blocked with audit run-log and zero project writes
- **WHEN** preflight runs after reconcile and `validateDecisionJson` rejects an
  unknown `task_id`
- **THEN** the orchestrator MUST write a blocked run-log with a synthetic `failed`
  entry naming the violation
- **AND** all plan tasks MUST be `skipped` in that run-log
- **AND** no project business or mechanism artifacts MUST be created or modified

#### Scenario: Missing docWritePayload blocked atomically
- **WHEN** preflight resolves `write-architecture` (or catalog/glossary doc tasks)
  to a write action and `context.docWritePayload` lacks the required content
- **THEN** the blocked run-log MUST mark that task `failed`
- **AND** other plan tasks MUST be `skipped`
- **AND** `framework.config.json` and doc skeleton paths MUST remain unchanged

#### Scenario: Invalid configWritePayload blocked before any project write
- **WHEN** preflight resolves `ensure-config` to a write action and
  `configWritePayload.architecture` is present but is not a complete valid constraint set
- **THEN** preflight MUST fail before `executeInitPlan`
- **AND** `framework.config.json` MUST NOT be created or modified

> **Enforced by:** `harness/scripts/init-orchestrate.ts`,
> `harness/tests/unit/init-orchestrate.unit.test.ts`

### Requirement: Context payload required for config and doc writes

S3 tasks that write `framework.config.json` or doc skeletons MUST require
Skill-provided context with valid payload. Missing or illegal payload MUST be
detected during preflight when the resolved action is a write. Preflight failure
MUST produce a blocked run-log without project business or mechanism writes.
Executor guards remain as defense-in-depth when preflight passes.

#### Scenario: ensure-config fails without configWritePayload
- **WHEN** preflight resolves `ensure-config` with action `run` and no
  `configWritePayload` in execution context
- **THEN** preflight MUST fail with a blocked run-log entry `failed` for
  `ensure-config`
- **AND** MUST NOT write `framework.config.json` or other project mechanism artifacts

#### Scenario: ensure-config fails on invalid architecture before write
- **WHEN** preflight resolves `ensure-config` with `configWritePayload.architecture`
  that is present but is not a complete valid constraint set (e.g. `can_depend_on` references missing layer)
- **THEN** preflight MUST fail with `ensure-config` marked `failed` in the blocked run-log
- **AND** MUST NOT write or backup `framework.config.json`
- **AND** MUST NOT write any other independent mechanism task target

#### Scenario: ensure-config does not persist normalized personal or legacy aliases
- **WHEN** S3 executes `ensure-config` with a legal `configWritePayload` that
  lists `materialized_adapters` but omits `agent_adapter`
- **THEN** the written `framework.config.json` MUST NOT contain `agent_adapter`
  or legacy `project_type`, and MUST NOT contain personal DevEco `installPath`

#### Scenario: write-architecture fails without docWritePayload
- **WHEN** preflight resolves `write-architecture` with action `run` and no
  `docWritePayload.architecture_md`
- **THEN** preflight MUST fail with `write-architecture` marked `failed` in the
  blocked run-log
- **AND** MUST NOT create `doc/architecture.md`

> **Enforced by:** `harness/scripts/init-orchestrate.ts`,
> `harness/scripts/utils/init-task-executor.ts`,
> `harness/tests/unit/init-orchestrate.unit.test.ts`,
> `harness/tests/unit/init-task-executor.unit.test.ts`

### Requirement: Manual mode explicit decisions for prompt tasks

The orchestrator MUST reject manual-mode execute when any plan task with
`decision_class` or `default_action: prompt` lacks an explicit decision entry.
It MUST NOT default such tasks to `keep` or `skip`.

#### Scenario: Drift prompt task without decision rejected
- **WHEN** manual execute runs with an empty decision and the plan includes a
  drift task with `default_action: prompt` and `decision_class: init.task_decision`
- **THEN** validation MUST fail with an error naming the task id

#### Scenario: Personal record-adapter without decision rejected
- **WHEN** manual execute runs on a personal plan without a decision for
  `record-adapter` (`skippable: false`, `allowed_actions: ['run']`)
- **THEN** validation MUST fail and MUST NOT write `framework.local.json`

> **Enforced by:** `harness/scripts/init-orchestrate.ts`,
> `harness/tests/unit/init-orchestrate.unit.test.ts`

### Requirement: Init run-log next_steps SSOT

The orchestrator MUST derive structured `next_steps` via `deriveInitNextSteps(log,
ctx?)` during `finalizeInitRunLog` / `writeRunArtifacts` for all exit paths
(execute, preflight blocked, cross-check blocked). `run-log.json` MUST persist
only structured `next_steps` (no `next_steps_markdown`). `buildRunSummary` and
`summary.md` MUST consume the same rendered markdown from `log.next_steps`.

Phase 0 (BLOCKER) MUST synthesize only `failure_recovery` harness steps from
`log.entries` without reading `ctx`, config, workflow, or catalog. Phase 0 MUST
NOT emit separate `init_rerun` steps.

Capability recommendations MUST come from `skills/skills.index.yaml`
`init_next_steps[]` (including `workflow_artifact` for `graph_gap` and
`feature_ready`). Recovery/corrupt steps MUST be harness-synthesized and MUST
NOT masquerade as Skills.

The formal-requirement entry uses `when: design_entry_ready` (kind optional, no
`workflow_artifact`). It MUST hold only when the catalog is ready and the
configured `project_profile.name` has a design lens per `profileHasDesignLens`,
the same predicate the P1 blueprint checker uses for its unsupported result.
The harness MUST append one disclosure line stating whether the files at
`paths.conventions` and `paths.component_index` exist; the disclosure MUST NOT
create required steps, block init, or add a readiness type. `feature_ready`
entries for spec/plan remain and are worded as legacy flat Feature /
non-formal maintenance.

The framework-init Skill MUST verbatim replay harness「必须处理」/「可选下一步」
sections; it MUST NOT list static downstream phase bullets.

#### Scenario: Cross-check blocked still writes recovery
- **WHEN** execute aborts on materialized_adapters cross-check before
  `deriveContextForExecution`
- **THEN** run-log and summary MUST include `kind: required` failure_recovery
- **AND** derive MUST NOT read catalog from disk

#### Scenario: Failed execute emits only failure_recovery
- **WHEN** `executeInitPlan` produces a failed task entry
- **THEN** `next_steps` MUST contain failure_recovery only (no init_rerun)

#### Scenario: graph_gap maps module-graph artifact to code-graph skill
- **WHEN** catalog has modules but the first module lacks code-graph.yaml
- **THEN** optional next_steps MUST reference the index entry with
  `workflow_artifact: module-graph` and enclosing skill `code-graph`

Phase 1 MUST treat module-graph as ready only when every catalog module has a
valid code-graph.yaml passing schema validation and no BLOCKER drift findings
(same gate as phase check-module-graph). Schema-invalid or BLOCKER-drift graphs
MUST NOT be considered ready for `feature_ready` or `graph_gap` resolution.

When module-graph is schema-invalid or BLOCKER-blocked, derive MUST emit a
single harness `kind: required` repair step (`module-graph_corrupt` or
`module-graph_blocked`) and MUST suppress index `feature_ready`, `graph_gap`,
and other optional recommendations (including `always_optional` entries such as
goal-mode). The repair message MUST direct the user to fix or re-run code-graph
and subsequent phase validation; it MUST NOT instruct re-running
`/framework-init`.

`always_optional` index entries (e.g. goal-mode) MAY appear alongside primary
recommendations when no corrupt/blocked module-graph or catalog/glossary corrupt
state applies.

#### Scenario: module-graph corrupt emits harness required repair
- **WHEN** a catalog module's code-graph.yaml fails schema validation
- **THEN** next_steps MUST contain `kind: required` harness
  `module-graph_corrupt`
- **AND** MUST NOT contain `graph_gap`, `feature_ready`, or goal-mode optional
- **AND** the repair message MUST mention code-graph and MUST NOT mention
  `/framework-init`

#### Scenario: module-graph BLOCKER drift emits harness required repair
- **WHEN** a catalog module's code-graph.yaml passes schema but has BLOCKER drift
  (e.g. missing anchor file or core hash mismatch)
- **THEN** next_steps MUST contain `kind: required` harness
  `module-graph_blocked`
- **AND** MUST NOT emit `feature_ready` for downstream phases

#### Scenario: always_optional coexists with primary recommendation
- **WHEN** catalog, glossary, and module-graph are ready and a feature phase
  skill entry exists
- **THEN** next_steps MAY include both `feature_ready` and `always_optional`
  (e.g. goal-mode) index entries

#### Scenario: module-graph probe failure is not silent missing
- **WHEN** module-graph readiness probing throws (e.g. unreadable anchor source)
- **THEN** probe MUST return `corrupt` with an error message (not `missing`)
- **AND** derive MUST emit harness required repair without optional goal-mode

#### Scenario: design lens profile with ready catalog recommends component-design
- **WHEN** `project_profile.name` is `hmos-app` and the catalog is ready
- **THEN** optional next_steps MUST include the `component-design` index entry
  (`when: design_entry_ready`, priority 34, ordered between code-graph 30 and
  plan 35)
- **AND** its message MUST end with one line disclosing whether the
  `paths.conventions` and `paths.component_index` files exist
- **AND** a missing conventions or component index file MUST NOT produce a
  required step

#### Scenario: profile without design lens gets no component-design entry
- **WHEN** `project_profile.name` is `generic` and the catalog is ready
- **THEN** next_steps MUST NOT include `component-design`
- **AND** a `feature_ready` plan entry, when present, MUST be worded as
  legacy flat Feature / non-formal maintenance
- **AND** the P1 blueprint checker MUST report
  `blueprint_design_lens_unsupported` for that profile

#### Scenario: catalog not ready gets no component-design entry
- **WHEN** the catalog is missing or empty
- **THEN** next_steps MUST NOT include `component-design`

#### Scenario: design_entry_ready rejects workflow_artifact
- **WHEN** an index entry declares `when: design_entry_ready` with a
  `workflow_artifact`
- **THEN** the skills.index lint MUST report `unexpected_workflow_artifact`

> **Enforced by:** `harness/scripts/utils/init-next-steps.ts`,
> `harness/scripts/utils/finalize-init-run-log.ts`,
> `harness/scripts/init-orchestrate.ts`,
> `harness/scripts/check-skills-index-init-steps.ts`,
> `harness/scripts/utils/skills-index-init-steps.ts`,
> `harness/scripts/utils/blueprint-provider-boundary.ts`,
> `harness/scripts/check-component-blueprint.ts`,
> `harness/code-graph/module-graph-probe.ts`,
> `skills/skills.index.yaml`,
> `skills/project/framework-init/SKILL.md`,
> `harness/tests/unit/init-next-steps.unit.test.ts`,
> `harness/tests/unit/module-graph-probe.unit.test.ts`,
> `harness/tests/unit/skills-index-init-steps.unit.test.ts`,
> `harness/tests/unit/component-blueprint.unit.test.ts`

### Requirement: Init keeps the recorded project_scale

framework-init MUST 沿用 config 里已有的 `project_scale` 和 `phases_disabled`，MUST NOT 因为 catalog 为空或模块数少而主动建议、降级或关闭阶段。用户主动要求调整时经 `init.project_scale` 确认后写入。缺省（未声明）MUST 为 standard。

#### Scenario: 空目录不降级
- **WHEN** 新工程的 catalog 还没有模块
- **THEN** init MUST NOT 写入 `project_scale` 或 `phases_disabled`，也不为此提问

#### Scenario: 缺省零变化
- **WHEN** 消费者 config 无 project_scale 字段
- **THEN** 全部行为按 standard（现状）

> **Enforced by:** `skills/project/framework-init/SKILL.md`, `harness/scripts/utils/config-builder.ts`

### Requirement: phases_disabled union semantics

`config.phases_disabled` 与 profile `phases_disabled` MUST 取并集，由 profile-loader 与 C0 `resolvePhaseChain` 统一裁剪 phase set；small 档 MUST 默认将 `module-graph` 加入 config 禁用集（用户可移除）。

#### Scenario: small 档 module-graph 被裁剪
- **WHEN** small 档实例运行 `--phase module-graph`
- **THEN** runner 报该 phase 已按 scale 禁用

> **Enforced by:** `harness/profile-loader.ts`, `harness/scripts/utils/runtime-policy.ts`

### Requirement: Unified AGENTS.md.template rendering

The system SHALL render `framework/templates/AGENTS.md.template` through a single
shared module (`harness/scripts/utils/template-renderer.ts`) for both the
`render-agents-md` CLI and init adapter entry materialization (`check-init` /
`init-task-executor`). After rendering, the system MUST assert that no
`{{UPPER_SNAKE_CASE}}` placeholders remain.

The architecture summary placeholder `ARCHITECTURE_SUMMARY` MUST use DSL reference
wording (referencing `cross_module_exports_file`) and MUST NOT inline the config
file value (e.g. `Index.ets`) as the summary text. When the project declares no
`architecture`, the summary MUST say that architecture constraints are not enabled.

#### Scenario: No unreplaced placeholders after init materialize
- **WHEN** init S3 materializes `CLAUDE.md` or `AGENTS.md` from the shared template
- **THEN** the rendered file MUST NOT contain `{{EXTENSION_SKILL_SECTION}}` or any
  other template placeholder tokens

#### Scenario: render-agents-md CLI without --summary
- **WHEN** `render-agents-md.ts` runs with `--entry-file` and `--out` but omits `--summary`
- **THEN** it MUST compute `ARCHITECTURE_SUMMARY` from `config.architecture` using the
  same DSL-reference style as the init path
- **AND** MUST exit zero when rendering succeeds

### Requirement: Two-phase init execution context derivation

For `--execute`, the orchestrator SHALL derive execution context in two phases:

1. **Planning phase** (`deriveBaseContextForPlanning`): strip staging reserved
   fields; run `validateMaterializedAdaptersCrossCheck` on pre-sync context;
   then `syncDecisionAdaptersIntoContext` from `decision.materialized_adapters`
   (decision is SSOT); then `withInitContextDefaults`.
2. **Execution phase** (`deriveContextForExecution`): after `InitTaskPlan` is known,
   if `configWritePayload` is absent, derive it from the config on disk plus the
   profile and project name reported by the plan. No payload is derived while the
   profile is undetermined. `materialized_adapters` MUST come from
   `decision.materialized_adapters` via sync.

Preflight and `executeInitPlan` MUST receive the same `finalContext` object from
phase 2.

#### Scenario: UPDATE execute without S2 configWritePayload keeps the config on disk
- **WHEN** `--execute` runs in UPDATE mode with legal decision and empty
  `context.configWritePayload`
- **THEN** preflight MUST pass when disk `framework.config.json` either has no
  `architecture` or declares a complete valid one
- **AND** executor MUST write config using the same derived payload as preflight

#### Scenario: CREATE without a determined profile is blocked
- **WHEN** `--execute` runs in CREATE mode without `configWritePayload`, the profile is
  undetermined, and `ensure-config` resolves to a write action
- **THEN** preflight MUST fail atomically without project business writes

#### Scenario: Adapter cross-check before sync
- **WHEN** staging `context` lists `materializedAdapters` that disagree with
  `decision.materialized_adapters` before sync
- **THEN** execute MUST fail with blocked run-log before `executeInitPlan`
- **AND** MUST NOT overwrite context adapters silently

### Requirement: Architecture constraints are absent or complete

`framework.config.json` SHALL either omit `architecture` or declare a complete valid
constraint set. An omitted key means the project has not enabled architecture
constraints. No reader, profile default, template or UPDATE write SHALL supply one.
When the key is present, null, an empty object, a wrong type, a missing field, an empty
layer list, an undeclared reference, a cycle or an incomplete sublayer MUST be reported
as a configuration error and MUST NOT be read as "not enabled" or completed from an
example.

#### Scenario: UPDATE keeps an omitted declaration omitted
- **WHEN** UPDATE runs on a readable project config that has no `architecture`
- **THEN** the written config MUST still have no `architecture`
- **AND** the init check MUST state that constraints are not enabled and that earlier
  versions applied the profile's default layers implicitly

#### Scenario: A partial declaration is not completed
- **WHEN** `architecture` is present without `module_inner_layers` or `cross_module_exports_file`
- **THEN** loading and writing the config MUST fail and name the missing fields
- **AND** the existing `framework.config.json` MUST remain unchanged

> **Enforced by:** `harness/config.ts`, `harness/scripts/utils/config-builder.ts`,
> `harness/scripts/check-init.ts`, `harness/tests/unit/config-builder.unit.test.ts`

### Requirement: UPDATE emit staging prefill

The system SHALL pre-fill emitted `context.configWritePayload` with a copy of the config
on disk when `--emit-staging-template` runs for `plan.mode === update`, so that unchanged
and unknown fields survive a round trip. `decision.materialized_adapters` MUST be the
recorded client list, and MUST be `[]` only while no client has been recorded or chosen.
Execute phase `syncDecisionAdaptersIntoContext` MUST apply
`decision.materialized_adapters` as SSOT.

#### Scenario: Emit carries the config on disk without framework defaults
- **WHEN** emit runs against an UPDATE project with existing `framework.config.json`
- **THEN** stdout `context.configWritePayload` MUST contain every key present on disk,
  including keys the framework does not know
- **AND** MUST NOT add keys that only come from template or profile defaults

#### Scenario: Recorded clients are carried over
- **WHEN** emit runs against a project whose config lists `materialized_adapters`
- **THEN** `decision.materialized_adapters` MUST equal that list without asking again

### Requirement: Project init decision records materialized adapter evidence

For `scope: project`, the decision JSON (`schema_version` `1.0`) SHALL include
`materialized_adapters` as a non-empty `string[]`: the list recorded in the project
config, or the user's `init.materialized_adapters` answer when none is recorded or the
user asked to change it. For
`scope: personal`, `materialized_adapters` on the decision object MUST NOT be
required.

`assertDecisionStructure` SHALL validate `materialized_adapters` element types
only when the field is present. Missing or empty `materialized_adapters` for
project scope MUST be rejected in `validateDecisionJson` / `preflightExecute`
with a blocked run-log (not an uncaught throw before run-log).

#### Scenario: Project execute without materialized_adapters blocked with run-log
- **WHEN** `--execute` runs with `scope: project` and decision omits
  `materialized_adapters` or supplies an empty array
- **THEN** preflight MUST fail with a blocked run-log
- **AND** no project business or mechanism artifacts MUST be modified

#### Scenario: Personal execute does not require decision materialized_adapters
- **WHEN** `--execute` runs with `scope: personal` and decision omits
  `materialized_adapters`
- **THEN** preflight MUST NOT fail solely for that omission

> **Enforced by:** `harness/scripts/init-orchestrate.ts`,
> `harness/tests/unit/init-orchestrate.unit.test.ts`

### Requirement: S3 execution plan uses decision materialized_adapters as SSOT

For project `--execute`, the orchestrator MUST derive
`materialize-adapter:*` tasks from `decision.materialized_adapters` before
relying on `context.materializedAdapters` or `configWritePayload.materialized_adapters`.
Context/config values MAY be used as UPDATE recommendations but MUST NOT
override a validated decision list. When both decision and context supply lists,
they MUST match as sets or preflight MUST block.

#### Scenario: Decision claude with context cursor blocked
- **WHEN** preflight runs with `decision.materialized_adapters: ["claude"]` and
  context `materializedAdapters: ["cursor"]`
- **THEN** preflight MUST fail with a blocked run-log citing mismatch

> **Enforced by:** `harness/scripts/init-orchestrate.ts`,
> `harness/scripts/utils/init-task-planner.ts`

### Requirement: Staging context excludes CLI root fields

`context.json` for staging MUST NOT include `projectRoot`, `harnessRoot`, or
`plan`. When reading context for execute, the orchestrator MUST strip these
fields if present and MUST apply CLI `--project-root` / harness root after
context defaults so context cannot override CLI paths.

#### Scenario: Context projectRoot does not override CLI
- **WHEN** execute runs with CLI `--project-root` A and context contains
  `projectRoot` B
- **THEN** `executeInitPlan` MUST use A as `projectRoot`

> **Enforced by:** `harness/scripts/init-orchestrate.ts`,
> `harness/tests/unit/init-orchestrate.unit.test.ts`

### Requirement: Satisfied dependency explicit skip does not break closure

The system SHALL NOT treat an explicit `skip` on a dependency task whose plan
`status` is `satisfied` as a dependency-closure violation when validating
decisions.

#### Scenario: harness-install satisfied and explicitly skipped
- **WHEN** `harness-install` has `status: satisfied` and decision marks it
  `skip`, and `run-global-phases` is `run`
- **THEN** `validateDecisionJson` MUST NOT report dependency closure violation
  for that pair

> **Enforced by:** `harness/scripts/init-orchestrate.ts`,
> `harness/tests/unit/init-orchestrate.unit.test.ts`

### Requirement: Emit staging template without pre-existing context file

When `--emit-staging-template` is used, the CLI SHALL treat a missing
`--context-file` path as empty context and emit a staging template (including
`decision.materialized_adapters: []` as a placeholder). The `--execute` path
MUST still require a readable context file when `--context-file` is supplied.

#### Scenario: Emit without context file succeeds
- **WHEN** `--emit-staging-template --context-file <missing>` runs
- **THEN** the CLI MUST exit 0 and print JSON with `decision` and `context`
- **AND** `decision.materialized_adapters` MUST be `[]`

> **Enforced by:** `harness/scripts/init-orchestrate.ts`

### Requirement: Tier_1 init readiness is machine-verifiable before S1

The system SHALL provide `harness/scripts/init-readiness.mjs` that uses only Node.js
built-in modules to verify Tier_1 harness dependencies before any `npx ts-node`
invocation of init orchestration. The script MUST check
`node_modules/ts-node/package.json`, `node_modules/@types/node/package.json`,
`package.json` under the harness root, and that the current working directory is
the harness directory. It MUST output JSON `{ ok, missing, recommended_command }`
with `recommended_command` of `cd framework/harness && npm install`. It MUST NOT
run `npm install` automatically.

#### Scenario: Missing local node_modules reported before orchestrate
- **WHEN** `init-readiness.mjs` runs with cwd `framework/harness` and
  `node_modules/@types/node/package.json` is absent
- **THEN** `ok` MUST be `false` and `missing` MUST name the absent artifacts
- **AND** agents MUST NOT invoke `npx ts-node scripts/init-orchestrate.ts` until
  the user runs the recommended install command

> **Enforced by:** `harness/scripts/init-readiness.mjs`,
> `harness/tests/unit/init-readiness.unit.test.ts`,
> `skills/project/framework-init/SKILL.md`

### Requirement: Run-log entries carry optional skip reason

The orchestrator SHALL allow `InitRunLogEntry` to include optional `reason` with values
`satisfied`, `drift_default_keep`, `conflict`, `decision_skip`, `keep`,
`preflight_blocked`, or `dependency_blocked`. `schema_version` on the run-log MUST remain `"1.0"`.
Human-facing `message` MUST reflect the skip category; `buildRunSummary` MAY
continue to display `message` only.

#### Scenario: Satisfied task skip is auditable
- **WHEN** `executeInitPlan` skips a task with `status: satisfied`
- **THEN** the entry MUST have `reason: satisfied` and message `已满足，跳过`

#### Scenario: Doc drift default skip is auditable
- **WHEN** a doc task has `status: drift`, `default_action: skip`, and resolved
  action `skip`
- **THEN** the entry MUST have `reason: drift_default_keep` and message
  `已有内容，保留不动`

#### Scenario: Preflight and dependency blocks carry reason
- **WHEN** `buildPreflightBlockedLog` marks tasks skipped after a violation
- **THEN** those entries MUST have `reason: preflight_blocked`
- **WHEN** a task is skipped because a dependency failed
- **THEN** the entry MUST have `reason: dependency_blocked`

> **Enforced by:** `harness/scripts/init-orchestrate.ts`,
> `harness/tests/unit/init-orchestrate.unit.test.ts`

### Requirement: Run-log top-level audit metadata

The orchestrator SHALL allow `InitRunLog` to include optional `mode`, `plan_generated_at`, `project_root`, and
`materialized_adapters`. CLI execute and blocked preflight paths MUST populate
available fields. `buildRunSummary` MUST include a short metadata section when
present.

#### Scenario: Successful execute run-log includes audit fields
- **WHEN** `--execute` completes for a project init with adapters `["claude"]`
- **THEN** written `run-log.json` MUST include `project_root` and
  `materialized_adapters` when supplied by the orchestrator

> **Enforced by:** `harness/scripts/init-orchestrate.ts`,
> `harness/tests/unit/init-orchestrate.unit.test.ts`

### Requirement: Staging context metadata is normalized

`normalizeStagingContext` MUST strip `projectRoot`, `harnessRoot`, `plan`,
`schema_version`, and `scope` from staging `context.json` before execution context
is built. Execution payloads (`configWritePayload`, `docWritePayload`,
`materializedAdapters`, etc.) MUST be retained.

#### Scenario: schema_version and scope stripped before execute
- **WHEN** `context.json` includes `schema_version`, `scope`, and `configWritePayload`
- **THEN** `normalizeStagingContext` MUST remove the metadata keys
- **AND** MUST retain `configWritePayload` for S3 execution

> **Enforced by:** `harness/scripts/init-orchestrate.ts`,
> `harness/tests/unit/init-orchestrate.unit.test.ts`

### Requirement: Smart implicit task action respects allowed_actions

The system SHALL ensure that when `decision_mode` is `smart` and no explicit
decision entry exists for a task, `resolveTaskAction` MUST choose only actions
listed in `allowed_actions`. A task that is not `needed`, or whose default action is
`skip`, MUST resolve to `skip` or `keep`, so host content is never overwritten without an
explicit decision. Other tasks MUST resolve to `run`, then `overwrite`. It MUST throw when
no action is allowed.

#### Scenario: A conflicting file is kept in smart mode
- **WHEN** a managed file differs from the template and cannot be matched to an earlier release
- **THEN** smart mode MUST keep it and MUST list it in the summary
- **AND** passing its path to `--overwrite` MUST back it up and replace it

#### Scenario: Doc drift without explicit entry resolves to skip
- **WHEN** `resolveTaskAction` runs in smart mode for a doc task with
  `status: drift`, `default_action: skip`, `allowed_actions: ['run','skip']`, and
  no explicit decision entry
- **THEN** the resolved action MUST be `skip`

> **Enforced by:** `harness/scripts/init-orchestrate.ts`,
> `harness/tests/unit/init-orchestrate.unit.test.ts`

### Requirement: S4 init summary lists optional next steps only

framework-init and materialized `/framework-init` command templates MUST list optional
downstream steps after init without prompting the user to immediately enter
catalog-bootstrap, glossary-bootstrap, or spec (no default yes/no gate to
the next Skill).

#### Scenario: S4 does not prompt immediate catalog-bootstrap
- **WHEN** framework-init completes successfully
- **THEN** the agent summary MUST NOT ask「是否现在进入 catalog-bootstrap」or equivalent default yes/no gate
- **AND** MUST only list optional next steps for the user to choose explicitly

> **Enforced by:** `skills/project/framework-init/SKILL.md`,
> `agents/claude/templates/commands/framework-init.md`

### Requirement: Init never reads or writes host SCM configuration

Project init SHALL treat the host's source-control configuration as outside the
Maison contract. No init stage — readiness, S1 probe, S2 approval, S3 execution,
or S4 summary — MAY read, diagnose, create, or modify the host `.gitignore`, and
no init task, writer, inspection, advisory, or always-SKIP placeholder MAY exist
for it. `ensure-gitignore`, `ensureCanonicalGitignore`, canonical host ignore
patterns, the ignore-equivalence map, ignore advisories, and the
`CHECK_INIT_SKIP_GITIGNORE_SYNC` environment bypass SHALL all be deleted rather
than retained as compatibility shells.

Config input SHALL come only from the current on-disk `framework.config.json`,
template/backfill/migration defaults, and the S2-approved payload. Init SHALL NOT
recover config from any SCM history, index, stash, or ref; the
`show-last-committed-framework-config.mjs` helper and the
`recovered_framework_config` prefill SHALL be removed.

Existing host `.gitignore` bytes SHALL be left untouched: Maison neither migrates
nor reverse-cleans them, it simply stops managing them.

Enforcement: `harness/scripts/check-init.ts`, `harness/scripts/utils/init-task-planner.ts`, `harness/scripts/utils/init-task-executor.ts`, `skills/project/framework-init/SKILL.md`

#### Scenario: S1 and S3 leave host .gitignore untouched

- **WHEN** a full init runs S1 probe and an approved S3 execution against a host project that has a `.gitignore`
- **THEN** the file's bytes MUST be unchanged, the task plan and run-log MUST contain no `ensure-gitignore` entry, and no `.gitignore` inspection row MUST appear

#### Scenario: Missing config is not recovered from SCM history

- **WHEN** S1 finds `framework.config.json` missing in a host project that is a Git repository with a previously committed config
- **THEN** init MUST proceed by the CREATE/migration contract using disk, template and S2 payload only, and MUST NOT read committed, staged, or stashed config snapshots

### Requirement: framework-init is entered only by positive init intent

The framework-init Skill SHALL start or continue only when one of these facts
holds: the user explicitly selects or invokes framework-init; the user explicitly
asks to onboard a Maison release package for the first time; the user explicitly
asks to create, complete, or migrate `framework.config.json`; the user explicitly
asks to refresh config, adapters, or materialized artifacts after integrating a
new release package; or an unfinished real S1 `InitTaskPlan` exists in the current
conversation and the user supplies a legal plan/adapters approval that neither
cancels nor switches the task.

framework-init SHALL NOT be a global request router, preflight, or public gate.
Ordinary requests SHALL NOT select, read, or pass through the Skill; the main
agent handles them on its normal path. The Skill SHALL NOT classify, name,
explain, enumerate, or hand back ordinary task kinds, and SHALL NOT contain a
route/result enum, a natural-language route table, a route parser, an
expected-label fixture, or sequencing logic for "finish X, then init". Ordering
across a non-init task and a later explicit init action belongs to the main
agent, which completes X first and calls framework-init only at the explicit init
action.

An explicit cancellation SHALL stop only the unfinished init, producing no S3 run
and no report; any other task in the same message stays with the main agent.

Enforcement: `skills/skills.index.yaml`, `skills/project/framework-init/SKILL.md`, `agents/shared/agent-bundle/templates/skills-bridge/framework-init/SKILL.md`, `agents/{claude,codeagent,cursor}/templates/commands/framework-init.md`

#### Scenario: Explicit invocation enters the init kernel

- **WHEN** the user explicitly selects or invokes framework-init with no cancellation in the same message
- **THEN** the Skill MUST enter Tier_1 readiness → S1 without asking whether to run init, and S3 MUST still wait for S2 approval

#### Scenario: Discovery description carries no negative SCM vocabulary

- **WHEN** the machine-readable framework-init description is read from `skills/skills.index.yaml` and every checked-in bridge/command frontmatter
- **THEN** all of them MUST be byte-identical, MUST state only the positive init scope, and MUST NOT contain `Git`, `SCM`, `status`, `diff`, `add`, `stage`, `commit`, or `push`

#### Scenario: An ordinary request never reaches the Skill

- **WHEN** the user sends an ordinary request such as a code change, a review, a document edit, or a version-control action
- **THEN** the main agent MUST handle it directly, and framework-init MUST NOT be selected, read, or invoked, and MUST NOT be asked to classify or return the task

### Requirement: A misloaded framework-init exits with zero init side effects

A misloaded framework-init SHALL stop before any init effect. When a client or
model has already loaded the Skill while the latest message does not satisfy
positive init intent, there SHALL be no readiness probe, no S1, no planner, no
harness command, no init tool, and no generated, restated, or linked init result. It SHALL NOT explain,
classify, or take over the ordinary task, SHALL NOT ask whether to run init, and
SHALL NOT ask the user to rephrase an invocation.

This fallback SHALL remain an unnamed, unenumerated stop expressed in the
canonical Skill text ahead of readiness, S1, and every harness command. It SHALL
NOT become a route, an outcome label, a route table entry, or a formal input path
for ordinary requests, and it SHALL NOT introduce a router function, state
machine, config or environment key, persistent session state, nonce, token,
lease, or route database.

Enforcement: `skills/project/framework-init/SKILL.md`, `agents/{claude,codeagent,cursor}/templates/commands/framework-init.md`

#### Scenario: Misloaded Skill stops before any init command

- **WHEN** framework-init is loaded into context but the latest user message carries no positive init intent
- **THEN** the Skill MUST stop before readiness/S1/planner/harness, MUST produce no init report or restated result, and MUST NOT ask whether to run init

#### Scenario: The fallback creates no production routing machinery

- **WHEN** the shipped framework-init text and init production code are inspected
- **THEN** they MUST contain no route/result enum, natural-language route table, route parser, expected-label fixture, or route state key introduced for this fallback

### Requirement: An init result proves only the turn and run that produced it

An S4 summary SHALL attest only to the S3 run recorded in its own `run_log`
(`started_at` / `finished_at` / `project_root`). Once the user sends the next
message, any earlier `InitTaskPlan`, run-log, summary, or S4 SHALL be historical
context only and SHALL NOT be presented as the current completion result.

The single exception is an unfinished real S1 acting as approval context for a
legal S2; even then the current turn MUST actually create a new S3 run before a
new S4 may be produced. When the current turn creates no new init run or report,
the agent SHALL NOT claim init completed this turn, restate the earlier
executed/skipped/failed counts, or list the earlier report directory as this
turn's output. A task title, an earlier Skill selection, a command chip, or a
prior S4 SHALL NOT carry an init forward on its own; commentary, tool actions,
and the final message SHALL all reflect the current turn's real work.

This is a turn-local result constraint on the Skill and command text, not a new
runtime state protocol: it uses facts already present in the conversation, writes
no disk state, changes no run-log schema, adds no report token, and does not turn
report-directory scanning into a production router.

Enforcement: `skills/project/framework-init/SKILL.md`, `agents/{claude,codeagent,cursor}/templates/commands/framework-init.md`

#### Scenario: A later ordinary turn does not replay the prior S4

- **WHEN** turn A ran a real init and produced an S4, and turn B is an ordinary request with no new init run
- **THEN** turn B MUST be handled by the main agent, MUST NOT restate turn A's counts or report path, and MUST NOT claim init completed this turn

#### Scenario: Legal S2 continuation still requires a fresh run

- **WHEN** an unfinished real S1 is approved in a later turn
- **THEN** a new S4 MAY only be reported after that turn actually executes a new S3 run producing a new run-log
