# Release Boundary Specification

## Purpose

Define which AgentMaison repository paths belong to the consumer release artifact
and which paths MUST remain developer-only tooling.
## Requirements
### Requirement: Development tools never enter release zip

The system SHALL exclude all directories listed in `scripts/release-excludes.json`
`excludeRootDirs` from the release zip artifact.

#### Scenario: openspec directory excluded
- **WHEN** `npm run release:pack` is executed
- **THEN** the output zip SHALL NOT contain any path starting with `openspec/`

#### Scenario: IDE dev tool directories excluded
- **WHEN** `npm run release:pack` is executed
- **THEN** the output zip SHALL NOT contain any path starting with `.cursor/`, `.claude/`, or `.codex/`

> **Enforced by:** `scripts/release-excludes.json`, `scripts/verify-release-pack.mjs`, `.npmignore`

### Requirement: Release content directories are included

The system SHALL include the directories listed in `AGENTS.md` as release content
(`skills/`, `specs/`, `harness/`, `profiles/`, `agents/`, `workflows/`, `templates/`, `docs/`)
in the release zip artifact.

#### Scenario: Core framework directories present
- **WHEN** `npm run release:pack` is executed
- **THEN** the output zip SHALL contain `skills/`, `specs/`, `harness/`, and `workflows/`

> **Enforced by:** `scripts/pack-release.mjs`, `AGENTS.md`

### Requirement: Release verify gate blocks excluded paths

The system MUST fail release verification when any excluded root directory appears
in the staged zip contents.

#### Scenario: Verify catches openspec leak
- **WHEN** `npm run release:verify` is executed
- **THEN** the verification script MUST assert that `openspec` is absent from the zip

> **Enforced by:** `scripts/verify-release-pack.mjs`, root `package.json` script `release:verify`

### Requirement: Vendor handover documents never enter the consumer release

`docs/vendor/**` holds requirement and handover material exchanged with external vendors during development. It SHALL NOT be shipped in the consumer release artifact, and its exclusion SHALL be declared in `scripts/release-excludes.json` so the packer, the release verify gate, and `.npmignore` share one source of truth. Excluding it at runtime — by ignoring it in an integrity or freshness check while it still ships — SHALL NOT be used as a substitute, because that leaves the same mismatch for the next mechanism to trip over.

Enforcement: `scripts/release-excludes.json`, `scripts/pack-release.mjs`, `scripts/verify-release-pack.mjs`

#### Scenario: vendor requirement documents are absent from the zip

- **WHEN** `npm run release:pack` is executed
- **THEN** the output zip SHALL NOT contain any path starting with `docs/vendor/`

#### Scenario: the rest of docs still ships

- **WHEN** `npm run release:pack` is executed
- **THEN** consumer-facing documentation under `docs/` outside `docs/vendor/` SHALL still be present

### Requirement: Candidate promotion verifies the build's full test evidence

Candidate build SHALL require a clean committed source, run the unfiltered root
`npm test` once, then pack once, verify the zip and run consumer lifecycle smoke
against the same zip. It SHALL then pack and prove the DevKit from the same commit
and bind its zip SHA in the Framework sidecar. Build MUST
verify equal start, end and packaging input identities and coverage of every
released source file. It SHALL bind the passing full run and source identity to
the candidate zip and in-zip manifest in the existing sidecar.

Promotion SHALL verify the original build proof, the candidate and manifest
identities, the bound DevKit, consumer golden, and the release plan gate before
replacing both artifacts in `dist/` with the two original zips. A failure at any step of
that replacement MUST leave the previous release and both candidates intact, so the same
candidates can be promoted again. Selected or older daily results and missing or mismatched build evidence
require a new candidate. Promotion MUST NOT run the full test gate. Standalone
`release:all` MUST run the same root test gate once before packing.

#### Scenario: A candidate retains its original passing full proof
- **WHEN** a candidate passes full testing at build, verifies, and passes same-zip consumer smoke and consumer golden
- **THEN** promotion SHALL check the candidate's proof and current release plan gate
- **AND** a failed release plan gate MAY mark the unchanged candidate eligible

