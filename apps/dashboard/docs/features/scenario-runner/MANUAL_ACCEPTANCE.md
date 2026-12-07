# DSR manual acceptance guide

**Scope:** verify strategy-first, read-only review of canonical Harvester scenarios and graphs. HSR execution is verified by the Harvester automated test suite; DSR does not submit or step scenarios.

## 1. Start the applications

From the repository root:

```sh
pnpm install
pnpm run app
```

Open the Dashboard at the URL printed by Angular CLI and select **Scenario Runner**. Keep Harvester's API loopback-only; do not expose it through a LAN, reverse proxy or remote host.

## 2. Find a scenario

1. Confirm the first backend-published strategy is selected automatically; no placeholder choice is shown.
2. Confirm **Recovery Seller** is selected by default when it is the first strategy published by Harvester.
3. Confirm the **Scenario** selector is enabled immediately and contains only scenarios for the selected strategy.
4. Select **`RS001 — Configured ARB initial BUY`** (full scenario ID: `RS-RUNTIME-GRAPH-001`).
5. Confirm the scenario ID, description, catalogue status and execution status are visible.
6. Switch to **Conservative** and confirm only Conservative scenarios appear.
7. Confirm switching strategy clears the previous scenario and its run/evidence selection.
8. On `RS-RUNTIME-GRAPH-001`, confirm the **Next scenario** button links to `RS-RUNTIME-GRAPH-003`; follow it and confirm DSR selects the full-BUY-fill scenario.

## 3. Understand the scenario

1. Read **Business Situation** to understand what the strategy is expected to do.
2. Review **Pair Configuration**: the complete `ARBUSDT` Recovery Seller pair configuration is owned by the canonical scenario; it does not read the operator's live pair list. Market precision comes from shared HSR market metadata.
3. Review **Initial Account State**: balances, legacy position and open orders.
4. Read **What Happens** in order. Do not infer or reorder events.
5. Review **Expected Result** and **Must not** constraints.
6. In `RS-RUNTIME-GRAPH-003`, confirm **What Happens** contains a market tick followed by a full `BUY_FILL`, and the expected result shows a FILLED BUY plus the resulting Portfolio quantity and quote cost basis.
7. Expand complete Given data when the full source contract is needed.

All values must come from Harvester's canonical scenario definition. DSR must not calculate, rewrite or invent financial values or expected outcomes.

## 4. Review the directed graph

1. Confirm the root node is **RS configuration loaded — no order submitted**.
2. Confirm one `MARKET_TICK` transition leads to **Market price received — RS BUY order submitted**.
3. For `RS-RUNTIME-GRAPH-003`, confirm the `BUY_FILL` transition leads from the submitted BUY to **Full BUY fill applied to production Portfolio**.
4. Confirm the graph displays backend-published node labels, event types and transition IDs.
5. Confirm the graph is read-only; no graph editor or manual transition controls are available.

## 5. Review blocked scenarios and evidence

1. Confirm PARTIAL/BLOCKED scenarios remain visible with their readiness reasons.
2. Confirm blocked scenarios are not represented as executable.
3. Review existing run IDs, statuses, assertions, traces and diagnostics when evidence is available.
4. Confirm technical inspection preserves original DTO fields.

## 6. Confirm the read-only boundary

DSR must not expose scenario input editing, scenario submission, run cancellation/replay, graph editing, manual graph stepping, saved profiles, persistent sessions, batch execution or profile comparison. It must not connect directly to brokers, exchanges, databases or Harvester persistence files.

## 7. Automated HSR verification

Run the canonical HSR acceptance on the exact PR head:

```sh
pnpm --filter @coinzilla/harvester test:hsr
```

HSR must execute only canonical scenarios whose definitions and production executor bindings are verified. The ARBUSDT initial-BUY scenario imports `recoverySellerPairs.ARBUSDT`, loads that exact pair into production Harvester composition, injects a simulated `MARKET_TICK` at 1 USDT, waits for the production decision, and returns order/result evidence. The simulated broker must never place a LIVE or TESTNET exchange order.

## Deferred work

- Residual Conservative category-level duplication audit: [#2086](https://github.com/45s/coinzilla/issues/2086).
- Persistent graph sessions and reusable profiles: [#2087](https://github.com/45s/coinzilla/issues/2087).
- Cross-strategy graph completion: [#2088](https://github.com/45s/coinzilla/issues/2088).

Browser-driven E2E remains unavailable until a browser automation harness is added. Component/API tests plus this manual guide are the current DSR UI verification boundary.
