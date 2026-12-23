# instance-extension-management Specification

## Purpose
Define how locally installed instance contributions are selected, handed to existing Maison consumers, and reconciled against request evidence.
## Requirements
### Requirement: The host registers separate versioned plugin manifests

Framework 3.1 MUST load schema `2.0` with a top-level `kind: host` manifest and a `kind: plugin` manifest in each registered, same-named plugin directory. The host manifest owns installation source, team selection, timing overrides, and package-relative import fingerprints. Each plugin manifest owns identity, version, bindings, declared resources, and steps. The loader MUST resolve declared package paths within that package. Repository delivery paths, including MCP outputs, remain relative to the project root. It MUST reject unknown fields in closed structures and forbidden MCP connection or credential fields. An unused or absent extension root MUST yield an empty bundle.

The optional `provides.skills` field MUST be a mapping from valid Skill IDs to safe, readable, regular `SKILL.md` files relative to the plugin root. A provider MAY choose any package directory meeting those requirements. All consumers of the entry, including manual bridges and Skill action bindings, MUST use the loader's resolution. A Skill action binding MUST refer to the declared Skill ID.

#### Scenario: An existing host installs Framework 3.1 over 3.0
- **WHEN** the configured extension root contains a flat 1.0 manifest or an earlier internal layout
- **THEN** the loader leaves the files, existing bridges, and request records untouched and reports a manual onboarding diagnostic
- **AND** ordinary work continues with framework and profile inputs, and an explicitly requested legacy contribution has no delivery evidence
- **AND** the manager preserves the occupied root and lets the host select a separate clean root or manually retain the old root before installing

#### Scenario: One registered plugin is malformed
- **WHEN** a registered package has a malformed manifest, a mismatched identity, or an invalid contribution
- **THEN** validation identifies the plugin and affected contribution and skips their unavailable inputs while independent plugins remain eligible

#### Scenario: Extension paths preserve the project boundary
- **WHEN** an extension location is absolute, drive-qualified, traverses parent directories, or resolves outside its authorized root
- **THEN** the loader and management entry points reject it before reading or writing the external path

> **Enforced by:** `specs/instance-extension-manifest.schema.yaml`, `harness/extension-loader.ts`, extension loader unit tests

### Requirement: Materialization uses registered packages and protects owned derivatives

For each supported project-level `materialized_adapters[]`, bridge materialization MUST project the selected manual Skills from enabled registered plugins. A bridge MUST prepare its plugin at actual invocation when necessary. Generated bridges MUST carry ownership metadata. Materialization MAY refresh or remove an unchanged marked derivative. A colliding file with missing, obsolete or unrecognized ownership metadata or changed content MUST be preserved by default. Only `materialize` MAY replace such a file, after the maintainer explicitly passes its current project-relative target path via `--overwrite` and it passes target and filesystem checks. The complete batch MUST be validated before orphan cleanup or other writes.

#### Scenario: All project adapters receive a declared skill
- **WHEN** an enabled plugin declares an existing Skill and the project declares multiple materialized adapters
- **THEN** each supported adapter receives its canonical bridge and the project entry lists the Skill

#### Scenario: Explicit authorization applies only to current, writable collision paths
- **WHEN** a current target collides with a changed, unmarked, or legacy-marked file
- **THEN** ordinary materialization reports the adapter, path and whether the bridge was written, preserving the colliding file
- **AND** the overwrite command includes only current and safely writable collision paths, and legacy or drifted historical paths outside the target set and unsafe targets require manual handling
- **AND** after a valid explicit overwrite, the selected files carry current ownership metadata and follow the managed bridge lifecycle
- **AND** an invalid path in a batch causes the whole invocation to fail before any write

> **Enforced by:** `harness/scripts/render-agents-md.ts`, `harness/scripts/utils/instance-skill-bridge.ts`, `/extension materialize`

### Requirement: Inspect and reconciliation derive facts from the active worktree

The underlying inspection and validation routines MUST leave extension resources untouched. The management entry may collect a deleted plugin’s attributable local leftovers before reporting. `/extension inspect --readonly` MUST return the same inspection structure while leaving the host project unchanged: it MUST NOT collect leftovers, remove expired action records or run a plugin’s `ready.check` program. Facts readable without execution stay definite. When no step has failed and readiness depends on a program that was not run, the step, activation, installation and the contributions that would otherwise be `scheduled` MUST be `unverified`. In either inspection, contributions of a plugin whose preparation failed MUST NOT be `scheduled`, and same-named actions of different plugins MUST be reported independently. `--readonly` MUST be refused for every other operation. `/extension inspect` MUST derive machine JSON and a human table from the manifest, loaded bundle, project adapter declarations, generated bridges, and produced files. Each row MUST include type, source, effective timing, consumer, strength (`available|scheduled|evidenced`, plus `unverified` in a read-only query), and status. A timing with no real consumer MUST report its cause and remain unscheduled. Evidence of a previous artifact on disk MUST be distinguished from the delivery and result of a specific request. Directory/manifest drift, missing/stale/orphan bridges, bad references, action visibility source, and M7 seam consumers MUST be shown. Bridge rows and adapter support and drift findings MUST use actual plugin attribution. Findings with no attributable plugin MUST appear only in unfiltered inspection. Reconciliation findings MUST flow through the existing `check-extensions` CheckResult channel and MUST NOT create a second ledger or checker framework.

#### Scenario: M7 consumer is explicit
- **WHEN** an action produces a requirement materialization or blueprint feedback artifact
- **THEN** inspect names `/component-design` and the corresponding M7 seam as its consumer

#### Scenario: A host with no extensions can discover the target catalog
- **WHEN** unfiltered inspect runs against a target release with no installed extensions
- **THEN** both text and JSON show the complete supported timing catalog, including actual trigger, scope, phase requirement, consumer and resources
- **AND** those timings produce no scheduled or evidenced contribution rows; a missing or unsupported catalog identifies the target release and cause

#### Scenario: A read-only query keeps a deleted plugin's leftovers
- **WHEN** `inspect --readonly` runs while an unregistered plugin directory holds only managed ignored output
- **THEN** it returns the actual instance state and every project file and directory stays as it was
- **AND** a later ordinary inspect still collects that directory under the existing rules

#### Scenario: A read-only query meets a custom readiness program
- **WHEN** an enabled plugin has all declared outputs and one step can only be confirmed by `ready.check`
- **THEN** the program is not started, and the plugin and its selected contributions are `unverified` rather than ready, failed or scheduled
- **AND** a missing output is still a definite failure, disabled bindings stay `available`, and other plugins keep their own state

> **Enforced by:** `harness/scripts/utils/extension-inspect.ts`, `harness/scripts/check-extensions.ts`, `/extension inspect`

### Requirement: Knowledge and actions route to their declared timings

