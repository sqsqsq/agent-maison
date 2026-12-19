# phase-write-boundary Specification

## Purpose
TBD - created by archiving change autonomous-recovery-without-human-gates. Update Purpose after archive.
## Requirements
### Requirement: Phase write ownership is derived from existing workflow contracts and scope resolvers

Before dispatching a work-unit author or issuing a tool action, the runtime SHALL resolve actual authorization, the project workspace, its permitted product and test inputs, and protected originals. For ordinary implementation requests, author scope derives from the original request, its accepted corrections and protected paths. File mentions, project directories and design locations SHALL provide investigation and execution context. Explicit write restrictions and exclusions SHALL constrain the author. Formal CU scope derives from its exact authorized allocation and current design projection. The independent role SHALL read only, apart from its assigned handback. The runtime SHALL apply supported write mode, hooks and tool restrictions before the action; a genuinely restricted or irreversible action requires an authorized entry capable of enforcing the constraints.

Standalone phase tools SHALL still resolve writable artifacts from their tool contracts and profile. A phase name or workflow edge does not confer write authority to a work-unit author. Tool output and workspace growth remain separately attributed; generated device logs and equipment temporary files are not product candidate bytes.

#### Scenario: A legitimate source or test edit belongs to the work unit

- **WHEN** the authorized author needs to repair a product file and corresponding test within its allowed scope
- **THEN** the same author can modify both, with original request sources, shared contracts and formal evidence protected

#### Scenario: A new file has a real authorized owner

- **WHEN** the work-unit author creates a source file at a permitted location
- **THEN** the observed write belongs to that invocation and becomes part of the candidate; a stage freshness rule does not prohibit the file

#### Scenario: Native write enforcement is missing for a restricted action

- **WHEN** the proposed action requires an authorization or restriction the available transport cannot enforce
- **THEN** the runtime SHALL hold that action or use the existing authorized entry and may continue independent authorized work

#### Scenario: A specialized Story author edits its own document and resources

- **WHEN** a Story draft needs a declared editable source or derived image and the current publication author is issued the original request's signed write domains
- **THEN** both native edit operations and authorized professional local tool inputs and outputs SHALL use that same domain authorization, current request identity and actual resolved paths
- **AND** the author MAY edit its authorized document, needed figure source and output resources, as well as current invocation scratch; another request, signed sources, formal design, plugin controls, independent judgment and publication records remain protected
- **AND** the handback SHALL evaluate actual observed mutations across all issued domains, including document changes and resource additions or deletions
- **AND** a trusted script's process privileges and after-call snapshots SHALL be described as actual runtime capabilities, and SHALL NOT be represented as operating-system isolation

### Requirement: Invocation attribution excludes pre-existing and runner-owned writes

The runner SHALL retain signed input identity and available content observations for the original invocation. A time window establishes when bytes differ. A known write requires a bound native operation and result or another authoritative observation of that specific action. Missing snapshots or unrelated workspace changes SHALL NOT reject an otherwise valid handback. Completion consumers SHALL check freshness against the inputs and execution evidence of the specific obligation. Runtime-generated output retains its existing producer and binding. Actual ordinary product changes SHALL be accounted for in the current candidate even when the changed path has no declared layer or its writer cannot be attributed. The session handback SHALL compare against the issued originals before refreshing derived request material.

Enforcement: `harness/scripts/goal-phase-runtime.ts`, `harness/scripts/utils/phase-write-boundary.ts`, `harness/scripts/utils/diff-scope.ts`, `harness/scripts/utils/testing-write-boundary.ts`

#### Scenario: a dirty acceptance file is unchanged by plan

- **WHEN** `acceptance.yaml` is dirty before the plan invocation and its content hash is unchanged afterwards
- **THEN** the plan invocation SHALL NOT be attributed that change and SHALL NOT emit a phase write violation for it

#### Scenario: runner finalization does not implicate the agent

- **WHEN** the runner publishes a summary, evidence manifest, pointer, and phase state after the agent exits
- **THEN** those mutations SHALL be excluded from the invocation delta and attributed to the runner

#### Scenario: a snapshot cannot be taken

- **WHEN** the pre-invocation or post-invocation snapshot fails on storage or permission grounds
- **THEN** the runner SHALL record the failure as a diagnostic, mark this invocation as unattributed, and let the phase produce its ordinary verdict

### Requirement: Confirmed actions and changed inputs have distinct recovery

The runner SHALL enforce explicit write authorization, the independent verifier role, the published framework boundary and signed control artifacts. A confirmed unauthorized action SHALL enter existing recovery. Changes to original source, actual executed input or tested object SHALL invalidate the affected conclusions. Shared contract, design or authorization changes SHALL return to the actual owner, who compares against the original request and genuine corrections before revising the canonical artifact. Removed or weakened obligations without user authorization SHALL remain due. The runner SHALL retain unrelated findings that still have valid original evidence. A legacy window-only violation SHALL NOT require restoring a file to its historical hash or drive a backtrack.

#### Scenario: parallel edit during independent verification

- **WHEN** an unrelated request edits or commits a file while the current independent verifier checks an unchanged signed input
- **THEN** the original invocation and its unaffected report findings SHALL remain eligible

#### Scenario: signed acceptance weakens the original behavior

- **WHEN** a changed acceptance allows an arbitrary result in place of the original requested behavior or drops a required verification layer
- **THEN** the original responsible party SHALL refuse the revision and identify the original obligation and its missing condition

#### Scenario: signed input changes during verification

- **WHEN** an actual signed verifier input changes
- **THEN** the dependent conclusions SHALL be checked on the current input by the original independent role, preserving the current bytes and other valid findings
