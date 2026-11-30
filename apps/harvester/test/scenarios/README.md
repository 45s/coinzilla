# Harvester scenario source of truth

**Canonical location:** this directory (`apps/harvester/test/scenarios`).

**Migration:** tracked by [#2043 — Make every Harvester scenario single-source and DSR-executable](https://github.com/45s/coinzilla/issues/2043). The existing source/catalogue split is legacy and must be removed; this document defines the target contract.

## Meaning of “scenario”

A Harvester **scenario** is a complete, deterministic business behavior that can be inspected and launched from Dashboard Scenario Runner (DSR). A scenario that exists only as a Jest test, metadata/catalog entry, fixture, or source-specific adapter is not complete.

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
