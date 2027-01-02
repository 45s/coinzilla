# Ledger persistence

## Ownership

Harvester owns the Ledger schema, accounting and synchronization. The generic `@coinzilla/db` package provides provider-neutral CRUD and SQLite/MongoDB adapters only. **Broker history is the source of truth.** One canonical account-history workflow writes the same compact position, unresolved-order, cursor and synchronization-status projections to every explicitly enabled store.

Local SQLite Trading History and MongoDB Ledger are independent configuration switches. MongoDB Ledger is enabled by default; local SQLite Trading History is opt-in through `components.localTradingHistory.enabled` and uses the existing mode-isolated `harvester.db` when enabled. Feature enablement and provider selection are config-owned; environment variables supply connection and path values only. MongoDB uses `coinzilla_ledger`. Every enabled store is health-checked independently. If one required store is unavailable, the other available store continues receiving broker projections and the run is recorded as `partially_completed` with the missing store named; it is never reported as a successful dual-store sync. A page write failure in an available store prevents the shared checkpoint from advancing, and successful writes are replay-safe on retry.

The compact model does not create permanent per-fill Ledger records. Existing legacy `ledger_executions` records are preserved and may be read for compatibility, but new synchronization never writes or deletes them. Existing SQLite files and relational order/fill history are preserved; no reset or destructive migration is part of this workflow.

## Configuration and startup behavior

- `components.localTradingHistory.enabled` — explicitly enables the local SQLite Trading History projection; defaults to `false`. This is a config-only switch; no environment override is supported.
- `components.ledger.enabled` — independently enables MongoDB Ledger; defaults to `true` and is config-only.
- `HARVESTER_LEDGER_MONGODB_URI` — MongoDB connection URI. Keep credentials in the local environment; never commit or log the URI.
- `HARVESTER_LEDGER_MONGODB_DATABASE` — optional database name; defaults to `coinzilla_ledger`.
- `TRADING_MODE` selects the existing SQLite `testnet/` or `live/` file. Preserve both files and their contents.
- Ledger startup, manual and live-fill synchronization are scoped by provider type, provider instance, account ID and environment; they do not consume strategy execution symbols or strategy-pair configuration. The Harvester account-history use case discovers the current market catalog through that account's broker getExchangeMarkets() reader, then performs the existing per-market order/fill pagination and cursor workflow. The catalog is resolved independently for each provider account and is never globally unioned across accounts. This covers markets present in the broker's current catalog only: it cannot discover delisted markets or prove lifetime/account-wide history completeness. Keep marketUniverseComplete and complete false unless the broker supplies verifiable coverage evidence.

Each enabled store is expected for a fully converged run, but an unavailable store does not disable another healthy store. The available store continues synchronizing; durable status is `partially_completed`, the missing store is reported, and cross-store convergence remains pending. If a write fails after another store accepted the page, the shared checkpoint is not advanced; retry replays the same broker page and per-store trade watermarks prevent double counting. Trading startup, strategy decisions, process locks, Journal and shutdown behavior are outside this feature scope.

## Logical collections

| Collection | Contents |
| --- | --- |
| `ledger_positions` | One exact-decimal aggregate per environment/provider instance/account/market, including gross BUY/SELL totals, remaining inventory/cost basis, realized P&L, fees by asset and coverage. |
| `ledger_position_rebuilds` | Temporary per-market staging projection used for deterministic full rebuilds; promoted only after a successful scan. |
| `ledger_orders` | Pending or unresolved broker orders only. Terminal orders are retained until all broker fills reconcile, then removed. |
| `ledger_history_sync_cursors` | Per-market order-history anchor, trade cursor, reconciliation version and durable checkpoint timestamp. |
| `ledger_sync_status` | Latest run, account-scoped progress, failure details and last-success timestamp. |
| `ledger_health_probes` | Disposable CRUD health-check records, deleted after each probe. |
| `ledger_executions` | Legacy compatibility collection only; preserved and read-only. New synchronization does not write per-fill records. |