Extensions MUST declare knowledge through `kind: knowledge` bindings. `project.entry@1` MUST generate a static index of eligible versioned repository knowledge when materializing the project entry. `component-design.before_discovery@1` delivers applicable inputs to the directly invoked or managed design author. Feature work bindings MUST use an active Feature phase. `feature.before_phase_work@1` prepares knowledge and Skill or MCP instructions for the Feature author; the existing harness checks declared MCP outputs. The former `feature.before_phase_verify@1` and `feature.after_phase_verify_before_close@1` timings remain retired and visible for inspection. Each active consumer MUST retain provenance and established evidence.

#### Scenario: A retired verifier timing remains recorded
- **WHEN** a host retains a declaration at a retired Feature verification or close timing
- **THEN** inspection reports its actual inactive timing and no current consumer is dispatched through that timing

#### Scenario: Phase filtering is exact
- **WHEN** knowledge bindings target different Feature phases
- **THEN** each Feature author receives only the selected knowledge for that phase
- **AND** inspect reports unknown phases and incompatible timing overrides on the affected plugin and binding

#### Scenario: An existing independent engineering role receives current shared knowledge

- **WHEN** an original request enters its applicable design comparison (including necessary re-evaluation of an actual published design repair) or engineering verification role, including an engineering request that does not require an accompanying deliverable
- **THEN** the framework MUST project the actual host selection of `knowledge_file` bindings at existing `project.entry@1`, `component-design.before_discovery@1` and `feature.before_phase_work@1` for the actual relevant feature phases
- **AND** the actual independent request MUST carry current role-specific `extension_verifier_knowledge` describing the host state, selection, available verified original paths and digests, binding and provider version, and effective timing or phase; actual authorized read-only access to those originals MUST be preserved
- **AND** a selected but unavailable resource MUST retain a concrete diagnostic and remain distinguishable from a disabled binding or healthy empty selection
- **AND** author actions, author handback, author-private instruction material, MCP and `request.delivery@1` bindings MUST NOT be issued as this shared engineering knowledge or executed through this projection
- **AND** the initial independent user-expectation invocation MUST retain its original user-source boundary; project-default knowledge MUST NOT itself expand user commitment numbers, and an unrelated or optional knowledge item MUST NOT automatically introduce a verification action

#### Scenario: A previously signed engineering knowledge selection changes

- **WHEN** a relevant shared knowledge binding is newly selected, disabled, becomes unavailable, changes its actual source or version, or is changed while independent work is in flight
- **THEN** the applicable current knowledge projection MUST be recomputed even if the previous projection was empty, and an old independent result MUST NOT establish current satisfaction beyond its actual applicable scope
- **AND** the original invocation and its verified user rulings, actual counterexamples, current product identity and otherwise valid engineering evidence MUST remain available; the relevant independent role MUST re-evaluate its current findings on the original active request
- **AND** unrelated binding or manifest changes and inactive timings MUST NOT cause duplicate engineering work; read-only query MUST NOT execute preparation, activation or independent invocation

> **Enforced by:** `harness/extension-loader.ts`, `harness/harness-runner.ts`, `harness/scripts/check-receipt.ts`, contribution tests

### Requirement: MCP actions describe host execution and repository outputs only

Each mcp action MUST declare a tool id, required flag, one or more project-relative produces paths, and usage; severity MAY be MAJOR or BLOCKER and defaults to MAJOR. The agent MUST self-check tool visibility at use time and inspect MUST label this source `agent_self_report`; the framework MUST NOT materialize tools, install servers, manage credentials, or treat the self-report as completion evidence. Produced files MUST join the existing CheckResult/evidence chain.

#### Scenario: required ordinary output is absent
- **WHEN** a bound required action did not create its declared project file
- **THEN** the applicable existing check/receipt gate emits a failing CheckResult with actionable path detail

> **Enforced by:** extension loader, `/extension` Skill, produces gate tests

### Requirement: M7 seam outputs reuse component blueprint validators

When an action output declares artifact `requirement-source-materialization@1` or `blueprint-review-feedback@1`, the framework MUST invoke the existing component blueprint materialization or feedback validator respectively. The host adaptation guide and independently installable sample MUST show the native design request selecting the source provider, the request-bound materialization, the original request's accompanying-deliverable obligation and delivery, and the distinct feedback seam.

#### Scenario: source hash mutation fails the existing seam
- **WHEN** a declared materialization output passes and its `source_sha256` is then changed
- **THEN** the same existing materialization validator fails with the established hash-mismatch diagnostic

#### Scenario: feedback authority mutation fails the existing seam
- **WHEN** a declared valid authoritative feedback output passes and required authority is removed
- **THEN** the same existing feedback validator fails with the established insufficient-authority diagnostic

#### Scenario: usage text cannot claim M7 validation
- **WHEN** action usage mentions an M7 artifact but the produced JSON has no recognized artifact
- **THEN** ordinary file existence MAY pass, but inspect does not name an M7 consumer or validator result and the explicit component-blueprint seam CLI still fails

> **Enforced by:** `blueprint-host-seams.ts`, `check-component-blueprint.ts`, M7 extension fixture chain

### Requirement: The timing registry describes actual owners and recipients

The published `specs/lifecycle-hooks-schema.yaml` MUST define the finite supported timings, versions, allowed contribution resources, and consumers. The loader and inspect MUST use these definitions. Each owning entry point MUST control dispatch and keep request applicability and write authorization. A configured timing yields only the consumer's stated outputs. A binding identity is deduplicated and preserves source provenance. Independent knowledge contributions are appended in the consumer's stable order. Conflicting exclusive facts MUST go to their existing authority.

#### Scenario: Harness hooks keep their actual order and context
- **WHEN** a normal harness check emits lifecycle events
- **THEN** `pre_phase` follows the running phase state, `pre_check` precedes the checker, `post_check` follows it, and `on_violation` runs for each classified violation
- **AND** the check ends with `pre_verifier`, `on_context_load`, `post_verifier`, and `post_phase`, in that order before verification request eligibility is determined
- **AND** framework, profile, and extension contributions run in their existing source order with existing context and failure severity
- **AND** Markdown and script fragments are delivered only when this run actually builds the verifier prompt, and hook scripts may return checker results

#### Scenario: component design prepares knowledge and action instructions for its author
- **WHEN** the direct or managed design entry binds the blueprint ID, requirement source, and writable scope
- **THEN** both use `component-design.before_discovery@1` before P1 discovery or the first design write
- **AND** the entry supplies enabled, applicable knowledge and action instructions to its actual author using the original request or direct input
- **AND** a read-only preparation emits knowledge and action instructions for the authorized author without writing business artifacts
- **AND** knowledge delivered by pointer requires the author to read the relevant original, and the existing handoff records action reuse, output, skip, or failure

#### Scenario: The native request selects source acquisition before its first route

- **WHEN** a direct or managed request establishes that the user pointed to an external requirement and selects an enabled provider
- **THEN** the native entry MUST invoke that provider's package-local `.mjs` action at `component-design.before_source_binding@1` before binding design sources or selecting the initial design depth
- **AND** the entry MUST validate the returned materialization against the current request and validate all project paths before granting source trust
- **AND** install, inspect, or a repeated read-only design check MUST NOT trigger platform I/O or establish a business result

