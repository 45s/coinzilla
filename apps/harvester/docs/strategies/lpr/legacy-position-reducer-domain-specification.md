---
title: Legacy Position Reducer Domain Specification
status: draft
type: domain-specification
owner: harvester
created: 2026-11-14
---

# Legacy Position Reducer (LPR) — Domain Specification

## Canonical strategy identity and order terminology

- **LPR / Legacy Position Reducer is the sole canonical strategy identity.**
- **Recovery Seller** is a deprecated historical name and identifier for LPR. It is not, and must never be modeled as, a separate strategy.
- **Recovery SELL** (RECOVERY_SELL) is an order purpose, not a strategy. Conservative, Aggressive, and LPR may each produce recovery SELL orders; ownership always identifies the actual producing strategy.
- Current runtime decisions, ownership metadata, logs, telemetry, and new persisted records use canonical strategy IDs. Historical RS, RS_recoverySeller, recovery-seller, and historical STOP producer identifiers are normalized only at explicit compatibility boundaries.
- A compatibility alias must never change the owner of an order or allow one strategy to submit another strategy's order.
- Durable submission intent and terminal outcome evidence are mandatory lifecycle barriers. Deferral diagnostics are best-effort: they must preserve the human-readable REASON in ordinary logs and must not introduce an additional blocking Journal flush or prevent the required safety pause after an uncommitted intent.

## Submission ownership, durable intent and REASON contract

- LPR BUY fills are accounted to the canonical LPR Position and cycle before the LPR recovery SELL planner evaluates the owned inventory. The resulting recovery SELL retains the same LPR Position/cycle identity through reservation, durable submission intent, broker acknowledgement, fill reconciliation and cycle completion.
- The order purpose is `RECOVERY_SELL`; the strategy owner is `legacy-position-reducer`. The purpose alone never establishes ownership. The shared submission validator dispatches by canonical strategy ID to the LPR, Conservative or Aggressive public validator. Conservative recovery SELLs remain Conservative-owned; Aggressive orders retain their originating Position/inventory-lot identity.
- Submission order is: validate canonical order and ownership → register the exact pending identity → commit and verify the durable submission intent → recheck submission/safety gates → call the broker → durably record the broker outcome → reconcile fills/accounting. Invalid ownership is terminal validation failure and must be rejected before the durable intent or broker call.
- Failure classes remain distinct: validation failure is deterministic and is not retried; definite persistence failure may be retried only when the store proves the append did not commit and the lifecycle still retains the same idempotent client identity; uncertain persistence commit remains unresolved and must be reconciled before retry; definite broker rejection is handled only after its durable outcome and exact reservation cleanup; confirmed acknowledgement advances the order lifecycle; unknown broker outcome retains the original client-order identity/ownership and must never trigger blind duplicate submission.
- Validation classification is owned exclusively by the submission-intent validation boundary. A native `TypeError` returned or thrown by the Operational State Store append is a persistence failure, not a validation failure; never classify by `instanceof TypeError`. Wrap the append failure once in an owner-specific `SystemCustomError`, preserve the exact native error as `cause`, and keep the original client-order identity. The LPR intent-persistence P0 HSR scenario injects a retry-safe `DURABLE_FACTS_APPEND_FAILED`, proves one append attempt with no automatic retry, no reservation, no broker call and a durable account STOP with a human-readable `REASON: `.
- A durable intent is a prerequisite, not evidence that the broker accepted the order. A durable outcome failure after broker placement is not a broker rejection and must not release the order identity or permit a duplicate.
- Every meaningful strategy decision and execution outcome emits a human-readable `REASON`, including BUY/SELL eligibility, order creation, recovery SELL quantity/price calculation, ownership/inventory checks, submission, deferral, rejection, retry, pause/resume, cancellation/replacement, reconciliation and no-action outcomes. The explanation states the decision, actual predicate/condition, materially relevant values and thresholds, and the blocker where an action is skipped. A reason code without an explanation is insufficient. Structured diagnostic details and terminal logs carry the same explanation without inventing values or duplicating contradictory reasons.

**Status: DRAFT domain contract —** LPR-3 pure policy and LPR-4 shared-engine runtime composition are implemented in PR #1515, including production dispatch, engine-owned order submission, account-wide quote/base authorization, terminal mixed-SELL reconciliation and durable STOP composition. `LEGACY_POSITION_REDUCER_RUNTIME_ACCEPTANCE_COMPLETE` is `true` after scoped LPR-5 offline lifecycle/concurrency/failure acceptance. PR #1696 completes legacy single-provider routing, LPR-only startup and the deduplicated CG/LPR market-data union. LPR is enabled by default through `LEGACY_POSITION_REDUCER_CONFIG.enabled = true`. LINEAUSDT is enabled with `tradingEnvironment: TESTNET`; the shared per-market selector excludes it from LIVE. A separately approved bounded TESTNET session is still required before exchange operations. Restart/replay and third-asset commission valuation are deferred from this initial runtime acceptance.

**Authority:** This draft becomes the canonical LPR contract after formal acceptance. Until then it records the agreed direction, hard safety invariants, accounting boundaries, and remaining implementation requirements. It does not amend the [Conservative Domain Specification](../conservative/conservative-domain-specification.md).

**Implementation status:** LPR-2b accounting, LPR-3 pure policy and LPR-4 runtime composition are implemented. PR #1515 wires the production evaluator and dispatch into the shared Trading Engine, routes BUY/SELL intents through the engine-owned submitter, authorizes account-wide quote/base commitments, stages streamed LPR SELL fills, and commits complete terminal mixed-SELL accounting before releasing the active-SELL reservation. Confirmed fills remain accounted even when profitability is ineligible. Missing/contradictory authorization, unknown submission outcomes, incomplete terminal history and unmodeled failures latch durable global STOP. PR #2105 corrects the previous one-SELL-per-cycle restriction: LPR now permits one active SELL per Position and recalculates it after each confirmed BUY fill. PR #2105 merged into develop at `f26d228aeb1254d6acc3c4d04a8a3330ffb69655`; the single-active-SELL repricing contract is part of the current baseline. LPR is enabled by default and each market remains environment-scoped; this specification authorizes no TESTNET/LIVE exchange operations. Restart/replay and third-asset commission valuation are deferred.

The phased implementation plan is maintained in the [Legacy Position Reducer Implementation Roadmap](../../archive/plans/legacy-position-reducer-implementation-roadmap.md).

## 1. Purpose and vocabulary

Legacy Position Reducer is an independent strategy intended to reduce an explicitly authorized pre-existing spot position through repeated recovery cycles. Each conceptual cycle acquires a new recovery tranche, then sells that tranche together with a configured quantity of legacy inventory when all approved profitability and safety gates pass.

- **Recovery inventory:** net base quantity acquired by BUY fills attributed to the current LPR cycle.
- **Legacy inventory:** pre-existing base quantity explicitly authorized for LPR liquidation before that cycle. It is not created by that cycle's BUY fills.
- **Cycle SELL:** SELL execution(s) intended to dispose of recovery inventory and an additional legacy quantity, subject to the final approved quantity and profitability rules.
- **sellQuantity:** configured per-pair base-asset quantity of legacy inventory added to the recovery tranche in each cycle SELL. It is an additive legacy slice, not the total SELL quantity, not a maximum cap, and not CG's retained `keepQuantity`. The conceptual SELL target is the cycle's actual net recovery quantity plus `sellQuantity`.

Illustrative examples only; these are not approved trading defaults:

| Market | New BUY tranche | sellQuantity | Conceptual combined SELL |
|---|---:|---:|---:|
| DOGEUSDT | 400 DOGE | 1 DOGE | 401 DOGE |
| ZROUSDT | 10 ZRO | 0.01 ZRO | 10.01 ZRO |
| LINKUSDT | 2 LINK | 0.01 LINK | 2.01 LINK |

No independent fixed 1% market-rise wait is required merely to release the configured legacy quantity. This does not relax the requirement that every SELL satisfy all approved profitability gates.

## 2. Authority and responsibility boundaries

- LPR owns strategy decisions, cycle attribution, legacy authorization state, and LPR-specific risk policy.
- The shared Harvester Trading Engine owns serialized evaluation, order submission/cancellation, broker interaction, order identity, reservations, reconciliation, and execution safety.
- The broker adapter supplies canonical orders, canonical fills, actual commission facts, and current exchange filters. LPR domain code must not import Binance SDK types or raw exchange messages.
- The shared Portfolio is the authoritative actual-accounting aggregate, but it is not limited to one Position per market. It may contain multiple independent Positions for the same market, including Positions owned by different strategies. LPR must not create duplicate representations of the same strategy Position or mutate Portfolio outside established fill/accounting workflows.
- Actual holdings change only from confirmed canonical fills. A price, order intent, acknowledgement, cancellation request, or operator authorization is not an execution.
- LPR is independent of CG_coinGrabber. It must not change Conservative behavior or its canonical specification.

### 2.1 Global fail-closed rule — owner-approved

**STOP blocks additional BUY spending only.** STOP is a durable safety latch, not a blanket prohibition on recovering already-owned inventory.

If any input, state transition, exchange response, order outcome, fill, commission, balance, reservation, accounting result, or other observed condition is missing, contradictory, unexpected, or not covered by the approved domain contract, LPR must:

1. **Block additional investment.** Do not submit a new BUY or any other action that spends additional quote funds while STOP is active.
2. **Preserve facts and commitments.** Do not erase or reverse confirmed fills, actual commissions, accounting, order ownership, inventory, or reservations. Apply every confirmed canonical fill exactly once using actual exchange facts.
3. **Continue existing-order safety work.** Reconcile already-submitted orders and account for subsequent confirmed fills and commissions. Unknown order outcomes retain their original identity and reservations; never blindly resubmit.
4. **Allow an independently valid recovery SELL or a safe recalculation/replacement of the Position's single active recovery SELL.** STOP does not itself block a recovery SELL of already-owned inventory when the Position has no active SELL, or an existing SELL has been authoritatively canceled and reconciled for recalculation and every independent SELL safety, custody, ownership, exchange-filter and profitability gate passes. STOP does not block a required SELL recalculation/replacement for already-owned inventory; it never permits overlapping active SELL orders or a speculative retry.
5. **Make the stop visible and durable.** Return a deterministic BLOCK decision with a stable reason code and enough context for operator review. Preserve the first STOP evidence until an authorized administrator resolves it through the evidence-backed durable resolution use case.
6. **Require explicit administrator resolution.** The cause must be fixed; authoritative order/fill/balance reconciliation must be complete; Portfolio, legacy and reservation accounting must be verified; and the durable resolution fact must be acknowledged. Unauthorized resolution is rejected. Automatic clear, self-resume and implicit resume are forbidden.

This rule does **not** mean abandoning, cancelling, replacing, or ignoring an already-submitted order. Existing orders remain owned and must be reconciled; actual fills and fees continue to be accounted. A recovery SELL or its recalculated replacement is allowed only under the independent safety gates above; STOP does not waive any other trading rule.

