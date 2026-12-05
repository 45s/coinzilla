# Coinzilla Dashboard

Angular + TypeScript client for the Coinzilla operational dashboard.

## Current state

The dashboard uses the StarAdmin-inspired warm light palette by default: Athens-grey canvas, white surfaces, warm orange `#F29F67`, charcoal `#1E1E2C`, and blue/teal/yellow supporting accents. The persistent sidebar provides Overview, Bots, Brokers, GitHub and Scenario Runner. Selecting Brokers reveals primary Markets, Orders, History and Ledger tabs. The Orders workspace exposes secondary Orders, Open Orders and Exchanges tabs; History exposes Fills and Commissions. Selecting Bots reveals Operators, Orders, a disabled future Positions tab and the existing Portfolio workspace. Existing records and live account pages remain accessible without moving them into the global sidebar. A persistent theme picker retains the original Emerald appearance and the Midnight Terminal, Clean Light, OLED / Neon, Green Terminal, Arctic, Warm Graphite, and System palettes. Theme choice is stored in browser local storage. The Overview is a live, read-only Harvester workspace. It reads API reachability from `/api/v1/trading/operator/status` and consumes validated runtime, configured-market and Portfolio snapshots from the existing `/api/v1/trading/events` WebSocket. Quantities and financial values remain exact source strings. The current read model does not expose total account valuation or historical equity performance, so Overview does not invent those figures. Connectivity and reported runtime readiness are shown separately; neither implies exchange readiness or permission to trade. The separate **Bots** workspace consumes versioned runtime, market and Portfolio snapshots from Harvester's existing loopback WebSocket stream and exposes confirmation-gated BUY pause controls over the existing HTTP command endpoint. Orders, Fills, and Commissions are separate read-only pages that request actual persisted Harvester records through the unauthenticated loopback-only `/api/v1` HTTP contract. Exchanges and Open Orders consume full account and order snapshots over the local Harvester WebSocket only; these two pages make no browser HTTP requests. The Market Screener displays Bitunix Futures public REST market data through Harvester; Bitunix Spot and Binance markets are visible future source options but are not enabled. The native rolling 24h percentage is displayed from Bitunix's public WebSocket ticker field; missing 5m, 1h, and 4h fields stay N/A. The Dashboard performs no movement calculations. Favourites are stored in source-specific one-year browser cookies. The screener fetches on page load and explicit refresh only; it does not poll in the background. The **GitHub PRs** page lists every open pull request in `45s/coinzilla`, including drafts, with the current head commit's committer timestamp and Dashboard-local work labels. Its label manager supports inline rename, per-label square color swatches, deletion and drag-to-reorder with browser-local persistence. Every defined label appears in every PR row: assigned chips use their configured color for both text and border; unassigned chips are neutral grey. New labels are created with the default blue color using a compact name input/Add row, then recolored later from the label list. Clicking a PR chip changes only that PR assignment; clicking a color square changes only the label color. Re-entering the page fetches a fresh snapshot, and the manual Refresh action remains anchored inside the Labels panel. No background polling or GitHub mutations are performed.

### Markets theme contract

The Market Screener feature stylesheet uses the shared Dashboard theme tokens for page text, surfaces, borders, and controls (for example, `--text`, `--muted`, `--panel-bg`, `--surface-bg`, `--control-bg`, and `--line`). Do not add fixed palette colors for neutral feature UI: the selected theme must control the Markets page just like the shell and other Dashboard pages. Keep status colors only where they communicate market state or direction.

## Requirements

- Node.js 24.15 or newer
- pnpm `12.11.2`, invoked from the repository root
- Dependencies installed from the root lockfile

## Development

From the repository root:

```sh
pnpm install
pnpm --filter @coinzilla/dashboard start
```

The development server binds to `127.0.0.1`. Open the URL printed by Angular CLI; it may choose a port other than `4200` if that port is occupied. Harvester accepts the local Dashboard origin on any valid `localhost` or `127.0.0.1` HTTP port while keeping its API listener loopback-only. Run `pnpm --filter @coinzilla/harvester dev` in a separate terminal. The local API starts with Harvester at `http://127.0.0.1:4201`; no token is required. Runtime/operator, market and provider-account pages remain connected even if relational history persistence is unavailable; Orders, Fills and Commissions then show an explicit unavailable response (HTTP 503), never an empty success. Exchanges and Open Orders open the local WebSocket at `/api/v1/trading/events`, receive a full account snapshot on connect/reconnect, and make no HTTP requests. Bots consumes complete versioned operator snapshots from the same socket, distinguishes socket health from snapshot freshness, and never polls REST for runtime state. Persisted Orders/Fills/Commissions continue to use their existing HTTP resources and WebSocket invalidation hints; those HTTP snapshots remain authoritative for persisted history.

Build and test:

```sh
pnpm --filter @coinzilla/dashboard build
pnpm --filter @coinzilla/dashboard test
pnpm --filter @coinzilla/dashboard test:coverage
```

## Scenario Runner

The Dashboard Scenario Runner (DSR) is a generic client of Harvester's Scenario Runner API. It discovers a flat catalogue of backend-published scenario DTOs, renders metadata and input schemas, submits executable scenarios, and presents returned run status, assertions, trace, diagnostics and complete raw payloads. The HTTP adapter translates the API's legacy routing field into an opaque registration token; no strategy names, identifiers, definitions, trading rules or strategy-specific result projections enter the application or presentation layers.

Scenarios that publish a canonical graph also expose a generic graph workspace:

- The graph is read-only and comes from Harvester. DSR renders the supplied nodes/transitions; it does not edit canonical graph definitions, node semantics or guards.
- Select an outgoing transition, enter its event data as a JSON object, and choose **Execute selected graph step**. Harvester validates the transition and event, evaluates guards, then replays the accepted prefix and selected event through the isolated production worker.
- **Run profiles** save the validated scenario input and accepted event path. Selecting a profile and executing a step restores the session by replaying its saved path through Harvester before executing the next selected transition.
- **Run and compare saved profiles** executes the profiles for the selected scenario sequentially, waits for terminal backend run status, and displays backend assertion summaries.
- Saved sessions can be refreshed, reset, cancelled or deleted. If Harvester restarts while a worker result is unavailable, the session is marked **INTERRUPTED** and must be reset before it can continue. If the canonical graph changes between deployments, the session is marked **STALE**; reset it to start against the new graph.

Profiles and graph sessions are persisted by Harvester, separately from trading and ledger state, in `apps/harvester/data/scenario-runner/workspace.json` by default. Set `HARVESTER_SCENARIO_WORKSPACE_DIRECTORY` to use another absolute directory. The file contains scenario inputs and simulated event paths, not credentials or live broker state. DSR execution uses the existing simulation-only scenario adapters; it does not place real orders or perform LIVE/TESTNET exchange operations.

To check DSR locally, run Harvester and Dashboard in separate terminals:

```sh
pnpm --filter @coinzilla/harvester dev
pnpm --filter @coinzilla/dashboard start
```

Open the Dashboard URL printed by Angular CLI and select **Scenario Runner**. The current production-backed graph example is `RS-RUNTIME-GRAPH-001`:

1. Select the scenario and inspect its canonical graph. Its two transitions are `observe-market` and `submit-buy`.
2. For `observe-market`, enter event JSON `{"price":"3"}` and execute the selected step. Harvester should return a PAUSED session at `market-observed`.
3. Save this state as a profile such as **Market observed**.
4. For `submit-buy`, enter `{"price":"2"}` and execute the selected step. Harvester should return a COMPLETED session at `buy-submitted` with production BUY evidence in the run record.
5. Save the completed path as a second profile, then choose **Run and compare saved profiles (2)**. DSR replays both profiles through the real simulation-only production worker and displays the backend assertion summaries.
6. Select a saved profile to restore its accepted event path. Use the session controls to refresh, reset, cancel or delete persisted sessions.

The Harvester API is loopback-only at `http://127.0.0.1:4201`; no token is required. This graph uses the offline simulation adapter and must not place LIVE or TESTNET orders. Windows development uses the guarded Node simulation launcher; Linux remains BLOCKED unless the verified Bubblewrap sandbox is installed and enabled. DSR displays the backend readiness reason rather than falling back to an unsandboxed worker.

See the [Scenario Runner specification](docs/features/scenario-runner/SPEC.md) and [implementation roadmap](docs/features/scenario-runner/RUNNER_ROADMAP.md).

## Bots workspace

The **Bots** page is a structured live view over Harvester's existing operator snapshots. It receives a complete versioned snapshot on connect and reconnect, then receives newer complete snapshots after relevant process, broker, readiness, market, fill, recovery, account-audit, and successful operator BUY-control events. Revisions are monotonic; an older read racing a newer event is discarded server-side, and the client ignores duplicate or out-of-order messages. It shows process state and running duration, effective runtime strategy mode, TESTNET/LIVE environment, readiness and blockers, enabled/blocked/disabled markets, the latest sampled market prices/freshness, and Portfolio inventory/recovery accounting. The Bots stream is state-driven and intentionally does not broadcast every market-price tick. Decimal amounts remain strings and are rendered without browser-side financial calculations.

The current operator API reports one effective `strategyMode` and market-level state. It does not expose individual strategy registration/enablement or per-Position `strategyId`; the page does not invent those statuses or attribute market-level positions to a strategy. A richer strategy-by-strategy view requires a separately coordinated Harvester read-model/API extension.