#### Scenario: A provider supplies read-only originals used only by the accompanying deliverable

- **WHEN** the provider has materialized formal requirement items, engineering auxiliary inputs and optional publication-only originals for the same request
- **THEN** the source action MAY return `publication_sources` as project-relative file paths in its actual materialization batch, separately from `material_sources`
- **AND** the original request MUST retain the verified actual paths and byte digests of those originals and their actual source batch; conflicting roles or paths outside the authorized batch MUST be rejected
- **AND** publication-only originals MUST be available to the applicable deliverable author, independent reader and authorized local tool inputs, and MUST contribute their actual content to publication basis and applicability
- **AND** publication-only originals MUST NOT by themselves produce engineering source items, engineering text requirements or external-write attachments; the actual engineering input roles remain effective

#### Scenario: An original publication-only artifact changes after acquisition

- **WHEN** the original request's accepted publication-only file is missing or has changed
- **THEN** the coordinator MUST withhold the stale publication result and retain the actual source gap; an active direct preparation or original managed request with an applicable publication duty MAY recover through the same authorized source action
- **AND** read-only inspection MUST NOT invoke acquisition; when no publication is due, an ordinary engineering request MUST NOT trigger a publication-only recovery
- **AND** the new acquisition MUST account for each previously accepted publication original at its stable batch-relative location, including an original moved to an actual verified engineering role; partial or total omission or an unrelated equal-size replacement set MUST retain a concrete continuation condition and the original publication identities, including while an engineering source is being recovered
- **AND** a required publication or source-only request MUST retain the incomplete acquisition condition; an engineering-only request with no current publication duty MAY accept verified new engineering sources needed for its recovery while retaining the prior publication identities, batch and publication gap for any subsequent publication duty
- **AND** if new acquisition confirms the same valid engineering content, source identities and roles, the original engineering source batch and its still-applicable results MUST remain usable while the actual publication batch is updated
- **AND** if engineering sources or roles actually change, the existing engineering rebind and verification path MUST apply

#### Scenario: A local native request identifies an actual reference image

- **WHEN** a native user message and current accepted corrections explicitly identify a project-local reference image according to its actual path role and the existing reference-image resolution
- **THEN** the applicable publication basis and signed author, reader and local tool inputs MUST include the actual authorized reference file and its current digest
- **AND** the source and write targets within the same user instruction MUST retain their own purposes; an instruction to keep the reference unchanged MUST retain its read-only role, and an output within the adopted current deliverable write domains MUST remain an output after file creation; an explicitly referenced input overlapping that write scope MUST retain source protection and expose the conflict
- **AND** an existing readable reference file whose format is unsupported for native image inputs MUST retain its actual digest as a read-only original and MUST NOT be passed as an unsupported image input; a necessary visual observation that cannot be obtained MUST be reported as missing evidence by the applicable reader
- **AND** unrelated sibling images and paths identified as output, excluded, private or unauthorized MUST NOT obtain publication input authority
- **AND** a required or accepted image that becomes missing MUST retain its actual gap, and replacing the authorized image at the same path MUST invalidate the applicable old publication result

#### Scenario: Request delivery resources share one timing and state their purpose

- **WHEN** a plugin contributes a rule, author guide, local tool, formal check, review guide or external write for an original request's accompanying deliverable
- **THEN** each binding MUST use `at: request.delivery@1` with a `purpose` of `rule`, `author`, `tool`, `check`, `review` or `external_write`; `author` and `review` MUST use Markdown knowledge, and the others MUST use package-local `.mjs` actions
- **AND** the timing MUST only select resources. Reaching a stage MUST NOT execute its bindings as a batch, and only the original-request coordinator MAY consume them at the step each purpose names
- **AND** one plugin MUST NOT have more than one enabled binding for any purpose except `tool`, and all resources of one request MUST come from the same plugin
- **AND** a host timing override MUST NOT change a delivery binding to another use, and a delivery binding MUST NOT declare `phase`
- **AND** a binding that still names a retired delivery timing MUST be reported individually with its reason and MUST NOT be delivered; the framework MUST NOT provide an alias or a second reading path for it

#### Scenario: A packaged mandatory rule takes effect with its plugin

- **WHEN** a `purpose: rule` binding declares both `required: true` and `enabled_by_default: true`, and the host enables the plugin
- **THEN** the rule MUST be adopted without a separate per-binding question, and this exception MUST NOT activate a check, tool or external write
- **AND** every other rule, every `check` and every `external_write` MUST remain disabled until the host enables that binding; a manifest that enables one of them by default MUST be reported as invalid
- **AND** when the plugin is enabled but its mandatory rule is disabled or unreadable, the original request MUST report that the obligation cannot be determined and how to restore the rule, and MUST NOT treat it as not required
- **AND** installation and upgrade MUST keep a saved host switch. When a new version makes a rule mandatory that the host had explicitly disabled, the management entry MUST report the conflict and where to restore it, and MUST NOT turn it on

#### Scenario: A project has no plugin for accompanying deliverables

- **WHEN** no applicable plugin is installed or enabled and an ordinary engineering request is made
- **THEN** the request MUST proceed and complete as ordinary engineering, without invoking a plugin action, reporting an exemption or asking the user to install a plugin
- **AND** disabling or removing a plugin MUST NOT erase an earlier request's unfinished obligation or unresolved external operation

#### Scenario: Host policy supplies a local obligation

- **WHEN** an adopted `purpose: rule` binding applies and the original request has verified sources and engineering scale
- **THEN** the direct and managed entry MUST obtain the requirement from that provider before deciding to skip or dispatch the deliverable author, including local requests with no explicit design intent
- **AND** the rule MUST report the applicable requirement, review requirement, reason and resolvable rule references; it MUST NOT decide engineering scale, grant construction or grant external writes
- **AND** the rule MAY return a boolean `display_required` with its original rule references. A true value MUST require display observations within an already effective independent review; absence or false MUST NOT remove actual user requirements or introduce a separate review obligation
- **AND** external requirements use their verified source provider; local requests use the applicable enabled selection, resolving any genuine ambiguity
- **AND** unchanged decision inputs MUST reuse the original request's decision, including across multiple CU and recovery; read-only inspection MUST NOT invoke the rule

#### Scenario: User intent and host requirements are separately retained

- **WHEN** the authenticated user has not mentioned the deliverable, explicitly declined it, explicitly requested it locally, or authorized writing it to the same external target
- **THEN** the accepted intent MUST retain `unspecified`, `none`, `local` or `archive` respectively
- **AND** an adopted rule MAY require a local deliverable for `unspecified`, including an explicit instruction against upload
- **AND** a conflict with `none` MUST return the actual rule reference and continuation condition; an explicitly requested deliverable remains required even when the rule permits omission, and declining review MUST NOT exempt an adopted review requirement
- **AND** source-only requests MUST stop after materialization without running a rule or an author, while an ordinary request with neither an adopted rule nor an explicit obligation follows the default path
- **AND** an actual withdrawal of external-write authorization MUST prevent new writes and retain the identity of any earlier operation needed for recovery; unconfirmed remote effects MUST remain unresolved until actual evidence establishes their result

