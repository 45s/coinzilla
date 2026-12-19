# Ledger persistence

## Ownership

Harvester owns Ledger's application schema and repositories. The generic `@coinzilla/db` package supplies provider-neutral database CRUD plus SQLite and MongoDB infrastructure providers; it contains no trading or Ledger concepts. MongoDB is the only active Ledger runtime provider. The offline migration/archival utility can read or export legacy SQLite Ledger stores, but the Harvester runtime never selects SQLite and never reuses the relational `orders` / `fills` projection as Ledger source of truth. MongoDB records use stable IDs and exact JSON decimal representation.

## Configuration and startup behavior

- `HARVESTER_LEDGER_PERSISTENCE_PROVIDER` — `mongodb` only (default and only supported runtime provider).
- `HARVESTER_LEDGER_ENABLED` — optional profile toggle; defaults to `true`.
- `HARVESTER_LEDGER_MONGODB_URI` — MongoDB connection URI when MongoDB is selected. Keep credentials in the local environment; never commit or log the URI.
- `HARVESTER_LEDGER_MONGODB_DATABASE` — optional MongoDB database name; defaults to `coinzilla_ledger`.
- If MongoDB is selected and the URI is missing, Harvester reports `LEDGER_MONGODB_NOT_CONFIGURED`.
- If any non-MongoDB provider is selected, including `sqlite`, Harvester rejects the Ledger profile with `HARVESTER_PERSISTENCE_PROVIDER_UNSUPPORTED` before opening a provider.
- If the optional profile is disabled, its state is `disabled`; provider connection or health failures are `unavailable`. These states are not represented as an empty successful repository.
- If connection or repository preparation fails, the failure is contained to Ledger. Existing Harvester trading startup continues; Ledger HTTP resources return 503 and never masquerade as an empty successful history.

The active runtime never creates or opens a Ledger `ledger.db` file. Legacy SQLite Ledger files remain untouched by runtime; use only the offline migration/archival utility to inspect or copy them. The relational `harvester.db` is never used as a Ledger fallback.

## Collections

| Collection | Contents |
| --- | --- |
| `ledger_executions` | Immutable normalized broker fills, exact decimal strings, market/asset identity and commission facts |
| `ledger_orders` | Canonical historical order records used to correlate fills and resume pending-order history |
| `ledger_history_sync_cursors` | Per-market broker ORDER_ID anchor, legacy trade watermark, reconciliation-format version and checkpoint update timestamp |
| `ledger_sync_status` | Latest synchronization run, live progress and last-success timestamp per environment/provider/account |

Execution record IDs are deterministic hashes of environment, provider type, provider instance, account, market and broker trade ID. A repeated identical record is an idempotent duplicate. The same identity with different immutable facts is a conflict and is rejected; it is never silently overwritten.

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

## Live fill ingestion

After the trading workflow has successfully applied a broker-confirmed fill, Harvester publishes `execution.fill_applied`. The local API's Ledger adapter consumes that event asynchronously, resolves the exact active provider/account scope and canonical market metadata, reconstructs the canonical Fill including exact decimal amounts and commission quote valuations, and upserts it through the same immutable Ledger execution repository used by historical synchronization. Partial fills are persisted independently by broker trade ID. Replayed or overlapping historical/live executions converge on the same deterministic record identity; immutable fact conflicts are logged and never overwritten.

This consumer runs outside the trading accounting call stack. Selected-provider latency or failure cannot block fill application, change order lifecycle outcomes, or gate trading readiness. Failures are logged with provider/account/environment/market/trade identity and a stable error code; the historical Sync history operation remains the reconciliation path for missed events or outages. During shutdown the API unsubscribes the consumer, drains queued EventBus deliveries and waits for in-flight Ledger writes before closing the selected Ledger provider. Only successfully applied `execution.fill_applied` events are ingested; duplicate/invalid/unowned fill events do not create a second Ledger execution.

## Compact projection target — issue #2207

