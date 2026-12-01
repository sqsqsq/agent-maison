# verdict-lattice Specification

## Purpose
TBD - created by archiving change blind-visual-hardening. Update Purpose after archive.
## Requirements
### Requirement: Required Review findings and handwritten Testing negatives block closure

`check-review` SHALL use the current issue rows and the existing severity, resolution and fidelity rules to determine which findings require action. Each open mandatory finding SHALL block closure under its own issue ID (`review_required_findings`), regardless of the declared conclusion. Feature runs SHALL honor valid independent dispositions on the matching finding. Request-scoped Review SHALL apply the same issue-row gate, and request completion SHALL read the actual issue table directly.

`check-review` SHALL require an unambiguous declaration through `extractReviewVerdict`. Missing, ambiguous or conflicting declarations SHALL fail `conclusion_with_verdict`. A clear 「不通过」 with no open mandatory issue row SHALL also fail `conclusion_with_verdict` and return to the original independent Review to identify a concrete unresolved issue or explain the resolution and correct the conclusion.

`check-testing` SHALL keep `negative_verdict_closure` as a BLOCKER FAIL for a handwritten or imported report that declares 「不达标」. Generated Testing reports SHALL refer to the current stage checks for the stage verdict. A phase verifier PASS SHALL NOT overwrite a product verdict.

Enforcement: `harness/scripts/check-review.ts`, `harness/scripts/check-testing.ts`, `harness/scripts/utils/verify-feature-completion.ts`

#### Scenario: The bc-openCard round-2 findings block Feature and request completion

- **WHEN** the Review report from the bc-openCard round-2 incident contains three open mandatory product BLOCKER rows
- **THEN** all three rows SHALL block Feature and applicable request-scoped Review completion, including if the declared conclusion is changed from 「不通过」 to 「有条件通过」 or 「通过」

#### Scenario: The Review declaration needs clarification

- **WHEN** the Review report only offers ambiguous or conflicting declarations, or declares 「不通过」 with all mandatory issue rows marked closed
- **THEN** `conclusion_with_verdict` SHALL fail and the Review SHALL resolve the report before closure

#### Scenario: A handwritten negative Testing result blocks closure

- **WHEN** a handwritten Testing report explicitly declares 「不达标」
- **THEN** `negative_verdict_closure` SHALL fail and Testing SHALL remain open until the issue is resolved and the rerun records the current result

### Requirement: Downstream phases consume fresh upstream machine verdicts, not re-parsed prose

At phase start, the harness SHALL gate on upstream phases' machine verdicts read from their summary.json (slice 1: top-level verdict + blockers; slice 2: `quality_axes`), bound by receipt/evidence-manifest freshness — an upstream negative or missing verdict, or a stale binding, SHALL block the downstream phase (BLOCKER). Markdown reports are parser input only; downstream gates SHALL NOT re-interpret upstream natural-language reports (TOCTOU guard). Slice 1 SHALL NOT depend on slice-2 structures.

Enforcement: `harness/scripts/utils/upstream-verdict-gate.ts`（新增）, `harness/scripts/check-{coding,review,ut,testing}.ts`

#### Scenario: ut starts after a failed review

- **WHEN** the Review summary records `verdict=FAIL` and the UT phase harness is invoked
- **THEN** ut SHALL FAIL at startup naming the upstream phase and its open blockers

### Requirement: summary 1.1 separates report validity from product quality axes

`summary.json` SHALL carry `report_validity` and harness-derived `quality_axes` with `{applicable, required_for_release, verdict, blocking_class, source_checks[], resolution}`. Applicability and PASS/NOT_APPLICABLE invariants remain machine-validated. Current writers SHALL resolve non-passing applicable axes through `needs_fix` or `external_dependency` with owners `agent|toolchain|external`; quality-derived `needs_human`/owner `human` is legacy-read only and MUST NOT be produced as a way to await a signature. Capability-missing SHALL remain an external/capability projection distinct from evidence FAIL. Axes SHALL never be agent-reported, and non-UI features SHALL mark visual/asset axes not applicable.

A visual or asset axis that is applicable by ui-spec but has **no check mapped to it** in the current phase (zero-mapped: `source_checks` would be empty — ut has no visual check, plan/review/ut have no asset check) SHALL be `NOT_APPLICABLE` for that phase rather than `UNVERIFIED`; the criterion is zero mapping, not zero execution, so a mapped check that only SKIPs (blind tier) still yields `UNVERIFIED`. The asset axis in the testing phase is excepted: its zero-check state is the entry condition of `applyAssetAxisInheritance` and SHALL stay applicable `UNVERIFIED` so the coding-phase asset verdict can be inherited as evidence references (PASS with intact provenance, STALE on drift, unchanged when no coding summary exists). Phase advance is unaffected (`projectPhaseAdvanceVerdict` skips `NOT_APPLICABLE` axes).

