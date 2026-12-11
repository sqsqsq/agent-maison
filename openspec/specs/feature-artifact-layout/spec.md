# feature-artifact-layout Specification

## Purpose
TBD - created by archiving change feature-artifact-archival. Update Purpose after archive.
## Requirements

### Requirement: Phase-scoped feature artifacts use canonical nested paths

The framework SHALL resolve phase-scoped feature artifacts under
`<features_dir>/<feature_path>/<phase>/<basename>` as the canonical write path, where
`<features_dir>` is `paths.features_dir` (default `doc/features`, the single root SSOT),
`<phase>` is determined by `PHASE_SCOPED_ARTIFACTS` in `harness/config.ts`, and
`<feature_path>` is the **physical relative path** derived from the logical feature identity
by one neutral pure function (the Feature path SSOT):

- legacy flat Feature: `<feature_path> = <feature_id>`;
- Change-Unit Feature (identity `cu-` + `base64url(blueprint_id + "\0" + change_unit_id)`):
  `<feature_path> = <blueprint_id>/<change_unit_id>`, i.e. the evolution workspace subdirectory
  that also holds the CU canonical `change-unit.yaml`;
- an identity that starts with `cu-` but whose payload is not a canonical base64url
  `(blueprint_id, change_unit_id)` pair SHALL fail closed; it MUST NOT fall back to a flat directory.

Global cross-phase contracts (`acceptance.yaml`, `contracts.yaml`,
`use-cases.yaml`, `boundaries.yaml`, `compat.yaml`) SHALL remain at the feature
root directory, which for a CU Feature is `<features_dir>/<blueprint_id>/<change_unit_id>/`.

Every Feature path construction in the framework SHALL consume the same Feature path SSOT:
artifact read/write, `receipt_dir_pattern`/`reports_dir_pattern` and any other template that
contains `<feature>`, Goal Mode run/event/manifest/lock/resume paths, context and fidelity
artifacts, SpecLoader/catalog/receipt reconciliation enumeration, the P1/P2/P3
blueprint/change-unit/closure resolvers, CLIs and Skills, **and every independent production
entry shipped in the release**: the plain-Node hooks distributed to host agents
(`check-phase-completion.mjs` and any hook that resolves a receipt
or report location; the retired `record-verifier-report.mjs` publisher is gone, the verifier report path is now
resolved by the TS `reportsDirOf` production resolver used by the caller that writes the report), agent-facing boundary/prompt text that declares writable Feature paths
(e.g. the testing write boundary), compat message templates (`{feature}`), check-spec asset
fallback paths, and framework smoke/lifecycle scripts. The SSOT SHALL be one dependency-free
module that the TypeScript harness and plain-Node hooks import alike; hooks MUST NOT carry a
second copy of the identity decoder. The `<feature>` / `{feature}` placeholder SHALL be
substituted with `<feature_path>`, never with the encoded logical identity; production code
MUST NOT concatenate `<features_dir>` with a feature identity outside the SSOT. The existing
pattern contract is unchanged otherwise: a configured `receipt_dir_pattern`/`reports_dir_pattern`
resolves relative to the project root, only its placeholders are substituted, and every other
prefix and directory level of the pattern is preserved — a CU Feature therefore changes what
`<feature>` expands to (`<blueprint_id>/<change_unit_id>`), not where a custom pattern points.

In framework documentation, skill instructions and agent templates, the placeholder
`<features_dir>/<feature>/…` SHALL denote the **physical Feature path** (`<feature_path>`):
for a CU Feature it reads `<features_dir>/<blueprint_id>/<change_unit_id>/…`. Phase skills'
"Feature 归档定位协议" SHALL instruct the agent to resolve that physical path through the
framework (SSOT/CLI output) rather than to concatenate the logical identity by hand; this
semantic is stated once in the shared reference glossary and referenced by the per-phase skills,
not re-explained per file.