The connection indicator reports WebSocket health separately from snapshot freshness. A failed resource read is explicit and never rendered as an empty list; the last complete snapshot is retained as stale and commands stay disabled until a complete snapshot returns. There is no manual refresh button or REST polling. Market and global controls use the existing Harvester `pause`, `unpause`, `pauseallbuys`, and `resumeallbuys` HTTP commands and require an explicit confirmation. These controls pause or resume the BUY gate only; they do not stop Recovery SELL evaluation, fill accounting, or safety reconciliation. The local API remains loopback-only and must not be exposed to a LAN, reverse proxy, container port mapping, or remote host.

## Exchanges workspace

The read-only **Exchanges** page lists provider accounts exposed by Harvester's already-running provider readers. Search, connection/environment filters, favourites and account snapshots are handled in the browser. Favourites persist in local storage and are always sorted above other accounts. Balances and open orders arrive together in full `exchange-accounts.snapshot` / `exchange-accounts.updated` WebSocket messages; this page makes no HTTP requests and never opens exchange connections or handles exchange credentials.

The separate **Open Orders** page aggregates the current account-wide open-order snapshots across every connected CEX/provider. It supports exchange, symbol, side and status filters, groups rows by provider account, and shows all available order fields in its details view. Both pages reconnect with bounded backoff and receive a fresh snapshot on each connection. A failed provider read stays visibly unavailable instead of being presented as an empty account/order list. Providers not configured and supported by Harvester are not displayed.

## GitHub PRs workspace

The **GitHub PRs** page reads the public `45s/coinzilla` repository through unauthenticated, read-only GitHub REST requests. It follows all open-PR pagination pages, includes drafts, and derives the displayed commit time from the current head SHA's `commit.committer.date`; it never substitutes PR `updated_at` or commit author time. Refresh occurs on page entry or explicit user action, not on a background polling loop. Reusable work labels are stored only in browser localStorage and are never written to GitHub. A per-PR commit lookup failure does not hide the PR, while an incomplete paginated list is never presented as a complete snapshot. See the [GitHub PR Dashboard specification](docs/features/github-pr-dashboard/SPEC.md).

## Ledger workspace

The **Ledger** page is a read-only view of Harvester's MongoDB-backed execution history. It shows per-market weighted-average accounting, remaining positions and cost basis, recent broker-confirmed executions with commission facts, and sync status for each configured account. The **Sync history** action starts a one-shot read-only broker-history import; it never submits, changes or cancels orders. Harvester owns history retrieval, persistence, idempotency and all accounting. Dashboard only consumes the typed `/api/v1/trading/ledger*` contract and does not connect to MongoDB or a broker.

Configure `HARVESTER_LEDGER_MONGODB_URI` in Harvester's local environment. MongoDB is separate from the existing SQLite history store and is optional to trading startup. The Ledger page now probes MongoDB through Harvester and shows configured/reachable state, database name, last check, round-trip latency, and record presence in the Ledger collections. A connected-but-empty database is shown separately from an unavailable connection; the URI and credentials are never sent to the browser. The trade summary shows complete per-market execution, BUY and SELL counts without combining quote-asset values across markets. Exact decimal values remain strings. Current-price valuation is shown as unavailable until Harvester supplies a trusted spot-price read model.

## Architecture boundary

The dashboard is a separate client application. Persisted trading-history and the legacy Operator workspace use their established typed local Harvester HTTP clients; Bots uses the local Harvester WebSocket for read-only snapshots and the existing HTTP operator command endpoint for confirmed mutations; Exchanges and Open Orders use the WebSocket snapshot stream only. Browser code must not open Harvester database files, import Harvester internals, or call exchange APIs. The GitHub PRs feature is the sole external-service page and uses only unauthenticated public GitHub REST reads; it sends no credentials or write requests, and its labels remain browser-local. Financial decimal values remain strings and missing values remain null. Order entry remains out of scope. The local Operator workspace routes commands through Harvester's existing application facade and safety gates; its runtime/API integration is complete in [merged PR #1654](https://github.com/45s/coinzilla/pull/1654). The Market Screener also calls Harvester only; browser code never calls exchange endpoints.

## Documentation

- [Dashboard agent instructions](AGENTS.md)
- [Dashboard roadmap](ROADMAP.md)
- [Dashboard documentation index](docs/README.md)
- [Repository documentation index](../../docs/README.md)

## Local operator workspace

The Dashboard includes an **Operator** workspace backed by the same application-level operator facade used by Telegram Command Center. It reads runtime status, markets, portfolio positions, open orders, and balances from Harvester snapshots. Commands include:

- `pause BTCUSDT` and `unpause BTCUSDT` for one market's BUY side.
- `pauseallbuys` and `resumeallbuys` for the global BUY pause.

Every mutating command requires a second confirmation in the Dashboard. The API is local-only and unauthenticated by design; keep it bound to `127.0.0.1` and do not expose it to a LAN, reverse proxy, container port mapping, or remote host.
