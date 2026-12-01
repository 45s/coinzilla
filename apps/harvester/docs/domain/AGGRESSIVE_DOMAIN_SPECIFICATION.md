# GC-aggressive Strategy — Domain Specification

**Authority:** owner-approved strategy contract, tracked by [#2068](https://github.com/45s/coinzilla/issues/2068).

## 1. Strategy identity and isolation

`GC-aggressive` is a separate Coin Grabber strategy from `CG-conservative`. It owns its policy, configuration, runtime lifecycle, order attribution and scenarios. It may reuse strategy-neutral Portfolio, canonical order/fill, exchange-filter, fee, broker, reconciliation and submission-safety primitives. It must not reuse Conservative policy decisions or let Dashboard depend on strategy semantics.

The implementation must not change the existing `CG_coinGrabber` or `RS_recoverySeller` identifiers or their behavior.

## 2. Aggressive grid mode

- Each confirmed BUY fill creates one corresponding SELL for the same net sellable base quantity.
- Multiple BUY/SELL pairs may coexist.
- Each SELL is linked to its originating BUY order/fill allocation and preserves that allocation's own cost basis and profitability/commission requirements.
- Partial fills create SELL coverage only for the confirmed, net sellable quantity. Repeated or reordered delivery must not duplicate coverage.
- Unknown broker outcomes, incomplete fill history, conflicting execution identity, insufficient free balance, unsupported commission valuation, stale prices and exchange-filter failures remain fail-closed.

## 3. Recovery threshold and sticky mode

The threshold is strictly greater than 50% of configured pair investment budget, calculated from actual confirmed BUY cost basis of current active inventory:

`recoveryThreshold = investmentBudget × 0.5`

Open/unfilled BUY commitments do not count. Current market valuation and unrealized price changes do not count. At exactly 50%, the strategy remains in grid mode; only a value greater than 50% enters recovery.

Once entered, RECOVERY is sticky. A price change, reduced market valuation or a changed interim cost-basis observation cannot return the strategy to grid mode. Only authoritative successful completion of the consolidated recovery cycle may resume grid mode.

## 4. Recovery mode

- Cancel all strategy-owned outstanding SELL orders.
- Reconcile each cancellation result against authoritative order state and complete execution history, including cancel/fill races.
- Do not replace or consolidate while any cancellation/fill outcome is unknown or incomplete.
- After reconciliation, submit one recovery SELL for the remaining eligible active inventory, using the established Conservative recovery economics, fee treatment, market filters and profitability requirements without importing Conservative strategy ownership or policy lifecycle.
- Preserve all valid SELL identity and account for every fill exactly once.
- Return to GRID only after the recovery workflow confirms the recovery cycle is complete.

## 5. Configuration and implementation boundary

The bounded Aggressive BUY-grid interpretation is now explicit in the pure planner:

- `gridDepth` is a required integer from 1 through 20; there is no implicit default. Pair configuration remains disabled/unselectable until runtime acceptance.
- A grid cycle has a persisted `gridAnchorPrice`. Level n uses `anchor * (1 - n * priceStepPercent / 100)`; `priceStepPercent` is expressed in percentage points (0.5 means 0.5%), and BUY prices round down to `priceTickSize`.
- Each level uses configured `orderQuantity` rounded down to `quantityStepSize`. The planner does not shrink a level's order quantity to fit the budget.
- Each proposed order reserves limit-price notional plus a quote-equivalent `feeRate`. Available budget subtracts active remaining BUY basis and authoritative outstanding unfilled BUY reservations. Occupied levels are skipped; incomplete reservation state or already-over-budget state fails closed.
- The planner never submits orders. Persisting the anchor/reservations, computing occupied levels from durable order/lot state, and placing/reconciling BUY orders remain production integration work.

The pure mode resolver is deterministic and uses exact decimal arithmetic. A pure immutable per-BUY inventory-basis ledger is implemented in `src/domain/strategies/aggressive/aggressive-inventory-basis.js`:

- Each canonical BUY Fill records net base after base-asset commission and quote cost including quote-asset and reliably valued third-asset commissions.
- Canonical Fill replay is idempotent; conflicting execution identity or SELL allocation facts fail closed.
- Each SELL Fill must allocate its complete base debit to explicit originating BUY lots. Partial SELLs reduce each lot's remaining quote basis proportionally using the lot's quote-cost scale; final liquidation clears that lot's remaining basis exactly.
- The Aggressive evaluator computes the strict recovery threshold from this ledger only when its active base quantity reconciles exactly with the GC-aggressive Portfolio Position. It does not use Conservative `Position.spent`, which intentionally preserves cycle cost on SELLs and would overstate remaining Aggressive inventory basis.

This ledger is currently a pure in-memory domain projection: production durable operational-state persistence, event ingestion/replay, broker order ownership, and runtime mode retention are not yet wired. The evaluator now emits separate per-BUY grid SELL plans in GRID mode and one consolidated recovery SELL plan in RECOVERY mode. The recovery plan uses only currently active BUY lots: their original quote cost and already confirmed net SELL proceeds are included, while fully liquidated historical lots are excluded. It uses the existing fee-adjusted quantity and minimum-net-proceeds price primitives and the configured keep quantity. If confirmed proceeds already meet the cost-plus-profit target, remaining inventory is priced at the current market price rounded upward to the exchange tick, matching the Conservative residual-sale fallback. These are planning outputs only; no order is submitted. If fee reservation, keep quantity or exchange step rounding leaves no executable recovery quantity, the evaluator reports an explicit recovery-dust blocker and remains non-executable.

The evaluator still returns NO_ACTION. The bounded BUY-grid planner now emits exact planned levels and reservation amounts but is not wired to a durable reservation store or broker. Durable ledger persistence/event ingestion, reservation lifecycle, BUY placement, per-fill SELL execution, cancellation/fill reconciliation, sticky recovery persistence, consolidated recovery execution, configuration selection and DSR production-flow execution must be integrated before this strategy can be enabled.

## 6. Configuration availability

The canonical identifier and application metadata may be registered before runtime completion, but configuration must keep `enabled: false` and `pairs: {}`. Configuration validation rejects enabling the strategy or assigning markets until the independent production runtime, lifecycle and DSR acceptance are complete. The existing CG and RS runtime route selection remains unchanged.

## 7. Safety and verification

No external account balances or unrelated strategy inventory may be attributed to GC-aggressive. No LIVE/TESTNET exchange writes are part of implementation or automated verification. The strategy must remain disabled/unselectable until the full production lifecycle and isolated DSR scenarios are accepted.
