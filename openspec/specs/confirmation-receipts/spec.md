# confirmation-receipts Specification

## Purpose
TBD - created by archiving change goal-fakepass-hardening. Update Purpose after archive.
## Requirements
### Requirement: Quality follows actual results

Completion SHALL derive from current independently verified user commitments. A permission to act SHALL authorize only that action and SHALL NOT establish a product result.

Enforcement: `harness/scripts/utils/work-unit-completion.ts`, `harness/scripts/utils/work-unit-tools.ts`

#### Scenario: A previous waiver accompanies a current counterexample
- **WHEN** a confirmed current counterexample and an old waiver are both present
- **THEN** the current counterexample remains open
