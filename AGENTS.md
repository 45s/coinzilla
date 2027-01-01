# Coding-agent entrypoint

Use this file as a short repository map, not a reading checklist.

## Start every task

1. Read [Engineering Standards](ENGINEERING_STANDARDS.md), [AI Agent Workflow](AI_AGENT_WORKFLOW.md), and the [AI Task Compliance Standard](docs/engineering/AI_TASK_COMPLIANCE_STANDARD.md).
2. For non-trivial work, use the GitHub Issue as the task contract. Select the smallest relevant checklist in [Task Workflows](docs/engineering/TASK_WORKFLOWS.md).
3. Read the owning app/package `AGENTS.md`. Read its `ROADMAP.md` only when task scope, priorities, dependencies or delivery status require it.
4. Load additional standards and domain documents only when the task touches them or they explicitly apply. Follow canonical links as needed; do not recursively read every linked document.
5. Inspect the actual implementation, callers/consumers, configuration and tests before changing behavior.

## Architecture ownership registry

For any source, test, documentation or dependency change, identify the owning workspace and bounded context in [`architecture/ownership-registry.json`](architecture/ownership-registry.json). Follow [`architecture/README.md`](architecture/README.md) for registry semantics and updates. Use its source roots, public contracts, documentation entrypoints and verification commands to scope work. The registry is validated in required CI by `pnpm run check:architecture-registry`; update it in the same PR whenever source ownership or a context contract changes. Detailed dependency direction remains governed by the owning architecture tests and standards.

## Canonical sources

| Concern | Authority |
| --- | --- |
| Engineering, TDD, security, reliability and documentation impact | [ENGINEERING_STANDARDS.md](ENGINEERING_STANDARDS.md) |
| Task context and applicable standards | [AI Task Compliance Standard](docs/engineering/AI_TASK_COMPLIANCE_STANDARD.md) |
| Branches, commits, PRs, synchronization and handoffs | [AI_AGENT_WORKFLOW.md](AI_AGENT_WORKFLOW.md) |
| Refactoring and code audits | [AI Refactoring and Code Audit Standard](docs/engineering/AI_REFACTORING_AUDIT_STANDARD.md) |
| Documentation lifecycle and evidence preservation | [Documentation Governance](docs/DOCUMENTATION_GOVERNANCE.md) |
| Domain ownership and cross-domain work | [Domain Ownership](docs/engineering/DOMAIN_OWNERSHIP.md) and [Cross-domain Requests](docs/engineering/CROSS_DOMAIN_REQUESTS.md) |
| Functional master issue structure and statuses | [Functional Backlog Standard](docs/engineering/FUNCTIONAL_BACKLOG_STANDARD.md) |
| Module boundaries and shared helpers | [Modularity Standard](docs/engineering/MODULARITY_STANDARD.md) and [Shared Utilities Policy](docs/engineering/SHARED_UTILITIES_POLICY.md) |
| JavaScript, ESLint and errors | [JavaScript/JSDoc](docs/engineering/JAVASCRIPT_JSDOC_STANDARD.md), [ESLint](docs/engineering/ESLINT_STANDARD.md), [Structured Errors](docs/engineering/structured-error-handling.md) |
| Logging and configuration | [Logging Standard](docs/engineering/LOGGING_OBSERVABILITY_STANDARD.md) and [Configuration Standard](docs/engineering/CONFIGURATION_STANDARD.md) |
| Scenario ownership and DSR execution | [Domain Scenario Testing](docs/testing/DOMAIN_SCENARIO_TESTING.md) and [Harvester scenario contract](apps/harvester/test/scenarios/README.md) |
| Binance environment selection | [ADR-0002](docs/architecture/decisions/ADR-0002-explicit-binance-trading-environment.md) |
| Repository documentation map | [Documentation index](docs/README.md) |

## Non-negotiable constraints

