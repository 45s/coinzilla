---
title: Legacy Position Reducer Implementation Roadmap
status: active
type: implementation-plan
owner: harvester
created: 2026-11-14
---

# Legacy Position Reducer (LPR) — Implementation Roadmap

**Status:** LPR-1 through LPR-5 offline acceptance are COMPLETE. PR #1515 implements production runtime dispatch, shared serialized-engine execution, account-wide quote/base authorization, terminal mixed-SELL reconciliation and durable STOP; its scoped offline acceptance is complete. PR #1696 implements legacy single-provider route inference, LPR-only provider startup and the enabled-strategy market-data union. PR #1711 enables LPR by default and configures LINEAUSDT for TESTNET only; each market remains filtered by `tradingEnvironment`. PR #1718 addresses Operational State Store preparation for enabled LPR while keeping restart restoration disabled. These are implementation/verification milestones, not exchange-session acceptance or authorization. The controlled TESTNET runbook remains CLOSED / PAUSED pending a separate bounded LINEAUSDT session plan, account/open-order baseline, fee verification and explicit joint start. Restart/replay and third-asset commission valuation remain deferred. The owner-approved 2026-11-24 STOP contract is investment-only: eligible recovery SELL and existing-order reconciliation/accounting continue; an authorized administrator may clear STOP only after complete authoritative reconciliation/accounting and durable acknowledgement; no automatic clear or implicit resume. The current operator facade still needs the authorized resolution command. See the [policy blocker audit](./LEGACY_POSITION_REDUCER_POLICY_BLOCKERS.md).
**Process-recovery independence (2026-11-28):** `components.recovery.enabled` controls CG process/session recovery and Telegram Command Center; it must not disable LPR strategy configuration, provider routes, market subscriptions or LPR durable STOP initialization. Enabled LPR still requires the verified Operational State Store even when CG process recovery is off, while process continuity remains governed by the CG recovery flags. The regression and its configuration-to-execution/startup/logging tests are tracked in [#1981](https://github.com/45s/coinzilla/issues/1981) and implemented in [merged PR #1981](https://github.com/45s/coinzilla/pull/1981), merge commit `bd5f2708ca175aa1ce5fb4b9983ca84842a60640`; all seven workflows passed on exact head `7b5de2ccf3f7a7f41d7aa64808b80cfa1c61bd41`.
**Tracking:** LPR-3 pure policy is completed in [PR #1127](https://github.com/45s/coinzilla/pull/1127). LPR-4 shared-engine runtime integration and LPR-5 offline lifecycle acceptance are complete in merged PR #1515. [PR #1118](https://github.com/45s/coinzilla/pull/1118), [PR #1131](https://github.com/45s/coinzilla/pull/1131), [PR #1137](https://github.com/45s/coinzilla/pull/1137), [PR #1144](https://github.com/45s/coinzilla/pull/1144) and [PR #1152](https://github.com/45s/coinzilla/pull/1152) are merged.
**Current scenario prerequisite:** #1809 was fixed and merged in [PR #1815](https://github.com/45s/coinzilla/pull/1815), merge commit `cbf07da54fd2e14fbeb3f96d4d9f8efe48d597c2`; all six workflows passed on exact PR head `20963617c9d9d73c31b47865e0aa34c4a966cc8e`. This unblocks the workflow-to-default-SELL-evaluator prerequisite without changing the remaining scenario scope.
**Scenario evidence:** The initial RS-001/RS-002 registry records and RS-003 DOMAIN planner scenarios were transferred from superseded [PR #1823](https://github.com/45s/coinzilla/pull/1823) into [merged PR #1852](https://github.com/45s/coinzilla/pull/1852), merge commit `ef5f5e25b0994f244eb6b29b62f5d48235df4544`. PR #1823 is closed unmerged; it is not the current review target. Scenario-family dispositions, exact subcase mappings and unresolved evidence remain in the [Legacy Position Reducer Scenario Testing Playbook](./legacy-position-reducer-scenario-testing.md) and [issue #1780](https://github.com/45s/coinzilla/issues/1780). Registry presence and TEST-MAPPED status are not VERIFIED domain coverage. RS-008 still lacks runtime-level concurrent quote/base intents, cross-asset atomic reservation and broader serialization interleavings; preserve all family statuses as recorded in the playbook.
**Scenario testing:** [LPR Scenario Testing Playbook](./legacy-position-reducer-scenario-testing.md) defines the from-scratch AI-agent scenario suite, schema and evidence contract. [Issue #1780](https://github.com/45s/coinzilla/issues/1780) owns its matrix and progress; scenario work does not change this production implementation roadmap.

**Owner-approved mixed-inventory profitability correction (2026-12-23, PR #2257):** the SELL floor is `max(recoveryTarget, combinedCycleTarget)`. Recovery net profit and combined-cycle net profit must each meet `minProfit`; the combined cost includes actual recovery BUY cost plus the fixed historical cost of only the legacy quantity sold in that cycle. Legacy allocation P&L remains visible; its unscaled break-even amount is diagnostic only and must neither be scaled across the full SELL nor veto a SELL. The exact 100 ADA / 100 USDT legacy + 100 ADA BUY at 0.12 USDT + 0.1 ADA legacy slice yields a 100.1 ADA SELL and 12.11 USDT no-fee net requirement (0.1210 USDT/ADA at a 0.0001 tick). The ADA production HSR proof additionally covers 0.012 USDT quote-asset BUY commission and 0.1% quote-fee SELL reserve, with a 100.1 ADA SELL at 0.1213 USDT/ADA immediately after the confirmed BUY fill. Custody, ownership, reservations, actual-fill accounting, fee valuation, filter and terminal-reconciliation safeguards remain unchanged. See the canonical [domain specification](./legacy-position-reducer-domain-specification.md), [scenario playbook](./legacy-position-reducer-scenario-testing.md) and [issue #1780](https://github.com/45s/coinzilla/issues/1780).

**STOP implementation status (owner contract resolved 2026-11-24):** The durable LPR STOP fact retains `scope: ACCOUNT` for the shared safety-fact schema, but producer provenance keeps it separate from generic account admission. Merged [PR #1926](https://github.com/45s/coinzilla/pull/1926) carries independent BUY and SELL admission flags through the runtime evaluator, transition snapshot, final submission gate and bootstrap blocker composition (merge commit `f2d6b3949c0611b5bf81e3fce7c0d39be893e3be`; all six required workflows passed on exact head `e776e9fbfad66168e8129a94e92093cd265524fa`). Pending/failed STOP persistence blocks both LPR sides; after durable acknowledgement, only new LPR BUY spending remains blocked and the first eligible recovery SELL may pass its independent gates and one-SELL-per-cycle reservation. The production scenario runner, expected-output assertions and integration fixtures use the separate BUY/SELL flags. The authenticated operator-resolution command remains outstanding, so #1843 stays open. No automatic clear or implicit resume.
A 2026-11-27 source revalidation confirms that the runtime evaluator already separates process shutdown from the LPR BUY-admission flag; the remaining execution gap is the final submission gate and bootstrap blocker composition. The shared gate currently receives LPR STOP as a generic ACCOUNT blocker, which blocks the first eligible recovery SELL and can mask an independent user-data ACCOUNT blocker. The test-first correction is tracked in [#1843](https://github.com/45s/coinzilla/issues/1843): a pending/failed STOP write must block both LPR sides; after durable acknowledgement, only new LPR BUY spending remains blocked; generic ACCOUNT blockers remain absolute. The authorized operator-resolution command remains outstanding.
**Domain contract:** [Legacy Position Reducer Domain Specification](./legacy-position-reducer-domain-specification.md).
**CG baseline:** [Conservative Domain Specification](./CONSERVATIVE_DOMAIN_SPECIFICATION.md).

## Historical LPR-4 checkpoint — provider route handoff (superseded)

The exact `{ strategyId, symbol }` assignments survive provider-account startup and remain separate from deduplicated `executionSymbols`. PR #1515 now composes the production LPR evaluator and shared account allocator through the existing Trading Engine rather than creating a parallel engine. The scoped LPR-5 offline acceptance is complete and `LEGACY_POSITION_REDUCER_RUNTIME_ACCEPTANCE_COMPLETE` is `true`. LPR is enabled by default; configured routes remain subject to per-market `tradingEnvironment`. Restart/replay is explicitly deferred and is not an acceptance blocker.

The strict ESLint findings in the already changed route and Telegram test fixtures were corrected as formatting-only changes; no test coverage or lint rules were weakened, and runtime behavior is unchanged.

The routing guard ensures that an LPR-only provider account's symbol is never passed into the CG Conservative pair map. PR #1696 removes the former no-CG-route startup rejection for an account that has enabled LPR routes: the Conservative evaluator skips symbols absent from its own pair map, then the shared transition evaluator dispatches to the LPR evaluator. The bootstrap regression proves an LPR-only TESTNET account starts, records the multi-strategy durable configuration baseline, and subscribes to LINEAUSDT without synthesizing a CG route. Preserve the separate CG/LPR pair maps and the shared-engine ownership boundary.

### Shared transition queue integration regression

The first full-workspace run after the queue wiring exposed one stale test fixture: `shared-order-registry.integration.test.js` manually constructed account state without the newly required queue. The fixture now uses the production `createAccountRuntimeRegistry` factory, so the integration test exercises the real account-state contract rather than duplicating it. No production behavior was changed to accommodate the test.

## LPR order-event accounting ownership — implementation checkpoint

The streamed LPR SELL path now stages canonical fills without applying either accounting projection. The terminal reconciliation hook is covered by a strategy-ownership regression and is invoked only after the complete distinct canonical REST/stream fill set passes quantity reconciliation. PR #1515 now composes the LPR-specific terminal reconciler into the shared engine: it atomically commits recovery and legacy projections and releases the cycle reservation only after success. A missing or failed mixed-SELL commit latches durable global STOP and never enters Conservative recovery-cycle completion. Restart reconstruction of the cycle/reservation state is explicitly deferred and is not an acceptance blocker.

Canonical streamed LPR BUY fills now dispatch through the LPR accounting workflow based on immutable OrderRegistry ownership. LPR BUYs do not enter Conservative accounting or Conservative execution totals. LPR SELL fills remain fail-closed in the streamed-fill path and must be handled by terminal mixed-SELL reconciliation; they are not applied as standalone CG fills.

## LPR-4

The production runtime dispatch now composes the pure BUY/SELL policies with canonical market/account/STOP snapshots and the engine-owned durable submitter. Before a SUBMIT decision reaches the broker adapter, `createLegacyPositionReducerActionAuthorizer` invokes the shared account-wide order commitment allocator using the current Portfolio, AccountSnapshot, OrderRegistry commitments, LPR pair budget and LPR recovery/verified-legacy inventory. Insufficient quote or pair budget defers normally; missing or contradictory allocation inputs latch durable global STOP. The accounting workflow's one-SELL-per-cycle reservation is created after the durable submission intent and released only after successful terminal mixed-SELL accounting. This composition is present in PR #1515; scoped LPR-5 offline acceptance is complete and the runtime gate is open. LPR is enabled by default; each market remains restricted by its own `tradingEnvironment`.
With the LPR acceptance gate open, bootstrap restores the account-scoped durable STOP workflow from the verified Operational State Store before appending the current `PROCESS_STARTED` fact and carries it through the trading-engine composition. The operator facade currently exposes only an authorized read-only STOP status query; the approved evidence-backed administrator resolution command is not yet exposed. This is an RS-009 implementation gap, not a policy prohibition. Process-restart recovery remains deferred. The strategy configuration is enabled by default; only explicitly enabled markets matching the selected provider environment are routed, and they still require the existing evaluator, account snapshot and STOP dependencies.
With the LPR acceptance gate open, bootstrap restores the account-scoped durable STOP workflow from the verified Operational State Store before appending the current `PROCESS_STARTED` fact and carries it through the trading-engine composition. The operator facade exposes only an authorized read-only STOP status query; it has no clear, reset or resume method. Process-restart recovery remains deferred. The strategy configuration is enabled by default; only explicitly enabled markets matching the selected provider environment are routed, and they still require the existing evaluator, account snapshot and STOP dependencies.

- `createLatestTransitionEvaluator` dispatches the LPR callback after Conservative evaluation inside the shared account transition queue.
- Bootstrap contains the production composition path from the shared accounting workflow, durable STOP workflow, canonical market metadata and account snapshot. The runtime acceptance gate is open after LPR-5 acceptance; LPR is enabled by default through `LEGACY_POSITION_REDUCER_CONFIG.enabled = true`; LINEAUSDT is an explicitly enabled TESTNET-only pair.
- The engine injects an account-wide action authorizer backed by `allocateStrategyOrderCommitments`; the callback cannot submit without that authorization.
- LPR orders use the engine-owned submitter, immutable OrderRegistry ownership and the existing terminal mixed-SELL reconciler; CG policy, budgets and Positions remain separate.
- The scoped LPR-5 offline lifecycle matrix is covered by deterministic tests; the acceptance gate is open. Restart/recovery and third-asset commission valuation are deferred.

## LPR-4 account transition queue — shared coordinator foundation

- The provider-account runtime now owns one serialized `runTransition({ task })` queue.
- The Conservative engine uses that account-owned queue whenever it is composed with a provider-account runtime from `createAccountRuntimeRegistry`. Standalone and legacy test-only shared-state fixtures without the new queue retain their local serialized queue for compatibility.
- The queue recovers after a rejected task without allowing later transitions to overlap or remain blocked.
- The offline regression verifies ordered execution and result preservation for two strategy transitions.
- At this intermediate checkpoint, only the shared serialization primitive was present. PR #1515 subsequently wired LPR evaluation, order/fill routing and cycle reservations into the same coordinator.

## Approved LPR-4 architecture direction — 2026-11-19

The owner approved the architecture direction recorded in [Strategy extensibility architecture](../architecture/strategy-extensibility-audit-roadmap.md): one shared provider-account execution coordinator, explicit `{ strategyId, symbol }` dispatch, and one serialized account-level decision/order-transition path across CG and LPR. Strategy policies, lifecycle semantics, accounting attribution and budgets remain independent; Portfolio custody, canonical order/fill processing, broker submission and quote/base reservations are coordinated account-wide. This is the implementation direction for #1475 / PR #1476, not a pending design question.

Do not interpret the shared accounting queue as satisfying the coordinator requirement: strategy decisions, intent allocation, submissions/acknowledgements and canonical order/fill transitions must also be serialized. Preserve CG behavior. LPR-4 integration and scoped LPR-5 acceptance are complete; the runtime acceptance gate is open, but LPR is enabled by default; each market remains restricted by its own `tradingEnvironment`. No broker-package changes or exchange mutations are part of this work.

## Next LPR-4 checkpoint — shared account workflow state

The account-workflow state is shared by the Conservative Portfolio workflow and the LPR accounting workflow. Both accounting workflows serialize fill/accounting updates through the same queue and expose the same immutable Portfolio snapshot. The live OrderRegistry is also reachable from this account state, and the Conservative engine now publishes each registry replacement through its validated accessor. At this intermediate checkpoint, the broader event/decision queue and LPR submission were still outstanding. PR #1515 subsequently composed the cross-strategy dispatcher, engine-owned submitter and order/fill transitions; shared Portfolio visibility and independent strategy-owned Positions remain covered by regressions.

Bootstrap now creates the Conservative Portfolio workflow and LPR accounting workflow over the provider account's same state object. The shared state owns one immutable Portfolio snapshot, one OrderRegistry, one legacy-position map, and one serialized update queue; the account-runtime regression proves both workflows receive the same Portfolio and OrderRegistry while validated Portfolio, RecoveryLedger-map, OrderRegistry, legacy-position-map and queue accessors preserve a frozen state interface. PR #1515 now composes LPR with the shared Trading Engine and engine-owned submitter, including strategy-aware dispatch, canonical LPR order lifecycle, account-wide reservations and terminal mixed-SELL reconciliation. The acceptance gate is open after scoped LPR-5 offline acceptance; LPR is enabled by default; each market remains restricted by its own `tradingEnvironment`.

Shared-state constructor validation is isolated in small helpers to keep the use-case entry points within the repository's complexity/length standards. The same commit also removes strict-lint violations from changed bootstrap/provider and notification fixtures without disabling rules.

The Conservative Trading Engine now binds its internal OrderRegistry to the account runtime's validated shared `orderRegistry` accessor. Pending registration, acknowledgement, cancellation and terminal reconciliation replace the shared registry snapshot through that accessor, so the LPR accounting workflow sees the same current registry rather than a startup-only copy. A dedicated deterministic offline integration test in `shared-order-registry.integration.test.js` seeds the engine from the account registry and proves that a submitted Conservative BUY is visible through the LPR accounting workflow's shared registry accessor. The legacy Conservative engine test file remains untouched so this focused coverage does not pull unrelated historical lint debt into the PR's changed-file checks. The dedicated test fixture follows Harvester's multiline object-property formatting rules; the exact-head lint check exposed one final object-property formatting finding, corrected in the follow-up commit. No legacy test files or lint rules were changed. This closes the shared-registry foundation at that historical checkpoint. PR #1515 subsequently completed strategy-owned LPR dispatch and LPR order/fill lifecycle integration.

The LPR order-submission adapter now converts one approved LPR lifecycle `SUBMIT` decision into the existing `makeExecuteStrategyDecision` workflow. It attaches immutable LPR strategy/Position/cycle/purpose ownership, registers PENDING before broker I/O through the shared OrderRegistry callbacks, persists submission intent/outcome, and retains UNKNOWN plus a durably acknowledged sticky-STOP callback on uncertain outcomes. A BLOCK/WAIT/RECONCILE decision never reaches the broker. Offline tests cover pending-before-network ordering, acknowledged LPR ownership, unknown acknowledgement timeout with no retry, and non-SUBMIT suppression. PR #1515 wires this adapter into Harvester bootstrap and user-data order/fill/terminal reconciliation; LPR is enabled by default; each market remains restricted by its own `tradingEnvironment`. Exact-head required CI is the final merge check.

The strategy-owned route filter is kept in a small resolver helper so the public startup option function remains within the repository's 60-line function standard. Exact-head CI caught this size regression and it is corrected here; no lint rule is suppressed.

The order-submission factory delegates shared executor construction to a focused helper so both the route resolver and submitter stay within the 60-line function standard. Exact-head CI exposed these size findings; they are fixed without suppressing lint rules.

Configuration evidence publication/logging is isolated in a helper so provider route filtering and effective pair selection remain within the 60-line startup-function limit. The order-submission executor construction is likewise extracted; these are structural quality fixes only.

The initial evidence-helper extraction accidentally left the public resolver calling the helper body recursively and did not shorten the caller. This was caught during exact-head source review before accepting the change; the helper now owns the publish/log operations and the resolver delegates to it. CI must verify this corrected revision.

The first full Harvester run confirmed the shared OrderRegistry ownership record also carries the canonical `clientOrderId`; the submitter integration assertion now checks that identity explicitly alongside LPR strategy, Position, purpose, cycle and broker IDs. The unknown-submission and non-SUBMIT cases passed in that run.

A durable LPR STOP workflow restores an unresolved account-scoped LPR blocker from the Operational State Store, persists the first STOP before exposing the in-memory STOPPED state, and keeps the first evidence sticky. CC-operator has no STOP clear/reset/resume capability; it exposes only a read-only status query. The historical internal resolution use-case is not wired into the runtime operator facade. Offline tests cover persistence-before-latch, restoration/idempotency, and persistence failure. The submitter's required `onUnresolvedSubmission` callback can be wired directly to this workflow's `latch`.

Strict changed-file ESLint caught one prefer-destructuring warning in the submitter integration assertion; it now uses array destructuring. No lint rules or warning thresholds were changed.

The LPR submitter integration test now uses the real durable STOP workflow instead of a stub: a broker acknowledgement timeout leaves the order UNKNOWN, appends one `SAFETY_BLOCKER_RAISED` fact, and latches STOP; no retry occurs. This proves the submission adapter's unresolved callback contract against the persisted STOP implementation. Bootstrap still needs to construct and inject this workflow for the live LPR runtime.

The STOP workflow's blocker-ID extraction now follows the repository's destructuring rule. The prior exact-head lint run also included the submitter-test warning already corrected in the immediately following commit; this follow-up removes the remaining STOP-workflow warning without relaxing lint.

The real-STOP integration test now records the unresolved order identity in a multiline object literal to satisfy the use-case ESLint suite. This is a test-only formatting correction; the assertions still require one durable STOP fact and an UNKNOWN registered order.

The LPR submission adapter now refuses SELL when no durable sole-cycle reservation callback is supplied. For SELL, it now persists the canonical order intent before reserving the sole cycle and before PENDING registry registration. The shared executor reuses that acknowledged intent write rather than appending a duplicate; a regression verifies intent → reservation → registration → broker ordering. When supplied, it runs that reservation before pending-order registration and broker I/O. Any post-reservation deferral, rejection, or unknown outcome latches durable STOP; BUY known rejection remains distinct. Offline coverage proves SELL cannot bypass reservation and that a reserved SELL deferred by failed durable submission intent is removed from active orders and STOPped. The callback still must be wired to the durable cycle-state transition in the eventual runtime; the adapter does not invent that transition itself.

## Objective and delivery order

Implement LPR as an independent strategy policy using Harvester's existing domain and execution/accounting infrastructure. Preserve CG behavior throughout. Avoid speculative refactoring: extract or generalize CG functionality only when LPR has a concrete need for it and tests prove the shared contract.

1. [x] Audit CG source, callers and tests; produce a function-by-function reuse map (completed as an audit only; no source code moved).
2. [x] **LPR-2a — Shared Portfolio foundation:** merged in [PR #1118](https://github.com/45s/coinzilla/pull/1118). One Portfolio now supports multiple independently owned Positions per market and multiple Positions per strategy; canonical fill ownership/deduplication, aggregate market inventory, centralized custody/reservation boundaries and CG ownership-scoped consumers are covered.
4. [x] **LPR-3 — Pure LPR strategy policy:** independent profitability gates, mixed-SELL planning, pair-configured `minProfit` floor, Conservative-compatible order type/fee reserve, min/max filter validation and sticky fail-closed STOP are implemented and verified in PR #1127. Adverse/terminal and third-asset cases remain explicitly fail-closed; STOP blocks additional BUY spending only and does not suppress an otherwise-eligible recovery SELL; LPR is enabled by default; each market remains restricted by its own `tradingEnvironment`.
4. [x] **LPR-3 — Pure LPR strategy policy:** independent profitability gates, mixed-SELL planning, pair-configured `minProfit` floor, Conservative-compatible order type/fee reserve, min/max filter validation and sticky fail-closed STOP are implemented and verified in PR #1127. Adverse/terminal and third-asset cases remain explicitly fail-closed; STOP blocks additional BUY spending only; eligible recovery SELL and existing-order reconciliation/accounting continue. Authorized resolution requires cause correction, authoritative reconciliation, verified accounting/reservations and durable acknowledgement; no automatic clear or self-resume.; LPR is enabled by default; each market remains restricted by its own `tradingEnvironment`.
5. [x] **LPR-4 — Shared Trading Engine integration:** complete in PR #1515 through the existing engine and shared order/broker/accounting workflows; offline same-market CG/LPR concurrency is covered.
6. [x] **LPR-5 — Offline lifecycle verification:** scoped lifecycle, concurrency and failure acceptance is complete in PR #1515; exact-head CI remains the final delivery gate. No TESTNET/LIVE activity.

**Ongoing reuse rule:** whenever LPR needs an existing CG capability, first characterize its current behavior with tests. If its contract is genuinely strategy-neutral, extract the smallest cohesive function into the appropriate shared domain location, add direct shared tests, and retain CG regression coverage in the same change. If it embeds CG policy, keep it in CG and implement an LPR-specific rule. Do not create abstractions solely because they might be reusable later.

## Concurrent CG and LPR operation

Concurrent operation is a product requirement, not an optional future optimization. LPR and CG may be enabled at the same time, including for the same market.

- Each strategy evaluates its own policy and maintains its own cycle/accounting attribution.
- Both use the shared Portfolio, which may contain multiple independently owned Positions for the same market. Neither strategy owns a private wallet or a duplicate copy of actual exchange custody.
- Each Position and order retains stable strategy ownership through canonical order/fill processing; fills are attributed to exactly one Position and its owning strategy.
- The shared Trading Engine serializes order submission and accounting transitions.
- Actual quote/base availability and reservations are aggregated centrally across all Positions, CG, LPR and other active strategies before any new order is accepted. Multiple Positions do not multiply the underlying exchange balance.
- Each strategy has its own configured per-pair investment budget and used/committed investment. An intent is checked against its originating strategy/pair's remaining budget; unused budget cannot be borrowed by another strategy. No cross-strategy investment-budget priority or fairness policy is required.
- The shared allocator serializes order submission and checks actual account-wide quote/base availability and reservations. If physical balance or reservations are insufficient, defer/reject the intent with its strategy identity and an actionable reason.
- A pause/disable for one strategy does not implicitly pause/disable the other; existing orders remain owned and reconcilable by their originating strategy.
- Same-market concurrent tests must prove multiple independent Positions can coexist, no shared quote is double-spent, no base quantity is reserved/sold twice, and no fill is attributed to multiple Positions or strategies.

The shared Portfolio is actual-accounting truth. Strategy-owned Positions are independent accounting allocations inside that one Portfolio, not separate wallets or duplicated exchange custody. Their aggregate remains bounded by authoritative exchange balances and centrally aggregated reservations. Each strategy's investment budget is independent; the shared allocator protects the common physical balances. LPR-2a/2b now implement stable Position identity, immutable order ownership, verified external legacy Spot allocation, canonical mixed-fill attribution, exact-once terminal reconciliation, atomic recovery/legacy accounting, snapshot-relative base/quote flow and recovery and combined-cycle profitability calculation with separately reported legacy allocation P&L. LPR policy and runtime integration remain separate phases.

## LPR-1 — Conservative source audit and reuse map

**Status: COMPLETE — audit only; no source code changed.**

**Deliverable:** source-verified inventory and extraction proposal. This audit was performed against the PR's `develop` base (`336c2dd078744b8dd2e2c3f471f04b796c2e63a2`). No source code was moved or changed.

### Reuse existing shared domain capabilities

These are already outside the Conservative strategy. LPR should consume them rather than create copies:

| Capability | Existing source | Existing test evidence |
|---|---|---|
| Exact decimal arithmetic and comparisons | `@coinzilla/utils` | Existing Utils package tests |
| Canonical execution identity and fill facts | `@coinzilla/entities` (`Fill`) | Existing entity tests |
| Actual Position accounting | `src/domain/portfolio/position.js`, `position-accounting.js` | `position.test.js` |
| Commission validation | `src/domain/fills/validate-fill-commissions.js` | Existing fill/accounting coverage; locate exact direct suite before extraction |
| Exchange order-rule validation | `src/domain/orders/validate-order-against-trading-rules.js` | `validate-order-against-trading-rules.test.js` |
| Shared quote/base commitment allocation | `src/domain/orders/allocate-order-commitments.js` | `allocate-order-commitments.test.js` |
| Canonical pending order creation | `src/domain/orders/create-pending-canonical-order.js` | `create-pending-canonical-order.test.js` |

These capabilities are shared infrastructure, not LPR extraction tasks.

### Conservative pure-function candidates

| Function | Current source | LPR decision | Reason / condition |
|---|---|---|---|
| `isActiveOrderStatus` | `src/strategies/coin-grabber/conservative/domain/state-predicates.js` | Extract candidate | Generic order lifecycle predicate; verify its blocking-status contract against LPR order lifecycle. |
| `hasActiveOrder` | `src/strategies/coin-grabber/conservative/domain/state-predicates.js` | Extract candidate | Market/side duplicate-order predicate; verify strategy ownership filtering before sharing. |
| `hasActivePosition` | `src/strategies/coin-grabber/conservative/domain/state-predicates.js` | Extract candidate | Pure positive-quantity predicate with no CG-specific retained-inventory rule. |
| `calculateSellFeeRate` | `src/strategies/coin-grabber/conservative/domain/sell-fee-rate.js` | Conditional extract | Reuse only if LPR uses the same maker/taker fee-reserve semantics and order-type assumptions. |
| `calculateInitialBuyPrice` | `src/strategies/coin-grabber/conservative/domain/initial-buy-price.js` | Conditional extract | Reuse only if LPR uses the same percentage/tick-rounding rule; do not force CG's BUY pricing into LPR. |
| `hasOutstandingRecovery` | `src/strategies/coin-grabber/conservative/domain/state-predicates.js` | Conditional reuse | Its spent-versus-net-proceeds predicate may fit the LPR recovery tranche, but must receive LPR-tranche values only, never combined legacy basis. |

Relevant existing Conservative tests located: `state-predicates.test.js`, `sell-fee-rate.test.js`, and `initial-buy-price.test.js`. If LPR-2 exposes a concrete need for one of these capabilities, add/strengthen characterization tests before extracting it; otherwise leave CG source untouched.

### Keep inside Conservative

| Function / model | Current source | Why it is not shared |
|---|---|---|
| `evaluateConservativeStrategy` | `src/strategies/coin-grabber/conservative/domain/strategy.js` | Complete CG policy composition and order-intent rules. |
| `hasSellableInventory` | `src/strategies/coin-grabber/conservative/domain/state-predicates.js` | Defined specifically as inventory above CG's `keepQuantity`. |
| `calculateRecoverySellPlan` | `src/strategies/coin-grabber/conservative/domain/recovery-sell-plan.js` | Uses CG active quantity, `keepQuantity`, pooled recovery cost/proceeds and CG fee-reserve assumptions. |
| `evaluateRecoveryCompletion` | `src/strategies/coin-grabber/conservative/domain/recovery-completion.js` | Owns CG's full-fill, minimum-profit, retained-inventory and constrained-dust completion semantics. |
| `RecoveryLedger` | `src/strategies/coin-grabber/conservative/domain/recovery-ledger.js` | Stores CG-specific recovery-cycle accounting. LPR needs separate attribution and legacy basis semantics. |

Relevant tests located include `strategy.test.js`, `recovery-sell-plan.test.js`, `recovery-sell-plan-accounting.test.js`, `recovery-completion.test.js`, and `recovery-completion.dust.test.js`. Preserve these as CG regression coverage; do not rewrite their meaning to fit LPR.

### Application workflow boundary — do not copy

- `updateTradingAccounting()` in `src/strategies/coin-grabber/conservative/use-cases/update-trading-accounting.js` commits Portfolio and the Conservative `RecoveryLedger` together. It is not a strategy-neutral accounting function.
- `createPortfolioWorkflow()` in `src/use-cases/create-portfolio-workflow.js` owns serialized fill processing and Conservative recovery-cycle completion/free-inventory behavior. LPR should integrate through an explicit application workflow that coordinates shared Portfolio and LPR attribution; do not fork or bypass the shared Portfolio.
- The shared Portfolio must support multiple independent Positions for the same market, including strategy-owned Positions. It remains one authoritative accounting aggregate over shared exchange custody; fills update the one correctly identified Position and aggregate Portfolio exactly once. LPR must not fork Portfolio or create duplicate custody.

**LPR-1 acceptance:** source paths and public exports are identified; existing shared capabilities are separated from extraction candidates; CG-specific behavior is explicitly retained; relevant tests are located; no speculative shared abstraction is approved. LPR-1 is complete as an audit only. LPR-2 is the first code-changing phase.

## LPR-2 — TDD the LPR domain

**LPR-2b — COMPLETE (merged PR #1276):** the shared Portfolio, verified legacy Spot source, immutable order ownership, canonical mixed SELL allocations, partial-fill staging, terminal reconciliation, atomic recovery/legacy projections and snapshot-relative external base/quote-flow accounting are merged in PRs #1118, #1131, #1137, #1144, #1152, #1153, #1203 and #1212. PR #1213 adds the pure allocation-level profitability calculation; PR #1262 supplies the shared structured-error base. PR #1276 completes the application boundary: it stages terminal OrderRegistry updates, reconciles complete canonical fill history, commits both projections, calculates separate allocation diagnostics plus one independent recovery, legacy and combined-cycle profitability result and publishes the registry only after success. Failed reconciliation/commit retains the old state and SELL reservation; duplicate terminal replay is a no-op. Confirmed fills are committed even when profitability is false. The verified Spot and quote-cash-flow providers remain injectable with empty defaults. PR #1276 merged as `9276b6c01bec62b743727548786c5af4a04b7908` from exact head `19448d63d117f563c31d8ab9422ac73623974782`; 1,847/1,847 Harvester tests and all required checks passed. No TESTNET/LIVE operation was performed. Bootstrap, runtime configuration, policy registration and order submission remain excluded; LPR is non-executable.

**Deliverable:** independent deterministic LPR domain model and pure calculations, tests first.

**First LPR-2b logical-accounting slice implemented in merged PR #1131:** `src/strategies/legacy-position-reducer/domain/legacy-position.js` now creates the operator-declared logical legacy position, calculates its original average cost once (36 decimal places, rounded away from zero), caps each cycle's configured legacy slice at the remaining quantity, and records the actual legacy quantity sold while preserving the original invested amount and average cost. Focused tests cover the initial basis, fixed basis after disposal, smaller final remainder, exhausted legacy quantity, and invalid inputs.

That PR's original scope was pure logical accounting. Subsequent LPR-2b slices completed verified custody, canonical allocation, terminal reconciliation and application commit boundaries. PR #1515 later registered the production runtime dispatch and engine-owned order submission; the acceptance gate is now open while LPR is enabled by default; each market remains restricted by its own `tradingEnvironment`.

Before implementing each rule, add a focused test that expresses the agreed business invariant and observe it fail. The mixed SELL allocation, partial-fill reconciliation, atomic cross-projection accounting, account-snapshot baseline and shared quote-allocation regression suites are registered in `apps/harvester/package.json` `targetedTestFiles` so focused Harvester CI exercises these boundaries directly. Reuse existing domain capabilities directly where their contracts fit. If a required CG function is a genuine strategy-neutral capability, characterize it, extract it in the same focused change, add direct shared tests, and prove CG behavior is unchanged. Do not perform a separate speculative extraction pass.

Model only the concepts required by the approved LPR contract:

- Multiple independent Positions per market, each with stable identity and strategy ownership; distinct acquisition lots/tranches and strategy accounting must not be collapsed merely because the market symbol matches.
- Explicit operator authorization is required before LPR may manage pre-existing legacy inventory; wallet balances or external/manual activity never grant authorization automatically. Authorization permission, Portfolio accounting, and verified Spot availability are separate facts. The operator manually enters original quote investment and original base quantity in configuration before application startup; this is the explicit authorization and declared historical basis. Historical exchange evidence and a runtime authorization UI are not required. Advanced runtime editing, expiry/revocation and authorization lifecycle are deferred under FITDIB.
- Original legacy quote investment and original base quantity; LPR calculates average historical cost once as invested / quantity and keeps it fixed.
- Legacy attribution: original and remaining legacy quantity, confirmed disposals; original average cost remains fixed.
- Custody: Spot-available, EARN/off-Spot and unresolved quantities are distinct; transfers do not change historical cost basis.
- Recovery tranche: canonical BUY-fill quantity, cost basis and actual commissions.
- Active/pending/partial/unknown order reservations.
- Apply two eligibility gates: recovery net profit and combined-cycle net profit must each meet pair-level `minProfit`. Include the fixed historical cost of only the legacy slice sold in the combined-cycle cost. Report legacy allocation P&L separately; legacy break-even is not an independent veto. A legacy loss may be offset only when recovery and combined-cycle gates both pass; legacy profit cannot offset a recovery shortfall.
- Reuse Conservative's configured investment-limit logic. At the limit, stop submitting new BUYs but leave an already-open recovery SELL live and unchanged until it is filled/terminal; continue reconciliation.
- Follow Conservative's third-asset commission rule: require a reliable quote-currency valuation; missing, stale, ambiguous or unavailable valuation is not zero and fails closed before either accounting projection commits.
- Reuse Conservative BUY cadence, tranche sizing/configuration and pending-order safeguards where applicable, rather than introducing parallel LPR-only behavior.
- When authorized legacy inventory is exhausted, continue normal recovery-only BUY/SELL cycles until the operator stops LPR. Each recovery-only SELL must recover the recovery BUY investment and applicable fees, then earn at least the existing pair-level `minProfit`; when a legacy slice is included, its allocated historical cost is added to the same cycle-level recovery target. Exhaustion alone does not pause LPR or require reauthorization. Existing orders/fills/reservations remain owned and reconciled.
- Exchange-filter-constrained dust may be classified only after a fully reconciled successful cycle; retain it as bonus inventory and permanently exclude it from all later LPR cycle quantity, cost, proceeds, profitability, and availability calculations. Ordinary sellable residual must not be classified as dust.
- If remaining authorized legacy inventory is smaller than `sellQuantity`, use the smaller available/unreserved quantity in the current cycle SELL only when exchange filters and the all applicable recovery, legacy and combined-cycle profitability gates pass; otherwise retain it. No extra final-liquidation authorization is needed solely because the remainder is smaller.

Agreed illustrative config shape (proposal only, not runtime configuration):

~~~js
orderQuantity: 5, // illustrative recovery BUY order quantity
sellQuantity: 0.01, // additional legacy quantity included in each cycle SELL
legacyPosition: {
  invested: 100, // original quote amount invested
  quantity: 50, // original base quantity acquired
},
~~~

For 100 USDT and 50 ZRO, LPR calculates 2 USDT/ZRO. With an illustrative `orderQuantity: 5` ZRO and `sellQuantity: 0.01` ZRO, a fully netted 5 ZRO recovery tranche produces a 5.01 ZRO combined SELL target; the extra 0.01 ZRO is deducted from the authorized legacy position. A 0.01 ZRO legacy slice per cycle means 0.5 ZRO can support 50 cycles if Spot-available; 49.5 ZRO may be held in EARN. EARN inventory is not Spot-sellable until returned and authoritatively reconciled.

Required test families:

**Deliverable:** independent deterministic LPR domain model and pure calculations, tests first.

Model only the concepts required by the approved LPR contract:

- Original legacy quote investment and original base quantity; LPR calculates average historical cost once as invested / quantity and keeps it fixed.
- Legacy attribution: original and remaining legacy quantity, confirmed disposals; original average cost remains fixed.
- Custody: Spot-available, EARN/off-Spot and unresolved quantities are distinct; transfers do not change historical cost basis.
- Recovery tranche: canonical BUY-fill quantity, cost basis and actual commissions.
- Active/pending/partial/unknown order reservations.
- Two applicable profitability gates: recovery net profit and combined-cycle net profit must each meet `minProfit`. Mixed SELL net proceeds after all fees must recover recovery BUY cost plus the historical cost of only the legacy slice sold in the cycle; recovery-only SELLs omit legacy cost. Keep recovery and legacy allocations separate for accounting, but do not impose a legacy break-even eligibility gate.
- Apply the smaller-remainder rule: legacy SELL quantity is capped downward to the remaining authorized, Spot-available, unreserved quantity; sell that smaller amount only when exchange filters and all applicable recovery, legacy and combined-cycle profitability gates pass, otherwise retain it. After legacy inventory is exhausted, continue recovery-only cycles (e.g. BUY 5 ZRO → SELL 5 ZRO) subject to the recovery and combined-cycle gates with zero legacy cost.

Agreed illustrative config shape (proposal only, not runtime configuration):

~~~js
orderQuantity: 5, // illustrative recovery BUY order quantity
sellQuantity: 0.01, // additional legacy quantity included in each cycle SELL
legacyPosition: {
  invested: 100, // original quote amount invested
  quantity: 50, // original base quantity acquired
},
~~~

For 100 USDT and 50 ZRO, LPR calculates 2 USDT/ZRO. With an illustrative `orderQuantity: 5` ZRO and `sellQuantity: 0.01` ZRO, a fully netted 5 ZRO recovery tranche produces a 5.01 ZRO combined SELL target; the extra 0.01 ZRO is deducted from the authorized legacy position. A 0.01 ZRO legacy slice per cycle means 0.5 ZRO can support 50 cycles if Spot-available; 49.5 ZRO may be held in EARN. EARN inventory is not Spot-sellable until returned and authoritatively reconciled.

Required test families:

- Valid/invalid average-cost inputs, exact decimal precision and division behavior.
- Successful-cycle legacy quantity decrement by the actual legacy quantity sold; original average cost is never recalculated.
- Spot/EARN custody separation, transfers and insufficient Spot quantity.
- Recovery BUY fills, partial fills, actual commissions and cost basis.
- Mixed-cycle profitability: recovery profitable / legacy loss-making is accepted when the combined cycle also meets minProfit; recovery loss-making / legacy profitable remains rejected. Also cover legacy P&L below/at/above break-even, combined minProfit boundaries and recovery-only continuation.
- After each successful cycle, deduct the actual legacy quantity sold from the remaining legacy quantity exactly once; never recalculate the original average cost.
- Reservations, partial SELLs, cancellation races, unknown outcomes and exact-once fill identity.
- Exchange quantity-step/minimum-quantity/minimum-notional and residual boundaries, including remaining legacy quantity below `sellQuantity`; verify smaller remainder is sold only when the all applicable recovery, legacy and combined-cycle profitability gates and exchange filters pass, otherwise retained. Constrained dust is retained only after successful full reconciliation and never re-enters later cycle accounting, while ordinary sellable residual remains actionable.
- Invalid, contradictory, stale or incomplete evidence fails closed.

Never fabricate BUY fills or seed Portfolio from unverified wallet snapshots.

**Acceptance:** plain-English tests, exact decimal strings, meaningful assertion messages, RED before implementation and GREEN after. Pure domain policy has no Binance SDK, I/O, broker, logger, Telegram, timer or runtime-engine dependency.

## LPR-3 — Pure LPR strategy policy

**Deliverable:** deterministic policy functions producing explicit decisions/order intents from validated domain facts. LPR-3 must not submit orders, call a broker, mutate Portfolio/accounting, or register runtime configuration.

**Implemented pure policy in merged PRs #1325, #1379 and #1127:**

- a global fail-closed decision primitive: any missing, contradictory, unexpected, or unmodeled condition produces a stable BLOCK/STOP decision and preserves accounting/reservations; STOP blocks additional BUY spending only, while an otherwise-valid first recovery SELL remains eligible under the one-SELL-per-cycle and independent SELL safety gates; existing orders continue through reconciliation and exact-once accounting; only an authorized administrator may resolve STOP after cause-fixed authoritative reconciliation, verified accounting/reservations and durable acknowledgement; no automatic clear or self-resume;
- recovery-tranche and eligible legacy quantity decisions from actual net fills, fixed legacy basis, verified Spot availability and shared reservations;
- BUY planning within the LPR strategy/pair investment budget, reusing only the explicitly approved Conservative-neutral cadence and fee rules;
- mixed SELL planning whose quantity never exceeds actual net recovery inventory plus the authorized, verified, unreserved legacy slice;
- recovery and combined-cycle eligibility gates plus separately reported legacy P&L, with exact decimal arithmetic and actual allocated commissions;
- explicit SUBMIT, WAIT, BLOCK, and RECONCILE outcomes with stable reason codes;
- state transitions for pending/open/partial/unknown/terminal orders without releasing reservations or starting another cycle on uncertain evidence.

### LPR-3 policy contract — implemented decisions and fail-closed boundaries

The current owner contract requires two profitability gates: recovery net profit >= minProfit and combined-cycle net profit >= minProfit after including the fixed historical cost of the legacy quantity sold in that cycle. Legacy allocation P&L remains separately reported but is not an independent gate. The mixed-SELL planner uses the maximum of recovery and combined-cycle net-proceeds targets; legacy break-even is diagnostic only. The owner-confirmed order-type, fee-reserve and exchange-filter disposition are implemented by the pure evaluator: `makerPercent === 0` selects `LIMIT_MAKER` with maker reserve; non-zero selects `LIMIT` with the higher configured maker/taker reserve; any supported min/max price, quantity or notional violation latches global STOP. Do not change or infer a different policy.

**Settled BUY contract (not a blocker):** PR #1127 records the explicit adoption of Conservative's established BUY cadence, tranche sizing/configuration, pending-order safeguards and investment-limit model. Treat orderQuantity as the size of each LPR BUY tranche and use the current Conservative source as the behavioral reference for initial/next-BUY pricing. At the LPR investment limit, stop new BUYs while leaving an existing SELL live and reconciled to terminal filled state before considering another cycle. Do not invent LPR-specific trailing/replacement behavior outside this inherited contract.

| Policy area | Owner-approved contract / remaining implementation work | Status |
|---|---|---|

| Mixed SELL price, quantity, order type and filters | For total gross quantity Q, recovery quantity Qr, recovery cost Cr, legacy cost Cl and minProfit P, calculate recovery target `(Cr + P) * Q / Qr` and combined target `Cr + Cl + P`; use `max(recoveryTarget, combinedTarget)`. The legacy break-even target `Cl * Q / Ql` is a diagnostic only and must not set the order floor. Add explicit third-asset quote valuation, gross up quote fees by `1 / (1 - r)`, gross up base quantity for base fees, and round price upward to the price tick. Fail closed if quantity precision would omit or overdraw either Position. Apply the owner-confirmed order type/fee reserve; STOP on supported filter violations without adjustment or splitting. Actual fill commissions govern final accounting. | **IMPLEMENTED in PR #1379 + PR #1127:** profitability/price planning and pre-submission order-type/fee/filter policy have deterministic offline tests. |
| Profitability gates | Recovery and combined-cycle gates are mandatory; legacy allocation P&L remains separately attributed and visible but is not an independent veto. | **OWNER-CORRECTED 2026-12-23:** recovery net profit `>= minProfit`; combined net profit `>= minProfit` after including actual legacy-slice historical cost. Legacy break-even is diagnostic only. |
| Terminal CANCELED/REJECTED/EXPIRED SELL with prior partial execution and cycle-level proceeds | The owner chose one SELL lifecycle per recovery cycle; there is no second/continuation SELL and no cumulative proceeds ledger in this phase. An open PARTIALLY_FILLED order remains active; a terminal CANCELED/REJECTED/EXPIRED result after partial execution leaves the cycle unresolved. | **DECIDED (Question 5):** one SELL order lifecycle per cycle. No second SELL and no new BUY after terminal underfill/cancel until the separate unresolved-cycle policy is approved. |
| Terminal partial / canceled SELL and cycle-level proceeds | The owner chose one terminal SELL lifecycle per recovery cycle; there is no second/continuation SELL and no cumulative proceeds ledger in this phase. A terminal partial/canceled result leaves the cycle unresolved. | **DECIDED (Question 5):** one SELL order lifecycle per cycle. No second SELL and no new BUY after a terminal underfill/cancel until the separate unresolved-cycle policy is approved. |

### Remaining fail-closed policy register

| Policy area | Current contract | Status |
|---|---|---|
| Order type and fee reserve | `makerPercent === 0` -> `LIMIT_MAKER` + maker reserve; otherwise `LIMIT` + `max(maker,taker)` reserve. Actual fill fees remain authoritative. | **OWNER-DECIDED + IMPLEMENTED in PR #1127.** |
| Exchange filters | Check supported tick/step, min/max price, min/max quantity and min/max notional. Any violation or missing required filter latches global STOP; never adjust, split, retry or classify as dust. | **OWNER-DECIDED + IMPLEMENTED in PR #1127.** |
| Profit target | Existing per-pair `minProfit` only; enforce `>= 0.01` quote-asset units. No global setting or extra threshold. Keep the recovery and combined-cycle profitability gates; legacy break-even is diagnostic only. | **OWNER-DECIDED + IMPLEMENTED in PR #1127.** |
| Terminal CANCELED/REJECTED/EXPIRED SELL (possibly after partial fills) | One SELL lifecycle per cycle. Keep unresolved and reconcile; no second SELL or next BUY. An open PARTIALLY_FILLED order is nonterminal and retains the sole order/reservation. | **FAIL-CLOSED; operator resolution path remains outside this policy slice.** |
| Terminal partial/canceled/rejected/expired SELL | One SELL lifecycle per cycle. Keep unresolved and reconcile; no second SELL or next BUY. | **FAIL-CLOSED; operator resolution path remains outside this policy slice.** |
| Third-asset fee valuation | Explicit reliable quote value required. Missing value is not zero; no valuation source/timestamp/freshness policy approved. | **FAIL-CLOSED; source policy remains open.** |
| Sticky STOP | No automatic clear on market event. CC-operator cannot unpause or reset STOP; investigate and fix the underlying unexpected error before controlled restart. | **TERMINAL; operator resolution removed from the operator facade.** |
| Trailing BUY repricing | Current LPR BUY behavior remains initial/next tranche pricing only. | **Not changed; no new behavior inferred.** |

The final-residual-without-a-new-BUY liquidation remains explicitly deferred under FITDIB and is not an LPR-3 deliverable. Advanced pause/disable/abandon/resume/restart semantics also remain deferred.

**Acceptance:** deterministic tests cover the legacy-loss-allowed/recovery-loss-rejected asymmetry, recovery-and-combined-gates-pass, legacy P&L boundaries, recovery-only continuation, exact boundaries, invalid state, partial/terminal/unknown order states, commission and filter constraints, and every explicit wait/block/reconcile outcome. The pure policy does not submit orders or perform I/O. Preserve all existing CG regression behavior.

## LPR-4 — Concurrent Trading Engine integration

**Deliverable:** LPR lifecycle integrated through existing Harvester application workflows, with CG and LPR able to run concurrently.

Reuse the existing Trading Engine, broker port/adapter, canonical order/fill identities, multiple independently owned Positions per market within one shared Portfolio, centrally aggregated custody/reservations, reconciliation and safety gates. Keep LPR and CG strategy attribution separate from actual Portfolio accounting; all projections must advance consistently for each canonical fill.

**Concurrency is required, not optional:**

- CG and LPR may both be enabled and active at the same time.
- They may operate on different markets or on the same market when both pair configurations enable them.
- Do not introduce a global or per-market exclusive strategy lock or require a handoff before LPR can run.
- Each strategy owns its own policy state, cycle attribution and submitted order identities.
- The shared Portfolio is the only actual Portfolio aggregate, not one Position per market. It may contain multiple independent Positions for the same market; each canonical fill updates exactly one correctly identified Position and the aggregate Portfolio exactly once and is attributed to the originating strategy.
- Each strategy has an independent configured per-pair investment budget and used/committed investment accounting. CG spend is charged only to CG's budget for that pair; LPR spend only to LPR's budget for that pair. Unused budget is never transferable between strategies. For example, with CG budget 500 / used 300 and LPR budget 1,000 / used 700, a 250 USDT CG BUY is blocked (only 200 remains) while a 250 USDT LPR BUY is within LPR's 300 remaining.
- Reaching a strategy's own investment limit blocks only that strategy's new BUYs; it does not cancel or alter that strategy's already-open recovery SELL, which remains alive through fill/terminal reconciliation.
- The Trading Engine serializes intent allocation, broker submission and fill/accounting commits. Aggregate actual exchange quote/base availability and active reservations across all strategies before accepting another intent; these physical resources are shared even though investment budgets are separate.
- Competing intents that exceed a strategy's own budget are deferred/rejected against that strategy's budget. Intents that exceed shared account availability/reservations are deferred/rejected by the shared allocator. Preserve originating strategy identity. No cross-strategy budget priority or fairness policy is required.
- Advanced pause/disable/abandon/resume/restart lifecycle functionality is deferred under FITDIB. Existing orders remain owned by their originating strategy and are reconciled normally; no strategy may adopt or mutate another strategy's orders.

Preserve manual/external order ownership. EARN/off-Spot quantity is never available for Spot SELL planning. Unknown outcomes retain original order ownership and reservations and require reconciliation; never blindly retry. Add runtime config/registration only after contracts and validation are specified.

**Acceptance:** application tests prove CG and LPR run concurrently on different and same markets; fills are applied once to the shared Portfolio and attributed to the correct strategy; shared reservations prevent double-spend/oversell; order lifecycle and broker safety remain correct. Advanced pause/disable/abandon/resume/restart lifecycle functionality is deferred under FITDIB. No parallel execution engine or strategy-specific broker.

### Durable LPR lifecycle projection checkpoint (PR #1515)

The verified Operational State Store candidate projector now keeps LPR-owned order intents, acknowledged submission outcomes, terminal cancellation outcomes and canonical applied fills grouped by immutable cycle/Position ownership. It validates each LPR fill against its original acknowledged client/broker order identity. LPR fills are excluded from the Conservative recovery-cycle fill boundary, including when both strategies trade the same market.

Terminal mixed-SELL accounting now requires a dedicated durable reconciliation fact after exact canonical fill reconciliation and successful shared Portfolio/legacy accounting calculation, but before either projection is published or the sole-SELL reservation is released. An append failure leaves the prior state and reservation intact; an identical replay is an exact no-op against the committed cycle/order/fill boundary. The candidate projector accepts a terminal status from the durable reconciliation boundary when the last observed order status is still OPEN, but rejects a contradictory already-terminal status; it releases the reservation only when the fact matches the acknowledged owned SELL and its complete canonical SELL fill set. Identity checks are decomposed into ownership, acknowledged-order and commit-boundary predicates so each invariant remains independently auditable. The exact-head workspace quality job also reports one pre-existing unresolved local heading link in the Conservative audit report on `develop`; it is unrelated to LPR and is not changed by this task.

The projection remains candidate-only: it never restores an executable Portfolio or OrderRegistry, never opens trading readiness and still requires authoritative exchange/history reconciliation. Durable writer failures and invalid fill ownership now use stable, component-owned Legacy Position Reducer error codes with safe cycle/order context and preserved native causes. The workflow regression checks the append failure through the native cause rather than expecting the cause text to replace the stable component-owned message. The append path, input validation, error normalization and serialized terminal transition are split into bounded helpers so persistence and state publication remain separately auditable. The typed-error regression suite is included in the configured Harvester targeted runner.
## LPR-5 — Offline lifecycle verification and delivery

**Deliverable:** deterministic end-to-end LPR lifecycle proof and current documentation.

Cover: 50 ZRO / 100 USDT average-cost calculation; 0.5 Spot / 49.5 EARN custody; 0.01 legacy slice; recovery and combined-cycle profitability gates, legacy historical cost included in combined SELL target, and legacy P&L reported separately; partial/terminal fills and base/quote commissions; exact-once reservations/accounting; cycle completion after terminal reconciliation; fixed original average cost and decreasing remaining legacy quantity/custody across cycles; EARN redemption and authoritative Spot reconciliation; unknown outcomes, external orders, concurrent CG/LPR operation on the same and different markets, shared reservations, strategy-specific attribution and exchange constraints. Restart/recovery and third-asset commission valuation are out of scope for this initial runtime acceptance.

Update the canonical LPR specification, architecture, runtime config docs only when config is approved, tests index, docs index, Harvester roadmap and PR descriptions.

**Acceptance:** focused tests, full Harvester/workspace checks and all required GitHub Actions pass on the exact PR head. No weakened tests or safety gates. No TESTNET/LIVE operation in this roadmap.

## PR sequence

| PR | Scope | Exit gate |
|---|---|---|
| LPR-1 | CG source audit and reuse map | Evidence-backed inventory and reuse decisions |
| LPR-2a | Shared Portfolio/multi-Position accounting foundation | **COMPLETE** — merged in [PR #1118](https://github.com/45s/coinzilla/pull/1118); exact-head required CI passed |
| LPR-2b | LPR-specific domain accounting, custody and profitability | **COMPLETE** — PR #1276 merged as `9276b6c01bec62b743727548786c5af4a04b7908` from exact head `19448d63d117f563c31d8ab9422ac73623974782`; full Harvester suite 1,847/1,847 and all required checks passed. No exchange operations. |
| LPR-3 | LPR pure policy | **COMPLETE** — merged PR #1127 adds the pure pre-submission SELL evaluator: independent profitability gates, pair-configured `minProfit`, Conservative-compatible order type/fee reserve, supported min/max filter validation and sticky fail-closed STOP; exact-head evaluator and Harvester tests passed |
| LPR-4 | Concurrent Trading Engine integration | **COMPLETE in PR #1515** — production dispatch, engine-owned submission, account-wide authorization and same-market CG/LPR concurrency regressions |
| LPR-5 | Offline lifecycle and docs | **IMPLEMENTED in PR #1515** — scoped offline lifecycle/concurrency/failure matrix and documentation complete; exact-head CI is the final delivery gate |

Each phase is a focused PR into develop. Every implementation commit includes tests and documentation. A phase is complete only after merge and required exact-head checks pass.

## Saved architecture diagrams

These Mermaid diagrams are version-controlled, editable source. They describe intended architecture, not current runtime implementation.

~~~mermaid
flowchart TB
  subgraph strategies["Concurrent independent strategy policies"]
    CG["Conservative (CG)"]
    LPR["Legacy Position Reducer (LPR)"]
  end
  subgraph shared["Strategy-neutral domain functions"]
    CALC["Decimal / fee / quantity calculations"]
    ORDERS["Order eligibility and reservation rules"]
    ACCOUNT["Shared accounting primitives"]
  end
  subgraph app["Existing Harvester application"]
    ENGINE["Shared Trading Engine / serialized workflows"]
    PORTFOLIO["One shared Portfolio; multiple strategy-owned Positions per market"]
    ATTRIBUTION["Independent strategy attribution"]
    RESERVATIONS["Central quote/base reservations across strategies"]
    BROKER["Shared broker port and adapter"]
    RECON["Order, fill and account reconciliation"]
  end
  CG --> shared
  LPR --> shared
  ENGINE --> CG
  ENGINE --> LPR
  ENGINE --> PORTFOLIO
  ENGINE --> ATTRIBUTION
  ENGINE --> RESERVATIONS
  ENGINE --> BROKER
  BROKER --> RECON
  RECON --> PORTFOLIO
  RECON --> ATTRIBUTION
  RESERVATIONS --> ENGINE
~~~

~~~mermaid
flowchart TD
  A["Legacy basis: original invested quote + quantity"] --> B["LPR calculates average historical cost"]
  B --> C["Track logical remaining quantity and basis"]
  C --> D{"Custody?"}
  D -->|"Spot"| E["Check authoritative free balance and reservations"]
  D -->|"EARN / off-Spot"| F["Not Spot-sellable; wait for return and reconciliation"]
  E --> G["Calculate eligible legacy slice"]
  F --> G
  G --> H["Calculate recovery, legacy and combined proceeds targets"]
  H --> I["Compare against recovery BUY cost + allocated legacy historical cost + pair minProfit"]
  I --> J{"All applicable profitability gates pass?"}
  J -->|"No"| X["WAIT / BLOCK"]
  J -->|"Yes"| K["Shared Trading Engine safety and order gates"]
~~~
The diagrams do not override the [LPR Domain Specification](./legacy-position-reducer-domain-specification.md). LPR-2b application accounting, verified custody and profitability integration are merged; PR #1127 completes the pure pre-submission SELL evaluator. PR #1515 implements the shared-engine runtime dispatch, account-wide quote/base authorization and terminal mixed-SELL integration, and the LPR-5 offline lifecycle/concurrency/failure matrix is complete. The acceptance gate is open; LPR is enabled by default; each market remains restricted by its own `tradingEnvironment`. Restart/recovery and third-asset commission valuation are deferred. STOP is investment-only under the 2026-11-24 owner decision; authorized evidence-backed administrator resolution is permitted, while automatic clear/resume remains forbidden. Advanced lifecycle functionality remains deferred under FITDIB.
The diagrams do not override the [LPR Domain Specification](./legacy-position-reducer-domain-specification.md). LPR-2b application accounting, verified custody and profitability integration are merged; PR #1127 completes the pure pre-submission SELL evaluator. PR #1515 implements the shared-engine runtime dispatch, account-wide quote/base authorization and terminal mixed-SELL integration, and the LPR-5 offline lifecycle/concurrency/failure matrix is complete. The acceptance gate is open; LPR is enabled by default; each market remains restricted by its own `tradingEnvironment`. Restart/recovery and third-asset commission valuation are deferred. The current owner-approved STOP contract is investment-only with evidence-backed authorized administrator resolution and no automatic clear/resume. Advanced lifecycle functionality remains deferred under FITDIB.

## LPR-4 configuration boundary — PR #1476

- [x] Add a separate operator-owned `legacyPositionReducerPairs` map; keep it empty by default.
- [x] Register `legacy-position-reducer` in the single application config with `enabled: true`; retain per-market TESTNET/LIVE selection.
- [x] Validate explicit per-market legacy historical basis, additive `sellQuantity`, strategy BUY sizing/budget, fee and environment settings.
- [x] Resolve LPR exchange precision from the same token specification registry as CG.
- [x] Preserve strategy identity in provider execution routes while keeping market subscriptions deduplicated (resolver contract only).
- [x] Resolve strategy-owned CG/LPR execution routes into separate effective pair maps and a deduplicated market subscription set.
- [x] Start an LPR-only provider account with an empty Conservative pair map, durable multi-strategy configuration baseline, and LPR-only market-data subscription.
- [x] Validate LPR markets against canonical exchange trading rules and initialize explicitly configured legacy basis in the shared provider-account state before engine activation.
- [x] Wire LPR additional tracked Spot-base and realized quote-cash-flow providers into account snapshots and CG account-baseline evaluation; authoritative unreserved Spot custody is still required before SELL planning.
- [x] Correct the exact-head validator-ordering regression and align offline bootstrap/notification fixtures with the explicit execution-route contract; retain fail-closed route validation.
- [x] Route LPR strategy/market intents into the shared serialized Trading Engine transition queue.
- [x] Share account Portfolio, OrderRegistry, snapshots, account-wide quote/base commitment allocation and canonical fill processing without sharing strategy budgets/Positions.
- [x] Prove same-market and different-market CG+LPR accounting concurrency offline with exact-once shared-Portfolio attribution.
- [x] Keep STOP durable and investment-only: block additional BUY spending, allow otherwise-valid first recovery SELLs and continued reconciliation/accounting, and permit only evidence-backed authorized administrator resolution after cause-fixed reconciliation and verified accounting/reservations. No automatic clear or self-resume; the operator facade still needs to expose the authorized resolution command.
- [x] Keep STOP terminal: CC-operator exposes status only and cannot clear, reset or resume it.

Restart/replay and third-asset commission valuation are explicitly deferred from this initial runtime acceptance.

LPR configuration is not execution permission by itself. LPR-4 and scoped LPR-5 acceptance are complete in PR #1515; the runtime gate is open, but LPR is enabled by default; each market remains restricted by its own `tradingEnvironment`. Exact-head required CI is the final merge check.

### Canonical fill ownership dispatch — checkpoint

The order-event workflow resolves immutable OrderRegistry ownership before accounting. LPR BUY fills are routed through LPR accounting and excluded from CG execution totals. LPR SELL fills are staged until terminal mixed-SELL reconciliation can atomically allocate the complete canonical fill set and commit recovery/legacy projections; reservation release occurs only after successful commit. PR #1515 wires this reconciler into the production engine, and missing/failing reconciliation latches durable global STOP. Restart replay of the resulting cycle and reservation state is explicitly deferred from this initial runtime acceptance.

### Runtime wiring correction — checkpoint

The first callback composition attempt placed the callback in the options destructuring and caused a startup-module syntax error. GitHub Actions exposed this before delivery. The callback is now composed in the returned engine options, and exact-head targeted verification is rerunning. LPR BUY accounting dispatch remains an integration slice; no production LPR order execution is enabled.

### Engine callback composition correction — checkpoint

The LPR BUY accounting callback is now exposed from the engine-options return object, not the input destructuring. GitHub Actions caught and verified the startup syntax error from the prior attempt. The exact corrected head is under remote targeted and full verification.

### Unsupported strategy fill attribution — test-first checkpoint

The order-event workflow must not treat an explicitly registered non-CG/non-LPR order as Conservative-owned. Unsupported strategy ownership must fail closed before any accounting projection is mutated. The regression test is committed before the production dispatch change.

### Explicit unsupported strategy ownership — implementation checkpoint

Canonical fill accounting now distinguishes LPR ownership, explicit CG ownership, legacy unowned orders, and unsupported registered strategy ownership. Explicit non-CG/non-LPR owners fail closed before any Conservative accounting mutation. Legacy orders without recorded ownership retain the established CG accounting fallback. The regression test covers this unsupported-owner boundary.

### 2026-11-20 — exact-head integration safety corrections

- The engine's \`registry\` reference now stays linked to the provider-account \`orderRegistry\` accessor when immutable registry snapshots are replaced. This prevents LPR accounting from reading a stale startup-only registry.
- A terminal LPR SELL whose mixed-SELL reconciler is missing or fails now attempts to persist the account-wide sticky STOP before pausing the affected market. The failure cannot silently degrade into a market-only pause or Conservative recovery-cycle completion.
- Configured LPR routes now require a production transition evaluator during startup configuration preflight. Missing evaluator registration aborts before \`PROCESS_STARTED\` is persisted and before broker connection.
- Exact-head Harvester targeted tests and strict changed-file ESLint pass for these corrections. Full workspace checks are still running; no all-checks-passed claim is made.

**Runtime acceptance status:** LPR-4 production composition and the scoped LPR-5 offline lifecycle/partial-terminal outcome/reservation/failure matrix are complete in PR #1515. `LEGACY_POSITION_REDUCER_RUNTIME_ACCEPTANCE_COMPLETE` is `true`; `LEGACY_POSITION_REDUCER_CONFIG.enabled` is `true` by default. Restart/replay and third-asset commission valuation are deferred. STOP is investment-only under the 2026-11-24 owner decision; the operator facade still lacks the authorized evidence-backed resolution command. Keep each market's `enabled` and `tradingEnvironment` settings authoritative. Enabling LPR does not start Harvester or authorize an exchange session.

### 2026-11-20 — production runtime dispatch and shared allocation checkpoint (PR #1515)

- Added the bootstrap production-composition path for an LPR runtime dispatcher using the shared accounting workflow, durable STOP workflow, canonical market metadata and shared account snapshot. The acceptance gate is now open after scoped LPR-5 offline acceptance; LPR is enabled by default; each market remains restricted by its own `tradingEnvironment`.
- The dispatcher uses the existing serialized account Trading Engine path and engine-owned order submitter; no parallel LPR engine was added.
- Added an account-wide action authorizer using the shared `allocateStrategyOrderCommitments` path. It accounts for active quote/base commitments across strategies while preserving LPR-specific pair budgets and cycle inventory. Normal quote/budget exhaustion defers; missing or contradictory inputs latch durable global STOP.
- Connected the terminal LPR SELL path to complete canonical fill-history reconciliation and atomic recovery/legacy accounting. Reservation release follows successful commit only.
- Historical checkpoint superseded by the completed LPR-5 implementation and verification scope documented above. Restart/recovery and third-asset commission valuation remain explicitly deferred. The 2026-11-24 owner-approved STOP contract is investment-only; automatic clear and implicit resume remain forbidden. No exchange operations were performed.
- Historical checkpoint superseded by the completed LPR-5 implementation and verification scope documented above. Restart/recovery and third-asset commission valuation remain explicitly deferred; STOP is investment-only; eligible recovery SELL and existing-order reconciliation/accounting continue. Evidence-backed authorized resolution is permitted after cause-fixed authoritative reconciliation and verified accounting/reservations; no automatic clear or self-resume.. No exchange operations were performed.

### Scenario-suite checkpoint — 2026-11-25

RS-002-006-B now maps to an application authorizer/account-allocation regression for a registered partial LPR BUY: the remaining quote commitment is reserved and an unfunded additional BUY defers. Both tests are TEST-MAPPED and passed in Harvester Targeted Tests and Harvester Unit Tests on exact code head `a3aec5c456f88fa85126fef6a3086c52f2ffff17`. RS-002-006 and RS-002 remain PARTIAL because broader runtime/order-event partial-fill lifecycle proof and other BUY accounting boundaries remain outstanding. No scenario is VERIFIED from this mapping alone.

Additional scenario increment: RS-002-020-B maps to an application allocation test proving an owned 60-quote pending BUY commitment is counted once at exact pair-cap equality (20 existing + 60 pending + 20 new = 100). RS-002-020-B is TEST-MAPPED and proves both exact-cap acceptance (20 + 60 pending + 20 = 100) and rejection below the cap (the same 100 exposure exceeds a 99 cap); RS-002 is now TEST-MAPPED. The authorizer regression was transferred with the scenario suite in merged PR #1852 (merge commit `ef5f5e25b0994f244eb6b29b62f5d48235df4544`); all six required workflows passed on exact head `6770c6b66bec01f9746db720be3d80416795d837`. RS-002 remains PARTIAL because the wider cap/account-snapshot and order lifecycle matrix is not complete.

### 2026-11-26 — RS-006 application scenario checkpoint

- `RS-006-003-A/B`: two canonical partial SELL Fills are staged and reconciled together; exact recovery/legacy quantity allocation, quote commissions, one durable commit and duplicate replay no-op are asserted.
- `RS-006-012-A`: durable append failure preserves both projections and the active SELL reservation.
- `RS-006-016-A`: incomplete terminal Fill history fails closed without publishing accounting or releasing the reservation.
- `RS-006-018-A`: confirmed fills are committed even when realized profitability misses `minProfit`.
- `RS-006-014-A/015-A`: identical canonical Fill replay is staged once; conflicting facts for the same Fill identity are rejected without changing staged history. This is domain staging evidence, not end-to-end REST/stream retrieval proof.
- All seven subcases are registered as TEST-MAPPED in PR #1852. RS-006 remains PARTIAL; full REST/stream ordering/conflict integration, persistence-barrier and failure-interleaving permutations remain.

## PR #2105 — one active SELL per Position

Each confirmed BUY fill recalculates the current Position's SELL target. An unchanged active SELL is preserved. A changed target requires identity-scoped canonical order resolution, cancellation of the existing SELL, terminal fill/commission reconciliation and refreshed account state before one replacement is submitted. An UNKNOWN local status or stale cancellation response is resolved by canonical broker lookup using the known broker ID or original client ID; unresolved, mismatched or still-non-terminal results remain fail-closed with identity/reservation retained. HSR/DSR graphs cover first and repeated partial fills plus BUY terminal branches. The pure preview uses a hypothetical ACCUMULATING cycle with the prior SELL identity and terminal fields cleared, without mutating persisted cycle state or reservation; event price maps preserve the last runtime price when an event carries an empty map. If no eligible replacement exists, durable LPR STOP preserves the active SELL and original BUY. A failed pre-registration SELL-intent write also latches STOP without creating an active UNKNOWN order or calling the broker. The STOP port is forwarded into the user-data transition. HSR GRAPH-005/006/009 and focused unit tests cover these boundaries. PR #2105 remains under exact-head CI verification; this is not TESTNET/LIVE acceptance.

An identity/status response from `getCanonicalOrder` is not enough to preserve an UNKNOWN active SELL as coverage. The read-only active-order boundary now requires `getCanonicalOrderHistory` plus complete `getFills` pagination, validates broker/client identity and cumulative execution against durable Journal fill IDs, and applies missing fills idempotently before returning an active order. If canonical history is terminal, it is routed to the terminal-fill/fee/mixed-SELL accounting path; it is never returned as active coverage. Missing provider capability, incomplete pagination, execution lag, fill conflict, quantity mismatch, or missing ownership pauses the market and retains the original order/reservation without cancellation or replacement.

The strategy-owned event flow is split into `create-order-event-workflow.js`, `create-unknown-sell-reconciliation-workflow.js`, and `create-sell-repricing-workflow.js`; the shared user-data transition delegates to that entry point. The shared cancellation workflow receives the targeted `reconcileOwnedOrderFills` callback from owned-order management. Scenario metadata now links the BUY-fill graphs to their production implementation paths, and `critical-behaviors.json` maps the direct event, repricing, cancellation, order-history, and error-vocabulary tests.

**Delivery status:** the one-active-SELL repricing implementation is merged in [PR #2105](https://github.com/45s/coinzilla/pull/2105), merge commit `f26d228aeb1254d6acc3c4d04a8a3330ffb69655`, from exact head `c860d5367e71c24a30e4c4ca6e3838a1f75abd7f`; all seven required workflows passed on that exact head. The corresponding implementation issue #2098 is closed. This merge is not TESTNET/LIVE acceptance; no exchange operations were performed.

## 2026-12-20 — LPR external-order policy is strategy-aware

The shared external-order gate now receives the actual strategy identity for both LPR evaluation and final submission. An explicit LPR pair externalOrdersPolicy takes precedence; if it is omitted, the existing shared-market policy remains the fallback. This preserves ADAUSDT's current CG IGNORE behavior while ensuring an LPR-only market with an explicit BLOCK policy cannot evaluate or submit through the Conservative pair map. A WAIT decision is RECONCILIATION_INCOMPLETE and creates no order intent. External orders remain unowned and untouched. Unit regressions cover evaluator and submitter paths; the production-composed HSR scenario is tracked under issue #2210.

The canonical HSR scenario RS-RUNTIME-ADA-EXTERNAL-ORDER-BLOCK-001 now exercises the complete production startHarvester composition with an offline ADAUSDT external order. Its required no-action result is WAIT / RECONCILIATION_INCOMPLETE, with the merged #2202 health report showing WAITING and the same reason code, and no LPR submission. This validates that account-wide open-order readiness is aggregate while the LPR evaluator and final submission gate use the effective per-market strategy policy. The scenario is intentionally not a LIVE/TESTNET exchange mutation.

The #2202 observability work (PR #2208) is merged into develop and is reused here. Its status mapping now preserves domain WAIT as WAITING and domain BLOCK as BLOCKED, rather than collapsing WAIT into evaluated-idle or BLOCK into ready. The production scenario asserts the INFO-level per-strategy/per-market status transition and reason code.

A further production-composition regression found that the account snapshot manager's `hasUnownedOpenOrdersForSymbol` reader was not wired into `createHarvesterTradingEngineDependencies`. The dependency silently defaulted to `() => false`, even though the account-wide audit had recorded unowned orders. The engine now derives the reader from `accountSnapshotManagerRef.current`; if neither an explicit reader nor the manager method exists, it fails closed for BLOCK policies. Strategy identity is then used to select the LPR pair policy before evaluating the symbol-scoped unowned-order result.

The merged #2202 readiness report now includes LPR-only markets and applies an explicit LPR `externalOrdersPolicy` ahead of the shared Conservative fallback. This keeps startup readiness aligned with the effective strategy route rather than using only the Conservative pair map.
