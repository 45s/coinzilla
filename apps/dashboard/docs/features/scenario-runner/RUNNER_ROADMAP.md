# Dashboard Scenario Runner implementation roadmap

Owner: Dashboard application · Tracking: [#2007](https://github.com/45s/coinzilla/issues/2007), [#1836](https://github.com/45s/coinzilla/issues/1836), [#2076](https://github.com/45s/coinzilla/issues/2076), [PR #2083](https://github.com/45s/coinzilla/pull/2083)

## Current architecture

DSR is a generic client of Harvester's versioned Scenario Runner API. The HTTP adapter translates transport DTOs into application DTOs. The application and presentation layers operate on a flat catalogue of scenarios, opaque registration tokens, generic input schemas, generic run records, backend-published canonical graphs, separately persisted reusable graph definitions, run profiles and durable graph sessions.

Harvester owns scenario and execution semantics, canonical graph definitions, transition guards, replay validation, isolated production-worker execution and durable workspace storage. Dashboard does not own strategy registrations, strategy-specific definitions, business decisions, domain graphs or trading fields.

## Delivered in PR #2083

- Catalogue discovery, metadata/schema rendering and EXECUTABLE/BLOCKED/PRELIMINARY readiness display.
- Canonical graph visualization with current-node, completed-path and available/unavailable transition state. Graph layout is indexed and memoized, and the canvas scrolls for large graphs.
- Reusable graph definition editor with backend-owned validation and persistent create/update/duplicate/delete operations; canonical scenario graphs remain immutable.
- Manual transition execution through the persistent Harvester session API and registered isolated production executor.
- Persistent profile create/edit/load/duplicate/delete and profile-based session replay, with optional reusable graph association.
- Persistent session create/list/inspect/resume/reset/cancel/delete, including fail-closed INTERRUPTED and STALE states.
- Sequential batch execution with live per-profile progress, side-by-side results and direct navigation to individual run evidence.
- Run inspection with source revision, input, history, assertions, trace, diagnostics, errors and complete raw backend payload.
- Workspace path validation, atomic persistence, request/workspace bounds, loopback-only API and validated loopback CORS.
- Dashboard application/component/graph-layout tests and Harvester process-backed HTTP acceptance with the production runtime executor.

## Responsibilities

| Layer | Responsibility |
| --- | --- |
| Harvester API | Catalogue, metadata/schema, readiness, run submission/history, cancellation/replay, canonical and reusable graph CRUD, profile CRUD, session lifecycle, assertions, trace and diagnostics |
| Dashboard HTTP adapter | HTTP transport and compatibility mapping of the legacy routing field to an opaque registration token |
| Dashboard application | Flat catalogue selection, generic schema validation, reusable graph/profile authoring, graph-session orchestration, sequential batch comparison and run lifecycle |
| Dashboard presentation | Metadata, canonical/reusable graph visualization and editor, manual transition controls, profile/session management, batch progress/comparison and generic run inspection |

## Required invariants

- Scenario discovery comes only from the live Harvester API.
- No strategy names/IDs or domain concepts enter DSR application or presentation code.
- The legacy API routing token is opaque outside the HTTP adapter.
- Scenario IDs, names, metadata and schema fields are backend-supplied data, never hardcoded in Dashboard.
- The UI never makes a scenario executable; server readiness and server-side submission validation are authoritative.
- Unknown DTO fields are retained in raw inspection.
- Run status, assertions, trace and diagnostics are displayed only when returned by the API.
- No expected scenario path is inferred by the frontend. Canonical nodes/transitions come from the backend scenario DTO; user-authored reusable graph definitions are submitted unchanged to Harvester for validation and persistence. Current node and accepted path come only from backend session state.
- No broker, exchange, database or Harvester private-module access occurs in browser code.

## Explicitly blocked

**Browser-driven E2E:** the repository has no Playwright, Cypress, Puppeteer or WebDriver dependency/configuration and no browser E2E runner convention. This PR does not claim browser-level automation. The verified automated integration boundary is the process-backed Harvester HTTP acceptance test plus Dashboard application/component tests; [MANUAL_ACCEPTANCE.md](MANUAL_ACCEPTANCE.md) provides the reproducible browser walkthrough.

A browser E2E harness can be added as a separately scoped repository tooling change when a browser automation standard and CI browser lifecycle are adopted.
