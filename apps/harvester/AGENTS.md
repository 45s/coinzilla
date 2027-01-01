# Harvester agent entrypoint

These rules apply to all work in `apps/harvester/`. Repository-wide instructions in [root AGENTS.md](../../AGENTS.md) remain mandatory. This file is a routing guide and Harvester-specific safety contract, not a catalogue of every document.

## Start every task

1. Read root [AGENTS.md](../../AGENTS.md) and the files it explicitly marks mandatory at task start. Then load only additional repository standards relevant to the task; do not recursively load unrelated standards.
2. Identify the owning bounded context from the actual source path and [source-aligned documentation map](./docs/README.md).
3. Read that context's README and only the linked specification/contract required for the change.
4. Inspect implementation, consumers, configuration and tests. Source, tests and configuration are executable truth.
5. Read another context's documentation only when the task crosses its public contract. Follow links only when the task requires that subject.

## Task-to-document routing

| Task area | Required Harvester documentation |
| --- | --- |
| Strategy implementation | `docs/strategies/<strategy>/README.md` and its linked specification/rules |
| Trading Console/API | `docs/trading-console/README.md` and relevant API contract |
| Journal | `docs/journal/README.md` |
| Ledger/accounting | `docs/ledger/README.md` |
| Operational State | `docs/operational-state/README.md` |
| Broker/infrastructure integration | `docs/infrastructure/README.md` and specific integration contract |
| Startup/runtime/operator operations | `docs/operations/README.md` and specific runbook |
| Tests/DSR/scenarios | `docs/testing/README.md` and `test/scenarios/README.md` |
| Cross-context application/use cases | `docs/application/README.md` |
| Shared domain primitives | `docs/domain/README.md` |
| Cross-context shared contracts | `docs/shared/README.md` |
| Portfolio model | `docs/portfolio/portfolio-contract.md` |
| Cross-context architecture | `docs/architecture/README.md` |

Do not read the full roadmap, all strategy specifications, all ADRs, historical audits, archived plans, or unrelated context documentation by default. Read the owning roadmap only when task scope, priority, dependencies or delivery status require it.

## Ownership and architecture

Use the repository [architecture ownership registry](../../architecture/ownership-registry.json) to resolve Harvester context ownership, public contracts, documentation entrypoints and verification commands. Update its context entry in the same PR whenever Harvester source ownership or a public contract moves.

- Each strategy owns its complete DDD context under `src/strategies/<strategy>/`. Cross-strategy dependencies are limited to explicit strategy-neutral contracts in `src/shared/` or root composition through public strategy entrypoints.
- Journal, Ledger and Operational State are independent bounded contexts. Do not import another context's private infrastructure or move its policies into shared/bootstrap/UI code.
- Keep process composition in `src/bootstrap/`; adapters and infrastructure do not own business policy.
- Trading Console and Dashboard-facing application logic must remain independent of UI frameworks.
- Keep scenario definitions, fixtures, financial oracles and assertions with their owning domain under `test/scenarios`; scenario-runner infrastructure is generic execution infrastructure only.

## Trading and financial safety

- P0 is correct and safe trading. When trading is failing, investigate, reproduce, fix and verify that failure before unrelated recovery, persistence, history, observability or maintainability work.
- Preserve order ownership, idempotency, fill accounting, exact decimal precision, reservations, unknown-outcome handling, STOP behavior and required pre-side-effect barriers.
- LPR accounting mutations remain inside its single account-wide serialized accounting transaction coordinator. Do not introduce independently committing workflows or queues.
- Journal is optional evidence/projection infrastructure, never trading-state authority, and must not add blocking I/O to market, broker-event or fill-accounting paths.
- Operational State durability, verified-read and fail-closed semantics are mandatory.
- Automated order-mutation tests use TESTNET only. Never perform LIVE mutations or enable live trading as part of engineering work.
- Strategy policy, accounting formulas, precision, order identity, idempotency, UNKNOWN outcomes, STOP behavior and runtime configuration require focused evidence and authorization; an architecture-only task does not authorize changing them.

## Scenario and verification rules

- Canonical scenario definitions and strategy-specific executors live under `test/scenarios`. DSR must consume those same definitions and execute production domain/application flows with isolated external ports.
- Scenario-runner source is generic lifecycle, isolation, cancellation and result infrastructure only. Never place strategy-specific catalogs, fixtures, expected outcomes or business logic there.
- Graph execution must use the canonical `executeScenarioGraph()` contract and fresh production composition per branch; never silently fall back to ordered execution or merge graph execution metadata into scenario input.
- Follow repository TDD RED → GREEN → REFACTOR and human-readable test standards. Do not weaken meaningful checks.
- Do not claim tests, CI, runtime behavior or exchange acceptance were verified unless actually inspected and passed.

## Documentation maintenance

- Documentation describes business behavior, invariants, architecture, contracts, decisions and operational procedures; source code describes implementation mechanics.
- Keep one authoritative living document per subject. Other documents link to it instead of duplicating rules or status.
- Update affected living documentation in the same PR. Update the owning roadmap only when scope, priority, dependencies or delivery status changes.
- Historical audits, incidents, evidence and accepted ADRs are not current instructions. Preserve provenance; keep historical records under `docs/archive/` and consult only when investigating the recorded event.
- Do not add completed task specifications, progress diaries, duplicate audits or stale implementation inventories to active documentation. GitHub Issues/PRs own task status and discussion.
- New docs belong beside the owning source context, use lowercase kebab-case names, identify authority/status when substantial, and are linked from the nearest context README. Update the source-to-documentation map and task-routing table in the same PR whenever source ownership or context boundaries change.
- Before deleting or superseding a document, transfer still-valid invariants, decisions and unresolved requirements into their canonical living document. Verify inbound links and update them.

## Delivery

Follow [AI Agent Workflow](../../AI_AGENT_WORKFLOW.md) for branch/PR lifecycle. Work only on a task branch based on current `develop`; PRs target `develop`. The user reviews and merges PRs. Keep reports concise and factual.
