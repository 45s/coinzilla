# Ledger persistence

## Ownership

Harvester owns the Ledger schema, accounting and synchronization. The generic `@coinzilla/db` package provides provider-neutral CRUD and SQLite/MongoDB adapters only. **Broker history is the source of truth.** One canonical account-history workflow writes the same compact position, unresolved-order, cursor and synchronization-status projections to every explicitly enabled store.

Local SQLite Trading History and MongoDB Ledger are independent configuration switches. The default Harvester configuration explicitly enables both: SQLite uses the existing mode-isolated `harvester.db`; MongoDB uses `coinzilla_ledger`. A missing or unhealthy required store is reported as unavailable; the coordinator never silently drops one enabled store and reports a successful dual-store synchronization.

The compact model does not create permanent per-fill Ledger records. Existing legacy `ledger_executions` records are preserved and may be read for compatibility, but new synchronization never writes or deletes them. Existing SQLite files and relational order/fill history are preserved; no reset or destructive migration is part of this workflow.

## Configuration and startup behavior

- `components.localTradingHistory.enabled` — explicitly enables the local SQLite Trading History projection.
- `HARVESTER_LOCAL_TRADING_HISTORY_ENABLED` — optional override; set to exactly `false` to disable SQLite without disabling MongoDB.
- `HARVESTER_LOCAL_TRADING_HISTORY_PROVIDER` — `sqlite` (the currently supported local Trading History provider).
- `components.ledger.enabled` — independently enables MongoDB Ledger.
- `HARVESTER_LEDGER_ENABLED` — optional MongoDB Ledger profile override.
- `HARVESTER_LEDGER_PROVIDER` — `mongodb` (the currently supported Ledger provider).
- `HARVESTER_LEDGER_MONGODB_URI` — MongoDB connection URI. Keep credentials in the local environment; never commit or log the URI.
- `HARVESTER_LEDGER_MONGODB_DATABASE` — optional database name; defaults to `coinzilla_ledger`.
- `TRADING_MODE` selects the existing SQLite `testnet/` or `live/` file. Preserve both files and their contents.

Each store is health-checked independently. A store explicitly enabled for the canonical dual-store workflow is required for that run: if either enabled store is unavailable, synchronization fails visibly and its durable cursors are not advanced past an unpersisted page. Trading startup, strategy decisions, process locks, Journal and shutdown behavior are outside this feature scope.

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

MongoDB and SQLite use the same deterministic record identities and logical fields. The convergence reader compares position and unresolved-order counts by store and reports divergence rather than hiding it. Every account scope includes environment, provider type, provider instance ID and account ID; market identity extends the position/order key.

## Exact accounting and idempotency

All quantities, prices, quote values, cost basis, realized P&L and fees are decimal strings processed by `@coinzilla/utils` exact-decimal operations. No financial calculation uses JavaScript floating-point arithmetic. Fees remain grouped by asset, including third-asset quote valuation only when a reliable, validated valuation exists. Unknown or incomplete fee facts make the affected accounting projection unavailable; they are never treated as zero.

Broker trade IDs are the idempotency cursor for each market. Replaying an identical page cannot increase totals twice. Conflicting immutable broker facts fail closed. A page's position projection, order-fill reconciliation and cursor updates must succeed in every required store before the broker-history workflow advances its durable checkpoint.

## Deterministic rebuild and incremental synchronization

A full rebuild writes into a separate staging projection. It starts from the earliest broker history that the provider can return, processes deterministic broker-ordered pages, and promotes the staged aggregate only after the scan completes. If a request or either store write fails, the last active position remains intact and the rebuild can be retried without double counting. A completed scan records the coverage limitation explicitly; API page exhaustion does not prove lifetime history completeness.

Incremental synchronization resumes from durable per-market cursors and rechecks pending orders behind the order-history anchor so late/partial fills are reconciled. Pending orders remain stored until broker terminal confirmation and exact fill-quantity reconciliation agree. Unknown outcomes and incomplete broker history remain visible as unresolved; no pending record is removed merely because it is absent from one response.

The broker history reader is authoritative for restoration on startup and manual synchronization. Startup, live-fill triggers and Dashboard manual sync call the same synchronization service and account-scoped concurrency guard. A second request for the same environment/provider/account cannot run concurrently; independent account scopes remain independent. Dashboard reads only Harvester's projections and health/progress DTOs.

## Scope and isolation

Every read/write includes the complete scope:

- environment (`testnet` or `live`)
- provider type
- provider instance ID
- account ID

Account UID is not part of the lock or persistence identity. Market and broker trade ID extend the execution identity. No account or environment is inferred from the Dashboard.

## Synchronization lifecycle

