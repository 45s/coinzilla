# Coding-agent entrypoint

Use this file as a short repository map, not a reading checklist.

## Start every task

1. Read [Engineering Standards](ENGINEERING_STANDARDS.md), [AI Agent Workflow](AI_AGENT_WORKFLOW.md), and the [AI Task Compliance Standard](docs/engineering/AI_TASK_COMPLIANCE_STANDARD.md).
2. For non-trivial work, use the GitHub Issue as the task contract. Select the smallest relevant checklist in [Task Workflows](docs/engineering/TASK_WORKFLOWS.md).
3. Read the owning app/package `AGENTS.md` and `ROADMAP.md` only when that domain is affected.
4. Load additional standards and domain documents only when the task touches them or they explicitly apply. Follow canonical links as needed; do not recursively read every linked document.
5. Inspect the actual implementation, callers/consumers, configuration and tests before changing behavior.

## Canonical sources

| Concern | Authority |
| --- | --- |
| Engineering, TDD, security, reliability and documentation impact | [ENGINEERING_STANDARDS.md](ENGINEERING_STANDARDS.md) |
| Task context and applicable standards | [AI Task Compliance Standard](docs/engineering/AI_TASK_COMPLIANCE_STANDARD.md) |
| Branches, commits, PRs, synchronization and handoffs | [AI_AGENT_WORKFLOW.md](AI_AGENT_WORKFLOW.md) |
| Refactoring and code audits | [AI Refactoring and Code Audit Standard](docs/engineering/AI_REFACTORING_AUDIT_STANDARD.md) |
| Documentation lifecycle and evidence preservation | [Documentation Governance](docs/DOCUMENTATION_GOVERNANCE.md) |
| Domain ownership and cross-domain work | [Domain Ownership](docs/engineering/DOMAIN_OWNERSHIP.md) and [Cross-domain Requests](docs/engineering/CROSS_DOMAIN_REQUESTS.md) |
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

- Harvester trading priority and safety: [TRADING_FIRST.md](apps/harvester/docs/TRADING_FIRST.md).
- Bitunix Spot implementation workflow and reference audit: [Brokers AGENTS.md](packages/brokers/AGENTS.md) and [BITUNIX_WORKFLOW.md](packages/brokers/docs/BITUNIX_WORKFLOW.md).

Keep this file limited to repository-wide navigation and invariants. Put detailed rules in their canonical standards and link to them rather than copying them here.

## Agent communication — mandatory

Keep user-facing updates short, concrete and factual. Report decisions, completed work, exact status, blockers and verified results; avoid routine tool narration and unsupported claims.