MongoDB and SQLite use the same deterministic record identities and logical fields. The convergence reader compares normalized position summaries, execution watermarks, coverage and unresolved orders by store and reports divergence rather than hiding it. When a store returns after an outage, the rebuild stages are seeded from the most advanced consistent existing projection before replaying broker history, so a partial-retention response cannot erase known history and newer fills are still applied. Every account scope includes environment, provider type, provider instance ID and account ID; market identity extends the position/order key. Within that scope, `clientOrderId` is only a correlation attribute: an unresolved order's client ID cannot be rebound to a different broker order ID in the same market; conflicts fail closed and are never merged.

## Exact accounting and idempotency

All quantities, prices, quote values, cost basis, realized P&L and fees are decimal strings processed by `@coinzilla/utils` exact-decimal operations. No financial calculation uses JavaScript floating-point arithmetic. Fees remain grouped by asset, including third-asset quote valuation only when a reliable, validated valuation exists. Unknown or incomplete fee facts make the affected accounting projection unavailable; they are never treated as zero.

Broker trade IDs are the idempotency cursor for each market. Replaying an identical page cannot increase totals twice. Conflicting immutable broker facts fail closed. A page's position projection, order-fill reconciliation and cursor updates must succeed in every required store before the broker-history workflow advances its durable checkpoint.

## Deterministic rebuild and incremental synchronization

A full reconciliation writes into a separate per-market staging projection. The stage begins from the most advanced consistent active aggregate already known to the enabled stores, then replays deterministic broker-ordered history. The position repository applies only trade IDs newer than that aggregate's watermark; this preserves known older history while incorporating newer broker fills even when the broker's earliest retention boundary cannot be verified. The stage is promoted only after the order/fill scan completes. If a request or store write fails, the active projection remains intact and the same page can be retried without double counting. A successful page scan records `available_history_only` unless the broker provides verifiable retention proof; page exhaustion never proves lifetime completeness.

Incremental synchronization resumes from durable per-market cursors and rechecks pending orders behind the order-history anchor so late/partial fills are reconciled. Pending orders remain stored until broker terminal confirmation and exact fill-quantity reconciliation agree. Unknown outcomes and incomplete broker history remain visible as unresolved; no pending record is removed merely because it is absent from one response.

The broker history reader is authoritative for restoration on startup and manual synchronization. Startup, live-fill triggers and System UI manual sync call the same synchronization service and account-scoped concurrency guard. The System UI reads the canonical compact market summaries and pending/unresolved orders, plus durable progress, per-store health and convergence; it never connects directly to either database or broker. A second request for the same environment/provider/account cannot run concurrently; independent account scopes remain independent. System UI reads only Harvester's projections and health/progress DTOs.

## Scope and isolation

Every read/write includes the complete scope:

- environment (`testnet` or `live`)
- provider type
- provider instance ID
- account ID

Account UID is not part of the lock or persistence identity. Market and broker trade ID extend the execution identity. No account or environment is inferred from the System UI.

## Synchronization lifecycle

