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

#### Scenario: A deliverable author edits its own document and resources

- **WHEN** an accompanying deliverable needs a declared editable source or derived resource and the current publication author is issued the original request's signed write domains
- **THEN** both native edit operations and authorized professional local tool inputs and outputs SHALL use that same domain authorization, current request identity and actual resolved paths
- **AND** the author MAY edit its authorized document, needed editing sources and output resources, as well as current invocation scratch; another request, signed sources, formal design, plugin controls, independent judgment and publication records remain protected
- **AND** the handback SHALL evaluate actual observed mutations across all issued domains, including document changes and resource additions or deletions
- **AND** a trusted script's process privileges and after-call snapshots SHALL be described as actual runtime capabilities, and SHALL NOT be represented as operating-system isolation

### Requirement: Project structure locates source without granting writes

Packages and source directories SHALL come from one reading of the current project: the platform's build declaration first, then a module card, then a directory of the legacy layered layout. A weaker record MAY select one of the known places and SHALL NOT move one. Module name, location, entry file and logical layer are separate facts; none SHALL stand in for another. A layer name, module card or contract that only the working tree states SHALL NOT by itself turn a directory into product source. Build inputs take part in the candidate and its evidence and SHALL NOT thereby become writable.

When the original request states a Scope, product and test writers alike SHALL stay inside the packages it names, and a unit test the request lists by path is no exception. What a Scope writes about modules SHALL hold even when the declaration is incomplete: a positive list that is blank or cannot be read opens nothing, and exclusions written on their own still close those packages and any package nested in them. A name without exactly one established place, or a declaration that cannot be read, SHALL hold the dispatch and state what is missing; it SHALL NOT widen to other directories. A Scope that writes neither list limits nothing.

Knowing which phase produces a file covers every package and SHALL NOT by itself grant a write.

A project that states no package at all SHALL be read as flat: `src`, `app` and the source files at its root are its source, and a directory below them SHALL NOT be taken for a module. Source the author was allowed to change SHALL count in the candidate wherever it lies, and a project that does not say where its source is SHALL have every source file counted. Neither SHALL open a write.

Enforcement: `harness/scripts/utils/project-structure.ts`, `harness/scripts/utils/diff-scope.ts`, `harness/scripts/utils/repair-responsibility.ts`, `harness/scripts/utils/request-execution-inputs.ts`, `harness/scripts/utils/work-unit-completion.ts`, `harness/scripts/goal-phase-runtime.ts`

#### Scenario: Packages share one directory

- **WHEN** the original Scope names only `Pay`, which the build declares at `packages/pay`, and another package under `packages/` takes part in the same build
- **THEN** the author SHALL be able to write `packages/pay` only, and a change to the other package SHALL still invalidate compile evidence and the candidate

#### Scenario: The authorized file lies outside the known source

- **WHEN** the original request opens only `tools/run.js` in a project whose source is `src`, the author changes it, and it changes again after verification
- **THEN** the earlier conclusion SHALL NOT hold for the new candidate, and a file beside it SHALL stay closed to the author

#### Scenario: Only exclusions are written

- **WHEN** the original Scope writes `out_of_scope_modules: [Secrets]` and no positive list
- **THEN** the source and unit tests of `Secrets` SHALL NOT be writable, and every other package SHALL keep the authority it had

#### Scenario: The positive list is blank

- **WHEN** the original Scope writes `in_scope_modules: []` beside its exclusions
- **THEN** no package SHALL be writable and no author SHALL be dispatched

#### Scenario: A Scope names no single place

- **WHEN** a named module is missing, has two places, or the Scope declaration cannot be read
- **THEN** no author SHALL be dispatched, and the reason SHALL name the module and the places found

#### Scenario: A record appears only in the working tree

- **WHEN** an uncommitted layer name or module card claims a directory that neither the build declaration nor existing source supports
- **THEN** the directory SHALL NOT be treated as product source, and a diagnostic SHALL name the record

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
