# GC-aggressive Runtime Flows

**Authority:** [GC-aggressive Domain Specification](./aggressive-domain-specification.md) and [implementation issue #2068](https://github.com/45s/coinzilla/issues/2068).

This document visualizes the approved in-process trading contract. The diagrams are explanatory; the domain specification owns exact financial rules. A diagram showing a target transition does **not** mean that transition is already implemented. The current implementation status is listed at the end.

## 1. Strategy boundary and complete trading loop

GC-aggressive is a separate strategy from CG-conservative and RS-recoverySeller. It may reuse strategy-neutral market, Portfolio, order, fill, fee, exchange-filter, broker and submission-safety primitives. It must not reuse Conservative policy decisions or attribute GC inventory to another strategy.

```mermaid
flowchart TD
    A["Fresh validated market price"] --> B["Evaluate GC policy"]
    B --> C{"Mode?"}
    C -->|GRID| D["Plan eligible BUY levels"]
    C -->|RECOVERY| E["Run recovery takeover"]
    D --> F{"BUY plan valid and safe?"}
    F -->|No| G["No new BUY; preserve existing protection"]
    F -->|Yes| H["Reserve budget and level in memory"]
    H --> I["Submit strategy-owned BUY"]
    I --> J{"Broker outcome"}
    J -->|Rejected / NOT_SENT| K["Release only the proven unused reservation"]
    J -->|Accepted| L["Register canonical broker order identity"]
    L --> M["Consume actual order and fill events"]
    M --> N["Account confirmed BUY fill"]
    N --> O["Create or update originating inventory lot"]
    O --> P["Plan and submit matching recovery SELL"]
    P --> Q["Account explicitly allocated SELL fills"]
    Q --> R{"Lot fully reconciled and closed?"}
    R -->|No| S["Keep remaining lot protected"]
    S --> P
    R -->|Yes| T["Release originating level"]
    T --> B
    E --> U["Return to GRID only after authoritative recovery completion"]
    U --> B
```

The engine must distinguish a decision/plan from an exchange action. An accepted order acknowledgement is not a fill and must not create inventory. Portfolio and per-BUY basis change only from canonical confirmed fills. Unknown or contradictory outcomes block unsafe follow-on actions.

## 1.1 Current evaluator wiring (GC remains disabled)

The latest-transition engine has an independent GC evaluator branch. Engine composition rejects configured GC pairs until explicit runtime acceptance is complete. The current configuration keeps `GC_AGGRESSIVE_CONFIG.enabled` false and `GC_AGGRESSIVE_RUNTIME_ACCEPTANCE_COMPLETE` false and its pair map empty.

```mermaid
flowchart TD
    A["Market-price event"] --> B{"GC pair route configured and accepted?"}
    B -->|No| C["No GC evaluation; CG / RS routes remain unchanged"]
    B -->|Yes| D["Reject any CG / RS symbol overlap"]
    D --> E["Apply account readiness, pause, open-order and freshness gates"]
    E --> F["Read account-local grid state and per-BUY basis ledger"]
    F --> G{"Grid state present?"}
    G -->|No| H["Verify zero GC inventory and no active market orders"]
    H -->|Clear| I["Reconcile empty in-process state, then capture fixed anchor"]
    H -->|Exposure or unknown| J["Fail closed; never reset or adopt existing exposure"]
    G -->|Yes| K{"Complete empty GRID needs new anchor?"}
    K -->|Yes| L["Capture once through account transition queue"]
    K -->|No| M["Preserve existing state"]
    I --> N["Evaluate with evaluateAggressiveStrategy"]
    L --> N
    M --> N
    J --> O["Return blocked decision"]
    N --> P["Return GC decision and blockers"]
    P --> V["Submit uncovered originating-lot GRID_SELL orders first"]
    V --> W{"SELL submission accepted?"}
    W -->|No / deferred / unknown| U
    W -->|Yes| Q
    Q --> R["Eligible grid BUYs are reserved and submitted"]
    R --> X["Apply canonical partial BUY fills to Portfolio, basis ledger and reservation"]
    X --> S{"Terminal order and complete fill history reconciled?"}
    S -->|Yes| T["Release unused BUY reservation; active lots keep level occupied"]
    S -->|No| U["Retain reservation and fail closed"]
```

Fresh in-process initialization is deliberately narrow: when no grid state exists, the evaluator may create an empty reconciled state only after confirming the GC Portfolio Position has zero base inventory, the GC basis ledger has no remaining lot quantity, and the market has no active orders. It then reconciles the empty reservation state and captures the current fresh market price in one atomic serialized account transition. Concurrent first evaluations reuse that same immutable anchored state. If any exposure exists or required evidence is unavailable, it leaves state missing and fails closed; it never adopts orders or resets inventory. A completed recovery may capture the next anchor only from a complete empty GRID state. These are in-process transitions only; durable persistence and restart replay remain the final phase.

Eligible grid BUY plans are submitted only when no strategy blocker remains other than the former BUY-execution placeholder. The application reserves every planned level in one account transition before calling the shared order executor. Each reservation ID is also the explicit clientOrderId; accepted acknowledgements attach the canonical brokerOrderId. A confirmed pre-send deferral or failure releases its reservation, while an unknown submission outcome retains it and blocks reuse. The executor preserves the caller-supplied clientOrderId through pending registration, broker submission and acknowledgement.

Production GC BUY fill handling applies each canonical fill to the Portfolio and per-BUY basis ledger, then records its exact reservation/lot transition on the same account update queue. Each fill reduces the unfilled quote commitment by actual fee-inclusive quote cost; duplicate Fill IDs do not consume commitment twice. After terminal fill-history reconciliation verifies the sum of canonical fills against the order's executed quantity, the unused reservation is released. Partial fills on canceled/expired orders remain active lots and keep the level occupied; incomplete or contradictory evidence retains the reservation and fails closed. GRID SELL plans are generated per originating BUY Fill. An existing active GRID_SELL suppresses a duplicate only when its canonical remaining quantity exactly matches the current fee/filter-adjusted lot plan and its limit price meets the required net-proceeds floor; otherwise evaluation blocks until authoritative cancellation/fill reconciliation. The shared order executor submits SELLs before any additional BUYs. A deferred or unacknowledged SELL prevents new BUY submission. Canonical GRID SELL fills are applied to the originating lot; terminal reconciliation verifies unique fill identities, market and broker-order ownership, matching applied-fill fingerprints, and exact executed-quantity parity before releasing a fully liquidated lot's grid level. Incomplete or conflicting history leaves the lot occupied and fails closed. The strict-threshold RECOVERY transition is persisted in the account-local grid state before submission, and later evaluations retain RECOVERY even if active cost basis falls. Shutdown-only evaluation and operator BUY pauses close new BUY admission while allowing existing per-lot SELL management. Consolidated multi-lot RECOVERY SELL execution and automatic GC-owned SELL cancellation/fill-race takeover with safe replacement remain outstanding. Independent market-scoped STOP/RESUME and the dedicated shutdown participant are wired; process shutdown remains blocked until GC inventory and owned orders are empty because durable persistence/restart replay are deferred. No GC market-data subscription or broker order route is enabled in production; GC remains disabled behind the acceptance gate.

## 2. GRID: anchor, levels, budget and reservations

The cycle captures one fixed `gridAnchorPrice`. Required `gridDepth` is an integer from 1 through 20. Level n is calculated from that same anchor as `anchor × (1 − n × priceStepPercent / 100)`; do not compound from the preceding rounded level. Require `gridDepth × priceStepPercent < 100`.

```mermaid
flowchart TD
    A["GRID cycle begins"] --> B["Capture one gridAnchorPrice"]
    B --> C["Use same fixed anchor for every level"]
    C --> D["Calculate level n from fixed anchor and priceStepPercent"]
    D --> E["Round each level down to price tick"]
    E --> F["Round configured orderQuantity down to quantity step"]
    F --> G["Check occupied level"]
    G -->|Occupied| H["Skip this level; continue"]
    G -->|Free| I["Calculate quote commitment incl. fee"]
    I --> J["Available = investment - active BUY basis - open BUY reservations"]
    J --> K{"Minimum notional and budget both pass?"}
    K -->|No| L["Stop planning lower levels"]
    K -->|Yes| M["Reserve exact quote commitment and level"]
    M --> N["Create BUY submission intent"]
    N --> D
```

Rules:

- The internal `feeRate` is `max(fees.makerRate, fees.takerRate)` for ordinary `LIMIT` orders and `fees.makerRate` for `LIMIT_MAKER`; quote commitment is `price × quantity × (1 + feeRate)`.
- Never shrink the configured `orderQuantity` to fit the remaining budget.
- `gridDepth` is required, integer 1..20, and has no default. The planner must never emit a level above that bound.
- Open/unfilled BUY reservations count against the investment cap but do not count toward the recovery threshold.
- An occupied level remains occupied while its BUY is open or its originating lot still has inventory/open SELL coverage. Reuse it only after the originating SELL is fully reconciled and the lot is closed.
- Uncertain reservation/order state, budget overrun, stale price, invalid market rules or incomplete reconciliation fail closed.

## 3. Per-BUY lot and matching SELL lifecycle

Each confirmed BUY fill belongs to one inventory lot. Multiple lots and their corresponding SELLs may coexist. The lot keeps its own actual net base quantity, commission-inclusive quote cost, confirmed net sale proceeds, fill identities and remaining cost basis.

```mermaid
flowchart TD
    A["Canonical BUY fill"] --> B["Apply fill once to GC Portfolio"]
    B --> C["Apply same fill to per-BUY basis ledger"]
    C --> D{"Portfolio quantity = active lot quantity?"}
    D -->|No| E["Reject atomically; block GC"]
    D -->|Yes| F["Determine actual net sellable base"]
    F --> G["Calculate fee-aware SELL target for this lot"]
    G --> H["Register SELL ownership with inventoryLotId"]
    H --> I["Submit SELL through shared safe broker boundary"]
    I --> J["Receive partial / final SELL fills"]
    J --> K["Resolve exact allocation to originating BUY lot"]
    K --> L["Apply base debit, net quote proceeds and fees"]
    L --> M{"Lot has remaining inventory?"}
    M -->|Yes| G
    M -->|No| N["Close lot and release its grid level"]
```

A GC grid SELL carries its originating BUY fill identity as application-owned `inventoryLotId` metadata in the registered order. It is not a broker request field. The fill router must derive the actual net base debit and net quote proceeds from canonical commission facts. Every SELL fill must reconcile to explicit lot allocations; missing or unsupported fee valuation fails closed. Duplicate delivery is idempotent; conflicting identity is an integrity failure.

## 4. Recovery takeover: sticky mode and consolidated SELL

The mode threshold uses actual confirmed BUY cost basis of current active inventory, not market valuation and not open BUY commitments. RECOVERY begins only when active BUY cost basis is strictly greater than 50% of the configured pair investment budget. Exactly 50% remains GRID. Once entered, RECOVERY is sticky.

```mermaid
flowchart TD
    A["Reconcile current GC inventory and BUY basis"] --> B{"Active BUY cost basis > 50% of pair budget?"}
    B -->|No| C["Remain GRID"]
    B -->|Yes| D["Enter RECOVERY; latch mode"]
    D --> E["Cancel all GC-owned outstanding SELLs"]
    E --> F["Reconcile each cancel result and complete fill history"]
    F --> G{"Any unknown / incomplete cancel or fill?"}
    G -->|Yes| H["Keep RECOVERY; block consolidation and replacement"]
    H --> F
    G -->|No| I["Calculate remaining eligible active inventory"]
    I --> J["Build explicit allocation plan across every active BUY lot"]
    J --> K{"Allocations reconcile to net base and net quote?"}
    K -->|No| L["Fail closed; do not submit consolidated SELL"]
    K -->|Yes| M["Submit one consolidated recovery SELL"]
    M --> N["Account partial/final fills against explicit lot allocations"]
    N --> O{"All eligible inventory recovered and cycle complete?"}
    O -->|No| N
    O -->|Yes| P["Authoritatively complete recovery cycle"]
    P --> Q["Start a new GRID cycle and capture a new anchor"]
```

Recovery must not guess FIFO or pro-rata allocations. The consolidated SELL must carry a complete explicit multi-lot allocation plan. Price, fees, exchange filters, keep quantity and minimum-profit behavior follow the approved Aggressive specification and its referenced neutral primitives. Market-price changes cannot clear the RECOVERY latch.

## 5. Cancellation, partial fills and unknown broker outcomes

Cancellation is a request, not proof that an order is cancelled. A fill may race with cancellation and must be included before calculating replacement quantity or price.

```mermaid
sequenceDiagram
    autonumber
    participant GC as GC lifecycle
    participant Orders as Order registry
    participant Broker as Broker
    participant Fills as Canonical fill accounting

    GC->>Orders: Request cancel for owned order
    Orders->>Broker: Cancel using canonical broker order identity
    alt Proven NOT_SENT
        Broker-->>Orders: NOT_SENT (RPC not invoked)
        Orders-->>GC: Preserve last known order state; pause unsafe replacement
    else Accepted or uncertain cancellation
        Broker-->>Orders: Accepted / UNKNOWN / UNCONFIRMED
        Orders-->>GC: Do not assume terminal state
        GC->>Broker: Obtain authoritative order state and complete executions
        Broker-->>GC: Final state + executions, or incomplete/unknown
        GC->>Fills: Apply each canonical fill exactly once
        Fills-->>GC: Reconciled lot quantities, basis and proceeds
        alt Complete and terminal
            GC->>Orders: Release or replace order ownership as appropriate
        else Incomplete / conflicting
            GC->>GC: Fail closed; retain protection and block replacement
        end
    end
```

Accepted orders use the provider's native `brokerOrderId` as canonical identity, scoped to the provider/account/environment/market. `clientOrderId` is only submission correlation. Ownership is explicit registered metadata, never inferred from an ID prefix.

## 6. STOP and shutdown protection

STOP and shutdown prevent additional BUY spending; they do not abandon existing inventory or recovery SELLs.

```mermaid
flowchart TD
    A["STOP or shutdown requested"] --> B["Close GC new-BUY admission first"]
    B --> C["Stop new BUY submissions"]
    C --> D["Reconcile accepted / pending BUY submissions and late fills"]
    D --> E["Preserve confirmed inventory and per-lot accounting"]
    E --> F["Keep broker, user-data and required market services alive"]
    F --> G["Maintain and reconcile GC recovery SELL coverage"]
    G --> H{"All remaining exposure safely protected and lifecycle terminal?"}
    H -->|No| I["Keep required services alive; remain safely blocked"]
    I --> G
    H -->|Yes| J["Complete GC shutdown handoff"]
```

The GC shutdown gate must be independent of CG/RS strategy shutdown state. It must not cancel or suppress recovery SELL management merely because new BUY admission is closed. Existing application-wide submission guards remain in force.

## 7. DSR proof boundary

DSR must execute the same production GC domain/application functions and composition used by the running Harvester, replacing only external ports with deterministic run-local simulations. Scenario definitions and scenario-specific executors live under the owning Harvester domain scenario tree. The generic `scenario-runner` provides execution infrastructure only.

```mermaid
flowchart TD
    A["Canonical immutable scenario via defineScenario({...})"] --> B["Strategy-specific GC executor registration"]
    B --> C["DSR discovers canonical definition"]
    C --> D["Execute real production GC flow"]
    D --> E["Replace external broker / market ports with isolated fakes"]
    E --> F["Observe orders, fills, reservations, lots and accounting"]
    F --> G["Assert expected outcomes and forbidden side effects"]
    G --> H{"All assertions pass and isolation is verified?"}
    H -->|Yes| I["Scenario executable; record exact evidence"]
    H -->|No| J["Fail / BLOCKED; never report acceptance"]
```

Use immutable plain objects created by the shared `defineScenario({...})` factory; do not introduce a `Scenario` class or a strategy-specific definition factory. DSR may expose only scenarios whose production-flow executor is genuinely registered and whose isolation requirements are satisfied.

## 8. Current implementation boundary

The diagrams above describe the approved target behavior, not a claim that the runtime is complete.

Already present on the current GC branch:

- Separate GC strategy identity and disabled-only configuration/registration.
- Pure mode, fixed-anchor bounded BUY-grid and SELL planning; per-BUY inventory-basis accounting.
- Immutable in-process grid state transitions for anchor capture, reservations, canonical broker IDs, partial fills, fill replay deduplication, occupied levels, authoritative reconciliation and sticky recovery.
- Account-local GC basis/grid maps; serialized grid transitions on the same account queue as Portfolio accounting; state access exposed through the Harvester context.
- Independent latest-transition GC evaluator dispatch behind the disabled configuration, with account readiness, pause, unowned-open-order and fresh-price gates; GC-owned order filtering and no CG/RS overlap.
- Composition-time acceptance gate rejects configured GC routes until explicit runtime acceptance.
- Canonical GC fill routing and one-lot grid SELL ownership/allocation; fail-closed handling where a GC SELL lacks explicit lot allocation.

Still required before GC can run:

- GC market-data subscription and pair-configuration route, kept disabled until acceptance.
- Complete per-lot GRID SELL fill accounting, terminal reconciliation and grid lot release are now wired with exact canonical history checks, originating-lot allocation fingerprint parity and complete applied-fill set parity.
- BUY terminal history reconciliation, sticky RECOVERY transition persistence and SELL-before-BUY submission are wired. Automatic GC-owned SELL cancellation/fill-race takeover and safe replacement remain incomplete; quantity/price mismatches fail closed instead of being treated as coverage.
- Shutdown-only evaluation, operator BUY pauses and an independent market-scoped GC STOP latch suppress new GC BUY plans without suppressing existing per-lot SELL management. The GC STOP workflow cancels and reconciles only GC-owned BUY orders, drains late user-data events, and compares its latest per-lot SELL coverage snapshot with post-drain canonical order and inventory facts. A late fill or order/lot mutation invalidates the snapshot and keeps STOP blocked. That proof does not authorize process shutdown while in-memory inventory or owned orders remain; the dedicated shutdown participant blocks until durable persistence/restart replay is available and the GC account state is empty. A dedicated GC shutdown participant is registered only when aggressive markets are configured; Conservative shutdown reconciliation and cancellation are now scoped to Conservative-owned orders.
- Explicit multi-lot allocation plan and consolidated recovery SELL execution.
- Durable persistence/restart replay and safe process-restart handoff after the in-process GC inventory and owned orders are empty.
- Canonical GC domain scenarios with real production-flow executors and DSR acceptance.

Durable anchor/reservation persistence, operational-state fill replay and process-restart recovery are explicitly deferred to the final phase. They must not block proving the working in-process application. GC remains disabled and unselectable until the in-process runtime and DSR acceptance are complete.
