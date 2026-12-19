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

### Requirement: A managed owner may choose a native observation segment

An authorized ordinary single-request construction owner SHALL be able to choose an observation through the existing testing selection when its profile supports it. The selection SHALL declare the current or baseline start and an ordered step array, including an empty array. It SHALL be mutually exclusive with a test plan or case list and SHALL retain the original authorization. The current start SHALL use only a verified current installation and unlocked foreground; the baseline start SHALL prepare the authorized candidate through the existing installation and startup path. If installed bytes are inaccessible, the profile SHALL require a bound real installation receipt with verifiable deployment generation change and matching current generation on the same device and module. New selected segments SHALL execute; recovery of an already issued segment SHALL read its original process and evidence without replaying uncertain effects.

The provider SHALL preserve the executed prefix, unknown or unexecuted steps, actual capture times and applicable originals. The runtime SHALL return these to the original owner and offer bound originals to independent verification. An observation SHALL NOT count as a required test execution or pass. A return that contains an observation without explicit delivery or an independent verification request SHALL continue as a self-check. Repeated comparable observations without material decision change SHALL use the existing recoverable no-progress pause.

Enforcement: `harness/scripts/utils/work-unit-construction.ts`, `harness/scripts/utils/work-unit-tools.ts`, `profiles/hmos-app/harness/providers/device-test-request.ts`, `harness/scripts/utils/work-unit-completion.ts`

#### Scenario: The owner looks at the current application with no assertion

- **WHEN** an authorized owner selects an empty current observation
- **THEN** the provider SHALL read the verified current foreground without preparing another installation or starting the application
- **AND** the native originals SHALL reach the same owner with no test credit

#### Scenario: An interrupted observation may have performed an action

- **WHEN** recovery cannot establish the outcome of the original observation invocation
- **THEN** the runtime SHALL retain that uncertainty and SHALL NOT replay its actions automatically
