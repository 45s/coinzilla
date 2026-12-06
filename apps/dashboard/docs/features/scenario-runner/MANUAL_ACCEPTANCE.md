# DSR manual acceptance guide

**Scope:** verify read-only review of canonical Harvester scenarios and graphs. HSR execution is verified by the Harvester automated test suite; DSR does not submit or step scenarios.

## 1. Start the applications

From the repository root:

```sh
pnpm install
pnpm run app
```

The root `pnpm run app` command starts the Harvester server and Dashboard client together. The Dashboard normally opens at `http://127.0.0.1:4200`; use the exact URL printed by Angular CLI if that port is occupied. Harvester's local API listens at `http://127.0.0.1:4201`.

Open the Dashboard and select **Scenario Runner** in the left navigation. Keep the API loopback-only. Do not expose it through a LAN, reverse proxy, container port mapping or remote host.

## 2. Review a canonical scenario

1. Confirm **Strategy** is the first discovery control and no scenario is preselected before a strategy is chosen.
2. Select a strategy and confirm the scenario selector contains only scenarios belonging to that strategy according to Harvester's published catalogue metadata.
3. Switch to another strategy and confirm the previous scenario and its graph/run/evidence selection are cleared unless that same scenario is explicitly present in the new strategy.
4. Confirm EXECUTABLE, PARTIAL and BLOCKED scenarios remain visible within the selected strategy.
5. Select a scenario and confirm the displayed scenario ID, catalogue status, execution status, description and readiness reasons match Harvester's catalogue.
6. Expand/review the **Given** initial state.
7. Review the ordered **When** business steps.
8. Review the **Then** expected outcome and **Must not** forbidden outcomes.
9. Confirm the displayed values are backend-provided JSON; DSR must not rewrite quantities, financial values, order states or expected outcomes.

## 3. Review the directed graph

1. Find a scenario that publishes a graph.
2. Confirm every backend-published node is present in the SVG and textual node list.
3. Confirm every backend-published transition is present as a directed edge and in the textual transition list.
4. Confirm labels show the node kind, node label/ID, event type and transition ID.
5. Use the keyboard-focusable, scrollable graph viewport on narrow screens.
6. Confirm the canonical graph is read-only: there are no graph-definition editors, save/duplicate/delete controls, transition selectors or manual-step controls.

## 4. Review blocked and partial scenarios

1. Select `RS-RUNTIME-GRAPH-002`.
2. Confirm it remains visible with catalogue status **PARTIAL** and execution status **BLOCKED**.
3. Confirm its readiness reason links to issue [#2088](https://github.com/45s/coinzilla/issues/2088).
4. Confirm DSR still renders its canonical Given/When/Then and graph.
5. Confirm there is no Run scenario button or editable input for any scenario, including executable scenarios.

The partial graph must not be promoted to executable until its cross-strategy BUY/SELL ordering, fill, rejection, cancellation, expiry and accounting assertions are independently proven.

## 5. Inspect existing execution evidence

1. Select an entry under **Recent runs**.
2. Confirm the run ID, scenario ID, status and source revision are displayed.
3. Review the generic assertion summary and individual expected/actual evidence.
4. Review the ordered trace and select a trace item to inspect its original payload.
5. Open technical inspection and confirm unknown fields, explicit nulls and false values are preserved in the original DTO.
6. Confirm copy/download actions only export the selected evidence; they do not mutate Harvester state.

## 6. Confirm the read-only boundary

The DSR page must not expose:

- scenario input editing or scenario submission;
- run cancellation or exact-run replay;
- graph editing or graph CRUD;
- manual graph transition execution;
- saved profiles or persistent sessions;
- batch execution or profile comparison.

The page reads the canonical catalogue, run history and individual run records and listens for run-update notifications. It does not connect to a broker, exchange, database or Harvester persistence file.

## 7. Automated HSR verification

From the repository root, run the canonical HSR command through GitHub Actions for the PR head:

```sh
pnpm --filter @coinzilla/harvester test:hsr
```

HSR must discover and execute every canonical scenario marked EXECUTABLE through its registered production-flow executor. PARTIAL/BLOCKED scenarios remain visible to DSR but are excluded from executable acceptance until their proof is complete.

## Deferred work

- Residual Conservative category-level duplication audit: [#2086](https://github.com/45s/coinzilla/issues/2086).
- Persistent graph sessions and reusable profiles: [#2087](https://github.com/45s/coinzilla/issues/2087).
- Cross-strategy graph completion: [#2088](https://github.com/45s/coinzilla/issues/2088).

Browser-driven E2E remains unavailable until a browser automation harness is added. Component/API tests plus this manual guide are the current DSR UI verification boundary.