Local SQLite Trading History is enabled explicitly in `config/index.js`; `HARVESTER_LOCAL_TRADING_HISTORY_ENABLED=false` can disable it without changing the independent MongoDB Ledger switch. The SQLite filename remains isolated by `TRADING_MODE` and existing database files are preserved. The active runtime still stores immutable executions in MongoDB and relational order/fill history in SQLite. The compact target is one broker/account/environment/market summary plus unresolved pending orders and bounded synchronization metadata; it must not add permanent per-fill records. The target summary must retain exact cumulative fees grouped by asset, with third-asset quote valuation represented explicitly. Order snapshots remain only while pending or unresolved; a terminal order is retired only after its complete broker fill history has been reconciled. Each fill page advances the compact position and its idempotency cursor together. The existing pure Ledger calculator now exposes deterministic `feesByAsset` totals with exact amount and quote valuation fields. Persistence and synchronization remain on the legacy per-execution model until the remaining issue scope is implemented and exact-head verification is complete.

## Accounting read model

Market summaries and positions are projections calculated from persisted executions when the API is read; they are not separate authoritative writes. The projection uses exact decimal arithmetic and weighted-average cost basis. It accounts for quote fees, base-asset inventory fees and third-asset fees only when a validated quote valuation is present. Invalid or incomplete execution/fee facts mark the affected market accounting unavailable. No floating-point financial arithmetic or cross-quote-asset P&L aggregation is permitted.

Current-price valuation for persisted MongoDB positions remains unavailable until a trusted spot-price read model is wired into the Ledger query boundary. The separate Binance tab reads a current Binance Spot ticker through the connected provider and does not enrich or substitute values in MongoDB positions.

Identical market-accounting failures are rate-limited to one error per 60 seconds per account, market, error classification and execution identity. The projection remains unavailable on every failed request; only repeated log emission is suppressed. The next report includes the suppressed count, and a later successful projection emits an explicit recovery log and clears the failure state. This keeps five-second read polling from flooding logs without hiding accounting failures or recovery.

For stable pagination, persisted execution pages are ordered by exchange execution timestamp and then canonical record ID. The accounting projection subsequently orders same-millisecond Binance executions by numeric broker tradeId using integer comparison; it must never use lexicographic ordering of numeric trade IDs. A malformed or contradictory execution makes only its own market projection unavailable. It must not abort independent market projections or create a balance from incomplete facts.

## API

- `GET /api/v1/trading/ledger` — summaries, positions and recent executions.
- `GET /api/v1/trading/ledger/sync-status` — durable per-account run status.
- `POST /api/v1/trading/ledger/sync` — start a read-only import; HTTP 202 means accepted, not completed.
- `GET /api/v1/trading/ledger/storage-status` — perform a bounded CRUD round-trip against one disposable record in the dedicated `ledger_health_probes` collection, then read the four Ledger business collections to report record presence. The public response reports `connected`, `initializing`, `initialization_failed`, `disabled`, `not_configured`, `misconfigured`, or `unavailable`, selected provider, database name, check timestamp, latency and collection presence. The probe verifies create, read, update, read-after-update and delete; cleanup is attempted even when an earlier step fails. It never writes to Ledger business collections or contacts a broker. The first probe may create the dedicated health collection; the disposable record must be deleted. The configured MongoDB user needs read access to the four Ledger collections and create/read/update/delete access to `ledger_health_probes`. A cleanup failure makes the probe unavailable and is logged with the failed operation.

Harvester emits structured success/failure diagnostics for the probe, including operation, duration, stable error code/name and a bounded sanitized cause chain. MongoDB URI credentials and secret-bearing connection text are redacted. The Dashboard DTO retains only its safe stable error code; raw provider errors are never returned to the browser. CRUD and business-collection reads share the configured health deadline; cleanup receives one additional bounded 4 s grace period so a timed-out CRUD operation still triggers a delete attempt. The probe does not affect trading startup readiness.