Directory discovery under `<features_dir>` SHALL return only executable Features
(`legacy | cu`), never workspace containers: a first-level directory that contains
`blueprint/component-blueprint.yaml` is an evolution workspace whose subdirectories containing
`change-unit.yaml` are CU Features (identity rebuilt from `(workspace dir, subdir)` and required to
round-trip with the SSOT), its `blueprint/` subdirectory is skipped, a subdirectory holding
phase-scoped artifacts without `change-unit.yaml` is an orphan and SHALL fail closed, and
auxiliary directories with no known Feature marker are ignored; a first-level directory that
has a `blueprint/` subdirectory without `component-blueprint.yaml`, or that mixes flat Feature
artifacts with `blueprint/component-blueprint.yaml`, SHALL fail closed rather than be treated as a
legacy Feature. Any other first-level directory keeps the existing legacy flat behavior.
Feature artifact detection SHALL reuse `PHASE_SCOPED_ARTIFACTS` and the existing artifact
layout; no second hand-written artifact list is permitted.

#### Scenario: Spec written under spec subdirectory
- **WHEN** an agent writes `spec.md` for feature `demo`
- **THEN** the canonical path SHALL be `<features_dir>/demo/spec/spec.md`

#### Scenario: Plan written under plan subdirectory
- **WHEN** an agent writes `plan.md` for feature `demo`
- **THEN** the canonical path SHALL be `<features_dir>/demo/plan/plan.md`

#### Scenario: Global contract stays at feature root
- **WHEN** harness loads `contracts.yaml` for feature `demo`
- **THEN** the canonical path SHALL be `<features_dir>/demo/contracts.yaml`

#### Scenario: CU Feature artifacts live inside the evolution workspace
- **WHEN** an agent writes `spec.md` for the Feature derived from `blueprint_id=ledger-evolution`,
  `change_unit_id=cu-ledger-write`
- **THEN** the canonical path SHALL be `<features_dir>/ledger-evolution/cu-ledger-write/spec/spec.md`,
  and `contracts.yaml` SHALL be `<features_dir>/ledger-evolution/cu-ledger-write/contracts.yaml`

#### Scenario: Default receipt and report templates substitute the physical path
- **WHEN** `receipt_dir_pattern` is the default `doc/features/<feature>/<phase>` and the feature is a CU Feature
- **THEN** the receipt directory SHALL resolve to `<features_dir>/<blueprint_id>/<change_unit_id>/<phase>`,
  not to `<features_dir>/cu-<base64url>/<phase>`

#### Scenario: Custom pattern keeps its own structure and only expands the placeholder
- **WHEN** `receipt_dir_pattern` is the custom `requirements/features/<feature>/phases/<phase>` and the
  feature is a CU Feature
- **THEN** the receipt directory SHALL resolve to
  `requirements/features/<blueprint_id>/<change_unit_id>/phases/<phase>` relative to the project root;
  the custom prefix and levels SHALL be preserved, the pattern SHALL NOT be relocated under
  `<features_dir>`, and the encoded identity SHALL NOT appear as a segment

#### Scenario: No shadow directory after a Goal Mode run
- **WHEN** a CU Feature completes a Goal Mode run that writes events, manifest, lock, receipts and reports
- **THEN** no resolved path SHALL contain the encoded `<encoded-featureId>` as a segment and
  `<features_dir>/<encoded-featureId>` SHALL NOT exist. Artifacts whose location is fixed relative to the
  Feature root — Goal Mode events, manifest and lock under `goal-runs/`, and `context/facts.md` — SHALL
  always be located under `<features_dir>/<blueprint_id>/<change_unit_id>/` regardless of any pattern;
  receipts, reports, phase-scoped artifacts and any other artifact resolved through
  `receipt_dir_pattern`/`reports_dir_pattern` follow the pattern: under
  `<features_dir>/<blueprint_id>/<change_unit_id>/<phase>/…` with the default patterns, or under the custom
  pattern's own structure with `<feature>` expanded to `<blueprint_id>/<change_unit_id>`

#### Scenario: Shipped hooks resolve the CU physical directory
- **WHEN** the distributed `check-phase-completion.mjs` hook runs for a CU Feature, or the caller writes the
  verifier report through the production reports-dir resolver