Enforcement: `harness/schemas/summary.schema.json`, `harness/scripts/utils/quality-axes.ts`, `harness/harness-runner.ts`

#### Scenario: a legacy needs_human axis is reprojected

- **WHEN** a legacy summary carries visual `UNVERIFIED` with resolution `needs_human`
- **THEN** the current reader SHALL preserve it for diagnostics but current completion SHALL recompute from machine evidence as repair, capability-missing, or optional advisory rather than wait for a signer

#### Scenario: zero-mapped visual/asset axes are not applicable outside testing

- **WHEN** the ui-spec declares assets and the ut phase closes with no visual or asset check mapped
- **THEN** both axes SHALL be `NOT_APPLICABLE` and `validateSummaryV11` SHALL accept the summary
- **AND** a single `asset_*` check that SKIPs SHALL still yield an applicable `UNVERIFIED` asset axis

#### Scenario: testing keeps the asset inheritance entry

- **WHEN** the testing phase closes with visual checks but no asset check
- **THEN** the asset axis SHALL stay applicable `UNVERIFIED` with empty `source_checks`, and `applyAssetAxisInheritance` SHALL decide PASS/STALE from the coding summary provenance

### Requirement: Dual projections keep phase advance and release readiness distinct

The top-level phase verdict SHALL be produced only by the active phase matrix and `projectPhaseAdvanceVerdict`; `QualityAxis` MUST NOT gain a persisted `required_for_phase_advance` field. Visual gaps, unsupported gaps and non-reverified verification SHALL NOT block phase advance or normal completion; release readiness SHALL keep its own matrix, and a geometry PASS from measurement SHALL NOT lift a release visual block by itself.

Enforcement: `harness/scripts/utils/quality-axes.ts`, `harness/scripts/utils/phase-transition-policy.ts`, `harness/scripts/utils/verify-feature-completion.ts`

#### Scenario: Geometry PASS leaves release as it was

- **WHEN** measurement reports geometry PASS while content and style are UNKNOWN
- **THEN** phase advance proceeds and release readiness remains governed by its existing evidence policy

### Requirement: Legacy 1.0 summaries cannot silently feed 1.1 completions

A summary.json with schema_version 1.0 MAY be read and displayed, but SHALL NOT serve as a clean basis for a schema-1.1 feature completion: the phase SHALL be re-run under the current gate_fingerprint, or its axes SHALL be conservatively projected as INCOMPLETE/UNVERIFIED (never PASS-by-absence). This prevents historical fake-PASS runs from re-entering the new state machine.

Enforcement: `harness/scripts/utils/{quality-axes,verify-feature-completion}.ts`

#### Scenario: the incident's PASS summaries meet the new completion check

- **WHEN** verify-feature-completion evaluates a chain whose review summary is schema 1.0 verdict=PASS while the review report verdict was 不通过
- **THEN** the completion SHALL NOT be VALID on that lineage without a re-run under the current gate fingerprint

### Requirement: Review disclosure preserves visual uncertainty and real statistics

Review SHALL use the same classification and fidelity rules for identifying mandatory issue rows and routing repair. Valid best_effort non-critical 视觉保真 MAJOR differences SHALL keep their original counts and open state and MAY advance with either 通过 or 有条件通过. Findings against hard requirements, functional MAJOR findings and BLOCKER findings SHALL remain open until the required work is resolved or valid independent Review evidence refutes the matching finding. This batch adds the projection of non-empty spec fidelity_deferrals to release BLOCKED in every phase until spec removes the deferral registration; this projection SHALL NOT affect normal completion and itself requires no migration. Newly disclosed review visuals SHALL also project release BLOCKED and disclose unverified device visuals through the existing readiness signals, without converting intermediate-phase disclosure into a mandatory needs_fix axis or creating a second debt ledger. Testing SHALL retain its existing final visual judgement.

#### Scenario: An allowed visual MAJOR is disclosed without pre-signing testing

- **WHEN** a valid best_effort report only contains an open visual MAJOR
- **THEN** conclusion and closure SHALL accept pass or conditional pass and generate no coding candidate, while the original MAJOR count remains one and device visuals remain unverified