History synchronization status is updated as each market begins and after each order plus all its order-scoped execution pages have been durably persisted. The Dashboard can display the current market, latest persisted ORDER_ID, trade ID and execution timestamp, alongside observed/persisted counts, failed markets, run timestamps and last successful sync timestamp. The last-success timestamp advances only after a fully completed run and is preserved across failed/partial retries. Intermediate progress-status writes are best-effort: a failed progress snapshot is logged with its account/market progress and safe cause chain, but it must not abort canonical broker-history retrieval or prevent later configured markets from being scanned. This status is observational, not a prerequisite for persisting immutable executions or advancing the order anchor after the order and all its executions are durably saved. The final run-status write remains required; if it fails, the synchronization is reported unavailable/failed and a later idempotent retry resumes from the last durably saved ORDER_ID anchor. The persisted last-success timestamp remains unchanged until the entire configured-market scan completes successfully. History synchronization logs its start and completed/partially-completed/failed outcome with account scope, markets attempted/queried/failed, observed/persisted fill counts, inserted/duplicate execution counts, duration and stable error codes. Missing active account runtimes (`LEDGER_NO_ACTIVE_ACCOUNTS`), missing broker-history readers or empty execution-symbol configuration (`LEDGER_BROKER_HISTORY_UNAVAILABLE`), unexpected broker exceptions and failures to persist a failure status are logged with explicit causes. Market accounting projection and current-price valuation failures are also logged with market/account context; the API continues to return explicit unavailable accounting/valuation fields rather than silently substituting zero.

See the [Trading-history API v1 contract](../api/trading-history-api.md) and the [persistence architecture guide](./architecture.md), including the offline [Ledger provider migration](./architecture.md#7-offline-ledger-data-migration) procedure.

## Direct Binance position view

The read-only Dashboard Binance tab uses a separate Harvester-owned endpoint, `GET /api/v1/exchanges/accounts/{providerInstanceId}/positions`. It reads the already-connected Binance Spot broker; it does not read MongoDB executions or derive cost basis from wallet balances. The request is on demand when the Binance tab is selected, not part of the account WebSocket snapshot, so full trade-history pagination does not run on every account event. Successful/partial results are cached for 30 seconds to avoid rescanning history on every tab revisit; the explicit `?refresh=true` query bypasses the cache.

The endpoint queries canonical fills sequentially for the account runtime's configured execution symbols, beginning at the earliest supported history baseline and advancing each symbol's trade-ID cursor until its pages are exhausted. Current prices are read through the same broker's one-shot ticker operation. The result identifies the queried symbols and page completeness, but always reports `marketUniverseComplete: false` and `complete: false`: Binance Spot trade history is symbol-scoped, and the current exchange catalog cannot prove that delisted or unconfigured symbols have no account history. The UI must display this coverage limitation.

Positions use the same exact-decimal weighted-average accounting contract as the MongoDB projection, including partial fills and commission treatment. Each position also reports cumulative gross BUY quantity and cumulative gross SELL quantity from broker-reported fills. These are execution-volume totals, not net inventory: they do not subtract base-asset commissions. The remaining position quantity continues to use fee-adjusted inventory quantities, and all totals remain unavailable when their source execution facts are invalid or incomplete. Closed markets with executions remain visible with zero inventory and realized PnL/fee totals. Invalid/missing execution facts, unknown fees, mixed account provenance and oversells produce an explicit unavailable market row. Missing current prices leave cost basis available but valuation fields null. No balances-only cost basis, synthetic fills, MongoDB fallback, order placement or cancellation is allowed. The observed timestamp is the time Harvester completed the read; Binance's ticker response does not provide a source timestamp.

MongoDB health failures expose the failed CRUD operation and a redacted diagnostic cause chain (`errorName`, `errorCode`, and cause entries). MongoDB URIs and query-string secrets are redacted before diagnostics reach logs or the Dashboard. A failed health probe still does not establish the root cause of a user's Atlas connection without the corresponding runtime logs; never claim a user's live connection is repaired based only on deterministic tests.
