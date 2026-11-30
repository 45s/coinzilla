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

## Accounting read model

Market summaries and positions are projections calculated from persisted executions when the API is read; they are not separate authoritative writes. The projection uses exact decimal arithmetic and weighted-average cost basis. It accounts for quote fees, base-asset inventory fees and third-asset fees only when a validated quote valuation is present. Invalid or incomplete execution/fee facts mark the affected market accounting unavailable. No floating-point financial arithmetic or cross-quote-asset P&L aggregation is permitted.

Current-price valuation remains unavailable until a trusted spot-price read model is wired into the Ledger query boundary. The API returns null valuation fields rather than using a futures ticker or stale price.

## API

- `GET /api/v1/trading/ledger` — summaries, positions and recent executions.
- `GET /api/v1/trading/ledger/sync-status` — durable per-account run status.
- `POST /api/v1/trading/ledger/sync` — start a read-only import; HTTP 202 means accepted, not completed.
- `GET /api/v1/trading/ledger/storage-status` — perform a bounded read-only round-trip against the four Ledger collections and report `connected`, `not_configured`, or `unavailable`, database name, check timestamp, latency and whether each collection contains records. This probe does not write health records, create collections, contact a broker, or expose the URI/credentials/raw driver errors. A successful status is based on actual database reads, not merely a configured URI or initialized client.

See the [Trading-history API v1 contract](../api/trading-history-api.md).
