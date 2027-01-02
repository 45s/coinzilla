# Trading-history API v1

The Harvester local API exposes persisted order, execution, and commission facts, runtime operator queries, public market data, and live exchange-account snapshots. It runs inside the existing Harvester process and reuses its already-open environment-specific relational database connection when available, plus the runtime's provider-account readers.

This API is intentionally for a single-user local development setup. It has no authentication or bearer-token configuration. The listener binds separate IPv4 (`127.0.0.1`) and IPv6 (`::1`) loopback sockets by default; do not bind it to a LAN or public interface. The Angular System UI connects automatically.

## Start locally

Harvester prepares and migrates the environment-specific relational database during normal startup. The API reuses that connection; it does not open another SQLite connection, create schema, or own database shutdown.

Start Harvester normally:

```sh
pnpm --filter @coinzilla/harvester dev
```

### Fetch one market's order and fill history from Bash

The API does not use a `/api/trading-history` route and does not default to port 3000. With the default port, use these read-only requests from the repository root or `apps/harvester`:

```sh
# Default port is 4201; replace it if HARVESTER_API_PORT is configured differently.
API_URL="http://127.0.0.1:4201"

# Orders (including open, partially filled, filled, and terminal order records)
curl --fail-with-body -sS "${API_URL}/api/v1/trading/orders?symbol=DOGEUSDT&limit=100" \
  | node -e 'let s=""; process.stdin.on("data", d => s += d); process.stdin.on("end", () => console.log(JSON.stringify(JSON.parse(s), null, 2)))'

# Executed trades/fills and their persisted commission facts
curl --fail-with-body -sS "${API_URL}/api/v1/trading/fills?symbol=DOGEUSDT&limit=100" \
  | node -e 'let s=""; process.stdin.on("data", d => s += d); process.stdin.on("end", () => console.log(JSON.stringify(JSON.parse(s), null, 2)))'
```

No `jq` dependency is required; Node.js formats the JSON. Each response is paginated (maximum `limit=100`); inspect `data.pagination.hasMore` and increment `offset` to retrieve later pages.

