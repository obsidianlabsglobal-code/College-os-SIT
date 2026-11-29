# AURA agent registry

| Agent | Status | Purpose and policy |
| --- | --- | --- |
| CLUBVERSE Event Planner v1 | Implemented in deterministic mode | Active student/faculty club officers preview an event and separately confirm creating its private draft. Maximum two recorded tools and zero model calls. |
| Institutional Knowledge Assistant | Planned | Answer from approved, versioned and permission-filtered documents with citations. Requires an approved knowledge corpus. |
| Faculty Workflow Assistant | Planned | Prepare authorized assignment drafts and save via the same academic service used by faculty. Publication requires the existing human workflow. |

The founder's specialized catalog is the expansion roadmap. Version definitions in code and bind each persistent task to the version that prepared it. Extend registry entries with per-agent budgets, timeout, retry policy and evaluations when introducing an actual provider.

## Agent catalog runtime (aura-a, 2026-11-29)

Catalog agents live in `lib/aura/catalog/` and run through one runtime (`runtime.ts`). Each is a registry entry with its permanent ID, plain label, roles, version, typed input, a fixed list of read tools that wrap existing access-checked domain readers, and at most one draft that is saved only after its owner confirms. Screens: `/aura/agents` and `/aura/agents/<agent>`.

- **Reads:** every tool call is recorded (`aura_agent_tool_call`: tool, record count, duration). Each result line names its source and links to the record. The preview is shown only to its owner, in the same workspace, while their membership is active and for 30 minutes; after that the run shows only what ran and what was saved.
- **Writes:** the run waits for confirmation. Confirming locks the run, rechecks membership, expiry and agent version, claims it (`confirming`), then calls the agent's existing domain service, which rechecks the caller's authority. A replay returns the saved record. A failed save returns the run to waiting with nothing recorded. Cancelling saves nothing. The owner can edit the draft's own fields before saving; other fields are rejected. Agents never publish, grade, approve, pay or change access.
- **Model parts:** agents with generated text (`mode: "model"`) call `context.generate` with materials from approved, access-checked records only. Production wiring (`catalogModel()`) returns no model, so these show the deterministic part and say that writing help needs an approved model. Fixture tests check that the model receives only the supplied materials, that citations must name them, and that over-long or uncited text is not shown.
- **Limits:** 60 runs per member and 2,000 per institution per hour, at most 12 tool calls and 1 model call per run. Each run and decision is audited (`aura.agent_answered`, `aura.agent_draft_prepared`, `_confirmed`, `_cancelled`).
- **Retention:** run previews are kept in `aura_agent_run.preview` but hidden after 30 minutes. A clean-up job for old previews is not yet part of lib/retention.ts.
