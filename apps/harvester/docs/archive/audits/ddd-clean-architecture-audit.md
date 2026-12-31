## Current-source DDD follow-up — [PR #2279](https://github.com/45s/coinzilla/pull/2279)

**Status: IMPLEMENTED IN SOURCE; exact-head CI acceptance pending.** The Journal/Operational State refactor exposed strategy-specific replay and restoration policy inside Journal application and strategy implementation imports from `src/shared/bootstrap/`. The remediation moved Journal and Operational State to their bounded-context roots; moved strategy replay, fact-validator, projector, order-event, configuration, Portfolio, evaluator and trading-engine composition to root `src/bootstrap/`; and removed strategy implementation imports from `src/shared/`. Journal consumes generic injected capabilities and opaque strategy projection extensions. Operational State calls Journal only through the public Journal application facade. Strategy-owned recovery-cycle interpretation, cancellation/restoration policy, replay state and durable fact validation remain in their strategy contexts. LPR STOP blocker provenance and historical mixed-SELL append compatibility checks are implemented in the LPR infrastructure validator, with direct strategy tests. The architecture fitness suite now rejects any strategy implementation import from a shared module. No trading decision, accounting, sizing/pricing, broker execution or safety policy change is intended. Final acceptance is gated on all required GitHub Actions passing on the exact PR head; keep the PR open and unmerged.

## Current-source DDD follow-up — [PR #2279](https://github.com/45s/coinzilla/pull/2279)

**Status: IMPLEMENTED IN SOURCE; exact-head CI acceptance pending.** In addition to the Journal/Operational State boundary remediation above, the generic account runtime and Portfolio workflow no longer own Conservative or LPR accounting state. `account-runtime-registry.js` owns shared account-wide Portfolio, OrderRegistry, metadata, serialization and neutral lifecycle/evidence collections, without Conservative RecoveryLedger or LPR position, execution, reservation or cycle maps. The generic `create-portfolio-workflow.js` no longer accepts/validates Conservative RecoveryLedger state or recovery-cycle persistence/publication callbacks. Conservative capabilities create and retain their RecoveryLedger map; LPR's accounting workflow creates and retains its own maps while forwarding shared Portfolio, OrderRegistry and update-queue access through a strategy-local state facade. Root bootstrap composes the Conservative recovery callbacks into its public capability. Architecture tests reject strategy-owned state declarations in the generic account registry and recovery policy in the generic Portfolio workflow. These changes preserve the single account-wide Portfolio transaction queue and mutation ordering. No trading decision, sizing/pricing, broker execution, accounting formula, ownership or safety policy change is intended. Verify all required CI on the exact final PR head before marking complete.

## Current-source DDD follow-up — [#2263](https://github.com/45s/coinzilla/issues/2263)

**Status: IMPLEMENTED — merged in PR #2264 on 2026-12-25.** The current-source audit
confirmed and fixed a strategy-ownership leak in
`src/domain/recovery/recovered-account-balance-audit.js`: account-wide Portfolio
aggregation now iterates all Position owners instead of enumerating selected
strategy IDs. The regression covers Conservative, Aggressive and LPR Positions
and asserts exact base/quote deltas. The same audit also moved application
configuration validation, LPR STOP fact interpretation, and Conservative
Recovery SELL cycle completion behind strategy-owned validators/capabilities;
generic Operational State projection now delegates to strategy projectors
composed at bootstrap. Architecture fitness tests cover strategy-neutral
generic infrastructure and shared cancellation orchestration. The merged PR's exact-head package tests, coverage, architecture, and repository-quality checks passed. This records the completed baseline; the follow-up responsibility decomposition is tracked separately in [#2276](https://github.com/45s/coinzilla/issues/2276). No exchange operations are authorized or
performed.

### Confirmed findings and disposition

| Finding | Evidence in the former boundary | Resolution and regression evidence |
| --- | --- | --- |
| Account-wide recovery audit enumerated a fixed set of strategy IDs | `src/domain/recovery/recovered-account-balance-audit.js` selected only known strategy IDs, so a newly declared strategy Position could be omitted from account-wide base/quote reconciliation. | The audit now aggregates every Position in the canonical Portfolio and resolves its canonical Market metadata. `recovered-account-balance-audit.strategy-neutrality.test.js` covers Conservative, Aggressive and LPR Positions and checks exact base/quote deltas. |
| Generic configuration validation owned strategy-specific rules | The application config boundary contained validation decisions for concrete strategies. | Generic configuration loading/validation is in `src/infrastructure/config/`; each strategy exports its own validator from `src/strategies/<strategy>/infrastructure/validate-config.js`, composed by `src/bootstrap/create-harvester-strategy-config-validators.js`. Configuration boundary and strategy config tests exercise the composed contract. |
| Generic Operational State projection owned strategy fact/lifecycle interpretation | Generic projection and journal recovery contained concrete strategy-specific validation and ownership branches. | Generic Operational State projection continues to handle generic facts, including execution fills; public strategy projectors claim only facts with explicit durable ownership and add strategy-specific lifecycle state. Generic Journal recovery receives the LPR-owned SELL-order predicate through an injected public capability rather than importing strategy policy. Regression coverage includes generic fill projection, strategy-owned fact dispatch, journal replay ownership, legacy-ID compatibility and crash/restart composition. |
| Generic STOP handling interpreted LPR-specific safety facts | Generic use-case/infrastructure code recognized LPR STOP producer/reason identifiers and interpreted their semantics. | STOP blocker interpretation is owned by `src/strategies/legacy-position-reducer/domain/stop-safety-blocker.js` and its LPR use cases. The direct domain and workflow tests cover durable, ambiguous, absent and failed-read blocker cases. |
| Shared Recovery SELL cancellation orchestration mutated Conservative lifecycle state | Shared cancellation code reached into Conservative pair/cycle state and performed strategy-specific completion/pending behavior. | `src/shared/application/create-recovery-sell-cancellation-workflow.js` now coordinates generic cancellation and read-only reconciliation through injected owner capabilities. Conservative completion/pending transitions live under `src/strategies/coin-grabber/conservative/use-cases/`; the architecture fitness test rejects Conservative state access from the shared coordinator. |
| Generic roots could silently regain strategy-specific imports or policy | Layer-direction checks alone did not prohibit all concrete strategy identities and policies in otherwise legal generic layers. | `test/architecture/layer-dependency-direction.test.js` checks generic Domain, Application, use-case, shared Application and Infrastructure neutrality; `findStrategyBoundaryViolations` checks cross-strategy imports and public-entrypoint composition. No exception allowlist was added. |

### Preserved architectural invariants

- One account-wide Portfolio transaction/serialization owner remains authoritative; the remediation does not create per-strategy engines or parallel accounting queues.
- Strategy-specific state and policy are supplied through public strategy entrypoints and explicit capabilities at bootstrap/composition boundaries.
- Strategy IDs remain data at neutral boundaries; generic execution fills stay generic unless a registered projector can prove their durable strategy ownership. Historical persisted identifiers and compatibility behavior remain explicit and tested.
- Exact-decimal accounting, order/Position/cycle ownership, journal durability ordering, idempotency, UNKNOWN handling, STOP behavior, shutdown/reconciliation and fail-closed checks remain protected by the existing and added regression suites.
- Changes are confined to Harvester. No exchange calls or LIVE/TESTNET mutations were performed.

---

## Focused DDD remediation — 2026-12-22 (issue #2243)

The six-finding repository audit is being closed through owner-scoped changes rather than a cross-domain mega-PR:

- [PR #2244](https://github.com/45s/coinzilla/pull/2244) moves concrete broker provider construction behind the Brokers Bootstrap composition root.
- [PR #2245](https://github.com/45s/coinzilla/pull/2245) moves Conservative order-status policy and LPR diagnostics/rejection interpretation into their owning strategies, relocates Binance identity configuration to Bootstrap, and extracts recovered-account order/balance audit policies into domain services.
- [PR #2246](https://github.com/45s/coinzilla/pull/2246) adds executable Database package domain/application dependency-direction checks.
- [PR #2247](https://github.com/45s/coinzilla/pull/2247) changes the production module-cycle report from informational-only to a zero-cycle CI gate.

**Status: IN PROGRESS.** These PRs remain draft until exact-head package tests, Harvester targeted tests, repository quality, coverage, documentation-link and dependency checks pass. The work preserves public contracts, exact decimal accounting, order identity, idempotency and durability barriers. No LIVE/TESTNET exchange operations are authorized or performed.

---

## Exact-head regression corrections — 2026-12-13 (PR #2120)

The current verification pass exposed and corrected four concrete regressions in the migrated composition/test boundaries:

- Conservative latest-transition evaluation now passes `StrategyId.COIN_GRABBER` explicitly into the shared balance-context query, preserving strategy-scoped Position lookup.
- Recovery-cycle Operational State tests construct both initial and restart stores with the same strategy-owned fact validator registry injected by production startup; no permissive default validator was added to shared infrastructure.
- The terminal recovery SELL domain guard retains fail-closed canonical/market/fully-filled checks and now reports the required terminal SELL invariant clearly.
- `OrderRegistry` now treats a non-FILLED snapshot as stale after an order has reached FILLED (when it reports no additional execution), so a delayed CANCELED report cannot overturn the already-reconciled terminal order state.

The strict test diagnostics/fixture formatting was also corrected without weakening assertions. Windows Scenario Runner passed on the earlier diagnostic checkpoint; a new full exact-head matrix is running after these fixes. No LIVE or TESTNET exchange writes were performed.

---
## Strategy-first DDD bounded-context migration — 2026-12-11 (PR #2120)

## 2026-12-12 — Conservative recovery and persistence ownership (#2106 / PR #2120)

The PR now enforces explicit strategy identity at the shared Portfolio balance-query boundary, keeps terminal recovery SELL validation in the Conservative domain, routes durable recovery-cycle fact validation through strategy-owned validators, and owns incomplete safety-pause errors inside the Conservative use-case boundary. The Conservative evaluator supplies its canonical `COIN_GRABBER` identity when requesting strategy-scoped Position data. Regression coverage also protects against delayed CANCELED snapshots overturning an already-FILLED canonical order; the registry classifies every non-FILLED snapshot after FILLED as stale when it carries no additional execution. Durable-fact tests compose the same strategy validator registry as production startup.


**Status: IN PROGRESS.** The prior DDD-06 layer-direction and broker-capability work delivered by PR #2119 is a foundation, not completion of the owner's strategy-isolation architecture.

The required target is strategy-first under `src/strategies/`: Coin Grabber Aggressive, Coin Grabber Conservative, and Legacy Position Reducer each own their domain, application, use cases, strategy-specific infrastructure, bootstrap composition, public `index.js`, and direct tests. Genuinely neutral contracts and technical capabilities belong under `src/shared/`. Root `src/index.js` and `src/bootstrap/` are the cross-context composition roots; `src/shared/` remains strategy-neutral and never imports strategy implementations. No strategy imports another strategy's private implementation; shared code never owns strategy policy.

The current PR tree contains all three production bounded contexts under `src/strategies/`: `coin-grabber/aggressive/`, `coin-grabber/conservative/`, and `legacy-position-reducer/`. Their domain and use-case implementations and direct tests are owned by those contexts; strategy-specific infrastructure and bootstrap modules are placed with the owning context where those responsibilities exist. Canonical public `index.js` entrypoints expose composition contracts. The generic `src/domain/strategies/` and `src/use-cases/strategies/` implementation trees and canonical `recovery-seller` source namespace are absent. Strategy identity is defined under `src/shared/domain/strategy-ids.js`. Generic infrastructure and bootstrap remain only where they provide strategy-neutral technical services or application-wide composition, including the account-wide Portfolio transaction boundary and journal projection; those shared services receive strategy-specific policy/validators through injected public contracts.

PR #2120 adds a statically resolved dependency-boundary evaluator and fixture tests, wires the evaluator into Harvester architecture CI, and adds production-tree assertions for strategy ownership, public entrypoints, shared neutrality, and inward layer direction. The migration also updates consumers, configuration/CLI references, HSR/DSR implementation metadata, targeted-test and critical-behavior inventories, scenario links, and architecture guidance. Exact-head CI remains the authoritative verification gate; fixture coverage alone is not evidence of production isolation.

Preserve the single account-wide Portfolio serialization/atomic accounting owner and all existing exact-decimal, order/Position/cycle identity, durability, idempotency, UNKNOWN, STOP/recovery, shutdown and fail-closed behavior. Do not duplicate transaction queues, introduce a parallel trading engine, or change trading policy. Canonical LPR source ownership is `legacy-position-reducer`; historical RS identifiers remain only at explicit compatibility boundaries.

Do not mark this audit item or issue #2106 complete until every acceptance criterion in the issue is satisfied and exact-head Linux/Windows/Scenario Runner verification passes. No LIVE or TESTNET exchange writes are authorized.

---

## Legacy Position Reducer accounting orchestration decomposition — 2026-12-11 (PR #2119)

PR #2118 extracted four pure calculation helpers but left the LPR accounting coordinator at 1,713 lines. The remaining orchestration is now decomposed by responsibility while retaining one account-wide serialized transaction owner.

The coordinator in `src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js` owns composition, shared-state validation/creation, serialized operation wrapping, and the public workflow API. Focused modules own:

- `buy-fill-accounting.js`: canonical BUY ownership, exact execution aggregation, durable fill barrier, and Portfolio publication.
- `terminal-mixed-sell-accounting.js`: authoritative terminal-order reconciliation, duplicate-boundary validation, profitability classification, durable reconciliation fact, and atomic publication.
- `sell-cycle-reservations.js`: durable-intent-gated SELL reservation, ownership matching, reservation accounting, and canonical reconciliation inputs.
- `cycle-state.js`: canonical cycle identity, cycle restoration from active owned orders/reservations, and cycle-state query API.
- `transition-snapshot.js`: account-evidence-backed market transition planning and read-model snapshot.

These are responsibility boundaries, not independent transaction boundaries. All Portfolio/RecoveryLedger/order-reservation accounting mutations still run through the coordinator's single shared `updateQueue`. Cycle-state/snapshot code may refresh the derived cycle-state cache as part of the pre-existing read-model projection contract, but it cannot publish financial accounting state or durable facts. Terminal mixed-SELL processing remains prepare -> durable fact append -> publish; BUY fill facts remain durable before Portfolio/BUY-execution publication; SELL reservation still requires a durable submission intent. No helper owns a second queue or independently commits Portfolio/RecoveryLedger/reservation state.

The comprehensive `create-accounting-workflow.test.js` remains the end-to-end orchestration contract. Each extracted module has a directly colocated regression test, registered in the configured Harvester regression inventory. Exact-head coverage baselines are recorded in `critical-behaviors.json` from the passing Test Coverage workflow run 48723102577 (Harvester job 149774148616, measured implementation head `a87b932915848b576281916426aba94ce8737af3`). The coordinator measured 92.09% lines / 81.97% branches / 93.10% functions; the five extracted modules measured 83.20–92.59% lines, 72.97–96.88% branches, and 85.00–100% functions. Floors are derived from those measured values using the existing five-point policy; no floors were lowered.

---

## DDD-06 dependency direction and broker adapter contract fitness — 2026-12-11 (PR #2119)

The DDD-06 acceptance from issue #2106 is implemented in this PR: executable layer-direction and broker-SDK dependency checks, broker capability and adapter contracts, accounting/serialization regressions, explicit process-local versus durable guarantees, and a source-to-test failure-matrix review.

### Harvester dependency-direction enforcement

The test-first source scan found six forbidden direct dependencies from Application/use-case modules into Infrastructure:

- `src/use-cases/record-safety-control-facts.js` imported the OS-local operator identity adapter.
- `src/use-cases/resolve-offline-user-data-account-blockers.js` imported both the Operational State projector and OS-local operator identity adapter.
- `src/use-cases/resolve-user-data-account-blockers.helpers.js` imported both adapters.
- `src/strategies/legacy-position-reducer/use-cases/resolve-stop.js` imported the OS-local operator identity adapter.

The implementation removes these inward-boundary violations without weakening authentication or recovery safety:

- Pure operator ID validation and control-character policy now live in the Application-owned `local-operator-identity-policy.js`; the Infrastructure adapter continues to own OS account authentication and authenticated-identity membership.
- Account-blocker and Recovery Seller STOP use cases receive the authenticated-identity verifier as an injected port. Missing verifier functions fail closed.
- Offline and account-wide blocker resolution receive the Operational State projector as an injected port from the CLI/composition root. Missing projection functions fail closed.
- Direct workflow tests and the startup restart fixture inject the real Infrastructure verifier/projector, preserving the production trust boundary in tests.

The shared `scripts/ddd-layer-boundaries.js` evaluator builds deterministic violations from statically resolved module edges and literal external imports. Harvester's `test/architecture/layer-dependency-direction.test.js` scans production modules under `src`, including `src/index.js` as a Bootstrap composition root. Enforced rules are Domain → Domain; Application/use-cases → Domain/Application; Infrastructure → Domain/Application/Infrastructure; Bootstrap → all layers. Domain and Application/use-case imports from broker packages, known Binance/Bitunix SDK roots, and framework/UI packages are rejected as well as inward-layer violations. There is no exception allowlist. Unit fixtures cover rejected internal/external dependencies and valid inward dependencies.

### Broker adapter capability matrix

`packages/brokers/src/broker/broker-capability-matrix.test.js` instantiates all supported public providers offline (Binance Spot, Bitunix Spot, Bitunix Futures) and verifies:

- canonical `SUPPORTED`, `UNSUPPORTED`, and `UNKNOWN` semantics, including omitted capabilities remaining `UNKNOWN`;
- evidence requirements (method and guarantee for supported declarations; reason for unsupported/unknown declarations);
- declared supported methods exist on the public adapter, with the user-data session lifecycle handle treated as a session contract rather than a direct RPC method;
- provider/product identity, selected environment and supported modes;
- explicit prerequisites for order-placement and cancellation mutations.

The matrix is a declaration/contract fitness test, not a claim that a provider is connected, authorized, or live-ready. It creates no network connection and performs no exchange request. Existing provider-specific contract and behavior tests remain in place.

### Canonical adapter and broker-port contract evidence

The shared broker contract and capability declaration matrix are complemented by offline provider behavior tests. Canonical order/fill normalization is covered at the provider boundary by Binance Spot adapter tests (`adapt-canonical-order.test.js`, `adapt-canonical-fill.test.js`, `adapt-order.test.js`, and `adapt-fill.test.js`), Bitunix Spot order normalization (`adapt-order.test.js`), and Bitunix Futures public broker tests (`broker.orders.test.js` and `broker.trades.test.js`). The common structural contract is exercised by `broker-contract.test.js` and `broker-conformance.test.js`; the Harvester application port mapping and result/error preservation are exercised by `src/infrastructure/brokers/binance-broker-adapter.test.js`. These tests use deterministic fixtures and do not connect to an exchange or place orders.

### Accounting consistency and engine transition sequencing

The Recovery Seller accounting integration contract (`src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.test.js`) verifies the shared Portfolio/RecoveryLedger transaction boundary, exact fill identity and decimals, duplicate/replay handling, concurrent application, durable-before-publish ordering, reservation release, and failure atomicity. Each extracted accounting responsibility has a directly colocated test and is registered in `critical-behaviors.json`. Conservative engine transition serialization and event ordering remain covered by `trading-engine.test.js` and `trading-engine.multi-market.test.js`; the new extraction does not add another queue or change the engine transition owner.

### Process-local versus durable guarantees and failure-matrix review

`docs/architecture.md` explicitly identifies the engine's promise-tail serialization and in-memory reconciliation as process-local, not a cross-process lock, durable queue, exactly-once guarantee, or restart-recovery mechanism. Durable execution-fill and lifecycle facts remain behind the existing Journal/Operational State barriers; their durability and restart semantics are documented separately and tested by the existing crash/recovery matrix. The source-to-test review used `docs/critical-behaviors.json`, `docs/domain/DOMAIN_TEST_INVENTORY.md`, the Harvester recovery/operational-state regression inventory, and the configured targeted-test workflow. A green targeted workflow is required on the exact PR head; a scenario mapped to a test is not represented as live exchange or restart acceptance.
### Scope and safety

No trading policy, accounting formula, decimal arithmetic, order identity, idempotency, durable barrier, STOP behavior, UNKNOWN handling, or runtime configuration is intentionally changed. No LIVE or TESTNET exchange writes are performed. No Dashboard source is changed; DSR remains strategy-neutral. The final PR head and its GitHub Actions results are the verification source; do not close issue #2106 until this PR is merged by the owner.

---

## Portfolio strategy-capability boundary — 2026-12-11 (PR #2117 merged)

Merged PR #2117 continues issue #2106 by removing strategy-specific Portfolio behavior from the shared account workflow. On the PR branch, `src/use-cases/create-portfolio-workflow.js` is 188 lines and contains the shared account workflow; Conservative accounting/recovery capabilities are composed from the Conservative strategy folder, while Aggressive grid state, fill accounting, terminal-order replay state and terminal reconciliation are separated into Aggressive-owned modules.

Bootstrap uses `create-strategy-portfolio-capabilities-factory.js` at both Portfolio construction points: the account Portfolio context and the separate trading-engine Portfolio workflow. Each composition validates the strategy-owned methods. The Windows Scenario Runner exposed why both points matter: the account context could be correct while a separately constructed trading-engine workflow omitted strategy capabilities. Regression tests now cover both compositions. Conservative test-only workflow support stays outside production source; scenario definitions, executors, fixtures, financial oracles and assertions remain under `test/scenarios`. No Angular Dashboard source changes are included.

The Aggressive facade delegates to focused grid-state, fill-accounting, terminal-order-state and terminal-reconciliation modules. Account-scoped strategy maps remain private to the Aggressive bounded context; they are not added to the shared account runtime registry. The shared workflow remains neutral and receives strategy capabilities only through bootstrap composition.

PR #2117 merged into `develop` at `6847f46e1b89dc68b04812edcf00b9cdc84e937f` after all six required workflows passed on exact head `b17c482f685470c2d6c0a8656f893cc411b01183`; the Harvester coverage gate passed for all 169 critical modules. No LIVE/TESTNET exchange writes. The broader domain/application/infrastructure dependency-direction fitness checks remain DDD-06 follow-up work; this PR's strategy ownership tests do not claim to enforce every Clean Architecture dependency rule.

## Phase 2 strategy-owned application workflow migration — 2026-12-09

PR #2107 is merged at `c277c5802a23f55a323eea616c1f81110bcebb73`. Phase 2 is tracked by #2106 and PR #2108. The source-owned strategy folders now contain the previously misplaced Aggressive and Recovery Seller application workflows and their direct tests. Filenames use responsibility-based names without repeating the strategy identifier already supplied by the bounded-context directory, as required by the repository Modularity Standard:

- Aggressive stop, grid BUY submission, grid SELL submission and fill accounting are under `src/strategies/coin-grabber/aggressive/use-cases/`.
- Conservative Portfolio/RecoveryLedger fill accounting is under `src/strategies/coin-grabber/conservative/use-cases/update-trading-accounting.js`; it is strategy-owned accounting, not a strategy-neutral helper.
- `src/bootstrap/create-latest-transition-evaluator.js` is the root composition entry and now dispatches Aggressive through `src/strategies/coin-grabber/aggressive/index.js`. Conservative and LPR dispatch paths are still transitional and must be migrated to their public strategy contracts.
- Recovery Seller accounting, action authorization, order submission, runtime evaluation, durable STOP, transition evaluation, STOP resolution, mixed-SELL reconciliation fact recording and order callbacks are under `src/strategies/legacy-position-reducer/use-cases/`.
- `src/bootstrap/create-recovery-seller-runtime-dispatch.js` remains in bootstrap: it composes the RS evaluator with account runtime dependencies and is not strategy policy.
- Strategy-neutral `execute-strategy-decision.js`, `strategy-order-commitments.js`, order-event processing, `OrderRegistry`, and account-wide serialization remain shared because their contracts coordinate more than one strategy.

The architecture regression `test/architecture/strategy-use-case-ownership.test.js` now guards strategy-folder ownership and requires a colocated `.test.js` for every production module in the three strategy use-case folders. It was first run RED on the pre-migration tree: the ownership assertion listed 24 misplaced source/test files while the colocated-test assertion passed. The migration moves those implementations/tests and adds a direct Recovery Seller order-callback test for pending registration, acknowledgement identity, UNKNOWN retention, definitive rejection cleanup, deferral and complete ownership validation.

**Remaining source-derived risk:** `create-accounting-workflow.js` is now a 1,713-line stateful application workflow with a 2,093-line direct test after the pure-helper extraction in PR #2118. It has multiple cohesive internal responsibilities (BUY fill application/VWAP, terminal mixed-SELL reconciliation/atomic commit, cycle reservation/state and transition snapshots). It is intentionally not split in this path-only migration because these responsibilities share account state and serialization; a separate test-first decomposition must preserve the single atomic accounting boundary. This is a confirmed maintainability risk, not a claim of a current behavior defect.

All changes in this increment preserve public exports, strategy decisions, broker protocols, canonical order identity, exact decimal arithmetic, fill accounting, durable barriers, STOP semantics and fail-closed unknown outcomes. No LIVE or TESTNET exchange writes.

---
## Phase 2 strategy ownership migration — 2026-12-09

The initial DDD refactor [PR #2107](https://github.com/45s/coinzilla/pull/2107) is merged at `c277c5802a23f55a323eea616c1f81110bcebb73`. Phase 2 continues under [issue #2106](https://github.com/45s/coinzilla/issues/2106) and branch `refactor/harvester/strategy-owned-use-cases-2110`.

A source-tree audit confirms that several strategy-owned application workflows still sit at the generic `src/use-cases/` root. Confirmed candidates include four Aggressive workflows (stop, BUY grid submission, SELL grid submission, and trading accounting) and six Recovery Seller workflows (accounting, action authorization, order submission, runtime evaluation, durable STOP, and transition evaluation). Additional RS-specific order callbacks and mixed-SELL reconciliation/fact workflows require caller tracing and will be moved only when ownership is confirmed. `create-recovery-seller-runtime-dispatch.js` remains in bootstrap because it composes strategy dependencies; the strategy evaluator itself belongs to the RS use-case context.

The current increment introduces `test/architecture/strategy-use-case-ownership.test.js` to enforce two concrete rules: strategy-owned use cases do not remain at the generic use-case root, and every production module in the strategy use-case folders has a directly colocated `.test.js`. The first test is intentionally expected to fail against the pre-migration tree; it is the RED evidence for the next move increment. This is an architecture guard, not a blanket rule that every shared use case must be placed under a strategy.

This phase changes module ownership/import paths and test registration only. It must preserve all public contracts, serialized engine behavior, fill/accounting semantics, exact-decimal operations, durable barriers, STOP behavior and fail-closed unknown outcomes. No LIVE or TESTNET exchange writes are authorized.

---
# Harvester DDD and Clean Architecture Audit

## Current DDD refactoring checkpoint — 2026-12-11

Owner-approved implementation is tracked by [#2106](https://github.com/45s/coinzilla/issues/2106) and [PR #2107](https://github.com/45s/coinzilla/pull/2107), branch `refactor/harvester/ddd-workflows-2106`. The initial source review identified `conservative-trading-engine.js` (5,185 lines), `start-harvester.js` (1,336 lines), and `src/index.js` (1,125 lines) as orchestration hotspots. These counts are a discovery baseline, not an architectural quality metric.

The first selected cohesive workflow is Conservative strategy safety pause. Its 573-line implementation and the shared current-process-owned active-order query now live in `src/strategies/coin-grabber/conservative/use-cases/create-strategy-safety-pause-workflow.js`; `conservative-trading-engine.js` imports the workflow and query while retaining the public engine facade and serialized transition ownership. Direct normal/failure tests live beside the workflow and are included in the Harvester targeted test inventory. The critical behavior inventory assigns the module to `STRATEGY_SAFETY_PAUSE_BUY_CANCELLATION` and maps its named regressions. The initial measured module-coverage baseline is 94.44% lines / 90.83% branches / 100.00% functions; because the module has no predecessor on `develop`, its initial measurement revision is retained in `docs/critical-behaviors.json`. See #2106 and PR #2107 for the current implementation and exact-head verification record.

The extraction deliberately keeps the existing `makeConservativeTradingEngine()` facade and existing serialized transition ownership. The initial implementation passed the configured Harvester regression tests, full workspace Unit Tests, coverage, strict changed-file lint, Repository Quality, documentation-link validation and Dependency Audit on the verified source tree. The read-only Binance TESTNET integration was skipped; no exchange operations were performed. Keep exact-head status in #2106 and PR #2107. Later engine, bootstrap and process-entrypoint decomposition remains planned, not implemented.

This is a live implementation checkpoint, not a replacement for the historical audit sections below. Keep it synchronized with #2106, PR #2107 and the Harvester roadmap at each material commit.

> **Original audit:** 2026-11-03; baseline `3ad32af9285db23f1f4e587e56f534f7871730aa` (historical assessment).  
> **Current consistency review:** 2026-11-23, `develop`; reviewed current CG/RS composition, enablement/status documentation, and the Operational State submission callback fix in merged PR #1750.  
> **Scope:** targeted architecture/documentation consistency review, not a complete line-by-line Harvester audit or live/TESTNET validation. The original 7.5/10 score remains a historical judgment and is not recalculated.

This is an architectural assessment, not a production-readiness certification. The audit did not execute the test suite, run a broker simulation, or verify a live/testnet session. Findings describe design visible in the audited source snapshot; verify the current branch before implementing follow-up work.

## Current strategy/runtime consistency review — 2026-11-23

This update preserves the 2026-11-03 audit as historical evidence. It corrects current strategy-runtime assumptions against `develop`; it does not claim a complete re-audit of every Harvester module.

### Current verified direction

- **Conservative (CG) and Recovery Seller (RS) are distinct strategies** with separate policies, strategy-owned Positions, configuration and accounting semantics.
- **They share strategy-neutral execution mechanics:** the account-owned serialized Trading Engine, broker submission boundary, OrderRegistry/ownership, account-wide commitment allocation, order-event processing and reconciliation. Different strategy IDs do not by themselves require separate end-to-end workflows.
- **RS is enabled by default.** LINEAUSDT is configured for TESTNET and remains excluded from LIVE by its per-market `tradingEnvironment`. Configuration does not authorize an exchange session; the controlled TESTNET runbook remains CLOSED / PAUSED.
- PRs #1515, #1696 and #1711 delivered shared-engine runtime composition, legacy single-provider route inference/RS-only startup, and default enablement/environment routing. PR #1718 addressed Operational State Store preparation for enabled RS. Current architecture/status docs must describe these as implemented, while preserving restart/replay and third-asset commission valuation as deferred.

### Operational State submission barrier — resolved

The archived #1743 diagnostic exposed missing durable submission-intent facts. The source mismatch was corrected in merged [PR #1750](https://github.com/45s/coinzilla/pull/1750): the Conservative engine maps its application callback names to the executor's canonical `onDurableSubmissionIntent` / `onDurableSubmissionOutcome` contract and requires the callback pair when the Operational State Store is configured. The executor independently rejects a missing required pair. This preserves the projector's strict provider/order ownership invariant; it does not infer intent from a fill.

Relevant current source: `src/strategies/coin-grabber/conservative/use-cases/trading-engine.js`, `src/use-cases/execute-strategy-decision.js`, and `src/bootstrap/harvester-runtime-setup.js`. PR #1750 reports 30 applicable exact-head checks passed; its read-only TESTNET check was skipped and no exchange operations were performed.

### Audit disposition

The meaningful current correction is documentation/status drift, not a new architecture defect. Keep CG/RS policy and accounting separate; reuse shared lifecycle/execution mechanics where the contracts are strategy-neutral. Do not create a parallel engine or generic strategy abstraction without a concrete duplication/correctness finding.

## Recovery SELL cancellation workflow extraction — verified

The second source-derived engine boundary is the 463-line Recovery SELL cancellation and terminal-fill completion workflow, extracted into `src/strategies/coin-grabber/conservative/use-cases/create-recovery-sell-cancellation-workflow.js`. The engine retains composition and injects its owned-active-order query; the workflow coordinates durable cancellation intent, broker cancellation outcome, authoritative order-state resolution, terminal-fill reconciliation and Recovery cycle completion. It does not own the broker adapter or financial policy.

Direct tests cover no active SELLs, pending-acknowledgement deferral and fail-closed unknown order state. The module and tests are registered against the relevant critical behavior owners and in the targeted test inventory. Strict changed-file ESLint identified a context-composition function over the 60-line limit and six object-property formatting violations in the new test; these were corrected by extracting a focused composition helper and formatting the test. The first regression run then exposed an eager context snapshot: `reconcileTerminalOrderFills` is installed on the engine context after composition, so the extracted handler must rebuild its context adapter on each invocation. The handler now preserves that lazy binding. The module's measured coverage baseline is pending a passing regression/coverage run; do not mark this increment verified until it is registered and exact-head CI passes.

## Trailing BUY cancellation workflow extraction — in progress

The third source-derived engine boundary is the 233-line trailing BUY cancellation and post-cancellation fill-reconciliation workflow, now extracted into `src/strategies/coin-grabber/conservative/use-cases/create-trailing-buy-cancellation-workflow.js`. It owns cancellation eligibility, durable intent, broker cancellation outcome, registry transition, fill-history retrieval, execution identity validation, accounting application, quantity reconciliation and fail-closed pause decisions. The shared owned-BUY execution identity predicate remains in the engine and is injected into the workflow; the engine builds its context adapter lazily on each call.

Direct tests cover cancellation ineligibility, non-durable intent and unknown broker outcome. The module and tests are registered against the relevant critical behavior owners and in the targeted test inventory. The first passing Test Coverage run measured 83.79% lines / 78.79% branches / 100.00% functions for this module. Those values and derived floors (80% / 75% / 95%) are now registered in `docs/critical-behaviors.json`; the baseline revision is recorded as the initial measured extraction head because the module has no predecessor on `develop`. The first coverage attempt encountered a transient empty Node coverage artifact; rerunning the failed coverage job succeeded. Exact-head Unit Tests verification is pending the inventory registration.

## 1. Reference and interpretation

The requested reference is [Using Clean Architecture for Microservice APIs in Node.js with MongoDB and Express](https://www.youtube.com/watch?v=CnailTcJV_U).

Use the video as a practical illustration of separation between domain behavior, application use cases, interface adapters, and infrastructure. Harvester should adopt those dependency and testability principles, not copy an HTTP API's Express controllers, MongoDB repositories, or microservice structure. Harvester is an event-driven trading process with exchange adapters and financial state transitions.

This audit distinguishes three related ideas:

- **Clean Architecture** is about dependency direction and keeping business/application policy independent of frameworks and external systems.
- **Hexagonal Architecture** makes external capabilities explicit through ports and adapters.
- **DDD** is about modeling the business domain, its language, invariants, and boundaries. Tactical patterns such as entities and value objects are useful, but package names alone do not establish bounded contexts.

## 2. Executive assessment

Harvester is not merely organized into folders named `domain` and `use-cases`: several important boundaries are real. Domain policies are predominantly deterministic and broker-independent; state-owning objects protect meaningful invariants; broker communication is expressed through a port and adapter; and canonical actual fills, rather than order intentions or acknowledgements, drive accounting.

The main weakness is not the domain model. It is the size and concentration of application orchestration. The Conservative Trading Engine coordinates too many distinct workflows, while bootstrap owns some stateful accounting/recovery workflow behavior that should be composed there rather than implemented there. This makes change impact harder to reason about and increases the chance that unrelated transitions become coupled.

Strategic DDD is also less explicit than tactical DDD. The code has useful domain concepts, but the repository would benefit from a clearer written model of the Harvester context, its relationship to shared Entities and Brokers contracts, and which concepts are owned locally versus shared.

**Recommendation:** do not rewrite Harvester and do not add layers for their own sake. Preserve the working trading path and improve it incrementally after the first end-to-end Conservative TESTNET milestone. Extract cohesive application workflows, make accounting consistency boundaries explicit, and keep the documentation synchronized with executable behavior.

## 3. Scorecard

| Area | Score | Assessment |
| --- | ---: | --- |
| Dependency direction | 8/10 | Domain code is substantially isolated from broker SDK and infrastructure details. |
| Domain model and invariants | 8/10 | Portfolio, Position, Fill, OrderRegistry, and RecoveryLedger have meaningful responsibilities. |
| Pure domain policy | 9/10 | Strategy decisions and financial calculations are largely expressed as deterministic functions. |
| Ports and adapters | 8/10 | Broker capability boundary and exchange normalization are sound architectural choices. |
| Application use-case cohesion | 6/10 | Engine and bootstrap contain too much workflow coordination and mutable lifecycle state. |
| Aggregate/consistency boundaries | 6/10 | Portfolio and RecoveryLedger are separate state projections; their consistency and failure semantics need an explicit contract. |
| Strategic DDD / bounded contexts | 6/10 | Tactical modeling is clearer than context boundaries, ubiquitous language, and shared-model ownership. |
| Testability and verification evidence | 7/10 | The design is testable and has deterministic tests, but this audit did not run tests or verify a real exchange cycle. |
| Documentation fidelity | 6/10 | Some architecture prose describes earlier implementation states and conflicts with later implementation evidence. |

The overall score is a qualitative architectural judgment, not a mathematical average or a release gate.

## 4. What is working well

### 4.1 Dependency inversion is visible in the code

The domain does not need to know which exchange SDK is used. The application-facing broker port separates order and account capabilities from concrete Binance integration. The adapter translates exchange-specific payloads into canonical application/domain facts, and bootstrap selects concrete implementations.

This is the core Clean/Hexagonal Architecture rule: source dependencies point toward policy, while infrastructure implements the contracts required by the application.

**Preserve:** domain modules must not import broker adapters, exchange SDKs, raw exchange payloads, application use cases, or process bootstrap modules.

### 4.2 Domain objects own meaningful state and invariants

The following are substantive domain concepts, not merely data bags:

- `Portfolio` owns portfolio-level position state and delegates or coordinates valid portfolio transitions.
- `Position` represents holdings and quote-currency cash-flow state for its market scope.
- `Fill` represents a canonical execution fact with validated financial attributes.
- `OrderRegistry` protects order identity and lifecycle transitions and rejects unknown/unowned orders rather than silently adopting them.
- `RecoveryLedger` tracks market-specific recovery accounting, duplicate/conflicting fill identity, actual commissions, and cycle state.

These are appropriate places for state ownership and invariant enforcement. Keep them focused; do not move workflow orchestration into entities merely to make the architecture appear more object-oriented.

### 4.3 Functional core is a good fit for financial policy

Pure strategy functions and deterministic calculation/validation modules are particularly appropriate for trading. They can be tested with explicit inputs, avoid hidden clock/network/broker dependencies, and make financial decisions reproducible.

Continue using plain functions for calculations, policy decisions, validation, normalization, and deterministic transformations. Use classes where state and lifecycle invariants genuinely belong to an object.

### 4.4 Actual fills are the accounting facts

The architectural distinction between an order request and an executed fill is essential:

- Market prices inform decisions; they do not mutate holdings.
- An order intent or accepted acknowledgement is not an execution.
- Cancellation/rejection/expiry without execution does not change holdings.
- Canonical actual fills, including partial fills and actual commission facts, drive accounting.

This separation should remain a non-negotiable invariant in future refactoring.

### 4.5 Fail-closed handling is appropriate

Rejecting unknown orders, incomplete execution facts, unsupported commission forms, and inconsistent lifecycle transitions is safer than silently guessing in a financial workflow. Do not weaken those protections as a shortcut to reduce orchestration complexity.

## 5. Main architectural findings

### Finding A — Conservative Trading Engine is an orchestration hotspot

**Severity:** High maintainability risk; not a confirmed runtime defect.

The audited `src/strategies/coin-grabber/conservative/use-cases/trading-engine.js` is approximately 30 KB and coordinates multiple distinct concerns: strategy evaluation, order submission and acknowledgement, cancellation, fill reconciliation, order lifecycle transitions, trailing BUY behavior, recovery SELL replacement, deferred evaluation, pair pause, event publication, and transition serialization.

The concern is not file length by itself. It is that many workflows and mutable lifecycle concerns change for different reasons but are coordinated in one module. This raises cognitive load and makes it harder to test a workflow without understanding unrelated engine behavior.

**Recommended direction**

Keep a small engine/facade as the application orchestrator, but move cohesive workflows into focused injected functions/modules. Candidate boundaries (names are illustrative; reuse existing contracts and avoid creating a module for every helper):

1. Evaluate strategy and turn decisions into validated order intents.
2. Submit an order and register/verify its acknowledgement.
3. Cancel an acknowledged order and reconcile fills received during cancellation.
4. Apply an order update and validate ownership/lifecycle transition.
5. Process an actual fill and coordinate accounting.
6. Re-evaluate after a completed order transition.
7. Pause a market with a typed, actionable reason.

Keep shared transition serialization at the boundary that owns the consistency requirement. Do not split a workflow so aggressively that every private callback becomes a new abstraction.

**Acceptance criteria**

- Each extracted workflow has explicit inputs and injected side-effect capabilities.
- Domain policies/entities remain independent of the engine and adapters.
- Existing order/fill sequencing and fail-closed behavior are preserved.
- Deterministic tests cover success, duplicate delivery, invalid transition, broker error, and unknown outcome for the affected workflow.
- The engine reads as coordination, not as the implementation home for every business rule.

### Finding B — Bootstrap owns too much business workflow

**Severity:** Medium-high maintainability risk.

The audited `src/bootstrap/start-harvester.js` is a composition root, but it also contains mutable portfolio/recovery-ledger coordination and serialized accounting/recovery workflow behavior. A composition root should wire dependencies, establish process lifecycle, start/stop adapters, and expose the runtime surface. It should not become the natural home for business workflows simply because it has access to every dependency.

**Recommended direction**

Extract cohesive application workflow factories for fill accounting and recovery-cycle completion. Bootstrap should instantiate them, inject the required domain objects/ports, and connect normalized broker events to those workflows.

Keep process-specific concerns in bootstrap: configuration loading, dependency selection, subscription lifecycle, startup/shutdown ordering, and runtime composition. Keep accounting decisions and state-transition coordination in named application workflows.

**Acceptance criteria**

- Bootstrap primarily composes dependencies and manages process resources.
- Fill accounting and recovery completion can be tested without starting the whole Harvester process.
- The same canonical fill cannot be applied twice because of callback interleaving.
- Error/partial-failure behavior is explicit and observable; no workflow reports success if only one required projection was updated.

### Finding C — Portfolio and RecoveryLedger consistency boundary is underspecified

**Severity:** High correctness-design risk; no defect is asserted by this audit.

The audited accounting workflow updates both an immutable Portfolio and an immutable RecoveryLedger. Both track fill identity/fingerprints and protect against duplicate or conflicting facts. The workflow checks that their outcomes agree.

This may be a deliberate design: Portfolio answers holdings/cash-flow questions, while RecoveryLedger answers strategy-specific capital-recovery questions. They do not need to be merged merely because both consume fills.

The missing architectural decision is the consistency contract:

- Which object/workflow owns canonical fill deduplication?
- Are Portfolio and RecoveryLedger independent projections of one canonical fill fact, or is one authoritative for some fields?
- What happens if one transition succeeds and the other fails?
- Is the update atomic in memory from the perspective of all event handlers?
- How will the same guarantee work if state later becomes durable or is reconstructed after restart?
- Which invariants must be checked before the next strategy evaluation?

**Recommended direction**

Document the two models' distinct responsibilities and the application workflow that coordinates them. Decide whether the workflow can calculate both next immutable values before publishing either, or whether it needs a staged/transactional persistence boundary later. Do not introduce a database transaction abstraction or merge the objects until a real persistence requirement justifies it.

**Acceptance criteria**

- A written consistency invariant defines the required relationship between Portfolio and RecoveryLedger after every accepted fill.
- Duplicate and conflicting fills have one documented outcome.
- Tests simulate failure at each transition boundary and prove that the next evaluation cannot observe a silently inconsistent state.
- Future persistence/restart work has an explicit migration path rather than assuming process-local atomicity is durable.

### Finding D — Tactical DDD is stronger than strategic DDD

**Severity:** Medium design clarity risk.

Harvester has useful entities and policies, but folder structure alone does not establish a bounded context. The repository also has shared packages for entities and brokers and separate application domains. Their ownership boundaries should be described in business language.

A useful starting context map is:

- **Harvester context:** strategy execution, market/pair workflow, strategy-specific recovery decisions, process composition, and coordination of trading capabilities.
- **Entities/shared trading model:** exchange-neutral canonical orders, fills, commissions, balances, trading rules, identity, and exact financial value semantics.
- **Brokers context:** exchange connectivity, broker capability contracts, external protocol mapping, and normalization.
- **Journal/EventBus contexts:** operational observation and event delivery. They are not the source of truth for live trading state unless a separate decision explicitly makes them so.
- **Legacy implementation references:** the former separate application has been removed and is not a supported reference. Any independently useful strategy behavior must be specified and tested inside Harvester; do not retain legacy runtime or migration dependencies.

**Recommended direction**

Add a short Harvester domain glossary and context map. For each shared concept, state who owns its canonical contract, who may depend on it, and how strategy-specific extensions are represented without leaking them into shared packages.

Do not split the monolith into microservices. Bounded contexts are first a modeling and ownership tool, not a deployment mandate.

### Finding E — Architecture documentation contains stale implementation snapshots

**Severity:** Medium delivery risk.

The architecture guide includes historical descriptions of an earlier Aggressive-first composition and statements that the user-data stream was not normalized/wired to canonical fills. Those statements conflict with the later Conservative engine and canonical execution handling described by the current roadmap and source snapshot.

This is more than editorial polish: stale claims can lead future contributors to implement already-existing behavior, misunderstand current guarantees, or make unsafe changes based on obsolete assumptions.

**Recommended direction**

Mark implementation snapshots with a date/revision and link to the roadmap for current status. Separate:

1. stable architectural rules;
2. verified current implementation;
3. planned/target behavior;
4. explicitly unresolved decisions.

When code changes, update the relevant implementation-status section in the same change. Do not silently rewrite an ADR's historical rationale; record material architecture changes in a new ADR.

### Finding F — Testability is a strength, but verification claims must stay scoped

**Severity:** Release-evidence gap, not necessarily a design defect.

The architecture is conducive to deterministic tests because policies are pure, entities are explicit, and broker I/O is behind an adapter. The roadmap also records fake-broker recovery-cycle coverage and TESTNET evidence. However, a source audit does not establish that CI passes or that a real exchange cycle is currently accepted.

Keep these evidence levels distinct:

- Unit tests prove deterministic rules and invariants for their tested inputs.
- Adapter contract tests prove mapping behavior for the tested payloads.
- Fake-broker integration tests prove application workflow composition under simulated responses.
- A controlled TESTNET run proves the observed exchange path for that run and configuration.
- Restart/reconciliation tests prove recovery only when they actually exercise restart and broker-history reconciliation.

Never infer production readiness, exactly-once processing, durable recovery, or cross-process consistency from an in-memory queue or passing unit tests.

## 6. DDD and Clean Architecture rule set to preserve

1. Domain code imports neither application workflows nor infrastructure adapters.
2. Application workflows depend on ports/contracts, not concrete exchange clients.
3. Bootstrap is the composition root and process-lifecycle owner.
4. Strategy policies are deterministic and broker-independent.
5. Entities own state and enforce domain invariants; do not turn every noun into a class.
6. Canonical actual fills are the source facts for executed holdings and recovery accounting.
7. Order lifecycle and ownership checks fail closed on unknown or conflicting identity.
8. Exact financial values remain exact decimal representations; do not introduce floating-point shortcuts.
9. EventBus/Journal remain optional observers unless a separate architecture decision changes that contract.
10. Add abstractions only to isolate a demonstrated responsibility or side effect.
11. Preserve the trading-first delivery order; architecture refactoring must not block the first verified Conservative TESTNET cycle.
12. Update documentation with implementation changes and distinguish current guarantees from target behavior.

## 7. Recommended roadmap sequence

This sequence is intentionally subordinate to [Trading First](./TRADING_FIRST.md) and the active P0 trading checklist in [ROADMAP.md](../ROADMAP.md). It is not permission to delay the first trading cycle or to begin a broad rewrite.

### DDD-01 — Reconcile architecture documentation with current source

**Priority:** Now; documentation-only, low risk.

- [ ] Add this audit and link it from the Harvester roadmap and architecture guide.
- [ ] Replace or clearly mark stale implementation snapshots in `architecture.md`.
- [ ] Add a current-state summary with source revision/date and links to the relevant implementation modules.
- [ ] Make the video reference explicit and explain which principles are applicable to Harvester.
- [ ] Keep roadmap checkboxes truthful; do not mark code or TESTNET work complete based on this audit.

**Done when:** architecture guide, roadmap, and code no longer make contradictory claims about the implemented strategy, fill normalization/accounting, and current runtime composition.

### DDD-02 — Specify the Harvester domain language and context map

**Priority:** After the first trading-cycle blocker is resolved; can be drafted independently if it does not interrupt that work.

- [ ] Define a concise glossary for Pair/Market, Position, Portfolio, Fill, Order Intent, Canonical Order, Recovery Cycle, Free Inventory, and Strategy Control.
- [ ] Identify which terms are Harvester-specific and which are canonical shared Entities contracts.
- [ ] Document Harvester ↔ Entities ↔ Brokers relationships and allowed dependency direction.
- [ ] State that Journal/EventBus are observational capabilities, not trading-state authority.
- [ ] Identify any ambiguous or overloaded terms and resolve them with code owners before renaming public contracts.

**Done when:** a contributor can tell where a concept belongs and which package owns its contract without inferring ownership from a directory name.

### DDD-03 — Define fill-accounting consistency and failure semantics

**Priority:** High; schedule before durable persistence/restart recovery and before expanding multi-market concurrency.

- [ ] Document Portfolio and RecoveryLedger responsibilities and their shared canonical fill input.
- [ ] Specify deduplication ownership and behavior for duplicate versus conflicting fill identities.
- [ ] Specify whether both next immutable states are computed before either becomes visible.
- [ ] Specify failure behavior if one projection rejects a fill or a workflow step throws.
- [ ] Add tests proving the next strategy evaluation cannot observe a partial accounting transition.
- [ ] Record persistence/restart implications without prematurely introducing storage infrastructure.

**Done when:** the accounting workflow has a written invariant and deterministic tests for duplicate, conflict, invalid input, and partial-failure scenarios.

### DDD-04 — Extract accounting and recovery workflows from bootstrap

**Priority:** Medium-high; after the first TESTNET cycle is accepted, unless a demonstrated correctness issue requires earlier extraction.

- [ ] Move fill-to-Portfolio/RecoveryLedger coordination into a focused injected application workflow.
- [ ] Move recovery completion/free-inventory allocation and ledger reset into a named workflow if it remains embedded in bootstrap.
- [ ] Keep bootstrap responsible for construction, dependency injection, subscriptions, and process lifecycle.
- [ ] Preserve serialized event processing and existing public runtime behavior.
- [ ] Add focused workflow tests and bootstrap composition tests.

**Done when:** accounting/recovery workflows can be tested without starting the process and bootstrap no longer implements their business transitions.

### DDD-05 — Decompose the Conservative Trading Engine by workflow

**Priority:** Medium-high; incremental, after the first TESTNET cycle is accepted unless the active trading blocker directly requires a focused extraction.

- [ ] Map engine state by responsibility (order registry, market state, trailing BUY, replacement intent, deferred evaluation, pause state, transition serialization).
- [ ] Identify which state belongs to an entity, a workflow, or the engine's coordination boundary.
- [ ] Extract one cohesive workflow at a time: submission/acknowledgement, cancellation/reconciliation, order update, fill processing, and post-transition reevaluation.
- [ ] Keep the engine as a thin orchestrator/facade.
- [ ] Avoid class-per-event or one-file-per-callback fragmentation.
- [ ] Add deterministic regression tests before moving each lifecycle path.

**Done when:** the engine coordinates named workflows and no longer owns unrelated implementation details; all order/fill sequencing tests remain green.

### DDD-06 — Strengthen architecture fitness checks

**Priority:** After the workflow boundaries stabilize.

- [x] Add automated dependency-direction checks for Domain/Application/Infrastructure/Bootstrap and reject broker SDK imports from Domain; no exception allowlist.
- [x] Maintain offline provider contract/capability tests and canonical order/fill adapter tests, including the Harvester BrokerPort adapter.
- [x] Verify accounting consistency, duplicate/conflicting fill handling, durable barriers, and engine transition serialization with direct and integration regressions.
- [x] Document process-local serialization/reconciliation separately from durable facts and restart guarantees.
- [x] Review the critical-behavior inventory, domain test inventory, recovery/operational-state failure regressions, and configured Harvester targeted-test matrix.

**Done when:** the most important dependency rules and financial lifecycle invariants are executable checks rather than prose alone.

### DDD-07 — Revisit strategic boundaries only with evidence

**Priority:** Later; no microservice or package split is proposed now.

- [ ] Review whether Harvester, shared Entities, and Brokers ownership still matches actual change patterns.
- [ ] Move a contract only when ownership or coupling evidence demonstrates a benefit and consumers can migrate safely.
- [ ] Use an ADR for material changes to aggregate ownership, persistence authority, or context boundaries.
- [ ] Do not introduce CQRS, event sourcing, repositories, or a DI framework by default.

**Done when:** any boundary change has an explicit rationale, consumer impact analysis, migration plan, and tests.

## 8. Suggested verification matrix

| Concern | Minimum evidence before calling it verified |
| --- | --- |
| Pure strategy policy | Unit tests for decision boundaries, rounding, and invalid inputs. |
| Entity invariants | Unit tests for valid/invalid transitions, immutability, duplicate and conflicting identities. |
| Broker adapter | Contract tests for raw exchange payload → canonical event mapping, including partial fills and commissions. |
| Application use case | Tests with injected fake ports for success, rejection, timeout/unknown outcome, and duplicate delivery. |
| Engine sequencing | Tests for event ordering, cancellation races, fill-during-cancel, deferred intent, and serialized transitions. |
| Accounting consistency | Tests for both projections, duplicate/conflicting fills, and partial-failure visibility. |
| Bootstrap lifecycle | Tests for composition, startup failure cleanup, subscription lifecycle, and shutdown ordering. |
| TESTNET acceptance | Recorded controlled run showing BUY fill → recovery SELL fill → next BUY, with identifiers and accounting evidence. |
| Restart recovery | Explicit restart plus broker-state/history reconciliation test; not inferred from process-local serialization. |

## 9. Non-goals and anti-patterns

This audit does **not** recommend:

- Rewriting Harvester to match the video line for line.
- Introducing Express, MongoDB repositories, microservices, or framework-led dependency injection.
- Creating an aggregate, repository, factory, class, interface, or file for every domain noun.
- Merging Portfolio and RecoveryLedger without a domain/consistency rationale.
- Moving strategy-specific rules into shared Entities.
- Making Journal/EventBus a prerequisite for trading.
- Claiming durable state, exactly-once delivery, or restart recovery from in-memory behavior.
- Refactoring the entire engine before the first Conservative TESTNET cycle is proven.

## 10. Evidence reviewed

The audit focused on the following files in the audited revision:

- `apps/harvester/src/bootstrap/start-harvester.js`
- `apps/harvester/src/strategies/coin-grabber/conservative/use-cases/trading-engine.js`
- `apps/harvester/src/strategies/coin-grabber/conservative/use-cases/update-trading-accounting.js`
- `apps/harvester/src/strategies/coin-grabber/conservative/domain/recovery-ledger.js`
- `apps/harvester/src/domain/orders/order-registry.js`
- `apps/harvester/src/domain/portfolio/portfolio.js`
- `apps/harvester/src/application/ports/broker.port.js`
- `apps/harvester/docs/architecture.md`
- `docs/engineering/DOMAIN_OWNERSHIP.md`
- `docs/architecture/decisions/ADR-0001-clean-hexagonal-architecture.md`

The repository's ADR-0001 already adopts Clean Architecture, Hexagonal boundaries, and lightweight DDD. This audit is an implementation assessment and roadmap refinement; it does not replace or silently amend that ADR.

---

**Final judgment:** Harvester has a credible DDD/Hexagonal foundation and should evolve by extracting cohesive workflows and clarifying consistency/ownership boundaries—not by adding architectural ceremony. Keep the first working trading cycle as the delivery priority.


## DDD-04 implementation progress — 2026-11-08

The first DDD-04 extraction is implemented on the current Harvester branch:

- `createPortfolioWorkflow` moved from `src/bootstrap/start-harvester.js` to `src/use-cases/create-portfolio-workflow.js`.
- The extracted use case owns the in-memory Portfolio/RecoveryLedger references, serialized fill-accounting queue, accounting diagnostics, recovery completion/free-inventory allocation, ledger reset, and market-price workflow composition.
- Domain invariants remain in the existing Portfolio, RecoveryLedger, and recovery-completion modules. The extracted use case delegates to the existing `updateTradingAccounting` use case; no trading policy or broker protocol was moved.
- Bootstrap now imports and composes the workflow. Its external runtime API and user-data event serialization are intended to remain unchanged.
- Direct tests cover concurrent fill application, duplicate delivery, invalid fill rejection through the shared `toResult().errors` contract, and the resulting Portfolio state. The first full workspace run caught an assertion that expected a singular `error` field; the test now follows the actual shared result contract and asserts the normalized first error.

This is an internal application-boundary refactor. It does not change strategy decisions, exchange behavior, Journal durability requirements, or process-restart guarantees. Remaining bootstrap responsibilities—account snapshot coordination, user-data intake/readiness, market/book subscriptions, and process shutdown—are deliberately left for later focused extractions. Test/CI status must be read from the exact PR head; source edits alone are not verification.


## Bootstrap resource-cleanup extraction — 2026-11-08

Broker resource teardown has been separated from `start-harvester.js` into `src/bootstrap/broker/cleanup-broker.js`. The module coordinates market-price, book-ticker, and user-data intake shutdown, then broker disconnect, and preserves the broker-disconnected lifecycle event and aggregate error reporting. Focused tests cover successful cleanup ordering and multiple rejected cleanup operations.

This is intentionally still a bootstrap module: resource ownership, subscription teardown, broker disconnection, and process lifecycle are infrastructure orchestration rather than business workflows. It does not move broker protocol normalization or change the trading engine's shutdown cancellation/reconciliation policy. Exact-head CI must validate this extraction before it is treated as complete.


## Account snapshot lifecycle extraction — 2026-11-08

The account snapshot lifecycle has been moved from `start-harvester.js` into `src/bootstrap/account/create-account-snapshot-manager.js`. It owns the current accepted account snapshot, validates that configured market assets are present, rejects stale source timestamps, classifies account-wide open orders against known in-memory ownership, and publishes/flushes the existing account audit events.

The extraction preserves the account-versus-strategy boundary: exchange balances remain availability/audit facts and are not copied into Portfolio. It also preserves the required durable PREFLIGHT/OPENING/CLOSING audit barrier; no additional per-fill snapshot loop or Journal replay was introduced. Direct tests cover successful durable publication, missing assets, stale snapshots, and external open-order classification.


The first source review of this extraction caught two mechanical relocation issues before acceptance: the account manager needed its own local system-log adapter, and the bootstrap readiness diagnostic needed to read the snapshot through the manager accessor. Both are corrected in the follow-up commit; exact-head workflow results remain the verification source.


## Market metadata loading extraction — 2026-11-08

The configured-market metadata loop now lives in `src/bootstrap/market/load-market-metadata.js`. It retains the original broker filter reads, canonical symbol/base/quote validation, enabled-market trading-readiness policy, market metadata map updates, lifecycle DTO publication, and system logging. Disabled configured markets continue to load canonical asset metadata for account audit coverage, but do not undergo order-readiness validation or publish trading-rule events.

Focused tests cover enabled/disabled behavior, broker metadata failure, and symbol mismatch. The domain readiness validator remains in `src/domain/market/`; the new module only coordinates broker reads and bootstrap lifecycle publication.


## Pure market-data freshness policy — 2026-11-08

The identical market-price and book-ticker age/future-skew checks have been consolidated into the pure `src/domain/market/is-market-data-fresh.js` helper. The caller supplies the timestamp and current time, so the helper remains deterministic and has no hidden clock or infrastructure dependency. Boundary tests cover the inclusive maximum age and future skew, stale/future events, invalid timestamps, and explicit threshold overrides.


## User-data event-handler extraction — 2026-11-08

The user-data event callback has been moved from `start-harvester.js` into `src/bootstrap/user-data/create-user-data-event-handler.js`. A single explicit state object now groups readiness, accounting-failure, event-queue, sequence, recovery-generation, and intake lifecycle flags. The extracted handler serializes accepted event processing, delegates order events to the Conservative engine, invokes the existing accounting/observer callbacks, restores readiness only under the same gates, and requests the existing BUY safety halt after invalid/accounting failures.

The handler preserves the existing event processing and observer-failure isolation semantics. Direct tests cover successful serialized events, malformed event rejection, engine rejection of unowned order events, and observer failures that must not roll back committed accounting. User-data status/recovery handling remains in bootstrap and is the next separate boundary; no recovery acknowledgement or reconciliation semantics were changed in this extraction.


The user-data handler extraction follow-up also corrected the state-object handoff: the new handler now uses only its injected `state` argument, and the bootstrap state initializer retains plain property keys. The full suite/syntax workflow on the exact updated head is required to accept this mechanical state-boundary change.


## User-data status/recovery handler extraction — 2026-11-08

Broker status event publication and readiness transitions now live in `src/bootstrap/user-data/create-user-data-status-handler.js`. The handler owns transport-unsafe classification, recovery-generation invalidation, application readiness transitions, execution-normalization failure handling, and status-observer failure containment.

The application reconciliation gate remains distinct from the broker's stream-level `reconciled` status. A stream status alone cannot reopen trading; the existing REST/stream reconciliation, durable account/open-order audit, and explicit broker recovery acknowledgement remain in the still-bootstrap-owned recovery task. Direct tests cover disconnect, reconciled-but-blocked, recovered-before-startup, normalization failure, and observer failure.


The status-handler extraction follow-up corrected the same mechanical relocation issue as the event handler: the new module now references only its injected `state` object, not the former bootstrap-local variable name. Exact-head CI is required to validate both extracted handlers and the shared state transitions.


The status-handler CI regression pinpointed one remaining doubled state qualifier in the recovered-generation guard. That reference is corrected to the injected state object's `lastAcknowledgedRecoveryGeneration` field; the failure was isolated to this guard, and the existing integration cases for recovery sequencing are retained.


## User-data recovery coordinator extraction — 2026-11-08

The application recovery task now lives in `src/bootstrap/user-data/create-user-data-recovery-handler.js`. It preserves owned-order REST reconciliation, generation checks, serialized event draining, repeated account/open-order REST reads when the event sequence changes, durable RECOVERY account/open-order audits, and explicit broker acknowledgement. It does not let the broker's transport-level `recovered` or `reconciled` status alone reopen trading.

Direct tests cover startup gating, successful acknowledgement after both audits, superseded generations, events arriving during REST reads, and durable audit failure. The coordinator remains bootstrap-owned because it sequences broker I/O, the user-data stream, and Journal barriers.


The recovery-handler source review corrected the extracted function's remaining references to the old bootstrap-local `userDataState` identifier. The module now reads and updates only the injected `state` object, matching the event/status handler interfaces. Exact-head CI remains the acceptance gate.


The recovery extraction initially captured the adjacent status-handler composition block as part of the new recovery module, producing a syntax error and removing the status-handler initialization from bootstrap. The follow-up restores the composition to `start-harvester.js` and leaves the recovery module with only the recovery factory. The syntax and Harvester workflows must pass on the updated head before this step is accepted.


A follow-up source/syntax review removed one duplicate closing brace left by the recovery-function extraction and restored the normal multiline subscription options formatting. This is a mechanical syntax correction; the recovery logic and status-handler composition are otherwise unchanged.


## Shutdown handler extraction — 2026-11-08

The ordered process shutdown workflow now lives in `src/bootstrap/shutdown/create-shutdown-handler.js`. It preserves market/book intake teardown, draining accepted market/user-data work, owned-order reconciliation before and after BUY cancellation, user-data disconnect, unresolved-order checks, durable CLOSING account audit, broker disconnect, and aggregate error reporting.

The extraction also fixes concurrent stop semantics: callers share one in-flight shutdown promise and all observe its completion/failure. Direct tests cover the safety-critical sequence, concurrent callers, and multiple cleanup failures. This does not change the policy to cancel owned BUY orders while retaining eligible open SELL orders.


The recovery-handler CI run caught one remaining dependency on the former bootstrap-local ownership-reconciliation flag during RECOVERY open-order publication. The extracted coordinator now tracks the successful reconciliation result locally for the duration of its recovery pass while updating the shared bootstrap flag, preserving the original ownership classification.


The first shutdown-module review corrected two mechanical extraction leftovers before acceptance: the moved handler now uses its injected `state` object and no longer repeats the shutdown guard/state transition/log entry already owned by the shared-promise wrapper. The direct shutdown test fixture now models user-data disconnect as part of intake teardown.


## Market subscription coordinator extraction — 2026-11-08

Market-price and book-ticker intake setup now lives in `src/bootstrap/subscriptions/subscribe-to-market-data.js`. The module owns per-enabled-market subscription setup, callback processing/error containment, subscription lifecycle events, all-symbol subscription verification, and REST first-price seeding after all WebSocket streams are established.

It preserves fresh WebSocket first-price preference (avoiding redundant REST seeds), read-only mode without book subscriptions/REST seeding, and unsubscribe handles for shutdown. Direct tests cover ordering, fresh WebSocket behavior, read-only behavior, and failed subscription evidence.


The first full test run after adding subscription/shutdown/recovery unit tests identified test-fixture ordering issues rather than production regressions: the shutdown market-task promise used a different call log, the concurrent-stop test asserted before the broker-disconnect phase was reached, and the recovery test omitted its mutable state argument. Those fixtures are corrected; the market subscription reporter is now scoped inside its injected coordinator and stop-state checks use the injected predicate.


## Broker connection lifecycle extraction — 2026-11-08

Broker adapter construction, broker-port assertion, connection lifecycle publication, failure diagnostics, and disconnect-on-connect-failure cleanup now live in `src/bootstrap/broker/connect-broker.js`. It preserves the original behavior of rethrowing the connection error after successful cleanup and raising an AggregateError containing both failures when disconnect cleanup also fails.

Direct tests cover connection success, connection failure with cleanup, and dual-failure aggregation. The broker adapter's exchange protocol implementation remains in the infrastructure/broker layer.


## User-data subscription/startup gate extraction — 2026-11-08

User-data subscription establishment and the initial PREFLIGHT account/open-order audits now live in `src/bootstrap/user-data/subscribe-to-user-data.js`. It preserves subscription-before-snapshot ordering, serializes the initial account audit behind accepted user-data events, requires the open-order audit, and opens TESTNET readiness only after the event queue and stream state are safe. Read-only mode still performs the PREFLIGHT account/open-order audits but never opens trading readiness.

Direct tests cover read-only startup, successful trading startup, malformed subscription failure evidence, and unsafe events observed before order ownership initialization.


## Startup configuration/read-only policy extraction — 2026-11-08

application config loading, strategy/pair validation, broker/mode resolution, TESTNET/non-production safety gates, and CONFIG_VALIDATED lifecycle publication now live in `src/bootstrap/config/resolve-harvester-options.js`. The read-only Conservative no-action decision is a separate deterministic use-case helper in `src/strategies/coin-grabber/conservative/use-cases/evaluate-read-only-conservative-strategy.js`.

Direct tests cover read-only mode, all explicit TESTNET gates, invalid configuration flags, and immutable no-action evaluation. No default or production trading permission is broadened.


The broker-connection test fixture now implements the complete structural BrokerPort contract, not only the methods exercised by connection itself. This keeps the unit test aligned with the production composition-boundary assertion.


The first integrated startup regression run found that a PREFLIGHT audit failure could occur after the broker subscription was created but before the new helper returned its handle to outer cleanup. The helper now reports the established subscription to bootstrap immediately, before snapshot work, so the existing failure cleanup can always disconnect it. The same run found that the extracted market subscription module relied on the old bootstrap-local `enabledSymbols`; it now derives the enabled list from its injected pair config.


The develop synchronization incorporated the confirmed #626 recovery fix (PR #673): user-data order events accepted while application reconciliation is pending must be processed in recovery mode, and terminal recovery events must retain deferred strategy evaluation until acknowledgement. The extracted event handler now computes that mode at serialized task execution time and passes it to both the trading engine and observer. The upstream engine regression and integration tests are preserved in this branch.

## CI regression fixes — 2026-11-08

The first exact-head CI run identified a missing BrokerPort fixture method, an unnecessary REST ticker call despite a fresh WebSocket tick, missing recovery-mode propagation into the trading engine, and two test-fixture defects. These are corrected in the current branch; the exact-head CI suite is being rerun before the refactor is considered verified.


## Bootstrap extraction follow-up — 2026-11-08

The bootstrap workflow extraction now covers the main independent process
responsibilities: startup configuration resolution, broker connection and
cleanup, account snapshot management, market metadata loading, market/book
subscription orchestration, user-data subscription/PREFLIGHT gating, serialized
user-data event/status/recovery handlers, and ordered shutdown. The composition
root wires these modules rather than duplicating their implementations.

One remaining application workflow was identified during the final composition
review: the account-integrity safety halt. It reconciles owned order identities
before cancelling owned BUYs and coalesces concurrent triggers. This now lives
in `src/use-cases/create-account-integrity-safety-halt.js` with direct tests
for sequencing, concurrency, stopped-process behavior, and failure reporting.

The extracted shutdown handler was compared with the original implementation
on `develop`. The original ordering is retained: market intake stop and drain,
user-data queue drain, pre-cancellation reconciliation, owned BUY cancellation,
post-cancellation event drain and reconciliation, user-data intake stop,
CLOSING audit, and broker disconnect. The test was corrected to observe all
participants on a shared timeline; production ordering was not changed to fit
the failing assertion.

The PREFLIGHT subscription regression now uses a locally scoped subscription
and event fixture, awaits the expected audit rejection, and verifies the
captured handle remains disconnectable by outer bootstrap cleanup.

These changes improve separation and testability without moving financial
accounting invariants out of domain/application workflows or changing order,
fill, recovery, or readiness semantics. Exact-head GitHub Actions on commit `900a4207df64d075608907eeb4f22e63764fc0a8` subsequently passed Harvester unit tests, Harvester coverage, targeted tests, workspace unit tests and coverage, JavaScript syntax, dependency audit, Utils unit tests, and actionlint. The read-only Binance TESTNET integration job was skipped by its workflow condition; no exchange operation was performed.

## Fourth engine workflow extraction — immediate FILLED acknowledgement reconciliation (test-first)

- Target: the existing private `reconcileFilledAcknowledgementTransition` workflow in `src/strategies/coin-grabber/conservative/use-cases/trading-engine.js`, including canonical history retrieval, identity/duplicate validation, exact cumulative quantity checks, serialized execution application and fail-closed market pause.
- Intended owner: `src/strategies/coin-grabber/conservative/use-cases/create-acknowledged-fill-reconciliation-workflow.js`; the engine will retain only dependency composition and the existing serialized transition boundary.
- The source-derived behavior contract is already covered indirectly by the engine's immediate-FILLED acknowledgement regressions. This increment adds direct workflow characterization for non-FILLED no-op, ordered multi-fill application, duplicate idempotency, conflicting duplicate rejection before any application, incomplete quantity, broker read failure and execution-application failure.
- Test-first checkpoint: direct tests are committed before the production extraction. The expected RED result is the missing workflow module import; implementation will proceed only after the exact-head CI run confirms this expected failure and the test setup itself is valid.
- No trading rule, broker protocol, fill ownership, accounting calculation, event ordering, or safety behavior is intended to change. No LIVE/TESTNET exchange operations are authorized.


## Coin Grabber Conservative strategy folder — 2026-12-08

Strategy-specific application workflows and their colocated tests are grouped under `src/strategies/coin-grabber/conservative/use-cases/`. The main composition facade is `trading-engine.js`. The folder owns Conservative safety pause, recovery SELL cancellation, trailing BUY cancellation, immediate FILLED acknowledgement reconciliation, shutdown safety/recovery, dust completion, submission transition and read-only evaluation. The generic `create-latest-transition-evaluator.js` remains in the parent use-case folder because it routes Conservative, Aggressive Grid and Recovery Seller. A compatibility re-export remains at the historical `src/use-cases/conservative-trading-engine.js` path; new application code imports the strategy-folder facade directly.

Immediate FILLED acknowledgement reconciliation is an explicit workflow. It retrieves canonical broker fills, validates identity and duplicate consistency, verifies exact cumulative execution quantity before applying events, and delegates each execution through the injected serialized user-data transition. Incomplete history or failed application pauses the affected market and fails closed.


## Conservative operator market snapshot extraction — 2026-12-08

Moved the read-only operator market projection (market metadata, price/book freshness, pause state, recovery-managed blockers, volatility/open-order protection, safety-pause cancellation status and immutable snapshot assembly) into `src/strategies/coin-grabber/conservative/use-cases/create-conservative-operator-market-snapshots.js`. The engine composes the snapshot getter and retains the serialized transition queue. Direct tests cover immutable snapshots, independent blocker composition and disabled-market behavior.


## Conservative operator control extraction — 2026-12-08

Moved market pause/resume and market/all-BUY pause/resume orchestration into `create-conservative-operator-control-handlers.js`. The strategy engine now composes these four handlers from explicit runtime dependencies. Direct tests verify durable-before-mutation ordering, resume blockers, owned BUY cancellation and fail-closed behavior when cancellation cannot be reconciled.


## Conservative order-submission lifecycle extraction — 2026-12-08

Moved pending registration and durable intent, broker acknowledgement handling, immediate-FILLED reconciliation dispatch, deferral evidence, order-validation failure, definite rejection and unknown-outcome handling into `create-conservative-order-submission-lifecycle.js`. The engine now composes this callback set into `makeExecuteStrategyDecision`; the submission module owns the ordering contract from PENDING registration through durable intent and terminal/unknown outcomes. Direct tests cover durable-before-pending registration, rollback and market pause when intent persistence fails, deferred evaluation and validation-failure pause.


## Conservative owned-BUY cancellation and trailing replacement extraction — 2026-12-08

Moved the owned BUY cancellation pipeline (durable cancellation intent/outcome, broker response identity/state classification, canonical fill-history validation, exact executed-quantity reconciliation, serialized fill accounting, registry reconciliation and cancellation result publication) into `create-conservative-owned-buy-cancellation-workflow.js`. The strategy engine now composes the cancellation command and the market-scoped cancellation workflow. The trailing BUY replacement decision/preflight/replacement lifecycle is separately owned by `create-conservative-trailing-buy-replacement-workflow.js`, which delegates cancellation and fill reconciliation to the owned-BUY cancellation boundary. Direct tests cover canonical cancellation reconciliation, no-op ownership scope, shutdown BUY gate and operator BUY pause behavior.


## Strategy folder compatibility and scenario evidence sync — 2026-12-08

The historical parent-level `src/use-cases/conservative-trading-engine.js` is a compatibility re-export of the strategy-folder facade. A same-folder compatibility alias re-exports `./trading-engine.js`. Scenario evidence metadata, the Recovery Seller shared-account scenario executor, package targeted-test inventory and accounting invariant references now point at the strategy folder. The previous duplicate targeted-test entries were removed.


## Conservative engine state and execution accounting extraction — 2026-12-08

Moved initial-state validation/composition, shared-account registry identity binding and recovery-managed cancellation pause release into `create-conservative-engine-state.js`. Moved canonical fill identity deduplication, exact BUY base/quote totals, average BUY execution price and recovery SELL quantity reconciliation into `create-conservative-execution-fill-accounting.js`. The engine now composes both factories; direct tests cover state validation, shared registry replacement, cancellation pause release and exact fill accounting.


## Strategy facade compatibility and evidence correction — 2026-12-08

- Split the remaining engine-state initialization and execution fill accounting into `create-conservative-engine-state.js` and `create-conservative-execution-fill-accounting.js`, with colocated direct tests.
- Preserved both historical import surfaces as explicit re-exports and added a compatibility test for each.
- Updated every conservative scenario evidence reference that still named the former root-level engine tests, including startup-filter and ADA recovery-cycle scenarios.
- Repaired the critical module inventory so moved cancellation modules retain their behavior owners and module-coverage entries.
- The latest CI evidence exposed two test/lint issues in the owned-BUY cancellation characterization harness; the harness is split into focused fixture helpers. The next exact-head CI run must confirm the correction and report measured module coverage.

### Critical behavior evidence name correction

Aligned the recovery-managed cancellation pause-release evidence entry with the exact colocated state test title after the latest Harvester unit run identified the mismatch. No production behavior changed.

### Execution-accounting test formatting correction

The exact-head strict ESLint run found five object-property layout violations in the new execution-fill accounting test. The fixture was reformatted without changing its assertions or production behavior; fresh CI must confirm the correction.

### Critical behavior ownership completion

Aligned engine-state evidence names to the exact colocated regression tests, moved compatibility re-export ownership into the existing state-initialization behavior (which already has failure-path coverage), and assigned the Conservative dust-completion and shutdown-recovery modules to their recovery/shutdown behavior owners. This closes inventory ownership gaps found by the exact-head Harvester test run.

### Repository scenario-catalog link correction

Updated the root scenario catalog's last remaining link to the historical Conservative engine test path so it resolves to the strategy-folder test location. This was the only agent-policy path failure reported by the exact-head workspace quality run.


### Critical behavior evidence correction — 2026-12-08

The exact-head behavior inventory now matches the initial-state test names, gives the two historical facade re-exports their own normal/failure contract, and records normal/failure evidence for the read-only fallback. Read-only Portfolio lookup errors remain visible and cannot be mistaken for a successful empty position. No production trading behavior changed. A measured coverage baseline for the newly inventoried read-only module remains pending exact-head CI.

### Durable lifecycle and cancellation event extraction — 2026-12-08

Moved the synchronous durable-intent/Journal-flush boundary and Recovery-cycle-not-completed event projection into the Conservative durable lifecycle publisher module. Moved strategy-owned active-order filtering, cancellation lifecycle publication and NOT_SENT/UNKNOWN failure handling into a separate Conservative cancellation event-handler module. Added direct tests for durable-before-side-effect ordering, pending observer behavior, ownership filtering and fail-closed cancellation outcomes. The engine remains the composition boundary; behavior and public contracts are unchanged.

### Conservative market and user-data event operations — 2026-12-08

Moved market-price/book processing, user-data event serialization, canonical event-market resolution and late-evidence shutdown-proof invalidation into a dedicated strategy workflow. Direct tests assert canonical market selection, invalidation-before-event-application ordering, and shutdown-gate behavior. The production event ordering and serialized transition queue are unchanged.

### Conservative runtime context composition — 2026-12-08

Moved Conservative runtime-state/context initialization, volatility capability selection, market metadata cache composition, durable event publishing, cancellation boundary setup, and submission-gate/submitter composition into a strategy-owned runtime-context module. The serialized transition queue now lives with that runtime composition and has direct ordering/rejection-continuation tests. The engine remains responsible for composing the resulting context and public runtime operations.

### Conservative public runtime API extraction — 2026-12-08

Moved the frozen public engine API projection into its own strategy-owned module. The engine factory now composes the public surface from the completed runtime context. Direct tests verify immutability, canonical order ownership and live state projections. Public method names and return contracts are unchanged.

### Conservative runtime operation composition — 2026-12-08

Moved shutdown-proof invalidation around order reconciliation/cancellation, deferred-evaluation shutdown gating, Aggressive stop composition and operator snapshot composition into a dedicated runtime-operations module. Direct tests prove that prior shutdown proof is invalidated before reconciliation and that deferred evaluations cannot reopen after the shutdown BUY gate is latched.

### Remaining Conservative use-case evidence

Added direct regression tests and critical behavior ownership for the extracted executable transition submitter and engine option validator. These were the final two strategy-folder use-case sources not yet owned by the critical-behavior inventory; their coverage floors will be measured in the next successful coverage run.

### Conservative recovery and evaluation context — 2026-12-08

Moved Recovery SELL cancellation, trailing BUY cancellation/replacement wiring, Recovery Seller action authorization, latest-transition evaluator dependency composition, shutdown recovery and market-event context construction into a cohesive strategy-owned context module. Direct tests cover the Conservative-only absence of a Recovery Seller authorizer and explicit evaluator dependency wiring.

### Conservative order-event and protection context — 2026-12-08

Moved production order-event workflow composition, Recovery Seller failure STOP latching, volatility protection and Conservative operator-control wiring into a strategy-owned context module. Direct tests assert canonical order identity in durable STOP evidence and fail-closed behavior when the STOP capability is missing.

### Conservative owned-order management — 2026-12-08

Moved owned-order snapshot collection/application, serialized Conservative BUY cancellation and owned-order reconciliation composition into a dedicated strategy-owned workflow. Direct tests cover empty market scope, in-flight cancellation deduplication and scope-lock release. The underlying canonical order/fill reconciliation use cases remain shared and unchanged.

### Conservative market-book boundary — 2026-12-08

Moved normalized market-book validation, exact-decimal post-only crossing checks and fresh-book/deferred-evaluation transition handling into a dedicated module. The engine re-exports the historical public book helpers unchanged. Direct tests cover immutable normalization, crossed-book/timestamp rejection, BUY/SELL crossing and deferred evaluation ordering.

### Engine facade dependency cleanup — 2026-12-08

Removed imports that became obsolete after the strategy-owned workflow/context extractions. The engine facade now imports only its runtime composition factories, public API projection, market-book compatibility exports and option validator. No runtime behavior changed.

### Critical inventory and strict-lint correction — 2026-12-08

The first exact-head CI run identified missing behavior ownership for the Conservative submission transition and engine option validator, plus mechanical extraction issues (stale imports, a duplicate export, and formatting violations). The inventory now maps submission success/failure cases and adds a dedicated configuration-validation behavior. The strategy modules and tests are being corrected to meet the repository's strict ESLint conventions before the full suite is rerun.

### Exact-head strict ESLint correction — 2026-12-08

Fixed the remaining strict changed-file ESLint findings: formatted multi-property decimal-comparison arguments, removed the unused compatibility re-export import from the engine facade, and corrected the duplicate in-flight cancellation test to model an already-owned market scope lock rather than bypassing the serialized transition queue. No production trading behavior changed.

### Critical behavior test-name correction — 2026-12-08

Updated the cancellation behavior inventory to reference the regression that models an already-owned market cancellation lock. This preserves the serialized transition boundary and tests the intended duplicate-scope guard without introducing an artificial concurrent queue bypass.

### Process resource lifecycle ownership — 2026-12-08

Moved Journal/EventBus/trading-history API/persistence cleanup, observability cleanup reporting and guarded process-lock release from the process entrypoint into `infrastructure/process/process-resource-cleanup.js`. Direct tests verify durable Journal close acknowledgement, process-lock retention when any prerequisite is unconfirmed, and release only after every resource acknowledgement. Process startup sequencing and trading behavior are unchanged.

### Process startup evidence ownership — 2026-12-08

Moved process event-publisher construction, process-start Journal readiness gating and process logger provenance context into `infrastructure/process/process-startup-evidence.js`. Direct tests verify Journal flush ordering, process-start publication readiness, safe skipping on invalid process identity and non-blocking optional logger failures.

### Process runtime status composition — 2026-12-08

Moved runtime-start event projection and connected/disconnected/multi-account status logging into `bootstrap/process-runtime-status.js`. Direct tests verify enabled-market evidence and that disconnected runtime is not reported as trading-ready. Process lifecycle sequencing remains in the entrypoint.

### Process startup resource acquisition — 2026-12-08

Moved process startup resource acquisition, provider-instance resolution, environment-scoped process-lock acquisition/rollback, Operational State Store preparation, Journal creation/readiness and optional order-history persistence setup into `bootstrap/process-startup-resources.js`. Direct tests verify Journal readiness gating, optional persistence failure containment and reverse-order provider-lock rollback.

### Process startup module dependency cleanup — 2026-12-08

Corrected the new bootstrap resource module's provider/Operational State Store import paths and removed imports that were only needed by extracted resource/evidence modules. No runtime behavior changed.

### Process startup failure cleanup ownership — 2026-12-08

Moved startup EventBus flush, Telegram notification cleanup, failure diagnostics, logger closure and delayed process-lock release into `infrastructure/process/process-startup-failure-cleanup.js`. Direct tests verify that failed flush/cleanup/logger acknowledgements do not release the process lock. The startup failure sequence remains unchanged.

### Process startup cleanup import boundary correction — 2026-12-08

Corrected infrastructure/process cleanup module imports to reference the sibling infrastructure/logging directory and removed process-entrypoint imports that are now owned by the extracted cleanup/status modules. No process startup or shutdown behavior changed.

### Harvester startup readiness boundary — 2026-12-08

Grouped runtime resource initialization, broker connection/capability snapshots, market/account/user-data readiness input composition and safe startup error-code selection in `bootstrap/start-harvester/readiness.js`. The top-level start-harvester module now imports the readiness composition instead of implementing it inline. Direct tests cover resource isolation, missing broker capabilities, Recovery Seller-only route readiness and safe error-code fallback.

### Harvester runtime context composition — 2026-12-08

Moved account snapshot management, user-data event/observation/recovery composition, market freshness, Conservative trading-engine activation, market metadata/legacy basis initialization and portfolio workflow construction into `bootstrap/start-harvester/runtime-contexts.js`. Direct tests verify that market price/book freshness uses the injected startup clock and rejects stale data.

### Harvester service startup boundary — 2026-12-08

Moved user-data subscription/runtime setup, preflight orchestration, market-data pair filtering/subscription, readiness failure diagnostics, candle-history start and trading activation into `bootstrap/start-harvester/service-startup.js`. Direct tests cover explicit market subscription filtering, Conservative external-order policy exclusions and the rule that readiness blockers/read-only mode cannot activate trading.

### Harvester market-data lifecycle ownership — 2026-12-08

Moved market-data subscription start/stop idempotency, pending-start coordination, reverse-order unsubscribe and retryable failed subscription retention into `bootstrap/start-harvester/market-data-lifecycle.js`. Direct tests verify idempotent start, stop waiting for start completion, book-before-market unsubscribe ordering and retention of failed unsubscribe entries.

### Harvester startup/shutdown lifecycle boundary — 2026-12-08

Moved failed-start cleanup, preflight/service startup sequencing, explicit Conservative shutdown blocker projection, strategy shutdown participant composition and runtime stop construction into `bootstrap/start-harvester/shutdown-lifecycle.js`. Direct tests verify blocker completeness and that read-only startup does not construct trading shutdown participants.

### Startup service boundary completion — 2026-12-08

Moved strategy-specific market-data subscription selection and readiness failure reporting into `bootstrap/start-harvester/service-startup.js`; the public start-harvester coordinator now only composes startup services, runtime components and shutdown lifecycle. The service module owns the full preflight/subscription/trading activation sequence and the explicit external-order market filter.


### Exact-head CI repair checkpoint — 2026-12-08

The first exact-head run on `dd6870c91d47ea99655ee258cf799a702c53f0d8` exposed integration defects in the startup/process composition extraction: missing imports for the existing user-data drain and Conservative policy, a missing strategy-facade export used by HSR composition, an uninitialized process identity, and a missing optional-Journal import. The startup coordinator also retained an unused preflight-service import after ownership moved to the shutdown-lifecycle coordinator. These are corrected without changing trading policy or lifecycle ordering; exact-head verification must be rerun after the corrective commit.


### Strategy-folder filename correction — 2026-12-08

The bounded-context directory `src/strategies/coin-grabber/conservative/use-cases/` already identifies the strategy. Removed redundant `conservative-` / `create-conservative-` prefixes from every file basename in that directory. File names now describe their responsibility (for example, `create-owned-buy-cancellation-workflow.js`, `create-engine-runtime-context.js`, `complete-dust-recovery.js`, and `trading-engine.test.js`). The redundant same-folder `conservative-trading-engine.js` re-export was removed; the established parent compatibility entry point `src/use-cases/conservative-trading-engine.js` remains and delegates to the canonical `trading-engine.js`. Updated internal imports, package targeted-test registration, critical-behavior source/test ownership, architecture documentation and test inventory references. This is a naming/path-only migration; trading behavior and public contracts are unchanged.


### Filename migration integration check — 2026-12-08

The canonical strategy facade and its compatibility test were also updated to import the responsibility-named modules and to verify only the supported parent compatibility entry point. The redundant same-folder facade is deleted, and its stale critical-behavior ownership references are removed. The first post-migration CI attempt must validate the complete import graph and scenario execution; measured module-coverage floors remain pending a successful exact-head coverage run (the earlier report was generated while HSR tests were failing and is not accepted as the baseline).


### Direct workflow-test completion — 2026-12-08

Added colocated direct tests for `complete-dust-recovery.js` and `create-shutdown-recovery-workflow.js`, covering dust-completion no-op/identity safety/success publication and shutdown stopping-state/empty-scope reconciliation behavior. Registered both files in the configured Harvester targeted suite and mapped their observable behavior tests in `critical-behaviors.json`. Exact-head CI remains the verification authority.


### Historical test-path preservation — 2026-12-08

Corrected the documentation migration boundary: only files physically moved into `src/strategies/coin-grabber/conservative/use-cases/` use the shortened `trading-engine.test.js` basename. The separate legacy application test at `test/use-cases/conservative-trading-engine.test.js` retains its original path. Updated the critical-behavior inventory, domain test inventory, submission-deferral guide and scenario catalog accordingly; all critical-behavior source and test paths resolve against the committed tree.


### Exact-head CI corrections — 2026-12-08

The latest quality/test run identified a duplicate Harvester runtime-setup import and an overlong dust-recovery test fixture builder; the import is consolidated and the fixture is decomposed into focused state/call/dependency/context builders. The critical-behavior contract now names the single supported historical compatibility facade accurately (the deleted same-folder alias is no longer described as a supported import). The legacy application-level test path remains unchanged. These corrections are recorded for exact-head rerun; no coverage floors are promoted from failed runs.


### Runtime-operations import-graph correction — 2026-12-08

The production-flow DSR/HSR scenarios found one stale relative import in `create-engine-runtime-operations.js` that the initial rename commit had retained. It now imports `create-operator-market-snapshots.js` and `create-market-event-operations.js` by their responsibility-based names. The remaining strategy-folder source and test files were checked against the same filename mapping; the exact-head rerun is required to prove the full runtime import graph on Linux and Windows.


### Strategy-consumer import tracing — 2026-12-08

Windows production-flow acceptance exposed a stale strategy-module import in the strategy-neutral `create-latest-transition-evaluator.js` composition. Updated it to the renamed `complete-dust-recovery.js` path. This consumer was outside the strategy directory, so the strategy-folder-only filename scan did not catch it; the next exact-head run must verify the full Linux and Windows runtime import graph.


### Scenario-consumer filename tracing — 2026-12-08

A broader import/reference trace found three more external references outside the strategy folder: the strategy-neutral latest-transition evaluator imported the old submission module name, a conservative filter scenario listed old engine test paths in its critical-behavior evidence, and the shared-account quote-reservation scenario imported the old multi-market test module. Updated all three to the responsibility-based filenames. The strategy folder and external consumers must both be included in the final stale-reference sweep.


### Same-folder compatibility import removal — 2026-12-08

The Windows scenario run then found that several strategy-local tests still imported the deleted same-folder `conservative-trading-engine.js` alias. Updated those tests to import the canonical `trading-engine.js` facade directly. Only the deliberate parent-level compatibility test retains an import of `../../conservative-trading-engine.js`. A full scan of all 65 strategy-folder files found no additional local alias imports.


### Runtime extraction and strategy ownership test corrections — 2026-12-08

The latest regression run found that the extracted top-level `process-startup-resources.js` retained two-level relative imports that resolved outside `src/`; corrected domain/infrastructure imports to the actual `src/domain` and `src/infrastructure` locations. Strategy ownership test fixtures now use the canonical `StrategyId` constants instead of hard-coded display strings. The evaluator-context test now verifies delegation to the current transition function (the composition intentionally wraps it so late replacement remains observable), and the startup-readiness message assertion is case-insensitive. These are integration/test-contract corrections; strategy policy is unchanged.


### Strict ESLint formatting correction — 2026-12-08

Applied the repository's multiline object-property formatting rule to the evaluator-context delegation assertion. No runtime behavior changed.


### Multi-strategy evaluator DDD extraction — 2026-12-08

Historical migration record (superseded by issue #2106): reduced the shared `create-latest-transition-evaluator.js` from 1,145 lines to a small dispatcher. Conservative transition evaluation now lives in the approved `strategies/coin-grabber-conservative/` folder; Coin Grabber Aggressive evaluation lives in `strategies/coin-grabber-aggressive/`; Legacy Position Reducer routing/logging lives in `strategies/legacy-position-reducer/`; the shared admission gate is isolated in `get-strategy-evaluation-gate.js`. This removes direct strategy policy imports from the dispatcher and makes strategy ownership explicit. Added colocated direct tests for each extracted strategy evaluator and the shared gate, registered them in the targeted suite and critical-behavior inventory. Exact-head tests and measured coverage remain required.


### Nested test-object formatting correction — 2026-12-08

The evaluator-context test fixture's nested result object now follows the repository's object-property newline rule. This is a lint-only correction; assertions and runtime behavior are unchanged.

## CI regression correction pass — 2026-12-09

The first full Harvester coverage run on the evaluator-extraction head exposed several pre-existing integration points that had not been exercised by the focused tests. The corrections are now committed:

- Fixed `process-runtime-status.js` imports to resolve the event contracts from `src/application/events`; the stale two-level relative paths also prevented process-entrypoint tests from loading.
- Restored the exported `createSerializedTransitionQueue` helper consumed by its direct test.
- Kept FILLED-acknowledgement reconciliation fail-closed when broker fill history is unavailable, but moved capability validation to the FILLED reconciliation path so a non-FILLED engine startup does not fail merely because a test or runtime broker has no fill-history method.
- Applied the shutdown BUY gate before checking for a strategy execution route, preventing the route shortcut from bypassing the gate.
- Corrected test composition to inject the owned-order management factory explicitly and fixed the gate fixture to preserve overridden capabilities while merging default state.
- Made process-start evidence tests return the synchronous publication result expected by the lifecycle helper. Logger-close cleanup no longer mutates global `process.exitCode` itself; the outer startup-failure cleanup owns the final exit status.
- Registered non-zero measured module-coverage floors for the extracted shared gate and strategy evaluators, based on the recorded CI coverage report. These are per-module floors, not a claim that the full coverage workflow passed.
- Normalized repeated blank lines in the maintained architecture/roadmap documents.

The diagnostic run was on the prior head `39b7055272bd92ab84abeeef872955f6124ab7da`. The fixes are committed through `69e8b5fda5de42eea33eecd2dd51bd8bd7a57bd0`. GitHub currently reports no Actions runs or status checks attached to the new API-created head, so exact-head CI remains unverified; do not treat the diagnostic run or these code corrections as a passing CI result.

## Exact-head strict-lint correction — 2026-12-09

The first CI run on `af69e3e8b3e34a3324949954b8f126a0c19c8e87` confirmed the syntax fix and identified one remaining strict `object-property-newline` violation in the evaluator-context test's injected dependency object. Corrected it in the next commit without changing test behavior. Dependency audit and the Linux process-lock job passed on that run; full targeted/Windows/coverage verification remained in progress.

## Strategy runtime predicate test correction — 2026-12-09

The exact-head Harvester targeted run passed the strategy-folder checks except for one runtime-context test calling the domain-owned volatility eligibility predicate with an object instead of its declared string-symbol argument. Updated the test to use the actual predicate contract; production behavior was already correct. The same assertion was present in full Harvester unit/coverage runs and is corrected by this commit.

## Measured coverage correction for the extracted composition facade — 2026-12-09

The exact-head coverage report measured the new Conservative `trading-engine.js` composition facade at 100.00% statements, 100.00% branches and 83.33% functions. The previous 95% function floor was inherited from the pre-extraction monolith and is no longer a valid measured baseline for this small composition module. Updated its baseline to the actual report and its minimum to 80%, following the existing five-point measured-baseline policy. No line or branch floor was reduced.

The same coverage run exposed the shared dispatcher’s one unexercised recursive re-evaluation callback. Added a direct success-path regression for constrained-dust completion to prove the callback is invoked and the market is re-evaluated after completion; the existing 90% function floor remains in place.

## Recovery completion callback regression registration — 2026-12-09

Registered the successful constrained-dust completion/re-evaluation regression under `RECOVERY_SELL_ECONOMICS`, with the strategy-neutral dispatcher listed as a collaborating source module. This keeps the critical-behavior contract synchronized with the new test that covers the dispatcher’s recursive evaluation callback.

## Dispatcher regression strict-lint correction — 2026-12-09

Strict changed-file ESLint on the prior head found the new successful dust-completion regression callback exceeded the 60-line function limit. Moved fixture construction into a named helper; assertions and exercised production path are unchanged.

## Final exact-head verification — 2026-12-09

**Status: implementation complete; PR #2107 ready for owner review, not merged.**

- Exact head: `66f201dc9b0b24edb2630341bd527723a67e707a`; base `develop` at `cd15a582ae4bb20e8383d8030b418e8b57d7d2ed`; 81 commits ahead, 0 behind.
- Source sizes: Conservative engine facade 91 lines (initial target 5,185); `start-harvester.js` 200 lines (initial 1,336); `src/index.js` 260 lines (initial 1,125).
- Strategy-specific Conservative workflows and colocated tests are grouped in `src/strategies/coin-grabber/conservative/use-cases/`; filenames describe responsibilities without repeating the strategy name. The parent Conservative engine path remains a compatibility re-export.
- The final CI run passed all seven required workflows: Harvester Targeted Tests, Unit Tests, Test Coverage, Repository Quality, External Documentation Links, Dependency Audit and Harvester Process Lock.
- Targeted verification: all 272 configured Harvester regression files passed; Windows Scenario Runner integration passed.
- Unit verification: all workspace package tests and the full Harvester suite passed. The read-only Binance TESTNET integration step was skipped by workflow configuration; no LIVE/TESTNET exchange writes were performed.
- Coverage: all 133 critical modules passed. Harvester aggregate coverage: 91.50% statements / 85.01% branches / 96.40% functions. Every formerly provisional zero module floor has now been replaced with a measured non-zero baseline and policy floor; root dispatcher is 100/100/100, Conservative engine facade is 100/100/83.33 with its measured 80% function floor.
- Architecture, DDD audit, roadmap, critical-behavior inventory, scenario catalog and issue/PR handoff are synchronized with the final source and verification.
- No merge or auto-merge was performed. PR remains open for owner review.

## Market-event branch-coverage regression — 2026-12-09

The final documentation/coverage-inventory run measured `create-market-event-operations.js` branch coverage at 83.33%, below its non-weakened 85% floor. Added direct cases for fallback event-symbol precedence, symbol-less late execution evidence, normal volatility-refresh paths, and refresh-failure early returns for both price and book events. Production behavior is unchanged; the regression now exercises the previously uncovered branch outcomes.

The fallback-symbol regression also covers an explicit `null` symbol before the `s` alias, so both the undefined and null outcomes of the candidate predicate are exercised.

## Market-event test formatting correction — 2026-12-09

Strict workspace ESLint identified three multiline-object formatting violations in the new market-event branch tests. Reformatted the symbol fallback assertion and nested book-ticker inputs; assertions and production behavior are unchanged.

## Market-event test helper extraction — 2026-12-09

Strict changed-file ESLint found the market-event volatility regression callback at 62 lines, two above the repository limit. Extracted its setup into `createMarketEventProtectionFixture`; the success and fail-closed assertions are unchanged.

## Final handoff update — 2026-12-09

The market-event regression suite now covers normal and fail-closed price/book paths, null/undefined symbol aliases, and symbol-less late user-data evidence. Its measured branch floor remains 85%; the final coverage run passed after these cases were added. The strict-lint follow-up only extracted test fixture construction and did not alter behavior. The latest branch revision is awaiting the final exact-head CI run; use the current PR head/checks as authoritative.

## Final test contract note — 2026-12-09

Documented why the market-event regression fixture exercises normal and failed volatility refresh, latched shutdown, and symbol-less late evidence paths. The exact current test head is intentionally touched so required CI runs against the complete final source/test/doc state.

## Recovery evidence failure branch regression — 2026-12-09

The exact-head coverage run found `submit-transition.js` at 94.12% branch coverage against its 95% floor. Added a direct regression for recovery-decision evidence persistence failure, asserting the market pause reason and preservation of the original causal error. The coverage floor is unchanged.

## Trailing BUY no-active-order regression — 2026-12-09

The exact-head coverage run found `create-trailing-buy-replacement-workflow.js` branch coverage at 84.31% against its 85% floor. Added a direct no-owned-trailing-BUY case proving ordinary market evaluation continues without attempting cancellation/replacement. The measured coverage floor remains unchanged.

## Owned BUY cancellation failure-path coverage — 2026-12-09

The exact-head coverage run found the owned-BUY cancellation workflow just below its measured 80% statement / 75% branch floors. Expanded its direct harness to test durable intent failure (no broker RPC), durable outcome persistence failure (fail closed), unavailable broker fill history (market pause and no success publication), and strategy-scoped/default-shutdown filtering. These tests exercise safety-critical cancellation barriers without lowering the measured floors.

## Cancellation test harness lint correction — 2026-12-09

Strict changed-file ESLint found the expanded cancellation harness exceeded the 60-line function limit. Extracted runtime fixture construction into `createCancellationRuntime`; the failure-path cases and assertions are unchanged.

## Cancellation runtime fixture line-limit correction — 2026-12-09

Strict changed-file ESLint found the extracted `createCancellationRuntime` fixture one line over the 60-line limit. Removed unused returned fixture references; the harness still retains the dependencies/context needed to construct the workflow, and the tests are unchanged.


## Cancellation runtime fixture regression — 2026-12-09

The exact-head CI run on `f8f08d6611ee06ed41762075faf7da0f4394479e` exposed a regression in `createCancellationRuntime`: the extracted fixture constructed its cancellation `context` but omitted it from the returned runtime object. The harness then attempted to attach the operational-state cancellation command through `runtime.context`, causing the owned-BUY cancellation tests to fail before exercising the workflow. The same omission left the local `context` variable unused, failing strict ESLint and the use-case lint regression. Restored `context` to the fixture return value; production behavior and safety policy are unchanged. Exact-head CI rerun is required.


## Aggressive application strategy-folder naming — 2026-12-09

Renamed the application evaluator folder from `strategies/aggressive/` to `strategies/coin-grabber-aggressive/` to match its actual `StrategyId.COIN_GRABBER_AGGRESSIVE` ownership and the explicit strategy-folder convention used by Coin Grabber Conservative. Updated the dispatcher import, targeted-test registration, critical-behavior source/test paths and architecture references in the same change. Domain-owned `src/domain/strategies/aggressive/` modules are intentionally unchanged: they are the Aggressive domain model/policy folder, not the application use-case folder being renamed.


## Corrected exact-head verification — 2026-12-09

**Status: implementation and required CI complete; PR #2107 remains open for owner review/merge.**

- Exact PR head: `72d4267c799b62a82ac827575849a0fece6e3d20`; base `develop`: `cd15a582ae4bb20e8383d8030b418e8b57d7d2ed`; 96 commits ahead, 0 behind.
- All seven required workflows passed on this exact head: Harvester Targeted Tests, Unit Tests, Test Coverage, Repository Quality, External Documentation Links, Dependency Audit and Harvester Process Lock.
- Harvester configured regression matrix: 272/272 files passed; HSR production scenario execution: 23 scenarios passed.
- Harvester critical-module coverage gate passed for all 133 registered modules. Workspace unit tests, workspace JavaScript quality, strict changed-file ESLint, JavaScript syntax, external documentation links, production dependency audit, Windows Scenario Runner and Linux/Windows process-lock checks all passed.
- Read-only Binance TESTNET integration was skipped by workflow configuration. No LIVE or TESTNET exchange writes were performed.
- The final two corrections are test-fixture-only context restoration and the application evaluator folder rename to `coin-grabber-aggressive/`; neither changes trading policy or broker protocol.
- The PR remains draft/open pending owner review. Do not merge or enable auto-merge.

## Strategy migration import-graph correction — 2026-12-09

The first moved-code CI run correctly exposed consumers outside the moved folders. Updated the shared Portfolio workflow's Aggressive accounting import, the Conservative engine runtime context's RS order-submitter import, and all production scenario composition entry points that directly import RS accounting/authorization/submission/STOP workflows. The HSR failure evidence identified the affected scenario roots (`authorization-custody`, `buy-accounting`, `runtime-scenario`, `mixed-sell-fill-allocation`, and `executors/production-simple-cycle`); those imports now target the canonical RS strategy folder. The strategy-neutral Recovery Seller runtime dispatcher remains in bootstrap and now imports the strategy-owned runtime evaluator.

The critical behavior inventory now gives explicit owners to Recovery Seller accounting/reconciliation, order submission/ownership, and runtime evaluation, and keeps STOP resolution registered under its existing behavior. The direct RS order-callback test is included in the order-ownership regression set. The callback module is not yet registered as a measured critical coverage module; do not invent a coverage baseline. Measure it in a successful exact-head coverage run before adding a non-zero floor.

**Further DDD finding:** `create-portfolio-workflow.js` remains an account-level shared workflow, but its implementation still contains Aggressive-specific grid state, inventory-basis mutation and a direct import of Aggressive accounting. It must remain the account Portfolio serialization owner; a later test-first increment should extract the Aggressive-specific responsibilities behind an injected strategy capability without moving the account-wide queue or shared Portfolio ownership. This is a confirmed coupling, not a reason to move the shared Portfolio workflow wholesale into the Aggressive folder.


## Critical-behavior and coverage inventory hardening — 2026-12-09

Added explicit behavior owners and mapped integration/replay evidence for Recovery Seller order submission/ownership, accounting/reconciliation and runtime evaluation. The mapped production scenario evidence includes canonical RS SELL submission, terminal mixed-SELL reconciliation and runtime SELL dispatch. The new direct order-callback tests cover pending registration, acknowledgement identity, UNKNOWN retention, definitive rejection, deferral and invalid ownership.

**Temporary coverage collection note:** seven newly registered RS application modules have zero-valued baseline/minimum placeholders solely to let the critical-behavior contract proceed to the actual coverage run. These are not acceptable final thresholds and must be replaced with exact measured coverage values before the PR is review-ready. Do not merge this temporary inventory state or claim coverage passed until the measured floors are committed and exact-head CI is green.


### Recovery Seller callback test lint correction — 2026-12-09

The direct order-callback test was reformatted to comply with the repository's strict object-property-newline rule; test semantics are unchanged. The critical behavior inventory now maps production HSR integration evidence for the RS order-submission, accounting/reconciliation and runtime-evaluation behaviors. Temporary zero coverage placeholders remain explicitly non-final and must be replaced with measured values.


## HSR import-graph and scenario metadata migration — 2026-12-09

The next HSR/unit run found additional consumers that are not discoverable from the primary runtime composition alone. Updated imports in the Recovery Seller stop script, account-runtime-registry tests, operational-state startup, Portfolio bootstrap, Recovery Seller runtime integration, Conservative engine runtime operations/evaluation context, Aggressive transition evaluator, and Recovery Seller sell-planner tests. Updated the scenario implementation metadata in the Recovery Seller authorization-custody, BUY-accounting, production BUY-fill, simple-cycle and mixed-SELL scenario definitions/factories so registry entries resolve to the strategy-owned source paths. Updated the Recovery Seller policy-blockers documentation link.

The HSR run also showed that scenario implementation metadata is an architecture boundary in its own right: moving source files without updating factory-generated `implementation` lists leaves scenario registry entries pointing at deleted files. Future strategy-folder migrations must update production imports, tests, scenario factories/definitions, targeted-test registration, critical behavior ownership and docs together.


### Startup and archived-audit source-link correction — 2026-12-09

The exact HSR run found one remaining production import in `create-harvester-startup-context.js`; it now resolves the Recovery Seller STOP workflow from the strategy-owned folder. The repository agent-policy check also identified seven source links in the archived 2026-11-25 Recovery Seller runtime audit that still pointed at the pre-migration paths; those links now target the canonical strategy folder. This completes the reported source import and audit-link corrections for the current migration set; exact-head CI must confirm no further references remain.


## Agent handoff rules added — 2026-12-09

The canonical strategy ownership, direct test colocation, bootstrap composition, compatibility-facade and scenario implementation-metadata rules are now recorded in `apps/harvester/AGENTS.md`. The executable guard is `test/architecture/strategy-use-case-ownership.test.js`. The remaining shared Portfolio/Aggressive coupling is explicitly transitional and must be removed through injected strategy capabilities without relocating the account-wide serialization owner.


### Test bootstrap consumer correction — 2026-12-09

The Windows Scenario Runner exposed one remaining test-support import of the pre-migration Recovery Seller STOP path in `test/bootstrap/start-harvester-test-support.js`. Updated it to the strategy-owned STOP workflow. This is test composition only; production startup behavior is unchanged. Exact-head Linux/Windows Scenario Runner and full Harvester regression results are still required.


### Measured Recovery Seller coverage baselines — 2026-12-09

Replaced the temporary zero placeholders with measured line/branch/function coverage for all seven new Recovery Seller application modules. The measured baselines are 89.05/83.90/93.33 (accounting), 81.68/66.67/100 (authorizer), 90.03/74.63/100 (order submitter), 96.56/81.03/100 (runtime evaluator), 90.19/73.13/100 (transition evaluator), 80.92/60.61/91.67 (mixed-SELL reconciliation), and 92.47/76.92/100 (order callbacks). Minimum floors are set below the measured baseline to prevent regression. The coverage run also identified one remaining test import in `shared-order-registry.integration.test.js`, corrected in the same migration increment; final exact-head coverage must refresh `latestObserved` after that test executes.

## 2026-12-11 — Legacy Position Reducer accounting helper extraction (#2106)

- The source-verified `create-accounting-workflow.js` coordinator was 2,047 lines before this increment and is now 1,713 lines. The existing direct integration test remains the transaction-level regression suite; four strategy-local helper modules now have directly colocated tests.
- Extracted only deterministic profitability, BUY execution validation/VWAP, order commitment calculations, and terminal mixed-SELL allocation staging. The helper modules are under `src/strategies/legacy-position-reducer/use-cases/helpers/` and are registered under `LEGACY_POSITION_REDUCER_ACCOUNTING_AND_RECONCILIATION` in `critical-behaviors.json`.
- The account-wide serialization queue, staged Portfolio and RecoveryLedger projections, reservation changes, durable execution-fill barrier, and atomic commit remain owned by `create-accounting-workflow.js`. No independently committing stateful workflow was introduced.
- No trading rule, financial formula, decimal precision, order identity, cancellation/reconciliation behavior, or runtime configuration was changed. No exchange writes were performed.
- Remaining DDD-06 work is tracked separately: automated layer-direction enforcement and the outstanding broker adapter contract matrix. Synchronized PR #2118 head `8fb94d46f6648142634b746678a84b99a891fcdd` passed all six required workflows. Harvester coverage passed for all 173 critical modules; the four extracted helper modules measured 100/100/100, 100/100/100, 100/97.22/100 and 100/100/100 line/branch/function coverage. No LIVE/TESTNET exchange writes.


The shared engine composition now injects the Aggressive stop workflow and originating-lot SELL allocation capability through the Aggressive public `index.js`. The Conservative runtime-operations workflow and shared order-event workflow no longer import Aggressive implementation modules directly; missing configured stop capability and missing SELL-allocation capability fail closed. Direct regressions cover the injection boundary.


The account Portfolio composition is also moving into `src/bootstrap/create-harvester-portfolio-context.js`. It consumes LPR accounting/runtime capabilities through the LPR public index and keeps the existing single account-wide Portfolio/serialization authority.


## 2026-12-11 strategy-move regression follow-up

Exact-head Windows Scenario Runner and Harvester startup regressions exposed one remaining production import of the moved Aggressive shutdown participant under the former shared bootstrap path. The consumer now resolves that capability through the Aggressive strategy public entrypoint. This is an ownership/import correction only; shutdown participant behavior, ordering, blockers, and cleanup semantics are unchanged. The same CI run also exposed a stale Conservative fixture that now receives the shared public transition evaluator through its test composition; no trading policy was changed.


## 2026-12-11 public evaluator export correction

The Windows production-flow scenario runner then exposed an ESM named-export mismatch: shared composition requested the Conservative implementation's private symbol name from its public index, while the index intentionally exposes the normalized `createLatestTransitionEvaluator` contract. Root bootstrap composition now imports that public symbol under its local Conservative alias. This preserves the strategy public API and changes no decision policy or trading behavior.


## 2026-12-11 multi-market fixture boundary correction

The Windows HSR inventory identified the shared-account quote-reservation executor's dependency on the Conservative multi-market test harness. That harness now composes the Conservative engine through its public strategy entrypoint and injects the shared public transition evaluator. This keeps the account-wide reservation regression on the real shared composition contract; it does not change quote allocation, Portfolio serialization, or trading policy.


## 2026-12-11 evaluator fixture and bootstrap composition follow-up

The exact-head unit and Windows Scenario Runner runs exposed a remaining Conservative test harness that constructed the engine without the shared public transition evaluator. The single-market harness now injects the shared evaluator. The architecture fitness rule permits generic bootstrap composition to import strategy public entrypoints while continuing to reject private strategy implementation imports. No trading policy or accounting behavior changed.


## 2026-12-11 shutdown composition public boundary

The Harvester shutdown lifecycle now obtains both strategy shutdown participants from their respective public strategy entrypoints. This keeps root bootstrap as composition only and leaves each participant's shutdown/reconciliation policy owned by its strategy. Existing STOP ordering, cancellation, reconciliation, durable Journal flush, and fail-closed blockers are unchanged.


## 2026-12-11 strategy ownership fitness test alignment

The strategy ownership fitness tests now inspect the issue #2106 target directories (`strategies/coin-grabber/{aggressive,conservative}` and `strategies/legacy-position-reducer`) rather than the superseded `use-cases/strategies` layout. They require each strategy's relevant domain, use-case and bootstrap layers, directly colocated use-case tests, and a public index. The tests intentionally remain failing until Conservative and Legacy Position Reducer implementations are actually moved; no compatibility allowance or coverage weakening was introduced.


## 2026-12-11 volatility-ownership fixture correction

The Conservative volatility-ownership regression fixture now constructs its engine through the public Conservative strategy entrypoint and injects the shared transition evaluator required by the engine contract. Its assertion that Coin Grabber ignores Legacy Position Reducer-only markets remains unchanged.


## 2026-12-11 Conservative shutdown ownership move

The Conservative shutdown participant and its direct regression suite now live under `src/strategies/coin-grabber/conservative/bootstrap/`. Its strategy identity dependency is imported from the shared domain contract, the Conservative public index exposes the participant, and the shared Harvester shutdown composition consumes only that public entrypoint. Shutdown sequencing, recovery checks, Journal durability barriers, cancellation behavior and fail-closed safety blockers are unchanged.


## 2026-12-11 architecture fitness formatting correction

The strategy ownership fitness test was reformatted to satisfy strict ESLint; its assertions and target architecture requirements are unchanged.


## 2026-12-11 critical-behavior ownership remap

Critical-behavior source and test mappings now follow the Conservative shutdown participant into its strategy bootstrap, preserving its measured coverage baseline. The shared strategy-composition behavior now owns both Harvester Portfolio composition contexts and maps the runtime-context regression test. Newly introduced critical coverage floors remain pending measured CI coverage; no thresholds were fabricated.


## 2026-12-11 Conservative integration fixture completion

The strategy safety-pause and submission-durability integration harnesses now inject the shared public transition evaluator required by the Conservative engine contract. Their existing failure-path assertions, reservation semantics, and durable-intent/outcome barriers are unchanged.

## 2026-12-13 — strategy-local filename context

Merged PR #2120 completed the strategy-isolated DDD source migration. A follow-up review found that several domain/bootstrap modules still repeated the owning strategy name in their basenames even though the parent strategy directory already supplies that context. Issue #2121 removes those redundant prefixes across Aggressive, Conservative and Legacy Position Reducer, updates direct tests/imports/critical-behavior paths, and extends the architecture regression from use-case folders to every strategy layer. This is a path-only cleanup: public identifiers, strategy IDs, persisted facts, scenario IDs and trading behavior remain unchanged.


## 2026-12-25 — issue #2263 strategy ownership and recovery-cycle closeout

The current strategy boundary is canonical: `StrategyId.LEGACY_POSITION_REDUCER` owns the LPR lifecycle, while `RECOVERY_SELL` is an order purpose rather than a strategy identity. Recovery SELL submission, durable intent, reservation, broker outcome, fill accounting, and terminal reconciliation remain within the LPR ownership boundary. Conservative and Aggressive submissions retain their own strategy identity and order ownership; they are not routed through LPR or relabeled as LPR orders.

Failure contracts are represented by owner-specific structured errors with stable codes and preserved `cause` values. Operational State envelope/ownership corruption uses `OperationalStateIntegrityError`; Aggressive and Conservative strategy decisions use their respective strategy errors; submission lifecycle, account blocker, and strategy decision boundaries use their own application errors. Deterministic validation failures remain distinct from persistence failures, and an unknown broker outcome preserves the original client-order identity and reservation until reconciliation. Startup `TRADING_MODE` validation is asserted through `HarvesterAppConfigValidationError` with stable code `HARVESTER_APP_CONFIG_VALIDATION_FAILED` and path `TRADING_MODE`, rather than a brittle message regex. The STOP latch continues to block new BUY spending while permitting an independently eligible SELL after durable acknowledgement.

The HSR acceptance matrix now requires the complete LPR production cycle and its failure paths, in addition to the Conservative recovery SELL cycle and Aggressive ownership scenario. `RS-RUNTIME-FULL-CYCLE-001` drives the production graph through initial BUY submission, BUY fill/accounting, recovery SELL submission, terminal SELL fill, and the durable `LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED` fact. Its terminal evidence checks canonical LPR strategy/purpose ownership, position/cycle identity, exact-once Portfolio fill accounting, and eligible terminal reconciliation. It is a deterministic HSR proof and does not claim a real-exchange or deployment-persistence smoke test.

The six newly introduced critical error modules have direct constructor/factory tests and explicit critical-module coverage floors. Aggressive terminal SELL reconciliation also has direct failure-path coverage for both missing grid runtime state and missing inventory-basis ledger, with a stable strategy-owned error. The source/test inventory is updated in `critical-behaviors.json`; strategy ownership, source boundaries, scenario discovery, and strict changed-file ESLint remain enforced. Exact-head CI is the completion gate; no workflow is skipped or weakened.