After the local API listener and Ledger persistence initialize successfully, Harvester automatically starts one history reconciliation for every eligible active broker account. The trigger is asynchronous and never delays or gates trading startup/readiness. The Dashboard's manual **Sync history** action invokes the same account-scoped service and concurrency guard. Harvester reconciles configured markets in broker-native order-history order: it persists each canonical order, fetches every execution for that exact broker ORDER_ID using that provider's own pagination, persists those executions idempotently, and only then advances the durable order checkpoint. Every subsequent run re-reads the saved ORDER_ID inclusively and re-fetches all fills for that order, so late/partial fills on the anchor order are not skipped. The global trade ID is retained only as a diagnostic watermark; it is not the continuation checkpoint. A failed order, fill page, persistence write, or checkpoint write leaves the order checkpoint retryable. The first run after this checkpoint-format change performs a non-destructive backfill from the provider's earliest queryable order history: it resets only the sync checkpoint metadata, never Ledger order/execution records, and replays records through immutable idempotent upserts. The new checkpoint version is marked complete only after the provider history scan is exhausted. API page exhaustion does not prove lifetime history completeness or retention coverage. Binance is currently the only supported canonical history provider. Bitunix Spot has a distinct page-based order-history API (`page`, `pageSize`, `total`) and opaque string ORDER_IDs. Its `order/deal/list` endpoint is queried per order but documents a single `data` object and no execution pagination or guarantee that every partial match is returned. Bitunix therefore needs its own page-based order reader and a verified complete execution model; it must not use Binance numeric cursors or be marked reconciled until that is proven. See the [Bitunix Spot order API](https://www.bitunix.com/api-docs/spots/en_us/order/). The import never places, modifies or cancels an exchange order.

Concurrent requests for the same provider/account/environment return `already_running`; different account scopes are independent. A failed run releases its in-process guard. After process interruption, the guard is naturally lost. An unfinished legacy backfill restarts from the earliest queryable order; after completion, the next run re-reads the last saved ORDER_ID inclusively. Immutable execution IDs make order/fill replay idempotent.

## Live fill triggers

A successfully applied broker fill event triggers the canonical broker-history synchronization service for the matching account. The service rereads authoritative broker history and updates compact position and pending-order projections in every required store; the event payload is not a second accounting source and is never stored as a permanent per-fill Ledger record. Live-trigger and startup/manual synchronization share the same concurrency guard. Failures remain visible in sync status and are recoverable by the next broker-history scan. This does not change trading accounting, order lifecycle or strategy behavior.

## Issue #2207 implementation

The compact dual-store model above supersedes the former per-execution persistence design. The only per-fill values used during a synchronization are transient broker-page inputs to the pure accounting projection; they are not persisted as durable Ledger records. Both stores receive identical aggregate positions, unresolved orders, cursors and sync status. Coverage remains incomplete unless the provider exposes and verifies its retention boundary.

## Accounting read model

Market summaries and positions are read from persisted compact projections, not reconstructed from permanent per-fill rows at Dashboard request time. The projection is calculated from broker fills during synchronization using exact-decimal weighted-average cost basis and fee treatment. It accounts for quote fees, base-asset inventory fees and third-asset fees only when a validated quote valuation is present. Invalid or incomplete execution/fee facts make the affected market accounting unavailable. No floating-point financial arithmetic or cross-quote-asset P&L aggregation is permitted.

Current-price valuation is added only through a trusted read boundary. The separate Binance tab reads a current Binance Spot ticker through the connected provider and does not enrich or substitute values in the compact Ledger projection.

Identical market-accounting failures are rate-limited to one error per 60 seconds per account, market, error classification and execution identity. The projection remains unavailable on every failed request; only repeated log emission is suppressed. The next report includes the suppressed count, and a later successful projection emits an explicit recovery log and clears the failure state. This keeps five-second read polling from flooding logs without hiding accounting failures or recovery.

For stable pagination, persisted execution pages are ordered by exchange execution timestamp and then canonical record ID. The accounting projection subsequently orders same-millisecond Binance executions by numeric broker tradeId using integer comparison; it must never use lexicographic ordering of numeric trade IDs. A malformed or contradictory execution makes only its own market projection unavailable. It must not abort independent market projections or create a balance from incomplete facts.

## API

- `GET /api/v1/trading/ledger` — compact market summaries, open positions, pending/unresolved orders, per-account sync status and store convergence; no permanent per-fill execution list.
- `GET /api/v1/trading/ledger/sync-status` — durable per-account run status.
- `POST /api/v1/trading/ledger/sync` — start an incremental read-only broker-history synchronization; HTTP 202 means accepted, not completed.
- `POST /api/v1/trading/ledger/rebuild` — start a deterministic staged rebuild from the earliest broker-queryable history for every configured market. It uses the same account-scoped concurrency guard and status reporting as incremental sync; the active projection remains intact until the full rebuild completes. HTTP 202 means accepted, not completed.
- `GET /api/v1/trading/ledger/storage-status` — independently perform a bounded CRUD round-trip against a disposable `ledger_health_probes` record in each configured store and report database name, latency, collection presence and safe failure details. The public response reports per-store `connected`, `initializing`, `initialization_failed`, `disabled`, `not_configured`, `misconfigured`, or `unavailable` state plus aggregate configured/connected counts. The probe verifies create, read, update, read-after-update and delete; cleanup is attempted even when an earlier step fails. It never writes to Ledger business collections or contacts a broker. The first probe may create the dedicated health collection; the disposable record must be deleted. The configured MongoDB user needs read access to the the compact Ledger collections and create/read/update/delete access to `ledger_health_probes`. A cleanup failure makes the probe unavailable and is logged with the failed operation.