#### Scenario: A candidate lacks matching build proof
- **WHEN** the candidate has only daily results, incomplete proof or mismatched source or artifact identities
- **THEN** promotion MUST reject it before moving the original zip and MUST NOT supplement its test results

#### Scenario: The DevKit of a candidate is missing or replaced
- **WHEN** the DevKit zip is absent, its bytes differ from the SHA bound at build, or its sidecar names another version, zip or in-zip manifest
- **THEN** promotion MUST reject the candidate and move neither artifact

#### Scenario: A file is locked halfway through promotion
- **WHEN** replacing any zip or sidecar in `dist/` fails
- **THEN** the four previous files SHALL be put back and both candidates SHALL keep their bytes
- **AND** promotion SHALL succeed with the same candidates once the lock is gone

#### Scenario: Developer test scripts are sanitized
- **WHEN** a consumer artifact is staged
- **THEN** development `test:*`, `candidate:*` and `release:*` scripts MUST be removed
- **AND** consumer `harness/package.json` SHALL keep `npm test` as `check:global`

> **Enforced by:** `scripts/release-build.mjs`, `scripts/candidate-release.mjs`, `scripts/release-all.mjs`, `scripts/release-pack-rules.mjs`, `scripts/tests/release-build.unit.mjs`, `scripts/tests/candidate-gates.unit.mjs`

### Requirement: The DevKit is selected from committed inputs

The official release SHALL produce `framework-<version>.zip` and
`framework-devkit-<version>.zip` from one clean commit, each with its own in-zip
identity manifest and sidecar. `scripts/pack-devkit.mjs` SHALL positively select the
DevKit from files tracked in the Git index while the index equals `HEAD`, and SHALL
export their bytes from the index. The artifact name and identities SHALL take the
version from that export. Personal ignore rules, untracked files, unstaged edits and
working-tree line endings MUST NOT change its contents, and packing MUST NOT remove
anything already in the output directory except the artifact it replaces. The DevKit guide, its identity
files, tests and plugins MUST NOT enter the consumer zip.

#### Scenario: The official working copy is not pristine
- **WHEN** a personal ignore rule matches a tracked fixture, an untracked draft exists and a text file is checked out with CRLF
- **THEN** the DevKit SHALL contain exactly the committed selection, with LF text and binary logs byte for byte

#### Scenario: The committed inputs cannot make a complete DevKit
- **WHEN** staged changes are uncommitted, a required input is not tracked, or the repository's own `.gitignore` matches a selected file
- **THEN** packing MUST stop, name the files and leave no artifact

> **Enforced by:** `scripts/pack-devkit.mjs`, `scripts/release-excludes.json`, `scripts/verify-release-pack.mjs`, `scripts/tests/devkit.unit.mjs`

### Requirement: The DevKit is proven by acting as a downstream

Before either artifact reaches `dist/`, the release SHALL use only the DevKit zip in a
fresh ordinary Git repository: run the commands printed in `DEVKIT.md` unchanged, only
assigning the variables it documents, clone the result, add a sample platform and plugin,
run that platform's tests and run the packaged build once. The built Framework MUST equal the official one byte for byte apart from the
added platform's runtime files, and MUST name the downstream commit. It SHALL then be
deployed, initialized and compiled in a project whose global check reports no failure,
and where one plugin is upgraded alone.

#### Scenario: One of the two artifacts fails
- **WHEN** consumer smoke or the DevKit proof fails
- **THEN** neither artifact SHALL be written to `dist/`

#### Scenario: The release runs where Windows PowerShell does not exist
- **WHEN** the proof or the root tests run on another system
- **THEN** the proof SHALL take the same steps with that system's commands and report that the printed commands were not executed
- **AND** the missing PowerShell MUST NOT fail the root tests

#### Scenario: Only a plugin changes
- **WHEN** a plugin is upgraded with a new version in the prepared project
- **THEN** user files, the other plugin and its switches, and every Framework byte SHALL stay the same
- **AND** changed content under the same plugin version MUST be rejected