Examples include: a SELL realizes less profit than planned; an order response has an unknown status; actual fees cannot be valued; available Spot quantity disagrees with the verified allocation; a fill cannot be attributed unambiguously; a reservation or accounting projection conflicts; or a state transition occurs that the approved lifecycle does not define. Such evidence latches STOP and blocks further BUY spending. An otherwise-valid recovery SELL or required recalculated replacement may proceed only when no other SELL is active and its independent gates pass.
### 2.2 Deterministic lifecycle outcomes and transitions

Every LPR policy evaluation returns exactly one of these outcomes:

| Outcome | Meaning | Required order facts |
|---|---|---|
| `SUBMIT` | One eligible new order intent may be handed to the shared Trading Engine. It is not proof of broker acceptance or execution. | No existing order identity is attached. |
| `WAIT` | An acknowledged, known active order remains untouched until its next authoritative update. No duplicate submission, replacement, or retry is implied. | Both `clientOrderId` and `brokerOrderId` are required. |
| `BLOCK` | The current evaluation does not permit a new trading action. Known policy limits may produce a non-STOP BLOCK; unexpected or unsupported conditions must use the global STOP reason and latch STOP. | No order identity is required unless the blocked condition concerns an existing order. |
| `RECONCILE` | Only non-trading reconciliation of an already-submitted order may proceed because its authoritative outcome is not yet known. The original reservation and ownership remain intact; blind resubmission is forbidden. | The original `clientOrderId` is required; `brokerOrderId` is included when known. |

The valid transitions below apply to one **order lifecycle**, not to the whole recovery cycle:

| Previous outcome for this order | Allowed next outcomes |
|---|---|
| No previous decision (new order-intent context) | `SUBMIT`, `WAIT`, `BLOCK`, `RECONCILE` |
| `SUBMIT` | `WAIT`, `RECONCILE`, `BLOCK` |
| `WAIT` | `WAIT`, `RECONCILE`, `BLOCK` |
| `RECONCILE` | `RECONCILE`, `WAIT`, `BLOCK` |
| `BLOCK` | `BLOCK`, `WAIT`, `RECONCILE` |

A direct second `SUBMIT` within the same order lifecycle is forbidden. A BUY may remain OPEN/PARTIALLY_FILLED while the Position's one active recovery SELL protects currently confirmed sellable inventory. After every confirmed BUY fill, recalculate the required SELL quantity from exact net inventory, actual SELL fills/fees, legacy allocation, reservations and current broker filters. If the required quantity changes, cancel and reconcile the existing SELL before submitting its recalculated replacement. A cancellation is not complete until authoritative terminal status and all racing fills/commissions are reconciled. At no point may two SELL orders be active for the Position. A terminal CANCELED/REJECTED/EXPIRED SELL releases the active slot only after complete reconciliation; the same cycle may submit a new SELL if confirmed unsold inventory still requires coverage and every independent gate passes.

When global STOP is latched, new BUY `SUBMIT` outcomes and any action that spends additional quote funds are blocked. An otherwise-valid recovery SELL `SUBMIT` or recalculated replacement may proceed only when no other SELL is active for the Position and every independent SELL safety gate passes. Valid `WAIT` and `RECONCILE` outcomes continue for existing orders. STOP does not authorize overlapping active SELLs or a speculative retry; it does permit a required recalculated replacement after the prior SELL is authoritatively canceled and reconciled. The first STOP evidence remains authoritative until an authorized administrator explicitly resolves the blocker through the evidence-backed durable resolution use case. Resolution requires the cause to be fixed, authoritative order/fill/balance reconciliation to be complete, Portfolio/legacy/reservation accounting to be verified, and the durable resolution fact to be acknowledged. Automatic clear and self-resume are forbidden.

An unknown submission result or unmodeled exchange status therefore produces both a sticky global STOP state and a `RECONCILE` outcome for the existing order. This keeps permission to trade distinct from permission to perform non-trading reconciliation.

### 2.3 Recovery-cycle state and the one-active-SELL invariant

The four lifecycle outcomes above describe one order lifecycle. Recovery-cycle state separately controls how many orders may belong to one cycle:

- A new cycle starts in `ACCUMULATING` with a stable `cycleId` and its recovery `positionId`. It may contain multiple sequential BUY tranches. A later BUY tranche is a new order lifecycle and is allowed only after the preceding BUY is terminal and its canonical fills, commissions, commitment and accounting effects are reconciled. A subsequent cycle may retain the same recovery Position or use a newly preallocated Position identity.
- Every LPR-owned active order must have matching `strategyId`, `positionId`, `cycleId`, and purpose in `OrderOwnership`; the order and recovery Position identities must match the cycle snapshot. Before any SELL broker I/O, the cycle records the active SELL identity and moves to `SELL_SUBMITTED`. At most one SELL may be active for the Position. A confirmed BUY fill that changes required coverage triggers cancellation/reconciliation of the current SELL and then a recalculated replacement; the BUY itself remains active.
- An unknown SELL submission/acknowledgement or cancellation moves the cycle to `RECONCILIATION_REQUIRED`, latches global STOP, and retains the original client identity, ownership and reservation. When a broker order ID is known, resolve the order with an identity-checked `getCanonicalOrder({ symbol, orderId })`; when it is not known, use `getCanonicalOrder({ symbol, clientOrderId })`. Apply the canonical result to the same registry entry. Cancel only an authoritatively OPEN/PARTIALLY_FILLED SELL; reconcile terminal fills/fees before releasing its active slot. A missing, stale, mismatched or still-UNKNOWN result remains fail-closed; never submit a speculative replacement.
- A broker-confirmed definite pre-acceptance exchange-filter rejection on an LPR SELL (`DEFINITE_EXCHANGE_FILTER_REJECTED`) is distinct from an unknown/unclassified submission and from a broker-acknowledged order that later reaches terminal `REJECTED`. After the durable submission outcome is `REJECTED`, the exact never-accepted `PENDING` SELL and its matching unacknowledged SELL-cycle reservation are removed atomically, and the cycle returns to `ACCUMULATING`. A later eligible evaluation may create a fresh SELL with a new `clientOrderId`; it must preserve the independently calculated profitable floor and all ownership, balance, filter and submission gates. If identity/reservation cleanup or the definite-rejection filter refresh fails, retain fail-closed behavior. A definite LPR BUY filter rejection remains on the existing STOP path. Unknown/unclassified outcomes and acknowledged terminal orders continue through their existing reconciliation contracts.
- Canonical identity/status lookup alone does not prove active SELL coverage. Before preserving an UNKNOWN SELL as the Position's sole active SELL, collect complete canonical order history and fill history. Verify broker/client identity, market, side, cumulative executed quantity, and durable Journal fill-ID parity; apply missing fills idempotently to Portfolio/ledger and the order registry. Only a fully reconciled OPEN or PARTIALLY_FILLED order may remain active coverage. If canonical history is terminal, hand it to terminal-fill, fee, reservation, and mixed-SELL reconciliation rather than treating it as active.
- Missing canonical history/fill capability, incomplete pagination, execution lag, quantity mismatch, duplicate/conflicting fill identity, missing ownership, or unresolved terminal state must fail closed and pause the market. Never cancel/replace the active SELL, accept unverified coverage, or release the cycle reservation from an incomplete response.
- A cycle becomes `CLOSED` only when its final required SELL is `FILLED`, all canonical fills/commissions/reservations and both accounting projections are fully reconciled, and both recovery and combined-cycle profitability gates pass; legacy allocation P&L remains separately reported.
- A terminal `CANCELED`, `REJECTED`, or `EXPIRED` SELL (including one with partial execution) releases the active SELL slot only after complete fill/fee reconciliation and atomic accounting commit. The same cycle returns to `ACCUMULATING` so the remaining unsold inventory can be recalculated; it does not create a new cycle identity.
- A `FILLED` SELL whose actual recovery or combined-cycle profitability gate fails also leaves the cycle `UNRESOLVED`; a legacy allocation loss alone does not fail the cycle when both required gates pass. The post-fill adverse-result recovery policy remains unresolved (Question 4); do not invent a follow-up SELL, another BUY, or an automatic recovery action.
- A new cycle with a distinct stable cycle ID may be created only from a `CLOSED` prior cycle. Its Position identity is retained unless a new Position has been explicitly preallocated. Creating a new cycle never clears the global sticky STOP latch.

The pure BUY evaluator requires an explicit cycle-state snapshot containing both `cycleId` and `positionId`. It blocks new BUYs for `CLOSED` and `UNRESOLVED` cycles, waits/reconciles the recorded active SELL while it is active or unknown; a concurrent same-cycle BUY may remain open, and fails closed if an active order has missing/mismatched `OrderOwnership` or the cycle records a SELL without authoritative order evidence. It also requires explicit operator-stop, market-pause and reconciliation-readiness flags. These are policy decisions only; shared account balance and aggregate reservations remain the Trading Engine allocator's responsibility.

Canonical fill processing, terminal reconciliation, reservation conservation and exact-once accounting must continue while global STOP is active. STOP blocks additional BUY spending only; it must never block an otherwise-valid recovery SELL recalculation/replacement for already-owned inventory or discard/suppress facts about already-submitted orders or confirmed executions.

## 3. Legacy inventory and authorization

Legacy inventory is a specifically identified quantity of a market's base asset that existed before LPR was authorized to manage it. It must not be inferred from an exchange free balance, Portfolio total/free quantity, manual/external order, prior process state, or unowned execution.

Hard invariants:

1. Without explicit authorization, LPR-authorized legacy quantity is zero.
2. Authorization is market-scoped and denominated in the canonical base asset.
3. LPR never silently adopts the whole wallet balance or an external/manual order.
4. Authorized quantity must be bounded by independently verified, unreserved, actually available base inventory before submission.
5. Authorization cannot override profitability, exchange filters, reservations, risk limits, or reconciliation gates.
6. Revoking/reducing authorization cannot erase fills, reverse accounting, or pretend a submitted order did not exist.

**Configured legacy position and average cost (agreed direction):**

The operator supplies the original aggregate quote investment and the corresponding original base quantity. LPR calculates the average historical acquisition cost; the operator does not need to calculate or enter an average price.

Example for ZROUSDT:

- `legacyPosition.invested = 100` USDT
- `legacyPosition.quantity = 50` ZRO
- LPR-calculated average historical cost = `100 / 50 = 2` USDT per ZRO.
- `sellQuantity = 0.01` ZRO per successfully completed cycle.

The names above now define the LPR-4 runtime configuration shape: `apps/harvester/legacy-position-reducer.js` exports the operator-maintained `legacyPositionReducerPairs` map, imported through the single application-wide `appConfig`. LPR is enabled by default in `config/strategies/legacy-position-reducer.js`; each pair's `tradingEnvironment` controls TESTNET/LIVE eligibility. Each enabled pair requires `legacyPosition.invested`, `legacyPosition.quantity`, `sellQuantity`, `orderQuantity`, `minProfit`, `priceStepPercent`, `fees.makerRate` and `fees.takerRate` fractional decimal-string settings, an explicit trading environment and an explicit volatility-protection flag. Exchange precision is resolved from the shared token specification registry. This configuration authorizes a logical legacy basis only; Spot custody and sellable quantity still require authoritative runtime verification. The existing recovery-tranche `investmentLimit` setting is separate and must not be confused with the legacy position's historical `invested` amount. The configured legacy invested amount and original quantity establish the aggregate historical basis; they do not assert that the full quantity is currently in the Spot wallet.

