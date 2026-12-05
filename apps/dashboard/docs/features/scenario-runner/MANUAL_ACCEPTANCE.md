# DSR manual acceptance guide

**Scope:** verify the Dashboard Scenario Runner against the local Harvester API, persistent graph sessions and the registered production-runtime graph executor.

## 1. Start the application

From the repository root:

```sh
pnpm install
pnpm run app
```

The root `pnpm run app` command starts the Harvester server and Dashboard client together. The Dashboard normally opens at `http://127.0.0.1:4200`; use the exact URL printed by Angular CLI if that port is occupied. Harvester's local API listens at `http://127.0.0.1:4201`.

Profiles and sessions persist in `apps/harvester/data/scenario-runner/workspace.json`. To use another location, set `HARVESTER_SCENARIO_WORKSPACE_DIRECTORY` to an absolute directory before starting Harvester.

Open the Dashboard and select **Scenario Runner** in the left navigation. The API is loopback-only and requires no token. Do not expose it through a LAN, reverse proxy, container port mapping or remote host.

## 2. Select the concurrent-strategy graph scenario

Select **RS-RUNTIME-GRAPH-002** from the live Harvester catalogue. Confirm its status is **EXECUTABLE** and inspect the published graph.

The scenario starts the real Conservative and Recovery Seller production strategies against one run-local simulated broker and the same market:

- Conservative owns the BUY commitment.
- Recovery Seller owns the legacy-inventory SELL commitment.
- Recovery Seller starts with a valid legacy inventory of 0.01 ZRO funded by 0.01 USDT. The first market tick opens its production BUY cycle while the initial Conservative BUY is rejected once. After the Recovery Seller BUY fill, the next market tick opens the Recovery Seller SELL while the Conservative BUY retry is accepted.
- No exchange credentials or live/testnet broker are used.

The graph covers BUY-first and SELL-first partial/full fill paths, broker rejection, cancellation and expiry. It uses declarative `input-equals` and `order-status` guards. The Dashboard lists only transitions approved by the backend's current session state; the isolated worker re-checks each guard before applying the event.

The scenario input editor is prefilled from the canonical input. The important values are:

```json
{
  "marketPrice": "12.3",
  "symbol": "ZROUSDT",
  "baseAssetCode": "ZRO",
  "quoteAssetCode": "USDT",
  "venue": "binance",
  "initialBuyPrice": "2",
  "quoteBalanceFree": "1000",
  "priceIncrement": "0.001",
  "quantityIncrement": "0.01",
  "minQuantity": "0.01",
  "minNotional": "5",
  "investment": 100,
  "orderQuantity": 5,
  "sellQuantity": 0.01,
  "keepQuantity": 1,
  "minProfit": 0.2,
  "priceStepPercent": 0.05,
  "makerPercent": 0,
  "takerPercent": 0,
  "thirdAssetFeeQuoteValue": "0",
  "pricePrecision": 3,
  "quantityPrecision": 2,
  "legacyInvested": 0.01,
  "legacyQuantity": 0.01,
  "enableVolatilityProtection": false,
  "externalOrdersPolicy": "IGNORE",
  "conservativeBuyEnabled": true,
  "conservativeInvestment": 100,
  "conservativeOrderQuantity": 5,
  "conservativeMinProfit": 0.2,
  "rejectSide": "NONE",
  "rejectStrategyId": "CG_coinGrabber"
}
```

Create a new session after changing its input. A session keeps the input snapshot it was created with; editing the input editor does not mutate an existing session.

## 3. Create and edit reusable graph definitions

