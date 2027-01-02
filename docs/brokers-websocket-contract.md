# Broker package: Binance WebSocket contract

## Source layout

The current source tree has a physical Domain / Application / Infrastructure split. All Binance-specific runtime, protocol, configuration, session, and DTO/Entity adapter code now lives under `src/infrastructure/binance/spot/`. The existing `broker-websocket` internal structure is preserved; this move does not redesign its protocol clients.

```text
packages/brokers/src/
├── index.js
├── broker.core.js
├── broker.core.test.js
├── broker-core-missing-methods.test.js
├── domain/
│   ├── user-data-recovery-policy.js
│   └── user-data-recovery-policy.test.js
├── application/
│   ├── ports/
│   │   ├── user-data-client-port.js
│   │   └── user-data-client-port.test.js
│   ├── user-data-session.js
│   └── user-data-session.test.js
├── infrastructure/
│   └── binance/
│       ├── adapters/
│       │   ├── adapt-canonical-fill.js
│       │   ├── adapt-canonical-order.js
│       │   ├── adapt-fill.js
│       │   ├── adapt-order.js
│       │   ├── adapt-spot-asset.js
│       │   ├── adapt-spot-balance.js
│       │   ├── normalize-binance-id.js
│       │   └── *.test.js
│       ├── broker-websocket/
│       │   ├── index.js
│       │   ├── broker.js
│       │   ├── broker.*.test.js
│       │   ├── broker.integration.js
│       │   ├── config/
│       │   ├── constants/
│       │   ├── helpers/
│       │   │   └── adapters/
│       │   │       ├── adapt-kline.js
│       │   │       └── adapt-kline.test.js
│       │   ├── tests/
│       │   │   ├── subscribe-for-prices.test.js
│       │   │   ├── subscribe-for-prices-liveness.test.js
│       │   │   ├── user-data-session.setup.test.js
│       │   │   ├── user-data-session.recovery.test.js
│       │   │   ├── user-data-session.reconciliation.test.js
│       │   │   ├── user-data-session.cleanup.test.js
│       │   │   └── user-data-session.integration.js
│       │   ├── test-helpers/
│       │   └── utils/
│       │       ├── market-stream-liveness.js
│       │       ├── market-stream-liveness.test.js
│       │       ├── rpc-client.js
│       │       ├── runtime.js
│       │       ├── signature.js
│       │       ├── streams-client.js
│       │       ├── streams-client.heartbeat.test.js
│       │       ├── streams-client.lifecycle.test.js
│       │       ├── streams-client.protocol.test.js
│       │       ├── streams-protocol.js
│       │       ├── subscribe-for-prices.js
│       │       ├── transport.js
│       │       └── transport.heartbeat.test.js
│       ├── index.js
│       ├── user-data-client-adapter.js
│       └── user-data-client-adapter.test.js
```

The lifecycle implementation and its direct unit tests live together in `src/application/user-data-session.js` and `src/application/user-data-session.test.js`; these tests exercise the injected client port without constructing a Binance broker. Broker-level setup/recovery/reconciliation/cleanup suites and the opt-in integration test live under `src/infrastructure/binance/spot/broker-websocket/tests/` because they exercise the concrete broker/application composition. Their shared deterministic fixtures remain under `broker-websocket/test-helpers/`.

## Ownership and conventions

- `src/domain/user-data-recovery-policy.js` owns the pure, exchange-neutral recovery-completion policy.
- `src/application/user-data-session.js` owns subscriber lifecycle, reconnect/recovery coordination, and reconciliation acknowledgement state.
- `src/application/ports/user-data-client-port.js` owns the exchange-neutral client capability required by the application session.
- `src/infrastructure/binance/spot/user-data-client-adapter.js` implements that port and owns Binance RPC/event-envelope translation for user-data.
- `infrastructure/binance/spot/broker-websocket/broker.js` is the public broker facade and current composition boundary. It coordinates the RPC/Streams clients and preserves public result/callback contracts. Keep simple RPC methods cohesive; extract only a demonstrated composition seam or a distinct stateful/application responsibility.
- `infrastructure/binance/spot/broker-websocket/config/` owns validated runtime configuration; `BinanceWebSocketConfig` is Coinzilla-owned and does not depend on the removed Binance SDK.
- `infrastructure/binance/spot/broker-websocket/constants/` owns fixed Binance endpoint values.
- `infrastructure/binance/spot/broker-websocket/helpers/` owns Binance request construction and protocol-specific event/response adaptation.
- `helpers/adapters/adapt-kline.js` maps Binance historical klines and live Kline stream events into one immutable, exchange-neutral candle shape; its direct tests cover payload validation and OHLC invariants.
- `infrastructure/binance/spot/broker-websocket/utils/` owns low-level protocol/runtime infrastructure: RPC, Streams, transport, signing, and runtime guards.
- `src/infrastructure/binance/spot/adapters/` maps Binance order/fill/account DTOs into shared Entities and normalizes Binance IDs. These are exchange-specific infrastructure mappings even though some outputs are canonical Entities.
- `broker-websocket/tests/` groups broker-operation contract tests; focused module tests remain colocated with their implementation.
- `broker-websocket/test-helpers/` contains test-only fakes shared by broker tests; it is not part of the package's public API.

The legacy REST broker, REST signing/query helpers, REST listen-key stream client, and historical-price REST script remain removed. The pure event adapters under `helpers/adapters/` are retained because the active WebSocket user-data session uses their data-mapping behavior; they do not restore the legacy transport or REST flow.

- `apps/harvester`, which wraps `BinanceWebSocketBroker` in its own infrastructure adapter and implements Harvester's application-owned `BrokerPort`.

## Binance Spot manual-order merge capability

The Binance Spot broker exposes optional `getManualOpenOrders({ symbol })` and `getManualOrder({ symbol, orderId })` reads for the Trading Console replacement workflow. They are separate from the legacy `Order` compatibility projection and preserve exact decimal strings, time-in-force, expiry and supported immutable execution policy. Both methods validate requested symbol/order identity. Missing required fields, malformed decimals, duplicate open-order IDs, unknown order status/type/side, iceberg quantity, conditional or linked OCO/OTO order-list fields, smart-order-routing or strategy-managed fields, and unsupported self-trade-prevention values fail closed. The generic Harvester merge use case is the only owner of merge policy; the Binance adapter owns raw DTO validation and protocol details.

## Bitunix Spot capability contract

The package exports `BitunixSpotBroker`, `BitunixSpotConfig`, and the separate `BitunixSpotWebSocketClient`. The REST-backed broker exposes a partial query surface plus direct single-order REST placement and cancellation. The complete canonical execution lifecycle, client-order-ID support, and continuous market/private event streams remain unsupported. Its supported operations and explicit boundaries are:

| Broker method | Bitunix operation | Constraint |
|---|---|---|
| `getBalances()` | `GET /api/spot/v1/user/account` | Raw JSON balance numeric tokens are preserved as decimal strings before canonical entity construction; no source update timestamp. |
| `getAssets()` | `GET /api/spot/v1/user/account` | Legacy `Coin.value` compatibility projection: free + locked amounts are added exactly, converted to JavaScript `Number`, and exact zero balances are omitted. Use `getBalances()` for exact decimal financial values; `getAssets()` is not for reconciliation. |
| `getUserInfo()` | Signed `GET /api/spot/v1/user/info` | Private API-key identity lookup with no parameters. The optional UID may be null; int64 numeric tokens are parsed losslessly and returned as exact decimal strings. This is not an account snapshot and adds no balance, position, or update timestamp. |
| `getExchangeMarkets()` | Unsigned `GET /api/spot/v1/common/coin_pair/list` | Public catalog read with no authentication or query parameters. Includes only pairs explicitly marked open (unknown states are excluded); derives each pair symbol from base+quote. A supplied optional `symbol` must be a non-empty string matching that identity. |
| `getSymbolFilters({ symbol })` | Unsigned `GET /api/spot/v1/common/coin_pair/list` | Returns the unique raw Bitunix metadata row plus normalized `symbol`, not a Binance filter DTO. Requires base/quote identity; rejects duplicate rows and a supplied malformed or mismatched `symbol`. Validates optional `minPrice`/`minVolume` as exact non-negative decimal strings (zero preserved; missing/null remains unknown), `basePrecision`/`quotePrecision` as safe non-negative integer counts, and `precisions[]` as exact non-negative decimal strings. Preserves raw values and unknown fields. Precision metadata is not a tick size, step size, or depth increment; undocumented maximum fields remain unsupported. The Harvester adapter separately maps `minPrice` to `MIN_NOTIONAL` and `minVolume` to `MIN_QUANTITY`. Closed status is preserved by this lookup; only explicitly open pairs enter `getExchangeMarkets()`. |
| `getOpenOrders({ symbol })` | `POST /api/spot/v1/order/pending/list` | Symbol required. Accepts documented single-object and array row shapes; explicit `[]` is empty, while missing or `null` data is rejected. The REST page describes `data` as an optional object; the Spot WebSocket example and Chinese REST page show an array. |
| `getOrderHistory({ symbol, status?, side?, type?, startTime?, endTime?, page?, limit? })` | `POST /api/spot/v1/order/history/page` | Symbol required; no exact order-ID filter. Canonical statuses (`OPEN`, `FILLED`, `PARTIALLY_FILLED`, `CANCELED`, `PARTIALLY_FILLED_CANCELED`), sides (`BUY`, `SELL`) and types (`LIMIT`, `MARKET`) are translated to Bitunix numeric codes inside the adapter. Requires positive safe-integer request `page` and optional `limit` values before I/O; validates non-negative safe-integer `total`, positive integer `pageNum` (number or integer-valued decimal string, including harmless surrounding whitespace) matching the requested page, and the `data[]` shape; omitted `data` is accepted only when `total` is zero. Returns the requested page only; no automatic pagination or sorting is claimed. |
| `getOrder({ orderId, symbol? })` | `GET /api/spot/v1/order/detail` | Bitunix requires only broker `orderId`; the returned response supplies the symbol. An optional caller-supplied symbol is validated against the response. This matches JKorf/Bitunix.Net `GetOrderAsync(string id)` and does not add client-order-ID lookup. LIMIT orders use the documented `price`; MARKET orders use the documented positive `avgPrice` as the legacy `Order.price` because the shared entity requires a positive numeric price. Unfamiliar non-empty status codes normalize to `UNKNOWN` and are retained as `exchangeStatus`; missing or malformed status fields are rejected. `UNKNOWN` is not terminal. |
| `createOrder({ symbol, side, type, quantity?, quoteQuantity?, price? })` | Signed `POST /api/spot/v1/order/place_order` | Uses the single-order REST endpoint only. LIMIT requires base-coin `quantity` and sends it unchanged as `volume`; MARKET requires quote-coin `quoteQuantity` and sends it unchanged as `volume`. No price-based quantity conversion is performed; the adapter sends price `0` for MARKET and requires a positive price for LIMIT. The current official single-order REST, batch REST, and WebSocket order docs all specify LIMIT base quantity / MARKET quote quantity. Only BUY/SELL and LIMIT/MARKET are supported; the REST API documents no time-in-force selector, so the exchange default is not asserted. The response's symbol/side/type/placeStatus/orderId are validated and the order is read back by order ID. When `data.placeCode` is present, preserve it and `placeMsg`. An explicit rejected `placeStatus` remains `REJECTED`. If `placeStatus` reports success but `placeCode` is non-zero, the acknowledgement is contradictory and returns `OUTCOME_UNKNOWN` (never `CONFIRMED` or `REJECTED`); no retry or detail GET follows. A zero or absent/null code leaves `placeStatus` authoritative; malformed codes after dispatch are `OUTCOME_UNKNOWN`. Independent clients disagree on this undocumented field, so Coinzilla fails closed rather than guessing. Requires `allowLiveOrderMutations: true`; this is false by default. A dispatched transport failure returns `OUTCOME_UNKNOWN`; no automatic retry. Bitunix has no caller-supplied client order ID, so canonical placement and idempotent recovery remain unsupported. Batch REST and WebSocket mutations remain unimplemented because this provider intentionally exposes only the single-order REST mutation path; their volume-unit descriptions are not different. |
| `cancelOrder({ symbol, orderId })` | Signed `POST /api/spot/v1/order/cancel` then `GET /api/spot/v1/order/detail` | One known order only. Cancellation is confirmed only for `CANCELED` or `PARTIALLY_FILLED_CANCELED`; fill/cancel races and lost acknowledgements remain visible as unknown. No automatic retry. Requires `allowLiveOrderMutations: true`; false by default. |
| `cancelAllOpenOrders({ symbol })` | Symbol-scoped pending list plus per-order cancel/detail | Requires an explicit symbol because the Spot API documents no account-wide pending-order query. Each order is canceled and verified independently; partial failures/unknown outcomes are returned. Requires `allowLiveOrderMutations: true`; false by default. |
| `getPrices({ symbol })` | `GET /api/spot/v1/market/last_price` | Request/response lookup only; requires a strictly positive decimal string and preserves it exactly in `{ symbol, price }`. No source timestamp is provided. |
| `getExchangeRates()` | `GET /api/spot/v1/common/rate/list` | Bitunix-only public read; no parameters or body. Sends an unsigned GET and returns immutable `{ baseSymbol, quoteSymbol, rate }` records. Explicit `data: []` is valid; missing/non-array data, incomplete rows, non-string rates and non-positive rates fail closed. Rate text remains an exact decimal string. The official schema marks `data` and its row fields optional; Coinzilla intentionally requires complete records when rows are returned. |
| `getTokenNetworks()` | `GET /api/spot/v1/common/coin/coin_network/list` | Bitunix-only public read; no parameters or body. Sends an unsigned GET and returns immutable token/network records. Preserves source fields and exact decimal strings; validates optional withdrawal/deposit minimums and maximums as non-negative decimal strings; preserves omitted/null optional values. Explicit `data: []` is valid; missing/non-array data and malformed token/network rows fail closed. Metadata includes deposit/withdraw availability, memo requirement, network/contract/address fields and exchange limits. It does not choose a network or initiate a deposit, withdrawal or transfer; not Binance parity. |
| `getTaxFilingHistory()` | Signed `POST /api/spot/v1/tax/filing/page` | Bitunix-only paginated reporting read. Requires UTC ISO-8601 start/end no more than 365 days apart; page starts at 1; pageSize defaults to 1000 and cannot exceed 1000. Returns one immutable page with pagination metadata; callers page explicitly. Exact amount strings and `—` placeholders are preserved. `dataTypeCodes` may be omitted/empty for all enabled types. |
| `withdraw()` | Signed state-changing `POST /api/spot/v1/withdraw` | Requires `BitunixSpotConfig.allowLiveFundsMutations: true` (default false), an API key with withdrawal permission, and an address already in Bitunix's quick-withdrawal list. Coin/network/address are explicit; amount remains an exact decimal string. A returned withdrawal ID confirms request acceptance, not blockchain settlement; query `getWithdrawalHistory()`. |
| `cancelWithdrawal()` | Signed state-changing `POST /api/spot/v1/withdraw/cancel` | Requires the funds mutation opt-in. The endpoint accepts only withdrawals still in the initial manual-review stage. A null-data acknowledgement confirms the cancellation request; query withdrawal history for the final state. |
| `transferInternally()` | Signed state-changing `POST /api/spot/v1/inside_transfer` | Requires the funds mutation opt-in. Supports `toType` UID/phone/email and passes optional `outBizId` as the exchange idempotency key. UID routing preserves positive signed int64 values as exact JSON integer tokens; phone/email routes are also supported. No automatic retries. |
| `cancelInternalTransfer()` | Signed state-changing `POST /api/spot/v1/inside_transfer/cancel` | Requires the funds mutation opt-in. The endpoint cancels only eligible pending/manual-review transfers. A null-data acknowledgement is not treated as final settlement; query transfer history. |
| `transferFunds()` | Signed state-changing `POST /api/spot/v1/funds_transfer` | Requires the funds mutation opt-in. Supports the documented `spot_futures` and `futures_spot` directions with exact decimal-string amounts. |
| `getDeposits({ id?, coin?, type?, transactionHash?, startTime?, endTime?, limit? })` | `POST /api/spot/v1/deposit/page` | Signed one-page account-history query. `type` is `deposit` or `inside_transfer_in`; `transactionHash` requires explicit `type: "deposit"`. Time bounds are Unix milliseconds; `limit` is 1–100 (exchange default 100). The endpoint has no documented cursor/page parameter and is rate-limited to 10 requests/second per IP; Coinzilla does not auto-paginate or claim completeness. The official schema says `data` is an object while the example and JKorf model/fixture use an array; the adapter accepts either and returns a frozen array. Numeric ID and amount tokens are preserved losslessly as strings; raw type/status, addresses and internal-transfer UID strings are retained. Unknown status/type strings are not normalized. This is a Bitunix-only extension, not Binance parity. |
| `getDepositAddress({ coin, network })` | `POST /api/spot/v1/deposit/address` | Signed lookup for one explicitly selected coin/network; both non-empty strings are required and sent unchanged. Returns a frozen array of `{ coin, network, address, memo? }`; all rows must echo the requested coin/network, addresses must be non-empty strings, and memo is preserved as omitted, null, or string (including empty). Explicit `data: []` is valid; missing/null/non-array data and malformed rows fail closed. Rate limit is 10 requests/second per IP; one request per invocation, no retries, pagination, network auto-selection, address generation, or funds movement. Address/memo data is caller-visible and never logged or persisted. Bitunix-only extension, not Binance parity. |
| `getWithdrawalHistory({ id?, outBizId?, coin?, type?, transactionHash?, startTime?, endTime?, remark?, limit? })` | `POST /api/spot/v1/withdraw_transfer/page` | Signed one-page query for on-chain withdrawals and internal-transfer-out records. `type` is `withdraw` or `inside_transfer_out`; `transactionHash` requires explicit `type: "withdraw"`. Time bounds are Unix milliseconds; `limit` is 1–100 (default 100); rate limit is 10 requests/second per IP. No cursor/page parameter is documented; no auto-pagination or completeness claim. The schema says `data` is an object while the example/JKorf use an array; both are accepted. The schema says `toAddress`, example/JKorf say `address`; raw `address` is retained and copied exactly to `toAddress` when needed, and conflicting values fail closed. `fee`/`feeCoin` may be null; an empty/blank optional `memo` is normalized to `null`, while non-string malformed values are rejected. Numeric ID/UID and decimal amount/fee tokens are preserved exactly as strings. Recipient/address/contact/remark fields are sensitive caller-visible values; they are not logged or persisted. Unknown type/status values are preserved. This is a Bitunix-only read extension, not a funds mutation or Binance parity. |
| `getMatchingOrderDetails({ orderId, symbol })` | `POST /api/spot/v1/order/deal/list` | Signed lookup scoped to one known order and symbol. Returns one immutable exchange-native object with exact string fields `volume`, `price`, `fee`, `feeCoin`, `role`, `ctime`, and `id`; explicit `data: null` remains null. Missing data, arrays, malformed records, invalid decimal text and invalid timezone-qualified ISO-8601 timestamps fail closed. Raw numeric ID/decimal/role tokens are stringified before JSON parsing. The docs do not define `volume` denomination, whether all partial executions are represented, or stable/unique ID semantics; this method is not canonical fills and does not change the blocked `getFills()`/`getMyTrades()` contract. No pagination or completeness is claimed. |
| `getOrderBook({ symbol, precision })` | `GET /api/spot/v1/market/depth` | One-shot depth snapshot. Requires caller-supplied non-negative numeric `precision` because the endpoint requires it and the adapter does not guess an aggregation level. Preserves exact price/volume strings and optional source timestamp text; it does not implement a continuous book-ticker subscription. |
| `getKlines({ symbol, interval })` | `GET /api/spot/v1/market/kline` | One current OHLC row. Uses documented interval wire values; validates symbol, positive exact-decimal OHLC values, OHLC consistency and timezone-qualified ISO timestamp. The official schema omits volume, so this is not a canonical candle. |
| `getKlineHistory({ symbol, interval?, endTime?, limit? })` | `GET /api/spot/v1/market/kline/history` | One page only. `endTime` is a positive Unix timestamp in seconds; `limit` is 1–500 (default 200); `startTime` and cursor pagination are unsupported. The official docs describe a single object while the .NET wrapper deserializes an array, so the adapter accepts either shape and returns a row array. Rows retain exact OHLC strings and source timestamp text; no volume, ordering, gap-fill or completeness guarantee is invented. |
| `getCandles()` | Blocked; no request is sent | The canonical candle requires volume, but the documented Spot K-line schema exposes OHLC and a start timestamp only. Raw OHLC reads are available through the Bitunix-specific methods above; no volume is fabricated. |
| `getFills({ symbol, orderId })` | Blocked; no request is sent | The documented matching-order response does not define quantity denomination, complete partial-execution coverage, or stable/unique execution identity. No canonical `Fill` is emitted until Bitunix clarifies these semantics. |