**Spot custody is separate from logical legacy ownership and cost basis.** The operator may keep only 0.5 ZRO in Spot to support 50 cycles of 0.01 ZRO legacy releases and hold/transfer the remaining 49.5 ZRO to EARN. LPR retains the configured logical legacy position and its $2 average cost basis; it must not infer that only 0.5 ZRO was originally acquired merely because that is the amount currently in Spot. Conversely, EARN-held quantity is not Spot-available inventory and must never be counted as immediately sellable or used to satisfy an exchange order's balance check. Each cycle may consume only the configured legacy slice that is actually available and unreserved in Spot, alongside its recovery inventory. Further cycles requiring legacy quantity must wait until the required quantity is again available in Spot (for example, after the operator redeems/transfers it from EARN).

The original configured quantity and invested amount establish one fixed original average cost; remaining logical legacy quantity, Spot-available quantity, EARN/externally held quantity, and active reservations are distinct facts. A transfer between Spot and EARN changes custody/availability, not historical cost basis or the original acquisition quantity. LPR must not assume EARN balances are observable through the Spot broker or silently claim custody of them.

**Decision recorded — authorization model: explicit operator authorization (Question 1, accepted).**

LPR must not infer authorization from a wallet balance, Portfolio quantity, deposit, manual/external order, or historical process state. The operator must explicitly authorize the market's pre-existing legacy position before LPR may manage any legacy quantity. The configured original quote investment and original base quantity are historical-basis inputs; they do not by themselves establish Spot custody or immediately sellable quantity. Authorization is permission, not proof of custody, Portfolio accounting, or available balance. Actual Spot availability and reservations must be independently verified before each SELL. EARN/off-Spot inventory remains unavailable for Spot execution until returned and authoritatively reconciled. No authorization may bypass profitability, exchange filters, risk limits, or reconciliation gates.

**Decision recorded — legacy evidence/configuration (Question 2, accepted):** the operator will declare the legacy position directly in configuration by supplying its original aggregate quote investment and original base quantity. No exchange trade-history import or other historical proof is required. These configured values are the operator's declared historical basis, not proof of current ownership, Spot custody, Portfolio quantity, or sellable balance. Current Spot availability and reservations must still be independently verified before execution.

**Agreed configuration/authorization workflow:** the operator manually enters the legacy position's original quote investment and original base quantity in the LPR configuration before starting the application. This explicit configuration is the operator's authorization; LPR does not need an exchange trade-history import, a runtime authorization UI, or a separate approval step. The configuration is loaded at application startup. These values establish declared historical basis and authorization only—not proof of current Spot custody, Portfolio quantity, or sellable balance. Current Spot availability and reservations must still be authoritatively verified before every SELL. Invalid/missing configuration must fail closed. Advanced runtime authorization editing, revocation workflows, expiry, and durable authorization lifecycle are deferred under FITDIB; do not invent them for the first implementation.

## 4. Attribution and shared Portfolio accounting

### 4.1 Non-negotiable accounting invariants

Harvester has one shared Portfolio per account, with support for multiple independent Positions per market. A Position is an independently owned accounting/lifecycle unit (for example, a strategy-owned position or separately tracked acquisition exposure), not a wallet or custody balance. Portfolio.applyFill applies each canonical fill exactly once to the Position identified by canonical order ownership and the application's attribution rules. updateTradingAccounting currently coordinates the Portfolio and Conservative RecoveryLedger projections; LPR integration must preserve CG behavior while adding an explicit LPR attribution/Position workflow. Position quantities, quote cash flow, and spent basis are fill-driven. Applied-fill IDs and fingerprints prevent duplicate or conflicting executions.

LPR must preserve these facts:

- Multiple independent Positions may exist for the same market. Each Position has a stable caller-assigned `positionId`, canonical `marketId`, and explicit `strategyId` owner; a strategy may own more than one Position when its domain requires it.
- Every canonical fill changes actual Portfolio accounting exactly once, using actual execution and commission facts, and is attributed to the one `positionId`/`strategyId` resolved from its originating order ownership.
- LPR-owned Positions and attribution are part of the shared Portfolio accounting model; they do not create a second wallet, duplicate custody, or double-apply Portfolio accounting.
- LPR attribution references the same canonical market/order/fill identities used by shared broker and Portfolio workflows.
- Portfolio and LPR attribution commit as one logical accounting transition. If either rejects a fill or identity, neither projection advances.
- Identical duplicate fills for the same Position owner are no-ops; changed execution facts or a different `positionId`/`strategyId` under the same canonical fill ID fail closed.
- No synthetic BUY Fill may be fabricated to seed legacy inventory or represent operator authorization.

### 4.2 Required attribution facts

The LPR attribution projection must distinguish:

- authorized legacy quantity and its approved historical cost-basis evidence;
- recovery BUY quantity and quote cost attributed to each cycle;
- actual base, quote, and third-asset commissions for each canonical fill;
- recovery and legacy quantities consumed by confirmed SELL fills;
- active order reservations and unresolved/unknown order quantities;
- remaining authorized legacy quantity and unresolved residuals; the original legacy average cost remains fixed.

It must reference canonical Fill IDs and retain fill-facts fingerprints. A single execution must never be represented as two Portfolio fills.

### 4.3 Opening-inventory accounting boundary — implemented

The operator-declared legacy position remains separate from the shared Portfolio's fill-derived inventory. LPR does not seed configured legacy quantity into Portfolio and does not infer custody from EARN, external trades, or an unverified wallet balance.

The LPR-2b implementation now provides the safe boundary:

- **Verified Spot allocation — PR #1152:** derive additional authorized legacy Spot quantity from the authoritative account total minus all Portfolio Positions for the canonical base asset, capped by the remaining operator authorization. Missing balances and Portfolio custody shortfalls fail closed.
- **Canonical allocation and terminal reconciliation — PRs #1153 and #1203:** bind recovery/legacy splits and commission/proceeds allocation to registered order ownership and canonical Fill identity; stage partial fills and reconcile the complete terminal order history before applying the cycle transition.
- **Atomic shared accounting — PR #1212:** apply the recovery Position share and legacy quantity/P&L share as one immutable transition, and include externally tracked base quantity and signed legacy quote cash flow in snapshot-relative shared allocation.
- **Application commit and reservation release — PR #1276:** stage the terminal OrderRegistry update, commit both accounting projections and separate allocation-level profitability results, then publish the new registry. If reconciliation or either projection fails, the prior Portfolio, legacy state and active SELL reservation remain unchanged.

The verified base-quantity and quote-cash-flow providers are exposed for account-snapshot composition but remain empty by default. This completes the LPR-2b accounting boundary without synthetic fills, Portfolio seeding, duplicated custody, or inferred EARN inventory. PR #1476 registers the accounting workflow in bootstrap/shared provider-account state; it still cannot submit or manage LPR orders.

### 4.4 Implemented accounting boundary and remaining runtime boundary

LPR-2b implements the application-owned allocation boundary without changing the exchange-neutral `Fill` contract or pretending that configured legacy quantity is already in Spot.

1. **Order ownership:** retain immutable Harvester-owned metadata beside the canonical order, keyed by its registered `clientOrderId` and attached `brokerOrderId`. It identifies the originating `strategyId`, `positionId`, and LPR cycle/purpose. Do not add these fields to `CanonicalOrder` or `Fill`; do not infer ownership from symbol, side, or a reserved client-ID prefix alone.
2. **Verified Spot allocation:** derive the amount available to LPR legacy from the authoritative account snapshot for the canonical base asset, after accounting for every existing Portfolio Position and all account-wide active/in-flight SELL reservations. Cap this by the operator-authorized remaining legacy quantity. A configured legacy quantity, an EARN balance, an unrelated wallet balance, or a stale/unavailable snapshot is never evidence of Spot availability.
3. **Separate SELL allocation:** create immutable Harvester application metadata referencing the original canonical `fill.id` and the resolved order-ownership record. It carries the exact recovery and legacy gross quantities and the allocation of actual base, quote, and third-asset commission/proceeds facts. Its allocations must sum exactly to the canonical Fill facts; it must not construct or persist two synthetic broker Fills.

4. **Single shared custody debit:** the account-level Spot allocation records the full actual base debit (executed base plus actual base commission) once. The Portfolio recovery Position receives only its explicitly allocated recovery share; the LPR legacy projection receives only its explicitly allocated legacy share. The updated legacy Position is used to recalculate the separately tracked Spot quantity; never add configured legacy quantity to Portfolio. The same verified additional-base provider must feed both account-snapshot baseline capture and the shared allocator, which applies the current-minus-snapshot delta alongside the Portfolio base delta. Net legacy quote proceeds are included in the shared quote-cash-flow baseline and current allocator delta, not legacy historical cost basis or realized profit.
5. **Exact-once reconciliation:** key allocation identity and duplicate detection by canonical Fill ID plus immutable allocation fingerprint. Stage each partial fill against its originating order/cycle. Do not commit the cycle's legacy decrement until complete terminal order/fill reconciliation proves the aggregate execution quantity and all allocation facts. Replays are no-ops only when both canonical facts and allocation metadata are identical; conflicting or missing attribution fails closed.
6. **Independent allocation accounting and combined-cycle economics:** retain recovery and legacy proceeds/cost allocations for accurate accounting. Recovery net profit and combined-cycle net profit must each be at least pair-level `minProfit`; legacy allocation P&L is reported against its fixed historical cost but is not a separate eligibility gate. The combined cycle includes the historical cost of only the legacy quantity sold in that cycle. Missing/incomplete commission facts or third-asset quote valuation reject the whole accounting transition before any projection commits.
7. **Central reservation gate:** the shared allocator remains responsible for the full mixed SELL reservation against verified account Spot availability. PR #1276 stages the terminal OrderRegistry update and publishes it only after successful accounting, releasing the unfilled reservation once. PR #1515 completes LPR intent submission through the shared engine and reserves one active SELL per Position before shared OrderRegistry registration; the reservation is released only after successful terminal mixed-SELL reconciliation and atomic accounting commit.

A standalone legacy-only SELL is not part of the current LPR cycle contract. While legacy remains, a cycle SELL contains the recovery tranche plus its permitted legacy slice; once legacy is exhausted, subsequent cycles are recovery-only. The shared allocator remains generic, but LPR policy must reject a legacy-only action.

The shared snapshot/allocator plumbing is merged in PR #1137. The pure verified legacy Spot allocation calculation is merged in PR #1152: it aggregates every Portfolio Position by canonical base-asset ID, subtracts that total from the authoritative Spot account total, and caps the remainder at original/remaining operator authorization. Missing authorized balances and account custody below aggregate Portfolio quantity fail closed. The calculation remains outside Portfolio and injectable only, with an empty default; active/in-flight reservations remain separately reconciled by the shared allocator. It does not infer EARN/off-Spot quantity or adopt unrelated wallet assets, and it does not enable LPR runtime execution.

The implemented accounting flow:

```mermaid
flowchart TD
  A[Terminal canonical SELL + registered order] --> B[Resolve immutable order ownership]
  B --> C[Validate canonical fills and allocation metadata]
  C --> D[Reconcile complete terminal order history]
  D --> E{Ownership, quantities, fees and history valid?}
  E -->|No| X[Fail closed; retain prior projections and SELL reservation]
  E -->|Yes| F[Commit recovery Portfolio and legacy projections atomically]
  F --> G[Calculate recovery, legacy and combined profitability gates]
  G --> H[Publish terminal OrderRegistry update]
  H --> I[Release unfilled SELL reservation once]
  G --> J{All applicable profitability gates pass?}
  J -->|No| K[Report ineligible result; do not undo confirmed fills]
  J -->|Yes| L[Policy may consider the next action]
```

Merged PRs #1144, #1152, #1153, #1203 and #1212 provide immutable order ownership, verified legacy Spot allocation, canonical-Fill-bound mixed allocation, partial-fill staging, terminal reconciliation and atomic dual-projection accounting. [PR #1276](https://github.com/45s/coinzilla/pull/1276) completes the application workflow: it stages the terminal OrderRegistry update, commits the recovery Portfolio and legacy projections, calculates separate recovery/legacy allocation results, and only then publishes the terminal registry state. PR #1379 historically corrected the pure profitability result to require recovery, legacy and combined-cycle eligibility independently. That three-gate behavior was superseded by the owner-approved 2026-12-23 two-gate correction: recovery and combined-cycle eligibility only; legacy P&L remains diagnostic. A failed reconciliation or projection leaves the prior state and reservation intact. A confirmed execution is always accounted even if a profitability gate fails; profitability results do not authorize discarding actual fills. The verified Spot and signed quote-cash-flow providers remain empty by default. At the time of PR #1276 the workflow was not registered in bootstrap. PR #1515 later composes the workflow into the shared runtime. The current strategy default is enabled; per-market environment filtering controls route eligibility.

## 5. Profitability — recovery and combined-cycle gates with legacy P&L

### 5.0 Owner-approved pre-submission SELL policy — 2026-11-18

The strategy owner confirmed the following policy for the first LPR SELL implementation. These decisions resolve the matching alternatives in the blocker audit and supersede older undecided draft wording:

