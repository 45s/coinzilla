# Harvester scenario source of truth

**Canonical location:** this directory (`apps/harvester/test/scenarios`).

**Migration:** tracked by [#2043 — Make every Harvester scenario single-source and DSR-executable](https://github.com/45s/coinzilla/issues/2043). The existing source/catalogue split is legacy and must be removed; this document defines the target contract.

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

The mandatory acceptance is: every definition registered in this directory is discoverable and executable through DSR, and DSR uses that exact definition. Standalone tests are supplemental, never a substitute for DSR launchability.

## Safety

All DSR scenario execution is offline and isolated. Never use live broker credentials, live account state, production persistence, or LIVE/TESTNET order placement. Fail closed if a scenario lacks a safe executable entry or cannot resolve its required production composition.