- Task branches start from the latest `develop`; all task PRs target `develop`. Only a release PR from `develop` targets `main`.
- The user reviews and merges PRs. Never merge, enable auto-merge, or bypass branch protection.
- Follow test-first RED → GREEN → REFACTOR for behavior changes. Add regression tests for defects; never weaken meaningful checks to obtain a pass.
- Preserve domain ownership, public contracts, financial precision, trading invariants, and fail-closed safety behavior.
- AI agents MUST follow [Structured Error Handling](docs/engineering/structured-error-handling.md): native `TypeError`/`RangeError` only for generic caller preconditions; use owner-specific `SystemCustomError` subclasses and stable codes for application/domain failures. Automated order-mutation tests use TESTNET only; agents never perform LIVE mutations.
- Treat trading-reliability testing, audits, scenario matrices and proof gaps as first-class work; do not defer them behind implementation priorities. Follow [Engineering Standards](ENGINEERING_STANDARDS.md#trading-reliability-testing-is-first-class-work).
- Keep scenario definitions with their owning domain. Scenario-runner infrastructure stays generic; DSR executes production domain/application flows with deterministic external-boundary simulations.
- Use the public `ensure` API for generic validation. Do not add new `Validator`/`VR` callers or duplicate generic validation helpers.
- Preserve historical audits, incident reports and accepted ADRs as evidence. Update living documentation in the same task PR when behavior or guidance changes.
- Task Preflight, reading attestations and readiness reports are optional tooling, not prerequisites or completion gates.
- Never claim a test, CI check, runtime observation or repository setting was verified unless it was actually inspected and passed.

## Domain-specific entry points

- Harvester trading priority and safety: [TRADING_FIRST.md](apps/harvester/docs/operations/trading-first.md).
- Bitunix Spot implementation workflow and reference audit: [Brokers AGENTS.md](packages/brokers/AGENTS.md) and [BITUNIX_WORKFLOW.md](packages/brokers/docs/BITUNIX_WORKFLOW.md).

Keep this file limited to repository-wide navigation and invariants. Put detailed rules in their canonical standards and link to them rather than copying them here.

## Agent communication — mandatory

Keep user-facing updates short, concrete and factual. Report decisions, completed work, exact status, blockers and verified results; avoid routine tool narration and unsupported claims.

## Functional ownership and issue hygiene — mandatory

Every agent MUST preserve the repository's functional boundaries. Before implementation, identify the single owning bounded context from [Domain Ownership](docs/engineering/DOMAIN_OWNERSHIP.md), then read that owner's instructions and roadmap. A file's current location, a caller's convenience, or a shared technical dependency does not transfer business ownership.

- Keep each behavior, policy, invariant, persistence lifecycle, API contract and test oracle with its owning domain. Shared code is permitted only for genuinely domain-neutral mechanisms or explicitly agreed cross-domain contracts; do not move domain policy into a generic service, bootstrap, adapter, dashboard, broker, or utility merely because multiple consumers call it.
- A cross-domain task MUST name the owner(s), define the consumer/owner contract, and follow [Cross-domain Requests](docs/engineering/CROSS_DOMAIN_REQUESTS.md). The owning domain implements its capability; consumers integrate through supported public contracts or injected ports. No private copies, bypasses, or silent ownership transfers.
- If a task reveals work outside its authorized owner, stop only that out-of-scope change: record/link a request in the owning backlog and continue independent in-scope work. Do not opportunistically edit another domain.
- Keep tests, scenarios, fixtures, financial oracles, docs and roadmaps with the behavior they specify. Generic test/runner infrastructure must not own domain-specific cases or expected outcomes.
- Before creating an issue, search the open functional master backlogs. Add the work to the existing owning master issue unless it is a genuinely independent cross-domain capability or a separately deliverable task. Do not create one issue per symptom, file, phase, test, or implementation step.
- Maintain one functional master issue per bounded context/workstream. Its inventory must state the actual outstanding behavior, evidence, acceptance criteria, dependencies and links to historical issues/PRs. Follow the required item-level `DONE` / `TODO` / `VERIFY` / `BLOCKED` vocabulary and evidence rules in [Functional Backlog Standard](docs/engineering/FUNCTIONAL_BACKLOG_STANDARD.md). Close child issues only when their scope is represented in the master and their disposition is clear; preserve historical evidence and never mark unresolved behavior complete merely to reduce issue count.
- PRs must state the owning backlog and any cross-domain requests. Issue/PR labels or titles do not replace source-level ownership analysis.

These rules apply to every AI agent, coding assistant, human contributor and automation. When source layout, dependency direction, tests or issue ownership contradict the documented boundary, treat that as a defect to resolve explicitly—not as permission to redefine ownership silently.
