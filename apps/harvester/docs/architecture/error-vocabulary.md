# Harvester error vocabulary

- Status: active
- Type: Operational reference
- Owner: harvester
- Scope: stable operator-facing diagnostic identifiers emitted by Harvester

This document maps machine-readable error codes to symptoms, likely causes, and safe recovery procedures. The error code does not replace the original error or cause.

These operator-facing diagnostic codes are distinct from JavaScript error class names. Error classes, stable internal codes, wrapping and cause preservation follow the repository-wide [Structured Error Handling Standard](../../../../docs/engineering/structured-error-handling.md); this vocabulary remains the Harvester-specific reference for operator symptoms and safe recovery.

## Journal errors

### Journal directory is locked

**Underlying error code:** `JOURNAL_DIRECTORY_LOCKED`

**Meaning:** Journal could not acquire exclusive writer ownership because `<journal-directory>/.coinzilla-journal.lock` already exists. The default Harvester path is `apps/harvester/logs/sessions/<timestamp>-<runtime-session-id>/`; use the exact directory reported by the error because custom Journal directories are supported. The existing lock is deliberately preserved; Journal does not automatically decide whether its owner is stale. This Journal writer lock is separate from Harvester process-ownership locks under `~/.coinzilla/harvester/process-locks/`.

**Possible cause:** A previous Harvester/Journal process was terminated before its normal close completed, leaving the lock file behind. An active second writer using the same directory is another possibility.

**Safe recovery on Windows from Git Bash:**

1. Do not delete the lock while any process may still be writing to that Journal directory.
2. Read the recorded PID from the lock file:

   ```bash
   cat -- "<journal-directory>/.coinzilla-journal.lock"
   ```

3. Check whether the recorded PID currently exists. This command reads the PID from the lock file automatically:

   ```bash
   powershell.exe -NoProfile -Command '$journalDirectory = "<journal-directory-from-error>"; $lockPath = Join-Path $journalDirectory ".coinzilla-journal.lock"; $lock = Get-Content $lockPath -Raw | ConvertFrom-Json; Get-Process -Id $lock.pid -ErrorAction SilentlyContinue | Select-Object Id,ProcessName'
   ```

4. If the process exists, do not remove the lock. Identify whether it owns this Journal directory and allow it to shut down normally. If process inspection is inconclusive, stop and investigate rather than deleting the lock.
5. If the recorded PID is absent, independently confirm that no other Harvester/Journal process is using this directory. The PID and timestamp in the lock are diagnostic hints, not proof by themselves; PIDs can be reused.
6. Only after confirming there is no active writer, remove the lock from the repository root:

   ```bash
   rm -- "<journal-directory>/.coinzilla-journal.lock"
   ```

7. Retry startup:

   ```bash
   cd apps/harvester && pnpm run dev
   ```

**Do not remove:** Journal `.jsonl` session files or diagnostic log files as part of this recovery. The lock is `.coinzilla-journal.lock`; it is not `.coinzilla.log`.

**Safety invariant:** The lock is acquired using exclusive file creation. Normal Journal close releases the lock after the session is synced and closed. Abrupt process termination can leave it behind. Automatic stale-lock takeover is intentionally not supported because a contender cannot safely distinguish a crashed owner from a live writer. See the [Journal package locking contract](../../../../packages/journal/README.md) for the package-owned behavior.

**If the error persists:** Preserve the lock and original error details. Check the actual Journal directory reported in the error; do not assume every caller uses `apps/harvester/logs/`. Confirm all writers of that exact directory have stopped before considering manual lock removal.

## Shutdown phase diagnostics

These codes describe the shutdown phase runner itself. A timeout or a still-running phase is not proof that the underlying operation stopped; the handler keeps the operation tracked and prevents an overlapping retry.

