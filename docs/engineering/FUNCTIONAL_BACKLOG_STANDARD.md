# Functional backlog standard

**Status:** Mandatory for all GitHub functional master issues maintained by repository contributors and AI agents.

This standard defines the required structure, item-level status vocabulary, evidence rules and maintenance lifecycle for functional master issues. It complements [Domain Ownership](DOMAIN_OWNERSHIP.md) and the [mandatory AI-agent workflow](../../AI_AGENT_WORKFLOW.md). A master issue is the current, actionable inventory for one bounded context or independently owned functional workstream—not a replacement for source code, tests, historical issues or detailed specifications.

## 1. When to use a functional master issue

- Maintain one open functional master issue for each bounded context or independently owned functional workstream.
- Search existing open issues before creating a master. Reuse the existing owner issue and add related defects, gaps and follow-ups there.
- Create another master only when the work has a genuinely distinct owner or is independently deliverable with a separate lifecycle. Explain the separation and link the related masters.
- Link implementation issues, historical issues, PRs, incidents, specifications and cross-domain requests from the owning master. Do not create a child issue for every symptom, file, phase, test or checklist item.
- The master issue must remain useful as a standalone description of what the capability does, what is proven, what remains and what blocks progress.

## 2. Required master-issue structure

Use the following sections, adapting labels only when the same information remains clear:

1. **Purpose and observable outcome** — what the workstream owns, what users/consumers should observe and what is explicitly outside its scope.
2. **Ownership and boundaries** — owning bounded context, accountable owner, affected consumers, public contracts and links to [Domain Ownership](DOMAIN_OWNERSHIP.md). Identify cross-domain provider/consumer responsibilities.
3. **Current state** — concise overall state, last evidence refresh, and links to the current implementation PR/branch when work is active.
4. **Functional inventory** — grouped by capability, lifecycle or scenario. Each independently verifiable behavior/gap has its own checklist item and status.
5. **Acceptance criteria** — observable completion conditions for the master and any independently deliverable capability.
6. **Dependencies and blockers** — dependency, owning issue/domain, exact blocking condition, and the action needed to unblock it.
7. **Historical evidence** — links to relevant closed issues, merged PRs, incidents, decisions and prior audits, with a short note explaining their disposition.
8. **Verification evidence** — source paths, named tests/scenarios, CI workflow/run links and exact commit SHA where applicable.

Do not turn the master into a chronological activity log. Keep its body as the current truth; use comments for dated checkpoints, decisions and material history.

## 3. Item-level status vocabulary

Every inventory item MUST use exactly one of these statuses. Use the literal labels in bold or code formatting so they are searchable and unambiguous.

| Status | Meaning | Required treatment |
| --- | --- | --- |
| `DONE` | The stated observable behavior is implemented and its required verification has passed. | Check the item. Link implementation and passing evidence, including exact commit/CI run where relevant. |
| `TODO` | The behavior or required work is known to be outstanding and is not currently blocked by a named external dependency. | Leave unchecked. State the missing outcome and concrete acceptance criteria. |
| `VERIFY` | Implementation or a historical completion claim exists, but current evidence is insufficient, stale, contradictory or not yet inspected. | Leave unchecked. State exactly what must be inspected or rerun and what evidence would resolve it. |
| `BLOCKED` | Work cannot proceed until a specific dependency, decision, access or external condition is resolved. | Leave unchecked. Link the blocker and name its owner and unblock condition. Continue independent work. |

Do not use a status as a priority label. Priority/severity may be recorded separately. Do not use vague alternatives such as "in progress", "probably done", "mostly complete", "pending review" or "unknown" for inventory items; map the actual state to one of the four statuses and explain the nuance in the item.

A section or master-level roll-up may summarize counts, but it MUST NOT replace item-level statuses. An overall master can contain a mixture of DONE, TODO, VERIFY and BLOCKED items.

## 4. Checklist item requirements

Each item must describe one observable behavior, invariant, contract, lifecycle transition, failure mode or verification gap. Avoid bundling unrelated work into one checkbox.

Use this shape:

```markdown
- [ ] **TODO** — [Observable behavior or gap].
  - **Acceptance:** [What must be true when complete].
  - **Evidence:** [Relevant source/test/incident/PR, or "not yet established"].
  - **Verification:** [Named test, scenario, CI check or manual evidence required].
  - **Dependencies:** [Link and owner, or "None"].
```

For DONE items, check the box and include the proof. For VERIFY items, name the uncertainty and the specific evidence needed. For BLOCKED items, identify the blocker, its owner and the exact condition for resuming. Keep descriptions concise, but specific enough that an agent can act without rediscovering the issue from scratch.

Group items by functional capability or lifecycle, not by file, developer, PR, implementation phase or symptom. Split an item when it has independently verifiable outcomes or distinct ownership.

## 5. Evidence and completion rules

- **DONE requires proof.** Link to the implemented source/contract and relevant passing test or scenario. For CI-dependent claims, include the workflow/run and exact commit SHA. A merged PR alone is not proof that the required behavior or validation passed.
- **TODO requires a real gap.** Base it on current source, tests, observed behavior, an accepted requirement or a clearly documented missing capability—not solely on an old audit or stale issue text.
- **VERIFY preserves uncertainty.** Do not convert an old completion claim into DONE until current implementation and verification evidence have been inspected. Do not convert it to TODO unless the current evidence demonstrates missing behavior.
- **BLOCKED requires a named dependency.** "Needs investigation", "complex" or "waiting" without a concrete owner and unblock condition is not a valid blocker.
- Distinguish implemented behavior from tested behavior, and tested behavior from production/runtime observation. State which level the evidence supports.
- Preserve contradictory evidence and unresolved incident outcomes. Record the discrepancy and use VERIFY until reconciled; never erase evidence to make the inventory look cleaner.
- Link exact historical records rather than copying large reports. Explain whether each record is completed, superseded, partially addressed or still relevant.

## 6. Maintenance lifecycle

Update the master issue in the same task/PR when implementation, tests, scope, ownership, acceptance criteria, dependencies or verification materially change.

Before closing a child issue:
1. Move every still-relevant behavior/gap into the owning master as a distinct item.
2. Link the child issue and its PR/commits.
3. Record whether the child was completed, superseded, split or closed as duplicate.
4. Preserve any unresolved or unverified part as TODO, VERIFY or BLOCKED.
5. Close the child only when its disposition is explicit and no actionable scope is lost.

When a PR changes an inventory item, update its status only after inspecting the exact resulting source and required verification. Do not mark an item DONE because code was written, a PR was opened, a check was merely queued, or a historical issue was closed. If a check is pending or evidence is incomplete, use VERIFY.

Keep the master readable: remove obsolete duplicated prose, not historical links or unresolved facts. Prefer short functional groups, explicit checklists and direct evidence links over a wall of narrative.

## 7. Agent completion checklist

Before handing off or completing work tracked by a master issue, verify:

- [ ] The correct functional owner and master issue are linked.
- [ ] Every affected inventory item has an accurate status and observable acceptance criteria.
- [ ] DONE items have current source and verification evidence.
- [ ] TODO items describe concrete remaining behavior, not stale assumptions.
- [ ] VERIFY items state the exact missing or contradictory proof.
- [ ] BLOCKED items link a named owner and an actionable unblock condition.
- [ ] Related historical issues, PRs, incidents and decisions remain linked with clear dispositions.
- [ ] Cross-domain work identifies provider and consumer ownership and links the request.
- [ ] The issue body reflects current truth; significant chronology is in comments.
- [ ] The PR links the owning master and records exact verification status.

