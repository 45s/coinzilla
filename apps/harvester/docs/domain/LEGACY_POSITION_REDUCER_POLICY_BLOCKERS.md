---
title: Conservative strategy audit and Legacy Position Reducer policy blockers
status: historical-reference
type: audit
owner: harvester
created: 2026-11-18
last_verified: 2026-11-20
---

# Conservative strategy audit and Legacy Position Reducer policy blockers

## Current-status notice — 2026-12-10

This audit is a historical policy snapshot and is superseded by PRs #1515, #1696, #1711, merged DDD migration [PR #2108](https://github.com/45s/coinzilla/pull/2108), and the current [Legacy Position Reducer implementation roadmap](./legacy-position-reducer-implementation-roadmap.md). Do not use the older status statements below as current runtime blockers. PR #1515 implements shared-engine dispatch, account-wide quote/base authorization, terminal mixed-SELL reconciliation and durable STOP composition; scoped LPR-5 offline lifecycle/concurrency/failure acceptance is complete. PR #1696 added legacy single-provider route inference and LPR-only provider startup; PR #1711 enabled LPR globally and configured LINEAUSDT for TESTNET only. PR #2108 completed strategy-owned DDD folder migration. [PR #2105](https://github.com/45s/coinzilla/pull/2105) merged into `develop` at `f26d228aeb1254d6acc3c4d04a8a3330ffb69655`, adding Position-scoped single-active-SELL repricing and requiring complete canonical order/fill history before an UNKNOWN active SELL can be accepted as coverage. LPR remains enabled by default, while per-market `tradingEnvironment` excludes LINEAUSDT from LIVE. The controlled TESTNET runbook remains CLOSED / PAUSED; configuration does not authorize exchange writes. Process restart/replay and third-asset commission valuation remain deferred. STOP is terminal: CC-operator exposes authorized read-only status and cannot clear, reset, unpause or resume it. No TESTNET/LIVE exchange writes were performed by PR #2105. The Legacy Position Reducer identity rename to LPR is tracked separately in [#2113](https://github.com/45s/coinzilla/issues/2113) and [PR #2114](https://github.com/45s/coinzilla/pull/2114).

## Audit metadata

- Audit started: 2026-11-18 03:22 UTC (GitHub issue creation time; exact completion time not recorded)
- Repository: `45s/coinzilla`
- Branch: `develop`
- Baseline commit reviewed: `40e98f594b00f68cfa11cf6e8ae31c48cc5a0bb6`
- Scope: Conservative (CG) domain policy/source/tests as the behavioral reference; current Legacy Position Reducer (LPR) policy, accounting, lifecycle and tests; accepted LPR contract and remaining policy blockers.
- Exclusions: implementation, runtime registration/configuration, changing CG behavior, TESTNET/LIVE activity, orders or cancellations.
- Method: inspect canonical specifications, domain source, focused test files and test inventory; inspect LPR tracking issue #1127 and merged PR #1379. No local test commands were run for this audit.

## Source revalidation after the original audit baseline

The original policy/source comparison was performed against `develop` at `40e98f594b00f68cfa11cf6e8ae31c48cc5a0bb6`. A read-only comparison to the post-PR-#1383 checkpoint `37aa07ec4c6421bd6c8b10084d734dc4ad9ed47c` found 88 intervening commits. The changed-file set contains provider-registry/bootstrap, environment-example and documentation changes; it does not contain Conservative or Legacy Position Reducer strategy-domain source/spec/test files. The strategy-policy findings below therefore remain scoped to the recorded baseline. This is a source-path comparison, not a claim that the entire repository or all runtime behavior was re-audited.

## Executive result

CG is the implemented reference policy. LPR has a substantial pure BUY/lifecycle/accounting foundation, but it does **not** yet have a complete SELL decision policy. LPR remains correctly non-executable.

The main blockers are explicit owner decisions and policy composition, not missing accounting foundations. Do not implement defaults by guessing.

## 1. Conservative reference behavior

The canonical CG contract is `CONSERVATIVE_DOMAIN_SPECIFICATION.md`. Current source evidence is in `src/strategies/coin-grabber/conservative/domain/`.

