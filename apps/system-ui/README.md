# Coinzilla System UI

## Deployment availability

The root launcher supports `SYSTEM_UI_ENABLED=false` in the root `.env` file or process environment to skip System UI startup and production builds while leaving Harvester selected in composite `app` / `app:prod` commands. The Harvester API is independently controlled by `HARVESTER_SU_API_ENABLED=false`; when disabled, API-dependent System UI workspaces are unavailable and must not substitute demo data. Disabling the UI or its API does not disable Harvester trading. See the [Harvester component configuration matrix](../harvester/docs/architecture/COMPONENT_CONFIGURATION_MATRIX.md).

Angular + TypeScript System UI for Coinzilla operations.

## Market Screener

The read-only Markets workspace loads its catalog through Harvester's typed market API. Search, favorites, movement/range/label filters and sorting are client-side presentation preferences only. Sorting supports 24-hour percentage change, last price and 24-hour quote volume in either direction; unavailable/non-finite values remain last and ties are deterministic. Favorites-first remains the default. The browser never calls exchange APIs or changes trading configuration.

## Candlestick chart demo

The Trading Demo candlestick chart uses the framework-neutral `@coinzilla/charting` viewport and OHLC geometry primitives with a responsive SVG presentation adapter. Plot width is measured from the rendered container; visible candle density is derived from that width and the current zoom level rather than a fixed candle count. Initial fit and reset keep the latest candle visible; resize preserves the current viewport, including manually panned history, while wheel zoom remains pointer-anchored and drag pans history. The chart is candle-only and uses deterministic synthetic data; it does not connect to an exchange or place orders. Responsive rendering and viewport interaction are informed by the established bar-spacing and right-edge anchoring behavior in [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts) (Apache-2.0, reference only; no upstream runtime or source files are included).

## Current state