- **THEN** with the default patterns the reports directory the hook prints and the verifier report the caller writes SHALL
  resolve to `<features_dir>/<blueprint_id>/<change_unit_id>/<phase>/…`; with a custom pattern they SHALL
  resolve to that pattern with only `<feature>` expanded to `<blueprint_id>/<change_unit_id>` (e.g.
  `requirements/features/<blueprint_id>/<change_unit_id>/phases/<phase>/…`); in both cases they SHALL go
  through the same Feature path SSOT, SHALL NOT read or write a path containing the encoded identity, and
  SHALL NOT embed a private decoder

#### Scenario: Agent-facing boundary text names the physical path
- **WHEN** the testing write boundary (or any prompt/compat message) declares writable or forbidden
  Feature paths for a CU Feature
- **THEN** the declared paths SHALL be `<features_dir>/<blueprint_id>/<change_unit_id>/…`, identical to what
  the machine snapshot check enforces; the declared set and the checked set MUST NOT diverge

#### Scenario: Custom features_dir is honored end to end
- **WHEN** `paths.features_dir` is configured to a non-default directory
- **THEN** legacy Features, evolution workspaces, CU Features, receipts and reports SHALL all resolve
  under that directory; no path construction SHALL hardcode `doc/features`

#### Scenario: Workspace container is not a Feature
- **WHEN** `<features_dir>/ledger-evolution/` contains `blueprint/component-blueprint.yaml` and the
  subdirectory `cu-ledger-write/change-unit.yaml`
- **THEN** enumeration SHALL yield only the CU Feature `cu-ledger-write` (kind `cu`) and SHALL NOT yield
  `ledger-evolution` itself

#### Scenario: Invalid cu- identity fails closed
- **WHEN** a Feature identity starts with `cu-` but its payload does not decode to a canonical
  `(blueprint_id, change_unit_id)` pair
- **THEN** path resolution SHALL fail with a located error and SHALL NOT create or read
  `<features_dir>/<identity>`

#### Scenario: Ambiguous or incomplete workspace fails closed
- **WHEN** a first-level directory mixes flat `spec/spec.md` with `blueprint/component-blueprint.yaml`, or
  has `blueprint/` without `component-blueprint.yaml`
- **THEN** enumeration and loading SHALL fail closed with the directory located, not silently pick one
  interpretation

### Requirement: Dual-read legacy flat paths on read

On read, the framework SHALL prefer the canonical nested path when it exists.
When only legacy paths exist (`prd/spec.md`, flat `spec.md`, `design/design.md`,
flat `design.md`), the framework SHALL return the legacy file as `actualPath`
with `usedLegacy=true`.

#### Scenario: Legacy nested PRD still readable
- **WHEN** `doc/features/demo/spec/spec.md` exists and `doc/features/demo/spec/spec.md` does not
- **THEN** `resolveFeatureArtifact` for `spec.md` SHALL set `exists=true`, `usedLegacy=true`

#### Scenario: Legacy flat PRD still readable
- **WHEN** `doc/features/demo/spec.md` exists and canonical spec path does not
- **THEN** `resolveFeatureArtifact` for `spec.md` SHALL set `exists=true`, `usedLegacy=true`

### Requirement: Legacy duplicate warning

The framework SHALL set `legacyDuplicate=true` when both canonical and legacy
paths exist for the same artifact, and harness checks SHALL emit a WARN
suggesting removal of the legacy copy.

#### Scenario: Both paths present triggers duplicate flag
- **WHEN** both `doc/features/demo/spec/spec.md` and `doc/features/demo/spec.md` exist
- **THEN** `legacyDuplicate` SHALL be true and `actualPath` SHALL be the canonical path

### Requirement: Artifact input normalization

The framework SHALL normalize artifact keys that already include a phase prefix
(e.g. `ut/mock-plan.yaml`) to the same canonical path as the basename alone
(`mock-plan.yaml`), without producing double-nested paths such as `ut/ut/`.

#### Scenario: Prefixed ut mock-plan resolves correctly
- **WHEN** resolving `ut/mock-plan.yaml` or `mock-plan.yaml` for feature `demo`
- **THEN** canonical path SHALL be `doc/features/demo/ut/mock-plan.yaml`

