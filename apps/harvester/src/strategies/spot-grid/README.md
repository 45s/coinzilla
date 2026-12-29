# Classic Spot Grid

This bounded context ports Farmzilla's classic Spot Grid algorithm. It is
independent from Coin Grabber Aggressive; no existing trading logic is reused
or changed.

## Ported algorithm

- Linear price levels and fixed position size use Farmzilla's significant-digit
  precision semantics; quote allocation is divided evenly across levels.
- Initial BUY levels strictly below the first observed market price, highest
  first; activation waits for the user-data subscription warm-up.
- Price transitions submit the previous empty BUY level only when the current
  level has no SELL order.
- Only matching, owned FILLED orders trigger paired replacement orders. Partial
  fills are accumulated idempotently by fill ID; incomplete commission evidence
  or missing cumulative fill quantity defers replacement until reconciliation.
- BUY fills create the paired SELL; SELL fills create the paired BUY.
- Base commission is deducted from replacement quantity. A BUY replacement
  SELL is raised to commission-adjusted break-even when required.
- Initial placement preserves Farmzilla's rate-limit wait: after the first 99 BUY requests are issued, the runtime waits ten seconds before issuing the 100th.
- Runtime has no direct broker access and requires ownership-aware submission and cancellation/reconciliation ports. The Harvester bootstrap routes matching market-price and execution-report events to an explicitly supplied runtime, and registers its shutdown participant.

## Host integration and safety

The `submitLimitOrder` dependency MUST be Harvester's ownership-aware order
submission workflow. Never pass the raw broker placeOrder method: that bypasses
durable order intent, strategy ownership, reconciliation, safety gates, and
shutdown accounting. The `isTradingReady` dependency is mandatory and must combine explicit strategy
activation, current user-data/account readiness, safety-pause state, market-data
freshness, and the operator's trading gate. It must fail closed. The
`cancelOwnedOrders` dependency must reconcile all orders
owned by this strategy (including unresolved submissions), cancel remaining
orders, and return an explicit proof object with ok=true, reconciled=true,
remainingOrders=[], and unresolvedOrders=[]. Shutdown fails closed otherwise.

Pass the constructed runtime as the `classicSpotGridRuntime` option to
`startHarvester` only when explicitly authorized. Passing this runtime activates
the strategy. Bootstrap forwards matching market-price events and post-engine
execution reports, derives executed base commission from the canonical Fill,
and installs the grid shutdown participant. The default appConfig remains
disabled and has no grid market routes.

The runtime and event/shutdown hooks are present, but the production execution
route, configuration-owned pair selection, durable restoration of grid levels
and owned orders, and DSR production-flow acceptance are not complete. Do not
pass a runtime to startHarvester or enable exchange activity until those gates
are implemented and verified.

Farmzilla's MongoDB settings persistence, hardcoded sample market, direct
Binance WebSocket wiring, and environment-variable feature toggle are replaced
by Harvester-owned composition responsibilities.
