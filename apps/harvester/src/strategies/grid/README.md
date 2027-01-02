# Grid

This strategy ports Farmzilla's Grid behavior into Harvester. It is a separate
strategy identity and does not reuse or modify Coin Grabber Aggressive logic.

## Ported behavior

- Builds linear price levels with exact shared decimal arithmetic, rounded to the
  exchange-derived decimal price precision. Initial and replacement quantities
  use the exchange-derived decimal quantity precision resolved from Harvester's
  token specification registry.
- Places initial BUY orders strictly below the first observed price, highest
  first, after the ten-second runtime warm-up.
- Submits initial BUY orders sequentially and preserves Farmzilla's ten-second wait before submitting the 100th initial BUY. If any initial order is not acknowledged, startup remains deferred and retries the missing levels on the next accepted market-price event instead of marking the grid running.
- On an exact grid-level price transition, submits the previous empty BUY level
  only when the current level has no SELL order.
- A matching owned FILLED order creates the paired order at the adjacent level. If the target BUY level already has an active BUY, that order satisfies the paired replacement and no duplicate is submitted. The top level's SELL at `maxRangePrice` stays attached to its owning level across fills and restarts; the bottom level never creates a BUY below `minRangePrice`.
  Partial fills and canonical base-asset commissions are aggregated by fill ID;
  incomplete fill evidence defers replacement until reconciliation. Concurrent
  duplicate deliveries of the same canonical fill are serialized while paired-order
  acknowledgement is pending, preventing duplicate replacement submissions. A
  deferred or rejected paired-order submission keeps the filled order pending and
  retries on the next accepted market-price event; it is not silently discarded.
- Base commission is deducted from replacement quantity. BUY fills raise the
  paired SELL to commission-adjusted break-even when required.

## Harvester integration

Grid is composed by Harvester from configuration. Startup derives price/quantity precision from exchange filters and validates generated level prices and quantities against exchange increments, quantity/notional limits, and the required LIMIT order type using Grid's own total-budget contract; it does not require CG/LPR fields such as `orderQuantity`, `keepQuantity`, `priceStepPercent`, or `minProfit`. Markets shared with another strategy are validated independently against each owning strategy's policy. It uses the neutral broker
through the shared strategy decision workflow; it does not call broker
placeOrder/cancelOrder directly.

The composition supplies:

- durable strategy-owned order submission and cancellation;
- the shared safety, readiness, operator-pause, market-filter, and external-order
  policies;
- canonical execution-fill events and terminal-order fill reconciliation;
- strategy-scoped logging and market-data subscriptions;
- fail-closed shutdown cancellation and reconciliation. Shutdown remains blocked until every owned order is terminal, any unknown submission is matched by exact client-order or broker-order identity to a terminal broker order, and canonical fill reconciliation is complete. A similar side/price match is not sufficient evidence. An unacknowledged submission is considered a definite rejection only when the shared submission-failure policy explicitly classifies it as one; every other failure remains UNKNOWN and blocks further submissions until exact-identity reconciliation. A failed shutdown leaves the runtime in a stopping state and prevents further submissions.

Grid settings IDs are deterministic for a market, configuration, the effective
trading mode, and exchange price/quantity precision. A pair configured for
`both` therefore receives distinct TESTNET and LIVE identities. Startup restores
Grid-owned orders into their price levels and reconciles broker state before
trading services are allowed to activate. If the Grid settings change while
orders from the previous settings remain, startup fails closed; reconcile the
previous Grid before changing its range or sizing.

## Market-price decision contract

Every accepted market-price event produces a Grid-owned decision result for
strategy health. The result distinguishes the startup warm-up, closed
Grid-specific readiness, out-of-range prices, unchanged/invalid prices, no
eligible level transition, initial-level submission, replacement submission,
and unacknowledged submissions. Shared Conservative evaluator results are not
used as Grid decisions. A configured Grid route without a composed Grid runtime
is reported as blocked rather than inheriting another strategy's status. Grid-only markets are not required to have a Conservative engine snapshot; Grid startup validates its own authoritative exchange metadata.

## Configuration

The strategy-level `strategies.grid.enabled` flag is authoritative. When it is
`false`, Grid is completely inactive even if one or more retained pair presets
have `enabled: true`. Such presets do not create execution routes, Grid
runtimes, or market-metadata synchronization requirements, and their
strategy-specific execution settings are not validated as active markets.
Setting the strategy-level flag to `true` requires at least one enabled pair;
only those enabled pairs are resolved and validated for execution.

The operator configuration lives in `apps/harvester/grid.js`. It uses the same
`fees: { makerRate, takerRate }` shape and decimal-fraction units as CG-C and
LPR. Both rates are required for every configured Grid pair. Grid reserves the
larger rate because a GTC LIMIT order can execute as maker or taker.

| Market | Initial price range | Levels | Total Grid budget | Per-level quote budget | Enabled |
| --- | ---: | ---: | ---: | ---: | --- |
| BTCUSDT | 70,000–130,000 | 20 | 500 USDT | 25 USDT | No |
| ETHUSDT | 1,500–5,000 | 20 | 700 USDT | 35 USDT | No |
| HYPEUSDT | 63–73 | 20 | 500 USDT | 25 USDT | Yes |

