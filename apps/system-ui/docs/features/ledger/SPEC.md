# Ledger workspace specification

## Purpose

Ledger is the System UI's read-only view of broker-confirmed trading executions and the market accounting derived from them. It also exposes an explicit operator action to import historical broker orders and fills through Harvester.

## Ownership and dependency direction

- Harvester owns broker-history retrieval, provider/account/environment isolation, pagination, cursors, compact exact-decimal position projection, pending-order reconciliation, idempotency, fee validation, accounting and synchronization status. New Ledger synchronization does not persist per-fill documents.
- System UI owns presentation and a typed HTTP adapter for the versioned Harvester API.
- System UI MUST NOT import Harvester source, connect to MongoDB, invoke broker operations, mutate orders, or calculate accounting.
- System UI application/controller and view-model modules are framework-independent TypeScript. Angular is a replaceable presentation adapter.
- `packages/db` remains provider-neutral infrastructure and MUST NOT contain Ledger collections, trading schemas, or application repositories.

## API contract

All requests use the local loopback Harvester API and the standard `{ ok: true, data }` envelope:

| Method | Route | Responsibility |
| --- | --- | --- |
| GET | `/api/v1/trading/ledger` | Read market summaries, active/closed positions, pending/unresolved orders, coverage and convergence; legacy execution rows are read-only compatibility data |
| GET | `/api/v1/trading/ledger/sync-status` | Read durable per-account sync state |
| GET | `/api/v1/trading/ledger/storage-status` | Read independent MongoDB/SQLite reachability, collection presence and required-store diagnostics |
| GET | `/api/v1/exchanges/accounts/{providerInstanceId}/positions` | Read execution-derived Binance Spot positions from the active Harvester broker; `?refresh=true` bypasses the short server-side cache |
| POST | `/api/v1/trading/ledger/sync` | Start incremental broker-history reconciliation |
| POST | `/api/v1/trading/ledger/rebuild` | Start deterministic staged broker-history reconciliation |

The sync POST has no body. HTTP 202 means the request was accepted, not that the import completed. The page polls the status endpoint while an account reports `running`. Harvester automatically starts the same synchronization service after successful API/Ledger startup; the manual System UI action calls that service too. A repeated request for the same account reports `already_running`; separate provider accounts remain independent.

## Page behavior

- The Ledger page has exactly two source tabs: **Ledger Positions** (default) and **Binance**. The views are strictly separated and never merge balances or accounting facts.
- Ledger Positions contains Harvester's compact execution-derived market accounting, remaining inventory, pending/unresolved orders, synchronization, history coverage, per-store health and cross-store convergence. MongoDB and SQLite hold the same logical projection when both are available.
- Binance displays open Spot positions and closed markets with realized execution history, scoped to active Binance accounts. It reads canonical fills and ticker prices through Harvester, then shows quantity, weighted-average entry, remaining invested cost, current price, unrealized/realized PnL and fees. It does not infer cost basis from wallet balances.
- System UI remains a read-only Harvester client; it never connects directly to MongoDB or Binance.

- Market summaries are displayed per environment, provider instance, account and market.
- Summary fields include gross bought/sold quantities and quote values, average execution prices, realized P&L, remaining quantity, fee-aware remaining cost basis and accounting availability.
- Open positions show remaining quantity, average entry price, remaining cost basis, current price and unrealized P&L only when a trusted price source exists. Until that source is provided, valuation fields remain null and the UI shows unavailable.
- Individual fill documents are not part of the compact Ledger storage model. Existing legacy execution rows may remain readable for compatibility, but new broker-history synchronization writes only aggregate positions, unresolved orders and minimal synchronization metadata.
- Synchronization shows account identity, status, run timestamps, current market, last persisted trade ID and execution timestamp, observed/persisted counts, failed markets, stable error codes and last successful sync. Progress is sourced from durable Harvester status updates after each market starts and each history page is persisted; System UI does not invent percentages or broker state.
- The Database section independently shows MongoDB and SQLite configured/reachable state, database name, last check, round-trip latency, and whether position/order/rebuild/cursor/status collections contain records. It explains the difference between a connected-but-empty database and an unavailable database and provides a status refresh action. System UI checks it on page load and manual refresh; sync polling remains separate.
- The storage probe is bounded and uses a uniquely identified disposable record in a dedicated health-probe collection to verify create/read/update/read/delete. Cleanup is attempted on every path. It never modifies business Ledger records or calls a broker. Storage status exposes only structured, redacted error diagnostics; credentials, URI, host and raw driver payloads are never returned.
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

