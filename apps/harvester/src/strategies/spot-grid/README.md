# Classic Spot Grid

This bounded context ports Farmzilla's classic Spot Grid algorithm. It is
separate from Coin Grabber Aggressive and does not reuse its trading policy.

## Migrated calculation behavior

- Grid construction preserves Farmzilla's interval, precision, per-level quote allocation, position-size rounding, and level-to-level price pairing.
- Initial BUY candidates are grid prices strictly below observed market price,
  traversed from highest to lowest.
- A filled BUY creates the paired SELL at the level's configured sell price.
- A filled SELL creates the paired BUY at the level's configured buy price.
- Executed base commission is deducted from replacement quantity.
- If BUY commission makes the normal SELL price insufficient to recover quote
  spend, the replacement SELL is raised to the commission-adjusted break-even.
- SELL commission changes replacement quantity but not the configured BUY price.

Source files in Farmzilla: src/bots/spot-grid/helpers/find-buy-price-levels.js
and src/bots/spot-grid/helpers/calculate-place-order-params.js.

## Delivery boundary

The current implementation is the pure calculation layer only. It is not yet
a launchable Harvester strategy. Runtime lifecycle, broker/order ownership,
market-data and execution-event adapters, application configuration,
registration, and offline production-flow scenario coverage remain outstanding.
Do not enable or submit orders for this strategy until those boundaries and
tests are complete.

Farmzilla MongoDB persistence, Binance-specific websocket wiring, hardcoded
symbol, and environment-variable access are not part of this port. No
Coin Grabber Aggressive behavior is reused.
