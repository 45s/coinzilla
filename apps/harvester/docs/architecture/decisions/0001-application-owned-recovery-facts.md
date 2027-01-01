---
title: Process-restart recovery durable-fact contract
status: accepted
type: architecture
owner: harvester
created: 2026-11-11
---

# ADR-0001: Application-owned durable facts for process-restart recovery

## Status

> **Current execution priority (2026-11-27): DEFERRED / SECONDARY.** Trading correctness is the only active P0. This accepted architecture record does not authorize implementation or expansion of recovery/facts work while the trading runtime is failing. It is not a prerequisite or acceptance gate for fixing current-process trading.

**Accepted — target architecture contract.** This decision freezes the recovery boundary and minimum durable-fact guarantees. It does not implement startup restoration, enable replay, or authorize unattended process restart.

> **Terminology note (2026-11-14):** This ADR retains its original title and durable-fact vocabulary as part of the accepted architectural record. The current application-facing component name is **Operational State Store**; current setup instructions and commands are maintained in the implementation section below and the Harvester operator documentation.

**Startup open-order clarification (2026-11-15):** [ADR-0004](0004-startup-open-orders-are-external.md), implemented in PR #1166, is the specific decision for orders present in the account-wide startup snapshot. Those orders remain external to the new process and follow the configured per-pair policy; they are not restored into its `OrderRegistry`. This does not decide historical fill/Portfolio reconstruction, which remains separately tracked by #654.

**CLOSING open-order clarification (2026-11-22):** The existing `ACCOUNT_OPEN_ORDERS_CAPTURED` fact and `account.open_orders_captured` Journal event also carry the account-wide CLOSING snapshot after strategy safety proof and before shared-service teardown. CLOSING uses a monotonic local `observedAt` value because the broker's account-wide open-order query does not expose an authoritative exchange source timestamp. A failed, partial, or malformed read is persisted as `BLOCKED` with `CLOSING_OPEN_ORDERS_CAPTURE_FAILED`; the paired CLOSING balance audit is `INCOMPLETE`. This evidence is audit-only and does not enable process-restart restoration, adopt external orders, or authorize order mutation.

**Owner:** Harvester

