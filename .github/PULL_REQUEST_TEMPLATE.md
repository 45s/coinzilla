<!--
PR title format (required):
  <type>(<app-or-package>): <specific change and outcome>

Use feat for new behavior, fix for bug/safety corrections, and docs for documentation-only changes.
Scope is the owning app/package directory (for example, harvester, brokers, utils); use repo only
for genuinely repository-wide work. Start with an action verb and describe the actual functionality.
Avoid vague phase labels ("begin Step 8", "build foundation") and issue-number-only titles.
Examples:
  feat(harvester): add transport-independent operator pause controls
  fix(harvester): preserve reasons when order submission is deferred
  docs(harvester): explain volatility protection thresholds with examples
-->

## Summary

<!-- What changed and why? -->

## Roadmap and invariants

- **Roadmap ID(s):** <!-- e.g. FR-017; use N/A only when no roadmap item applies, and explain why. -->
- **Invariant(s) protected:** <!-- State the concrete correctness/safety invariant(s), or explain why none apply. -->

## Acceptance criteria

- [ ] <!-- State observable acceptance criteria for this PR. -->

## Architecture ownership and functional traceability

- **Owning workspace/context(s):** <!-- Use IDs from architecture/ownership-registry.json. -->
- **Source and public contract:** <!-- Identify the owned source root and supported public contract. -->
- **Functional requirement → executable test:** <!-- Link the requirement and named behavior test(s); N/A only for non-functional changes. -->
- **Architecture verification:** <!-- List the boundary/registry checks and any explicit documented exception. -->
- **Change-aware documentation impact:** <!-- State which living contract changed, or why behavior is unchanged. -->

## Standards compliance

- [ ] Consulted applicable repository/domain instructions and engineering standards.
- [ ] Inspected existing implementation, consumers, tests and configuration; no policy was bypassed or weakened.
- **Applicable standards:** <!-- List canonical documents or N/A with reason. -->
- **Exceptions/conflicts:** <!-- None, or link the documented decision/blocker. -->

## Verification

- [ ] Added or updated tests for behavior changes and relevant edge cases, or explained why tests are not applicable.
- [ ] Ran the relevant package tests.
- [ ] Ran applicable workspace/repository checks when feasible.
- **Commands and results:** <!-- List exact commands and pass/fail/not-run status. -->
- **CI:** <!-- Link checks and identify the exact PR head SHA they validated; list each required context as passed/failed/pending/skipped. Never infer success from a workflow being present. -->
- **Not run / blocked:** <!-- Name every relevant check not executed and why. -->
- [ ] Reviewed naming, side effects, mutation, duplication, cohesion, and complexity against [ENGINEERING_STANDARDS.md](../ENGINEERING_STANDARDS.md).
- [ ] No secrets, credentials, unrelated changes, or weakened tests are included.
- [ ] Documentation impact is assessed and recorded below; update affected living docs and indexes in this PR, or explain why no update is warranted.
- [ ] Historical evidence and provenance are preserved; no superseded/archived document is left without a successor/disposition.

## Documentation impact

- **Updated documentation/indexes:** <!-- List paths, or N/A with reason. -->
- **Canonical source of truth:** <!-- Identify the authoritative document(s) affected. -->
- **Historical evidence / migration:** <!-- State how evidence, links and provenance are preserved, or N/A. -->

## Task continuity and commit quality

- **Tracking issue:** <!-- Link the live task contract and acceptance criteria. -->
- **Commit sequence:** <!-- Summarize the meaningful test/implementation/docs increments; no unrelated or opaque bulk commit. -->
- **Current checkpoint:** <!-- What is complete, what remains, and the next action? -->
- [ ] The tracking issue and PR accurately reflect current scope, decisions, blockers, and verification. Add a handoff checkpoint when work is paused or ownership changes; no Preflight evidence comment is required.
- **Latest issue checkpoint:** <!-- Link the meaningful finding/decision/handoff comment, or state that the current issue description is up to date and no separate event comment is needed. -->
- **Handoff readiness:** <!-- Can another agent resume from this issue, PR, branch and canonical docs alone? Link the latest checkpoint comment. -->
- **Known blockers / decisions:** <!-- State evidence and safe boundaries, or None. -->

## Completion report

- **Final source commit:** <!-- Exact 40-character PR head SHA; CI validates this value. -->

- **Implementation:** <!-- Concise summary and affected files. -->
- **Risks / known limitations:** <!-- Include any remaining work or "None". -->

## Design notes

<!-- Mention important trade-offs, architectural decisions, or deviations from the standards. Use "None" if not applicable. -->

## Risks / follow-up

<!-- Known limitations, migration risks, or follow-up work. Use "None" if not applicable. -->

## Workflow and ownership

- [ ] I read `AI_AGENT_WORKFLOW.md` and the owning domain's `AGENTS.md`.
- [ ] This PR changes only the owning domain, or explicitly coordinates every affected domain.
- [ ] **Target is correct:** task PR = `<task-branch> → develop`; final release PR = `develop → main`. No task PR may target `main`.
- [ ] The PR branch contains the latest target branch and CI passed on the exact head SHA.
- [ ] Relevant domain roadmap and documentation are updated.
- [ ] Any cross-domain request or dependency is linked below.

**Domain:**

**Roadmap item / issue:**

**Cross-domain dependencies:**
