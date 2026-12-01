# Ledger MongoDB persistence

## Ownership

Harvester owns Ledger's application schema and repositories. The generic `@coinzilla/db` package supplies provider-neutral database CRUD and the MongoDB provider only; it contains no trading or Ledger concepts. Ledger does not reuse the SQLite relational `orders` / `fills` projection as its source of truth.

## Configuration and startup behavior

- `HARVESTER_LEDGER_MONGODB_URI` — optional MongoDB connection URI. Keep credentials in the local environment; never commit or log the URI.
- `HARVESTER_LEDGER_MONGODB_DATABASE` — optional database name; defaults to `coinzilla_ledger`.
- If the URI is missing, Harvester starts with Ledger marked `LEDGER_MONGODB_NOT_CONFIGURED`.
- If connection or repository preparation fails, the failure is contained to Ledger. Existing Harvester trading startup continues; Ledger HTTP resources return 503 and never masquerade as an empty successful history.

The Ledger database is independent from `HARVESTER_DATABASE_DIRECTORY` and the existing SQLite store. No SQLite migration or change to the current-process order lifecycle is part of Ledger.

## Collections

| Collection | Contents |
| --- | --- |
| `ledger_executions` | Immutable normalized broker fills, exact decimal strings, market/asset identity and commission facts |
| `ledger_orders` | Canonical historical order records used to correlate fills and resume pending-order history |
| `ledger_history_sync_cursors` | Per-market last order and trade cursors for retryable paginated imports |
| `ledger_sync_status` | Latest one-shot synchronization result per environment/provider/account |

Execution record IDs are deterministic hashes of environment, provider type, provider instance, account, market and broker trade ID. A repeated identical record is an idempotent duplicate. The same identity with different immutable facts is a conflict and is rejected; it is never silently overwritten.

## Scope and isolation

Every read/write includes the complete scope:

- environment (`testnet` or `live`)
- provider type
- provider instance ID
- account ID

Account UID is not part of the lock or persistence identity. Market and broker trade ID extend the execution identity. No account or environment is inferred from the Dashboard.

## Synchronization lifecycle

The Dashboard invokes Harvester's one-shot sync endpoint. Harvester reads canonical broker order and fill history for configured execution symbols, persists orders/fills through the Ledger repositories and advances durable cursors only after a page has been persisted successfully. The import never places, modifies or cancels an exchange order.

Concurrent requests for the same provider/account/environment return `already_running`; different account scopes are independent. A failed run releases its in-process guard. After process interruption, the guard is naturally lost and the next run resumes from persisted cursors; immutable execution IDs make page replay idempotent.


## Live fill ingestion

After the trading workflow has successfully applied a broker-confirmed fill, Harvester publishes `execution.fill_applied`. The local API's Ledger adapter consumes that event asynchronously, resolves the exact active provider/account scope and canonical market metadata, reconstructs the canonical Fill including exact decimal amounts and commission quote valuations, and upserts it through the same immutable MongoDB execution repository used by historical synchronization. Partial fills are persisted independently by broker trade ID. Replayed or overlapping historical/live executions converge on the same deterministic record identity; immutable fact conflicts are logged and never overwritten.

This consumer runs outside the trading accounting call stack. MongoDB latency or failure cannot block fill application, change order lifecycle outcomes, or gate trading readiness. Failures are logged with provider/account/environment/market/trade identity and a stable error code; the historical Sync history operation remains the reconciliation path for missed events or outages. During shutdown the API unsubscribes the consumer, drains queued EventBus deliveries and waits for in-flight Ledger writes before closing MongoDB persistence. Only successfully applied `execution.fill_applied` events are ingested; duplicate/invalid/unowned fill events do not create a second Ledger execution.

## Accounting read model

Market summaries and positions are projections calculated from persisted executions when the API is read; they are not separate authoritative writes. The projection uses exact decimal arithmetic and weighted-average cost basis. It accounts for quote fees, base-asset inventory fees and third-asset fees only when a validated quote valuation is present. Invalid or incomplete execution/fee facts mark the affected market accounting unavailable. No floating-point financial arithmetic or cross-quote-asset P&L aggregation is permitted.

Current-price valuation remains unavailable until a trusted spot-price read model is wired into the Ledger query boundary. The API returns null valuation fields rather than using a futures ticker or stale price.

## API

- `GET /api/v1/trading/ledger` — summaries, positions and recent executions.
- `GET /api/v1/trading/ledger/sync-status` — durable per-account run status.
- `POST /api/v1/trading/ledger/sync` — start a read-only import; HTTP 202 means accepted, not completed.
- `GET /api/v1/trading/ledger/storage-status` — perform a bounded CRUD round-trip against one disposable record in the dedicated `ledger_health_probes` collection, then read the four Ledger business collections to report record presence. The public response reports `connected`, `not_configured`, or `unavailable`, database name, check timestamp, latency and collection presence. The probe verifies create, read, update, read-after-update and delete; cleanup is attempted even when an earlier step fails. It never writes to Ledger business collections or contacts a broker. The first probe may create the dedicated health collection; the disposable record must be deleted. The configured MongoDB user therefore needs read access to the four Ledger collections and create/read/update/delete access to `ledger_health_probes`. A cleanup failure makes the probe unavailable and is logged with the failed operation.

Harvester emits structured success/failure diagnostics for the probe, including operation, duration, stable error code/name and a bounded sanitized cause chain. MongoDB URI credentials and secret-bearing connection text are redacted. The Dashboard DTO retains only its safe stable error code; raw provider errors are never returned to the browser. CRUD and business-collection reads share the configured health deadline; cleanup receives one additional bounded 500 ms grace period so a timed-out CRUD operation still triggers a delete attempt. The probe does not affect trading startup readiness.

History synchronization logs its start and completed/partially-completed/failed outcome with account scope, markets attempted/queried/failed, observed/persisted fill counts, inserted/duplicate execution counts, duration and stable error codes. Missing active account runtimes (`LEDGER_NO_ACTIVE_ACCOUNTS`), missing broker-history readers or empty execution-symbol configuration (`LEDGER_BROKER_HISTORY_UNAVAILABLE`), unexpected broker exceptions and failures to persist a failure status are logged with explicit causes. Market accounting projection and current-price valuation failures are also logged with market/account context; the API continues to return explicit unavailable accounting/valuation fields rather than silently substituting zero.

See the [Trading-history API v1 contract](../api/trading-history-api.md).