### Requirement: Feature root may contain a disposable next-step projection
The canonical feature root resolved by `harness/config.ts` MAY contain `next.json`. The file SHALL be treated as a recomputable projection rather than a feature artifact, receipt, or completion authority.

#### Scenario: next.json is removed
- **WHEN** a valid projection is deleted before continue
- **THEN** the framework SHALL reconstruct it from artifacts, summaries, workflow, goal, and evidence without losing authoritative state

### Requirement: Artifact compatibility is identified by schema name and version
Skill-authored artifacts SHALL be referenced from contracts by their registered artifact schema identifier and version under `specs/artifact-schemas/`. Existing canonical consumer paths defined by `harness/spec-loader.ts` SHALL remain unchanged unless separately migrated.

#### Scenario: Skill implementation changes without schema break
- **WHEN** a skill changes internal prose or implementation while preserving all produced and consumed schema versions
- **THEN** downstream skills SHALL remain compatible without a path migration

### Requirement: facts.md is the single exploration artifact per feature

feature 级探索事实 MUST 落盘于 `<features_dir>/<feature>/context/facts.md`，由该 track 的首个 feature phase 建立（full=spec、lite=change）；后续每个 active feature phase MUST 以 `phase_delta` 增量节追加（无新事实须显式写 "none"），MUST NOT 重做全量探索或另建 per-phase 探索文件。路径 MUST 经 `paths.features_dir` 解析。

#### Scenario: coding 阶段复用 spec 的探索
- **WHEN** full track 的 coding phase 开始且 facts.md 已由 spec 建立
- **THEN** coding 只追加 `phase_delta: coding` 节，探索校验通过，不要求新建 context-exploration.md

#### Scenario: review/ut/testing 不留断层
- **WHEN** full track 的 review phase 校验探索凭证
- **THEN** 校验对象为 facts.md 的 `phase_delta: review` 节（receipt 凭证同源）

> **Enforced by:** `specs/phase-rules/*-rules.yaml`, `harness/scripts/check-receipt.ts`

### Requirement: Legacy per-phase exploration remains readable

旧 per-phase `context-exploration.md` 布局 MUST 保持可读可校验（WARN 提示可 backfill）；`backfill-context-exploration.ts` MUST 提供幂等的旧布局→facts.md 归并。

#### Scenario: 存量 feature 零迁移
- **WHEN** 存量 feature 只有旧 per-phase 探索文件
- **THEN** 各 phase 校验按旧契约通过，仅出 WARN 建议 backfill

> **Enforced by:** `harness/scripts/backfill-context-exploration.ts`, `specs/phase-rules/*-rules.yaml`

### Requirement: Feature lifecycle artifact retention

After a feature workflow completes, the framework SHALL retain `contracts.yaml`,
`use-cases.yaml`, and `acceptance.yaml` permanently at the feature root.
The framework MAY allow `plan/plan.md` narrative to be archived or downgraded.

#### Scenario: Plan ephemeral after feature close
- **WHEN** a feature reaches testing PASS and is marked closed
- **THEN** harness SHALL still resolve `contracts.yaml` at the feature root indefinitely

### Requirement: Process checklist items excluded from main templates

The framework SHALL NOT require operational process sections (admin console
scheduling, analytics/SVN, translation, TA coordination, demo scheduling) in
core `spec` or `plan` templates. Hosts MAY supply them via extension checklists
or lifecycle hooks.

#### Scenario: Core spec template has no SVN section
- **WHEN** harness validates a generic profile spec against phase-rules
- **THEN** absence of an SVN archival section SHALL NOT fail structure checks

### Requirement: Native and independently accepted originals belong to the execution that produced them

The handoff record SHALL bind the author or verifier invocation and its accepted return to the current run. Tool originals SHALL identify their current inputs and object. Blueprint acceptance SHALL continue to be read from the current blueprint.

Enforcement: `harness/scripts/utils/session-execution-handoff.ts`, `harness/scripts/utils/work-unit-tools.ts`, `harness/scripts/utils/blueprint-skill-projection.ts`

#### Scenario: A native result belongs to a different candidate
- **WHEN** the candidate inputs changed after a previous tool run
- **THEN** the previous result does not establish a current outcome