#### Scenario: The deliverable and engineering wait separately

- **WHEN** construction still waits for the user's approval while the deliverable is authorized and its basis is ready
- **THEN** the coordinator MUST collect, check, review and locally accept the deliverable, hand it to the user with its version, location, pending scope and release condition, and MUST NOT issue construction or an external write
- **AND** accepting the deliverable MUST NOT by itself approve construction or establish completion of the whole request, unless the user stated that arrangement beforehand
- **AND** when writing the deliverable itself waits for approval, the author MUST NOT be dispatched early
- **AND** an unfinished deliverable or external write MUST NOT hold construction that has no dependency on it. The deliverable or its external write MUST precede construction only when the user explicitly asked for that order, and asking to receive the deliverable first MUST NOT by itself add another approval
- **AND** a preview-only request MUST return a draft marked as unreviewed, without formal acceptance

#### Scenario: The selected package supplies a local deliverable independently of external writes

- **WHEN** the effective original-request decision requires the deliverable and its actual trivial, compact or full basis is available
- **THEN** the `purpose: author` knowledge MUST provide the author guide and declare the `document` path relative to the request's resolved output root. The document MAY be an ordinary file of any format
- **AND** the local deliverable MUST be deliverable without an external-write action or platform credentials; the selected author guide and any applicable resource, check and independent-review requirements govern local acceptance
- **AND** only the coordinator MAY invoke the selected package's `purpose: external_write` action for authorized writes, after verifying the local acceptance, original request and target baseline
- **AND** the external-write action and receipt MUST carry the actual request and basis, using `trivial`, `compact` or `full`. A trivial basis has no fabricated design revision or acceptance identifier
- **AND** the framework MUST verify a project-local receipt proving readback of the authorized payload before reporting success; enabling the binding and script exit alone MUST NOT count as delivery
- **AND** when a dependency is missing the script MUST return sanitized disposition and exit so the original request may resume separately

#### Scenario: A deliverable includes resources beyond its main document

- **WHEN** the selected author knowledge declares additional `write_paths` within the original request's resolved output root
- **THEN** each path MUST identify its purpose, exact file or dedicated directory, and delivery use `production`, `local` or `archive`, with `local` as the default
- **AND** the coordinator MUST use the same authorized scopes when issuing the author and accepting the result, reject overlap with protected inputs or other requests, and permit access to the declared read-only inputs
- **AND** the author MAY edit the appropriate source, render derivative resources and inspect them within the same signed task, and hand back the existing result with actual document, resource, editing-source and view locations
- **AND** a formal `local` or `archive` declaration with `editor_source_required: true` MUST require exactly one actual, nonempty, authorized editing source distinct from the resulting resource for each applicable file; an embedded source may refer to the document
- **AND** the current draft MUST include the digest of each such actual editing source; unrelated production files and temporary previews MUST NOT automatically become part of the formal draft identity
- **AND** the declaration MUST bound what may be written and delivered. The resources of this deliverable MUST be the files its author reports, checked against the declaration, actual changes and actual references; unrelated existing files in a declared directory MUST be kept and MUST NOT be collected, deleted or sent
- **AND** missing required files, unauthorized writes or an absent ready handback MUST NOT create a successful artifact. An omitted new resource or a production file reported as a formal resource MUST return to the author for correction, together with any other repairable findings
- **AND** an author-supplied list or remote name MUST NOT override the adopted declaration; production-only and local-only files MUST NOT become external-write attachments
- **AND** a reference to an authorized read-only publication source MUST NOT create a formal resource or upload permission; a deliverable resource MUST satisfy the actual adopted declaration and authorization

#### Scenario: A provider script describes content the framework does not interpret

- **WHEN** the author binding declares `describe` for a deliverable that has references, objects to be reviewed one by one, or references that an external write must convert
- **THEN** the framework MUST run that package-local script on the received files and obtain `references`, `subjects`, `requires_reference_evidence` and `findings`, and MUST NOT parse the deliverable's own syntax to infer them
- **AND** the script input MUST be limited to the current document, resources, editing sources, views, sources, rule references and accepted user messages with their digests; a returned path or subject outside that input or mismatched `scope_sha256` MUST be an invalid result
- **AND** references MUST resolve to actual files inside the authorized scope, and each subject MUST be distinguishable, state its source references and state whether source inspection suffices
- **AND** an empty `subjects` list MUST NOT remove a requirement that the user or an adopted rule stated
- **AND** a change to the script or its `description_inputs` MUST invalidate the affected description, and script failure MUST be reported as an execution gap rather than a content defect
- **AND** a deliverable without `describe` MUST still be collected by its files, declarations and write scope

#### Scenario: A signed author invokes a professional local tool

- **WHEN** the selected package has a usable `purpose: tool` binding and a signed deliverable author invokes that binding for its current production task
- **THEN** the framework MUST verify the binding and actual input/output paths against that original invocation, retain the signed request, deadline and write boundary, and return the actual tool outputs to the same author
- **AND** the DSH native `extension_tool(binding_id, input, output)` MUST use the existing managed request and declared package script, constrain the allowed outputs to the authorized domains and current invocation scratch, and propagate actual cancellation or deadline through the child process
- **AND** the tool MUST NOT receive external-write authorization or inherit platform credentials; unrelated bindings and other roles MUST NOT gain this writing capability
- **AND** the host-trusted package script and its output observations MUST remain distinguishable from a model's actual inspection of the resulting file

#### Scenario: The actual handback contains a repairable collection discrepancy

- **WHEN** a verified actual author handback is ready but collection of its current document, formal resources, references or required editing relationships reveals a concrete repairable discrepancy
- **THEN** the original publication coordinator MUST keep actual work and deliver the concrete finding, original invocation identity, evidence and closing condition to the original authorized author without accepting an invalid new draft
- **AND** when the current document can be examined within the existing authority, the coordinator MUST deliver all distinct repairable broken references found in that collection, deduplicated by normalized target, and each finding retains the original reference, safely established target and closing condition. Other repairable discrepancies MUST NOT suppress the identified broken references, and a subsequent collection MUST recompute the current broken references and omit resolved ones
- **AND** the actual author task MUST be continued using its applicable original native identity or an authorized reconstruction, including when the initial handback has no prior valid draft
- **AND** missing inputs, transport failures, actual unauthorized writes, inconsistent identities or unstable reception MUST retain their actual condition; they MUST NOT be presented as confirmed writing defects
- **AND** actual first-handback discrepancies uncovered before feedback was saved MUST remain recoverable from verified current invocation evidence, without accepting unverified output
- **AND** the original no-progress behavior SHALL pause machine correction of an unchanged draft and discrepancy after an actual corrective opportunity, or after two actual corrective opportunities without relevant net improvement even when drafts change; newly named broken targets, unrelated edits or returns to an already seen unresolved state SHALL NOT reset those opportunities. The initial finding, replayed handback and read-only query SHALL NOT count as additional corrective opportunities. Actual reduction of unresolved obligations, relevant verified evidence or valid rule and original-owner facts SHALL permit further correction within the original deadline, cancellation and authorization

