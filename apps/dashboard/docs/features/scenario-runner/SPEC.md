# Dashboard Scenario Runner (DSR) specification

- Status: active
- Owner: Dashboard application
- Tracking: [Issue #2007](https://github.com/45s/coinzilla/issues/2007) and [Runner initiative #1836](https://github.com/45s/coinzilla/issues/1836)

## Purpose

Provide a generic user interface for discovering, configuring, executing and inspecting scenarios published by Harvester. DSR is an API client, not a strategy explorer or a trading implementation.

## Ownership and boundary

Harvester is authoritative for registration and scenario catalogue contents, scenario DTO definitions, descriptions and input schemas, execution readiness and validation, simulation workers, assertions, trace semantics, diagnostics and result payloads.

Dashboard owns API transport and DTO adaptation, flat scenario selection and schema-driven input editing, generic run lifecycle controls, generic rendering of backend-published graph DTOs, reusable run-profile authoring, and graph-session controls. Harvester remains authoritative for graph definitions, transition availability, guard evaluation, event replay, execution, assertions, trace, diagnostics and result payloads.

The current HTTP API names its opaque routing token strategyId. The HTTP adapter maps it to an internal registrationId; this compatibility detail must not leak into the application or presentation layers. DSR does not display, interpret, branch on or contain strategy names or identifiers.

## DTO-driven interaction

1. Load the live scenario catalogue from Harvester's versioned API. Do not parse source files or use GitHub as an alternate catalogue source.
2. Flatten registrations into one scenario list. Each option is identified by an opaque composite catalogue key; the routing token remains hidden.
3. Render backend-provided scenario names, descriptions, metadata, input schema, default input, readiness and execution status. Unknown metadata fields remain inspectable as data.
4. Enable submission only when the selected DTO declares the scenario executable. Validate input against its published schema for immediate feedback; Harvester remains authoritative and revalidates before execution.
5. Submit the selected scenario DTO and input through the API. Do not implement scenario-specific adapters, business rules, calculations or execution logic in Dashboard.
6. Load history, refresh status, cancel and replay only through API endpoints. Treat server-returned run state as authoritative.
7. Present generic run identity/status, source revision, diagnostics, assertion records and trace records. Preserve the entire original payload in a searchable JSON tree and raw JSON export.\n8. When a scenario publishes a canonical graph DTO, render its nodes and transitions without deriving or rewriting graph semantics. Allow one selected outgoing transition to be submitted through the persistent graph-session API; Harvester validates transition identity, event type, guards and production execution.\n9. Allow users to save, load and delete reusable run profiles containing validated scenario input and a replayable event path. Support creating a graph session from a saved profile, resuming/resetting/cancelling/deleting sessions, and sequential batch comparisons of profiles for the same scenario. Profile and session state is persisted by Harvester, not browser-local storage.

## Explicit non-responsibilities

- No strategy selectors, strategy labels or strategy IDs in application or UI state.
- No strategy-specific guides, graphs, diagrams, fixtures or tests. Generic graph rendering is permitted only for graph DTOs published by Harvester.
- No domain-specific projection of order lifecycle, BUY/SELL behavior, accounting, safety gates, profitability or exchange rules.
- No Harvester private-source imports, direct database access, broker/exchange calls, or source-file/GitHub catalogue parsing.
- No inference of execution evidence from scenario descriptions or expected metadata.\n- No editing or authoring of canonical graph definitions, node semantics, transitions or guards in Dashboard. Users author execution profiles and event paths only; Harvester owns the canonical graph and validates every replayed event.

## Verification

- API adapter tests prove transport DTO mapping, including that the opaque registration token is not exposed outside the adapter.
- Framework-independent application tests prove flat catalogue selection, generic schema validation, readiness gating, API submission, history, cancellation, replay and event refresh.
- Presentation tests prove unknown fields survive, canonical graph DTOs render without client-side inference, and graph controls use the backend session API.\n- Harvester tests prove persistent profile/session CRUD, validated replay, interrupted-session fail-closed behavior and isolated production-worker execution.
- Architecture and component tests prevent strategy-specific terminology and business projections from returning to DSR.
- Dashboard build, unit tests and coverage run in CI on the exact PR head.
