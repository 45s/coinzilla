# ADR-0010: Process shutdown preserves strategy-verified resting SELLs

- **Status:** Accepted
- **Date:** 2026-12-20
- **Owners:** Harvester runtime and strategy maintainers
- **Related:** [ADR-0009](0009-shutdown-requires-terminal-owned-orders.md) (superseded), [JOURNAL_OPERATIONS.md](../../JOURNAL_OPERATIONS.md), [shutdown contract #1186](https://github.com/45s/coinzilla/issues/1186), [implementation PR #2215](https://github.com/45s/coinzilla/pull/2215)

## Context

ADR-0009 required every Harvester-owned order to be terminal before process shutdown. That global terminality rule conflicts with the shutdown contract in `JOURNAL_OPERATIONS.md`: an eligible Recovery SELL is part of the safety obligation, not generic cleanup. A valid owned SELL may remain OPEN or PARTIALLY_FILLED after the Harvester process stops.

The implementation amplified the conflict in two places:

1. The Conservative shutdown participant reconciled Recovery SELLs and proved final coverage, then ran a generic owned-SELL cancellation and terminality pass.
2. The application-wide final owned-order sweep invoked the same generic SELL cancellation operation and rejected any remaining non-terminal owned order.

This could cancel a SELL that already covered the final recovery obligation, remove protection after the coverage proof, and make the following safety proof fail. It also allowed the final sweep to cancel SELLs owned by another strategy because it operated across the shared order registry.

## Decision

1. **Shutdown gates BUYs, not eligible Recovery SELLs.** Activate the strategy BUY shutdown gate before shutdown work begins. Reject new BUYs, trailing-BUY replacements, retries and ordinary BUY evaluations at the final broker boundary. An eligible shutdown Recovery SELL remains admissible through the recovery-only path, subject to normal strategy safety, ownership, inventory, exchange-filter and price-freshness checks. A hard strategy safety pause is never bypassed.

2. **Keep reconciliation services alive while resolving owned BUYs.** Market-price/book intake, user-data intake, operator control and broker connectivity remain available while registered Harvester-owned BUYs are canceled and pending identities, canonical cancellation outcomes, racing fills and actual commissions are reconciled.

3. **Cancel a Recovery SELL only when its final plan requires replacement.** The owning strategy must first prove that the active SELL is stale, undersized, overcommitted or otherwise unable to cover the final recovery plan. Before cancellation, persist the cancellation intent, prove canonical ownership and scope, obtain a canonical terminal order, reconcile its complete terminal fill history and actual commissions exactly once, then submit the replacement SELL. Never cancel a covered SELL merely to make the order registry empty.

4. **Re-prove coverage after accepted user-data work drains.** After Recovery SELL replanning, audit remaining quantity and net proceeds against the final recovery obligation and configured profit target, including actual commissions. Drain accepted user-data events and verify that no late BUY evidence invalidated the coverage. Late evidence requires reconciliation, Recovery SELL replanning and a new coverage proof.

5. **The application-wide final sweep cancels owned BUYs only.** It performs canonical order reconciliation with `recoveryMode: true` (so reconciliation cannot run ordinary strategy transitions) but does not generically cancel SELLs. A known-owned OPEN or PARTIALLY_FILLED SELL may remain only after its owning strategy participant reports SAFE_TO_SHUTDOWN with its strategy-specific coverage and accounting proof. Ownership-ambiguous orders and SELLs in PENDING, UNKNOWN, cancellation-pending or otherwise unverifiable states remain blockers. External/manual orders are never adopted, canceled or modified by shutdown.

6. **Retain the final shutdown barriers.** After the BUY cancellation/reconciliation sweep, re-prove every strategy participant, fence new market callbacks, drain accepted market and user-data work, re-prove safety, and durably publish CLOSING. Publish STOPPED and release process locks only after runtime services and Journal cleanup are confirmed. If any proof fails, retain the required services and locks and report the exact blocker.

7. **A resting exchange order survives process shutdown.** A covered SELL may continue to execute on the exchange while the Harvester is stopped. This ADR does not authorize adopting an open order in a new process session; startup ownership and external-order policy remain governed by ADR-0004 and the configured external-orders policy.

## Consequences

- A valid Recovery SELL is never blocked solely because shutdown has started and is not canceled solely to satisfy a global terminal-order count.
- A covered resting SELL is compatible with SAFE_TO_SHUTDOWN; an uncovered, stale, ambiguous or unreconciled SELL is not.
- BUY cancellation, fill/commission reconciliation, late-evidence handling, strategy-specific safety proof, CLOSING durability and STOPPED durability remain mandatory.
- The application-wide order registry is no longer used as a reason to cancel every SELL. Strategy participants own SELL validity; the shared sweep owns BUY cancellation and canonical reconciliation.

## Implementation and regression evidence

The implementation is enforced by:

- `src/strategies/coin-grabber/conservative/bootstrap/create-shutdown-participant.js`: final Recovery SELL coverage proof and accepted user-data drain; no generic SELL cancellation/terminality pass.
- `src/strategies/coin-grabber/conservative/use-cases/create-shutdown-recovery-workflow.js`: strategy-scoped Recovery SELL reconciliation and coverage.
- `src/strategies/legacy-position-reducer/use-cases/create-shutdown-sell-coverage-workflow.js` and `bootstrap/create-shutdown-participant.js`: refreshed LPR sell-plan coverage proof for enabled LPR markets.
- `src/shared/application/create-owned-buy-shutdown-workflow.js`: owned-BUY cancellation and side-effect-free canonical reconciliation with `recoveryMode: true`; active SELLs are reconciled but do not need to become terminal.
- `src/bootstrap/shutdown/lifecycle/prove-strategy-safety.js`: preserves known-owned resting SELLs only for registered strategy participants, then re-proves strategy safety.
- `src/bootstrap/shutdown/lifecycle/prove-strategy-safety.test.js` and `src/strategies/coin-grabber/conservative/bootstrap/create-shutdown-participant.test.js`: regression coverage for preserving a covered active SELL, rejecting ownership-ambiguous SELLs and invalidating coverage after late BUY evidence.

The offline regression suite is the acceptance boundary. No LIVE or TESTNET order mutation, exchange cancellation, or process control is part of this change.