Funds mutation methods are implemented as real Bitunix operations but are opt-in gated separately from order mutations. `BitunixSpotConfig.allowLiveFundsMutations` defaults to false. The REST client exposes HTTP 429 `Retry-After` hints as `BitunixRestError.retryAfterMs` when available and never retries a state-changing request automatically; transport failures after dispatch remain `OUTCOME_UNKNOWN`. A successful withdrawal/transfer or cancellation acknowledgement confirms request acceptance, not final settlement; query the relevant history endpoint.

### Bitunix Spot WebSocket RPC client

`BitunixSpotWebSocketClient` is a separate authenticated query RPC client. It does not change the REST-backed `BitunixSpotBroker` methods or the broker's lifecycle readiness. Official Spot WebSocket requests use the `id`, `method`, and `params` envelope; every request, including public market/catalog reads, carries `apiKey`, millisecond `timestamp`, random `nonce`, and `sign`.

| Client method | Official Spot WebSocket method | Contract |
|---|---|---|
| `getLastPrice({ symbol })` | `market.last_price` | One-shot last-price lookup. |
| `getDepth({ symbol, precision })` | `market.depth` | One-shot depth snapshot; caller supplies required non-negative numeric precision. |
| `getKline({ symbol, interval })` | `market.kline` | One-shot OHLC lookup; supported intervals match the verified Spot wire values. No volume is synthesized. |
| `getTradingPairs()` | `common.coin_pair.list` | Trading-pair catalog lookup. |
| `getExchangeRates()` | `common.rate.list` | Exchange-rate lookup. |
| `getTokenNetworks()` | `common.coin.coin_network.list` | Token/network metadata lookup. |
| `getAccount()` | `user.account` | Private account-balance lookup; no source update timestamp is added. |
| `getUserInfo()` | `user.info` | Private API-key user identity lookup; nullable UID remains exchange data. |
| `getOpenOrders({ symbol })` | `order.pending.list` | Private current-order lookup for one required symbol; no account-wide coverage is implied. |
| `getOrderHistory(input)` | `order.history.page` | Private one-page history lookup; validates symbol, page, pageSize, time bounds and documented status/side/type codes. No automatic pagination or completeness claim. |
| `getMatchingOrderDetails({ orderId, symbol })` | `order.deal.list` | Private matching-order lookup for one known order; this is not canonical fill history. |

