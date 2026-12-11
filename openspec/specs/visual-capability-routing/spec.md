# Independent image observations

## Purpose

Keep reference images and device screenshots available to the independent verifier of a new request.

## Requirements

### Requirement: Compare the original reference and the observed state through the active adapter

The independent verifier SHALL use the original sources of the request and the screenshots from the tested candidate. It SHALL open the images through the active adapter and check the requested state. Layout, key controls and relative position are the default comparison. Pixel-level comparison SHALL apply only when the user explicitly requires it.

Enforcement: `harness/scripts/utils/independent-request-observations.ts`, `harness/scripts/utils/work-unit-construction.ts`, `harness/scripts/utils/work-unit-completion.ts`

#### Scenario: A current screenshot is unreadable

- **WHEN** the verifier cannot open a required reference or current candidate image
- **THEN** it reports missing evidence for the affected observation and retains the other verified results

### Requirement: Existing visual configuration does not decide new requests

New requests SHALL ignore retired visual provider settings, visual canary caches, fidelity levels and visual debt ledgers. The independent model routing, authorized writes and native adapter attachment transport SHALL remain in effect.

Enforcement: `harness/scripts/utils/framework-local-config.ts`, `harness/scripts/utils/goal-manifest.ts`, `harness/scripts/utils/goal-phase-executor.ts`

#### Scenario: A host retains an old visual setup

- **WHEN** a migrated host still has an obsolete visual provider or canary configuration
- **THEN** launching a new request uses the ordinary execution and independent verification options
- **AND** the old settings do not block startup or produce an assessment