All three presets use Binance TESTNET and the approved 0.1% maker / 0.1% taker
fee policy. Grid is enabled for the HYPEUSDT TESTNET trial; BTCUSDT and ETHUSDT
remain disabled. HYPEUSDT now has the complete generated market specification
in `token-specification.json`, including exact increments, min/max price and
quantity, notional limits, supported order types, and explicitly unvalidated
exchange constraints. Enabling Grid does not bypass normal Harvester trading
mode, account readiness, market freshness, operator gates or safety checks.

Each enabled pair requires:

- `broker`: `BROKER_IDS.BINANCE` (the only admitted production adapter today);
- `tradingEnvironment`: `testnet`, `live`, or `both`;
- `minRangePrice` and `maxRangePrice`;
- `levels` and `investmentLimit` (positive exact-decimal quote-asset budget
  for the entire Grid strategy; per-level quote budget is `investmentLimit / levels`);
- `fees.makerRate` and `fees.takerRate`, as exact decimal fractions
  (`"0.001"` means 0.1%).

Exchange `pricePrecision` and `quantityPrecision` are resolved automatically
from `token-specification.json` by exact market symbol. Do not add precision
fields to this config. Optional market policy fields are `externalOrdersPolicy`
(default `ignore`) and `enableVolatilityProtection` (default `false`).

Grid divides the total `investmentLimit` by `levels` to establish each level's
maximum quote budget. Each level gets its own base quantity calculated from its
own BUY price plus the worst-case configured maker/taker fee reserve. Quantities
round down to exchange precision, so unused rounding dust remains unspent. The
sum of every initial BUY notional plus its reserved fee must never exceed the
full `investmentLimit`. After a BUY fill, it calculates the paired SELL
minimum from actual canonical fill quote notional (not the submitted limit
price), actual base/quote commission evidence, and the worst-case configured
maker/taker reserve on both sides. It also reserves base-asset commission on
inventory: BUY fills reduce sellable base quantity and the future SELL reserve;
SELL fills increase the base debit to replenish and the future BUY reserve.
Quantities round conservatively to market precision. The replacement is raised
to at least one market price tick above rounded fee-adjusted break-even; the
configured paired level is retained when it is already more profitable. Missing/incomplete
commission status defers replacement until authoritative reconciliation.
Every enabled Grid pair must explicitly declare both `makerRate` and
`takerRate`; missing policy fails configuration/runtime startup rather than
silently falling back to zero fees. Invalid fee rates fail settings validation.
A commission charged in an unpriced third asset fails closed rather than being
silently omitted from profitability.
A SELL fill whose actual base/quote commissions exceed gross proceeds is rejected
before replacement; the source order remains owned for reconciliation.

Grid's net quote-cash-flow `profit` statistic uses canonical fill quote notionals and
base-/quote-asset commissions converted to quote value at the actual execution
price. The configured fee rate
is a conservative planning reserve; actual canonical commission facts remain
authoritative for realized accounting. Farmzilla-compatible `gridProfit` and
`averageLevelProfit` remain nominal interval-spread metrics; they are not
fee-adjusted PNL. Use `profit` for net quote-cash-flow PNL after actual fees.

## Verification status

The deterministic domain/runtime tests and production-flow integration checks
must pass on the exact PR head before this strategy is considered merge-ready.
No LIVE or TESTNET order activity is performed by the code changes or tests.

## Logging and Telegram notifications

Grid uses the strategy-scoped logger, so its structured runtime diagnostics carry
the canonical `grid` strategy identity. The shared strategy presentation registry
provides the `🔷 [GRID]` log marker and `[GRID]` notification label. The existing
Harvester Telegram bridge already handles Grid through the shared
order lifecycle events: submitted/cancelled orders, applied fills, submission or
cancellation failures, and strategy pauses retain their registered strategy
ownership. The default `trader` profile includes order submissions, cancellations,
fills, and safety failures; no separate Grid-only Telegram event vocabulary or
notification transport is required. Grid notifications are formatted with the
`[GRID]` label rather than an unresolved-strategy fallback.

Settings, execution, restoration, runtime and shutdown invariant failures use
Grid-owned typed errors with stable codes and safe diagnostic context. Native
errors remain limited to generic caller preconditions.

Grid order diagnostics are opt-in with `DEBUG_GRID_ORDER=enabled`. The
`GRID_ORDER_TRACE` stream is emitted only through `logger.debug`; it is never
promoted to WARN. It records timestamped market-price inputs and decisions,
the actual readiness predicates, warm-up/level selection, validation and
duplicate checks, exact order submission inputs/outputs, shared-engine and
broker acknowledgement results, canonical fill/commission accounting,
fee-aware replacement planning, restoration/reconciliation and shutdown
evidence. Every blocked/deferred/rejected/unknown decision carries its stable
reason code and human-readable reason. Error records retain bounded safe cause
chains and operation durations. The trace facade allowlists structured fields
and excludes credentials, signatures, URLs, raw provider/account payloads and
arbitrary objects. Diagnostics are observational only and never bypass or
weaken Grid's readiness, ownership, durability, reconciliation or shutdown
gates.

No order is submitted by the logging or notification path. Notification delivery
remains diagnostic-only and cannot change Grid execution or shutdown outcomes.