- **BUY:** initial price is calculated below the current market reference; the next standing BUY uses the reconciled completed-BUY VWAP. Quantity is rounded down to the quantity step. Minimum/maximum exchange filters and the pair investment limit are checked. Active BUYs suppress duplicates; an unacknowledged recovery SELL prevents unsafe BUY placement.
- **Trailing BUY:** a separate pure repricing policy decides whether the price threshold is reached. Application workflow refreshes exchange rules and preflights a valid replacement before cancellation; cancellation and fill races are reconciled before replacement.
- **SELL quantity:** sellable inventory is active quantity above exact `keepQuantity`; fee-reserved base quantity is rounded down to the quantity step.
- **SELL price:** recovers full accumulated BUY cost plus `minProfit`, less already-confirmed net SELL proceeds. Quote fee reserve is applied and price is rounded up to the tick.
- **Order type/fee role:** `LIMIT_MAKER` reserves maker fee; ordinary `LIMIT` reserves the higher maker/taker rate. Actual fill commissions remain authoritative.
- **Exchange filters:** minimum filters are checked; max quantity/notional cap the candidate; price filters can block it. Exchange-constrained residual dust is classified with exact quantity/filter evidence and retained only under the completion contract. A price-filter or commission-valuation failure is a block, not dust.
- **Lifecycle/accounting:** confirmed partial fills and commissions are applied exactly once. Existing SELLs are not repriced merely because they partially fill. Cancellation/replacement requires terminal reconciliation and complete canonical fills. Recovery completion requires reconciled terminal fill, all actual commissions, full cost recovery plus minimum profit, and preserved retained inventory.

Focused CG evidence files include `state-predicates.test.js`, `initial-buy-price.test.js`, `sell-fee-rate.test.js`, `recovery-sell-plan.test.js`, `recovery-sell-plan-accounting.test.js`, `recovery-fill-accounting.test.js`, `recovery-ledger.test.js`, `recovery-completion.test.js`, `recovery-completion.dust.test.js`, `strategy.test.js`, and `trailing-buy-repricing.test.js`. The domain test inventory maps the additional application-level engine tests.

## Evidence index

### Conservative source and tests

- [Strategy evaluator](../../src/strategies/coin-grabber/conservative/domain/strategy.js)
- [Order helpers](../../src/strategies/coin-grabber/conservative/domain/state-predicates.js)
- [Initial BUY pricing](../../src/strategies/coin-grabber/conservative/domain/initial-buy-price.js)
- [SELL fee reserve](../../src/strategies/coin-grabber/conservative/domain/sell-fee-rate.js)
- [SELL planner](../../src/strategies/coin-grabber/conservative/domain/recovery-sell-plan.js)
- [Trailing BUY policy](../../src/strategies/coin-grabber/conservative/domain/trailing-buy-repricing.js)
- [Strategy tests](../../src/strategies/coin-grabber/conservative/domain/strategy.test.js)
- [SELL planner tests](../../src/strategies/coin-grabber/conservative/domain/recovery-sell-plan.test.js)
- [SELL planner accounting tests](../../src/strategies/coin-grabber/conservative/domain/recovery-sell-plan-accounting.test.js)
- [Fill accounting tests](../../src/strategies/coin-grabber/conservative/domain/recovery-fill-accounting.test.js)
- [Recovery ledger tests](../../src/strategies/coin-grabber/conservative/domain/recovery-ledger.test.js)
- [Completion tests](../../src/strategies/coin-grabber/conservative/domain/recovery-completion.test.js)
- [Dust completion tests](../../src/strategies/coin-grabber/conservative/domain/recovery-completion.dust.test.js)
- [Trailing BUY tests](../../src/strategies/coin-grabber/conservative/domain/trailing-buy-repricing.test.js)
- [Domain test inventory](./DOMAIN_TEST_INVENTORY.md)

### Runtime boundary

- [Harvester bootstrap](../../src/bootstrap/start-harvester.js) composes the Conservative engine and policy; it does not register LPR.
- [Isolated LPR accounting workflow](../../src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js) is accounting infrastructure, not an LPR trading engine.

### Legacy Position Reducer source and tests

