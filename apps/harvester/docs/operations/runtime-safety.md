# Harvester operations documentation

Start with the procedure matching the task. Do not treat a runbook as standing authorization to interact with TESTNET or place/cancel orders.

- [Local DEV reset and evidence archive](local-dev-reset-and-archive.md) — local debug archive collection and independent, lock-free publication — TESTNET-only archive publication, production-data exclusion, process-lock refusal, and recovery-facts-only reset.
- [Operational State Store diagnostics and incident investigation](operational-state-store-diagnostics.md) — default path and override, automatic first-start creation for a missing/empty directory, fail-closed partial-ledger handling, read-only integrity/projection diagnostic, and recovery boundaries.
- [Journal Operations](../journal/journal-operations.md) — Journal lifecycle, event inventory, PREFLIGHT/RECOVERY/CLOSING and targeted COMMISSION_BASELINE durability, process locks, shutdown ordering, failure diagnosis, and read-only Operational State integrity/projection diagnostics.
- [One-market recovery reconciliation](../operational-state/recovery/README.md) — offline ADR-0001 Step 7 evidence bundle, audit-only CLI and explicit coverage confirmation.
- [Offline user-data ACCOUNT blocker resolution](../operational-state/recovery/README.md#offline-user-data-account-blocker-resolution) — clean-stop requirement, all-configured-market audit, durable resolution/readback and controlled restart; never clears Recovery Seller STOP.
- [Error vocabulary](../architecture/error-vocabulary.md) — stable diagnostic identifiers, meanings and safe recovery steps.
- [Submission deferrals and missing-order diagnostics](submission-deferrals.md) — interpret successful-but-deferred results, stable gate reasons, structured logs, and LIMIT_MAKER safety.
- [Logging](../observability/logging.md) — cumulative and timestamped session files, shared process identity, stream lifecycle, logger levels and diagnostics.
- [Relational trading-history backups](trading-history-backups.md) — host-scheduled online backups, restore verification, retention and permissions.
- [TESTNET validation runbook](testnet-validation-runbook.md) — CLOSED / PAUSED; the earlier two-pair DOGEUSDT/ZROUSDT plan omits two currently enabled TESTNET markets. The committed CG configuration enables TESTNET LINKUSDT, ZROUSDT, DOGEUSDT and ADAUSDT, plus LIVE LINKFDUSD, ZROFDUSD and WLDFDUSD. The runbook remains CLOSED / PAUSED; no replacement session scope is approved.
- [TESTNET order tools](testnet-order-tools.md) — read-only diagnostics plus legacy ZROUSDT market-sell and account-wide cancel writes; neither write is authorized by the paused runbook. The account-wide cancel proceeds after a warning without interactive confirmation; the menu adds no confirmation layer. The menu's read-only exchange account audit and local Journal balance audit are documented in the runbook and Journal Operations.
- [Trading First](trading-first.md) — priority and non-negotiable trading safety constraints.
- [Operator control](../operator-control/README.md) — Telegram Command Center commands, authorization, durable acknowledgement, inline confirmation and process-lifetime scope.
- [Telegram Command Center operator runbook](telegram-command-center.md) — command menu, inline navigation, confirmed controls, authorization and troubleshooting.
- [Incident audit playbook](incident-audit-playbook.md) — evidence capture and incident investigation workflow.

## Local DEV shutdown and retry

- The DEV runner keeps its signal handlers registered until the Harvester child exits. Every Ctrl+C / SIGTERM is delivered to the child (directly on POSIX, by the shared Windows console on Windows). If a shutdown attempt reports `SHUTDOWN_INCOMPLETE`, the Harvester deliberately retains broker/user-data/runtime resources and its process lock; after that attempt settles, another Ctrl+C requests a fresh safety-proof attempt. Do not force-kill the process or release the lock while shutdown safety is unproven. Diagnose the correlated `strategyBlockers`, per-market safety snapshots, and pending operations before retrying.
- A missing/stale recovery price gets an event-driven wait bounded to 5 seconds. A price-refresh timeout can trigger one further complete Conservative safety pass; the final Recovery SELL coverage audit also refreshes and re-audits stale price evidence. Each proof is bound to the accepted market-price event ID, so a newer price invalidates the old proof. If the bounded retry still cannot prove coverage, leave the process running and lock held; do not bypass the blocker.

## Important safety boundaries

- Set `TRADING_MODE=testnet` for Binance Spot TESTNET or `TRADING_MODE=live` for Binance Spot LIVE. Binance is the only broker; trading is enabled in either mode and there is no separate trading-enable switch or runtime-profile selector. Missing or invalid mode fails startup. LIVE uses real funds and requires dedicated LIVE API credentials with withdrawals disabled. `NODE_ENV` does not select the exchange. Startup currently does not restore prior trading state after process restart; see #654.
- The committed CG configuration enables four TESTNET markets (LINKUSDT, ZROUSDT, DOGEUSDT and ADAUSDT) and three LIVE markets (LINKFDUSD, ZROFDUSD and WLDFDUSD). The old DOGEUSDT/ZROUSDT runbook plan omits two enabled TESTNET markets; it is historical, not an approved session scope. The regional HTTP 451 pause remains in force.
- With the shipped `components.recovery.enabled: false`, broker-connected startup does not construct, verify, read, or append ADR-0001 Operational State Store facts. Journal PREFLIGHT durability and the current account/open-order PREFLIGHT remain required before trading.
- The shipped recovery-off mode skips startup exchange-history backfill and application REST reconciliation after a user-data reconnect. A disconnect closes readiness; it is not auto-cleared by transport reconnect and remains blocked until a new process performs a fresh PREFLIGHT. Process-restart restoration remains disabled and tracked by [#654](https://github.com/45s/coinzilla).
- Recovery Seller execution and Telegram Command Center are suppressed while the master recovery component is off because both depend on durable operational-state facts.
- External/unowned orders and balances are not adopted automatically.
- Read-only tools do not authorize or imply permission to run destructive commands.

## Shutdown failure diagnostics

Every shutdown phase emits correlated `SHUTDOWN_PHASE_TRANSITION` records for `STARTED` and `COMPLETED`/`FAILED`, with UTC timestamps and monotonic elapsed/duration values. Additional input/output diagnostics use `SHUTDOWN_PHASE_INPUT` and `SHUTDOWN_PHASE_OUTPUT`; they include phase/stage, timeout budget and deadline context, bounded inputs/results, and the actual result status. A thrown phase also emits `SHUTDOWN_PHASE_THROWN` with the stable error code, nested cause summary, and timing. Diagnostic logging is best-effort and cannot change the phase result.\n\nThe final owned-order sweep emits `FINAL_OWNED_ORDER_SWEEP_ORDER_DECISION`, `FINAL_OWNED_ORDER_SWEEP_ORDER_RESULT`, and `FINAL_OWNED_ORDER_SWEEP_OPERATION` records. Per-order records include pass, strategy/market/side, canonical client and broker IDs, quantities, before/after status, terminality, retention/ownership evidence, decision, and an explicit terminality evidence code. Operation records include pass, operation name, completed/failed status, and bounded error summaries. Registry-read events distinguish a failed snapshot (`REGISTRY_READ_FAILED`) from an order missing in a successful post-reconciliation snapshot (`NOT_PRESENT_IN_REGISTRY`); neither is mislabeled as an authoritative terminal status.

The final `Shutdown incomplete` record is the incident summary. Inspect, in order:

- `stageFailures[].stage`, `stageFailures[].errors[]`, and `stageFailures[].result` for the exact failed phase, stable error/reason codes, nested causes, and captured phase output.
- `strategyBlockers[]` for strategy/participant identity, market, blocker code/reason, and expected versus actual safety state.
- `strategySafety[]` for each participant's current safety state and per-market proof revisions/diagnostics.
- `pendingOperations[]` for operations that timed out or remain in flight; a pending participant must not be treated as safe merely because the final order sweep succeeded.
- `unresolvedOrders[]` and order-sweep failure details for canonical order identity, side, status, quantities, ownership and terminality evidence.

Diagnostic snapshots are depth-, size- and string-bounded and redact sensitive-key values. They are observational only: missing diagnostics or a logging failure never converts an unproven shutdown into success. Keep the process lock and runtime services when shutdown is incomplete; correct the reported blocker and request a fresh proof rather than force-killing the process.
