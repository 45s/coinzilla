---
title: Legacy Position Reducer Runtime Flows
status: active
type: architecture
owner: harvester
created: 2026-11-25
last_verified: 2026-12-10
source_commit: f26d228aeb1254d6acc3c4d04a8a3330ffb69655
---

# Legacy Position Reducer Runtime Flows

**Document type:** maintained implementation map

**Owner issue:** [#1841](https://github.com/45s/coinzilla/issues/1841)

**Normative domain contract:** [Legacy Position Reducer Domain Specification](./legacy-position-reducer-domain-specification.md)

> This document answers **where LPR starts, what invokes it, what it reads, and what it does next**. It is a source-navigation map, not a second policy authority. The diagrams describe the inspected implementation and explicitly flag places where it does not yet satisfy the owner-approved contract. Do not infer exchange authorization from runtime acceptance or these diagrams.

## 1. Runtime at a glance

Legacy Position Reducer (LPR) is not a separate polling loop or broker client. It is composed into Harvester's existing account-owned, serialized Trading Engine:

- LPR uses the account's shared `Portfolio`, `OrderRegistry`, legacy-position state and update queue.
- LPR evaluates through the shared `createLatestTransitionEvaluator` dispatch.
- LPR order intents are authorized by the shared quote/base commitment allocator.
- LPR orders are submitted through the engine-owned submitter and the normal broker port.
- LPR BUY fills update the owned recovery Position; SELL fills are staged and reconciled as a complete terminal mixed-SELL boundary.
- The durable LPR STOP workflow is restored before process start and is separate from the in-memory cycle snapshot.

Global configuration is enabled by default in `LEGACY_POSITION_REDUCER_CONFIG`; the resolved per-market map still controls whether a symbol is eligible and which `tradingEnvironment` it may use. The current configured LINEAUSDT route is TESTNET-only. This does **not** authorize a TESTNET or LIVE session.

Process restart/replay and authoritative third-asset commission valuation remain deferred.

## 1.1 External-order policy and decision diagnostics

Every configured LPR pair explicitly inherits `externalOrdersPolicy: IGNORE` from
`apps/harvester/legacy-position-reducer.js`, matching the Conservative market
policy. This setting applies only to unmatched external/manual exchange orders.
It does not bypass LPR-owned order reconciliation, account-safety blockers,
durable STOP, market pause, fresh-price requirements, account-wide quote/base
authorization, exchange filters, or the final shared submission gate. A
Harvester-generated order with ambiguous ownership remains fail-closed.

LPR decision and order-lifecycle diagnostics are emitted at DEBUG without an
operator opt-in flag. The bounded `LPR_ORDER_TRACE` records cover:

1. Route-dispatch inclusion/exclusion (with a stable skip reason), runtime input eligibility, market metadata lookup, snapshot request/result,
   cycle and inventory facts, active orders, STOP/pause/reconciliation flags.
2. SELL eligibility, SELL policy input/result, BUY policy input/result,
   action construction, and stable no-action/WAIT/BLOCK reason codes.
3. Account-wide authorization request/result, including the exact rejection
   reason when quote/base commitments are insufficient or inconsistent.
4. Shared submission-gate deferral, including the exact gate reason (for
   example account safety, market pause, stale price, volatility protection,
   or post-only book crossing).
5. Durable submission intent, SELL cycle reservation, broker invocation/result,
   definite rejection, unknown outcome, and order lifecycle/fill handoff.

Records identify the canonical `legacy-position-reducer` strategy and market;
evaluation records also carry the originating `marketEventId` when available.
Order submission records carry safe order/position/cycle correlation fields.
Only allowlisted diagnostic fields are retained; arbitrary broker, account,
snapshot, credential, and callback payloads are not logged. High-volume trace
records use DEBUG and are written to the DEBUG/TRACE session files rather than
the compact INFO console. Logging is failure-isolated and never controls a
trading decision.

A BUY that is not submitted must be distinguishable as one of: no BUY action
from the domain policy, WAIT/BLOCK from a domain rule, authorization denial,
submission-gate deferral, order validation failure, broker rejection, or an
unknown submission outcome. The `reason`/`reasonCode` field is the actionable
cause; a generic `submitted: false` is not sufficient evidence.

## 2. Startup is composition, not the first strategy decision

The startup path restores safety state and constructs the LPR runtime. It does not submit the first BUY or SELL merely because Harvester started.

```mermaid
flowchart TD
    A["startHarvester()"] --> B["Resolve app config and eligible legacyPositionReducerPairs"]
    B --> C{"Any LPR pair configured?"}
    C -- "No" --> Z["No LPR runtime dispatch"]
    C -- "Yes" --> D["Require verified Operational State Store"]
    D --> E["Restore durable LPR STOP before process start"]
    E --> F["Resolve account runtime from AccountRuntimeRegistry"]
    F --> G["Create LPR accounting workflow over shared account state"]
    G --> H["Create LPR runtime dispatch"]
    H --> I["Load canonical market metadata"]
    I --> J["Initialize configured legacy-position basis"]
    J --> K["Create shared serialized Trading Engine"]
    K --> L["Start user-data and market-data services"]
    L --> M["Wait for fresh price and trading readiness"]
    M --> N["First LPR evaluation: fresh-price event, or readiness resume for an already-deferred symbol"]
```

Important startup boundaries:

1. If an LPR route is configured, startup requires a verified Operational State Store. Failure to restore durable STOP state prevents process start.
2. `createLegacyPositionReducerAccountingWorkflow` is created with the account runtime's shared state; it is not an isolated Portfolio or OrderRegistry.
3. `createLegacyPositionReducerRuntimeDispatch` composes the runtime evaluator, account-wide action authorizer and engine-owned submitter.
4. Canonical market metadata is loaded before legacy-position initialization and engine activation.
5. Legacy configuration establishes an operator-authorized historical basis. It does not prove wallet custody or sellable quantity; current Spot balances and reservations are checked again during planning/authorization.
6. The current runtime does not restore an LPR cycle from a process-restart/replay contract. That work remains explicitly deferred.

Primary source: [start-harvester.js](../../../src/bootstrap/start-harvester.js), [create-legacy-position-reducer-runtime-dispatch.js](../../../src/strategies/legacy-position-reducer/bootstrap/runtime-dispatch.js), [create-accounting-workflow.js](../../../src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js).

## 3. Actual entry points and event triggers

### 3.1 Trigger matrix

| Entry point | What it does for LPR | Does it immediately evaluate LPR? |
|---|---|---|
| Accepted fresh market-price event | Stores the fresh price and calls the shared latest-transition evaluator | **Yes.** This is the normal recurring decision trigger. |
| LPR BUY execution report / fill | Validates registered LPR ownership and applies the canonical BUY fill to the recovery Position and BUY execution VWAP | **No direct reevaluation.** The LPR order handler does not set the user-data `reevaluate` flag. |
| LPR SELL execution report / fill | Records/stages the canonical SELL fill; a terminal SELL causes complete order-fill-history reconciliation and mixed accounting | **No direct reevaluation.** The terminal event completes accounting/reconciliation, not a new LPR decision. |
| User-data event that explicitly requests reevaluation | The user-data handler calls `tradingEngine.evaluateLatest({ symbol })` | **Yes, if the event result sets `reevaluate: true`.** The LPR-owned order-status path inspected here does not set it. |
| Deferred strategy evaluation | User-data finalization resumes symbols already in the deferred-evaluation set when readiness returns | **Conditionally.** Only previously deferred symbols are resumed. |
| Fresh market-book event | Stores the fresh book; if the symbol is already deferred and not paused, calls the latest-transition evaluator | **Conditionally.** A book update alone does not evaluate every LPR market. |
| Trailing-BUY replacement completion | After cancellation/reconciliation and readiness checks, the engine calls the latest-transition evaluator again | **Yes**, unless stopping/readiness gates prevent it. The preflight-only pass itself skips LPR. |
| Preflight-only evaluation | Validates a Conservative replacement candidate | **No.** `createLatestTransitionEvaluator` skips LPR for `preflightOnly`. |
| Shutdown-recovery-only evaluation | Runs the Conservative shutdown-recovery path | **No.** `createLatestTransitionEvaluator` skips LPR for `shutdownRecoveryOnly`. |
| Timer / periodic poll | No LPR-specific recurring timer is wired into the inspected dispatch path | **No.** The fresh-price waiter has a timeout for waiting on data; it is not an LPR polling loop. |

### 3.2 Normal market-price entry

```mermaid
flowchart TD
    A["Market-data price event"] --> B["createMarketPriceTransitionHandler"]
    B --> C{"Price fresh?"}
    C -- "No" --> X["Reject as STALE_MARKET_PRICE"]
    C -- "Yes" --> D["Store price + market event identity"]
    D --> E{"shutdownBuyGate active?"}
    E -- "Yes" --> F["evaluateLatestTransition(shutdownRecoveryOnly=true)"]
    F --> G["LPR dispatch skipped"]
    E -- "No" --> H{"Trading unavailable or market paused?"}
    H -- "Yes" --> I["Shared evaluator applies readiness/deferred gates"]
    H -- "No" --> J{"CG-owned active BUY eligible for trailing replacement?"}
    J -- "Yes" --> K["Preflight / cancel / reconcile / replacement"]
    K --> L["Latest evaluator after successful replacement"]
    J -- "No" --> M["Latest evaluator"]
    I --> M
    L --> N["Conservative then LPR dispatch"]
    M --> N
    N --> O["LPR runtime evaluator"]
```

The trailing-BUY path is not a separate LPR engine. The shared market-price dispatcher checks canonical OrderRegistry ownership and invokes this CG-specific path only for a Coin Grabber-owned BUY. An LPR-owned BUY bypasses CG pair configuration and trailing repricing, then proceeds to the latest-transition evaluator for LPR dispatch. If a CG replacement runs, it returns to the latest-transition evaluator after cancellation/reconciliation; its `preflightOnly` validation pass does not dispatch LPR.

### 3.3 User-data entry and the important non-trigger

```mermaid
flowchart TD
    A["Broker executionReport"] --> B["Serialized user-data event handler"]
    B --> C["Shared Trading Engine: processUserDataEvent"]
    C --> D["Resolve OrderRegistry ownership"]
    D --> E{"LPR-owned order?"}
    E -- "No" --> F["Other strategy / generic order workflow"]
    E -- "Yes: BUY" --> G["Apply canonical BUY fill to shared Portfolio + LPR execution VWAP"]
    E -- "Yes: SELL" --> H["Stage canonical SELL fill"]
    H --> I{"Terminal SELL status?"}
    I -- "No" --> J["Keep same SELL lifecycle; await authoritative update"]
    I -- "Yes" --> K["Fetch/reconcile complete canonical terminal fill history"]
    K --> L["Commit mixed recovery + legacy accounting boundary"]
    G --> M["Return from LPR order-status handler"]
    J --> M
    L --> M
    M --> N["User-data finalization"]
    N --> O{"Event requested reevaluate?"}
    O -- "Yes" --> P["evaluateLatest(symbol)"]
    O -- "No" --> Q["No direct LPR evaluation"]
    P --> R["Latest evaluator may dispatch LPR"]
    Q --> S{"Symbol already deferred?"}
    S -- "Yes" --> T["resumeDeferredStrategyEvaluations()"]
    S -- "No" --> U["Wait for next fresh market price"]
    T --> R
```

**Do not draw an LPR BUY-fill or SELL-fill arrow directly into a new BUY/SELL decision.** The inspected LPR order-status handler returns the order/accounting result without `reevaluate: true`. The user-data handler may still resume an already-deferred symbol, but that is conditional and is not the same as every LPR fill triggering a fresh decision.

Sources: [create-market-price-transition-handler.js](../../../src/use-cases/create-market-price-transition-handler.js), [create-latest-transition-evaluator.js](../../../src/bootstrap/create-latest-transition-evaluator.js), [create-user-data-event-transition.js](../../../src/use-cases/create-user-data-event-transition.js), [create-user-data-event-handler.js](../../../src/bootstrap/user-data/create-user-data-event-handler.js), [order-event-workflow.js](../../../src/use-cases/order-event-workflow.js).

## 4. Shared Trading Engine dispatch

The latest-transition evaluator runs the Conservative evaluator first, then LPR:

```mermaid
flowchart TD
    A["evaluateLatestTransition(options)"] --> B["Run Conservative latest-transition evaluator"]
    B --> C{"Conservative result ok?"}
    C -- "No" --> X["Return failure; LPR is not called"]
    C -- "Yes" --> D{"preflightOnly or shutdownRecoveryOnly?"}
    D -- "Yes" --> Y["Return Conservative result; LPR is skipped"]
    D -- "No" --> E{"LPR runtime dispatch configured?"}
    E -- "No" --> Z["Return Conservative result"]
    E -- "Yes" --> F["Call evaluateLegacyPositionReducerTransition"]
    F --> G{"LPR result ok?"}
    G -- "No" --> W["Return LPR failure"]
    G -- "Yes" --> H{"LPR result skipped?"}
    H -- "Yes" --> Z
    H -- "No; Conservative was skipped" --> I["Return LPR result"]
    H -- "No; both evaluated" --> J["Return combined result"]
```

A Conservative **skip** can still be an `ok` result, so an LPR-only market can reach LPR dispatch. A Conservative **failure** prevents LPR dispatch for that evaluation. LPR is not invoked by preflight-only or shutdown-recovery-only evaluation.

The dispatch supplies the current engine state, market readiness predicates, account snapshot, canonical LPR market metadata, account-wide action authorizer and LPR order submitter. A missing account-wide authorizer is a fail-closed condition and attempts to latch durable STOP.

Sources: [create-latest-transition-evaluator.js](../../../src/bootstrap/create-latest-transition-evaluator.js), [create-legacy-position-reducer-runtime-dispatch.js](../../../src/strategies/legacy-position-reducer/bootstrap/runtime-dispatch.js).

## 5. Runtime input and snapshot schema

The runtime evaluator first requires:

- a fresh price in `state.prices` for the requested symbol;
- an eligible configured entry in `legacyPositionReducerPairs`;
- canonical market metadata for the same symbol.

A missing/stale price or missing pair is a structured skip. Missing canonical metadata is an error.

The runtime snapshot is assembled from the shared account and LPR accounting workflow:

| Field | Meaning / source |
|---|---|
| `cycleState` | Canonical LPR cycle identity and lifecycle status, including `cycleId`, `positionId`, status and the sole SELL identity when submitted |
| `recoveryPosition` | Actual Portfolio Position snapshot: `positionId`, base `quantity`, quote `spent`; absent before the first BUY fill |
| `planInput` | Recovery quantity/cost basis, configured legacy slice, remaining legacy quantity, verified unreserved Spot legacy quantity, legacy average cost and optional third-asset fee quote value |
| `cumulativeNetSellProceeds` | Currently `"0"` in the snapshot; the cycle permits one SELL and SELL proceeds are staged until terminal reconciliation |
| `pendingBuyCommitment` | Quote commitment of active LPR BUY orders in the cycle |
| `activeOrders` | Active orders for this LPR market resolved through the shared OrderRegistry and ownership |
| `stopState` | Durable LPR STOP snapshot |
| `strategyStopped` | Current implementation combines process stopping and durable LPR STOP into this flag |
| `marketPaused` | Market pause state from in-memory, durable and operator pause sets |
| `reconciliationComplete` | Requires no blocking open order, fresh price, and no account reconciliation, safety-halt or accounting-failure flag |
| `lastBuyPrice` | Completed LPR BUY execution VWAP for the current cycle |

The plan-input fields are deliberately not equivalent to wallet balances:

- `configuredLegacyQuantity` is the configured per-cycle legacy slice (`pairConfig.sellQuantity`).
- `legacyRemainingQuantity` is the remaining operator-authorized legacy amount.
- `verifiedUnreservedLegacyQuantity` is derived from the canonical account snapshot after tracked Portfolio quantities and reservations are deducted.
- The SELL planner may use only the amount supported by all three limits.

### Illustrative schema (field names are source-backed; this is not an exported TypeScript interface)

```ts
type LifecycleOutcome = "SUBMIT" | "WAIT" | "BLOCK" | "RECONCILE";

type LegacyPositionReducerOwnership = {
  strategyId: "legacy-position-reducer";
  purpose: "RECOVERY_BUY" | "RECOVERY_SELL";
  positionId: string;
  cycleId: string;
};

type LegacyPositionReducerCycleState = {
  cycleId: string;
  positionId: string;
  status:
    | "ACCUMULATING"
    | "SELL_SUBMITTED"
    | "RECONCILIATION_REQUIRED"
    | "CLOSED"
    | "UNRESOLVED";
  sellOrderIdentity: {
    clientOrderId: string;
    brokerOrderId?: string;
  } | null;
  terminalOrderStatus: "FILLED" | "CANCELED" | "REJECTED" | "EXPIRED" | null;
  terminalReconciled: boolean;
  profitabilityEligible: boolean | null;
};

type LegacyPositionReducerPositionSnapshot = {
  positionId: string;
  quantity: string;
  spent: string;
};

type LegacyPositionReducerPlanInput = {
  recoveryQuantity: string;
  configuredLegacyQuantity: string;
  legacyRemainingQuantity: string;
  verifiedUnreservedLegacyQuantity: string;
  recoveryCostBasis: string;
  legacyAverageCost: string;
  thirdAssetFeeQuoteValue?: string;
};

type LegacyPositionReducerRuntimeSnapshot = {
  cycleState: LegacyPositionReducerCycleState;
  recoveryPosition?: LegacyPositionReducerPositionSnapshot;
  planInput: LegacyPositionReducerPlanInput;
  cumulativeNetSellProceeds: string;
  pendingBuyCommitment: string;
  activeOrders: Array<{
    clientOrderId: string;
    brokerOrderId?: string;
    market: object;
    side: "BUY" | "SELL";
    status: string;
    originalQuantity: object;
    executedQuantity: object;
    limitPrice: object;
    ownership?: LegacyPositionReducerOwnership;
  }>;
  stopState: { status: "CLEAR" | "STOPPED"; decision?: object | null };
  strategyStopped: boolean;
  marketPaused: boolean;
  reconciliationComplete: boolean;
  lastBuyPrice?: string;
};
```

Lifecycle decisions and order actions are separate concepts:

- A lifecycle decision is `SUBMIT`, `WAIT`, `BLOCK` or `RECONCILE`.
- `WAIT` requires the known `clientOrderId` and `brokerOrderId`.
- `RECONCILE` preserves the original `clientOrderId`; the broker ID is included when known.
- A submitted action carries side-specific purpose plus `strategyId`, `positionId` and `cycleId`. BUY uses `RECOVERY_BUY`; SELL uses `RECOVERY_SELL`.
- The shared OrderRegistry stores ownership; a symbol or side alone is not sufficient to attribute an order to LPR.

Sources: [create-runtime-evaluator.js](../../../src/strategies/legacy-position-reducer/use-cases/create-runtime-evaluator.js), [create-accounting-workflow.js](../../../src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js), [order-callbacks.js](../../../src/strategies/legacy-position-reducer/use-cases/order-callbacks.js), [cycle-state.js](../../../src/strategies/legacy-position-reducer/domain/cycle-state.js).

## 6. LPR decision policy: SELL first, then BUY when appropriate

```mermaid
flowchart TD
    A["Fresh price + canonical metadata + runtime snapshot"] --> B{"Can evaluate SELL?"}
    B -- "No" --> H["Evaluate BUY policy / existing-order outcome"]
    B -- "Yes" --> C["Evaluate pure mixed-SELL decision"]
    C --> D{"Decision is SUBMIT?"}
    D -- "No" --> E["Return SELL WAIT / BLOCK / RECONCILE"]
    D -- "Yes" --> F{"Current market price >= planned SELL price?"}
    F -- "No" --> H
    F -- "Yes" --> G["Build one owned SELL action; round execution price up to tick"]
    G --> I["Authorize shared account commitments"]
    I --> J["Submit through LPR engine-owned submitter"]
    H --> K{"Existing order / cycle / STOP / readiness blocks?"}
    K -- "Yes" --> L["Return WAIT / RECONCILE / BLOCK"]
    K -- "No" --> M["Build next BUY tranche"]
    M --> N["Validate exchange filters and investment limit"]
    N --> O{"BUY eligible?"}
    O -- "No" --> L
    O -- "Yes" --> P["Authorize shared account commitments"]
    P --> Q["Submit one owned BUY action"]
```

### 6.1 SELL eligibility and trigger

The current evaluator considers SELL only when all these conditions hold:

- no active LPR order exists for the market;
- the cycle is `ACCUMULATING`;
- the current implementation's STOP state is clear;
- the process is not stopping;
- the market is not paused;
- reconciliation is complete;
- the recovery Position has positive quantity.

The pure SELL policy then plans one mixed SELL. If its decision is `SUBMIT`, the runtime submits only when the current market price is at or above the planned minimum price. The execution price is rounded **up** to the canonical price tick and must not fall below the planned profitability target.

If the SELL policy returns a non-SUBMIT lifecycle decision, that decision is returned; the evaluator does not fall through to BUY. If the SELL policy says SUBMIT but the current price is still below the planned price, the runtime falls through to the BUY policy.

### 6.2 Mixed SELL economics

The planner's legacy slice is bounded by:

```text
legacySellQuantity =
  min(configured sellQuantity,
      remaining authorized legacy quantity,
      verified unreserved Spot legacy quantity)
```

The planner then:

1. Adds actual recovery Position quantity to the eligible legacy slice.
2. Accounts for base-asset fee gross-up and quantity-step precision.
3. Allocates gross SELL quantity and base commission between recovery and legacy inventory without exceeding either allocation.
4. Calculates separate recovery, legacy and combined-cycle cost/proceeds targets.
5. Uses the highest required total-net-proceeds target.
6. Grosses up quote fees and an explicitly valued third-asset fee.
7. Divides by SELL quantity and rounds the minimum price **up** to the price tick.

Post-fill profitability is recalculated from canonical fills and actual commissions, not from the planning fee assumptions:

- recovery allocation must earn at least `minProfit`;
- any legacy allocation must not realize a loss against its fixed historical cost basis;
- combined recovery + legacy cycle must earn at least `minProfit`.

All applicable gates must pass. Third-asset commission valuation has no approved authoritative runtime source yet; an unknown/unvalued fee must not be treated as zero.

### 6.3 BUY cadence

When no eligible SELL is submitted, the BUY policy:

- uses the current market price as the initial reference when no recovery Position exists;
- requires completed BUY execution VWAP for a later tranche;
- reuses the Conservative initial-buy-price helper with `priceStepPercent`;
- rounds configured `orderQuantity` down to the exchange quantity step;
- checks min/max quantity, min/max notional, min/max price and the optional investment limit;
- refuses duplicate or unowned active orders and respects cycle, pause, STOP and reconciliation state.

The BUY policy creates an intent only. Shared account quote/base balances and concurrent strategy reservations are authorized by the Trading Engine allocator.

Sources: [create-transition-evaluator.js](../../../src/strategies/legacy-position-reducer/use-cases/create-transition-evaluator.js), [evaluate-buy-decision.js](../../../src/strategies/legacy-position-reducer/domain/evaluate-buy-decision.js), [evaluate-sell-decision.js](../../../src/strategies/legacy-position-reducer/domain/evaluate-sell-decision.js), [calculate-sell-plan.js](../../../src/strategies/legacy-position-reducer/domain/calculate-sell-plan.js), [calculate-profitability.js](../../../src/strategies/legacy-position-reducer/domain/calculate-profitability.js).

## 7. Shared account authorization and order submission

LPR does not reserve quote/base funds independently. Before a new action reaches the broker, the LPR authorizer uses the shared account allocator and current ownership/Portfolio state.

```mermaid
sequenceDiagram
    participant Policy as LPR policy
    participant Auth as LPR action authorizer
    participant Alloc as Shared quote/base allocator
    participant Submit as LPR order submitter
    participant Store as Operational State Store
    participant Registry as Shared OrderRegistry
    participant Broker

    Policy->>Auth: one BUY or SELL action + snapshot
    Auth->>Alloc: account balances, Portfolio, active orders, LPR commitments
    Alloc-->>Auth: exactly one executable action or deferred/blocked result
    alt exactly one executable action, no deferred action
        Auth-->>Submit: authorized lifecycle decision + action
        Submit->>Submit: validate side, purpose, Position and cycle ownership
        Submit->>Store: persist durable submission intent
        alt SELL
            Submit->>Registry: durably reserve the cycle's sole SELL after intent
        end
        Submit->>Registry: register pending order with LPR ownership
        Submit->>Broker: submit through shared broker port
        alt acknowledged
            Broker-->>Submit: canonical acknowledged order
            Submit->>Registry: attach brokerOrderId
        else unknown / deferred / unsafe failure
            Submit->>Store: latch durable STOP with original order identity
        end
    else exactly one deferred action
        Auth-->>Policy: deferred / skipped; no broker call
    else allocation error or ambiguous result
        Auth->>Store: latch durable LPR STOP
        Auth-->>Policy: no submission
    end
```

The account authorizer includes the recovery Position quantity and verified unreserved legacy quantity in base allocation, computes the outstanding recovery amount from cost basis less cumulative net proceeds, and passes the action through `allocateStrategyOrderCommitments`. Exactly one executable action with no deferred action is required to proceed. Exactly one deferred action returns a skip/defer result without broker submission; allocation errors or ambiguous/inconsistent decisions attempt to latch durable STOP.

The submitter validates:

- `side=BUY` with `purpose=RECOVERY_BUY`, or `side=SELL` with `purpose=RECOVERY_SELL`;
- `strategyId=RECOVERY_SELLER`;
- non-empty `positionId` and `cycleId`.

SELL has an additional ordering invariant: durable submission intent is recorded **before** the sole-SELL cycle reservation; the reservation must be durably acknowledged before the pending order is registered and broker I/O proceeds. Unknown/deferred SELL submission and SELL submission failure latch STOP. The shared submission gate still enforces trading readiness, account blockers, open-order ownership, market pause, market-book/post-only constraints and the other shared safety rules.

A generic account-scoped safety blocker continues to block every order side. The LPR-specific STOP contract below must not be implemented by weakening that generic account blocker.

Sources: [create-action-authorizer.js](../../../src/strategies/legacy-position-reducer/use-cases/create-action-authorizer.js), [strategy-order-commitments.js](../../../src/use-cases/strategy-order-commitments.js), [create-order-submitter.js](../../../src/strategies/legacy-position-reducer/use-cases/create-order-submitter.js), [create-submission-gate.js](../../../src/shared/application/create-submission-gate.js).

## 8. Fill and terminal SELL reconciliation

```mermaid
sequenceDiagram
    participant Stream as Broker user-data stream
    participant Engine as Shared order-event workflow
    participant Registry as OrderRegistry
    participant Fill as Canonical fill recorder
    participant History as Broker fill history
    participant LPR as LPR accounting workflow
    participant Store as Operational State Store

    Stream->>Engine: executionReport / canonical fill
    Engine->>Registry: resolve order + LPR ownership
    Engine->>Fill: deduplicate and stage canonical fill
    alt LPR BUY fill
        Engine->>LPR: applyBuyFill(fill)
        LPR->>LPR: apply to shared Portfolio + update BUY execution VWAP
    else LPR SELL fill
        Note over Engine,LPR: Streamed SELL fills are staged; mixed accounting waits for terminal reconciliation.
    end
    Stream->>Engine: terminal SELL order update
    Engine->>History: fetch complete canonical fill history for original broker order
    History-->>Engine: canonical fill set
    Engine->>LPR: reconcileTerminalMixedSell(order, canonicalFills)
    LPR->>LPR: validate identity, allocations, commissions and profitability
    LPR->>LPR: atomically prepare recovery + legacy accounting projections
    LPR->>Store: append durable mixed-SELL reconciled fact
    Store-->>LPR: durable acknowledgement
    LPR->>LPR: publish Portfolio/legacy/registry/cycle state and release reservation
    LPR-->>Engine: reconciled accounting result
    Engine->>Registry: mark terminal order reconciliation complete
```

Safety boundaries:

- A BUY fill must match the registered LPR-owned BUY order, market, broker identity, Position and cycle. The fill is applied to the shared Portfolio and contributes to the cycle's completed BUY VWAP.
- SELL stream fills are staged in the canonical fill recorder. They are not treated as final mixed recovery/legacy accounting one fill at a time.
- A terminal SELL requires the complete canonical fill history. The workflow allocates actual fills and commissions between recovery and legacy inventory, prepares both projections, persists the durable reconciliation fact, then publishes the state and releases the sole-SELL reservation.
- Missing history, mismatched identity, failed accounting commit or missing durable acknowledgement fails closed; the order-event workflow pauses and attempts to latch durable STOP.
- The durable fact and actual fill set are the replay boundary for exact-once accounting; a stream event alone is not proof that the whole terminal order has been reconciled.

Sources: [order-event-workflow.js](../../../src/use-cases/order-event-workflow.js), [create-user-data-event-transition.js](../../../src/use-cases/create-user-data-event-transition.js), [create-accounting-workflow.js](../../../src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js), [order-callbacks.js](../../../src/strategies/legacy-position-reducer/use-cases/order-callbacks.js).

## 9. Recovery-cycle state machine and terminal outcomes

```mermaid
stateDiagram-v2
    [*] --> ACCUMULATING
    ACCUMULATING --> ACCUMULATING: sequential BUY tranche after prior BUY is terminal and reconciled
    ACCUMULATING --> SELL_SUBMITTED: reserve the sole SELL before broker I/O
    SELL_SUBMITTED --> SELL_SUBMITTED: OPEN / PARTIALLY_FILLED, same order identity
    SELL_SUBMITTED --> RECONCILIATION_REQUIRED: unknown submission or acknowledgement
    RECONCILIATION_REQUIRED --> RECONCILIATION_REQUIRED: reconcile original clientOrderId; no blind retry
    SELL_SUBMITTED --> CLOSED: FILLED + complete reconciliation + every profitability gate passes
    SELL_SUBMITTED --> UNRESOLVED: CANCELED / REJECTED / EXPIRED
    SELL_SUBMITTED --> UNRESOLVED: FILLED but profitability gate fails
    CLOSED --> [*]
    UNRESOLVED --> [*]: blocked pending approved recovery policy
```

The domain state factory also defines `RECONCILIATION_REQUIRED` and `reconcileLegacyPositionReducerCycleSell`; the latter preserves terminal status, reconciliation state and profitability eligibility in the canonical cycle-state shape. The current application workflow reconstructs an active UNKNOWN order as `SELL_SUBMITTED` while returning a `RECONCILE` decision; it does not publish the domain's `RECONCILIATION_REQUIRED` state for that path. Its terminal outcome projection also stores `sellOrderClientId`, `sellOrderBrokerOrderId`, `appliedFillIds` and `eligible` instead of canonical `sellOrderIdentity`, `terminalOrderStatus`, `terminalReconciled` and `profitabilityEligible` fields. The BUY policy validates the canonical cycle state, so this application/domain projection mismatch needs an application-level regression and correction.

The state diagram is per-cycle: `CLOSED` ends that cycle. A later recovery cycle is a new instance with a distinct `cycleId`; it is not a transition back to `ACCUMULATING` inside the closed cycle.

The intended contract is:

| Terminal condition | Required cycle result | New SELL / BUY cycle |
|---|---|---|
| SELL remains OPEN / PARTIALLY_FILLED | Keep the same sole SELL identity and reservation; stage fills | No replacement or second SELL |
| SELL submission/acknowledgement is unknown | `RECONCILIATION_REQUIRED`; retain original identity/reservation and return `RECONCILE` | No blind retry or new action |
| Terminal `FILLED`, fully reconciled, all profitability gates pass | `CLOSED` | A distinct next cycle may be created |
| Terminal `FILLED`, profitability gate fails | `UNRESOLVED` plus durable global STOP for the adverse result | No second SELL or next BUY cycle |
| Terminal `CANCELED`, `REJECTED` or `EXPIRED`, including partial execution | `UNRESOLVED` after complete fill reconciliation | No second SELL or next BUY cycle |

### 9.1 Confirmed implementation defect

At the audited source baseline, `publishTerminalMixedSellAccounting` chooses the cycle status using only `profitability.eligible`:

```js
status: eligible ? "CLOSED" : "UNRESOLVED"
```

It does not also require `terminalRegisteredOrder.status === "FILLED"`. Therefore a terminal non-FILLED SELL could be marked `CLOSED` if its partial fills happen to pass the profitability calculation. Conversely, a FILLED but under-target SELL becomes `UNRESOLVED`, but the successful accounting result is returned without latching the durable global STOP required for the adverse profitability outcome.

The order-event workflow latches STOP when terminal mixed-SELL reconciliation is unavailable or fails; it does not inspect a successful result's `profitability.eligible` flag to latch STOP. The accounting workflow tests inspected cover FILLED success and FILLED ineligible accounting, but do not provide an application-level terminal CANCELED/REJECTED/EXPIRED regression for this branch.

Tracked in [#1842](https://github.com/45s/coinzilla/issues/1842). Do not treat the intended state diagram above as proof that the current application path enforces it.

Persisted STOP identity is canonical: new blocker facts use producer `LEGACY_POSITION_REDUCER_STOP_WORKFLOW` and reason `LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION`. The restore/resolution compatibility boundary also recognizes historical `RECOVERY_SELLER_STOP_WORKFLOW` facts and explicitly untagged historical facts carrying `RECOVERY_SELLER_UNEXPECTED_CONDITION`. An explicit `USER_DATA_EVENT_HANDLER` producer always takes precedence, even when its reason collides with the historical Recovery Seller reason; no new LPR STOP write may emit the historical producer/reason pair.

## 10. STOP: approved contract versus current implementation

> Historical audit snapshot: the divergence described in this section records the earlier source baseline. Current STOP admission is documented in Section 13; the earlier incident evidence is retained intentionally.

The owner-approved decision is recorded in the 2026-11-24 discussion on [LPR issue #1780](https://github.com/45s/coinzilla/issues/1780). The contract is an **investment-spend gate**, not a blanket ban on recovering already-owned inventory. The owner-approved issue decision governs this exception; the canonical domain specification must remain synchronized with it:

- STOP blocks additional LPR BUY spending.
- Existing-order WAIT/RECONCILE and confirmed-fill accounting continue.
- An otherwise-valid **first** recovery SELL may proceed only if the cycle has not used its sole SELL lifecycle and every independent safety, custody, ownership, exchange-filter and profitability gate passes.
- STOP does not authorize a second, continuation, replacement or retry SELL.
- An authorized administrator may resolve STOP only after the cause is fixed, authoritative order/fill/balance reconciliation is complete, Portfolio/legacy/reservation accounting is verified and the durable resolution fact is acknowledged.
- Automatic clear, self-resume and implicit resume are forbidden.

```mermaid
flowchart TD
    A["Unexpected / unsupported LPR condition"] --> B["Persist first durable STOP evidence"]
    B --> C["STOP remains sticky"]
    C --> D{"Requested operation"}
    D -- "New LPR BUY / additional quote spend" --> E["BLOCK"]
    D -- "Existing owned order" --> F["WAIT / RECONCILE; preserve identity and facts"]
    D -- "First recovery SELL" --> G{"Sole SELL unused and all independent SELL gates pass?"}
    G -- "No" --> E
    G -- "Yes" --> H["SELL may proceed under approved contract"]
    C --> I{"Authorized administrator resolution?"}
    I -- "No / incomplete evidence" --> C
    I -- "Cause fixed + orders/fills/balances reconciled + accounting verified + durable fact acknowledged" --> J["Resolve STOP; no automatic order submission"]
```

### 10.1 Current implementation divergence

The inspected implementation still behaves more restrictively than that approved contract:

1. `getLegacyPositionReducerRuntimeSnapshot` maps durable STOPPED state into `strategyStopped`.
2. `createLegacyPositionReducerTransitionEvaluator.canEvaluateSell` requires STOP to be clear and `strategyStopped === false`; the SELL transition also returns early when STOP is active. This prevents an otherwise-valid first recovery SELL.
3. `createLegacyPositionReducerStopWorkflow` persists LPR STOP as an account-scoped safety blocker and activates the shared account admission blocker. The shared submission gate correctly treats a generic account-scoped blocker as a block on every order side, so the LPR STOP currently blocks SELL as well as BUY.
4. The stop workflow has an evidence-backed internal `resolve` operation, but the operator facade exposes read-only STOP status; the authorized administrator command is not wired through that facade.
5. The scenario matrix still needs application-level proof that existing UNKNOWN orders continue to reconcile while STOP is active.

Do **not** weaken the generic account-scoped safety blocker to implement the LPR exception. LPR STOP needs a separate strategy-purpose-aware admission path; unrelated account blockers must continue to block all order sides and all strategies.

Tracked in [#1843](https://github.com/45s/coinzilla/issues/1843).

Sources: [create-runtime-evaluator.js](../../../src/strategies/legacy-position-reducer/use-cases/create-runtime-evaluator.js), [create-transition-evaluator.js](../../../src/strategies/legacy-position-reducer/use-cases/create-transition-evaluator.js), [create-stop-workflow.js](../../../src/strategies/legacy-position-reducer/use-cases/create-stop-workflow.js), [stop-decision.js](../../../src/strategies/legacy-position-reducer/domain/stop-decision.js), [resolve-stop.js](../../../src/strategies/legacy-position-reducer/use-cases/resolve-stop.js), [create-submission-gate.js](../../../src/shared/application/create-submission-gate.js).

## 11. Source map

| Responsibility | Source |
|---|---|
| Process startup, durable STOP restore, runtime composition, legacy initialization | [start-harvester.js](../../../src/bootstrap/start-harvester.js) |
| LPR dispatch factory | [create-legacy-position-reducer-runtime-dispatch.js](../../../src/strategies/legacy-position-reducer/bootstrap/runtime-dispatch.js) |
| Fresh-price acceptance and normal market trigger | [create-market-price-transition-handler.js](../../../src/use-cases/create-market-price-transition-handler.js) |
| Serialized market-book, deferred-evaluation and public engine entry points | [conservative-trading-engine.js](../../../src/strategies/coin-grabber/conservative/use-cases/create-engine-public-api.js) |
| Conservative-first / LPR-second shared dispatch | [create-latest-transition-evaluator.js](../../../src/bootstrap/create-latest-transition-evaluator.js) |
| Fresh price, pair config, metadata and runtime readiness snapshot | [create-runtime-evaluator.js](../../../src/strategies/legacy-position-reducer/use-cases/create-runtime-evaluator.js) |
| SELL-first / BUY-fallback composition | [create-transition-evaluator.js](../../../src/strategies/legacy-position-reducer/use-cases/create-transition-evaluator.js) |
| BUY policy | [evaluate-buy-decision.js](../../../src/strategies/legacy-position-reducer/domain/evaluate-buy-decision.js) |
| SELL policy and order-type/fee-role selection | [evaluate-sell-decision.js](../../../src/strategies/legacy-position-reducer/domain/evaluate-sell-decision.js) |
| Mixed SELL quantity, allocation, fee and minimum-price planning | [calculate-sell-plan.js](../../../src/strategies/legacy-position-reducer/domain/calculate-sell-plan.js) |
| Actual recovery / legacy / combined profitability gates | [calculate-profitability.js](../../../src/strategies/legacy-position-reducer/domain/calculate-profitability.js) |
| Shared account quote/base authorization | [create-action-authorizer.js](../../../src/strategies/legacy-position-reducer/use-cases/create-action-authorizer.js) |
| Durable submission intent, sole-SELL reservation and broker submission | [create-order-submitter.js](../../../src/strategies/legacy-position-reducer/use-cases/create-order-submitter.js) |
| Ownership callbacks and pending-order registration | [order-callbacks.js](../../../src/strategies/legacy-position-reducer/use-cases/order-callbacks.js) |
| Terminal order fill-history reconciliation and LPR STOP on reconciliation failure | [order-event-workflow.js](../../../src/use-cases/order-event-workflow.js) |
| Shared LPR Portfolio/legacy/cycle accounting | [create-accounting-workflow.js](../../../src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js) |
| Durable STOP restore/latch and internal resolver | [create-stop-workflow.js](../../../src/strategies/legacy-position-reducer/use-cases/create-stop-workflow.js), [resolve-stop.js](../../../src/strategies/legacy-position-reducer/use-cases/resolve-stop.js) |
| Final shared order admission gate | [create-submission-gate.js](../../../src/shared/application/create-submission-gate.js) |
| Global LPR enabled flag | [legacy-position-reducer.js](../../../config/strategies/legacy-position-reducer.js) |
| Per-market LPR route map | [legacy-position-reducer.js](../../../legacy-position-reducer.js) |

## 12. Current implementation gaps and deferred boundaries

> Historical audit snapshot: the findings below preserve the earlier review state and its tracked follow-ups. Use Section 13 for current-source ownership, STOP and submission behavior.

### Implementation gaps

- [#1842](https://github.com/45s/coinzilla/issues/1842) — require terminal `FILLED` status and a canonical terminal-cycle projection before closure; latch STOP for a FILLED under-target SELL.
- [#1843](https://github.com/45s/coinzilla/issues/1843) — implement the owner-approved investment-only STOP contract, preserve existing-order reconciliation and expose authorized administrator resolution.
- [#1780](https://github.com/45s/coinzilla/issues/1780) remains the separate from-scratch LPR scenario-coverage initiative. Do not treat existing unit/workflow tests or unmerged scenario mappings as complete scenario evidence.

### Deferred boundaries

- Process restart/replay of LPR cycle state and accounting.
- An authoritative execution-time quote valuation source for third-asset commissions.
- Full end-to-end scenario coverage for every RS-001…RS-010 boundary.
- Any TESTNET or LIVE exchange session, broker write, order submission or exchange-state mutation.

For the dated source-audit evidence, exact baseline, inspected tests, findings and verification boundary, see the [Legacy Position Reducer runtime audit report](../../archive/audits/reports/2026-11-25_17-15-00_recovery-seller-runtime-audit.md).

## Persisted STOP identity compatibility

New Legacy Position Reducer STOP blockers are persisted with producer `LEGACY_POSITION_REDUCER_STOP_WORKFLOW` and reason `LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION`. Startup and operational-state projection recognize that exact pair. Historical Recovery Seller STOP facts remain readable only with the historical producer/reason pair (or the pre-producer legacy record form); a user-data event handler cannot append either reserved STOP reason. This keeps LPR STOP strategy-scoped without allowing a same-reason account blocker to be misclassified.

The safety-blocker write use case rejects both the canonical and historical LPR STOP reason codes when supplied by `USER_DATA_EVENT_HANDLER`; this is enforced before append, not merely by the file-store schema validator. Historical untagged Recovery Seller STOP records remain replay-only compatibility input.

Historical `RECOVERY_SELLER_STOP_WORKFLOW` facts are replay-only: the STOP write use case rejects the historical producer even when paired with its historical reason. Compatibility tests seed such facts directly into the store to exercise the read/projector boundary; all new workflow writes use the canonical LPR producer and reason.

The append-only Operational State Store rejects both producer-tagged and untagged historical Recovery Seller STOP facts on new appends, while record verification and projection continue to read those historical facts for restart compatibility. Historical fixtures are seeded as pre-existing ledger records, never through the current write use case.

## 13. Current-source ownership, STOP and submission outcomes (2026-12-25)

This section records the current source contract verified for issue #2263 / PR #2264. Sections 10–12 remain as dated historical audit evidence; where their earlier implementation-gap statements conflict with this section, this current-source addendum is authoritative.

### 13.1 Recovery SELL purpose is not strategy identity

`RECOVERY_SELL` is an order purpose, not a standalone strategy. New runtime decisions, telemetry and durable ownership use the producing strategy's canonical identity. The shared composition-root validator in `src/bootstrap/create-harvester-strategy-submission-ownership-validator.js` dispatches to the owner-specific validators:

| Producer | Canonical strategy identity | Required ownership | Explicitly not interchangeable with |
| --- | --- | --- | --- |
| Conservative | `StrategyId.COIN_GRABBER` | Position identity and `RECOVERY_SELL` purpose; no LPR cycle ID | LPR Position/cycle ownership |
| Aggressive | `StrategyId.AGGRESSIVE_GRID` | Position identity and originating inventory-lot identity for `GRID_SELL`; no LPR cycle ID | LPR Position/cycle ownership |
| Legacy Position Reducer | `StrategyId.LEGACY_POSITION_REDUCER` | Position identity, cycle identity, matching `RECOVERY_BUY` / `RECOVERY_SELL` purpose and canonical order side | Conservative Position-only or Aggressive inventory-lot ownership |

The strategy-neutral dispatcher normalizes historical identifiers only at the compatibility boundary, then invokes the public validator owned by the canonical strategy. The old Recovery Seller name is not a new strategy ID, folder, or new persisted ownership value.

### 13.2 Validation and durable submission ordering

LPR action validation checks the action object, side, purpose, Position and cycle identity, and rejects a foreign strategy owner before execution. The LPR SELL lifecycle then requires durable submission-intent acknowledgement before cycle reservation; a reservation is not accepted unless its durable acknowledgement is explicit. The Conservative lifecycle validates its owner-specific Position identity before registering the local PENDING order. The shared operational-state validator applies the same strategy-specific ownership contract to durable order facts.

Consequently, invalid or cross-strategy ownership must not reach a broker submission. A local PENDING record, durable submission-intent fact, cycle reservation or broker call is not a substitute for owner validation.

### 13.3 Current STOP admission semantics

The current durable LPR STOP latch is investment-only: it blocks new BUY spending while allowing an otherwise eligible first SELL and existing-order reconciliation/accounting to continue. The STOP workflow explicitly clears the SELL admission block when the durable STOP is latched.

There are two deliberately stricter intermediate states:

- While STOP evidence is pending durable acknowledgement, both BUY and SELL admission remain closed. The system must not treat an unacknowledged safety decision as an active, durable STOP.
- After an operator resolves the persisted blocker, both sides remain closed until a controlled restart re-establishes the startup safety boundary.

The production HSR scenario `RS-RUNTIME-STOP-BLOCK-BUY-ALLOW-SELL-001` verifies the latched STOP contract: BUY admission is blocked and an eligible SELL remains allowed. This supersedes the earlier Section 10.1 snapshot for current runtime behavior without deleting its historical evidence.

### 13.4 Submission failure classes are not interchangeable

| Outcome | Current classification | Required lifecycle response |
| --- | --- | --- |
| Deterministic ownership/action validation failure | `SELL_INTENT_VALIDATION_FAILED` / `SELL_SUBMISSION_OWNERSHIP_INVALID` | Reject before durable intent and broker I/O. Correct the action or ownership; do not retry the same invalid submission. |
| Durable intent or cycle-reservation persistence failure | `SELL_INTENT_PERSISTENCE_FAILED` / a specific durable-acknowledgement error | Fail closed. Do not call the broker without durable intent and reservation proof; retain/resolve any uncertain local state through the STOP and reconciliation path. |
| Confirmed exchange filter rejection | `DEFINITE_EXCHANGE_FILTER_REJECTED` | Persist cleanup and release the exact pending order and cycle reservation only after the rejection is authoritative. A later eligible market evaluation may create a fresh SELL. |
| Unknown broker submission outcome | `SELL_SUBMISSION_REQUIRES_RECONCILIATION` | Preserve the original client-order identity and reservation, durably latch STOP, and reconcile broker state before any retry. Never create a replacement order merely because the response was lost. |

The machine-readable `reasonCode` identifies the branch; the human-readable explanation remains mandatory. Blocked or deferred submissions carry a `REASON: ` explanation with the side, market, failed predicate and relevant observed/configured values. A generic code or an empty message is not sufficient operator evidence.

### 13.5 Production-runtime regression evidence

The HSR acceptance suite exercises the production runtime for the requested boundaries:

- `RS-005-016`: LPR BUY fill → accounting and Position inventory → recovery SELL calculation → canonical LPR-owned submission → order lifecycle → SELL fill → cycle completion.
- `RS-RUNTIME-FULL-CYCLE-001`: a graph-based production HSR proof that drives the live Harvester event path through BUY market tick/fill, recovery SELL market tick/fill, and terminal accounting. It asserts the SELL is owned by canonical LPR with `RECOVERY_SELL` purpose and durable position/cycle identity, and that the terminal `LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED` fact references the applied SELL fill and an eligible completed outcome. The production graph evidence reads the terminal fact from the same Operational State store exposed by the HSR runtime; test fixtures provide an explicit empty store when no terminal fact is expected.

- `RS-RUNTIME-SELL-INTENT-VALIDATION-FAILURE-001`: deterministic validation failure is rejected without a blind retry.
- `RS-RUNTIME-SELL-INTENT-PERSISTENCE-FAILURE-001`: durable persistence failure remains fail-closed and follows the safe deferral/STOP path.
- `RS-RUNTIME-STOP-BLOCK-BUY-ALLOW-SELL-001`: durable STOP blocks BUY spending but allows an eligible SELL.
- `RS-007-001`: an unknown broker outcome retains the original order identity and blocks blind duplicate submission.
- `CON-SELL-002` and the Aggressive submission-ownership scenario verify that Conservative and Aggressive recovery/GRID SELLs retain their own canonical ownership rather than being relabeled as LPR.

These are selected executable production-runtime acceptance cases, not a claim that every LPR scenario-catalog entry is complete. Remaining scenario-catalog gaps retain their existing PARTIAL status and separate evidence requirements.
