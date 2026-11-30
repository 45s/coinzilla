# Harvester scenario source of truth

**Canonical location:** this directory (`apps/harvester/test/scenarios`).

**Migration:** tracked by [#2043 — Make every Harvester scenario single-source and DSR-executable](https://github.com/45s/coinzilla/issues/2043). The former source/catalogue split has been removed. This document is the mandatory current contract for every existing and future strategy.

## Meaning of “scenario”

A Harvester **scenario** is a complete, deterministic business behavior that can be inspected and launched from Dashboard Scenario Runner (DSR). A scenario that exists only as a Jest test, metadata/catalog entry, fixture, or source-specific adapter is not complete.

## What is a scenario (and what is only a test)?

A scenario is not a filename convention. A file does not become a scenario by being placed under this directory or by ending in `scenario.js`.

A canonical scenario describes a complete, meaningful business behavior that has a stable identity and can be inspected, independently reasoned about, and launched through DSR. It owns the scenario-specific setup, ordered events/actions, expected outcomes, independent oracle, forbidden outcomes, and execution entry (directly or through cohesive modules in this directory).

An ordinary test verifies a narrower implementation contract: a function, class, mapper, validation rule, error branch, adapter contract, or isolated integration. Put it beside the production module or in the appropriate package test suite. Do not put every test case in `test/scenarios`.

Use this decision:

| Question | If yes | If no |
| --- | --- | --- |
| Does it describe a complete business behavior with a stable domain identity? | Continue evaluating it as a scenario. | It is an ordinary test. |
| Does it have an independent expected outcome/oracle and explicit safety assertions? | Continue evaluating it as a scenario. | It is an ordinary test or an incomplete scenario proposal. |
| Can DSR discover and execute this exact definition through the production behavior, with only external ports simulated? | It qualifies as an executable scenario. | Mark it BLOCKED/incomplete; do not disguise it as a scenario test. |

A scenario may have supplemental tests. Those tests must import and exercise the canonical scenario or verify a distinct layer-specific contract; they must not create another sequence, fixture, expected-value set, or oracle for the same behavior.

## Canonical definition

Each scenario has one canonical definition under this directory. The definition owns or references, as one cohesive scenario contract:

- stable scenario ID and human-readable name;
- domain/layer, tags, priority and readiness;
- validated input schema and default input;
- initial state and ordered commands/events;
- scenario-specific execution entry;
- expected outcomes, independent financial/accounting oracle and safety assertions;
- trace/evidence labels and related requirement/source/test links.

The execution entry must call the real production domain/application functions and composition used by Harvester. It may replace external ports (broker, exchange/account reads, clock, persistence, event source) with isolated, run-local simulations. It must not reimplement the business algorithm being tested.

Scenario-specific behavior may be split into cohesive modules inside this directory, but the canonical definition must reference those modules directly. Do not create another scenario definition or expected-value copy elsewhere.

**Ownership is strict:** scenario definitions, scenario-specific executors, fixtures, case routing, expected values, financial oracles, traces, and assertions belong under `test/scenarios`. Never create them under `src/application/scenarios`, `src/domain`, `src/bootstrap`, or `src/infrastructure/scenario-runner`. Production domain/application modules belong in `src`; scenario orchestration and scenario-only data belong in this test suite and call those production modules.

Do not add a one-line re-export in `test/scenarios` that points to a scenario implementation under `src`. That only hides the ownership violation. Move the scenario-specific implementation into the owning scenario directory and import production behavior from `src`.

The existing `src/application/scenarios` tree is legacy migration scope tracked by [#2043](https://github.com/45s/coinzilla). Do not add files to it. The architecture regression test maintains an explicit temporary allowlist of remaining legacy files; remove allowlist entries as each migration is completed. An allowlist entry is not approval for new scenario work in `src`.

## Shared definition and execution contract — mandatory for every strategy

The scenario architecture is strategy-neutral. Recovery Seller and Conservative are consumers of the same shared contract; future strategies must use it rather than create parallel abstractions.

### Definition factory

- The only shared definition factory is `defineScenario({...})`, located in `test/scenarios/shared/define-scenario.js`.
- A scenario is a plain JavaScript object. Do not create a `Scenario` class, class hierarchy, constructor-based model, or strategy-specific factory such as `defineRecoverySellerScenario` or `defineConservativeScenario`.
- The factory validates the common declarative envelope: a stable non-empty ID, a human-readable name/title, a priority when present, an initial-state object, an ordered non-empty event/step sequence, an expected-outcome object, and an array of negative assertions/invariants. It rejects functions and non-plain runtime objects and returns a deeply immutable plain object. An executable definition must additionally declare a non-empty `execution.executorId`; a non-executable or provisional definition may omit it, but must never be advertised as executable.
- The factory must not know strategy business rules, strategy-specific identifier catalogues, financial semantics, or production execution logic.
- A strategy-specific validator may validate additional fields and cross-references (for example, Recovery Seller rule/transition IDs or Conservative requirement IDs). It must call/consume the common contract and must not reimplement common validation.
- Never store executable functions, mutable objects, closures, or runtime state in the definition. The definition identifies an executor by a stable string ID.

### Shared execution contract

Every runner resolves and invokes an executor through the shared `test/scenarios/shared/execution-contract.js` contract. `createScenarioExecutorRegistry()` binds unique executor IDs to functions without duplicating scenario metadata; `executeScenario()` passes the immutable definition, validated input, run identity, isolated context and cancellation signal, and returns a structured result. Executors are separate modules colocated with the owning scenario. They call production domain/application functions; only external boundaries may be replaced with deterministic run-local simulation. The generic runner remains responsible for lifecycle, isolation, cancellation, timeout and result persistence.

Executor registration maps stable executor IDs to executor functions. A definition may omit its executor ID only while it is explicitly non-executable/provisional; executable definitions must declare and resolve one. It is not a scenario catalogue: it must not duplicate scenario IDs, metadata, input schemas, expected values, readiness, or coverage. Missing and ambiguous executor IDs fail closed.

### Discovery and runner behavior

- Canonical definitions are discovered from the owning strategy/domain scenario directory and validated before they are exposed to DSR. The default Scenario Runner host discovers both the Recovery Seller and Conservative canonical registries. Their public DSR catalogues are projections of those registries, not second metadata sources. Conservative's five executable scenarios and Recovery Seller's runtime scenarios carry their executor ID, input schema and default input on the canonical definition; both strategy adapters resolve them through the shared executor contract. RS-005-016 is also registered as a canonical executable definition and its DSR test invokes the real production BUY/SELL/next-cycle path through that contract with an offline simulated broker; no test-supplied handler is used.
- A registry/catalogue is derived from those definitions. No hand-maintained parallel catalogue may live in application source, infrastructure source, Dashboard, or a strategy adapter.
- DSR, test runners, and other consumers use the same discovered definition and shared execution contract. A scenario test must invoke the canonical executor or verify a distinct layer contract; supplying a one-off handler does not prove DSR launchability.
- Strategy-specific executors and their fixtures/oracles/assertions remain under `test/scenarios`.
- `src/infrastructure/scenario-runner` is generic infrastructure only: worker lifecycle, scheduling, isolation, cancellation, timeout, transport, and result serialization. Strategy-specific worker bindings, adapters, catalogues, dispatch and business behavior live under `test/scenarios`; an architecture test prevents their return to infrastructure.
- New strategies extend the shared contract through strategy-owned validators and executors. They do not create another factory, registry architecture, or runner implementation.

### Required architecture regression tests

Tests must prove common factory validation and deep immutability; strategy-specific validation; unique IDs; one-time canonical discovery; executor resolution and fail-closed ambiguity; DSR execution of the exact canonical definition; absence of scenario-specific infrastructure ownership; and an offline production-flow scenario using real production behavior. Keep these tests and all relevant agent instructions synchronized with every architecture change.

## DSR and infrastructure boundary

DSR discovers the canonical definitions through the Harvester Scenario Runner API. The catalogue is derived from the definitions; no independent IDs, metadata, input schemas, expected outcomes or readiness lists are maintained in Dashboard or `src/infrastructure/scenario-runner`.

`apps/harvester/src/infrastructure/scenario-runner` is generic infrastructure only:

- catalogue loading/DTO transport;
- generic input validation boundary;
- worker dispatch, cancellation, timeout and lifecycle;
- sandbox and process isolation;
- generic simulation ports;
- generic assertions/trace/result/history serialization.

It must not contain strategy/scenario-specific business behavior, scenario-specific adapters, scenario catalogues, per-scenario expected values or duplicated scenario schemas.

## Tests

A scenario test imports and runs the canonical scenario definition. It may add layer-specific checks (unit, integration, API or DSR acceptance), but must not maintain a second sequence or oracle for the same behavior.

The mandatory acceptance target is: every definition registered in this directory is discoverable and executable through DSR, and DSR uses that exact definition. A definition that is not yet safely executable must remain explicitly BLOCKED/incomplete with its missing executor or isolation evidence recorded. Standalone tests are supplemental, never a substitute for DSR launchability.

## Safety

All DSR scenario execution is offline and isolated. Never use live broker credentials, live account state, production persistence, or LIVE/TESTNET order placement. Fail closed if a scenario lacks a safe executable entry or cannot resolve its required production composition.