1. Keep **RS-RUNTIME-GRAPH-002** selected. In **Reusable graph definitions**, select **Canonical scenario graph**.
2. Enter a name such as **Concurrent fills - manual variant**.
3. In the graph JSON editor, add or change a node `label` while keeping node/transition IDs, event types, guards and topology valid.
4. Select **Save as reusable graph**. Confirm the saved graph appears in the selector and the diagram updates from the backend-returned definition.
5. Reload the browser. Confirm the reusable graph is still listed; graph definitions are stored by Harvester, not browser state.
6. Select the saved graph, make another valid edit, and choose **Save graph changes**. Confirm the existing graph ID is updated rather than creating a duplicate.
7. Choose **Duplicate graph** and confirm a second graph appears without changing the original.
8. Delete the duplicate and confirm only that reusable definition disappears. The backend rejects deletion of any graph still referenced by a saved profile or session; remove those references first.
9. Select **Canonical scenario graph** again and confirm the original backend-published graph remains unchanged.

Invalid JSON or a graph that fails Harvester validation must show an error and must not create/update a saved graph.

## 4. Execute a complete BUY-first path

1. Leave `rejectSide` as `NONE` and `rejectStrategyId` as `CG_coinGrabber`. Create a new graph session.
2. Select `initial-orders-open`. Enter `{"price":"2"}` and execute it. Confirm the Recovery Seller BUY is **OPEN** and the first Conservative BUY is **REJECTED**.
3. Select `recovery-buy-filled`. Enter `{}` and execute it to fill the Recovery Seller BUY.
4. Select `concurrent-orders-open`. Enter `{"price":"12.3"}` and execute it. Confirm the Conservative BUY retry and Recovery Seller SELL are both **OPEN**.
5. Select `buy-partial`. Enter `{"quantity":"2","price":"12.3"}` and execute it.
6. Select `sell-partial-continue`. Enter `{"quantity":"2","price":"12.3"}` and execute it.
7. Select `buy-fill-after-sell-partial`. Enter `{}` and execute it. An omitted fill quantity means the remaining order quantity.
8. Select `sell-fill-after-buy-fill`. Enter `{}` and execute it.
9. Confirm both concurrent orders are **FILLED**, the graph reaches `both-filled-buy-first`, and the run detail contains passing production assertions, trace, diagnostics and raw payload.

## 5. Verify the alternate fill order and partial-fill state

Create a fresh session for each path; a completed graph session cannot be reused.

- **SELL-first:** execute `initial-orders-open`, `recovery-buy-filled`, `concurrent-orders-open`, `sell-partial-first`, `buy-partial-continue`, `sell-fill-after-buy-partial`, then `buy-fill-after-sell-fill`. Confirm both orders finish **FILLED** at `both-filled-sell-first`.
- **BUY-first partial-only:** execute `initial-orders-open`, `recovery-buy-filled`, `concurrent-orders-open`, `buy-partial`, then `sell-partial-terminal`. Confirm both orders remain **PARTIALLY_FILLED** with executed quantity `2`.
- **SELL-first partial-only:** execute `initial-orders-open`, `recovery-buy-filled`, `concurrent-orders-open`, `sell-partial-first`, then `buy-partial-terminal`. Confirm the same partial-fill state.

The transition selector must change after each accepted step. Guard-failing transitions must not be selectable, and the API must reject a stale or invalid transition even if a client submits it directly.

## 6. Verify rejection, cancellation and expiry branches

For rejection paths, change `rejectSide` **before creating the session**:

- Set `rejectSide` to `BUY` and keep `rejectStrategyId` as `CG_coinGrabber`. Create a session and execute `buy-rejected` with `{"price":"2"}`. Confirm the Conservative BUY is **REJECTED** while the Recovery Seller BUY remains **OPEN**.
- Set `rejectSide` to `SELL` and set `rejectStrategyId` to `RS_recoverySeller`. Create a new session, execute `initial-orders-open` with `{"price":"2"}`, fill the Recovery Seller BUY through `recovery-buy-filled`, then execute `sell-rejected` with `{"price":"12.3"}`. Confirm the Recovery Seller SELL is **REJECTED** while the Conservative BUY remains **OPEN**.

For cancellation and expiry, restore `rejectSide` to `NONE` and `rejectStrategyId` to `CG_coinGrabber`, create a fresh session and execute `initial-orders-open`, `recovery-buy-filled`, `concurrent-orders-open` first:

- BUY cancellation: `buy-cancel`, then `buy-cancel-recover`.
- SELL cancellation: `sell-cancel`, then `sell-cancel-recover`.
- BUY expiry: `buy-expire`, then `buy-expire-recover`.
- SELL expiry: `sell-expire`, then `sell-expire-recover`.

Use `{}` for the cancellation/expiry event and `{"price":"12.3"}` for the following market tick. Confirm the next market tick restores both commitments to **OPEN**. Inspect the run evidence for the accepted exchange event and the resulting order states.

## 7. Save, reload and replay profiles

- Save a completed or paused session as a named profile.
- Confirm the profile shows its scenario ID, update timestamp and saved transition count.
- Reload the browser. The profile must still be listed because persistence is owned by Harvester, not browser local storage.
- Create a new session from the saved profile. Confirm its accepted event prefix replays through the production runner.
- Execute the next guard-approved transition and inspect the returned run evidence.

Profiles retain the input snapshot and validated graph path. They do not store browser-only state.

## 8. Resume and manage persistent sessions

- Select an existing session. DSR reloads its server-owned current node, accepted path, latest run and diagnostics.
- Restart Harvester after a completed or reset session, then refresh the Dashboard session/profile lists. Saved profiles and inactive sessions must remain present.
- Reset a non-running session. It must return to **READY** at the canonical start node with an empty replay path and freshly evaluated start guards.
- Delete an inactive session and confirm the destructive-operation dialog. The deleted session must disappear from the list.
- To exercise cancellation manually, start a graph step and select **Cancel active step** while the session is **RUNNING**. This graph is intentionally fast, so the transition may finish before a manual click can race it; automated cancellation tests hold the worker response to verify cancellation deterministically.
- If Harvester stops while a worker result is unavailable, the session must appear as **INTERRUPTED**. DSR must not assume the event was applied; reset the session before continuing. A graph revision mismatch produces **STALE** and also requires reset.

## 9. Execute and compare a batch

1. Select the same scenario and choose two saved profiles.
2. Select **Run and compare saved profiles**.
3. Watch the progress indicator update for each profile. Runs execute sequentially through the normal Harvester Scenario Runner API.
4. Compare the side-by-side table: profile, terminal run status, backend assertion summary, run ID and error.
5. Select **Inspect run** for either row. The batch table remains visible while individual run detail opens.
6. Inspect run identity/status, source revision, input, execution history, assertions, trace, diagnostics, errors and the complete raw backend payload.

Dashboard does not calculate expected trading values. It displays results returned by Harvester.

## 10. Automated verification

Run from the repository root:

```sh
pnpm --filter @coinzilla/dashboard build
pnpm --filter @coinzilla/dashboard test
pnpm --filter @coinzilla/dashboard test:coverage

pnpm --filter @coinzilla/harvester test
pnpm --filter @coinzilla/harvester test:targeted
pnpm --filter @coinzilla/harvester test:hsr
```

The process-backed HTTP acceptance test can be run directly:

```sh
pnpm --filter @coinzilla/harvester exec node --test src/infrastructure/http/scenario-runner-process-acceptance.test.js
```

It exercises the real Harvester HTTP host, isolated production runtime executor, graph transitions, run evidence, profile replay, session reset/deletion and workspace persistence across host recreation.

## 11. Execution safety and current E2E boundary

DSR uses run-local simulation ports and production Harvester application/domain functions. This graph scenario does not submit LIVE or TESTNET exchange orders and does not read broker credentials or production trading state.

**Browser-driven E2E status: BLOCKED.** The repository currently has no Playwright, Cypress, Puppeteer or WebDriver dependency/configuration and no browser E2E runner convention. The verified automated integration boundary is the process-backed Harvester HTTP acceptance test plus Dashboard application/component tests. The walkthrough above is manual browser acceptance, not an automated browser test.