MongoDB Ledger and local SQLite Trading History are independently configurable supported stores. MongoDB is configured through `HARVESTER_LEDGER_MONGODB_URI` and optional `HARVESTER_LEDGER_MONGODB_DATABASE` (default `coinzilla_ledger`); SQLite uses the existing `TRADING_MODE`-isolated `harvester.db`. Broker execution identity is scoped by environment, provider type, provider instance, account, market and broker trade ID. Repeated history scans are idempotent; immutable broker-fact conflicts are rejected. Durable order/trade cursors and the last-executed timestamp are stored per market. Order-page cursors advance only after each canonical order page is persisted in every available enabled store; a failed page or cursor write replays from the last shared checkpoint. Trade cursors advance only after each fill page has updated compact positions and pending-order reconciliation in every available store. The final order-completion cursor is written after the fill scan succeeds. A fill-history failure preserves completed order-page checkpoints and leaves the trade cursor at its last successful page; a non-retryable broker identity conflict is surfaced as a failed market without advancing the trade cursor.

If one enabled store is unavailable, another healthy store continues synchronizing and the run is reported as `partially_completed` with the missing store identified. When the missing store returns, the same service seeds it from the most advanced consistent projection and replays broker history to converge. If no store is available, Ledger routes return HTTP 503; storage-status remains readable. Neither database outage changes trading startup. This does not disable trading or change the current-process trading lifecycle. The one-shot history import is read-only and never submits or cancels orders.

## Verification

- Harvester domain tests cover weighted-average accounting, exact decimal behavior, base/quote/third-asset commissions, partial/closed positions, oversells, duplicate identity and account isolation.
- Harvester persistence/use-case/API tests cover immutable idempotent execution writes, environment/account scoping, cursor resume, status transitions, retry and concurrent same-account requests.
- System UI application tests cover loading, sync initiation, running status, API errors and last-good-snapshot preservation.
- System UI API/page tests cover endpoint contracts, real records, empty/unavailable states and no fabricated data.

## Binance Positions tab

The Binance tab is independent of MongoDB Positions and reads `GET /api/v1/exchanges/accounts/{providerInstanceId}/positions` through Harvester. It displays active Spot positions calculated from canonical Binance trade executions, not wallet balances. Columns include token, net quantity, weighted-average entry price, remaining invested cost, current price, unrealized PnL percentage/value, realized PnL and commission totals. Accounting uses exact decimal strings and the Harvester-owned weighted-average Ledger rules.

Harvester queries the configured execution symbols from the earliest available trade-history baseline and paginates each symbol. It reads current ticker prices through the existing connected broker. The UI displays the read timestamp and explicitly warns that page completeness for queried symbols does not prove account-wide history completeness: Binance history is symbol-scoped and delisted/unconfigured symbols may be absent. Missing history or accounting facts are shown as unavailable; missing prices suppress only valuation. The tab never falls back to MongoDB data or infers cost basis from balances. No browser-side exchange/database calls or order mutations are permitted.

MongoDB and SQLite storage failures show the affected store, failed CRUD operation and sanitized cause-chain diagnostics. MongoDB URI credentials and query-string secrets are redacted before display. The UI reports observed failures only and does not claim that either store has recovered without runtime evidence. Successful or partial Binance history reads are briefly cached by Harvester; the explicit refresh query bypasses that cache.

## Layout contract

Ledger occupies the full available workspace width. The route removes only its own page gutters; the sticky workspace navigation and shell remain unchanged. Tables wrap long numeric and identifier values within the available width rather than introducing nested horizontal or vertical scroll containers. Small-screen layouts retain readable wrapping and do not create a second scroll surface.