The System UI provides exactly two high-contrast themes: **Light** (default for new users) and **Dark**. Both use neutral white/black/grey surfaces with semantic green (success/profit), red (failure/loss), yellow (warning/pending) and blue (navigation/actions). Theme selection is stored in browser local storage; legacy theme values safely fall back to Light, while a saved Dark preference is preserved. The Overview is a live, read-only Harvester workspace. It reads API reachability from `/api/v1/trading/operator/status` and consumes validated runtime, configured-market and Portfolio snapshots from the existing `/api/v1/trading/events` WebSocket. Quantities and financial values remain exact source strings. The current read model does not expose total account valuation or historical equity performance, so Overview does not invent those figures. Connectivity and reported runtime readiness are shown separately; neither implies exchange readiness or permission to trade. The **Trading** workspace uses a broker-neutral console contract and provider-keyed Harvester adapter registry. Its left Configuration panel owns the complete manual order workflow: broker, market type, market/symbol, order type, quantity, limit price, time-in-force and direct BUY/SELL live placement. There is no separate order-entry panel on the right; the right workspace is reserved for exchange status, snapshots and request/response diagnostics. Its initial Bitunix Futures adapter reads actual broker market/account/position/order/settings responses through Harvester, presents MARKET/LIMIT OPEN LONG/SHORT order entry, requires an explicit per-order BUY/SELL action, and records sanitized request/response/error/duration diagnostics with copy controls. The Futures configuration also displays current symbol leverage (including distinct LONG/SHORT leverage) and CROSS/ISOLATION margin mode. Balance sizing presets (1%, 2%, 5%, 10%, 25%, 50%, 100%) use the current available USDT balance as an initial-margin budget and derive quantity from the selected order price, current side leverage, verified base precision and available minimum/maximum trade-volume metadata using exact decimal arithmetic (base-coin quantity = available USDT × percentage × side leverage ÷ 100 ÷ order price; see the [Bitunix Futures order contract](https://www.bitunix.com/api-docs/futures/trade/place_order.html) and [order-unit explanation](https://www.bitunix.com/hub/helpcenter/article/explanation-of-the-order-units-in-futures-trading?id=170)). Preset application fails closed with an actionable message when the account snapshot is stale or required exchange metadata is missing; they only populate the editable quantity field and never change leverage/margin mode or submit an order. The estimate excludes fees and maintenance margin. Bitunix does not publish a separate Futures quantity step size in the current market metadata, so exchange filters remain authoritative and may still reject a rounded quantity. The native market dropdown remains enabled whenever a verified catalog is available, including during a selected-market workspace refresh, and is populated only from Bitunix's current OPEN, API-enabled Futures contract catalog. Concurrent market changes are latest-selection-wins; stale workspace responses cannot replace the current selection. The last verified catalog remains available if a selected-market workspace refresh fails, while order submission stays blocked until fresh workspace data and reconciliation are restored. Only a listed market can be selected; order validation is performed against fresh exchange metadata. Bitunix Futures is LIVE-only; enable its diagnostic connection with `BITUNIX_FUTURES_TRADING_CONSOLE_ENABLED=true` and configure its credentials in Harvester. Live order mutations additionally require the server-side `BITUNIX_FUTURES_ALLOW_LIVE_ORDER_MUTATIONS=true` opt-in and reconciled private user-data session. The Trading workspace's full order-entry route remains non-dispatching for Binance/Spot. Separately, Open Orders supports Binance Spot merge-only selection: eligible LIMIT orders can be selected from one account/symbol/side, previewed by Harvester, and explicitly confirmed for cancel-and-replace. Execution requires the reconciled Harvester private session and the server-side BINANCE_TRADING_CONSOLE_ALLOW_ORDER_MUTATIONS=true setting (default false); other providers remain unavailable. After every Harvester start, the operator must inspect balances, positions, pending orders and TP/SL snapshots and explicitly reconcile before order entry is enabled. If private user-data readiness is false, the Trading workspace shows the sanitized Harvester startup failure (when available) so an authentication/subscription error is distinguishable from a pending operator reconciliation; credential-shaped values are redacted. An uncertain in-process order remains blocked until its canonical client-ID lookup is terminal; if the process restarts before resolution, recovery remains UNKNOWN and requires manual account review. Unknown outcomes are never retried automatically. The separate **Bots** workspace consumes versioned runtime, market and Portfolio snapshots from Harvester's existing loopback WebSocket stream and exposes confirmation-gated BUY pause controls over the existing HTTP command endpoint. Orders, Fills, and Commissions are separate read-only pages that request actual persisted Harvester records through the unauthenticated loopback-only `/api/v1` HTTP contract. Fills expose base and quote quantities, execution price, commission status, exchange trade/order references and timestamps; Commissions expose the stored fee amount, asset and quote valuation. Exchanges and Open Orders consume full account and order snapshots over the local Harvester WebSocket only; these two pages make no browser HTTP requests. The Market Screener displays Bitunix Futures public REST market data through Harvester; Bitunix Spot and Binance markets are visible future source options but are not enabled. The native rolling 24h percentage is displayed from Bitunix's public WebSocket ticker field; missing 5m, 1h, and 4h fields stay N/A. The System UI performs no movement calculations. Favourites are stored in source-specific one-year browser cookies. The screener fetches on page load and explicit refresh only; it does not poll in the background. The **GitHub PRs** page lists every open pull request in `45s/coinzilla`, including drafts, with the current head commit's committer timestamp and System UI-local work labels. Its label manager supports inline rename, per-label square color swatches, deletion and drag-to-reorder with browser-local persistence. Every defined label appears in every PR row: assigned chips use their configured color for both text and border; unassigned chips are neutral grey. New labels are created with the default blue color using a compact name input/Add row, then recolored later from the label list. Clicking a PR chip changes only that PR assignment; clicking a color square changes only the label color. Re-entering the page fetches a fresh snapshot, and the manual Refresh action remains anchored inside the Labels panel. No background polling or GitHub mutations are performed.

**Harvester availability and navigation:** The shell probes the existing `GET /api/v1/trading/operator/status` endpoint immediately and every 15 seconds, with a 3-second per-request timeout. While the first probe is pending (`checking`), Harvester-dependent navigation remains hidden and direct page selection is disabled, but an existing deep-link URL is preserved; a browser refresh therefore stays on the requested workspace while reachability is being determined. Only a confirmed failed/timed-out probe (`unavailable`) redirects an already-open Harvester-dependent page to Overview. Once a successful response arrives, dependent navigation is restored automatically. Overview and GitHub PRs remain available independently; YouTube Manager and the Market Screener are also gated because both depend on Harvester. This state reports only HTTP API reachability: it does not imply that the trading runtime is running, ready, connected to an exchange, or authorized to trade. The monitor is torn down with the System UI application.

### System UI theme tokens

| Token | Light | Dark |
| --- | --- | --- |
| Page background | `#F3F4F6` | `#080B10` |
| Card surface | `#FFFFFF` | `#151C26` |
| Primary text | `#111111` | `#FFFFFF` |
| Border / separator | `#D1D5DB` | `#3C4653` |
| Secondary text | `#555D68` | `#A1A1AA` |
| Interactive / navigation | Blue `#0866CC` | Blue `#60A5FA` |
| Success / profit | Green `#008A36` | Green `#4ADE80` |
| Failure / loss | Red `#D71920` | Red `#FF5B5B` |
| Warning / pending | Yellow `#8A6500` | Yellow `#FACC15` |

Neutral component styling must use the shared CSS tokens. Status meaning must remain consistent across pages: green is positive/success, red is failure/loss, yellow is warning/pending, and blue is interactive/navigation. A stored legacy theme identifier falls back to Light; an explicit saved Dark choice is preserved. The top-bar control is a compact one-click toggle that switches directly between Light and Dark; it is not a dropdown and retains the selected preference.

### Compact Ledger layout

Ledger uses a dense, full-width layout to keep market and position data visible with minimal scrolling. Page descriptions are not repeated, storage health and collection presence use compact status rows, execution counters share one horizontal strip, synchronization accounts use tight rows with automatic-start progress, current market, last saved order with its market, last saved trade and last-success timestamps, and table cells use reduced padding while preserving all source values, diagnostics, semantic colors and mobile horizontal scrolling. Position tables show the recorded broker (Binance or Bitunix) per market/account row; the Binance execution view labels its Binance-only source explicitly. Binance Spot position rows show remaining quantity separately from cumulative gross bought and sold fill quantities. The top-bar Light/Dark control is a direct one-click toggle.

### Markets theme contract

The Market Screener feature stylesheet uses the shared System UI theme tokens for page text, surfaces, borders, and controls (for example, `--text`, `--muted`, `--panel-bg`, `--surface-bg`, `--control-bg`, and `--line`). Do not add fixed palette colors for neutral feature UI: the selected theme must control the Markets page just like the shell and other System UI pages. Keep status colors only where they communicate market state or direction.

## Requirements

- Node.js 24.15 or newer
- pnpm `12.11.2`, invoked from the repository root
- Dependencies installed from the root lockfile

## Development

From the repository root:

```sh
pnpm install
pnpm --filter @coinzilla/system-ui start
```

The development server binds to `127.0.0.1`. Open the URL printed by Angular CLI; it may choose a port other than `4200` if that port is occupied. Harvester accepts the local System UI origin on any valid `localhost`, `127.0.0.1` or `[::1]` HTTP port and serves its API on separate IPv4/IPv6 loopback sockets so either local hostname resolution works. Run `pnpm --filter @coinzilla/harvester dev` in a separate terminal. The local API starts with Harvester at port `4201`; no bearer token is required for the trading/operator API. YouTube Manager pairing is configured separately in Harvester. Runtime/operator, market and provider-account pages remain connected even if relational history persistence is unavailable; Orders, Fills and Commissions then show an explicit unavailable response (HTTP 503), never an empty success. Exchanges and Open Orders open the local WebSocket at `/api/v1/trading/events`, receive a full account snapshot on connect/reconnect, and make no HTTP requests. Bots consumes complete versioned operator snapshots from the same socket, distinguishes socket health from snapshot freshness, and never polls REST for runtime state. Persisted Orders/Fills/Commissions continue to use their existing HTTP resources and WebSocket invalidation hints; those HTTP snapshots remain authoritative for persisted history.

Build and test:

```sh
pnpm --filter @coinzilla/system-ui build
pnpm --filter @coinzilla/system-ui test
pnpm --filter @coinzilla/system-ui test:coverage
```

## Scenario Runner

The System UI Scenario Runner (DSR) is a read-only client of Harvester's canonical Scenario Runner catalogue. It presents compact native Strategy and Scenario dropdowns without a search field. The first backend-published strategy and its first executable scenario are selected by default (falling back to the first published scenario when no executable option exists); changing strategy selects its corresponding default scenario. A compact two-column review presents Given/When/Then/Must not alongside the backend-published canonical graph, with run history and evidence below. It displays business situation, pair configuration, initial account state, ordered events, expected results, Must not constraints, backend-published graph DTOs and existing run evidence. It does not contain strategy-specific UI, trading rules, calculations or a second execution engine. Strategy filters and display names come only from backend-published `strategyKey` and `strategyName` metadata. Scenario IDs remain opaque backend-owned identifiers and are displayed verbatim; System UI does not parse, shorten or infer meaning from their contents.

DSR is intentionally review-only in PR #2083. It does not edit scenario inputs or graphs, submit/cancel/replay runs, execute manual graph transitions, save profiles, manage sessions, run batches or compare profiles. Harvester owns the canonical definitions, graph semantics, production execution, readiness and evidence. HSR executes the canonical executable inventory through isolated production-flow simulation; DSR only renders the definitions and results.

Deferred work is tracked separately: Residual Conservative category-level scenario cleanup [#2086](https://github.com/45s/coinzilla/issues/2086), persistent graph sessions and reusable profiles [#2087](https://github.com/45s/coinzilla/issues/2087), and completion of the partial cross-strategy graph proof [#2088](https://github.com/45s/coinzilla/issues/2088).

### Run and verify DSR

From the repository root:

```sh
pnpm install
pnpm run app
```

The root command starts Harvester and System UI. Open the URL printed by Angular CLI (normally `http://127.0.0.1:4200`) and select **Scenario Runner** in the top navigation. Harvester's loopback API is `http://127.0.0.1:4201`; no token is required.

The cross-strategy graph `RS-RUNTIME-GRAPH-002` remains visible for review but is PARTIAL/BLOCKED until its independent production proof is completed in [#2088](https://github.com/45s/coinzilla/issues/2088). `RS-RUNTIME-GRAPH-001` is the smaller market-tick/BUY graph. The [DSR manual acceptance guide](docs/features/scenario-runner/MANUAL_ACCEPTANCE.md) explains how to inspect scenario steps, graphs and existing run evidence; it does not describe manual graph execution or persistence.

HSR uses isolated simulation ports with production Harvester application/domain functions; it does not place LIVE or TESTNET exchange orders. Windows development uses the guarded Node simulation launcher. Linux remains blocked unless the verified Bubblewrap sandbox is available and enabled. HSR fails closed when the required worker isolation is unavailable. DSR is read-only and displays backend readiness reasons.

**Browser-driven E2E status: BLOCKED.** No browser automation framework or browser E2E runner exists in the repository. Automated proof currently consists of the process-backed Harvester HTTP acceptance test plus System UI application/component tests; the manual guide is not represented as automated browser E2E.

See the [DSR specification](docs/features/scenario-runner/SPEC.md) and [implementation roadmap](docs/features/scenario-runner/RUNNER_ROADMAP.md).

## YouTube Manager workspace

The [Harvester-hosted YouTube Manager integration specification](../harvester/docs/integrations/youtube-manager.md) is the canonical behavior and security contract. The YouTube Manager page is hosted by the existing Harvester process. Its typed System UI adapter calls the existing loopback endpoint on the default port `4201`; there is no separate YouTube service or port. Strict same-site session cookies and Host/Origin checks remain enforced. There is no third application or separate service port. System UI owns presentation, framework-independent client use cases and the HTTP/browser adapter. Harvester owns OAuth state/PKCE, loopback-only local sessions, owner-scoped accounts/drafts/submissions, encrypted credentials, YouTube Data API v3 operations and a dedicated YouTube SQLite database independent of trading-history persistence. The page is available only while Harvester's API is available. The browser never receives Google tokens or OAuth client secrets and never accesses persistence directly.

The feature supports a one-video / all-accounts workspace: paste a video URL, then each connected account appears with its own comment editor and independent Publish or Update action. Each account card includes a visual-only refresh-token lifetime bar: the seven-day Google OAuth Testing lifetime is 100%, the fill shows the actual remaining percentage, and red/orange/lime/green indicate the 0–25/25–50/50–75/75–100% bands. The age is anchored to the server-persisted refresh-credential creation/replacement timestamp; access-token refreshes and encryption-key rotation do not reset it. The bar has no visible status or time labels. The latest successful comment previously published through this manager is loaded into the matching account editor and can be edited in place through YouTube's existing-comment update API; editing never inserts a duplicate. Publish and Edit use distinct green and amber action colors. The video URL field includes a clear control that removes the selected video, title preview and per-account unsent editor text. Comments posted manually or by another application are not discovered from local history. There is no account dropdown, user-visible draft workflow, or browser confirmation dialog. Account cards can be reordered by dragging, with order saved locally in the browser. A compact reconnect control sits immediately after each card's drag handle; it starts the existing server-owned OAuth/PKCE flow with that account's email as Google's `login_hint` to prefill the intended identity. Google still determines the authenticated identity, which Harvester verifies before updating the owner-scoped account. No tokens or credentials are exposed to the browser. A Publish click authorizes one new public comment; an Update click authorizes editing that account's existing comment. Harvester retains owner-scoped durable submissions and unknown-outcome safeguards. Owner isolation, CSRF/origin/host checks, encryption at rest and OAuth state/PKCE remain mandatory. Optional YouTube configuration, SQLite, migration, encryption-key, OAuth or API failures must not block Harvester trading startup or alter trading behavior. Unavailable feature endpoints return a feature-owned HTTP 503 with a stable error code and safe reason; the page displays both message and reason. The unavailable response preserves loopback CORS and OPTIONS preflight so the browser does not collapse a backend failure into a generic network error.

## Primary navigation

The horizontal primary navigation exposes Overview, Bots, Markets, Orders, History, Ledger, GitHub, YouTube Manager and Scenario Runner directly. The Brokers grouping has been removed. Orders retains its Orders, Open Orders and Exchanges context tabs; History retains Fills and Commissions. Harvester-dependent destinations remain hidden and inaccessible while the local Harvester API is checking or unavailable. Bots keeps its own Operators, Orders, Positions and Portfolio section navigation.

## Bots workspace

The **Bots** page is a structured live view over Harvester's existing operator snapshots. It receives a complete versioned snapshot on connect and reconnect, then receives newer complete snapshots after relevant process, broker, readiness, market, fill, recovery, account-audit, and successful operator BUY-control events. Revisions are monotonic; an older read racing a newer event is discarded server-side, and the client ignores duplicate or out-of-order messages. It shows process state and running duration, effective runtime strategy mode, TESTNET/LIVE environment, readiness and blockers, enabled/blocked/disabled markets, the latest sampled market prices/freshness, and Portfolio inventory/recovery accounting. The Bots stream is state-driven and intentionally does not broadcast every market-price tick. Decimal amounts remain strings and are rendered without browser-side financial calculations.

The current operator API reports one effective `strategyMode` and market-level state. It does not expose individual strategy registration/enablement or per-Position `strategyId`; the page does not invent those statuses or attribute market-level positions to a strategy. A richer strategy-by-strategy view requires a separately coordinated Harvester read-model/API extension.

The connection indicator reports WebSocket health separately from snapshot freshness. A failed resource read is explicit and never rendered as an empty list; the last complete snapshot is retained as stale and commands stay disabled until a complete snapshot returns. There is no manual refresh button or REST polling. Market and global controls use the existing Harvester `pause`, `unpause`, `pauseallbuys`, and `resumeallbuys` HTTP commands and require an explicit confirmation. These controls pause or resume the BUY gate only; they do not stop Recovery SELL evaluation, fill accounting, or safety reconciliation. The local API remains loopback-only and must not be exposed to a LAN, reverse proxy, container port mapping, or remote host.

## Exchanges workspace

The read-only **Exchanges** page lists provider accounts exposed by Harvester's already-running provider readers. Search, connection/environment filters, favourites and account snapshots are handled in the browser. Favourites persist in local storage and are always sorted above other accounts. Balances and open orders arrive together in full `exchange-accounts.snapshot` / `exchange-accounts.updated` WebSocket messages; this page makes no HTTP requests and never opens exchange connections or handles exchange credentials.

The separate **Open Orders** page aggregates the current account-wide open-order snapshots across every connected CEX/provider. It supports exchange, symbol, side and status filters, groups rows by provider account, and shows all available order fields in its details view. Both pages reconnect with bounded backoff and receive a fresh snapshot on each connection. A failed provider read stays visibly unavailable instead of being presented as an empty account/order list. Providers not configured and supported by Harvester are not displayed. The Open Orders table also provides Binance Spot-only merge selection for eligible LIMIT orders, scoped to one provider instance, account, environment, symbol and side. Preview is read-only; execution requires Harvester private-session reconciliation and the server-side mutation opt-in. An unknown mutation outcome locks merge controls until the operator reconciles live open orders and restarts Harvester. Other providers remain unavailable for merge.

## GitHub PRs workspace

The **GitHub PRs** page reads the public `45s/coinzilla` repository through unauthenticated, read-only GitHub REST requests. It follows all open-PR pagination pages, includes drafts, and derives the displayed commit time from the current head SHA's `commit.committer.date`; it never substitutes PR `updated_at` or commit author time. Refresh occurs on page entry or explicit user action, not on a background polling loop. Reusable work labels are stored only in browser localStorage and are never written to GitHub. A per-PR commit lookup failure does not hide the PR, while an incomplete paginated list is never presented as a complete snapshot. See the [GitHub PR System UI specification](docs/features/github-pr-dashboard/SPEC.md).

## Ledger workspace

The **Ledger** page has two independent, read-only source tabs. **Ledger Positions** shows Harvester's compact broker-authoritative market positions, weighted-average accounting, remaining inventory and cost basis, pending/unresolved orders, history coverage, synchronization progress, per-store health and projection convergence. New synchronization does not persist permanent per-fill Ledger records; legacy execution records remain read-only compatibility data. Market summaries and open positions display the recorded broker (Binance or Bitunix) separately from provider-instance and account identifiers. **Binance** shows execution-derived Binance Spot positions from the already-connected Harvester account runtime, including average cost, invested value, current ticker price, realized/unrealized PnL, commissions and history coverage. It scans configured symbols only, so it does not claim account-wide market-history completeness. The **Sync history** action starts the same read-only broker-history reconciliation service for all enabled stores; it never submits, changes or cancels orders. System UI consumes Harvester's typed HTTP contracts and never connects directly to a database or broker.

Configure `HARVESTER_LEDGER_MONGODB_URI` in Harvester's local environment to enable MongoDB Ledger. Local SQLite Trading History is independently opt-in through `components.localTradingHistory.enabled` and uses the existing `TRADING_MODE`-isolated `harvester.db`; MongoDB Ledger is independently controlled by `components.ledger.enabled`. Each enabled store is health-checked and shown separately. If one required store is unavailable, a healthy peer continues the history scan and the run is visibly `partially_completed`; when both are available, System UI reports whether their projections converge. Neither store is a fallback for the other. If no enabled store is available, Ledger data routes remain explicitly unavailable instead of presenting an empty successful ledger. The storage panel shows configured/reachable state, database name, last check, round-trip latency, and record presence in Ledger collections. A connected-but-empty database is shown separately from an unavailable connection; credentials and URIs are never sent to the browser. Exact decimal values remain strings in API contracts and calculations. Binance Spot position-table metrics are rounded for display to three decimal places using exact decimal arithmetic; non-zero values smaller than 0.001 display as `<0.001` or `-<0.001` so they are never shown as zero. MongoDB positions keep current-price valuation unavailable when no trusted persisted-price source exists; the separate Binance tab obtains current prices from Binance Spot. Binance Spot positions use consistent theme-aware metric colors: purple quantity, orange average price/invested cost, blue current price, and green/red realized and unrealized PnL according to sign. Missing values and fees stay neutral; exact source decimal strings are rendered unchanged. These colors use Ledger-scoped selectors with sufficient specificity to override the shared theme's neutral table-cell rule. The Ledger page keeps responsive outer gutters so panels and tables do not touch the viewport edges.

## Workspace URLs

Every System UI workspace and subpage has a stable, bookmarkable URL. The root path redirects to `/overview`; direct links and browser refreshes resolve through Angular Router, and browser Back/Forward stays synchronized with the selected workspace.

| Workspace | URL |
| --- | --- |
| Overview | `/overview` |
| Bots / Portfolio | `/bots` |
| Bots / Operators | `/bots/operators` |
| Bots / Orders | `/bots/orders` |
| Markets | `/markets` |
| Trading Console | `/trading-console` |
| Orders | `/orders` |
| Open Orders | `/orders/open` |
| Exchanges | `/orders/exchanges` |
| Fills | `/history/fills` |
| Commissions | `/history/commissions` |
| Ledger | `/ledger` |
| GitHub | `/github` |
| Scenario Runner | `/scenario-runner` |
| YouTube Manager | `/youtube-manager` |

The System UI development server supports direct SPA deep links. Any future static production host must rewrite unknown application paths to `index.html`. Harvester-dependent routes redirect to Overview when the local Harvester API is unavailable; GitHub and Overview remain accessible.

## Architecture boundary

System UI is the separate client application. Persisted trading-history and the legacy Operator workspace use their established typed local Harvester HTTP clients; Bots uses the local Harvester WebSocket for read-only snapshots and the existing HTTP operator command endpoint for confirmed mutations; Exchanges and Open Orders use the WebSocket snapshot stream only. Browser code must not open Harvester database files, import Harvester internals, or call exchange APIs. The GitHub PRs feature is the sole external-service page and uses only unauthenticated public GitHub REST reads; it sends no credentials or write requests, and its labels remain browser-local. Financial decimal values remain strings and missing values remain null. Order entry remains out of scope. The local Operator workspace routes commands through Harvester's existing application facade and safety gates; its runtime/API integration is complete in [merged PR #1654](https://github.com/45s/coinzilla/pull/1654). The Market Screener also calls Harvester only; browser code never calls exchange endpoints.

## Documentation

- [System UI agent instructions](AGENTS.md)
- [System UI roadmap](ROADMAP.md)
- [System UI documentation index](docs/README.md)
- [Repository documentation index](../../docs/README.md)

## Trading console

The Trading configuration workspace searches the verified backend-provided exchange market catalog case-insensitively. Favorite symbols are browser-local display preferences; stale favorites remain unavailable unless present in the current verified catalog. The explicit BUY / LONG and SELL / SHORT actions submit the configured order directly; there is no intermediate Review Live Order button or confirmation modal. Both actions remain disabled while workspace/account snapshots, connection, private-session reconciliation, server-side live-mutation opt-in, market selection or order inputs are not ready. After Harvester startup, use the separate Reconcile private session action before the first order; that operator safety barrier is not evidence of invalid API credentials. System UI never calls an exchange directly.

## Local operator workspace

The System UI includes an **Operator** workspace backed by the same application-level operator facade used by Telegram Command Center. It reads runtime status, markets, portfolio positions, open orders, and balances from Harvester snapshots. Commands include:

- `pause BTCUSDT` and `unpause BTCUSDT` for one market's BUY side.
- `pauseallbuys` and `resumeallbuys` for the global BUY pause.

Every mutating command requires a second confirmation in the System UI. The trading/operator API is local-only and unauthenticated by design; YouTube Manager routes use their separate paired session. Keep both listener sockets bound only to IPv4 (`127.0.0.1`) and IPv6 (`::1`) loopback; never expose them to a LAN, reverse proxy, container port mapping, or remote host.
