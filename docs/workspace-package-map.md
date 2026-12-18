# Workspace package map

This page describes the current `develop` workspace. Package manifests, source trees and local roadmaps are the source of truth.

## Repository areas

| Path | Responsibility |
| --- | --- |
| `apps/` | Runnable applications and their composition/configuration boundaries. |
| `packages/` | Shared, independently owned workspace packages. |
| `.github/workflows/` | CI, deterministic test, coverage, audit and opt-in integration workflows. |
| `docs/` | Repository-wide architecture, contributor and operational guidance. |

## Applications

### `apps/harvester/` — `@coinzilla/harvester`

Event-driven spot-trading application. Owns Conservative strategy workflows, Portfolio/RecoveryLedger state, order lifecycle coordination, startup/shutdown, and composition of Brokers, DB, Event Bus, Indicators, Journal and Notifiers. It consumes canonical Entities and domain-neutral Utils; DB owns persistence mechanics while Harvester owns its repository contracts and business meaning.

- Roadmap: [apps/harvester/ROADMAP.md](../apps/harvester/ROADMAP.md)
- Operational guide: [apps/harvester/README.md](../apps/harvester/README.md)

### `apps/dashboard/` — `@coinzilla/dashboard`

Angular + TypeScript web client for the Coinzilla operational dashboard. The initial Overview screen is demo-only and has no backend or exchange connection. The dashboard must remain a client of authenticated application APIs and must not own trading decisions, direct database access or broker integration.

- README: [Dashboard application guide](../apps/dashboard/README.md)
- Roadmap: [Dashboard roadmap](../apps/dashboard/ROADMAP.md)
- Agent instructions: [Dashboard AGENTS](../apps/dashboard/AGENTS.md)

### `apps/youtube-manager/` — `@coinzilla/youtube-manager`

Isolated local YouTube account manager service. Owns the local Dashboard trust boundary, account ownership, encrypted credential persistence, OAuth transactions, individual draft/submission workflows and YouTube API policy. It consumes shared Google OAuth infrastructure without transferring account or credential ownership to that package.

- README: [YouTube Manager service](../apps/youtube-manager/README.md)
- Roadmap: [YouTube Manager roadmap](../apps/youtube-manager/ROADMAP.md)

## Shared packages

### `packages/brokers/` — `@coinzilla/brokers`

Exchange-facing broker implementations and normalized exchange adapters. Binance uses native WebSocket API and Streams clients; Bitunix is an additive read-only Spot REST broker plus a separately managed read-only WebSocket RPC client. Bitunix is not a Harvester execution provider, and the package does not own application routing.

- Roadmap: [packages/brokers/ROADMAP.md](../packages/brokers/ROADMAP.md)
- Unit tests: `pnpm --filter @coinzilla/brokers test`
- Opt-in integration tests: `pnpm --filter @coinzilla/brokers test:integration`

### `packages/google-services/` — `@coinzilla/google-services`

Reusable Google OAuth 2.0 and Google Sheets API adapters. Consuming applications choose scopes and retain ownership of user identity, OAuth state, credential encryption/storage and business policy.

- README: [Google Services package](../packages/google-services/README.md)
- Roadmap: [Google Services roadmap](../packages/google-services/ROADMAP.md)

### `packages/db/` — `@coinzilla/db`

Provider-neutral database lifecycle and persistence infrastructure. Domain repository contracts belong to their owning application/package; this package owns database adapters and operational mechanics.

- Roadmap: [packages/db/ROADMAP.md](../packages/db/ROADMAP.md)

### `packages/entities/` — `@coinzilla/entities`

Canonical immutable value objects and contracts for assets, markets, money, quantities, balances, orders, fills, commissions, trading rules and broker results.

- Roadmap: [packages/entities/ROADMAP.md](../packages/entities/ROADMAP.md)

### `packages/event-bus/` — `@coinzilla/event-bus`

In-process asynchronous event delivery with bounded fan-out, subscriber isolation, diagnostics and explicit flush/close lifecycle.

- Roadmap: [packages/event-bus/ROADMAP.md](../packages/event-bus/ROADMAP.md)

### `packages/journal/` — `@coinzilla/journal`

Durable JSONL event recording and recovery of persisted records. Journal stores evidence; it does not own trading state or decide business meaning.

- Roadmap: [packages/journal/ROADMAP.md](../packages/journal/ROADMAP.md)

Offline historical market replay and simulated spot execution through the existing broker contract. No current application or production workflow consumes it, so it is a low-priority optional tool; enhancements are deferred until a concrete consumer exists. History and market metadata are supplied explicitly by the caller; do not assume a bundled market-history fixture.

### `packages/notifiers/` — `@coinzilla/notifiers`

Optional operational notification transports. Telegram is implemented with bounded serialized delivery and credential-safe formatting; consumers own configuration and secret loading.

- Roadmap: [packages/notifiers/ROADMAP.md](../packages/notifiers/ROADMAP.md)

### `packages/utils/` — `@coinzilla/utils`

Domain-neutral shared helpers, including exact decimal arithmetic, result/validation helpers and structured logging.

- Roadmap: [packages/utils/ROADMAP.md](../packages/utils/ROADMAP.md)

### `packages/indicators/` — `@coinzilla/indicators`

Exchange-neutral technical indicator calculations over caller-supplied completed candles. The package owns ATR, NATR and volatility-ratio calculations; it does not retrieve market data or define trading policy.

- README: [Indicators package contract](../packages/indicators/README.md)
- Roadmap: [Indicators roadmap](../packages/indicators/ROADMAP.md)
- Agent instructions: [Indicators AGENTS](../packages/indicators/AGENTS.md)

## Choosing where a change belongs

1. Put business invariants and strategy behavior in the bounded context that owns them.
2. Put exchange protocol and response normalization in Brokers; keep consumers on narrow application-facing contracts.
3. Put immutable, exchange-neutral business values in Entities.
4. Put genuinely domain-neutral helpers in Utils; do not move business rules there merely to share code.
5. Keep Journal and Event Bus out of domain policy. They are application-level capabilities with explicit durability/delivery contracts.
6. Keep SQL/filesystem/transport mechanics in infrastructure adapters; repository contracts belong to the domain/application consumer.
7. Add tests beside the owning module. Run focused tests first, then package coverage and relevant workspace CI.

## Keep this map accurate

When an application/package is added, removed, renamed or changes responsibility, update this map and the owning roadmaps in the same PR. Verify package names, scripts, dependencies and entry points against current manifests. Do not list deleted application paths or assume a test fixture is bundled unless it exists in the package tree.
