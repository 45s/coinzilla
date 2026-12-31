# Harvester Journal Evidence Contract

## Purpose

The Journal is an investigation record of what Harvester decided, what it requested from the broker, what the broker reported, what executed, and what account state was observed. It is not trading-state authority and must never drive strategy decisions.

This contract covers the current selected evidence work in [issue #650](https://github.com/45s/coinzilla/issues/650). It does not authorize replay, process-restart recovery, or changes to trading/accounting policy. The accepted target boundary for future restart-critical facts is separate and documented in [ADR-0001](./../architecture/decisions/0001-application-owned-recovery-facts.md); this Journal evidence contract remains unchanged.

## Safety and delivery

- Preserve the mandatory durability boundary defined once in [../operations/trading-first.md — Journal contract boundary](./../operations/trading-first.md#journal-contract-boundary); do not weaken or extend it as part of optional evidence work.
- All additional evidence is best-effort. Do not await Journal I/O from strategy evaluation, market processing, broker-event callbacks, or fill accounting. Process-start provenance adds no new durability barrier; the existing trading-startup PREFLIGHT flush may persist the event after it has been admitted. The selected #1104 `order.submission_deferred` marker is also best-effort: it closes a durable submission request in the offline projection when published, but adds no second flush to the market-processing path. If it is lost, the original durable request remains unresolved in the projection and requires conservative reconciliation.
- Keep evidence DTOs plain, bounded, allowlisted, versioned, and JSON-safe. Never serialize arbitrary SDK/request/response objects. Derived Telegram notifications share the Journal's EventBus and must follow the same lossless JSONL contract: omit optional properties when the source fact is absent (for example, an account-wide multi-symbol safety alert has no single `symbol`). Do not weaken Journal validation or drop safety alerts to work around an invalid payload.
- The Journal serializer now enforces the lossless JSONL graph contract recursively (merged in [PR #920](https://github.com/45s/coinzilla/pull/920)): use `null`, strings, booleans, finite numbers other than negative zero, dense arrays, and plain (or null-prototype) objects with enumerable own string-keyed data properties. Do not include `undefined` at any depth (including sparse-array holes), `bigint`, `NaN`, positive or negative infinity, cycles, custom prototypes, symbol keys, accessors, non-enumerable properties, custom array properties, or custom `toJSON` hooks. JSONL serialization omits undefined object properties, converts undefined array entries and non-finite numbers to `null`, converts negative zero to `0`, and throws for BigInt or cycles. Shared references are serialized as repeated subtrees; reference identity is not preserved. Harvester DTO mappers must still validate numeric values at the application boundary: timestamps are non-negative safe integers excluding `-0`, and all other numeric fields must be finite and must not be `-0`. The application-boundary correction is implemented and merged in [PR #925](https://github.com/45s/coinzilla/pull/925), which closed [issue #923](https://github.com/45s/coinzilla/issues/923). Exact PR head `9329fe2dc2fb1af785548261f23dff4757e0282b` passed 875/875 Harvester tests, 75.62% line / 78.94% branch / 74.95% function coverage, and all six required checks. The ADR-0001 durable-facts canonical JSON boundary applies the same no-negative-zero rule to every numeric payload: it rejects `-0` before serialization can normalize it to `0`. Its injected clock accepts either a `Date` or canonical UTC ISO-8601 string, and one append uses one captured timestamp for both coverage-time validation and the record envelope. Mapper failures must be reported even when a best-effort caller ignores the returned result. This does not change EventBus's in-memory contract. Do not treat EventBus `publish()` or `flush()` as a Journal persistence acknowledgement.
- Never persist API keys, secrets, signatures, listen keys, authorization headers, or credentials.
- EventBus event ID/timestamp and Journal session metadata provide record identity and receipt time. Broker event/transaction times remain separate payload facts.
- Keep exact decimal quantities/prices/fees as strings. Keep exchange IDs as strings in Journal DTOs even when the adapter receives numeric JSON values.
- Preserve source distinctions: normalized Harvester facts use Harvester event names; broker-origin evidence uses a broker-qualified source/schema.

## Evidence coverage matrix

| Evidence | Producer | Journal representation | Correlation |
|---|---|---|---|
| Process build/runtime identity | Process entry | `harvester.process_started`: application/package version, full/short commit, branch, commit subject/date, working-tree and metadata-source status, PID, runtime-session ID, original UTC start timestamp | runtime-session ID, Journal session, event ID/time |
| Actionable strategy decisions | Conservative trading engine | `strategy.decision`: strategy, symbol, reference price, decision reason, compact decision inputs, and executable actions | symbol, event ID/time |
| Order submission request | Conservative trading engine before broker placement | `order.submission_requested`: client ID, symbol, side, type, price, quantity, pending status; durably flushed before broker I/O | client order ID |
| Local pre-broker submission deferral | Conservative trading engine after a durable request is blocked at the final local gate | `order.submission_deferred`: original client ID/order facts and bounded reason; best-effort, with no additional flush barrier | client order ID |
| Broker order acknowledgement | Conservative trading engine after canonical acknowledgement | `order.submitted`: client/exchange order IDs and canonical status/order facts, plus optional verified OrderRegistry ownership (`strategyId`, `positionId`, `purpose`, optional `cycleId`) | client + broker order IDs |
| Broker execution report | Binance user-data adapter for each executionReport | `broker.execution_report`: schema v1 allowlist with source, event/transaction time, order/client/trade IDs, order/last/cumulative quantities and prices, quote totals, commission amount/asset, maker flag, status/type, reject reason | symbol, broker order ID, client order ID, trade ID |
| Applied order state transition | Conservative trading engine after a new registry state is applied | `order.updated`: canonical IDs and provider provenance (`providerInstanceId`, `providerType`, `accountId`) from the post-update registry order; side/type/status, original/executed quantities, limit price, broker transaction time, cumulative quote quantity when supplied, plus optional verified OrderRegistry ownership. Missing provider identity remains invalid for history projection. | client + broker order IDs |
| Submission rejection/unknown outcome | Conservative trading engine | `order.submission_failed`: IDs, classified outcome, safe error name/message/code | client order ID |
| Cancellation intent/outcome | Conservative trading engine | `order.cancel_requested`, `order.cancelled`, `order.cancel_failed`; confirmed/failed outcome events include optional verified OrderRegistry ownership | client + broker order IDs |
| Individual applied execution | Accounting boundary | `execution.fill_applied`: trade/execution IDs, order IDs, side, price, base/quote quantities, actual commission amount/asset, liquidity role, transaction time | fill ID + trade ID + order IDs |
| Duplicate/invalid/unowned execution | User-data/accounting boundary | Existing duplicate, invalid, unowned, and accounting-failed events | fill/order IDs |
| Exchange trading-rule snapshot | Bootstrap after exchange metadata validation | `market.trading_rules_captured`: venue, symbol, base/quote assets, selected order type, supported order types, every supported/unsupported filter and exact decimal value | symbol + event ID/time |
| Account baseline and closing state | Bootstrap account audit | `account.snapshot_captured` and `account.open_orders_captured` | Journal session ID, phase, exchange source timestamp for balances or local monotonic `observedAt` for open orders |
| Broker connectivity/readiness | Bootstrap/user-data status callback | Existing connection, subscription, and status-change events with safe error facts | broker + stream + event time |

For `order.updated`, provider provenance (`providerInstanceId`, `providerType`, `accountId`) is taken from the post-update canonical order in OrderRegistry, not the raw incoming broker report. Provider identity is not inferred from symbol, current configuration, timestamp, or client-ID shape; missing provenance remains invalid for history projection. Order lifecycle ownership is included only when the publisher resolves the exact canonical order in OrderRegistry using client-order ID, broker-order ID, and market ID. The allowlisted ownership facts are the registered strategy, Position, purpose, and optional cycle IDs. Missing ownership is omitted; it is never inferred from symbol, current configuration, timestamp, or client-ID shape.

## Binance executionReport schema v1

The adapter emits a fixed allowlist only. Unknown input properties are discarded. String values are capped at 256 characters.

Fields may be absent when Binance does not supply them:

- Identity/time: `eventTime`, `transactionTime`, `orderCreationTime`, `workingTime`, `symbol`, `orderId`, `orderListId`, `clientOrderId`, `originalClientOrderId`, `tradeId`, `executionId`, `tradeGroupId`.
- Order facts: `side`, `orderType`, `timeInForce`, `orderQuantity`, `orderPrice`, `stopPrice`, `icebergQuantity`, `quoteOrderQuantity`, `executionType`, `orderStatus`, `working`, `selfTradePreventionMode`, `matchType`, `rejectReason`.
- Execution facts: `lastExecutedQuantity`, `cumulativeExecutedQuantity`, `lastExecutedPrice`, `cumulativeQuoteQuantity`, `lastQuoteQuantity`.
- Fee/liquidity facts: `commissionAmount`, `commissionAsset`, `isMaker`.

The broker evidence record is stored separately from normalized `order.updated` and `execution.fill_applied` events. `order.updated` is emitted only when the order registry applies a new canonical state; duplicate or stale reports remain visible in the broker evidence stream without generating duplicate normalized transitions. A broker report does not imply that its execution has been applied to accounting.

## Startup failure and cleanup

A Journal readiness failure remains visible to callers and does not become a successful start. During shutdown, the Harvester wrapper still invokes the Journal's own `close()` lifecycle after a failed start: the Journal is responsible for confirming that resources acquired during startup were rolled back. Completed rollback is a successful cleanup outcome, while any retained-resource cleanup error remains a shutdown failure. This keeps an optional evidence startup failure from being misreported as a second observability-cleanup failure. The Harvester wrapper also logs the original startup errors as one structured logger entry, preserving filesystem error codes and details so the cause is actionable.

## Known boundaries

- High-frequency market ticks are intentionally not journaled; the decision record captures the price used for an actionable decision.
- The current evidence path preserves executionReport broker facts, not unrestricted WebSocket frames or signed RPC traffic.
- Broker acknowledgements are recorded as canonical order facts; arbitrary raw RPC response objects are not retained.
- Trading-rule snapshots are captured after validation and before engine activation. A definite broker filter rejection may trigger a symbol-scoped in-memory filter refresh; that refreshed snapshot is not currently emitted as a separate Journal event. Later exchange filter changes are not streamed, so the Journal does not provide a complete history of filter refreshes or prove when Binance changed a rule.
- Journal write failure for optional evidence is an observable evidence gap, not a trading-state failure. Existing required durability barriers retain their current fail-closed semantics.
