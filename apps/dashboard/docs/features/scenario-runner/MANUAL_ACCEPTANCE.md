# DSR manual acceptance guide

**Scope:** verify the Dashboard Scenario Runner against the real local Harvester API and its registered isolated production-runtime executor.

## 1. Start the application

From the repository root:

```sh
pnpm install
pnpm run app
```

The root `pnpm run app` command starts the Harvester server and Dashboard client together. The Dashboard development server normally opens at `http://127.0.0.1:4200`; use the exact URL printed by Angular CLI if that port is occupied. Harvester's local API listens at `http://127.0.0.1:4201`.

No additional DSR environment variable is required for the default workspace. Profiles and sessions persist in `apps/harvester/data/scenario-runner/workspace.json`. To use a different location, set `HARVESTER_SCENARIO_WORKSPACE_DIRECTORY` to an absolute directory before starting Harvester.

Open the Dashboard URL and select **Scenario Runner** in the left navigation. The API is loopback-only and requires no token. Do not expose it through a LAN, reverse proxy, container port mapping or remote host.

## 2. Select a real executable graph scenario

Select `RS-RUNTIME-GRAPH-001` from the live Harvester catalogue. Confirm that its status is **EXECUTABLE**, inspect the published graph and confirm that it contains these backend-published transitions:

- `observe-market`
- `submit-buy`

If the catalogue reports **BLOCKED** or **PRELIMINARY**, read the backend readiness reason. Do not try to bypass it. Windows development uses the guarded Node simulation launcher. Linux requires the verified Bubblewrap sandbox to be available and enabled. There is no unsandboxed fallback.

The scenario input editor is prefilled from the canonical scenario's default input. The exact example is:

```json
{
  "symbol": "LINEAUSDT",
  "investment": 10,
  "marketPrice": "12.3",
  "quantityPrecision": 3,
  "pricePrecision": 4,
  "stepSize": "0.001",
  "tickSize": "0.0001",
  "minQty": "0.001",
  "minNotional": "5",
  "quoteAsset": "USDT",
  "baseAsset": "LINEA",
  "commissionRate": "0.001",
  "makerCommissionRate": "0.001",
  "takerCommissionRate": "0.001",
  "commissionAsset": "USDT",
  "commissionSide": "QUOTE",
  "keepQuantity": "0",
  "sellPriceOffset": "0",
  "minProfit": "0.01",
  "maxCycles": 1,
  "maxSlippageBps": 10,
  "minMarketPrice": "0",
  "maxMarketPrice": "100",
  "marketOpen": true
}
```

Leave this canonical default input unchanged for the first walkthrough.

## 3. Execute multiple real graph transitions

1. Create a new graph session.
2. Select the backend-published `observe-market` transition.
3. Enter `{"price":"3"}` in the event JSON editor. The transition event type comes from the canonical graph; the Dashboard does not invent it.
4. Select **Execute selected graph step**.
5. Confirm the session becomes **PAUSED**, the current node becomes `market-observed`, the replay path contains one accepted event, and the returned run evidence is available.
6. Save the session as a profile named **Market observed**.
7. Select the `submit-buy` transition.
8. Enter `{"price":"2"}` and execute it.
9. Confirm the session becomes **COMPLETED**, the current node becomes `buy-submitted`, and the run detail contains the backend result, assertions, trace, diagnostics and raw payload.
10. Save the completed path as a second profile named **Buy submitted**.

The two event JSON objects above are the values entered in the Dashboard. The API receives the backend transition event type together with the event data.

## 4. Save, reload and replay profiles

- Select **Market observed** in the saved-profile selector. Confirm its scenario ID, update timestamp and saved transition count are displayed.
- Reload the browser page. The profile must still be listed because persistence is owned by Harvester, not browser local storage.
- Select the profile and create a new session from it. Confirm the accepted prefix replays to `market-observed`.
- Execute `submit-buy` with `{"price":"2"}`. Confirm the new session reaches `buy-submitted`.
- Select **Buy submitted** and confirm its two-transition path is retained.

## 5. Resume and manage persistent sessions

- Select an existing session in the saved-session selector. DSR reloads its server-owned current node, accepted path, latest run and diagnostics.
- Restart Harvester after a completed or reset session, then refresh the Dashboard session/profile lists. The saved profiles and inactive sessions must still be present.
- Reset a non-running session and confirm it returns to **READY** at the canonical start node with an empty replay path.
- Delete an inactive session and confirm the destructive-operation dialog. The deleted session must disappear from the list.
- To exercise cancellation manually, start a graph step and select **Cancel active step** while the session is **RUNNING**. This demonstration graph is intentionally fast, so the transition may finish before a manual click can race it; the automated cancellation tests hold the worker response to verify cancellation deterministically.
- If Harvester stops while a worker result is unavailable, the session must appear as **INTERRUPTED**. DSR must not assume the event was applied; reset the session before continuing. A graph revision mismatch produces **STALE** and also requires reset.

## 6. Execute and compare a batch

1. Select the same scenario and select both **Market observed** and **Buy submitted** profiles.
2. Select **Run and compare saved profiles (2)**.
3. Watch the progress indicator update for each profile. Runs execute sequentially through the normal Harvester Scenario Runner API.
4. Compare the side-by-side table: profile, terminal run status, backend assertion summary, run ID and error.
5. Select **Inspect run** for either row. The batch table remains visible while the individual run detail opens.
6. Inspect run identity/status, source revision, input, execution history, assertions, trace, diagnostics, errors and the complete raw backend payload.

Dashboard does not calculate expected trading values. The table displays only results returned by Harvester.

## 7. Automated verification

Run from the repository root:

```sh
pnpm --filter @coinzilla/dashboard build
pnpm --filter @coinzilla/dashboard test
pnpm --filter @coinzilla/dashboard test:coverage

pnpm --filter @coinzilla/harvester test
pnpm --filter @coinzilla/harvester test:targeted
```

The process-backed HTTP acceptance test can be run directly:

```sh
pnpm --filter @coinzilla/harvester exec node --test src/infrastructure/http/scenario-runner-process-acceptance.test.js
```

It discovers the real registered graph scenario, executes multiple transitions through the isolated production runtime executor, inspects run evidence, saves/replays profiles, resets/deletes sessions and recreates the Harvester host over the same workspace directory to prove persistence.

## 8. Execution safety and current E2E boundary

DSR uses run-local simulation ports and the production Harvester application/domain functions. This graph example does not submit LIVE or TESTNET exchange orders and does not read broker credentials or production trading state.

**Browser-driven E2E status: BLOCKED.** The repository currently has no Playwright, Cypress, Puppeteer or WebDriver dependency/configuration and no browser E2E runner convention. The verified automated integration boundary is the process-backed Harvester HTTP acceptance test plus Dashboard application/component tests. The walkthrough above is the manual browser acceptance procedure; it is not represented as an automated browser test.