| Code | Meaning | Safe recovery |
| --- | --- | --- |
| `SHUTDOWN_PHASE_TIMEOUT` | A bounded shutdown phase exceeded its deadline while the underlying operation may still be pending. The error includes the phase, timeout, elapsed time and `pendingOperation: true`. | Do not start another attempt for that phase while it remains pending. Keep required broker/user-data/Journal services and process locks alive; inspect `shutdownDiagnostics.pendingOperations` and the original cause. Retry only after the tracked operation settles and the remaining safety proof succeeds. |
| `SHUTDOWN_PHASE_STILL_RUNNING` | A later shutdown attempt encountered the same phase while its previous operation had not settled. | This is an overlap guard, not a second timeout. Wait for the original operation to settle; never force-clear the pending record or overlap cleanup. |
| `NO_STRATEGY_SHUTDOWN_PARTICIPANTS` | Trading is enabled, but no strategy safety participant is registered to prove every enabled strategy safe. | Treat shutdown as incomplete. Restore the missing participant registration and repeat the safety proof; never bypass the strategy barrier. |
| `STRATEGY_SHUTDOWN_SAFETY_INVALIDATED` | A strategy safety marker became invalid before the shutdown barrier completed. | Keep required market/user-data/broker services alive and re-run the owning strategy safety workflow; do not continue shared teardown based on an earlier marker. |
| `SHUTDOWN_PHASE_FAILED` | A bounded shutdown phase failed with a native error that did not provide an owning stable code. | Use the phase and original error/cause in the structured record to identify the operation; preserve the original error and keep teardown fail-closed. |
| `SHUTDOWN_STEP_FAILED` | A lifecycle step failed with an error that did not provide an owning stable code. | Use `shutdownStep` and the original error/cause in the structured record to identify the operation; preserve the original error and keep teardown fail-closed. |

The phase timeout/pending and strategy-safety proof errors are `SystemCustomError` subclasses owned by the shutdown feature in `src/bootstrap/shutdown/diagnostics/shutdown-errors.js`. Their stable codes and scalar context support filtering; the original lower-level failure remains the cause where one exists. Neither diagnostic authorizes a broker action, service teardown, process-lock release, or `STOPPED` state. Phase-level records retain `shutdownPhase`, `phaseStatus`, `shutdownCorrelationId`, `startedAt`, `endedAt`, `elapsedMs`, `durationMs`, `timeoutMs`, `pendingOperationId`, `pendingOperation`, and `pendingOperationStatus`. Lifecycle-step records use `operation: harvester-shutdown-step`, `shutdownStep`, `stepStatus`, `shutdownCorrelationId`, `startedAt`, `endedAt`, `elapsedMs`, and optional `durationMs`. STARTED and COMPLETED phase/lifecycle transitions use the system/INFO channel; pending operations and late settlement after timeout are WARN; failed and timed-out phase outcomes are ERROR. Failure records include a stable failure identity and preserve the original Error/cause chain through the shared logger's bounded serializer; do not attach raw payloads, secrets, or unrestricted error context. These logs are diagnostic only; durable CLOSING and STOPPED evidence remains owned by the existing Journal/process-state contracts.

## Emergency BUY pause diagnostics

| Code | Symptom | Likely cause | Safe recovery |
| --- | --- | --- | --- |
| `OPERATOR_BUY_CANCELLATION_INCOMPLETE` | `/pauseallbuys` or `/pausebuys SYMBOL` reports that the BUY pause is active but cancellation is unresolved | A current-process-owned BUY remains active/UNKNOWN, or the broker/cancellation reconciliation workflow could not confirm its terminal state | The BUY gate remains active. Inspect `/orders`, broker order identity and cancellation/fill reconciliation diagnostics. Do not assume all owned BUYs are gone. Recovery SELLs remain enabled by the BUY gate itself, but existing order-integrity blockers may defer conflicting same-market activity until reconciliation. |
| `INVALID_OPERATOR_SCOPE` | A global emergency BUY command is rejected | A market symbol was supplied to a global command | Retry `/pauseallbuys` or `/resumeallbuys` without a symbol. Use `/pausebuys SYMBOL` or `/resumebuys SYMBOL` for one market. |

## Conservative strategy safety-pause diagnostics

| Code | Symptom | Likely cause | Safe recovery |
| --- | --- | --- | --- |
| `STRATEGY_SAFETY_PAUSE_INCOMPLETE` | A Conservative market remains safety-paused and its snapshot reports incomplete owned-BUY cancellation or pause evidence | A current-process-owned BUY remains UNKNOWN/active, cancellation-racing fill reconciliation is incomplete, or the pause fact/lifecycle event could not be recorded | The market BUY gate remains active. Inspect `safetyPauseCancellation`, blocker evidence and canonical order/fill identity. Do not manually cancel startup-snapshot, external, manual or prior-process orders. Do not treat restart as resolution. Recovery Seller evaluation continues, but only a purpose-tagged `RECOVERY_SELL` may pass this strategy-safety gate. Re-enable normal strategy activity only after authoritative reconciliation and a separately reviewed operator decision. |

## Operator query diagnostics