#### Scenario: A host explicitly adopts a formal check

- **WHEN** the selected provider has an explicitly adopted `purpose: check` action and collection and identity checks have accepted the current draft
- **THEN** the coordinator MUST use the unique applicable selected check before applicable independent review, local acceptance or authorized new external writing
- **AND** the binding MUST default to disabled and MUST NOT be activated by install, an unrelated package or a request without the deliverable; an already adopted requirement that becomes unavailable MUST retain its specific continuation condition
- **AND** the action input MUST use the coordinator-verified current basis, source and formal resource identities, applicable acceptance scope, actual rule references and any declared package-relative `validation_inputs`, not the author's assertion of coverage
- **AND** the action MUST return actual transport status separately from a structured `validation` verdict for the current `scope_sha256`; an empty, malformed or unrelated return, execution failure, cancellation or missing required input MUST NOT create a professional pass
- **AND** the verdict MUST establish actual checked items and evidence for the applicable acceptance range, distinguish bound numbers and no design numbers from scope requiring determination from the actual sources, and explain a genuinely inapplicable check with the actual supporting evidence
- **AND** a concrete professional counterexample MUST be delivered to the actual author; missing-evidence findings MUST remain available and unresolved until the necessary observation is obtained; an evidence-supported challenge to the rule or applicable original source SHALL follow the existing original-owner response and re-evaluation path
- **AND** machine correction opportunities and actual improvement MUST be evaluated across collection and formal checks on the same original publication, including continued native handbacks and re-entry; the existing publication record MUST retain current findings and waiting conditions. An unchanged paused publication MUST NOT dispatch the author again. Independent counterexamples, outstanding missing evidence and unknown external operations retain their existing distinct handling

#### Scenario: A signed check result is used at final acceptance

- **WHEN** an adopted check runs or its result is considered for current acceptance or an external write
- **THEN** the action MUST use the original deadline, cancellation and applicable identity, with no publication write or platform authority; the coordinator MUST reject results of a check that mutates protected inputs or violates the applicable write boundary
- **AND** the result MUST remain bound to the actual current draft, required sources, applicable rules, selected binding, script and declared dependencies; a relevant change invalidates that result, while an unaffected independent judgment remains subject to its actual review scope
- **AND** a result-only requirement MAY accept equivalent actual same-version evidence through the formal check; a requirement for a particular action MUST obtain evidence of that actual action on the current version
- **AND** a passing professional result MUST NOT itself close an independent counterexample or satisfy independent business judgment; the original acceptance and external-write conditions retain their full effect
- **AND** approving construction alone MUST NOT cause a rewrite, recheck or new review of an unchanged deliverable
- **AND** read-only inspection and unchanged valid results MUST NOT invoke duplicate work or create additional remote writes; existing unknown external operations retain their original recovery path

#### Scenario: The original request requires independent review of the current deliverable

- **WHEN** the accepted user or adopted project rule requires review of an applicable deliverable and its actual document and necessary resources are ready
- **THEN** after any applicable formal check has been satisfied, the framework MUST issue the independent, read-only `design-publication-verifier` role for the whole current deliverable, supplying the original sources and effective corrections, applicable basis, actual document and required resources and source relationships, and applicable `purpose: review` knowledge
- **AND** the selected package MUST provide a uniquely applicable enabled review-knowledge binding when required; missing or ambiguous required knowledge MUST retain the actual continuation condition
- **AND** the actual independent role and invocation result MUST be verified, preserving its read-only scope and actual provider identity separate from the author
- **AND** the result MUST distinguish a ready judgment, concrete counterexamples and missing necessary observations; a mixed result carries both kinds of findings with their original references and closing conditions
- **AND** the coordinator MUST retain the applicable original user requirement and adopted rule for actual display, including concrete object scope and valid user corrections or withdrawal; unrelated examples, other images and application device checks MUST NOT automatically create a display obligation
- **AND** the review MUST cover the current subjects returned by the provider's description. When the source itself can establish the relevant content and no applicable display obligation remains, a source-grounded judgment MAY satisfy that subject. Facts available only from a display, an explicit display requirement or an available verified same-version view MUST require the corresponding observation
- **AND** actual independent capability, current authorized views and successful or failed file access MUST be distinguished. Where native records are unavailable, a concrete independent-reader observation of an eligible signed same-version input MAY be used as that reader's report. Observations of subjects sharing one view MUST be distinguishable. A text-only reader MUST NOT claim display observation even if image bytes were retrieved; verified read failure, missing view, unrelated or stale image, author assertion or renderer log MUST NOT substitute for a required display observation
- **AND** a ready judgment with such subjects MUST contain `observations` covering each one, identifying `subject`, `basis` (`source` or `display`), actual `evidence` and a concrete `finding` of what was checked. The coordinator MUST verify coverage, authorized current evidence and applicable basis. A deliverable without subjects MAY use the plain ready form. Incomplete ready replies MUST NOT authorize acceptance or external writing; valid counterexamples and missing-evidence findings remain actionable without complete positive observations
- **AND** a required review MUST succeed on the applicable current whole deliverable before local acceptance or the authorized first external write
- **AND** the review result and evidence MUST be retained under the original publication record with its scope; a change to the necessary source, actual resource or adopted review scope MUST trigger applicable re-evaluation while unaffected results remain available
- **AND** enabling review knowledge without an effective review requirement MUST NOT itself cause a review invocation

#### Scenario: A consumer queries the current publication status by the original request

- **WHEN** a consumer invokes `check:component-blueprint --publication-status` with one actual project-scoped `--request-file` and the current host environment is available
- **THEN** the entry MUST establish the original component-design request and its actual subject, including a trivial request without a physical blueprint; an optional `--blueprint` may confirm that subject. The query MUST reject invalid or conflicting request identity, duplicate or incompatible inputs and any combination with preparation, generation, delivery, response, tool or other action modes before performing an action
- **AND** a successful query MUST return exit code 0 and the actual `request_file`, `blueprint_id` and `publication` with `required`, `complete`, and `review` containing `required`, historical `verdict` (`ready`, `needs_owner`, `waiting` or `null`) and `current`, with reasons for current gaps or relevant changes. When JSON is requested, a single structured output MUST be supplied. Invalid or unidentifiable input, unreadable publication records or indeterminate obligations MUST return nonzero with a `FAIL` result and `issues`
- **AND** the status MUST reuse the formal current draft, original sources, review scope, original independent observation and identity checks. `review.current` MUST be true only with an effective independent review obligation and an applicable complete passing review of the current artifact. Same-path changed evidence MUST invalidate the affected judgment and original bytes restored with other applicable facts intact MAY restore its current applicability. A saved ready verdict alone MUST NOT establish current review satisfaction
- **AND** `publication.complete` MUST follow the original formal publication completion reader, including applicable formal checks and external-write receipts. A missing separate receipt or stale check MAY make it false while `review.current` remains true. A verified absence of the obligation MAY establish `complete:true` without delegating a reviewer or reporting current review satisfaction
- **AND** the independent review query MUST use only the original request's verified accepted native messages, effective intent and applicable accepted sources. Later unaccepted associated messages, including the inquiry itself, MUST NOT alter that review basis, and their omission MUST be explained without quoting their contents. Accepted native evidence that is absent or changed MUST remain subject to original verification. Newly accepted factual corrections MUST affect the current judgment; original formal completion may remain outstanding when later relevant messages have not been accepted
- **AND** the query MUST remain read-only, including for an already managed Goal. It MUST NOT dispatch authors, reviewers, tools, rules, checks, preparation, materialization, external writes, remote recovery or Goal progression, or write records, reports, locks, feedback or delivery artifacts. It MUST NOT create authority for a later action or represent engineering or whole-Goal completion

