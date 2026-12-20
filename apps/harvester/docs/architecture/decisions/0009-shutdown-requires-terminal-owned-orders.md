# ADR-0009: Process shutdown requires terminal proof for every Harvester-owned order

> **Historical decision only:** The global requirement that every Harvester-owned order be terminal was superseded by ADR-0010. It must not be used to justify generic SELL cancellation or to block a strategy-approved, covered Recovery SELL.

- **Status:** Superseded by [ADR-0010](0010-preserve-strategy-verified-resting-sells-on-shutdown.md) (2026-12-20)
- **Date:** 2026-12-14
- **Owners:** Harvester
- **Related:** [ADR-0004](0004-startup-open-orders-are-external.md), [ADR-0006](0006-market-pause-cancels-owned-buys.md), [ADR-0008](0008-strategy-safety-pause-cancels-owned-buys.md), [issue #1186](https://github.com/45s/coinzilla/issues/1186), [incident #2123](https://github.com/45s/coinzilla/issues/2123)

## Context

A cancellation request is not proof that an exchange order is terminal. A successful HTTP/API response may be stale while the exchange order remains OPEN, and cancellation may race with a full or partial fill. A valid recovery SELL can also remain OPEN by design. That recovery-coverage policy is not a process-shutdown terminal condition.

The December 13, 2026 TESTNET capture recorded LINK BUY `631080` and ADA BUY `202333` as OPEN before shutdown evidence ended. The capture does not establish their final exchange states or prove that the process exited with either order open. Source review nevertheless found two unsafe code paths: the initial Conservative owned-BUY cancellation stage discarded its returned blocker array, and Conservative shutdown safety did not classify OPEN/PARTIALLY_FILLED SELLs as unresolved when recovery coverage was valid.

## Decision

1. **Close admission first.** Every enabled strategy must stop new decisions and prevent new BUY submissions before owned-order cancellation begins. A late fill invalidates prior safety proof and requires reconciliation again.
2. **Cancel by proven owner.** Enumerate only orders in Harvester's shared owned-order registry and resolve the canonical strategy owner. Never cancel an external/manual order or an order whose ownership is not proven.
3. **Await terminal proof.** For each owned active order, await the owning strategy's cancellation workflow and reconcile the authoritative exchange order and fill history. A cancellation acknowledgement alone is insufficient. Reconcile full/partial fill races through the canonical accounting path exactly once, including fees/commissions.
4. **Retry safely and bound work.** Transient failures may be retried only after reconciling current order state. Retries and participant work are bounded by the coordinated shutdown deadline. A timeout, unknown state, missing exchange data, failed fill reconciliation, or missing owner-specific cancellation participant is an explicit incomplete result.
5. **Require zero unresolved registry orders globally.** After all strategy participants report safe, inspect the shared owned-order registry. Every registered order must have an authoritative terminal status (`FILLED`, `CANCELED`, `EXPIRED`, or `REJECTED`). Any other status, or an active order whose owner cannot be resolved, blocks shutdown. If the shared registry capability is absent or returns an invalid collection, the proof fails; if any strategy invalidates its safety marker after the final order sweep, shutdown also fails. This terminality proof remains mandatory when strategy trading is disabled if the trading engine and its registry still exist; a missing ownership-lookup capability leaves an active order ownership-ambiguous and therefore unsafe. This final cross-strategy barrier prevents a missing or incorrectly scoped participant from being silently skipped. Omitted market scopes on owner-wide shutdown operations mean all registered markets, including SELL cancellation/reconciliation operations; they must not be silently narrowed or converted into a fabricated empty-market scope.
6. **Never downgrade failure.** Later cleanup, logging, journal flush, broker disconnect, or process completion cannot override a failed safety proof. Preserve order identities, strategy, market, side, last known state, cancellation attempts and reconciliation result in the incomplete-shutdown report. Keep the process/lifecycle safety barrier and expose failure to the supervisor.
7. **Preserve retryability.** Repeated shutdown signals reuse the in-progress shutdown operation. An incomplete shutdown retains unresolved evidence so a later safe attempt can reconcile and retry; it must not reset/delete trading data or forget unknown orders.

## Process shutdown versus market-level recovery

ADR-0008's Recovery SELL exception applies only to the market-level strategy safety pause. It does not permit an OPEN Recovery SELL to remain at the exchange after process shutdown. The process shutdown policy supersedes any recovery-coverage exception: all bot-owned orders must be terminal before success.

## Current implementation boundary

The Conservative participant retries only per-market owned-order reconciliation, cancellation, or SELL-terminality failures within its bounded pass limit, and only after the failed market remains unsafe. Each retry begins with fresh order reconciliation. An initial owner-wide BUY-cancellation failure forces the first per-market pass across every enabled market; subsequent passes target only markets that remain unsafe. Journal durability, user-data drain, recovery-input, and recovery-coverage failures are not retried by this loop and remain immediate fail-closed blockers. The latest specific blocker evidence is preserved when a retry does not prove safety.

The shared-registry shutdown workflow enumerates registered strategy owners and dispatches BUY cancellation, SELL cancellation, and reconciliation of still-nonterminal orders with an explicit owner scope. LPR SELL cancellation retains its Position/cycle ownership validator and terminal-fill accounting boundary; GC-aggressive SELL fills are reconciled through the shared execution path without invoking Conservative recovery-cycle completion. Terminal fills are reconciled by the owning cancellation/event transition and are not blindly reprocessed by a generic terminal-order pass.

After all participants complete, the final safety phase performs another owner-wide BUY and SELL cancellation sweep across every registered market, reconciles any still-nonterminal owned orders, and re-proves all strategy participants before the final registry read. The initial participant proof, final owner-wide sweep and participant re-proof share one 120-second deadline measured from the shutdown request. Each phase receives only the remaining budget; a later phase never receives a fresh 120-second allowance. Orders with unproven ownership are never cancelled and keep the final global proof unsafe. The global barrier must not be weakened or bypassed by broadening a different strategy's cancellation workflow.

## Consequences

- Successful process shutdown means no Harvester-owned exchange order may remain open, pending, partially filled, cancel-pending, unknown, or ownership-ambiguous.
- External/manual orders remain untouched.
- An incomplete shutdown is an explicit safety outcome, not a warning and not successful process completion.
- Inventory may remain in application state after its exchange orders are terminal; this ADR does not authorize data deletion, reset, or automatic liquidation.
- Recovery SELL coverage is a trading invariant during runtime, not an exception to process-shutdown order terminality.
