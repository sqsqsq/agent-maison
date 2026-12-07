## MODIFIED Requirements

### Requirement: Post-completion corrections run through a successor whose scope the assessment entry computes

A substantive change to a completed request SHALL follow a successor with the audited original request provenance and actual authorization, including the existing explicit `--supersede` entry where applicable. Derive current promises from the valid new source. Reuse a prior observation only while its request lineage, applicable scope, input and tested object remain valid. The successor uses the same work-unit loop. Prior stage scope, phase numbers and completion receipts do not authorize or schedule the successor. Old records remain unchanged.

Enforcement: `harness/scripts/utils/feature-execution-scope.ts`（`resolveSuccessorExecutionScope`, `registerFeatureScopeTransfer`）, `harness/scripts/utils/feature-track.ts`（`resolveFeatureExecutionScope` reuse branch）, `harness/scripts/goal-phase-runtime.ts`

#### Scenario: Only the affected observation is repeated

- **WHEN** an authorized continuation needs a new result and the formerly executed unit test's original is no longer current
- **THEN** the affected test evidence is reacquired through the shared loop, while other valid observations and prior historical originals are retained

#### Scenario: Lineage mismatch refuses birth

- **WHEN** the selected prior run is outside the verified delivery lineage
- **THEN** no successor run is created, no supersede audit event is written and prior originals remain byte-identical

#### Scenario: Re-issuing with a requirement increment after completion starts the successor without flags

- **WHEN** the original request reached its own complete endpoint, no run is unfinished, and the request is re-issued with a requirement increment and no flags
- **THEN** a successor of the completed run SHALL be born through the same supersede path (audit event and identity checks), and re-issuing the unchanged requirement SHALL create no run and write no event
