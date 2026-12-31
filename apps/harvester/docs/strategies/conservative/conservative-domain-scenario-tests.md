# Conservative domain scenario tests

## Purpose and authority

This document contains Conservative-specific scenario examples and the conceptual lifecycle model used by the Conservative scenario initiative.

The strategy-neutral test design, fixture, state-transition proof, accounting-oracle, adversarial coverage, and evidence methodology are defined in the shared [Domain Scenario Testing Methodology](../../../../../docs/testing/DOMAIN_SCENARIO_TESTING.md). Do not duplicate or redefine that method here.

The canonical trading contract remains the [Conservative Domain Specification](./conservative-domain-specification.md). This document does not introduce or redefine strategy rules. Coverage tracking and implementation work are owned by [issue #1763](https://github.com/45s/coinzilla/issues/1763).

## Conservative scenario examples

### Initial BUY fill

A scenario should make every financially relevant input explicit. For example, the test fixture may represent DOGEUSDT, configured order quantity 400, BUY execution price 0.10, configured maker/taker fee rates, actual commission amount and asset, minProfit, keepQuantity, order type, price tick, quantity step, minimum/maximum quantity and notional, and current market price.

After applying a valid canonical BUY Fill to the real Portfolio and RecoveryLedger and evaluating the real Conservative policy, assert:

- The strategy-owned Position quantity and spent amount reflect the fill and commission asset rules.
- RecoveryLedger has the canonical accepted fill and correct recovery accounting.
- A recovery SELL intent exists with the exact expected quantity and price/economic target, respecting retained quantity, fee reserve, and exchange filters.
- No next standing BUY intent exists while the Position or RecoveryLedger still represents the active recovery cycle.
- The recovery SELL intent has the exact expected quantity and price/economic target, respecting retained quantity, fee reserve, and exchange filters.
- A new BUY becomes eligible only after terminal order/fill reconciliation, recovery completion, retained-inventory allocation, and recovery-basis reset.
- No duplicate or unsafe intent exists.

Do not assert merely that a single action was returned. Verify its side, purpose, quantity, price, accounting basis, and the exact cycle state that keeps BUY admission closed.

### Pre-existing BUY late fill during recovery

Set up a canonical active recovery Position and recovery SELL together with a standing BUY that was already acknowledged before the recovery cycle became active. Deliver its late/partial fill and its cancellation/terminal evidence in different orders, including delayed and unknown outcomes.

While that pre-existing BUY remains active, an ordinary market-price event must skip only trailing-BUY replacement and still run normal Conservative evaluation so required recovery SELL coverage is established or maintained. The no-new-BUY policy remains enforced by the strategy and final submission gate.

The expected behavior is to apply each canonical BUY fill exactly once, retain the pre-existing order's ownership/lifecycle, reconcile any cancellation race through the existing durable workflow, and recalculate recovery SELL coverage from the updated Position and confirmed proceeds. Do not create a replacement or next standing BUY while the recovery cycle remains unresolved. Pure policy tests assert the decision from a reconciled snapshot; application tests own broker cancellation, race ordering and barriers.

### Partial and completed recovery SELL

Use actual canonical SELL Fill facts, not an assumed requested quantity. Verify base quantity reduction, net proceeds, commission treatment, and recovery remaining after a partial fill. A partial SELL without a new BUY must preserve the existing open order/price when the specification says so.

For a completed recovery cycle, require the canonical terminal order evidence at the application boundary. Assert completion exactly once, retained inventory and constrained dust treatment, recovery-basis reset, and eligibility for the next initial BUY. A replay/duplicate terminal event must not complete or reset the cycle twice.

### Exchange-constrained residual inventory and recovery completion

Use a completed, reconciled recovery SELL with exact cost basis and net proceeds. The incident-shaped quantity-step case is:

- Active quantity: `0.015`
- Configured `keepQuantity`: `0.01`
- Exact physical residual: `0.005`
- Exchange quantity step: `0.01`
- Evaluated fee-adjusted candidate: `0`
- BUY cost basis: `5.405`; actual net SELL proceeds: `5.41779678`
- Realized net profit: `0.01279678`, meeting the `0.01` minimum

After all terminal-order, fill-reconciliation, and profit gates pass, the domain may complete the cycle and retain `0.015` total: the configured `0.01` keep quantity plus the validated `0.005` dust bonus. It must not submit a futile SELL or discard the residual, and the retained dust is excluded from future recovery-sellable inventory.

Keep the filter reasons distinct:

- `QUANTITY_INCREMENT`: the exact residual is below one quantity step; a positive evaluated candidate below that step is also valid evidence.
- `MIN_QUANTITY`: evaluated quantity is below the positive minimum quantity.
- `MIN_NOTIONAL`: evaluated quantity meets minimum quantity and evaluated notional is positive but below the positive minimum notional.

Negative scenarios must prove that a sellable residual is not dust, zero evaluated notional is invalid evidence, dust cannot bypass a terminal FILLED SELL or minimum realized-profit gate, and a price-filter block is never reclassified as dust. These nine subcases are registered under CON-RECOVERY-002 through CON-RECOVERY-004 as APPLICATION-layer Dashboard scenarios. Each parent exposes a validated `caseId` input so the Dashboard can select and execute each named subcase.

The isolated `CG-conservative` worker creates canonical BUY/SELL Fill facts, applies them through production `createPortfolioWorkflow.updateTradingAccounting`, invokes production `createPortfolioWorkflow.completeRecoveryCycle`, and calls `recordRecoveryCycleCompleted` through a run-local simulated Operational State Store port. The trace exposes those application operations and the resulting accounting, completion decision, assertions, and simulated fact. It uses no live broker, exchange credentials, account state, or production persistence.

The Node scenario tests and the Dashboard worker call the same application scenario adapter. File-backed Operational State Store durability and restart readback remain separate integration-test responsibilities. Dashboard `EXECUTABLE` means only that the local simulation adapter can run the scenario; the domain coverage status remains TEST-MAPPED until the independent oracle and exact-head evidence are reviewed. This does not change the canonical trading rules or authorize exchange execution.

## Conservative state model

Follow the shared methodology's [state-machine and lifecycle proof](../../../../../docs/testing/DOMAIN_SCENARIO_TESTING.md#state-machine-and-lifecycle-proof) requirements. The following conceptual model is Conservative-specific and does not add states or redefine transitions in the canonical specification.

### State model

The following is a conceptual test model. It does not add states or redefine transitions in the canonical Conservative specification. Before implementing a transition, map it to the actual production state representation and authoritative specification. If the model and source/spec disagree, record and resolve the discrepancy; do not encode an invented rule.

~~~mermaid
stateDiagram-v2
    [*] --> NoActiveCycle
    NoActiveCycle --> BuyPending: BUY intent accepted
    BuyPending --> ActivePosition: canonical BUY fill applied
    BuyPending --> NoActiveCycle: proven terminal no-fill outcome
    ActivePosition --> RecoverySellPending: recovery SELL intent accepted
    RecoverySellPending --> RecoverySellOpen: order acknowledged
    RecoverySellPending --> ReconciliationBlocked: submission outcome unknown
    RecoverySellOpen --> PartialRecovery: partial SELL fill
    PartialRecovery --> RecoverySellOpen: remaining order stays valid
    PartialRecovery --> RecoverySellPending: replacement required by canonical policy
    RecoverySellOpen --> CancelPending: replacement/cancel required
    CancelPending --> ReconciliationBlocked: cancel/fill outcome uncertain
    CancelPending --> RecoverySellPending: terminal outcome + fills reconciled
    ReconciliationBlocked --> RecoverySellPending: authoritative evidence reconciled
    RecoverySellOpen --> CompletionEligible: terminal SELL + accounting conditions met
    PartialRecovery --> CompletionEligible: terminal SELL + accounting conditions met
    CompletionEligible --> NoActiveCycle: atomic cycle completion
    CompletionEligible --> ReconciliationBlocked: completion evidence/invariant fails
~~~

ReconciliationBlocked is a safety disposition in this conceptual model, not permission to clear a production latch or invent an automatic retry. A transition out of a blocked condition requires the authoritative evidence and recovery path defined by the existing application contract.

## Conservative required sequence scenarios

The sequence below is a Conservative coverage plan, not a generic strategy lifecycle. Implement only transitions supported by the canonical Conservative specification. A next-cycle BUY can follow only after the completed recovery transition returns to NoActiveCycle. Use the shared methodology for transition evidence, idempotency, conflict, failure-atomicity, and recovery assertions.

Use these as separate, named scenario tests or tightly scoped state-machine test cases. The sequence is a coverage plan; only transitions supported by the canonical specification and current production contract should be implemented.

~~~text
Initial state
  -> Initial BUY accepted
  -> BUY partially filled
  -> BUY fully/terminally reconciled
  -> Recovery SELL planned and accepted
  -> No new BUY while the recovery cycle is unresolved
  -> Any pre-existing standing BUY late fill is reconciled exactly once
  -> Existing recovery SELL cancellation/fill race is reconciled when replacement is required
  -> Recovery SELL recalculated from the updated Position and confirmed net proceeds
  -> Recovery SELL partially filled / sell-through continues
  -> Terminal SELL and complete fill history reconciled
  -> Completion preconditions verified
  -> Retained inventory allocated and Portfolio + RecoveryLedger cycle completion committed atomically
  -> Only then does the next cycle become eligible
~~~

Required adversarial variants include:

- duplicate identical fill before and after terminal order reports;
- same fill/order identity with changed quantity, price, commission asset or market;
- fill before acknowledgement, acknowledgement before fill, and terminal report before delayed fill evidence;
- partial fill racing cancellation, including fill-history gaps and unknown cancel outcome;
- stale, reordered and conflicting status/execution reports;
- repeated, concurrent and re-entrant evaluation while submit/cancel/reconcile is pending, proving the BUY gate cannot be bypassed;
- persistence or projection failure between staged state changes;
- completion attempt below profit threshold, with sellable active residual, with invalid dust evidence, or with incomplete terminal evidence;
- replay of a completed event and stale events from the previous cycle.

## Executable Conservative scenario inventory

The executable definitions live under `test/scenarios/conservative/` and use stable `CON-*` IDs. Shared tooling lives under `test/scenarios/shared/`; it resolves scenario evidence against the existing `docs/critical-behaviors.json` contract and supplemental named test mappings. Each supplemental mapping in `additional-test-mappings.js` must use the exact current Node test title; renamed tests must update their mappings in the same change. That critical-behavior file remains authoritative for ownership and named evidence; this suite does not create a parallel registry.

Run the mapped offline suite and generate its three JSON reports:

```bash
pnpm --filter @coinzilla/harvester scenarios:conservative
pnpm --filter @coinzilla/harvester scenarios:conservative -- --id CON-BUY-001
pnpm --filter @coinzilla/harvester scenarios:conservative -- --category recovery-lifecycle
pnpm --filter @coinzilla/harvester scenarios:conservative -- --priority P0
pnpm --filter @coinzilla/harvester scenarios:conservative -- --tag fees
pnpm --filter @coinzilla/harvester scenarios:conservative -- --status MISSING
pnpm --filter @coinzilla/harvester scenarios:conservative -- --list
```

Reports are generated under `reports/conservative-scenarios/`: inventory, execution results, and coverage gaps. The existing `Harvester Targeted Tests` workflow runs this suite only when Conservative scenario-related paths change and uploads these reports. The mapped-test command and Dashboard Scenario Runner are separate entry points. The Dashboard public API exposes only canonical definitions with registered production-flow executors; every advertised Conservative executor is exercised by the API-level DSR acceptance test through catalogue discovery and run submission. All scenario workers use isolated, run-local simulation ports. Neither entry point performs live broker or exchange operations.

The current inventory contains 23 scenarios across all 16 categories: 22 TEST-MAPPED and one PARTIAL configuration scenario. **All 23 now have a registered Conservative production-flow executor, a validated DSR input schema and public API execution acceptance.** The public DSR acceptance submits every canonical scenario, waits for completion, verifies passing independent assertions and production-function traces, retrieves each run through the public history detail route, and confirms all 23 completed runs in the public history list. The acceptance is part of `apps/harvester/package.json` `config.targetedTestFiles` and runs in Harvester Targeted Tests. It passed on source head `e588db2e7dc7db2cec952a18d085f0dd9457993e` (all 23 public DSR runs and history assertions). The consolidated PR exact head `2036d222a157c070d2ca646cfdd2230bbce9644b` passed all six required workflow groups and merged to `develop` at `965003654577386f7ad815bfd57704a72ced6285`.

The 14 additional DSR executors cover these production paths:

- `CON-BALANCE-001`: `allocateOrderCommitments` account/strategy commitment allocation.
- `CON-BUY-001`: production `Portfolio`, `RecoveryLedger` and `createSubmissionGate`, including the full recovery-cycle executor before BUY admission reopens.
- `CON-CONFIG-001`: `validateAppConfig`, `selectPairsForTradingMode` and `resolveRuntimeConfig`.
- `CON-ERROR-001`: `classifySubmissionFailure` and `makeReconcileTerminalOrderFills` fail-closed terminal history.
- `CON-EVENT-001`: `OrderRegistry.registerPending/applyUpdate` duplicate, stale and external-order handling.
- `CON-FEE-001`: `calculateRecoveryFillAccounting` for base, quote and valued third-asset commissions, including missing-valuation rejection.
- `CON-FILL-001`: `Portfolio.applyFill` and `RecoveryLedger.applyFill` partial-fill idempotency and conflicting-fill rejection.
- `CON-MARKET-001`: `createMarketPriceTransitionHandler` stale-price rejection and fresh-price acceptance.
- `CON-PERSIST-001`: `recordOrderSubmissionIntent` and `recordOrderSubmissionOutcome` through a run-local Operational State Store port, including replay and crash-boundary checks.
- `CON-PERSIST-002`: `projectHarvesterOperationalState` and `restoreHarvesterOperationalState` candidate-only, restoration-disabled behavior.
- `CON-PERSIST-003`: empty-session projection plus production `createSubmissionGate` fresh-session admission.
- `CON-RECOVERY-001`: `makeReconcileTerminalOrderFills`, Portfolio/RecoveryLedger reconciliation, `evaluateConservativeStrategy` recovery-SELL replacement and BUY admission gate.
- `CON-RUNTIME-001`: `createHarvesterReadinessReport` startup readiness fail-closed behavior.
- `CON-SAFETY-001`: `createSubmissionGate` account-scoped BUY and recovery-SELL safety blocker.

The remaining existing executors cover `CON-ACCOUNTING-001`, `CON-DECISION-001`, `CON-FILTER-001`, `CON-FILTER-002`, `CON-RECOVERY-002`, `CON-RECOVERY-003`, `CON-RECOVERY-004`, `CON-SELL-001` and `CON-SELL-002`. The P0 recovery-dust family remains represented by `CON-RECOVERY-002` through `CON-RECOVERY-004` and its nine named `caseId` subcases.

**DSR execution readiness is independent from domain coverage status.** TEST-MAPPED still means named tests are linked; it does not imply VERIFIED domain coverage. Likewise, a successful DSR simulation is not proof of production disk durability, process restart restoration, live broker behavior, exchange acceptance or live trading. All external dependencies and persistence in DSR remain run-local simulations.
## Canonical Conservative production-execution audit

This matrix records the production path reviewed for every canonical scenario. DSR status is an execution claim, not a reflection of whether related unit tests exist. All 23 rows are marked **EXECUTABLE** and advertised as launchable because each has a strategy-owned executor binding and validated input schema, and each is exercised through the public DSR API acceptance test. Domain coverage status remains separate and is not promoted merely because DSR execution succeeds.

| Scenario | Production execution reviewed | DSR status | Evidence or remaining gap |
|---|---|---|---|
| CON-ACCOUNTING-001 | `Portfolio.applyFill`, `Position.applyFill`, `RecoveryLedger.applyFill` | EXECUTABLE | Two BUY fills at different prices, actual quote/base commissions, and a partial SELL; exact cost, proceeds, net inventory and ledger alignment are independently asserted through DSR |
| CON-BALANCE-001 | `allocateOrderCommitments`, `OrderRegistry.applyUpdate` | EXECUTABLE | Pair investment ceilings, account-level reserved quote, and non-adoption of an external order are asserted through production allocation and ownership functions |
| CON-BUY-001 | `Portfolio.applyFill`, `RecoveryLedger.applyFill`, `createSubmissionGate`, full recovery-cycle executor | EXECUTABLE | BUY remains blocked while recovery inventory exists; the production full-cycle scenario completes before fresh BUY admission is checked |
| CON-CONFIG-001 | `validateAppConfig`, `selectPairsForTradingMode`, `resolveRuntimeConfig` | EXECUTABLE | A valid pair config is accepted, invalid zero-minProfit config is rejected, and TESTNET/LIVE/BOTH pair selection is asserted |
| CON-DECISION-001 | `evaluateConservativeStrategy`, `evaluateTrailingBuyRepricing`, `createSubmissionGate` | EXECUTABLE | Initial/duplicate BUY, investment cap, trailing threshold, recovery SELL and operator-pause gate are asserted through production functions and DSR |
| CON-ERROR-001 | `classifySubmissionFailure`, `makeReconcileTerminalOrderFills` | EXECUTABLE | Definite post-only rejection is distinguished from unknown timeout outcome; unavailable terminal fill history fails closed and pauses |
| CON-EVENT-001 | `OrderRegistry.registerPending`, `OrderRegistry.applyUpdate` | EXECUTABLE | Duplicate OPEN replay, stale OPEN after PARTIALLY_FILLED, and a distinct external order are checked against the production order registry |
| CON-FEE-001 | `calculateRecoveryFillAccounting` | EXECUTABLE | Base, quote and valued third-asset commission effects are asserted; missing third-asset quote valuation is rejected |
| CON-FILL-001 | `Portfolio.applyFill`, `RecoveryLedger.applyFill` | EXECUTABLE | A partial BUY fill is applied once; duplicate replay is idempotent and conflicting same-ID fill content is rejected by both projections |
| CON-FILTER-001 | `evaluateConservativeStrategy` with validated market constraints | EXECUTABLE | Tick/step precision, min/max price, min/max quantity and min/max notional boundaries are asserted through the production evaluator and DSR |
| CON-FILTER-002 | `evaluateConservativeStrategy`, `createMarketMetadataCache`, `classifySubmissionFailure`, `refreshFiltersAfterDefiniteBrokerRejection` | EXECUTABLE | Startup snapshot reuse, definite-rejection-only refresh, symbol scoping and preservation of the acknowledged SELL are exercised through DSR |
| CON-MARKET-001 | `createMarketPriceTransitionHandler` | EXECUTABLE | A stale market-price event is rejected without replacing the accepted snapshot; a fresh event advances the production transition |
| CON-PERSIST-001 | `recordOrderSubmissionIntent`, `recordOrderSubmissionOutcome` | EXECUTABLE | Production intent/outcome use cases write through a run-local simulated store; replay idempotency and the intent-before-outcome crash boundary are asserted without claiming disk durability |
| CON-PERSIST-002 | `projectHarvesterOperationalState`, `restoreHarvesterOperationalState` | EXECUTABLE | The unsupported prior-process restoration path is itself executed and asserted as candidate-only/fail-closed; no prior process state is restored |
| CON-PERSIST-003 | `projectHarvesterOperationalState`, `createSubmissionGate` | EXECUTABLE | Empty current-session projection is checked independently from fresh-session BUY admission; no prior session or recovery-cycle facts are adopted |
| CON-RECOVERY-001 | `makeReconcileTerminalOrderFills`, `Portfolio.applyFill`, `RecoveryLedger.applyFill`, `evaluateConservativeStrategy`, `createSubmissionGate` | EXECUTABLE | Cancel-race stream/REST fill is applied once, replacement recovery SELL is recalculated from reconciled inventory, and BUY admission remains closed |
| CON-RECOVERY-002 | Production Portfolio accounting and exchange-constrained dust completion | EXECUTABLE | Canonical ZRO quantity-step residual and fee-adjusted dust cases run through the production workflow |
| CON-RECOVERY-003 | Production dust evidence validation for minimum quantity/notional | EXECUTABLE | Minimum-quantity and minimum-notional cases require matching positive exchange evidence |
| CON-RECOVERY-004 | Production rejection of invalid dust/completion claims | EXECUTABLE | Sellable residual, zero notional, missing terminal FILLED SELL, below-minProfit and price-filter cases fail closed |
| CON-RUNTIME-001 | `createHarvesterReadinessReport` | EXECUTABLE | Startup remains blocked without authoritative user-data readiness; a fully reconciled reconnect readiness report is checked for readiness |
| CON-SAFETY-001 | `createSubmissionGate` | EXECUTABLE | An account-scoped safety blocker is asserted to block both new BUY and recovery SELL admission |
| CON-SELL-001 | Production Conservative evaluation, Portfolio workflow and recovery completion | EXECUTABLE | ADA recovery SELL, residual filter classification, minProfit and completion are asserted through production functions with run-local simulated persistence |
| CON-SELL-002 | Production Harvester composition, bootstrap user-data handler, accounting and completion projector | EXECUTABLE | Full ADA cycle runs through production composition and production fact recorders; a fresh adapter projects simulated committed facts without using production persistence |

**Promotion rule:** a scenario is not executable merely because its mapped unit tests pass, its definition is frozen, or an executor ID string exists. It must resolve to a strategy-owned registered executor, validate its input contract, drive the relevant production domain/application path, assert independent expected outcomes, and complete through the public Harvester catalogue/run API. The API-level acceptance test runs all 23 canonical Conservative scenarios; the catalogue projection test fails unless all 23 resolve to registered executors and are projected as EXECUTABLE.
