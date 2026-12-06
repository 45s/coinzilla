# Dashboard Scenario Runner — read-only review specification

## Purpose

The Dashboard Scenario Runner (DSR) is a read-only browser interface for reviewing the canonical business scenarios published by Harvester. It lets an operator inspect scenario definitions, their Given/When/Then contract, forbidden outcomes, directed graph and previously recorded execution evidence.

HSR remains the execution and verification host. It discovers canonical executable scenarios and runs them through the production Harvester composition with isolated simulation ports and independent business assertions. DSR does not implement strategy behavior or act as a second scenario runner.

## Ownership and boundaries

- Harvester owns the canonical scenario catalogue, scenario definitions, input schema, expected outcomes, graph nodes/transitions, execution readiness, run records, assertions and diagnostics.
- HSR owns automated scenario execution and production-flow verification.
- Dashboard owns only API transport adaptation, scenario browsing, read-only graph rendering, run-history navigation and generic evidence presentation.
- Dashboard must display Given, When, Then and Must not exactly as supplied by Harvester. It must not infer or rewrite business semantics.
- Dashboard renders the exact canonical graph DTO. It does not author graphs, infer guards, select transitions or mutate scenario definitions.
- The DSR page performs no scenario submission, cancellation, replay, graph mutation, profile/session mutation or batch execution.

## Strategy-first scenario discovery

The first discovery control is a **Strategy** selector. The operator must select a strategy before choosing a scenario. The scenario selector then contains only scenarios whose strategy membership is explicitly supplied by Harvester's catalogue DTO.

- Strategy options use backend-published, display-safe metadata; the opaque routing identifier is never shown as a strategy name.
- Dashboard does not hardcode strategy IDs/names or infer membership from scenario IDs, titles, folders, executor names or other conventions.
- Changing strategy clears a selected scenario, graph/run selection and scenario-specific evidence that do not belong to the newly selected strategy.
- EXECUTABLE, PARTIAL and BLOCKED scenarios remain discoverable within their strategy, with readiness shown exactly as published by Harvester.
- Missing or unknown strategy metadata is surfaced as unavailable/invalid catalogue data; it is not silently assigned to a guessed strategy.

## Read-only scenario review

After selecting a strategy, the page provides:

- a scenario selector filtered to that strategy, using opaque catalogue routing identifiers;
- scenario identity, layer, status, execution status, description and readiness reasons;
- the canonical Given initial state;
- the ordered When business steps;
- the expected Then outcome;
- forbidden Must not outcomes;
- a directed SVG graph plus a textual node/transition listing;
- recent run history and generic run inspection, including assertions, trace, diagnostics and original DTO fields.

A scenario marked PARTIAL/BLOCKED remains visible for review. It must not be represented as executable. The current cross-strategy concurrent BUY/SELL graph is intentionally blocked pending issue #2088.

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