- [BUY evaluator](../../src/strategies/legacy-position-reducer/domain/evaluate-buy-decision.js)
- [Mixed SELL planner](../../src/strategies/legacy-position-reducer/domain/calculate-sell-plan.js)
- [Profitability gates](../../src/strategies/legacy-position-reducer/domain/calculate-profitability.js)
- [Cycle state](../../src/strategies/legacy-position-reducer/domain/cycle-state.js)
- [Lifecycle decisions](../../src/strategies/legacy-position-reducer/domain/lifecycle-decision.js)
- [Global STOP](../../src/strategies/legacy-position-reducer/domain/stop-decision.js)
- [BUY policy tests](../../src/strategies/legacy-position-reducer/domain/evaluate-buy-decision.test.js)
- [SELL planner tests](../../src/strategies/legacy-position-reducer/domain/calculate-sell-plan.test.js)
- [Profitability tests](../../src/strategies/legacy-position-reducer/domain/calculate-profitability.test.js)
- [Legacy position](../../src/strategies/legacy-position-reducer/domain/legacy-position.js) and [tests](../../src/strategies/legacy-position-reducer/domain/legacy-position.test.js)
- [Verified Spot allocation](../../src/strategies/legacy-position-reducer/domain/legacy-spot-allocation.js) and [tests](../../src/strategies/legacy-position-reducer/domain/legacy-spot-allocation.test.js)
- [Mixed fill allocation](../../src/strategies/legacy-position-reducer/domain/mixed-sell-fill-allocation.js) and [tests](../../src/strategies/legacy-position-reducer/domain/mixed-sell-fill-allocation.test.js)
- [Mixed fill accounting](../../src/strategies/legacy-position-reducer/domain/mixed-sell-fill-accounting.js) and [tests](../../src/strategies/legacy-position-reducer/domain/mixed-sell-fill-accounting.test.js)
- [Mixed fill reconciliation](../../src/strategies/legacy-position-reducer/domain/mixed-sell-fill-reconciliation.js) and [tests](../../src/strategies/legacy-position-reducer/domain/mixed-sell-fill-reconciliation.test.js)
- [Cycle-state tests](../../src/strategies/legacy-position-reducer/domain/cycle-state.test.js)
- [Lifecycle state](../../src/strategies/legacy-position-reducer/domain/lifecycle-state.js) and [tests](../../src/strategies/legacy-position-reducer/domain/lifecycle-state.test.js)
- [Lifecycle integration test](../../src/strategies/legacy-position-reducer/domain/recovery-seller-lifecycle.test.js)
- [Lifecycle tests](../../src/strategies/legacy-position-reducer/domain/lifecycle-decision.test.js)
- [STOP tests](../../src/strategies/legacy-position-reducer/domain/stop-decision.test.js)
- [Canonical LPR specification](./legacy-position-reducer-domain-specification.md)
- [LPR implementation roadmap](./legacy-position-reducer-implementation-roadmap.md)
- [merged LPR-3 policy PR #1127](https://github.com/45s/coinzilla/pull/1127)
- [Merged LPR profitability PR #1379](https://github.com/45s/coinzilla/pull/1379)

## 2. LPR implementation compared with CG

| Policy area | CG reference | LPR current implementation | Gap / disposition |
|---|---|---|---|
| BUY price and cadence | Initial and next BUY price, step rounding, order suppression, exchange filters and budget | Uses CG `calculateInitialBuyPrice`, configured tranche size, last completed BUY VWAP, filters, investment limit, order ownership and lifecycle checks | Implemented pure BUY foundation; no runtime integration |
| BUY order lifecycle | Shared engine owns order I/O, cancellations and reconciliation | Explicit WAIT/RECONCILE/BLOCK outcomes; unknown and unowned orders fail closed | Policy foundation implemented; application wiring remains LPR-4 |
| SELL quantity | Fee-aware quantity above retained `keepQuantity`, rounded down | Mixed recovery + authorized legacy quantity, base-fee gross-up and allocation guards | LPR-specific planner implemented; full exchange filter disposition absent |
| SELL economics | One CG recovery target, full cost and `minProfit`, net proceeds accounting | Recovery, legacy and combined targets; planner uses maximum target and explicit fee inputs | LPR-specific economics implemented in merged PR #1379; not an evaluator/order policy |
| SELL order type and fee role | CG has order-type and fee-reserve selection | No LPR SELL policy selects order type or maker/taker fee role | Owner decision required |
| SELL exchange filters | Min/max quantity, notional, price, quantity-step/tick and dust dispositions | Planner receives tick/step but does not evaluate the full SELL filter set or disposition | Owner decision + policy implementation required |
| SELL partial/terminal outcomes | Reconciled continuation/replacement behavior is defined | One SELL lifecycle per LPR cycle; terminal underfill/cancel becomes UNRESOLVED | Resolution policy required; current block is safe but not a completed workflow |
| STOP | CG uses existing pair/order safety gates | Sticky global STOP; WAIT/RECONCILE only while stopped | **SUPERSEDED:** STOP is terminal for the initial LPR runtime; CC-operator exposes read-only status only and has no clear/reset/unpause/resume method. |
| Third-asset fees | CG requires reliable quote valuation and fails closed | Planner accepts explicit quote valuation; accounting remains fail-closed on incomplete valuation | Approved valuation source/timestamp/freshness contract required |
| Accounting and ownership | Canonical fill accounting, Portfolio and RecoveryLedger | LPR legacy/recovery allocation, canonical-fill binding, staged partials, terminal reconciliation and atomic dual projections | Foundation implemented; integration proof remains |
| Same-market concurrency | Shared engine/account reservations | Shared-Portfolio architecture contract exists; LPR not wired | LPR-4 integration and tests required |

## 3. Owner decisions confirmed — 2026-11-18

The strategy owner explicitly resolved three pre-submission SELL policy questions. These are implementation requirements, not remaining blockers:

1. **Profit target:** use only the existing per-pair `minProfit`. Do not add a global setting, percentage, extra threshold or other configuration. Keep the independent recovery, legacy non-loss and combined-cycle gates from PR #1379. Enforce the existing Conservative minimum of `0.01` quote-asset units.
2. **Order type and fee reserve:** `makerPercent === 0` selects `LIMIT_MAKER` and maker fee reserve. A non-zero `makerPercent` selects ordinary `LIMIT` and reserves the higher configured maker/taker percentage. Actual fill commissions remain authoritative.
3. **Exchange filters:** any price/quantity increment, minimum/maximum price, minimum/maximum quantity or minimum/maximum notional violation latches global STOP. Do not adjust, split, increase authorized legacy quantity, retry or classify it as dust.

These rules do not change CG behavior. The LPR evaluator is pure and offline; it does not submit orders or enable LPR.

## 4. Remaining policy boundaries — fail closed

### Post-fill adverse result

A confirmed SELL fill that fails recovery, applicable legacy or combined profitability is still committed exactly once with actual fees. The cycle remains unresolved and global STOP blocks new trading actions. No follow-up SELL, replacement, additional BUY, cycle reset or automatic recovery is authorized.

### Terminal partial, canceled, rejected or expired SELL

The one-SELL-per-cycle rule remains. A terminal underfill/cancel/reject/expiry leaves the cycle unresolved. Preserve order identity, fills and reservations through canonical reconciliation. Do not create a second SELL or a new BUY cycle.

### Third-asset commission valuation

The planner requires an explicit quote-currency value. A missing value is not zero. No valuation source, timestamp or freshness policy has been approved; until one is available and reliable, fail closed before accounting projections or SELL authorization.

### Sticky STOP resolution

**Owner-approved 2026-11-19:** STOP remains sticky and never clears on a market event or process restart. An operator may clear it only after the underlying cause is fixed, all owned exchange orders and canonical fills are authoritatively reconciled, balances have no unresolved discrepancy, and Portfolio/legacy/reservation accounting is verified. The resolution must be durably recorded as an explicit `OPERATOR_ACTION` before the in-memory latch is cleared. Missing evidence or a failed durability barrier leaves STOP active. Implementation and offline tests are tracked in [#1475](https://github.com/45s/coinzilla/issues/1475).

### Trailing BUY behavior

The LPR BUY evaluator currently uses Conservative initial/next tranche pricing but does not invoke trailing repricing. No additional LPR trailing behavior is added without an explicit owner decision.

`minProfit` validation follows the existing Conservative `0.01` quote-asset minimum and remains pair-level. The pure pre-submission evaluator now enforces the confirmed order-type, fee-reserve and exchange-filter STOP decisions; verify on the exact PR head before treating this implementation slice as complete.

## 5. Decisions already settled — do not reopen

The current canonical LPR specification and merged PR #1127 supersede older comments/draft policy. These decisions are not blockers:

- `sellQuantity` is an additive legacy quantity.
- Legacy average cost is derived once from original quote investment / original base quantity and remains fixed.
- Legacy inventory is operator-authorized and separately verified against Spot custody, Portfolio inventory and reservations.
- A smaller remaining authorized legacy quantity may be sold if filters and all profitability gates pass.
- LPR continues recovery-only cycles after legacy inventory is exhausted.
- Dust is bonus inventory only after a fully successful, reconciled cycle; ordinary sellable residual and price/fee failures are not dust.
- One SELL lifecycle per cycle is the current contract; underfill remains unresolved until a policy is approved.
- CG and LPR may run concurrently on the same market; shared reservations/custody protect physical resources.

## 6. Test evidence and remaining test gaps

LPR focused tests exist for legacy basis and quantity, Spot allocation, mixed fill allocation/accounting/reconciliation, independent profitability, SELL-plan economics/precision, BUY evaluation, cycle state, lifecycle decisions and STOP.

CG focused tests exist for price calculation, fee selection, SELL plan/accounting, fill accounting, ledger, completion/dust, strategy behavior and trailing BUY repricing.

**This audit did not run tests.** Test files were inspected and the repository test inventory was reviewed. PR #1379 is merged. GitHub reports its actual current head `3c25aef4d85c10a7059f3fb741650cb4f71ebb22` with 30 successful check runs and one skipped read-only TESTNET integration; the skipped check performed no exchange operation. The PR description's older verification SHA differs from the current head; the audit used the current head's check-run data. This is evidence of CI, not an independent local rerun.

Remaining in-scope acceptance before execution:

- Complete the scoped LPR-5 lifecycle matrix at the production composition boundary: full cycle, partial/terminal outcomes, exact-once reservation/accounting and failure/unknown-order handling.
- Retain explicit same-market and different-market CG/LPR accounting concurrency tests, including strategy-specific Position attribution and one shared Portfolio.
- Verify EARN-held quantity is excluded until a later authoritative Spot snapshot confirms its return; no EARN balance is inferred by the Spot allocator.

Explicitly deferred from initial runtime acceptance: process restart/replay and third-asset commission valuation. STOP is terminal and no operator reset/resume test or capability is required.

## 7. Recommended implementation sequence

1. The owner-approved per-pair `minProfit`, Conservative order-type/fee-reserve and exchange-filter STOP decisions are recorded in the canonical LPR specification and implemented and merged in PR #1127 (`3fde5cdc0b1ed39bffeb5e21a67f44e0f653e8c3`).
2. **Verified on exact PR head `96315757e74a4851770716b04d8dae5cf9580ece`:** 13/13 focused LPR evaluator tests and 2,101/2,101 full Harvester tests, full workspace Unit Tests, Test Coverage, strict changed-file ESLint, workspace JavaScript quality/syntax, actionlint, Utils tests and dependency audit passed. The optional External Documentation Links workflow was still running at merge and is not claimed as passed. Coverage includes all profitability gates, min/max filters, missing required filters, missing third-asset valuation, unsupported order types and one-SELL-per-cycle behavior.
3. Keep post-fill adverse results and terminal partial/canceled/rejected/expired SELLs fail-closed with terminal STOP. Third-asset valuation is deferred; CC-operator cannot clear or resume STOP. Do not add automatic recovery or a second SELL.
4. Historical handoff note superseded by PR #1515: LPR-4 and LPR-5 offline acceptance are complete. LPR is disabled by default in configuration; preserve CG behavior.

## 8. Current disposition

- CG remains the reference and its behavior must not change as part of LPR policy work.
- LPR accounting, BUY policy, independent profitability gates and the owner-approved pre-submission SELL evaluator are implemented and verified on PR head `96315757e74a4851770716b04d8dae5cf9580ece`, merged as `3fde5cdc0b1ed39bffeb5e21a67f44e0f653e8c3`.
- Owner-approved `minProfit`, order type/fee reserve and exchange-filter STOP decisions are no longer blockers.
- Post-fill adverse outcomes and terminal partial/canceled/rejected/expired SELLs remain fail-closed with terminal STOP. Third-asset valuation is deferred. CC-operator has read-only STOP visibility and no reset/resume capability. LPR-4 and scoped LPR-5 offline acceptance are complete in PR #1515; exact-head required CI is the final merge check.
- This follow-up implementation used offline tests only. The read-only Binance TESTNET integration workflow was skipped. No TESTNET/LIVE exchange operation or order was performed.

## 9. Blocker clarification and implementation handoff

Three SELL-policy decisions were confirmed by the strategy owner on 2026-11-18 and are implemented in merged PR #1127: per-pair `minProfit` only, Conservative-compatible order type/fee reserve, and sticky STOP on exchange-filter violations. The earlier 2026-11-19 manual STOP reset direction was superseded by the terminal STOP contract confirmed for PR #1515.

The remaining cases are deliberately fail-closed rather than assigned speculative defaults: adverse post-fill results and terminal underfill/cancel/reject/expiry latch terminal STOP. Third-asset valuation is deferred. CC-operator cannot reset/resume STOP. Trailing-BUY repricing remains unchanged and outside this SELL-policy slice.

### Implementation handoff

Continue with the exact-head verification and remaining LPR-3 fail-closed regression cases. Read the mandatory repository and Harvester documents first; use CG as the behavioral reference, but do not change CG. Historical handoff superseded: LPR-3 policy, LPR-4 shared-engine integration and scoped LPR-5 offline lifecycle proof are complete. LPR was disabled at that earlier checkpoint; current configuration enables LPR and per-market `tradingEnvironment` controls eligibility. No TESTNET/LIVE orders or exchange actions are authorized by this audit or handoff.

## 10. Post-audit implementation update — 2026-11-18

This dated addendum supersedes the pre-merge handoff in §9; it does not rewrite the original source-audit baseline or historical findings.

- The owner-approved pure pre-submission SELL evaluator was merged in PR #1127 as `3fde5cdc0b1ed39bffeb5e21a67f44e0f653e8c3`. The evaluator implements the existing per-pair `minProfit` and 0.01 quote-asset floor, Conservative-compatible order type/fee reserve, supported min/max exchange-filter validation, and sticky STOP for missing required inputs, planning failures or filter violations.
- Exact implementation head `96315757e74a4851770716b04d8dae5cf9580ece` passed 13/13 focused evaluator tests, 2,101/2,101 Harvester tests, workspace Unit Tests and Test Coverage, strict ESLint, JavaScript quality/syntax, actionlint, Utils tests and dependency audit. The read-only Binance TESTNET integration was skipped; no exchange operations were performed.
- **LPR-3 pure policy and LPR-4 shared Trading Engine runtime composition are complete.** The runtime acceptance gate is open after scoped LPR-5 offline lifecycle/concurrency/failure proof. LPR was disabled at that historical checkpoint; current configuration enables LPR and per-market `tradingEnvironment` controls eligibility. Exact-head required CI was the final merge check for that implementation.
- Restart/replay and third-asset commission valuation are deferred. STOP is terminal; CC-operator can inspect authorized status but cannot clear, reset, unpause or resume it.
- LPR was disabled at that historical checkpoint; current configuration enables LPR. No TESTNET/LIVE order or exchange action is authorized by this historical audit.

## 11. Current implementation status — PR #1515 (2026-11-20)

- Production LPR runtime dispatch is composed through the existing serialized Trading Engine and shared account runtime.
- BUY/SELL submission uses the engine-owned submitter and account-wide quote/base commitment allocator; missing or contradictory allocation evidence latches durable global STOP.
- Terminal LPR SELL fill history is reconciled before atomic recovery/legacy accounting commits; the sole-cycle reservation is released only after successful commit.
- STOP is terminal. CC-operator exposes read-only status only; it cannot clear, reset, unpause or resume STOP.
- Offline tests cover policy gates, Spot-only custody, manual EARN return only after authoritative Spot balance confirmation, multi-cycle fixed legacy basis, unknown submission, terminal underfill, exact-once accounting and same-/different-market CG/LPR accounting concurrency.
- Remaining in-scope work is the complete LPR-5 production-composition lifecycle/partial-terminal/failure matrix. Restart/replay and third-asset commission valuation are explicitly deferred.
- LEGACY_POSITION_REDUCER_RUNTIME_ACCEPTANCE_COMPLETE is true; LPR was disabled at that historical checkpoint and is enabled by current configuration. No TESTNET/LIVE exchange operations were performed.

## PR #2105 lifecycle addendum — 2026-12-09

The historical per-cycle SELL restriction and earlier “LPR non-executable” statements below are superseded by PR #1515 and the current in-process runtime. PR #2105 implements the owner-approved one-active-SELL-per-Position lifecycle: every confirmed BUY fill recalculates the target; an unchanged SELL is retained; a changed target cancels and reconciles the exact owned SELL before replacement. An UNKNOWN local SELL or a stale cancellation response is resolved only through an identity-checked canonical broker lookup by broker order ID or original client order ID. Only an authoritative OPEN/PARTIALLY_FILLED result may be canceled; terminal fills and commissions are reconciled before releasing the active slot. Missing, stale, mismatched or unresolved lookup results retain the safety halt and reservation. Canonical lookup is scoped to LPR; CG behavior is unchanged. The same implementation now derives a valid hypothetical accumulating cycle for pure SELL-plan preview without mutating the persisted cycle; merges event and last-runtime price maps; and durably latches LPR STOP while preserving the active SELL and original BUY whenever no eligible replacement exists. A failed durable SELL-intent write before registration latches account STOP but creates no active UNKNOWN order and makes no broker call. The STOP port is wired through the user-data transition. PR #2105 remains under exact-head CI verification; this addendum is not a test-pass or exchange-acceptance claim.