> **Enforced by:** `scripts/verify-devkit.mjs`, `scripts/release-all.mjs`, `scripts/candidate-release.mjs`, `scripts/tests/candidate-gates.unit.mjs`

### Requirement: The DevKit guide acts only on what its reader states

`DEVKIT.md` SHALL be the only downstream manual. Its commands MUST NOT contain a default
drive, a sample value or a placeholder: the reader assigns a few variables from what was
stated or from the actual files, while versions, tags, own profiles and the upgrade
directory SHALL be read from the manifests and the repository. Each command block SHALL be
preceded by what it writes, SHALL finish its checks before its first write, and MUST NOT
push. A question about versions or impact SHALL NOT count as permission to run one.

#### Scenario: A variable is missing
- **WHEN** a block runs before its variables are assigned
- **THEN** it MUST stop without touching the current directory or the repository around it

#### Scenario: The first import targets something in use
- **WHEN** the target is a directory with content, lies inside another repository, or is a repository holding anything beyond README, LICENSE, `.gitignore` and `.gitattributes`
- **THEN** the import MUST stop, name that content and leave the decision to the reader, with no file, commit or tag written

#### Scenario: The first import targets an existing empty repository
- **WHEN** the repository holds at most those initial files
- **THEN** the import SHALL NOT initialize it again and SHALL commit only `devkit/`, with other staged and unstaged changes left as they were

> **Enforced by:** `scripts/devkit-guide.md`, `scripts/tests/devkit.unit.mjs`

#### Scenario: A downstream prepares dependencies in a clean working copy
- **WHEN** the downstream follows `DEVKIT.md` to install the root and Harness dependencies
- **THEN** Harness dependencies SHALL be installed from the Harness directory without installing the parent project or rewriting either package manifest
- **AND** the guide SHALL provide the dependency setup and CLI self-check for offline Hylyre tests using a selected Python environment and the bundled source

### Requirement: A downstream replaces its upstream baseline as a whole

`DEVKIT.md` SHALL tell downstreams to leave official files unmodified, and to resolve a
gap in their own profile or raise it upstream without internal details. The documented
upgrade SHALL first check the received zip, unsaved work, official files modified since
their import and a profile of the same name without changing anything. Own profiles are
those the current DevKit manifest does not list. The upgrade SHALL then assemble the new
baseline in a separate working directory: remove the old official files, unpack the new
DevKit and leave every own profile in place. The downstream's main line SHALL only
fast-forward to the commit that was verified there, and the baseline tag SHALL follow it.
A failed step SHALL leave the working directory in place for repair, without a suggested
forced cleanup. The upgrade MUST NOT merge files or keep an upgrade ledger, and
the steps SHALL be repeatable for every later baseline. The first official file a
downstream forgot to commit SHALL be named by its own next build instead of by a
colleague's clone.

#### Scenario: A new baseline adds and removes official files
- **WHEN** the commands in `DEVKIT.md` replace one baseline by the next
- **THEN** removed official files SHALL disappear, new ones SHALL be present, and own profiles, plugins and local artifacts SHALL keep their bytes
- **AND** the original directory SHALL stay on the old baseline until the upgrade is merged

#### Scenario: The main line advances or work is left uncommitted during verification
- **WHEN** the main line has a commit the verified one lacks, or the new directory holds uncommitted work
- **THEN** the documented commands MUST stop with that work intact and no baseline tag
- **AND** they SHALL complete unchanged once the main line is integrated there, or the work is committed, and verified again

#### Scenario: The new baseline ships a profile with the same name
- **WHEN** the new DevKit contains a profile with the name of an own profile
- **THEN** the checks SHALL name it and stop before anything changes, and the guide SHALL tell the reader to keep both and not rename the profile

#### Scenario: A new member upgrades from a clone without baseline tags
- **WHEN** the clone has the full history
- **THEN** the upgrade SHALL find the import in that history and check official files against it
- **AND** a shallow clone MUST be refused with the command that completes it

> **Enforced by:** `scripts/devkit-guide.md`, `scripts/release-build.mjs`, `scripts/tests/devkit.unit.mjs`, `scripts/tests/release-build.unit.mjs`
