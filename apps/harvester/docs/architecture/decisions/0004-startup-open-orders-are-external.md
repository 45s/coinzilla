---
title: Startup open orders are external to the current process
status: accepted
type: architecture
owner: harvester
created: 2026-11-15
---

# ADR-0004: Startup open orders are external to the current process

## Status

**Accepted and implemented** in [PR #1166](https://github.com/45s/coinzilla/pull/1166) for [#1157](https://github.com/45s/coinzilla/issues/1157). This decision defines the ownership boundary for orders observed in the account-wide startup snapshot. The implementation and regression coverage are merged into `develop`.

**Related:** [ADR-0001](0001-application-owned-recovery-facts.md), [Journal Operations](../../journal/journal-operations.md), [#654](https://github.com/45s/coinzilla/issues/654), [#1157](https://github.com/45s/coinzilla/issues/1157).

## Context

Harvester starts with a new process-local `OrderRegistry`. It already reads all exchange open orders and durably records the PREFLIGHT account snapshot and open-order observation before market subscriptions.

Before PR #1166, the account snapshot manager made an extra distinction based on client-order-ID shape:

- Manual-looking unmatched orders are classified as external and passed through the configured per-pair `externalOrdersPolicy`.
- Unmatched orders with a Harvester-looking client ID are classified as unresolved prior-process Harvester orders.
- The Conservative engine blocks a market containing one of those unresolved orders regardless of the configured external-order policy.

An order's client-order-ID prefix is not proof that the current process owns it. A previous process may have created it, but that process no longer owns its lifecycle. Treating it as a special recovery case introduces a hidden blocker and makes restart behavior differ from the explicitly configured external-order policy.

## Decision

### 1. Startup snapshot is observation, not adoption

Every exchange order returned by the account-wide open-orders query at startup is external to the current process.

- Record the complete authoritative snapshot through the existing account-audit / Journal durability boundary.
- Do not restore a snapshot order into the current process's `OrderRegistry`.
- Do not adopt, cancel, replace, reprice, or otherwise manage a startup-snapshot order.
- Do not infer current-process ownership from a client-order-ID prefix, symbol, side, price, quantity, or any other shape.
- The current process owns only orders it submits and registers during its own lifetime.

### 2. Apply the configured external-order policy uniformly

Startup-snapshot orders use exactly the same per-pair `externalOrdersPolicy` as other external orders:

- `IGNORE`: the order does not block market-data subscriptions or strategy evaluation.
- `BLOCK`: preserve the existing same-market block behavior. Unrelated markets remain available.
- No separate unresolved-prior-process-Harvester policy or unconditional prefix-based blocker exists.

This ADR does not change the meaning or defaults of `EXTERNAL_ORDERS_POLICIES`.

### 3. Keep audit evidence separate from trading readiness

The open-order snapshot's audit classification (including the existing `readiness` / `blockReasons` fields) is evidence about the snapshot and ownership classification. It is not the user-data readiness flag and must not independently close the trading gate.

A failed, malformed, incomplete, or non-durable required account-wide snapshot remains a real startup failure. This decision removes only the order-ownership/recovery blocker; it does not weaken the requirement to obtain and durably record the snapshot.

### 4. Preserve current-process ownership and external execution safety

- Current-process orders continue through the existing OrderRegistry, lifecycle reconciliation, fill accounting, cancellation and shutdown behavior.
- An execution report for an order not owned by the current process must not be silently attributed to a current-process strategy order or fill.
- Preserve the existing external-execution/accounting-integrity safety behavior. This ADR does not authorize unsafe adoption or fabricated accounting.
- Use authoritative exchange free/locked balances as already provided by the broker snapshot. Never count assets locked in external orders as free inventory.

### 5. Keep Journal as operational evidence

Journal continues to record startup account and open-order snapshots and the existing required durability barriers. It is not made a source of restored order ownership by this decision.

This ADR does not wire historical Journal replay, the retained offline projection/restoration helpers, or historical trade scans into startup. It does not remove existing order-intent, cancellation-intent, snapshot, or shutdown durability requirements.

## Consequences

**Positive:**

- Restart behavior is predictable and follows explicit pair configuration.
- A prior-process `h-` order no longer creates an unconditional hidden market blocker.
- Startup remains simple: snapshot, persist, then run configured strategies.
- Orders already resting on the exchange remain untouched and may fill while Harvester is stopped.

**Trade-off:**

- Harvester deliberately does not manage or reconstruct an order that was open before the current process started. If `IGNORE` is configured, a strategy may submit another order on the same market when its own current-process state and available balances permit it. This is the explicit consequence of treating startup orders as external; the exchange remains authoritative for locked/free balances.
- Any broader decision about restoring historical Portfolio/Position/fill accounting is separate from this open-order ownership contract and must not be smuggled into this implementation.

## Implementation closeout

Implemented and merged in [PR #1166](https://github.com/45s/coinzilla/pull/1166), merge commit `48af5b7670177697a8c1cbcb3bcb0d677cf662d2`. Tracking issue [#1157](https://github.com/45s/coinzilla/issues/1157) is closed.

Every unmatched order in the startup snapshot is external, regardless of client-order-ID prefix. The configured per-market `IGNORE`/`BLOCK` policy applies uniformly. Startup orders are not adopted or modified. Later unmatched execution reports are classified by the current process's generated order-ID namespace: prior-session `h-` IDs remain external and follow the configured policy, while an unmatched current-session ID remains fail-closed. The account-wide snapshot, Journal durability barriers, balance semantics, current-process ownership and shutdown safety remain intact.

Exact-head verification for #1166 passed the Harvester targeted tests (5 configured files), Harvester unit suite (1,630 passed), workspace unit tests, workspace coverage jobs and gate, syntax/actionlint, changed-file ESLint, Markdown style, dependency audit, external documentation links and Utils unit tests. The read-only Binance TESTNET integration job was skipped. No TESTNET/LIVE exchange operation was performed.

## Original implementation requirements — all completed by #1166

1. [x] Remove the prefix-based unresolved-prior-process classification and unconditional engine gate.
2. [x] Route all unmatched startup orders through the existing external-order classification and configured per-pair policy.
3. [x] Remove obsolete state, callbacks and tests once all consumers are migrated.
4. [x] Add deterministic tests for Harvester-prefixed startup orders under both `IGNORE` and `BLOCK`, including unrelated-market isolation.
5. [x] Preserve durable snapshot ordering, fail-closed snapshot errors, current-run order ownership, and external execution safety.
6. [x] Update the source, tests, this ADR, Journal operations and roadmaps together.

No TESTNET or LIVE exchange operation is required or authorized by this decision.

## Emergency BUY pause interaction

[ADR-0005](./0005-emergency-buy-pause.md) does not weaken this ownership boundary. Emergency BUY pause cancellation is restricted to active BUY orders already owned by the current process's OrderRegistry. An order observed only in the startup account-wide open-order snapshot remains external and is never adopted, canceled or modified by the emergency BUY controls.
