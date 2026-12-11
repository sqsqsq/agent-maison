# Optional UI descriptions

## Purpose

Allow tools to use available UI descriptions when selecting actual device operations.

## Requirements

### Requirement: UI descriptions provide selector context when available

A selector hint MAY read an available UI description or known application state to help locate an element. The device tool SHALL resolve the selector on the actual device and supply native results. Independent verification SHALL use the original request and the tested object's observed state.

Enforcement: `harness/scripts/utils/adhoc-derive-payload.ts`, `profiles/hmos-app/harness/providers/device-test-request.ts`, `harness/scripts/utils/work-unit-completion.ts`

#### Scenario: The named case supplies its selector directly

- **WHEN** an authorized named device check provides an executable step and no separate UI description
- **THEN** native device execution can use the supplied selector