The local runtime API starts whenever the Harvester runtime and EventBus are available unless its pre-launch component switch is disabled. Set `components.tradingHistoryApi.enabled: false` in `apps/harvester/config/index.js` to skip listener and API-service initialization on the next launch. This affects only the optional HTTP/WebSocket component; it does not disable relational persistence, accounting, trading, or reconciliation. The default is `true` to preserve existing behavior. If the API is enabled but relational history persistence is unavailable, runtime status, operator snapshots, market data, and provider-account WebSocket snapshots remain available. Persisted order, fill, commission, and metadata resources return HTTP 503 with `HARVESTER_TRADING_HISTORY_PERSISTENCE_UNAVAILABLE`; they never return a fabricated empty history. Diagnose the database failure tracked by [#1854](https://github.com/45s/coinzilla/issues/1854) before expecting persisted history to recover. Do not interpret HTTP 503 or connection refusal as an empty DOGE history.

The API starts with Harvester at `http://127.0.0.1:4201`. It uses Harvester's selected `TRADING_MODE` and `HARVESTER_DATABASE_DIRECTORY`; TESTNET and LIVE remain separate database files. No API token or System UI credential is needed.

The `HARVESTER_API_PORT` setting can change the listener port. The primary host is fixed to `127.0.0.1`; a second socket binds only to `::1` on the same port so `localhost` works when resolved to IPv6. If the IPv6 alias cannot bind, Harvester logs `HARVESTER_API_IPV6_LOOPBACK_UNAVAILABLE`; requests through `127.0.0.1` remain available. The API starts when the active runtime and EventBus are available; relational history persistence is required only for persisted-history resources. The System UI may be served from any valid HTTP port on `localhost`, `127.0.0.1` or `[::1]`. Harvester closes the API listener before closing the shared database connection.

Identical API failures are rate-limited to one error per 60 seconds per method, route, operation and safe provider cause. Every request still receives its original failure response. The next report includes the suppressed count, and the first successful 2xx response for the same route emits an explicit recovery log and clears the failure state.

The Ledger page refreshes its read-only snapshot periodically (currently every five seconds). This can repeat a failed GET while no trading occurs; it is a read-side polling behavior, not evidence of new broker activity. The API failure diagnostic must retain the actual method, route, Ledger operation, provider collection and safe cause classification so repeated polling can be distinguished from persistence or accounting changes.

## Bitunix Futures manual trading console

The local System UI Trading page uses the broker-neutral Harvester routes under `/api/v1/trading/console/:broker/:marketType`. Harvester creates a dedicated diagnostic `BitunixFuturesBroker` instance from `BITUNIX_FUTURES_API_KEY` and `BITUNIX_FUTURES_API_SECRET` only when `BITUNIX_FUTURES_TRADING_CONSOLE_ENABLED=true`; it is deliberately separate from strategy/provider registration and cannot enable Conservative trading or Bitunix production routing. The browser never signs or sends exchange requests. These routes require a local System UI `Origin`, and the API must remain bound to `127.0.0.1` (the API is intentionally unauthenticated for single-user local development; do not expose it to a LAN or public interface). Invalid optional-console configuration or broker construction leaves only the Trading Console unavailable (HTTP 503); it must not prevent the Harvester API or trading runtime from starting.

| Method | Resource | Purpose |
| --- | --- | --- |
| GET | `/api/v1/trading/console/:broker/:marketType/workspace?symbol=BTCUSDT` | Read the active Futures market catalog, account-wide balances/positions/pending orders/TP-SL orders, and the selected market's filters, price and trading settings. `symbol` is optional on the first request; subsequent requests pass the selected symbol. |
| POST | `/api/v1/trading/console/:broker/:marketType/reconcile` | Reconcile the account-wide private session; body contains the selected `{ symbol }`. |
| POST | `/api/v1/trading/console/:broker/:marketType/orders` | Submit one explicitly confirmed order through the selected broker adapter. |

The full trading workspace/order-entry adapter remains `bitunix:futures`; its market selector is populated from `getExchangeMarkets()`, which returns only Bitunix contracts whose status is OPEN and whose API trading flag is enabled. No symbol is hardcoded: any market in the current catalog can be selected. Before an order is dispatched, the broker independently refreshes the market catalog and the selected symbol's exchange filters, and rejects closed, disabled, unknown or invalid markets. Binance Spot is enabled in the Trading page as a merge-only workspace: it exposes the verified market catalog and selected-symbol open LIMIT orders, while direct manual order entry and manual reconciliation remain disabled. Bitunix Futures is LIVE-only and has no TESTNET. The order route requires the configured account to be LIVE, the private user-data session to be reconciled, the literal confirmation `PLACE LIVE ORDER`, the selected exchange-listed symbol, and trade side `OPEN`. The broker's own `allowLiveOrderMutations` gate remains authoritative and defaults to disabled. To enable the connection, an operator must explicitly set `BITUNIX_FUTURES_TRADING_CONSOLE_ENABLED=true`. To enable order submission, an operator must separately set `BITUNIX_FUTURES_ALLOW_LIVE_ORDER_MUTATIONS=true` in the Harvester process environment and restart it; the UI cannot change this setting. Credentials and the opt-in remain server-side only. The console authenticates a private WebSocket session and reads account-wide REST balances and positions plus all pages of pending orders and TP/SL orders (100 rows per page) before acknowledging user-data readiness. A changing pending-order total or an incomplete/invalid page fails reconciliation closed. The exchange does not expose a shared source timestamp/version for these independent resources, so this is a bounded operator reconciliation rather than an atomic account snapshot; private events remain non-authoritative and non-replayable. Order entry nevertheless starts in `RECONCILIATION_REQUIRED` after every Harvester process start; the operator must inspect the live account snapshots and explicitly run the System UI reconciliation action before the first order. After a submission with a confirmed or unknown outcome, the console retains that order's client ID and exact submitted symbol; reconciliation checks `getCanonicalOrder({ symbol: unresolvedSymbol, clientOrderId })`; the order gate remains closed while the canonical status is OPEN, PARTIALLY_FILLED, UNKNOWN, or unavailable, and only a terminal FILLED/CANCELED/EXPIRED result resolves that in-process attempt. If Harvester restarts before an unknown attempt is resolved, process-restart recovery remains UNKNOWN: the order gate stays closed for manual account review and is never automatically reopened by startup snapshots alone. Native private events remain diagnostic, non-authoritative and non-replayable. The first console milestone supports opening LONG/SHORT positions using MARKET or LIMIT orders; closing positions, leverage/margin changes, Binance and Spot are out of scope. Each order uses a unique client ID and is dispatched once; concurrent order submissions are rejected while one dispatch is in flight. An uncertain result is surfaced as UNKNOWN and is never automatically retried; reconcile it through the exchange/account snapshots before any new submission. No engineering agent, automated test or CI job may submit a LIVE mutation.

The System UI debug console records operation inputs, responses, structured errors and elapsed time for troubleshooting. Never add API credentials, signatures, secrets or raw configuration to API responses, logs, fixtures or clipboard diagnostics.

## Ledger execution history

Ledger uses an optional MongoDB database that is separate from the environment-specific SQLite relational trading-history database. Configure `HARVESTER_LEDGER_MONGODB_URI` (and optionally `HARVESTER_LEDGER_MONGODB_DATABASE`, default `coinzilla_ledger`) in Harvester's local environment. The URI may contain credentials and must never be committed or exposed in logs. If MongoDB is not configured or cannot be prepared, Harvester trading continues and Ledger resources return HTTP 503 with a stable unavailable code; they never return a fabricated empty history.

| Method | Resource | Purpose |
| --- | --- | --- |
| GET | `/api/v1/trading/ledger` | Market summaries, active positions and recent persisted executions across configured provider accounts |
| GET | `/api/v1/trading/ledger/sync-status` | Durable one-shot history synchronization status for each configured account |
| GET | `/api/v1/trading/ledger/storage-status` | Bounded read-only MongoDB round-trip and collection record-presence diagnostics |
| POST | `/api/v1/trading/ledger/sync` | Start a read-only historical order/fill synchronization for configured account scopes |

The sync request has no body and returns HTTP 202 with one result per configured account. A result may be `running`, `already_running`, or `unavailable`. Startup and manual System UI requests share the same per-account synchronizer and concurrency guard. Poll the status resource for durable progress: current market, the last persisted ORDER_ID and its market, latest execution ID/time, inserted/duplicate counts, failed markets, run timestamps and last successful sync timestamp. The first run under reconciliation version 1 replays the provider's earliest queryable order history without deleting existing Ledger records. Each order is upserted with all its order-scoped execution pages before the ORDER_ID checkpoint advances. Later runs re-fetch the saved ORDER_ID inclusively, so late fills on the anchor order are discovered. Trade IDs are used only for pagination within that order and as diagnostic watermarks, never as the global continuation checkpoint. A failed page or write leaves the order anchor retryable. API page exhaustion does not prove lifetime history or retention completeness. Binance is currently the only supported canonical history provider; Bitunix Spot remains unavailable to canonical Ledger synchronization. Its order history uses page/pageSize/total and opaque string ORDER_IDs; its per-order deal endpoint documents one data object without pagination or an all-partial-matches guarantee. It requires a separate provider-specific reader and verified execution completeness before activation. See the [Bitunix Spot order API](https://www.bitunix.com/api-docs/spots/en_us/order/). Synchronization reads broker history only; it never places, modifies or cancels orders. Repeated imports are idempotent by environment, provider type, provider instance, account, market and broker execution ID.

New broker-confirmed fills are also ingested automatically while the local API is running. Harvester publishes the canonical `execution.fill_applied` lifecycle event after successful fill accounting; the Ledger adapter resolves the event's provider/account scope and canonical market metadata, then asynchronously upserts the execution into MongoDB. Each partial fill is a separate execution. This event consumer shares the same deterministic identity and immutable-fact conflict checks as historical synchronization, so running **Sync history** after live ingestion is safe and does not duplicate records. A persistence failure is logged and does not block trading; shutdown drains queued fill deliveries and waits for in-flight writes before closing MongoDB. Use **Sync history** to reconcile events missed while MongoDB or the API was unavailable.

When a Ledger API operation fails, the server log identifies the HTTP method, route and Ledger operation. If the provider supplies safe operation/collection/table context, the log includes those fields and a bounded safe cause classification derived from native error codes or known error patterns. Raw provider messages, connection strings, credentials, database paths and arbitrary records are never logged. Check `GET /api/v1/trading/ledger/storage-status` to distinguish a disconnected store from an accounting projection failure.

The storage-status resource is independent of broker synchronization. It performs a bounded read-only round-trip against `ledger_executions`, `ledger_orders`, `ledger_history_sync_cursors`, and `ledger_sync_status`, then reports `connected`, `not_configured`, or `unavailable`, the configured database name, check timestamp, round-trip latency, and whether each collection contains records. A connected database with no execution records is distinct from an unavailable database. The probe does not insert test data, create collections, call a broker, or return the MongoDB URI, credentials, host, raw driver error, or secret-bearing diagnostics. A non-empty URI alone is never reported as a successful connection.

All execution values and calculated accounting values are decimal strings. System UI clients must not convert them to JavaScript numbers. The read model calculates weighted-average cost basis from immutable execution facts and returns per-market summaries and remaining positions; it does not combine different quote assets into one account-wide P&L total. Accounting is marked unavailable for a market when required commission valuation or execution facts are incomplete or inconsistent.

## Binance execution-derived positions

The System UI's Binance tab uses the separate read-only endpoint:

| Method | Resource | Purpose |
| --- | --- | --- |
| GET | `/api/v1/exchanges/accounts/{providerInstanceId}/positions` | Fee-aware Binance Spot positions calculated from paginated broker trade history and current Spot ticker prices |

The endpoint reads the already-connected Binance Spot account runtime for configured symbols. It does not read MongoDB Ledger executions, derive cost basis from wallet balances, or place/modify/cancel orders. It applies exact-decimal weighted-average accounting, includes realized/unrealized PnL and commissions, and returns explicit available/partial/unavailable states when history, fees, accounting facts or prices are incomplete. Successful and partial responses are cached briefly; `?refresh=true` bypasses that cache. The scan is symbol-scoped to configured markets and cannot prove account-wide completeness for delisted or unconfigured symbols. The response reports that limitation rather than presenting the result as a complete account inventory.

## Local-only security boundary

The trading-history/operator HTTP resources and WebSocket have no authentication. This is a deliberate local-only tradeoff for a single-user development machine, not a production or remote-host configuration. The optional YouTube Manager routes are a separately secured exception: they require local pairing and a session cookie, CSRF validation and strict Host/Origin checks. Its persistence is an independent YouTube-owned SQLite database, not the trading-history database. The listener is fixed to IPv4 (`127.0.0.1`) and IPv6 (`::1`) loopback sockets; HTTP CORS, WebSocket upgrades, and operator commands accept only HTTP origins on exact `localhost`, `127.0.0.1` or `[::1]` hosts, on any valid port. External and LAN origins remain rejected. Do not expose this listener through a reverse proxy, container port mapping, LAN interface, or public host.

Persisted-history resources are read-only. The same local server also exposes the existing operator-control contract, limited to explicit BUY pause/resume commands; it does not submit or cancel exchange orders.

## Versioned resources

All paths begin with `/api/v1`. Successful responses use:

```json
{
  "ok": true,
  "data": {}
}
```

Errors use a stable code and a safe message:

```json
{
  "ok": false,
  "error": {
    "code": "HARVESTER_TRADING_HISTORY_QUERY_INVALID",
    "message": "Trading-history query parameters are invalid."
  }
}
```

| Method | Resource | Purpose |
| --- | --- | --- |
| GET | `/api/v1/trading/metadata` | Selected environment and local counts for orders, fills, and commissions |
| GET | `/api/v1/trading/orders` | Paginated order records |
| GET | `/api/v1/trading/orders/:id` | One order by its persisted record ID |
| GET | `/api/v1/trading/fills` | Paginated individual execution records |
| GET | `/api/v1/trading/fills/:id` | One execution with its persisted commission facts |
| GET | `/api/v1/trading/commissions` | Paginated commission facts joined to their execution context |
| WS upgrade | `/api/v1/trading/events` | live provider account/order snapshots and persisted-history invalidation notifications |

List resources return `data.items` and `data.pagination`:

```json
{
  "ok": true,
  "data": {
    "items": [],
    "pagination": {
      "limit": 50,
      "offset": 0,
      "total": 0,
      "hasMore": false
    }
  }
}
```

### Pagination and filters

- `limit` defaults to 50 and is bounded from 1 to 100.
- `offset` defaults to 0 and must be a non-negative safe integer.
- Ordering is deterministic: newest exchange timestamp (falling back to local observation time), then persisted ID as a stable tie-breaker.
- Unknown and repeated query parameters are rejected.
- Filter comparisons use exact persisted values.

| Resource | Supported filters |
| --- | --- |
| Orders | `symbol`, `side`, `status`, `providerType`, `providerInstanceId`, `accountId`, `strategyId` |
| Fills | `symbol`, `side`, `providerType`, `providerInstanceId`, `accountId`, `strategyId`, `commissionStatus` |
| Commissions | `symbol`, `side`, `assetCode`, `providerType`, `providerInstanceId`, `accountId`, `strategyId` |

For example:

```http
GET /api/v1/trading/orders?symbol=BTCUSDT&side=BUY&status=FILLED&limit=25&offset=0
GET /api/v1/trading/commissions?assetCode=BNB&limit=50&offset=0
```

Record identifiers are URL path segments and must be percent-encoded by clients when they contain reserved characters.

## Real-time WebSocket messages

Connect to `ws://127.0.0.1:4201/api/v1/trading/events` or `ws://localhost:4201/api/v1/trading/events` on the same local API port. Both IPv4 and IPv6 loopback sockets share the same WebSocket adapter and EventBus subscriptions. The socket is mounted on the existing loopback listener and does not start a second process, database connection, or broker connection.

### Live exchange-account snapshots

Every new WebSocket client receives an initial `exchange-accounts.snapshot` message. Harvester reads only the account readers composed from provider runtimes that are already running; it never constructs a broker or opens a new exchange connection for System UI clients.

```json
{
  "type": "exchange-accounts.snapshot",
  "observedAt": "2026-11-22T10:00:00.000Z",
  "accounts": [{
    "providerInstanceId": "binanceTestnet",
    "providerType": "binance",
    "accountId": "binance-primary",
    "environment": "testnet",
    "connected": true,
    "accountSnapshot": { "sourceTime": "2026-11-22T09:59:59.000Z", "balances": [] },
    "openOrders": [],
    "errors": {}
  }]
}
```

Each account includes provider/account identity, environment and connection state, the current balance snapshot, the current account-wide open-order list, and an `errors` object. Financial values are passed through without binary floating-point conversion. A successful empty `balances` or `openOrders` array means the reader successfully reported no rows. If a read fails or returns a malformed result, its corresponding snapshot is `null` and `errors.accountSnapshot` or `errors.openOrders` contains a safe explanation; Harvester never turns a failed read into an empty list. One provider's read failure does not hide successful snapshots from other providers.

After `account.snapshot_captured` or `account.open_orders_captured`, connected clients receive an `exchange-accounts.updated` message containing a fresh snapshot of every configured account reader. The initial snapshot is also sent when the provider list is empty, allowing clients to show an honest no-provider state. Every successful reconnect receives a new initial snapshot; clients do not need to send a request frame.

These are current runtime observations, not persisted history, accounting evidence, or durable replay. Messages can be missed while disconnected; the next connection's initial snapshot reconciles the current account view. No account/order mutation command is accepted over this socket.

### WebSocket framing and resource limits

Server-to-client messages use RFC 6455 unmasked final frames and the protocol's three payload-length forms: inline 7-bit lengths (0–125 bytes), 16-bit extended lengths (126–65,535 bytes), and 64-bit extended lengths (65,536 bytes and above). Lengths are calculated from the UTF-8 encoded payload bytes, not JavaScript string characters. Large snapshots are sent as complete messages; the server never truncates a snapshot to fit a frame header.

The local API applies explicit outbound resource limits:

- A serialized JSON WebSocket message may contain at most **1 MiB** of UTF-8 payload. A larger application message is rejected by closing only that client with WebSocket status **1009 (message too big)**. The server does not split, truncate, or publish a partial snapshot.
- The per-client socket write queue is bounded at **2 MiB**. If another complete frame would exceed that queue budget, the slow client is closed with status **1013 (try again later)**.
- A JSON serialization, frame-encoding, or synchronous socket-write failure closes only the affected client with status **1011 (internal error)**. Client cleanup removes its heartbeat and subscription membership; the HTTP listener, Harvester process, and other clients remain available.
- Client close, heartbeat, and pong control-frame writes use the same protocol encoder and contain synchronous socket failures at the client boundary.

These limits are transport safeguards, not limits on exchange account contents or trading data. If a valid snapshot exceeds the application message cap, the client must reconnect after the source payload is corrected or the documented contract is deliberately revised; the server never reports a truncated snapshot as complete.

### Live Bots operator snapshots

The same socket streams the authoritative runtime, configured-market, and Portfolio read models used by the Bots workspace. A new client receives a complete `bots.snapshot` message; every relevant application/runtime notification produces a newer full `bots.state.updated` message. The server subscribes before accepting upgrades. If an invalidation arrives during a read, the captured revision is sent first and the latest invalidation is coalesced into a follow-up read/update, so the initial snapshot and subsequent state change are both observable without losing the newer state.

```json
{
  "type": "bots.snapshot",
  "version": 1,
  "revision": 12,
  "observedAt": "2026-11-24T09:00:00.000Z",
  "data": {
    "status": {
      "ok": true,
      "data": {
        "observedAt": 120000,
        "runtimeState": "RUNNING",
        "tradingEnabled": true,
        "userData": { "ready": true, "status": "READY" },
        "readiness": { "state": "READY", "blockers": [] },
        "markets": { "configured": 0, "enabled": 0, "blocked": 0 }
      }
    },
    "markets": {
      "ok": true,
      "data": {
        "observedAt": 120000,
        "tradingEnabled": true,
        "userDataReady": true,
        "userDataStatus": "READY",
        "markets": []
      }
    },
    "portfolio": {
      "ok": true,
      "data": { "observedAt": 120000, "positions": [] }
    }
  }
}
```

The versioned envelope contains a monotonically increasing server-process revision and a sampling timestamp. `bots.state.updated` carries the same complete status/markets/portfolio data shape as `bots.snapshot`; it is not a partial delta. A Harvester process restart begins a new revision epoch; after the socket reconnects, the System UI accepts the new connection's full snapshot before comparing later revisions. The stream intentionally does not publish every market-price tick; `latestPrice` and `priceFresh` reflect the read model at the time of the latest state-triggered snapshot. Resource values are the existing application query DTOs: runtime status from `getStatus`, market readiness/control state from `getMarkets`, and Portfolio positions/recovery accounting from `getPositions`. Decimal financial values remain strings. The WebSocket adapter does not query the broker, construct an exchange connection, derive strategy registrations, or calculate financial values.

If any required read fails or is malformed, the server sends `bots.snapshot.unavailable` for the initial read or `bots.state.updated.unavailable` for a follow-up update, with the same versioned envelope and an explicit per-resource `ok: false` error. A failed read is never converted into an empty market or Portfolio list. The System UI retains its last complete snapshot as stale (or unavailable before the first complete snapshot) and disables commands until a complete snapshot is received again.

Snapshots are sampled after the explicit `harvester.operator_buy_control_completed` application event and relevant process/configuration, broker connection/subscription, user-data-readiness, market-rule, fill/accounting, recovery-cycle, and account-audit notifications. The operator event is published only after the existing BUY-control application use case succeeds. Its payload distinguishes `scope: "MARKET"` with a symbol from `scope: "GLOBAL"` without a symbol, and records `action: "PAUSE"` or `"RESUME"`. Strategy safety pauses are not operator BUY-control events and are not represented as operator commands.

The socket remains read-only: no command frame is accepted. Market/global BUY controls still use the existing confirmation-gated HTTP `POST /api/v1/trading/operator/commands` endpoint. After a successful command, the application event triggers a new full snapshot. The System UI tracks WebSocket connection health separately from snapshot freshness, ignores duplicate/out-of-order revisions, uses bounded reconnect backoff, and receives a fresh complete snapshot on every reconnect. No REST polling or manual refresh is required for the Bots workspace.

### Persisted-history invalidations

The same socket may receive resource-only `trading-history.updated` messages:

```json
{
  "type": "trading-history.updated",
  "resources": ["orders"]
}
```

The `resources` array contains one or more of `orders`, `fills`, and `commissions`. Order notifications are published only after an order-history repository upsert succeeds. Fill notifications are published only after the fill and its commission facts have been persisted successfully; they invalidate both `fills` and `commissions`. Failed persistence writes never produce success notifications.

These messages are invalidation hints, not a durable event stream:

- EventBus delivery is in-memory and best-effort. Messages can be missed while disconnected or when a process/socket fails.
- There are no replay cursors, acknowledgements, exactly-once guarantees, or client-side event offsets.
- HTTP trading-history list/detail resources remain authoritative for persisted Orders, Fills, and Commissions.
- Clients of persisted-history resources must fetch fresh HTTP snapshots after initial WebSocket connection and every reconnect, and refresh the currently displayed resource when a matching invalidation arrives.
- Do not use invalidation messages as accounting, audit, or exchange evidence.

The Exchanges and Open Orders System UI pages consume full account snapshots over WebSocket only and make no HTTP requests. The Bots workspace consumes versioned operator snapshots over WebSocket and sends confirmed commands over HTTP; the legacy Operator page retains its existing REST contract. The server closes active sockets before the HTTP listener and shared database are shut down. System UI WebSocket clients use bounded reconnect backoff and display live, reconnecting, and offline states.

## Data semantics

- Orders are exchange instructions with their persisted lifecycle facts.
- Fills are individual applied executions. A fill is never reconstructed from an order's cumulative executed quantity.
- Commissions are the actual stored commission facts associated with a fill.
- Decimal financial values are returned as strings. Clients must not convert them to binary floating-point numbers for accounting or comparisons.
- Unknown or unavailable values remain `null`; they are not replaced with zero.
- The persisted `id` is an opaque composite identity key; clients should display exchange order/trade IDs or client order IDs as human-readable references.
- A fill's `orderId` may be `null` until its matching order projection is observed. The fill remains queryable and retains available `exchangeOrderId` and `clientOrderId` values.
- Order average execution price is `null` unless an actual canonical value was persisted.
- Commission quote valuation is `null` unless an actual supplied valuation was persisted. The API does not estimate fees or valuations.
- Strategy, position, and cycle attribution is returned only when the persisted relationship is verified. Missing attribution stays `null`.
- Metadata counts describe rows in the selected local database only. They do not certify exchange-history completeness, account-wide coverage, or delisted-market history.

This persisted-history contract intentionally covers only existing `orders`, `fills`, and `fill_commissions` records. It does not persist account snapshots, introduce `sessions` or `errors` tables, add order controls, or perform broker/exchange operations. Current account and open-order snapshots are runtime-only WebSocket observations.

## Stable error codes

| HTTP status | Code | Meaning |
| --- | --- | --- |
| 400 | `HARVESTER_TRADING_HISTORY_QUERY_INVALID` | Unsupported filter, invalid identifier, or invalid pagination |
| 404 | `HARVESTER_TRADING_HISTORY_RECORD_NOT_FOUND` | The requested persisted record does not exist |
| 404 | `HARVESTER_TRADING_HISTORY_ROUTE_NOT_FOUND` | The API resource is not implemented |
| 405 | `HARVESTER_TRADING_HISTORY_METHOD_NOT_ALLOWED` | The resource does not support the requested method |
| 500 | `HARVESTER_TRADING_HISTORY_QUERY_FAILED` | Application query failed |
| 500 | `HARVESTER_TRADING_HISTORY_API_REQUEST_FAILED` | Unexpected transport failure |

## Architecture boundary

The dependency direction is:

```text
HTTP transport
    |
Harvester application queries
    |
Application query-repository port
    |
Harvester relational query adapter
    |
Existing orders / fills / fill_commissions tables
```

HTTP request handling and response serialization stay in the transport adapter. Query validation and application error codes stay in the application layer. SQL and row mapping stay in Harvester infrastructure. The Harvester domain does not depend on the HTTP framework, route names, UI, or consumer identity.

The HTTP and WebSocket listener runs inside the existing Harvester process and is owned by the process composition root. HTTP exposes the versioned GET resources listed above. The WebSocket adapter subscribes to persisted-history invalidations, account-monitor update notifications, and application/runtime events that invalidate the Bots operator snapshot. It reads account snapshots only through the already-composed provider-account reader functions; it does not create schema, change trading readiness, construct brokers, or own the shared database connection.

## Verification

The API and WebSocket tests use temporary SQLite files, fake application dependencies, account-reader stubs, an in-memory EventBus, native WebSocket clients, and ephemeral loopback ports. Tests verify initial account snapshots, per-provider read-failure isolation, refreshed snapshots after account-monitor notifications, versioned Bots snapshots, snapshot-read race protection, reconnect synchronization, operator BUY-control event scope, persisted-history invalidation ordering, and socket lifecycle. System UI Exchanges/Open Orders tests prove WebSocket-only snapshot consumption, filters, favourites, details, and reconnect refresh. Tests do not connect to an exchange or require credentials.

## Operator API

The same local listener exposes the application-level operator facade under `/api/v1/trading/operator`:

- `GET /status`, `GET /markets`, `GET /portfolio`, `GET /orders`, and `GET /balances` return read-only Harvester snapshots.
- `POST /commands` accepts `{ "command": "pause", "symbol": "BTCUSDT", "requestId": "..." }` or the global commands `pauseallbuys` / `resumeallbuys`. `unpause` maps to the existing market resume use case.

Commands delegate to the existing operator application facade and never call the exchange from the System UI. The System UI presents an explicit confirmation step before sending a mutation. These endpoints are available only through the loopback listener; do not expose this unauthenticated development API outside the local machine.

## Public Bitunix Futures market data

The same loopback-only Harvester HTTP listener exposes a read-only public market-data snapshot for the System UI Market Screener:

| Method | Resource | Purpose |
| --- | --- | --- |
| GET | `/api/v1/markets/bitunix/futures` | Bitunix Futures contract metadata joined with public ticker fields |

Harvester requests Bitunix's public HTTPS REST endpoints:

- `GET https://fapi.bitunix.com/api/v1/futures/market/trading_pairs`
- `GET https://fapi.bitunix.com/api/v1/futures/market/tickers`

These requests require no API key and use no authenticated/private endpoints. The adapter applies a bounded request timeout and returns a safe `502 HARVESTER_MARKET_DATA_UPSTREAM_UNAVAILABLE` response when Bitunix is unavailable or returns a malformed response.

The response contains `data.provider`, `data.marketType`, `data.observedAt`, and `data.markets[]`. Each market exposes the exchange's symbol, base/quote assets, contract status, API-trading support, maximum leverage, last/mark/open/high/low prices, and base/quote volumes where returned. Numeric exchange values remain strings.

Movement fields are pass-through only:

- `change24h` is passed through from Bitunix's public Futures WebSocket `tickers` channel field `r`, which is the exchange's rolling 24-hour fluctuation. The value is not rounded or recalculated.
- `change5m`, `change1h`, and `change4h` are populated only if those exact native fields are present in the ticker response. The documented public REST ticker and WebSocket ticker channels do not provide those windows, so they are currently returned as `null` and shown as `N/A`.
- Harvester subscribes to the public `tickers` channel over `wss://fapi.bitunix.com/public/`, in batches respecting Bitunix's 300-channel-per-connection limit. Each connection is a bounded one-shot snapshot and is closed after the initial ticker data or timeout; a stream failure does not hide the REST market snapshot.
- No candle history is fetched, and no percentages are calculated or inferred from open/last prices.

The System UI's Market Screener uses this Harvester endpoint; it never calls Bitunix from the browser. Favourites are stored in separate source-specific browser cookies and are not persisted by Harvester. This public market-data capability is independent of Bitunix execution-provider admission tracked by [#1185](https://github.com/45s/coinzilla/issues/1185); it does not register a broker, enable order placement, or change trading behavior.

## Broker-neutral trading console

The local listener exposes a separate operator-facing trading-console contract:

| Method | Resource | Purpose |
| --- | --- | --- |
| GET | `/api/v1/trading/console/:broker/:marketType/workspace` | Read the selected broker's trading workspace |
| POST | `/api/v1/trading/console/:broker/:marketType/reconcile` | Reconcile the selected broker's private account session |
| POST | `/api/v1/trading/console/:broker/:marketType/orders` | Submit one explicitly confirmed order through the selected broker adapter |

The HTTP adapter is broker-neutral: it enforces the loopback System UI origin, bounded JSON input, explicit order confirmation, safe error serialization and unknown-outcome reporting. It does not encode exchange symbols, market rules, provider error codes or exchange transport. Provider-specific order validation and exchange communication belong to the configured broker adapter and the existing `@coinzilla/brokers` implementation.

Bitunix Futures retains its full manual order-entry workspace. Binance Spot is registered as a merge-only Trading workspace: GET workspace exposes the verified market catalog and selected-symbol mergeable orders, while direct manual order submission and manual reconciliation remain disabled. The Trading page displays the Binance Spot order list and merge controls for one active Binance account; the Open Orders page supports account-scoped selection across multiple Binance accounts. The adapter uses the active Harvester account runtime's already-connected Binance broker port and does not create a second broker connection.

| Method | Resource | Purpose |
| --- | --- | --- |
| POST | `/api/v1/trading/console/binance/spot/merge-preview` | Read-only authoritative preview for selected Binance Spot broker order IDs |
| POST | `/api/v1/trading/console/binance/spot/merge` | Explicitly confirmed cancel-and-replace for the selected Binance Spot orders |

Both request bodies include `sourceOrderIds`, `symbol`, `providerInstanceId`, `accountId` and `environment`. Binance order IDs are symbol-scoped, not globally unique; Harvester binds each selected ID to the submitted symbol and verifies the exact symbol/order-ID response before mutation. The merge request additionally includes the literal confirmation `MERGE SELECTED ORDERS`. Harvester validates the identity against the active runtime before reading or mutating any order; a mismatch is rejected. The browser never supplies order details, filters, TIF or execution policy as authoritative data.

The Binance adapter reads exact manual-order snapshots using the Brokers-owned `getManualOpenOrders({ symbol })` / `getManualOrder({ symbol, orderId })` contract. Only ordinary GTC LIMIT orders with verified immutable execution attributes are eligible. It reads current symbol filters and side-specific dynamic price bounds before cancellation, calculates exact combined remaining quantity and weighted price without rounding, re-reads every source immediately before mutation, verifies each cancellation and its unchanged fill quantity, then submits one GTC LIMIT replacement and reads it back. Any changed order, fill race, rejection, unsupported attribute, unknown mutation outcome or failed readback stops the workflow. Unknown outcomes are not retried automatically. They set the active runtime to `RECONCILIATION_REQUIRED` and block subsequent preview/execution until the operator reconciles live Open Orders and restarts Harvester; normal account/private-session recovery still gates new mutations.

Preview is read-only. Merge execution requires the active Harvester private user-data session to be reconciled and the separate server-side opt-in `BINANCE_TRADING_CONSOLE_ALLOW_ORDER_MUTATIONS=true`; it defaults to false and cannot be changed from the UI. This flag does not bypass the broker/runtime readiness barrier. Bitunix Spot, Bitunix Futures and all other providers remain unavailable for merge until their provider-owned exact order/readback capabilities are implemented. No engineering agent, automated test or CI job submits LIVE or TESTNET mutations.

Structured diagnostics identify each merge stage (`merge.preview`, `replacement.calculate`, `source-orders.read`, `preflight.re-read`, `source-cancellation.dispatch`, `source-cancellation.readback`, `market-rules.snapshot`, `replacement.dispatch`, `replacement.readback`, and `merge.execution`), account scope, symbol, source IDs/count, replacement terms, duration, stable error code and mutation outcome. Completed merge execution is logged at info level; blocked, failed and unknown outcomes are warnings. Credentials, signatures, raw provider payloads and secrets are never logged. Each request owns an isolated symbol-to-order-ID map, and mutation execution is serialized per active runtime.

## Compact Ledger API and full rebuild

| Method | Route | Responsibility |
| --- | --- | --- |
| GET | `/api/v1/trading/ledger` | Read compact market summaries, active/closed positions, pending/unresolved orders, coverage and projection convergence. Existing legacy execution records are read-only compatibility data. |
| GET | `/api/v1/trading/ledger/sync-status` | Read durable per-account progress, last successful sync, stable failures and missing required stores. |
| GET | `/api/v1/trading/ledger/storage-status` | Read independent MongoDB/SQLite health, collection presence and required-store availability. |
| POST | `/api/v1/trading/ledger/sync` | Start incremental broker-history reconciliation. |
| POST | `/api/v1/trading/ledger/rebuild` | Start a deterministic staged broker-history reconciliation. |

The sync and rebuild POSTs use the same synchronization service and account-scoped concurrency guard. HTTP 202 means accepted, not completed. When one required store is absent or unavailable at coordinator creation but another is healthy, the healthy store continues and the durable run status is `partially_completed`; the unavailable store is named and the UI does not claim convergence. A runtime failure during a composite cursor read fails closed. If a cursor write reaches only one peer, the operation reports failure; after recovery, the minimum/null cursor forces safe replay. When all stores are available, page writes are fanned out to each before a shared cursor advances.

A rebuild seeds its staging aggregate from the most advanced consistent existing position across available stores, then replays broker history. The repository applies only fills newer than that baseline watermark. This prevents a broker-retention-limited response from replacing known older accounting or skipping newer fills. A new store without a baseline is built from the earliest history the broker returns. A failed or interrupted rebuild never replaces the active projection. Coverage remains `available_history_only` unless the broker proves the earliest retention boundary; successful pagination is not a claim of lifetime completeness.
