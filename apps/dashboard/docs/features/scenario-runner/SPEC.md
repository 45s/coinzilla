# Dashboard Scenario Runner (DSR) specification

- Status: active
- Owner: Dashboard application
- Tracking: [Issue #2007](https://github.com/45s/coinzilla/issues/2007), [Runner initiative #1836](https://github.com/45s/coinzilla/issues/1836), and [DSR completion issue #2076](https://github.com/45s/coinzilla/issues/2076) in [PR #2083](https://github.com/45s/coinzilla/pull/2083)

## Purpose

Provide a generic Dashboard workspace for discovering, configuring, executing and inspecting scenarios published by Harvester. DSR is an API client, not a strategy explorer or a trading implementation.

## Ownership and boundary

Harvester is authoritative for registration and scenario catalogue contents, scenario DTO definitions, descriptions and input schemas, execution readiness and validation, canonical graph definitions, transition availability and guards, isolated workers, event replay, assertions, trace semantics, diagnostics and result payloads.

Dashboard owns API transport and DTO adaptation, flat scenario selection and schema-driven input editing, generic run lifecycle controls, rendering of backend-published graph DTOs, authoring of separate reusable graph definitions and input/event-path profiles, graph-session controls, batch orchestration and generic run inspection.

The HTTP adapter maps the API's legacy opaque routing token to an internal registration token. That compatibility detail must not leak into the application or presentation layers. DSR does not display, interpret, branch on or contain strategy names or identifiers.

## Catalogue and readiness

1. Load the live scenario catalogue from Harvester's versioned API. Do not parse source files or use GitHub as an alternate catalogue source.
2. Flatten registrations into one scenario list. Each option is identified by an opaque composite catalogue key; the routing token remains hidden.
3. Render backend-provided names, descriptions, metadata, input schemas, default inputs, readiness and execution status.
4. Distinguish **EXECUTABLE**, **BLOCKED** and **PRELIMINARY**. Display the backend reason for non-executable scenarios.
5. Enable execution only when the selected DTO declares the scenario executable. Dashboard may validate input against the published schema for immediate feedback; Harvester revalidates authoritatively.
6. Preserve unknown DTO fields in raw inspection rather than silently discarding them.

## Canonical graph workspace

- Render the exact nodes and transitions published by Harvester. The graph embedded in a canonical scenario is immutable. DSR may create, edit, duplicate and delete separate reusable graph definitions through the Harvester workspace API; it must not infer graph structure, node semantics or guards.
- Distinguish current node, completed path, available transitions and unavailable transitions using backend session state.
- Show transition identity/event information and backend-provided diagnostics.
- Use indexed, memoized graph layout and a scrollable canvas so larger graphs do not require quadratic layout work or block ordinary input changes.
- Allow the user to select an available outgoing transition and submit its event data through the persistent session API.
- Harvester validates transition identity, event type, source node and guards, then executes the accepted prefix and selected event through the registered isolated production worker.
- Save reusable graph definitions independently from run profiles. Every save/update is validated by Harvester against the selected canonical scenario, bounded to supported events/guards, and required to preserve all canonical business-state oracles and assertion sets before persistence.
- Selecting a reusable graph changes the graph used for new sessions; existing sessions retain their immutable graph snapshot. Harvester rejects graph deletion while any saved profile or session references it.

## Profiles and persistent sessions

Profiles contain the opaque registration token, canonical scenario ID, optional reusable graph ID, schema-validated input and ordered event path. Harvester validates every saved transition against the canonical graph. Profiles are persisted by Harvester and survive browser reloads and Harvester restarts.

Graph sessions persist the canonical graph snapshot, input, accepted replay sequence, current node, status, last run identity/status and diagnostics. The Dashboard supports creating, listing, inspecting, resuming, resetting, cancelling and deleting sessions, including creating a session from a saved profile. Active sessions cannot be deleted. If the API restarts while a worker result is unavailable, the session becomes **INTERRUPTED** and cannot advance until explicitly reset. A canonical graph revision mismatch becomes **STALE** and requires reset against the current graph. The manager never assumes an event was applied without a durably recorded result.

## Batch execution and run inspection

- Select multiple saved profiles belonging to the same scenario.
- Execute them sequentially through the normal Scenario Runner API.
- Show per-profile running/completed/failed progress and terminal status.
- Compare profile, run status, backend assertion summary, run identity and errors side by side.
- Navigate from each batch result to its individual run without discarding the batch comparison.
- Inspect run identity/status, scenario and source revision, input, execution history, assertions, trace, diagnostics, errors and the complete raw backend payload.
- Dashboard never calculates expected trading outcomes.

## Security and persistence

- Validate client-supplied scenario, registration, transition and event identifiers at the Harvester boundary. Never trust browser-provided current-node or replay-history claims.
- Validate reusable graph definitions against the canonical scenario on save/update. Revalidate saved profile paths against the selected reusable or canonical graph on save and replay.
- Enforce session/profile lifecycle rules and reject deletion during active execution.
- Bound request sizes, workspace size and record counts; persist atomically.
- Reject symbolic-link workspace files and symbolic-link ancestors of the configured workspace directory.
- Keep the workspace separate from trading/ledger persistence. Never store credentials, broker state or production trading state in DSR workspace files.
- Keep the API loopback-only. Browser CORS accepts only canonical HTTP origins for `localhost` or `127.0.0.1`, on any valid development port, and echoes the validated origin with `Vary: Origin`.
- Use registered production adapters and the existing isolation boundary. Do not introduce a second execution engine, a generic plugin framework or strategy-specific Dashboard code.

## Verification

Automated verification includes:

- Dashboard API-adapter, application, component, reusable graph CRUD/editor, graph-layout, build and coverage tests.
- Harvester catalogue, graph validation, transition/guard enforcement, profile/session CRUD, replay, restart/interrupted-session, cancellation/deletion, persistence corruption/security and API contract tests.
- Process-backed HTTP acceptance using the real registered production runtime executor, including multiple transitions, profile replay, run inspection and persistence across host recreation.
- Windows local API checks for the guarded simulation executor; Linux execution remains blocked unless the verified Bubblewrap sandbox is available.
- Repository quality, documentation-link and dependency-audit checks on the exact PR head.

**Browser-driven E2E status: BLOCKED.** No browser automation dependency or browser E2E harness exists in the repository. The current automated end-to-end proof is the process-backed Harvester HTTP acceptance test combined with Dashboard application/component tests. The manual browser acceptance procedure is documented in [MANUAL_ACCEPTANCE.md](MANUAL_ACCEPTANCE.md); it is not claimed as automated browser E2E.
