# Native device observations

## Purpose

Provide case-level native device evidence for named checks, independent verification and consumer acceptance.

## Requirements

### Requirement: Device tools bind real execution and original evidence to the tested object

For a managed test the provider SHALL verify the authorized tested object before crediting the actual run. A source-candidate result SHALL bind the current build's package to the installation on the authorized device. An installed-object result SHALL bind the actual installed identity on that device while preserving its installation. It SHALL read native Hylyre Step Outcome v1 results and keep the case outcome, native steps and available screenshot and control tree. The runner SHALL check case evidence and package identity again when reading the result. When a needed install is unauthorized, the dependent result SHALL remain missing evidence.

Enforcement: `profiles/hmos-app/harness/providers/device-test-request.ts`, `profiles/hmos-app/harness/device-case-facts.ts`, `harness/scripts/utils/hylyre-result-protocol.ts`, `harness/scripts/utils/work-unit-tools.ts`

#### Scenario: The installed package changes during a device run

- **WHEN** the device no longer matches the current package during case execution
- **THEN** the actual tool results remain available for diagnosis and cannot establish verification for that candidate

### Requirement: The device result describes the checks actually executed

A named check SHALL deliver its native action and assertion results and available originals. The initiator checks layout for a standalone run. A device tool return in a managed request supplies the same originals to the independent verifier. The verifier SHALL distinguish executed actions and assertion results from the user-visible outcome and refer to the capture time of the relevant action. A pre-action capture MAY support a counterexample for an earlier action. Satisfaction of a visible outcome of the last action SHALL use the corresponding post-action capture. Device, capability and framework gaps SHALL be reported separately from product findings.

Enforcement: `harness/scripts/utils/request-phase.ts`, `profiles/hmos-app/harness/providers/device-test-request.ts`, `harness/scripts/utils/work-unit-completion.ts`

#### Scenario: The steps completed but the screenshot is missing

- **WHEN** the named device tool reports completed steps and the screenshot is unavailable
- **THEN** the caller can inspect the steps and remaining originals
- **AND** the applicable layout observation remains without image evidence