#### Scenario: A plugin reads framework facts through the stable read-only entry

- **WHEN** a plugin needs installation, feature, blueprint, request, delivery, activity or interaction facts
- **THEN** the release MUST provide `framework/harness/extension-read.cjs` with `apiVersion: 1` and a synchronous `read(projectRoot, query)`, so that the plugin does not parse internal request, run or publication records or load framework source modules
- **AND** each reply MUST be `ok` with `data`, or `missing`, `invalid`, `stale` or `unavailable` with a reason; an unknown value MUST be `null` and MUST NOT be reported as a negative answer
- **AND** several candidate requests MUST all be listed instead of choosing one by time, and an unreadable native conversation MUST NOT be interpreted as user consent or refusal
- **AND** the entry MUST NOT run plugin scripts, write files, take locks, call a model or platform, or act as permission for an external write

#### Scenario: An author needs facts or a correction outside the writing scope

- **WHEN** the original deliverable author cannot finish with its signed writing authority or the reader finds a concrete original-request discrepancy
- **THEN** the coordinator MUST retain actual draft resources, complete structured findings, their actual invocation and scope in the same original-request publication record
- **AND** concrete writing counterexamples MUST go to the original author for investigation, correction or an evidence-supported challenge, and facts or corrections requiring an original responsible party MUST go to that party
- **AND** while construction still waits for approval, writing and design discrepancies MUST be handled within their existing authority, and a discrepancy requiring product code changes MUST remain with its owner until approval
- **AND** a missing necessary observation with no concrete defect MUST retain a waiting condition and actual findings; the author MUST NOT be required to change otherwise valid writing merely to supply a missing observation
- **AND** a verified pure missing-evidence return MUST stop automatic review dispatch until relevant actual evidence, current authorized display materials or a verifiable capability condition changes; read-only inspection and unchanged repeated continuation MUST NOT dispatch duplicate reader or writer work. The original request MUST permit resumed independent observation after relevant evidence is restored or supplied
- **AND** a ready review with incomplete applicable observations MUST allow one automatic, specifically scoped request to the original reader for the missing elements, preserving that opportunity across attended handback. Persistent incompleteness MUST retain the actual reply and waiting condition. Explicitly restarting the same delivery or resuming its waiting Goal MAY permit one further completion opportunity; replay, read-only inspection and automatic handback progression MUST NOT reset it
- **AND** a direct request without a Goal MUST expose the actual `needs_owner` or independent missing-evidence findings, feedback invocation ID, original request path and applicable continuation; a verified response to that feedback MAY supply the actual explanation and evidence through the same request's `--publication-response`, including an applicable same-version display original for the reader
- **AND** the response MUST be checked against the current original-request feedback and retain the actual evidence digests, then be supplied with the verified facts to the next author or reader invocation; changed evidence MUST be re-evaluated, and still-valid facts from closed feedback remain available for the same request; a response alone MUST NOT establish closure
- **AND** an existing Goal MUST keep its own execution ownership when continued via the direct entry; a submitted original-owner response is pending that owner's verification, and submitted reader evidence remains subject to independent observation. A response SHALL NOT itself remove or close the finding
- **AND** an accepted correction removing an optional deliverable without an outstanding adopted-rule conflict MUST stop dispatching its prior feedback; an independently established engineering counterexample remains subject to the original engineering verification

#### Scenario: External-write success requires the current transmitted subset

- **WHEN** the authorized deliverable includes resources declared for `archive`
- **THEN** the coordinator MUST construct the payload using the original request, actual basis and document, actual attachment paths, adopted remote names and current content digests, and bind the normalized payload to the operation ID and its remote baseline
- **AND** the baseline MUST be either a verified remote version or `{"kind":"absent"}`, which only a real channel query MAY establish; a missing or `null` baseline is unknown and MUST NOT lead to a write, and an existing empty target MUST keep its version
- **AND** the condition check and the write MUST be one operation of the channel. A target created or changed by someone else MUST return `version_conflict` without overwriting anything, and a channel without a reliable conditional write MUST return `waiting` without writing; the host MUST NOT substitute a local lock, a re-read before writing or a conflict found afterwards
- **AND** an attachment the user named MUST resolve to one copy with the original's bytes. The copy with the original's file name takes precedence, and remaining ambiguity MUST go back to the author with the candidate paths
- **AND** the input MUST state each attachment's uses, the attachments the document actually references, and whether reference evidence is required. An attachment the user named but the document does not reference MAY be sent and MUST be read back without inventing a reference; an unknown reference set MUST NOT be reported as empty or as covering every attachment
- **AND** the receipt MUST prove the actual remote revision and complete managed-set digest, expected versus read-back document, and the actual remote names and digests of every intended attachment; required reference evidence MUST have actual readback
- **AND** the platform adapter MUST preserve unrelated remote resources and use the same identity and expected remote representation when recovering the operation
- **AND** changes limited to local-only resources or production logs MUST NOT by themselves require additional external writing; a changed intended attachment MUST invalidate the applicability of the old result

#### Scenario: An external write was interrupted or only partly succeeded

- **WHEN** a previous authorized operation is pending, only part of it was confirmed, or its successful receipt cannot be read
- **THEN** the coordinator MUST query the original operation identity and immutable payload with `recover_only: true` before starting another external write and retain valid local results; that query MUST NOT write anything remotely
- **AND** a partial result MUST report each part as `confirmed`, `not_written`, `unknown` or `conflict`; an omitted part MUST be treated as `unknown`, and only confirmation that nothing of the operation was sent MAY clear the pending operation
- **AND** once every earlier part is settled, a still-authorized continuation MUST reuse the same operation ID and be limited to the confirmed unwritten parts in `resume_paths` against `resume_baseline`; confirmed parts MUST NOT be sent again, and a remote change by someone else MUST prevent the continuation
- **AND** when the user only asks to verify the old result or has withdrawn the archive authority, the whole handling MUST make no new external write, including the unwritten parts and a first write of a newer draft, and MUST NOT count as the readback an agreed archive-before-construction order waits for
- **AND** a new authorization or overwrite confirmation MUST NOT discard an operation that still has an `unknown` part
- **AND** an unresolved operation MUST remain pending; an old readback MUST NOT serve as proof of a changed document or attachment
- **AND** recovery MAY read under the original still-valid read authority; a new external write requires current explicit authorization and the applicable remote baseline, and a changed remote version MUST be confirmed by the user before it is overwritten

