---
title: Legacy Position Reducer Domain Scenario Testing Playbook
status: active
type: testing
owner: harvester
created: 2026-11-24
---

# Legacy Position Reducer (LPR) domain scenario testing playbook

**Identity compatibility:** LPR / Legacy Position Reducer is the only strategy identity. **Recovery Seller** is a deprecated historical name for LPR, never a separate strategy; **recovery SELL** is the `RECOVERY_SELL` order purpose and ownership must still identify the actual producing strategy. DSR and all user-facing strategy metadata use `Legacy Position Reducer` / `LPR` with strategy ID `legacy-position-reducer`. HSR executions must pass the canonical strategy ID even when loading a historical scenario. The canonical scenario source directory is `test/scenarios/legacy-position-reducer/`; current runtime family metadata is `LPR-RUNTIME`. Existing `RS-...` / `RS-RUNTIME-...` scenario IDs, legacy `rs-runtime-*` folder names, historical `RS` / `RS_recoverySeller` HSR strategy-input aliases and `RS_*` coverage/configuration identifiers, previously published `recovery-seller.*` executor IDs, and old `recoverySeller*` module exports remain bounded compatibility references only. HSR normalizes the historical strategy inputs to canonical LPR before dispatch; new scenarios pass `legacy-position-reducer` directly. The old registry and application-runner exports resolve directly to the canonical LPR registry/runner; new code must use `legacyPositionReducer*` exports. They never identify a separate strategy. Their HSR execution metadata and order ownership must still use canonical LPR identity. New scenarios and executors use the canonical `LPR-...` / `legacy-position-reducer.*` identifiers.

