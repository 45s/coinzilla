# Source reachability Phase 7 — candidate ownership review

**Date:** 2026-12-02
**Pull request:** [#2085](https://github.com/45s/coinzilla/pull/2085)
**Audited base:** `develop` at `690a622948da30a621d19f7366c02c0e464a8a49`
**Scope:** initial owner/consumer review of the 35 remaining production-source module candidates from the Phase 4 static report.

## Outcome

This increment reviewed the highest-risk Harvester candidate groups: strategy policy, market-readiness errors, trading-session history/persistence, and shutdown lifecycle compatibility. **No production module was deleted or moved.** The inspected code is either covered by existing domain tests and documentation, participates in safety/lifecycle contracts, or lacks sufficient evidence to prove that removing it is safe.

Static reachability is a lead for investigation, not a deletion authorization. In particular, feature-gated strategy code, history projections, shutdown compatibility surfaces, and error types must not be removed solely because the current production-root graph does not reach them.

## Candidate findings

| Candidate group | Evidence inspected | Disposition |
| --- | --- | --- |
| Aggressive strategy: `aggressive-strategy.js` and its planning/mode modules | Strategy implementation and its domain test; Harvester architecture and historical roadmap describe the strategy/evaluator and explicitly document that execution is not wired. The evaluator returns a no-action decision with explicit blockers rather than submitting orders. | Retain. Dormant/incomplete is not equivalent to retired; preserve policy and its tests until the strategy owner explicitly deprecates it. |
| Trading-session history: application port/input, domain model, repository, create/transition use cases and history observer | Repository, domain and observer implementations; dedicated domain/repository/observer tests; persistence documentation describes the session record and lifecycle projection. Current composition evidence is incomplete, so the projection's live activation status is not established by this review. | Retain pending owner decision. Do not delete a documented persistence contract or its tests based on graph reachability alone. |
| Market-readiness error: `unvalidated-market-exchange-constraints-error.js` | Error contract and constructor validation; market-readiness regression tests and startup diagnostic references. | Retain pending full current-branch caller trace. This is part of fail-closed market readiness diagnostics, not a safe cleanup target. |
| Shutdown compatibility re-exports: `create-shutdown-phase-runner.js`, `shutdown-diagnostics.js`, `shutdown-phase-errors.js` | Re-export targets contain shutdown phase execution, pending-operation tracking, bounded error summaries and explicit timeout/pending error types. No removal is authorized without a complete current-branch consumer and compatibility review. | Retain unresolved. Shutdown timeout and pending-operation semantics are safety-sensitive. |

## Remaining work

The remaining production candidates not covered by this increment stay `retain-unresolved`. The 77 named-export candidates also remain unchanged. Follow-up review must continue package/domain by package/domain, inspect current-branch consumers and tests, and obtain owner/deprecation evidence before any safety-sensitive deletion.

## Phase 9 — move the remaining confirmed test-only broker harness

The `conservative-trading-engine-harness.js` module constructs a deterministic fake broker and account snapshot for tests. Five direct consumers were identified: `conservative-trading-engine.test.js`, `conservative-strategy-safety-pause.integration.test.js`, `conservative-submission-durability.integration.test.js`, `shared-order-registry.integration.test.js`, and the canonical `ada-full-cycle.js` scenario executor. All five imports now resolve to `apps/harvester/test-support/conservative-trading-engine-harness.js`; no runtime composition imports the harness. The implementation was moved unchanged. The fake broker behavior and all existing test assertions remain intact. The test-support ownership README now lists the helper.

## Safety and verification

- No production implementation, trading behavior, broker behavior, order submission, persistence behavior, shutdown behavior, package API, dependency, or test assertion changed.
- This is an evidence/documentation-only audit increment; no runtime test is applicable to the report itself.
- No local tests or GitHub Actions results are claimed. PR #2085's exact-head CI remains a separate outstanding gate.

## Additional candidate checks

The review also inspected these candidates and their existing evidence:

| Candidate | Evidence inspected | Disposition |
| --- | --- | --- |
| `fetch-account-trade-history.js` | Dedicated use-case test plus historical Harvester recovery audit/session records that cite the complete account-trade-history workflow. | Retain. Historical recovery and reconciliation workflows are not obsolete merely because they are not on the ordinary startup path. |
| `summarize-harvester-journal-history.js` | Dedicated test verifies prior order/fill/session history detection. Its contract explicitly prevents treating prior Journal history as reconstructed trading state. | Retain. This is restart-safety diagnostic logic. |
| `reconcile-harvester-operational-state-candidate.js` and `restore-harvester-operational-state.js` | Dedicated use-case tests, the operational-state crash matrix, and ADR-0001's durable-fact candidate-projection contract. The restore path explicitly remains offline and candidate-only. | Retain. These are safety/recovery proof paths, not dead application code. |
| `recovery-seller-stop.js` | Candidate is a direct operator CLI; absence of a package-script entry is not evidence that an operator-invoked command is obsolete. | Retain pending operator-workflow owner review. |
| Binance user-data event deduplication | Inspected the bounded deduplicator implementation and adapter boundary. The exact candidate path and current-branch production consumer relationship still require a complete trace before any disposition change. | Retain unresolved. Event identity/order handling is broker-sensitive. |

These findings do not change the Phase 7 outcome: no production file is authorized for deletion by this increment.

## Phase 8 — current-branch consumer reconciliation

**Date:** 2026-12-02
**Branch head reviewed:** `648e017d2a5ac41fa16bd97e8437134b188f3ca4`

This pass traced the three Harvester use-case candidates whose implementation and test files had no production caller. It distinguished similarly named runtime APIs from those candidate modules rather than treating a name match as proof of module usage.

| Removed candidate | Consumer evidence | Change |
| --- | --- | --- |
| `apps/harvester/src/use-cases/place-order.js` | `makePlaceOrder` was referenced only by its own test and stale broker-port documentation. Bootstrap did not import or compose it; the documentation's claim that it returned `runtime.placeOrder` was incorrect. | Removed the unused wrapper and its four tests; corrected the broker-port documentation to describe the actual engine-owned submission path. |
| `apps/harvester/src/use-cases/update-order-registry.js` | `updateOrderRegistry` was referenced only by its own test. The domain `OrderRegistry` and its runtime consumers remain untouched. | Removed the unused wrapper and its three tests; retained the domain registry and all engine behavior. |
| `apps/harvester/src/use-cases/update-portfolio.js` | The module's `updatePortfolio` export was referenced only by its own test. The runtime's similarly named `updatePortfolio` is instead provided by `create-portfolio-workflow.js` as an alias to the serialized `updateTradingAccounting` workflow. | Removed the duplicate wrapper and its three tests; corrected the architecture documentation to identify the actual runtime accounting workflow. |

These are private, uncomposed use-case wrappers, not package exports or runtime entry points. Their tests asserted only the wrappers' isolated behavior; removing the dead wrappers and those wrapper-only tests does not weaken coverage of the active trading engine, order registry, Portfolio accounting, or broker adapter. No order-submission, order-lifecycle, fill-accounting, persistence, or financial behavior changed.

### Additional consumer-trace outcomes

- **Active application/operator paths retained:** market pause/resume factories are consumed by the operator buy-control composition; shutdown lifecycle helpers feed the shutdown handler; Recovery Seller lifecycle state is consumed by its buy/sell decision flow.
- **Documented/tested recovery paths retained:** trading-session contracts/repository/observer, account trade-history retrieval, Journal history summarization, and operational-state candidate/restore workflows have dedicated tests and/or accepted architecture/operations records. They are not ordinary startup roots, but their offline recovery and audit contracts remain intentional.
- **Strategy and scenario support retained:** Aggressive strategy policy and read-only Conservative/scenario harness modules remain documented or test-backed; dormant or scenario-only is not proof of retirement.
- **Operational tools and package boundaries retained:** the Recovery Seller STOP script is an operator-invoked CLI; MongoDB health-check is an explicit diagnostic CLI; the Bitunix Futures API barrel and Binance event-deduplication candidate remain pending complete branch-local API/consumer reconciliation.
- **Market-readiness and shutdown error contracts retained:** tests and startup/shutdown diagnostics exercise these fail-closed contracts; no error type or shutdown behavior was removed.

### Remaining candidate status

The three confirmed removals above reduce the unresolved production-module candidate count from 35 to 32. The other 32 module candidates remain retained because the available evidence identifies tests, documentation, operational entry points, safety-sensitive contracts, or incomplete consumer/deprecation proof. The 77 named-export candidates remain unchanged: this pass did not establish a safe, complete caller map for every export, so no export was removed speculatively.

### Verification

The change is limited to deleting three uncomposed use-case wrappers and their wrapper-only tests, plus correcting two affected living documents and the audit disposition. No local test runner is available through the repository connector. GitHub Actions must verify the exact resulting PR head; no test or CI success is claimed here.

### Internal export-surface cleanup

A focused review of the 77 named-export candidates identified 10 Harvester helpers that were used only within their defining module. Their declarations remain in place, but their unnecessary `export` modifiers were removed so module-local implementation details are no longer exposed:

- `parseEntryCommand` — consumed by `parseTelegramOperatorCommand` in the same module.
- `buildControlFailureReply`, `buildPauseBuySuccessReply`, `buildResumeBuySuccessReply`, `buildBuyControlSuccessReply`, `buildLegacyControlSuccessReply`, and `buildControlSuccessReply` — consumed by the same operator-controls module.
- `resolveMarketAction` and `formatMarketActionPrompt` — consumed by the same operator-pages module.
- `ProviderRegistryError` — used internally by the provider-registry implementation; no external workspace consumer was found.

The helpers' behavior and call sites are unchanged. Two nearby exports were deliberately retained because evidence showed real consumers: `getInvalidCommandUsage` is used by `operator/messages.js`, and `selectMarketsForAction` is imported by its focused test. This avoids broad or test-breaking API cleanup.

The named-export candidate ledger now records these 11 as `unexported-internal-helper`. The remaining 66 candidates are retained pending their own consumer/API evidence; no package-facing broker/database API was changed.

The attempted export narrowing for `createOrderLifecycleLogData` was reverted after the strict changed-file ESLint check exposed pre-existing complexity violations in its defining module. No unrelated complexity refactor was mixed into this cleanup. That export remains unresolved; the other ten internal-helper export changes remain.

### Obsolete operator-pause use cases

Two further production-module candidates were confirmed obsolete and removed:

- `src/use-cases/operator-control/pause-market.js` (`createPauseMarket`)
- `src/use-cases/operator-control/resume-market.js` (`createResumeMarket`)

Workspace search found no production or test consumer for either factory. Their contracts targeted `engine.pauseMarket/resumeMarket` and emitted the older `OPERATOR_MARKET_PAUSED/RESUMED` facts. The active operator facade instead composes `createPauseBuys` / `createResumeBuys` from `buy-controls.js`, routes to the current engine `pauseBuys/resumeBuys` boundaries, and records the current BUY-specific fact types. The old factories were therefore uncomposed duplicates with stale semantics, not alternate runtime paths. The active operator implementation, authorization, durable append barrier and BUY pause/resume behavior were not changed.
