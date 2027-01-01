# Harvester documentation

This directory mirrors the ownership boundaries in `src/`. It is a task-routing system, not a chronological archive or a second implementation manual.

## How to use this documentation

1. Identify the owning source context.
2. Open only that context's README.
3. Read the linked specification or contract required for the change.
4. Load cross-context documents only when the task crosses the documented public boundary.
5. Treat source, tests and configuration as executable truth.

Do not recursively read this directory. For cross-context work, read each owning context's entrypoint and only the shared contracts crossed by the change. Historical material under `archive/` is excluded from normal task discovery and is consulted only for investigations that need specific evidence.

## Source-aligned map

| Source ownership | Documentation | Read when |
| --- | --- | --- |
| `src/strategies/coin-grabber/conservative` | [Conservative](strategies/conservative/README.md) | Conservative policy, lifecycle, accounting or scenarios |
| `src/strategies/coin-grabber/aggressive` | [Aggressive](strategies/aggressive/README.md) | Aggressive policy or lifecycle |
| `src/strategies/legacy-position-reducer` | [LPR](strategies/lpr/README.md) | LPR behavior, accounting or STOP |
| `src/strategies/grid` | [Grid](strategies/grid/README.md) | Grid strategy |
| `src/domain` | [Shared domain model](domain/README.md) | Strategy-neutral domain primitives and vocabulary |
| `src/domain/portfolio` | [Portfolio](portfolio/portfolio-contract.md) | Shared Portfolio contract |
| `src/shared` | [Shared contracts](shared/README.md) | Cross-context and strategy-neutral contracts |
| `src/application` and `src/use-cases` | [Cross-context application](application/README.md) | Process-level orchestration and use cases |
| `src/application/operator` | [Operator control](operator-control/README.md) | Operator-facing application contract and safety controls |
| `src/application/scenario-runner` | [Testing](testing/README.md) | Scenario execution infrastructure |
| `src/application/logging` | [Observability](observability/logging.md) | Application logging and diagnostic contracts |
| `src/application/providers` | [Infrastructure](infrastructure/README.md) | Provider identity, routing and lifecycle contracts |
| `src/trading-console` | [Trading Console](trading-console/README.md) | Console, history API and user-facing backend contracts |
| `src/journal` | [Journal](journal/README.md) | Journal evidence and projection |
| `src/ledger` | [Ledger](ledger/README.md) | Accounting ledger and persistence |
| `src/operational-state` | [Operational State](operational-state/README.md) | Durable operational facts and verified reads |
| `src/infrastructure` | [Infrastructure](infrastructure/README.md) | Broker, provider, adapter and infrastructure contracts |
| `src/bootstrap` | [Architecture](architecture/README.md) and [Operations](operations/README.md) | Process composition, startup and shutdown |
| Cross-context tests / DSR | [Testing](testing/README.md) | Scenario ownership, test contracts and reliability inventory |
| Cross-cutting runtime operations | [Operations](operations/README.md) | TESTNET, operator controls, diagnostics and runbooks |
| `src/persistence` | [Persistence](persistence/README.md) | Persistence architecture and integration boundaries |
| `src/youtube-manager` | [YouTube Manager](integrations/youtube-manager.md) | Optional YouTube integration |

## Cross-cutting rules

- [Harvester agent instructions](../AGENTS.md) define mandatory task routing and safety boundaries.
- [Trading First](operations/trading-first.md) is the authority for trading priority and safety.
- [Architecture](architecture/README.md) is the entry point for cross-context boundaries and accepted decisions.
- [Testing](testing/README.md) defines scenario and reliability-test discovery.
- [Operations](operations/README.md) routes to operational procedures.

## Documentation lifecycle

- Active specifications, contracts and runbooks live beside their owning context.
- Accepted ADRs remain in `architecture/decisions/`; consult only when a task touches the decision.
- Historical audits, incident reports, old plans and completed task records live under `archive/`. They are not task prerequisites.
- GitHub Issues and PRs own current task state. Do not create or retain active docs that duplicate completed task histories.
- Every living document has one owner and one canonical location. Update inbound links when moving or superseding a document.
- Preserve historical evidence and its original meaning; move it rather than silently rewriting or deleting it.
