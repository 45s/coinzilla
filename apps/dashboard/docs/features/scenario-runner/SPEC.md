# Dashboard Scenario Runner — read-only review specification

## Purpose

The Dashboard Scenario Runner (DSR) is a read-only browser interface for reviewing the canonical business scenarios published by Harvester. It lets an operator inspect scenario definitions, their Given/When/Then contract, forbidden outcomes, directed graph and previously recorded execution evidence.

HSR remains the execution and verification host. It discovers canonical executable scenarios and runs them through the production Harvester composition with isolated simulation ports and independent business assertions. DSR does not implement strategy behavior or act as a second scenario runner.

## Ownership and boundaries

- Harvester owns the canonical scenario catalogue, scenario definitions, input schema, expected outcomes, graph nodes/transitions, execution readiness, run records, assertions and diagnostics.
- HSR owns automated scenario execution and production-flow verification.
- Dashboard owns only API transport adaptation, strategy-first scenario browsing, read-only graph rendering, run-history navigation and generic evidence presentation.
- Strategy options come only from Harvester's published `strategyKey` and `strategyName`. The opaque `strategyId` is used only as a routing token inside the HTTP adapter; it is never displayed or interpreted by Dashboard.
- Scenario IDs are opaque backend-owned identifiers: Dashboard displays each ID verbatim and must not parse, shorten, normalize, prefix-match or infer strategy membership from its text. If a presentation label or semantic classification is needed, Harvester must publish it as a separate DTO field.
- Dashboard must display Given, When, Then and Must not exactly as supplied by Harvester. When Given contains `businessSituation`, `configuration` and `initialState`, DSR presents them as separate readable sections while preserving the complete source object. It must not infer or rewrite business semantics.
- Dashboard renders the exact canonical graph DTO. It does not author graphs, infer guards, select transitions or mutate scenario definitions.
- The DSR page performs no scenario submission, cancellation, replay, graph mutation, profile/session mutation or batch execution.

## Read-only scenario review

The page provides:

- compact native Strategy and Scenario dropdowns, with no scenario search field;
- Strategy options populated only from backend-published strategy keys and display names, defaulting to the first published strategy;
- Scenario options filtered to the selected strategy, defaulting to its first backend-published executable scenario, or its first published scenario when none is executable;
- changing Strategy automatically selects that strategy's default scenario and clears stale run/evidence selection;
- scenario identity, layer, status, execution status, description and readiness reasons;
- a compact two-column overview with the Given/When/Then/Must not contract on one side and the canonical graph on the other, stacking on narrow viewports;
- readable business situation, pair configuration and initial account state when those structured Given fields are supplied;
- the canonical Given initial state;
- ordered When events/actions with their source values;
- the expected Then outcome;
- forbidden Must not outcomes;
- a directed SVG graph plus a textual node/transition listing;
- one **Next scenario** button per valid backend-published `nextScenarioId` / `nextScenarioIds` target within the same strategy registration, allowing a scenario to expose alternative continuations;
- recent run history and generic run inspection, including assertions, trace, diagnostics and original DTO fields.

A scenario marked PARTIAL/BLOCKED remains visible for review. It must not be represented as executable. The current cross-strategy concurrent BUY/SELL graph is intentionally blocked pending issue #2088. Following any next-scenario link changes the selected catalogue entry only; HSR runs remain isolated, and no broker order, Portfolio or runtime state is transferred between scenarios.

## API and runtime boundary

The Dashboard review page uses Harvester's loopback API to load the catalogue, run history and individual run records, and consumes the existing run-update WebSocket for refresh notifications. It does not connect to brokers, databases, journals or exchange APIs.

Harvester remains responsible for API origin validation, run identity, result redaction and the production/runtime boundary. No browser-side local storage or file persistence is used for scenario state.

## Explicitly deferred

These capabilities are not part of PR #2083:

- Residual Conservative category-level scenario duplication audit — [#2086](https://github.com/45s/coinzilla/issues/2086);
- persistent graph sessions and reusable profiles, including batch/profile comparison — [#2087](https://github.com/45s/coinzilla/issues/2087);
- completion of the partial cross-strategy concurrent BUY/SELL graph proof — [#2088](https://github.com/45s/coinzilla/issues/2088).

Graph authoring/editing, manual graph stepping and session controls are also deferred. The canonical graph remains reviewable in DSR without any mutation controls.

## Verification

- Dashboard API tests prove canonical scenario step fields survive transport adaptation.
- Dashboard component tests prove Given/When/Then/Must not and canonical graph nodes/transitions are visible, while mutation controls are absent.
- Harvester host/API tests prove scenario definitions are published as immutable snapshots and deferred workspace endpoints are not exposed.
- HSR acceptance executes only scenarios whose canonical definition and production executor are both verified as executable.
- Browser-driven E2E remains unavailable until a browser automation harness is added; manual acceptance is documented separately.
