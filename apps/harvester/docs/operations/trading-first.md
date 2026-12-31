# Harvester: Trading Workflow and Safety Requirements

> **Conservative rule authority:** this document sets task priority only. It is not a Conservative behavior specification. All Conservative rules are defined exclusively in [CONSERVATIVE_DOMAIN_SPECIFICATION.md](../strategies/conservative/conservative-domain-specification.md). Older strategy-rule summaries and implementation snapshots in this document are historical/superseded and must not be used as current acceptance criteria.

**This document is a mandatory execution-priority rule for every AI agent working on Harvester. It overrides any roadmap ordering, architecture ambition, optional capability, or agent preference that would delay the first working trading workflow.**

## Work selection — one P0: correct trading

**When the trading application is failing, trading repair is the only P0 and the only implementation priority.** Reproduce the actual runtime failure, trace it through production composition, fix it, add a regression that fails before the fix, and verify the exact resulting PR head. Do not switch to another task because it is easier to document, audit, or implement.

**Always secondary while trading is broken:** process-restart recovery/restoration, durable facts/checkpoint/ledger expansion, SQLite or relational history, order-history APIs/projections, account-wide history reconstruction, observability expansion, architecture/refactoring, scenario-lab work, and roadmap cleanup. These are not dependencies or acceptance gates for fixing the current trading workflow. Do not create secondary work or report it as progress toward working trading.

Keep existing essential execution safeguards: exact order ownership, no duplicate submissions, actual-fill-only accounting, available-balance/quantity constraints, and required pre-side-effect durability barriers. Do not weaken them as a shortcut. If a safeguard's implementation is itself the confirmed trading defect, fix that defect narrowly and test it. No new recovery/facts/database scope is authorized by a trading incident.

No LIVE or TESTNET exchange writes are authorized during engineering preparation. The operator explicitly selects the environment with `TRADING_MODE=testnet` or `TRADING_MODE=live`; selecting `live` enables real Binance order execution and must be an intentional production choice.

## Startup open-order ownership