The WebSocket signature is not the REST header signature. It sorts all method parameters except `apiKey`, `timestamp`, `nonce`, and `sign` by key, concatenates each key with its value, computes SHA-256 of `nonce + timestamp + apiKey + serializedParams`, then SHA-256 of `digest + secretKey`. The client keeps this signing implementation separate from REST signing. For `user.account`, raw numeric `balance` and `balanceLocked` tokens are preserved as exact decimal strings; unsafe int64 `user.info.uid` values are preserved as strings instead of being rounded by JavaScript `Number`.

Concurrent RPCs are correlated only by the echoed request ID. A malformed matching envelope or non-zero exchange code rejects that request; an unrelated response ID is ignored. Timeouts, send failures, and connection closure reject pending requests and clear their timers. Requests are never replayed automatically. After a connection closes, callers may explicitly call `connect()` again; the client creates a fresh transport and listener set. Concurrent reconnect calls share one connection attempt. A request interrupted by closure remains rejected and is never replayed on the replacement transport. Reconnection is caller-controlled: the client does not run an automatic retry/backoff loop, restore subscriptions, or replay missed events. Bitunix documents a 24-hour maximum connection lifetime.

This client intentionally exposes no generic arbitrary-method call, order mutation, subscription, or event-stream API. Its order methods are read-only request/response lookups; they do not provide account-wide order coverage or canonical fill completeness. Public methods are request/response lookups, not push feeds. The official Spot docs still do not define continuous market subscriptions or a private order/execution/balance event stream. Implementing this RPC transport does not resolve issue #1185's order identity, fill completeness, account freshness, TESTNET, or mutation-safety blockers.

All adapted Bitunix Spot order rows from pending orders, order history, and order detail must contain non-empty string `ctime` and `utime` fields. The adapter preserves both source strings verbatim; it does not parse or infer timezone, precision, or timestamp ordering because the official order-history schema does not specify those details.

### REST error and response validation

The Bitunix REST client throws `BitunixRestError`, which extends the shared `SystemCustomError` base. The stable broker-owned `code` identifies the local failure category; `kind` is one of `transport`, `http`, `exchange`, or `response`. The exchange's API error code is kept separately in `exchangeCode` and remains opaque unless Bitunix publishes an authoritative Spot-specific mapping. No retryability or permanent-failure meaning is inferred from an unknown code.

- Transport failures preserve the original thrown value as native `cause`.
- HTTP status failures remain `http` failures even when their response body is not JSON; a JSON parsing failure is retained as the cause rather than replacing the HTTP classification.
- A non-zero API `code` in an HTTP-success response is an `exchange` rejection. Its code and message are preserved without guessing what the code means.
- Successful HTTP envelopes must be objects with a scalar safe-integer numeric `code` or integer-string `code` equal to zero and a string `msg`. The documented `data` field remains optional.
- Requests are signed by default. `authenticated: false` is an explicit opt-in for an unauthenticated GET with no body and no state-changing flag; that mode omits API key, nonce, timestamp and signature headers. Unauthenticated POSTs and state-changing GETs are rejected before network I/O. The exchange-rate and token-network methods are the current Bitunix calls using this mode.
- Array/object/null/non-integer error-code values, malformed envelopes, missing success messages, and malformed HTTP response metadata fail as `response` errors.
- The stable diagnostic codes are `BITUNIX_REST_TRANSPORT_FAILED`, `BITUNIX_REST_HTTP_FAILED`, `BITUNIX_REST_EXCHANGE_REJECTED`, and `BITUNIX_REST_RESPONSE_INVALID`. Safe context is limited to request path, HTTP status, and the opaque exchange code. The existing `outcomeUnknown` state-changing-request signal remains conservative; no retry is performed.

The official Spot documentation does not currently provide a sufficiently verified comprehensive Spot-specific error-code catalogue. The generic Open API demo and general/Futures error maps are not treated as Spot authority.

Bitunix documents broker order IDs as strings. For compatibility, Coinzilla accepts string IDs and safely representable integer numbers; fractional, non-finite, and unsafe numeric IDs are rejected before a lookup request or order adaptation. This cannot recover precision already lost by a caller before passing a numeric value, so string IDs remain the authoritative form.

The following canonical lifecycle capabilities remain unavailable:

- Fill history is blocked: the matching-order response does not define base/quote quantity denomination, complete partial-execution coverage, or stable/unique execution identity; `getFills()` returns unsupported without a request.
- Canonical placement is blocked because the Spot API has no caller-supplied client order ID. Direct legacy placement can report `OUTCOME_UNKNOWN`, but cannot guarantee idempotent recovery after a lost response. All live mutation methods are disabled by default and require explicit `allowLiveOrderMutations: true` opt-in.
- Private Spot WebSocket documentation does not define a continuous order/execution event stream.
- Public WebSocket market methods are request/response RPC, not continuous subscriptions.
- The account response has no source timestamp; account-wide pending-order lookup is not documented.
- The canonical order entity requires a client order ID not provided by the Spot API.
- No Spot server-time or TESTNET endpoint is documented.