**Scenario-suite PR provenance:** [PR #1823](https://github.com/45s/coinzilla/pull/1823) was closed unmerged after its scenario-suite content was transferred into [merged PR #1852](https://github.com/45s/coinzilla/pull/1852), merge commit `ef5f5e25b0994f244eb6b29b62f5d48235df4544`. Any later references below to the #1823 working tree or its open-review state are historical checkpoints, not current PR status. The merged suite remains PARTIAL by family; no scenario is promoted to VERIFIED by PR merge or CI alone.

**Purpose:** this is the implementation contract for an AI agent asked to build or extend Legacy Position Reducer domain scenarios. An agent must be able to follow it from a clean repository checkout without relying on chat history, guessing architecture, or asking the owner to restate decisions.

**Scope:** scenario design, executable scenario architecture, fixtures, domain/application boundaries, financial oracles, coverage evidence, documentation synchronization, issue maintenance, and phased delivery.

## Scenario ownership and runner boundary

Follow the repository-wide [scenario ownership and scenario-runner contract](../../../../../docs/testing/DOMAIN_SCENARIO_TESTING.md#harvester-canonical-scenario-source-and-dsr-contract) and the [canonical Harvester scenario source contract](../../../test/scenarios/README.md). LPR definitions are plain immutable objects created only with the shared `defineScenario({...})` factory; never add a `Scenario` class, `defineLegacyPositionReducerScenario`, a second factory, or a second LPR catalogue. The canonical LPR registry includes the runtime definitions, and the DSR catalogue is only a projection of that registry. The LPR executor registry binds executor IDs and invokes the shared execution contract; it does not own scenario metadata.

## HSR versus DSR execution eligibility

The shared HSR acceptance suite runs production-runtime contracts only: the canonical `LPR-RUNTIME` family, the historical `RS-001` authorization/custody family that has an approved HSR executor, the `RS-005-016` full BUY-to-recovery-SELL-to-next-BUY production cycle, and registered Conservative production scenarios. DSR-only application/domain families (including policy/accounting scenarios whose executor returns a domain result rather than a production-runtime result) remain DSR coverage and must not be forced through HSR. Every new HSR scenario must have an executor that starts or exercises the actual production runtime and returns independent business assertions; a DSR executor is not an HSR substitute.

## Runtime diagnostic visibility

The existing `DEBUG_LPR_SELL_ORDER` environment setting controls terminal visibility for bounded LPR order-decision traces:

- Unset or any value other than the exact string `enabled`: `LPR_ORDER_TRACE` records remain at DEBUG.
- `DEBUG_LPR_SELL_ORDER=enabled`: only allowlisted `LPR_ORDER_TRACE` records are promoted to WARN so the Harvester terminal can show the full decision path without enabling general DEBUG logging.
- The trace records the raw transition snapshot before validation, then the complete allowlisted BUY and SELL policy inputs: market price, pair sizing/limits, market identity/order type, normalized exchange-rule constraints, cycle and Position state, recovery accounting, previous decision, active-order identities/ownership, STOP state and every readiness gate. Invalid/missing snapshot fields are represented explicitly rather than hidden by the logger.
- BUY/SELL outputs include the selected branch and stable reason, safe explanation, STOP state/decision, order intent/action/plan, BUY disposition, authorization result, submission result, broker order identity/status/price/quantity, and available error codes.
- When dynamic SELL price-bound preflight defers an otherwise eligible recovery SELL, emit the compact
  `reservation.sell_submission.deferred` trace before returning. It must include the market, SELL side,
  `DEFERRED` status, stable `reasonCode`, profitability floor, and available normalized min/max bounds.
  With `DEBUG_LPR_SELL_ORDER=enabled`, the terminal projection must show one concise
  `LPR SELL WAIT` line with the symbol, stable reason, profitability floor, and broker interval.
  With the flag disabled, assert the same sanitized trace remains in DEBUG session diagnostics.
  It must not change eligibility, lower the profitability floor, create a durable intent, reserve the
  cycle, or call the broker.
- Policy failures retain a component-specific error name/code plus the original cause identity/message/stack
  when safe. Decision records use stable outcomes and reason codes rather than free-form explanations.
  Missing normalized BUY/SELL trading-rule collections fail with component-specific errors instead of
  leaking native collection TypeErrors. The sanitizer excludes raw account snapshots, broker/result payloads,
  credentials, signatures, URLs and unsafe free-form provider messages. Unrelated application warnings retain
  their original severity.
- This setting is diagnostic only. It must never change LPR eligibility, sizing, prices, authorization, exchange filters, order submission, accounting or recovery behavior.

Production HSR scenarios should assert the underlying result independently of diagnostic output. When testing trace visibility, assert the exact stage/reason and safe fields, and also assert that the same scenario outcome is preserved when the flag is disabled.

**This document does not change LPR trading behavior.** The draft [Legacy Position Reducer Domain Specification](./legacy-position-reducer-domain-specification.md), its accepted decisions, and the owning issue remain the authority for business behavior. This playbook explains how to prove that behavior. It must never invent retry, replacement, automatic STOP clearing, liquidation, dust, restart, or recovery policy.

## 1. Read this first: authority and ownership

An AI agent must read these sources before designing or editing an LPR scenario. The order is deliberate.

| Order | Source | What it controls | What it does not control |
| --- | --- | --- | --- |
| 1 | Root [AGENTS.md](../../../../../../AGENTS.md) and [Harvester AGENTS.md](../../../AGENTS.md) | Mandatory agent, branch, safety, docs and delivery rules | LPR business rules |
| 2 | [ENGINEERING_STANDARDS.md](../../../../../ENGINEERING_STANDARDS.md), [AI_AGENT_WORKFLOW.md](../../../../../AI_AGENT_WORKFLOW.md), [Task Workflows](../../../../../docs/engineering/TASK_WORKFLOWS.md) | Repository engineering, TDD, branch freshness, issue/PR and documentation workflow | LPR business rules |
| 3 | [TRADING_FIRST.md](../../operations/trading-first.md) | Harvester trading safety and product priority | Detailed LPR accounting formulas |
| 4 | [Legacy Position Reducer Domain Specification](./legacy-position-reducer-domain-specification.md) | LPR behavior contract, accounting, lifecycle and safety invariants | Scenario coverage status |
| 5 | [Legacy Position Reducer Implementation Roadmap](../../archive/plans/legacy-position-reducer-implementation-roadmap.md) | LPR implementation phases and dependencies | Scenario coverage status |
| 6 | **This playbook** | Exact LPR scenario-authoring and implementation method | New trading policy |
| 7 | [Issue #1780](https://github.com/45s/coinzilla/issues/1780) | Live LPR scenario matrix, priority, blockers, current evidence and next action | Generic scenario methodology |
| 8 | [Domain Scenario Testing Methodology](../../../../../docs/testing/DOMAIN_SCENARIO_TESTING.md) | Shared strategy-neutral test-design method | LPR-specific rules or matrices |
| 9 | [Repository Scenario Catalog](../../../../../docs/testing/SCENARIO_CATALOG.md) | Repository-wide behavior navigation and concise evidence mapping | Detailed LPR matrix or behavior authority |
| 10 | [Domain Test Inventory](../../testing/domain-test-inventory.md) and [critical behavior contract](../../testing/critical-behaviors.json) | Supplemental source/test inventory and critical-module ownership | New LPR scenario coverage credit |

### 1.1 Single ownership rules

- The LPR specification owns expected LPR behavior. If it is draft, contradictory, or silent, do not fill the gap with assumptions.
- Issue #1780 owns RS-001 through RS-010, subcase expansion, risk priority, implementation sequence, blockers and evidence.
- The shared methodology owns generic scenario-testing rules. Do not copy it into LPR docs or change it just to add an LPR-specific rule.
- The repository catalog is a navigation layer. Keep its LPR section concise and link to this playbook and #1780.
- The Harvester domain inventory remains a supplemental index of existing source/tests. It is not the new scenario matrix.
- The Harvester roadmap is a short phase/status summary. Do not paste the full issue or this playbook into it.
- The critical-behavior JSON is a separate enforced critical-module/test contract. Do not repurpose it as the scenario registry.
- A test filename, passing test count, line coverage percentage, or existing regression test is never sufficient proof of an LPR matrix row.

### 1.2 Source-of-truth conflict rule

When two sources disagree:

1. Record the exact conflicting statements and source locations.
2. Inspect current implementation and configuration to understand what exists. Implementation is evidence of current behavior, not automatic approval to change the product contract.
3. Mark affected scenarios BLOCKED.
4. Link the discrepancy to #1780 and, when it is a separate production defect, its own issue.
5. Ask for owner resolution only when the conflict cannot be settled by an already approved decision.
6. Do not silently choose the implementation, specification, or whichever statement appears newest.

A scenario agent may document a discrepancy. It may not resolve a trading-policy disagreement by changing production code or rewriting expected outcomes.

## 2. Mission, boundaries and success definition

### 2.1 Mission

Build a new, independently readable LPR scenario suite that proves observable business behavior through realistic sequences, exact financial/accounting assertions, state-transition proofs, and safety outcomes.

For every important LPR behavior, the suite must answer:

- What exact business rule is being proved?
- What initial Portfolio, Position, cycle, order, ownership, custody and reservation facts exist?
- Which real production decision/workflow receives those facts?
- Which ordered event or action occurs?
- What exact decision, quantities, money, accounting projections, lifecycle state and side effects must result?
- What must never happen?
- Which boundary, duplicate, conflict, reorder, partial, unknown and failure variants have been proved?
- Which exact named test proves each claim?
- On which exact commit and CI run was that test verified?

### 2.2 Explicit non-goals

This initiative does not authorize:

- Changing LPR trading policy, configuration defaults, strategy activation or runtime behavior merely to make a scenario pass.
- Changing CG/Conservative behavior.
- Reusing or crediting existing LPR unit, workflow, runtime, operator or integration tests as scenario coverage.
- Rewriting existing tests into a new framework before the new scenario design is understood.
- Implementing a second Portfolio, Position, Fill, OrderRegistry, accounting engine, exchange-filter engine or LPR state machine inside test helpers.
- Broker/API calls, order placement/cancellation, credential use, exchange sessions, TESTNET/LIVE experiments, or exchange-state changes.
- Restart/replay support, standalone final-residual liquidation, advanced pause/disable/abandon/resume lifecycle flows, or third-asset commission valuation without an independently approved contract and source.
- Inventing automatic STOP clearing, weakening the evidence-backed administrator resolution contract, SELL retry/replacement, post-fill recovery, continuation after terminal CANCELED/EXPIRED outcomes with prior partial fills, dust treatment or new-cycle behavior.
- Building a generic test framework for all strategies inside this LPR-specific task.

### 2.3 What counts as success

The suite is successful when the matrix is complete and every supported, unblocked requirement has scenario evidence at the correct layer. A row is VERIFIED only when all required subcases are proven, assertions are independently reviewed, the exact named tests pass, the commit SHA and CI evidence are recorded, and the tests are merged to develop.

A PARTIAL row stays PARTIAL even if every currently written test passes. A BLOCKED or UNSUPPORTED row is an honest outcome, not a test failure to work around.

## LPR test-layer placement — mandatory

Keep the three test layers separate; do not turn every assertion into a business scenario.

1. **Unit tests:** every production module/function under `src/strategies/legacy-position-reducer` has its focused `.test.js` beside the source module. Cover exported behavior and meaningful validation/error branches. These tests do not count as scenario evidence.
2. **Business scenarios (HSR):** canonical scenario definitions, scenario-only fixtures/oracles, and their `execution.test.js` files live only under `apps/harvester/test/scenarios/legacy-position-reducer/<business-case>/<case>/`. Each case contains `scenario.js` and `execution.test.js`; the execution test must invoke that exact canonical definition through HSR. HSR must execute the real production domain/application path (including `startHarvester()` where the business behavior crosses runtime composition). Do not keep a parallel scenario catalogue or expected-value copy in another test directory.
3. **Application integration tests:** focused tests of cross-module wiring, persistence adapters, event adapters, or runtime composition that are not independently meaningful business scenarios belong under `apps/harvester/test/application/legacy-position-reducer/`. Use production composition and deterministic offline ports. If the test represents an LPR business sequence or must contribute to #1780 scenario evidence, it is not an ordinary integration test: define it in `test/scenarios` and execute it through HSR instead.

Never place LPR scenario definitions in `test/application`, bootstrap tests, or runner infrastructure. Never move ordinary unit tests into the scenario inventory to inflate scenario counts. No LIVE/TESTNET broker mutations or credentials are permitted in any default test layer.

### Production-runtime SELL scenarios — P0

Behavioral runtime scenarios MUST use deterministic, test-owned strategy fixtures. They must not import `legacyPositionReducerPairs`, derive inputs from the operator market map, or pin the current operator market selection. The existing `PRODUCTION-CONFIG` scenario identifiers are retained as stable test identities; they no longer mean that operator values are loaded. The runtime cases exercise ARBUSDT, ADAUSDT and LINEAUSDT as independent market/precision fixtures:

- `RS-RUNTIME-ARB-PRODUCTION-CONFIG-SELL-001`
- `RS-RUNTIME-ADA-PRODUCTION-CONFIG-SELL-001`
- `RS-RUNTIME-LINEA-PRODUCTION-CONFIG-SELL-001`

- `RS-RUNTIME-SELL-INTENT-PERSISTENCE-FAILURE-001`
- `RS-RUNTIME-SELL-INTENT-VALIDATION-FAILURE-001`

The P0 intent-persistence HSR case injects a transient `DURABLE_FACTS_APPEND_FAILED` explicitly marked `retrySafe: true`. The LPR submitter must still stop before SELL-cycle reservation and broker placement, latch the run-local account STOP, and expose a `REASON: ` explanation containing the actual persistence failure. Its oracle proves exactly one intent append attempt, zero automatic retries, zero broker calls, no SELL reservation, durable STOP evidence, BUY admission blocked, and the independent recovery SELL gate available after STOP acknowledgement. A separate unit/integration regression injects a native `TypeError` from the append boundary and proves it remains **PERSISTENCE**, preserves the original error as `cause`, and is never classified by `instanceof TypeError`. This is production-application behavior evidence using a run-local simulated store; it does not claim filesystem durability or cross-process replay acceptance.
The paired P0 ownership-validation case injects a valid-but-wrong Conservative strategy identity into an LPR recovery SELL. It proves that the canonical Conservative validator rejects the foreign LPR cycle identity before any durable intent append, reservation or broker call; the rejection is classified as deterministic validation, is attempted once without retry, and latches STOP with a human-readable `REASON: ` containing the ownership defect.Scenario inputs read strategy-policy values from the test-owned fixtures in `scenarios/runtime-factory.js` and token precision from `token-specification.json`. Expected BUY commissions, net recovery quantities, legacy slices, and SELL quantities are derived from those fixture inputs at runtime. Changing an operator's `sellQuantity`, `orderQuantity`, investment, legacy basis, fees, or configured market list must not require changes to these behavioral scenarios.

The production runtime scenarios derive expected BUY limit prices from the fixture price step and market tick, and derive expected SELL profitability floors from recovery cost, historical legacy basis, fixture minimum profit, quote fees, eligible legacy quantity and market tick. They assert those independently calculated prices alongside fixture-derived quantities and canonical BUY commission facts, one SELL submission from the confirmed BUY-fill event, durable intent/outcome identity, registered Position/cycle ownership, no STOP, and no duplicate/repricing after a later market tick. The independent RS-005-016 simple-cycle financial oracle separately verifies the combined recovery/legacy profitability floor and the production planner's rounded resting SELL price.

A single generic configuration-contract test may import the actual operator map. It iterates every configured pair dynamically and checks only generic value types/invariants and supported market metadata. It must not pin specific market names or current operator values.

Tick/step/minimum TradingRules are deterministic offline fixture inputs, not a claim that the fixture is a live exchange-info snapshot. All cases use the production-Harvester execution contract and `startHarvester()`; no real exchange broker or account is contacted.

These cases remain PARTIAL while the wider family and durable production-state acceptance requirements remain incomplete. A passing case or CI run does not mark the whole RS-005/LPR-RUNTIME family VERIFIED.

## 3. Repository map: current files and planned files

### 3.1 Existing production source tree

This is the source ownership map at the initial audit checkpoint. Re-check the current tree before implementation; source ownership can move.

~~~text
apps/harvester/
├── config/
│   └── strategies/
│       └── legacy-position-reducer.js
├── legacy-position-reducer.js
└── src/
    ├── domain/
    │   ├── app-config.js
    │   └── strategies/
    │       └── legacy-position-reducer/
    │           ├── calculate-profitability.js
    │           ├── calculate-sell-plan.js
    │           ├── cycle-state.js
    │           ├── evaluate-buy-decision.js
    │           ├── evaluate-sell-decision.js
    │           ├── legacy-accounting-state.js
    │           ├── legacy-position.js
    │           ├── legacy-spot-allocation.js
    │           ├── lifecycle-decision.js
    │           ├── lifecycle-state.js
    │           ├── mixed-sell-fill-accounting.js
    │           ├── mixed-sell-fill-allocation.js
    │           ├── mixed-sell-fill-reconciliation.js
    │           ├── legacy-position-reducer-accounting-error.js
    │           └── stop-decision.js
    └── use-cases/
        ├── create-legacy-position-reducer-accounting-workflow.js
        ├── create-legacy-position-reducer-action-authorizer.js
        ├── create-legacy-position-reducer-order-submitter.js
        ├── create-legacy-position-reducer-runtime-evaluator.js
        ├── create-legacy-position-reducer-stop-workflow.js
        ├── create-legacy-position-reducer-transition-evaluator.js
        ├── record-legacy-position-reducer-mixed-sell-reconciled.js
        ├── legacy-position-reducer-order-callbacks.js
        ├── legacy-position-reducer-submission-ownership.js
        └── resolve-legacy-position-reducer-stop.js
~~~

This is a responsibility map, not a promise that every listed module must be imported by every scenario. Follow dependency direction and use the smallest real production composition that proves the business claim.

### 3.1.1 Existing production-file responsibilities

This table describes the current develop implementation at the audit checkpoint. It is a source map, not a requirement to import every module into every scenario. Tests should exercise the narrowest public production boundary that proves the business claim.

| Existing file | Responsibility and scenario boundary |
| --- | --- |
| apps/harvester/src/domain/app-config.js | Validates application configuration, selects pairs for the resolved trading environment and resolves runtime configuration. It does not own LPR profitability or inventory policy. |
| apps/harvester/src/strategies/legacy-position-reducer/domain/calculate-profitability.js | Calculates recovery and combined-cycle eligibility plus separately reported legacy allocation P&L from supplied exact values. |
| apps/harvester/src/strategies/legacy-position-reducer/domain/calculate-sell-plan.js | Plans the additive recovery-plus-legacy SELL, eligible legacy slice, fee gross-up, quantity allocation and minimum price using exact decimal arithmetic. |
| apps/harvester/src/strategies/legacy-position-reducer/domain/cycle-state.js | Owns immutable cycle identity, one SELL identity per cycle, unknown submission state, terminal reconciliation outcome and next-cycle preconditions. |
| apps/harvester/src/strategies/legacy-position-reducer/domain/evaluate-buy-decision.js | Pure LPR BUY eligibility and intent planning using configured tranche quantity, cadence/reference price and market precision. |
| apps/harvester/src/strategies/legacy-position-reducer/domain/evaluate-sell-decision.js | Pure pre-submission SELL policy: fee/order-type selection, filter validation, planned order and fail-closed STOP outcome. It does not submit or retry. |
| apps/harvester/src/strategies/legacy-position-reducer/domain/legacy-accounting-state.js | Creates/reads the legacy-position map and derives additional tracked quote cash flow/base quantity from verified account and Portfolio state. |
| apps/harvester/src/strategies/legacy-position-reducer/domain/legacy-position.js | Creates fixed original legacy basis, caps each cycle's legacy slice at the remaining quantity and records reconciled legacy sales without rewriting original average cost. |
| apps/harvester/src/strategies/legacy-position-reducer/domain/legacy-spot-allocation.js | Derives verified additional Spot custody by subtracting aggregate Portfolio base quantity from authoritative Spot totals and capping by authorized legacy remainder. |
| apps/harvester/src/strategies/legacy-position-reducer/domain/lifecycle-decision.js | Defines pure per-order lifecycle outcomes/transitions, including WAIT/RECONCILE behavior and the one-order lifecycle rules. |
| apps/harvester/src/strategies/legacy-position-reducer/domain/lifecycle-state.js | Composes cycle lifecycle state with sticky STOP state for unknown sole-SELL outcomes and guarded next-cycle transitions. |
| apps/harvester/src/strategies/legacy-position-reducer/domain/mixed-sell-fill-accounting.js | Applies a fully reconciled canonical mixed SELL to both recovery Portfolio and legacy projections atomically; no input snapshot is mutated on failure. |
| apps/harvester/src/strategies/legacy-position-reducer/domain/mixed-sell-fill-allocation.js | Binds one canonical Fill to registered LPR order ownership and splits gross base quantity, quote proceeds and commission facts between recovery and legacy. |
| apps/harvester/src/strategies/legacy-position-reducer/domain/mixed-sell-fill-reconciliation.js | Stages canonical Fill allocations, detects duplicate/conflicting identities, validates terminal order/history completeness and produces reconciled allocation evidence. |
| apps/harvester/src/strategies/legacy-position-reducer/domain/legacy-position-reducer-accounting-error.js | Defines typed LPR accounting errors for domain/application failure boundaries. |
| apps/harvester/src/strategies/legacy-position-reducer/domain/stop-decision.js | Defines sticky STOP decisions/state/gating and the evidence-backed administrator resolution preconditions. STOP blocks new BUY spending, not an otherwise valid recovery SELL. |
| apps/harvester/src/use-cases/create-legacy-position-reducer-accounting-workflow.js | Coordinates LPR BUY accounting and terminal mixed-SELL accounting across shared Portfolio, legacy accounting, order registry and cycle snapshots. |
| apps/harvester/src/use-cases/create-legacy-position-reducer-action-authorizer.js | Authorizes LPR actions against shared account-wide quote/base commitments, LPR budget, recovery inventory and verified unreserved legacy Spot. |
| apps/harvester/src/use-cases/create-legacy-position-reducer-order-submitter.js | Coordinates durable submission intent, broker submission, acknowledgement and unknown/unresolved submission outcomes for LPR-owned orders. |
| apps/harvester/src/use-cases/create-legacy-position-reducer-runtime-evaluator.js | Composes LPR runtime readiness, market state, STOP and strategy evaluation at the runtime boundary. |
| apps/harvester/src/use-cases/create-legacy-position-reducer-stop-workflow.js | Restores and persists the durable LPR STOP blocker/state used by runtime safety gates. |
| apps/harvester/src/use-cases/create-legacy-position-reducer-transition-evaluator.js | Composes pure LPR BUY/SELL policies with the real accounting-workflow snapshot and decides whether to continue a BUY tranche or submit the sole SELL. |
| apps/harvester/src/use-cases/record-legacy-position-reducer-mixed-sell-reconciled.js | Persists the durable terminal mixed-SELL completion fact only after both accounting projections and profitability outcome are verified; controls reservation-release boundary. |
| apps/harvester/src/use-cases/legacy-position-reducer-order-callbacks.js | Supplies LPR-owned pending, acknowledgement, submission-failure/deferred and execution callbacks to the shared submitter/event workflow. |
| apps/harvester/src/use-cases/legacy-position-reducer-submission-ownership.js | Re-exports the shared domain validator for immutable LPR submission ownership; do not duplicate ownership validation in scenario helpers. |
| apps/harvester/src/use-cases/resolve-legacy-position-reducer-stop.js | Implements the evidence-backed durable administrator resolution use case. The operator facade must expose it only through its existing trusted-operator authorization boundary. |

Shared collaborators live outside the LPR-specific tree: shared Portfolio/Position accounting, canonical Fill/Order identity and OrderRegistry, account snapshots and commitment allocation, the serialized Trading Engine, market TradingRules, Journal and Operational State Store. Inspect their actual consumers and imports before adding a fake port or duplicate abstraction.

### 3.2 Existing scenario test tree

PR #1793 is merged. These four files are the initial new scenario-evidence slice:

~~~text
apps/harvester/test/
└── scenarios/
    ├── legacy-position-reducer-cycle-lifecycle.scenario.test.js
    ├── legacy-position-reducer-mixed-sell-accounting.scenario.test.js
    ├── legacy-position-reducer-profitability.scenario.test.js
    └── legacy-position-reducer-sell-planner.scenario.test.js
~~~

PR #1823 adds five nested scenario files:

- `legacy-position-reducer/registry-and-runner.scenario.test.js` — registry and runner contract tests.
- `legacy-position-reducer/authorization-custody.scenario.test.js` — RS-001 authorization/custody.
- `legacy-position-reducer/buy-accounting.scenario.test.js` — RS-002 BUY accounting.
- `legacy-position-reducer/mixed-sell-planning.scenario.test.js` — RS-003-001…008 planner/custody/reservation and Fill-allocation cases, plus RS-003-009-A (tiny exponent-notation quantity/price-step boundary) and RS-003-009-B (post-snapshot CG SELL commitment), both TEST-MAPPED. The exponent case exercises the exact shared decimal parser and planner; it does not claim full exchange-filter coverage. RS-003-010-A additionally maps a real supported MIN_NOTIONAL violation through the production SELL evaluator and asserts BLOCK, sticky STOP and no order intent. RS-003-011-A maps missing required MIN_NOTIONAL metadata to the same fail-closed result; these are narrow filter cases, not full exchange-filter verification.
- `legacy-position-reducer/mixed-sell-fill-allocation.scenario.test.js` — RS-003-008 exact canonical SELL Fill recovery/legacy split and base, quote-proceeds and quote-commission conservation.

**Exact named-test mapping is mandatory.** A scenario's `test.file` and `test.title` (and every subcase mapping) must point to a real test declaration in the current tree. Path existence alone is insufficient. The registry-and-runner test suite checks every mapping by reading the referenced file and requiring either the exact literal title or an explicit `test(scenario.test.title)` registration that consumes scenario-owned title records. When tests move or are renamed, update the scenario registry in the same change; never leave a plausible but nonexistent title in a `TEST-MAPPED` record.

All five files must be listed in `apps/harvester/package.json` `config.targetedTestFiles`. A targeted-test pass is valid only when its log shows these files were executed.

These files prove only the assertions documented in #1780 and the repository catalog. Their presence does not make the framework complete and does not make RS-001/002/008 covered. Do not rename or move them merely to match a proposed future tree.

### 3.3 Planned scenario framework tree

The following is the target structure for the first framework PR and later family expansion. It is test-only. Keep existing flat scenario files until a separately justified migration is accepted.

~~~text
apps/harvester/test/scenarios/
├── legacy-position-reducer/                         # New LPR framework
│   ├── registry/
│   │   ├── index.js                         # Stable scenario registry export
│   │   ├── define-scenario.js               # Scenario record validation/factory
│   │   ├── validate-registry.js              # IDs, references, schema and completeness
│   │   ├── config-fields.js                  # LPR config field inventory
│   │   ├── domain-rules.js                   # Stable LPR rule identifiers
│   │   ├── decisions.js                      # Decision/outcome identifiers
│   │   ├── states.js                         # Actual LPR cycle-state identifiers
│   │   ├── transitions.js                    # Valid transition inventory
│   │   └── invariants.js                     # Stable invariant identifiers
│   ├── scenarios/
│   │   ├── authorization-custody.js          # RS-001
│   │   ├── buy-accounting.js                 # RS-002
│   │   ├── mixed-sell-planning.js             # RS-003
│   │   ├── profitability.js                   # RS-004
│   │   ├── sell-lifecycle.js                  # RS-005
│   │   ├── mixed-sell-accounting.js           # RS-006
│   │   ├── unknown-outcomes.js                # RS-007
│   │   ├── shared-account-concurrency.js      # RS-008
│   │   ├── stop-and-failures.js               # RS-009, only after resolution
│   │   └── deferred-capabilities.js           # RS-010 disposition records only
│   ├── runners/
│   │   ├── run-domain-scenario.js              # Real domain components, no broker
│   │   ├── run-application-scenario.js         # Real use cases, fake external ports
│   │   └── execute-scenario-steps.js           # Thin ordered step dispatcher
│   ├── support/
│   │   ├── create-rs-market-fixture.js          # Explicit canonical domain setup
│   │   ├── create-offline-broker.js             # Controlled broker port
│   │   ├── create-deterministic-store.js        # Controlled persistence port
│   │   ├── controlled-event-delivery.js         # REST/stream ordering and duplicates
│   │   ├── failure-injection.js                 # Named boundary failures
│   │   └── financial-oracles.js                 # Independent test-only arithmetic
│   ├── reports/
│   │   ├── parse-test-results.js                # Actual test-run evidence
│   │   └── generate-coverage-report.js          # Registry + execution + review status
│   ├── registry-and-runner.scenario.test.js    # PR 1 / RS-004-011
│   ├── authorization-custody.scenario.test.js  # PR 2 / RS-001
│   ├── buy-accounting.scenario.test.js         # PR 2 / RS-002
│   ├── mixed-sell-planning.scenario.test.js    # PR 3 / RS-003
│   ├── profitability.scenario.test.js          # PR 3 / RS-004
│   ├── sell-lifecycle.scenario.test.js          # PR 4 / RS-005
│   ├── unknown-outcomes.scenario.test.js        # PR 4 / RS-007
│   ├── mixed-sell-accounting.scenario.test.js   # PR 5 / RS-006
│   ├── shared-account-concurrency.scenario.test.js # PR 6 / RS-008
│   └── stop-and-failures.scenario.test.js       # PR 7 / RS-009, after owner decision
├── legacy-position-reducer-cycle-lifecycle.scenario.test.js
├── legacy-position-reducer-mixed-sell-accounting.scenario.test.js
├── legacy-position-reducer-profitability.scenario.test.js
└── legacy-position-reducer-sell-planner.scenario.test.js
~~~

Introduce this tree incrementally. PR 1 must not create empty directories or speculative abstractions for all future phases. Create only the registry/schema/validator/runner pieces required by the first registered scenario. Add each family module when its first scenario is implemented.

### 3.4 Documentation and issue tree

~~~text
apps/harvester/
├── AGENTS.md
├── ROADMAP.md                              # Short phase summary and next action
└── docs/
    └── domain/
        ├── README.md                       # Domain docs index
        ├── legacy-position-reducer-domain-specification.md
        ├── legacy-position-reducer-implementation-roadmap.md
        ├── legacy-position-reducer-scenario-testing.md  # This playbook
        └── DOMAIN_TEST_INVENTORY.md        # Supplemental existing-test inventory

docs/testing/
├── DOMAIN_SCENARIO_TESTING.md              # Shared strategy-neutral method
└── SCENARIO_CATALOG.md                     # Repository-wide scenario navigation

GitHub:
├── #1779  Shared scenario methodology (completed dependency)
├── #1780  LPR scenario matrix, priorities, blockers and evidence (primary owner)
├── #1783  Repository-wide scenario catalog (cross-domain index)
└── #1809  Production workflow-to-SELL-evaluator cycle-state defect
~~~

## 4. LPR domain model that scenarios must preserve

Read the corresponding sections in the canonical LPR specification before writing an assertion. The summaries below are guardrails, not replacements for that specification.

### 4.1 Inventory is not one number

Keep these concepts distinct in every fixture and assertion:

| Concept | Meaning | Scenario mistake to avoid |
| --- | --- | --- |
| Recovery inventory | Net base quantity acquired from canonical BUY fills owned by the current LPR cycle/Position | Using requested BUY quantity or gross base before base commission |
| Recovery cost | Actual quote cost attributed to confirmed recovery BUY fills, including supported actual fee treatment | Recalculating from a current market price |
| Legacy basis | Operator-declared historical investment and original quantity | Treating configuration as a synthetic Portfolio fill |
| Legacy remaining quantity | Authorized legacy quantity remaining after completed cycles | Resetting it to original configured amount every cycle |
| Verified Spot custody | Authoritative Spot `Balance.total` attributable to authorized legacy inventory after subtracting aggregate Portfolio base custody; this proves custody, not free-to-trade quantity | Treating wallet total, EARN or off-Spot quantity as sellable; treating total Spot custody as immediately spendable |
| Account reservation | Inventory/quote committed by active account orders and strategies | Counting a reservation twice or ignoring another strategy's reservation |
| Canonical Portfolio | Actual confirmed account accounting with strategy-owned Positions | Creating a parallel test Portfolio implementation |

Historical basis/provenance and current custody are independent facts. A transfer between Spot and EARN changes custody/availability; it does not rewrite historical acquisition basis.

**Do not collapse custody verification and spendable-balance allocation into one subtraction.** The current production flow has two distinct stages:

1. `calculateVerifiedLegacySpotAllocation()` uses the authoritative Spot `Balance.total.amount`, subtracts aggregate base quantity already represented by every shared Portfolio Position for that asset, and caps the additional quantity at authorized remaining legacy quantity. This produces an additional tracked Spot-custody allocation outside Portfolio; it does not prove that all of that quantity is free or unreserved.
2. The shared account allocator obtains the account snapshot's free base/quote balances and compares current Portfolio, additional tracked inventory, and account-wide active-order commitments with the corresponding snapshot baselines. It applies only post-snapshot deltas. Pair-owned active inventory/SELL commitments are evaluated separately from account-wide commitments. This prevents historical locks/commitments already reflected in the snapshot free balance from being subtracted a second time, while still accounting for new commitments created after the snapshot.

Relevant production boundaries:

- `apps/harvester/src/strategies/legacy-position-reducer/domain/legacy-spot-allocation.js` — total Spot custody minus aggregate Portfolio base, capped by authorized legacy remainder.
- `apps/harvester/src/use-cases/strategy-account-balance-context.js` — reads snapshot free balances and computes account-wide active BUY/SELL commitments.
- `apps/harvester/src/domain/orders/allocate-order-commitments.js` — applies snapshot-relative Portfolio/additional-inventory/commitment deltas and enforces remaining account and pair capacity.
- `apps/harvester/src/use-cases/create-legacy-position-reducer-action-authorizer.js` — supplies LPR-owned active orders and the recovery-plus-verified-legacy candidate to the shared allocator.

**Never subtract `Balance.locked`, the same active-order commitment, or the same Portfolio quantity twice.** Do not replace the snapshot-relative allocator with a naive formula such as `Balance.total - Portfolio - all active orders`; the actual account-free-balance and baseline contract is more specific. Scenarios must assert both the custody result and the final executable/deferred allocation when testing these boundaries.

### 4.2 Additive legacy SELL quantity

`sellQuantity` is the configured additional legacy base quantity for a cycle. The conceptual quantity is:

~~~text
SELL base target = actual net recovery base quantity
                 + eligible legacy base quantity
~~~

The original legacy average cost is fixed:

~~~text
original legacy average cost = legacyPosition.invested
                             / legacyPosition.quantity
~~~

The supported legacy-basis configuration has exactly these source values: `legacyPosition.invested` (original quote investment) and `legacyPosition.quantity` (original base quantity). Average cost is a derived value, not a separately configured input: `invested / quantity`. Do not add, accept, validate, or invent an `averageCost` configuration field or a contradictory-average-cost scenario. RS-001-003 therefore covers invalid/missing invested and quantity values only; its eight A–H subcases are the complete input-validation set for this contract.

Do not recompute that average after a legacy disposal. After a cycle has successfully completed, decrement remaining logical legacy quantity exactly once by the legacy base quantity actually disposed (normally one configured `sellQuantity` lot; use the smaller remaining amount only under the approved smaller-remainder rule). Do not decrement on SELL planning, order submission, partial-fill delivery, an unconfirmed terminal state, or duplicate replay. The decrement is committed only after complete terminal fill/commission reconciliation and the atomic recovery/legacy accounting transition succeeds.

The configured `investment` is the recovery-tranche BUY budget. It is separate from `legacyPosition.invested`, which is the original historical quote cost used to establish legacy basis.

Eligible legacy quantity is bounded by authorized remaining legacy quantity, verified Spot availability and unreserved account inventory. The configured value is not the total SELL quantity and not a maximum cap on recovery inventory.

Specification illustration only:

~~~text
Recovery = 400 DOGE
Legacy slice = 1 DOGE
Conceptual combined quantity = 401 DOGE
~~~

This illustration proves additive semantics only. It does not define DOGE price, commission, market filters or operator defaults.

### 4.3 Exact LPR cycle states

The current domain module `cycle-state.js` defines these states:

| State | Meaning |
| --- | --- |
| `ACCUMULATING` | Cycle may accumulate eligible BUY tranches; no SELL identity is recorded |
| `SELL_SUBMITTED` | The cycle's sole SELL identity is recorded |
| `RECONCILIATION_REQUIRED` | Submitted SELL outcome is unknown/incomplete and requires authoritative reconciliation |
| `UNRESOLVED` | Terminal facts exist, but the cycle did not satisfy all closure conditions |
| `CLOSED` | Sole SELL is fully reconciled and all required profitability/accounting conditions passed |

Do not add a state because a test sequence would be easier to express. Re-read the current state factory and validator; state objects include invariants, not just a status string.

At the audited source checkpoint, an accumulating state requires:

~~~js
{
  cycleId,
  positionId,
  status: "ACCUMULATING",
  sellOrderIdentity: null,
  terminalOrderStatus: null,
  terminalReconciled: false,
  profitabilityEligible: null,
}
~~~

This exact shape is a source observation. The canonical factory remains the preferred fixture builder; do not hand-construct a second state model.

### 4.4 One SELL lifecycle

- One recovery cycle may submit only one SELL order lifecycle.
- Repeated evaluation cannot create a second SELL.
- An unknown submission keeps the original client identity and reservation; reconciliation is not permission to resubmit.
- `PARTIALLY_FILLED` is a nonterminal order status, not a terminal outcome. Its canonical fills are staged, the sole SELL remains active, and the reservation remains held while the order is still open; do not close the cycle or latch global STOP solely because of this nonterminal status.
- A terminal `CANCELED` or `EXPIRED` order may contain prior partial fills. Reconcile the complete canonical fill set and commissions before applying the approved terminal outcome; the cycle remains UNRESOLVED. A global STOP latched for the outcome blocks additional BUY spending only. `REJECTED` and other terminal outcomes likewise do not authorize a replacement SELL or a new BUY cycle.
- A cycle closes only after a fully reconciled FILLED SELL, successful accounting/commitment handling and all applicable profitability gates.
- A later cycle is distinct and requires an eligible CLOSED prior cycle under the approved contract.
- Reaching the LPR recovery investment limit blocks new BUYs only. An already-open recovery SELL remains live and untouched: do not cancel, replace or reprice it because the BUY budget is exhausted. Continue canonical fill/order reconciliation until its terminal outcome is known before considering another cycle.
- Do not import Conservative SELL replacement/cancellation behavior.

### 4.5 Profitability has two eligibility gates

Recovery net profit and combined-cycle net profit must each meet pair-level `minProfit`. Legacy allocation P&L is calculated and reported against its fixed historical basis, but it is not a separate eligibility gate. A legacy allocation loss is allowed when both required gates pass; legacy profit cannot subsidize a recovery shortfall.

A test must assert recovery profit, legacy allocation P&L, combined-cycle profit and the final eligibility decision. Do not assert only a combined total or a boolean, and never scale the legacy slice's independent break-even amount across the mixed SELL quantity.

### 4.6 Actual fills are accounting authority

An order intent, broker acknowledgement, requested quantity, price quote, cancellation request or operator authorization is not an execution. Only canonical confirmed fills change actual holdings. Identical canonical replay is idempotent; conflicting facts under an existing identity must be rejected without partial mutation.

### 4.7 Global safety and reconciliation

**Account-scoped admission precedence:** an active `scope: ACCOUNT` safety blocker is a stronger shared-engine gate than market-level strategy-pause or volatility exceptions. It blocks every BUY/SELL submission across strategies, markets, sides and purposes, including the Legacy Position Reducer recovery-SELL exception. Existing-order reconciliation and confirmed-fill accounting remain non-trading work and continue under their own safety contracts. See [TRADING_FIRST.md](../../operations/trading-first.md) and [ADR-0008](../../architecture/decisions/0008-strategy-safety-pause-cancels-owned-buys.md).

The LPR contract requires unexpected, missing, contradictory or unsupported conditions to fail closed. Already-submitted orders and confirmed fills still require reconciliation/accounting; STOP is not permission to abandon them.

The owner resolved the STOP contract on 2026-11-24: STOP blocks additional BUY investment only; otherwise-valid recovery SELLs and reconciliation continue; an authorized administrator may clear STOP only after the cause is fixed, reconciliation/accounting evidence is complete, and the resolution fact is durable. See section 13.

## 5. Configuration inventory and change impact

The audited strategy-level configuration is:

| Level | Field | Scenario impact |
| --- | --- | --- |
| Strategy | `enabled` | Strategy activation/default contract |
| Strategy | `pairs` | Configured market set |
| Pair | `enabled` | Market eligibility |
| Pair | `tradingEnvironment` | TESTNET/LIVE market selection |
| Pair | `enableVolatilityProtection` | Market safety eligibility |
| Pair | `externalOrdersPolicy` | Optional external-order disposition |
| Pair | `orderQuantity` | Recovery BUY tranche |
| Pair | `investment` | Per-pair recovery BUY budget |
| Pair | `sellQuantity` | Additive legacy SELL slice |
| Pair | `legacyPosition.invested` | Operator-declared historical quote investment |
| Pair | `legacyPosition.quantity` | Operator-declared original base quantity |
| Pair | `minProfit` | Minimum required recovery/combined profit |
| Pair | `priceStepPercent` | Price planning input |
| Pair | `fees.makerRate` | Maker fee reserve |
| Pair | `fees.takerRate` | Taker fee reserve |
| Resolved runtime market metadata (not operator-authored pair fields) | `pricePrecision` | Exchange-derived price precision from token/market metadata |
| Resolved runtime market metadata (not operator-authored pair fields) | `quantityPrecision` | Exchange-derived quantity precision from token/market metadata |

Primary source paths:

- Operator-maintained pair entries: `apps/harvester/legacy-position-reducer.js`.
- Strategy config composition: `apps/harvester/config/strategies/legacy-position-reducer.js`.
- Config validation/resolution: `apps/harvester/src/domain/app-config.js`.
- Exchange-derived precision source: `apps/harvester/token-specification.json`; do not add `pricePrecision` or `quantityPrecision` to operator-maintained LPR pair entries.

External pair entries must use the existing `TRADING_ENVIRONMENTS.BOTH`, `.TESTNET` or `.LIVE` constants and the existing `EXTERNAL_ORDERS_POLICIES.IGNORE` or `.BLOCK` constants; preserve their serialized values. Do not add a second environment/policy vocabulary or create duplicate pair configuration boundaries.

The strategy config currently sets `enabled: true`. This is settled, not an open discrepancy: owner-approved issue [#1713](https://github.com/45s/coinzilla/issues/1713) and merged [PR #1711](https://github.com/45s/coinzilla/pull/1711) approved the enabled-by-default setting, and the canonical LPR specification §15 was corrected to match. Preserve this decision; do not reintroduce a disabled-default blocker or change the default in scenario work. Per-pair `enabled` and `tradingEnvironment` remain authoritative for market-route eligibility. This configuration default does not start Harvester or authorize a TESTNET/LIVE exchange session.

**Volatility is market-owned, not LPR-owned.** This is an implemented shared-market contract, not a planned LPR-specific engine. Current production path (verified after merged [PR #1744](https://github.com/45s/coinzilla/pull/1744), tracked by [#1728](https://github.com/45s/coinzilla/issues/1728)):

- `src/bootstrap/config/resolve-harvester-options.js` builds `marketPairs` from the environment-selected CG pairs plus enabled LPR pairs; when both strategies enable the same market, conflicting explicit `enableVolatilityProtection` values are rejected.
- `src/bootstrap/start-harvester.js` passes the effective `startup.pairs` as `volatilityPairs` to the shared Trading Engine and passes the market-data pair set to candle-history startup.
- `src/use-cases/conservative-trading-engine.js` initializes volatility state from `volatilityPairs` and supplies one common market protection eligibility gate to strategy submissions.
- `src/use-cases/create-candle-history-service.js` creates history/state by market symbol for enabled markets with volatility protection enabled; it does not own CG/LPR strategy inventory.
- `src/use-cases/create-submission-gate.js` applies the same market-volatility blocker to both strategy submission paths, with an explicit `SELL` + `RECOVERY_SELL` exception for volatility only (all other safety gates still apply).
- `src/use-cases/volatility-protection-workflow.js` scopes volatility-triggered cancellation to Harvester-owned BUY orders; it does not cancel SELL orders or external/manual orders.

An enabled LPR-only market therefore receives the same market-level state/gate without a CG execution route. LPR scenarios must prove that the real LPR submission path respects this shared gate, including the approved recovery-SELL exception and disabled-market behavior. They must not calculate volatility, own candle history, create an LPR volatility state machine or duplicate market tests. See [Harvester Volatility Protection](../conservative/volatility-protection.md), [#1728](https://github.com/45s/coinzilla/issues/1728) and [PR #1744](https://github.com/45s/coinzilla/pull/1744). This LPR proof is reserved as `RS-008-017`.

`thirdAssetFeeQuoteValue` is not part of the validated operator pair configuration contract and must never be copied from or added to operator/runtime config. The pure SELL planner keeps this as an optional arithmetic-only input (defaulting to zero when omitted); production evaluation rejects an explicit THIRD fee policy before planning because no authoritative execution-time valuation source is approved. Do not document this as a supported user-configurable field or fabricate its source.

**Change-impact rule:** whenever an LPR configuration field is added, removed, renamed, retyped, defaulted, or changes validation, the implementing agent must update:

1. The configuration field catalog in the scenario registry.
2. Relevant LPR rule/decision links.
3. The scenario matrix and boundary/invalid cases.
4. The repository catalog if observable behavior changes.
5. #1780 and the Harvester roadmap.
6. This playbook only when the scenario-authoring contract or inventory itself changes.

A source diff cannot reliably infer new business meaning. Explicit domain review is mandatory.

## 6. Scenario identity, schema and registry contract

### 6.1 Stable identifiers

Use a stable family ID and stable case ID:

- Family IDs: `RS-001` through `RS-010`.
- Individual case IDs: `RS-001-001`, `RS-001-002`, and so on.
- In §11.1, each numbered required case reserves the matching case ID in that family. For example, RS-004 required case 3 is `RS-004-003`. The IDs remain reserved even while their status is `MISSING`, `BLOCKED` or `UNSUPPORTED`.
- If one numbered case contains multiple independently falsifiable behaviors, retain its parent ID and use letter suffixes such as `RS-003-009-A` and `RS-003-009-B`. Do not hide distinct assertions inside one opaque test.
- Add new cases with the next unused numeric ID in their primary family; never renumber existing cases when inserting or splitting work.
- Never recycle a removed ID for a different behavior.
- A rename of a test title does not change its scenario ID.
- If one case is split, preserve the original ID for the behavior that remains and assign new IDs to genuinely new behaviors; document the mapping.
- Every case belongs to exactly one primary family. It may cover multiple rules/invariants.

### 6.2 Required scenario record

Every executable registry record must contain:

| Field | Required meaning |
| --- | --- |
| `id` | Stable individual scenario ID |
| `family` | RS-001…RS-010 |
| `name` | Plain-English observable business outcome |
| `priority` | P0, P1 or P2 |
| `authority` | Exact specification section and approved decision references |
| `layer` | DOMAIN or APPLICATION; REPLAY only as a deferred disposition |
| `configFields` | Relevant validated LPR configuration field IDs |
| `covers.rules` | Stable domain-rule IDs |
| `covers.decisions` | Stable decision/outcome IDs |
| `covers.states` | Actual lifecycle state IDs |
| `covers.transitions` | Stable transition IDs |
| `covers.invariants` | Stable invariant IDs |
| `given` | Explicit canonical initial business facts |
| `when` | Ordered actions/events with identities |
| `then` | Exact observable outputs and state/accounting effects |
| `mustNot` | Forbidden behavior and side effects |
| `subcases` | Array of stable subcase records; each has its own ID, description, status, exact test mapping and evidence |
| `implementation` | Actual production source ownership paths |
| `test` | Exact test file and named test title |
| `status` | Canonical shared-method status |
| `evidence` | Exact command, SHA, workflow and merge evidence; null until verified |

This is a test-authoring schema, not a production DTO or runtime API.

### 6.3 Canonical JavaScript record shape

The registry uses named exports and plain immutable data. The initial implementation must follow existing Harvester ESM/JSDoc conventions.

~~~js
export const recoveryOnlyProfitabilityScenario = Object.freeze({
  id: "RS-004-001",
  family: "RS-004",
  name: "recovery-only cycle still passes its required profit gates",
  priority: "P0",
  authority: [
    "legacy-position-reducer-domain-specification.md#profitability",
    "issue-1780: scenario matrix D and H",
  ],
  layer: "DOMAIN",
  configFields: [
    "RS_PAIR.minProfit",
    "RS_PAIR.sellQuantity",
  ],
  covers: {
    rules: [
      "RS_PROFIT_RECOVERY_MINIMUM",
      "RS_PROFIT_COMBINED_MINIMUM",
      "RS_LEGACY_EXHAUSTION",
    ],
    decisions: ["RS_SELL_ELIGIBILITY"],
    states: ["ACCUMULATING", "SELL_SUBMITTED", "CLOSED"],
    transitions: [
      "RS_ACCUMULATING_TO_SELL_SUBMITTED",
      "RS_FILLED_RECONCILED_TO_CLOSED",
    ],
    invariants: [
      "RS_NO_CROSS_SUBSIDY",
      "RS_LEGACY_EXHAUSTION_DOES_NOT_DISABLE_RECOVERY",
    ],
  },
  given: {
    cycle: {
      cycleId: "rs-scenario-cycle-001",
      positionId: "rs-scenario-position-001",
      status: "ACCUMULATING",
    },
    sellOrderIdentity: {
      clientOrderId: "rs-scenario-mixed-sell-001",
    },
    recoveryCostBasisQuote: "10",
    recoveryNetQuoteProceeds: "10.01",
    legacyBaseDebit: "0",
    legacyNetQuoteProceeds: "0",
    minProfitQuote: "0.01",
  },
  when: [
    { type: "evaluate-recovery-only-profitability" },
    {
      type: "record-sole-sell-submission",
      identity: "rs-scenario-mixed-sell-001",
    },
    {
      type: "reconcile-filled-sell",
      identity: "rs-scenario-mixed-sell-001",
      reconciliationComplete: true,
    },
  ],
  then: {
    legacyApplicable: false,
    recoveryNetProfitQuote: "0.01",
    recoveryEligible: true,
    combinedNetProfitQuote: "0.01",
    combinedEligible: true,
    overallEligible: true,
    cycleStatus: "CLOSED",
  },
  mustNot: [
    "invent or reuse exhausted legacy quantity",
    "skip recovery or combined profitability after legacy exhaustion",
    "close before complete terminal reconciliation",
  ],
  subcases: [
    {
      id: "RS-004-001-A",
      description: "recovery profit exactly at minProfit",
      status: "TEST-MAPPED",
      test: "recovery-only operation still requires recovery and combined profit after legacy exhaustion",
      evidence: {
        exactHead: "4d59272ea22317b3540d2356082b270328542c7e",
        mergedToDevelop: true,
        mergeCommit: "9902d6a01d675a988a40f0fb2130c3eb477675ef",
        ci: "29 successful checks; read-only Binance TESTNET integration skipped",
        exactCommand: null,
      },
    },
    {
      id: "RS-004-001-B",
      description: "recovery profit one smallest exact unit below minProfit",
      status: "MISSING",
      test: null,
      evidence: null,
    },
    {
      id: "RS-004-001-C",
      description: "recovery profit one smallest exact unit above minProfit",
      status: "MISSING",
      test: null,
      evidence: null,
    },
  ],
  implementation: [
    "apps/harvester/src/strategies/legacy-position-reducer/domain/calculate-profitability.js",
    "apps/harvester/src/strategies/legacy-position-reducer/domain/evaluate-sell-decision.js",
    "apps/harvester/src/strategies/legacy-position-reducer/domain/cycle-state.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer-profitability.scenario.test.js",
    title: "recovery-only operation still requires recovery and combined profit after legacy exhaustion",
  },
  status: "PARTIAL",
  evidence: {
    exactHead: "4d59272ea22317b3540d2356082b270328542c7e",
    mergedToDevelop: true,
    mergeCommit: "9902d6a01d675a988a40f0fb2130c3eb477675ef",
    exactCommand: null,
    note: "The existing exact-threshold case is mapped; adjacent below/above subcases remain missing.",
  },
});
~~~

The example illustrates the schema only. Before implementing it, verify every rule ID, field, source path and test title against the current registry and implementation. Never copy an illustrative record and assume its expected numbers are correct.

### 6.4 Human-readable YAML fixture schema

The issue matrix and catalog may show a compact YAML representation for review. It must mirror the executable record and be labeled illustrative if not linked to an actual registry case.

~~~yaml
scenario:
  id: RS-003-001
  family: RS-003
  priority: P0
  authority:
    - document: legacy-position-reducer-domain-specification.md
      section: sellQuantity is additive
  layer: DOMAIN
  configFields:
    - RS_PAIR.sellQuantity
    - RS_PAIR.legacyPosition.invested
    - RS_PAIR.legacyPosition.quantity
  given:
    cycle:
      cycleId: rs-cycle-001
      positionId: rs-position-001
      status: ACCUMULATING
    recovery:
      netQuantity: "1"
      costQuote: "10"
    legacy:
      authorizedRemainingQuantity: "0.01"
      verifiedSpotUnreservedQuantity: "0.01"
      fixedAverageCostQuotePerBase: "20"
    minProfitQuote: "0.01"
  when:
    - event: evaluate-mixed-sell-plan
  then:
    combinedQuantity: "1.01"
    requiredNetProceedsQuote: "10.21"
    unroundedLimitPriceQuotePerBase: "10.10891089..."
  mustNot:
    - treat sellQuantity as total SELL quantity
    - include off-Spot or reserved legacy quantity
    - apply an independent legacy break-even target to the entire mixed SELL
  subcases:
    - id: RS-003-001-A
      description: configured legacy slice exceeds verified Spot remainder
      status: SPECIFIED
      test: null
      evidence: null
    - id: RS-003-001-B
      description: legacy exhausted and recovery-only operation
      status: SPECIFIED
      test: null
      evidence: null
    - id: RS-003-001-C
      description: exact tick, step and notional boundaries
      status: SPECIFIED
      test: null
      evidence: null
  implementation:
    - apps/harvester/src/strategies/legacy-position-reducer/domain/calculate-sell-plan.js
  test:
    file: NOT MAPPED
    title: NOT MAPPED
  status: SPECIFIED
  evidence: null
~~~

### 6.5 Registry validation rules

The registry validator must fail when:

- An ID is duplicated, malformed, recycled or missing.
- A family ID is not one of RS-001…RS-010.
- A required field is missing or has the wrong shape.
- A status is outside the canonical vocabulary.
- A rule, decision, state, transition, invariant or config-field reference is unknown.
- A scenario claims an implementation path that does not exist.
- A VERIFIED record lacks a test file, named case, exact SHA and required evidence.
- A BLOCKED record has no explanation and explicit unblock condition.
- An UNSUPPORTED record claims executable support or omits its contract reason.
- A test mapping is copied from an existing ordinary LPR regression test and presented as new #1780 scenario evidence.

The validator checks references and structure. It does not prove that assertions are meaningful or that a financial oracle is correct; those require review.

### 6.6 Ordered runner handler contract

The thin ordered step dispatcher may execute only an **own property** explicitly registered in the supplied handler map. Inherited names such as `toString` or `constructor` are not scenario operations and must fail as missing handlers. Do not let JavaScript prototype properties silently satisfy a declared step type.

## 7. Stable rule, decision, state and invariant catalogs

The first registry slice must establish identifiers for real concepts used by scenarios. IDs are stable references, not a new domain implementation.

### 7.1 Configuration field IDs

Use namespaced IDs such as:

- `RS_STRATEGY.enabled`
- `RS_STRATEGY.pairs`
- `RS_PAIR.enabled`
- `RS_PAIR.tradingEnvironment`
- `RS_PAIR.enableVolatilityProtection`
- `RS_PAIR.externalOrdersPolicy`
- `RS_PAIR.orderQuantity`
- `RS_PAIR.investmentLimit`
- `RS_PAIR.sellQuantity`
- `RS_PAIR.legacyPosition.invested`
- `RS_PAIR.legacyPosition.quantity`
- `RS_PAIR.minProfit`
- `RS_PAIR.priceStepPercent`
- `RS_PAIR.fees.makerRate`
- `RS_PAIR.fees.takerRate`
- `RS_MARKET.pricePrecision` (resolved runtime metadata, not an operator pair field)
- `RS_MARKET.quantityPrecision` (resolved runtime metadata, not an operator pair field)

These names describe the current config contract. Update them only after verifying current validator/config source.

### 7.2 Rule IDs

Start with stable rule IDs grouped by concern. A rule ID must have one concise business meaning and a link to its authority.

Examples:

- Authorization/custody: `RS_LEGACY_BASIS_REQUIRED`, `RS_SPOT_CUSTODY_REQUIRED`, `RS_EXTERNAL_INVENTORY_NOT_OWNED`.
- BUY: `RS_BUY_CONFIRMED_FILL_ONLY`, `RS_BUY_NET_BASE_AFTER_FEES`, `RS_BUY_ACTUAL_QUOTE_COST`, `RS_BUY_BUDGET_LIMIT`.
- SELL: `RS_SELL_ADDITIVE_LEGACY_SLICE`, `RS_SELL_VERIFIED_UNRESERVED_QUANTITY`, `RS_SELL_ONE_LIFECYCLE_PER_CYCLE`.
- Profit: `RS_PROFIT_RECOVERY_MINIMUM`, `RS_PROFIT_LEGACY_COST_INCLUDED_IN_COMBINED`, `RS_PROFIT_COMBINED_MINIMUM`, `RS_RECOVERY_MINIMUM_CANNOT_BE_SUBSIDIZED`.
- Accounting: `RS_CANONICAL_FILL_EXACT_ONCE`, `RS_MIXED_ALLOCATION_CONSERVATION`, `RS_DUAL_PROJECTION_ATOMICITY`.
- Safety: `RS_UNKNOWN_OUTCOME_NO_RETRY`, `RS_STOP_BLOCKS_NEW_TRADING`, `RS_RECONCILIATION_CONTINUES`.
- Shared account: `RS_ACCOUNT_BASE_RESERVATION`, `RS_ACCOUNT_QUOTE_RESERVATION`, `RS_STRATEGY_OWNERSHIP_ISOLATION`.

Do not create duplicate rule IDs for the same rule. If the contract changes, update the authority reference and scenario impact.

### 7.3 Decision IDs

At minimum, identify the decisions whose observable outcomes are tested:

- `RS_BUY_ELIGIBILITY`
- `RS_SELL_ELIGIBILITY`
- `RS_SELL_PLAN`
- `RS_ORDER_LIFECYCLE`
- `RS_TERMINAL_RECONCILIATION`
- `RS_STOP_GATE`
- `RS_ACCOUNT_ALLOCATION`

Actual decision outcome strings are the production contract. Current lifecycle outcomes include `SUBMIT`, `WAIT`, `BLOCK` and `RECONCILE`. Verify source enums/constants rather than duplicating strings in multiple registries.

### 7.4 State and transition IDs

Cycle states are the five values listed in section 4.3. Transition IDs should describe actual permitted transitions, not every imagined graph edge. Examples:

- `RS_ACCUMULATING_TO_SELL_SUBMITTED`
- `RS_SELL_SUBMITTED_TO_RECONCILIATION_REQUIRED`
- `RS_SELL_SUBMITTED_TO_UNRESOLVED`
- `RS_RECONCILIATION_REQUIRED_TO_UNRESOLVED`
- `RS_RECONCILED_FILLED_TO_CLOSED`
- `RS_CLOSED_TO_NEXT_ACCUMULATING_CYCLE`

The exact validator/factory is authoritative. For every transition, record:

1. Previous full state.
2. Event identity and facts.
3. Guard/preconditions.
4. Next full state.
5. Portfolio/Position/order/reservation mutation.
6. Accounting delta.
7. Emitted side effects.
8. Duplicate/conflict behavior.
9. Failure atomicity and reconciliation outcome.

A status-only assertion is not transition proof.

### 7.5 Invariant IDs

Start with these invariant categories:

- Stable ownership: strategy, market, Position, cycle, order and fill identities agree.
- No synthetic inventory: config and balances do not create fills.
- Custody conservation: only verified, unreserved Spot is eligible for a Spot SELL.
- Quantity conservation: recovery allocation + legacy allocation equals canonical SELL Fill quantity under approved fee treatment.
- Financial conservation: all actual costs, proceeds and commissions are allocated once.
- Legacy historical cost is included in combined-cycle cost; recovery and combined-cycle gates are mandatory, while legacy P&L is diagnostic and does not independently veto.
- Exact-once: identical canonical events do not mutate accounting twice.
- Conflict rejection: changed facts under a stable identity do not partially mutate state.
- Atomicity: recovery and legacy projections commit together or neither changes.
- One SELL: a cycle cannot acquire a second SELL identity.
- Reservation conservation: commitments cannot exceed account-available quote/base.
- STOP safety: new BUY spending is blocked; otherwise-valid recovery SELLs and permitted reconciliation/accounting continue.
- Cycle closure: only approved fully reconciled outcomes close a cycle.

An invariant ID is not covered by one happy-path test. It needs adversarial cases that could falsify it.

## 8. Test-layer selection and production composition

Follow the shared [Domain Scenario Testing Methodology](../../../../../docs/testing/DOMAIN_SCENARIO_TESTING.md). LPR-specific layer choices are:

### 8.1 DOMAIN scenarios

Use DOMAIN when the claim is a deterministic LPR policy, calculation, allocation, state transition or accounting rule.

- Compose real LPR domain modules.
- Use canonical domain entities/factories for Portfolio, Position, Fill, Order and market metadata.
- Do not create broker mocks for a pure calculation.
- Do not hand-code a fake LPR evaluator or accounting projection.
- Assert exact returned decisions and full relevant state.

Typical real components include:

- `calculate-profitability.js`
- `calculate-sell-plan.js`
- `cycle-state.js`
- `evaluate-buy-decision.js`
- `evaluate-sell-decision.js`
- `legacy-position.js`
- `legacy-spot-allocation.js`
- `mixed-sell-fill-allocation.js`
- `mixed-sell-fill-accounting.js`
- `mixed-sell-fill-reconciliation.js`
- `lifecycle-decision.js`
- `stop-decision.js`

### 8.2 APPLICATION scenarios

Use APPLICATION when the claim depends on orchestration, broker-call count, order identity, durable reservation, REST/stream reconciliation, event ordering, persistence or atomic workflow boundaries.

Compose real use cases and inject deterministic fake external ports:

- `create-legacy-position-reducer-accounting-workflow.js`
- `create-legacy-position-reducer-action-authorizer.js`
- `create-legacy-position-reducer-order-submitter.js`
- `create-legacy-position-reducer-runtime-evaluator.js`
- `create-legacy-position-reducer-stop-workflow.js`
- `create-legacy-position-reducer-transition-evaluator.js`
- `record-legacy-position-reducer-mixed-sell-reconciled.js`
- `resolve-legacy-position-reducer-stop.js` only for behavior permitted by the resolved contract.

A domain test cannot claim that the broker was called once, a reservation is durable, or a persistence barrier was crossed. Those are application-level assertions.

Scenario Runner application-level cases tracked under issue #1836 are maintained separately in `docs/testing/SCENARIO_CATALOG.md`. They exercise production use cases with simulated ports, but they do not count as domain scenario-suite coverage under #1780 and must not promote an LPR family to VERIFIED.

### 8.3 REPLAY scenarios

Full LPR process restart/replay is currently unsupported/deferred. Do not add tests that claim restart restoration works. A test may verify that unsupported LPR replay is rejected or that an existing CG-only replay path does not accidentally restore LPR, but label the exact claim and do not promote it to supported restart coverage.

### 8.4 Test layer decision table

| Business claim | Required layer |
| --- | --- |
| Exact fee-aware SELL proceeds target | DOMAIN, plus APPLICATION no-submit boundary if order submission is claimed |
| Additive recovery + legacy allocation | DOMAIN |
| Actual canonical Fill attribution and accounting | DOMAIN; APPLICATION if event/reconciliation workflow is claimed |
| One SELL identity per cycle | DOMAIN state transition and APPLICATION broker-call/reservation proof |
| Unknown submission cannot retry | APPLICATION |
| REST-first and stream-first duplicate handling | APPLICATION with controlled event delivery |
| Recovery/legacy projections commit together | DOMAIN projection plus APPLICATION durable boundary when persistence is part of the claim |
| CG and LPR cannot over-reserve account base/quote | Real shared allocator, composed in APPLICATION scenario for cross-strategy runtime claims |
| STOP blocks new BUY spending; eligible recovery SELL and reconciliation continue | APPLICATION |
| Process restart restores LPR state | UNSUPPORTED until separately authorized |

## 9. Fixtures, builders and deterministic external ports

### 9.1 Fixture rules

A fixture must expose the business facts a reader needs to understand the scenario. Do not hide key inputs in opaque helper defaults.

Required principles:

- Use exact decimal strings at scenario boundaries.
- Create canonical Portfolio/Position/Fill/Order objects with production factories/constructors.
- Include strategy, market, Position, cycle, order and fill identity wherever the production contract requires them.
- Separate operator legacy basis from verified Spot custody.
- Separate exchange free balance from total wallet/EARN balance.
- Include existing account commitments and reservations when relevant.
- Keep maker/taker fees, fee asset, price, quantity, precision and TradingRules explicit.
- Use fixed IDs and deterministic timestamps.
- Keep fixture defaults neutral; no magic DOGE/ZRO production assumptions.
- Return immutable snapshots or fresh state per scenario; avoid state leaking between cases.
- Do not use the same production helper to calculate both actual and expected financial values.

A builder may reduce mechanical construction. It must not decide whether an order is eligible, calculate expected profitability, allocate inventory, or apply a fill using a parallel implementation.

Follow Harvester's DDD boundary: pure deterministic trading calculations/decisions are domain functions; state-owning classes enforce lifecycle invariants; use cases coordinate workflows through injected ports. Use named exports and the established ESM/JSDoc style; do not add default exports to Harvester domain/config modules. Every assertion must have a detailed failure message, compare named fields rather than opaque tuples, and use plain-English test names that explain the business behavior.

### 9.2 Fixture responsibility

| Builder | May do | Must not do |
| --- | --- | --- |
| Market fixture | Create explicit market symbol, asset metadata, precision and TradingRules | Silently make invalid filters valid |
| Portfolio fixture | Instantiate real Portfolio and strategy-owned Position objects | Reimplement Portfolio accounting |
| Fill fixture | Construct canonical Fill from explicit execution facts | Derive expected profit with production calculation |
| Order fixture | Construct canonical order/ownership identity | Invent accepted order ownership |
| Spot custody fixture | Supply a named authoritative snapshot | Treat wallet total/EARN as free Spot |
| Broker fake | Record calls and return configured outcomes | Decide LPR policy |
| Store fake | Record writes and fail at named boundaries | Simulate durable success without recording it |
| Event controller | Deliver exact events in selected order | Mutate accounting behind production workflow |
| Failure injector | Fail at a named boundary | Skip the production boundary being tested |
| Financial oracle | Independently calculate expected amounts from primitive inputs | Import the production helper under test |

### 9.3 Application fake broker contract

The fake broker must be controllable for at least:

- Accepted order with canonical response.
- Explicit rejection.
- Timeout before acceptance.
- Timeout after broker acceptance but before response.
- Unknown outcome with original client identity.
- Active/open order query.
- Terminal order query.
- Missing order history.
- Partial fill followed by terminal state.
- Duplicate execution event.
- Conflicting execution facts.
- REST and stream delivery in either order.

The fake must expose a call log. Assertions inspect exact call count, symbol, side, quantity, price, client identity and order type as relevant. A test claiming no retry must assert that the second broker submission did not happen.

### 9.4 Persistence fake contract

The persistence fake must record operation order and allow failures at explicit boundaries:

- Before durable order intent.
- After durable intent but before broker call.
- After broker acceptance but before durable acknowledgement.
- Before fill fact append.
- After fill fact append but before projection commit.
- Recovery projection failure.
- Legacy projection failure.
- Before/after reservation release.
- Before/after terminal cycle outcome persistence.

Do not call an in-memory mutation durable. If a scenario claims durable ordering, assert the recorded append/flush/commit boundary and resulting state.

### 9.5 Controlled event delivery

Support explicit sequences such as:

~~~text
REST history -> stream fill -> duplicate REST history
stream fill -> REST history -> duplicate stream fill
partial stream fill -> terminal REST snapshot -> late duplicate stream fill
unknown submit response -> order lookup active -> terminal history
unknown submit response -> order lookup not found
unknown submit response -> lookup failure
~~~

Every event must carry canonical identity and exact facts. Identical duplicates should be no-ops. Conflicting facts must be rejected without partial mutation. Incomplete history must not be treated as a complete terminal result.

## 10. Independent financial oracles

### 10.1 Exact decimal requirements

- Use the repository's established exact decimal primitives for production values and test comparisons.
- Scenario input values must be strings such as `"0.01"`, not JavaScript floating-point literals.
- Do not use `Number`, `parseFloat`, or binary floating-point arithmetic to derive financial expected values.
- Keep units explicit: base quantity, quote amount, price per base, commission amount and commission asset.
- Assert exact serialized decimal results where the boundary exposes canonical decimal strings.
- Independently derive expected results from scenario inputs. Do not call the production planner/profitability helper to calculate the expected value.

### 10.2 Required mixed SELL oracle example

Use this exact input:

| Input | Value |
| --- | ---: |
| Recovery quantity | 1 ZRO |
| Recovery cost | 10.00 USDT |
| Legacy quantity sold this cycle | 0.01 ZRO |
| Fixed legacy average cost | 20.00 USDT/ZRO |
| Legacy cost included this cycle | 0.20 USDT |
| Minimum profit | 0.01 USDT |
| Combined SELL quantity | 1.01 ZRO |

Calculate the recovery and combined-cycle requirements:

~~~text
Recovery requirement = (10.00 + 0.01) * 1.01 / 1
                     = 10.1101 USDT

Legacy historical cost = 0.01 * 20.00
                       = 0.20 USDT
Legacy break-even proceeds are diagnostic only.

Combined requirement = 10.00 + 0.20 + 0.01
                     = 10.21 USDT

Required proceeds    = max(10.1101, 10.21)
                     = 10.21 USDT

Unrounded price      = 10.21 / 1.01
                     = 10.10891089... USDT/ZRO
Tick-rounded price   = 10.11 USDT/ZRO
~~~

The mixed SELL must recover the 10.00 USDT recovery BUY cost, the 0.20 USDT historical cost of only the 0.01 ZRO legacy slice sold this cycle, and 0.01 USDT minimum profit. The legacy break-even diagnostic is only 0.20 USDT for the 0.01 ZRO slice; it must not be scaled across the 1.01 ZRO order.

#### 10.2.1 Exact ADA mixed-inventory regression

The production-planner regression uses the owner-approved inventory/cost example and keeps fee assets explicit:

- Historical legacy inventory: 100 ADA acquired for 100 USDT; fixed average cost is 1 USDT/ADA.
- Recovery BUY: 100 ADA at 0.12 USDT = 12.00 USDT quote cost.
- BUY commission: 0.1% in the quote asset = 0.012 USDT; recovery cost basis is 12.012 USDT while net recovery quantity remains 100 ADA.
- Authorized legacy slice: 0.1 ADA, historical cost 0.10 USDT.
- Mixed SELL quantity: 100.1 ADA.
- Combined net proceeds required: 12.012 + 0.10 + 0.01 = 12.122 USDT.
- Recovery-only target: (12.012 + 0.01) × 100.1 / 100 = 12.034022 USDT. The combined target is higher and therefore controls.
- The legacy break-even diagnostic is 0.10 USDT for the 0.1 ADA slice; it must never be scaled across the full SELL quantity or raise the SELL floor.
- With a 0.1% quote-asset SELL fee reserve, gross proceeds must cover 12.122 / 0.999 = 12.134134134… USDT. Dividing by 100.1 ADA and rounding upward to the 0.0001 tick gives a 0.1213 USDT/ADA limit.

At 0.1213, gross proceeds are 12.14213 USDT and net proceeds after the 0.1% quote fee are 12.12998787 USDT, above the 12.122 USDT requirement. The real startHarvester() HSR scenario must submit this 100.1 ADA SELL from the confirmed BUY-fill event, before a later market tick. The no-fee planner boundary separately proves the exact 12.11 USDT net target and 0.1210 USDT/ADA minimum tick price.
### 10.3 Legacy allocation P&L and recovery gate

| Recovery profit | Legacy allocation profit | Combined profit | Expected |
| ---: | ---: | ---: | --- |
| +0.15 USDT | -0.01 USDT | +0.14 USDT | PASS: recovery and combined gates; legacy loss remains reported |
| -0.005 USDT | +0.10 USDT | +0.095 USDT | FAIL: recovery gate |

A legacy allocation loss is allowed only when recovery and combined-cycle gates both pass. A profitable legacy allocation cannot rescue a recovery allocation below minProfit.

### 10.4 Fee handling

Scenarios must distinguish:

- BUY base-asset commission: reduces net acquired base quantity.
- BUY quote-asset commission: increases actual quote cost.
- SELL base-asset commission: affects base quantity allocation according to the approved accounting contract.
- SELL quote-asset commission: reduces net quote proceeds.
- Third-asset commission: requires authoritative quote valuation; missing/ambiguous valuation must not be treated as zero.
- Multiple commission records and mixed fee assets: aggregate exactly once, with correct ownership and allocation.

Do not hard-code a fee assumption just because a fixture uses it. Label synthetic fixture prices, proceeds and commissions explicitly.

### 10.5 Boundaries

For each applicable monetary/quantity threshold, cover:

- Exactly equal.
- One smallest meaningful exact unit below.
- One smallest meaningful exact unit above.

For exchange rules, use the real TradingRules contract and test tick size, step size, minimum/maximum price, minimum/maximum quantity and minimum/maximum notional as applicable. Assert exact rounded quantity/price and net proceeds, not only whether a plan exists. Include tiny quantities whose decimal serialization may use exponent notation, wrong symbol/base/quote metadata, and UTC timestamp/freshness plus canonical market-readiness boundaries wherever they gate an LPR decision.

### 10.6 Worked fee and accounting oracle examples

These examples are synthetic fixtures designed to make the arithmetic auditable. They are not market recommendations, runtime defaults or approved fee schedules. Expected values are derived below from the stated facts; never call the production planner/accounting/profitability function to calculate the expected result. Use exact decimal strings (or exact rational arithmetic) in the test. Do not convert any input to JavaScript Number.

#### 10.6.1 BUY commission asset changes a different quantity

**Base-asset fee**

~~~text
Canonical BUY Fill:
  gross base quantity = 1.000000 BTC
  gross quote quantity = 10.000000 USDT
  base commission = 0.001000 BTC

Net acquired base = 1.000000 - 0.001000
                  = 0.999000 BTC

Actual quote cost = 10.000000 USDT
~~~

The base fee reduces acquired Position quantity. It does not increase quote spend.

**Quote-asset fee**

~~~text
Canonical BUY Fill:
  gross base quantity = 1.000000 BTC
  gross quote quantity = 10.000000 USDT
  quote commission = 0.010000 USDT

Net acquired base = 1.000000 BTC
Actual quote cost = 10.000000 + 0.010000
                  = 10.010000 USDT
~~~

The quote fee increases the recovery cost basis. Do not subtract it from base quantity.

#### 10.6.2 Partial fills and multiple BUY tranches

One BUY order may produce multiple canonical fills. Apply each Fill once; aggregate confirmed facts, not the requested order quantity.

~~~text
Partial Fill A:
  gross base = 0.400000
  gross quote = 4.000000
  base fee = 0.000400
  net base = 0.399600

Partial Fill B:
  gross base = 0.600000
  gross quote = 6.600000
  base fee = 0.000600
  net base = 0.599400

Order totals:
  gross base = 1.000000
  gross quote = 10.600000
  base fees = 0.001000
  net acquired base = 0.999000
  actual quote cost = 10.600000
~~~

For separate BUY tranches at different prices, retain each canonical Fill's actual cost and fee asset:

~~~text
Tranche A:
  gross base = 1.000000
  gross quote = 10.000000
  base fee = 0.001000
  net base = 0.999000
  quote cost = 10.000000

Tranche B:
  gross base = 2.000000
  gross quote = 24.000000
  quote fee = 0.024000
  net base = 2.000000
  quote cost = 24.024000

Combined:
  gross base = 3.000000
  net base = 2.999000
  gross quote = 34.000000
  actual quote cost = 34.024000
  gross execution VWAP = 34.000000 / 3.000000
  net-base cost per unit = 34.024000 / 2.999000
~~~

The VWAP expression and the net-base cost expression are deliberately different. Do not use gross execution VWAP as a substitute for fee-aware cost per acquired net base. Legacy original invested quote/quantity/average cost is independent and must not be rewritten by these recovery BUY tranches.

#### 10.6.3 One canonical mixed SELL Fill with base and quote commissions

This example demonstrates the exact split implemented for a single canonical Fill. The legacy authorization has 0.010010 ZRO verified and unreserved; the configured per-cycle legacy slice is sellQuantity = 0.010000 ZRO. The extra 0.000010 ZRO covers the base-asset commission. Recovery inventory available is 0.990990 ZRO.

~~~text
Canonical SELL Fill:
  gross base quantity = 1.000000 ZRO
  gross quote proceeds = 21.000000 USDT
  base commission = 0.001000 ZRO
  quote commission = 0.021000 USDT

Gross allocation:
  recovery = 0.990000 ZRO (99% of Fill quantity)
  legacy   = 0.010000 ZRO (1% of Fill quantity)

Base commission split:
  recovery = 0.001000 * 99% = 0.000990 ZRO
  legacy   = 0.001000 - 0.000990 = 0.000010 ZRO

Base debit:
  recovery = 0.990000 + 0.000990 = 0.990990 ZRO
  legacy   = 0.010000 + 0.000010 = 0.010010 ZRO
  total    = 1.001000 ZRO

Gross quote proceeds split:
  recovery = 21.000000 * 99% = 20.790000 USDT
  legacy   = 21.000000 - 20.790000 = 0.210000 USDT

Quote commission split:
  recovery = 0.021000 * 99% = 0.020790 USDT
  legacy   = 0.021000 - 0.020790 = 0.000210 USDT

Net quote proceeds:
  recovery = 20.790000 - 0.020790 = 20.769210 USDT
  legacy   = 0.210000 - 0.000210 = 0.209790 USDT
  total    = 20.979000 USDT
~~~

For this illustrative profitability check, use recovery cost basis 10.000000 USDT, legacy average cost 20.000000 USDT/ZRO, and minProfit = 0.010000 USDT:

~~~text
Legacy cost consumed = 0.010010 * 20.000000
                     = 0.200200 USDT

Recovery net profit = 20.769210 - 10.000000
                    = 10.769210 USDT  (passes 0.010000 minimum)

Legacy net profit   = 0.209790 - 0.200200
                    = 0.009590 USDT   (passes non-loss gate)

Combined net profit = 20.979000 - (10.000000 + 0.200200)
                    = 10.778800 USDT  (passes 0.010000 minimum)
~~~

The accounting assertions are the base debits 0.990990 + 0.010010 = 1.001000 ZRO and net proceeds 20.769210 + 0.209790 = 20.979000 USDT. The original Fill remains the sole execution fact. The allocation metadata does not create synthetic recovery or legacy Fills.

#### 10.6.4 Quote-fee gross-up and exchange tick rounding

Assume the combined-cycle proceeds oracle requires 10.21 USDT net, the quote fee reserve is 0.001 (0.1%), total SELL quantity is 1.01, and the market price tick is 0.01.

~~~text
Gross quote target = 10.21 / (1 - 0.001)
                   = 10.21 / 0.999
                   = 10.220220... USDT

Unrounded minimum price = 10.220220... / 1.01
                         = 10.119030... USDT

Round price UP to 0.01 tick:
  planned price = 10.12 USDT

At 1.01 quantity:
  gross quote proceeds = 1.01 * 10.12
                       = 10.2212 USDT
  quote fee = 10.2212 * 0.001
            = 0.0102212 USDT
  net quote proceeds = 10.2212 - 0.0102212
                     = 10.2109788 USDT
~~~

The rounded plan preserves the required 10.21 USDT net proceeds. The repeating division must use the repository's exact decimal scale/rounding contract; compare the resulting tick-aligned price and net proceeds, not a JavaScript floating-point approximation.

For a base-asset SELL fee, the order quantity must also be grossed up against available base. Example: 1.001000 ZRO available, base fee rate 0.001, and quantity step 0.001 produce a gross order quantity of 1.000 ZRO, base fee 0.001 ZRO, and total base debit 1.001 ZRO. The order quantity alone is not the full base debit.

#### 10.6.5 Exact profitability threshold neighbors

If the quote precision for the scenario supports six decimal places, use this illustrative boundary:

~~~text
recoveryCostBasis = 10.000000 USDT
minProfit = 0.010000 USDT
required recovery net proceeds = 10.010000 USDT

10.009999 -> FAIL (one quote unit below)
10.010000 -> PASS (exact equality)
10.010001 -> PASS (one quote unit above)
~~~

The actual smallest unit must come from the market/quote precision under test. Do not assume six decimal places for every market. Test recovery and combined-cycle eligibility gates independently; separately assert legacy allocation P&L. A passing combined result never repairs a failing recovery gate.

#### 10.6.6 Dust is a post-completion classification, not a filter bypass

Assume a cycle has already reached terminal FILLED, complete reconciliation, atomic accounting commit, released reservations and passed every applicable profitability gate. A residual of 0.020 ZRO at 100 USDT/ZRO is worth 2.00 USDT. If the current MIN_NOTIONAL is 5.00 USDT and quantity/step constraints otherwise pass, this residual may be recorded as retained bonus dust with exact quantity 0.020 ZRO and limiting filter MIN_NOTIONAL. It is permanently excluded from future recovery inventory, legacy inventory, SELL targets and profitability.

The same 0.020 ZRO proposed as a candidate SELL before successful cycle completion is not dust: the candidate violates MIN_NOTIONAL and follows the approved global STOP/filter-failure contract. A residual that remains sellable is not dust and cannot be silently discarded. This example does not authorize standalone final-residual liquidation without a new BUY; that behavior remains unresolved.

### 10.7 Complete end-to-end worked scenarios

Sections 10.2–10.6 provide focused arithmetic oracles. The scenarios below connect those calculations to Portfolio/Position facts, legacy custody, order identity, lifecycle transitions, final accounting and forbidden side effects. They are **illustrative contract walkthroughs**, not production DTO fixtures: the Portfolio/Position blocks are logical audit views, not claims about the exact serialized object shape. Executable tests must construct the actual production entities through their canonical factories and assert their real fields.

Every important scenario added to the registry must include this same evidence sequence:

1. Initial shared Portfolio and strategy-owned Position snapshot.
2. Separately identified legacy basis, verified Spot custody and unreserved quantity.
3. Exact canonical BUY/SELL Fill facts, including fee asset and amount.
4. Ordered decisions, order identities, state transitions and reservation changes.
5. Independently calculated recovery, legacy and combined accounting.
6. Final Portfolio/Position and legacy projection, including unchanged unrelated ownership.
7. Explicit expected decision and a list of side effects that must not occur.

A scenario that starts only from a prebuilt recovery Position may still be useful for a narrow SELL-domain rule, but it does not prove the preceding BUY workflow. Link it to a separate BUY scenario rather than claiming full-cycle coverage.

#### LPR-E2E-001 — successful mixed cycle with two BUY fills and two SELL fills

**Purpose:** prove that actual BUY commissions establish net recovery inventory/cost, that the configured legacy slice is additive, that partial SELL fills are staged under one order identity, and that terminal reconciliation commits both accounting projections exactly once.

**Configuration and initial facts**

~~~text
Market: ZRO/USDT
orderQuantity: 1.000000 ZRO
sellQuantity: 0.010000 ZRO
legacyPosition.quantity: 0.010000 ZRO
legacyPosition.invested: 0.200000 USDT
legacy average cost: 20.000000 USDT/ZRO
minProfit: 0.010000 USDT
SELL quote commission: 0.1%
Other commissions: none
~~~

Logical initial Portfolio / Position snapshot:

| Owner / projection | Base quantity | Recovery cost / spent | Notes |
| --- | ---: | ---: | --- |
| LPR recovery Position | 0.000000 ZRO | 0.000000 USDT | New cycle; no confirmed BUY fills |
| Other strategy Position(s) | 0.000000 ZRO | 0.000000 USDT | No ZRO claim in this fixture |
| LPR legacy authorization | 0.010000 ZRO | 0.200000 USDT historical basis | Separate from the LPR recovery Position |
| Spot ZRO custody snapshot | 0.010000 ZRO | — | Total and free are both 0.010000 before the recovery BUY |

The fixture must also state that there are no active ZRO SELL reservations, no pending/unknown LPR order, and no other account commitment that reduces the available balance. Do not infer free balance from total custody in a test that includes locks or commitments.

**BUY facts and first transition**

One BUY order identity, `rs-e2e-001-buy`, is filled in two canonical executions:

~~~text
Fill B1:
  gross base = 0.400000 ZRO
  gross quote = 4.000000 USDT
  quote commission = 0.004000 USDT
  net base = 0.400000 ZRO
  actual quote cost = 4.004000 USDT

Fill B2:
  gross base = 0.600000 ZRO
  gross quote = 6.000000 USDT
  quote commission = 0.006000 USDT
  net base = 0.600000 ZRO
  actual quote cost = 6.006000 USDT

BUY totals:
  confirmed gross base = 1.000000 ZRO
  net recovery quantity = 1.000000 ZRO
  actual recovery cost = 10.010000 USDT
~~~

After B1, the LPR Position reflects only 0.400000 net ZRO and 4.004000 USDT cost. After B2, it reflects 1.000000 net ZRO and 10.010000 USDT cost. The cycle remains `ACCUMULATING`; an order acknowledgement alone must not create either amount.

**SELL planning and fills**

The target is the net recovery inventory plus the eligible legacy slice:

~~~text
Recovery quantity = 1.000000 ZRO
Legacy quantity = 0.010000 ZRO
SELL target = 1.010000 ZRO
~~~

One SELL identity, `rs-e2e-001-sell`, is submitted. Its two canonical partial fills are:

~~~text
Fill S1:
  gross base = 0.500000 ZRO
  gross quote = 10.500000 USDT
  quote commission = 0.010500 USDT
  net quote = 10.489500 USDT

Fill S2:
  gross base = 0.510000 ZRO
  gross quote = 10.710000 USDT
  quote commission = 0.010710 USDT
  net quote = 10.699290 USDT

SELL totals:
  gross base = 1.010000 ZRO
  gross quote = 21.210000 USDT
  quote commission = 0.021210 USDT
  net quote proceeds = 21.188790 USDT
~~~

The order remains the sole active SELL after S1. S2 does not by itself prove terminal completion. The scenario then supplies authoritative terminal `FILLED` order history containing exactly S1 and S2; REST/stream duplicates of either canonical Fill are delivered and must be idempotent.

For the independent allocation oracle, the gross base split is 1.000000 ZRO recovery and 0.010000 ZRO legacy (100:1). The quote proceeds and quote fee use that same split:

~~~text
Recovery gross proceeds = 21.000000 USDT
Recovery quote fee = 0.021000 USDT
Recovery net proceeds = 20.979000 USDT

Legacy gross proceeds = 0.210000 USDT
Legacy quote fee = 0.000210 USDT
Legacy net proceeds = 0.209790 USDT

Recovery cost = 10.010000 USDT
Legacy cost consumed = 0.010000 * 20.000000
                    = 0.200000 USDT

Recovery net profit = 20.979000 - 10.010000
                    = 10.969000 USDT

Legacy net profit = 0.209790 - 0.200000
                  = 0.009790 USDT

Combined net profit = 21.188790 - (10.010000 + 0.200000)
                    = 10.978790 USDT
~~~

Both eligibility gates pass: recovery profit is at least 0.010000 USDT and combined profit is at least 0.010000 USDT. The legacy allocation's +0.009790 USDT P&L is reported separately and is not a gate.

**Required transition and final state**

~~~text
ACCUMULATING
  -- confirmed BUY fills B1 and B2 -->
ACCUMULATING (1.000000 net recovery ZRO; 10.010000 USDT cost)
  -- submit sole SELL identity rs-e2e-001-sell -->
SELL_SUBMITTED
  -- S1 partial fill -->
SELL_SUBMITTED (S1 staged; reservation remains)
  -- S2 partial fill -->
SELL_SUBMITTED (S1 and S2 staged; reservation remains until terminal facts)
  -- terminal FILLED + complete canonical history + atomic accounting -->
CLOSED
~~~

Final logical accounting:

| Projection | Final base quantity | Cost basis consumed | Net proceeds | Net result |
| --- | ---: | ---: | ---: | ---: |
| LPR recovery Position/cycle | 0.000000 ZRO | 10.010000 USDT | 20.979000 USDT | +10.969000 USDT |
| LPR legacy allocation | 0.000000 ZRO remaining from authorized slice | 0.200000 USDT | 0.209790 USDT | +0.009790 USDT |
| Combined cycle | 1.010000 ZRO sold | 10.210000 USDT | 21.188790 USDT | +10.978790 USDT |

The LPR recovery Position has no remaining quantity from this cycle. The legacy remainder is decremented by exactly 0.010000 ZRO, once, only after the complete terminal reconciliation and atomic recovery/legacy accounting commit. Unrelated Portfolio Positions and other strategy budgets remain unchanged. The order reservation is released only after the authoritative terminal state and complete fill reconciliation.

**Expected decision:** SELL is eligible; after complete terminal reconciliation and successful accounting, the cycle is `CLOSED`.

**Forbidden side effects:** no second SELL identity; no replacement/reprice after S1; no legacy decrement on planning, submission or partial-fill delivery; no duplicate accounting for replayed S1/S2; no fee treated as zero; no double subtraction of Spot locks/commitments; no mutation of another strategy's Position or budget; no next cycle before closure.

#### LPR-E2E-002 — profitable recovery and combined cycle allow a legacy allocation loss

**Purpose:** prove that a losing legacy allocation does not veto a SELL when recovery and combined-cycle net profit both meet `minProfit`; legacy profit is not hidden or used to subsidize recovery.

Initial logical state:

| Projection | Quantity | Cost |
| --- | ---: | ---: |
| LPR recovery Position | 1.000000 ZRO | 10.000000 USDT |
| LPR legacy authorization | 0.010000 ZRO | 0.200000 USDT (20.000000 USDT/ZRO) |
| Combined candidate | 1.010000 ZRO | 10.200000 USDT |

There are no active orders or reservations. The candidate SELL is 1.010000 ZRO at 15.000000 USDT/ZRO. No commission applies. The candidate proceeds and allocation results are:

~~~text
Recovery gross/net proceeds = 1.000000 * 15.000000
                            = 15.000000 USDT
Legacy gross/net proceeds = 0.010000 * 15.000000
                          = 0.150000 USDT

Recovery profit = 15.000000 - 10.000000
                = +5.000000 USDT  (passes)

Legacy profit = 0.150000 - 0.200000
              = -0.050000 USDT  (reported loss; not an eligibility gate)

Combined profit = 15.150000 - 10.200000
                = +4.950000 USDT  (passes)
~~~

This is a pre-submission decision scenario: the SELL is a candidate, not an execution. No canonical SELL Fill exists. The production evaluator must return `SUBMIT` with one 1.010000 ZRO SELL intent. The domain-only scenario does not call a broker. The Portfolio/Position and legacy projections remain exactly as initialized until an actual canonical SELL Fill is received: recovery quantity 1.000000 ZRO and cost 10.000000 USDT; legacy quantity 0.010000 ZRO and basis 0.200000 USDT; no proceeds and no realized accounting delta. The cycle remains `ACCUMULATING` until the submitted order is terminally reconciled.

**Expected decision:** SELL is eligible because recovery profit is +5.000000 USDT and combined profit is +4.950000 USDT, both above the 0.010000 USDT minimum, despite the legacy allocation's -0.050000 USDT loss.

**Forbidden side effects:** no broker call from the domain-only scenario; no synthetic Fill; no Portfolio/Position mutation before a canonical Fill; no legacy decrement before terminal reconciliation; no hiding the legacy loss in the combined result; no allowing legacy profit to rescue a recovery shortfall.

#### LPR-E2E-003 — unknown SELL submission is reconciled, never blindly retried

**Purpose:** prove that an ambiguous broker response preserves the original order identity and reservation and does not create a duplicate SELL.

Initial logical state:

| Projection | Quantity | Cost |
| --- | ---: | ---: |
| LPR recovery Position | 1.000000 ZRO | 10.000000 USDT |
| LPR legacy authorization | 0.010000 ZRO | 0.200000 USDT |
| Eligible SELL candidate | 1.010000 ZRO | — |

There are no pre-existing orders or reservations. The application durably records the sole client identity `rs-e2e-003-sell` and its base reservation, then calls the broker once. The broker may have accepted the order, but the response times out before the application receives an acknowledgement.

~~~text
Before submit:
  cycle = ACCUMULATING
  sell identity = none
  confirmed SELL fills = none
  SELL reservation = 0

Durable intent + broker call:
  client identity = rs-e2e-003-sell
  broker submit calls = 1
  response = unknown / timeout

After unknown outcome:
  cycle = RECONCILIATION_REQUIRED
  sell identity = rs-e2e-003-sell (preserved)
  confirmed SELL fills = none
  reservation = 1.010000 ZRO (retained)
  Portfolio / Position accounting = unchanged
~~~

The next application action is reconciliation using the same client/order identity. The test must cover at least: order found active; terminal order found with complete fills; order lookup not found; and lookup itself unavailable. Until authoritative facts resolve the outcome, no new SELL or BUY is permitted. A not-found response alone is not permission to submit a replacement unless an explicitly approved contract says so; the current contract says no blind retry.

**Expected decision:** `RECONCILE`; retain the original identity and commitment. If reconciliation remains unavailable, remain blocked/unresolved according to the current state contract.

**Forbidden side effects:** no second broker submit; no new client ID; no reservation release on timeout; no synthetic fill or Portfolio mutation; no treating timeout as rejection; no new cycle.

#### 10.7.4 How to extend these walkthroughs

Use the same structure for every high-risk family, not only the three examples above. At minimum, the scenario implementation sequence should add complete walkthroughs for:

- BUY base-fee and quote-fee attribution, multiple tranches, duplicate and conflicting canonical fills (RS-002).
- SELL partial fill followed by terminal `CANCELED`/`EXPIRED` with prior fills, including full fill-history reconciliation and reservation release (RS-005/006).
- Recovery/legacy atomic projection failure at each commit boundary (RS-006).
- CG/LPR shared account base and quote commitments, snapshot-relative allocation, and strategy-budget isolation (RS-008).
- Market-owned volatility gate for LPR-only markets, including the approved recovery-SELL exception (RS-008).
- STOP blocking new BUY spending while eligible recovery SELL and permitted fill/order reconciliation continue (RS-009).
- Third-asset commission valuation missing, stale, ambiguous and authoritative (RS-004/006), only when an approved valuation source exists.
- Restart/replay behavior only after a separate contract and implementation are authorized (RS-010).

Do not mark a family VERIFIED merely because one walkthrough exists. Each required case/subcase still needs its own stable ID, exact assertions, named test, evidence and status in the registry and #1780. The examples here are explanatory oracles until executable tests are mapped and merged.

## 11. Scenario family matrix and required subcases

Issue #1780 is the live detailed checklist. This section explains what each family must prove and how to recognize incomplete coverage. Do not delete or silently reduce any row from #1780.

### RS-001 — Authorization, legacy basis and verified Spot custody (P0)

**Business question:** does LPR sell only explicitly authorized legacy quantity that is currently verified, available and unreserved in Spot?

Required cases:

1. Valid operator-declared original invested quote and original base quantity.
2. Exact average historical cost derived from those original values.
3. Missing, zero, negative, malformed or contradictory basis fails closed.
4. Configured legacy basis does not create synthetic Portfolio fills.
5. Verified Spot custody is independent of historical basis.
6. Wallet total includes Spot plus EARN/other custody; only verified Spot is eligible.
7. Spot quantity below required slice blocks without consuming off-Spot inventory.
8. External/manual/startup-snapshot orders and inventory are not adopted as LPR-owned.
9. Existing CG/other-strategy allocations reduce physical availability without becoming LPR ownership.
10. Stale, missing, incomplete or conflicting custody evidence fails closed.
11. Spot transfers change availability only through approved evidence; historical basis remains unchanged.
12. Reservations and account snapshot baselines are not double-counted.
13. Derive the verified legacy Spot allocation from the authoritative Spot account total for the canonical base asset minus all Portfolio Positions for that base asset; cap the remainder by the operator-authorized remaining legacy quantity. The shared account allocator separately accounts for active/in-flight reservations. Do not subtract snapshot locks twice or count a reservation in both the baseline and current delta.
14. Missing authorized balances, stale/incomplete snapshots, or authoritative Spot total below aggregate Portfolio base quantity fail closed. Do not infer Spot from EARN/off-Spot quantity or external/manual inventory.

Core source ownership: `legacy-position.js`, `legacy-spot-allocation.js`, shared Portfolio/account snapshot/commitment allocation, action authorizer.

Required assertions: exact legacy basis, remaining quantity, verified Spot quantity, unreserved quantity, order ownership, no synthetic Fill, no unauthorized SELL intent.

### RS-002 — Recovery BUY eligibility and canonical BUY accounting (P0)

**Business question:** does recovery inventory reflect only confirmed canonical LPR BUY fills and actual commissions?

Required cases:

1. Valid initial recovery BUY eligibility from an empty recovery allocation.
2. BUY is blocked when authorization, legacy basis, market readiness, account snapshot, investment budget or safety evidence is invalid/missing.
3. Exact BUY intent identity, market, side, order type, price, quantity, quote commitment and reason/disposition.
4. BUY fill ownership dispatches to LPR accounting and never to CG accounting.
5. Full BUY fill updates shared Portfolio and the correct LPR Position exactly once.
6. Partial BUY fill updates only confirmed executed quantity/cost/fees; the unfilled quote commitment remains reserved.
7. Multiple BUY fills at equal and different prices produce exact accumulated cost, net base quantity and actual execution VWAP.
8. BUY base-asset commission reduces net acquired base.
9. BUY quote-asset commission increases actual quote cost.
10. Zero commission and multiple supported fee records are accounted exactly.
11. Third-asset fee valuation is currently UNSUPPORTED/BLOCKED: no authoritative execution-time quote-value source is approved. Missing/ambiguous valuation fails closed and is not treated as zero. If a source is approved later, test its asset identity, quote asset, rate/value and timestamp/freshness.
12. Duplicate identical BUY Fill is idempotent across repeated delivery.
13. Same Fill identity with changed quantity, price, market, order or commission is rejected without partial mutation.
14. Fill for wrong strategy/Position/order/market/side cannot be attributed to LPR.
15. Overfill, impossible quantity, invalid precision, negative/zero values or commission beyond supported bounds are rejected safely.
16. BUY acknowledgement before fill, fill before acknowledgement and immediate terminal acknowledgement preserve exact accounting and order ownership.
17. Unknown BUY submission outcome blocks unsafe duplicate BUY and retains identity/commitment for reconciliation.
18. Open/partial/unknown BUY lifecycle blocks the next BUY at every boundary required by the contract.
19. Investment cap below, at and above the boundary is enforced exactly; committed quote is included and not double-counted.
20. Multiple BUY tranches do not rewrite legacy basis.
21. Per-pair LPR budget cannot borrow unused CG or other-strategy budget.

Core source ownership: accounting workflow, Portfolio/Position, canonical Fill identity, BUY evaluator, action authorizer, order submitter.

Required assertions: actual net base, quote cost, VWAP, applied Fill identities, pending commitment, ownership, exact broker-call count and no duplicate action.

### RS-003 — Additive mixed SELL planning and allocation (P0)

**Business question:** is the SELL target derived from actual net recovery inventory plus only eligible legacy quantity, with exact ownership and no over-allocation?

Required cases:

1. Recovery net base quantity plus the configured additive legacy slice.
2. Legacy remaining quantity smaller than configured sellQuantity uses only the approved smaller remainder.
3. Legacy exhaustion selects recovery-only cycle behavior; no legacy quantity is fabricated or reused.
4. Verified Spot quantity below, equal to and above the required legacy slice.
5. Verified Spot allocation derives from authoritative Spot total minus all Portfolio Positions for the canonical base asset, capped by authorized remaining legacy quantity.
6. Account-wide existing SELL reservations and shared base commitments are respected.
7. Cross-market reservations and same-market CG/LPR reservations cannot double-sell the same physical base inventory.
8. Exact recovery/legacy allocation split and quantity conservation.
9. Real TradingRules filters, including quantity/notional and tick/step boundaries; include tiny exact decimal quantities whose serialized representation may use exponent notation as subcase `RS-003-009-A`.

   **Current crosswalk:** `RS-003-009-A` remains MISSING for the tiny exponent-notation TradingRules boundary. `RS-003-009-B` is TEST-MAPPED for a cross-market CG SELL commitment registered after the account snapshot; the scenario record is PARTIAL until both subcases are complete.
10. Any candidate SELL violating a supported price/quantity increment, min/max price, min/max quantity or min/max notional filter latches global sticky STOP; no automatic adjustment, split, retry or dust reinterpretation.
11. Missing required filter metadata fails closed/STOPs under the approved market contract.
12. After a successfully completed cycle is fully reconciled and all applicable profitability gates pass, a residual unsellable solely because of current quantity/notional filters is retained as bonus dust; record exact residual and limiting filter.
13. Retained bonus dust is permanently excluded from all future LPR recovery/legacy inventory, SELL targets, profitability and available-inventory calculations.
14. Price-filter failures, unavailable commission valuation, incomplete fill/order reconciliation, active reservations or other unresolved accounting/risk conditions are not dust and block successful completion.
15. Ordinary sellable residual is not dust and cannot be hidden or discarded; dust classification cannot bypass the combined profitability gate.
16. Missing custody, invalid precision, invalid filter metadata and allocation ambiguity fail closed.
17. Allocation precision/rounding ambiguity fails closed; quantity is never silently shifted between recovery and legacy.
18. No broker submission occurs for any blocked or below-target plan.
19. Base-, quote- and mixed-commission allocation follows actual canonical fills.
20. The complete real accounting-workflow input is accepted by the default SELL evaluator; this application subcase remains blocked by #1809 until fixed.
21. Exact planned SELL price, quantity, order type, fee reserve, net proceeds and recovery/legacy allocation split are asserted, not only intent count.

Core source ownership: `calculate-sell-plan.js`, `evaluate-sell-decision.js`, `legacy-spot-allocation.js`, accounting workflow, shared allocator/TradingRules.

**Resolved prerequisite:** #1809 recorded the real accounting-workflow transition snapshot emitting an accumulating cycle state that the default SELL evaluator rejected. This was fixed in [merged PR #1815](https://github.com/45s/coinzilla/pull/1815), merge commit `cbf07da54fd2e14fbeb3f96d4d9f8efe48d597c2`; its exact head passed all six required workflows. The real workflow/default-evaluator tests cover eligible mixed SELL, missing verified Spot custody and existing-order/STOP/pause/reconciliation precedence. The cycle-state integration prerequisite is unblocked; each remaining application scenario still requires its own independent assertions and mapping.

### RS-004 — Independent profitability and fee-aware SELL economics (P0)

**Business question:** do recovery, legacy and combined profitability independently satisfy their own requirements?

Required cases:

1. Recovery profitability gate passes exactly at the configured minimum-profit threshold.
2. Recovery profitability fails just below the threshold.
3. Recovery profitability exceeds the threshold by the smallest meaningful exact increment.
4. Legacy allocation P&L is reported at break-even, below break-even and above break-even.
5. A legacy allocation loss does not block SELL when recovery and combined-cycle gates pass.
6. Combined-cycle profitability includes the fixed historical cost of only the legacy quantity sold in this cycle.
7. Recovery profitable plus legacy loss-making is accepted when the combined cycle also passes.
8. Legacy profitable plus recovery loss-making remains rejected because recovery must meet minProfit.
9. Combined profit below minProfit is rejected even when recovery passes.
10. Recovery and combined-cycle gates passing produces the expected eligible result.
12. Recovery-only operation still enforces recovery and combined gates after legacy exhaustion.
13. All gates use actual net proceeds and actual fee assets, not gross order value.
14. Mixed SELL target uses the maximum of recovery and combined-cycle net-proceeds requirements with exact fee gross-up; legacy break-even is diagnostic only.
15. LIMIT_MAKER uses the configured maker fee reserve; ordinary LIMIT uses the approved higher maker/taker reserve.
16. fees.makerRate zero/non-zero selects the owner-approved order type exactly.
17. SELL price/quantity rounding at tick/step boundaries preserves required net proceeds.
18. Missing/invalid fee configuration or filter metadata fails closed.
19. No SELL intent is emitted if any required profitability or exchange-readiness gate fails.
20. Exact expected SELL price, quantity, order type, fee reserve, net proceeds and allocation split are asserted.
21. Post-fill actual adverse profitability commits confirmed facts exactly once, preserves ownership/reservation evidence and latches the approved STOP; no follow-up SELL, replacement, BUY or cycle reset is authorized.

Core source ownership: `calculate-profitability.js`, `calculate-sell-plan.js`, `evaluate-sell-decision.js`, application transition evaluator and accounting workflow.

### RS-005 — One SELL lifecycle per cycle (P0)

**Business question:** can one cycle ever create more than one SELL lifecycle or release its reservation too early?

Required cases:

1. A cycle can acquire only one SELL reservation and one SELL order identity.
2. First SELL identity is recorded before the approved broker-I/O boundary.
3. Repeated evaluation while the SELL is pending/open cannot create another SELL broker call.
4. SELL reservation is created only at the approved durable submission boundary.
5. Reservation remains held while submission outcome is unknown.
6. SELL acknowledgement preserves the original canonical order identity and reservation.
7. Partial SELL fills are staged and do not prematurely commit mixed allocation projections.
8. Complete terminal SELL reconciles the complete canonical REST/stream Fill set before atomic commit.
9. Reservation releases only after successful terminal mixed-SELL accounting.
10. PARTIALLY_FILLED is nonterminal: keep the sole SELL active and its reservation held. A terminal CANCELED/REJECTED/EXPIRED outcome may include prior partial fills; reconcile the complete canonical Fill set and commissions, then leave the cycle UNRESOLVED. A global STOP blocks additional BUY spending only; no replacement SELL or next BUY is created from this unresolved cycle. The STOP latch does not itself prohibit an otherwise-valid first SELL in a different cycle whose sole SELL lifecycle remains unused.
11. Unknown, incomplete, conflicting or duplicate terminal facts cannot close twice or release twice.
12. Duplicate completion request/event is idempotent; stale fills/reports from a completed cycle cannot affect the next cycle.
13. A new cycle is created only after approved terminal reconciliation, accounting commit and completion gates pass.
14. Legacy exhaustion transitions to recovery-only cycles only under the explicit contract.
15. Reaching the recovery investment limit blocks new BUYs only; an already-open recovery SELL remains live and untouched, is not canceled/replaced/repriced, and continues through terminal reconciliation.
16. When the current market is below an independently eligible profitable SELL plan, submit the SELL immediately as a resting LIMIT at the planned minimum price (rounded upward to the supported PRICE_INCREMENT). The profitable plan price is a limit floor, not a market-price trigger; do not suppress the SELL or fall through to another BUY. When market is at/above the floor, preserve the existing market-following limit behavior.

Core source ownership: cycle state, lifecycle decision, accounting workflow, order submitter, order callbacks, reservation and terminal reconciliation.

#### RS-005-016-B — profitable resting SELL below current market

The canonical production-composed RS-005-016 scenario now has two mapped subcases:

- **RS-005-016-A — TEST-MAPPED:** configured BUY → confirmed BUY Fill → production user-data event orchestration → mixed recovery/legacy SELL → canonical terminal reconciliation → durable accounting → cycle closure → next-cycle BUY.
- **RS-005-016-B — TEST-MAPPED:** the same production BUY-fill event occurs with market 0.50 USDT below the combined-cycle 0.5009 USDT ARBUSDT profitable limit. The event itself must submit one owned SELL LIMIT at 0.5009; a later simulated execution at 0.60 USDT proves the resting order can subsequently fill. The scenario asserts the plan oracle, actual submitted action, broker acknowledgement and absence of a manual follow-up market tick.

The focused transition-evaluator regression separately covers a market at 12.3 with a profitable plan at 12.4. This correction removes only the independent legacy break-even veto; recovery and combined-cycle profitability gates remain mandatory, fees, quantity allocation, exchange filters, custody authorization, durable submission, one-SELL reservation, STOP, pause or terminal reconciliation. Both RS-005-016 subcases remain TEST-MAPPED until the consolidated PR is merged and exact merged-head evidence is recorded; RS-005 and the broader #1780 matrix remain PARTIAL.

### RS-006 — Exact-once mixed SELL accounting and atomicity (P0)

**Business question:** do recovery and legacy projections consume the same canonical execution evidence and commit together?

Required cases:

1. Recovery and legacy allocations remain distinct while sharing one actual Portfolio/custody aggregate.
2. One canonical SELL Fill is split between recovery and legacy using the approved allocation contract.
3. Multiple partial SELL fills are accumulated and reconciled exactly.
4. Allocation sum equals canonical SELL Fill quantity under approved fee treatment; partial SELL consumes exact allocated quantities and fees from the correct allocation.
5. Recovery and legacy projections derive from identical accepted Fill facts; recovery allocation uses only canonical LPR recovery fills and attributed proceeds.
6. SELL base-asset commission reduces net base quantity/proceeds allocation according to the approved accounting contract.
7. SELL quote-asset commission reduces net quote proceeds exactly.
8. Third-asset SELL commission valuation is currently UNSUPPORTED/BLOCKED because no authoritative execution-time quote-value source is approved; missing/ambiguous valuation fails closed.
9. Mixed commission assets are allocated without duplication or loss.
10. Allocation precision/rounding ambiguity fails closed rather than silently shifting quantity between recovery and legacy.
11. Successful commit updates both recovery and legacy projections.
12. Failure in either projection leaves both unchanged; the cycle reservation remains held and no partial projection is published. STOP blocks additional BUY spending; SELL eligibility remains governed by the cycle's one-SELL rule and all independent SELL safety gates.
13. Identical terminal mixed-SELL replay is an exact no-op; conflicting replay is rejected.
14. Duplicate Fill through REST and stream in either order produces exact-once behavior.
15. Conflicting REST/stream facts are rejected atomically.
16. Incomplete fill history cannot commit a terminal allocation.
17. Durable barrier and reservation retention/release are verified at application layer.
18. Confirmed canonical fills are committed exactly once even if subsequent profitability is false.
19. Shared Portfolio totals reconcile to strategy-owned allocations plus correctly classified unallocated inventory; no synthetic custody is created.
20. Streamed LPR SELL fills are staged under LPR ownership and are not applied as standalone CG fills.
21. Terminal mixed-SELL reconciliation receives the complete canonical REST/stream Fill history.
22. Atomic accounting failure prevents order-registry publication and cycle closure.

Core source ownership: mixed SELL allocation/accounting/reconciliation, Portfolio, accounting workflow, record-reconciled use case, persistence boundary.

**Current scenario-suite mapping:** PR #1852 registers `RS-006-003-A/B`, `RS-006-012-A`, `RS-006-016-A` and `RS-006-018-A` as APPLICATION scenarios. They prove two-Fill atomic accounting and replay, no projection publication after durable append failure, fail-closed handling of incomplete terminal history, and accounting of confirmed fills despite a profitability miss. `RS-006-014-A/015-A` additionally prove domain-level exact duplicate staging and rejection of conflicting facts for the same Fill identity. These do not prove the full REST/stream fetch/merge pipeline. All mapped cases remain TEST-MAPPED; full source-order integration and remaining persistence/failure interleavings are still required.

### RS-007 — Unknown outcomes and no blind retry (P0)

**Business question:** when broker outcome is unknown, does LPR preserve original identity/commitment and reconcile without resubmitting?

Required cases:

1. Timeout before broker acceptance.
2. Timeout after broker acceptance but before response.
3. Unknown response retains the original client order identity.
4. Repeated unknown event is idempotent.
5. Lookup finds the active order.
6. Lookup finds terminal order and complete history.
7. Lookup says the order is not found.
8. Lookup itself fails or returns incomplete history.
9. Original reservation remains held until authoritative resolution.
10. No second broker submission occurs under any unknown path.
11. Existing order reconciliation and confirmed fills continue under STOP.
12. Durable submission intent precedes broker submission.
13. Durable submission outcome is recorded before local acknowledgement is considered complete.
14. Reservation creation/release occurs at the correct workflow boundary.
15. Durable outcome failure after external submission preserves uncertainty and blocks duplicate submission.
16. Unknown submission followed by active, terminal, not-found or failed lookup has exact expected reservation and broker-call behavior.

The executor may classify a submission as definite only when the broker returns exactly one error and that error is not marked unknown. Only a single normalized definite exchange-filter error is eligible for LPR SELL cleanup. The LPR submitter factory must reject composition without an order-validation failure handler, so this path cannot silently skip refresh/pause. The registered order must still be `PENDING`, and the order, reservation, and cycle identity must contain no broker order ID. The failure callback must explicitly confirm both `removed=true` and `released=true`. If either confirmation is missing, the result must remain failed, durable LPR STOP must be latched, and the warning/handled result must not be emitted. Multi-error responses, explicitly unknown errors, and other definite rejection classes must retain the original SELL identity/reservation and follow STOP/reconciliation. A definite exchange-filter rejection is a known pre-acceptance outcome, not an UNKNOWN case. Its canonical HSR scenario must capture the initial `ORDER_SUBMISSION_OUTCOME=REJECTED` fact for the exact rejected `clientOrderId` before attempting the later retry. It must also preserve the original exchange error message, prove exact pending-order/reservation release and `ACCUMULATING` cycle restoration, force-refresh only the rejected symbol, and prove that returned or thrown refresh failures are followed by a successfully acknowledged market pause; a thrown refresh must not bypass the market-scoped pause attempt.

A false or thrown pause result must escalate to durable LPR STOP and return a failed submission result even when STOP persistence succeeds; it must never be treated as a completed pause or handled rejection. The later eligible evaluation must use a fresh client order ID while retaining the original profitable SELL price and quantity.

The Binance adapter's normalized definite-filter error carries the unacknowledged `clientOrderId` and market symbol in safe error context, while retaining the native Binance exception as its cause. The operator-facing handled-rejection warning must preserve those identifiers and the original exchange message; logging is diagnostic only and never authorizes cleanup or retry. Every assertion in the LPR rejection unit tests carries a behavior-specific failure message, and HSR failure output includes the initial durable outcome snapshot needed to identify a missing rejection fact or identity mismatch. The mismatch tests must also assert the exact retained reservation identity and cycle state without weakening their original expected values.

Core source ownership: order submitter, lifecycle decision, order callbacks, accounting workflow, order registry and persistence.

### RS-008 — CG/LPR shared account resources and concurrency (P0)

**Business question:** can CG and LPR run independently while never spending/selling the same physical account inventory twice?

Required cases:

1. CG and LPR run concurrently on different markets with independent Position/order ownership.
2. CG and LPR run concurrently on the same market with multiple independent Positions.
3. Shared Portfolio represents actual account custody once; strategy Positions do not duplicate wallet balance.
4. Shared quote availability is never double-spent across concurrent intents.
5. Shared base inventory/reservations prevent double-sell and oversell.
6. LPR cannot consume unused CG budget; CG cannot consume unused LPR budget.
7. Strategy-specific order/fill ownership is immutable through submit, acknowledgement, stream, REST and terminal reconciliation.
8. A Fill is attributed to exactly one owning Position/strategy.
9. Concurrent decision attempts serialize account-level reservation/submission transitions and produce deterministic results.
10. Failure during one strategy's accounting does not partially mutate the other strategy's Position.
11. Same-symbol market-data subscription deduplication does not merge strategy ownership.
12. One strategy's pause/disable/STOP does not silently change another strategy's policy; account-wide safety reservations remain authoritative.
13. External/manual order isolation remains intact while multiple strategies are active.
14. The shared serialized transition queue orders CG/LPR decisions, submissions and Fill transitions.
15. Bootstrap routes LPR-only and concurrent CG/LPR strategies by explicit strategy ownership and environment selectors.
16. Runtime configuration does not enable a deferred operational session or bypass per-market environment filtering.
17. An active ACCOUNT-scope safety blocker blocks every broker submission across strategies, markets, sides and purposes, including a shutdown `RECOVERY_SELL`; market-scoped blockers retain their documented scope.

Core source ownership: shared Portfolio, account snapshot/commitment allocator, Trading Engine serialization, LPR/CG ownership and action authorization.

### RS-009 — STOP, failure atomicity and continued reconciliation (P0; SPECIFIED)

**Business question:** does STOP prevent additional spending without preventing recovery of already-owned inventory or processing exchange facts?

Owner-approved contract, recorded in [#1780](https://github.com/45s/coinzilla/issues/1780) on 2026-11-24:

1. STOP blocks every new BUY and any action that commits additional quote investment.
2. STOP does **not** block an otherwise-valid SELL of already-owned LPR inventory. The normal one-SELL-per-cycle rule, profitability, custody, account-wide reservation, exchange-filter, market-readiness and order-identity gates still apply. This allowance does not override an active ACCOUNT-scope safety blocker, which is a global shared-engine admission stop.
3. STOP does not create a replacement/second SELL. A cycle whose sole SELL is active or unresolved remains governed by its existing identity and terminal lifecycle contract.
4. Existing orders continue through WAIT/RECONCILE as appropriate. Confirmed canonical fills and commissions continue to be accounted exactly once.
5. The first STOP reason remains durable and visible. Later market events cannot clear or replace it.
6. An authorized administrator may manually clear STOP only after the cause is fixed, all required order/fill/balance reconciliation is authoritative, unresolved counts and balance discrepancies are zero, Portfolio/legacy/reservation accounting is verified, and the durable operator-resolution fact is acknowledged.
7. No automatic clear, self-resume or implicit resume is allowed. Clearing is an explicit administrator action.
8. Persistence, reconciliation or accounting failure keeps STOP active and preserves unresolved commitments.
9. Unknown broker submission outcomes retain the original client identity and reservation; no blind retry or duplicate order is permitted.
10. Duplicate confirmed fills are idempotent; conflicting duplicate facts fail safely.
11. STOP must not suppress terminal order history, confirmed fills, accounting updates or reservation release when authoritative terminal facts and successful accounting justify release.
12. Process shutdown, market pause, stale market data, unresolved orders and independent safety blockers remain separate gates; this contract changes only the effect of the LPR STOP latch.

**Allowed while STOP is active:** existing-order WAIT/RECONCILE; exact-once confirmed-fill accounting; and a new recovery SELL only when the cycle has not already used its sole SELL lifecycle, no stronger ACCOUNT-scope blocker is active, and every independent SELL gate passes.

**Forbidden while STOP is active:** new BUYs, additional investment, blind retries, duplicate/second/replacement SELLs, automatic clearing, and implicit resume.

**Tests:** the first from-scratch DOMAIN scenario is `RS-009-001`, registered in `test/scenarios/legacy-position-reducer/scenarios/stop-admission.js` and executed by `test/scenarios/legacy-position-reducer/stop-admission.scenario.test.js`. It proves, in one shared sticky-STOP sequence, that a new BUY is blocked, an owned UNKNOWN BUY remains eligible for identity-preserving reconciliation, and an otherwise-eligible first SELL is submitted with the STOP latch unchanged. Its exact SELL oracle is 1 DOGE at 10.01 USDT, zero reserved maker/base fee, and 1 DOGE recovery debit. This is DOMAIN evidence only: it does not prove runtime dispatch, broker call counts, durable STOP persistence, terminal-fill reconciliation, or administrator resolution. Existing STOP unit/use-case tests remain regression evidence only and do not receive #1780 scenario credit.

**Remaining implementation/evidence:** prove the BUY block and SELL allowance at the real runtime boundary; prove authorized durable administrator resolution and unauthorized rejection; cover partial/terminal/unknown order histories, exact-once fills, persistence failure, reconciliation failure, accounting failure, duplicate/out-of-order events and restart boundaries. Full process restart/replay remains unsupported under RS-010.

### RS-010 — Explicitly deferred capabilities (P2; UNSUPPORTED/BLOCKED)

This family is a disposition register, not permission to invent functionality.

- Full process restart/replay restoration is unsupported/deferred.
- Third-asset fee quote valuation has no approved authoritative execution-time source.
- Missing or ambiguous third-asset valuation must fail closed.
- No scenario may claim successful LPR restart recovery or fabricate a third-asset conversion rate.
- Advanced pause/disable/abandon/resume transitions remain deferred.
- Automatic STOP clear/reset/unpause/resume is not permitted under the current contract.
- Separate final-residual liquidation without a new BUY remains unresolved.
- Runtime authorization revocation/expiry remains deferred under the approved FITDIB boundary.
- Restart/replay remains unsupported at each interruption point: after durable intent, after broker acceptance, after partial fill, during terminal reconciliation, after projection commit but before registry publication, and after STOP.
- Any behavior without an explicit canonical decision remains BLOCKED rather than inferred.
- A future owner-approved issue must define the contract, source of truth, replay semantics and acceptance criteria before implementation scenarios are added.

### 11.1 Complete 22-field family contracts

Every family below explicitly answers the 22 contract questions required by the owner brief. “N/A” means that the field does not apply to that family’s boundary; it is not permission to omit a required assertion in another family. Existing test paths are listed for source discovery only and receive **zero scenario-coverage credit** under #1780.

#### RS-001 — Authorization, legacy basis and verified Spot custody

| Contract field | RS-001 definition |
| --- | --- |
| 1. Purpose | Prove that LPR may use only explicitly authorized legacy quantity that is currently verified, available and unreserved in Spot. |
| 2. Preconditions | LPR strategy/pair route is configured; operator-declared original invested quote and original base quantity are valid; authoritative account snapshot, Portfolio and active-order commitments are available and fresh. |
| 3. Configuration inputs | Pair enabled/environment; legacyPosition.invested; legacyPosition.quantity; sellQuantity; canonical market/base/quote identity. Do not add a second legacy-basis field. |
| 4. Runtime-derived inputs | Spot total/free/locked balances; EARN/off-Spot balances; all Portfolio base Positions; active OrderRegistry commitments; external/manual orders; snapshot timestamp and account identity. |
| 5. Domain rules | Historical average cost derives from original invested quote/original quantity. Verified additional Spot is authoritative Spot total minus aggregate Portfolio base quantity, capped by remaining authorized legacy quantity. The shared allocator accounts for reservations once. |
| 6. Decision inputs | Basis validity, account/market identity, snapshot freshness, Spot custody, aggregate Portfolio base, active commitments and configured legacy remainder. |
| 7. Expected decision | Permit only the eligible authorized slice when every gate passes; otherwise WAIT/BLOCK/STOP according to the missing or contradictory evidence. Never adopt an external order or balance as LPR-owned. |
| 8. State before | Operator-declared legacy basis exists separately from verified custody; recovery Position may be empty; no synthetic Fill or Portfolio Position is created. |
| 9. State after | Authorization snapshot is derived; original basis is unchanged. Remaining legacy quantity changes only after a successfully reconciled legacy sale. |
| 10. Portfolio effects | None during authorization. Portfolio remains the actual-accounting aggregate; wallet balances do not create Positions or fills. |
| 11. Reservation effects | Available Spot is reduced by aggregate Portfolio base and active commitments exactly once. Do not subtract locked balances or reservations twice. |
| 12. Order effects | No order is submitted by this family. External/manual/startup-snapshot orders remain external and cannot become LPR-owned. |
| 13. Commission effects | N/A before execution. Later canonical SELL commissions belong to RS-006 and must not change historical basis. |
| 14. Profitability calculation | N/A at authorization. A valid legacy allocation is an accounting input to the RS-004 recovery and combined-cycle profitability gates; legacy P&L is not an independent eligibility gate. |
| 15. Invariants | Legacy basis, recovery inventory and verified Spot custody remain distinct; no synthetic inventory; no cross-strategy ownership; no double-subtracted commitments. |
| 16. Failure cases | Missing/zero/negative/malformed basis; stale/missing snapshot; Spot total below aggregate Portfolio base; EARN-only custody; conflicting account/market identity; insufficient Spot; unexplained locked balance. |
| 17. Duplicate/replay cases | Repeated identical snapshots are idempotent. Conflicting snapshots/identities are rejected. Restart restoration is not supported by this family. |
| 18. Required assertions | Exact original basis and average cost; authorized remaining legacy; verified Spot; unreserved quantity; unchanged Portfolio; no synthetic Fill; no unauthorized SELL intent. |
| 19. Existing regression tests | legacy-position.test.js; legacy-spot-allocation.test.js; create-legacy-position-reducer-action-authorizer.test.js. These are regression references, not #1780 scenario evidence. |
| 20. Missing scenario tests | New named scenarios for basis validation, Spot/EARN custody, external inventory isolation, stale snapshots, aggregate Portfolio subtraction and reservation interaction. |
| 21. Blocked decisions | Runtime authorization revocation/expiry remains deferred under FITDIB. Missing or contradictory current custody evidence fails closed; do not infer a recovery path. |
| 22. Acceptance criteria | Every #1780 section A case is mapped to stable IDs; exact basis/custody/reservation assertions pass on a recorded SHA; no existing regression test is counted as scenario credit. |

#### RS-002 — Recovery BUY eligibility and canonical BUY accounting

| Contract field | RS-002 definition |
| --- | --- |
| 1. Purpose | Prove that recovery inventory and cost basis arise only from confirmed canonical LPR BUY fills and actual commission facts. |
| 2. Preconditions | LPR route and pair are eligible; legacy authorization/custody, market metadata, account snapshot and shared allocator are valid; no conflicting active BUY/SELL lifecycle blocks the action. |
| 3. Configuration inputs | Pair enabled/environment; orderQuantity; investment cap; BUY cadence/reference-price settings; market precision and configured fee assumptions used for reservation. |
| 4. Runtime-derived inputs | Market price/readiness; TradingRules; current recovery Position; account quote availability; Portfolio; OrderRegistry; active commitments; canonical order ownership and Fill history. |
| 5. Domain rules | Only confirmed canonical BUY fills change recovery inventory. Base commission reduces net base; quote commission increases actual quote cost. Unknown outcomes preserve identity and commitment. |
| 6. Decision inputs | Eligibility, market readiness, investment remaining after commitments, outstanding order state, order ownership, precision and authoritative Fill/commission facts. |
| 7. Expected decision | SUBMIT only for a valid BUY intent; WAIT for a known active order; RECONCILE for unknown outcome; BLOCK/STOP for invalid or contradictory evidence. |
| 8. State before | Empty or accumulating recovery allocation with a stable cycle/Position identity and no unresolved prior BUY lifecycle. |
| 9. State after | Confirmed fills update recovery net quantity/cost once; partial fills leave unfilled commitments reserved; next tranche is allowed only after prior BUY terminal reconciliation. |
| 10. Portfolio effects | Apply each accepted Fill to the correct LPR Position exactly once. Do not apply LPR BUY fills to CG accounting or create inventory from intent/acknowledgement. |
| 11. Reservation effects | Quote commitment is held through open/partial/unknown outcomes and released only at the approved terminal accounting boundary. Do not double-count committed quote. |
| 12. Order effects | Preserve strategy/Position/cycle/purpose ownership; no duplicate BUY while an order is active or unresolved; exact intent fields and broker-call count are asserted. |
| 13. Commission effects | Base fee reduces acquired net base; quote fee increases actual quote cost; multiple records are summed exactly. Third-asset valuation is BLOCKED without an approved execution-time quote-value source. |
| 14. Profitability calculation | BUY eligibility is not a SELL profitability decision. Record actual cost/quantity/VWAP for later recovery and combined profitability; do not use requested quantity or gross VWAP as net cost basis. |
| 15. Invariants | Applied Fill IDs are unique; recovery quantity equals gross acquired base less base fees; quote cost includes quote fees; legacy basis is unchanged; no cross-strategy attribution. |
| 16. Failure cases | Invalid/negative/zero Fill; overfill; wrong order/Position/strategy/market; invalid precision; contradictory commission identity; missing account state; unknown acknowledgement; persistence failure. |
| 17. Duplicate/replay cases | Identical Fill replay is a no-op; same identity with changed facts is rejected atomically. Process restart/replay restoration remains unsupported. |
| 18. Required assertions | Exact net base, quote cost, actual execution VWAP inputs, applied Fill identities, pending quote commitment, order ownership, cycle state and exact broker-call count. |
| 19. Existing regression tests | create-legacy-position-reducer-accounting-workflow.test.js (includes cycle-scoped BUY VWAP assertions); create-legacy-position-reducer-runtime-evaluator.test.js; order-event-workflow.test.js. Zero scenario credit. |
| 20. Missing scenario tests | New RS-002 registry cases for full/partial/multiple BUY fills, base/quote fees, duplicate/conflicting identity, investment boundaries, unknown submission and CG exclusion. |
| 21. Blocked decisions | Third-asset quote valuation source and process restart/replay remain deferred. Missing/ambiguous third-asset valuation must fail closed, never equal zero by assumption. |
| 22. Acceptance criteria | Every #1780 section B case has stable IDs and independent exact-decimal expected values; real Portfolio/Fill ownership is asserted; new scenarios are merged and verified before status changes. |

#### RS-003 — Additive mixed SELL planning and allocation

| Contract field | RS-003 definition |
| --- | --- |
| 1. Purpose | Prove that SELL quantity is actual net recovery inventory plus only the currently eligible legacy slice, with no over-allocation. |
| 2. Preconditions | Canonical recovery inventory exists; legacy basis and current Spot availability are verified; cycle is accumulating; no active/unknown SELL; account commitments and TradingRules are authoritative. |
| 3. Configuration inputs | sellQuantity; minProfit; fees.makerRate; fees.makerRate / fees.takerRate fractional estimates; pair enabled/environment; market precision/filter metadata. |
| 4. Runtime-derived inputs | Net recovery quantity; remaining authorized legacy quantity; verified unreserved Spot; shared base commitments; current fee reserves; tick/step/min/max price/quantity/notional. |
| 5. Domain rules | SELL target is additive. A smaller authorized legacy remainder may be used within the current cycle. Recovery-only operation is allowed after legacy exhaustion. Candidate filter violations latch STOP; only post-completion constrained dust may be classified as dust. |
| 6. Decision inputs | Recovery/legacy quantities, custody, account reservations, cycle state, fee assumptions, price target, TradingRules and market readiness. |
| 7. Expected decision | Produce an exact planned SELL only when every quantity, ownership, profitability and filter gate passes; otherwise WAIT/BLOCK/STOP and never submit. |
| 8. State before | ACCUMULATING cycle with canonical recovery inventory, eligible legacy remainder and no sole SELL identity. |
| 9. State after | Planning alone does not mutate cycle or inventory. At the authorized submission boundary the sole SELL identity/reservation is recorded; a blocked plan leaves no intent. |
| 10. Portfolio effects | None during planning. The plan must reconcile to existing net Portfolio inventory; no synthetic quantity is created. |
| 11. Reservation effects | Shared account-wide base commitments are included. One cycle-scoped SELL reservation is created only at the approved durable submission boundary. |
| 12. Order effects | Assert exact side, type, quantity, price, quote commitment, fee reserve and ownership. No broker call for a blocked/below-target plan; no second SELL per cycle. |
| 13. Commission effects | Planning reserves supported base/quote fees. Actual base/quote/third-asset commissions are allocated only from canonical fills; third-asset quote valuation is BLOCKED. |
| 14. Profitability calculation | Use the max of recovery, legacy and combined net-proceeds requirements, then gross up supported fee reserves and round price/quantity using exact TradingRules. Detailed gates are RS-004. |
| 15. Invariants | Recovery plus legacy allocation equals planned gross SELL quantity; base debit includes base commission; no quantity shifts silently between allocations; shared reservations prevent oversell. |
| 16. Failure cases | Insufficient Spot; stale snapshot; missing filters; tick/step/min/max/min-notional violation; invalid fee; precision ambiguity; active reservation; incomplete reconciliation. |
| 17. Duplicate/replay cases | Repeated evaluation cannot create another SELL; duplicate planner invocation is side-effect-free; stale prior-cycle facts cannot change a new cycle. |
| 18. Required assertions | Exact plan fields, allocation split, fee reserve, net-proceeds target, filter result, no Portfolio mutation and zero broker calls for blocked cases. |
| 19. Existing regression tests | calculate-sell-plan.test.js; legacy-spot-allocation.test.js; mixed-sell-fill-allocation.test.js; legacy-position-reducer-sell-planner.scenario.test.js. New scenario evidence is registered in `test/scenarios/legacy-position-reducer/mixed-sell-planning.scenario.test.js` and remains PARTIAL. |
| 20. Missing scenario tests | Concurrent reservation changes between snapshot and allocation, full workflow/custody composition for legacy exhaustion, partial/multiple fills, fee-asset boundaries, TradingRules tick/step/min/max boundaries, durable reservation and complete dust/filter subcases. |
| 21. Blocked decisions | The #1809 production fix is merged in PR #1815 at `cbf07da54fd2e14fbeb3f96d4d9f8efe48d597c2`; all six workflows passed on its exact PR head `20963617c9d9d73c31b47865e0aa34c4a966cc8e`. The workflow-to-default-evaluator prerequisite is therefore unblocked. Third-asset valuation and standalone final-residual liquidation remain blocked/unsupported. |
| 22. Acceptance criteria | All #1780 sections C/H/I planner cases have stable IDs; exact intent and no-submit assertions pass; the real workflow/default-evaluator prerequisite is proved by merged PR #1815 and exact merged-head checks. Remaining planner, reservation, fee, filter, dust and atomicity cases stay PARTIAL until separately mapped and verified. |

#### RS-004 — Independent profitability and fee-aware SELL economics

| Contract field | RS-004 definition |
| --- | --- |
| 1. Purpose | Prove that recovery, legacy and combined-cycle profitability each pass independently and cannot subsidize one another. |
| 2. Preconditions | Canonical cost bases, allocated SELL quantities, actual or explicitly reserved fee assumptions and quote-currency proceeds are valid. |
| 3. Configuration inputs | Pair minProfit; fees.makerRate; fees.makerRate / fees.takerRate fractional estimates; order type; market tick/step/quote precision. |
| 4. Runtime-derived inputs | Recovery cost basis; legacy cost consumed; recovery/legacy SELL quantities; gross proceeds; actual commissions; fee asset identity; market filters. |
| 5. Domain rules | Recovery and combined profit must meet minProfit; legacy must meet its approved non-loss/break-even gate. Combined success cannot repair either allocation failure. |
| 6. Decision inputs | Exact cost bases, net proceeds after fees, allocated quantities, fee reserve/actual fee facts and threshold precision. |
| 7. Expected decision | SUBMIT only when all independent gates pass and the planned order satisfies filters; otherwise BLOCK/STOP with the failed gate identified. |
| 8. State before | A valid accumulating cycle with recovery and applicable legacy allocations; no SELL intent or reservation yet. |
| 9. State after | Evaluation returns an eligible/ineligible decision and exact plan; no accounting/cycle state changes before canonical execution facts. |
| 10. Portfolio effects | None during pre-submit profitability evaluation. Post-fill accounting belongs to RS-006 and must commit confirmed facts even when actual profit fails. |
| 11. Reservation effects | No reservation on failed gates. A passing plan may proceed to the sole-cycle durable reservation boundary; release follows RS-005/006. |
| 12. Order effects | Assert exact order type, price, quantity, fee reserve and no-submit on every failing gate. |
| 13. Commission effects | Use actual base/quote fees for realized profitability. Planning reserves maker fee for LIMIT_MAKER and approved higher maker/taker fee for ordinary LIMIT. Third-asset valuation remains blocked. |
| 14. Profitability calculation | Recovery: recovery net proceeds minus recovery cost basis >= minProfit. Legacy: legacy net proceeds minus legacy cost consumed >= 0 where break-even is approved. Combined: total net proceeds minus both cost bases >= minProfit. SELL net proceeds exclude quote fees and any approved third-asset quote value. |
| 15. Invariants | Recovery and combined-cycle gates are mandatory; legacy P&L is separately reported and included in combined cost; gross proceeds are never substituted for net proceeds. |
| 16. Failure cases | Below/equal/above thresholds; missing fee; wrong fee asset; invalid division/precision; filter failure; one allocation profitable while another loses; post-fill adverse result. |
| 17. Duplicate/replay cases | Repeated pure evaluation is deterministic and side-effect-free; duplicate actual Fill accounting is handled by RS-006, not by recalculating a synthetic result. |
| 18. Required assertions | Exact per-allocation cost/proceeds/profit, combined profit, target max, fee gross-up, rounded order fields and failed-gate reason. |
| 19. Existing regression tests | calculate-profitability.test.js; calculate-sell-plan.test.js; legacy-position-reducer-profitability.scenario.test.js; legacy-position-reducer-sell-planner.scenario.test.js. New scenario evidence remains PARTIAL. |
| 20. Missing scenario tests | Actual partial/multiple fill fees, all exact threshold neighbors, complete mixed-commission cases and post-fill adverse application outcomes. |
| 21. Blocked decisions | Third-asset fee quote valuation source is not approved. Do not compute a successful third-asset profitability case or assume a zero fee. |
| 22. Acceptance criteria | Every #1780 section D case has independent oracle values and complete plan assertions; legacy allocation loss with a profitable recovery/combined cycle is accepted; recovery loss with a profitable legacy allocation is rejected; recovery-only operation is proved. |

#### RS-005 — One SELL lifecycle per cycle

| Contract field | RS-005 definition |
| --- | --- |
| 1. Purpose | Prove that a recovery cycle can create only one SELL order lifecycle and cannot release its reservation prematurely. |
| 2. Preconditions | Stable cycleId/positionId; canonical accumulating cycle state; no prior SELL identity; durable submission/OrderRegistry boundary available. |
| 3. Configuration inputs | Pair enabled/environment; sellQuantity and investment cap as upstream policy inputs. No configuration flag permits a second SELL or retry. |
| 4. Runtime-derived inputs | Cycle state; active/pending SELL identity; broker acknowledgement/status; durable intent/outcome; reservation; canonical REST/stream fill history. |
| 5. Domain rules | Record one SELL identity before broker I/O; active/unknown order is WAIT/RECONCILE; terminal incomplete outcomes leave cycle UNRESOLVED; no replacement SELL or next BUY. |
| 6. Decision inputs | Existing cycle/order identity, terminal status, reconciliation completeness, profitability and accounting commit result. |
| 7. Expected decision | SUBMIT only for the first eligible SELL; WAIT for known active order; RECONCILE for unknown/incomplete status; BLOCK/STOP for invalid or conflicting transition. |
| 8. State before | ACCUMULATING cycle with no SELL identity and no SELL reservation. |
| 9. State after | SELL_SUBMITTED while active, including PARTIALLY_FILLED; keep the reservation held. CLOSED only after terminal FILLED, complete reconciliation, atomic accounting and all gates; terminal CANCELED/REJECTED/EXPIRED with prior fills remains UNRESOLVED/STOP under the approved contract. |
| 10. Portfolio effects | Partial SELL fills are staged; no premature recovery/legacy projection commit. Complete canonical fills are applied once after terminal reconciliation. |
| 11. Reservation effects | Create once at durable submission; retain for active/unknown/incomplete/failed commit; release once only after successful terminal accounting. |
| 12. Order effects | One immutable SELL identity per cycle; repeated evaluation must not create another broker call; preserve client/broker IDs and ownership. |
| 13. Commission effects | Commissions follow canonical partial/terminal fills; no commission is invented from intent/acknowledgement; final allocation belongs to RS-006. |
| 14. Profitability calculation | Cycle closes only when recovery, applicable legacy and combined gates pass on actual net proceeds after complete fee reconciliation. |
| 15. Invariants | One SELL per cycle; no replacement/retry/continuation SELL; no next BUY from unresolved cycle; reservation conservation. |
| 16. Failure cases | Unknown acknowledgement; PARTIALLY_FILLED while order remains active; terminal CANCELED/REJECTED/EXPIRED with prior partial fills; incomplete REST/stream history; persistence failure; duplicate terminal event; conflicting order identity. |
| 17. Duplicate/replay cases | Duplicate event/completion is idempotent; conflicting identity rejected; stale prior-cycle fills cannot close or mutate a later cycle. |
| 18. Required assertions | Exact broker-call count; stable order/cycle identity; state before/after; reservation held/released once; no second SELL/BUY; exact terminal disposition. |
| 19. Existing regression tests | legacy-position-reducer-cycle-lifecycle.scenario.test.js; create-legacy-position-reducer-accounting-workflow.test.js; create-legacy-position-reducer-order-submitter.test.js. New lifecycle scenario evidence remains PARTIAL. |
| 20. Missing scenario tests | Application-composed broker-call count, durable reservation races, partial-fill race, full terminal history and complete STOP integration. |
| 21. STOP decision | Owner-approved investment-only contract is RESOLVED. The remaining RS-009 gaps are implementation and scenario proof: the runtime SELL gate must permit only an otherwise-valid first SELL, and the trusted operator facade must expose evidence-backed administrator resolution. No automatic clear, replacement SELL or next-cycle path is permitted. |
| 22. Acceptance criteria | Every #1780 section E case is mapped and proved through real lifecycle composition; no cycle closes/releases before all required gates. |

#### RS-006 — Exact-once mixed SELL accounting and atomicity

| Contract field | RS-006 definition |
| --- | --- |
| 1. Purpose | Prove that recovery and legacy accounting consume the same canonical mixed-SELL Fill set and commit atomically. |
| 2. Preconditions | Registered LPR SELL ownership; complete authoritative terminal order/fill history; valid recovery/legacy snapshots and durable commit boundary. |
| 3. Configuration inputs | sellQuantity; legacy original basis; pair minProfit; supported fee settings and market precision. |
| 4. Runtime-derived inputs | Canonical REST/stream Fills; registered order identity; recovery Position; legacy position; commission assets/values; current reservations and durable facts. |
| 5. Domain rules | Split each canonical Fill by the approved recovery/legacy allocation; allocate commissions exactly; commit both projections together; confirmed fills are accounted even if profitability fails. |
| 6. Decision inputs | Fill identity/completeness, ownership, allocation precision, commission facts, both projection results, profitability and persistence acknowledgement. |
| 7. Expected decision | Commit both projections only when all evidence and persistence barriers pass; otherwise preserve both prior projections, retain reservation and apply the specified fail-closed disposition. |
| 8. State before | SELL terminal candidate exists, but cycle/projections remain unresolved until complete canonical history is reconciled. |
| 9. State after | Successful commit updates recovery and legacy once and then permits the approved completion/reservation transition; failure leaves both snapshots unchanged. |
| 10. Portfolio effects | Recovery Portfolio/Position and legacy projection consume the same accepted Fill facts atomically; no partial mutation or synthetic Fill. |
| 11. Reservation effects | Retain the sole SELL reservation through incomplete history, projection failure or durable commit failure; release only after successful atomic commit. |
| 12. Order effects | Publish terminal OrderRegistry/cycle completion only after the accounting barrier; duplicate completion cannot publish twice. |
| 13. Commission effects | Base commission increases base debit; quote commission reduces net quote proceeds; multiple records split exactly. Third-asset valuation is BLOCKED without an approved source. |
| 14. Profitability calculation | Derive actual recovery, legacy and combined net proceeds/costs from accepted fills and actual fee assets; a failed gate does not erase confirmed execution facts. |
| 15. Invariants | Recovery + legacy allocations conserve canonical execution facts; exact-once Fill IDs; atomic projections; no duplicate commission; reservation release after commit only. |
| 16. Failure cases | Partial fill history; conflicting REST/stream facts; duplicate identity with changed facts; invalid commission; precision ambiguity; one projection fails; persistence fails. |
| 17. Duplicate/replay cases | Identical terminal replay is a no-op; conflicting replay rejects atomically; duplicate REST/stream order in either sequence is exact-once. Process restart restoration remains deferred. |
| 18. Required assertions | Both complete before/after snapshots; allocation and commission sums; durable fact; registry/cycle state; reservation retention/release; no partial commit. |
| 19. Existing regression tests | mixed-sell-fill-allocation.test.js; mixed-sell-fill-accounting.test.js; mixed-sell-fill-reconciliation.test.js; record-legacy-position-reducer-mixed-sell-reconciled.test.js; legacy-position-reducer-mixed-sell-accounting.scenario.test.js. New scenario evidence remains PARTIAL. |
| 20. Missing scenario tests | Multiple partial fills with reordered REST/stream facts, mixed fee assets, durable commit barrier and failure at every projection/publication boundary. |
| 21. Blocked decisions | Third-asset quote valuation remains BLOCKED; STOP disposition after some failure paths remains subject to RS-009 contract resolution. |
| 22. Acceptance criteria | Every #1780 sections C/E/F/J atomicity row has stable IDs; complete canonical history and all failure boundaries are proved with independent exact-decimal assertions. |

#### RS-007 — Unknown outcomes and no blind retry

| Contract field | RS-007 definition |
| --- | --- |
| 1. Purpose | Prove that unknown broker outcomes preserve original order identity/commitment and reconcile without blind resubmission. |
| 2. Preconditions | Durable submission intent exists or external submission may have occurred; original client identity is known; broker response/acknowledgement is missing or ambiguous. |
| 3. Configuration inputs | Pair enabled/environment and ordinary order settings only; no retry count/backoff setting authorizes resubmission. |
| 4. Runtime-derived inputs | clientOrderId; brokerOrderId when known; durable intent/outcome; active reservation; broker lookup result; stream/REST events; current STOP. |
| 5. Domain rules | Unknown is not rejection or proof of non-acceptance. Preserve original identity and reservation; continue non-trading reconciliation; never blindly retry. |
| 6. Decision inputs | Submission result, identity completeness, authoritative lookup, order history, canonical fills, durable persistence status. |
| 7. Expected decision | RECONCILE for the original order; WAIT only when authoritative active status is known; BLOCK/STOP for unsupported or contradictory evidence. Never create a second SUBMIT from unknown. |
| 8. State before | Submission pending/unknown with original client identity and durable intent. |
| 9. State after | RECONCILIATION_REQUIRED until authoritative resolution; identity and original commitment remain intact. |
| 10. Portfolio effects | No synthetic execution. Apply only confirmed canonical fills exactly once if discovered during reconciliation. |
| 11. Reservation effects | Retain the original reservation until authoritative terminal facts and accounting permit release. |
| 12. Order effects | No second broker call; preserve clientOrderId and brokerOrderId if known; lookup failure does not authorize retry. |
| 13. Commission effects | No fee is inferred from an unknown response. Apply actual commissions only with canonical confirmed fills; third-asset valuation remains blocked. |
| 14. Profitability calculation | No new profitability decision from unknown status. Evaluate actual proceeds only after complete authoritative Fill/commission reconciliation. |
| 15. Invariants | One original order identity; no blind retry; no duplicate reservation; no synthetic fill; reconciliation remains allowed under STOP. |
| 16. Failure cases | Timeout before/after broker acceptance; missing response; lookup not found; lookup failed; partial/incomplete history; durable outcome write failure. |
| 17. Duplicate/replay cases | Repeated identical unknown event is idempotent; conflicting identity/status is rejected; duplicate lookup results do not create new orders. |
| 18. Required assertions | Exact broker-call count stays one; original IDs/intent/reservation retained; correct RECONCILE/WAIT/BLOCK; confirmed fills applied once. |
| 19. Existing regression tests | create-legacy-position-reducer-order-submitter.test.js; order-event-workflow.test.js; legacy-position-reducer-cycle-lifecycle.scenario.test.js. Callback behavior is covered through the submitter/event workflow; there is no standalone legacy-position-reducer-order-callbacks.test.js. New scenario evidence remains PARTIAL. |
| 20. Missing scenario tests | Real submitter plus durable store and broker lookup across every unknown timing point, including lookup not-found and persistence failure. |
| 21. Blocked decisions | No automatic retry/replacement policy is approved. Restart/replay is separately deferred under RS-010. |
| 22. Acceptance criteria | Every #1780 section E/F/J unknown-outcome case has exact identity, reservation and broker-call assertions; no scenario permits retry. |

#### RS-008 — CG/LPR shared account resources and concurrency

| Contract field | RS-008 definition |
| --- | --- |
| 1. Purpose | Prove that CG and LPR may operate independently without double-spending quote or double-selling shared physical base inventory. |
| 2. Preconditions | One authoritative provider-account runtime; shared Portfolio/OrderRegistry/serialized transition path; both strategy configurations and account snapshot valid. |
| 3. Configuration inputs | Independent CG and LPR pair maps, strategy budgets/investment limits, pair enabled/environment selectors and supported order settings. |
| 4. Runtime-derived inputs | Shared Portfolio; Spot/free/locked balances; EARN custody; all active orders/commitments; strategy-owned Positions; effective market volatility configuration/state; market subscriptions; account identity. |
| 5. Domain rules | Physical account custody is represented once. Strategy Positions/ownership/budgets remain separate. Shared allocator serializes account-wide quote/base commitments. Volatility protection is market-owned and strategy-neutral; LPR consumes the common gate and never owns a separate volatility engine. An ACCOUNT-scope safety blocker preempts every strategy/side/purpose; market-scoped exceptions cannot bypass it. |
| 6. Decision inputs | Each strategy's own eligibility/budget, account-wide free quote/base, and the shared market-level volatility protection decision. |
| 7. Expected decision | SUBMIT only when strategy budget, shared allocator and market safety gates permit it; otherwise WAIT/BLOCK. An active market-volatility block applies consistently to LPR and CG, subject to the approved recovery-SELL exception. |
| 8. State before | Concurrent strategy evaluations may target same or different markets against one shared account state. |
| 9. State after | Independent Position/order ownership remains; serialized allocation prevents double-spend/oversell and deterministic conflicts defer/block one action. |
| 10. Portfolio effects | One actual Portfolio aggregate; multiple independent strategy-owned Positions; no duplicate wallet balance or cross-attribution. |
| 11. Reservation effects | Quote/base commitments are account-wide across markets/strategies; each strategy retains its own budget; no double subtraction or double reservation. |
| 12. Order effects | Immutable strategy/Position/cycle/purpose ownership survives submit, acknowledgement, stream, REST and terminal reconciliation. |
| 13. Commission effects | Actual fee facts are applied to the owning strategy Position and shared account baseline; no fee or asset is attributed to both strategies. |
| 14. Profitability calculation | Each strategy evaluates its own cost basis and net proceeds. A profitable CG/LPR outcome cannot subsidize the other strategy or borrow its budget. |
| 15. Invariants | Shared custody conserved once; no double-spend/double-sell; budgets independent; ownership immutable; same-symbol market-data deduplication does not merge strategy identity. |
| 16. Failure cases | Concurrent reservation race; missing account snapshot; conflicting order ownership; one projection fails; Spot/EARN mismatch; stale market/environment route; conflicting CG/LPR volatility settings or unavailable market protection state. |
| 17. Duplicate/replay cases | Duplicate Fill is attributed once to its owner; conflicting strategy identity is rejected; replay restoration remains deferred. |
| 18. Required assertions | Same/different-market concurrency; quote/base before/after; active commitments; strategy-owned Positions; broker calls; no cross-budget/cross-fill attribution; LPR-only market protection; shared LPR/CG gate; disabled-market behavior; recovery-SELL exception; account-blocker precedence across every order side/purpose. |
| 19. Existing regression tests | create-legacy-position-reducer-action-authorizer.test.js; create-legacy-position-reducer-accounting-workflow.test.js; account-runtime-registry.test.js; order-event-workflow.test.js. Zero scenario credit. |
| 20. Missing scenario tests | New deterministic same-market and different-market CG/LPR concurrency scenarios covering quote/base contention and failure atomicity, plus RS-008-017 for the shared market-owned volatility gate. |
| 21. Blocked decisions | No additional strategy borrowing or shared-budget policy is implied. Runtime authorization revocation/expiry remains deferred under FITDIB. |
| 22. Acceptance criteria | Every #1780 section G/J case has stable IDs and exact concurrent outcomes; prove no double-spend, double-sell, ownership leakage, or LPR bypass of the shared market-volatility gate. |

**Required scenario case `RS-008-017` — LPR respects the market-owned volatility gate**

- **Given:** an enabled market in the effective market-pair union, with `enableVolatilityProtection` explicitly enabled; the shared market service reports a protection-active snapshot.
- **When:** the real LPR BUY/SELL submission path evaluates that market.
- **Then:** LPR consumes the same market protection eligibility/state as CG. A blocked LPR BUY is deferred. The market-owned cancellation workflow may cancel Harvester-owned BUY orders for the protected market across CG and LPR, but must not cancel SELL orders or external/manual orders. Recovery SELL (`side: SELL`, `purpose: RECOVERY_SELL`) bypasses the volatility blocker only; every other safety gate still applies.
- **Subcases:** `RS-008-017-A` LPR-only market receives the market-level gate without a CG route; `RS-008-017-B` same-market CG/LPR configurations with conflicting explicit protection values fail during configuration resolution; `RS-008-017-C` disabled protection bypasses only volatility-specific work while all other safety gates remain active; `RS-008-017-D` `RECOVERY_SELL` bypasses only the volatility blocker while other blockers remain active; `RS-008-017-E` cancellation includes Harvester-owned CG/LPR BUY orders but never SELL or external/manual orders.
- **Scenario mapping — `RS-008-017-A` (TEST-MAPPED):** the named application regression resolves an LPR-only ETHUSDT route without a synthetic CG route, then invokes the real shared `createSubmissionGate` and asserts an active market-owned protection state blocks the LPR recovery BUY.
- **Scenario mapping — `RS-008-017-B` (TEST-MAPPED):** registered in the shared LPR registry. The named APPLICATION scenario runs `resolveHarvesterOptions` with enabled CG/LPR routes and conflicting explicit protection booleans, expecting the exact market-specific rejection. The scenario test passed on head `f90e6eab54d396cf3bfa6e9366de070a81ffcb81`; six-workflow exact-head validation is in progress.
- **Scenario mapping — `RS-008-017-C` (TEST-MAPPED):** the named application regression calls the real `createSubmissionGate` with protection disabled and an otherwise eligible BUY, asserting volatility data is not read and the BUY is not volatility-blocked. A second case proves an independent market pause still blocks.
- **Scenario mapping — `RS-008-017-D` (TEST-MAPPED):** the named application regression invokes the real `createSubmissionGate` with active market-owned volatility. It proves a separate market pause still blocks recovery SELL, and the order is allowed only when all other gates pass. This is offline and does not start Harvester or call a broker.
- **Scenario mapping — `RS-008-017-E` (TEST-MAPPED):** the named offline application test composes the real market-volatility workflow with the real Conservative engine cancellation boundary and a canonical OrderRegistry containing CG/LPR BUYs and a SELL. It asserts only the owned BUY identities are canceled, the SELL remains OPEN, and an external/manual broker ID is untouched.
- **Scenario mapping — `RS-008-018-A` (TEST-MAPPED):** a real Conservative engine application regression seeds a canonical LPR-owned DOGEUSDT BUY commitment, then evaluates CG on SOLUSDT with only 150 USDT free. It asserts CG defers with `INSUFFICIENT_QUOTE_BALANCE`, submits no BUY, and preserves LPR ownership.
- **Scenario mapping — `RS-008-018-B` (TEST-MAPPED):** a named accounting-workflow regression concurrently applies canonical LPR and CG BUY fills on the same market through the real workflows sharing one account state. It asserts the exact same Portfolio instance, two strategy-owned Positions, exact independent base quantities and exactly-once Fill identities.
- **Scenario mappings — `RS-008-018-C/D` (TEST-MAPPED):** the pure account allocator receives summed CG+LPR quote reservations and defers a further BUY that would exceed free quote (C); it also rejects a further SELL after summed CG+LPR base commitments exhaust shared inventory (D). These are deterministic allocation-boundary tests, not a claim that concurrent runtime dispatch is serialized.
- **Scenario mapping — `RS-008-018-E` (TEST-MAPPED):** two concurrent real Conservative engine market-price evaluations on different markets race against one existing LPR-owned BUY reservation. With 250 USDT free and 100 USDT already reserved by LPR, the shared serialized transition queue allows exactly one 100 USDT CG BUY; the other CG intent defers for insufficient quote. The test asserts one new CG order, one deferred evaluation, and preservation of the LPR order identity. This is runtime-level concurrent BUY dispatch evidence for the seeded-LPR-reservation case; it does not prove two newly created CG/LPR intents race atomically or cross-asset atomicity.
- **Scenario mapping — `RS-008-018-F` (TEST-MAPPED):** the real Conservative engine evaluates a CG SELL while the shared OrderRegistry contains an LPR-owned active SELL reserving the entire free base balance. The harness supplies zero exchange-free base and one Portfolio base unit; the allocator must reject the CG SELL with the account-wide available-base-after-commitments error, submit no BUY or SELL, and preserve the LPR order identity/status. This proves runtime enforcement against a seeded LPR base reservation, not a concurrent newly-created CG/LPR SELL race.
- These mappings prove RS-008-017-A/B/C/D/E and RS-008-018-A/B/C/D/E/F only; concurrent SELL/base intent interleavings, cross-asset atomic reservation and broader serialization/failure interleavings remain missing.
- **Boundary:** do not recalculate ATR/volatility, construct candles, test market-state transitions or duplicate the market-owned volatility test suite here. Those belong to the market-level tests and [#1728](https://github.com/45s/coinzilla/issues/1728).

#### RS-009 — STOP, failure atomicity and continued reconciliation

| Contract field | RS-009 definition |
| --- | --- |
| 1. Purpose | Prove STOP blocks additional BUY investment only, while eligible recovery SELL, existing-order reconciliation and confirmed-fill accounting continue safely. |
| 2. Preconditions | STOP is durably latched or a failure is injected at a defined lifecycle boundary; original order/fill identities and durable state are available where applicable. |
| 3. Configuration inputs | Existing LPR global/pair enabled and environment settings only. No new reset/resume configuration is introduced. |
| 4. Runtime-derived inputs | Sticky STOP state/reason; durable store; active order identities; canonical REST/stream history; account snapshot; Portfolio/legacy projections; reservations. |
| 5. Domain rules | STOP blocks new BUY spending. An otherwise-valid SELL remains eligible only if the cycle has not used its sole SELL lifecycle and all independent SELL gates pass. WAIT/RECONCILE and confirmed-fill accounting continue. |
| 6. Decision inputs | STOP latch, proposed order side/purpose, cycle SELL identity/status, reconciliation completeness, durable facts, fill ownership, accounting and reservation consistency. |
| 7. Expected decision | BLOCK/STOP for new BUY; permit an otherwise-valid first recovery SELL; WAIT/RECONCILE for existing orders; never create a second/replacement SELL or blind retry. |
| 8. State before | Normal lifecycle or unknown/failed operation; STOP may be absent or already latched. |
| 9. State after | STOP remains sticky until explicit authorized administrator resolution; eligible recovery SELL and existing-order reconciliation remain possible. |
| 10. Portfolio effects | No synthetic changes. Confirmed canonical fills are applied exactly once even when STOP is active; failed projections remain atomic. |
| 11. Reservation effects | Preserve unknown/unresolved commitments; release only after authoritative terminal facts and successful accounting. |
| 12. Order effects | No new BUY. An eligible first SELL may proceed under all normal gates. Preserve the original order identity; no retry, second SELL or replacement SELL. |
| 13. Commission effects | Apply actual commission facts with confirmed Fills. Missing/ambiguous third-asset quote value remains fail-closed and cannot be treated as zero. |
| 14. Profitability calculation | A post-fill adverse recovery/legacy/combined result is committed as fact and latches STOP; the already-used sole SELL lifecycle is not repeated and no cycle reset is inferred. |
| 15. Invariants | Sticky STOP; no additional BUY spending; eligible recovery SELL remains possible; exact-once fills; preserved reservations; reconciliation continues; no automatic clear/resume. |
| 16. Failure cases | Missing/malformed/conflicting evidence; persistence failure; unknown acknowledgement; invalid filters; invalid precision; projection failure; unmodeled terminal outcome; administrator-resolution failure. |
| 17. Duplicate/replay cases | Repeated STOP evidence preserves first reason; duplicate reconciliation/fill is idempotent; conflicting evidence cannot clear STOP; administrator resolution is explicit and evidence-backed. Restart/replay remains unsupported. |
| 18. Required assertions | No BUY broker submission; valid eligible SELL can submit; no second/replacement SELL; STOP state/reason retained; original identity/reservation preserved; reconciliation allowed; atomic Portfolio/legacy state. |
| 19. Existing regression tests | stop-decision.test.js; resolve-legacy-position-reducer-stop.test.js; create-harvester-operator.test.js. These prove existing implementation surfaces, not complete #1780 scenario coverage. |
| 20. Missing scenario tests | New scenario suite proving BUY blocking, eligible SELL allowance, reconciliation/accounting under STOP, and authorized durable administrator resolution. |
| 21. Blocked decisions | No STOP contract blocker remains. Restart/replay and third-asset valuation remain separately deferred/blocked under RS-010. |
| 22. Acceptance criteria | Owner decision is recorded in the canonical specification and #1780; all approved STOP cases have named positive/negative assertions and exact-head evidence.

#### RS-010 — Explicitly deferred capabilities

| Contract field | RS-010 definition |
| --- | --- |
| 1. Purpose | Keep unsupported/deferred behavior visible so agents do not invent restart, fee valuation, liquidation or advanced lifecycle support. |
| 2. Preconditions | A proposed scenario concerns a deferred capability or lacks an approved source/contract. |
| 3. Configuration inputs | No new restart, replay, third-asset valuation, final-residual liquidation or advanced pause/resume configuration is approved by this family. |
| 4. Runtime-derived inputs | Durable facts, restart boundary, order/fill/reservation history and third-asset fee identity/value/timestamp would be required by a future approved design. |
| 5. Domain rules | Unsupported behavior stays unsupported. Missing third-asset valuation fails closed. No synthetic restore, fabricated quote conversion, blind order replay or standalone final-residual SELL. |
| 6. Decision inputs | Explicit owner-approved contract, authoritative source, freshness policy, implementation prerequisites and recovery semantics; absent any prerequisite, disposition is BLOCKED/UNSUPPORTED. |
| 7. Expected decision | BLOCK/STOP or explicit UNSUPPORTED disposition; never claim a successful unsupported operation. |
| 8. State before | Existing process state may contain in-memory LPR facts, but durable restart restoration is not implemented/accepted. |
| 9. State after | No fabricated restored state; no invented next cycle/order; unsupported state remains visibly blocked. |
| 10. Portfolio effects | Do not seed Portfolio from wallet balances or synthetic fills. Restore only after a separate approved replay contract and canonical evidence path exist. |
| 11. Reservation effects | Do not release or recreate reservations from incomplete/unrestored facts. No restart assumption may free a live commitment. |
| 12. Order effects | No blind resubmission or standalone final-residual SELL; preserve existing identity and reconciliation requirements. |
| 13. Commission effects | Third-asset fee valuation requires an approved authoritative execution-time quote value/rate/timestamp source; until then the fee is not zero and profitability cannot be accepted. |
| 14. Profitability calculation | No valid profitability result exists when a required third-asset fee value is missing/ambiguous; no final-residual liquidation target is inferred. |
| 15. Invariants | No fabricated history, cost basis, fee conversion, order, reservation release or cycle transition. |
| 16. Failure cases | Missing/corrupt replay facts; incomplete order/fill history; missing fee source; stale/ambiguous quote conversion; unsupported lifecycle request. |
| 17. Duplicate/replay cases | Replay semantics are not approved. Do not claim idempotent restart restoration; future work must define interruption-point behavior first. |
| 18. Required assertions | Explicit BLOCKED/UNSUPPORTED status; no broker call; no Portfolio mutation; no reservation release; no fabricated commission/profitability result. |
| 19. Existing regression tests | Shared DTO, operational-state and commission-accounting regression tests may exist, but none constitutes LPR restart/replay or authoritative third-asset scenario evidence. Zero #1780 scenario credit. |
| 20. Missing scenario tests | All restart interruption points; authoritative third-asset valuation; standalone final-residual liquidation; advanced pause/disable/abandon/resume; authorization revocation/expiry. |
| 21. Blocked decisions | Restart/replay contract; third-asset source/freshness; standalone final-residual liquidation; advanced lifecycle; authorization revocation/expiry remain deferred or unresolved under their owning decisions. |
| 22. Acceptance criteria | A separate owner-approved issue/spec defines each capability, source of truth and safety boundary before a new scenario family/case is authored or any status changes. |

#### RS-010 disposition case IDs

RS-010 intentionally has no executable success path while the capabilities remain deferred. Reserve these explicit disposition IDs so the K-section checkboxes are still traceable without implying support:

1. `RS-010-001` — process restart/restoration request remains unsupported.
2. `RS-010-002` — each listed restart interruption point remains unsupported.
3. `RS-010-003` — third-asset commission conversion remains blocked pending an authoritative execution-time source.
4. `RS-010-004` — advanced pause/disable/abandon/resume remains deferred.
5. `RS-010-005` — standalone final-residual liquidation remains unresolved and must not be invented.
6. `RS-010-006` — authorization revocation/expiry remains deferred pending its approved contract.
7. `RS-010-007` — any behavior without a canonical decision remains blocked.

These records must assert the unsupported disposition and absence of unsafe side effects; they must not call a broker, mutate Portfolio, release reservations or fabricate a successful result.

### 11.2 Checkbox-level crosswalk to the owning issue's A–K matrix

Every business-behavior checkbox in sections A–K of [#1780](https://github.com/45s/coinzilla/issues/1780) maps to one or more stable case IDs below. The checkbox suffix is its one-based position within that section (for example, `C.04` is the fourth checkbox in section C). The IDs are reserved requirements, not evidence that a test already exists. Their current status remains the status recorded in #1780 and §11.1.

The mapping is intentionally many-to-many where one behavior needs both a domain and an application proof. A family is not complete merely because one of its cases passes.

| #1780 checkbox | Reserved scenario case ID(s) |
| --- | --- |
| A.01–A.11 | `RS-001-001` through `RS-001-011` (same order as issue checkboxes) |
| B.01 | `RS-002-001` |
| B.02 | `RS-002-002` |
| B.03 | `RS-002-003` |
| B.04 | `RS-002-005` |
| B.05 | `RS-002-006` |
| B.06 | `RS-002-007` |
| B.07 | `RS-002-008` |
| B.08 | `RS-002-009` |
| B.09 | `RS-002-010` |
| B.10 | `RS-002-011` |
| B.11 | `RS-002-012` |
| B.12 | `RS-002-013` |
| B.13 | `RS-002-014` |
| B.14 | `RS-002-015` |
| B.15 | `RS-002-016` |
| B.16 | `RS-002-017` |
| B.17 | `RS-002-018` |
| B.18 | `RS-002-019` |
| B.19 | `RS-002-022` |
| C.01 | `RS-006-001` |
| C.02 | `RS-006-005` |
| C.03 | `RS-001-005`, `RS-001-013` |
| C.04 | `RS-003-001` |
| C.05 | `RS-002-020` |
| C.06 | `RS-006-003`, `RS-006-004` |
| C.07 | `RS-006-006` |
| C.08 | `RS-006-007` |
| C.09 | `RS-006-008` |
| C.10 | `RS-006-009` |
| C.11 | `RS-006-010` |
| C.12 | `RS-006-011` |
| C.13 | `RS-006-012` |
| C.14 | `RS-006-013` |
| C.15 | `RS-006-018` |
| C.16 | `RS-006-019` |
| D.01–D.11 | `RS-004-001` through `RS-004-011` (same order as issue checkboxes) |
| D.12 | `RS-004-013` |
| D.13 | `RS-004-014` |
| D.14 | `RS-004-017` |
| D.15 | `RS-004-015` |
| D.16 | `RS-004-015` |
| D.17 | `RS-004-016` |
| D.18 | `RS-004-018` |
| D.19 | `RS-004-019` |
| D.20 | `RS-004-020` |
| E.01 | `RS-005-001` |
| E.02 | `RS-005-003` |
| E.03 | `RS-005-004` |
| E.04 | `RS-005-005`, `RS-007-009` |
| E.05 | `RS-005-006` |
| E.06 | `RS-005-007` |
| E.07 | `RS-005-008` |
| E.08 | `RS-005-009` |
| E.09 | `RS-005-010` |
| E.10 | `RS-005-010` |
| E.11 | `RS-007-010`, `RS-007-016` |
| E.12 | `RS-005-011` |
| E.13 | `RS-005-012`, `RS-006-013` |
| E.14 | `RS-005-011` |
| E.15 | `RS-004-021` |
| E.16 | `RS-005-013` |
| E.17 | `RS-005-014` |
| F.01 | `RS-009-001` |
| F.02 | `RS-009-001` |
| F.03 | `RS-009-008` |
| F.04 | `RS-009-005` |
| F.05 | `RS-009-012` |
| F.06 | `RS-009-010` |
| F.07 | `RS-009-007` |
| F.08 | `RS-009-006`, `RS-009-011` |
| F.09 | `RS-009-011` |
| F.10 | `RS-009-012` |
| F.11 | `RS-009-012` |
| F.12 | `RS-009-013` |
| F.13 | `RS-009-014` |
| F.14 | `RS-009-009` |
| G.01–G.08 | `RS-008-001` through `RS-008-008` (same order as issue checkboxes) |
| G.09 | `RS-008-011` |
| G.10 | `RS-008-009` |
| G.11 | `RS-008-012` |
| G.12 | `RS-008-013` |
| G.13 | `RS-008-017` |
| H.01 | `RS-005-013` |
| H.02 | `RS-006-011`, `RS-006-012` |
| H.03 | `RS-005-012` |
| H.04 | `RS-005-012`, `RS-006-013` |
| H.05 | `RS-005-012` |
| H.06 | `RS-005-014`, `RS-004-012` |
| H.07 | `RS-003-002` |
| H.08 | `RS-003-013` |
| H.09 | `RS-010-005` |
| H.10 | `RS-005-015` |
| H.11 | `RS-005-015` |
| I.01 | `RS-002-001` through `RS-002-020`; `RS-003-009` through `RS-003-017`; `RS-004-001` through `RS-004-021` |
| I.02 | `RS-002-001` through `RS-002-020`; `RS-003-009` through `RS-003-017`; `RS-004-001` through `RS-004-021` |
| I.03 | `RS-003-009`, `RS-004-017` |
| I.04 | `RS-003-009`, `RS-004-001` through `RS-004-003`, `RS-004-017` |
| I.05 | `RS-003-009` through `RS-003-011` |
| I.06 | `RS-003-009-A` |
| I.07 | `RS-003-011`, `RS-003-016`, `RS-004-018` |
| I.08 | `RS-003-016` |
| I.09 | `RS-003-016` |
| I.10 | `RS-003-021`, `RS-006-004` |
| J.01 | `RS-002-004` |
| J.02 | `RS-006-020` |
| J.03 | `RS-006-021` |
| J.04 | `RS-006-014`, `RS-006-015` |
| J.05 | `RS-007-012` |
| J.06 | `RS-007-013` |
| J.07 | `RS-008-014` |
| J.08 | `RS-005-004`, `RS-005-009` |
| J.09 | `RS-006-022` |
| J.10 | `RS-009-014` |
| J.11 | `RS-008-015` |
| J.12 | `RS-008-016` |
| K.01 | `RS-010-001` |
| K.02 | `RS-010-002` |
| K.03 | `RS-010-003` |
| K.04 | `RS-010-004` |
| K.05 | `RS-009-009` |
| K.06 | `RS-010-005` |
| K.07 | `RS-010-006` |
| K.08 | `RS-010-007` |

### RS-004 profitability and SELL-policy scenario mapping — 2026-12-15

Canonical HSR definitions and paired `execution.test.js` files now exist for `RS-004-001` through `RS-004-011` and `RS-004-013` through `RS-004-020`. The new cases independently assert recovery threshold equality/below/above, legacy break-even/below/above, combined-cycle non-subsidy, fail-closed rejection of an unverified third-asset quote amount, quote/base fee reserves, maker/taker fee reserve, `LIMIT_MAKER` versus `LIMIT`, tick/step rounding, fail-closed fee/filter metadata, absence of SELL intent on blocked gates, and the complete exact SELL plan. The pure SELL planner's third-asset quote arithmetic is not an approved runtime valuation source; successful third-asset valuation remains BLOCKED.

`RS-004-012` and `RS-004-021` remain reserved for their separate H.06 and E.15 crosswalk rows; they are not claimed as covered by this D-family work. The D.01–D.20 cases are TEST-MAPPED only until the exact current PR head passes all required CI and the resulting production-domain outputs are reviewed. Scenario counts and passing CI alone do not promote the family to VERIFIED.
The issue's separate acceptance/delivery checklist is not another business-scenario family. Track those items as PR-level acceptance evidence (exact test/CI SHA, documentation synchronization, no exchange operations), not as synthetic domain cases. When a checkbox is split, append a letter suffix to its reserved case ID and add the new mapping here; do not silently change the parent ID.

A matrix checkbox is not complete merely because its family is implemented. Keep every missing/blocked/unsupported case visible in the registry and #1780, and only promote it after all required subcases and evidence are complete.

## 12. Adversarial sequence and failure matrix

Every relevant family must consider these dimensions. Do not blindly multiply every dimension into every scenario; select combinations that can expose distinct business failures and record omitted combinations with a reason.

| Dimension | Required variants where applicable |
| --- | --- |
| Quantity / money | Zero, negative, malformed, exact boundary, just below, just above, very small, precision overflow |
| Inventory | No recovery, partial recovery, multiple BUY tranches, no legacy, exhausted legacy, smaller Spot, off-Spot, reserved inventory |
| Fees | None, base, quote, unverified third-asset valuation (fail-closed), multiple records, mixed assets; successful third-asset valuation remains BLOCKED |
| Fill identity | New, identical duplicate, conflicting duplicate, wrong market, wrong order, wrong Position, wrong strategy |
| Delivery order | REST first, stream first, duplicate REST, duplicate stream, late event, reordered terminal facts |
| Order outcome | Accepted, rejected, timeout before acceptance, unknown after acceptance, active lookup, terminal lookup, not found, lookup failure |
| Execution | No fill, partial fill, multiple partial fills, full fill, partial then cancel, terminal with incomplete history |
| Persistence | Before intent, after intent, after broker acceptance, fill append, recovery projection, legacy projection, reservation release |
| Concurrency | Same market, different market, same base asset, shared quote, simultaneous CG/LPR, duplicate evaluator invocation |
| Market rules | Tick, step, min/max price, min/max quantity, min/max notional, missing metadata |
| Safety | STOP clear/stopped, market pause, reconciliation pending, stale snapshot, unknown external order |
| Market identity/readiness | Correct/wrong symbol, base/quote, market metadata, UTC timestamp/freshness and environment selection |

### 12.1 Required failure injection points

For APPLICATION scenarios, inject deterministic failure at named boundaries:

1. Before broker request.
2. After broker acceptance but before response.
3. Durable intent append/flush failure.
4. Durable acknowledgement failure.
5. Stream fill delivery failure.
6. REST terminal history incomplete.
7. Conflicting REST/stream facts.
8. Recovery projection failure.
9. Legacy projection failure.
10. Atomic commit failure.
11. Reservation release failure.
12. Terminal outcome persistence failure.
13. After accounting commit but before order-registry publication/cycle closure.

For every injected failure, assert the entire relevant before/after state: Portfolio/Positions, applied Fill IDs, legacy state, OrderRegistry, cycle state, order identity, reservation, STOP, persistence log and broker call log.

### 12.2 Generated and combinatorial testing

Use generated/property-based testing only where it increases confidence in a stable invariant. It supplements named business scenarios; it never replaces them.

- **Exhaustive finite-state testing:** enumerate every actual valid/invalid lifecycle transition and order terminal outcome from the production state/decision contract.
- **Boundary testing:** use exact threshold, one smallest meaningful unit below and one above for money, quantity, precision and exchange filters.
- **Pairwise combinations:** combine independent configuration/market-readiness dimensions when interaction risk exists; do not create the full Cartesian product of every field.
- **Generated decimal invariants:** generate deterministic exact-decimal inputs to prove quantity conservation, non-negative allocations, fee application exactly once, reservation limits and no cross-subsidy.
- **Generated event sequences:** vary duplicate, conflicting, delayed and reordered canonical events around known lifecycle boundaries.
- **Determinism:** use a fixed/reported seed. A failing generated case must be reproducible and promoted to a named stable scenario/subcase with the minimized counterexample recorded.
- **No duplicated domain logic:** generators may create input values and event orderings; they must call the real production domain/use-case path and use an independent oracle.
- **No random flakiness:** do not depend on wall-clock time, live market data, network, exchange credentials or nondeterministic scheduling. No new property-testing dependency without an explicit repository-level decision.

Do not use a generated test count as evidence that a named business matrix row is complete.

## 13. Contract blockers: exact current treatment

These blockers must appear in the registry, #1780, the repository catalog where relevant, and the Harvester roadmap summary. Do not resolve them in scenario code.

### 13.1 STOP contract — RESOLVED by owner on 2026-11-24

- STOP blocks **additional spending/new BUY investment only**. It does not block an otherwise-valid recovery SELL of already-owned inventory.
- All independent SELL rules remain mandatory: one SELL lifecycle per cycle, profitability, verified custody, shared account-wide reservations, exchange filters, market readiness and order identity. STOP does not authorize a second or replacement SELL.
- Existing orders remain eligible for WAIT/RECONCILE as appropriate. Confirmed canonical fills and commissions continue to be accounted exactly once.
- An authorized administrator may manually clear STOP only after the underlying cause is fixed, authoritative order/fill/balance reconciliation is complete with zero unresolved discrepancies, Portfolio/legacy/reservation accounting is verified, and the durable operator-resolution fact is acknowledged.
- No automatic clear, self-resume or implicit resume is permitted.
- Earlier owner-approved work in #1475 introduced the evidence-backed domain resolver and durable application use case. The owner decision now confirms that this gated manual resolution is permitted; the operator facade must expose it through the existing trusted-operator authorization boundary.
- The source/spec discrepancy is resolved. RS-009 is no longer BLOCKED by STOP policy; its implementation and scenario evidence remain required.

### 13.2 Strategy enabled default — RESOLVED by #1713 / PR #1711

- Owner-approved issue #1713 and merged PR #1711 explicitly set LEGACY_POSITION_REDUCER_CONFIG.enabled: true by default.
- The current config test asserts this default; the canonical LPR specification §15 now records the same decision.
- Each pair's enabled and tradingEnvironment remain authoritative for market route eligibility.
- Enabling the strategy in configuration does not start Harvester, open an exchange connection, or authorize a TESTNET/LIVE session.
- This is no longer a scenario-contract blocker. Do not revert to the historical disabled-default checkpoint.

### 13.3 Third-asset commission valuation — RS-010 BLOCKED

- Fee arithmetic examples exist.
- The authoritative runtime quote-value source is unresolved.
- `thirdAssetFeeQuoteValue` is not part of the validated operator config contract.
- Missing/ambiguous valuation must fail closed; it is not zero.
- Do not add a fabricated conversion rate, ticker lookup, config property or test default.

### 13.4 Dust and exchange-filter behavior — specified contract, not a blocker

The LPR specification distinguishes a candidate SELL order that violates an exchange filter from a residual remaining after a successfully completed cycle. These are different events and must have different scenario outcomes.

**Candidate SELL filter violation:**

- Any candidate SELL violating a supported price/quantity increment, minimum/maximum price, minimum/maximum quantity or minimum/maximum notional filter latches global sticky STOP.
- Do not adjust price/quantity, increase legacy allocation, split the SELL, retry automatically or reinterpret the candidate order violation as dust.
- Missing required filter metadata also fails closed/STOPs according to the approved market contract.

**Residual after successful cycle:**

- Only after the SELL is terminal and fully reconciled, all canonical fills/commissions/proceeds/reservations are resolved, and the recovery and combined-cycle profitability gates pass; legacy P&L remains diagnostic, may a precisely identified residual that cannot be sold solely because of current exchange quantity/notional filters be classified as retained bonus dust.
- Record the exact residual quantity and the specific limiting quantity/notional filter.
- Retained bonus dust remains in the account but is permanently excluded from all future LPR cycle calculations: it is not recovery inventory, not legacy inventory, not part of a later SELL target, not part of later profitability, and not counted again as available LPR inventory.
- Ordinary sellable residual is not dust and cannot be hidden or discarded.
- Price-filter failures, unavailable commission valuation, incomplete fill/order reconciliation, active reservations and other unresolved accounting/risk conditions are not dust and block successful completion.
- Dust classification cannot bypass the combined profitability gate.

**Smaller remainder versus final residual:**

- A remaining authorized legacy quantity smaller than configured sellQuantity may be sold as the legacy component of the current cycle SELL if it is Spot-available/unreserved and all independent profitability and exchange filters pass. Use the smaller actual quantity; never round up, force, silently discard or classify an ordinary sellable remainder as dust.
- A separate final residual from an already completed recovery cycle, with no new BUY, remains unresolved/deferred. The smaller-remainder rule does not authorize that standalone liquidation.

These distinctions are specified in the LPR domain contract and must be scenario-tested. They are not owner-decision blockers. The STOP policy blocker is resolved in §13.1; RS-009 remains SPECIFIED until its new scenario evidence is implemented and verified.

### 13.5 Workflow-to-evaluator cycle-state defect — fixed in merged PR #1815

Issue #1809 identified that the real accounting workflow emitted an accumulating cycle-state projection without the canonical domain invariant fields. The default SELL evaluator therefore rejected the workflow snapshot before it reached the SELL planner.

The production fix is isolated in [PR #1815](https://github.com/45s/coinzilla/pull/1815), separate from this scenario initiative. It uses the canonical cycle-state factory at the application boundary, preserves the sole SELL identity for submitted cycles, and does not reinterpret unresolved outcomes as accumulating.

The new composed cases in `test/scenarios/legacy-position-reducer-sell-planner.scenario.test.js` use the real accounting workflow and real default SELL evaluator. They prove:

- An eligible mixed SELL reaches the planner and submits exactly `1.01 ZRO` (1.00 recovery + 0.01 verified legacy), preserving cycle and Position identity.
- Missing verified Spot custody reaches the actual custody guard and produces zero broker submissions.
- Existing account orders, STOP, market pause and incomplete reconciliation take precedence over SELL submission.
- The test uses only deterministic BUY-policy and broker-submit port controls; it does not bypass the workflow, domain validator or default SELL policy.

TDD evidence:

- RED: test-first head `65761e992c86e2fd59bdc0811ab8737dbf3c6a31` failed with `UNEXPECTED_OR_UNMODELED_CONDITION` from the malformed workflow cycle-state projection.
- GREEN: the three composed workflow cases in merged PR #1815 passed Harvester Targeted Tests and all six workflows on exact PR head `20963617c9d9d73c31b47865e0aa34c4a966cc8e`.
- PR #1815 is merged. PR #1823 was later closed unmerged as superseded by [merged PR #1852](https://github.com/45s/coinzilla/pull/1852), merge commit `ef5f5e25b0994f244eb6b29b62f5d48235df4544`. Do not mark RS-003 VERIFIED until every approved RS-003 requirement is covered and independently reviewed; suite registration or merge status alone is insufficient.

PR #1815 is merged at `cbf07da54fd2e14fbeb3f96d4d9f8efe48d597c2`; its exact PR head `20963617c9d9d73c31b47865e0aa34c4a966cc8e` passed all six workflows. The prerequisite is unblocked, but RS-003 remains PARTIAL because the full matrix is not complete. The original PR #1823 added registered DOMAIN cases RS-003-001…008, matching approved playbook §11.1 cases 1–8: additive configured legacy slice, smaller authorized remainder, recovery-only planning after legacy exhaustion, below/equal/above verified Spot quantity boundaries, shared Portfolio subtraction across markets/CG+LPR positions, account-wide existing SELL reservations with snapshot baseline, same-market LPR/CG plus cross-market CG reservations, and exact recovery/legacy allocation of one canonical SELL Fill. Those records were transferred into merged PR #1852; PR #1823 is closed unmerged. RS-003-001…003 call `calculateLegacyPositionReducerSellPlan`; RS-003-004/005 call `calculateVerifiedLegacySpotAllocation`; RS-003-006 composes multiple CanonicalOrders, `calculateAccountSnapshotBaselines`, `allocateStrategyOrderCommitments` and `allocateOrderCommitments`; RS-003-007 verifies same-/cross-market ownership and reservation behavior; RS-003-008 calls `createMixedSellFillAllocation` and asserts exact 400+1 gross base, quote proceeds and quote commission conservation. The planner cases derive legacy average cost from `legacyPosition.invested / legacyPosition.quantity`; no separate average-cost configuration input exists. The DOGE/USDT amounts are illustrative fixture values, not pair defaults or fee policy. These cases do not claim reservation races, full TradingRules boundaries, other commission assets, multi-Fill atomicity, durable reservation or dust coverage.

## 14. Implementation roadmap: exact AI-agent execution sequence

This is the approved test-only implementation sequence. Deliver one focused PR per stage, targeting `develop`. Every new scenario test file must be added to `apps/harvester/package.json` under `config.targetedTestFiles` (paths relative to the Harvester package root). A discovered production defect is not fixed inside #1780: preserve the failing evidence and use a separate owner-authorized production issue/PR.

### PR 1 — Registry, schema, traceability and thin runner

**Status: IMPLEMENTED; exact-head verification PASSED — [PR #1819](https://github.com/45s/coinzilla/pull/1819), exact head `06786f5a3c01f87b5e5d30e945ec7e8662f4b75b`.** All five exact-head workflows pass; the targeted scenario file passes 13/13 and the full Harvester suite passes 2,743/2,743. Harvester coverage is 90.60% lines / 83.71% branches / 96.07% functions. The initial registry/catalogs, immutable scenario record helper, traceability validator, ordered DOMAIN runner, execution report and targeted-test registration are implemented. `RS-004-011` remains **TEST-MAPPED**, not VERIFIED, pending independent assertion-level review and evidence against the approved business oracle. Its original test/registry foundation in PR #1819 was superseded through #1823 and transferred into merged PR #1852; merge/CI does not by itself promote the scenario to VERIFIED. No application runner, production behavior, config or exchange operation is included.

- **Objective:** prove the framework with one real LPR domain scenario before expanding the matrix.
- **Scope:** implement stable family/case records, schema validation, rule/decision/state/invariant catalogs, ordered Given/When/Then steps, a thin DOMAIN runner, evidence output, and one registered `RS-004-011` all-gates-pass scenario.
- **Files:** add only the necessary planned files: `test/scenarios/legacy-position-reducer/registry/{index,define-scenario,validate-registry,config-fields,domain-rules,decisions,states,transitions,invariants}.js`; `runners/{execute-scenario-steps,run-domain-scenario}.js`; `scenarios/profitability.js`; `registry-and-runner.scenario.test.js`. Update `apps/harvester/package.json` targeted-test registration, this playbook, #1780 and the Harvester roadmap.
- **Tests:** duplicate/unknown IDs, broken references, malformed records, missing fields, invalid status/ownership; run the real `calculateLegacyPositionReducerProfitability()` for RS-004-011 and assert all applicable gates using an independent exact-decimal oracle.
- **Acceptance:** the real domain path runs; detailed assertion messages exist; the execution report names the case, exact test mapping, status, evidence and result; the runner does not auto-promote status; no production/config/runtime behavior changes.
- **Dependencies:** merged #1779 methodology, #1780 matrix/case IDs, existing Harvester Node test conventions and exact-decimal utilities.
- **Out of scope:** application runner, fake broker/store, all-family pre-registration, mass migration of PR #1793 tests, new dependencies, production changes and exchange operations.
- **Exit:** one scenario is registered and executed; registry failures are tested; exact-head checks pass; issue/roadmap record the next P0 case and exact SHA.

### PR 2 — RS-001 and RS-002: authorization/custody and BUY accounting

- **Objective:** prove legacy basis, verified Spot custody, recovery BUY eligibility and canonical BUY accounting are distinct and fail closed.
- **Scope:** operator-declared basis; immutable average cost; Spot total versus free balance; Portfolio-owned base; EARN/off-Spot and external/manual isolation; shared reservations; BUY intent, full/partial/multiple fills, base/quote/zero/multiple supported fees, identity conflicts, ownership, overfill, unknown outcomes, investment cap and pair-budget isolation.
- **Files:** add `scenarios/authorization-custody.js`, `scenarios/buy-accounting.js`, `authorization-custody.scenario.test.js`, `buy-accounting.scenario.test.js`, and the thin `runners/run-application-scenario.js`; extend `registry/index.js` to include every RS-001/RS-002 record and update `apps/harvester/package.json` only for the new test files. Exercise `legacy-position.js`, `legacy-spot-allocation.js`, `legacy-accounting-state.js`, `evaluate-buy-decision.js`, `create-legacy-position-reducer-action-authorizer.js`, `strategy-account-balance-context.js`, `allocate-order-commitments.js`, `order-ownership.js`, `order-registry.js`, `create-legacy-position-reducer-accounting-workflow.js`, `order-event-workflow.js`, `create-user-data-event-transition.js` and `reconcile-terminal-order-fills.js`.
- **Tests:** DOMAIN for basis/custody; APPLICATION with the real accounting workflow, shared Portfolio/OrderRegistry and deterministic fake external ports only where identity/acknowledgement/reservation is the behavior. The registry contains all 14 RS-001 records and all 20 reserved RS-002 business-matrix IDs (001–003 and 005–021), plus cross-cutting application case RS-002-004 for #1780 J.01. Do not count pre-existing workflow tests as scenario evidence.
- **Current evidence (PR #1823 working tree):** RS-001 is PARTIAL: all 14 cases are registered and mapped; the stale-snapshot freshness subcases in RS-001-010 and RS-001-014 remain BLOCKED because the canonical account snapshot has no authoritative freshness marker. RS-002 has 15 of its 20 reserved business-matrix IDs TEST-MAPPED and five PARTIAL (RS-002-002, -006, -012, -015 and -018); no reserved RS-002 parent case remains wholly BLOCKED. Cross-cutting RS-002-004 is also TEST-MAPPED. RS-002-017 now composes acknowledgement-before-fill, fill-before-acknowledgement and immediate terminal acknowledgement through the production order-event workflow and real LPR accounting workflow. Remaining partial blockers are application authorization/account snapshot, unfilled partial-order commitment, successful third-asset valuation, overfill/TradingRules enforcement, and reconciliation of an owned UNKNOWN BUY while STOP is latched. These are not VERIFIED; this task did not execute the tests or CI.
- **Acceptance:** exact independent net-base/quote-cost oracles; base and quote fees are accounted; zero and multiple fee records are covered; identical replay is a no-op; conflicting facts and wrong ownership fail without mutation; no synthetic inventory or legacy-basis rewrite. The mapped application cases also assert LPR/CG Position isolation, investment-cap boundaries, active-order suppression, durable unknown-submission facts, shared quote-budget isolation, and all three BUY acknowledgement/fill event orderings through the production event workflow. Keep the explicitly blocked subcases PARTIAL until their real owning boundaries are composed and tested.
- **Dependencies:** PR 1; #1780; actual shared Portfolio, account snapshot and commitment contracts.
- **Out of scope:** production policy/runtime changes, mixed SELL planning, STOP changes, restart/replay, successful third-asset valuation, config changes, broker network calls and exchange operations.
- **Exit:** every unblocked RS-001/002 case has exact evidence; blocked cases retain reasons; targeted/full Harvester tests and required exact-head CI pass.

### PR 3 — RS-003 and RS-004: mixed SELL planning and profitability

- **Objective:** prove the exact additive SELL plan and all independent profitability gates.
- **Scope:** recovery net quantity + eligible legacy slice; smaller remainder/exhaustion; verified unreserved Spot; shared reservations; allocation split; fee reserves/gross-up; maker/taker order type; tick/step/min/max filters; minimum notional; exact net proceeds; both profitability eligibility gates plus legacy P&L accounting; no-submit behavior; post-completion dust distinction.
- **Files:** add `scenarios/mixed-sell-planning.js`, `scenarios/profitability.js`, `mixed-sell-planning.scenario.test.js`, `profitability.scenario.test.js`; update targeted-test registration. Exercise `calculate-sell-plan.js`, `calculate-profitability.js`, `evaluate-sell-decision.js`, `create-legacy-position-reducer-transition-evaluator.js`, the action authorizer and shared allocator.
- **Tests:** real DOMAIN planner/evaluator/profitability with independent decimal oracles; assert exact price, quantity, order type, fee reserve, net proceeds, split, filter result and broker non-submission. Include exact/adjacent thresholds, precision, tiny serialized quantities and missing metadata.
- **Acceptance:** all unblocked RS-003/004 cases have stable IDs/tests; neither allocation subsidizes another; all supported fees are netted; filter violation follows the approved STOP contract; dust is only post-successful-completion quantity/notional residual. Full application wiring must use the real workflow snapshot.
- **Dependencies:** PR 1/2; canonical LPR §§3/5/8/9; #1809 for the workflow-to-evaluator proof. If #1809 is not fixed, keep that application case BLOCKED—never inject a canonical state to claim end-to-end coverage.
- **Out of scope:** production fixes under #1780, order submission lifecycle, multi-fill commit, third-asset valuation, restart/replay, standalone residual liquidation and exchange operations.
- **Exit:** planner/economics boundaries have independent expected values; #1809 is fixed separately or remains an explicit blocker; exact-head checks pass.

### PR 4 — RS-005 and RS-007: one SELL lifecycle and unknown outcomes

- **Objective:** prove one SELL per cycle and no blind retry under unknown outcomes.
- **Scope:** durable reservation/identity boundary, broker-call count, repeated evaluation, acknowledgement, timeout before/after acceptance, active/terminal/not-found/failed lookup, partial-fill staging, terminal reconciliation and reservation release. Keep open `PARTIALLY_FILLED` distinct from terminal cancel/expiry with prior fills.
- **Files:** add `scenarios/sell-lifecycle.js`, `scenarios/unknown-outcomes.js`, `sell-lifecycle.scenario.test.js`, `unknown-outcomes.scenario.test.js`; update targeted-test registration. Exercise `cycle-state.js`, `lifecycle-decision.js`, `lifecycle-state.js`, `create-legacy-position-reducer-order-submitter.js`, `legacy-position-reducer-order-callbacks.js` and the accounting workflow.
- **Tests:** DOMAIN state/transition tests; APPLICATION real submitter/workflow with deterministic broker/store fakes and a recorded broker-call log. Cover every RS-005/007 case, including identity conflicts, duplicate delivery, lookup outcomes, partial/cancel races, incomplete reconciliation and persistence failures.
- **Acceptance:** at most one SELL submission per cycle; original identity persists; reservation is created/retained/released only at approved boundaries; no replacement SELL/next BUY/reset; required reconciliation continues while STOP is active.
- **Dependencies:** PR 1–3; existing durable intent/outcome and OrderRegistry contracts; #1809 only if the tested path traverses the real default evaluator.
- **Out of scope:** STOP resolution, process restart/replay, new retry/replacement behavior, production policy changes and exchange operations.
- **Exit:** application evidence proves broker calls, identity and reservation behavior for unblocked cases; exact-head tests/CI pass; remaining blockers are linked.

### PR 5 — RS-006: multi-fill reconciliation and atomic accounting

- **Objective:** prove exact-once recovery/legacy allocation over the complete canonical SELL Fill set and atomic projection commit.
- **Scope:** multiple partial fills; REST/stream permutations; duplicates/conflicts; incomplete history; base/quote commissions; exact allocation; Portfolio + legacy atomicity; durable completion; reservation and registry publication boundaries; post-fill adverse profitability.
- **Files:** add `scenarios/mixed-sell-accounting.js`, `mixed-sell-accounting.scenario.test.js`; update targeted-test registration. Exercise `mixed-sell-fill-allocation.js`, `mixed-sell-fill-reconciliation.js`, `mixed-sell-fill-accounting.js`, `legacy-position.js`, `create-legacy-position-reducer-accounting-workflow.js` and `record-legacy-position-reducer-mixed-sell-reconciled.js`.
- **Tests:** real DOMAIN allocation/accounting plus APPLICATION workflow with canonical OrderRegistry, controlled event delivery and persistence failure injection. Assert Portfolio, legacy state, Fill identities, terminal order, cycle, reservation, durable fact and registry publication before/after every failure.
- **Acceptance:** identical Fill replay is a no-op; conflicting facts reject atomically; incomplete history cannot commit; both projections remain unchanged on either-side failure; reservation remains held; confirmed fills are never discarded for failed profitability.
- **Dependencies:** PR 1–4 and existing durable completion/shared Portfolio contracts.
- **Out of scope:** restart/replay, automatic repair, third-asset valuation, standalone liquidation and production policy changes.
- **Exit:** every unblocked RS-006 case has multi-Fill/atomicity evidence; targeted/full tests and exact-head CI pass.

### PR 6 — RS-008: CG/LPR shared account concurrency

- **Objective:** prove physical account resources are shared once while strategy ownership, Positions and budgets remain independent.
- **Scope:** same/different markets; shared quote/base commitments; budget isolation; immutable order/Fill ownership; serialized decisions; market-data subscription deduplication; pause/STOP isolation; external/manual order isolation; LPR compliance with the shared market-owned volatility gate; account-scoped blocker precedence over all market-level exceptions.
- **Files:** add `scenarios/shared-account-concurrency.js`, `shared-account-concurrency.scenario.test.js`; update targeted-test registration. Exercise `allocate-order-commitments.js`, `strategy-account-balance-context.js`, `strategy-order-commitments.js`, `src/bootstrap/config/resolve-harvester-options.js`, `src/bootstrap/start-harvester.js`, `src/domain/market/create-market-volatility-protection-eligibility.js`, `src/use-cases/conservative-trading-engine.js`, `src/use-cases/create-candle-history-service.js`, `src/use-cases/create-submission-gate.js`, `src/use-cases/volatility-protection-workflow.js`, the LPR action authorizer/accounting workflow and actual shared market-subscription coordinator.
- **Tests:** shared allocator DOMAIN tests and APPLICATION tests with real engine composition, two independent Positions and deterministic concurrent event ordering. Assert LPR-only market gate availability, shared LPR/CG protection eligibility, conflicting config rejection, disabled-market behavior, volatility-only recovery-SELL exception and owned-BUY-only cancellation (no SELL/manual cancellation) without reimplementing volatility calculations. Do not create a fake allocator or second Portfolio.
- **Acceptance:** no double-spend/oversell/duplicate custody/cross-strategy budget borrowing; each Fill has one owner; serialized decisions are deterministic; one strategy's policy state cannot silently change another's; LPR cannot bypass the shared market-volatility gate or own a duplicate volatility engine; an ACCOUNT-scope blocker prevents every broker submission, including shutdown recovery SELL.
- **Dependencies:** PR 1–5 and existing shared Trading Engine, Portfolio and OrderRegistry contracts.
- **Out of scope:** new shared infrastructure, provider migration, new strategy policies, volatility calculations/candle-history/state-machine implementation (owned by market-level tests), any LPR-specific volatility engine and live exchange concurrency.
- **Exit:** all unblocked RS-008 cases have same/different-market evidence; exact-head tests/CI pass; catalog/issue/roadmap reflect actual evidence.

### PR 7 — RS-009: STOP and failure atomicity

- **Objective:** prove the owner-approved investment-only STOP contract end to end.
- **Scope:** block new BUY spending; permit otherwise-valid recovery SELL only when the cycle's sole SELL lifecycle remains unused and no stronger ACCOUNT-scope blocker is active; continue existing-order reconciliation and exact-once confirmed-fill accounting; expose explicit evidence-backed administrator resolution through the trusted operator facade.
- **Files:** add `scenarios/stop-and-failures.js`, `stop-and-failures.scenario.test.js`; update targeted-test registration. Exercise `stop-decision.js`, `lifecycle-decision.js`, `lifecycle-state.js`, `create-legacy-position-reducer-stop-workflow.js`, `create-legacy-position-reducer-accounting-workflow.js`, `resolve-legacy-position-reducer-stop.js`, and `create-harvester-operator.js`.
- **Tests:** DOMAIN policy gates and APPLICATION durable STOP/reconciliation with deterministic ports; inject malformed/conflicting evidence, persistence/projection failures, duplicate/out-of-order events and post-fill adverse outcomes. Assert no BUY submission, valid eligible SELL submission, no second/replacement SELL, first STOP evidence, reservation conservation and continued reconciliation. Prove authorized manual resolution and unauthorized rejection.
- **Acceptance:** no additional BUY spending while STOP is active; all independent SELL gates remain intact; an ACCOUNT-scope blocker overrides the recovery-SELL allowance; reconciliation and exact-once accounting continue; only an authorized administrator can clear STOP after complete evidence and durable acknowledgement; no automatic clear/resume occurs.
- **Dependencies:** owner decision recorded in [#1780](https://github.com/45s/coinzilla/issues/1780); PR 1 and relevant PR 4/5 evidence; existing durable STOP workflow.
- **Out of scope:** restart/replay, automatic restoration, automatic STOP clearing, new retry/replacement policy, standalone final-residual liquidation, and any behavior outside the owner decision.
- **Exit:** RS-009 leaves SPECIFIED only when the complete scenario suite and exact-head verification are recorded; it becomes VERIFIED only after merge to develop and required CI evidence.

### RS-010 — deferred capability dispositions; not an implementation PR

- **Objective:** preserve unsupported capabilities without implying product support.
- **Scope:** register `RS-010-001` through `RS-010-007` as explicit BLOCKED/UNSUPPORTED disposition records. Add only tests for the disposition and absence of unsafe side effects.
- **Files:** `scenarios/deferred-capabilities.js` under the PR 1 registry; #1780 and this playbook only when an owner-approved contract/source changes.
- **Tests:** assert no broker call, Portfolio mutation, reservation release, synthetic restored state, fabricated third-asset conversion or standalone residual SELL.
- **Acceptance:** each deferred ID has a reason and unblock condition; no report claims unsupported behavior is implemented.
- **Dependencies:** PR 1 registry and a separate owner-approved product issue/specification for each capability.
- **Out of scope:** runtime implementation, restart/replay activation, fee valuation invention, automatic STOP resolution and standalone liquidation.
- **Exit:** all deferred IDs remain visible and explicitly blocked until their own approved contract is implemented and proved.

### 14.1 PR sizing and commit discipline

- One coherent family or a small tightly coupled group per PR.
- Keep test-only scenario work separate from production bug fixes when that improves review and preserves issue ownership.
- If a scenario exposes a real defect, capture the reproduction and exact failure first; create/update the production issue; fix the smallest behavior boundary with TDD.
- Never weaken an assertion or alter an expected oracle to make CI pass.
- Work only on a feature branch based on latest develop and target develop. Never push directly to main/develop.
- Never force-push, rewrite history or bypass branch protection; use normal incremental commits.
- Leave every PR open for owner review/merge. Never merge or enable auto-merge.
- Update #1780 after every material matrix/evidence change; update the repository catalog when human-readable status/mapping changes.
- Keep the Harvester roadmap concise and synchronized with the current phase/blockers.

## 15. Coverage, evidence and generated reporting

### 15.1 Use the shared status vocabulary

Use the exact vocabulary in [Domain Scenario Testing Methodology](../../../../../docs/testing/DOMAIN_SCENARIO_TESTING.md):

| Status | Meaning | Promotion rule |
| --- | --- | --- |
| `SPECIFIED` | Behavior and expected result are documented; no accepted test mapping yet | Scenario definition reviewed |
| `TEST-MAPPED` | Candidate file/case is linked; assertion review or exact evidence is incomplete | Named test exists; not coverage proof |
| `VERIFIED` | Assertions reviewed against authority and independently derived oracle; exact named tests passed on recorded SHA | All required subcases and evidence complete |
| `PARTIAL` | Some required behavior is proved; missing subcases are explicitly listed | Never promote based on test count |
| `MISSING` | No adequate new scenario proves the behavior | Initial state for new matrix rows |
| `BLOCKED` | Contract, source of truth or prerequisite is unresolved | Explicit blocker and owner-unblock condition |
| `UNSUPPORTED` | Behavior is outside current supported contract | Cite the contract and do not invent support |

Do not introduce parallel status names such as COVERED or IN PROGRESS. Work progress belongs in issue checklists/PR state; scenario evidence uses the shared vocabulary.

### 15.2 Evidence record

A VERIFIED case must record:

- Scenario ID and family.
- Exact test file and named test title.
- Exact command that ran the case.
- Exact 40-character commit SHA.
- Result for the exact test.
- Assertion/oracle review confirmation.
- Relevant exact-head required CI result for the PR.
- PR link and merged commit SHA.
- Any skipped tests and why.

Do not use a prior SHA, branch name, test count or PR merge status as a substitute for exact-head evidence.

### 15.3 Coverage is a matrix, not a percentage

Report coverage by family, individual scenario ID, required subcase, rule/decision/state/transition/invariant, configuration field, test layer, exact test case, evidence status and blocker.

The report must show missing/blocked/unsupported rows, not hide them in an aggregate percentage. A row with one happy path and five missing adversarial cases remains PARTIAL.

### 15.4 Generated report design

The report generator consumes:

1. Checked-in scenario registry.
2. Actual test-runner result data.
3. Explicit human-reviewed oracle/authority status.
4. Exact SHA and CI metadata recorded for that run.

It must not infer VERIFIED merely from registry presence or a test file existing. If the runner cannot supply reliable named-case results, report TEST-MAPPED or PARTIAL and explain the evidence limitation.

## 16. Documentation and issue synchronization contract

These documents/issues have different roles. Keep them synchronized without duplicating full content.

| Artifact | What must be updated | What must not be copied into it |
| --- | --- | --- |
| This playbook | Framework/schema/authoring contract, family instructions, file-tree changes, phase sequencing, persistent blockers | Every test run or complete issue history |
| LPR specification | Only owner-approved business contract changes | Test implementation progress |
| LPR implementation roadmap | Production implementation phases and dependencies | Scenario matrix details unless a source-backed blocker affects implementation |
| Harvester ROADMAP.md | Short scenario phase, active issue, current blocker and next PR | Full scenario tables or every test case |
| #1780 | Full live matrix, every subcase status, named test mapping, blocker, PR, exact SHA/CI and next action | Generic scenario methodology |
| #1779 | Shared methodology only; completed dependency should remain closed | LPR matrix and test progress |
| #1783 | Repository catalog status and cross-domain navigation work | Detailed LPR case-by-case matrix |
| #1809 | Production workflow-to-evaluator defect and its production fix evidence | General LPR scenario framework |
| SCENARIO_CATALOG.md | Concise LPR family descriptions/status and links to playbook/#1780 | Full implementation playbook |
| DOMAIN_TEST_INVENTORY.md | Supplemental source/existing-test inventory and explicit no-credit rule | New scenario registry or duplicated matrix |
| critical-behaviors.json | Existing critical module/test contract when its ownership genuinely changes | LPR scenario registry |

### 16.1 Update triggers

Update affected documents/issues in the same logical PR when:

- A scenario family, subcase or status changes.
- A new test file/case is added, renamed or removed.
- A source defect is discovered.
- A contract blocker is found or resolved.
- A scenario is promoted to VERIFIED.
- A config field, decision, state, transition or invariant changes.
- A phase/priority/next action changes.
- A PR is merged and its exact evidence becomes final.

### 16.2 Issue update template

Every material #1780 update must state:

~~~markdown
## Checkpoint — YYYY-MM-DD

- Develop SHA:
- Scenario IDs changed:
- Current status:
- New/changed test file and exact case:
- Production source affected (if any):
- Independent oracle reviewed:
- Exact test command/result:
- PR head SHA:
- Required CI result:
- Merge commit (if merged):
- Remaining subcases:
- Blockers/owner decisions:
- Documentation synchronized:
- Next action:
~~~

Never write "all scenarios covered" without a row-by-row audit. Never leave a stale PR head or pre-merge status in the current-state section.

## 17. AI-agent task procedure: from request to review-ready PR

An agent asked to "implement LPR domain scenarios" must execute this sequence without relying on chat history.

### Step 1 — Repository and current-state audit

1. Read root and Harvester AGENTS files. Do not run a Task Preflight command or create a preflight attestation; Harvester AGENTS explicitly says it is not a required development step.
2. Read applicable task checklist, engineering standards, AI workflow, TRADING_FIRST, Harvester roadmap, this playbook, LPR spec, LPR implementation roadmap, shared methodology and scenario catalog.
3. Fetch current develop SHA and check whether the working branch is based on it.
4. Read #1780 and its latest comments; identify the next unchecked P0 subcase.
5. Read related open issues, especially #1809 and any newly linked blocker.
6. Inspect current production source, relevant consumers, current scenario files, package test registration and test support.
7. Verify that no source path, state, enum, config field or previous PR status in this document has become stale.
8. Select one coherent scenario slice; do not start implementation until the exact expected business outcome is written.

### Step 2 — Define the scenario before coding

For each case:

1. Assign stable ID.
2. Link exact specification section/approved decision.
3. Set priority and test layer.
4. Record all relevant config fields and rule/decision/state/transition/invariant IDs.
5. Write Given with complete ownership, basis, custody, Portfolio, order, reservation and STOP facts.
6. Write ordered When events with canonical identities and exact decimal strings.
7. Derive Then independently, including all money/quantity/state/accounting outputs.
8. Write MustNot assertions for dangerous side effects.
9. List boundary, duplicate, conflict, reorder, partial, timeout and failure variants.
10. Name production source paths and exact test case.
11. If any expected behavior is disputed or unsupported, mark BLOCKED/UNSUPPORTED and stop that case.

### Step 3 — Choose the smallest correct layer

- Pure rule/calculation/state/accounting claim: DOMAIN.
- Broker call, persistence, order identity, reservation, event ordering or workflow claim: APPLICATION.
- Restart/replay: UNSUPPORTED until separately authorized.
- Never mock the production component whose behavior is the subject of the scenario.

### Step 4 — Implement test-first

1. Add the smallest canonical fixture needed.
2. Write the readable scenario using real production components.
3. Establish RED if behavior is absent/incorrect; if it passes immediately, inspect whether the intended production path was truly exercised.
4. Keep expected financial values independent.
5. Assert complete relevant state and forbidden side effects; every assertion needs a detailed diagnostic message.
6. Register every new scenario test file in `apps/harvester/package.json` under `config.targetedTestFiles`. Paths are relative to the Harvester package root (for example, `test/scenarios/legacy-position-reducer-profitability.scenario.test.js`). The targeted-test runner rejects missing, duplicate, absolute or out-of-package paths.
7. Run the narrowest targeted test. Canonical commands:

~~~bash
# One scenario file (from repository root):
pnpm --filter @coinzilla/harvester exec node --test --test-reporter=spec test/scenarios/legacy-position-reducer-profitability.scenario.test.js

# All configured Harvester targeted regression files, including registered scenario files:
pnpm --filter @coinzilla/harvester run test:targeted

# Full Harvester package test suite:
pnpm --filter @coinzilla/harvester test
~~~

8. Fix a genuine defect only within an explicitly scoped production issue/PR; do not weaken the test.
9. Run relevant broader tests and repository checks as appropriate. The root package manager is pinned to `pnpm@12.11.2`; use the repository-pinned toolchain, not npm/yarn.
10. Keep scenario tests deterministic and offline. Do not run `testnet:*`, live broker commands, order placement/cancellation or credential-backed scripts as part of scenario verification.

### Step 5 — Record evidence and synchronize

1. Update registry and traceability.
2. Update #1780 with exact scenario ID, case title, status, missing subcases and evidence.
3. Update catalog LPR entry if its human-readable status or mapping changed.
4. Update Harvester roadmap phase/next action.
5. Update domain inventory only if its supplemental source/test mapping changed.
6. Update or link a production issue when a real implementation defect was exposed.
7. After every material scenario decision, discovered defect, test result or evidence change, update the owning issue and affected docs immediately; do not batch important evidence until the end.
8. Commit and push; synchronize branch with latest develop.
9. Verify exact PR head and GitHub Actions results.
10. Keep PR open for owner review and merge.
11. After merge, record merged SHA and re-check issue/docs freshness.

### Step 6 — Stop conditions

Stop and mark the affected case BLOCKED if:

- The canonical spec is contradictory or silent.
- Expected financial result cannot be independently derived.
- Current source path/identity/state is unclear.
- Required authoritative custody/fee/market evidence is unavailable.
- A test would need to invent a trading action or lifecycle transition.
- A scenario requires exchange credentials or a TESTNET/LIVE operation.
- A scenario would claim unsupported restart/replay behavior.

Do not stop the entire initiative because one family is blocked; continue independent unblocked P0 families.

## 18. Review checklist for the owner

A review-ready scenario PR should make every applicable answer obvious:

- [ ] Is the scenario derived from the canonical LPR contract, not an existing test?
- [ ] Is the family and case ID stable and unique?
- [ ] Are all input facts visible and exact?
- [ ] Does the test call the real production domain/use-case path?
- [ ] Is the chosen test layer correct?
- [ ] Are expected financial values independently calculated?
- [ ] Are recovery, legacy and combined gates all asserted where relevant?
- [ ] Are actual commission assets and net quantities handled?
- [ ] Are canonical identity, ownership and custody preserved?
- [ ] Are exact before/after projections asserted?
- [ ] Are negative assertions present for dangerous side effects?
- [ ] Are duplicates, conflicts and failure boundaries covered where applicable?
- [ ] Are test helpers mechanical rather than a second implementation?
- [ ] Are all unsupported/blocked subcases explicit?
- [ ] Is every new scenario test file registered in `apps/harvester/package.json` `config.targetedTestFiles`?
- [ ] Does every assertion include a detailed failure message?
- [ ] Does registry validation reject broken references?
- [ ] Does the report distinguish test mapping from verified evidence?
- [ ] Are #1780, catalog, roadmap and relevant inventories synchronized?
- [ ] Is the PR based on current develop, targets develop and left unmerged?

## 19. Frequently asked implementation questions

**Should an agent inspect and grade all existing LPR tests first?**

No. Existing LPR tests remain ordinary regression protection and receive zero scenario-matrix credit. Build the new matrix from the LPR specification and #1780. Inspect existing source/tests only to understand real production composition and avoid duplicating helpers; do not use them as proof.

**Should all scenarios be in one file?**

No. One coherent family module/file, readable test cases, stable IDs. Do not create a mega-test or a Cartesian-product test.

**Should the registry contain every future scenario before the first test is written?**

No. Define stable family/rule/decision/state vocabulary and the first executable records. Expand family modules when their first cases are implemented. The issue matrix still lists the full required behavior from the beginning.

**Can a scenario call a production helper to calculate its expected result?**

No. That would make the test oracle circular. Use an independent exact-decimal derivation.

**Can a DOMAIN scenario prove no broker call occurred?**

No. It can prove no intent/decision was produced. A broker-call assertion belongs to an APPLICATION scenario with the real submitter and a fake broker.

**Can a pure state test prove reservation durability?**

No. It proves only the state function. Durable reservation and release require the real application workflow and a controlled persistence boundary.

**Can a test normalize an invalid production workflow state with a factory?**

Only to isolate a narrower domain planner claim, and the test/documentation must say exactly that. It cannot claim full workflow-to-evaluator coverage. #1809 owns the known wiring defect.

**Should the runner automatically mark a passing case VERIFIED?**

No. It can report execution. Human-reviewed authority, independent oracle, all required subcases, exact SHA and CI evidence are also required.

**Should a blocked scenario be deleted or skipped forever?**

No. Keep it in the registry/matrix with BLOCKED status, exact reason and unblock condition. Unsupported capabilities remain UNSUPPORTED.

**Should LPR inherit Conservative replacement SELL behavior?**

No. LPR has its own one-SELL-per-cycle contract. Shared infrastructure does not imply shared strategy semantics.

**Should the agent add a separate final residual SELL without a new BUY?**

No. The smaller-remainder rule applies to the legacy slice within the current cycle SELL. Standalone final-residual liquidation without a new BUY remains unresolved and must not be invented.

**Should volatility protection be implemented or asserted as an LPR-only state machine?**

No. Volatility protection is market-owned and strategy-neutral. LPR is one strategy route that must respect the market gate; it does not own candle history or volatility state transitions.

**Should the agent change STOP, dust or third-asset policy while writing tests, or revisit the enabled default?**

Do not change STOP, dust or third-asset policy without the required owner decision. The enabled default is already resolved by owner-approved #1713 / merged PR #1711 and is recorded in the canonical LPR specification; do not revert it in a scenario PR.

**Does a merged PR mean the family is complete?**

No. PR #1793 is the initial partial scenario slice. Its four files and exact assertions do not complete RS-001…RS-010.

**Can an agent stop because no local checkout or test runner is available?**

No. Harvester AGENTS requires GitHub repository operations and GitHub Actions as the verification runner when local tools are unavailable. Implement the real changes, open/update the PR, inspect the exact PR-head checks, and fix failures. Never ask the owner to run the tests and never claim success without exact-head evidence.

**What should the next agent do first?**

Read the current #1780 checkpoint and this playbook, verify latest develop, then implement PR 1 (registry/schema/traceability/thin runner with one representative real scenario) unless #1780 has since recorded a different owner-approved next action.

## 20. Current baseline at initial publication

This section is a dated baseline, not a permanent status source. #1780 is the live source for later progress.

- Repository: `45s/coinzilla`.
- Branch: `develop`.
- Audited develop SHA: `a72cfb0fb66461290a8855a6df774dcdd87b2c6e`.
- PR #1795 (shared methodology) is merged. Merge commit: `05deb23a12c56ad64b231f0c59392e6d916447b1`.
- PR #1793 (initial LPR scenario slice) is merged. PR head: `4d59272ea22317b3540d2356082b270328542c7e`; merge commit: `9902d6a01d675a988a40f0fb2130c3eb477675ef`.
- PR #1793 exact-head check runs: all required checks reported success on its PR head; the read-only Binance TESTNET workflow was skipped. The scenario families remain PARTIAL/MISSING/BLOCKED as shown in #1780; successful CI does not make the matrix complete.
- Issue #1809 remains open for the workflow-to-evaluator cycle-state defect.
- Issue #1779 is now closed as completed after shared-methodology PR #1795 merged.
- Issue #1780 remains the primary open LPR scenario matrix.
- Issue #1783 remains the repository-wide catalog tracker; it should point to this playbook but continue to own cross-domain catalog work.

**Baseline warning:** re-fetch current branch, PRs, issues, source files and CI before using any of these statuses in a future task. Do not assume this dated baseline remains current.

## 2026-11-28 — RS-004 profitability input-boundary scenarios

- Added six independently named deterministic domain cases in `test/scenarios/legacy-position-reducer-profitability-input-boundaries.scenario.test.js`: exact legacy break-even, sub-cent legacy loss, exhausted legacy allocation, legacy proceeds with no legacy debit rejected, non-positive recovery basis rejected, and non-positive minimum profit rejected.
- Registered the file in Harvester targeted tests. These are test mappings, not verified scenario evidence; exact-head execution and oracle review remain outstanding.
- No production trading logic or behavior was changed.

## Production LPR BUY execution-fill scenarios — 2026-11-29

The production bootstrap durability path now has independent LPR APPLICATION scenario records under RS-002:

- **RS-002-022** — `production-buy-fill.scenario.test.js`: composes `createHarvesterStartupContext()` with the production `createHarvesterPortfolioContext()`, records the owned submission intent and acknowledgement, then applies the canonical BUY Fill. It asserts one durable intent, acknowledgement and `EXECUTION_FILL_APPLIED` fact; the durable append observes no LPR Position yet; after append completion the Portfolio contains exactly 6,993 LINEA net base and 11.494 USDT actual quote cost; the 7 LINEA commission and immutable strategy/Position/cycle ownership remain explicit; identical Fill delivery is idempotent; a reused canonical Fill identity with changed execution facts is rejected without changing the accepted Portfolio.
- **RS-002-023** — the same APPLICATION test file: injects an `EXECUTION_FILL_APPLIED` append failure and asserts no durable Fill fact, no LPR Position and an unchanged Portfolio reference.

These scenarios are distinct from the production-bootstrap regression tests in `start-harvester.test.js`; those regressions do not receive scenario coverage credit. The scenarios exercise the real production composition and use the existing file-backed Operational State Store with deterministic TESTNET configuration and no broker/network operation.

`start-harvester.js` remains a composition boundary: it passes the execution-fill persistence callback into the LPR accounting workflow. Commission calculation, conversion and accounting policy remain outside bootstrap. Third-asset quote valuation remains unsupported; these scenarios use an actual base-asset commission only.

PR #2019 merged into `develop` at `f679eceda59942c1aede96341c09ca14c60e8083` from final PR head `a481ec848e50e4ec12d3d82b96e5a149b4ecfbd9`; all six required GitHub Actions workflow groups passed on that exact head. The scenarios remain **TEST-MAPPED**, not VERIFIED, pending assertion-level review against the broader RS-002 source-to-test matrix. They do not claim process restart/replay restoration; that remains deferred by the LPR contract.

## 2026-11-30 — RS-005-016 full simple-cycle application scenario

- Registered **RS-005-016** in `test/scenarios/legacy-position-reducer/scenarios/production-simple-cycle.js` and the Legacy Position Reducer scenario registry.
- The exact test lives in `test/scenarios/legacy-position-reducer/production-simple-cycle.scenario.test.js` and runs through `runLegacyPositionReducerApplicationScenario()`; scenario definitions and executable scenario tests stay in the Legacy Position Reducer scenario suite, never in bootstrap or scenario-runner infrastructure. It does not replace the production BUY/SELL evaluators with synthetic decisions.
- Deterministic offline sequence: initial BUY decision/submission and canonical BUY Fill; market at the planned profitability threshold produces one mixed recovery/legacy SELL; a canonical SELL Fill is allocated and reconciled through the production accounting workflow; the durable mixed-SELL fact commits, the sole-SELL reservation releases, the cycle closes, and a distinct next cycle submits its initial BUY.
- This is an APPLICATION scenario and remains **TEST-MAPPED** until the exact PR head passes CI and owner review. It does not make RS-005 or any broader LPR family VERIFIED.
- Explicit boundaries: terminal order snapshots are applied directly to the shared OrderRegistry rather than exercising production user-data stream/REST delivery; restart/replay remains unsupported; third-asset commission quote valuation remains blocked; the historical 7,000 LINEA incident is not reconstructed without authoritative historical market/filter/order facts.
- Tracking: [issue #1780](https://github.com/45s/coinzilla/issues/1780).

### Zero-balance Position after a profitable closed cycle

When a mixed SELL closes a profitable cycle, the accounting workflow resets that Position's recovery cost basis while preserving its quantity and fill history. A fully sold Position remains in Portfolio with zero quantity and zero spend. The next cycle's runtime transition snapshot treats that zero-quantity, zero-spend Position as **no active recovery Position**. If quantity is zero but spent basis is non-zero, preserve the Position snapshot and fail closed until the inconsistency is resolved.

## 2026-12-02 — canonical DSR fixture boundary

Legacy Position Reducer DSR executors must call the same production bootstrap/domain/application composition as Harvester. Replace only external boundaries with run-local simulation. For BUY-fill scenarios, the shared production fixture supports two persistence modes: file-backed Operational State Store for focused integration tests, and a run-local in-memory simulated store for DSR workers. The DSR mode must not call `mkdtemp`, write to the host filesystem, reuse production persistence, or claim disk durability. Both modes exercise the same production startup composition, order ownership, durable-append callback contract, and Portfolio accounting workflow; only the persistence port differs. The canonical scenario test invokes the same DSR executor so it cannot maintain a second BUY-fill algorithm or oracle.

## 2026-12-02 — Legacy Position Reducer DSR inventory execution

The public Legacy Position Reducer Scenario Runner API acceptance discovers the complete canonical inventory (71 scenarios), validates each published input contract, submits every scenario through the process-backed DSR API, waits for completion, and verifies independent assertions and production-function traces. The acceptance also verifies run history through the public detail/list routes. The full 71-scenario inventory and Windows local Scenario Runner integration passed on source head `e588db2e7dc7db2cec952a18d085f0dd9457993e`. The consolidated PR exact head `2036d222a157c070d2ca646cfdd2230bbce9644b` passed all six required workflow groups and merged to `develop` at `965003654577386f7ad815bfd57704a72ced6285`. This proves DSR launchability only. TEST-MAPPED/PARTIAL domain coverage statuses remain unchanged until their independent business assertions and named evidence satisfy this playbook. The DSR worker uses guarded simulation, not OS-level sandboxing, and run-local persistence; it does not prove production disk durability, process-restart restoration, live broker behavior or exchange acceptance.

## 2026-12-24 — operator configuration isolation in LPR runtime tests

The LPR behavior suite no longer reads strategy values from the operator-maintained `legacyPositionReducerPairs` map. The simple-cycle scenario uses its own fixture at `buy-sell-buy/production-simple-cycle/fixture.js`; ARB, ADA and LINEA runtime scenarios use the test-owned fixtures in `scenarios/runtime-factory.js`. These fixtures are deliberately independent from the current operator quantities, budgets, legacy basis, fees and market selection.

The only test that imports the operator map is `test/domain/legacy-position-reducer-config.test.js`. It iterates `Object.entries(legacyPositionReducerPairs)` and checks generic structural/numeric invariants plus token market metadata. It contains no expected market list or exact operator values. Adding, removing, or tuning a valid operator pair must not require changing behavioral scenario inputs, financial oracles, or expected assertions.

## 2026-12-10 — RS-005-016 configured ARBUSDT production-flow correction (superseded 2026-12-24)

The current **RS-005-016** definition supersedes the earlier synthetic ZRO fixture and the 2026-11-30 direct-snapshot description above:

- The original implementation read `legacyPositionReducerPairs.ARBUSDT` from operator configuration. That coupling was removed on 2026-12-24; the current scenario uses a dedicated test-owned fixture and does not import the operator map.
- The market precision used by its offline market metadata is derived from the ARB token specification. The scenario input contains deterministic BUY and SELL price events; accounting results and SELL quantity are produced by the real strategy and accounting functions.
- The HSR test runs the same discovered definition through the canonical Legacy Position Reducer executor. The production runtime dispatch, action authorizer, submission gate, BUY/SELL policy, durable order submitter, mixed-fill allocation, accounting workflow and production user-data event reconciliation remain in the execution path. Market prices, order-book data, an immutable synchronous account-snapshot baseline (using the production authorization read contract), and broker acknowledgements/fills are deterministic offline boundary inputs. The executor must use the production accounting workflow's `getAdditionalTrackedBaseQuantity` and `getAdditionalTrackedQuoteCashFlow` projections for fill-driven deltas; it must not mutate the baseline snapshot or substitute empty arrays; no strategy policy or safety gate is replaced, no exchange is contacted, and no LIVE/TESTNET order is placed. Offline Fill events contain no commission entries, so positive-commission reconciliation and live exchange fees are not claimed by this case.
- The configured legacy inventory remainder is asserted after the mixed SELL; the scenario does not assume that the entire legacy position is sold.
- The scenario remains **TEST-MAPPED**, not VERIFIED. Public HTTP/Dashboard acceptance and broader RS-005 family verification remain separate.

## 2026-12-05 — owner-directed per-business-case folders

The owner has directed that each canonical business scenario be navigable by its ordered trading sequence and own a sibling `scenario.js` and `execution.test.js`. This folder layout supersedes the earlier recommendation not to move files merely to match a proposed tree. Preserve the existing shared `defineScenario({...})` contract, RS-001…RS-010 family/subcase IDs, independent financial oracles, DSR launchability and executor boundaries. Do not create a second scenario schema or duplicate executors.

First migrated APPLICATION case:

- **RS-005-016** — `test/scenarios/legacy-position-reducer/buy-sell-buy/production-simple-cycle/scenario.js`
- HSR proof — `test/scenarios/legacy-position-reducer/buy-sell-buy/production-simple-cycle/execution.test.js`
- Ordered business sequence: confirmed BUY Fill → mixed recovery/legacy SELL → terminal reconciliation and durable accounting → next-cycle BUY.
- The DSR registry imports this same canonical definition. The HSR test imports its sibling definition and executes it through the process-backed HSR host.
- This is a file-layout migration of existing RS-005-016 coverage, not a new trading-policy decision or a claim that RS-005 is fully VERIFIED.

## Automatic discovery for owner-directed per-case folders

For the new per-case layout, the earlier requirement to manually add every scenario test file to `apps/harvester/package.json` is superseded. `scenario.js` definitions are recursively discovered by the strategy registry and composed into the same canonical DSR/HSR registry. The shared targeted-test entry point recursively imports every `execution.test.js`. Individual case folders therefore require no central registry import and no per-case test-list entry. Existing flat scenario test files remain explicitly listed until migrated.

## Scenario-owned configuration and independent runtime outcomes

A production-flow LPR scenario owns its complete strategy configuration in
`given.configuration`. Its executor must pass that configuration into the real
Harvester composition; it must not import or look up the operator's live
`legacyPositionReducerPairs` list. This keeps a scenario reproducible even when an
operator changes the markets enabled for live trading.

HSR owns the external simulation fixture: market metadata and trading filters,
simulated account balances, broker behavior, third-asset fee valuation defaults,
clock, and run-local state. These
are infrastructure defaults, not strategy configuration to duplicate in each
scenario. A configured `legacyPosition` is historical basis/quantity data; it
must never be copied into simulated free balance or treated as proof of Spot
custody. Runtime fixtures that need simulated base inventory declare
`baseBalanceFree` independently; HSR never derives custody from
`legacyPosition.quantity`.

The BUY-lifecycle graphs explicitly seed the configured 1 ARB legacy slice in
simulated Spot custody. They use zero maker/taker fees so these application
graphs isolate order lifecycle and replacement behavior from fee/filter
rounding; fee valuation and base-fee constraints remain covered by the
Legacy Position Reducer sell-plan tests. Therefore a 40/70/80/100 ARB recovery position
expects one 41/71/81/101 ARB mixed SELL respectively (recovery plus the
configured legacy slice).

The scenario's `then` is the independent business oracle. For an initial BUY
it specifies the observed strategy action, exact submitted order, and
pre-fill accounting state. Its second market tick also proves the still-open
BUY is not duplicated. The production graph executor compares structured
expected values (including order arrays and Portfolio state) against facts
captured from the real Harvester runtime and simulated broker. A graph path or
successful worker status alone is not business acceptance.

## 2026-12-08 — HSR initial BUY partial-fill graph

The APPLICATION-layer production-runtime walkthrough `RS-RUNTIME-GRAPH-004` exercises the first partial fill against the same scenario-owned ARBUSDT configuration used by GRAPH-001/003. The submitted BUY is 100 ARB at 0.997 USDT; the simulated exchange reports 40 ARB, so the independent expected execution is 39.88 USDT and the unfilled order remainder is 60 ARB. The confirmed 40 ARB plus the explicitly funded 1 ARB legacy slice receives one 41 ARB SELL while the original BUY remains open.

The HSR proof asserts the production BUY remains `PARTIALLY_FILLED`, only 40 ARB / 39.88 USDT is applied to the Legacy Position Reducer Portfolio, the canonical fill identity is applied exactly once, and exactly one 41 ARB SELL (40 recovery + 1 legacy) is active. DSR exposes GRAPH-004 as a second continuation from GRAPH-001 alongside the existing full-fill GRAPH-003.

**Coverage boundary:** GRAPH-004 through GRAPH-009 are APPLICATION runtime graphs, not a replacement for the RS-002 domain scenario matrix under #1780. They prove one active recovery SELL after the first partial fill, SELL cancellation/reconciliation/replacement after later BUY fills, final SELL coverage after full BUY completion, and preservation of SELL coverage when a partially filled BUY is canceled or expires. GRAPH-009 covers the 40 + 40 ARB branch and an 81 ARB SELL (80 recovery + 1 legacy) while the BUY remains partially filled. They do not cover BUY_REJECTED, commission assets, complete quote/base balance reconciliation, or full quote-commitment/reservation conservation. Do not promote RS-002 or any LPR family to VERIFIED from these graphs.

## HSR BUY lifecycle graph continuation — #2103

The follow-up runtime graph family from PR #2104 contains GRAPH-005 through GRAPH-008: second partial fill (70 ARB executed / 30 remaining), full completion after 40 + 30 + 30 ARB fills, cancellation after a confirmed 40 ARB partial fill, and expiry after the same confirmed partial fill. PR #2105 adds GRAPH-009 for the 40 + 40 ARB branch (80 executed / 20 remaining). Each confirmed BUY fill recalculates the Position's one active recovery SELL; replacement is submitted only after the prior SELL is authoritatively terminal and reconciled. The original BUY remains active until full fill or a terminal broker/shutdown outcome. These are application-level production-flow scenarios, not VERIFIED LPR domain-family coverage. They reuse the GRAPH-004 ARBUSDT configuration and the existing production graph event adapter. BUY rejection remains excluded until a real production event contract exists. Exact-head verification for PR #2104 at `f7397bf7eb16a1fc967f8f400dd1681f162c4b9e` passed its then-current checks; PR #2105 must pass its own exact-head workflows before this extension is considered verified.

## Submission failures before pending-order registration

A Legacy Position Reducer SELL allocation-plan validation failure or failed durable-intent acknowledgement occurs before the shared pending-order registration callback and before broker I/O. Such a failure must be returned without creating a registered active order or misclassifying the unsubmitted order as an UNKNOWN broker outcome. The run-local STOP callback is required once durable SELL-intent persistence is attempted, even if the write fails before acknowledgement, or registration has been attempted. A failed pre-registration intent write must latch STOP without registering an active UNKNOWN order or calling the broker. If the intent commits but cycle reservation fails, retain the intent identity and latch STOP; broker I/O remains forbidden. If a refreshed SELL target has no eligible replacement plan, durably latch the LPR STOP and preserve both the existing active SELL and the original BUY; never cancel coverage without an eligible replacement. Production and HSR compositions must forward the durable `latchLegacyPositionReducerStop` port through `makeOrderEventWorkflow` into `createUserDataEventTransition`; missing wiring must fail closed. SELL-plan previews must also merge per-event and last-runtime price maps; an empty event map must not erase the latest fresh market price. A submitted cycle's preview copy must clear its prior SELL identity and terminal fields before applying the ACCUMULATING invariant; the persisted cycle remains unchanged until cancellation reconciliation succeeds. The canonical scenario and HSR evidence must keep this distinction observable.

## 2026-12-14 — RS-005-016 BUY-fill event must trigger the recovery SELL

The canonical **RS-005-016** scenario verifies the actual event-driven behavior required by the LPR lifecycle:

- After the BUY Fill is durably appended and applied to the shared Portfolio, the LPR order-event workflow returns `reevaluate: true`. The production `createUserDataEventHandler` must consume that signal, refresh the authoritative account snapshot, then invoke `tradingEngine.evaluateLatest({ symbol })` exactly once.
- When the current market price satisfies the real LPR profitability plan and exchange filters, that event-driven evaluation must submit the owned mixed recovery/legacy SELL. The scenario must execute the production `createUserDataEventHandler` orchestration and must not manually dispatch a second market transition after the BUY Fill.
- The deterministic market price is moved to its approved SELL event input before the BUY-fill event is delivered. The actual order returned by the offline broker must be SELL and remain the sole active order after the event.
- Evaluation failures must propagate through the BUY-fill event result. A missing evaluator is a fail-closed composition error, not a successful reevaluation.
- Existing one-active-SELL-per-Position repricing, durable reservation, cancellation/fill-race reconciliation, profitability, ownership and exchange-filter rules remain mandatory. This change does not authorize an unprofitable SELL or weaken any safety gate.
- Regression ownership: [issue #2147](https://github.com/45s/coinzilla/issues/2147). Broader family status remains PARTIAL until the complete #1780 matrix is independently verified.

The previous executor called `makeOrderEventWorkflow` directly, bypassing `createUserDataEventHandler`, and used a no-op evaluator callback plus manual `dispatchAtPrice()` after BUY fill. It therefore did not prove the production post-fill orchestration. Treat that prior evidence as insufficient. The corrected scenario runs the outer user-data handler, asserts account refresh precedes `tradingEngine.evaluateLatest`, and verifies the resulting broker SELL without manual follow-up dispatch.

## 2026-12-10 — terminal partial-BUY post-fill transition

A Legacy Position Reducer BUY that reaches `CANCELED`, `EXPIRED`, or `REJECTED` with a confirmed non-zero execution must first durably latch the buy-admission STOP. After that acknowledgement, its confirmed inventory must enter the same SELL-target comparison used for nonterminal BUY fills. An unchanged active SELL is retained; stale coverage is canceled only through Position/cycle-scoped canonical reconciliation before the queued replacement evaluation. A market-wide pause must not block this required SELL management. If the target genuinely changes, the old SELL must reach canonical terminal reconciliation and racing fills/fees must be accounted before a second account-custody refresh; replacement evaluation stays pending and fails closed if that refresh is unavailable. HSR GRAPH-007 must also assert that this unchanged SELL retains its original order identity and that no canceled/replacement SELL is created; checking only the final active-order count is insufficient to detect unnecessary order churn. The production transition now explicitly routes terminal partial BUYs through the same SELL-target comparison as nonterminal BUY fills, while preserving terminal state if cancellation is deferred. A deferred cancellation explicitly returns `reevaluate: false` and retains the pending replan intent. The post-cancellation refresh has its own stable transition error code so operators can distinguish it from a failed pre-cancellation target preview. The accounting snapshot removes every durable LPR SELL reservation from unreserved Spot legacy quantity, then the hypothetical ACCUMULATING preview restores only the exact current SELL's remaining legacy slice. The restore uses the accounting workflow's cumulative proportional recovery/legacy fill attribution; missing, mismatched or over-consumed reservations fail closed before a replacement target is evaluated. Regression coverage checks proportional mixed-fill attribution, exact order/Position/cycle ownership, and the preview's restored quantity. Transition snapshot assembly keeps active-order discovery and cycle resolution in a dedicated helper so the plan-input reservation logic remains independently auditable. Reservation API methods are grouped behind a focused boundary, and the runtime evaluator resolves preview inputs before resetting the hypothetical cycle state. Test fixtures for missing and over-consumed reservation states remain isolated from the production lifecycle path. The preview resolver also recognizes the exact durably reserved PENDING order while broker acknowledgement is unresolved, preventing a second SELL from being evaluated in that window. Until execution fills are reflected in the canonical order, the full pending reservation remains excluded; once the order's cumulative execution is canonical, only its proportional remaining legacy slice is restored. Ownership/order resolution is isolated from the pure preview-input assembly so strict complexity remains bounded. Preview-only reservation reads disable broker-identity backfill, preserving durable reservation state until the acknowledgement workflow owns that mutation. Runtime preview regressions use the runtime evaluator test suite's imported test runner, while accounting reservation regressions use the accounting suite's own imported test runner. Reservation ownership and allocation-plan validation are split into dedicated helpers to preserve strict complexity limits. Ownership error context omits absent broker IDs so pending-order failures remain typed and serializable. Regression order snapshots copy canonical fields explicitly rather than spreading non-enumerable CanonicalOrder accessors. The pending-order ownership lookup is kept in the same multi-line style as the surrounding accounting boundaries. The partial-fill fixture builder keeps the regression test focused on reservation arithmetic rather than CanonicalOrder construction. The runtime lifecycle submitter now reserves the exact mixed SELL allocation carried by its action, matching the production submitter contract. The refresh callback's established contract treats explicit `{ ok: false }` or a thrown error as failure; successful mutation-style callbacks may return no result. After canonical cancellation and racing-fill reconciliation complete, the workflow refreshes custody again with `RECOVERY_SELLER_SELL_RECONCILED`; a failed refresh leaves the replan pending and does not schedule replacement evaluation. Focused regression tests cover CANCELED, EXPIRED and REJECTED, the STOP-gated entry point, shutdown deferral and deferred cancellation; this is application-level behavior evidence, not a promotion of the LPR domain scenario family to VERIFIED.

### RS-005-016 production user-data event and automatic BUY-fill reevaluation contract

The production-simple-cycle executor must use the production `createLegacyPositionReducerRuntimeDispatch`, `createLegacyPositionReducerAccountingWorkflow`, `createLegacyPositionReducerActionAuthorizer`, and `makeOrderEventWorkflow` functions. Runtime dispatch, accounting, and user-data event processing must share the same runtime state and order registry. Before delivering a confirmed BUY Fill event, the harness supplies the deterministic current market price. The LPR order-event workflow returns its BUY-fill `reevaluate: true` result to the production `createUserDataEventHandler`. That outer handler refreshes account custody and invokes `tradingEngine.evaluateLatest({ symbol })` exactly once; the production runtime evaluator then submits the mixed recovery SELL when profitability and exchange-filter requirements pass. No manual follow-up market dispatch is permitted to manufacture the SELL. A terminal SELL Fill is processed through the production event workflow before the harness invokes the next deterministic market transition for the subsequent BUY. The executor must use the accounting workflow's real `getAdditionalTrackedBaseQuantity` and `getAdditionalTrackedQuoteCashFlow` projections; empty stubs bypass the tracked-balance contract and fail authorization. Generic strategy callbacks outside this LPR scenario must fail fast rather than return successful no-op results. The scenario asserts outer user-data orchestration, account-refresh-before-evaluation ordering, the BUY-to-SELL-to-next-BUY lifecycle, order ownership, terminal fill reconciliation, durable mixed accounting, and exact decimal results.

### RS-005-016 offline fee boundary

The production simple-cycle scenario uses a test-owned ARBUSDT strategy fixture, independent of the operator market map. Its maker/taker fee percentages are zero because its canonical offline BUY and SELL fills carry no commissions. It explicitly supplies a zero third-asset fee valuation. This keeps fixture fee assumptions consistent with simulated fills; it does not alter production fee policy or exchange precision/filter metadata.

## 2026-12-15 — production runtime SELL submission must occur on BUY-fill event

The APPLICATION runtime scenario `RS-RUNTIME-SELL-SUBMISSION-001` previously expected the SELL to be submitted only after a later market tick at 12.3 USDT. That expectation concealed the same contract defect: the confirmed BUY Fill already made a profitable recovery SELL eligible, but the scenario waited for another market event before checking for it.

The scenario now requires the SELL to exist immediately after the production user-data queue drains. Its independent recovery-profit oracle is `(1.999 × 5 + 0.2) ÷ 5 = 2.039 USDT`; the BUY-fill event must submit the SELL at 2.039 USDT while the current market is still 2.0 USDT. A later 12.3 USDT market tick is deliberately sent only after the SELL exists and must preserve the same client order identity, limit price and single submission count.

The runtime scenario now maps the confirmed-fill, actual quote-cost, one-SELL lifecycle, profitable resting-limit, and recovery/legacy/combined profitability rules. It asserts both immediate event-driven submission and no duplicate/repricing after the later market update. Its overall runtime family status remains PARTIAL until the broader runtime readiness and durable production-state acceptance requirements are separately proven. This is offline simulation only; no exchange orders are placed.

### RS-RUNTIME business-rule traceability audit — 2026-12-15

The 16 existing `RS-RUNTIME` scenario definitions previously declared empty `covers.rules/decisions/states/transitions/invariants` arrays. This made runtime scenarios executable but disconnected from the domain business-rule inventory. The consolidated PR now populates those mappings for concurrent account ownership, custom market/quantity configuration, SELL dispatch and profitability, broker unknown/rejected outcomes, durable intent/outcome and reservation failures, partial cancellation, terminal reconciliation, STOP admission, and the profitable resting SELL.

These mappings improve traceability and allow the registry to detect unknown rule identifiers; they are not proof of behavior. The 15 scenarios remain PARTIAL until each mapped assertion is shown to execute the intended production path with independent expected values and exact-head evidence. Unsupported/deferred capabilities remain explicitly blocked rather than being assigned false coverage.

## 2026-12-15 — complete scenario-to-business-rule traceability audit

The audit of the canonical LPR scenario tree found two structural gaps that made the suite look broader than its executable business proof:

1. The 15 `RS-RUNTIME-SELL-*` definitions and 9 `RS-RUNTIME-GRAPH-*` / market-tick production scenarios had empty `covers` metadata, so runtime execution cases were not trace-linked to the LPR domain rule/decision/state/transition/invariant catalog.
2. The shared-account quote reservation and shared-market volatility conflict cases had empty coverage metadata, and RS-003-010/011 (supported exchange filter violation and missing required TradingRules metadata) had empty rule mappings.

The consolidated PR #2149 fills those mappings:

- RS-001 authorization/custody and RS-002 BUY accounting use their family factories' explicit rule and invariant mappings.
- RS-003 mixed SELL planning maps additive legacy allocation, verified unreserved Spot quantity, account-wide commitments, and the recovery plus combined-cycle profitability gates; legacy allocation P&L remains separately reported. RS-003-010 and RS-003-011 now have explicit fail-closed rules for supported exchange filters and required TradingRules metadata.
- RS-004 maps recovery and combined-cycle profitability gates, legacy P&L reporting and the recovery-minimum guard.
- RS-005 maps confirmed BUY-fill lifecycle, immediate profitable resting SELL, single-SELL lifecycle, and terminal/cancel/expire paths.
- RS-006 maps canonical SELL fill identity, mixed allocation conservation and atomic dual projection.
- RS-007 runtime unknown/rejected outcomes map durable intent/outcome, no blind retry, reservation retention and STOP admission.
- RS-008 maps cross-market quote reservation and shared-market volatility configuration agreement.
- RS-009 maps sticky STOP investment-only admission while reconciliation and eligible SELL remain available.
- All 16 RS-RUNTIME scenarios and all 9 runtime graph scenarios now declare their applicable domain rule, decision, state, transition and invariant mappings.

This is coverage traceability, not a blanket VERIFIED claim. The 102 scenario definitions and their 102 execution tests must still prove each mapped contract with independent expected values and production composition where required. Scenarios marked PARTIAL/BLOCKED/UNSUPPORTED retain those statuses until the exact evidence in #1780 is satisfied. In particular, do not infer that a rule is tested merely because it appears in a `covers` array.

### Windows Scenario Runner bounded history acceptance — 2026-12-15

The Windows local API and public Linux DSR acceptances execute every executable LPR scenario and assert each returned run completes with its scenario assertions. The Scenario Runner intentionally retains at most 100 terminal run records; when the 101st executable case completes, the oldest terminal record is pruned. Both acceptances therefore compare authoritative history with the newest 100 completed run identities while still requiring every one of the 101 executable scenario submissions to complete successfully. Each run is checked by its returned run detail at execution time, so bounded retention is not mistaken for a missing scenario execution. The public DSR acceptance collects each completed run ID, fetches that run's detail immediately, and then verifies that the final history collection contains the exact newest 100 identities.

### LPR function coverage hardening — 2026-12-15

Exact PR #2167 coverage run 49648386126 on head 492a0f2a552a6275a88b45c506fbf2dc7dbe4a45 measured **100% function coverage in all 49 production LPR modules**, with each module's unit tests colocated beside its source. The 229-module Harvester critical-coverage gate passed (overall 92.12% lines, 85.92% branches and 96.85% functions). The LPR function result is observed production-source coverage, not a coverage waiver or test-only implementation. The added cases exercise cycle-state projections and lookups, durable reservation preview and ownership resolution, historical Fill fingerprint normalization, serialized queue recovery, BUY execution state access, terminal BUY status/STOP branches, durable reconciliation append failure, terminal-order ownership rejection, SELL preview failure, post-cancellation refresh failure and both reservation APIs. Existing line and branch floors remain independently enforced.

The LPR unit suite is kept beside source modules; added test cases are split by observable behavior so no single test function exceeds the Harvester function-size standard. The measured-baseline coverage contract is preserved and is not weakened to obtain a green result.

The added unit cases retain the repository's small-function standard and use production-facing inputs; no coverage waiver or test-only implementation was introduced.

The latest strict changed-file lint findings were resolved in the same PR branch; no lint suppression or rule relaxation was added.

### Exact-head verification closeout — 2026-12-15

On exact PR #2167 head `492a0f2a552a6275a88b45c506fbf2dc7dbe4a45`, all six required GitHub workflows passed. The Harvester unit suite reported 5,032 passing tests and zero failures. The HSR canonical registry contains 102 definitions with 102 paired execution tests; 101 execute and one remains explicitly blocked. The production ARBUSDT/LINEAUSDT BUY-fill-to-resting-SELL regression, configured Harvester regression set, and Windows Scenario Runner acceptance passed. Issue #1780 remains OPEN because its full A–K evidence matrix is not yet VERIFIED; do not infer issue completion from the green PR workflows or 100% LPR function coverage.

## 2026-12-16 — nested HSR scenario discovery and strict lint repair

The newly added RS-007/RS-008 per-business-case scenario definitions must resolve their shared factory imports from the owning `legacy-position-reducer` scenario root. Nested case folders therefore use the two-level relative path to `scenarios/`; a three-level path escapes the strategy directory and prevents the entire discovered registry from loading. Unused legacy replay/test-title constants were removed from the RS-006 definitions, and compact object literals in the duplicate-replay definition were expanded to the repository's strict formatting contract. This is test-harness/documentation-only; no production trading policy, accounting, configuration, or exchange behavior changes.

The 2026-12-16 import repair also covers every nested RS-007 unknown-SELL reconciliation case and the remaining RS-008 shared-market volatility cases. Recursive registry discovery is now expected to resolve every nested scenario factory from the strategy-owned `scenarios/` directory; no case may escape into the strategy-neutral scenario root.

The same 2026-12-16 strict-quality repair decomposes the LPR shared-account, shared-market-volatility, unknown-SELL reconciliation, and runtime scenario executors/factories into bounded helpers. This preserves the existing canonical scenario inputs, production dependencies, independent expected outputs, and trace contents; it changes no production module or trading behavior.

Strict changed-file formatting was also corrected in the RS-008 cross-market quote reservation and shared-market volatility configuration scenario definitions. Their scenario inputs, subcase mappings, and expected business outcomes are unchanged.

The executor decomposition was subsequently formatted to preserve the repository's one-property-per-line object literal rule at helper call sites. These edits are source formatting only; scenario dispatch, assertions and trace data are unchanged.

### 2026-12-16 — branch synchronization and exact-head verification reset

PR #2167 was synchronized with the latest `develop` history by a merge commit whose second parent is the current base. This supersedes the stale base/HEAD and CI evidence recorded earlier in the PR description. The current branch is under renewed verification; no prior CI result is carried forward to the synchronized head.

### 2026-12-16 — exact-head strict ESLint follow-up

The first synchronized exact-head quality run exposed four remaining test-only quality defects: an oversized shared-Portfolio scenario helper, an overly complex UNKNOWN SELL projection helper, and two oversized scenario-record builders. These have been decomposed into small projection/metadata helpers without changing the business fixtures, expected values, scenario IDs, production dependencies, or trading behavior. The run also exposed compact helper-call object literals; those are formatted to the repository's strict object-property rule. The resulting commit requires a fresh exact-head CI run; no earlier result is reused.

The strict quality refactor is committed at `b296d2544e3bbd5cc6f8f786f3a2783314190f2b`. This note is the verification trigger/record for that source state; final results must be read from the new exact head, not from the preceding failed run.

The next exact-head strict-ESLint run narrowed the remaining failures to two helper calls in scenario-record factories; both are now expanded to one property per line. No business behavior changed.

Strict changed-file ESLint follow-up is committed at `7a5a5355b536afb23c2ba2cda04af1f0af80f174`; the exact-head checks are being rerun after the final two factory formatting corrections.

The strict ESLint annotations at the scenario-record call sites are now corrected by expanding the complete object argument, not only the helper name. The next check run verifies this exact correction.

Strict ESLint follow-up for the two remaining complete object-argument line-break violations is committed at `586fa19303134566426c32fdcd40e76dfe0d7448`.

The exact-head strict-ESLint run identified a syntax regression introduced during the runtime scenario helper extraction: a duplicated `async` modifier on the new retry helper. The modifier is corrected; no behavior change is intended. The next run must verify parsing and scenario execution before further edits.

The duplicate async modifier correction is committed at `a95d6272d2ecd5aad0d8d7122b3fa6d409b0a257`; rerun all required checks against the latest branch head.

The exact-head strict-quality report also identified 12 remaining object-property-newline errors in the extracted runtime scenario helper calls and four prefer-destructuring warnings in the new executors. All call objects now follow the repository line-break rule and the warnings have been corrected without changing scenario semantics.

The object-property and prefer-destructuring corrections are committed at `c77b81d9cb06f6c354a1ef9ca363a667e88a44f6`; all strict-quality and targeted tests must be evaluated against the current PR head.

### 2026-12-16 — registry validation corrections

The exact-head Harvester unit run found one registry-contract failure: several new RS-006/RS-008 scenario subcase IDs referenced earlier matrix rows instead of using the required parent-scenario-plus-letter identity; the original matrix row is now preserved separately as `matrixRowId`. The shared-market volatility scenario no longer classifies the ownership invariant as a rule, and two implementation references now point to the existing production Harvester trading-engine composition. These are registry/documentation identity corrections; the expected business assertions are unchanged.

Registry-contract corrections are committed at `237afcf0952420eb9b7cd11d88d07c0776d38910`. This exact head supersedes the failed registry-validation run; rerun the full required workflow set before claiming completion.

## 2026-12-18 — RS-RUNTIME-SELL-DEFINITE-FILTER-REJECTION-001

The production ARBUSDT trace records a confirmed LPR BUY fill followed by Binance `PERCENT_PRICE_BY_SIDE` rejection on the profitable SELL. This case is distinct from the existing generic/unclassified SELL rejection scenario: the broker explicitly confirms the order was not accepted (`DEFINITE_EXCHANGE_FILTER_REJECTED`), so it must not be promoted to UNKNOWN or retain a phantom PENDING order.

The new canonical HSR scenario executes the production LPR runtime twice with a deterministic fake broker. Its input is based on a test-owned ARBUSDT strategy fixture, seeded legacy inventory, the incident's 0.1058 BUY fill price, and a deterministic 0.12 market quote that keeps the profitable SELL plan eligible for submission. It does not import or depend on the operator's current ARB configuration:

- The first SELL attempt is definitively rejected at the original market price. The durable `REJECTED` outcome is recorded, the exact pending SELL and matching unacknowledged cycle reservation are removed atomically, and the cycle returns to `ACCUMULATING`.
- The affected symbol's exchange filters are force-refreshed. A refresh failure remains fail-closed and prevents the rejection from being treated as a successful handled outcome.
- A later market evaluation uses the original SELL plan's profitable floor as its market price. It creates a fresh `clientOrderId` and proves that both the independently calculated SELL price and exact planned quantity remain unchanged; it does not latch STOP.
- Recovery is SELL-only. A definite LPR BUY filter rejection remains on the existing STOP path. The existing generic/unclassified rejection and UNKNOWN scenarios also remain unchanged: they retain the original reservation/identity and latch STOP. A broker-acknowledged terminal SELL still requires full fill/fee reconciliation before releasing its active slot.

The paired `scenario.js` / `execution.test.js` run through HSR and the production LPR runtime. The fake broker performs no LIVE/TESTNET calls. The exchange remains authoritative for dynamic market price bands; this scenario proves safe recovery from a definite non-acceptance, not that Harvester can locally predict or override Binance's weighted-average price band.

## Definite filter-rejection retry must preserve below-floor market data

The canonical ARBUSDT HSR scenario uses a test-owned LPR strategy fixture and a market price of `0.1058` below its independently calculated profitable SELL floor. After the first definite broker-reported market-filter rejection, the retry must use the unchanged market price, submit a fresh SELL at the unchanged profitable floor, and preserve the exact planned quantity. Never replace the retry market price with the planned SELL limit; doing so hides the below-floor eligibility defect instead of proving it.

A STOP response is accepted as latched only when the workflow returns both `ok: true` and `data.durable: true`. An in-memory or otherwise unacknowledged STOP must never be reported as a successful durable latch.

## 2026-12-20 — LPR external-order policy coverage

External-order readiness coverage must distinguish the account-wide audit summary from the per-market strategy gate. A canonical production-composed LPR-only scenario with an unowned order and an explicit LPR externalOrdersPolicy BLOCK must produce WAIT / RECONCILIATION_INCOMPLETE and no LPR intent or submission. The same symbol-scoped policy must be checked again by the final submission gate; external orders remain untouched. The production-composition scenario must reuse the existing HSR runtime ports and registry rather than introduce a second runner.

The effective external-order policy is selected per strategy and market. An explicit LPR pair policy wins; when absent, the shared-market policy remains the fallback so existing CG/LPR markets do not silently weaken their established safety behavior. The same strategy identity must reach both the LPR runtime snapshot and the final shared submission gate.

## RS-RUNTIME-ADA-EXTERNAL-ORDER-BLOCK-001 — production LPR waiting decision

This HSR scenario uses a test-owned ADAUSDT LPR strategy fixture and token precision, plus a deterministic offline external open-order snapshot. The scenario explicitly sets the already-supported LPR externalOrdersPolicy to BLOCK, starts the real startHarvester composition, starts the market-data intake, and injects a fresh ADAUSDT price event. It must observe the LPR domain decision WAIT / RECONCILIATION_INCOMPLETE, the merged #2202 health report's WAITING status with the same reason code and evaluation count 2 across the startup price seed and explicit price event, an account-wide open-orders readiness summary of BLOCKED, one still-present external open order, zero durable submission intents, zero simulated place/cancel operations, and zero submitted orders. Event delivery must be RECEIVED and evaluation COMPLETED, distinguishing an evaluated wait from a disabled or undispatched strategy. The external order must remain untouched.

This is a production-composition safety scenario, not evidence of a live trade. Its test-owned fixture explicitly sets BLOCK so the scenario proves the production runtime's behavior under that policy independently of operator configuration.

When a unit test isolates the per-market external-order submission gate, explicitly disable the unrelated shutdown-buy gate and provide a non-stopping runtime. Otherwise the shutdown-only SELL policy correctly defers the request before the external-order callback is reached, and the test does not prove the intended blocker.

Startup readiness is strategy-aware: the market inventory includes LPR-only configured pairs, and an LPR route uses its explicit pair-level external-order policy before falling back to the shared Conservative market policy. An external-order BLOCK policy makes an affected LPR evaluation return domain WAIT / RECONCILIATION_INCOMPLETE (without inventing an owned-order identity) and gates submission for that symbol; it must not disable that symbol's market-data subscription for an LPR route. Production market-data composition must retain every enabled LPR execution route even when the shared Conservative policy would otherwise omit that symbol. Conservative-only BLOCK routes retain their existing subscription behavior. Startup-readiness regression coverage must assert both sides of this distinction: LPR BLOCK routes remain required so the domain can report WAIT, while Conservative-only BLOCK routes are not required and preserve their existing market-data suppression. Keep the market feed active so the production runtime can observe the event and report the domain WAIT / RECONCILIATION_INCOMPLETE decision. The production HSR scenario additionally proves that the real engine receives the account snapshot manager's unowned-order reader; without that wiring the offline scenario attempted an order despite the account audit reporting an unowned ADAUSDT order.

The HSR fixture accepts historical uppercase and canonical lowercase external-order policy tokens at its input boundary, then normalizes them to the canonical lowercase `EXTERNAL_ORDERS_POLICIES` value before composing the production runtime.

## Owner-directed profitability policy update — 2026-12-23

The canonical [LPR domain specification](./legacy-position-reducer-domain-specification.md) and issue [#1780](https://github.com/45s/coinzilla/issues/1780) supersede the historical 2026-11-17 independent legacy non-loss/no-cross-subsidy rule.

- The SELL floor is `max(recoveryTarget, combinedTarget)`. The legacy break-even target is an accounting diagnostic only.
- Recovery net profit must meet `minProfit`.
- Combined-cycle net profit must meet `minProfit` after including the recovery BUY cost and the fixed historical cost of only the legacy quantity sold in this cycle.
- Legacy allocation P&L remains separately reported against the fixed original average cost. A negative legacy allocation result is not a separate SELL or cycle-closure veto.
- A legacy loss must never be hidden from accounting, and legacy historical cost must never be omitted from the combined-cycle cost.
- Recovery loss remains a veto even when legacy proceeds make the combined cycle profitable.

Older cross-subsidy examples in this playbook are historical evidence of the superseded policy, not current acceptance criteria. Current scenario oracles must use the updated contract above.

The shared HSR acceptance suite explicitly executes the production LPR runtime family, the complete LPR BUY-to-SELL lifecycle (`RS-005-016`), the unknown broker outcome/no-blind-retry case (`RS-007-001`), the Conservative recovery SELL full cycle (`CON-SELL-002`), and the Aggressive shared submission-ownership case (`GC-AGGRESSIVE-SUBMISSION-OWNERSHIP-001`). The Conservative and Aggressive registrations are selected by their strategy keys, not by conflating their strategy IDs with the historical shared Coin Grabber ID.