The Telegram Command Center uses the feature-owned `OperatorQueryError` for failures while building read-only status and market snapshots. The application preserves the original cause and attaches only bounded component/operation/symbol context. Telegram replies remain generic; detailed errors are written to the structured Harvester logger.

| Code | Symptom | Likely cause | Safe recovery |
| --- | --- | --- | --- |
| `HARVESTER_OPERATOR_RUNTIME_SNAPSHOT_READ_FAILED` | `/status` or `/markets` reports that the runtime snapshot is unavailable | The bootstrap-owned runtime snapshot provider failed | Inspect the structured error and cause in Harvester logs; verify runtime lifecycle state. No trading state was changed. |
| `HARVESTER_OPERATOR_RUNTIME_SNAPSHOT_INVALID` | The runtime query fails closed instead of returning status | The runtime provider returned an incomplete or malformed snapshot | Inspect the provider contract and runtime/user-data state; do not treat the failed query as READY. |
| `HARVESTER_OPERATOR_MARKET_SNAPSHOT_READ_FAILED` | `/markets` or `/status` cannot collect engine market state | The serialized engine snapshot failed or returned an unclassified failure | Inspect the preserved cause and engine diagnostics; retry the read-only command after the engine is healthy. |
| `HARVESTER_OPERATOR_MARKET_SNAPSHOT_INVALID` | Market status is unavailable for a malformed engine snapshot | A market DTO is missing its symbol, enabled flag, blocker list, or market collection | Inspect the affected symbol and engine snapshot producer; do not return partial market state. |
| `HARVESTER_OPERATOR_QUERY_FAILED` | An unexpected operator read query failure is returned | An unclassified exception crossed the application query boundary | Inspect the preserved cause and operation context in Harvester logs. No trading action is performed. |

## Exchange history synchronization

**Stable operation error code:** `HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED`

| Symptom | Likely cause | Safe recovery |
| --- | --- | --- |
| Startup logs an incomplete exchange-history synchronization result | One or more configured markets failed while reading, validating, persisting, or advancing an order/trade-history page | Inspect the correlated `runtime_errors` row and `details_json.historyDiagnostics.failures`. Use `market`, `historyType`, `failureStage`, `pageCursor`, `recordIndex`, exchange IDs, and last-persisted IDs to locate the failure. The failed page cursor is not advanced and partial writes are replayable on the next normal startup. Do not manually advance a cursor, fabricate a fill, or change an order to hide a history gap. |
| An order-history failure is recorded for one market | The market's order page could not be completed | Its fill scan is deliberately skipped because safe fill-to-order identity may depend on the order scan. Other configured markets continue. Resolve the underlying failure before relying on that market's history. |
| A trade-history failure is recorded for one market | The trade page could not be completed after order history succeeded | The completed order history remains persisted; the trade cursor remains unchanged. Other configured markets continue. The trade page is replayed on the next normal startup. |

The operation error aggregates the original failures as causes. The relational `runtime_errors` projection stores only bounded, allowlisted and redacted context; inspect the session DEBUG/TRACE JSONL logs for complete stack/cause evidence. This diagnostic failure does not itself change trading readiness, order ownership, or exchange state. History coverage remains incomplete until the failed page is successfully synchronized.

## Live order-history projection

**Stable validation error code:** `HARVESTER_ORDER_HISTORY_RECORD_INVALID`

This code means a canonical order lifecycle event could not be mapped into the best-effort relational order-history projection. It is distinct from `HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED`, which describes paginated startup synchronization from the exchange.

The structured observer diagnostic includes:

- `component`: `order-history-observer`
- `operation` and `persistenceStage` (for example `mapping` or `write`)
- stable `errorCode`, `errorName`, and a bounded safe `field` when available
- affected `symbol`, `eventId`, `eventName`, `eventSource`, and `sourceEventTimestamp`
- safe provider/account/client-order identities

The validation field is limited to an ASCII dotted identifier no longer than 128 characters. Raw order payloads and arbitrary exception messages are not logged. A projection failure is a history gap; it does not reverse a successful fill, mutate trading accounting, or authorize an exchange action.

**Safe recovery:** inspect the reported field and event/market identity, compare the canonical order event with the owning order state, and fix the mapping/contract defect. Do not fabricate missing identity fields, edit exchange orders, or infer an invalid field from a historical log entry that did not preserve it. The 28 archived 2026-11-22 occurrences remain unattributed; the database dump has not been inspected.