- **Profit target:** use only the existing per-pair `minProfit`. Do not add a global minimum, percentage, additional threshold, or new configuration field. Preserve the recovery and combined-cycle profitability gates. Legacy historical cost remains included in combined-cycle cost, but legacy allocation break-even is not a separate SELL veto. The value must follow the existing Conservative floor of at least `0.01` quote-asset units.
- **Order type:** follow the existing Conservative pair configuration. `fees.makerRate === "0"` selects `LIMIT_MAKER` (post-only); a non-zero `fees.makerRate` selects ordinary `LIMIT`.
- **Fee reserve and commission asset:** for Binance Spot SELL, commission is charged in the asset received; a SELL receives the quote asset. Therefore the default `sellFeeAsset` is `QUOTE`: reserve the selected maker/taker percentage in `quoteFeeRate` and set `baseFeeRate` to zero. Never apply the same percentage simultaneously to quote and base for a Binance SELL. An explicit `sellFeeAsset: BASE` uses the base-fee planner and must pass its inventory/precision checks. `sellFeeAsset: THIRD` is currently unsupported and always fails closed: no approved authoritative execution-time source provides the fee asset identity and reliable quote value/rate/timestamp. A positive scalar passed to the pure planner is not provenance and cannot authorize a SELL. Non-Binance venues must explicitly configure `sellFeeAsset` as `QUOTE` or `BASE`; `THIRD` remains blocked until the source contract is approved and implemented. Actual canonical fill commission asset/amount remains authoritative for accounting, including any BNB discount or venue-specific fee behavior. See [Binance Spot fee calculation](https://www.binance.com/en-KZ/support/faq/detail/e85d6e703b874674840122196b89780a) and [Binance commission FAQ](https://github.com/binance/binance-spot-api-docs/blob/master/faqs/commission_faq.md).
- **Exchange filters:** any SELL price/quantity increment, minimum/maximum price, minimum/maximum quantity, or minimum/maximum notional violation is a global sticky STOP. Do not adjust price or quantity, increase legacy allocation, split the SELL, classify the condition as dust, or retry automatically.

The policy is a pure pre-submission decision only. The evaluator validates finite numeric per-pair `minProfit` and exact fractional decimal-string `fees.makerRate` / `fees.takerRate`, Market/TradingRules identity, and cycle state before creating an intent; invalid/malformed context fails closed through the global STOP gate. The pure mixed-SELL planner enforces the existing `minProfit >= 0.01` quote-asset floor. The pure SELL evaluator selects the Conservative-compatible order type/fee reserve, applies every supported exchange filter, and latches global STOP for filter or planning failures. It does not perform broker I/O, register LPR in bootstrap, clear STOP, or authorize runtime execution. The evaluator rejects `THIRD` fee policy before planning because no approved authoritative execution-time valuation source exists; a positive unverified quote amount is insufficient. The pure planner's third-asset arithmetic is only a calculation capability and is not an approved source or production authorization.

**SELL ONLY IN PROFIT** is a hard pre-submission safety requirement with two gates: the recovery allocation must earn at least pair-level `minProfit`, and the combined cycle must recover the actual recovery BUY cost plus the historical cost of only the legacy slice sold in this cycle, cover all applicable BUY/SELL commissions, and earn at least pair-level `minProfit`. Legacy allocation P&L is calculated and reported separately against its fixed historical basis, but a legacy loss is not an independent SELL veto. Actual confirmed fills are always accounted, even when realized profitability fails; a failed gate cannot reverse or suppress an exchange fill.

**Owner decision — one active SELL per recovery Position (Question 5, current):** each LPR Position may have at most one active recovery SELL at a time. Its target is recalculated from currently confirmed net recovery inventory plus the eligible configured legacy slice. When a new BUY fill changes the target, cancel and fully reconcile the existing SELL (including racing fills) before submitting the replacement. The BUY remains open. A terminal CANCELED/REJECTED/EXPIRED SELL may be replaced in the same cycle only when a BUY-fill-driven replacement intent is active, the prior order and every canonical fill/commission are fully reconciled, and the realized partial fills (if any) pass profitability. A zero-fill cancellation has no realized proceeds to evaluate. Unexpected terminal SELL outcomes remain unresolved and fail closed. A fully filled but unprofitable final SELL remains unresolved and latches STOP; it does not authorize another SELL.

### 5.1 Recovery-cycle profitability

**Owner-approved SELL price target (updated 2026-12-23):** calculate the recovery and combined-cycle net-proceeds targets, then use their maximum. Calculate the legacy break-even amount for P&L diagnostics only; it must not set the mixed SELL price floor.

Two gates are required: (1) recovery net profit must be at least `minProfit`; and (2) combined-cycle net profit must be at least `minProfit`. Legacy net profit is a separately reported allocation result, not a third eligibility gate. The recovery-only case uses the same recovery and combined-cycle gates with zero legacy cost/proceeds.

The SELL planner must price the entire mixed order high enough that each allocation receives its required share of net quote proceeds. Let `Q` be the total gross SELL quantity, `Qr` the recovery gross SELL quantity, `Ql` the legacy gross SELL quantity, `Cr` the recovery cost basis, `Cl` the legacy cost basis (including its allocated base-asset commission), and `P` the configured `minProfit`. Calculate:

- `recoveryTarget = (Cr + P) * Q / Qr`;
- `legacyTarget = Cl * Q / Ql` when `Ql > 0`, otherwise `0`;
- `combinedTarget = Cr + Cl + P`;
- `requiredNetQuoteProceeds = max(recoveryTarget, combinedTarget)`.
- `legacyTarget = Cl * Q / Ql` remains a diagnostic break-even reference only; it is not included in the order-price maximum.

The order price is then derived from `(requiredNetQuoteProceeds + thirdAssetFeeQuoteValue) / (1 - quoteFeeRate)`, divided by `Q` and rounded upward to the market price tick.

**Owner-approved market-relative submission rule — 2026-12-15:** the calculated profitable order price is a minimum SELL LIMIT floor, not a market-price trigger. Once the SELL plan passes every independent profitability, custody, ownership, reservation, readiness and exchange-filter gate, submit the eligible SELL immediately even when current market price is below that floor. The application evaluator uses the greater of the current market price and the planned profitable floor, then rounds upward to the supported `PRICE_INCREMENT`. Below the floor, the SELL rests at the profitable plan price; at or above the floor, the existing market-following limit behavior is preserved. Never suppress the eligible SELL or fall through to BUY solely because market is below the profitable floor. This rule does not relax any profitability gate, change quantity allocation or bypass supported exchange filters; an unsupported/violated filter remains fail-closed under the existing STOP contract. Existing active-SELL ownership, cancel-and-reconcile-before-replacement, exact-once fill accounting and one-active-SELL-per-Position rules remain controlling. Base-asset commission affects the gross base quantity and each allocation's base debit; the allocation split must never exceed either Position's verified available quantity. Recovery receives any division-precision remainder so rounding cannot inflate the authorized legacy debit. If no legacy quantity is allocated, the legacy target is zero and recovery/combined targets still apply. Apply only explicit maker/taker and third-asset valuation assumptions supplied to the pure planner; configured rates are planning allowances, not actual fee facts. The owner-approved order type, fee-role selection and supported min/max exchange-filter disposition are implemented by the pure evaluator merged in PR #1127. Actual confirmed commission amounts always replace estimates in final accounting.

Recovery-tranche cost must include gross executed BUY quote notional, actual quote-asset BUY commissions, and reliable quote valuation of actual third-asset BUY commissions. Base-asset BUY commissions reduce net acquired recovery quantity.

Cycle SELL proceeds must use actual confirmed SELL fills, less actual quote-asset SELL commissions and reliably valued third-asset SELL commissions. Base-asset SELL commissions change the base quantity consumed. Configured maker/taker rates are planning estimates only, never substitutes for actual commission facts.

For a mixed recovery-plus-legacy SELL, calculate recovery, legacy and combined results separately for accurate accounting. Recovery net proceeds after allocated actual commissions must be at least recovery BUY cost plus `minProfit`. Legacy net proceeds and net P&L are reported against the fixed original average cost for the legacy quantity actually included, but legacy break-even is not an eligibility gate. Combined net proceeds after all actual commissions and reliable third-asset fee valuation must be at least recovery BUY cost plus allocated legacy historical cost plus `minProfit`. For recovery-only cycles, legacy cost/proceeds are zero; recovery and combined gates still apply.

**Superseded owner decision — independent legacy non-loss gate (2026-11-17):** the earlier decision required legacy net profit to be non-negative and prohibited recovery profit from offsetting a legacy allocation loss. This was based on an incorrect mixed-SELL price target and is superseded by the explicit owner correction dated 2026-12-23.

**Current owner decision — recovery plus combined-cycle gates (2026-12-23):** every proposed SELL must pass the recovery gate and the combined-cycle gate. Recovery net profit must be at least `minProfit`; combined net profit must be at least `minProfit` after including the fixed historical cost of only the legacy quantity sold in this cycle. Legacy allocation net P&L remains separately visible but is not an independent veto. Legacy historical cost is not discarded, rebased or diluted: it is included in the combined-cycle cost exactly once. A recovery loss cannot be subsidized by legacy profit because the recovery gate remains mandatory. Do not omit the configured legacy slice while authorized legacy remains, and do not create a legacy-only SELL. After legacy exhaustion, recovery-only SELLs continue with the recovery and combined gates.

**Implementation note:** the pure profitability calculation returns separate recovery, legacy and combined results; overall eligibility requires recovery and combined-cycle results only; legacy allocation break-even is diagnostic and does not gate the SELL. The pure SELL planner chooses the maximum of the recovery and combined total-net-proceeds targets; legacy break-even is diagnostic only, gross-ups explicit quote fees and can calculate a supplied third-asset quote amount for isolated arithmetic, accounts for base-fee quantity, rounds price upward, and fails closed if decimal allocation precision would omit or overdraw either Position. This calculation remains a domain planning/economics capability, not an order executor, approved third-asset valuation source, or complete runtime SELL policy. The pure pre-submission evaluator now composes the owner-approved order-type/fee-role selection and supported min/max filter STOP policy; it remains a domain decision capability, not an order executor or runtime registration. Tests prove legacy loss is allowed when recovery and combined gates pass, recovery loss remains rejected even when legacy is profitable, all applicable gates passing is accepted, and recovery-only operation continues after legacy exhaustion.

This is a pre-submission guarantee, not a claim that market execution can be made risk-free. If actual fills/fees differ from the plan and a confirmed execution realizes a loss, the fill is a fact: it must be fully and exactly accounted for and must never be hidden, reversed, or omitted. The next action after such an adverse realized result is **Question 4 and remains unresolved**; the implementation must not invent a recovery action. Until that policy is approved, fail closed and do not start another cycle or submit a follow-up SELL after an adverse realized result.

### 5.2 Legacy historical cost basis

Legacy inventory has a historical acquisition cost separate from the current recovery tranche's BUY cost. That allocated legacy cost is included in the total amount the mixed SELL must recover before the cycle can meet `minProfit`.

**Legacy cost-recovery invariant:** include the historical acquisition cost of only the legacy quantity actually sold in the combined-cycle requirement. Do not require the legacy allocation to break even independently. Use the fixed original average acquisition cost and actual SELL execution/commission facts; do not introduce proportional re-basing or a changing remaining cost basis. A legacy allocation loss remains visible in its P&L but does not block a SELL when recovery and combined-cycle gates pass.

Illustration: recovery cost is 10 USDT and its allocated net proceeds are 10.15 USDT, so recovery profit is 0.15 USDT and passes a 0.01 USDT minimum. Legacy average cost is 2 USDT/ZRO and 0.1 ZRO is debited, so legacy cost is 0.20 USDT. If legacy net proceeds are 0.19 USDT, legacy loses 0.01 USDT. The combined cycle is eligible because recovery earns 0.15 USDT and the combined cycle earns 0.14 USDT; the legacy allocation's 0.01 USDT loss remains separately visible in accounting. Conversely, if recovery net proceeds are 9.995 USDT (a 0.005 USDT loss) while legacy net proceeds are 0.30 USDT (a 0.10 USDT profit), the combined result is profitable but the SELL is rejected because the recovery gate fails.

**SELL-price example:** recovery quantity is 1 ZRO with 10 USDT cost; legacy quantity is 0.01 ZRO with 20 USDT/ZRO historical cost (0.20 USDT); `minProfit` is 0.01 USDT; no fees apply. Total SELL quantity is 1.01 ZRO. The recovery allocation requires total net proceeds of 10.1101 USDT; the legacy allocation's unscaled break-even diagnostic is 0.20 USDT; the combined cycle requires 10.21 USDT. The planner selects the greater of recovery target 10.1101 USDT and combined target 10.21 USDT, therefore 10.21 USDT total or 10.11 USDT/ZRO after upward tick rounding. Legacy's allocated proceeds and historical P&L are still reported separately; its break-even target must not inflate the whole-order floor.

**Partial-fill and commission example:** a 5.01 ZRO mixed SELL receives two canonical fills: 3.00 ZRO at 1.82 USDT (5.46 USDT) and 2.01 ZRO at 1.83 USDT (3.6783 USDT). The fills charge 0.003 ZRO and 0.00201 ZRO in base commissions, 0.1% quote commissions (0.0091383 USDT total), and BNB commissions reliably valued at 0.02 USDT total. Net quote proceeds are 9.1091617 USDT. With 5 ZRO recovery cost 9.08 USDT and 0.01 ZRO legacy at 2 USDT/ZRO, the base fee split assigns 0.00001 ZRO to legacy, making its base debit 0.01001 ZRO and historical cost 0.02002 USDT. Pro-rata net quote allocation gives recovery about 9.09097974 USDT (profit 0.01097974, passes a 0.01 USDT minimum) and legacy about 0.01818196 USDT (loss 0.00183804, fails). Combined profit is 0.0091417 USDT, also below minProfit. The SELL is ineligible because combined-cycle profit is below `minProfit`, even though recovery profit passes. The legacy allocation loss is reported but is not an independent veto. Stage both partial fills and their actual commissions; commit accounting only after terminal order history proves the complete canonical fill set, and apply each Fill once. This BNB conversion is an illustrative arithmetic input only; it does not establish an approved execution-time valuation source. Production LPR currently blocks third-asset fee policy until that source contract is approved and implemented.

**Agreed legacy cost-basis input:** operator supplies aggregate original quote invested and original base quantity; LPR calculates average historical cost as invested quote divided by original quantity. Example: 100 USDT / 50 ZRO = 2 USDT per ZRO. The operator does not configure an average price separately. The existing pair-level `minProfit` setting governs the minimum net profit of the entire cycle SELL, including both recovery and legacy cost bases when legacy is included. **Simple legacy-quantity rule (owner-approved):** calculate the legacy average acquisition cost once from the configured original invested amount and original quantity. Keep that average fixed; never recalculate it after a disposal. After each successfully completed LPR cycle, reduce the remaining legacy quantity by the legacy quantity actually sold (normally one `sellQuantity` lot; use a smaller remaining quantity when the approved smaller-remainder rule applies). Do not recalculate or maintain a changing average/remaining cost basis. Recovery-tranche accounting remains separate. Mixed SELL accounting must identify the legacy quantity actually disposed of so that this fixed legacy quantity can be decremented exactly once. Once an authoritative third-asset valuation source is approved and implemented, LPR must use the same rule as Conservative: accept a commission only when its asset, amount, and reliable quote-currency valuation are available; if any are missing, stale, ambiguous, or unavailable, do not treat the fee as zero—fail closed before committing either accounting projection. This acceptance path is currently disabled; all third-asset SELL fee policies remain unsupported and fail closed.

## 6. BUY tranche accumulation and eligibility

**Owner-approved BUY contract (PR #1127):** reuse Conservative's established BUY cadence, tranche sizing/configuration, and pending-order safeguards. orderQuantity is therefore the size of each LPR BUY tranche, subject to current exchange quantity filters and actual fills. Use the current Conservative source as the behavioral reference for initial and next-BUY pricing; an order acknowledgement never counts as acquired inventory. At the LPR investment limit, stop new BUYs but keep an existing SELL live and reconcile it to terminal filled state before considering another cycle. Do not add LPR-specific trailing or replacement behavior beyond the inherited contract.

Hard invariants:

- Only confirmed canonical BUY fills create recovery inventory or recovery cost.
- A submitted/acknowledged BUY creates no inventory; partial fills contribute only actual executed quantity and fees.
- Every BUY commitment counts toward exposure before execution; a fill transfers the corresponding amount from commitment to actual exposure without double counting.
- No duplicate BUY intent while an equivalent BUY is pending, open, partially filled, or unknown.
- An unknown submission retains its commitment and blocks replacement until the original identity is reconciled.
- No new BUY when a risk limit is reached, reconciliation is incomplete, the market is paused, or an order/attribution invariant is unresolved.

After every confirmed Legacy Position Reducer BUY fill, including PARTIALLY_FILLED and FILLED, reconcile the canonical Fill exactly once and request immediate SELL reevaluation against the updated Portfolio and market state. Refresh the authoritative account snapshot before evaluating so Spot custody and Portfolio inventory agree; do not wait for a later market-price tick. If one SELL is already active and the required quantity changes, cancel and fully reconcile that SELL (including racing fills and commissions), then submit its recalculated replacement. The BUY remains open. During authoritative recovery or shutdown, defer the reevaluation until the relevant reconciliation/shutdown barrier is complete. A terminal CANCELED/EXPIRED/REJECTED BUY after partial fills durably latches the Legacy Position Reducer buy-admission STOP (not a market-wide strategy pause, which would also block SELL management), but its terminal event must still reconcile any newly confirmed fills and run the same SELL-target comparison. Preserve the existing SELL only when its remaining quantity, type and price still satisfy the refreshed target; otherwise complete identity-scoped cancellation and fill reconciliation before one replacement. The terminal BUY does not authorize overlapping active SELLs. An unknown/incomplete terminal SELL reconciliation or incomplete BUY fill accounting remains fail-closed.

**Profitable resting SELL contract:** the independently calculated profitable plan price is a minimum SELL LIMIT, not a market-price trigger. When current market price is below that floor, an otherwise eligible SELL must be submitted immediately at the planned minimum price, rounded upward to the supported `PRICE_INCREMENT`; it remains resting/unfilled until the market can execute at or above its limit. The evaluator must not return no SELL action or fall through to another BUY solely because the market is below the target. When market is at/above the profitable floor, preserve market-following behavior by submitting at the greater of current market and plan price, rounded upward. This rule does not relax the recovery or combined-cycle profitability gates, fees, verified Spot quantity, account-wide reservations, order ownership, durable intent/outcome, one-active-SELL, STOP, pause, readiness or terminal reconciliation barriers. Invalid/stale market data or missing exchange filters remain fail-closed.

The canonical business proof RS-005-016-B now uses ARBUSDT market 0.50 USDT and a combined-cycle floor of 0.5009 USDT. RS-RUNTIME-GRAPH-003 separately proves the production BUY-fill path at a 0.5 market and 0.4985 BUY fill: the 100 ARB recovery cost plus the 1 ARB legacy-slice historical cost and minProfit produce a combined-cycle floor below 0.5, so the production event submits one SELL at 0.5 while legacy allocation loss remains visible. The ADA production-config proof RS-RUNTIME-ADA-PRODUCTION-CONFIG-SELL-001 uses a 0.1204 USDT market and 0.12 USDT BUY limit, receives 100 ADA net recovery inventory, and adds the authorized 0.1 ADA legacy slice for a 100.1 ADA SELL. Its BUY fill includes a 0.012 USDT quote-asset commission (0.1%); the combined net-proceeds requirement is 12.122 USDT (12.00 recovery cost + 0.012 BUY fee + 0.10 legacy historical cost + 0.01 minProfit). With a 0.1% SELL quote-fee reserve and 0.0001 price tick, the production runtime submits at 0.1213 USDT/ADA. Both prove that a confirmed BUY-fill event submits one owned resting SELL immediately, without waiting for a later market tick. The operator-config ARB proof uses market 0.0986, maker BUY limit 0.0983, 99.9 ARB net recovery inventory, a 1 ARB legacy slice and a fee-adjusted 0.1034 SELL floor. The LINEA proof uses market 0.001611, maker BUY limit 0.001602, 6,993 LINEA net recovery inventory, a 10 LINEA legacy slice and a fee-adjusted 0.001628 SELL floor. The separate runtime proof RS-RUNTIME-SELL-SUBMISSION-001 still covers market 2.0 USDT and a 2.039 USDT recovery floor. All execute offline only.

The following decision flow covers the post-fill lifecycle. The prose above remains authoritative; the HSR runtime graphs provide executable examples of the individual branches.

```mermaid
flowchart TD
  A[Canonical BUY event] --> B[Reconcile confirmed BUY fills exactly once]
  B --> C{Terminal BUY with partial execution?}
  C -->|No| D[Refresh authoritative account custody]
  C -->|Yes| E[Latch durable LPR buy-admission STOP]
  E --> F{STOP durably acknowledged?}
  F -->|No| X[Fail closed; retain active SELL identity and reservation]
  F -->|Yes| D
  D --> G[Build hypothetical SELL target from current net inventory]
  G --> H{Eligible SELL target?}
  H -->|No| I[Keep STOP active; preserve any current coverage; do not submit]
  H -->|Yes| J{One active SELL for this Position?}
  J -->|No| K[Submit one SELL through normal ownership and reservation gates]
  J -->|Yes| L{Remaining quantity, type and price unchanged?}
  L -->|Yes| M[Preserve the existing SELL]
  L -->|No| N[Resolve canonical SELL identity and reconcile active fills]
  N --> O{Identity and status authoritative?}
  O -->|No| X
  O -->|Terminal| R[Reconcile all terminal fills and fees]
  O -->|Active| Q[Cancel the exact Position-owned SELL]
  Q --> R
  R --> S{Terminal and fully reconciled?}
  S -->|No| X
  S -->|Yes| T[Refresh custody and recalculate target]
  T --> K
```

**Implementation follows Conservative where applicable:** reuse Conservative's established BUY cadence, tranche sizing/configuration, and pending-order safeguards rather than inventing a second policy. Any LPR-specific difference must be justified by the approved LPR contract and tested. The existing hard invariants above still apply: only canonical BUY fills create inventory, commitments count before execution, and unknown submissions block replacement until reconciled.

**Owner decision — independent strategy investment allocations:** each strategy has its own configured per-pair investment budget and tracks its own used/committed investment. For the same market, CG spending is charged only to the CG allocation; LPR spending is charged only to the LPR allocation. One strategy cannot consume unused budget from the other. Example: CG budget 500 USDT with 300 used has 200 available; LPR budget 1,000 USDT with 700 used has 300 available. A CG BUY requiring 250 USDT is blocked by CG's 200 remaining even though LPR has 300; an LPR BUY requiring 250 USDT is allowed. LPR reaching its own investment limit stops new LPR BUYs while its already-open recovery SELL remains alive; confirmed BUY fills still trigger safe recalculation of the one active SELL. No cross-strategy budget priority or fairness policy is needed.

**Shared custody remains account-wide:** separate strategy budgets are accounting/risk limits, not separate wallets. Actual exchange free quote/base balances and active order reservations are shared physical resources. The shared allocator must aggregate reservations across CG and LPR and prevent either strategy from spending the same quote balance or selling the same base inventory twice. An intent must pass both its originating strategy's remaining budget and the shared account's actual available-balance/reservation checks. Preserve originating strategy ownership when an intent is deferred or rejected.

## 7. Risk limits

**Owner-approved risk model:** reuse the existing Conservative per-pair investment-limit model and its configuration source. Source review confirms that the field is `pairConfig.investmentLimit`; it is optional in the current Conservative policy and must not be replaced with a new LPR-only setting.

The Conservative policy computes outstanding recovery exposure as:

\[
\text{outstandingRecovery} = \max(0, \text{Position.spent} - \text{cumulative net SELL proceeds})
\]

A proposed BUY is within the configured strategy limit only when outstanding recovery exposure plus the proposed BUY quote notional does not exceed `pairConfig.investmentLimit`. LPR must calculate this from its own recovery Position/cycle accounting; the operator-declared legacy historical investment is not recovery exposure and must not consume the LPR recovery budget. If `pairConfig.investmentLimit` is absent, follow the existing Conservative optional-limit behavior rather than inventing a mandatory LPR-only value.

The current LPR accounting workflow calculates profitability from the current terminal SELL order's allocations only. If multiple terminal SELL orders are allowed within one recovery cycle, a cycle-scoped cumulative proceeds ledger is required before this investment-limit calculation can safely use cycle-level outstanding exposure. This is tracked in the LPR-3 policy gate.

**Shared account limits remain separate:** every BUY/SELL intent must also pass the shared account's authoritative free quote/base balance and aggregate reservation checks across CG and LPR, current exchange quantity/price/notional filters, and the inherited pending/unknown-order safeguards. Strategy budgets are not separate wallets; one strategy cannot borrow the other's unused budget or reserve the same physical balance twice.

**At the LPR investment limit:** stop placing new LPR BUYs. Any already-open recovery SELL remains live and untouched—do not cancel, replace, or reprice it merely because the BUY limit was reached. Continue canonical fill/order reconciliation and wait for that SELL to reach terminal filled state before considering another cycle.

No separate LPR-only per-tranche cap, maximum-drawdown rule, adverse-price limit, total-exposure field, or order-count setting is approved for the first implementation. Do not add such configuration or behavior without an explicit owner decision.

## 8. sellQuantity, residuals, and exchange constraints

**Agreed sellQuantity contract:** `sellQuantity` is the configured legacy base-asset quantity to add to each cycle's recovery SELL. It is the opposite kind of control from Conservative's `keepQuantity`: Conservative retains a configured quantity, while LPR disposes of the configured legacy slice in addition to the newly acquired recovery tranche. `sellQuantity` is neither the total SELL quantity nor a maximum cap.

For example, with `orderQuantity: 5` ZRO and `sellQuantity: 0.01` ZRO, a fully netted 5 ZRO recovery tranche produces a conceptual 5.01 ZRO SELL. If a base-asset SELL commission consumes an additional 0.001 ZRO, the actual base debit and its historical cost allocation must include that commission according to the canonical allocation split. Quote-asset SELL commissions reduce net quote proceeds; third-asset commissions reduce proceeds by their reliable quote value. A two-fill order (3.00 ZRO then 2.01 ZRO) remains staged until terminal order history proves both canonical fills and all commissions are complete. Only then are the recovery, legacy and combined gates evaluated and the legacy decrement committed exactly once.

**Agreed dust contract:** LPR uses the same constrained-dust principle as Conservative. After a cycle has successfully completed and all canonical fills, terminal order state, commissions, proceeds, reservations, and the recovery and combined-cycle profitability gates are fully reconciled, any precisely identified residual that cannot be sold solely because of current exchange quantity/notional filters is classified as retained bonus dust. That dust remains in the account but is permanently excluded from all future LPR cycle calculations: it is not recovery inventory, is not part of a later cycle's SELL target, does not contribute to later recovery or legacy profitability, and is never counted again as available LPR inventory. It is not carried forward as a new cycle's starting balance.

Only an exchange-filter-constrained quantity qualifies. The exact residual quantity and the specific limiting filter must be recorded. Ordinary sellable residual is not dust and cannot be discarded or hidden by cycle completion. Price-filter failures, unavailable commission valuation, incomplete fill/order reconciliation, active reservations, or other unresolved accounting/risk conditions are not dust and must block successful completion. Dust classification is permitted only after the cycle's SELL is terminal and fully reconciled; it must not be used to bypass the combined profitability gate.

**Agreed smaller-remainder contract:** If the remaining authorized legacy inventory is positive but smaller than configured `sellQuantity`, LPR may sell that smaller remainder as the legacy component of the current cycle SELL. The legacy quantity is therefore bounded by the lesser of configured `sellQuantity` and the remaining authorized, Spot-available, unreserved legacy quantity. No separate final-liquidation authorization is required solely because the remainder is smaller. The smaller quantity must be included at its fixed historical cost in the independent recovery, legacy and combined-cycle profitability calculation and satisfy all current exchange quantity/notional filters. If any applicable profitability gate or execution/reconciliation constraint fails, LPR retains the remainder and must not force, round up, silently discard, or classify an ordinary sellable remainder as dust.

**Final residual without a new BUY remains unresolved:** this concerns a leftover quantity from an already completed recovery cycle. It does not limit the normal repeated recovery-cycle behavior defined below.

**Agreed — continue recovery cycles after legacy inventory is exhausted.** Exhaustion of authorized legacy inventory only removes the legacy component from future SELLs; it does not pause LPR or require reauthorization. LPR continues its normal recovery cycle until the operator stops it: for example, BUY 5 ZRO, then SELL the actual net recovery quantity (5 ZRO in the fully filled/no-base-fee illustration) when net proceeds after applicable commissions recover the recovery BUY cost and earn the existing pair-level `minProfit`. With no legacy quantity in that SELL, the legacy historical-cost term is zero. While authorized legacy inventory remains, add the eligible legacy slice and include its fixed historical cost in the same independent recovery, legacy and combined-cycle profitability calculation. Existing orders, fills, reservations, and accounting remain owned and subject to canonical reconciliation.

Until decided:

- Never sell more legacy quantity than the operator-authorized, unreserved amount.
- Never round a requested quantity upward if that could consume unauthorized inventory.
- Never silently classify ordinary residual inventory as dust or sold.
- Apply current exchange tick, step, minimum/maximum quantity, and minimum/maximum notional filters to the actual candidate order.
- Dust must identify the exact residual and limiting filter. Price-filter or commission-valuation failure is not dust.
- If a valid order requires guessing residual policy, block and surface the reason.

## 9. Partial fills, commissions, reservations, and broker outcomes

- Apply each canonical Fill exactly once to Portfolio and LPR attribution using the same stable identity/fingerprint. Identical replay is a no-op; conflicting reuse fails closed.
- Apply partial fills as actual increments. Never account the original order quantity before execution.
- Base commissions reduce net BUY inventory and increase base consumed by SELL accounting. Quote commissions change quote cost/proceeds. Third-asset commissions require reliable quote valuation; missing/ambiguous valuation is not zero.
- Fee reserves are estimates only. Actual commission amount and asset from each canonical fill are authoritative.
- Every active SELL reserves its remaining unfilled base quantity. Aggregate active/in-flight SELL reservations cannot exceed verified unreserved base inventory.
- A partial SELL does not close a cycle. Its fill is accounted and its remaining reservation stays until authoritative order state changes.
- A cancellation request does not release a reservation. Release only the unfilled remainder after confirmed terminal cancellation and complete fill reconciliation.
- A fill racing with cancellation is applied exactly once before replacement quantity is calculated.
- A pending order without broker acknowledgement is not cancellable. Unknown submission/cancellation outcomes retain the original identity and commitment, pause the market, and require reconciliation; never blindly retry with a new order.
- A terminal order is not proof of complete fill history. Reconcile canonical order state and all distinct fills before planning another order or closing a cycle.
- Validate exact decimal quantities against current exchange filters. Never oversell by ignoring Portfolio quantity, reservations, in-flight fills, base fees, or account commitments.

## 10. Cycle lifecycle and strategy disable

Advanced LPR lifecycle functionality is deliberately deferred under FITDIB (first implement the safe minimum, then improve it). The first implementation must support the normal repeat-until-operator-stops cycle and the safety blocks defined below; do not add speculative pause/disable/abandon/resume workflows or automatic liquidation. Mandatory safety behavior:

- The operator's stop of LPR and any normal readiness, investment-limit, order-safety, or reconciliation block prevent new BUYs. Exhaustion of authorized legacy inventory alone does not pause LPR: subsequent cycles continue as recovery-only BUY/SELL cycles, subject to the whole-cycle cost-recovery-plus-`minProfit` gate and all normal risk, order, and reconciliation controls. Reaching the configured investment limit blocks new BUYs but does not cancel, replace, or reprice an already-open recovery SELL; keep it alive and reconcile until filled/terminal.
- The first implementation must not cancel, replace, abandon, or market-sell resting orders or inventory as a side effect of the operator stopping LPR or a safety block.
- Existing orders may fill after the operator stops LPR or a safety block prevents new BUYs; fills and commissions continue through canonical accounting and reconciliation.
- In-flight/unknown orders remain owned and reconcilable by their original identities; stopping LPR does not erase ownership or reservations.
- Advanced resume/restart lifecycle semantics are deferred; no new order may be created while existing orders, fills, reservations, authorization, accounting, or risk state are unresolved.
- No abandon operation or automatic final liquidation is part of the first implementation.
- No automatic loss-making liquidation is permitted as a disable, pause, abandon, or strategy-switch side effect.

**Deferred under FITDIB:** advanced lifecycle states, pause-versus-disable semantics, user-facing resume, abandon, persistence/restart lifecycle, and final-residual liquidation without a new BUY. Implement the minimal safe cycle first; improve these workflows only after the initial end-to-end behavior is proven.

## 11. Concurrent strategies and external orders

LPR and CG are allowed to run at the same time. This includes concurrent operation on the same market when both strategies are enabled for that market. There is no blanket global or per-market exclusive strategy lock.

Concurrency must preserve multiple independently owned Positions per market and one authoritative view of actual exchange custody and available inventory:

- CG and LPR keep independent strategy policies, cycle state, attribution and strategy-specific accounting projections.
- The shared Portfolio may contain multiple Positions for the same market. A canonical fill updates exactly one correctly identified Position and the aggregate Portfolio exactly once, and is attributed to the strategy that owns the canonical order.
- The Trading Engine coordinates both strategies through the same broker, order registry, canonical order/fill identities, account commitments and inventory reservations.
- Strategy intents are evaluated independently, but order submission and accounting transitions are serialized through the shared application boundary.
- Every active or in-flight order reserves its remaining quote/base commitment centrally. Reservations from CG, LPR and other Harvester strategies must be aggregated before another order is submitted.
- Two strategies must never reserve or sell the same base quantity, double-spend the same quote commitment, or attribute one fill to both strategies.
- Strategy-specific profit, recovery and legacy attribution remains separate even though actual exchange custody and account balances are shared. Each Position's accounting identity is independent; its available-to-sell quantity is still constrained by centrally verified account inventory and reservations.
- If future strategy-specific lifecycle controls are introduced, they must not implicitly disable another strategy. Advanced pause/disable/abandon/resume/restart controls are deferred under FITDIB; existing order ownership and canonical fill reconciliation remain mandatory.
- LPR may not adopt, cancel, or modify manual/external orders. Existing external-order policy and canonical broker ownership remain in force.
- Manual trades/external orders may change exchange free/locked balances. This does not make their inventory or executions LPR-owned; authoritative available balance and all reservations must be reconciled without attributing external PnL to LPR.
- Shared account quote/base commitments remain the Trading Engine's responsibility. LPR risk limits are additional constraints and must account for commitments from concurrently active strategies.

The engine must provide deterministic behavior when CG and LPR both emit eligible intents for the same market during one evaluation window. Each intent is first checked against its own strategy/pair's remaining investment budget; no strategy may borrow another strategy's unused allocation. The shared allocator then serializes submission and checks actual account-wide quote/base availability and reservations. A deferred/rejected intent retains its strategy identity and an actionable reason. No cross-strategy investment-budget priority or fairness policy is required; shared physical-resource safety remains mandatory.

## 12. Agreed decisions and remaining implementation requirements

The first-implementation product decisions below are recorded. Items marked as implementation requirements are engineering work, not questions for the owner. Advanced lifecycle behavior and separate final-residual liquidation are explicitly deferred under FITDIB; do not expand the first implementation to include them.

| Decision | Settled decision / implementation requirement | Implementation consequence |
|---|---|---|
| sellQuantity | **Agreed:** additive legacy quantity per cycle, added to actual net recovery quantity while authorized legacy inventory remains; not a total quantity or cap. Smaller-remainder behavior is agreed. Once legacy inventory is exhausted, continue recovery-only cycles subject to recovery and combined-cycle `minProfit` gates; the legacy gate is not applicable. | Defines both mixed recovery/legacy and recovery-only cycle SELL targets |
| Smaller/final residual | **Agreed:** sell the smaller remaining authorized legacy quantity within the current cycle if it is Spot-available/unreserved and recovery and combined-cycle profitability gates and exchange filters pass; otherwise retain it. Separate final-residual liquidation without a new BUY remains unresolved. | Prevents unintended liquidation or forced loss-making disposal |
| Legacy authorization | **Agreed:** operator manually configures original quote investment and original base quantity before application startup; this configuration is the explicit authorization and historical-basis declaration. Runtime authorization UI, exchange-history import, expiry/revocation workflow and advanced provenance lifecycle are deferred under FITDIB. Spot availability remains independently verified. | Prevents silent wallet adoption while keeping first implementation simple |
| Legacy accounting | **Implementation requirement:** safely represent configured opening inventory and historical basis in LPR/shared Portfolio accounting without synthetic fills or unverified balance seeding; verify actual Spot custody separately. | Prevents overselling, double counting, and corrupted fill-driven accounting |
| Legacy cost basis | Include the legacy slice's fixed original average cost in the combined-cycle requirement; legacy break-even is a separately reported P&L diagnostic, not an eligibility gate; decrement only actual legacy base debit after successful reconciliation | Ensures the whole SELL recovers both investments without maintaining a changing basis |
| Cycle profit | Apply two eligibility gates: recovery net profit >= pair-level `minProfit` and combined-cycle net profit >= pair-level `minProfit`. Legacy allocation P&L is reported separately against fixed historical cost but does not independently gate SELL eligibility. For recovery-only cycles, legacy cost/proceeds are zero. Third-asset valuation failures follow Conservative and fail closed before either accounting projection commits. | Ensures the whole cycle recovers all investment and earns the configured minimum |
| BUY cadence | Reuse Conservative's established cadence, tranche sizing/configuration, and pending-order safeguards where applicable; verify exact source contract during implementation. | Avoids inventing a second BUY policy |
| Risk policy | **Agreed:** use Conservative's configured investment-limit logic. At the limit, stop new BUYs; keep any active recovery SELL alive and unchanged until filled/terminal. | Prevents additional investment without disrupting an existing recovery SELL |
| Residual/dust | **Agreed:** only exact exchange-filter-constrained residual after fully reconciled successful cycle is retained as bonus dust and excluded permanently from future LPR calculations, matching Conservative's constrained-dust principle. Ordinary sellable residual is not dust. Final residual/no-new-BUY liquidation remains open. | Prevents guessed disposal, repeated counting, or hidden sellable inventory |
| Lifecycle | **Agreed:** repeat cycles until operator stop; legacy exhaustion switches to recovery-only cycles. Investment-limit/safety/readiness/reconciliation blocks prevent new BUYs while existing SELLs remain live and reconciled. Advanced pause/disable/abandon/resume/restart behavior and separate final-residual liquidation are deferred under FITDIB. | Keeps the first implementation safe and focused |
| Concurrent strategies and budgets | Independent configured investment budgets and used/committed investment per strategy; no cross-strategy budget borrowing. Shared Portfolio, independent attribution, centralized account reservations and serialized intent allocation remain mandatory. | Prevents one strategy consuming another's allocation, double-spend, duplicate attribution and overselling without mutual exclusion |
| SELL order type | **OWNER-DECIDED:** `fees.makerRate === "0"` selects `LIMIT_MAKER` (post-only); non-zero selects ordinary `LIMIT`. | Implemented by the pure pre-submission evaluator; no broker submission is included. |
| Fee role for planning | **OWNER-DECIDED:** `LIMIT_MAKER` reserves configured maker fee; ordinary `LIMIT` reserves the higher configured maker/taker fee. Actual commission amount/asset remains authoritative after fills. | Implemented by the pure pre-submission evaluator using existing pair configuration; no new fee setting is introduced. |
| SELL exchange filters | **OWNER-DECIDED:** any supported price/quantity increment, min/max price, min/max quantity or min/max notional violation latches global STOP. No adjustment, split, retry or dust classification. | Implemented by the pure pre-submission evaluator; missing required filters also STOP. |
| Post-fill adverse result | **DURABLE STOP:** commit the confirmed canonical fill exactly once with actual fees and preserve ownership/reservations. No loss-making follow-up action is authorized; the single active SELL rule still applies. STOP blocks additional BUY spending; an authorized administrator may clear it only after complete reconciliation/accounting evidence and durable acknowledgement. | No automatic clear or self-resume; the one-active-SELL invariant remains in force. |
| Terminal CANCELED/REJECTED/EXPIRED SELL (possibly after partial fills) | **RECALCULATE:** after complete reconciliation and accounting commit, release the active SELL slot and recalculate coverage from remaining confirmed inventory. A new SELL may be submitted in the same cycle; never overlap active SELLs. Preserve original order identity and reconcile all actual fills; retain any unproven reservation. Global STOP blocks additional BUY spending only. An authorized administrator may resolve STOP only after the cause is fixed, authoritative order/fill/balance reconciliation is complete, Portfolio/legacy/reservation accounting is verified, and the durable resolution fact is acknowledged. | Prevents silently replacing or abandoning a partially executed cycle; no automatic clear or self-resume; the one-active-SELL invariant remains in force. |
| Third-asset fee valuation | **UNRESOLVED SOURCE:** use a reliable quote conversion at execution time or an authoritative broker-supplied quote value; missing/ambiguous asset, rate or timestamp fails closed. | Never treat third-asset commission as zero or use an unverified current market price; no profitability decision is valid without reliable quote valuation.

## 13. Remaining LPR-5 runtime acceptance contract

LPR-2b accounting, LPR-3 pure policy and LPR-4 shared-engine runtime composition are implemented. PR #1515 adds production dispatch, engine-owned submission, account-wide quote/base authorization, terminal mixed-SELL reconciliation and durable global STOP. The scoped LPR-5 offline lifecycle matrix is covered by deterministic tests and the runtime acceptance gate is open. The following failure conditions remain fail-closed at runtime and are covered by the offline acceptance suite:

- missing/invalid startup legacy configuration and insufficient verified Spot availability; runtime authorization revocation/expiry is deferred under FITDIB;
- any missing, contradictory, unexpected, or unmodeled condition at every lifecycle boundary produces durable global STOP, blocks additional BUY spending, preserves exact-once accounting and reservations, permits otherwise-valid recovery SELL recalculations/replacements under the one-active-SELL and independent safety gates, and continues required reconciliation; an authorized administrator may clear STOP only through the evidence-backed durable resolution use case;
- configured legacy invested quote / original quantity average-cost calculation, including invalid zero/negative/missing inputs;
- Spot-available versus EARN/off-Spot custody separation, transfer/redeem changes, and insufficient Spot reserve for the next legacy slice;
- both policy asymmetries: recovery profitable / legacy loss-making is accepted when combined-cycle profit passes; legacy profitable / recovery loss-making is rejected because the recovery gate fails. Also cover all-gates-pass, legacy P&L boundaries and recovery-only behavior.
- the agreed additive `sellQuantity` calculation (actual net recovery quantity + configured legacy slice), smaller-remainder/final-residual behavior, and constrained-dust classification after successful reconciliation; prove retained bonus dust is permanently excluded from every later LPR cycle;
- one/multiple BUY tranches, open/partial/unknown BUYs, and each approved next-BUY boundary;
- base- and quote-asset commission accounting. Third-asset commission valuation is deferred from initial runtime acceptance; if a third-asset fee is encountered without an approved reliable quote value, fail closed and latch STOP;
- Opening-inventory declaration preserves operator-provided historical basis and provenance without changing verified Spot custody or canonical fill identities; SELL consumes only separately verified/allocated Spot quantity and explicitly attributed legacy quantity; missing or unverified custody fails closed;
- Portfolio/LPR attribution atomicity, identical duplicate fills, and conflicting fill identity;
- active/in-flight SELL reservation conservation, partial fills, cancellation races, unknown outcomes, and reconciliation;
- exact decimal precision and exchange-filter boundaries;
- investment-limit behavior: block new BUYs while an existing recovery SELL remains protected; after every confirmed BUY fill, recalculate the single active SELL; advanced pause/disable/resume/abandon transitions are deferred under FITDIB;
- CG and LPR running concurrently on different markets and the same market, with independent order attribution and investment budgets; prove one strategy cannot consume the other's unused budget, shared reservations prevent double-spend, and no fill is duplicated or inventory oversold;
- production runtime composition from a canonical BUY fill through an owned mixed SELL decision and sole-cycle reservation, followed by terminal fill reconciliation, atomic accounting commit, reservation release and next-cycle gating across the runtime and accounting workflow suites;
- STOP remains durable across failure paths until explicit authorized administrator resolution; the operator facade must expose authorized STOP status and the evidence-backed resolution command. No automatic clear or self-resume is permitted.
- External/manual order isolation while multiple strategies are active.

Use exact decimal strings and meaningful assertion messages. Follow repository TDD: observe each behavior test RED before implementation and GREEN afterward. Never weaken existing Portfolio, Conservative, broker, or safety coverage.

## 14. Conceptual workflow and safety gates

This is the minimum evidence flow, not a finalized order algorithm. The agreed contract and implementation requirements above govern the eventual executable policy.

~~~mermaid
flowchart TD
  A[Operator authorizes market and legacy quantity] --> B[Verify authorization, cost basis, balance and reservations]
  B --> C{Evidence and risk limits valid?}
  C -- No --> X[Block LPR; preserve inventory and orders]
  C -- Yes --> D[Evaluate LPR recovery BUY tranche]
  D --> E[Apply canonical BUY fills to shared Portfolio and LPR attribution]
  E --> F[Reconcile orders, fills, fees and reservations]
  F --> G{Recovery, legacy and combined profitability targets pass?}
  G -- No --> H[Wait before submission; do not authorize the SELL]
  G -- Yes --> I[Validate SELL against authorization and exchange filters]
  I --> J{Submission and ownership gates pass?}
  J -- No --> X
  J -- Yes --> K[Submit through shared Trading Engine and broker]
  K --> L[Apply partial/terminal fills; reconcile unknown outcomes]
  L --> M{Terminal reconciliation and all actual profitability gates pass?}
  M -- No --> X
  M -- Yes --> N[Close reconciled cycle; continue recovery-only when legacy is exhausted]
~~~

The prose is authoritative. BUY cadence and tranche sizing follow the owner-approved Conservative reuse decision recorded in PR #1127. The diagram does not authorize an order type, cancellation policy, residual policy, or lifecycle transition.

## 15. Implementation boundary

LPR-4 shared Trading Engine integration and scoped LPR-5 offline lifecycle verification are complete in PR #1515. PR #1696 completes legacy single-provider routing and LPR-only startup. `LEGACY_POSITION_REDUCER_RUNTIME_ACCEPTANCE_COMPLETE` is `true`, and required exact-head CI passed. LPR is enabled by default; LINEAUSDT is TESTNET-only through its per-market selector. The controlled TESTNET runbook remains CLOSED / PAUSED pending a separate bounded session plan and explicit joint start. Before any LPR exchange session can start:

- Keep `LEGACY_POSITION_REDUCER_RUNTIME_ACCEPTANCE_COMPLETE` true after offline acceptance. `LEGACY_POSITION_REDUCER_CONFIG.enabled` is `true` by default under owner-approved issue #1713 and merged PR #1711. Each market's own `enabled` and `tradingEnvironment` settings remain authoritative for route eligibility. This configuration default does not start Harvester or authorize a TESTNET/LIVE session.
- Restart/replay recovery and third-asset commission valuation are explicitly deferred. A third-asset fee without an approved quote value must fail closed.

### Durable STOP identity compatibility

New STOP facts use producer `LEGACY_POSITION_REDUCER_STOP_WORKFLOW` and reason `LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION`. Historical `RECOVERY_SELLER_STOP_WORKFLOW` / `RECOVERY_SELLER_UNEXPECTED_CONDITION` facts remain readable only for startup restoration and operator resolution. The lifecycle replay test seeds this exact historical producer/reason pair and verifies that the canonical LPR workflow restores the blocker. New events must never write the historical producer or reason; preserving their read path does not make the old identifiers canonical.

### Mixed-SELL reconciliation fact identity

New terminal mixed-SELL reconciliation writes use fact type `LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED` and the `legacy-position-reducer-mixed-sell-reconciled:` fact-ID prefix. Historical `RECOVERY_SELLER_MIXED_SELL_RECONCILED` records remain readable through the operational-state fact validator and projector, but the append boundary rejects new writes using that historical fact type. Preserve the historical read path without re-emitting or rewriting old facts; canonical LPR writes must use the new type and prefix.

A zero-fill terminal SELL has a distinct valid durable boundary: the authoritative order must be `CANCELED`, `REJECTED`, or `EXPIRED`, its executed quantity must be exactly zero, its canonical SELL fill set must be empty, `appliedFillIds` must be an empty array, and `accountingApplied` must be `false`. This fact records terminal order reconciliation only; it does not claim that either financial projection applied a fill. The writer, fact validator and Operational State projector enforce this same contract; the fact validator allows an empty identity array only when it is actually empty, `accountingApplied: false`, and the terminal status is CANCELED, REJECTED or EXPIRED. Any SELL with one or more fills must carry the exact unique canonical fill IDs and `accountingApplied: true`; empty or mismatched fill sets remain invalid. The validator regression suite rejects every malformed combination, including non-empty IDs with `accountingApplied: false`. For CANCELED/EXPIRED replacement, the independent BUY-fill replacement authorization remains mandatory in the terminal accounting workflow; this fact schema does not grant replacement permission.

- STOP is durable for this runtime. An authorized administrator may explicitly clear it only after the cause is fixed, authoritative reconciliation/accounting evidence is complete, and the durable resolution fact is acknowledged. No automatic clear or self-resume is permitted.
- Do not seed Portfolio with synthetic fills or treat wallet balances as LPR inventory.
- Preserve existing CG_coinGrabber and Conservative behavior and all shared Portfolio/broker safety invariants. Any required shared Portfolio extension must be focused, test-first, and preserve canonical exact-once fill accounting.
- Keep future deterministic LPR decisions in pure domain functions and use existing execution/accounting workflows through explicit application ports.
- No TESTNET or LIVE operation is authorized.

## Repricing without an eligible replacement plan

After a confirmed BUY fill, a refreshed target that does not produce an eligible SELL intent is not evidence that the existing SELL should be canceled. Durably latch the Legacy Position Reducer STOP, retain the existing active SELL and the original BUY, and defer repricing. Only cancel the exact owned SELL after an eligible replacement target has been calculated; if STOP persistence fails, fail closed through the user-data safety blocker. A failed durable SELL-intent write before registration must still durably latch the run-local account STOP and block new LPR BUY admission, but must not register a phantom active order or call the broker. For a pure target preview, derive a valid hypothetical ACCUMULATING cycle by clearing the previous SELL identity, terminal order status, terminal reconciliation flag and prior profitability result. Never mutate the real submitted cycle or its reservation during preview.

## Scenario rule identifiers added by the 2026-12-15 coverage audit

- `RS_SELL_PROFITABLE_LIMIT_RESTS_BELOW_MARKET`: an eligible profitable SELL plan is a minimum LIMIT floor, not a market-price trigger; submit at `max(current market, plan floor)` rounded upward, preserving all independent profitability gates.
- `RS_SELL_SUPPORTED_EXCHANGE_FILTERS_MUST_PASS`: validate the actual candidate against all supported price/quantity increments, min/max price, min/max quantity and min/max notional filters. A violation latches STOP; do not adjust, split, retry or classify as dust.
- `RS_SELL_REQUIRED_TRADING_RULES_METADATA_REQUIRED`: missing, stale, contradictory or incomplete required TradingRules metadata fails closed before order submission and latches the configured safety blocker; never substitute guessed/default filters.
- `RS_SHARED_MARKET_VOLATILITY_CONFIGURATION_MUST_AGREE`: strategies sharing a market data stream must agree on the market-level volatility configuration; conflicting values fail readiness rather than allowing strategy-dependent interpretation of one shared market event.

These identifiers are the scenario registry's traceability keys. Each mapped scenario still needs its own expected business result and execution evidence; the identifiers alone do not prove behavior.

## External open orders and LPR market readiness

The account-wide open-orders audit is an aggregate account-readiness record. Its BLOCKED status does not, by itself, suppress every LPR market evaluation. LPR evaluates the symbol-scoped unowned-order signal for the current market. When the effective LPR external-order policy for that market is BLOCK and an unowned order exists on that same symbol, reconciliation is incomplete: the LPR domain decision must be WAIT / RECONCILIATION_INCOMPLETE before creating an order intent. The final submission gate repeats the strategy-aware symbol check.

An explicit LPR pair externalOrdersPolicy takes precedence. When an LPR pair omits the optional policy, the existing shared-market policy remains the fallback, preserving current behavior for markets also used by Conservative. An explicit IGNORE is not overridden by another strategy's BLOCK. External orders remain unowned and untouched; this policy never authorizes adoption, cancellation, or modification.

The production trading-engine composition must provide the account snapshot manager's `hasUnownedOpenOrdersForSymbol` reader. A missing reader is not equivalent to an empty external-order set: when a pair policy is BLOCK, missing ownership evidence fails closed. LPR runtime evaluation and the final shared submission gate both carry strategy identity so explicit LPR pair policy takes precedence over the shared Conservative fallback.
