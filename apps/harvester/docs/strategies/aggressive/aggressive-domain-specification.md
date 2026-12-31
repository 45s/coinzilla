# GC-aggressive Strategy — Domain Specification

**Authority:** owner-approved strategy contract, tracked by [#2068](https://github.com/45s/coinzilla/issues/2068).

**Runtime flow diagrams:** [GC-aggressive Runtime Flows](./aggressive-runtime-flows.md) visualizes the GRID, per-BUY lot, recovery takeover, order-race, STOP/shutdown and DSR contracts. The specification below remains authoritative for exact rules.

## 1. Strategy identity and isolation

`GC-aggressive` is a separate Coin Grabber strategy from `CG-conservative`. It owns its policy, configuration, runtime lifecycle, order attribution and scenarios. It may reuse strategy-neutral Portfolio, canonical order/fill, exchange-filter, fee, broker, reconciliation and submission-safety primitives. It must not reuse Conservative policy decisions or let Dashboard depend on strategy semantics.

The implementation must not change the existing `CG_coinGrabber` or `RS_recoverySeller` identifiers or their behavior.

## 2. Aggressive grid mode

- Each confirmed BUY fill creates one corresponding SELL for the same net sellable base quantity.
- Multiple BUY/SELL pairs may coexist.
- Each SELL is linked to its originating BUY order/fill allocation and preserves that allocation's own cost basis and profitability/commission requirements.
- A one-lot grid SELL carries the originating BUY Fill ID as `inventoryLotId` in registered application-owned order ownership. This attribution must not be encoded in or sent as a broker order field; resolve it only from the registered canonical order.
- Partial fills create SELL coverage only for the confirmed, net sellable quantity. Repeated or reordered delivery must not duplicate coverage.
- Every SELL Fill must carry explicit allocations to its originating BUY fill lot(s). Each allocation includes actual base debit, net quote proceeds and actual commission/fee-asset amounts with deterministic rounding; per-lot allocations must sum exactly to canonical fill facts. Recovery base is confirmed BUY base less base-asset fees; recovery cost basis includes BUY quote notional plus fees; actual commissions replace estimates. Missing, incomplete or contradictory allocations fail closed. Incomplete reconciliation preserves state and reservations; synthetic fills and guessed FIFO/pro-rata attribution are forbidden.
- Unknown broker outcomes, incomplete fill history, conflicting execution identity, insufficient free balance, unsupported commission valuation, stale prices and exchange-filter failures remain fail-closed.

## 3. Recovery threshold and sticky mode

The threshold is strictly greater than 50% of configured pair `investmentLimit`, calculated from actual confirmed BUY cost basis of current active inventory:

`recoveryThreshold = investmentBudget × 0.5`

Open/unfilled BUY commitments do not count. Current market valuation and unrealized price changes do not count. At exactly 50%, the strategy remains in grid mode; only a value greater than 50% enters recovery.

Once entered, RECOVERY is sticky. A price change, reduced market valuation or a changed interim cost-basis observation cannot return the strategy to grid mode. Only authoritative successful completion of the consolidated recovery cycle may resume grid mode.

## 4. Recovery mode

- Cancel all strategy-owned outstanding SELL orders.
- Reconcile each cancellation result against authoritative order state and complete execution history, including cancel/fill races.
- Do not replace or consolidate while any cancellation/fill outcome is unknown or incomplete.
- After reconciliation, submit one recovery SELL for the remaining eligible active inventory, using the established Conservative recovery economics, fee treatment, market filters and profitability requirements without importing Conservative strategy ownership or policy lifecycle.
- The consolidated recovery SELL must carry a complete explicit multi-lot allocation plan for every originating BUY lot. Every partial fill must allocate actual base debit, net quote proceeds and actual commissions/fee assets with deterministic rounding; per-lot sums must equal the canonical fill exactly. Recovery base is confirmed BUY base less base-asset fees, recovery cost basis includes BUY quote notional plus fees, and actual commissions replace estimates. If reconciliation is incomplete, preserve state/reservations and fail closed; do not synthesize fills or invent FIFO/proportional allocation.
- Preserve all valid SELL identity and account for every fill exactly once.
- Return to GRID only after the recovery workflow confirms the recovery cycle is complete.

## 5. BUY levels and investment reservation

GC-aggressive uses the shared `investmentLimit` quote-asset budget, `orderQuantity` base-asset quantity, and `fees.makerRate` / `fees.takerRate` fractional decimal estimates. The strategy remains disabled and has no market-specific fee values configured. Its current BUY and SELL orders are ordinary `LIMIT` orders, so both planning paths reserve the higher of maker and taker rates. Actual fill commission facts remain authoritative. It uses the pair-level `priceStepPercent` and a required bounded `gridDepth` (integer 1..20, no default). It does not add a second grid-step setting.

- Capture one `gridAnchorPrice` when entering each GRID cycle and retain it for that cycle. Do not re-anchor on each evaluation or derive later levels from previously rounded prices.
- Level `n` (1-based) is calculated from the fixed anchor: `anchor * (1 - n * priceStepPercent / 100)`. `priceStepPercent` uses percentage points (0.5 means 0.5%). Require `gridDepth * priceStepPercent < 100`.
- Round each BUY price down to the exchange `priceTickSize`; round the configured `orderQuantity` down to `quantityStepSize`. Do not shrink an order to fit the investment budget.
- Plan no more than `gridDepth` levels. Planning may stop earlier when the next level cannot be reserved within the remaining investment budget or exchange minimum-notional constraints.

- The strategy derives its internal `feeRate` from `max(fees.makerRate, fees.takerRate)` for ordinary `LIMIT` orders. Both rates are exact fractional decimal strings (`0.001` means 0.1%), not percentage points. Quote commitment is `price * quantity * (1 + feeRate)`.
- Available budget is `investmentBudget - active remaining BUY quote basis - outstanding unfilled BUY reservations`. Open/unfilled BUY commitments do not count toward the 50% recovery threshold, but they do count against the investment cap.
- Occupied levels are not duplicated. A level remains occupied while it has an outstanding strategy-owned BUY or active inventory/open SELL coverage originating from that level; it may be reused only after its originating SELL is fully reconciled and the lot is closed.
- An active GRID SELL proves lot coverage only when its canonical remaining quantity exactly equals the current fee/filter-adjusted plan for that originating lot and its limit price is at least the plan's required net-proceeds price. The evaluation publishes the originating lot's remaining base quantity, the SELL's remaining quantity/limit price and the required quantity/price as explicit coverage evidence. GC STOP compares that snapshot with post-drain canonical order and inventory facts; any late fill or order/lot mutation invalidates the earlier snapshot. Missing or mismatched quantity/price is not coverage; block STOP and replacement until a fresh evaluation follows authoritative cancellation/fill reconciliation.
- If reservation/order state is incomplete or uncertain, do not create new BUY plans. If active basis plus existing reservations already exceed the investment budget, fail closed and require reconciliation.

The pure planner implements the fixed-anchor linear level formula and required bounded `gridDepth`; it is deterministic and never submits orders. The immutable in-process grid-state domain now supports one-time anchor capture, bounded level reservations, canonical broker-order identity, partial-fill reservation reduction, active-lot occupancy, terminal release, authoritative reconciliation and sticky recovery. BUY fill transitions retain canonical broker-order and reservation facts so exact duplicate fills remain idempotent even after later partial fills or terminal reservation release; unseen post-terminal fills fail closed. Production GRID_BUY fill events now update the GC Portfolio, per-BUY basis ledger and grid reservation in one serialized account transition. Each canonical BUY fill creates one grid lot keyed by Fill ID, linked to the reservation through the registered clientOrderId and canonical brokerOrderId. The remaining quote reservation is reduced by that fill's actual fee-inclusive quote cost; exact duplicate fills do not reduce it twice. Terminal FILLED/CANCELED/EXPIRED/REJECTED orders release the unused reservation only after authoritative terminal fill history has been applied and its total quantity matches the canonical order executed quantity. Partial fills on canceled/expired orders remain active lots and keep their grid level occupied. Missing or contradictory fill evidence fails closed. Durable persistence of those facts and process-restart replay are deferred to the final phase by the owner and must not block the working in-process application. GC-aggressive remains disabled and unselectable until the full runtime and DSR acceptance requirements are complete.

## 6. Configuration availability

The canonical identifier and application metadata may be registered before runtime completion, but configuration must keep `enabled: false` and `pairs: {}`. Configuration validation rejects enabling the strategy or assigning markets until the independent production runtime, lifecycle and DSR acceptance are complete. The existing CG and RS runtime route selection remains unchanged.

## 7. Safety and verification

No external account balances or unrelated strategy inventory may be attributed to GC-aggressive. No LIVE/TESTNET exchange writes are part of implementation or automated verification. The strategy must remain disabled/unselectable until the full production lifecycle and isolated DSR scenarios are accepted.

## 7.1 Production evaluator dispatch status

The latest-transition engine has an independent GC evaluator branch behind the explicit `aggressivePairs` dependency:

- GC-routed symbols are dispatched before CG/RS evaluation and cannot overlap either strategy route.
- The evaluator applies existing account readiness, pause, unowned-open-order, fresh-price and shutdown-recovery gates.
- It reads only GC-owned active orders and receives the account-local GC grid state and per-BUY inventory-basis ledger.
- When no in-process grid state exists, it initializes an empty reconciled state only after confirming zero GC Portfolio base inventory, no remaining GC basis-lot quantity, and no active market orders. It reconciles the empty reservation state and captures the first fresh market price as the fixed anchor in one atomic serialized account transition; concurrent first evaluations reuse that same immutable state. Existing incomplete state is never overwritten; existing inventory/orders without matching state remain blocked.
- After authoritative recovery completion, a new anchor may be captured only from a complete, empty GRID state with no active exposure.
- Supported exchange trading rules are projected into the GC planner input. Planner blockers are preserved in the returned decision.
- Eligible grid BUY plans are submitted through the shared order executor only when no other strategy blocker remains. All planned levels are reserved atomically before submission. The reservation ID is the explicit `clientOrderId`; an accepted acknowledgement records the canonical `brokerOrderId`. Confirmed pre-send deferrals release the reservation; unknown outcomes retain it and block level reuse.
- Canonical GRID SELL fill/terminal reconciliation validates unique fill identity, market and broker-order ownership, applied-fill fingerprints, exact originating-lot allocation fingerprints, complete applied-fill set parity, and exact executed-quantity parity before releasing a fully liquidated lot. The production evaluator persists the strict-threshold RECOVERY transition in account-local grid state and re-evaluates against that sticky mode before submission. Shutdown-only evaluation, operator BUY pauses and an independent market-scoped GC STOP latch suppress new GC BUY plans while preserving existing per-lot SELL management. GC STOP cancels and reconciles only GC-owned BUY orders, drains late user-data events, and proves exactly one active originating-lot SELL per remaining lot, with exact fee/filter-adjusted remaining quantity and sufficient limit price, and revalidates the evaluation snapshot after event draining and order reconciliation before reporting STOP completion; this does not authorize process shutdown. Consolidated multi-lot recovery SELL allocation/execution, GC-owned SELL cancellation/fill-race takeover and production-flow DSR acceptance remain incomplete. The independent market-scoped GC STOP/RESUME API and dedicated shutdown participant are wired. Manual STOP preserves exactly one active originating-lot SELL per remaining lot and validates its remaining quantity and net-proceeds price against the post-drain evaluation snapshot; late fills invalidate STOP coverage. That coverage does not authorize process shutdown. Shutdown remains blocked while any GC inventory or owned order remains because durable persistence and restart replay are deferred. GC stays disabled/unselectable until the complete lifecycle is accepted.

The canonical `GC_AGGRESSIVE_CONFIG.enabled` and `GC_AGGRESSIVE_RUNTIME_ACCEPTANCE_COMPLETE` remain false. Engine composition rejects non-empty GC pair routes unless explicit runtime acceptance is complete. No GC market-data subscription is activated.

## 8. In-process accounting integration status — 2026-12-05

The in-process accounting boundary and GC BUY fill lifecycle are now present:

- The account runtime owns account-local in-memory maps for Aggressive per-BUY inventory-basis ledgers and GC grid runtime state alongside the shared Portfolio and OrderRegistry. The Portfolio workflow exposes `getAggressiveGridState` and `transitionAggressiveGridState`; transitions run on the same account `updateQueue` as Portfolio accounting and must return immutable GC grid-state values. Harvester startup exposes these operations on its account portfolio context. Production GC BUY fill events now atomically stage the Portfolio and per-BUY basis projections with the matching grid reservation transition; terminal order reconciliation releases only the unused reservation after complete broker fill history is applied and verified. The latest-transition evaluator can read the grid state when a GC pair route is supplied, but canonical config and acceptance remain disabled and no GC market-data subscription is active.
- `updateAggressiveTradingAccounting()` stages the Aggressive Portfolio Position and per-BUY basis ledger immutably, requires both projections to agree on duplicate execution identity, and verifies that their active base quantities reconcile exactly before returning the next state.
- The account-scoped Portfolio workflow serializes GC accounting and fresh grid-state/anchor transitions on the same account queue used by CG and RS.
- Registered GC-owned canonical user-data fills route to this GC accounting workflow; they are not applied to the Conservative `RecoveryLedger` or Conservative Position.
- BUY accounting and explicitly allocated SELL accounting are supported by the application use case. Grid SELL orders carry one `inventoryLotId` in registered order ownership; the fill router calculates base debit and net quote proceeds from actual canonical Fill commission facts. A SELL without a lot ID is rejected. Consolidated recovery SELLs still require a complete explicit multi-lot allocation plan and are rejected until that plan is available.

This does **not** complete the trading runtime. GC grid BUY planning, reservation, submission, canonical acknowledgement, partial-fill accounting and terminal reservation release are implemented. Per-originating-lot GRID SELL planning, active-order duplicate suppression, shared-executor submission, canonical fill accounting and fail-closed terminal reconciliation are implemented. Strict-threshold RECOVERY is persisted in the in-process grid state, and shutdown/operator BUY pauses suppress new BUY plans while preserving per-lot SELL management. Independent market-scoped GC STOP/RESUME controls and the dedicated shutdown participant are wired; process shutdown remains blocked while any GC inventory or owned order remains because durable persistence/restart replay are deferred. Consolidated multi-lot recovery allocation/execution, GC-owned SELL cancellation/fill-race takeover and production-flow DSR scenarios remain outstanding. GC stays disabled and unselectable.

**Owner-directed delivery order:** first complete and prove the working in-process application and trading lifecycle. Durable grid-anchor/reservation persistence, operational-state fill replay and process-restart recovery are the final phase and must not block that work. No restart-safety claim is permitted before that final phase is complete.