> **Enforced by:** `specs/lifecycle-hooks-schema.yaml`, `harness/extension-loader.ts`, `harness/scripts/utils/design-extension-action.ts`, `harness/scripts/utils/design-publication.ts`, `harness/scripts/utils/design-delivery-entry.ts`, `harness/harness-runner.ts`, `harness/hooks-dispatcher.ts`, `harness/scripts/check-component-blueprint.ts`, `harness/scripts/utils/initial-design-delivery.ts`, `harness/extension-read.cjs`, `harness/scripts/utils/extension-read.ts`

### Requirement: Local installation is scoped, repeatable, and safe to remove

The `/extension` CLI and materialized adapter entry points MUST provide install, inspect, enable, disable, and uninstall operations, with equivalent natural-language intent reaching the same operation. Install MUST accept a local source manifest or a valid bare Skill, verify the target release can read the needed schema before writing, and import selected resources within the configured path and resolved link boundaries. The host manifest MUST own per-package installation identity, team and binding choices, overrides, and package-relative import fingerprints. Inspect derives lifecycle facts from the current worktree and any in-flight operation or request. First install of a manifest-backed package applies explicit source defaults through enable unless requested to install only. A bare Skill MUST publish only its manual entry at first install, with no extension command invoked or automatic binding declared. Selection updates and manifest writes MUST preserve unrelated declarations and user documents. Reinstallation keeps existing choices and disables newly introduced automatic bindings by default. Failed or interrupted changes MUST be recoverable against the manifest and files.

Preflight MUST validate all declared Skill entries in the manifest and files that would actually apply after import, in-place registration, or bare source reinstallation. A file excluded from import, including package dependencies, npm cache, or a declared local output, MUST fail this check under either import or in-place registration. Bad Skill declarations MUST identify the declaration and available ID and path, then fail before any persistent write. A bare Skill reinstall with a legacy array declaration MUST preserve the current installation and direct the maintainer to uninstall before installing again. Unsupported host binding timings remain per-binding diagnostics.

Install and interrupted replacement recovery MUST check ownership by plugin ID and installation method. The methods are manifest-backed import, in-place registration, and bare Skill. A method change for a registered ID MUST fail before cleanup, staging, recovery, or entry refresh and MUST direct the maintainer to uninstall first. The host's existing `in_place` value and the `bare-skill:<ID>` source marker distinguish the methods.

Operations and inspection MUST match effective in-flight references by plugin ID, narrowed by binding ID for a binding operation. Source provenance in the signed request and the existing effective execution-window and resource-path checks MUST be retained.

#### Scenario: A bare source describes an optional automatic command
- **WHEN** a bare Skill describes an additional capability or contains an install script
- **THEN** install leaves the source untouched and publishes its manual entry without invoking the script
- **AND** the management Skill can propose a named binding with timing, phase, resource, consumer and rationale; a proposed command requires approval of its concrete run, undo, working directory, parameters and outputs before it is written or executed

#### Scenario: A maintainer re-registers an in-place package or updates a bare Skill
- **WHEN** the maintainer edits an in-place package and re-registers it, or provides the same bare Skill from a different directory
- **THEN** the existing install method applies and a bare Skill update preserves its effective installed manifest

#### Scenario: A provider package can be selected at two levels
- **WHEN** the host installs the optional UX package and disables its fill-missing binding
- **THEN** the manual skill and read-upstream binding remain available and reinstallation retains the disabled choice
- **AND** a request with an applicable upstream draft can reuse its evidence while a direct text correction does not trigger design work

#### Scenario: disable applies to new work and uninstall respects prior requests
- **WHEN** the host disables an ability while a request bound to it is still open
- **THEN** new requests omit the target and the prior request can still access its signed inputs and installed resources
- **AND** the command releases its lock and returns the active request IDs and original retry command before the request hands back
- **AND** inspect shows whether use has ended and cleanup remains pending; repeating the same command removes only attributable unchanged, unshared effects and resources, and reports retained content

#### Scenario: A host pulls a new registration source before an author hands back
- **WHEN** a valid request references a binding from the formerly recorded source
- **THEN** disabling that binding reports the in-flight request, and disabling an unrelated binding is allowed
- **AND** after whole-plugin disable, inspect reports the pending request and in-use local resources remain until handback

> **Enforced by:** `harness/scripts/extension.ts`, `harness/scripts/utils/extension-lifecycle.ts`, `harness/scripts/utils/instance-skill-bridge.ts`

### Requirement: Manifest-backed imports can be reinstalled or upgraded from a different directory

For a manifest-backed import, the path in `source` MUST be informational. It MUST remain project-relative for a source inside the project and absolute for a source outside the project. The manager MUST write the supplied source on first install or when committing a version change. It MUST preserve the recorded source while waiting, on rejection, on failure before commitment, and on same-version reinstall including repair of missing files. The selected local directory authorizes that install. Text and JSON receipts for a committed upgrade whose source changes MUST report the previous and new sources and the previous and new versions.

The manager MUST compare version strings for equality. A different version invokes the upgrade path, including a lower version or changed prerelease suffix. The upgrade MUST retain the team enable switch, still-present binding switches and timing overrides, and MUST leave new bindings disabled by default. For equal versions, the manager MUST compare the incoming import fingerprints with the registered fingerprints, including the complete file set. A difference MUST direct the provider to change the version and leave the installation untouched. When the import fingerprints match and an edited installed manifest will be retained, preflight MUST validate Skill entries using that retained manifest. Existing conflict protection applies to files changed by the host.

#### Scenario: A maintainer installs a different version from another directory
- **WHEN** an import installed from A is upgraded from B using the same plugin ID and a different version string
- **THEN** the update keeps the team selection and records B only at commitment, including when the prior `2.0` host manifest records an absolute path on another machine
- **AND** both receipt formats report A, B and both versions

#### Scenario: A second directory provides the same or changed contents at the installed version
- **WHEN** a second directory supplies identical import fingerprints at the installed version
- **THEN** the manager may repair missing managed files, and an already complete installation returns `changed: false` with the host manifest byte-for-byte intact
- **AND** a different file set or content at that version fails and preserves the installation and its source

> **Enforced by:** `harness/scripts/extension.ts`, `harness/scripts/utils/extension-lifecycle.ts`

### Requirement: A staged upgrade can be recovered or cleared according to its commit state

An upgrade MUST be treated as committed when the SHA-256 of the staged `manifest.yaml` equals the registered `files["manifest.yaml"]` fingerprint, regardless of whether a replacement backup remains. Preparation, phase and author delivery, entry materialization, and inspect MUST treat the committed package as an ordinary installation. The next enable, disable, uninstall, or install that passes preflight MUST clear the remaining stage and backup before proceeding with that operation. Install MAY supply any package that meets its ordinary preflight rules.