The current official single-order REST, batch REST, and WebSocket order docs all specify LIMIT `volume` as base-coin quantity and MARKET `volume` as quote-coin quantity. The earlier audit snapshot that recorded the inverse is superseded by the official pages revalidated on 2026-11-20. Direct legacy `createOrder()` follows the current contract: LIMIT `quantity` and MARKET `quoteQuantity` are passed unchanged as REST `volume`; no price-based conversion occurs. Batch and WebSocket mutation paths remain unimplemented by scope, not because their documented volume units differ. The direct placement implementation is covered by offline request/response tests, but live exchange acceptance is unverified.

Official references: [Spot REST API](https://www.bitunix.com/api-docs/spots/en_us/), [Spot order API](https://www.bitunix.com/api-docs/spots/en_us/order/), [Spot WebSocket API](https://www.bitunix.com/api-docs/spots/en_us/ws/), [Spot WebSocket order API](https://www.bitunix.com/api-docs/spots/en_us/order-ws/).

### External reference audit and Bitunix-only extensions

The source-level comparison of JKorf/Bitunix.Net, the TypeScript MCP, StockSharp and other independent clients is maintained in the [Bitunix external implementation reference audit](../packages/brokers/docs/BITUNIX_REFERENCE_AUDIT.md). It records implementation defects and does not override this contract or official Bitunix documentation.

The audit identified public exchange-rate and token/network metadata endpoints as **Bitunix-specific query extensions**, not Binance parity methods. Exchange rates are already available through the REST broker and the new WebSocket RPC client; token/network metadata is available through the WebSocket RPC client. These are not new Binance-parity broker methods. Do not infer trading filters or authorize wallet mutations from metadata.

## Candle market-data public contract

- getCandles({ symbol, interval, limit = 500, startTime?, endTime? }) issues an unsigned time request followed by an unsigned klines request. The limit must be an integer from 1 to 1000; time bounds are non-negative safe integer Unix milliseconds, and startTime cannot exceed endTime.
- subscribeForCandles({ symbol, interval, onCandle }) subscribes through the existing Streams client to symbol@kline_interval and returns the stream name plus an unsubscribe function.
- Both paths map to the same immutable candle fields: symbol, interval, openTime, closeTime, open, high, low, close, volume and isClosed. Timestamp fields are Unix milliseconds; OHLCV fields remain exact decimal strings.
- Historical isClosed is derived from Binance server time fetched immediately before the klines query. Live isClosed is copied from the Kline payload's x flag.
- History must already be strictly ascending and unique by openTime. Malformed or out-of-order results fail; the broker does not fill gaps, sort rows or apply trading policy.
- The implementation uses Binance's native WebSocket API and Streams only. No REST transport or third-party SDK is introduced.

## Public market-data liveness and recovery

The Binance public Streams connection has two distinct liveness layers. They are diagnostics and transport recovery only; Harvester retains ownership of the five-second price-freshness gate and all trading policy.

### Connection heartbeat

- Binance sends a WebSocket ping frame every 20 seconds. The native Node.js/Undici WebSocket transport observes the matching `undici:websocket:ping` diagnostics channel and forwards only frames belonging to its own socket instance.
- The Streams client resets a 45-second heartbeat deadline on each server ping. If no ping arrives before the deadline, it closes that transport with a private recovery close code and enters the existing bounded reconnect/resubscribe lifecycle.
- Generic transport errors remain diagnostic; they do not independently trigger blind reconnects. A transport close or heartbeat timeout is the recovery signal.
- `BinanceStreamsClient.diagnostics` exposes connection state/generation, last ping time/age, and for each desired stream its confirmed state and last local message receipt time/age. Heartbeat timeout errors use `BINANCE_STREAM_HEARTBEAT_TIMEOUT` and include this per-stream snapshot.

### Per-symbol aggTrade liveness

- Each price subscription listens to the symbol's `aggTrade` stream and the shared all-market `!ticker_1h@arr` rolling-window ticker stream. The latter is one server-side stream subscription per Streams connection; its local listener filters by symbol.
- Binance's rolling-window ticker payload exposes `L` (last raw trade ID); an `aggTrade` payload exposes `l` (last raw trade ID covered by that aggregate event). If ticker `L` advances beyond the latest aggTrade `l`, the monitor waits five seconds for normal delivery to catch up.
- If aggTrade still has not covered that trade ID, the broker unsubscribes and resubscribes only that symbol's aggTrade stream. Healthy sibling streams and the shared ticker stream remain subscribed.
- Recovery is bounded to three attempts in a 60-second window. Further attempts require a genuinely newer ticker last-trade ID; repeated rolling-ticker updates with the same `L` do not retry. A recovered aggTrade stream resets its attempt budget. After exhaustion, a new trade ID can re-arm recovery only after the 60-second window expires.
- A successful SUBSCRIBE acknowledgement is not itself recovery: the monitor returns to healthy only after a subsequent aggTrade event covers the pending ticker trade ID. Exhaustion emits `BINANCE_AGG_TRADE_STREAM_STALLED` with the symbol and trade-ID context.
- A quiet market does not trigger recovery: without a newer ticker last-trade ID there is no evidence that aggTrade missed a trade. No ticker price is substituted for aggTrade, no REST fallback is introduced, and no order is created, canceled, replaced or modified.

### Limits and safety

A server ping proves that the WebSocket transport is alive, not that every logical market-data stream is delivering. The per-symbol detector identifies an aggTrade gap only when the rolling ticker stream independently reports a newer trade ID. If both market-data streams stop while server pings continue, the broker cannot infer whether the market is inactive or the exchange data plane is stalled; the consumer's stale-price gate must remain fail-closed and operators need runtime evidence. User-data/accounting recovery remains separate.

## DDD responsibility map (current implementation and Phase 9 target boundaries)

The first DDD/TDD tranche established deterministic tests, selected ports, and focused Binance adapters. The package-scoped Phase 9 refactor subsequently completed through PR #697 (full Binance Infrastructure placement) and PR #704 (executable dependency-direction and public API guards). The roadmap records the merged slices and verification evidence.

**Scope:** `@coinzilla/brokers` owns the broker domain, broker application workflows, ports, and exchange infrastructure adapters. It does not own portfolio/position policy, trading strategies, or bot product behavior. Those concerns remain outside this package; this is not a reason to exclude broker-owned domain/application concepts from it.

### Current implementation (verified source tree)

| Current module | Current responsibility | Refactoring consideration |
|---|---|---|
| `src/index.js`, `src/infrastructure/binance/spot/index.js`, `src/infrastructure/binance/spot/broker-websocket/index.js` | Public exports and Binance infrastructure module composition | Keep public API/composition thin while preserving compatibility |
| `infrastructure/binance/spot/broker-websocket/broker.js` | Public facade and current composition boundary; simple RPC operations plus client/session wiring | Keep simple RPC methods cohesive; extract only a demonstrated composition seam or distinct cohesive responsibility |
| `src/domain/user-data-recovery-policy.js` | Pure exchange-neutral recovery-completion policy | Correctly placed in Domain; keep it free of infrastructure/application imports |
| `src/application/ports/user-data-client-port.js` | Application-owned user-data client capability contract and assertion | Correctly placed under Application Ports; implemented by Binance Infrastructure |
| `src/application/user-data-session.js` and `src/application/user-data-session.test.js` | Application subscriber lifecycle, reconnect/recovery coordination, reconciliation acknowledgement, and direct tests through an injected client port | Correctly placed in Application; keep direct tests independent of Binance and preserve state-machine cohesion |
| `src/infrastructure/binance/spot/user-data-client-adapter.js` | Adapts Binance RPC/event details to the application-owned user-data port | Correctly placed in Infrastructure; keep Binance request/event vocabulary here |
| `infrastructure/binance/spot/broker-websocket/helpers/` | Request parameter construction, event adaptation, deduplication | Keep Binance request construction and protocol-specific event mapping in Infrastructure; promote a rule only when it is demonstrably exchange-neutral and independently owned |
| `src/infrastructure/binance/spot/adapters/` | Maps Binance order/fill/account DTOs into shared Entities and normalizes Binance IDs | Correctly placed in Infrastructure; canonical shared entity invariants remain in `@coinzilla/entities` |
| `config/`, `constants/`, `utils/` | Binance configuration, endpoints, transport, RPC, Streams, signing, runtime guards | Infrastructure implementation; must not become dependencies of domain/application code |
| `test-helpers/`, colocated tests, `tests/` | Deterministic fakes, unit tests, broker contract tests | Separate domain/application tests from infrastructure/contract/integration tests as boundaries emerge |

### Phase 9 target architecture

Dependency direction:

`Infrastructure adapters → Application use cases → Broker domain`

Application/domain code depends on ports it owns; Binance infrastructure implements those ports. No inward dependency from domain/application to Binance wire formats, sockets, signing, or concrete clients.

- **Domain:** exchange-neutral broker capability concepts, value objects, invariants, domain errors, and policies that genuinely belong to broker behavior. Do not duplicate shared canonical entities or import Binance protocol details.
- **Application:** broker-owned use cases and orchestration for account, order, market-data, and user-data capabilities. Coordinate through explicit ports.
- **Application ports:** application-owned narrow interfaces for demonstrated external effects, currently the user-data client capability under `src/application/ports/`. Infrastructure implements them. Avoid generic abstractions without a concrete consumer.
- **Infrastructure:** Binance RPC/Streams protocol clients, transport, signing, endpoint configuration, DTOs, event/request/response mapping, and adapters implementing broker ports.
- **Composition/public API:** wire application services to infrastructure while preserving current public exports and consumer contracts.

Do not force a directory template. Add domain/application/ports/infrastructure modules only when they contain real package-owned responsibilities.

### TDD and test boundaries

Each refactoring slice follows RED → GREEN → REFACTOR → VERIFY:

1. Add a failing behavior or boundary test before implementation.
2. Implement the smallest change that passes.
3. Refactor without changing behavior.
4. Run focused tests, package tests, coverage, and relevant workspace consumer checks.
5. Update the architecture map and decision record to match actual code.

Required test responsibilities:

- Domain: deterministic and pure; no Binance clients, sockets, network, or credentials.
- Application: use-case tests with fake ports; cover success, invalid states, failures, retries, timeouts, and uncertain outcomes.
- Port/adapter contract: verify Binance infrastructure satisfies application-facing interfaces.
- Infrastructure: protocol framing, signing, DTO mapping, transport lifecycle, reconnect, cleanup, malformed responses.
- Public broker contract: exports, signatures, result envelopes, decimal strings, event/callback semantics, and order-safety gates.
- Integration: opt-in, TESTNET-only, and separate from default offline tests.

### Phase 9 completion criteria

Do not mark the architecture refactor complete until the package has implemented and documented dependency boundaries; domain/application code is independent of concrete Binance infrastructure; ports have contract-tested Binance adapters; important failure and lifecycle behavior has deterministic coverage; public contracts remain compatible or have an approved migration; and package tests/coverage pass on the exact merged PR head.

**Verified completion:** the criteria were satisfied on the merged PR #704 head `f611175838f99cf1861ab7a0a9b0e9fee849723c` and integrated into `develop` at merge commit `216f7c8397d83837c4e6d3202778469c2a4e85bf`. The full Binance Infrastructure relocation was merged separately in PR #697 at `ae5d1a8a9c474cff46a6db72f4258787bb071669`. Brokers tests/coverage, workspace tests/coverage, Harvester targeted regressions, syntax, actionlint, and dependency audit passed. The opt-in TESTNET workflow was not run; its operational validation remains tracked as Phase 8.

### Verified package coverage snapshot

On PR #516 commit `bf44e8e8d1e9444066a7ea595d518341e0a06fcc`, the CI-executed package command `pnpm --filter @coinzilla/brokers test:coverage` passed with **82.95% lines, 85.19% branches, and 80.37% functions**. The direct event-adapter characterization tests bring `helpers/adapters/user.js` to **100% line, branch, and function coverage**. The first pure-helper vertical slice extracts symbol-filter validation and book-ticker mapping from the broker facade; both helper modules are **100% covered**. The user-data client-port adapter is also **100% covered**. The package suite passed **339/339** tests on commit `7163587568190a4ed4f2b23f08c792e41dd8e1c2`. The RPC client reports **99.06% lines / 93.39% branches / 94.12% functions**; the Streams client reports **93.43% / 85.37% / 81.03%**. This is a measured baseline, not a claim that every protocol/recovery edge case is covered; RPC and Streams failure branches remain the next coverage targets.
### RPC and Streams failure-path characterization

The offline suite now explicitly exercises binary and malformed RPC frames, invalid request IDs/timeouts, listener exceptions, connection closure during setup, malformed success/error envelopes, malformed Streams acknowledgements, control-send failure cleanup, listener isolation, unsubscribe rejection semantics, server shutdown, transport cleanup exceptions, and raw event-to-stream matching. On commit `30b49c4008019c692bbd355698d35d6d3e0f37aa`, all **319/319** broker tests passed and the exact package coverage command passed. This coverage work adds no production behavior; remaining uncovered branches are limited to a few lifecycle/rollback paths and should be tested when the corresponding implementation slice is touched.

On PR #528 head `ba1fe560048fecd1d7d7aec83f071cf709c218da`, the broker package passed **344/344** tests and `pnpm --filter @coinzilla/brokers test:coverage` passed with **83.20% lines, 85.89% branches, and 80.55% functions**. `streams-client.js` measured **93.47% lines / 85.78% branches / 81.03% functions**. The Streams client now binds message and close callbacks to their originating transport and ignores callbacks from superseded transports, preventing late messages from being delivered to current listeners and late close events from tearing down the replacement connection. This is an internal lifecycle hardening change; public exports, method signatures, stream payloads, and subscription contracts are unchanged.

The user-data session's deterministic suite contains **42 offline tests** covering uncertain subscribe/unsubscribe outcomes, reconnect retry liveness, repeated reconciliation acknowledgement, blocked state-changing operations, stale events, listener rollback, and stale-subscription cleanup. On PR #528 head `ba1fe560048fecd1d7d7aec83f071cf709c218da`, `user-data-session.js` measured **99.37% lines / 90.45% branches / 100.00% functions**. Live user-data integration remains separate and is skipped unless `BINANCE_TESTNET_INTEGRATION=1` and non-placeholder TESTNET credentials are configured; the external-event case also requires explicit opt-in and TESTNET activity. The broker-level safety suite also verifies that `createOrder`, `createCanonicalOrder`, `cancelOrder`, and `cancelAllOpenOrders` issue no mutation RPC after `eventStreamTerminated`. Deterministic offline lifecycle/recovery coverage is complete for Phase 6; Phase 8 remains open for the separately gated TESTNET and long-running soak verification. Those live checks are not part of the default package suite.
### Market metadata adapter slice

`BinanceWebSocketBroker.getSymbolFilters()` now retains only public-input validation, the `exchangeInfo` RPC call, canonical-market caching, and the existing result envelope. The pure `helpers/adapters/symbol-filters.js` adapter owns Binance DTO lookup, required/optional decimal-filter validation, `NOTIONAL` preference with `MIN_NOTIONAL` fallback, and the existing market metadata shape. Its direct test suite reports **100% line, branch, and function coverage**. No public method signature or result shape changed.
### Canonical fill adapter slice

`BinanceWebSocketBroker.getFills()` retains its original RPC order (exchange metadata first, then signed `myTrades`). The pure `helpers/adapters/canonical-fills.js` adapter now owns exact symbol matching, base/quote asset normalization, canonical `Market` construction, trade-array validation, and canonical `Fill` mapping. Its direct tests report **100% line, branch, and function coverage**. The full broker suite also protects the separate user-data TRADE event path, which continues to use the shared `adaptCanonicalFill` adapter. No public method signature or result shape changed.
### Order-history adapter slice

The raw and canonical order-history paths now share a pure `helpers/adapters/order-history.js` boundary. The broker retains RPC orchestration and result envelopes; the adapter owns allOrders array validation, raw cursor-ID checks, unique symbol metadata lookup, canonical Market creation, and CanonicalOrder mapping. The raw and canonical paths intentionally retain their different validation semantics, and the empty canonical-history fast path still avoids an unnecessary metadata request. The helper reports **100% line, branch, and function coverage**.
### Order request parameter adapter slice

`createOrder()` and `createCanonicalOrder()` now share the pure `helpers/adapters/order-request-params.js` mapper for client-order-ID mapping, side/type defaults, and LIMIT_MAKER time-in-force omission. User-data readiness gates, canonical client-order-ID validation, and signed `stateChanging` RPC options remain in the broker facade. The new helper reports **100% line, branch, and function coverage**; existing broker contract tests continue to verify the signed/state-changing request options.
### Responsibility map

`@coinzilla/brokers` owns broker-specific, exchange-neutral capabilities and invariants, broker application workflows, ports, and exchange infrastructure adapters. The Binance broker facade currently composes exchange clients and enforces public contracts; the user-data session coordinates subscription/recovery effects; pure Binance DTO and request/response mapping lives in focused infrastructure adapters; native transport/RPC/Streams protocol lives in infrastructure utilities; canonical shared entities are created through shared adapters. Harvester retains portfolio/position policy, strategies, and bot application orchestration. Domain/application/ports/infrastructure modules are introduced only when they represent real package-owned responsibilities.

### Phase 9 implementation slice 1 — user-data recovery invariant

The first domain extraction is `src/domain/user-data-recovery-policy.js`. It owns the exchange-neutral completion rule: recovery may complete only when recovery is required, a user-data subscription is active, at least one current subscriber exists, and every current subscriber has explicitly acknowledged reconciliation. The Binance session maps its concrete subscription ID and subscriber state into this policy, then retains responsibility for timers, notifications, state mutation, and client-port effects.

The policy has isolated Node.js tests for the incomplete and complete states, including the all-subscriber requirement and strict boolean acknowledgements. This extraction does not change public APIs, event/status shapes, retry behavior, exchange request names, or order-safety gates.

### Phase 9 implementation slice 2 — normalized user-data client-port responses

The injected user-data client port owns unwrapping Binance RPC response envelopes for subscription setup and remote-state verification. Its application-facing contract returns a subscription ID (or `null` when absent), a list of subscription IDs (or `null` for malformed collection data), and no raw unsubscribe response envelope. The user-data session validates normalized IDs and no longer reads Binance's `response.data` shape.

The existing safety behavior remains unchanged: uncertain subscribe outcomes are verified through remote subscription state; malformed IDs and ambiguous multiple subscriptions fail closed; uncertain unsubscribe outcomes are verified before retry; no state-changing order request is replayed.

### Phase 9 implementation slice 3 — normalized user-data event port

The Binance user-data client-port adapter translates raw WebSocket event envelopes into neutral port messages. Normal events carry the subscription ID, canonical adapted event, and an opaque stable deduplication key; the Binance-specific event identity algorithm remains in infrastructure. The Binance `eventStreamTerminated` event becomes a neutral `terminated` notification with the source event time and raw event retained for existing consumer callback compatibility.

The session coordinator no longer imports Binance event adapters or Binance event identity helpers. It filters by the active subscription, handles the neutral termination notification, and retains a bounded set of opaque event identities across reconnects. The set is cleared on session stop or final-subscriber removal, preserving the previous duplicate-suppression lifetime and the 2,048-entry bound.

### Phase 9 implementation slice 4 — application session and explicit port

The user-data lifecycle coordinator now lives at `src/application/user-data-session.js` and depends on the exchange-neutral recovery policy plus the application-owned `UserDataClientPort` contract in `src/application/ports/user-data-client-port.js`. The Binance broker facade composes this application service with the Binance client adapter. Runtime validation at the application boundary rejects incomplete injected ports before subscription operations begin.

The package coverage command includes `src/application/**/*.js` (including application-owned ports) and excludes `*.test.js`, so the Application layer remains subject to the existing coverage thresholds.

### Phase 9 implementation slice 5 — Binance infrastructure adapter

The Binance implementation of `UserDataClientPort` now lives in `src/infrastructure/binance/spot/user-data-client-adapter.js`. The broker facade composes this adapter with the application session; the adapter owns Binance request names, HMAC signing options, response-envelope normalization, canonical user-data event mapping, termination conversion, and exchange-specific event identity generation. Its deterministic tests live beside the infrastructure implementation.

The broker coverage command now includes `src/infrastructure/**/*.js` and excludes infrastructure test files, applying the same existing coverage thresholds to the adapter layer.
### Phase 9 implementation slice 6 — application-owned port location

The existing `UserDataClientPort` contract and its unchanged deterministic contract tests now live under `src/application/ports/`. The top-level `src/ports/` folder is removed. `UserDataSession` imports the contract within the Application layer, while the Binance infrastructure adapter references and implements it. This is an ownership/location clarification only; the port shape and runtime behavior are unchanged. PR #691 merged with package unit tests, the 90/80/80 Brokers coverage gate, workspace tests/coverage, Harvester targeted regression tests, syntax, and dependency audit passing.

### Phase 9 implementation slice 7 — Binance DTO/Entity adapters under Infrastructure

The Binance-specific adapters for canonical orders/fills, legacy orders/trades, spot assets/balances, and Binance ID normalization now live under `src/infrastructure/binance/spot/adapters/`. Their deterministic mapper test cases/assertions move with them; relative imports are updated where needed. The broker facade, canonical fill/history helpers, and package root export are updated to import from the infrastructure location. The obsolete `src/binance/shared/` coverage include/exclude is removed because `src/infrastructure/**/*.js` now covers these modules. Public root exports, method signatures, result shapes, decimal handling, and mapping behavior are unchanged. PR #693 merged at `512b77f4a7745e2b5fbff7849dcfe136830acab8` with Brokers unit tests/coverage, workspace tests/coverage, Harvester targeted regression tests, syntax, and dependency audit passing.

### Phase 9 implementation slice 8 — separate Application unit tests from broker composition tests

The six tests that instantiate `UserDataSession` directly now live in `src/application/user-data-session.test.js` and use an inline fake `UserDataClientPort`; they do not import or construct Binance infrastructure. The broker-level setup/recovery/reconciliation/cleanup suites and opt-in integration test move from the legacy `methods/` folder to `broker-websocket/tests/`. The production session and its behavior are unchanged; existing test cases/assertions are preserved, and only test placement/imports are adjusted. Broker-specific fake clients and fixtures remain under `broker-websocket/test-helpers/`. PR #695 merged at `5e7313a22303534dc555522fed22ccac0d3b08d9`; final-head CI passed Brokers unit tests/coverage, workspace tests/coverage, Harvester targeted tests, syntax, and dependency audit.

### Phase 9 implementation slice 9 — complete Binance Infrastructure placement

The former `src/binance/index.js` and all 87 files under `src/binance/broker-websocket/` now live under `src/infrastructure/binance/spot/`. The existing `broker-websocket` internal folder structure and tests are preserved. The root package entry point, broker facade, user-data adapter, canonical mapping helpers, and the two adapter test cross-references update only their relative paths. Coverage now includes the relocated broker implementation through the existing Infrastructure glob and excludes its integration/test-helper files at their new paths. The `test:user-data-integration` and `test:websocket` package scripts now point to the relocated integration suites. Public root exports, broker methods, request/response shapes, decimal fidelity, event semantics, and protocol behavior are unchanged. No WebSocket client redesign or new wrapper layer is part of this slice.

## Dependency direction and executable guard

The package dependency rules are now stated as enforceable contracts:

- Domain has no imports from Application, Infrastructure, or Bootstrap.
- Application may depend on Domain and its own ports, but not Infrastructure or Bootstrap.
- Infrastructure may implement Application ports and depend inward on Application/Domain; it must not depend on Bootstrap.
- Bootstrap, if introduced, is the composition root for concrete wiring. There is no `src/bootstrap/` directory in the current tree; the Binance broker facade remains the Infrastructure composition boundary.
- The root `src/index.js` exposes only the four supported public contracts. Internal Binance clients, protocol helpers, DTO adapters, and application ports remain private.

The guard is part of the normal package `node --test` run:

- `src/architecture-boundaries.test.js` checks the real production source graph and contains negative/control fixtures.
- `src/test-helpers/architecture-boundaries.js` performs deterministic static import analysis with Node built-ins; it reports the source file, import specifier, resolved target, and rule.
- `src/index.contract.test.js` pins the public export allow-list and verifies Binance broker construction/method availability without connecting.

Existing normalized contract coverage remains in the focused broker operation suites (including `get-prices-response.test.js`, `get-prices-error-result.test.js`, order create/cancel and history suites), the canonical order/fill adapter tests, and `user-data-client-adapter.test.js` plus user-data session/event tests. The Harvester adapter remains the compatibility consumer; the repository's Harvester targeted-test workflow is required on the final PR head.

The first RED-stage architecture test commit intentionally lacked its scanner module; its Brokers test and coverage jobs failed, establishing the RED baseline. Verified source/test commit `be7e0a9ec3f5d09533cc6446cc5c4177e83b79d0` passed Brokers unit tests (411/411), package coverage (98.73% lines / 93.62% branches / 94.94% functions), workspace unit tests and coverage, Harvester targeted regressions, JavaScript syntax, actionlint, and production dependency audit. The documentation-only follow-up `43caec1a636b289e97e7ac1ee1b93b019af744fa` was included in final PR head `f611175838f99cf1861ab7a0a9b0e9fee849723c`; all required checks passed on that exact head and PR #704 was merged into `develop`. The TESTNET job was skipped and no exchange integration was run.

## Mutation outcome contract

State-changing broker methods expose the common `mutationOutcome` classification:

- `NOT_SENT`: local validation/readiness/unsupported guards rejected the operation before dispatch.
- `REJECTED`: the provider returned a definitive rejection response.
- `CONFIRMED`: the provider returned an authoritative success response. This remains true if later local normalization fails.
- `OUTCOME_UNKNOWN`: the request may have reached the exchange but no authoritative result was received. This includes timeouts, disconnects after dispatch, malformed responses after dispatch, HTTP/RPC conflicts, and server failures.

A caller must never blindly retry `OUTCOME_UNKNOWN`. A failed order placement/cancellation may still have changed exchange state; reconcile through authoritative order/fill/account reads before deciding what to do next.

The legacy `cancelOrder()` field `cancellationOutcome` remains for compatibility:

- `NOT_SENT`: the local user-data-availability guard rejected cancellation before invoking the state-changing `order.cancel` RPC.
- `OUTCOME_UNKNOWN`: the broker invoked or may have dispatched `order.cancel` but could not return an authoritative canonical order result.

A successful result carries the broker order response in `data`; consumers that require a canonical cancellation must still verify canonical order history and actual fills. The Harvester consumer accepts legacy `NOT_SENT` only on an unsuccessful result (`ok: false`); contradictory success-shaped metadata remains unconfirmed. These classifications do not bypass the user-data readiness gate or authorize automatic retries.

## Shared user-data callback contract

Harvester calls the same broker method for every provider and supplies independent callback channels:

- `onEvent`: native exchange events only; Binance forwards authenticated WebSocket lifecycle/execution events here.
- `onObservation`: non-authoritative, polling-backed observations only; Bitunix Spot publishes reconciler snapshots here.
- `onStatus`: lifecycle, connection, recovery, freshness, and polling health.

The returned subscription declares `deliveryMode` and `nativePush`. Native events use `NATIVE_EVENTS` / `true`; polling observations use `POLLING_OBSERVATIONS` / `false`. Harvester never inspects a provider implementation to infer the delivery mode and never routes observations into its canonical event handler. Bitunix remains excluded from the provider registry because it does not satisfy the native `SUBSCRIBE_USER_DATA`, authoritative account snapshot, and canonical fill prerequisites.