Harvester emits structured success/failure diagnostics for the probe, including operation, duration, stable error code/name and a bounded sanitized cause chain. MongoDB URI credentials and secret-bearing connection text are redacted. The Dashboard DTO retains only its safe stable error code; raw provider errors are never returned to the browser. CRUD and business-collection reads share the configured health deadline; cleanup receives one additional bounded 4 s grace period so a timed-out CRUD operation still triggers a delete attempt. The probe does not affect trading startup readiness.

History synchronization status is updated as each market begins and after each order plus all its order-scoped execution pages have been durably persisted. The Dashboard can display the current market, latest persisted ORDER_ID, trade ID and execution timestamp, alongside observed/persisted counts, failed markets, run timestamps and last successful sync timestamp. The last-success timestamp advances only after a fully completed run and is preserved across failed/partial retries. Intermediate progress-status writes are best-effort: a failed progress snapshot is logged with its account/market progress and safe cause chain, but it must not abort canonical broker-history retrieval or prevent later configured markets from being scanned. This status is observational, not a prerequisite for persisting immutable executions or advancing the order anchor after the order and all its executions are durably saved. The final run-status write remains required; if it fails, the synchronization is reported unavailable/failed and a later idempotent retry resumes from the last durably saved ORDER_ID anchor. The persisted last-success timestamp remains unchanged until the entire configured-market scan completes successfully. History synchronization logs its start and completed/partially-completed/failed outcome with account scope, markets attempted/queried/failed, observed/persisted fill counts, inserted/duplicate execution counts, duration and stable error codes. Missing active account runtimes (`LEDGER_NO_ACTIVE_ACCOUNTS`), missing broker-history readers or empty execution-symbol configuration (`LEDGER_BROKER_HISTORY_UNAVAILABLE`), unexpected broker exceptions and failures to persist a failure status are logged with explicit causes. Market accounting projection and current-price valuation failures are also logged with market/account context; the API continues to return explicit unavailable accounting/valuation fields rather than silently substituting zero.

See the [Trading-history API v1 contract](../api/trading-history-api.md) and the [persistence architecture guide](./architecture.md), including the offline [Ledger provider migration](./architecture.md#7-offline-ledger-data-migration) procedure.

## Direct Binance position view

The read-only Dashboard Binance tab uses a separate Harvester-owned endpoint, `GET /api/v1/exchanges/accounts/{providerInstanceId}/positions`. It reads the already-connected Binance Spot broker; it does not read MongoDB executions or derive cost basis from wallet balances. The request is on demand when the Binance tab is selected, not part of the account WebSocket snapshot, so full trade-history pagination does not run on every account event. Successful/partial results are cached for 30 seconds to avoid rescanning history on every tab revisit; the explicit `?refresh=true` query bypasses the cache.

The endpoint queries canonical fills sequentially for the account runtime's configured execution symbols, beginning at the earliest supported history baseline and advancing each symbol's trade-ID cursor until its pages are exhausted. Current prices are read through the same broker's one-shot ticker operation. The result identifies the queried symbols and page completeness, but always reports `marketUniverseComplete: false` and `complete: false`: Binance Spot trade history is symbol-scoped, and the current exchange catalog cannot prove that delisted or unconfigured symbols have no account history. The UI must display this coverage limitation.

Positions use the same exact-decimal weighted-average accounting contract as the MongoDB projection, including partial fills and commission treatment. Each position also reports cumulative gross BUY quantity and cumulative gross SELL quantity from broker-reported fills. These are execution-volume totals, not net inventory: they do not subtract base-asset commissions. The remaining position quantity continues to use fee-adjusted inventory quantities, and all totals remain unavailable when their source execution facts are invalid or incomplete. Closed markets with executions remain visible with zero inventory and realized PnL/fee totals. Invalid/missing execution facts, unknown fees, mixed account provenance and oversells produce an explicit unavailable market row. Missing current prices leave cost basis available but valuation fields null. No balances-only cost basis, synthetic fills, MongoDB fallback, order placement or cancellation is allowed. The observed timestamp is the time Harvester completed the read; Binance's ticker response does not provide a source timestamp.

MongoDB health failures expose the failed CRUD operation and a redacted diagnostic cause chain (`errorName`, `errorCode`, and cause entries). MongoDB URIs and query-string secrets are redacted before diagnostics reach logs or the Dashboard. A failed health probe still does not establish the root cause of a user's Atlas connection without the corresponding runtime logs; never claim a user's live connection is repaired based only on deterministic tests.