**Tracking:** [#654](https://github.com/45s/coinzilla/issues/654), umbrella [#626](https://github.com/45s/coinzilla/issues/626)
**Evidence:** findings F-035 through F-044 in [AUDIT_FINDINGS.md](../../archive/audits/reports/AUDIT_FINDINGS.md) and the [2026-11-10 restart-recovery audit](../../archive/audits/reports/2026-11-10_18-44-49_restart-recovery-audit.md).

## Context

The current startup composition creates fresh in-memory `Portfolio`, `RecoveryLedger`, and `OrderRegistry` state. It does not read previous Journal sessions or invoke the retained offline projection, restoration, and reconciliation helpers. Restart restoration is therefore not implemented.

The retained helpers are useful foundations, but they are not safe to wire into startup unchanged:

- F-035/F-040: the current Journal reader does not recursively discover the nested per-process session layout, and same-second sessions can be ordered by random session ID rather than actual chronology.
- F-036: account-wide external open orders are an ownership classification, not a blanket startup rejection. External orders must remain unowned and untouched; same-symbol conflicts still need narrow strategy protection. An actual unowned execution is a safety blocker.
- F-037/F-028/F-029: applied fills and safety pauses are not guaranteed durable before in-memory progression, while the Journal evidence contract explicitly forbids adding blocking Journal I/O to fill accounting and market/broker-event paths.
- F-038/F-041: the retained restore path has cost-basis and cycle-completion gaps. A full SELL alone does not prove that a recovery cycle completed or that retained inventory was allocated.
- F-039: exact third-asset commission facts, quote valuation, live/replay parity, fee-asset reconciliation, and invalid-fee atomicity are covered by merged PRs [#990](https://github.com/45s/coinzilla/pull/990), [#1001](https://github.com/45s/coinzilla/pull/1001) (which explicitly superseded closed-unmerged [#995](https://github.com/45s/coinzilla/pull/995)), and [#1002](https://github.com/45s/coinzilla/pull/1002). This does not make Journal replay a supported startup path.
- F-042: valid middle records can be deleted without the current Journal reader detecting a gap.
- F-043/F-044: the projector can ignore recorded safety-failure events and rejects valid `RECOVERY` snapshots emitted by normal reconnect handling.

The current Journal is an operational evidence observer. Its existing mandatory PREFLIGHT/CLOSING and pre-side-effect order/cancel flush barriers remain in force under [Trading First](../../operations/trading-first.md). Those existing barriers do not make Journal a complete, crash-consistent trading-state ledger.

## Decision

### 1. Separate authoritative recovery facts from Journal evidence

Introduce one **application-owned durable-fact port** for restart-critical facts. The port belongs at the Harvester application boundary and is implemented by an infrastructure adapter.

- The durable-fact store is the only local source from which restart recovery may reconstruct trading state.
- The Journal remains a separate operational observer. Its optional evidence delivery must not become the durable-fact write path or gain new blocking calls from fill accounting, strategy evaluation, market processing, or broker-event callbacks.
- Preserve every currently mandatory Journal barrier until a separate implementation change explicitly migrates and verifies that boundary. This ADR does not weaken or remove them.
- Domain entities and policies remain independent of Journal, EventBus, filesystem, database, and storage adapters. Application use cases coordinate the durable-fact port through injected dependencies.
- Do not create a generic event-sourcing framework or a second set of Portfolio/RecoveryLedger accounting rules.

### 2. Use one append-only fact stream with a committed head

The smallest accepted storage shape is one append-only durable-fact stream per Harvester installation, independent of the per-process Journal session directories, plus a small committed-head manifest.

Each record has a versioned envelope containing:

- A global monotonically increasing `sequence` across process restarts, encoded as a canonical base-10 string (no leading zeroes except `0`) so JavaScript number rounding cannot change ordering.
- A stable `factId`; execution facts additionally retain the canonical fill identity (market plus exchange trade ID).
- `schemaVersion` and the originating `runtimeSessionId`.
- A recorded-at timestamp for diagnostics only; timestamps and random session IDs are never the ordering authority.
- A typed, allowlisted `factType` and bounded `data` payload.
- The previous record digest and the current record digest, calculated with SHA-256 over a versioned canonical UTF-8 JSON serialization. Object keys are recursively sorted, array order is preserved, and exact decimal amounts remain strings.

The committed-head manifest records its format version, the last committed sequence, and the last committed digest. The genesis record is created only by an explicit one-time initialization operation; normal startup never creates a new empty ledger when files are missing. A write is acknowledged as durable only after:

1. The complete canonical record has been appended and the log file has been synced.
2. The matching committed-head checkpoint has been appended to the manifest journal and the manifest file synced.
3. Startup/append verification confirms the fact-log head and final manifest checkpoint agree, including both digest chains.

A fact record beyond the committed-head manifest journal, a checkpoint ahead of the fact log, a missing or malformed stream, a partial/torn record, a sequence gap, a digest mismatch, or tail truncation is an unresolved integrity failure. Do not truncate, repair, skip, or reinterpret it as an empty history automatically. An uncertain write result is not success and must not be blindly retried with a new fact identity. Fresh verification, history reads, and append preflight classify a newly detected ledger inconsistency as `DURABLE_FACTS_INTEGRITY_FAILED`; `DURABLE_FACTS_COMMIT_UNCERTAIN` is reserved for an append whose commit outcome is uncertain (or a same-instance operation fenced by that prior uncertain append). The store remains write-fenced after an integrity failure.

The filesystem regression suite exercises both process-restart boundaries independently: a synced fact with no matching manifest checkpoint remains uncommitted and is rejected by fresh verification; a fully synced manifest checkpoint whose caller acknowledgement is lost can be accepted only after fresh verification and an idempotent retry using the same fact identity and payload. These cases are intentionally not repaired or normalized during startup. A process-startup integration test composes the real startup preparation path with the filesystem store and confirms that this inconsistent state is rejected before broker-capable startup, with both streams left byte-for-byte unchanged.

The global sequence and committed head avoid relying on directory enumeration, filename timestamps, or UUID lexical order for new authoritative history. The old Journal directory tree still needs explicit discovery when it is examined for legacy evidence or a one-time baseline assessment.

### 3. Persist facts; derive mutable trading projections

Persist the minimum immutable facts needed to reconstruct and reconcile state:

| Fact | Required contents and ordering |
| --- | --- |
| Process boundary | Process-start identity and a clean-stop marker written only after the durable store and runtime shutdown are confirmed. A missing clean-stop marker means the prior process ended uncleanly; recovery-enabled restart requires full exchange reconciliation. With process recovery disabled, prior process state is not restored and a fresh process may trade only after its own account PREFLIGHT and current-process user-data readiness, with prior-session orders/fills remaining external under ADR-0004. `PROCESS_STARTED` binds the current store runtime session to the configuration fingerprint; `PROCESS_STOPPED` records whether shutdown completed cleanly. Production `main()` creates the store with the immutable process runtime-session ID and verifies its hash chain, manifest, and private permissions before Journal composition or broker-capable runtime startup. It fails closed with an instruction to run the separate one-time genesis command when the ledger is absent or corrupt. The explicit `operational-state:init -- --confirm-initialize` command acquires the same broker-wide and Journal process locks before calling `initialize()`; normal startup never creates genesis or repairs missing history. |
| Configuration baseline | Schema version, strategy mode, enabled market set, and a non-secret fingerprint of every strategy setting that affects decisions. Never persist credentials. The initial `CONFIGURATION_BASELINE` stores only a SHA-256 fingerprint, strategy name and canonical configured market symbols; an incompatible fingerprint requires an explicit, tested migration or operator resolution. |
| Order submission intent/outcome | Stable `clientOrderId`, market and canonical market identity, side, order type, positive exact decimal price/quantity strings using the canonical entity representation, relevant immutable parameters, and the broker acknowledgement or classified rejected/unknown outcome. The intent must be durable before broker placement. The initial intent fact identity is deterministically derived from the client order ID (`order-submission-intent:<clientOrderId>`); reusing it with changed economic data is an integrity failure. Persist each classified outcome before local acknowledgement/failure handling, with a stable identity derived from client order ID and outcome. An acknowledged outcome carries broker order identity, canonical status and any execution already visible in the broker response; unacknowledged outcomes preserve PENDING state without inventing a broker identity. Definite rejection is recorded as `REJECTED` only for an explicit broker classification (`POST_ONLY_WOULD_TAKE` on LIMIT_MAKER or `DEFINITE_EXCHANGE_FILTER_REJECTED` without an unknown outcome); other failed broker responses remain `REJECTED_OR_UNKNOWN`, and transport/acknowledgement uncertainty remains `UNKNOWN`. When the durable intent/outcome callbacks are configured, both are required: intent is committed before broker placement, and the outcome is committed before local acknowledgement or failure handling. Production Conservative composition explicitly requires this pair whenever the Operational State Store is configured, maps its application callbacks to the executor's canonical `onDurableSubmissionIntent` / `onDurableSubmissionOutcome` options, and passes a required-durability flag to the executor. The engine rejects an incomplete callback pair before activation, and the executor independently fails closed if the required pair is absent; a missing callback is never permission to submit. An outcome-write failure after a broker call is surfaced as UNKNOWN and blocks local progression. If the pre-broker intent barrier fails after local PENDING registration, the executor removes that registration through the existing deferred-submission port before returning the durability error. |
| Cancellation intent/outcome | Client/broker order identity and expected canonical state. The intent must be durable before broker cancellation; it preserves the exact expected canonical order state and a stable identity derived from client order ID, reason, status and executed quantity. The result preserves confirmed terminal states, still-active NOT_CANCELED, NOT_SENT, OUTCOME_UNKNOWN and UNCONFIRMED distinctly; unknown outcomes never invent a canonical terminal state. The Journal cancellation-intent event must be synchronously accepted and durably acknowledged through `flushWrites()` before each broker cancellation RPC, regardless of whether the optional Operational State Store is enabled. When the Operational State Store is configured, its cancellation intent/outcome callbacks are an additional required barrier: the intent is committed before broker I/O, and its classified result is committed before mutating the owned-order registry. All three owned-order cancellation paths (recovery SELL replacement, trailing BUY repricing, and safety-driven BUY cancellation) use the same Journal barrier and, when configured, the same Operational State barrier with stable idempotent fact identities; an uncommitted/ambiguous result blocks broker I/O or registry progression and is handled as NOT_SENT or OUTCOME_UNKNOWN. |
| Execution fact | Stable fill/trade/order identities, symbol, side, exact price, base quantity and quote quantity, execution time when supplied, liquidity role, and every actual commission amount/asset identity. Third-asset commissions retain their exact historical quote valuation and quote-asset identity. The fact must be durable before applying the fill to in-memory accounting or allowing subsequent strategy progression. Its identity is deterministically derived from the canonical fill identity (`execution-fill-applied:<marketId>:<tradeId>`). The durable payload includes fill/trade/broker/client-order IDs, canonical market and asset IDs, exact price/base/quote quantities, liquidity role, optional execution time, commission completeness, and every commission's exact asset amount plus optional historical quote valuation. Preserve commission completeness, every amount/asset identity, and nullable exact quote valuation without reconstructing fees from current prices. |
| Recovery-cycle outcome | Explicit `COMPLETED` or `NOT_COMPLETED` outcome tied to the exact cycle and terminal SELL identity. A completed outcome includes realized net profit and the exact retained/free allocation, including validated exchange-constrained dust. It must be durable before resetting basis or scheduling the next BUY. The completion fact carries a deterministic cycle ID derived from the market, applied-fill boundary and exact cycle accounting totals, so replay can distinguish completed cycles without using Journal history. The Portfolio workflow awaits this append before publishing either immutable accounting projection; append failure leaves both previous references intact. A full SELL without a proven outcome remains unresolved. |
| Strategy control and safety | Operator pause/resume facts retain request ID, actor ID, and canonical symbol; strategy pause/resume facts retain canonical symbol, reason, and a unique transition identity. Safety-blocker facts have a stable SHA-256 identity derived from explicit ACCOUNT or MARKET scope, reason code, and the triggering evidence digest. A separate resolution fact references that blocker identity, records a resolver identity prefixed by `reconciliation:` or `operator:` and either AUTHORITATIVE_RECONCILIATION or OPERATOR_ACTION plus a SHA-256 evidence digest distinct from the triggering evidence; it is rejected unless the raised fact is already committed. A blocker is never cleared merely because a process restarted. The serialized user-data boundary raises market-scoped blockers for actual unowned executions and terminal accounting failures; passive external NEW/open-order observations do not create sticky account-wide blockers. |
| Account reconciliation | `ACCOUNT_SNAPSHOT_CAPTURED` stores phase, source timestamp, audit status/reasons, exact asset count, and every returned asset exactly once with canonical asset code plus exact free, locked, and total decimal strings; total must equal free plus locked. Its stable identity is phase + source timestamp + a digest of the asset-code set. `ACCOUNT_OPEN_ORDERS_CAPTURED` stores phase, observation timestamp, readiness, exact order count, every account-wide open order with canonical identity/side/type/status and exact quantities, and explicit block reasons; its stable identity is phase + observation timestamp. Counts, duplicate identities, status/readiness combinations, and exact amounts are validated before append. Application recorders use immutable phase/source-time identities and require the store's durable acknowledgement. When an initialized store is injected, the account snapshot manager commits each balance/open-order fact before publishing its corresponding existing Journal event and before the Journal flush/readiness barrier. An incomplete/blocked snapshot is durable evidence of incompleteness, never an empty or READY account. |
| Operator-verified market-history coverage | A per-symbol `MARKET_HISTORY_COVERAGE_CONFIRMED` fact containing canonical symbol, earliest covered timestamp, verification timestamp, SHA-256 digest of the reviewed evidence artifact, and a non-secret verifier identity. Coverage is append-only and monotonic: later facts may widen coverage backward but may not narrow it or move verification time backward. This fact proves only the named market and never proves the historical account-wide market universe. |

Do not persist mutable `Portfolio`, `Position`, `RecoveryLedger`, or reservation totals as competing authorities. Rebuild them deterministically from execution facts and explicit cycle outcomes through the existing canonical accounting workflow. Reconstruct active/free inventory from those same facts and outcomes. Derive order commitments/reservations from durable order intents plus canonical exchange order state; do not independently persist a second mutable counter that can diverge.

Duplicate fact delivery is idempotent only when the stable identity and every economic fact match. Reuse of an identity with changed order, quantity, price, commission, or valuation facts is a hard integrity failure.

### 4. Define the acknowledgement and failure boundary

- Before an exchange side effect, its immutable intent must be durably acknowledged. If the durable-fact write is missing, failed, or uncertain, do not call the broker.
- For a confirmed exchange execution, the canonical execution fact must be durably acknowledged before the in-memory Portfolio/RecoveryLedger transition is committed and before another strategy decision or order side effect can proceed.
- A durable execution fact followed by a process crash before projection is replayed through the same canonical accounting workflow. A crash after projection must not apply the same fill twice.
- If an execution has occurred but its durable fact cannot be committed, the exchange action cannot be undone: close the trading gate, retain actionable diagnostics, and require canonical exchange reconciliation. Never continue as though the fill was safely recorded.
- If a durable write or integrity check is uncertain, do not advance the committed head, invent a replacement fact ID, or acknowledge success. A process session without a confirmed clean-stop marker is treated as unclean.
- A safety blocker is durable state. It is cleared only by a separate durable resolution fact after the required authoritative reconciliation or explicit operator action.

### 5. Restore behind a closed startup readiness gate

Every process starts with strategy evaluation and order submission disabled. Recovery is a distinct application readiness gate, not a side effect of broker connectivity or market subscription.

The gate may open only after all of the following succeed:

1. Validate the complete durable-fact stream, committed-head manifest journal, schema versions, process boundaries, global ordering, stable identities, and configuration compatibility.
2. Build a candidate projection deterministically and idempotently. Validate Position cost basis, RecoveryLedger, active/free inventory, completed-cycle outcomes, order ownership, reservations, strategy-control state, and sticky blockers before publishing any candidate state.
3. Reconcile every restored owned order by durable `clientOrderId` and canonical exchange identity/status. Reconcile complete available execution history and exact fill/commission parity; never infer ownership from symbol/side/price/quantity shape alone.
4. Reconcile current account-wide open orders and exact free/locked balances for all relevant assets, including third-asset commission assets. Compare outstanding commitments and reservations without double-counting snapshot-relative balances.
5. Prove the historical market universe and exchange-history coverage required by the chosen baseline. The current exchange catalog and symbol-scoped `getFills()` helper do not prove coverage of delisted/unknown historical symbols or an undocumented retention horizon. A caller-supplied `marketUniverseComplete: true` is not proof. A `MARKET_HISTORY_COVERAGE_CONFIRMED` fact can attest only to a reviewed per-market interval; it cannot be used to infer coverage for any other symbol.
6. Confirm every sticky blocker has an explicit durable resolution and no unresolved order, fill, cycle, account, or ownership discrepancy remains.

If any step is incomplete, ambiguous, unsupported, inconsistent, or unavailable, readiness remains closed with an actionable reason. No partial candidate state is published to the trading engine.

### 6. Preserve the external-order policy

- External/manual orders remain unowned. Never auto-adopt, cancel, or modify them.
- An external open order is not by itself a blanket global startup rejection. A conflicting unowned order on an enabled symbol defers strategy activity for that symbol; unrelated symbols may remain eligible only when account balances, shared-asset commitments, and all other account-level safety checks reconcile.
- An actual unowned execution is a sticky safety blocker until authoritative reconciliation resolves it.
- A prior Harvester order without a matching durable intent is not adopted by guessing. It is treated as unowned/ambiguous and follows the same conservative conflict policy.
- If an unowned order or unexplained balance movement makes account-wide reconciliation incomplete, the affected readiness remains blocked. Do not disguise an unresolved account-level conflict as a symbol-only issue.

### 7. Treat pre-contract Journal history as evidence, not trusted state

Existing Journal sessions predate the authoritative durable-fact stream and lack the global sequence/committed-head integrity guarantee. They may support forensic review and an operator-assisted baseline assessment, but must not be silently promoted to complete authoritative history.

A one-time baseline may be established only after the operator has reconciled the relevant account state and available exchange history, resolved ownership/commission/cycle ambiguities, and explicitly accepted the resulting starting state. If historical market-universe or retention completeness cannot be proven, the system remains blocked and requires operator intervention. A successful Journal parse, a PREFLIGHT snapshot, or an empty result is not proof of complete history.

## Recovery boundary

```mermaid
flowchart TD
    A[Process starts; trading gate closed] --> B[Validate durable log and committed head]
    B --> C{Complete, ordered and compatible?}
    C -->|No| X[BLOCKED: operator reconciliation]
    C -->|Yes| D[Build candidate state from immutable facts]
    D --> E[Reconcile owned orders and complete available fills]
    E --> F[Reconcile balances, fee assets and account-wide open orders]
    F --> G{All history, ownership and accounting checks proven?}
    G -->|No| X
    G -->|Yes| H[Resolve only explicitly cleared safety blockers]
    H --> I[READY: publish candidate and allow strategy]
    I --> J[External same-symbol conflict]
    J --> K[Defer that symbol; leave external order untouched]
```

The diagram describes the accepted target contract, not current runtime behavior. The canonical Conservative rules remain in [the Conservative Domain Specification](../../strategies/conservative/conservative-domain-specification.md).

## Alternatives considered

1. **Treat the existing Journal as the recovery authority.** Rejected. It is an observer under a non-blocking evidence contract, does not provide the required global sequence/committed-head integrity, and has session-discovery and ordering defects. Changing its semantics implicitly would violate the existing contract and expand its responsibility.
2. **Persist only Portfolio/RecoveryLedger snapshots.** Rejected. Snapshots alone cannot explain in-flight submission/cancellation outcomes, fills around a crash, cycle completion, sticky blockers, or exact order ownership. They also risk creating a second accounting authority.
3. **Build a generic event-sourcing framework or introduce a database immediately.** Rejected for this scope. The first implementation needs one narrow application-owned fact port, one append-only stream, and one pure projection/reconciliation path; additional abstractions or infrastructure are not justified by current requirements.
4. **Keep the current fresh-memory startup and rely on PREFLIGHT balances.** Rejected as a recovery design. Balances/open orders cannot reconstruct prior cost basis, fill identities, reservations, cycle outcomes, or safety pauses.

## Consequences

- Restart recovery remains **disabled** until the later roadmap steps are implemented, audited, tested, and accepted.
- The current runtime, Journal behavior, and mandatory Journal barriers are unchanged by this decision.
- The next delivery step is a deterministic offline recovery test harness. It must test the accepted fact contract and crash boundaries before any production recovery code is wired.
- Legacy Journal history cannot be assumed complete; a safe one-time baseline may require operator-assisted reconciliation.
- Full historical market-universe and exchange-retention completeness remain unresolved release blockers.
- No Binance connection, TESTNET/LIVE account query, order placement/cancellation, or trading-process restart is part of this decision.

## References

- [Harvester process-restart roadmap](../../../ROADMAP.md#current-priorities)
- [Process-restart reconciliation issue #654](https://github.com/45s/coinzilla/issues/654)
- [Recovery reliability issue #626](https://github.com/45s/coinzilla/issues/626)
- [Harvester Journal Operations](../../journal/journal-operations.md)
- [Harvester Journal Evidence Contract](../../journal/journal-evidence-contract.md)
- [Harvester Trading First](../../operations/trading-first.md)
- [Findings register F-035–F-044](../../archive/audits/reports/AUDIT_FINDINGS.md)

## Filesystem durability support

The filesystem adapter uses two append-only newline-delimited streams:

1. `facts.jsonl`: append the canonical fact record and sync the file.
2. `manifest.jsonl`: append a committed-head checkpoint that references the exact fact sequence/digest and chains to the previous checkpoint; sync this file before returning `durable: true`.

The committed-head manifest is therefore an append-only checkpoint journal, not a replace-in-place JSON document. Append commits sync the two regular files and do not rely on directory fsync or atomic rename for every append. Genesis initialization has a separate directory-entry durability barrier: after syncing the genesis fact and manifest, it fsyncs each parent directory that owns a newly created path component, from the nearest existing ancestor down to the ledger directory. Verification fsyncs the ledger directory before acknowledging a valid store. A required directory-sync failure after genesis writes is uncertain and fails closed; filesystems that cannot sync directories receive no file-only durability fallback. Startup verification syncs both existing streams and the ledger directory before publishing the verified head. A fact without its matching checkpoint, a checkpoint ahead of the fact log, a partial tail, or either broken digest chain is unresolved and fails closed.

The two append boundaries have deliberately different restart outcomes. If the fact record is synced but its manifest checkpoint is absent, a fresh process must reject the ledger; it must not invent or append a checkpoint during startup. If the manifest checkpoint was successfully synced but the caller lost the acknowledgement, a fresh process may verify the complete ledger and resolve a retry with the same stable fact ID and identical payload as an idempotent duplicate. The original caller still receives an uncertain result and its store instance remains fenced; only fresh verification can establish the committed outcome. Never retry an uncertain fact with a new identity or silently accept an unverified record.

Genesis is created only by the explicit one-time initialization operation. Normal startup, verification, reads, and append never create or repair a missing store. The two stream files are created only during genesis; if either file or the containing directory is missing later, startup fails closed rather than recreating an empty ledger. Store the directory on a local filesystem; network shares and cloud-synchronized folders are not a supported durability target.

POSIX installations create the directory with mode `0700` and both streams with mode `0600`. The SHA-256 chains detect accidental corruption, truncation, duplication and reordering; they are not a cryptographic defense against a privileged local actor who can rewrite both streams and recompute their digests. One Harvester writer process per installation remains a runtime invariant; the bootstrap process-singleton gate is delivered in the later readiness step.

**Current implementation (updated 2026-11-14):** The one-time initializer is exposed only through `pnpm --filter @coinzilla/harvester operational-state:init -- --confirm-initialize`. Both initializer and runtime resolve the default `apps/harvester/recovery-facts/` directory relative to the Harvester package, independent of the shell working directory. The only supported directory override is the optional absolute `OPERATIONAL_STATE_DIRECTORY`. There is no home-directory fallback and no legacy environment-variable or package-command alias. The former home-directory default described in earlier implementation history is obsolete; existing data is not migrated or modified by this change. The initializer retains the broker-wide and Journal process-lock protections. Genesis is never called by application startup.

## Implementation tracking (non-normative)

The accepted contract remains the authority for recovery boundaries; delivery status is maintained in the [Harvester roadmap](../../../ROADMAP.md#current-priorities).

- The durable-fact store, committed-head integrity, typed coverage facts and market-history coverage read/write primitives are implemented in merged recovery PRs through #1036.
- The read-only one-market reconciliation orchestrator and guarded operator confirmation workflow merged in [PR #1047](https://github.com/45s/coinzilla/pull/1047). They compose canonical owned-order reconciliation, current account balances, account-wide open orders and complete target-market fill history. The coverage fact is appended only after the target-market audit is READY and is read back after commit.
- The offline JSON context adapter, explicit audit-only/confirmation CLI and production-audit end-to-end evidence matrix merged in [PR #1053](https://github.com/45s/coinzilla/pull/1053) (merge commit `a6dd3412b21daa85b9767164e3619ad45a4de777`). The command consumes operator-supplied Journal/exchange evidence only; it does not connect to a broker, start Harvester or place/cancel orders. Step 7 is complete.
- Step 8 implementation is tracked in [PR #1055](https://github.com/45s/coinzilla/pull/1055). The producer slice defines application recorders for `ORDER_SUBMISSION_INTENT`, `ORDER_SUBMISSION_OUTCOME`, `ORDER_CANCELLATION_INTENT`, `ORDER_CANCELLATION_OUTCOME`, `EXECUTION_FILL_APPLIED`, `RECOVERY_CYCLE_COMPLETED`, `RECOVERY_CYCLE_NOT_COMPLETED`, `ACCOUNT_SNAPSHOT_CAPTURED`, `ACCOUNT_OPEN_ORDERS_CAPTURED`, `STRATEGY_MARKET_CONTROL`, `SAFETY_BLOCKER_RAISED`, `SAFETY_BLOCKER_RESOLVED`, `CONFIGURATION_BASELINE`, `PROCESS_STARTED`, `PROCESS_STOPPED` and `MARKET_HISTORY_COVERAGE_CONFIRMED`. Submission/cancellation barriers precede broker or registry transitions; fill facts precede Portfolio/RecoveryLedger commits; cycle facts precede accounting resets; account/control facts preserve the existing Journal and safety boundaries.
- `main()` prepares the production store when CG process recovery or an enabled RS strategy requires durable state, verifies integrity and durable-write support before broker composition, then injects the store into `startHarvester`. `OPERATIONAL_STATE_DIRECTORY` selects the same absolute directory for explicit initialization and runtime verification; no legacy directory-variable alias is supported. Without an override, both use the package-local `apps/harvester/recovery-facts/` directory. `startHarvester` records the configuration baseline and PROCESS_STARTED boundary before broker connection. With CG process recovery disabled, a prior PROCESS_STARTED fact alone does not disable a fresh current-process session: fresh PREFLIGHT and current-process user-data readiness remain mandatory, prior-session orders/fills remain external, and unresolved ACCOUNT blockers remain fail-closed. A retained RS STOP remains strategy-scoped. With process recovery enabled, prior-session eligibility remains subject to the separate #654 gates. PROCESS_STOPPED is recorded only after confirmed runtime shutdown.
- Step 8 now includes durable submission/cancellation/fill/cycle/account/control producers, deterministic offline projection into canonical Portfolio/RecoveryLedger/OrderRegistry candidates, cross-session cancellation and recovery-cycle outcomes, retained account evidence, and a one-market candidate reconciliation wrapper around the Step 7 read-only audit. The wrapper can certify only its target market; it keeps global readiness BLOCKED and runtime restoration disabled. Full projection/invariant parity, all-market/account-wide completeness, explicit safety-blocker resolution integration, actionable ambiguity diagnostics and the complete ambiguity matrix remain in progress. Step 9 crash/restart proof also remains pending.

### Current bootstrap status clarification — 2026-11-18

This is an implementation-status correction only; it does not amend the accepted ADR-0001 contract above.

The earlier implementation-tracking sentence that says `main()` creates/verifies the production store is conditional, not the default behavior. Current source shows `prepareProcessOperationalStateStore` constructs/verifies a store only when `recovery.enabled === true`; the committed Harvester strategy configuration currently sets that flag to `false`. Telegram-only operator control does not create or require the store and only uses a store that is explicitly supplied. Consequently, the default `main()` path does not construct, verify, or inject the Operational State Store, and the default runtime does not persist ADR-0001 facts or restore prior Portfolio/RecoveryLedger/OrderRegistry state.

When a store is explicitly supplied or recovery is separately enabled, the existing verification, append, and fail-closed rules remain applicable. The store is never auto-initialized or repaired. Restart restoration remains disabled pending the independent #654 gates. Do not change this behavior as part of #1327.

### RS durable-store bootstrap update — 2026-11-22

The later default RS enablement changes when the process entrypoint must construct the existing store, without changing ADR-0001's genesis or restoration rules. `prepareProcessOperationalStateStore` now prepares and verifies the process-owned store when either Conservative restart recovery is enabled or RS is globally enabled with at least one enabled market. RS requires this store for its durable STOP latch and process-boundary facts even while automatic process-restart restoration remains disabled.

Telegram-only operator control still does not create or require the store. Runtime never creates genesis, repairs missing/corrupt history, or restores Portfolio/RecoveryLedger/OrderRegistry state. If the ledger has not been initialized, the operator must run the explicit one-time `operational-state:init` command while Harvester is stopped. The RS TESTNET session remains separately gated by its controlled runbook.

### Genesis initialization policy superseded — 2026-11-22

The explicit-only genesis rule in this ADR is superseded by [ADR-0007](0007-initialize-empty-operational-state-ledger.md). The runtime may create genesis only when the Operational State Store directory is missing or exists but is empty. If the directory contains the two expected stream files, startup verifies them; a partial ledger, unexpected contents, or any integrity failure remains a hard startup failure. No existing data is repaired, reset, replaced, or treated as empty.

This supersession changes only first-start genesis initialization. The append-only record/manifest protocol, durable acknowledgement rules, fail-closed integrity behavior, Journal boundary, and disabled automatic process-restart restoration remain unchanged.

## Offline durable-fact candidate projection

The application-owned stream is read and integrity-verified independently of Journal. `projectHarvesterOperationalState` validates the global committed sequence, immutable configuration fingerprint, per-runtime PROCESS_STARTED/PROCESS_STOPPED boundaries, and cross-fact order/blocker transitions. It translates durable facts into the existing pure canonical recovery reducer's domain-event vocabulary; it does not read Journal files or treat Journal records as recovery authority. PREFLIGHT balance/open-order evidence is projected before the synthetic trading-session activation boundary so the reducer preserves its existing preflight contract. Durable global sequence values remain metadata for audit and integrity; cycle events retain their synthetic replay sequence so they are ordered in the same domain as projected fills. Never sort canonical Portfolio events by mixing durable-stream sequence numbers with synthetic replay sequence numbers.

`restoreHarvesterOperationalState` rehydrates an offline candidate using the canonical Portfolio, RecoveryLedger, and OrderRegistry aggregates. Acknowledged orders remain UNKNOWN until authoritative exchange reconciliation. Active market blockers pause their symbol; account-scoped blockers expand across every configured market and fail closed if canonical market metadata is unavailable. The candidate always returns `requiresExchangeReconciliation: true`, `historyCoverageComplete: false`, `candidateOnly: true`, and `restorationEnabled: false`. No runtime startup restoration, exchange mutation, or READY transition is performed by this projection/restoration path.

`reconcileHarvesterOperationalStateCandidate` composes this offline candidate with the existing Step 7 read-only one-market reconciliation use case. It requires the committed market-history coverage fact, reconciles candidate-owned orders, refreshes account balances and account-wide open orders, and fetches complete target-market trade history. A successful target-market audit is not account-wide readiness: the result remains globally BLOCKED, `allMarketsReady` remains false, and the candidate cannot be installed into the live runtime.

### LPR durable-state requirement versus process-restart recovery — 2026-12-14

The 2026-11-22 LPR durable-store contract remains authoritative: an enabled Legacy Position Reducer market requires the verified Operational State Store for its durable STOP and process-boundary facts. The `components.recoveryOperationStore.enabled` switch controls only whether the ADR-0001 store is available to CG process-restart recovery; the strategy-level `settings.processRecovery.enabled` setting controls process-restart restoration itself. Neither switch disables LPR or removes LPR execution routes. An enabled LPR market requires the verified Operational State Store for durable STOP and process-boundary facts even when the recovery Operation Store component is disabled. With process-restart recovery disabled, the store is still constructed/verified/injected when LPR is enabled, but prior Portfolio, RecoveryLedger and OrderRegistry state is not projected or restored. If neither enabled CG process-restart recovery (with the store component enabled) nor any LPR market requires durable facts, the store is not constructed. This supersedes the 2026-11-18 implementation-status clarification above where it conflicts with the later LPR contract.
