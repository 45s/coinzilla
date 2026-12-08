# Dashboard Scenario Runner roadmap

**Scope:** read-only canonical scenario and graph review in PR #2083.

## Delivery in PR #2083

- Consume the canonical Harvester scenario catalogue using opaque registration identifiers and backend-published strategy display metadata.
- Require Strategy selection first and filter Scenario options by the published stable strategy key; clear stale scenario/run selection on strategy changes.
- Present structured Given data as Business Situation, Pair Configuration and Initial Account State, followed by ordered events and expected results.
- Display scenario metadata and execution readiness without inventing client-side semantics.
- Display canonical Given, ordered When steps, expected Then state and Must not outcomes.
- Render the exact backend-published directed graph as an SVG and as a readable node/transition list.
- Keep PARTIAL/BLOCKED scenarios visible for review without offering execution controls.
- Inspect recent HSR/Scenario Runner records, assertions, traces, diagnostics and original DTO payloads.
- Refresh run details from the existing event stream.
- Render every next-scenario target published by Harvester, preserving the legacy single-link field and allowing multiple alternative continuations. Selecting a link only changes the reviewed catalogue entry; no runtime state crosses HSR runs.
- Keep the Dashboard review page read-only: no scenario input editor, run submission, cancellation, replay, graph authoring, manual transition controls, saved profiles, persistent sessions, batch runs or comparisons.

Harvester owns all scenario definitions, production execution, graph semantics, readiness, assertions and run evidence. HSR executes the canonical executable inventory through the production Harvester composition with run-local simulated external ports. DSR is only a viewer.

## Deferred work

| Work | Tracking | Boundary |
|---|---|---|
| Residual Conservative category-level scenario duplication audit | [#2086](https://github.com/45s/coinzilla/issues/2086) | Separate scenario-structure task; do not block the first HSR/DSR review release. |
| Persistent graph sessions and reusable profiles | [#2087](https://github.com/45s/coinzilla/issues/2087) | Includes persistence, resume/restart semantics, profile CRUD, batch execution and comparison. |
| Cross-strategy concurrent BUY/SELL graph proof | [#2088](https://github.com/45s/coinzilla/issues/2088) | Keep RS-RUNTIME-GRAPH-002 visible but BLOCKED until independent production evidence is complete. |
| Browser-driven DSR E2E | Follow-up when a browser automation harness is available | Do not claim browser E2E coverage from component tests or manual acceptance. |

## Verification boundary

- API tests verify catalogue flattening and exact scenario-step DTO preservation.
- Component tests verify scenario-step and graph rendering, run inspection and absence of mutation controls.
- Harvester tests verify immutable catalogue snapshots and that persistent graph/profile/session endpoints are not part of this release.
- HSR acceptance verifies only scenarios marked executable by the canonical definition and production executor.
- Use exact-head GitHub Actions as the verification source. A historical green commit does not verify a later PR head.

## Non-goals

Dashboard must not own strategy registrations, scenario definitions, expected financial outcomes, transition guards, broker behavior, trading decisions or persistence. It must not call exchange APIs or read Harvester files/databases directly.