The implemented ownership boundary is defined by [ADR-0004](../architecture/decisions/0004-startup-open-orders-are-external.md) and merged in [PR #1166](https://github.com/45s/coinzilla/pull/1166). Every unmatched order in the startup snapshot is external to the new process; apply the configured per-market `IGNORE`/`BLOCK` policy. Do not adopt or manage startup orders. Later unmatched execution reports are matched against the current process's generated order-ID namespace: prior-session `h-` IDs are external and follow the configured external-order policy; unmatched IDs in the current process namespace remain fail-closed. See [Journal Operations](../journal/journal-operations.md#external-open-orders-and-strategy-eligibility) for detailed runtime behavior.

## Selected safety work — high-volatility protection (#1016)

The selected safety work is [Harvester Volatility Protection](../strategies/conservative/volatility-protection.md). Its per-market protection state machine, central order gate, owned-BUY cancellation and recovery-SELL exception are implemented in merged [PR #1041](https://github.com/45s/coinzilla/pull/1041); the one-minute candle-stream freshness correction is merged in [PR #1049](https://github.com/45s/coinzilla/pull/1049). Initial ratio thresholds remain provisional pending offline historical validation, so do not enable unattended trading based on them. The protection remains separate from the Conservative strategy specification: it blocks all new BUY and non-recovery strategy actions per affected market, cancels only Harvester-owned active BUY orders, and preserves recovery SELL execution/accounting. Recovery SELL is the only strategy order lifecycle allowed while protection is active. The implementation uses the existing durable order/cancellation barriers and does not change recovery economics. This work does not authorize exchange operations and does not close process-restart recovery issue #654.

## Explicitly selected operator-control work — non-blocking

The user explicitly selected Harvester operator control as a separate engineering task. Its engine/application foundation is implemented in [PR #1045](https://github.com/45s/coinzilla/pull/1045), and the initial Telegram runtime wiring is implemented in [PR #1067](https://github.com/45s/coinzilla/pull/1067). Inbound control is enabled by default; it can be disabled explicitly in `config/operator-control.js`. Process-lifetime semantics remain governed by [ADR-0003 — Process-lifetime operator pause](../architecture/decisions/0003-process-lifetime-operator-pause.md). The Telegram Command Center exposes `/start`, `/help`, `/status`, `/markets`, `/positions`, `/orders`, `/balances`, `/pause <SYMBOL>`, `/resume <SYMBOL>`, `/pauseallbuys`, `/resumeallbuys`, `/pausebuys <SYMBOL>`, and `/resumebuys <SYMBOL>`. CC-4 menu/navigation/confirmation hardening is merged in [PR #1088](https://github.com/45s/coinzilla/pull/1088); exact PR head passed 1,479/1,479 Harvester tests, all required workspace checks and external documentation-link validation. The legacy `/pause SYMBOL` remains non-canceling: existing exchange orders remain untouched and a resting BUY may still fill. The separate emergency BUY controls defined in [ADR-0005](../architecture/decisions/0005-emergency-buy-pause.md) block new BUY decisions/submissions, then cancel only current-process-owned active BUY orders through the existing cancellation/reconciliation workflow. Recovery SELL evaluation, fill accounting and reconciliation continue; startup-snapshot/manual/external orders are never canceled. An unconfirmed owned BUY remains UNKNOWN and existing order-integrity blockers may defer conflicting same-market activity until reconciliation; the emergency BUY gate itself does not create a broad strategy pause. Global and per-market BUY pause scopes are independent and process-lifetime only. Orders from a previous process are external to the current process under ADR-0004 and are not canceled by reissuing the emergency command after restart; reconcile those explicitly. If cancellation is unresolved, the BUY gate stays active and the operator is warned not to assume all BUYs were canceled. The pause is durably recorded in the current process session but is not restored after restart. This process-lifetime capability does not wait for full recovery Steps 7–9. With `components.recovery.enabled` false, startup does not restore previous CG process/session state or perform recovery history sync. A prior `PROCESS_STARTED` fact alone does not disable a fresh current-process session: after fresh account PREFLIGHT and current-process user-data readiness, trading may start with prior-session orders/fills treated as external under ADR-0004 and the configured per-market policy. With `components.recovery.enabled: false`, process-restart restoration and startup history synchronization remain disabled, but LPR activation and market routes remain governed exclusively by `strategies.legacy-position-reducer.enabled`, each pair's `enabled`, and `tradingEnvironment`. An enabled LPR market still requires the verified Operational State Store for durable STOP and process-boundary facts; startup projects only process-boundary facts, account-scoped safety blockers, and independent Legacy Position Reducer order/fill/STOP facts; prior Conservative order, fill, and recovery-cycle history is excluded from startup projection. No previous Conservative Portfolio, RecoveryLedger, or OrderRegistry state is restored. Unresolved ACCOUNT safety blockers and configured per-market `BLOCK` policy remain fail-closed. No exchange operation is authorized by this work.

## Journal contract boundary

Journal is not wholly optional during trading. These existing durability barriers remain mandatory and fail closed:

- **Startup audit:** before market-data subscriptions and before user-data readiness opens, publish the PREFLIGHT account-balance and complete account-wide open-order audits. The runtime AccountSnapshot and account-snapshot DTO contain base/quote assets from all configured market metadata (including disabled pairs retained for audit) plus third-asset commission baselines actually used; unrelated wallet assets are excluded. The raw PREFLIGHT broker balance response is retained only in a temporary in-memory lookup map for a possible later commission baseline. The engine object is composed earlier, but its `canTrade` gate remains closed until PREFLIGHT audits and queued user-data events pass. The account-snapshot durable fact is committed before its Journal event is published and durably flushed.
- **Closing audit:** the source-verified shutdown sequence, including the immediate owned-BUY cancellation sweep, per-market reconciliation of cancellation races and actual commissions, verified recovery SELL coverage, paired durable CLOSING open-order and balance snapshots, and process-lock failure gates, is defined in [Journal Operations — Normal shutdown](../journal/journal-operations.md#strategy-owned-normal-shutdown). This priority document does not duplicate that operational specification.
- **Order submission:** durably flush `order.submission_requested` before calling the broker placement operation.
- **Order cancellation:** durably flush `order.cancel_requested` before calling the broker cancellation operation.
- **Failure behavior:** if a required record cannot be durably written, do not perform the corresponding exchange side effect and surface the failure.
- **Recovery audit classification:** a failed RECOVERY flush is retryable only when the Journal wrapper confirms an active, unclosed writer with `writeFailed === false` and `writeErrorCount === 0`. That explicit healthy-writer failure is classified as `DURABILITY / JOURNAL_FLUSH_FAILURE`; a later attempt must repeat authoritative owned-order reconciliation and both durable account/open-order audit barriers before acknowledgement. `writeFailed === true` is terminal `DURABILITY / JOURNAL_WRITE_FAILURE`. Missing or contradictory writer-health metadata is terminal/unclassified. In every failure case, readiness remains closed and the broker is not acknowledged. This does not enable Journal replay or process-restart recovery.

These are existing requirements, not permission to add more blocking Journal I/O. Additional investigation evidence in [JOURNAL_EVIDENCE_CONTRACT.md](../journal/journal-evidence-contract.md) remains best-effort and must not make strategy evaluation, market processing, broker-event handling, or fill accounting wait for Journal persistence. Any optional evidence loss must be observable as an evidence gap. The required ADR-0001 durable-fact barriers are separate from optional Journal investigation evidence.

The accepted restart-critical fact contract is defined in [ADR-0001 — Application-owned durable facts](../architecture/decisions/0001-application-owned-recovery-facts.md). Its append-only file store, integrity checks, durable order/fill/cycle/process/operator fact producers and offline candidate projection are merged in [PR #1055](https://github.com/45s/coinzilla/pull/1055). The candidate remains offline-only: `candidateOnly`, `restorationEnabled: false`, `requiresExchangeReconciliation: true`, and `historyCoverageComplete: false`. Projection/invariant parity, account-wide readiness, the full reconciliation matrix and Step 9 crash/restart proof remain pending. Startup restoration remains disabled. When a prior process session exists, startup allows Command Center access but keeps trading disabled; it does not replay the offline candidate projection. Journal remains a separate operational observer.

Journal records are not trading-state authority. The ADR-0001 durable-facts ledger is the restart-evidence authority; its offline candidate projection is not runtime restoration. Neither Journal replay nor candidate-state activation is enabled until #654 Step 8 projection/invariant parity and Step 9 crash/restart proof are accepted.

---

## The mission

**Current runtime decision (updated 2026-12-14): `components.recovery.enabled: false` disables process-restart restoration and its startup history/reconnect workflows; it does not disable LPR.** LPR's own global and per-market configuration controls its execution routes. When any LPR market is enabled, the process entrypoint still constructs, initializes-if-empty, verifies, and injects the ADR-0001 Operational State Store for LPR durable STOP and process-boundary facts. With process-restart recovery OFF, startup does not project/replay previous Portfolio, RecoveryLedger, or OrderRegistry state. Current-session Conservative trading and its independent safety barriers remain active. Telegram-only operator control still does not create or require a store. Runtime creates genesis automatically only when the ledger directory is missing or empty; an existing complete ledger is verified, while partial, unexpected, or corrupt contents fail closed without repair. LPR STOP facts and process-boundary facts are persisted through the verified store. This does not activate offline candidate projection, Journal replay, or automatic Portfolio/RecoveryLedger/OrderRegistry restoration. Prior process history continues to use the existing fail-closed/observation-only rules. Journal remains a separate process-scoped evidence store with its own required flush barriers. Account audits are filtered to configured market base/quote assets and known commission assets; they are not a complete inventory of every unrelated wallet asset.

**FIRST MAKE IT WORK. THEN MAKE IT BETTER.**

Harvester's first product deliverable is a running trading application that can repeatedly execute its selected strategy on Binance TESTNET. The main task is TRADING: read configuration, receive prices, decide, place orders, process executions, and repeat.

Do not make unrequested persistence, Journal expansion, recovery frameworks, observability, architecture work, or optimization prerequisites for implementing or demonstrating the first working trading cycle. Issue [#654](https://github.com/45s/coinzilla/issues/654) (process-restart recovery), issue [#1073](https://github.com/45s/coinzilla/issues/1073) (maintainability), and issue [#650](https://github.com/45s/coinzilla/issues/650) (Journal evidence) are secondary and deferred while trading is broken. Their earlier selection does not override the current P0 priority. Do not resume them until the trading workflow is correct and the operator explicitly reprioritizes them.

## Current TESTNET incident safety gate — 2026-11-04 (post-PR #515)

PR [#513](https://github.com/45s/coinzilla/pull/513) and follow-up [#515](https://github.com/45s/coinzilla/pull/515) are merged into `develop`. PR #515 merge commit is `26fab0c5c22822aa3a8cfa5f851f3e35da37aeb8` (`test(harvester): complete incident lifecycle and audit verification`). All five required workflows passed on that exact `develop` commit: Unit Tests, Test Coverage, JavaScript Syntax, Utils Unit Tests, and Dependency Audit. The Harvester offline lifecycle, accounting, fee-policy, and account-audit implementation/test work is complete; the merge and green CI do **not** prove live TESTNET effectiveness.

The historical incident facts remain: twelve distinct 400-DOGE BUY orders at 0.07598 USDT, client IDs `h-DOGEUSDT-32` through `h-DOGEUSDT-43`, total 4,800 DOGE / 364.704 USDT gross, all TAKER. FILLED acknowledgements preceded canonical fill application. The merged engine now awaits complete execution-history reconciliation inside the serialized transition before the next strategy evaluation; the regression suite also covers twelve sequential immediate fills and reconciled BUY reference prices. Limit orders may execute as TAKER when they immediately match resting liquidity; TAKER status alone does not explain the repeated BUYs.

**Operational stop remains mandatory:** Harvester stays stopped until the operator and assistant explicitly begin the joint TESTNET session. Do not submit/cancel orders, change account settings, or perform exchange writes during preparation. The current one-pair/one-cycle runbook is [TESTNET_VALIDATION_RUNBOOK.md](./testnet-validation-runbook.md). Actual per-trade commission amount/asset remains authoritative; historical zero-commission fills remain zero and must not be recalculated at the later 0.1% setting. The account's 12,321 free DOGE and 517 non-zero assets are external/unowned baseline inventory unless separately attributed; never adopt them as Harvester inventory.

## Trading runtime implementation order

When implementing or changing the trading runtime, follow this order:

1. **Start the application.** Import and validate the named `appConfig` export from the single application-wide ESM module `config/index.js`. The strategy imports its one flat market map from `apps/harvester/cg-coin-grabber.js`; resolve pairs for the explicit `TRADING_MODE` before connecting. Resolve optional notification policy independently. Fail with actionable errors for invalid configuration.
2. **Connect to the broker.** Establish the required broker connection and subscribe to prices for enabled pairs. Keep exchange-specific details inside the broker adapter.
3. **Receive usable market prices.** Validate incoming prices and make the latest usable price available to the trading workflow. Handle missing/stale prices safely.
4. **Evaluate the first strategy.** Conservative is the first executable policy. Its complete BUY/SELL, accounting, commission, retained-inventory, partial-fill, cancellation/replacement, dust, and completion behavior is defined only in [the canonical specification](../strategies/conservative/conservative-domain-specification.md). Do not duplicate those rules here. Do not start Aggressive first or place runtime/broker concerns inside the domain.
5. **Create and submit orders.** Turn the strategy's decision into an order intent, apply the minimum necessary TESTNET execution checks and exchange filters, and submit a real TESTNET order through the broker.
6. **Receive order updates and executions.** Process acknowledgements, partial fills, final fills, cancellations, and rejections. Update trading state only from actual executions; do not count a requested or acknowledged quantity as filled.
7. **React and repeat.** Re-evaluate when a relevant price, order-state, or fill event arrives. Place the next required order without waiting for an unrelated new price event. Continue the strategy cycle.
8. **Demonstrate the complete cycle.** Verify the full flow on TESTNET with bounded test funds and a reproducible runbook: config → price → decision → order → execution → state update → next decision/order.

The current branch has deterministic fake-broker coverage of the complete first recovery cycle and trailing/cancel-replace behavior. The first milestone is complete only when the application has demonstrably placed and managed orders and repeated the cycle on Binance TESTNET. A collection of pure calculators, entities, adapters, placeholders, NO_ACTION decisions, or disconnected use cases is not a working trading application.

## Keep startup and execution simple

The expected product workflow is the Conservative lifecycle defined in [Trading Strategies](../archive/indexes/strategy-overview.md) and the [Conservative Domain Specification](../strategies/conservative/conservative-domain-specification.md). Do not add extra startup phases unless they prevent a specific unsafe first order.

- A full account snapshot after every TRADE execution is **not** a default requirement. Actual canonical fills update the in-process Portfolio/RecoveryLedger. Every trading session MUST nevertheless capture and durably record a filtered PREFLIGHT account snapshot plus the complete account-wide open-order audit before market-data subscriptions/user-data readiness, repeat both audits as RECOVERY on same-process reconnect, and capture separate account-wide CLOSING open-order and filtered balance audits after all strategy safety proofs and before shared-service teardown, following the exact order in [Journal Operations — Strategy-owned normal shutdown](../journal/journal-operations.md#strategy-owned-normal-shutdown). Failed, partial, or malformed CLOSING open-order reads are recorded as BLOCKED and make the balance audit INCOMPLETE; external-order ownership BLOCKED status alone is not a capture failure, following the exact order in [Journal Operations — Strategy-owned normal shutdown](../journal/journal-operations.md#strategy-owned-normal-shutdown). A targeted COMMISSION_BASELINE snapshot is published when a positive third-asset fee is first observed. These audits contain configured market base/quote assets and known commission assets, not every unrelated wallet asset; they are not a per-fill refresh loop.
- A clean TESTNET account is recommended for a controlled first verification, but "no open orders / zero base inventory" must not become a permanent generic startup gate. Do not silently take ownership of external inventory or orders; report ambiguity and keep strategy ownership explicit.
- Check the specific free quote/base balance and in-process commitments required for the order being submitted. Refresh account/order state when there is a concrete reason (startup facts needed by the current implementation, reconnect, or unknown outcome), not as a ritual after every fill.
- If an evaluation is temporarily deferred while an event is processed, retain and resume it automatically after that transition. Do not wait for a new price event.
- PENDING means the broker submission has not yet been acknowledged. Track it; do not cancel it or call cancellation with a missing broker order ID. After acknowledgement, validate the ID, cancel, reconcile fills that raced with cancellation, and only then replace.
- UNKNOWN after an ambiguous submission is not a rejection and must never trigger a duplicate placement. A matching authoritative Binance execution report for the same Harvester `clientOrderId` may resolve the submission and attach its exchange `brokerOrderId`; mismatched identities remain rejected. A recovered OPEN BUY then becomes eligible for the existing owned-BUY shutdown cancellation path.
- Never classify a local readiness deferral as a Binance rejection. Keep definite rejection, unknown network outcome, expected deferral, and invariant failure distinct.
- Before adding any mechanism, identify the concrete failure in Harvester's current workflow that it prevents.

## Minimum safety required for the first TESTNET cycle

Trading first does not mean careless execution. Implement the smallest safety boundary that makes the TESTNET cycle controlled and testable:

- Resolve every Binance provider instance's environment from an explicit `TRADING_MODE` value. Accept only `testnet` or `live`; reject missing or invalid values at startup. `NODE_ENV` may describe the Node.js runtime but must not choose Binance endpoints. This is the Binance-specific environment contract from ADR-0002, not a global provider selector. The current runtime remains Binance-only. The accepted multi-provider target introduces named provider instances plus explicit strategy/market execution routes and independent market-data routes under [ADR-0003](../../../../docs/architecture/decisions/ADR-0003-multi-provider-routing.md) / [issue #1339](https://github.com/45s/coinzilla/issues/1339); do not treat that target as implemented. The source-verified [multi-provider migration audit and implementation plan](../../../../docs/architecture/multi-provider-migration-plan.md) records the current provenance, account-isolation and restart-recovery prerequisites. No implicit default, wildcard, or cross-provider failover is permitted. Trading enablement and the existing process-safety gate remain unchanged.
- Validate the enabled pair, current price, exchange tick/step rules, supported order type, minimum quantity/notional, and available balance needed for the specific order.
- Use stable client order identifiers where the broker supports them and retain enough in-process order state to associate updates/fills with submitted orders.
- Never submit duplicate orders because of repeated market events or duplicate execution events.
- Apply only incremental actual fills; handle partial fills without double-counting.
- Do not sell more base quantity than is available to the strategy's current in-process position and not already committed to another active SELL.
- **Recovery SELL filter freshness:** before evaluating an active Conservative recovery Position for a new/replacement SELL or dust completion, require validated same-market exchange filters refreshed within the documented 30-second cache window. A failed, stale, malformed, or wrong-market refresh pauses only that market; startup metadata is never a fallback for that evaluation. See [the canonical Conservative specification](../strategies/conservative/conservative-domain-specification.md#exchange-filters-and-dust).
- On disconnect, stale data, unknown order outcome, unsupported commission, or inconsistent state: stop creating new orders, expose the reason, and require safe refresh/reconciliation before continuing.
- Use a clean, controlled TESTNET account for the first cycle. If pre-existing open orders or unexplained inventory make the test state ambiguous, do not trade blindly; report the blocker.

These are execution safeguards, not a demand to build a comprehensive production reconciliation or persistence subsystem before the first TESTNET order.

## Explicitly secondary — no work until trading is correct

The following are deferred whenever the trading application is broken. They MUST NOT be prioritized, expanded, or used as a prerequisite for trading repair. A narrowly scoped existing safeguard may be fixed only when its concrete defect directly causes incorrect or unsafe trading:

- Runtime restoration/replay of Portfolio, RecoveryLedger, OrderRegistry and reservations remains disabled. ADR-0001 durable facts already persist order intents/outcomes, fills, recovery-cycle outcomes, safety/operator controls and process boundaries, but the offline candidate projection is not yet accepted for runtime use.
- Full process-restart recovery, account-wide reconciliation readiness and exactly-once crash/restart guarantees (ADR-0001 Steps 8 parity and 9).
- Comprehensive reconciliation of all historical exchange executions and long-term account history.
- Generic recovery frameworks, storage abstractions, or app-local persistence frameworks.
- Advanced analytics and performance optimization. The Telegram Command Center is enabled by default, can be disabled explicitly, and remains process-lifetime only; it is not a prerequisite for the first TESTNET cycle.
- Aggressive strategy, multiple strategy modes, or additional trading features.
- Refactoring or expanding architecture solely for theoretical future extensibility.

PREFLIGHT/RECOVERY account and open-order audits, paired CLOSING account-balance/open-order audits, and targeted COMMISSION_BASELINE publication remain mandatory; the ADR-0001 durable-facts barriers for order/cancel intents and outcomes, fills, recovery-cycle completion, safety/operator controls and process boundaries also remain mandatory and fail closed. Required Journal lifecycle/order events retain their separate flush contracts. Additional non-gating investigation evidence is best-effort and must not block strategy evaluation, market processing, broker-event handling, or fill accounting.

## What to do when a secondary gap is discovered

1. Ask: does this gap directly prevent the minimum TESTNET trading workflow, or create an immediate material risk in that workflow?
2. If **no**, record it under the deferred/hardening roadmap and continue implementing trading.
3. If **yes**, implement only the smallest targeted safeguard needed for the current TESTNET cycle. Do not expand it into a generic subsystem.
4. Explain the concrete order-flow failure the safeguard prevents and add focused tests.
5. Return immediately to the next missing step in the trading workflow.

Do not use "production readiness", "future recovery", "complete architecture", or "best practice" as vague reasons to postpone order placement. Identify the specific failure, the minimum necessary control, and the narrowest implementation.

## Engineering standards still apply

Follow the canonical [repository engineering standards](../../../../ENGINEERING_STANDARDS.md) and [Harvester agent instructions](../../AGENTS.md). This document defines Harvester's product priority and TESTNET execution sequence only.
## Current implementation status

Offline implementation includes the Conservative lifecycle/accounting matrix (PRs #513/#515), account PREFLIGHT auditing (#545), transaction-time fill identity alignment (#546), aggregate order commitments (#554), same-process lost-ack reconciliation (#559), unknown-cancellation and restart/process safety work (#564–#568), volatility protection (#1041/#1049), operator-control runtime wiring (#1067), and ADR-0001 durable-fact producers plus offline candidate projection (merged PR #1055). The current runtime verifies the durable-facts ledger before broker connection and records the configuration/process-start boundary. When CG process/session recovery is disabled, prior process history is not restored and remains external; a new process may trade only after its own PREFLIGHT and user-data readiness. A prior `PROCESS_STARTED` fact alone is not a global trading lock. When recovery is enabled and prior process state is not restored, the existing observation-only gate remains fail-closed. The deterministic Harvester suite covers order/fill/cancel races, REST/stream reconciliation, durable fact barriers, account snapshots, market reservations, volatility protection, and process/operator safety.

The first live TESTNET lifecycle is still not accepted. The controlled [TESTNET runbook](./testnet-validation-runbook.md) is CLOSED / PAUSED because the earlier DOGEUSDT/ZROUSDT plan omits two currently enabled TESTNET markets (LINKUSDT and ADAUSDT), and the hosted Spot TESTNET path returned HTTP 451. No new TESTNET or LIVE operation is authorized by P3. Separately, process-restart restoration remains blocked by ADR-0001 Step 8 projection/invariant parity and Step 9 crash/restart proof. Offline tests do not prove the exchange lifecycle; any partial-fill/cancel/late-event case not observed in an explicitly authorized live session remains NOT OBSERVED.

## Definition of done for the first trading milestone

All of the following must be demonstrated, not merely described:

- [x] App starts from documented instructions and loads/validates real configuration (operator-confirmed TESTNET startup, 2026-11-04).
- [x] Enabled market price subscriptions connect and deliver validated prices (DOGEUSDT market prices were evaluated on TESTNET, 2026-11-04).
- [x] Conservative strategy evaluates actual current context and produces actionable order intents (`PLACE_ORDERS` observed on TESTNET, 2026-11-04).
- [x] Broker adapter submits TESTNET orders and receives acknowledgements (BUY, SELL, and standing BUY orders observed, 2026-11-04).
- [ ] Order acknowledgements and all execution updates are received and normalized. (NEW, FILLED, and TRADE events were observed, and fill-application records exist; at least one CANCELED report was logged as IGNORED, so complete cancellation/order-lifecycle reconciliation is not accepted.)
- [ ] Partial and final fills update Position/Portfolio correctly using actual commission facts.
- [x] The strategy reacts to a BUY fill/order transition and submits the next required SELL plus standing BUY (both acknowledged on TESTNET, 2026-11-04).
- [ ] A safe, repeatable BUY → fill → SELL → fill → next-cycle sequence succeeds on TESTNET. (One recovery SELL and cycle-completion event are evidenced, but the run exposed a repeated-BUY race and a post-cycle MIN_NOTIONAL failure.)
- [ ] Disconnect/unknown-outcome behavior pauses new orders rather than blindly duplicating them.
- [x] Deterministic regression tests and fixes for the rapid-BUY race and post-cycle MIN_NOTIONAL intent are merged into develop and pass all five required workflows on the PR #515 merge commit; live TESTNET effectiveness remains unproven.
- [x] The execution evidence recorded in this document is Binance Spot TESTNET only; no LIVE orders are claimed or authorized by this validation record. A deliberate `TRADING_MODE=live` selection is the separate environment choice for real Binance execution.

This checklist records the first trading milestone's exchange-acceptance criteria; it does not defer already selected ADR-0001 restart recovery (#654) or P3 H7/H8 maintainability (#1073). Neither is permission to claim TESTNET acceptance or change Conservative trading behavior.

## Required agent progress report

At the end of each task, state:

1. Which exact step of the mandatory trading workflow was completed.
2. What now works end to end and what is still only a foundation or placeholder.
3. The next missing trading step.
4. Why any secondary work was necessary to unblock that step.
5. Exact tests/checks run and their outcomes.

> **Historical evidence note:** the incident-handoff entries below preserve the 2026-11-04 state and terminology. Their references to OPENING and PR #515 being pending are historical/superseded; the current runtime uses PREFLIGHT, RECOVERY, CLOSING, and targeted COMMISSION_BASELINE as specified above. Current restart and TESTNET blockers are #654 and the CLOSED / PAUSED runbook.

### 2026-11-04 exchange trade reconciliation update

The operator-provided DOGEUSDT order-history response contained 102 orders
across 2026-10-28 and 2026-11-04. The 2026-11-04 subset contains 21 FILLED
BUYs (8,400 DOGE; 635.85200 USDT gross quote) and 5 FILLED SELLs
(8,390 DOGE; 636.42265 USDT gross quote). Bounded order-history arithmetic is
therefore +10 DOGE and +0.57065 USDT before commissions. The twelve-order
burst consisted of twelve **distinct** exchange orders/client IDs, but every order
had the same BUY price (0.07598 USDT), quantity (400 DOGE), and TAKER
execution role; all filled within roughly three seconds. This is not a client-ID
collision, and a burst of twelve orders can be legitimate during a sharp dump.
The concern is that all twelve were independently submitted at the same price.
The strategy computes each BUY from lastBuyPrice (or the current market price
before the first fill) minus priceStepPercent; 0.05 means 0.05%, and after a
fully reconciled BUY the next reference should be the actual weighted fill price.
Identical repeated prices are therefore consistent with the engine evaluating
multiple orders against stale/unreconciled fill state. The logs support the
acknowledgement/fill race, but do not identify the exact trigger event for each
submission. The 5,595-DOGE recovery SELL
exceeded that burst by 795 DOGE and necessarily consumed earlier accumulated
inventory too. These are gross exchange order totals, not reconciled Harvester
PnL or a known free-inventory balance.

A read-only `testnet:trades` diagnostic now retrieves Binance
`GET /api/v3/myTrades` records with per-trade commission facts. Run the
single command documented in the README. Correlate each trade's `orderId`
to order history and the journal; preserve the raw rows. The command retrieves
one page (up to 1,000 trades), so completeness must be checked before using
the output as the full incident ledger. The account's opening baseline remains
unknown unless an actual pre-run snapshot can be found. Do not infer it from
the latest account balance or bounded order history.

A further source-review hardening change in PR #513 rejects repeated fill IDs when the duplicate canonical payload differs from the first record. This prevents conflicting execution-history rows from being silently discarded during immediate-FILLED acknowledgement reconciliation; a deterministic regression test asserts the pair pauses before applying any fill.

The trade-history retrieval is still pending operator execution. Harvester
remains stopped; no further TESTNET orders are authorized until trade-level
reconciliation, regression checks, and the incident gate are complete.

### TESTNET commission setting — 2026-11-04

Binance Spot TESTNET account settings previously showed **Commissions: None**. The operator changed the setting to **0.1% maker & taker**; the supplied follow-up screenshot shows that selection. The historical incident trade records still report zero commission and must be reconciled as historical zero-fee executions, not retroactively charged at 0.1%. Before the next controlled TESTNET run, verify the new setting is effective and record the timestamp. For each new execution, use the actual commission amount and asset returned by Binance trade history; never infer the realized fee solely from the UI setting. The setting is account-level and applies across the API keys shown on the page, not only Harvester's key. The new fee configuration changes expected economics and must be included in strategy profit/recovery calculations and regression fixtures before resuming trading.

### Harvester pair fee configuration alignment — 2026-11-18

The operator authorized aligning the static Harvester pair configuration with the documented TESTNET account setting: every pair with `tradingEnvironment: TESTNET` must use 0.1% maker and taker fee estimates, including disabled pairs. The original 2026-11-17 configuration expressed these as `makerPercent` / `takerPercent`; the current contract expresses the same assumptions as `fees.makerRate: "0.001"` and `fees.takerRate: "0.001"` fractional decimal rates. Pairs configured for LIVE must retain their existing rates. This is a configuration correction, not a new fee policy. Historical ADA executions retain their actual recorded commission amount/asset and the 0.075% configuration used during the 2026-11-17 session; do not recalculate historical fills from the corrected settings. The regression test enumerates all configured pairs so new TESTNET entries cannot silently use inconsistent rates.

### 2026-11-04 latest PR #513 review gates

PR #513 has merged and its exact-head CI passed. The MIN_NOTIONAL regression now expects `ok: false`, asserts the validation error, and verifies the pair pauses once without repeated evaluation. PR #515 remains the active offline follow-up: its lifecycle, accounting, fee-policy, and OPENING/CLOSING audit acceptance checks are still in progress. Require fresh exact-head CI for every pushed increment; earlier green runs do not certify later commits.

Historical fee-policy note: the earlier maker-only assumption is superseded. Current Conservative fee reserves and actual commission accounting are defined only in [the canonical specification](../strategies/conservative/conservative-domain-specification.md).

The remaining streamed partial/final, duplicate/out-of-order, cancel/fill, REST/stream and concurrent-market-update matrix is moved to the follow-up PR. The future closed-session opening-balance audit is also follow-up work. Keep Harvester stopped; merge of PR #513 does not authorize TESTNET restart or orders.

### Incident execution handoff — 2026-11-04 (PR #515 follow-up)

**Do not ask the operator to restart Harvester, submit orders, or repeat already supplied evidence.** The operator's role is to provide TESTNET logs/trade-history outputs when explicitly requested after source instrumentation and verification are ready. The engineering agent owns code investigation, fixes, regression tests, documentation, and CI.

#### Implemented in the current PR continuation

- Fee-reserve implementation history is retained in source/tests. The current Conservative rule is defined only in the canonical specification.
- The actual Conservative engine now emits DEBUG records for every market-price event and correlated strategy evaluation, including monotonic market/evaluation IDs, current/previous price, lastBuyPrice/reference overrides, active orders, pair config, readiness/pause state, Portfolio/RecoveryLedger snapshots, trailing-BUY repricing trigger inputs/results, decisions and executable intents. Regression coverage verifies event/evaluation correlation.
- Bootstrap now emits DEBUG per-fill accounting records, including trade/execution/order identity, side, price, quantities, actual commission facts, before/after Position and RecoveryLedger snapshots, exact per-fill active/free base and quote cash-flow deltas, BUY cost/SELL proceeds deltas, outstanding recovery/profit deltas, and applied/duplicate outcome. Rejected fills log errors and unchanged state.
- A bootstrap regression test verifies the per-fill accounting trace.
- README and roadmap now record the incident findings, current fixes and explicit acceptance blockers.

#### Incident findings and source status — 2026-11-04

1. **The +0.20730 USDT difference is explained.** The historical Journal has 21 BUY fills (8,400 DOGE / 635.85200 USDT) and 8 SELL fills (8,390 DOGE / 636.42265 USDT), net +0.57065 USDT quote cash flow. The five recovery.cycle_completed profits are +0.07808, +0.03285, +0.06053, +0.03584, and +0.36335 USDT; they sum exactly to +0.57065. The previous four cycles sum to +0.20730. The +0.36335 value was the last cycle, not the session total.
2. **The twelve BUYs were a confirmed stale-state race.** All 12 distinct 400-DOGE BUYs at 0.07598 USDT were acknowledged FILLED before the first execution fill was applied. The engine now awaits complete canonical fill-history retrieval and application before releasing the serialized transition. Tests cover delayed immediate-FILLED reconciliation and 12 sequential fills through the real Conservative policy, verifying that each next BUY uses the preceding reconciled lastBuyPrice.
3. **Residual inventory and dust:** follow the canonical specification's sell-through, exact keepQuantity, dust classification, and accounting-basis rules. Older residual-suppression descriptions in this document are superseded.
4. **Fee reserve:** follow the canonical specification; this document does not define fee rates or order-type policy.
5. **Account audit:** trading-enabled startup requires a ready, durably flushable Journal; OPENING all-asset balances are flushed before engine activation. Graceful shutdown reconciles owned orders and flushes CLOSING open-order and balance evidence before broker disconnect. The read-only journal:balance-audit command reports per-asset balance deltas and sums per-cycle recovery profits per Journal session.

#### Remaining blockers — work in this order

1. **Exact-head CI before merge:** run the required workflows on the exact current PR head. The previous failure came from an earlier merge ref; current branch expectation has been corrected.
2. **Follow-up lifecycle overlap matrix:** streamed non-terminal → FILLED/TRADE ordering, multiple partial fills, duplicate/out-of-order reports, cancel/fill overlap, REST/stream reconciliation overlap, same-price market events while pending/active, and shutdown while reconciliation is pending.
3. **Follow-up accounting invariants:** verify base-asset and quote-asset commission effects, unsupported third-asset fees, incomplete commission data, and Portfolio/RecoveryLedger per-fill and per-cycle reconciliation.
4. **Follow-up new-session balance audit:** the historical incident Journal predates OPENING/CLOSING snapshots. Run `journal:balance-audit` against a future closed TESTNET session and reconcile per-asset deltas with exchange trade/commission history and external account movements.
5. **Ownership baseline:** the account is pre-funded (12,321 DOGE and 517 non-zero assets). Do not infer Harvester-owned inventory from wallet totals. Separate Harvester executions/orders from external balances/trades before any controlled run.
6. **Commission verification:** historical executions reported zero commissions under the earlier account setting. Verify the later 0.1% maker/taker setting before any future controlled execution. Use actual per-fill commission amount, asset, and status; never retroactively apply the new rate.
7. **Controlled TESTNET gate:** keep the process stopped. No restart or order submission until follow-up lifecycle/account-baseline checks pass and an operator explicitly approves the controlled run.

#### Current gate

- Confirmed source fixes: committed to PR #513.
- 0.20730 USDT cycle/session discrepancy: resolved exactly from the five Journal cycle events.
- Twelve-BUY stale-state race: root cause confirmed; awaited fill-reconciliation barrier and deterministic regression coverage committed.
- Post-cycle residual inventory / MIN_NOTIONAL behavior: policy guard, pair pause, and engine-level regressions committed; exact-head test result still pending.
- Full lifecycle overlap matrix: incomplete.
- Current PREFLIGHT/RECOVERY account and open-order audits, paired CLOSING open-order/balance audits, and targeted COMMISSION_BASELINE are implemented; no successful controlled TESTNET acceptance is claimed.
- TESTNET: stopped; no restart/order submission.
- Merge: authorized once required CI passes on the exact current PR head; TESTNET restart remains separately gated.

## Mandatory account snapshot audit

Conservative completion, exact keepQuantity, residual sell-through, dust, and basis-reset rules are defined only in [the canonical specification](../strategies/conservative/conservative-domain-specification.md). The older residual-suppression wording in this document is superseded.

Trading-enabled startup MUST NOT open user-data readiness or start market-data subscriptions unless the Journal has successfully started and exposes durable flush(), and the account PREFLIGHT durable-fact plus Journal barriers have completed. The broker's raw account response may contain every wallet asset, but the runtime AccountSnapshot and `account.snapshot_captured` DTO are filtered to base/quote assets from all configured market metadata plus third-asset commission baselines actually used; unrelated wallet assets are not journaled. PREFLIGHT account and complete account-wide open-order events are flushed before market subscriptions. Same-process reconnect publishes and flushes RECOVERY account/open-order audits before acknowledging the broker generation. A targeted COMMISSION_BASELINE event contains one newly used third-asset fee balance. Graceful trading-enabled shutdown drains accepted user-data events, reconciles owned orders, proves owned-order safety, captures and durably records the complete account-wide CLOSING open-order set, then captures and durably records filtered CLOSING account balances while the broker WebSocket API remains connected. Each refreshed CLOSING balance audit is paired with a fresh order snapshot before market/user-data intake stops and the broker disconnects. External orders remain unowned and untouched. A failed, partial, or malformed open-order read is recorded as BLOCKED (not an empty/READY account) and marks the CLOSING balance audit INCOMPLETE; an external-order ownership BLOCKED classification alone does not mark the balance audit incomplete. The engine object is composed before PREFLIGHT, but its `canTrade` gate remains closed until the PREFLIGHT barriers pass.

Account-level balance changes are a cross-check only. They cannot be labeled profit until executions, commission asset/amount, external deposits/withdrawals/transfers, and remaining inventory valuation are reconciled. Do not assign external balances to strategy Portfolio.

The historical +0.20730 USDT scope mismatch and twelve-BUY acknowledgement/fill race were resolved and source-remediated in PR #513. The remaining current gates are ADR-0001 process-restart reconciliation Steps 8–9 (#654) and separately authorized controlled TESTNET acceptance; the current runbook remains CLOSED / PAUSED. No TESTNET restart or order submission is authorized by this document.

After a session has been stopped gracefully, use `pnpm run journal:balance-audit` from `apps/harvester` to compare its PREFLIGHT and CLOSING snapshots. The command reports exact per-asset quantity deltas and fails if either endpoint is absent or the closing audit is incomplete. Legacy historical `OPENING` records remain readable; new runtime sessions use `PREFLIGHT`. It does not claim profit from balances alone.

### Post-PR #515 status correction — 2026-11-04

This status supersedes older incident-handoff text in this document that describes PR #515 as pending or its lifecycle/accounting matrix as incomplete. PR #515 is merged; its offline acceptance matrix and exact-head CI are complete. The first live TESTNET lifecycle and opening/closing account reconciliation remain unaccepted; the controlled runbook is CLOSED / PAUSED. ADR-0001 Step 8 projection/invariant parity and Step 9 crash/restart proof also remain open under #654. Current account and open-order audit phases and tracked asset scope are defined above and in [Journal Operations](../journal/journal-operations.md). No TESTNET/LIVE write is authorized by this document update or P3.

### Latest ZROUSDT TESTNET reconciliation incident — 2026-11-04

The follow-up branch addresses two broker/engine contract defects. Binance `myTrades` has no client order ID, so REST fills are correlated by exchange order ID, symbol/market and side; a present client ID remains a strict consistency check. Binance `allOrders.orderId` is a cursor lower bound, not an exact filter; the broker now returns only the exact requested order's canonical snapshot. The engine retains the acknowledged broker order ID in an active UNKNOWN order with zero reconciled quantity while execution history is unresolved, preserving the CanonicalOrder rule that PENDING cannot have a broker ID. Later user-data or shutdown reconciliation can advance it without resuming a paused pair.

SELL 698745 cancellation follows the Conservative BUY-filled path: cancel the old recovery SELL, reconcile its fills, and wait for a subsequent eligible market event to evaluate a replacement against the new inventory. The cancellation event ID `IR2BlFAQOVPlsCtcQqq2A5` cannot be attributed to Binance `c` or `C` without raw execution-report evidence. Mark that attribution and any actual replacement as **NOT OBSERVED**, not confirmed cancel/replace behavior.

Exact accounting baseline: trade 9939 = 5 ZRO at 1.792, 8.96 USDT gross, 0.005 ZRO fee; trade 9940 = 5 ZRO at 1.789, 8.945 USDT gross, 0.005 ZRO fee. Combined net 9.990 ZRO, invested/recovery 17.905 USDT, sell proceeds 0, realized net profit -17.905 USDT. No new TESTNET operation was performed. Offline CI and the next joint controlled TESTNET session remain separate gates.

## Account-scoped safety blockers and order admission

An active `scope: ACCOUNT` safety blocker is a hard global admission stop. It takes precedence over Conservative, Legacy Position Reducer, strategy-pause, volatility, and shutdown exceptions. No BUY or SELL—including a purpose-tagged shutdown Legacy Position Reducer SELL—may reach the broker while the blocker is active.

Startup readiness and the shared final submission gate both consult current blocker state. The final gate must re-check immediately before broker I/O rather than relying on readiness cached when the engine was created.

LPR STOP is a separate strategy-purpose investment gate, not a generic `scope: ACCOUNT` safety blocker. Under the owner-approved contract in [LPR issue #1780](https://github.com/45s/coinzilla/issues/1780), it blocks additional LPR BUY spending, preserves existing-order WAIT/RECONCILE and confirmed-fill accounting, and permits an otherwise-valid recovery SELL for an existing Position, including cancellation, reconciliation, repricing and replacement of that Position's single active SELL when confirmed BUY fills change its target. It does not authorize a new independent SELL cycle or bypass any independent safety, custody, ownership, exchange-filter or profitability gate. An authorized administrator may resolve STOP only after the cause is fixed, authoritative orders/fills/balances are reconciled, accounting/reservations are verified and the durable resolution is acknowledged; no automatic clear or implicit resume is permitted.

The durable LPR STOP fact retains `scope: ACCOUNT` because the safety-fact schema supports ACCOUNT and MARKET scopes, but its `LEGACY_POSITION_REDUCER_STOP_WORKFLOW` producer is not a generic account-admission blocker. The generic account gate is derived only from user-data/account-integrity state. PR #1926 separates the LPR-specific BUY gate from the shared ACCOUNT gate: pending or failed STOP persistence blocks both LPR sides; after durable acknowledgement, only new LPR BUY spending remains blocked and an otherwise-valid recovery SELL may proceed under the one-active-SELL-per-Position reservation. A terminal, authoritatively reconciled SELL may be replaced for the same Position after confirmed BUY fills change its target; independent safety gates remain mandatory. An UNKNOWN active SELL is not accepted as coverage from `getCanonicalOrder` identity/status alone: canonical order history and complete `getFills` history must reconcile to cumulative executed quantity and durable Journal fill IDs before the order can remain active coverage. Terminal history must go through terminal-fill/fee/mixed-SELL accounting. Missing capability, incomplete pagination, lag or mismatch keeps the market paused; do not cancel/replace the original SELL or release its reservation. Generic ACCOUNT blockers remain absolute. The offline authenticated STOP-resolution CLI is available; the runtime operator facade remains read-only and does not expose interactive STOP resolution. [Issue #1843](https://github.com/45s/coinzilla/issues/1843) remains open for that acceptance and the full lifecycle proof.

Market-scoped blockers remain local to their symbol. The ADR-0008 Legacy Position Reducer SELL exception is limited to the documented market-level strategy safety pause and never bypasses a generic account blocker. The owner-approved LPR STOP exception is a distinct strategy-purpose rule and does not override any independent `scope: ACCOUNT` blocker.

Do not confuse an account open-order audit classification of `BLOCKED` with this safety gate. ADR-0004 remains authoritative: external orders stay unowned and untouched; `IGNORE` permits scoped continuation, while `BLOCK` prevents trading only on the affected market.

## Legacy Position Reducer STOP resolution boundary

Legacy Position Reducer STOP resolution is an offline, authenticated local OS-account action. It requires explicit cause-fixed acknowledgement, the exact durable blocker ID, fresh (at most five minutes old) authoritative account-wide order/fill/balance reconciliation for every configured market, zero unresolved facts/discrepancies, and verified Portfolio/legacy/reservation accounting. Copying operator identity fields or supplying UI evidence is not authentication.

Run `node scripts/legacy-position-reducer-stop.js --context <evidence.json> --operator-id <local-user> --action-id <unique-id> --resolution-reason <text> --cause-fixed` from the Harvester package. The command prints shared source identity before operator authentication; `--version` is side-effect-free. The historical `scripts/recovery-seller-stop.js` path delegates to this canonical command and is retained only for compatibility. The context file is operator-reviewed offline evidence; the command does not query exchanges or submit/cancel orders.

Durable resolution does not clear in-process BUY/SELL admission gates, reset runtime state, restart the process, or resume trading. The current process remains blocked and reports `requiresControlledRestart: true`. A separate controlled restart must perform fresh authoritative reconciliation and PREFLIGHT before execution. Telegram STOP status remains read-only.

The read-only operator STOP status reports `requiresControlledRestart` and both BUY/SELL admission-gate states so an operator can verify that durable resolution has not resumed execution.

## Offline Legacy Position Reducer BUY Journal replay

The offline Journal/account-audit path may replay only acknowledged, terminal, fully owned Legacy Position Reducer BUYs with complete fill identity and exact cumulative quantity. It reconstructs Portfolio base inventory and quote cash flow; third-asset commission accounting requires its captured baseline.

Active or UNKNOWN BUYs, incomplete/contradictory Journal evidence, and LPR SELL fills without durable mixed-sell allocation evidence remain deferred. This is accounting-only: offline replay never resolves LPR STOP, authorizes controlled restart, or enables runtime restoration. No exchange/account operations are part of this workflow.

## Incident hardening: submission, ledger, and accounting integrity

A registered order that is deferred before broker I/O is a **known-not-sent** outcome, not an unknown broker outcome. The executor must durably close the submission intent as `REJECTED` with `brokerRequestAttempted: false` before removing the registered pending order. For an LPR SELL, cleanup must also release the exact cycle reservation. If either cleanup acknowledgement is missing or fails, retain the durable unresolved STOP; if broker I/O was attempted and its outcome is ambiguous, retain the existing UNKNOWN/STOP behavior. Never infer a broker result from a local timeout or gate failure.

```mermaid
sequenceDiagram
  participant Executor
  participant Intent as Durable intent
  participant LPR as LPR state
  participant Gate as Final pre-broker gate
  participant Broker
  Executor->>Intent: Persist submission intent
  Executor->>LPR: Reserve SELL and register pending order
  Executor->>Gate: Re-check freshness and admission
  alt Gate defers or throws
    Executor->>Intent: Persist REJECTED / brokerRequestAttempted=false
    Executor->>LPR: Remove pending order and release exact reservation
    alt Cleanup not confirmed
      Executor->>Intent: Latch durable unresolved STOP
    end
  else Gate allows
    Executor->>Broker: Place order
    alt Broker outcome ambiguous
      Executor->>Intent: Preserve UNKNOWN / STOP
    else Broker outcome authoritative
      Broker-->>Executor: Acknowledgement or rejection
    end
  end
```

Dual-store ledger writes are complete only when every required store has persisted the operation. A failure must retain the failing store name, operation, and original cause. Partial success must not advance the composite history cursor or report history coverage complete. Replaying the same canonical upsert must be idempotent and converge the stores before cursor advancement.

Conservative evaluation requires the strategy Position and its RecoveryLedger to contain identical canonical fill identities and fingerprints, with matching cost basis. A non-zero position without canonical fill evidence, a missing/divergent ledger projection, or a cost-basis mismatch fails closed before evaluation. Commission status is authoritative: missing commission evidence remains UNKNOWN; an empty commission list is not independently proof of zero fees. Only a canonical fill marked COMPLETE by the broker adapter may be included in realized P&L.

The LPR `CYCLE_ACCUMULATING` eligibility reason is a SELL-cycle gate in the current transition evaluator. It must not be reinterpreted as a BUY denial or bypassed to manufacture inventory. Without LPR-owned canonical fills there is no LPR recovery inventory to sell; exchange wallet balances and unowned orders are not substitutes for LPR inventory.

### Conservative base-inventory projection integrity

The Conservative RecoveryLedger mirrors total strategy-owned base inventory in netBaseQuantity, including free residual inventory. Every canonical BUY contributes executed base quantity less base-asset commission; every canonical SELL removes executed base quantity plus base-asset commission. The mirror is preserved across recovery-cycle resets and must match Portfolio.Position.totalBaseQuantity before and after each accounting update and before strategy evaluation. A mismatch fails closed with both projection values and a market-wide, strategy-labelled position diagnostic; it is never repaired by substituting order-requested quantity.

Commission completeness remains authoritative: UNKNOWN or PARTIAL commission evidence is rejected before either projection is committed. The Binance fill adapter distinguishes an explicit zero commission from an absent raw commission field; the latter remains UNKNOWN and cannot be treated as zero.