### Requirement: Native observations stay with the corresponding device case

The request report SHALL refer to the native steps and available screenshots, control tree and text for the case that produced them. Independent verification SHALL read these originals for the current package and candidate.

Enforcement: `profiles/hmos-app/harness/device-case-facts.ts`, `profiles/hmos-app/harness/providers/device-test-request.ts`, `harness/scripts/utils/work-unit-completion.ts`

#### Scenario: An original changes after device execution

- **WHEN** a required original is no longer the one emitted by its case
- **THEN** the affected result lacks current evidence

### Requirement: Implementation forecasts do not grant or restrict file permission

contracts.files and predicted modules SHALL remain implementation hints, not exact write authorization. Other file-bearing fields SHALL be normalized as safe project-relative references without requiring membership in files. Original user restrictions, public contracts, phase ownership and protected framework artifacts remain authoritative. Real changes, including unpredicted source and registration files, SHALL enter the existing analysis and independent review.

#### Scenario: Safe resource or navigation reference is not listed in files
- **WHEN** a resource or navigation reference names a safe path absent from the prediction
- **THEN** the plan SHALL NOT fail merely for missing membership; consumers SHALL check actual readability, routing and public contracts where applicable

#### Scenario: Required resource was omitted by design
- **WHEN** coding must add a resource within the original request to satisfy a real compilation failure
- **THEN** it SHALL implement and recompile without expanding a file allowlist; actual defects and true authorization violations remain failures

#### Scenario: New page has no predicted navigation declaration
- **WHEN** an actual changed page uses a supported static routing form
- **THEN** the profile SHALL inspect actual module metadata and registrations, reporting a missing target or builder rather than requiring a prior navigation.config_files declaration

Enforcement: `harness/scripts/utils/contract-reference-closure.ts`, `harness/scripts/utils/diff-scope.ts`, `profiles/hmos-app/harness/coding-host-rules.ts`

### Requirement: feature.yaml declares track

feature 级档位声明 MUST 落盘于 `<features_dir>/<feature>/feature.yaml`，含 `track`、判档评分快照、确认记录与升档 history；文件缺失 MUST 解释为 `track: full`。所有读写 MUST 经 `paths.features_dir` 解析，MUST NOT 硬编码 `doc/features/`。

#### Scenario: 无 feature.yaml 的存量 feature
- **WHEN** 既有 feature 目录无 feature.yaml
- **THEN** 全部运行时按 full track 处理，行为与升级前一致

> **Enforced by:** `harness/config.ts`（loadFeatureTrack）, `harness/scripts/utils/runtime-policy.ts`

### Requirement: change.md is the single lite narrative artifact

> **已退役（c2f7a91e）**：本条款描述的 lite 执行能力及专用实现已删除，当前发布件 MUST NOT 执行本退役条款；迁移边界见 `MIGRATION.md`。标题暂留作 `responsibility-dispatch-convergence` 的 REMOVED 源条款，归档时删除，不构成当前可用能力或实现保证。

lite track 的叙述产物 MUST 为单文档 `change.md`（意图 / scope in-out 模块 / 术语快查 / 验收 checkbox / 关键契约 / 任务 checkbox）；lite MUST NOT 要求 spec.md / plan.md / contracts.yaml / per-phase receipt。升档 full 时 change.md MUST 作为 spec/plan 的种子输入而非作废。

#### Scenario: lite feature 全链产物
- **WHEN** 单模块 feature 走 lite（change → coding → exit）完成
- **THEN** feature 目录内叙述产物仅 change.md（+ exit 报告），无 spec/plan/contracts/receipt

### Requirement: Feature contracts normalize convention application declarations

Feature contracts MAY declare `conventions_applied` as an array of entries with required unique `id` and non-empty `planned_locations`. Every planned location MUST be a canonical project-relative POSIX file path or directory prefix; absolute paths, parent traversal, glob syntax and backslashes MUST fail shape validation. The existing `SpecLoader` SHALL normalize this field once and report invalid shapes through the existing `shape_issues → feature_spec_shape` BLOCKER path; downstream review MUST consume only this normalized object and MUST NOT reparse contracts YAML.