For an uncommitted upgrade, the manager MUST preflight the incoming package and check installation ownership and host edit conflicts before replacing or discarding a staged package. Without a replacement backup, install of a version different from the installed version MUST replace the stage and proceed through existing upgrade and in-flight checks. The new stage MAY have the same version as the previous stage with different contents. Repeating install after an interrupted stage change MUST be able to continue. With a replacement backup, install MUST verify the incoming ID, version, complete imported file set and contents against the stage before restoring any files. It MUST preserve the stage, backup and installation when the candidate differs. A matching package from another directory MUST be eligible for recovery.

For an uncommitted stage without a replacement backup, installing the same version and import contents as the installed package MUST cancel the upgrade, restore its entries, retain the host selection and recorded source, and restore exited preparation effects when needed. An already disabled plugin MUST stay disabled. Cancellation MAY complete while a request remains active if files and effects are already ready. Repairing files or actually preparing effects MUST honor the applicable occupancy checks. A failed preflight or different content at the installed version MUST preserve the stage, host manifest and installed files.

Disable and uninstall MUST report an uncommitted upgrade with recovery guidance. Before backup, the guidance MUST offer installing another version or the identical installed package. After backup, it MUST request a package identical to the stage. A waiting install receipt MUST give the effective in-flight request IDs and a retry command for the incoming directory.

#### Scenario: The host registration was committed before upgrade artifacts were removed
- **WHEN** the staged manifest fingerprint matches the registered manifest fingerprint and the stage remains with or without its replacement backup
- **THEN** the committed version remains available to consumers and inspect reports its ordinary installation status
- **AND** the next qualifying management operation clears the artifacts and proceeds, including install with a different valid incoming package

#### Scenario: The staged package is no longer available while an author holds the installed version
- **WHEN** the maintainer installs a different version before any replacement backup is written
- **THEN** the manager stages the newly chosen package and reports the active request IDs and its retry command, keeping the installed version and registration until handback
- **AND** retrying the command after handback completes the upgrade and clears the stage

#### Scenario: The installed package is available while a staged upgrade waits
- **WHEN** the maintainer installs the identical installed package before any replacement backup is written and the installed files and effects are ready
- **THEN** the manager clears the stage and restores the original entry points without changing the host manifest, and the active request can still hand back

#### Scenario: Replacement was interrupted and the original source directory disappeared
- **WHEN** replacement was interrupted before commitment and a second directory offers a candidate missing a staged file or otherwise different from the stage
- **THEN** the manager rejects it and preserves the recovery files
- **AND** installing an identical candidate from the second directory resumes the original replacement and records the second source on commitment

> **Enforced by:** `harness/scripts/extension.ts`, `harness/scripts/utils/extension-lifecycle.ts`

### Requirement: Local preparation checks clone readiness before delivery

A plugin MAY declare ordered `activation.steps` with stable IDs, a package-relative working directory, argument arrays, exclusive outputs and a readiness check. Local steps MUST be repeatable and confined to declared package-local artifacts. A request must prepare each affected enabled plugin once under worktree concurrency protection before giving inputs to its consumer. Ready artifacts MUST be reused. Stale or missing local artifacts MUST be rebuilt when ownership is established. Failure MUST withdraw that plugin from the current delivery, preserve unrelated plugins, and permit retry without rewriting the team selection.

#### Scenario: A clone inherits a package upgrade but keeps old local files
- **WHEN** the required artifact is missing or its readiness evidence identifies a different plugin version
- **THEN** the next request replaces the exclusive local artifacts, checks readiness again, and delivers the new version
- **AND** a later request with ready outputs reuses them

#### Scenario: One local generator fails
- **WHEN** the selected plugin's local step fails or its result fails readiness
- **THEN** the affected plugin reports its preparation failure and its outdated material is withheld
- **AND** unrelated enabled plugins continue, and a subsequent request can try the failed plugin again

> **Enforced by:** `harness/scripts/utils/extension-activation.ts`, `harness/scripts/utils/extension-runtime.ts`, `harness/scripts/utils/extension-lifecycle.ts`

### Requirement: Explicit effects can be reversed and deleted clone leftovers can be collected

Shared files, project-level or non-file effects MUST be handled only by authorized management steps with a repeatable undo. Management MUST run steps in order and undo effects in reverse order, preserving user edits and prior deliveries. A version change MUST preflight the new package, stop new use, and exit old effects before replacing managed inputs, preserving the prior team choice. An uncommitted replacement failure MUST attempt to restore the original package; a failed activation after commitment leaves the new version installed and reports the failure.

A stable extension-root Git ignore file MUST distinguish package-local outputs from source, lock files and repository artifacts and retain the applicable ignore rules after a plugin is deleted. A management entry (including inspect) or a formal preparation entry MUST collect an attributable deleted-plugin directory when it contains only managed ignored resources and has no effective in-flight references. A package that remains registered or contains a tracked file, manual material or an effective in-flight reference MUST be preserved and explained. Cleanup preserves existing business deliverables.

An install that passes preflight MUST apply these cleanup rules to the same-ID target directory before deciding whether that directory blocks import. When install removes attributable local leftovers and imports the package, its receipt MUST report the cleanup.

#### Scenario: A teammate pulls a plugin deletion
- **WHEN** the plugin is gone from the host manifest and the clone still contains only that plugin's managed ignored files
- **THEN** Git status remains clean and the next management or preparation entry collects the directory and reports it
- **AND** tracked or unignored content and in-flight references prevent deletion

#### Scenario: The first operation after a pulled deletion is a same-ID install
- **WHEN** a valid incoming package targets an unregistered directory containing only the prior installation's attributable managed ignored files, with no effective in-flight references
- **THEN** install collects the directory, imports the package, and reports the cleanup in its receipt

> **Enforced by:** `harness/scripts/extension.ts`, `harness/scripts/utils/extension-activation.ts`, `harness/scripts/utils/extension-lifecycle.ts`

### Requirement: Host timing selection applies consistently to new consumers

The host MAY store a timing and phase override for a named binding in its 2.0 host installation selection. The loader MUST validate the effective timing, resource and active workflow phase, preserve source defaults and identify incompatible overrides. All consumers MUST receive the effective selection for new requests. Previously signed inputs retain their original authority.

#### Scenario: A phase changes after activation
- **WHEN** an enabled knowledge binding is changed from coding to review with the same valid activation inputs and effects
- **THEN** newly prepared review input receives the same knowledge, newly prepared coding input omits it, and no run or undo command is repeated

#### Scenario: An enabled source changes the binding incompatibly
- **WHEN** the stored host override is incompatible with the new binding resource or current workflow
- **THEN** inspect identifies the affected binding and retains the choice for adjustment, and unrelated valid contributions remain eligible

> **Enforced by:** `harness/extension-loader.ts`, `harness/scripts/utils/extension-lifecycle.ts`, `specs/lifecycle-hooks-schema.yaml`
