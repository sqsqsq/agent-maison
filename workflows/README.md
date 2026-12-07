# Workflows (`framework/workflows/`)

Workflow YAML files describe which **harness phases** exist and their **dependency DAG**
(`requires`). The harness runner resolves `active_workflow` (see `framework.config.json`)
to a file named `<active_workflow>.workflow.yaml` in this directory.

## Default

- **`obligation-driven.workflow.yaml`** — default catalog of independent harness operations. The [project entry](../docs/operations/project-entry.md) applies the original request's scope and authorization. Especially simple requests use direct editing and applicable checks. A request entering design receives a machine-readable blueprint and an eight-section document derived from the same revision. A single deliverable uses its request identity. Each admitted CU uses its own identity and the same construction loop. Independent checks are selected for the current candidate using the original acceptance expectations.
- **`spec-driven.workflow.yaml`** — historical definition used when interpreting old records and explicit phase checks:
  global `init` / `catalog` / `glossary` / `docs`, then feature phases
  `spec` → `plan` → `coding` → `review` & `ut` (both depend on `coding`) → `testing` (depends on `ut`).
  Legacy phase ids `prd` / `design` remain readable aliases (see [MIGRATION.md](../MIGRATION.md) §v2.3).

## Forking

1. Copy `obligation-driven.workflow.yaml` to `my-team.workflow.yaml`; preserve the obligation-driven scope contract.
2. Adjust `artifacts[].requires` for inputs required by each check or omit checks disabled by the profile. The original request and the current candidate govern Goal construction and completion.
3. Set `"active_workflow": "my-team"` in instance `framework.config.json`.

Schema: [`framework/specs/workflow-schema.json`](../specs/workflow-schema.json).