## Recovery Seller and Recovery SELL domain diagnostics

These stable domain codes are emitted by `RecoverySellerTransitionError`,
`RecoverySellerAccountingError`, and `RecoverySellCancellationError`. They
are distinct from the generated central Harvester log catalog below. The
original Error and cause remain available; diagnostic context is limited to
market symbol, public client/broker order IDs, stage, and operation.

| Code family | Meaning | Safe recovery |
| --- | --- | --- |
| `HARVESTER_RS_BUY_TERMINAL_PARTIAL_FILL` | A Recovery Seller BUY ended CANCELED/EXPIRED/REJECTED after a non-zero partial execution. | Preserve confirmed inventory and latch the durable Recovery Seller buy-admission STOP. Do not use a market-wide strategy pause: after reconciling terminal BUY fills, continue the same SELL-target comparison and any required safe SELL replacement; block new BUY admission until authorized STOP resolution. |
| `HARVESTER_RS_MULTIPLE_ACTIVE_SELLS`, `HARVESTER_RS_TERMINAL_SELL_RECONCILIATION_MISSING`, `HARVESTER_RS_SELL_UNKNOWN_RECONCILIATION_*` | Position-scoped SELL ownership is ambiguous, or an UNKNOWN SELL could not be resolved from canonical broker state and fill history. | Do not cancel, replace, or count unverified coverage. Preserve the original client identity and reservation; inspect canonical order history and complete fill history, then repeat only the owning reconciliation workflow. |
| `HARVESTER_RS_SELL_TARGET_PREVIEW_*`, `HARVESTER_RS_SELL_TARGET_INELIGIBLE`, `HARVESTER_RS_STOP_WORKFLOW_UNAVAILABLE`, `HARVESTER_RECOVERY_SELLER_STOP_NOT_DURABLE` | A refreshed SELL target is unavailable/ineligible, or the required durable STOP could not be proven. | Keep STOP active. Do not cancel the existing SELL or submit a replacement until the target and durable STOP state are authoritative. |
| `HARVESTER_RS_SELL_SUBMISSION_*`, `HARVESTER_RS_SELL_RESERVATION_ALLOCATOR_UNAVAILABLE` | SELL submission lacks valid ownership, a durable submission intent, or the durable single-cycle reservation boundary. | Do not retry submission blindly. Verify intent and reservation facts by client order ID and cycle ID; submit only after the owning workflow proves the reservation is durable. |
| `RS_MIXED_SELL_DURABLE_FACT_COMMIT_FAILED`, `RS_MIXED_SELL_ACCOUNTING_NOT_COMMITTED`, `RS_MIXED_SELL_DURABLE_FACT_REQUIRED`, `RS_MIXED_SELL_RECONCILIATION_*`, `RS_MIXED_SELL_RESERVATION_*`, `RS_MIXED_SELL_OWNERSHIP_MISSING`, `RS_MIXED_SELL_DUPLICATE_TERMINAL_BOUNDARY_CONFLICT` | Recovery Seller accounting, reservation, ownership, or canonical terminal reconciliation is incomplete or inconsistent. | Retain the cycle reservation and STOP. Reconcile canonical order/fill/fee facts; never release a reservation based on a missing or mismatched fact. |
| `HARVESTER_RECOVERY_SELL_*` | Shared Recovery SELL cancellation, canonical order resolution, cycle completion, or active-fill reconciliation failed. | Do not submit a replacement or release the reservation. Require identity-checked canonical order state and complete fill history; terminal orders must pass terminal-fill and mixed-SELL accounting before the active slot is released. |

The `RecoverySellerAccountingError` reservation-missing code is
`RS_MIXED_SELL_RESERVATION_MISSING`. A non-durable submission intent or
reservation is not equivalent to an exchange rejection: it is an accounting
boundary failure and must remain fail-closed.

### Owned-order fill-history reconciliation stages

The following values are `recoveryFailure.stage` identifiers, not
`Error.code` values. They identify why a read-only active-order fill-history
reconciliation could not prove that an order is safe to preserve as active
coverage.

