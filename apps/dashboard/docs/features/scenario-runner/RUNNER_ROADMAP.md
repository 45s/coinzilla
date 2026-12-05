# Dashboard Scenario Runner implementation roadmap

Owner: Dashboard application · Tracking: [#2007](https://github.com/45s/coinzilla/issues/2007), [#1836](https://github.com/45s/coinzilla/issues/1836)

## Current architecture

DSR is a generic client of Harvester's versioned Scenario Runner API. The HTTP adapter translates transport DTOs into application DTOs. The application and presentation layers operate on a flat catalogue of scenarios, opaque registration tokens, generic input schemas, generic run records, backend-published graph DTOs, persistent run profiles and durable graph sessions.

Harvester owns all scenario and execution semantics, canonical graph definitions, transition guards, replay validation and durable workspace storage. Dashboard does not own or recognize strategy registrations, strategy-specific definitions, business decisions, domain graphs or trading fields.

## Responsibilities

| Layer | Responsibility |
| --- | --- |
| Harvester API | Catalogue, scenario metadata/schema, readiness, run submission/history, cancellation/replay, canonical graph DTOs, persistent profile CRUD, graph-session lifecycle, assertions, trace and diagnostics |
| Dashboard HTTP adapter | HTTP/WebSocket transport and compatibility mapping of the API's legacy routing field to an opaque registration token |
| Dashboard application | Flat catalogue selection, generic schema validation, profile authoring, graph-session orchestration, batch profile comparison and run lifecycle |
| Dashboard presentation | Scenario DTO metadata, JSON input, canonical graph visualization, manual transition controls, profile/session management, run status, generic assertion/trace inspection and complete raw payload export |

## Required invariants

- Scenario discovery comes only from the live Harvester API.
- No strategy names/IDs or domain concepts enter DSR application or presentation code.
- The legacy API routing token is opaque outside the HTTP adapter.
- Scenario IDs, names, metadata and schema fields are backend-supplied data, never hardcoded in Dashboard.
- The UI never makes a scenario executable; server readiness and server-side submission validation are authoritative.
- Unknown DTO fields are retained in raw inspection and are not discarded by presentation mapping.
- Run status, assertions, trace and diagnostics are displayed only when returned by the API.
- No expected scenario path is inferred by the frontend. Nodes/transitions are rendered only from the backend graph DTO; current node and accepted path come only from backend session state.
- No broker, exchange, database or Harvester private-module access occurs in browser code.

## Delivery sequence

1. Transport adapter: map the API catalogue and run DTOs without leaking backend registration terminology.
2. Application core: flatten the catalogue, select by opaque key, validate generic schema input, gate on backend readiness and submit through the API.
3. Presentation: show backend metadata, run lifecycle, assertions, trace and full raw JSON without domain-specific projections.
4. Conformance tests: test unknown future metadata/results, opaque registration values, blocked/executable scenarios and absence of strategy/business terminology in the DSR core/UI.
5. CI verification: build, unit tests, coverage and repository-required checks on the exact PR head.

## Out of scope

Strategy-specific adapters, canonical scenario/graph-definition authoring, trading rules, source registry parsing, business-flow diagrams, real broker/exchange operations, direct database or filesystem persistence, remote execution and operator controls are owned elsewhere and must not be implemented in Dashboard. Dashboard authors only reusable run profiles and event paths through the Harvester API.