#### Scenario: Valid declaration is loaded

- **WHEN** contracts declare one id with `planned_locations: [src/data, test/data/repository.test.ts]`
- **THEN** `SpecLoader` SHALL preserve canonical values for review consumption

#### Scenario: Invalid path is declared

- **WHEN** a planned location is absolute, contains `..`, a backslash or glob syntax
- **THEN** `SpecLoader` SHALL remove the invalid entry and record a structured `feature_spec_shape` BLOCKER

#### Scenario: Convention id is duplicated

- **WHEN** two entries use the same convention id
- **THEN** the declaration SHALL fail shape validation rather than being collapsed by a Set or last-write-wins behavior

> **Enforced by:** `specs/artifact-schemas/contracts.schema.yaml`, `harness/scripts/utils/types.ts`, `harness/scripts/utils/spec-loader.ts`, `harness/scripts/check-review.ts`

### Requirement: Canonical change units retain explicit construction mappings

A mapping only supplied by the accepted candidate SHALL persist in that canonical Change Unit when it cannot be derived from design references. A consumer SHALL resolve stable design, predicate, and provide identities using the current blueprint and the selected unit.

#### Scenario: Two units share a blueprint target
- **WHEN** two canonical CUs link the same target and have distinct accepted mappings
- **THEN** the current design and each unit's mappings SHALL preserve their distinct responsibilities across reload

Enforcement: `harness/scripts/utils/change-unit-path.ts`, `harness/scripts/utils/blueprint-skill-projection.ts`

### Requirement: Auxiliary notes do not establish completion

An agent MAY keep notes. Completion SHALL use the current candidate and received independent original, with actual tool evidence for applicable results.

Enforcement: `harness/scripts/utils/work-unit-completion.ts`

#### Scenario: A note reports an unsupported pass
- **WHEN** notes claim success without a required native observation
- **THEN** the result stays unverified

### Requirement: Independent verifier returns observable results

The verifier SHALL return each currently numbered expectation with its observation, result, and identifiable supporting evidence. It SHALL identify missing observations without claiming that the affected acceptance criteria passed.

#### Scenario: A tool completed but did not observe the requested result
- **WHEN** the native tool returns without observing a required behavior
- **THEN** the verifier SHALL record missing evidence for the affected expectation

Enforcement: `harness/scripts/utils/work-unit-construction.ts`, `harness/scripts/utils/work-unit-completion.ts`

### Requirement: Harness-derived records and phase notes live outside the artifact inventory by design

Named tool reports and run process records SHALL remain in their designated report and run directories. The artifact inventory describes authored artifacts. The report or process recorder owns the files it produces.

Enforcement: `specs/artifact-schemas/inventory.yaml`, `harness/scripts/utils/work-unit-tools.ts`, `harness/scripts/utils/phase-write-boundary.ts`

#### Scenario: A device tool returns observations

- **WHEN** a device tool submits an actual case result
- **THEN** its report and originals SHALL remain available in the current work unit report directory

### Requirement: A diagnosis prompt states the failure, the released checks and the terminal-state rule

When the request was issued under the diagnosable-product-failure path, the assembled `ai-prompt.md` SHALL carry a section stating that this round's script verdict is FAIL, listing the check ids that were released, and restating the terminal-state counting rule. It SHALL be produced as an in-memory option of the existing prompt assembly — no new request field, no persisted mode, no second prompt producer. Ordinary verification requests SHALL be byte-identical to before.

The embedded script report SHALL remain the raw FAIL report. It SHALL NOT be projected into a PASS, and the section SHALL state that the product's FAIL and open closure are unchanged by the verifier's conclusion.

Enforcement: `harness/scripts/utils/report-generator.ts`, `harness/harness-runner.ts`

#### Scenario: The notice reaches the file the verifier actually reads

- **WHEN** a diagnosis request is assembled
- **THEN** both the returned prompt text and the `ai-prompt.md` written to disk SHALL contain the section, naming every released check id and the `blocker_count` rule

#### Scenario: A normal request carries no notice

- **WHEN** the script gate passed and the request is an ordinary verification request
- **THEN** the assembled prompt SHALL contain no diagnosis section