| Stage | Meaning | Safe recovery |
| --- | --- | --- |
| `OWNED_ORDER_JOURNAL_FILL_PARITY`, `OWNED_ORDER_FILL_DUPLICATE_CONFLICT` | Canonical REST fills disagree with durable Journal facts or duplicate execution IDs carry conflicting payloads. | Keep the affected market paused. Preserve both evidence sets and investigate the identity/price/quantity mismatch; do not synthesize or overwrite a fill. |
| `OWNED_ORDER_FILL_PAGINATION_CURSOR_INVALID`, `OWNED_ORDER_FILL_PAGINATION_STALLED`, `OWNED_ORDER_FILL_PAGINATION_EMPTY_PAGE`, `OWNED_ORDER_FILL_PAGINATION_RANGE`, `OWNED_ORDER_FILL_PAGINATION_LIMIT` | Fill history cannot be paginated monotonically and completely. | Do not treat the returned page as complete. Verify provider cursor semantics and resume only from an authoritative cursor. |
| `OWNED_ORDER_FILL_JOURNAL_PARITY`, `OWNED_ORDER_FILL_QUANTITY_PARITY`, `OWNED_ORDER_FILL_HISTORY_INCOMPLETE` | Canonical fill IDs or cumulative executed quantity do not reconcile with the registered order and durable Journal. | Do not preserve the order as active SELL coverage or submit a replacement. Reconcile complete order/fill history and the durable Journal before proceeding. |

## Central Harvester failure catalog

The table below is the operator-facing rendering of the source catalog in
`src/infrastructure/logging/harvester-error-catalog.js`. The catalog tests
validate every field in this block, so titles, ownership, stages, severity,
stop behavior, meaning and remediation cannot silently drift from the source.

<!-- BEGIN GENERATED HARVESTER ERROR CATALOG -->

| Code | Title | Subsystem | Failure stage | Severity | Stop behavior | Meaning | Operator action |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED` | Relational order history unavailable | persistence | `RELATIONAL_PERSISTENCE_PREPARATION` | WARN | `TRADING_CONTINUES_WITH_LEGACY_HISTORY` | The optional relational trading-history projection could not be prepared. | Full cause: session DEBUG; do not reset DB. |
| `HARVESTER_STARTUP_FAILED` | Harvester startup failed | process | `PROCESS_STARTUP` | ERROR | `PROCESS_STOPS` | A required startup operation failed; the originating error remains the primary cause. | Inspect DEBUG cause chain; do not retry blindly. |
| `HARVESTER_MARKET_UNVALIDATED_EXCHANGE_CONSTRAINTS` | Market blocked by unvalidated exchange constraints | market-readiness | `MARKET_READINESS_VALIDATION` | ERROR | `AFFECTED_MARKET_BLOCKED` | The market has applicable exchange constraints without a validated domain evaluator. | Implement evaluators before enabling market. |
| `HARVESTER_PROVIDER_IDENTITY_INVALID` | Provider identity configuration is invalid | provider-configuration | `PROVIDER_IDENTITY_VALIDATION` | ERROR | `PROCESS_STOPS` | An explicit provider or trading-environment identity is missing or invalid. | Correct provider identity configuration; do not infer environment. |
| `HARVESTER_PROVIDER_REGISTRY_INVALID` | Provider registry is invalid | provider-registry | `PROVIDER_REGISTRY_COMPOSITION` | ERROR | `PROCESS_STOPS` | Configured provider instances are missing, duplicated or inconsistent. | Correct provider-instance definitions before startup. |
| `HARVESTER_PROCESS_LOCK_EXISTS` | Harvester process ownership lock already exists | process-ownership | `PROCESS_LOCK_ACQUISITION` | ERROR | `PROCESS_STOPS` | Another process owns the same provider/account execution scope. | Verify the lock owner; never delete an active lock. |
| `JOURNAL_DIRECTORY_LOCKED` | Journal directory is locked | journal | `JOURNAL_WRITER_ACQUISITION` | WARN | `CONTINUE_WITHOUT_OPTIONAL_JOURNAL` | The optional Journal writer could not acquire exclusive directory ownership. | Verify no active writer before removing only the stale lock. |
| `HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED` | Account history synchronization is incomplete | history-synchronization | `ACCOUNT_HISTORY_SYNCHRONIZATION` | WARN | `CONTINUE_DEGRADED_WITH_HISTORY_GAP` | One or more exchange history pages failed; affected cursors remain unadvanced. | Resolve the recorded page failure; never advance cursors manually. |

<!-- END GENERATED HARVESTER ERROR CATALOG -->

For relational persistence, `harvesterErrorCode` carries the Harvester
classification while `errorCode` retains the native SQLite code. The console
output shows the Harvester identifier, exact stage, concrete cause and action;
long causes continue on bounded lines. Structured DEBUG/TRACE logs retain the
original error and cause chain.