After the local API listener and at least one enabled Ledger store initialize, Harvester automatically starts one history reconciliation for every eligible active broker account. The trigger is asynchronous and never delays or gates trading startup/readiness. The System UI's manual **Sync history** action and live-fill trigger invoke the same account-scoped service and concurrency guard. Harvester reconciles configured markets in broker-native order-history order: it persists canonical orders, then streams the market's symbol-scoped canonical trade-history pages in strictly increasing trade-ID order. Each fill page is folded into the compact position projection and pending-order reconciliation before its trade cursor is saved. Each canonical order-history page is persisted in every available enabled store before its page cursor advances; if page persistence or cursor saving fails, that page is replayed idempotently from the last shared checkpoint. After the order scan, the symbol-scoped fill scan runs, and each fill page updates compact positions and pending-order reconciliation in every available store before its trade cursor advances. A final order-completion cursor is saved only after the fill scan succeeds. Terminal-order cleanup must also succeed before the reconciliation version advances; a cleanup failure leaves the market unreconciled and retryable. Canonical order pages are persisted idempotently before their order checkpoint advances. The order and trade cursors remain separate: the order cursor advances only after its canonical order page is durable, while each trade cursor advances only after that fill page, its compact position projection, and pending-order reconciliation are durable. `orderMarketsQueried` and `fillMarketsQueried` report their respective completed phases, while `marketsQueried` is reserved for terminal cleanup and final reconciliation success. Within a provider/account/environment/market scope, a retained `clientOrderId` cannot be rebound to a different `brokerOrderId`; the repository raises a structured integrity error before accepting the conflicting order. A fill-history failure preserves completed order-page checkpoints and leaves the trade cursor at its last successful fill page. A final completion-cursor write failure is reported after fill persistence and does not mark the market queried or reconciled. A non-retryable broker identity conflict leaves the trade cursor unchanged and the market failed; previously persisted order pages remain checkpointed. It persists only pending/unresolved order snapshots; terminal orders remain until broker terminal confirmation and fill-quantity reconciliation agree, then they are removed. A trade-page checkpoint advances only after its compact position projection and pending-order fill reconciliation have succeeded in every available enabled store. The saved ORDER_ID is re-read inclusively on subsequent runs so late/partial fills on the anchor order are not skipped. The per-market trade ID is retained as an idempotency watermark, not as a permanent execution record. The first run after the compact-model checkpoint change performs a non-destructive broker-history reconciliation: it resets only checkpoint metadata, seeds staging from the most advanced consistent existing position, and replays broker pages. The stage applies only fills newer than the existing position watermark, so older history returned by a retention-limited broker cannot erase known accounting. The staged summary is promoted only after order/fill reconciliation completes. No per-fill records are written to `ledger_executions`. If one required store is unavailable, healthy stores continue and the run is `partially_completed`; a failed write in an available store leaves the shared checkpoint retryable. API page exhaustion does not prove lifetime history completeness or retention coverage. The shared synchronizer is provider-neutral and never branches on `providerType`. It runs only when the selected broker declares `READ_CANONICAL_ORDER_HISTORY`, `READ_CANONICAL_ORDER`, and `READ_FILLS` as `SUPPORTED`. The broker adapter owns provider-specific pagination and must normalize stable order/trade identifiers into the shared monotonic numeric cursor contract before declaring those capabilities supported; a provider that cannot do so must leave the required capability unsupported. `READ_OPEN_ORDERS` is optional: when unsupported or unknown (including when the adapter has no `getOpenOrders` method), canonical history and fills still synchronize, but the status records `openOrdersSnapshotAvailable: false` and startup logs that pending-order coverage may be incomplete. Binance Spot currently declares the required and optional capabilities. Bitunix Spot declares canonical order-history and fill-history capabilities unsupported, so it is skipped by capability status, not by a vendor-specific branch. Any other provider product, including futures, OKX or Hyperliquid, participates when its adapter satisfies the same capability and cursor contract. Complete lifetime fill coverage remains unverified. See the [Bitunix Spot order API](https://www.bitunix.com/api-docs/spots/en_us/order/). The import never places, modifies or cancels an exchange order.

Concurrent requests for the same provider/account/environment return `already_running`; different account scopes are independent. A failed run releases its in-process guard. After process interruption, the guard is naturally lost. An unfinished legacy backfill restarts from the earliest queryable order; after completion, the next run re-reads the last saved ORDER_ID inclusively. Immutable execution IDs make order/fill replay idempotent.

### Durable page/checkpoint sequence

The diagram shows the canonical synchronization boundary. Store selection is performed before the run; a missing required peer is recorded as partial availability. For each page, the checkpoint follows—not precedes—the durable writes. If any currently available store rejects a write, the shared checkpoint remains unchanged and replay is safe.

```mermaid
sequenceDiagram
  participant Trigger as Startup / live fill / System UI
  participant Sync as Account history synchronizer
  participant Broker as BrokerPort
  participant Stores as Available SQLite / MongoDB stores
  participant Cursor as Composite cursor

  Trigger->>Sync: synchronize(provider, account, environment)
  Sync->>Stores: resolve enabled and available stores
  Stores-->>Sync: available stores + missing-store diagnostics
  Sync->>Cursor: read conservative per-market cursor
  loop Canonical order-history pages
    Sync->>Broker: getCanonicalOrderHistory(symbol, cursor)
    Broker-->>Sync: canonical order page
    Sync->>Stores: persist every order in the page
    alt every available store persisted
      Sync->>Cursor: save order-page cursor
    else any store write failed
      Note over Sync,Cursor: Do not advance; retry the same page
    end
  end
  loop Canonical trade-history pages
    Sync->>Broker: getFills(symbol, trade cursor)
    Broker-->>Sync: canonical fill page
    Sync->>Stores: persist compact position projection
    Sync->>Stores: reconcile pending-order fill watermarks
    alt every available store persisted
      Sync->>Cursor: save trade-page cursor
    else any store write failed
      Note over Sync,Cursor: Do not advance; replay is idempotent
    end
  end
  Sync->>Stores: reconcile terminal orders
  Sync->>Cursor: mark market reconciliation complete
  Sync-->>Trigger: completed / partially completed / failed
```

## Live fill triggers

A successfully applied broker fill event triggers the canonical broker-history synchronization service for the matching account. The service rereads authoritative broker history and updates compact position and pending-order projections in every available enabled store; the event payload is not a second accounting source and is never stored as a permanent per-fill Ledger record. A missing required store is recorded as partial completion rather than silently treated as converged. Live-trigger and startup/manual synchronization share the same concurrency guard. Failures remain visible in sync status and are recoverable by the next broker-history scan. This does not change trading accounting, order lifecycle or strategy behavior.

## Issue #2207 implementation

The compact dual-store model above supersedes the former per-execution persistence design. The only per-fill values used during a synchronization are transient broker-page inputs to the pure accounting projection; they are not persisted as durable Ledger records. Both stores receive identical aggregate positions, unresolved orders, cursors and sync status. Coverage remains incomplete unless the provider exposes and verifies its retention boundary.

## Verification and regression coverage

The Harvester regression suite keeps the persistence boundaries independently testable:

- `src/ledger/infrastructure/ledger-store-coordinator.test.js` — independent store enablement, conservative composite cursor selection, timestamp disagreement and returning-store convergence.
- `src/ledger/infrastructure/ledger-position-repository.test.js` — compact exact-decimal aggregation, idempotent replay, staged rebuild preservation and rejection of a preserved position from another account.
- `src/ledger/infrastructure/ledger-history-repositories.test.js` — canonical order identity, immutable conflicts, monotonic cursors, fill reconciliation and terminal-order retention.
- `src/use-cases/synchronize-account-history/sync-acc-history.test.js` — page-before-checkpoint ordering, order/trade cursor failure replay, late fills, open-order capability optionality and incomplete final reconciliation.
- `src/bootstrap/history/create-startup-exchange-history-synchronizer.test.js` — startup capability and persistence-store composition. `test/main.test.js` also verifies that enabling local SQLite history preserves the normal TESTNET startup path without a disabled-profile diagnostic. It verifies fallback from empty execution/market-symbol projections to configured strategy pair keys, including disabled markets.
- `src/ledger/use-cases/synchronize-ledger.test.js` — durable status, best-effort progress and per-market failure isolation.

The full `test` and `test:coverage` commands discover both `test/` and `src/` test files; the configured `test:targeted` manifest also runs the critical regression files one at a time. These files are included in Harvester's configured targeted regression manifest and run again as part of the full Harvester unit and coverage workflows. The authoritative critical behavior/test mapping and per-module coverage floors are maintained in `docs/critical-behaviors.json`.

## Accounting read model

Market summaries and positions are read from persisted compact projections, not reconstructed from permanent per-fill rows at System UI request time. The projection is calculated from broker fills during synchronization using exact-decimal weighted-average cost basis and fee treatment. It accounts for quote fees, base-asset inventory fees and third-asset fees only when a validated quote valuation is present. Invalid or incomplete execution/fee facts make the affected market accounting unavailable. No floating-point financial arithmetic or cross-quote-asset P&L aggregation is permitted.

Current-price valuation is added only through a trusted read boundary. The separate Binance tab reads a current Binance Spot ticker through the connected provider and does not enrich or substitute values in the compact Ledger projection.

Identical market-accounting failures are rate-limited to one error per 60 seconds per account, market, error classification and execution identity. The projection remains unavailable on every failed request; only repeated log emission is suppressed. The next report includes the suppressed count, and a later successful projection emits an explicit recovery log and clears the failure state. This keeps five-second read polling from flooding logs without hiding accounting failures or recovery.

For stable accounting, broker fill pages retain their reported order when execution timestamps are equal. The accounting projection orders same-millisecond numeric trade IDs by integer comparison for every provider; when identifiers are opaque, it preserves the broker page order rather than guessing from lexical IDs. A malformed or contradictory execution makes only its own market projection unavailable. It must not abort independent market projections or create a balance from incomplete facts.

## API

- `GET /api/v1/trading/ledger` — compact market summaries, open positions, pending/unresolved orders, per-account sync status and store convergence; no permanent per-fill execution list.
- `GET /api/v1/trading/ledger/sync-status` — durable per-account run status.
- `POST /api/v1/trading/ledger/sync` — start an incremental read-only broker-history synchronization; HTTP 202 means accepted, not completed.
- `POST /api/v1/trading/ledger/rebuild` — start a deterministic staged rebuild from the earliest broker-queryable history for every market in the account's current broker catalog. It uses the same account-scoped concurrency guard and status reporting as incremental sync; the active projection remains intact until the full rebuild completes. The broker's current market catalog defines the scan scope, not strategy configuration. HTTP 202 means accepted, not completed.
- `GET /api/v1/trading/ledger/storage-status` — independently perform a bounded CRUD round-trip against a disposable `ledger_health_probes` record in each configured store and report database name, latency, collection presence and safe failure details. The public response reports per-store `connected`, `initializing`, `initialization_failed`, `disabled`, `not_configured`, `misconfigured`, or `unavailable` state plus aggregate configured/connected counts. The probe verifies create, read, update, read-after-update and delete; cleanup is attempted even when an earlier step fails. It never writes to Ledger business collections or contacts a broker. The first probe may create the dedicated health collection; the disposable record must be deleted. The configured MongoDB user needs read access to the the compact Ledger collections and create/read/update/delete access to `ledger_health_probes`. A cleanup failure makes the probe unavailable and is logged with the failed operation.

Harvester emits structured success/failure diagnostics for the probe, including operation, duration, stable error code/name and a bounded sanitized cause chain. MongoDB URI credentials and secret-bearing connection text are redacted. The System UI DTO retains only its safe stable error code; raw provider errors are never returned to the browser. CRUD and business-collection reads share the configured health deadline; cleanup receives one additional bounded 4 s grace period so a timed-out CRUD operation still triggers a delete attempt. The probe does not affect trading startup readiness.

History synchronization status is updated as each market and broker-history page is processed. The System UI displays the current market, durable order/trade checkpoints, observed and projected fill counts, pending/unresolved order counts, coverage, failed markets, run timestamps and last successful sync timestamp. The last-success timestamp advances only after the broker-catalog market scan and every required store write complete successfully; it is preserved across failed or partial retries. Intermediate progress snapshots are best-effort and cannot abort broker-history retrieval. A broker-history page advances its durable trade cursor only after the compact position projection and pending-order fill reconciliation have succeeded in every enabled store. If any required store write fails, the page is replayed from the last durable cursor; idempotent projections prevent double counting in a store that completed the previous attempt. The final run-status write remains required in every enabled store. History synchronization logs its start and completed/partially-completed/failed outcome with account scope, markets attempted/queried/failed, observed/projected fill counts, pending-order reconciliation counts, duration and stable error codes. Missing active account runtimes (`LEDGER_NO_ACTIVE_ACCOUNTS`), missing broker-history readers (`LEDGER_BROKER_HISTORY_UNAVAILABLE`) or unavailable/invalid broker market catalogs (`HARVESTER_ACCOUNT_HISTORY_MARKET_CATALOG_UNAVAILABLE` / `HARVESTER_ACCOUNT_HISTORY_MARKET_CATALOG_INVALID`), unexpected broker exceptions and failures to persist a failure status are logged with explicit causes. Market accounting projection and current-price valuation failures are also logged with market/account context; the API returns explicit unavailable accounting/valuation fields rather than silently substituting zero.

See the [Trading-history API v1 contract](../trading-console/api/trading-history.md) and the [persistence architecture guide](../persistence/architecture.md), including the offline [Ledger provider migration](../persistence/architecture.md#7-offline-ledger-data-migration) procedure.

## Direct Binance position view

The read-only System UI Binance tab uses a separate Harvester-owned endpoint, `GET /api/v1/exchanges/accounts/{providerInstanceId}/positions`. It reads the already-connected Binance Spot broker; it does not read MongoDB executions or derive cost basis from wallet balances. The request is on demand when the Binance tab is selected, not part of the account WebSocket snapshot, so full trade-history pagination does not run on every account event. Successful/partial results are cached for 30 seconds to avoid rescanning history on every tab revisit; the explicit `?refresh=true` query bypasses the cache.

The endpoint queries canonical fills sequentially for the account runtime's configured execution symbols, beginning at the earliest supported history baseline and advancing each symbol's trade-ID cursor until its pages are exhausted. Current prices are read through the same broker's one-shot ticker operation. The result identifies the queried symbols and page completeness, but always reports `marketUniverseComplete: false` and `complete: false`: Binance Spot trade history is symbol-scoped, and the current exchange catalog cannot prove that delisted or unconfigured symbols have no account history. The UI must display this coverage limitation.

Positions use the same exact-decimal weighted-average accounting contract as the compact Ledger projection shared by MongoDB and SQLite, including partial fills and commission treatment. Each position also reports cumulative gross BUY quantity and cumulative gross SELL quantity from broker-reported fills. These are execution-volume totals, not net inventory: they do not subtract base-asset commissions. The remaining position quantity continues to use fee-adjusted inventory quantities, and all totals remain unavailable when their source execution facts are invalid or incomplete. Closed markets with executions remain visible with zero inventory and realized PnL/fee totals. Invalid/missing execution facts, unknown fees, mixed account provenance and oversells produce an explicit unavailable market row. Missing current prices leave cost basis available but valuation fields null. No balances-only cost basis, synthetic fills, MongoDB fallback, order placement or cancellation is allowed. The observed timestamp is the time Harvester completed the read; Binance's ticker response does not provide a source timestamp.

MongoDB health failures expose the failed CRUD operation and a redacted diagnostic cause chain (`errorName`, `errorCode`, and cause entries). MongoDB URIs and query-string secrets are redacted before diagnostics reach logs or the System UI. A failed health probe still does not establish the root cause of a user's Atlas connection without the corresponding runtime logs; never claim a user's live connection is repaired based only on deterministic tests. Client-order identity validation runs before both inserts and updates, so replay cannot bind one client ID to multiple broker order IDs in the same provider/account/environment/market scope. Broker history capability checks accept both runtime capability objects and serialized `capabilities[]` metadata, so startup synchronization does not depend on a provider-specific adapter representation. Ledger startup, manual and live-fill history synchronization instead derives its scope exclusively from the current market catalog returned by that provider account's broker reader. It does not consume `executionSymbols`, resolved strategy market symbols or configured strategy-pair keys. The catalog is resolved independently per provider account and sorted deterministically; it cannot reveal delisted markets or prove lifetime history coverage. Trade-history pagination is independent of order-history results: every broker-catalog market receives a fill-history scan even when its order-history page is empty. If a configured peer fails during a composite cursor read, the read fails closed. If a cursor write reaches one peer but fails on another, the operation reports failure; after peer recovery, the minimum cursor (including a missing/null cursor) forces idempotent replay from the lagging store.
