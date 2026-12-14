# Ledger workspace specification

## Purpose

Ledger is the Dashboard's read-only view of broker-confirmed trading executions and the market accounting derived from them. It also exposes an explicit operator action to import historical broker orders and fills through Harvester.

## Ownership and dependency direction

- Harvester owns broker-history retrieval, provider/account/environment isolation, pagination, cursors, immutable execution persistence, idempotency, fee validation, accounting and synchronization status.
- Dashboard owns presentation and a typed HTTP adapter for the versioned Harvester API.
- Dashboard MUST NOT import Harvester source, connect to MongoDB, call broker APIs, submit/cancel orders, or calculate accounting.
- Dashboard application/controller and view-model modules are framework-independent TypeScript. Angular is a replaceable presentation adapter.
- `packages/db` remains provider-neutral infrastructure and MUST NOT contain Ledger collections, trading schemas, or application repositories.

## API contract

All requests use the local loopback Harvester API and the standard `{ ok: true, data }` envelope:

| Method | Route | Responsibility |
| --- | --- | --- |
| GET | `/api/v1/trading/ledger` | Read market summaries, active positions and recent executions |
| GET | `/api/v1/trading/ledger/sync-status` | Read durable per-account sync state |
| GET | `/api/v1/trading/ledger/storage-status` | Read actual MongoDB reachability and Ledger collection record-presence diagnostics |
| POST | `/api/v1/trading/ledger/sync` | Start a one-shot read-only history import |

The sync POST has no body. HTTP 202 means the request was accepted, not that the import completed. The page refreshes/polls the status endpoint while an account reports `running`. A repeated request for the same account reports `already_running`; separate provider accounts remain independent.

## Page behavior

- The Ledger page has exactly two source tabs: **MongoDB Positions** (default) and **Binance**. The views are strictly separated and never merge balances or accounting facts.
- MongoDB Positions contains only Harvester's execution-derived market accounting, remaining inventory, synchronization and MongoDB storage diagnostics.
- Binance displays current Spot account balances from Harvester's existing read-only exchange-account snapshot stream, scoped to active Binance accounts. It preserves exact free, locked and total values and shows environment, account, connection and snapshot time. Spot balances are wallet holdings, not futures positions.
- Dashboard remains a read-only Harvester client; it never connects directly to MongoDB or Binance.

- Market summaries are displayed per environment, provider instance, account and market.
- Summary fields include gross bought/sold quantities and quote values, average execution prices, realized P&L, remaining quantity, fee-aware remaining cost basis and accounting availability.
- Open positions show remaining quantity, average entry price, remaining cost basis, current price and unrealized P&L only when a trusted price source exists. Until that source is provided, valuation fields remain null and the UI shows unavailable.
- Recent executions show exact price, base quantity, quote quantity, side, execution timestamp and recorded commission facts.
- Synchronization shows account identity, status, run timestamps, observed/persisted counts, failed markets and stable error codes.
- The Database section independently shows MongoDB configured/reachable state, database name, last check, round-trip latency, and whether execution/order/cursor/sync-status collections contain records. It explains the difference between a connected-but-empty database and an unavailable database and provides a status refresh action. Dashboard checks it on page load and manual refresh; sync polling remains separate.
- The storage probe is bounded and uses a uniquely identified disposable record in a dedicated health-probe collection to verify create/read/update/read/delete. Cleanup is attempted on every path. It never modifies business Ledger records, calls a broker, or returns credentials, URI, host or raw driver diagnostics.
- The trade summary uses complete per-market execution counts and BUY/SELL counts returned by Harvester. It does not aggregate realized P&L or quote values across markets with different quote assets.
- Loading, empty, partial, unavailable (HTTP 503), and request-error states are distinct. An unavailable API response MUST NOT be rendered as an empty successful ledger.
- No P&L total is summed across markets with different quote assets.

## Accounting contract (Harvester-owned)

- Exact decimal strings are preserved end to end; JavaScript floating-point arithmetic is not used for financial values.
- Each market/account/environment projection uses weighted-average cost basis.
- Quote-asset fees increase acquisition cost on BUY and reduce proceeds on SELL.
- Base-asset fees reduce received BUY inventory and increase disposed SELL inventory.
- Third-asset fees are included only when a validated quote-asset valuation is available. Missing valuation makes that market's accounting unavailable rather than silently ignoring the fee.
- Oversells, conflicting duplicate execution identities, invalid commissions and inconsistent execution facts fail closed for that market.
- A fully closed position has zero remaining quantity and zero remaining cost basis; it is not shown as an open position.

## Persistence and synchronization

MongoDB is the only supported active Ledger provider. It is configured through Harvester's `HARVESTER_LEDGER_MONGODB_URI` and optional `HARVESTER_LEDGER_MONGODB_DATABASE` (default `coinzilla_ledger`). It is separate from SQLite relational trading history; SQLite is not a Ledger fallback. Execution identity is scoped by environment, provider type, provider instance, account, market and broker trade ID. Repeated history scans are idempotent; immutable fact conflicts are rejected. Durable order/trade cursors support retries after interrupted scans.

MongoDB is optional to Harvester trading startup. If it is missing or unavailable, Ledger data and synchronization endpoints return HTTP 503 with a stable error code; the separate storage-status endpoint remains readable and reports the actual condition. This does not disable trading or change the current-process trading lifecycle. The one-shot history import is read-only and never submits or cancels orders.

## Verification

- Harvester domain tests cover weighted-average accounting, exact decimal behavior, base/quote/third-asset commissions, partial/closed positions, oversells, duplicate identity and account isolation.
- Harvester persistence/use-case/API tests cover immutable idempotent execution writes, environment/account scoping, cursor resume, status transitions, retry and concurrent same-account requests.
- Dashboard application tests cover loading, sync initiation, running status, API errors and last-good-snapshot preservation.
- Dashboard API/page tests cover endpoint contracts, real records, empty/unavailable states and no fabricated data.
