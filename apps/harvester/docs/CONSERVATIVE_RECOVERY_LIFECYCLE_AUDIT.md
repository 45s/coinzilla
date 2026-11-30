# Conservative Recovery Lifecycle Audit

**Tracking:** [#1359](https://github.com/45s/coinzilla/issues/1359), [#1362](https://github.com/45s/coinzilla/issues/1362)
**Application:** `apps/harvester`
**Strategy:** Conservative
**Evidence baseline:** 2026-11-17 ADAUSDT Binance TESTNET session, preserved in [PR #1358](https://github.com/45s/coinzilla/pull/1358)
**Implementation evidence:** [PR #1363](https://github.com/45s/coinzilla/pull/1363) for the MIN_NOTIONAL dust correction; [PR #1411](https://github.com/45s/coinzilla/pull/1411) for the deterministic ADA replay and TESTNET configuration correction.

## Purpose and safety boundary

This document maps the acceptance criteria in #1359 and #1362 to existing implementation and deterministic offline tests. It distinguishes confirmed defects from expected safety outcomes. A test passing is evidence for the behavior it exercises; it is not evidence that a live or TESTNET session was run.

No exchange orders, cancellations, account mutations, or broker integration session were performed for this audit. Automatic restart restoration remains disabled under [#654](https://github.com/45s/coinzilla/issues/654) and is not part of this work.

## Historical ADA facts

The incident record is preserved as historical evidence. The TESTNET pair configuration at the time used 0.075% maker/taker values by operator oversight; the execution records, not the later configuration, remain authoritative.

| Fact | Exact value |
|---|---:|
| BUY fill 1 | 50 ADA at 0.1524 |
| BUY base commission 1 | 0.05 ADA |
| BUY fill 2 | 50 ADA at 0.1519 |
| BUY base commission 2 | 0.05 ADA |
| Total BUY quote cost | 15.215 USDT |
| Recovery SELL | 99.8 ADA at 0.1531 |
| SELL gross proceeds | 15.27938 USDT |
| Actual SELL commission | 0.01527938 USDT |
| SELL net proceeds | 15.26410062 USDT |
| Realized net profit | 0.04910062 USDT |
| Configured minimum profit | 0.05 USDT |
| Profit shortfall | 0.00089938 USDT |
| Residual inventory | 0.1 ADA |
| Quantity step / minimum quantity | 0.1 ADA / 0.1 ADA |
| Minimum notional | 5 USDT |

The BUY commissions leave 99.9 ADA. The 99.8 ADA SELL leaves 0.1 ADA. That residual is quantity-valid, but its notional is far below 5 USDT. It is **MIN_NOTIONAL dust**, not quantity-step dust.

The 0.04910062 USDT realized profit is below the configured 0.05 USDT target. The correct outcome for this evidence is `CONTINUE_SELL_THROUGH` with reason `RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY`; the pair must not falsely complete the recovery cycle.

## Findings and dispositions

| Finding | Classification | Disposition |
|---|---|---|
| ADA 0.1 residual was classified as quantity-increment dust even though it met quantity filters and failed minimum notional | Confirmed defect | Fixed and merged in [#1363](https://github.com/45s/coinzilla/pull/1363). Keep MIN_NOTIONAL distinct from QUANTITY_INCREMENT and validate the exchange evidence. |
| TESTNET pair configuration contained 0.075%/0% maker entries despite the documented account setting of 0.1% maker/taker | Operator configuration mismatch | Corrected in PR #1411 by explicit operator direction: every TESTNET pair entry, enabled or disabled, is 0.1%/0.1%; LIVE entries are preserved. Historical fills are not recalculated. |
| ADA realized profit is 0.00089938 USDT below minProfit | Expected strategy outcome | Continue recovery; do not allocate free inventory or mark the cycle complete. The replay verifies the explicit non-completed outcome. |
| The 0.1 ADA residual cannot satisfy MIN_NOTIONAL for a recovery SELL | Exchange constraint, not an accounting defect | Preserve the residual as validated MIN_NOTIONAL dust. Do not invent a SELL or relax exchange filters. |
| Shutdown cancels the pending next BUY but cannot prove a recovery SELL covers the incomplete cycle | Expected fail-closed safety outcome | Shutdown returns `CONSERVATIVE_SHUTDOWN_SAFETY_UNPROVEN` / `RECOVERY_SELL_COVERAGE_UNVERIFIED` and `SHUTDOWN_RECOVERY_REPLACEMENT_NOT_SUBMITTED`. Do not weaken this gate or claim clean shutdown. |
| Restart restoration | Explicitly out of scope | Remains disabled under #654. No restart-restoration behavior is claimed or enabled. |

## Acceptance evidence map

All test paths below are under `apps/harvester`.

| #1362 acceptance area | Deterministic evidence |
|---|---|
| Exact ADA offline lifecycle and accounting | `test/replays/ada-conservative-recovery-replay.test.js`: two BUY fills, actual base commissions, SELL replacement, actual quote commission, exact 0.04910062 USDT profit, 0.1 ADA MIN_NOTIONAL residual, duplicate SELL delivery, and shutdown. |
| Base-asset and quote-asset commissions | `src/domain/strategies/conservative/recovery-fill-accounting.test.js`: actual quote BUY commission, quote SELL commission, base-asset commissions, aggregated commission entries, and invalid/unvalued third-asset commission cases. The ADA replay exercises the real base-BUY / quote-SELL asset combination. |
| Partial/multiple SELL fills | `src/use-cases/conservative-trading-engine.test.js`: `reconciles multiple actual SELL fills before completing recovery` and `terminal recovery SELL reconciles partial fills and commissions before reevaluation`. |
| Duplicate evidence and exact-once accounting | `src/use-cases/create-portfolio-workflow.test.js`: `does not account the same canonical fill twice when deliveries overlap`; `src/use-cases/conservative-trading-engine.test.js`: `does not publish a Fill when accounting reports an idempotent duplicate`; the DOGE successful-cycle replay verifies one completion after replaying identical terminal SELL evidence; the ADA replay verifies unchanged accounting after duplicate delivery. |
| Below/equal/above minProfit | `src/domain/strategies/conservative/recovery-completion.test.js`: below-target pause when no sellable residual remains and continuation when sellable inventory remains; `src/domain/strategies/conservative/recovery-sell-plan-accounting.test.js`: one tick below target, exact equality after actual quote commission, and above-target realized profit; the ADA replay verifies its exact below-target outcome. |
| Valid residual and sell-through | `src/domain/strategies/conservative/recovery-completion.test.js`: `defers completion while any active residual remains above keepQuantity`; `src/use-cases/create-portfolio-workflow.test.js`: durable non-completion outcome before returning and unchanged accounting projections. |
| Dust classes and exchange evidence | `src/domain/strategies/conservative/recovery-completion.dust.test.js`: MIN_NOTIONAL, MIN_QUANTITY, QUANTITY_INCREMENT, fee-adjusted quantity-step dust, price-filter rejection, exact residual matching, and contradictory/non-limiting filter evidence. The merged #1363 regression covers the ADA 0.1 MIN_NOTIONAL case. |
| Recovery SELL filter refresh policy | Owner-approved policy: fetch and validate exchange filters at startup, reuse the snapshot for the process lifetime, and refresh only the affected symbol after a definite, known-outcome broker exchange-filter rejection. No TTL, elapsed-age refresh, background polling, or pre-emptive refresh. Merged PR #2020 implements the rejection classifier and no-blind-resubmit behavior; see `CG-004` in the [scenario catalog](../../../docs/testing/SCENARIO_CATALOG.md#cg-004--startup-exchange-filters-are-refreshed-only-after-a-definite-broker-filter-rejection). |
| Recovery SELL metadata request behavior | `src/use-cases/conservative-trading-engine.test.js`: `reuses startup exchange filters for recovery SELL evaluations regardless of elapsed time`, `definite Binance filter rejection refreshes filters once and removes PENDING without marking UNKNOWN`, and `pauses the market when filters cannot be refreshed after a definite broker filter rejection`. `create-market-metadata-cache.test.js` proves startup-cache reuse, symbol-scoped forced refresh, successful cache replacement, failed-refresh preservation and market-identity validation. The Nov 28 Journal gap does not prove Binance changed its filters. |
| Reconciliation and unknown/stale exchange outcomes | `src/use-cases/conservative-trading-engine.test.js`: `keeps UNKNOWN exchange order states active and waits for authoritative resolution`; `terminal recovery SELL with incomplete or conflicting fill history cannot advance`; `terminal recovery SELL reconciles partial fills and commissions before reevaluation`; `preserves the existing recovery SELL when shutdown market data is stale`; `fails closed when shutdown recovery SELL cancellation or replacement submission is unresolved`. |
| Shutdown cannot fabricate completion | ADA replay asserts no `recovery.cycle_completed` event and verifies the fail-closed shutdown error. Engine tests cover unresolved cancellation/replacement, UNKNOWN orders, and recovery SELL coverage. |
| Durability before completion/reset | `src/use-cases/create-portfolio-workflow.test.js`: durable non-completion before return; completed outcome bound to the exact fully filled terminal SELL before reset; no completion/reset without canonical fully filled terminal SELL; and no projection mutation when durable outcome persistence fails. |

## TESTNET configuration correction

PR #1411 updates all configured TESTNET pair entries to `makerPercent: 0.1` and `takerPercent: 0.1`, including disabled pairs. Configured LIVE pair rates remain unchanged. A regression enumerates configured pairs by `tradingEnvironment` and verifies both rules.

This is the explicit static configuration correction requested by the operator. It is not a change to the general fee policy, does not establish exchange-side fee evidence, and does not retroactively recalculate historical fills. Every new execution must continue to use the actual commission amount and asset returned by the exchange.

## Resolved acceptance gap — broader recovery lifecycle proof

A source review of `develop` at `543753da5938eba2d95ad19d74c3f98a991e6461` on 2026-11-18 confirmed that recovery SELL planning and dust completion do not require a fresh exchange-filter read. In `src/use-cases/conservative-trading-engine.js`, `createMarketMetadataCache()` returns refreshed metadata when present and otherwise falls back to the process-start `getMarketMetadata()` snapshot. `refreshTrailingBuyMarketMetadata()` calls `broker.getSymbolFilters()` and updates the refreshed metadata only in the trailing-BUY replacement path. `src/use-cases/create-latest-transition-evaluator.js` builds strategy inputs from `getCurrentMarketMetadata()` without refreshing filters first. The architecture guide, [Broker–Harvester trading flow](architecture/BROKER_HARVESTER_TRADING_FLOW.md), also states that bootstrap loads the map once and no background refresh is claimed.

The 2026-11-18 recovery-filter freshness defect is closed by merged PR #1670. The 2026-11-22 archive then confirmed two additional implementation defects: missing durable submission-intent/outcome facts and current-process-owned BUYs surviving safety-critical strategy pauses. Those are fixed by merged PR #1750 and PR #1755. This follow-up in [PR #1761](https://github.com/45s/coinzilla/pull/1761) adds the sanitized archive and exact accounting reconstruction, then extends the evidence through the production Harvester runtime for all three archived markets. That replay exposed and fixed a separate current-develop shutdown race: an in-flight evaluation could repopulate `deferredEvaluations` after the synchronous shutdown clear. The shutdown BUY gate is now raised synchronously, deferred cleanup is serialized behind in-flight transitions, and the shutdown participant waits for that barrier before cancellation/reconciliation. The tracking issue remains open until final exact-head checks and lifecycle acceptance review; historical filter values and successful shutdown for the archived session remain unproven. Parent issue #1359 remains open for its broader scope. Do not weaken exchange-filter, minimum-profit, reconciliation, durability, readiness, or shutdown gates.

PR #1411's merged scope is complete: TESTNET pair configuration is aligned to 0.1% maker/taker while LIVE entries remain unchanged; the offline ADA replay and duplicate-terminal-fill evidence are implemented; historical execution facts are preserved. The PR did not implement the recovery-SELL filter refresh and must not be described as doing so.

## Verification and handoff

- [x] PR #1411 merged to `develop` as `88b89995a4f9e62a6fe4b0451ea675ce0495b539`; final PR head `c676e0254269b70b21bfaddbc43eb14d24ad7014` passed all six required CI contexts and the advisory External Documentation Links workflow (the TESTNET integration job was skipped).
- [x] Exact-head Harvester unit tests pass.
- [x] Exact-head configured Harvester targeted tests pass.
- [x] Exact-head Harvester coverage and workspace coverage pass.
- [x] Exact-head strict ESLint, JavaScript syntax, dependency audit, and external documentation-link checks pass.
- [x] Offline ADA replay passes without exchange access.

Historical verification baseline: PR #1411 head `c676e0254269b70b21bfaddbc43eb14d24ad7014`, merged to `develop` as `88b89995a4f9e62a6fe4b0451ea675ce0495b539`. Current lifecycle verification is recorded in the 2026-11-23 follow-up below; every later commit still requires fresh exact-head verification.

## Handoff notes

The audit is intentionally evidence-led. If a later reviewer finds a criterion not covered by the cited assertion, add a focused RED → GREEN test and update this document, the domain test inventory, the accounting invariants, and the roadmap in the same commit. Do not weaken exchange-filter, minimum-profit, Journal durability, reconciliation, readiness, or shutdown gates.

## 2026-11-21 — Recovery SELL filter freshness test-first checkpoint

- Added deterministic engine regressions for an active Conservative recovery position: the strategy must receive a refreshed same-market filter snapshot, reuse it only within 30 seconds, and refresh after expiry.
- Added a failure regression proving that an unavailable filter read blocks strategy evaluation, prevents order submission, and pauses only the affected market with `RECOVERY_SELL_FILTERS_UNAVAILABLE`.
- Exact-head targeted CI confirmed RED on commit `6f8718f4a204f7eff8a1a62cedf7f70ae471f53e`: the fresh-rule assertion observed `5` instead of `1000`, and the unavailable-filter assertion observed `ok: true` instead of `false`. The GREEN implementation merged in PR #1670 at exact head `bfc0fe6df389827c42d9e5d1a8fcb91c87d7dafe`; all six configured workflow runs succeeded on that exact head.
- No TESTNET/LIVE API calls, order placement/cancellation, or account mutations were performed.

## 2026-11-21 — Recovery filter freshness implementation (historical; superseded 2026-11-29)

- Historical PR #1670 behavior refreshed validated exchange filters before active recovery evaluation when the per-symbol snapshot exceeded 30 seconds. This age-based request was superseded by the 2026-11-29 owner decision: reuse startup metadata for the process lifetime and refresh only after a definite broker filter rejection.
- The refresh validates the configured pair and exact market identity, shares the same cache with forced trailing-BUY refresh, and fails closed with `RECOVERY_SELL_FILTERS_UNAVAILABLE` when current evidence cannot be obtained.
- No background polling was introduced. Existing acknowledged exchange orders are not canceled or replaced by this filter-read path.
- Exact-head GREEN verification passed on PR #1670 head `bfc0fe6df389827c42d9e5d1a8fcb91c87d7dafe`; this closes the filter-freshness item only. Submission durability and strategy-pause BUY cancellation were subsequently fixed by PRs #1750 and #1755.

## 2026-11-21 — GREEN implementation follow-up

- The first GREEN CI attempt exposed missing `getSymbolFilters` support in the multi-market broker fake. The fixture now supplies deterministic same-market metadata and honors explicit per-test overrides; no production fallback to startup metadata was added.
- The recovery-filter integration tests live in the focused multi-market engine suite, not the oversized single-market test file. They seed a real Portfolio/RecoveryLedger Position and use the production Conservative policy with the reconciled completed-BUY reference supplied by the test fixture.
- The valid-filter scenario proves a recovery SELL is submitted; the changed-MIN_NOTIONAL scenario proves the refreshed rules reach strategy evaluation and suppress an inadmissible SELL; the retrieval-failure scenario proves market pause and no SELL submission.
- `MarketMetadataRefreshError` exposes stable codes for unavailable filters, wrong-market metadata, and clock rollback while preserving the original exchange error as `cause`. The existing trailing-BUY wrapper preserves its historical error result and continues to force-refresh filters.
- Exact-head targeted tests, strict ESLint, full unit tests, coverage, syntax, and dependency audit are pending for the corrected commit. The RED evidence from `6f8718f4a204f7eff8a1a62cedf7f70ae471f53e` remains the source-gap proof.

## 2026-11-23 — 2026-11-22 archive reconstruction and lifecycle disposition

### Source integrity and fixture provenance

- Immutable source: private repository `45s/coinzilla-archive`, commit `f283c90db9143c74683ae5bf9c7bb52e09590d56`, directory `archives/2026-11-22T17-35-17Z_77213df6`.
- Recovery runtime session: `ebe7c1d3-ff7d-47db-b2fe-2e5ec9594c1c`. The original `PROCESS_STARTED` fact does not record the runtime source commit; `dataCommitHash` is archive-data provenance, not a verified source-code commit.
- The 49-record Operational State fact stream has consecutive sequences 0–48 and consistent previous-digest links; terminal fact digest is `154720ef4b575e5a189fc6aa78fd9575917537d02e808403593ab4c09c8dd4b8`. All 49 manifest entries have matching sequence/count values and reference the corresponding committed fact digests; terminal manifest digest is `d4d5c84fa9857cf721f10955f17a816845900538779454e02d2dd6f80db65bef`. The facts file SHA-256 is `1b923c1a090904df601463d14681090165b7f8d50a3806e96655699d90a97295`; the manifest SHA-256 is `3063f9ce829cce8a66a471672abee6b77ff52b6647b0b786381adc1db5f264bc`.
- Selected cumulative terminal log: `terminal.log` SHA-256 `6ec912690afbfeb1d9c87c674647a34e11d855b2d59337c34ac58d54d2a93d33` (429 lines). The archive manifest says cumulative logs are only the final 5% and only the newest session directory is retained. The newest session directory belongs to a separate startup retry, `403b10b2-17aa-4760-a6e9-c36453cd73e2`, not the original recovery runtime.
- The database dump is present in the archive manifest but was not inspected in this audit. Therefore the historical filter state is **unverified**, not proven absent from every archived artifact.
- The sanitized, source-hashed projection is preserved at `test/audits/fixtures/2026-11-22-conservative-recovery.json`. It retains exact fill/order identifiers, timestamps, commission amounts/assets, distinct fact/manifest terminal digests and 49-record digest-link metadata, selected log line numbers and fact hashes; it omits account identifiers, balances, provider-instance identifiers and unrelated log content. The fixture's recovery runtime session ID comes from `PROCESS_STARTED`; the separately retained newest session directory is the later startup retry, not the recovery runtime.

### Exact archived fill accounting

All amounts below are exact decimal strings. BUY commissions were charged in the base asset and reduce inventory; SELL commissions were charged in USDT and reduce net SELL proceeds.

| Market | Cycle fills | BUY cost | Net SELL proceeds | Realized net profit | Residual | Keep | Min profit |
|---|---:|---:|---:|---:|---:|---:|---:|
| ZROUSDT | 4 BUY / 1 SELL | 23.37 USDT | 23.3978787 USDT | +0.0278787 USDT | 0.03 ZRO | 0.01 ZRO | 0.01 USDT |
| DOGEUSDT | 4 BUY / 1 SELL | 87.64 USDT | 87.65320905 USDT | +0.01320905 USDT | 3.4 DOGE | 1 DOGE | 0.01 USDT |
| ADAUSDT | 1 BUY / 1 SELL | 7.2 USDT | 7.25318955 USDT | +0.05318955 USDT | 0.05 ADA | 0 ADA | 0.05 USDT |

Commission details:

- ZRO: four BUY fees of 0.005 ZRO; SELL fee 0.0234213 USDT.
- DOGE: four BUY fees of 0.4 DOGE; SELL fee 0.08774095 USDT.
- ADA: BUY fee 0.05 ADA; SELL fee 0.00726045 USDT.

All three `RECOVERY_CYCLE_NOT_COMPLETED` facts record `CONTINUE_SELL_THROUGH` with reason `RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH`. Each realized profit is at or above its configured minimum, but each residual is above `keepQuantity`. The current `evaluateRecoveryCompletion` contract therefore returns `eligible: false`, `pause: false`, and `RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH` when no dust disposition is supplied. These are valid non-completed cycle outcomes, not evidence that profit alone should have completed the cycle.

The archive does not preserve the historical LOT_SIZE, step-size, MIN_NOTIONAL or equivalent filter values at those decision timestamps in the recovered facts or selected terminal log. The terminal log only records that exchange trading rules were validated at startup, without their values. The database dump is present in the archive manifest but remains uninspected. Consequently, the historical sellability/dust classification of the three residuals is **INSUFFICIENT HISTORICAL EVIDENCE**. Do not backfill guessed filters or classify these residuals as dust from current exchange metadata. Current recovery planning now refreshes and validates filters through merged PR #1670.

### Order, pause and reconciliation chronology

- ZRO BUY `1001164` / client ID `h-dff68008c72c47a59368ad-16` was submitted and accepted at 08:56:41Z, before the ZRO pause at 09:03:57Z. It remained in the RECOVERY open-orders snapshot at 09:28:49Z and filled at 09:44:28.650Z. No cancellation-intent/outcome fact exists for this order. This is a confirmed strategy-safety-pause cancellation defect, fixed by merged PR #1755.
- LINK BUY `3029796` / client ID `h-dff68008c72c47a59368ad-23` was submitted and accepted at 09:49:42Z, before the `UNKNOWN_OR_EXTERNAL_ORDER_EVENT` pause at 09:50:53Z. It was canceled at 09:51:22Z under a separate `ACCOUNT_INTEGRITY_FAILURE` path, about 29 seconds after the pause. PR #1755 now cancels current-process-owned BUYs as part of safety-critical pause handling.
- The LINK and DOGE unowned SELL events in terminal-log lines 405 and 417 were rejected as unowned/invalid; they were not adopted as strategy orders. The associated safety-blocker facts are retained.
- The ADA SELL fill `binance:ADAUSDT:145942` executed at 09:53:32.976Z, 795 ms before the ADA `REST_STREAM_RECONCILIATION_FAILED` pause at 09:53:33.771Z, but its fact was recorded at 09:53:33.814Z. This is a delayed fill report, not evidence that the exchange execution occurred after the pause.
- Ten cancellation-intent facts have matching cancellation-outcome facts. None is for ZRO BUY `1001164`.
- The ZRO and DOGE `RECOVERY_CYCLE_COMPLETION_FAILED` pauses follow valid `CONTINUE_SELL_THROUGH` cycle facts. The available selected trace does not establish the downstream cause of those generic pauses. Their historical cause is **UNRESOLVED**; do not infer a dust or accounting defect from the reason label alone.
- The archive also contains an incomplete account-integrity reconciliation warning and repeated `HARVESTER_ORDER_HISTORY_RECORD_INVALID` diagnostics, a ZRO startup exchange-history synchronization failure, and a later Binance market-stream error. The full trace/database evidence was not available for root-cause attribution. These are recorded as separate historical diagnostics, not used to alter fill accounting or ownership conclusions.

### Durable submission facts and shutdown disposition

- The 49-record fact stream contains zero `ORDER_SUBMISSION_INTENT` and zero `ORDER_SUBMISSION_OUTCOME` facts, although the terminal log records SUBMITTED/ACCEPTED order events. The later startup retry failed closed because the legacy ledger could not project a provider-attributed fill without its preceding submission intent. PR #1750 fixes the callback-name mismatch and makes both durable callbacks mandatory when the Operational State Store is configured. The old archive remains unchanged.
- The original runtime has a `PROCESS_STARTED` fact and PREFLIGHT/RECOVERY snapshots, but no CLOSING account snapshot, no CLOSING open-orders snapshot and no `PROCESS_STOPPED` fact. The terminal log records shutdown-safety start at 11:10:28Z but no completion proof. Safe shutdown is therefore **UNPROVEN**; it must not be reported as successful.
- The separate startup retry at 11:10:47Z failed on the missing submission intent and retained the process lock because runtime shutdown was not confirmed. This is fail-closed evidence, not authorization to clear the lock, repair/backfill the archive or enable process-restart restoration. Restart restoration remains separately deferred under #654.
- The 2026-11-22 archive is a forensic input, not proof of a successful shutdown or a complete exchange-filter history.

### Fix mapping and verification

- Recovery SELL filter freshness: merged [PR #1670](https://github.com/45s/coinzilla/pull/1670), exact head `bfc0fe6df389827c42d9e5d1a8fcb91c87d7dafe`; all six configured workflows succeeded.
- Durable submission-intent/outcome barrier: merged [PR #1750](https://github.com/45s/coinzilla/pull/1750), exact head `6150d93bff4c12b30cf1eb598f6ec2e9a22bd59a`; all six configured workflows succeeded.
- Strategy safety-pause BUY cancellation/reconciliation: merged [PR #1755](https://github.com/45s/coinzilla/pull/1755), exact head `1638e83c033826050cc5b9a845819f626992bbe4`; all six configured workflows succeeded, including full workspace unit tests and coverage.
- This follow-up includes a deterministic offline archive-accounting test using production `Portfolio`, `RecoveryLedger`, `updateTradingAccounting` and `evaluateRecoveryCompletion`, plus `test/replays/2026-11-22-conservative-recovery-runtime-replay.test.js` which replays the archived ZRO/DOGE/ADA BUY/SELL fills through the production Harvester runtime. It asserts exact archived quote quantities and commissions, residuals and realized profit, one completion event, no strategy pause/runtime errors, and Portfolio/RecoveryLedger reset. Its test-runtime cleanup is synthetic replay evidence and does not change the historical shutdown disposition. `create-conservative-shutdown-safety.test.js` proves deferred cleanup waits behind an in-flight transition. The late SELL after safety pause is now proven in `src/bootstrap/user-data/create-user-data-event-safety-halt.test.js` using real `Fill`, `Portfolio`, `RecoveryLedger`, and `updateTradingAccounting`; it asserts exact retained quantity, cost, net proceeds, realized profit, duplicate no-op and latched safety state. The separate `conservative-strategy-safety-pause.integration.test.js` remains stubbed pause-gate evidence only. The configured Harvester targeted suite passed on exact head `8a845655c7f69ee4f930765ab3bed52936c5d0a3` after the safe order-history field diagnostic fix; full workspace/coverage/quality and documentation checks require a fresh exact-head run. Task Preflight is retired and is not a gate.
- No Binance/TESTNET API calls, order placement/cancellation, account mutation, archive rewrite, source-ledger backfill or restart-restoration change was performed.

## 2026-11-23 — current-runtime replay and shutdown ordering

- The exact archived ZRO, DOGE and ADA fill sequences now run through the production Harvester replay runtime with explicitly synthetic current-runtime exchange-filter fixtures. These fixtures are not archived decision-time evidence and do not change the historical `CONTINUE_SELL_THROUGH` dispositions.
- Under those synthetic fixtures, the runtime classifies ZRO's 0.02 physical dust as `MIN_NOTIONAL` after a fee-adjusted/step-rounded SELL candidate of 0.01 at 1.174 (0.01174 USDT evaluated notional); DOGE's 2.4 physical dust as `MIN_NOTIONAL` after a candidate of 2 at 0.05501 (0.11002 USDT evaluated notional); and ADA's 0.05 residual as `QUANTITY_INCREMENT` dust with a 0.1 step and zero rounded candidate. The tests assert both the retained residual and the exact emitted limiting-filter evidence.
- Every archived BUY/SELL replay supplies the exact recorded exchange `quoteQuantity`, commission amount and commission asset (base-asset BUY fees and quote-asset SELL fees); it does not use the harness's configured-rate fallback. The regressions assert exact realized profits of 0.0278787, 0.01320905 and 0.05318955 USDT; one completion event; no strategy pause/runtime errors; and aligned Portfolio/RecoveryLedger reset.
- The DOGE replay first exposed a current-develop shutdown race: the cycle completed, but immediate `runtime.stop()` failed with `DEFERRED_EVALUATION_PENDING`. The pre-fix implementation raised the shutdown BUY gate and cleared deferred evaluations outside the serialized transition queue. A transition already in progress could add a deferred marker after the clear.
- The fix preserves synchronous shutdown-gate activation but queues deferred-evaluation cleanup behind in-flight engine transitions. The Conservative shutdown participant awaits that barrier before starting owned-BUY cancellation and reconciliation. This prevents a stale deferred marker from blocking shutdown after the accepted transition has drained; it does not weaken unresolved-order, fill, Journal, or recovery-SELL coverage blockers.
- The shutdown race has a focused regression in `src/use-cases/create-conservative-shutdown-safety.test.js`; the exact runtime replay covers the DOGE investment-cap/deferred-evaluation path; and `src/bootstrap/user-data/create-user-data-event-safety-halt.test.js` now verifies that a late SELL fill after a safety pause is applied exactly once through real Portfolio/RecoveryLedger accounting while the pause remains latched and no BUY is reopened. The separate strategy-pause integration test remains stubbed.
- The configured Harvester targeted suite passed on exact head `8a845655c7f69ee4f930765ab3bed52936c5d0a3`, including the order-history validation-field diagnostic regression. Exact-head workspace unit tests, coverage, strict changed-file ESLint, actionlint, dependency audit and documentation links remain pending after the later implementation/documentation commits. Task Preflight is retired and is not a gate.
- This current-runtime evidence does not recover the historical runtime source SHA, decision-time exchange filters, or missing CLOSING/`PROCESS_STOPPED` facts. The 2026-11-22 historical shutdown remains **UNPROVEN**; current offline shutdown replay is not retroactive proof of the archived session.
- No Binance/TESTNET API calls, order placement/cancellation, account mutation, archive rewrite, database-dump inspection, source-ledger backfill or restart-restoration change was performed.

- A participant-level regression in `src/bootstrap/shutdown/create-conservative-shutdown-participant.test.js` verifies the shutdown barrier is awaited before owned-BUY cancellation begins; it is included in the final exact-head targeted run.

- The user-data-handler regression combines `createUserDataEventHandler()` with the real `createAccountIntegritySafetyHalt()`: a retryable `REST_STREAM_RECONCILIATION_FAILED` result triggers recovery-mode owned-order reconciliation followed by owned-BUY cancellation. A subsequent canonical ADA SELL Fill is applied through real Portfolio, RecoveryLedger and production `updateTradingAccounting`; exact retained quantity, BUY basis, net SELL proceeds, realized profit and duplicate no-op are asserted while readiness remains closed and deferred BUY evaluation does not resume. This covers the archived ADA late-report ordering without bypassing the production safety-halt entry point.

## 2026-11-23 — Commit-to-documentation traceability

This table makes the relationship between the implementation/test checkpoints and the living documentation explicit. It is a traceability aid, not a replacement for the source-to-test matrix above.

| Implementation / test checkpoint | Change represented | Authoritative documentation |
|---|---|---|
| `bd0f86ed58101d6abebe0d250e2f2c4819306513` | Sanitized archive fixture, source hashes, and exact historical accounting reconstruction | This audit; [accounting invariants](domain/ACCOUNTING_INVARIANTS.md); [domain test inventory](domain/DOMAIN_TEST_INVENTORY.md); [Harvester roadmap](../ROADMAP.md) |
| `2f504b9846fb0c218a855a4f6e95ab6a515b7c9b`, `6e2077605075b9fcdbe7d5e2978c9f092cdd4dd1`, `d64df44f8aa5faa68a74260461e19866b2b6900d`, `866256e8f21999639258fc858dbe706dd2ed1766`, `5c1a2f73826328b6f9590b48f2ef113506851562`, `22628f0649e368a60128c22c47714089708ead5b` | Test-only runtime replay refinements: explicit filters, investment-cap behavior, helper boundaries, exact archived commission facts, and dust evidence. No production behavior changed. | This audit's 2026-11-22 archive section; [domain test inventory](domain/DOMAIN_TEST_INVENTORY.md); [accounting invariants](domain/ACCOUNTING_INVARIANTS.md) |
| `2467d921da75df35261888333ee124bf0478df2c`, `c40ceb305fb64d7e0bc22930260130880506e144`, `e98ab24bf1e707ea4804fcf01bcef054a8d8ebbb`, `d63c022972c4b4c172811f3b02a60e222998f6fe` | Conservative shutdown deferred-work serialization, engine barrier exposure, participant wait, and removal of unsynchronized cleanup | [Harvester architecture](architecture.md); this audit's shutdown-race section; [accounting invariants](domain/ACCOUNTING_INVARIANTS.md); [Harvester roadmap](../ROADMAP.md) |
| `bddcbca39a9ba2a826f7fa4fe1486306b7fbf0b6`, `a3350692af668f78d15e7dc03b07c1b3491a00df` | Shutdown race and participant barrier regression coverage | This audit; [domain test inventory](domain/DOMAIN_TEST_INVENTORY.md); [critical behavior inventory](critical-behaviors.json) |
| `9f992a82104b8dc348cfb9d00e366919a9d00113`, `6cd81358a47b2514b659dbfbcf999a0d19843834`, `86bae3d8e4b0f4815520631fdec83d14ae48bf0b`, `36312eebac27171bf9cab37c8ef0558b43a168bf` | Late recovery SELL after safety pause and retryable REST/stream reconciliation safety-halt regressions | This audit; [accounting invariants](domain/ACCOUNTING_INVARIANTS.md); [domain test inventory](domain/DOMAIN_TEST_INVENTORY.md); [critical behavior inventory](critical-behaviors.json) |
| `4079869e4c2cc5ab3ce39d85bacc2db90bfd3e8c`, `fedb6ef30b583480c043cea207c46505b5e6a817`, `fc2820c9c5fa5956833a3ee38ece61248c993cd6`, `e5b611939d412489aa50d51e408b52e40f15cbd5` | Consolidated lifecycle/architecture/accounting/test-inventory/roadmap documentation and explicit separation of synthetic test filters from unknown historical filters | This audit; [Harvester architecture](architecture.md); [Harvester roadmap](../ROADMAP.md); [accounting invariants](domain/ACCOUNTING_INVARIANTS.md); [domain test inventory](domain/DOMAIN_TEST_INVENTORY.md) |

The shutdown behavior commits above are source-only commits; their corresponding living-documentation updates were consolidated in the subsequent documentation checkpoints rather than included in each original source commit. The branch history is preserved (no force-push or history rewrite). This limitation is disclosed rather than misrepresented as same-commit documentation. Future Harvester implementation/test increments must follow the per-commit documentation rule in `apps/harvester/AGENTS.md`.

## 2026-11-23 — implementation continuation and current evidence

- Task branch synchronization completed twice through internal PRs #1777 and #1778. Latest sync merge commit is `7ef954e73d4ea8c71b043728878eb1b71ab8bc44`, bringing in `develop` `b90f1536720edf077d80fecaecfbfcebf4a9ebff`. Current PR #1761 head at the completed verification checkpoint is `842b502422ac01b4926d662cb81683f4151715a3`, 69 ahead / 0 behind; PR #1761 remains draft.
- Runtime replay reads exact exchange `quoteQuantity` from the immutable archive fixture and asserts the execution report retains it.
- Archive fixture and regression tests retain separate fact/manifest terminal digests and all 49 digest-link records, checking previous links, manifest-to-fact references and cumulative counts.
- The scenario inventory was checked against 26 paths; two stale paths were corrected. `update-trading-accounting.test.js` exists and proves immutable atomic Portfolio/RecoveryLedger failure behavior.
- The user-data safety-halt regression applies the late SELL through real Portfolio/RecoveryLedger accounting. The separate strategy-pause test remains stubbed pause-gate evidence only.
- Order-history observer diagnostics now include only a bounded safe dotted identifier from `OrderHistoryValidationError.context.field`; the RED/GREEN regression verifies the diagnostic. This does not identify the field in the 28 historical failures.
- The selected terminal log contains 28 historical `HARVESTER_ORDER_HISTORY_RECORD_INVALID` occurrences. The first 14 precede the archived fact stream; the later 14 cluster within ~1.5 seconds of archived ZRO/DOGE/ADA fill facts or same-second pause/fill facts. This is temporal correlation, not proof of causation. The exact historical field/stage and root cause remain unknown.
- The only compressed session directory was inspected. Its startup-retry logs identify clean pre-fix `develop@3c78fcd0` (PR #1732), a startup projection failure for provider-attributed fill `h-dff68008c72c47a59368ad-2` at `mapExecutionFillFact`, followed by process-lock retention because shutdown was not confirmed. This is the separate #1743 issue and predates the callback fix merged in #1750; it is not the cause of the 28 order-history failures. The cumulative `harvester.log` and `trace.log` fetches returned no text, while compressed session logs were readable. Database dump remains uninspected.
- All six applicable workflows passed on exact head `842b502422ac01b4926d662cb81683f4151715a3`: Harvester Targeted Tests, Unit Tests, Test Coverage, Repository Quality, Dependency Audit and External Documentation Links. The read-only Binance TESTNET integration job was skipped. No TESTNET/LIVE writes, account mutations or restart were performed.

## 2026-11-23 immutable archive re-review checkpoint

A second source-level review was performed against the immutable archive repository, not only the sanitized fixture.

- Source repository/commit: `45s/coinzilla-archive@f283c90db9143c74683ae5bf9c7bb52e09590d56`.
- Archive directory: `archives/2026-11-22T17-35-17Z_77213df6/`.
- Recovery facts: 49 records, sequence 0–48. Every previous-fact-digest link is consistent.
- Manifest: 49 records, sequence 0–48. Every previous-manifest-digest link is consistent, and each manifest record's `lastCommittedDigest` matches its corresponding fact digest.
- Terminal log: 429 lines; 28 `Order history projection failed` occurrences with `HARVESTER_ORDER_HISTORY_RECORD_INVALID`.
- The terminal evidence records four failed user-data recovery attempts followed by transport reconnect at 11:28:26 and successful application recovery/subscription restoration at 11:28:49.
- The archived process also records startup exchange-history synchronization failure for ZRO, safety pauses for ZRO/DOGE/LINK/ADA, an account-integrity halt that could not fully reconcile owned orders before BUY cancellation, and shutdown/startup failures. No historical `CLOSING` snapshot or `PROCESS_STOPPED` fact is present.

This review does **not** establish the cause of the order-history validation failures: the selected terminal log and 49 facts support timestamp correlation, but do not include the invalid field or raw order-history event payloads. Cumulative `harvester.log` and `trace.log` returned no text; the single compressed startup-retry session was inspected. The database dump remains present but uninspected. The archive is selected-log evidence; it must not be described as complete raw-log coverage. No missing field, exchange filter, shutdown completion, or database fact is inferred.

See [the detailed archive review and continuation plan](CONSERVATIVE_RECOVERY_ARCHIVE_REVIEW_2026-11-23.md) for the exact findings, limitations, current CI evidence, and prioritized next work.

## 2026-11-23 continuation — current branch and CI checkpoint

- Current task branch head: `07c0b5f329bde96e883b06f6aad51f903e0a6ebe`; synchronized with `develop@c1c715dc1b9b821d87d0a25e903c88c61e91ed3a` by merge commit `d963dfc2e0eb3fc02cbd9c25b08ae5b92ce61df9`.
- The merge incorporates #1776 exact-decimal bootstrap and DOGE/ZRO replay oracle changes; the domain inventory retains both #1763 scenario evidence and #1362 archive/accounting evidence.
- Exact-head CI on prior `0370feb2ef7083366ccec607b918770acfcd7313`: five of six applicable workflows passed; Repository Quality failed on Markdown formatting only. The formatting corrections are in `07c0b5f`. Exact-head CI on that commit is pending.
- The historical all-green checkpoint at `842b502` is not evidence for the current head.
- The 28 historical order-history validation errors remain unattributed. The archive terminal log does not expose the invalid field or stage; large cumulative log files are currently inaccessible through the repository file reader due to their size. Database dump remains uninspected pending explicit authorization.
- PR #1761 remains draft. No exchange writes, account mutations, or safety-gate changes.

## Follow-up issue split — 2026-11-23

The 28 historical `HARVESTER_ORDER_HISTORY_RECORD_INVALID` order-history projection failures are now tracked independently in [issue #1789](https://github.com/45s/coinzilla/issues/1789). They remain unattributed: the selected terminal log does not contain the invalid field, raw input or projection stage, and the large cumulative/trace logs were not retrievable through the repository reader. Timestamp proximity to some recovery facts is not proof of causation. Keep this investigation outside #1362 / PR #1761 so the Conservative recovery lifecycle can be completed as one focused unit. The immutable archive database dump remains uninspected; explicit authorization is required before any inspection.

## 2026-11-29 — startup filter snapshot and rejection-driven refresh policy

The Nov 28 ZRO archive records the last Journal filter-capture fact at `2026-11-28T11:37:43.470Z` and a dust evaluation at approximately `13:15:11.843Z`, with no later filter-capture fact in the inspected Journal. This is a gap in recorded Journal evidence; it does **not** prove that Binance changed its filters or establish which in-memory metadata snapshot the evaluator used.

The historical 30-second TTL introduced by PR #1670 is superseded by the explicit owner decision on 2026-11-29: **fetch and validate exchange filters at startup, cache them for the process lifetime, and make another broker request only after a definite exchange filter rejection.** Binance filters are exchange constraints, not live market prices; arbitrary 30-second polling adds API traffic without evidence that the rules changed.

The implemented request policy is:

- Bootstrap obtains the initial per-symbol market metadata and exchange filters. Ordinary Conservative recovery evaluations, active recovery SELL handling, and trailing-BUY replacement reuse that validated snapshot without TTL expiry or background polling.
- Only the venue-neutral `DEFINITE_EXCHANGE_FILTER_REJECTED` submission result triggers a forced `getSymbolFilters({ symbol })` refresh for the rejected order's symbol. Transport failures, unknown submission outcomes, post-only rejections, and other broker errors do not trigger filter reads.
- A successful refresh validates the active market identity, replaces the process-local snapshot, and lets the next eligible strategy evaluation calculate a new order from the refreshed rules. The rejected order is removed as a definite rejection; it is never blindly resubmitted with the same identity.
- A failed or mismatched refresh preserves the typed error and cause, pauses only the affected market, and prevents a new order from being submitted until valid filters are available.
- Concurrent rejection-triggered refreshes for the same symbol share one in-flight request.

**Test-first and scenario evidence:**

- The no-TTL, no-preflight, and rejection-triggered refresh regressions were committed before their corresponding production changes. The audit does not claim a separate exact-SHA RED result; final GREEN verification is determined by the required exact-head CI workflows.
- Named regressions cover one startup filter load per configured market, normal recovery evaluation after 24 hours with zero filter requests while preserving the exact active recovery SELL clientOrderId/brokerOrderId, trailing-BUY replacement with zero filter requests, one refresh after a definite filter rejection, no refresh for post-only or ambiguous outcomes, concurrent refresh coalescing, no blind retry and market pause when refresh fails, cache replacement on successful refresh, symbol isolation, and market-identity mismatch. Multi-market integration tests prove recovery planning uses the startup snapshot even when the unused refresh endpoint would fail, and that only a definite broker filter rejection triggers the fail-closed refresh path.
- Scenario `CG-004` describes the complete business flow and its failure variants in the [repository scenario catalog](../../../docs/testing/SCENARIO_CATALOG.md#cg-004--startup-exchange-filters-are-refreshed-only-after-a-definite-broker-filter-rejection).
- No LIVE or TESTNET exchange operations were performed. The historical ZRO filter state at dust evaluation remains unknown.


## 2026-11-30 source and policy synchronization

- PR #2017 is merged at `1b5a1c7076d4cb19ad5c1d2b84557db77fd0db40`; its exact head `b3aac4feb0b5c7d7a88cb069763bd835f93d126b` passed the seven required workflows and the Windows Dashboard acceptance for all nine recovery-dust subcases.
- PR #2020 is merged at `6158c95232ed22a7c11aa1bec75f93c5951b86b3`; exact head `3dfdecf307d4cbea96a4e9bea09c1ecc033f0db1` passed all six required workflows. Its owner-approved policy is startup snapshot reuse with a single affected-symbol refresh only after a definite known-outcome filter rejection; no TTL or blind resubmission.
- The canonical Conservative specification's §4 Exchange filters and dust now matches that policy. Earlier 30-second TTL implementation and RED/GREEN evidence remain historical records only.
- The ADA replay remains offline and deterministic in its business assertions: exact BUY/SELL quantities, prices, commission amounts/assets, 0.04910062 USDT realized profit, 0.1 ADA MIN_NOTIONAL residual, explicit non-completion, duplicate-fill idempotency, and fail-closed shutdown. No exchange operation or historical broker-state inference is added.
- #1359 remains open pending review of the synchronized canonical contract and the broader lifecycle acceptance; #1896 remains open only for unavailable historical decision-time filters/original completion errors/final broker states. No new source fix is authorized absent a reproducible defect.
