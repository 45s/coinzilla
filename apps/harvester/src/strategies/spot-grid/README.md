# Classic Spot Grid

This bounded context ports Farmzilla's classic Spot Grid algorithm. It is
independent from Coin Grabber Aggressive; no existing trading logic is reused
or changed.

## Ported algorithm

- Linear price levels, rounded interval, per-level quote allocation, and fixed
  position size derived from the highest BUY level.
- Initial BUY levels strictly below the first observed market price, highest
  first; activation waits for the user-data subscription warm-up.
- Price transitions submit the previous empty BUY level only when the current
  level has no SELL order.
- Only matching, owned FILLED orders trigger paired replacement orders.
- BUY fills create the paired SELL; SELL fills create the paired BUY.
- Base commission is deducted from replacement quantity. A BUY replacement
  SELL is raised to commission-adjusted break-even when required.
- Initial orders are paced in batches of 100 with a ten-second delay.
- Runtime has no direct broker access and requires ownership-aware submission and cancellation/reconciliation ports. The Harvester bootstrap routes matching market-price and execution-report events to an explicitly supplied runtime, and registers its shutdown participant.

## Host integration and safety

The submitLimitOrder dependency MUST be Harvester's ownership-aware order
submission workflow. Never pass the raw broker placeOrder method: that bypasses
durable order intent, strategy ownership, reconciliation, safety gates, and
shutdown accounting. The cancelOwnedOrders dependency must reconcile all orders
owned by this strategy (including unresolved submissions), cancel remaining
orders, and return an explicit proof object with ok=true, reconciled=true,
remainingOrders=[], and unresolvedOrders=[]. Shutdown fails closed otherwise.

Pass the constructed runtime as the classicSpotGridRuntime option to
startHarvester. Bootstrap forwards only matching market-price events and
post-engine execution reports, derives executed base commission from the
canonical Fill, and installs the grid shutdown participant. The strategy remains
disabled in appConfig; this explicit runtime injection is not an activation flag.

This is the strategy's domain/runtime implementation, not a completed
application integration. It is deliberately not enabled or registered as an
execution route yet. Market-price and owned execution-report routing,
configuration validation, persistence/recovery, and a shutdown participant
must be integrated and tested before the feature can be enabled.

Farmzilla's MongoDB settings persistence, hardcoded sample market, direct
Binance WebSocket wiring, and environment-variable feature toggle are replaced
by Harvester-owned composition responsibilities.
