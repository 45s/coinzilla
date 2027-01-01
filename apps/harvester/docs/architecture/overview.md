# Harvester strategy-first DDD architecture

> **Delivered architecture for issue [#2106](https://github.com/45s/coinzilla/issues/2106), completed in merged [PR #2120](https://github.com/45s/coinzilla/pull/2120).** This section is the canonical current strategy-isolation architecture; the earlier DDD PR sequence is retained as implementation history.

## Journal and Operational State bounded contexts

Journal and Operational State are independent Harvester bounded contexts. Their implementation is grouped by ownership rather than by a shared technical layer:

```text
src/
  journal/
    application/
      projection/
    infrastructure/
  operational-state/
    application/
    infrastructure/
    use-cases/
  bootstrap/
    operational-state/   # Operational State process composition and startup wiring
      callbacks.js
      create-projectors.js
      prepare-process-store.js
      startup.js
    trading-history/
      create-trading-history-scenario-runner-host.js  # scenario runner adapter composition
```

Only layers with real responsibilities are present. Journal's projection/replay contracts and its filesystem/session adapters live under `journal/`. Operational State's application ports, offline candidate restoration, durable fact store/projectors and initialization commands live under `operational-state/`. Process startup remains in `bootstrap/` because it composes the context with process resources; it does not own persistence or fact-projection rules.

Neither context imports the other's private infrastructure. Cross-context calls use application-level contracts. Journal remains optional evidence/projection infrastructure and is not trading-state authority. Operational State remains the durable fact authority with verified reads, genesis-on-missing/empty semantics, and fail-closed handling of partial or corrupt state. It owns durable-fact identity constraints under `operational-state/domain/`, exposes them to strategy validators through `operational-state/application/durable-fact-identity.js`, and owns record-envelope schema, canonical serialization and record-digest semantics under infrastructure. `shared/infrastructure/sha256.js` contains only the generic SHA-256 algorithm; it does not define durable-fact identity or policy. Strategy-specific replay and restoration policy stays in its strategy-owned context. The generic account runtime registry owns the shared account Portfolio, OrderRegistry, metadata, serialization queue and strategy-neutral account lifecycle/evidence collections; it does not declare Conservative RecoveryLedger or LPR position/execution/reservation/cycle state. The generic Portfolio workflow similarly owns only the shared Portfolio transition boundary. Conservative capabilities create and retain RecoveryLedger state; LPR accounting creates and retains its own position, execution, reservation and cycle maps while forwarding only shared Portfolio, OrderRegistry and queue operations. Recovery-cycle persistence and publication callbacks are composed directly into Conservative capabilities at root bootstrap, not routed through the generic Portfolio workflow.

## YouTube Manager bounded context

YouTube Manager is an optional, independently composed Harvester bounded context under `src/youtube-manager/`. It follows the same inward dependency direction without becoming part of a trading strategy:

```text
src/youtube-manager/
  domain/           # YouTube feature invariants and owned types
  application/      # use cases, application contracts and errors/
  bootstrap/        # optional feature initialization and composition
  infrastructure/
    config/         # YouTube-specific configuration
    crypto/         # credential and OAuth material encryption
    http/           # local API routes, request/response adapters and error mapping
    persistence/    # dedicated SQLite database and schema migrations
    youtube/        # Google/YouTube provider adapters
```

Domain and Application remain independent of Angular, Trading History, Ledger, trading strategies, brokers and exchange adapters. Application owns feature-specific use cases and stable `SystemCustomError` contracts. Bootstrap owns the optional feature lifecycle and classifies failures by configuration, pairing, database open/migration, session storage, credential storage, application composition and cleanup. Infrastructure owns the dedicated SQLite and Google/YouTube adapters plus the HTTP transport.

The process-level `bootstrap/start-harvester-local-api.js` composition initializes optional local API features and owns their independent lifecycle. It injects the YouTube-owned request adapter through the neutral `additionalRequestHandler` port on the shared loopback HTTP listener. `bootstrap/trading-history/start-trading-history-api.js` is strictly Trading History/Ledger composition: it has no YouTube imports, configuration, initialization, handler properties or cleanup. Generic Trading History HTTP transport invokes the injected handler and continues when it declines a request; it never imports YouTube Manager infrastructure or owns YouTube configuration, persistence, initialization, error classification or response semantics. The YouTube database and migration history are never passed to or read from Trading History persistence. Failure to initialize YouTube leaves the Harvester trading runtime and other API routes available.

The feature's unavailable and readiness responses use stable YouTube-owned error codes and safe `message`/`reason` diagnostics. Structured logs retain the concrete error identity and a redacted cause-chain summary with operation/stage context; the typed error retains its original cause in memory. Raw Error objects/stacks are not serialized. Browser responses redact secrets, credential-like assignments and absolute paths. The unavailable transport adapter preserves loopback System UI CORS and OPTIONS preflight so the browser can read an actionable 503 instead of collapsing it into a network error. This feature is optional and is not a trading-critical behavior or a trading readiness gate.

## Manual Futures Trading Console provider boundary

The System UI's manual Futures Trading Console is an operator-initiated application workflow under `src/trading-console/`. Its use cases depend only on the injected Futures application port. The port expresses exchange-neutral operations: execution environment, tradable-market discovery, complete balance snapshots without a hardcoded collateral asset, position snapshots, pending-order snapshots, market rules/prices, trading settings, private-update subscription/readiness, reconciliation acknowledgement, order lookup and order submission. The adapter supplies the environment; the generic use case never selects LIVE or TESTNET.

`use-cases/` owns order-entry invariants, the order-mutation gate, private-session lifecycle orchestration, account reconciliation sequencing, safe workspace serialization and the neutral result/error contract. It must not import a provider adapter, inspect provider identity, parse exchange response shapes, own provider pagination, or emit provider-specific error codes.

`bootstrap/create-bitunix-futures-trading-console-adapter.js` owns Bitunix configuration and broker construction. `infrastructure/bitunix-futures-trading-console-port.js` translates the Bitunix broker API and provider failures into the generic port contract; `infrastructure/bitunix-futures-pending-order-reader.js` owns Bitunix offset pagination and its completeness checks. Provider identity is added by the adapter at the workspace boundary. A future Binance or Hyperliquid Futures adapter must implement the same port and register at composition; the application use cases must remain unchanged.

The System UI application controller follows the same rule: it consumes generic Futures sizing inputs supplied by the selected capability and never branches on a provider identity or parses provider response fields. Provider-specific balance, market-filter and leverage mapping stays in the corresponding System UI infrastructure capability; the decimal sizing calculation itself is provider-neutral.

The shared application contract is exercised with independent fake port implementations. Bitunix pagination is tested at its infrastructure boundary. Live order mutation remains independently disabled unless explicitly configured, and no live or testnet exchange writes are used by these tests.

## Ownership boundary

A trading strategy is the top-level bounded context. Every strategy owns its Domain, Application, use cases, strategy-specific Infrastructure, Bootstrap composition, public entry point, and direct tests. The required source layout is:

```text
src/
├── strategies/
│   ├── coin-grabber/
│   │   ├── aggressive/{domain,application,use-cases,infrastructure,bootstrap}/
│   │   └── conservative/{domain,application,use-cases,infrastructure,bootstrap}/
│   └── legacy-position-reducer/{domain,application,use-cases,infrastructure,bootstrap}/
├── shared/
│   ├── domain/
│   ├── application/
│   ├── infrastructure/
│   └── bootstrap/
└── index.js
```

Only layers with real responsibilities should exist; do not create empty directories. Each strategy exposes a small `index.js` public contract. Internal strategy modules are private.

## Isolation invariants

- No strategy imports another strategy's implementation, even through relative-path aliases.
- Shared modules are strategy-neutral and never import strategy implementation modules.
- Root composition may import strategies only through their public `index.js`.
- Strategy-specific policy, accounting, order lifecycle and decision logic remain inside the owning strategy.
- Shared contracts and technical infrastructure are allowed only when their semantics are genuinely strategy-neutral and their ownership is documented.
- Within each bounded context, dependencies point inward: Domain → Domain; Application/use-cases → Domain/Application; Infrastructure → Domain/Application/Infrastructure; Bootstrap → that context's layers.
- Strategy-local tests are colocated. Cross-strategy integration tests live in the existing integration/scenario test locations and exercise public strategy contracts.

The architecture fitness evaluator in `scripts/ddd-layer-boundaries.js` and Harvester architecture test enforce statically resolvable module edges. Harvester layer roots and forbidden dependency/import rules are read from the machine-readable `architecture/ownership-registry.json`, which is validated in required CI and also drives AI task discovery. It has no exception allowlist. Unresolved/dynamic imports remain a review and test responsibility; do not claim static analysis proves runtime isolation for those edges.

## Canonical strategy identity

**LPR / Legacy Position Reducer is the only strategy identity for this bounded context.** Recovery Seller is a deprecated historical name for LPR, not a separate strategy. A recovery SELL is an order purpose (`RECOVERY_SELL`), never a strategy. Ownership follows the producer: Conservative recovery SELLs carry Conservative strategy and Position ownership; Aggressive orders carry Aggressive Position and originating inventory-lot ownership where required; LPR recovery SELLs carry canonical LPR strategy, Position and cycle ownership. The strategy-neutral submission contract dispatches to each strategy's public ownership validator and rejects mismatches before durable intent or broker I/O. Historical Recovery Seller strategy/fact identifiers are read-only compatibility values normalized at explicit persistence/replay boundaries; new runtime metadata and writes use canonical LPR identity.

## Strategy attribution in notifications and runtime logs

The short strategy labels are presentation metadata, not strategy identities. The bootstrap-owned `strategy-metadata.js` registry is the single source for Telegram labels and terminal log markers:

| Canonical `strategyId` | Telegram label | Runtime marker |
|---|---|---|
| `CG_coinGrabber` | `[CG]` | `🟡 [CG]` |
| `GC-aggressive` | `[GC-A]` | `🟠 [GC-A]` |
| `legacy-position-reducer` | `[LPR]` | `🟣 [LPR]` |

Historical Recovery Seller IDs are normalized to canonical LPR only at the existing identity boundary; the display label never replaces or mutates the persisted `strategyId`.

Ownership must come from the actual order/cycle:

- Submission and cancellation use the canonical `order.submitted` / `order.cancelled` event names directly; the bridge must not republish either event under its own source name.
- Submission and cancellation notifications use the `ownership.strategyId` carried by the acknowledged order lifecycle fact.
- Applied-fill and execution-accounting-failure facts carry the ownership resolved from the OrderRegistry for that exact broker/client order identity. The Journal recovery projector validates this provenance against the registered order.
- Recovery completion is emitted by the Conservative recovery-cycle use case through an injected `onRecoveryCycleCompleted` output port, after the durable completion fact and Portfolio/RecoveryLedger reset. Bootstrap maps the canonical Conservative owner into `RECOVERY_CYCLE_COMPLETED`; notification publication failure is diagnostic-only and cannot undo the completed cycle.
- When registry ownership is missing, the order-event workflow emits `ORDER_STRATEGY_OWNERSHIP_UNRESOLVED` with `strategyId: null`; the display layer uses `[STRATEGY UNRESOLVED]` and never guesses from symbol, active configuration, or order purpose. Unresolved ownership is not eligible for strategy accounting: registered fills and terminal order events fail closed and are never routed through a default Conservative adapter. Legacy orders may be reconciled only after an explicit durable owner is recovered; no symbol, side, active configuration, order purpose, or client-ID heuristic may assign an unknown order.

The shared console transport consumes injected strategy markers; the Telegram bridge consumes lifecycle event DTOs. Neither generic transport owns strategy IDs or trading policy. Bootstrap composes a distinct strategy logger for Aggressive instead of reusing the Conservative logger. These presentation changes do not alter decisions, sizing, pricing, broker I/O, or accounting semantics.

## Human-readable decision REASON contract

Every meaningful decision and outcome across Conservative, Aggressive, LPR and shared execution must expose a human-readable `REASON`, not only a reason code. This includes no-action outcomes, BUY/SELL eligibility, order construction, recovery SELL calculation, ownership and inventory checks, submission, deferral, rejection, retry/pausing, cancellation/replacement, reconciliation and state transitions. The explanation identifies the decision, the actual predicate or condition, material input values/thresholds, and what prevented an action. Structured diagnostics and terminal logs preserve the same explanation; reason codes remain machine-readable metadata and never substitute for the explanation.

Aggressive `GRID_BUY` ownership is market-Position scoped; `GRID_SELL` ownership additionally requires the exact originating BUY-fill inventory lot. The offline evidence adapter validates and constructs each commission independently before assembling the canonical fill, keeping commission identity and quote valuation exact. Helper extraction keeps each validation unit below the repository's strict function-length limit without changing canonical fill construction. Conservative ownership is Position-scoped without an LPR cycle, and LPR ownership is Position/cycle scoped. The shared registry composes all three policies only through their public strategy entrypoints. Direct Operational State Store tests for strategy-owned order facts must compose the store with both the public ownership validator and strategy fact validators, matching the production process-store factory. Historical read-only strategy fact validation must use the same strategy fact-validator registry so tests exercise the explicit read-only boundary rather than fail for a missing validator. The same composition applies to LPR-only startup and crash/restart fixtures; each newly created process store must retain the validators when the session identity changes. Scenario-runner compositions that persist strategy-owned order intents/outcomes inject the same composed ownership validator used by production bootstrap; they do not bypass the durable ownership contract. Submission-outcome validation forwards the injected public ownership validator through the shared store/order identity validator before the durable append. Journal `order.submitted` replay must use the same injected validator as `order.submission_requested`, submission-failure and fill replay; no lifecycle event may bypass strategy ownership validation. Offline Portfolio replay must attribute every fill to its exact durable order. A fill may carry canonical strategy, Position and purpose identity itself, or inherit that identity from its matched durable order; ambiguous ownership remains fail-closed. The offline market-evidence CLI composes the same public ownership validator and strategy replay-adapter registry before projecting or restoring Journal evidence; it must never infer strategy ownership from the configured market. The shared Recovery SELL cancellation coordinator accepts the owning strategy’s UNKNOWN-order reconciliation, cancellation-scope, filled-cycle completion, and state-initialization capabilities. It carries those capabilities through cancellation and read-only reconciliation without importing or branching on concrete strategy IDs. Strategy-owned markers and cycle completion remain in the owning strategy; shared state is limited to generic cancellation/reconciliation identity. Production-flow scenario compositions use the shared Harvester trading-engine factory and explicitly inject each owning strategy’s public order-status handler into the shared order-event workflow; a strategy adapter alone does not replace its status-transition handler. The account-wide transition dispatcher composes the Conservative evaluator and the LPR public transition evaluator independently; Production simple-cycle HSR fixtures must use the public LPR order-status handler together with the same runtime sell-plan preview bound to the shared account state and refreshed account snapshot ports; the executor must not fall back to a private or synthetic order-event path. The strategy-specific handler, refreshed custody and sell-plan preview ports are composed as one explicit LPR boundary. The production simple-cycle executor uses a single helper for that boundary so its event workflow cannot silently omit the strategy handler. Failing HSR integration assertions include the originating error stack in their diagnostic message so runtime-composition regressions can be traced to the exact strategy port. The LPR adapter also returns an explicit handled result for terminal BUY reconciliation; it must never fall through to the Conservative terminal-order adapter after LPR accounting has committed the fill. That helper must return the strategy adapter map, status handler, custody refresh, runtime sell-plan preview, mixed-SELL reconciliation and durable STOP latch as concrete ports. The production simple-cycle fixture shares one runtime state between market dispatch, order-event processing and LPR sell-plan preview; the event-port helper receives only that runtime state and strategy-owned capabilities, not the accounting store object; it must not create a second event state with empty market data. The sell-plan preview receives the event workflow's current runtime state, not the accounting store's internal state object. cross-strategy pause tests must exercise this dispatcher rather than import the Conservative-only evaluator. The LPR handler’s BUY-fill repricing path additionally requires an authoritative account refresh port and an LPR sell-plan preview port; shared workflow tests keep broker, market and event-publisher ports in a separate fixture helper from strategy-specific status handlers; test compositions must inject both rather than bypassing the public handler.

The LPR bounded context is named `legacy-position-reducer` in source, public APIs and composition. Its submission policy consumes the canonical `isLegacyPositionReducerBuyAdmissionBlocked` and `isLegacyPositionReducerSellAdmissionBlocked` ports from the durable STOP workflow; historical Recovery Seller callback names are not runtime ports. Its public submission-ownership policy accepts only `RECOVERY_BUY` for BUY orders and `RECOVERY_SELL` for SELL orders; Conservative-only purposes are rejected by the LPR-owned policy. `recovery-seller` is not its canonical source namespace. Historical RS scenario IDs and explicitly documented compatibility adapters may retain old identifiers; they must not own or duplicate the implementation. Direct unit tests and scenario consumers use the canonical Legacy Position Reducer export names; historical Recovery Seller function names are not imported from implementation modules.

## Migration constraints

- Re-home existing production modules and their tests; do not leave duplicate implementations or forwarding trees as a substitute for ownership.
- Trace all imports, public exports, runtime composition, CLI commands, config, HSR/DSR scenario implementation metadata, test discovery and critical-behavior inventories.
- Keep the account-wide Portfolio serialization and atomic accounting boundary singular. Strategy isolation must not create independent financial commit queues or duplicate accounting authority.
- Preserve exact decimals, order/Position/cycle identity, durable-before-publish barriers, idempotency, UNKNOWN handling, STOP/recovery, shutdown and all existing strategy behavior.
- No strategy policy change is part of this structural migration.

---

## Harvester Architecture

> **Audit companion:** See [DDD and Clean Architecture Audit](./../archive/audits/ddd-clean-architecture-audit.md) for the source-based assessment, scorecard, current architectural risks, and sequenced follow-up roadmap. The audit is pinned to the source revision stated in that report; it is not a live status feed. The roadmap remains authoritative for delivery priority and implementation status.
>
## Strategy-isolated DDD architecture — delivered (issue #2106)

The strategy-first source migration is now present in the production tree: Aggressive and Conservative are owned by `strategies/coin-grabber/`, and Legacy Position Reducer by `strategies/legacy-position-reducer/`. Consumers outside those bounded contexts use their public `index.js` contracts; root `src/bootstrap/` is the cross-strategy composition boundary; `src/shared/` contains only strategy-neutral contracts and utilities. Shared Operational State validation receives the composed strategy-fact validator registry, and the Conservative evaluator supplies its explicit strategy identity to shared Portfolio balance queries. `OrderRegistry` preserves a fully reconciled FILLED order against later non-FILLED snapshots that report no additional execution. Exact-head CI, coverage and Windows Scenario Runner remain required before this PR can be marked ready.

### Legacy Position Reducer accounting workflow decomposition — PR #2119

The LPR accounting workflow now uses responsibility-focused modules rather than a 1,713-line implementation coordinator. The public coordinator remains responsible for the one account-wide serialized queue and composes:

- BUY fill attribution and its durable-fill barrier (`buy-fill-accounting.js`);
- terminal mixed-SELL reconciliation and atomic publication (`terminal-mixed-sell-accounting.js`);
- durable SELL-cycle reservations and reservation evidence (`sell-cycle-reservations.js`);
- canonical cycle identity and cycle-state projections (`cycle-state.js`);
- evidence-backed transition planning and snapshots (`transition-snapshot.js`).

These modules do not create independent commit/queue boundaries. Preserve the single shared `updateQueue`, durable-before-publish ordering, duplicate terminal boundary checks, exact decimal calculations, order/Position/cycle ownership, and fail-closed unknown or incomplete reconciliation evidence. The existing `create-accounting-workflow.test.js` remains the integration contract; every extracted module has a directly colocated test.

### DDD-06 dependency direction and broker contract fitness — PR #2119

The DDD-06 fitness checks enforce the internal dependency direction rather than relying on naming conventions or review reminders:

- Domain modules may depend only on Domain modules.
- Application contracts and use cases may depend on Domain/Application, but not Infrastructure or Bootstrap.
- Infrastructure may implement inward-facing contracts but may not depend on Bootstrap.
- Bootstrap and the root `src/index.js` entrypoint compose the other layers.

`scripts/ddd-layer-boundaries.js` evaluates the repository's statically resolved module graph. Harvester's `test/architecture/layer-dependency-direction.test.js` scans production JavaScript under `src`, including the process entrypoint as a composition root; deterministic fixtures prove both forbidden and permitted directions. No dependency allowlist is used.

The strategy migration keeps the shared submission gate and journal restore workflow under `src/shared/application/`; production scripts and bootstrap tests now consume those canonical locations, while strategy-specific policy is supplied through the strategy-owned public composition contracts. The source audit found six direct Application/use-case imports of Infrastructure. They were removed by moving pure local-operator identity input validation into `src/application/operator/local-operator-identity-policy.js`, retaining OS authentication in the Infrastructure adapter, and injecting the authenticated-identity verifier and Operational State projection into the affected use cases from their CLI/composition roots. Missing verifier/projection ports fail closed. This changes dependency ownership only; STOP authorization, durable account-blocker resolution, reconciliation, and readback semantics remain intact.

The Brokers package now has an offline provider capability declaration matrix for Binance Spot, Bitunix Spot, and Bitunix Futures. It verifies canonical capability status/evidence, declared public adapter methods, provider/product/environment identity, and mutation prerequisites. It complements provider-specific behavioral conformance tests; it does not claim live connectivity or perform exchange requests.

No System UI source is changed. DSR remains a strategy-neutral DTO/scenario runner and no strategy-specific knowledge is introduced there. See the [DDD audit](./../archive/audits/ddd-clean-architecture-audit.md), [Harvester roadmap](../../ROADMAP.md), [Brokers architecture](../../../../packages/brokers/ARCHITECTURE.md), and [Broker API contract](../../../../packages/brokers/BROKER_API.md).
The first owner-approved DDD decomposition is merged in [PR #2107](https://github.com/45s/coinzilla/pull/2107) at `c277c5802a23f55a323eea616c1f81110bcebb73`. Phase 2 strategy ownership migration is merged in [PR #2108](https://github.com/45s/coinzilla/pull/2108), merge commit `8a5bb310ad285dfdbc2b76a44de672a4f173f750` (2026-12-09). Final strategy isolation and exact-head verification were completed in [PR #2120](https://github.com/45s/coinzilla/pull/2120), merge commit `c6ec55acc11f9e57de8744911dbcecb89a322220` (2026-12-13); issue #2106 is closed. The follow-up filename cleanup is tracked in [#2121](https://github.com/45s/coinzilla/issues/2121).

The initial orchestration hotspots were reduced from 5,185 to 91 lines for the Conservative engine, 1,336 to 200 lines for `start-harvester.js`, and 1,125 to 260 lines for `src/index.js`. The Conservative engine is now a composition facade; the historical parent use-case path is a compatibility re-export.

All strategy-specific modules and their colocated tests live under their owning `src/strategies/` bounded context. Each strategy directory defines its identity; filenames across domain, use-cases, bootstrap and infrastructure describe responsibilities without repeating the strategy prefix. The independent Grid context lives at `src/strategies/grid/`; it ports Farmzilla grid-level construction, initial BUY placement, price-level transitions, paired fill replacements, commission adjustment and grid statistics. Its runtime receives an ownership-aware submission adapter and a reconciliation/cancellation adapter, while root bootstrap forwards market-price and canonical execution-report events and registers a shutdown participant. It remains disabled in application configuration until its execution-route, durable recovery, and DSR production-flow acceptance are complete. It does not import or modify Coin Grabber Aggressive. The strategy folder owns runtime state, event composition, operator controls/snapshots, order submission/cancellation, terminal fill reconciliation, shutdown recovery, dust completion and transition submission. The shared evaluator dispatcher remains strategy-neutral; Conservative, Aggressive and Legacy Position Reducer evaluators live in their own strategy folders, with a shared admission gate.

The implementation preserves the public `makeConservativeTradingEngine()` facade, serialized transition boundary, canonical event/order/fill contracts, durable intent barriers, actual-fill-only accounting, decimal precision and fail-closed unknown outcomes. The configured 272-file Harvester regression matrix, full Harvester/workspace unit tests, Windows Scenario Runner, all 133 critical module coverage floors, strict/workspace lint, repository quality, external documentation links, dependency audit and Linux/Windows process-lock checks passed on the exact PR head. Read-only Binance TESTNET integration was skipped by CI policy; no exchange writes were performed.

PR #2107 and Phase 2 PR #2108 are merged. Aggressive stop/grid submission/accounting and Legacy Position Reducer accounting/authorization/submission/runtime/STOP/reconciliation workflows now live in their explicit strategy folders. The shared runtime dispatcher remains in bootstrap as composition. Architecture tests enforce strategy ownership, direct test colocation and responsibility-based filenames across strategy layers. See the [DDD audit](./../archive/audits/ddd-clean-architecture-audit.md), [Harvester roadmap](../../ROADMAP.md), and [issue #2121](https://github.com/45s/coinzilla/issues/2121) for the remaining filename cleanup.

Merged [PR #2117](https://github.com/45s/coinzilla/pull/2117) into `develop` at `6847f46e1b89dc68b04812edcf00b9cdc84e937f` continues the strategy-first Portfolio boundary. It moves Conservative accounting/recovery capabilities into the Conservative bounded context and decomposes Aggressive Portfolio capabilities into grid-state, fill-accounting, terminal-order replay-state and terminal-reconciliation workflows. The shared `src/use-cases/create-portfolio-workflow.js` is now 188 lines and owns account-wide workflow mechanics rather than Conservative or Aggressive business rules.

The bootstrap capability factory is used by both Portfolio composition points: the account Portfolio context and the separate trading-engine Portfolio workflow. Both compositions validate the required strategy operations; regression tests cover both paths. This second composition is important because fixing only the account context leaves the trading engine with an incomplete workflow. Conservative scenario support remains test-only; scenario definitions, executors, fixtures, financial oracles and assertions remain under `test/scenarios`. The Angular System UI is outside this change and no System UI source files are modified. The exact-head Windows Scenario Runner, Harvester tests, coverage, Repository Quality and Dependency Audit checks passed before merge.

### Legacy Position Reducer order-event ownership — PR #2105

The shared `create-user-data-event-transition.js` is the event-pipeline entry point; it delegates Legacy Position Reducer ownership and lifecycle handling to `strategies/legacy-position-reducer/use-cases/create-order-event-workflow.js`. UNKNOWN-order ownership/reconciliation is isolated in `create-unknown-sell-reconciliation-workflow.js`; the LPR SELL-repricing coordinator composes focused cancellation, refreshed target-preview, and terminal partial-BUY STOP workflows. The coordinator retains the public event API and preserves the account-refresh, cancellation, durable-STOP and re-evaluation ordering. The account-wide evaluator/engine remains the composition boundary; it does not absorb strategy-specific lifecycle decisions.

The cross-strategy Recovery SELL cancellation/terminal-fill workflow is still composed through the Conservative-owned order-management boundary because it consumes the shared Portfolio/OrderRegistry and cancellation ports. It remains a separate ownership/size design consideration: extract its strategy-neutral cancellation core into `src/use-cases/shared/` only if the LPR-specific UNKNOWN-order resolver and terminal accounting callbacks can be kept explicit. Do not duplicate the cancellation state machine in the LPR folder. PR #2105 is the active follow-up for one active SELL per Position; its branch is based on `develop`, and exact-head CI remains a delivery gate.

> **Multi-provider audit:** See the [source-verified multi-provider migration audit and implementation plan](../../../../docs/architecture/multi-provider-migration-plan.md) for the current Binance-only composition, provider capability matrix, order provenance gaps, account isolation and phased implementation prerequisites under #1339.
>
> **Documentation rule:** this guide contains both stable architecture rules and implementation examples/snapshots. Treat claims about what is currently wired or not wired as time-sensitive; verify them against the current source and [Harvester Roadmap](../../ROADMAP.md). Historical snapshots must not be used as current implementation instructions.

## Purpose

Harvester uses one shared Trading Engine with multiple strategy policies. The engine coordinates trading workflows; a strategy decides what trading action should be taken. This lets Conservative and Aggressive use the same execution, broker, and portfolio capabilities without sharing their trading rules.

This document records the current architectural direction. It does not define implementation APIs or settle the strategy and portfolio decisions listed in the roadmap.

For the owner-approved GC-aggressive target lifecycle, see the [GC-aggressive Domain Specification](./../strategies/aggressive/aggressive-domain-specification.md) and its [runtime flow diagrams](./../strategies/aggressive/aggressive-runtime-flows.md). Those diagrams describe the target contract, not proof that every runtime transition is implemented.

## Product priority: make the trading loop work first

The architecture exists to deliver a running trading application, not to postpone it. The mandatory first workflow is: load configuration → connect and subscribe to enabled-market prices → evaluate Conservative → validate and submit a broker order → process order updates and actual fills → update trading state → evaluate again and place the next required order. See [Trading First](./../operations/trading-first.md), which takes precedence over optional architecture work.

For the first controlled TESTNET cycle, implement only the minimum execution safeguards needed for valid orders, balance/market-rule checks, fill correctness, duplicate prevention, and safe pause on uncertain state. Journal integration, durable state, comprehensive restart recovery/reconciliation, dashboards, optimization, and Aggressive are later work. Do not build those systems before the actual strategy-to-order-to-execution path exists and works. Keep the code simple and use existing contracts; do not add abstractions solely for hypothetical future needs.

## Product rule: DDD must not delay the trading loop

Harvester implements the Conservative strategy through its own domain, application, and infrastructure boundaries. Keep the lifecycle simple and improve it incrementally without changing approved financial behavior.

The reference workflow is config → broker connection/price subscription → price → strategy decision → BUY/SELL submission → execution report → actual-fill accounting → next decision. DDD means pure strategy/domain rules, state-owning entities, injected use cases, broker adapters, and bootstrap composition. It does not mean adding a new layer, state machine, persistence store, or reconciliation process for every event.

**Account/readiness rule:** use in-process actual-fill accounting for the ordinary strategy loop. Do not fetch a full account snapshot after each execution report unless a concrete broker-state uncertainty requires it. Perform the minimum specific free-balance/market-rule checks before submission. A clean TESTNET account is a controlled-test recommendation, not a reason to permanently prevent app startup. Never silently adopt external balances/orders as strategy-owned inventory.

**Pending-order rule:** register PENDING before submission so events can be correlated, but keep it non-cancellable until broker acknowledgement provides a validated broker order ID. If a replacement is needed while submission is pending, defer that replacement intent; after acknowledgement, cancel and reconcile fills before placing the replacement.

**Cancellation-outcome rule:** the broker reports `NOT_SENT` only when a local guard proves the exchange cancellation RPC was never invoked. Harvester preserves the last known canonical order state for that result, publishes `order.cancel_failed` with outcome `NOT_SENT`, and still pauses the pair. A failed/ambiguous state-changing RPC remains `UNKNOWN` / `UNCONFIRMED` until authoritative reconciliation. Harvester accepts `NOT_SENT` only on an unsuccessful broker result (`ok: false`) with that exact classification. A success-shaped, contradictory, missing, or unknown classification is treated as unconfirmed and remains fail-closed.

Before changing an execution path, compare it with the approved Conservative Domain Specification and the current Harvester implementation. Keep only the minimum safeguards that prevent a demonstrated duplicate, oversell, double-accounting, or unknown-outcome hazard. Do not build generic polling, sleeps, or broad reconciliation to handle ordinary event ordering.

## Architectural roles

| Concept | Responsibility | Architectural role |
| --- | --- | --- |
| Portfolio | Holds spot positions and applies fill-driven state changes | Domain entity |
| Position | Tracks holdings and quote cash flow for its defined market scope | Domain entity |
| Conservative strategy | Defines Conservative capital-recovery and retained-inventory rules | Domain policy |
| Aggressive strategy | Defines rules for managing multiple BUY and SELL orders | Domain policy |
| Trading Engine | Coordinates market updates, strategy evaluation, order workflows, and fill processing | Application layer / orchestrator |
| Use case | Performs an application goal by coordinating domain objects and ports | Application layer |
| Broker adapter | Communicates with an exchange and translates exchange-specific messages | Infrastructure / interface adapter |

These are responsibility boundaries, not a requirement that every concept must be represented by a class. The Trading Engine is not a Portfolio-like domain entity. A strategy policy is implemented as a plain pure function when its decision is deterministic. Calling it a domain policy describes its business responsibility; it does not imply a class or stateful strategy object.

## Live Bots operator snapshots

The System UI Bots workspace is a read-only projection of the existing application-owned operator read models. It does not create a second runtime model or query an exchange. The shared local HTTP server owns both the existing operator command API and `/api/v1/trading/events`; the WebSocket adapter reuses the existing origin validation, connection limits, frame/buffer bounds, heartbeat, and shutdown lifecycle.

```mermaid
flowchart LR
  System UI[System UI Bots] -->|confirmed command over HTTP| OperatorAPI[Existing operator HTTP adapter]
  OperatorAPI --> Operator[Application operator facade]
  Operator --> Engine[Trading Engine and operator BUY controls]
  Operator -->|successful control event| EventBus[Application EventBus]
  EventBus -->|snapshot invalidation| WebSocket[Existing shared WebSocket adapter]
  WebSocket -->|read current DTOs| Operator
  WebSocket -->|versioned full snapshot| System UI
```

The connection and synchronization sequence is:

```mermaid
sequenceDiagram
  autonumber
  participant UI as System UI Bots
  participant WS as Existing WebSocket adapter
  participant Bus as Application EventBus
  participant Read as Operator read models

  UI->>WS: Connect /api/v1/trading/events
  WS->>Bus: Subscribe to invalidation events
  WS->>Read: Read status, markets, Portfolio
  Read-->>WS: Initial authoritative DTOs
  WS-->>UI: bots.snapshot (version 1, revision N)
  Note over WS,Read: If invalidated during the read, send captured snapshot then coalesce a follow-up update
  Bus-->>WS: State invalidation
  WS->>Read: Read current authoritative DTOs
  Read-->>WS: Current DTOs
  WS-->>UI: bots.state.updated / full revisioned state
  UI->>UI: Validate and apply only a newer revision
  WS--xUI: Connection closes
  UI->>WS: Reconnect
  WS->>Bus: Subscribe before snapshot read
  WS->>Read: Read fresh full state
  Read-->>WS: Current DTOs
  WS-->>UI: Fresh full snapshot (new revision epoch)
```

The application facade publishes `harvester.operator_buy_control_completed` only after a market/global BUY pause or resume use case returns success. Its payload distinguishes `MARKET` plus symbol from `GLOBAL` without symbol and records `PAUSE` or `RESUME`. Strategy safety pauses are a separate concern: they are not operator BUY-control events and are never presented as operator commands.

The EventBus message is an invalidation hint, not a copy of trading state. The WebSocket adapter reads the authoritative application query facade (`getStatus`, `getMarkets`, and `getPositions`) and sends a complete `bots.snapshot` version-1 envelope containing a server-process revision, observation time, and status/markets/portfolio resources. It subscribes before accepting connections; if a newer event arrives during an in-flight read, the captured revision is sent and a follow-up state update is sampled at the newest requested revision. A reconnect receives a fresh full snapshot. A process restart begins a new revision epoch, which the reconnecting client accepts before applying normal duplicate/out-of-order revision checks.

If one of the required application reads fails, the adapter sends `bots.snapshot.unavailable` with explicit per-resource errors. It must not replace an unavailable market or Portfolio read with an empty list. The System UI retains its last complete snapshot as stale, distinguishes socket health from snapshot freshness, and disables controls until a complete snapshot returns. Financial values remain the exact strings supplied by the application read models. The stream does not publish every market-price tick; the latest price and its freshness flag are sampled when a relevant state invalidation triggers a snapshot.

The WebSocket is read-only. Confirmed commands continue through the existing HTTP adapter and application facade, preserving the engine's `beforeApply` Operational State Store boundary and all existing BUY/SELL safety gates. The stream adds no broker connection, database access, order execution, financial calculation, per-strategy registry, or per-Position strategy attribution. See the [trading-history and Bots WebSocket API contract](./../trading-console/api/trading-history.md#live-bots-operator-snapshots) for the wire format and lifecycle details.

## Volatility market-data intake (current implementation)

The runtime composes `createCandleHistoryService` after the existing price intake. It subscribes to each enabled market's one-minute Kline stream before requesting 101 historical candles, retains up to 100 completed candles, buffers live events during warm-up, and backfills detected gaps through the application broker port. It computes ATR(14), NATR and the current/reference ratio using the previous 60 NATR observations. The per-market snapshot is available through runtime `getVolatilityData({ symbol })` only when a candle-history service is composed. The trading-engine composition must leave this capability `undefined` when the service is absent; an unconditional wrapper would falsely advertise volatility protection and could turn ordinary market processing into an unavailable-service failure.

The candle-history service allows one 1-minute interval plus a 5-second grace before marking its Kline feed stale. This timeout is separate from the trading engine's 5-second market-price and order-book freshness gates. The runtime sends snapshots to the market-owned volatility protection state machine configured from the effective market-pair union, independent of CG/LPR execution ownership. PROTECTED and RECOVERING block ordinary strategy actions through the shared submission gate used by CG and LPR; only explicitly marked recovery SELLs may pass. Only Harvester-owned active BUYs are eligible for protection cancellation; pending, open, partially filled and UNKNOWN owned BUYs remain unresolved until their canonical terminal outcome is reconciled. Volatility diagnostics carry a neutral component identity. Existing recovery SELLs and their accounting remain active. Initial ratio thresholds are provisional pending offline historical validation.

## Operational notifications

Telegram is an optional outbound observer composed at the process boundary. The named `appConfig` export in `apps/harvester/config/index.js` owns the `notifications.telegram` profile, per-event overrides, market filter, and enabled switch. It imports the named `NOTIFICATIONS_TG_PROFILES` constants from `apps/harvester/config/notifications-tg-profiles.js`; the validator checks the selected identifier at runtime. Harvester resolves that policy, maps application events, and formats Harvester-specific Telegram messages; `@coinzilla/notifiers` owns generic event subscription, bounded serialized delivery queueing, transport delivery, and transport validation. The notifier package must not own Harvester event semantics or message templates. The domain and trading engine must not depend on Telegram or its credentials.

Profiles are `minimal`, `trader`, `verbose`, and `custom`. Per-event overrides merge with the chosen profile; `markets: []` means all markets. Critical startup, broker-disconnect, order-failure, pair-pause, recovery-failure, account-safety, blocked user-data readiness, and confirmed readiness-restoration alerts cannot be disabled and bypass market filters. The stable Harvester lifecycle vocabulary includes `user_data.readiness_changed`; transitions are validated by the dedicated `user-data-readiness-event-dto.js` application event mapper before publication. A recovered user-data transport remains explicitly BLOCKED until authoritative application reconciliation and broker-wide acknowledgement complete. `recoveryFailed` and `executionNormalizationFailed` statuses alert even if the broker omits the recovery-required flag; `rpcError` and `terminated` alerts require an explicit recovery-required flag, while retry-progress and diagnostic-only RPC errors are suppressed. Blocked recovery-cycle outcomes alert; expected sell-through continuation does not. Telegram bot token and chat ID remain environment-only secrets.

The table below is the canonical icon contract for **producer-backed outbound Telegram notifications**. It describes the message actually formatted from each producer-backed event, whether the canonical event is consumed directly or mapped by the Harvester event bridge; it is not a list of every formatter key. Order-failure icons use the bridge's explicit `operation` and `side` fields. Account-safety icons use the mapped alert `category`, because several distinct source events share the `account.safety_alert` notification name.

| Active Telegram notification | Producer-backed condition | Icon |
| --- | --- | :---: |
| Bot started | `bot.started` | 🚀 |
| Bot stopped | `bot.stopped` | 🔒 |
| Startup failed | `bot.startup_failed` | 🛠️ |
| Market paused | `bot.pair_paused` | ⏸️ |
| Broker disconnected | `broker.disconnected` | 💤 |
| Broker subscription failed | `account.safety_alert` · `broker-subscription-failed` | 🚨 |
| User-data stream ready | `bot.user_data_ready` | 🔗 |
| User-data readiness blocked | `account.safety_alert` · `user-data-readiness-blocked` | 🚨 |
| Reconnected; reconciliation pending | `account.safety_alert` · `user-data-reconnected-reconciliation-pending` | 🚨 |
| User-data recovery failed | `account.safety_alert` · `user-data-recovery-failed` | 🚨 |
| User-data stream terminated | `account.safety_alert` · `user-data-stream-terminated` | 🚨 |
| Execution normalization failed | `account.safety_alert` · `user-data-execution-normalization-failed` | 🚨 |
| User-data stream error | `account.safety_alert` · `user-data-stream-error` | 🚨 |
| Order submitted — BUY / SELL | `order.submitted` | 🟢 / 🔴 |
| Order submission failed — BUY / SELL | `order.failed` · `operation=submission` | ❌ / ❌ |
| Order cancellation failed — BUY / SELL | `order.failed` · `operation=cancellation` | 🚫 / ⛔ |
| Fill received — BUY / SELL | `fill.received` | ✔️ / 💸 |
| Recovery completed | `bot.recovery_completed` | 💰 |

The user left five notifications without a replacement selection. They deliberately retain their previous formatter icons until a separate choice is made:

| Notification | Existing icon retained |
| --- | :---: |
| Recovery cycle blocked | 🚨 |
| Execution accounting failed (`bot.recovery_failed`) | 🚨 |
| Unowned order detected | ⚠️ |
| Invalid fill | ⚠️ |
| Account-wide open orders blocked | 🚨 |

Successful order submission is part of the active notification contract: both Conservative and Legacy Position Reducer publish it after broker acknowledgement, and the notifier subscribes directly to the canonical `order.submitted` event. The LPR publisher is composed by `createConservativeEngineSubmissionContext()` with the process EventPublisher and runs after the shared acknowledged-order callback has completed. The callback retains explicit field-per-line object layout under the repository's strict ESLint contract. It uses best-effort lifecycle publication, so Telegram delivery cannot change order execution or accounting. Its regression tests verify production EventPublisher injection, the canonical event name/source, broker order identity, and immutable strategy/Position/cycle ownership, alongside successful durable acknowledgement and pre-broker order registration. Successful order cancellation, broker connected, and `order.filled` remain formatter/policy vocabulary only and are not part of the active notification icon contract. Fill direction is taken from the canonical applied-fill event and carried through the Telegram bridge; notification formatting does not affect trading or accounting.

Notification setup and delivery are best-effort. An explicit `enabled: false` or missing credentials disables notifications; malformed application configuration fails normal configuration validation rather than silently falling back. Transport/setup failures remain isolated from the trading workflow. Notifications must never be awaited from order submission, fill accounting, strategy evaluation, or recovery transitions. Telegram delivery failures/overflow are observable through structured logs containing immutable process-local delivery counters, and a final summary is logged after shutdown drains and closes the subscriber; the notifier does not send recursive health alerts to itself. During process shutdown, stop event production, flush accepted EventBus work, and drain/close the notifier before closing the EventBus. Delivery is not durable and must not be represented as an audit record or trading-state authority. Automatic retries remain disabled because an ambiguous timeout may duplicate a Telegram message.

## Entity versus policy

A **domain entity** represents something whose state and business invariants matter to the domain. Portfolio and Position are examples: actual executions change their state, and their rules govern valid accounting transitions.

A **domain policy** expresses a business decision rule: given relevant facts, what action should be taken? Conservative and Aggressive are policies because they define different trading decisions. They do not need exchange connectivity or order-submission mechanics.

A policy can use domain entities such as Portfolio as input. It should not own broker clients, WebSocket subscriptions, timers, or exchange SDK objects.

## Implementation style: classes versus plain pure functions

Harvester uses two complementary styles. Choose based on responsibility, not personal preference.

### Plain pure functions — required default for deterministic logic

**Calculations and decisions MUST be plain pure functions.** A pure function receives all required facts through arguments, derives its result only from those arguments, and has no observable side effects. The same inputs must produce the same output.

Use plain pure functions for:

- price, quantity, fee, and profit calculations;
- trading-policy and strategy decisions;
- validation and predicates;
- parsing, normalization, mapping, and deterministic transformations.

Meaningful pure functions MUST live in focused, cohesive modules separate from classes, use cases, and large orchestration files—even when there is only one caller. Keep related functions together by domain responsibility. Do not create artificial files for trivial one-line expressions or tightly coupled callbacks.

A pure function must not read object/instance state, globals, process environment, the clock, randomness, files, databases, networks, or broker clients. Supply the required facts explicitly. Pure domain modules must remain independent of infrastructure and application workflows.

### Classes — for owned domain state

Use classes when a domain concept owns state and must protect invariants across state changes. `Fill`, `Position`, and `Portfolio` demonstrate this style.

- Keep internal state private where appropriate.
- Expose deliberate getters and domain methods.
- Enforce state-transition invariants inside the object.
- Keep the object immutable when that matches its domain contract.
- Extract independent calculations and decisions into plain pure functions instead of adding methods solely to access private fields.

A value object can be a class when construction and encapsulation protect meaningful invariants. A simple data value does not need a class just to match `Fill`.

### Use cases — injected workflow functions

Use cases are focused functions created with explicit dependencies. They coordinate domain objects, pure functions, and application ports. Side effects happen through injected ports at application/infrastructure boundaries; deterministic domain logic stays pure.

**Decision rule:** if a behavior can be calculated from explicit inputs without side effects, implement it as a plain pure function. If a concept must own state and protect its lifecycle invariants, use a class. Do not choose a class merely for stylistic uniformity.

## Trading Engine versus Strategy

- **Strategy decides what and when:** whether to BUY or SELL, which price and quantity to request, and how its trading plan should respond to market and portfolio state.
- **Trading Engine coordinates execution:** invokes the selected policy, applies shared safety and broker constraints, submits/cancels orders through ports, and coordinates processing of resulting events.
- **Broker adapter performs exchange I/O:** translates normalized requests into exchange operations and exchange responses into application/domain facts.
- **Portfolio records executed reality:** it changes from actual fills, not from market prices, strategy intentions, or accepted orders.

The engine must not contain Conservative- or Aggressive-specific trading rules. Strategies must not duplicate broker communication or order-lifecycle mechanics.

**Shared repricing safety invariant:** all strategy BUY repricing paths must consult
the latest Portfolio Position inside the serialized engine transition before
threshold evaluation or BUY cancellation/replacement. Repricing is allowed only
when active `baseQuantity.amount` is exactly zero (or the Position is absent);
retained `freeBaseQuantity` does not count. Conservative trailing BUY already
enforces this. Aggressive grid repricing is not executable yet and must use the
same gate when implemented.

## Typical interaction

~~~text
Market Data
    |
    v
Trading Engine
    |
    +----------> Portfolio state
    |                  |
    v                  |
Strategy Policy <------+
    |
    v
Trading Decision
    |
    v
Trading Engine
    |
    v
Broker Port / Adapter
    |
    v
Exchange
    |
    v
Actual Execution / Fill
    |
    v
Fill normalization
    |
    v
use-cases/update-portfolio.js
    |
    v
Portfolio
    |
    v
Updated state available to the next strategy evaluation
~~~

The diagram is a responsibility flow, not a mandated synchronous call sequence. The accepted target contract for process-restart durable facts and readiness is defined in [ADR-0001](./decisions/0001-application-owned-recovery-facts.md); runtime restoration and replay remain disabled until the roadmap's later implementation and verification steps are complete.

### Historical implementation snapshot — superseded

> **Historical note:** The following paragraphs describe an earlier Aggressive-first implementation snapshot. They are retained only as migration history and are not authoritative for current runtime behavior. In particular, statements below that the user-data stream is not normalized into canonical fills and that Aggressive is the only composed policy are obsolete. Use the [Harvester Roadmap](../../ROADMAP.md) for current implementation status and the [DDD/Clean Architecture audit](./../archive/audits/ddd-clean-architecture-audit.md) for the assessment and documentation follow-up.

Bootstrap dynamically imports the named `appConfig` export from `config/index.js`, validates it before connecting the selected broker, and subscribes only to enabled markets. The Binance adapter receives the broker package's normalized aggregate-trade stream; the application validates the symbol, decimal price string, and event timestamp before invoking the strategy. A failed subscription aborts startup and cleans up subscriptions already created. Shutdown unsubscribes before disconnecting.

For TESTNET trading, bootstrap establishes the aggregate-trade subscription first, then requests the current Binance `ticker.price` snapshot through the existing broker `getPrices()` operation. If no fresh WebSocket event has already arrived, the snapshot is validated and immediately seeds Conservative evaluation; if neither source provides a usable price, startup fails and cleans up. Binance `ticker.price` is a request/response WebSocket API operation (not an HTTP REST call) and does not include a source timestamp, so Harvester stamps it at receipt. Aggregate-trade timestamps are checked against a 5-second maximum age and 1-second future-clock tolerance before evaluation. Cached prices are checked again before later order decisions, including decisions resumed by order/fill events. Stale events are ignored without canceling existing standing orders; a fresh price is required before another strategy decision. The engine enforces cached-price freshness at both order-submission gates, including after PENDING registration and before each action in a multi-order decision. If the price expires, the pending local record is removed and broker I/O is deferred until a fresh event. This does not add timers or persistence.

Bootstrap composes the plain pure function `evaluateAggressiveStrategy`, an in-memory immutable Portfolio, and the `updatePortfolio` application workflow. Each strategy evaluation receives the latest Portfolio snapshot. A normalized Fill can be applied through runtime.updatePortfolio({ fill }); the current runtime workflow is CG-owned and resolves its stable CG Position identity internally. a successful transition replaces the current snapshot and becomes visible to the next market-price evaluation. Portfolio updates are serialized within the process to prevent concurrent fill callbacks from overwriting one another.

The Portfolio is updated only from canonical Fill facts. The current broker user-data stream is not yet normalized into canonical Fill events, so live broker executions are not automatically wired into this use case.

The Aggressive policy currently returns NO_ACTION with explicit blocker codes. It does not submit orders. This is deliberate until grid depth, percentage-step arithmetic, maximum-price-drop calculation, and SELL price/fee/rounding rules are agreed. This is not a claim that Aggressive trading is live or fully implemented.

## Use cases

Use cases coordinate application workflows and keep infrastructure details outside the domain. For example, `src/use-cases/update-portfolio.js` receives a normalized fill and coordinates applying it to the Portfolio. It should not parse raw Binance messages or contain strategy-specific decisions.

The Trading Engine may itself be implemented as a composition of focused use cases rather than one large class. Keep each use case focused on an application goal and use the repository's object-input/object-output convention and `toResult` for outcomes.

## Source layout direction

~~~text
src/
  domain/
    portfolio/
    strategies/
      conservative/
      aggressive/
  use-cases/
    update-portfolio.js
    # other focused application workflows
  infrastructure/
    brokers/
    market-data/
~~~

This is a conceptual direction, not a request to create every directory immediately. Keep ports/interfaces in the agreed application boundary location once their contracts are designed; keep concrete exchange integrations in infrastructure.

## Shared engine, separate policies

Conservative and Aggressive are the two CG strategy modes. They use the same Trading Engine and CG-owned Position, but do not control a pair simultaneously:

- **Conservative:** aims to recover invested quote capital while accumulating free base-asset quantity from realized net profit.
- **Aggressive:** may maintain multiple active BUY and multiple active SELL orders while it controls the pair. Its exact order planning and risk rules remain partly undecided.

Conservative and Aggressive share one CG-owned Position per trading pair; they are modes within CG, and the Trading Engine grants control to only one CG mode at a time. LPR may own independent Position(s) for the same market in the shared Portfolio; it does not receive a duplicate wallet or custody balance. A configurable `conservativeTakeoverPercent` setting defaults to `20` (20%). It switches from Aggressive to Conservative when actual executed BUY investment exceeds that percentage of the pair's planned total quote budget; open/unfilled BUY orders and their reserved quote commitment are excluded. Conservative retains control until the entire position is sold and the invested quote capital has been recovered. If the position is losing money, the strategy must stop creating new BUY orders while keeping existing SELL orders active; it must never force a sale at a loss merely to switch strategies. Aggressive resumes only after the full position is closed and the invested capital is back. During a handover, the outgoing strategy stops issuing new orders and the engine reconciles/cancels its outstanding orders before the incoming strategy acts. The exact reservation lifecycle and cross-pair account-balance coordination remain unresolved. See [Trading Strategies](./../strategies/README.md) for the behavior contract.

### Legacy Position Reducer and Conservative concurrency

The current Conservative/Aggressive handover above describes those two existing CG strategy modes; it is not a general rule that only one strategy may operate a market. LPR and CG can run concurrently, including on the same market when both are configured. PR #1515 composes LPR through the same account-owned serialized Trading Engine; scoped LPR-5 offline acceptance is complete. PR #1696 adds legacy single-provider LPR route inference and a deduplicated CG/LPR market-data union. PR #1711 enables LPR globally and configures LINEAUSDT for TESTNET only; pair-level `tradingEnvironment` excludes it from LIVE. LPR is enabled by default and runtime activation remains route/configuration-dependent. The controlled TESTNET runbook remains CLOSED / PAUSED; configuration does not authorize exchange writes.

For that integration:

- Keep one shared Portfolio aggregate that may contain multiple independent strategy-owned Positions per market; keep LPR/CG policy state and Position attribution separate.
- Preserve originating-strategy and Position identity in immutable Harvester-owned order-ownership metadata; resolve each canonical Fill through that registered ownership. Do not add strategy-specific fields to exchange-neutral `CanonicalOrder` or `Fill` entities.
- Represent mixed recovery/legacy SELL allocation as separate immutable application metadata referencing the canonical Fill ID; never split one execution into synthetic broker Fills.
- Keep any non-Portfolio tracked Spot allocation baseline separate from `portfolioBaseQuantityBaseline`; the account snapshot and shared allocator must reconcile its current-minus-snapshot delta exactly once.
- Serialize order submission, verified shared Spot allocation, Portfolio/legacy projections and terminal reconciliation through the shared Trading Engine.
- Aggregate quote and base reservations across both strategies before accepting any new intent.
- Resolve competing intents deterministically; never rely on timing to avoid double-spend or oversell.
- Pause/disable remains strategy-scoped and must not silently stop the other strategy.

The in-memory ownership-registry contract from merged [PR #1144](https://github.com/45s/coinzilla/pull/1144) records immutable strategy/Position/purpose attribution against the Harvester client order identity and links the broker identity when acknowledged. LPR accounting and canonical mixed-SELL reconciliation from [PR #1276](https://github.com/45s/coinzilla/pull/1276), plus the pure mixed-SELL planner from [PR #1379](https://github.com/45s/coinzilla/pull/1379), remain the domain/application foundation. PR #1515 composes the production LPR transition evaluator and dispatcher through the shared serialized Trading Engine, engine-owned order submitter, shared Portfolio/OrderRegistry and account-wide quote/base commitment allocator. The allocator preserves LPR-specific pair budgets while accounting for active commitments across all strategies and markets sharing the same assets. LPR BUY fills are routed to LPR accounting; terminal LPR SELL fill history is reconciled before atomic recovery/legacy accounting commits and reservation release. Missing or contradictory evidence latches durable global STOP. `RECOVERY_SELLER_RUNTIME_ACCEPTANCE_COMPLETE` is true after scoped LPR-5 lifecycle/failure/concurrency acceptance. `LEGACY_POSITION_REDUCER_CONFIG.enabled` is true by default; each configured market remains restricted by its own `tradingEnvironment`. Restart/replay and third-asset commission valuation are deferred; STOP is terminal and CC-operator exposes read-only status only. See the [Legacy Position Reducer Domain Specification](./../strategies/lpr/legacy-position-reducer-domain-specification.md) and [implementation roadmap](./../archive/plans/legacy-position-reducer-implementation-roadmap.md).

### Strategy-aware provider execution routes

The provider resolver exposes two related views of the same validated route table:

- `resolveExecutionRoutesByProvider` retains each `strategyId` and `symbol` pair assigned to a provider. This is the account-runtime input; CG and LPR routes remain distinct even when they share a symbol and provider.
- `resolveExecutionSymbolsByProvider` derives the deduplicated symbol list used for market-data subscriptions and provider capability checks. A shared market is subscribed once, not once per strategy.

Do not use the deduplicated symbol list as a substitute for strategy ownership. Runtime composition must preserve the strategy/market route records when selecting pair configuration, accounting ownership, and policy evaluation. This resolver contract does not by itself register LPR in the Trading Engine or enable LPR execution.

## Non-negotiable boundaries

- Market-price updates do not directly change Portfolio holdings.
- Order requests, acknowledgements, cancellations, rejections, and expirations without execution do not change holdings.
- Actual fills, including partial fills and actual commissions, drive Portfolio updates.
- Strategies return decisions; they do not submit exchange requests directly.
- Loss protection takes priority over strategy switching: stop new BUY orders when the position is losing money, keep existing SELL orders active, and never force a loss-making sale.
- The engine coordinates execution and shared safety; it does not decide strategy-specific trading rules.
- Domain policies and entities do not depend on exchange SDKs or raw broker payloads.
- Infrastructure adapters normalize and validate external data at the boundary.
- Do not claim exactly-once processing, restart recovery, or reconciliation until designed, implemented, and tested.

## Related documentation

- [Portfolio Domain](./../portfolio/portfolio-contract.md)
- [Trading Strategies](./../strategies/README.md)
- [Harvester Roadmap](../../ROADMAP.md)
- [Harvester Broker Port and Adapter](./../infrastructure/broker-port-and-adapter.md)
- [Broker–Harvester Trading Flow](./BROKER_HARVESTER_TRADING_FLOW.md)

## Implementation pattern for use cases

Harvester follows a dependency-injected, factory-based style for application workflows. This is the useful part of the Clean Architecture tutorial pattern: separate domain behavior, application orchestration, external adapters, and composition. The pattern is adapted to Harvester's trading-process architecture; it does **not** require copying the tutorial's Express/MongoDB/controller stack.

The dependency direction is:

~~~text
Strategy / inbound event
        |
        v
Application use case  <------ Bootstrap composes and injects dependencies
        |
        +------> Domain factories / pure domain functions
        |
        +------> Application ports (broker, persistence, clock, journal)
                         ^
                         |
                Infrastructure adapters
                         |
                    Exchange / DB
~~~

A use case may call domain behavior and ports. Domain code must not depend on use cases, ports, adapters, or exchange SDKs. Infrastructure implements the ports; bootstrap is the composition root that selects concrete implementations.

### Example: placing an order

This is a responsibility example, not a claim that the following APIs already exist. Before implementation, inspect Harvester and shared-package contracts and use their actual names and shapes.

1. A strategy evaluates market and portfolio facts and returns a trading decision. It does not submit the order.
2. The engine/application workflow applies shared safety checks and invokes a focused `place-order` use case.
3. The use case validates/co-ordinates the application request using existing domain contracts, then calls an injected broker port.
4. A Binance adapter translates the normalized request into the Binance SDK/API format and normalizes the response.
5. The use case returns the established result type. It does not update Portfolio merely because the exchange accepted the order.

Conceptually:

~~~js
// Illustrative only: adapt names and contracts to the existing repository.
const makePlaceOrder = ({ broker, validateOrderRequest }) => {
  return async function placeOrder({ request }) {
    const validation = validateOrderRequest(request);

    if (!validation.ok) {
      return toResult({ error: validation.error });
    }

    try {
      const order = await broker.placeOrder({ request });
      return toResult({ data: order });
    } catch (error) {
      return toResult({ error });
    }
  };
};
~~~

The example deliberately shows dependency injection and orchestration only. Do not add a new `validateOrderRequest`, `broker.placeOrder`, or result shape if equivalent contracts already exist. Preserve actionable errors and follow the app's established error/result semantics; never catch an error only to disguise it as success.

### Actual fill accounting workflow

The runtime Portfolio workflow is composed by `src/use-cases/create-portfolio-workflow.js`. It serializes canonical fill-accounting transitions, delegates the accounting operation to `src/use-cases/update-trading-accounting.js`, and exposes `runtime.updatePortfolio({ fill })` as an alias of that workflow.

The separate `src/use-cases/update-portfolio.js` module was an uncomposed test-only wrapper around `Portfolio.applyFill()`; it did not implement the runtime accounting contract above and had no production consumer. The wrapper and its isolated tests have been removed to avoid maintaining a misleading duplicate entry point.

**Critical accounting rule:** order submission, acknowledgement, cancellation, rejection, expiration, and market-price updates do not change holdings. Only actual normalized fills change Portfolio state, including partial fills and actual commissions. A third-asset commission requires reliable quote-currency valuation; otherwise the affected accounting transition fails closed. See [Portfolio Domain](./../portfolio/portfolio-contract.md) and [Conservative Domain Specification](./../strategies/conservative/conservative-domain-specification.md).

### Where responsibilities belong

| Responsibility | Harvester location / owner |
| --- | --- |
| Trading invariants, value construction, calculations, deterministic policy | `src/domain/` |
| Market-data timestamp freshness | `src/domain/market/is-market-data-fresh.js`; caller supplies current time and policy bounds |
| Candle shape validation, UTC interval alignment, contiguous-series validation and ATR/NATR metric composition | `src/domain/market/volatility-candle.js`; indicator formulas are delegated to `@coinzilla/indicators` |
| Historical/live Kline warm-up, buffering, freshness snapshots and bounded gap backfill | `src/use-cases/create-candle-history-service.js`; uses the application-owned BrokerPort and owns no exchange protocol details |
| One application goal and coordination of dependencies | Focused module under `src/use-cases/` |
| Shared contracts/ports required by application workflows | Existing agreed application boundary; coordinate missing shared contracts with their owning package |
| Dependency construction, configuration, process lifecycle | `src/bootstrap/` and explicit CLI composition roots under `scripts/`; use cases receive injected ports and adapters |

`src/index.js` is the process entry/composition root. Provider-account lock ownership is grouped by `src/infrastructure/process/create-provider-process-lock-group.js`: the group tracks per-provider retention/release state, releases provider locks in reverse acquisition order, and force-releases retained locks only during final process cleanup. The process entry point remains responsible for acquiring the provider locks and invoking final group cleanup. It creates the immutable process identity and EventBus, loads and validates configuration, acquires the host/global process locks, initializes the ADR-0001 Operational State Store only when its directory is missing or empty, then verifies it before broker startup, starts the Journal observer, and passes the same Operational State Store into `startHarvester`. A clean `PROCESS_STOPPED` fact is appended only after runtime shutdown is confirmed; Journal close and process-lock release retain their existing failure gates. The Journal is an operational observer, not the restart-recovery authority.

`src/bootstrap/start-harvester.js` composes the application runtime: it resolves enabled markets and exchange settings, prepares the enabled-by-default Telegram operator control, verifies the Operational State Store, and while restart recovery is disabled reads process-boundary facts only (without projection or replay); if a prior process session exists, it keeps trading disabled while allowing the Command Center to start. It then records the configuration/process-start facts, connects the Binance adapter, and creates the Portfolio workflow, account-snapshot manager, Conservative engine, user-data event/status/recovery handlers, market-data subscriptions, candle-history service, and shutdown handler. The sequence is source-defined: load exchange market metadata; activate the engine; start the Telegram operator adapter; establish user-data subscription and pass the durable PREFLIGHT account/open-order audit; then subscribe to market data and start candle history. Same-process transport recovery repeats the RECOVERY account/open-order audits before broker recovery acknowledgement. Shutdown stops operator polling, delegates order/user-data cleanup to the shutdown handler, writes the trading-enabled account-wide CLOSING open-order snapshot followed by the filtered CLOSING balance audit, disconnects, and only then records the Operational State Store process-stop record.

### Operational State Store implementation

The ADR-0001 Operational State Store boundary separates deterministic serialization, durable-fact schema validation, record validation, and the filesystem protocol:

- `src/operational-state/infrastructure/canonical.js` owns bounded canonical JSON cloning/serialization, Operational State record digests, and canonical timestamp normalization. It consumes only neutral SHA-256 and non-empty-identity primitives from `src/shared/`; Operational State-specific serialization and integrity policy never live in shared infrastructure. Object keys are recursively sorted, array order is retained, economic decimals remain strings, and every numeric value must be a safe integer other than negative zero.
- `src/operational-state/infrastructure/fact-validation.js` owns the allowlisted fact-type set and canonical fact-payload validation/dispatch. `helpers/fact-schema.js` owns Operational State format, record-envelope, session, and storage bounds. The shared domain exposes only cross-context fact identity constraints and canonical exact-decimal predicates.
- Operational State infrastructure keeps generic fact-family validators in `helpers/validate-{lifecycle,order,execution,account}-facts.js`; `helpers/fact-schema.js` owns Operational State format and record-envelope bounds, `helpers/decimal-validation.js` owns neutral canonical exact-decimal predicates, and `fact-validation.js` canonicalizes and dispatches fact payloads.
- `src/operational-state/infrastructure/record-validation.js` owns fact input/envelope validation, sequence and digest integrity, committed-head manifest validation, and JSONL parsing. This keeps the durable record contract independent of filesystem access.
- `src/operational-state/infrastructure/create-file-store.js` owns the filesystem protocol: missing/empty-directory genesis initialization through `initializeIfEmpty()`, explicit no-overwrite initialization through `initialize()`, private directory/file permissions, per-directory operation serialization, fact-before-checkpoint append/fsync ordering, stream verification, idempotency, and fail-closed poisoning after an uncertain write. The remaining operations intentionally stay together because they share the same lock/queue, store context, commit ordering, and uncertain-write state.
- `src/domain/time/is-canonical-non-negative-safe-integer.js` is the shared pure timestamp guard used by MarketPrice, AccountSnapshot, VolatilityCandle, account reconciliation, and market-history coverage/fact recording. It accepts zero and positive safe integers, and rejects negative zero, negative, fractional, unsafe, and non-number values before they cross domain or persistence boundaries.
- Genesis initialization and each new fact append capture the injected clock once. The store accepts either a `Date` or an already-canonical UTC ISO-8601 string, and an append uses that same captured timestamp for market-history future-time validation and the record envelope. The Operational State Store projector validates operator pause facts as session-bound audit records but excludes them from the restart candidate; only durable strategy pauses and sticky safety blockers are projected. Aggressive submission ownership is independently validated by its domain policy: GRID_BUY is market-Position scoped, while GRID_SELL additionally requires the exact originating inventory lot. The shared registry composes all three strategy validators through their public entrypoints; Strategy-specific submission ownership and strategy-owned fact validation are injected by the process composition through public strategy entrypoints. Strategy fact validators consume durable-fact identity through the public Operational State application contract and generic SHA-256/exact-decimal primitives. Operational State canonical JSON serialization, record digests, timestamps, and record-envelope limits remain owned by Operational State infrastructure. Both submission-intent and submission-outcome records use the same ownership validator so replay identity cannot diverge between the two durable sides of a submission. An idempotent duplicate returns the existing record without consuming a new clock value.
- `src/operational-state/infrastructure/project-harvester.js` validates the verified stream and projects facts into candidate recovery events; it does not make the Journal authoritative or enable runtime restart restoration.

The store's public regression suite exercises the fact families and durable filesystem protocol. The extracted validation boundary also has direct tests: `record-validation.test.js` covers fact allowlisting/session binding, genesis and digest integrity, manifest linkage, and canonical JSONL completeness; `helpers/decimal-validation.test.js` covers exact-decimal acceptance and rejection boundaries; `helpers/fact-schema.test.js` covers shared schema/protocol bounds; `helpers/validate-lifecycle-facts.test.js` covers lifecycle facts; `helpers/validate-order-facts.test.js` covers submission intent/outcome and cancellation intent/outcome identity, exact amount, and state contracts; `helpers/validate-execution-facts.test.js` covers fill identity, exact amounts, timestamps, commission completeness, and quote-asset valuation; and `helpers/validate-account-facts.test.js` covers account snapshot and history evidence. Strategy-owned recovery-cycle and mixed-SELL fact semantics are tested at their owners in `src/strategies/coin-grabber/conservative/infrastructure/validate-recovery-cycle-facts.test.js` and `src/strategies/legacy-position-reducer/infrastructure/validate-mixed-sell-reconciled-fact.test.js`. The canonical JSON helper has independent pure-helper tests in `canonical.test.js`. These tests are characterization/contract coverage for the behavior-preserving extraction; they were added after the original implementation and are not represented as retroactive RED evidence. Harvester source coverage is now enforced in CI with package thresholds of 80% lines, 80% branches, and 80% functions; the workflow no longer skips the Harvester threshold step. The canonical JSON helper is application/domain-specific: do not move it to `@coinzilla/utils` because its bounds and secret-key rejection are part of the ADR-0001 durable evidence contract.

### Genesis directory-entry durability

Initialization now includes the directory metadata in its durability barrier. It discovers missing path components from the ledger directory up to the nearest existing ancestor, creates the path, then fsyncs each parent directory from the existing ancestor down to the ledger directory. The fact log and committed-head manifest are fsynced first; the ledger directory is fsynced by the verifier before durable acknowledgement. Directory sync errors after genesis writes are classified as uncertain and fail closed.

The regression in `create-file-store.test.js` verifies the exact parent/ledger directory sync order for a nested new store and proves a parent-directory fsync failure cannot be acknowledged. Filesystems that cannot sync directories fail closed; no fallback to file-only durability is reported.

## Journal history and recovery projections

- `src/journal/infrastructure/read-harvester-journal-history.js` is the orchestration boundary for reading and flattening validated forensic history. `discover-harvester-journal-sessions.js` owns bounded recursive filesystem discovery and rejection of unsafe session-tree entries.
- `src/journal/infrastructure/helpers/resolve-session-chronology.js` owns deterministic process-start and legacy-session ordering, including ambiguity and overlap checks; `helpers/resolve-session-chronology.test.js` directly covers process identity, monotonicity, tie/overlap rejection, duplicate session identities and evidence-based ordering. `discover-harvester-journal-sessions.test.js` directly covers flat/nested traversal, deterministic directory order, symlinks, malformed `.jsonl` entries, empty sessions, session containers, and both discovery limits. The existing `read-harvester-journal-history.test.js` covers the public reader's legacy-file behavior, duplicate records, error normalization, and integration with discovered sessions. `helpers/journal-history-errors.js` preserves the shared error-code construction and missing-root normalization.
- `src/journal/application/project-harvester-journal-recovery.js` remains one ordered evidence reducer. Session lifecycle, account snapshots, order identities, fills, recovery cycles, and sticky safety blockers share projection maps and cross-event invariants; splitting handlers would expose shared mutable state and add coupling without creating independent ownership boundaries.
- `src/operational-state/infrastructure/project-harvester.js` remains one ordered adapter pipeline from verified durable facts to Journal candidate records. Sequence validation, process-session state, order intents/outcomes, fills, recovery cycles, and safety/coverage facts share one projection state before delegation to the Journal reducer. Legacy fill attribution first uses the exact fill-to-order relationship established by the Journal projection (`fillIds`), then explicit strategy identity; process labels are never treated as strategy modes. This attribution does not grant order authorization or open trading readiness. Shared runtime composition honors an explicitly supplied Legacy Position Reducer transition evaluator and injects the durable STOP capability into both the strategy-owned terminal-order adapter and the shared order-status transition. Conservative safety pauses do not suppress independent Legacy Position Reducer evaluation.
- Application use cases receive the projector, store, lock, and directory-resolution dependencies through injection. Concrete infrastructure adapters are composed only at bootstrap and CLI boundaries, including `scripts/initialize-operational-state.js`; use cases do not import infrastructure implementations.
- Journal history remains forensic evidence, and both projection modules remain offline candidate-generation components. This refactor does not enable process-restart restoration, alter trading readiness, or change exchange behavior.

Broker adapter construction, port validation, connection, and failure cleanup are coordinated by `src/bootstrap/broker/connect-broker.js`. Broker intake teardown and disconnect aggregation are composed by `src/bootstrap/broker/cleanup-broker.js`. Account balance/open-order capture and mandatory Operational State Store plus Journal audit publication are coordinated by `src/bootstrap/account/create-account-snapshot-manager.js`; it owns broker reads and lifecycle barriers, not strategy inventory. Configured market filters and enabled-pair readiness are loaded by `src/bootstrap/market/load-market-metadata.js`; disabled-pair metadata is retained for account-audit asset coverage without enabling trading. The normalized user-data event queue and observer boundary are handled by `src/bootstrap/user-data/create-user-data-event-handler.js`; the process coordinator supplies mutable readiness state and safety actions. User-data subscription establishment and the durable PREFLIGHT readiness gate are coordinated by `src/bootstrap/user-data/subscribe-to-user-data.js`. Broker status/readiness transitions are handled by `src/bootstrap/user-data/create-user-data-status-handler.js`; transport recovery remains distinct from application reconciliation. The application recovery task and its WebSocket API/stream sequence plus durable RECOVERY audit barriers are coordinated by `src/bootstrap/user-data/create-user-data-recovery-handler.js`. The shutdown sequence is owned by `src/bootstrap/shutdown/create-shutdown-handler.js`, including shared in-flight shutdown completion for concurrent stop callers. Market-price/book subscription setup and initial Binance WebSocket API `ticker.price` request/response seeding are composed by `src/bootstrap/subscriptions/subscribe-to-market-data.js`, which owns the WebSocket Streams-before-WebSocket API request/response ordering. Bitunix-specific market normalization is owned by `@coinzilla/brokers`; Harvester must not maintain a separate exchange-specific metadata mapping. Bitunix is not a configured Harvester provider until the complete broker and lifecycle acceptance in [#1185](https://github.com/45s/coinzilla/issues/1185) is met.
| Strategy-specific decisions | `src/strategies/<strategy-id>/domain/` |
| Trigger handling for inbound events/commands | Application entry/handler boundary; add controllers only if an actual inbound protocol requires them |

Startup configuration validation is coordinated by `src/bootstrap/config/resolve-harvester-options.js`. The legacy single-provider trading runtime remains Binance-only: `TRADING_MODE` is mandatory and selects Binance TESTNET or LIVE independently of `NODE_ENV`; Telegram notification profiles are separate and do not affect exchange selection. Multi-provider bootstrap now resolves named provider instances, explicit strategy/market execution routes, and independent market-data routes in [PR #1455](https://github.com/45s/coinzilla/pull/1455). The composition root constructs providers and injects the Harvester-owned routing capability; strategy/domain code never selects or imports an exchange. Missing/duplicate routes and unsupported capabilities fail closed. Bitunix is not configured as a Harvester provider until [#1185](https://github.com/45s/coinzilla/issues/1185) is complete; no temporary observer or partial facade is part of the target. See [ADR-0003](../../../../docs/architecture/decisions/ADR-0003-multi-provider-routing.md), [ADR-0004](../../../../docs/architecture/decisions/ADR-0004-complete-bitunix-provider-integration.md), and [issue #1339](https://github.com/45s/coinzilla/issues/1339).

Use dependency-injected functions for application workflows and plain pure functions for all meaningful deterministic calculations and policies. The market-price workflow injects `evaluateStrategy`. The state-owning `createPortfolioWorkflow` factory in `src/use-cases/create-portfolio-workflow.js` sends canonical fill accounting and recovery-cycle completion through the same serialized transition queue. A completion therefore observes every earlier accepted fill and cannot durably reset a stale Portfolio/RecoveryLedger snapshot while a fill append is still pending. It requires a canonical, fully filled terminal SELL for the same market through the pure `src/strategies/coin-grabber/conservative/domain/assert-terminal-recovery-sell-order.js` guard. The workflow stages both immutable projections, commits the durable cycle outcome first, and only then publishes the paired in-memory reset. Third-asset commission baselines are durably recorded before the corresponding `EXECUTION_FILL_APPLIED` fact; a failed optional baseline write does not discard a valid fill, but the later account audit fails closed. Use classes only for concepts that own state and enforce lifecycle invariants. Do not introduce classes or one-function files mechanically; follow the class-versus-function rules above and the repository's cohesion standards.

### Testing pattern

- **Domain:** direct unit tests of invariants, calculations, and state transitions; no broker, database, network, or framework mocks.
- **Use case:** inject fake ports and assert the observable request, result, and error behavior. Cover rejected dependencies and invalid domain input.
- **Adapter:** test translation and normalization against the shared broker contract; mock the external SDK boundary in default tests.
- **Composition:** verify wiring where composition mistakes could cause observable failures; do not duplicate every unit test as a bootstrap test.
- **Integration:** keep external exchange tests opt-in and TESTNET-only. Default unit tests must remain offline and credential-free.

The tutorial's companion implementation is a pattern reference, not a source of Harvester APIs. Reuse its separation of concerns and explicit dependency composition, while retaining Harvester's ports-and-adapters direction, existing package contracts, exact-decimal accounting, and reliability requirements.

## Exchange market metadata

The Binance infrastructure adapter converts raw exchange filters into canonical `Market` and `TradingRules` entities. Exact decimal strings are preserved; absent or disabled optional bounds are represented as `UNSUPPORTED`, never as guessed zero-valued limits. Required price/quantity increments, minimum quantity, minimum notional, and the configured order type are validated for every enabled pair before Harvester subscribes to account events or market prices.

Startup readiness also checks configured pair values against the exchange-reported assets and filters: `orderQuantity` is rounded down by the actual base-asset quantity increment and the effective quantity must satisfy supported minimum/maximum quantity bounds; the quote-asset `investment` allocation must be at least the minimum notional. The market symbol must match the configured pair. Applicable dynamic, account-level, exchange-wide, and unknown constraints are retained as immutable diagnostics; their presence alone does not block readiness. Binance remains authoritative for those additional constraints and a definite rejection is classified as a definite exchange filter rejection, never as an ambiguous submission. Missing or malformed authoritative metadata still fails closed. This is an early configuration-feasibility check, not a substitute for validating concrete orders.

Immediately before submission, `validateOrderAgainstTradingRules` independently checks each actual order's price and quantity increments and all supported minimum/maximum price, quantity, and notional bounds using exact decimal arithmetic. Account-wide available balances, quote/base reservations, and authoritative post-only crossing validation remain separate execution-safety requirements.

The Conservative engine owns one process-local market-metadata cache. Its `getCurrentMarketMetadata` accessor must be injected into every strategy evaluation context, as well as execution and operator workflows; omitting that dependency breaks the live evaluation path before the strategy policy runs. The accessor returns the startup-validated snapshot for the process lifetime and only observes a replacement after the explicit definite-filter-rejection refresh succeeds. Ordinary market evaluations must not fetch exchange filters.

## Account balance snapshot

The broker account read returns the exchange's full raw balance response, but `create-account-snapshot-manager.js` constructs the runtime `AccountSnapshot` and durable audit from a deliberately bounded asset set:

- Base and quote assets from every configured market in `marketMetadata`, including disabled-pair metadata retained for audit coverage (not only currently enabled pairs).
- A third-asset commission asset only after a positive commission in that asset is observed on an applied fill and its original baseline is successfully published.

During PREFLIGHT, the manager temporarily retains the raw balance list in an in-memory lookup map. That map exists only so a later third-asset fee can be compared with its original PREFLIGHT free/locked/total balance. Unrelated wallet balances are not copied into the runtime `AccountSnapshot`, Operational State Store account-snapshot record, or Journal DTO; they are not strategy-owned inventory. The targeted `COMMISSION_BASELINE` event contains exactly one newly observed third-asset commission balance, and that asset is then included in subsequent tracked snapshots. The Operational State Store record schema rejects a targeted baseline unless its audit is `COMPLETE` and its balances array contains exactly one asset. The baseline fact must precede the first durable execution-fill fact that charges that asset; a later snapshot cannot retroactively explain an earlier fee debit.

The lifecycle phases are distinct: startup publishes durable `PREFLIGHT` account and account-wide open-order audits; same-process user-data reconnect publishes separate `RECOVERY` account and open-order audits before broker recovery acknowledgement; trading-enabled graceful shutdown publishes an account-wide `CLOSING` open-order snapshot followed by a `CLOSING` account-balance audit. A failed, partial, or malformed CLOSING order read is durably recorded as BLOCKED and makes the balance audit INCOMPLETE; external-order ownership BLOCKED status alone does not make capture incomplete. `COMMISSION_BASELINE` is a targeted one-asset audit, not a lifecycle phase. There is no `OPENING` phase. Account-snapshot durable facts are committed before the corresponding Journal event is published and durably flushed.

The filtered snapshot is the exchange-availability view used by balance/commitment checks; it is not the strategy ledger. Wallet balances, manual inventory, and deposits are **not** copied into the strategy-owned Portfolio. The snapshot manager passes the injected additional tracked-Spot source an immutable copy of the canonical broker balances and the current Portfolio. `strategies/legacy-position-reducer/domain/legacy-spot-allocation.js` implements the pure calculation: aggregate all Portfolio Positions by base-asset ID, subtract that quantity from the account's total Spot balance, and cap the remainder at the original and remaining authorized legacy quantity. Missing balances and Portfolio custody shortfalls fail closed; EARN/off-Spot quantity is not inferred. The LPR-2b accounting workflow exposes this verified quantity and signed legacy quote cash flow as providers for snapshot composition, but both account-snapshot providers remain empty by default. The operator-maintained `apps/harvester/legacy-position-reducer.js` configuration supplies explicit per-pair legacy quantity and cost-basis policy; it does not replace or infer the independently verified exchange-balance snapshot.

This does not yet solve account-wide budget allocation or order reservations. Multiple pairs can share a quote asset, and the order lifecycle must reserve and release free/locked balances before any strategy is allowed to submit orders.

## Strategy decision execution

The `makeExecuteStrategyDecision` use case is the application boundary between
pure strategy order intents and broker submission. It first creates and validates every local PENDING
`CanonicalOrder` in the decision, so a malformed second intent cannot leave a
first order partially submitted. It then registers each pending order before
the network request and requires a canonical broker acknowledgement with the
same client order ID. A local acknowledgement-registration failure is also
reported as an unknown broker outcome and pauses the pair. A transport failure or malformed
acknowledgement is treated as an unknown outcome: the caller pauses the pair and
must not blindly retry. The use case never decides whether to BUY or SELL and
never mutates Portfolio.

The Binance adapter prefers the broker's canonical order-placement operation
so the application receives a `CanonicalOrder` acknowledgement rather than a
raw exchange response.

The shared executor exposes strategy-specific behavior only through
capabilities. `onExecutionDiagnostic` reports neutral lifecycle facts; the
Legacy Position Reducer owns its diagnostic filtering and `LPR_ORDER_TRACE`
classification under `src/strategies/legacy-position-reducer`.
`onSubmissionRejection` lets a strategy interpret a durably classified
submission failure after its own cleanup policy has run. The Legacy Position
Reducer's definite SELL filter-rejection result is implemented by its own
submission-rejection handler. The generic executor does not inspect strategy
IDs, environment flags, or strategy-specific decision shapes. Order-status transitions resolve the registered strategy adapter and
delegate only to that adapter's `handleOrderStatus` capability. Conservative
BUY/SELL lifecycle policy lives in
`src/strategies/coin-grabber/conservative/use-cases/create-order-status-workflow.js`.
The LPR handler is attached only to the LPR adapter. Aggressive intentionally
has no Conservative status fallback: an absent status capability is an explicit
no-op. Shared event orchestration never selects another strategy's lifecycle,
so Aggressive terminal SELL events cannot mutate Conservative recovery-cycle
state.

Provider identity defaults are composition configuration, not Harvester domain
policy. Legacy single-Binance identity resolution lives under
`src/bootstrap/providers`; domain modules consume the resolved provider
identity without embedding Binance defaults.

Recovered-account reconciliation delegates exact order commitment,
exchange open-order inspection, and locked-balance validation to
`src/domain/recovery/recovered-order-audit.js`. Account snapshot parity,
Portfolio deltas, commission-asset identity, and historical third-asset
commission valuation are owned by
`src/domain/recovery/recovered-account-balance-audit.js`. Shared exact decimal
validation and aggregation live in
`src/domain/recovery/recovered-audit-decimals.js`. The use case retains recovery
orchestration, preflight validation, and result assembly. The domain services
preserve exact decimal-string accounting and durable baseline ordering.

## In-process Conservative trading engine

`makeConservativeTradingEngine` receives a broker-independent strategy policy
from bootstrap and connects its decisions to the validated order-submission
use case. The policy supplies pure decision evaluation and trailing-BUY
repricing calculations; the engine does not import strategy calculators.
`createPortfolioWorkflow` remains the owner of Portfolio and RecoveryLedger
accounting and supplies explicit callbacks.

The engine remains the serialized Conservative application boundary. Its
transition queue coordinates the order registry, latest market prices/books,
BUY reference prices, processed-fill identities and execution totals, durable
pause/recovery markers, deferred evaluations, volatility state, operator
pause/resume, broker order lifecycle and shutdown-facing order operations. The
extracted `reconcile-owned-orders.js` module is a callback-driven use case, not
a second runtime or transition queue; it receives engine-owned state and
callbacks and preserves the existing fail-closed reconciliation classifications.
The central final order-submission gate and serialized state application remain
engine-owned; the engine is not a domain policy and does not parse raw Binance
messages.

Market-price events are validated and handled inside that same serialized
transition. A stale event is skipped before it can replace the latest accepted
price or trigger strategy evaluation. A fresh event updates the per-market
price/event state, then either enters the existing trailing-BUY replacement
path or evaluates the latest strategy state. The public engine entry point
refreshes enabled volatility protection before enqueueing this transition; the
handler does not create another queue or directly call broker APIs; it
continues to delegate trailing replacement to the existing workflow and does
not mutate Portfolio/RecoveryLedger accounting.

P3 has introduced four cohesive use-case boundaries on the current branch:

- `makeCollectOwnedOrderSnapshots` in
  `src/use-cases/collect-owned-order-snapshots.js` performs read-only REST
  evidence collection for registered orders: account-wide open-order reads per
  affected symbol, canonical order-history identity checks, complete paginated
  fill-history retrieval, and parity checks against Journal fill evidence supplied in the engine's initial state.
  It returns validated snapshots and does not mutate the order registry or accounting. `reconcile-owned-orders.js` owns pending-order acknowledgement lookup and identity validation, broker-order-ID attachment, REST snapshot parity, and snapshot application. The engine supplies its existing serialized transition, fill-accounting, and pause callbacks, so all registry and accounting mutations remain inside the same transition queue.
- `makeVolatilityProtectionWorkflow` in
  `src/use-cases/volatility-protection-workflow.js` owns per-market volatility
  snapshot deduplication, protection-state transitions, cancellation retry
  timing, and recovery-triggered reevaluation. It receives the engine's
  serialized transition, owned-BUY cancellation, and latest-evaluation
  callbacks. The central order gate still reads the protection state and
  prevents disallowed submissions.
- `makeOrderEventWorkflow` in
  `src/use-cases/order-event-workflow.js` coordinates normalized user-data
  order events, external-order ownership policy, execution-fill application,
  terminal order handling and recovery-cycle transitions. It receives the
  engine's serialization, accounting, cancellation and strategy callbacks;
  Portfolio/RecoveryLedger mutation remains owned by
  `createPortfolioWorkflow`.
- `makeReconcileTerminalOrderFills` in
  `src/use-cases/reconcile-terminal-order-fills.js` reads canonical REST fill
  history, unions it with already-processed and current stream fills, validates
  order identity and duplicate facts, proves cumulative executed-quantity and
  terminal-status parity, then delegates each fill to the order-event
  workflow's existing accounting transition. It owns no Portfolio/RecoveryLedger
  state and does not bypass the engine's durable fill barriers.

- `createMarketPriceTransitionHandler` in
  `src/use-cases/create-market-price-transition-handler.js` composes three
  explicit local stages: `prepareMarketPriceTransition` validates normalized
  price and subscription identity, allocates the diagnostic event ID and logs
  the received market context; `acceptFreshMarketPriceTransition` applies the
  freshness gate, returns the existing terminal stale-price skip, or commits
  the accepted event ID and immutable price; and
  `dispatchAcceptedMarketPriceTransition` applies the existing readiness,
  strategy-pause, active-BUY, trailing-setting and operator-pause gates before
  delegating to trailing replacement or latest-strategy evaluation. The stages
  exchange an explicit local transition context and terminal acceptance result;
  this is ordinary application composition, not a reusable pipeline framework.
  The engine composes the handler with its own state and callbacks and invokes
  it only through the existing serialized transition queue; volatility refresh
  and the public engine API remain in the engine. The handler does not own a
  queue, broker I/O, lifecycle-event publication or Portfolio/RecoveryLedger
  accounting.

The engine was reduced from 3,335 lines at the verified pre-P3 `develop`
baseline to 2,266 lines by the incremental extraction merged in [PR #1075](https://github.com/45s/coinzilla/pull/1075). This is not a completed
lifecycle redesign. Strategy evaluation/commitment allocation, execution
totals and recovery markers, owned-order cancellation/replacement, and the
central submission gate remain coordinated by the engine. The engine still
owns the serialized state transition queue; the extracted workflows do not
create a second concurrency boundary. See the [Harvester roadmap](../../ROADMAP.md)
and the merged [P3 implementation PR #1075](https://github.com/45s/coinzilla/pull/1075).

Only order updates resolved to a registered order by its market-scoped broker
order ID may mutate the order registry or accounting after acknowledgement.
The client ID is used for pending-order correlation and as an integrity check;
when both IDs resolve to registered records, they must identify the same order. TRADE events must contain a canonical
Fill and pass the durable execution-fact barrier before Portfolio/RecoveryLedger
state is committed. A partial fill updates actual accounting but does not
advance the strategy; the engine waits for the order's terminal state.
Unmatched reports are classified using explicit current-process client-ID membership recorded by the submission use case, never by parsing the ID. Prior-session and manual/external reports follow the configured external-order policy (diagnostic-only under the default `ignore` policy); an unmatched ID recorded by the current process remains fail-closed. A fully
filled order triggers immediate strategy reevaluation from the latest known
price.

## Conservative recovery SELL replacement

When a BUY order becomes fully filled while a recovery SELL is still active,
the engine cancels the old SELL before planning a replacement. It requires a
canonical terminal cancellation acknowledgement, then queries the broker's
canonical fills for that exact order. Every returned fill is identity-checked
and applied through the idempotent Portfolio/RecoveryLedger accounting use
case. The sum of reconciled fill quantities must equal the canceled order's
cumulative executed quantity before the strategy is allowed to continue.

If cancellation is unconfirmed, fill history is unavailable or incomplete,
the order actually filled during cancellation, or any fill does not match the
registered order, the pair pauses. No replacement SELL is submitted from
unreconciled quantities. This covers the ordinary cancel/replace path without
claiming durable restart or stream-recovery reconciliation.

During graceful shutdown, BUY fills do not invoke the ordinary strategy
evaluator. The event workflow records a per-market recovery-replan request. The
Conservative participant keeps user-data intake alive while it cancels owned
BUYs and reconciles pending identities, cancellation outcomes, racing fills and
actual commissions. It then recalculates and verifies recovery SELL coverage
from the resulting Position and RecoveryLedger. The final owned SELL is compared
with the policy plan using authoritative `Position.spent` (accumulated BUY
cost, including actual commissions) and `RecoveryLedger.netSellProceeds`
(confirmed net SELL proceeds), plus retained quantity, minimum profit and
existing owned SELL commitments. The legacy `RecoveryLedger.buyCost` mirror is
checked for consistency with `Position.spent`, but is never used to calculate
the recovery plan. A stale SELL is canceled and its terminal fills reconciled
before a SELL-only replacement is submitted. If the pair is paused, market data
is stale, cancellation/submission is unresolved, or the replacement cannot be
verified, the final coverage audit fails and CLOSING cannot report COMPLETE.
The application coordinator stops user-data intake only after every strategy
participant is safe, then drains accepted events. Any late evidence invalidates
the affected market's safety marker and triggers reconciliation and recovery
SELL replanning before the shared shutdown barrier can pass. External/manual
orders remain unowned and untouched; their presence alone does not block
shutdown safety. Actual unowned executions or unresolved account-wide
ownership/balance discrepancies remain fail-closed.
`EXTERNAL_ORDERS_POLICIES.IGNORE` is preserved.

## Trailing BUY lifecycle

The engine tracks whether the pair is in a trailing phase. A newly initialized
pair may trail its standing BUY upward while its active Position quantity is
zero. A BUY that has fully filled turns trailing off; the next standing BUY is
fixed while active strategy inventory exists. A profitable recovery SELL may
turn the trailing phase back on, including for a next BUY that was already
resting, but the engine still suppresses trailing repricing until the actual
Portfolio Position has zero active `baseQuantity.amount`. Retained
`freeBaseQuantity` does not count as active inventory and does not prevent
trailing from becoming eligible once active quantity reaches zero.

A trailing adjustment occurs only after the last traded price rises by at
least one full percentage step from the reference used for the current BUY.
The engine cancels the old BUY, queries canonical fills, and verifies the final
cumulative execution quantity. If any quantity filled during cancellation,
the fills are accounted and the pair pauses; it never submits a replacement
from uncertain inventory. A clean zero-fill cancellation is followed by a
new BUY below the current last trade, rounded down to the exchange tick.

## Operational event journal

**Current status:** Harvester composes one `@coinzilla/event-bus` instance in `src/index.js`, defines stable lifecycle names and DTO mappings, and composes `@coinzilla/journal` through `src/journal/infrastructure/prepare-optional-journal.js`. Process, configuration, broker connection, subscription, and selected user-data stream recovery lifecycle events are published from application/bootstrap boundaries. Step 5a adds actionable Conservative decisions and order submission request/acknowledgement/failure events from the application engine boundary. Journal initialization is awaited for broker-connected startup and the mandatory durable PREFLIGHT account audit. Ordinary event delivery remains asynchronous, while order-submission and cancellation intent events are durably flushed immediately before their broker writes. Coordinated shutdown draining remains Step 7.

Harvester may add an application-level EventBus and an optional Journal subscriber independently of trading progress. The first use case is ordinary operational visibility: configuration validated, application started/stopped, and broker connected/disconnected. This works without enabling trading and does not require TESTNET orders or fills. Composition belongs to the process/bootstrap boundary. The domain and strategy policies must remain independent of both packages. The broker adapter continues to normalize exchange messages; application workflows publish Harvester-owned, plain-object facts at meaningful lifecycle boundaries.

The Journal is not trading-state authority and ordinary event delivery remains asynchronous. Two narrow durability barriers are required before exchange side effects: each order-submission intent and each cancellation intent must be durably flushed before the corresponding broker call. Broker-connected startup also requires a durable PREFLIGHT account audit.

- Journal readiness and the PREFLIGHT audit gate broker-connected startup before market subscriptions or trading-engine activation.
- Strategy evaluation, market-price handling, fill accounting, and the serialized user-data queue must never await Journal I/O, flush, or close.
- Immediately before broker placement/cancellation, publish the allowlisted intent event and await a successful durable flush. If it fails, do not perform the exchange write and pause the pair.
- Ordinary event publication remains best-effort. A synchronous EventBus publication exception or failed result must be contained and reported without escaping into unrelated trading workflows.
- EventBus subscriber delivery and ordinary Journal writes remain asynchronous. A successful publish means accepted for in-memory delivery, not durably persisted; only the explicit barriers above establish durability.
- Conservative evaluation is composed from ordered gates, decision preparation, dust completion, portfolio allocation, preflight validation and submission-result handling. Submission gating is composed from separate state, volatility, and market-book checks; the extraction preserves the existing gate order and fail-closed outcomes. Shutdown orchestration is delegated to a lifecycle helper that retains stop-promise idempotency, operator-control cleanup, runtime drain and the durable process-stop boundary. Structured phase records use a monotonic clock and shared runtime-session correlation ID. They expose phase/status, elapsed time from shutdown request, phase duration and a bounded failure reason; the CLOSING Journal durability barrier is timed separately. The historical 2026-11-13 delay of 128.047 seconds remains unexplained because the raw evidence artifacts are not stored in the repository; do not infer a cause from the summary report.
- Only selected strategy decisions and meaningful order/execution/state transitions should be published. Do not publish every market-price update.
- Publish small serializable DTOs with stable order/fill identifiers and exact decimal strings. Do not pass domain class instances, SDK objects, raw exchange payloads, credentials, or whole account snapshots.
- Conservative shutdown follows the strategy-participant protocol in [Journal Operations](./../journal/journal-operations.md#strategy-owned-normal-shutdown) and the [canonical specification](./../strategies/conservative/conservative-domain-specification.md#10-conservative-graceful-shutdown--protect-trading-before-stopping-services): activate strategy BUY gates first; keep market-price/user-data intake, operator control and Binance connectivity available while orders and recovery SELL coverage are reconciled; route accepted price updates through recovery-only evaluation while BUY paths remain blocked; stop shared services only after every participant is safe. Recovery SELL coverage is bound to the accepted market-price event ID captured in its serialized audit and rechecked before the safety marker is published; a later accepted price rejects the old proof. Every re-proof performs a fresh authoritative coverage audit, and stale final coverage waits for a new accepted event before repeating the audit within the bounded two-pass participant loop.
- Document possible capture gaps before Journal becomes ready, after capacity/write failures, and on abrupt process or machine termination. Do not claim exactly-once delivery or unconditional durability.

Package composition, event publication, and shutdown ordering are defined by Harvester's own architecture and application contracts. Broker-connected startup intentionally fails closed when Journal readiness or the durable PREFLIGHT audit is unavailable; order and cancellation intents likewise require a durable pre-write barrier.

### Initial lifecycle event contract

The application-owned event names are exported from `src/application/events/event-names.js`: `harvester.process_started`, `harvester.started`, `harvester.startup_failed`, `harvester.stopped`, `config.validated`, `broker.connected`, `broker.connection_failed`, `broker.disconnected`, `broker.status_changed`, `broker.subscription_established`, and `broker.subscription_failed`. `HARVESTER_EVENT_SOURCE` is `harvester`.

`harvester.process_started` records the original process-entry timestamp, package version, build source, PID, and runtime-session ID. It is separate from `harvester.started`, which is emitted only after runtime startup succeeds. The process identity is captured once and attached to shared Logger context before startup diagnostics; DEBUG/TRACE file transports retain it separately from log data. Process-start Journal publication waits for Journal subscription readiness but remains best-effort and introduces no new durability barrier; broker-connected startup can include the admitted event in its existing PREFLIGHT flush. Configuration-only/no-broker startup does not wait for optional Journal setup. Startup-failure and shutdown paths do not separately await the process-start publication promise; the existing Journal close lifecycle remains unchanged and may wait for Journal readiness. If the process exits before the Journal subscriber becomes ready, the Journal event is not guaranteed, while DEBUG/TRACE logs retain the process identity. If readiness is delayed, Journal append order may place the process event after `harvester.started`, while the payload retains the original process-entry timestamp.

`src/application/events/lifecycle-event-dtos.js` maps explicit application facts into small allowlisted `toResult({ data })` DTOs. Startup/configuration DTOs contain the broker identifier, current strategy mode, enabled market symbols, and trading-enabled flag as applicable; they never copy the full application config, credentials, or account snapshot. Failure DTOs contain a bounded error name/message only: stack and cause are omitted, and common labelled secret/token/authorization values and URL credentials are redacted. These mappings are published from the process and bootstrap lifecycle boundaries. `broker.status_changed` is limited to meaningful user-data transitions exposed by the broker callback; unchanged `recovered` reminders are published once per application recovery generation, while every reminder still reaches the recovery coordinator as a retry trigger. `recovered` means the remote stream is restored but does not prove Harvester account/order reconciliation. Journal persistence remains best-effort and can miss events published before its asynchronous subscription is active. No financial decimal values are part of these initial lifecycle DTOs; future financial event contracts must preserve canonical decimal strings.

The implementation is deliberately split into independently testable PRs and has no TESTNET prerequisite. Follow the [Journal Integration Roadmap](./../archive/plans/journal-integration-roadmap.md) and [AI implementation task](./../archive/task-records/AI_TASK_JOURNAL_INTEGRATION.md). Do not implement replay, durable trading-state recovery, an outbox, or a database as part of the initial operational journaling work.

### Strategy decision and order submission events

The Step 5a contract adds `strategy.decision`, `order.submission_requested`,
`order.submitted`, and `order.submission_failed`. Only actionable decisions
are published, after available-balance filtering; repeated NO_ACTION evaluations
are omitted. The decision DTO contains the strategy, market symbol, reference
price, and allowlisted order intents.

The order-request event is published after the local PENDING canonical order
has been registered and durably flushed immediately before broker I/O. If a
local submission gate closes after that request is durable but before the
broker call, Harvester publishes `order.submission_deferred` best-effort with
the original client order ID, exact order facts and a bounded uppercase
reason such as `MARKET_BOOK_STALE`. This is a terminal investigation marker,
not another Journal durability barrier: the mandatory request flush remains
the only blocking Journal operation in the submission path. Journal
publication failure is reported as an evidence gap and does not block market
processing or change the known local fact that broker I/O was not attempted.
When present, Journal recovery retains the event in `deferredSubmissions`
and does not restore it as an exchange order or reservation. If the event is
missing, the durable request remains conservatively unresolved in offline
projection and still requires reconciliation. The deferral is distinct from
`order.submission_failed`: REJECTED/UNKNOWN continue to describe broker
outcomes.

The submitted event is published only after the broker returns a canonical
acknowledgement with the matching client order ID and the local order registry
accepts it. Rejected or unknown outcomes include only safe identifiers plus a
sanitized error name/message. The current broker result contract reports failed
results as `REJECTED_OR_UNKNOWN`; transport exceptions and
acknowledgement-registration failures are `UNKNOWN`. Do not claim a
definitive exchange rejection unless the broker port later exposes that
distinction. Price and quantity remain exact decimal strings.

For `order.submitted`, `order.updated`, `order.cancelled`, and
`order.cancel_failed`, the publisher resolves ownership from the current
OrderRegistry entry by market-scoped broker-order ID after acknowledgement,
with client-order ID retained for pending correlation and consistency checks. When present, the DTO carries only the registered strategy ID, Position ID,
purpose, and optional cycle ID. An absent or mismatched ownership record is
omitted; ownership is never inferred from the symbol, current configuration,
timestamp, or client-ID shape. This enriches the non-authoritative Journal and
history projections only; it does not change order execution or accounting.

Strategy-decision, acknowledgement/failure diagnostics, pause and trailing BUY
cancellation telemetry remain best-effort; they do not replace the durable
request/deferral barriers. Pair pause and trailing BUY cancellation events are
Step 5b; recovery SELL cancellation is Step 5c. Execution and accounting facts
remain Step 6.

### Strategy pause and order cancellation events

Step 5b adds `strategy.paused`, `order.cancelled`, and
`order.cancel_failed`. A pause event is emitted only when a market first enters
the paused set; repeated causes do not create duplicate transition events.
The current engine has no pair-resume operation, so no resume event or new
resume behavior is introduced.

Trailing BUY cancellation success is published only after a canonical
cancellation result has been accepted by the local order registry. Cancellation
failure events contain stable order identifiers, a bounded outcome
classification, and sanitized error details. A confirmed cancellation is still
recorded even if subsequent fill reconciliation fails; that later failure
remains represented by the existing pause/error behavior. Recovery SELL cancellation events are implemented separately in Step 5c, after the first pause and trailing BUY cancellation milestone. Lifecycle publication is non-durable and does not wait for subscriber delivery or Journal persistence. The strategy-paused EventBus call is awaited before owned-BUY cancellation begins solely to preserve the safety ordering; it is not a Journal durability barrier.

A Conservative strategy-originated pause is a separate trigger from the operator market Pause contract in ADR-0006. It activates and retains the process-local market gate, persists the pause fact when Operational State is configured, and awaits EventBus acceptance of the first `strategy.paused` event before calling the existing current-process-owned BUY cancellation and fill-reconciliation transition. A failed pause fact/event prevents broker cancellation at the safety boundary (recording `NOT_SENT`); unresolved owned BUYs retain the gate, emit the incomplete-pause blocker where the Operational State Store is configured, and appear in the operator market snapshot. Legacy Position Reducer evaluation and only purpose-tagged `RECOVERY_SELL` submissions remain eligible; all other BUY/SELL purposes stay blocked by the safety gate. See [ADR-0008](decisions/0008-strategy-safety-pause-cancels-owned-buys.md) and the [canonical Conservative specification](../strategies/conservative/conservative-domain-specification.md#strategy-originated-safety-pause-and-owned-buy-cancellation).

### Recovery SELL cancellation events

Step 5c publishes the same `order.cancelled` and `order.cancel_failed`
contracts for recovery SELL cancellation. Success is emitted only after the
canonical broker response has been accepted by the local order registry.
Unknown order state, unconfirmed cancellation, unregistered order, and a
non-CANCELED broker response are represented as safe failure outcomes.

The existing recovery SELL fill reconciliation remains authoritative and runs
unchanged after the cancellation response. Event publication does not wait for
Journal delivery and cannot alter accounting or pause behavior.

### Applied execution events

Step 6a adds `execution.fill_applied`. The event is published only after the
existing serialized accounting workflow succeeds and reports `applied: true`,
which means both immutable Portfolio and RecoveryLedger projections have
already been committed by the composition boundary. Duplicate/idempotent Fill
deliveries do not emit a second applied event.

The DTO contains only stable fill/order identifiers, market symbol, side,
exact decimal price and quantity values, liquidity role, optional execution
time, and commission status. It does not contain raw exchange messages,
commission objects, account snapshots, credentials, or mutable domain values.
Event publication is best-effort and is not awaited by the user-data queue.
Invalid/unowned execution and accounting-failure diagnostics remain Step 6b.

### Duplicate Fill and recovery completion events

Step 6c adds `execution.duplicate_fill` only when the accounting workflow
explicitly reports `duplicate: true`; it does not re-apply or re-publish a
duplicate as a newly applied Fill. It also adds `recovery.cycle_completed`
only after the existing recovery completion workflow reports `eligible: true`
and returns after committing the Portfolio free-quantity allocation and
RecoveryLedger cycle reset.

The recovery event contains only the market identifier, allocated free
quantity, and realized net profit. It does not expose the full ledger or
account snapshot. Both events are best-effort and are not awaited by trading
or user-data workflows.

### Recovery-cycle completion entry points and evidence

Recovery completion has three application entry paths, all of which must preserve the same terminal SELL identity:

1. The normal user-data execution-report path in `src/use-cases/order-event-workflow.js` forwards the reconciled canonical order after its terminal SELL fill has been applied.
2. The cancellation/reconciliation race path in `src/strategies/coin-grabber/conservative/use-cases/trading-engine.js` forwards the broker-reconciled order when a cancellation query discovers that the SELL actually filled.
3. The exchange-constrained dust path forwards the terminal SELL previously retained for that market; a dust disposition alone is not proof that the sell-through completed.

All three converge on `createPortfolioWorkflow.completeRecoveryCycle`. The pure `assertTerminalRecoverySellOrder` guard requires a canonical `CanonicalOrder`, SELL side, FILLED status, broker identity, exact executed/original quantity equality, and the active market identity. The workflow shares its accounting queue with durable fill updates, waits for earlier accepted fills, persists the completion/not-completed fact, and only then commits the staged Portfolio and RecoveryLedger projections. Missing or inconsistent terminal evidence fails closed; it never authorizes a reset.

## In-process engine transition serialization

The Conservative engine serializes its public market-price, user-data, and explicit evaluation entry points through one in-process promise tail. Each transition holds the turn across strategy evaluation, pending-order registration, broker submission and acknowledgement, cancellation, fill-history reconciliation, and accounting callbacks. Internal workflow steps call their already-held transition functions directly; they must not enqueue themselves again. A rejected transition is isolated from the tail so later events can still run. This is process-local ordering only: it is not a cross-process lock, durable queue, exactly-once delivery guarantee, or restart-recovery mechanism.

## In-memory WebSocket API/stream order reconciliation

After the broker reports that its recovered user-data stream has completed
stream-level reconciliation, bootstrap keeps the trading gate closed and
starts WebSocket API request/response reads without blocking normal stream-event processing. Before the
broker snapshot is applied, bootstrap drains user-data events received during
the reads; the engine then validates and applies the snapshot in its serialized
transition queue. The trading gate is reopened only after both steps succeed.

During application recovery, the account-balance and account-wide open-orders audits are separate durability barriers. After the account snapshot is durably published, bootstrap revalidates the recovery generation and accounting state, drains queued user-data events, and compares the event sequence before it starts the open-orders audit. If the generation was superseded or an event changed the snapshot boundary, the open-orders audit is skipped and the snapshot window is retried. After the open-orders audit flush, bootstrap revalidates the generation and accounting state before draining more queued events; a superseded task does not drain under an obsolete generation. The final drain and stable event-sequence check must then succeed before broker acknowledgement.

Immediately after the asynchronous owned-order WebSocket API/stream reconciliation returns, bootstrap revalidates the recovery generation and accounting state before certifying canonical ownership. A superseded generation or accounting failure must not set the ownership-reconciled flag and must not proceed to account or open-orders audits.

The Conservative engine reconciles only orders already present in its
in-memory `OrderRegistry`. For each owned symbol it reads `getOpenOrders()`;
for each acknowledged owned order it reads exactly one matching
`getCanonicalOrderHistory()` record and the order's canonical `getFills()`.
Unknown/manual open orders are ignored and never registered or accounted.
A pending order without an exchange-assigned broker ID, a missing or
conflicting order-history record, an invalid open-order response, or a fill
quantity that does not equal the order's cumulative executed quantity keeps
the affected market paused and the application trading gate closed.

WebSocket API fill-history responses are validated as a complete set before any are applied, deduplicated
by stable `Fill.id` (market plus exchange trade ID), and ordered by execution
time with trade ID as a deterministic fallback. The history-response execution quantity
must match the canonical order's cumulative executed quantity, must not lag the
latest stream-updated order quantity, and must contain every execution ID
already processed from the stream. Each recovered execution is then passed
through the existing serialized user-data transition and paired
Portfolio/RecoveryLedger accounting workflow; there is no second accounting
path. Intermediate cumulative quantities are represented as partial order
updates, and the final recovered fill carries the authoritative terminal
status. A later overlapping stream event therefore reaches the same
idempotent accounting path and cannot account the execution twice.

This is deliberately process-local reconciliation. It does not restore orders
or accounting after a process restart, replay startup history, reconcile
balances or external inventory, or adopt manual orders. It also does not claim
durable exactly-once delivery. If broker request/response state is incomplete or inconsistent,
trading remains paused rather than guessing.

## Cancellation preconditions

Harvester validates cancellation eligibility before invoking the broker: only acknowledged OPEN and PARTIALLY_FILLED orders with a broker identifier are cancellable. PENDING, UNKNOWN, and terminal orders fail closed and pause the affected market where appropriate. The Binance adapter repeats the lifecycle check for order-shaped requests and normalizes every Binance order ID with the shared broker-package normalizeBinanceId utility before calling the exchange client. Raw ID-only adapter requests still receive identifier validation, but they do not carry enough lifecycle context for application-state eligibility checks.

Market-price subscription setup now awaits an already-received WebSocket Streams tick before deciding whether a Binance WebSocket API `ticker.price` request/response seed is needed; it does not issue that request when the stream price is fresh. Recovery-mode classification is passed consistently to both the trading engine and observer. Broker/shutdown fixtures and the PREFLIGHT cleanup regression test were corrected after the first exact-head CI run.

## Bootstrap composition and safety-halt workflow

`bootstrap/start-harvester.js` is the process composition root. It resolves
configuration, constructs domain/application state, connects adapters, wires
user-data and market-data handlers, establishes startup gates, and exposes the
runtime stop operation. It delegates account snapshots, market metadata,
subscription setup, user-data event/status/recovery handling, and shutdown
sequencing to focused bootstrap modules.

The account-integrity safety halt is an application workflow in
`src/use-cases/create-account-integrity-safety-halt.js`. When an unsafe
execution or accounting failure is observed, it reconciles broker-owned order
identities using `reconcileOwnedOrders({ recoveryMode: true })` before asking
the trading engine to cancel only strategy-owned BUYs. Recovery mode applies
canonical order and fill facts while suppressing strategy-driven recovery SELL
cancellation/replacement; it does not skip ownership or fill reconciliation.
The explicit `cancelOwnedBuyOrdersForSafetyHalt()` stage remains the only
exchange-mutation stage in this workflow. Concurrent triggers share one
in-flight task. Bootstrap supplies the live engine lookup, stopped-process
predicate, and logger; the use case does not depend on broker SDK or
process-global state.

The source-verified shutdown sequence, cancellation/fill-race handling,
paired CLOSING open-order/balance audits, resource cleanup, and process-lock retention are defined
in [Journal Operations — Normal shutdown](./../journal/journal-operations.md#strategy-owned-normal-shutdown).

## Runtime API and process boundary

`startHarvester()` returns a frozen application runtime handle with the validated application configuration, strategy mode, selected event publisher and application capabilities such as market-price processing, Portfolio/account access, readiness/status, subscriptions and `stop()`. It does not expose a separate partial Bitunix runtime. The runtime does **not** expose the raw trading broker port or a standalone `placeOrder()` function. Order placement must flow through the Conservative Trading Engine so strategy decisions, market rules, balance/commitment checks, order ownership and fill lifecycle cannot be bypassed by runtime callers.

The process entry point in `src/index.js` composes process identity/logging, EventBus, the optional notifier, the Journal service, the broker-wide and Journal-directory process locks, runtime startup, signal handling and coordinated shutdown. Broker-connected startup requires the durable PREFLIGHT account audit before market subscriptions proceed. Detailed event payloads, Journal durability, lock acquisition/release, failure handling and shutdown ordering are maintained in [Journal Operations](./../journal/journal-operations.md); do not duplicate those operational procedures here.

## Client order identity

Harvester generates an opaque 32-character hexadecimal `clientOrderId` for each submission. It is a broker-supported correlation value used before acknowledgement and, where the provider supports it, to find an accepted order when the placement acknowledgement is lost. It is not the permanent order identity, and its spelling never establishes ownership. Preflight validation uses a local-only placeholder and does not allocate a broker client ID.

Once the broker acknowledges the order, its native `brokerOrderId` is the canonical identity for subsequent order updates, cancellation, fill attribution, reconciliation and accounting. Scope it by provider instance/type, account and market because provider order IDs may be market-local. Retain `clientOrderId` as a correlation and integrity-check attribute; while an order is pending it is the provisional lookup key, but it must not compete with the broker ID after acknowledgement. If both identifiers are present, they must resolve to the same registered order.

Current-process ownership is explicit runtime metadata: the execution use case records the client IDs it generated and exposes a membership check to the order-event workflow. An unmatched event carrying one of those IDs remains fail-closed. An ID from a previous process or an external actor is not current-process ownership and follows the configured external-order policy. No ownership decision parses an `h-` prefix or another client-ID format.

A unique client ID is a correlation aid, **not** permission to retry an ambiguous submission. If the broker outcome is unknown, keep the order UNKNOWN, retain its commitment, pause the market and reconcile the original client ID when the provider supports that lookup; never blindly resubmit. This does not implement process-restart restoration or durable cross-process retry idempotency.

## Recovery failure classification and retry contract

Engine event-processing failures carry an explicit `failure` object with
`category`, `stage`, and `retryable`. The outer event handler does not infer
accounting corruption from a generic non-success result.

`REST_RECONCILIATION` is a retained legacy failure-category identifier. It does not describe an HTTP REST transport: the current Binance broker performs canonical order/fill reads through WebSocket API request/response RPC.

| Category | Meaning | Retry policy |
|---|---|---|
| `OWNERSHIP_INTEGRITY` | Unknown/mismatched order or Fill identity, or invalid ownership transition | Terminal process-lifetime accounting gate; never acknowledge recovery |
| `ACCOUNTING_INTEGRITY` | Fill/accounting projection failure, conflicting duplicate, or order/fill quantity parity failure | Terminal process-lifetime accounting gate; never acknowledge recovery |
| `ORDER_TRANSITION` | Cancellation/replacement transition failed after the owned order was matched | Keep readiness closed; require a fresh authoritative order/fill reconciliation |
| `REST_RECONCILIATION` | Canonical order/fill history or owned-order WebSocket API request/response read failed/incomplete | Keep readiness closed; retry only through a new single-flight recovery attempt |
| `DURABILITY` | Required order-intent Journal durability barrier failed | Keep readiness closed; retry only after a new attempt revalidates canonical state and durability |

An unclassified engine failure defaults to terminal
`ACCOUNTING_INTEGRITY`; missing metadata never becomes permission to retry.
Retryable failures set a generation-scoped marker. A recovery attempt that
observes a marker while draining queued events must stop before audit
acknowledgement. A later broker reminder may clear that marker only at the
start of a new single-flight attempt, which must repeat the complete canonical
order/fill reconciliation, queued-event drain, account/open-order snapshots,
and both durable audit flushes. The process-lifetime accounting latch is never
cleared by a transport reconnect or by reclassifying an error.

```mermaid
flowchart TD
    A[Owned user-data event] --> B[Conservative engine transition]
    B --> C{Typed failure}
    C -->|Ownership or accounting integrity| D[accountingFailed = true]
    C -->|Order, broker request/response, or durability retryable| E[requiresReconciliation = true]

A failure from an asynchronous recovery stage may update application failure
state only while the attempt's captured recovery generation is still current.
If a disconnect supersedes the attempt while a REST read or durable audit is
pending, a later rejection from that obsolete operation is logged with the
captured/current generations and original error, then discarded as stale. It
must not set the process-lifetime accounting latch, create a retry marker for
the current generation, publish subsequent recovery audits, or acknowledge
the broker. The current generation remains blocked and must complete its own
single-flight reconciliation and durable audit barriers before readiness can

    D --> F[Readiness closed; no broker acknowledgement]
    E --> G[Generation-scoped retryable failure marker]
    G --> H[Abort current recovery before acknowledgement]
    H --> I[Next recovered reminder starts a new single-flight attempt]
    I --> J[Canonical orders and fills; drain queued events]
    J --> K[Fresh account and open orders; durable RECOVERY audits]
    K --> L[Revalidate generation and event sequence]
    L --> M[Exact broker generation acknowledgement]
    M --> N[Matching global reconciled status]
    N --> O[Readiness may return]
```

## External order ownership and per-pair policy

Account-wide open-order audits always record every observed order and leave unmatched orders unowned and untouched. Every unmatched startup order is external to the current process, including orders whose client-order ID begins with Harvester's reserved `h-` prefix. Each pair may set `externalOrdersPolicy` to one of the named `EXTERNAL_ORDERS_POLICIES` values (`IGNORE` or `BLOCK`) from `src/domain/external-orders-policy.js`; the serialized values are `"ignore"` (default) and `"block"`. Under `"ignore"`, unmatched startup orders do not defer that pair. Under `"block"`, any unmatched startup order blocks evaluation and submission only for its own symbol. A newly observed unmatched manual execution report under `"block"` immediately installs a provisional guard for only that symbol and requests a fresh account-wide open-order snapshot. The event remains unowned and is not applied to Portfolio or RecoveryLedger; it does not close global user-data readiness. The provisional guard is replaced only after the complete snapshot has crossed the existing durable Journal barrier: an order still open in the snapshot remains a same-symbol blocker, while an empty/closed result releases the provisional guard. A failed read or durability barrier retains the provisional guard. The policy is checked during strategy evaluation and again at the final broker-submission boundary.

An unmatched execution report is classified using explicit current-process client-ID membership recorded by the submission use case, not by parsing the client ID. An unmatched ID generated by this process remains fail-closed; prior-process and external IDs follow the configured external-order policy. No prior-session/external execution is attributed to this process or applied to Portfolio/RecoveryLedger. Harvester never adopts, cancels, or modifies unmatched startup orders. This policy does not make process-restart recovery safe.

Manual trading can still change exchange free balances or inventory; Harvester uses authoritative free balances and may receive normal exchange insufficient-balance rejections. Such manual activity is not attributed to Harvester strategy PnL.

## Operator control

The single application-wide named `appConfig` export is composed from focused named-export modules. Strategy-level switches are isolated in `config/strategies/cg-coin-grabber.js`; its pair map is imported from the separate `apps/harvester/cg-coin-grabber.js` `tradingPairs` export. Inbound Telegram defaults are isolated as `OPERATOR_CONTROL_CONFIG` in `config/operator-control.js`; all modules are composed by `config/index.js`. Validation remains at the single application configuration boundary. Harvester configuration and domain modules use named exports only.

Harvester operator control is an application capability, not a domain entity, strategy policy, broker adapter or generic command bus. The Conservative engine owns the serialized market-scoped operator-pause state; application use cases authorize a trusted `trading-operator` actor and append `OPERATOR_MARKET_PAUSED` / `OPERATOR_MARKET_RESUMED` through the ADR-0001 Operational State Store port when a store is supplied. In the default Telegram-only setup with restart recovery disabled, no store is composed and the pause state is process-local. The first inbound transport is a private-chat Telegram Long Polling adapter with an explicit user-ID allowlist. The Command Center exposes `/start`, `/help`, `/status`, `/markets`, `/positions`, `/orders`, `/balances`, `/pause <SYMBOL>`, and `/resume <SYMBOL>`, plus authorized inline navigation/refresh and confirmation-gated inline market pause/resume controls. It is runtime-wired and enabled by default; bootstrap starts it after engine activation and before user-data subscription, and stops it before runtime shutdown. Read-only pages call application queries only. It never places, cancels, adopts or modifies exchange orders; a pause blocks new strategy BUYs and trailing-BUY replacements only, while resting BUYs may still fill and recovery SELLs/accounting continue. Pause state is process-lifetime and is not restored after restart. See [ADR-0002](./decisions/0002-transport-independent-operator-control.md), [ADR-0003](./decisions/0003-process-lifetime-operator-pause.md), the [operator-control contract](./../operator-control/README.md), and the [Command Center runbook](./../operations/telegram-command-center.md).

Harvester bootstrap composition delegates runtime state, candle-history setup, operator snapshots, user-data readiness, operational-state callbacks and shutdown stop orchestration to focused helpers. These helpers preserve the existing startup sequence, serialized user-data queue and durable process-stop boundary.

Operational-state callback construction is centralized and each callback retains the same durable record payload, deterministic transition ID and evidence digest.

User-data event transition handlers remain serialized through the workflow entry point; each extracted handler now owns a complete, independently testable status branch.

The bootstrap keeps the account snapshot manager behind an explicitly initialized mutable reference so runtime callbacks can access the same manager before and after trading-engine activation.

Account-scoped Portfolio and Legacy Position Reducer accounting composition is owned by `src/bootstrap/portfolio/create-harvester-portfolio-context.js`. It creates the provider-account runtime state, composes the CG Portfolio workflow and LPR accounting workflow over that same state, and exposes the runtime-facing Portfolio API; it does not own broker or service lifecycle. Bootstrap extraction retains the complete initialization order: broker connection, account snapshot manager creation, portfolio workflow setup, recovered-state construction, subscriptions, trading-engine activation and shutdown registration. The helpers replace only local composition, not lifecycle ordering.
Market-data provider identity defaults and immutable runtime metadata projection are owned by `src/bootstrap/runtime/market-data-provider-identities.js`; explicit multi-provider source identities remain mandatory and are never inferred from a generic broker callback.
Startup exchange-history synchronization is coordinated by `src/bootstrap/history/create-startup-exchange-history-synchronizer.js`; it applies the recovery-component and Binance-history eligibility gates, requires all relational history repositories, and logs incomplete coverage without blocking runtime startup.
The frozen public runtime handle and its read/write property descriptors are assembled by `src/bootstrap/runtime/create-harvester-runtime-result.js`; this module maps already-composed account, broker, user-data and market-data services without owning their lifecycle.
The optional local Trading History API startup path is isolated in `src/bootstrap/trading-history/start-optional-trading-history-api.js`; it is deliberately non-blocking, so API or ledger-persistence startup failures are logged and do not prevent Harvester trading startup.
Startup readiness report construction, diagnostic logging and stable readiness-blocked errors are owned by `src/bootstrap/readiness/startup-readiness-audit.js`; this boundary only projects existing runtime and market snapshots and does not grant trading authorization.
Process-level Telegram notification configuration is isolated in `src/bootstrap/notifications/configure-process-telegram-notifications.js`; missing or invalid optional credentials and notifier failures are contained without preventing trading startup.
Operational-state startup verification, durable process facts, account-safety restart gates and startup readiness callbacks are grouped in `src/bootstrap/operational-state/startup.js`; the bootstrap entry point consumes these helpers without owning their persistence rules.
Harvester configuration resolution, operator-control setup and startup-context composition are owned by `src/bootstrap/startup/create-harvester-startup-context.js`; the runtime composition entry point consumes the resulting validated startup context.

Transition and submission-gate helpers accept a single context object, keeping dependencies explicit while preserving the original serialized event and exchange-submission decisions.

The shutdown-recovery inventory, conservative evaluation stages and operational-state callback builders now use single context-object parameters. This keeps each use-case boundary explicit without changing transition order or submission policy.

The shutdown-recovery inventory, conservative evaluation stages and operational-state callback builders use single context-object parameters. This keeps each use-case boundary explicit without changing transition order or submission policy.

The ordinary TRADE startup regression fixture is split into market/config, broker-port, fill and assertion helpers. This is test-structure-only; the original startup, fill, accounting and shutdown assertions are retained.

Completed SELL recovery-cycle publication receives the same injected workflow dependencies as the completion audit, preserving durable lifecycle evidence and state cleanup.

## Strategy-owned shutdown coordination

The application layer coordinates shutdown across independently running strategies. It uses a small participant contract: strategyId, beginShutdown(), waitUntilSafe(), isSafeToShutdown(), and a safety snapshot. On SIGINT/SIGTERM, the coordinator calls every participant's beginShutdown() synchronously before awaiting any participant. The Conservative participant raises its BUY gate immediately, then queues deferred-evaluation cleanup behind already-running serialized engine transitions. Its waitUntilSafe() awaits that gate barrier before cancellation and reconciliation, so an in-flight evaluation cannot re-add deferred work after the shutdown clear. The coordinator waits for all participants and rechecks their current safety markers before shared cleanup.

A strategy participant owns its domain-specific shutdown policy and gate. Conservative owns its per-market Recovery SELL coverage proof and BUY/fill reconciliation. Enabled LPR markets register a separate LPR participant that proves each resting SELL against a refreshed LPR sell plan and its Position/cycle ownership. GC-aggressive retains its own strategy lifecycle and accounting path. The strategy-neutral shutdown application composes owner-scoped BUY cancellation and canonical order reconciliation through the shared owned-order registry. It does not run generic SELL cancellation or import strategy accounting, order ownership rules or recovery calculations.

Conservative markets are audited independently. An eligible Recovery SELL may remain OPEN or PARTIALLY_FILLED during process shutdown when its owning strategy has proved final quantity and net-proceeds coverage, including actual commissions. The shutdown BUY gate does not block eligible recovery-only SELL work; hard strategy safety pauses and ownership/coverage checks still apply. A Recovery SELL may be canceled only when it no longer covers the final plan, after canonical cancellation and fill reconciliation. The final cross-strategy registry barrier cancels registered owned BUYs, reconciles canonical order/fill state with `recoveryMode: true` (preventing ordinary strategy transitions during reconciliation), preserves strategy-approved resting SELLs, and re-proves every participant. Ownership-ambiguous orders and SELLs in PENDING/UNKNOWN or otherwise unverifiable states remain blockers. The complete safety sequence shares one 120-second deadline; expiry or failed reconciliation leaves shutdown incomplete. Late execution evidence invalidates prior safety proof. Shared services, operator control and broker connectivity remain available until the process-level barrier passes. External/manual orders remain untouched. See [ADR-0010](./decisions/0010-preserve-strategy-verified-resting-sells-on-shutdown.md); [ADR-0009](./decisions/0009-shutdown-requires-terminal-owned-orders.md) is superseded.

### Why this is not Express middleware

Express middleware is a request/response pipeline: one request passes through ordered handlers and usually proceeds to the next handler. Shutdown is not one request with a fixed linear path. Multiple strategies own independent safety policies, may reconcile external exchange state concurrently, and can have previously safe state invalidated by late events.

A middleware chain would blur strategy ownership and encourage a single generic shutdown policy. DDD application orchestration with strategy-owned participants is a better fit: the coordinator manages ordering and the shared-service barrier; each strategy's application/domain workflow proves its own safety. A small sequential pipeline can still be used for ordinary cleanup steps after all strategies are safe, but it must not decide trading safety.

## Provider-neutral ordinary trading-session history (#1327)

Ordinary trading-session history is an infrastructure-owned read-side projection. Harvester Domain and Application define the session model, lifecycle invariants, use cases, and narrow repository port; the persistence adapter implements that port through the public `@coinzilla/db` API. The database provider is composed at the infrastructure boundary. Domain, application, and strategy modules do not import SQLite, SQL, database drivers, provider-native results, or provider-native errors.

The first repository contract is deliberately limited to `create(record)`, `findById(runtimeSessionId)`, and `transition({ id, status, endedAt? })`. The collection is `harvester_trading_sessions`; its application schema version is `1`, and its record ID is the existing immutable process/session UUID. Identical duplicate creation returns the existing record. Reuse of the same identity with different immutable facts raises a Harvester integrity error. Lifecycle read/validate/update is atomic and preserves all immutable fields.

The infrastructure observer subscribes to existing `CONFIG_VALIDATED`, `STARTED`, `STARTUP_FAILED`, and successful `STOPPED` events. It serializes its own database queue but returns synchronously to EventBus publication. It therefore does not add a Journal acknowledgement, flush, or durability barrier. A failed history write is logged and isolated; it cannot block the trading loop or change Operational State Store acknowledgement.

This database is not the Operational State Store. ADR-0001 remains authoritative recovery evidence, the file store is unchanged, and restart restoration remains disabled. The history database is never used to restore runtime state. There is no fallback between the database and the file store.

The initial SQLite files are separated by explicit validated `TRADING_MODE`: `live` selects `data/production/harvester.db`, and `testnet` selects `data/testnet/harvester.db`. `NODE_ENV` never selects a trading environment. An optional absolute `HARVESTER_DATABASE_DIRECTORY` supplies only the common parent directory; Harvester validates distinct canonical environment directories and rejects overlapping or aliased database files.

See the [ordinary persistence contract](./../persistence/README.md) for the exact schema, lifecycle transition table, provider capabilities, path validation, failure handling, test evidence, and subsequent migration slices. The first implementation remains in progress until PR #1369 is merged and verified.

## Global account admission precedence

The shared order-admission sequence checks active account-scoped safety blockers before shutdown, strategy-pause, volatility, or market-specific exceptions. An account blocker prevents every strategy and every order side/purpose from reaching broker I/O. A market-scoped blocker remains local to its symbol, with the ADR-0008 Legacy Position Reducer SELL exception retained only for `STRATEGY_SAFETY_PAUSE_INCOMPLETE`.

Startup readiness performs the same account-blocker check after PREFLIGHT account/open-order capture and before trading activation. The final submission boundary re-reads blocker state immediately before broker I/O so a runtime STOP cannot be bypassed by an already-created engine or in-flight strategy evaluation.

### Coin Grabber Conservative application boundary

All Coin Grabber Conservative-specific application workflows and colocated tests live in `src/strategies/coin-grabber/conservative/use-cases/`. `trading-engine.js` composes them while preserving the public `makeConservativeTradingEngine()` facade and serialized transition boundary. Parent-level use cases remain strategy-neutral or shared across multiple strategy runtimes.

The Conservative operator market snapshot projection is owned by `src/strategies/coin-grabber/conservative/use-cases/create-operator-market-snapshots.js`; the engine supplies runtime dependencies and retains serialized execution.

Conservative operator pause/resume and BUY admission controls are composed by `src/strategies/coin-grabber/conservative/use-cases/create-operator-control-handlers.js`; durable control facts precede in-memory gate mutations and unresolved owned BUY cancellations keep the pause active.

Conservative order-submission lifecycle callbacks are owned by `src/strategies/coin-grabber/conservative/use-cases/create-order-submission-lifecycle.js`; the engine composes these callbacks into the shared strategy executor rather than implementing pending, acknowledgement, deferral and failure handling inline.

Owned Conservative BUY cancellation and terminal-fill reconciliation are implemented in `create-owned-buy-cancellation-workflow.js`; trailing BUY replacement decisions are implemented in `create-trailing-buy-replacement-workflow.js`. Both remain within the Coin Grabber Conservative strategy folder and preserve the serialized transition boundary. Market-price dispatch enters trailing-BUY replacement only when the market's runtime trailing-BUY flag is exactly `true`; both `false` and an absent flag follow normal strategy evaluation. Journal restoration marks only symbols whose completed-cycle/trailing sequence requires that replacement, so an absent symbol is not an implicit enablement.

The root-level `src/use-cases/conservative-trading-engine.js` remains a compatibility re-export only. HSR/DSR scenario evidence and test imports point directly to `src/strategies/coin-grabber/conservative/use-cases/`.

Conservative runtime state and execution accounting are owned by `create-engine-state.js` and `create-execution-fill-accounting.js` inside the strategy folder. The engine composes these factories instead of owning the state maps, sets and fill aggregation logic.

The strategy folder owns the implementation; both historical engine facade paths are tested re-exports. Conservative HSR scenario evidence and implementation paths reference the strategy folder directly. Runtime state initialization and execution fill accounting are separate strategy modules.
The root scenario catalog now links to the Conservative strategy-folder tests rather than the retired parent-level test paths.
Executable Conservative transition submission and engine-option validation are separately tested use cases within the strategy folder and have explicit critical behavior owners.

## Strategy-specific transition evaluation

The cross-strategy evaluator is composed by `src/bootstrap/create-latest-transition-evaluator.js` through the Aggressive public `index.js`. Aggressive, Conservative, and Legacy Position Reducer domain/use-case/bootstrap code is being consolidated under their respective `src/strategies/` bounded contexts. Canonical LPR implementation and error contracts use `legacy-position-reducer`; historical RS names remain only at persisted/scenario compatibility boundaries. The LPR journal replay adapter deliberately defers SELL restoration without persisted mixed-sell allocation evidence, and its direct tests cover the supported BUY-only replay path, strategy ownership, and cancellation-scope failure behavior. LPR domain and use-case tests import canonical error and STOP identifiers; historical strategy identifiers remain confined to explicit compatibility boundaries.

## Legacy Position Reducer accounting transaction boundary

`src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js` remains the single application coordinator for Legacy Position Reducer BUY-fill attribution and terminal mixed-SELL reconciliation. It owns the account-wide serialization queue and the atomic commit boundary for Portfolio/RecoveryLedger projections, SELL reservation changes, cycle transitions, and durable execution-fill reconciliation. Do not split these state-mutating steps into independently committing workflows.

Pure deterministic support calculations are strategy-local under `src/strategies/legacy-position-reducer/use-cases/helpers/`, with directly colocated tests:

- `calculate-terminal-mixed-sell-profitability.js` — commission-netted recovery/legacy proceeds and profitability evaluation.
- `buy-execution-calculations.js` — canonical BUY quantity validation, execution identity compatibility, and exact VWAP.
- `order-commitments.js` — SELL-plan validation, canonical fill totals, pending BUY commitment, and remaining legacy SELL reservation.
- `stage-terminal-mixed-sell-allocations.js` — deterministic per-fill mixed-SELL allocation staging against canonical order evidence.

These helpers do not perform broker I/O, persistence, event publication, or mutable state commits. The coordinator retains ordering, serialization, durable barriers, and failure atomicity. This extraction changes code ownership only; it does not redefine strategy policy, financial formulas, decimal precision, order identity, idempotency, UNKNOWN handling, STOP behavior, or reservation semantics.

Strategy-consumer migration: production scripts and tests now use the canonical shared application modules and public Conservative/LPR strategy entrypoints. Historical strategy identifiers remain only where persisted facts or scenario compatibility require them.

LPR transition failures use the canonical `LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES` contract. Historical RS wording is retained only inside stable persisted diagnostic strings where changing it would break evidence compatibility.

The offline evidence adapter maps commission entries with their original indices so canonical fact paths remain stable, while keeping helper and fill-construction functions within the strict ESLint function-length and parameter limits.

LPR submission-gate consumers must register `createLegacyPositionReducerSubmissionPolicy()` under the canonical LPR strategy identity and provide the Position/cycle ownership for every purpose-tagged order; a missing policy must fail closed before broker placement.

Order-event processing is a shared application orchestration boundary. Strategy-owned fill accounting and terminal-order reconciliation are supplied through public strategy adapters; the shared workflow owns only event validation, ordering, provider attribution, and result publication.

The root bootstrap supplies each public order-event adapter with the Conservative engine's canonical BUY/SELL execution-fill recorders. These recorders update per-order fill identity and quantity totals only after strategy accounting succeeds; the same recorder instances are retained by the engine for complete-order reconciliation. Adapter composition must pass these callbacks explicitly rather than relying on optional defaults.

Each strategy now exposes a public order-event adapter. Conservative owns its fill accounting and recovery-sell state cleanup; Aggressive owns grid BUY/SELL inventory allocation and terminal reconciliation; LPR owns staged mixed-SELL reconciliation and durable STOP behavior. Shared orchestration consumes only these adapter contracts.

Shared order-event orchestration now resolves an injected adapter from registered strategy ownership. Strategy-specific fill accounting, grid reconciliation, mixed-SELL staging, and STOP handling are no longer selected or implemented by the shared use-case.

`createHarvesterOrderEventContext` is the composition boundary for the three public order-event adapters. It binds strategy IDs to public entrypoints and passes only the resulting registry into the shared application workflow; the shared workflow does not import or inspect strategy implementations.

Direct tests now cover Conservative fill identity/state cleanup, Aggressive originating-lot allocation and terminal reconciliation, LPR SELL staging and STOP-on-failure, and the root bootstrap registry's canonical strategy mappings.

The shared order-event unit tests now use the same public strategy-adapter registry as production bootstrap, so Conservative, Aggressive and LPR fill paths are verified through the composition contract rather than private policy branches in the shared workflow. The Legacy Position Reducer BUY-accounting scenario harness likewise supplies the public LPR order-event adapter when exercising shared event orchestration directly; a raw accounting callback alone is not a strategy registration.

Both the Legacy Position Reducer scenario runtime and production simple-cycle executor now construct the same strategy-adapter registry used by Harvester bootstrap before invoking shared order-event orchestration.

An order-event adapter that has no terminal reconciliation policy returns a neutral skipped result; this preserves the shared workflow's existing contract for ordinary Conservative orders while keeping strategy policy inside the owning adapter.

Strict function-length and object-layout rules are preserved in the strategy order-event adapters by extracting terminal reconciliation and fill application helpers; the shared workflow likewise delegates adapter invocation through a bounded helper.

The strategy-owned adapter registry and fact-validator registry are both strict-lint compliant; all strategy-specific selection is composed only at root `src/bootstrap/`, not in `src/shared/` or shared application policy.

Adapter regression coverage includes fail-closed paths: failed Conservative accounting cannot advance fill identity or clear recovery state, and Aggressive SELL accounting cannot proceed without the originating-lot allocation capability.

The Conservative safety-pause integration suite retains explicit regression coverage for durable safety-blocker callback composition and non-recursive UNKNOWN BUY cancellation, alongside the LPR recovery-SELL admission boundary.

### Strategy-owned Conservative recovery and pause contracts

Conservative recovery-cycle SELL validation lives in `src/strategies/coin-grabber/conservative/domain/assert-terminal-recovery-sell-order.js`; recovery-cycle durable-fact validation lives in `src/strategies/coin-grabber/conservative/infrastructure/validate-recovery-cycle-facts.js`. Shared Operational State validation dispatches these strategy-owned facts through `create-harvester-strategy-fact-validators.js` instead of importing Conservative policy directly. The incomplete safety-pause error is owned by the Conservative use-case boundary. Shared portfolio balance context requires callers to provide an explicit strategy ID, which the Conservative evaluator supplies at composition.

### Conservative owned-BUY cancellation pause ownership

The Conservative owned-BUY cancellation workflow reconciles authoritative broker fill history before completing cancellation. When a caller owns the market safety-pause lifecycle, it passes `pauseOnFailure: false`; the cancellation workflow must return reconciliation failures without starting a nested pause. The outer cancellation coordinator retains the most specific failure reason and persists/publishes exactly one market pause after the cancellation sweep. Direct cancellation callers retain the default behavior; safety-pause callers disable nested finalization and leave the original safety-pause workflow as the sole owner. Unknown cancellation outcomes remain fail-closed and require authoritative reconciliation before another cancellation attempt.

## Strategy and market readiness observability — issue #2202

Operator readiness is a read-only projection of the actual runtime composition. `createHarvesterReadinessInputs()` supplies each enabled `executionRoute` and its market-intake/evaluation state to `createStrategyHealthReports()`. The operator report exposes every strategy and routed market, including event receipt count/time, evaluation count/duration/result, decision/action/reason, and explicit intent, authorization, submission, order and accounting states where those facts are available. It does not invent lifecycle facts when a stage has not been observed.

Market-local readiness and account-wide readiness are separate. Each market report includes the account-scope status and an `effectiveReadiness` that combines both scopes. A blocked account-wide open-order or safety audit therefore cannot be hidden by a market-local `READY` result. Per-market external-order policy remains market-scoped: `BLOCK` is shown as a market blocker and `IGNORE` remains an explicit warning.

Required Conservative engine snapshots are enumerated from the configured Conservative routes. A missing required snapshot becomes an explicit `MARKET_SNAPSHOT_UNAVAILABLE` market record instead of silently disappearing. LPR-only routes remain in the strategy report and do not acquire a false Conservative snapshot requirement.

The market-data handler records per-route event/evaluation evidence and emits INFO only when a strategy/market status or reason changes; detailed evaluations remain DEBUG. LPR skipped evaluations are preserved in the combined strategy result and carry the engine market-event identity and stable skip reason. These are diagnostic projections only: they do not alter strategy decisions, authorization, order sizing/pricing, broker submission, accounting, recovery or safety gates.

Startup order/trade history synchronization uses a provider/account/environment/symbol-scoped relational cursor with a durable reconciliation version. The production cursor adapter implements all five methods required by the synchronizer. An unreconciled cursor triggers the existing full-history reconciliation path; the version advances only after the order and trade pages complete. Migration 6 adds the version column with default zero. This closes the production adapter/validation mismatch that previously caused startup history synchronization to fail before market retrieval. Intermediate progress writes remain best-effort; final status and cursor durability are unchanged.

## Lifecycle event DTO ownership

The stable `application/events/lifecycle-event-dtos.js` module is a public compatibility facade only. Mapper implementations are grouped by event responsibility under `application/events/lifecycle-event-dtos/`: runtime lifecycle, strategy decision and recovery evidence, order lifecycle, execution evidence, recovery-cycle, account-audit, and market-evidence events. Shared validation, exact-decimal normalization, provider provenance and safe error mapping live in `validation-primitives.js`. Consumers continue importing the same named exports from the facade; event names, DTO shapes, validation, redaction and failure semantics are unchanged. Keep new mappers in the module that owns their event contract rather than expanding the facade or creating one mapper per file.

## Startup readiness report module ownership

The public `application/operator/create-harvester-readiness-report.js` remains the read-only report composition boundary. Its implementation is divided by responsibility: process/runtime checks, account preflight/open-order/safety/user-data checks, market stream checks, volatility checks, market readiness assembly, and report summary/facts. Shared readiness primitives contain immutable projection, timestamp, identity and check construction only. These modules consume existing snapshots and do not authorize trading, restore process state, perform broker I/O, or replace the existing user-data and market submission gates.

## Journal recovery projection ownership

The projection implementation lives in `application/journal-projection/`, where its event contracts, validation primitives and session/account/open-order/order/fill/recovery/safety handlers form a pure application service. `infrastructure/journal/project-harvester-journal-recovery.js` remains a compatibility facade for existing infrastructure callers. The application projection depends only on shared domain contracts and pure utilities; it performs no journal I/O. Event ordering, ownership validation, exact-decimal accounting, duplicate-fill handling and projection result semantics remain unchanged.

## Conservative shutdown responsibility boundaries

The Conservative shutdown participant remains the strategy-owned composition entry point. Its internal workflow is separated into stage execution/diagnostics, user-data draining, Journal durability flushing, recovery-sell reconciliation, recovery-sell coverage proof, and market-safety assessment. Shared shutdown limits are explicit. Dependencies flow toward these focused capabilities; the participant coordinates them without moving policy into shared strategy code or changing shutdown ordering, retry rules, cancellation behavior, durability barriers, or safety proofs.

## Account snapshot manager responsibility boundaries

The bootstrap account snapshot manager remains the lifecycle composition entry point. Balance snapshot acquisition/baselines, commission-asset baseline capture, account/open-order audit durability, open-order identity/classification, and open-order publication are separated into focused modules. The manager composes these capabilities while preserving the existing PREFLIGHT/RECOVERY/CLOSING audit barriers, exact account snapshot baselines, ownership classification, external-order observation and public manager contract.

## Strategy decision execution responsibility boundaries

The public `use-cases/execute-strategy-decision.js` remains the strategy-neutral application use-case entry point. Its implementation is separated into execution-context validation, durable submission outcome persistence, submission deferral, submission-intent preparation/registration, broker-outcome classification, and broker order placement. The use-case composes these responsibilities; strategy policy remains supplied through the execution context, and durable-intent-before-broker ordering, idempotency, ownership validation, failure classification and acknowledgement checks remain unchanged.

### Shared Recovery SELL cancellation ownership

The shared application coordinator owns cancellation ordering and lifecycle composition. Durable intent/broker cancellation lives in `src/shared/application/recovery-sell-cancellation-command.js`, while acknowledged cancellation application and terminal lifecycle completion live in `src/shared/application/recovery-sell-cancellation-application.js`. Canonical broker/client/market identity checks, UNKNOWN-order canonical lookup, and strategy-ownership eligibility are isolated in `src/shared/application/recovery-sell-canonical-order.js` and `src/shared/application/recovery-sell-stale-order-reconciliation.js`; strategy-specific authorization and terminal completion remain injected by the owning strategy. The extracted module does not own strategy policy or financial accounting.

### Operational State projection responsibilities

`project-harvester.js` is the public projection coordinator. Fact validation/state transitions live in `project-harvester-facts.js`; deterministic synthetic Journal record generation from projected sessions lives in `project-harvester-session-records.js`. Neither module restores trading state or bypasses exchange reconciliation.

### Harvester process shutdown responsibilities

`harvester-process-shutdown.js` coordinates runtime stop and the overall shutdown attempt. `harvester-shutdown-events.js` owns the final stopped-event prerequisite/publication contract; `harvester-shutdown-cleanup.js` owns post-stop delivery, observability and process-lock cleanup. All three preserve the existing ordered, fail-closed shutdown lifecycle.

### Legacy Position Reducer order submission responsibilities

`create-order-submitter.js` composes the LPR submission port. Durable submission intent, pending SELL reservation, unresolved outcomes and failure callbacks are owned by `submission-reservation.js`; action validation, broker execution, price-bound resolution and execution diagnostics are owned by `submission-execution.js`. Both remain strategy-local and do not move policy or accounting into shared application code.

### Strategy-owned Journal replay state

Journal application owns only the strategy-neutral replay envelope: canonical portfolio events, immutable domain restoration, event ordering, and the `strategyReplayState` capability map. Strategy-specific identity inference, replay metadata preparation, accounting accumulators, recovery ledgers, recovery-cycle validation, event interpretation, fully-filled SELL outcome tracking and pause classification, cancellation classification, order-restoration state and restored-state extensions are owned by the corresponding strategy use cases. The root `src/bootstrap/create-harvester-journal-replay-adapters.js` composition root wires those public capabilities and preserves explicit-identity and purpose-before-session-mode resolution precedence. Journal must not allocate, mutate, inspect, or name strategy-specific state and projection fields; strategy extensions are passed through opaquely.

## Provider-account bootstrap responsibilities

`src/bootstrap/providers/start-provider-accounts.js` is the stable composition entry point for configured provider-account startup. Provider route resolution, execution/market-data separation, required capability projection, and market-data broker lookup are owned by `provider-account-routing.js`. Aggregate runtime lifecycle, reverse-order shutdown, retryable stop progress, failed-start cleanup, and deferred market-data startup cleanup are owned by `provider-account-runtime-lifecycle.js`. Both modules remain in bootstrap because they compose injected provider runtimes and process resources; strategy/domain code does not select providers or own provider lifecycle. Direct unit tests protect these boundaries and the existing startup/shutdown contract.

### Legacy Position Reducer SELL repricing responsibilities

The public `create-sell-repricing-workflow.js` remains the BUY-fill/order-status composition boundary. `cancel-active-sell.js` owns Position/cycle-scoped cancellation reconciliation, deferred replacement handling, post-cancellation custody refresh, and replacement-intent release. `sell-target-preview.js` owns refreshed account/SELL-plan preview, exact remaining-quantity and price/type comparison, and the durable STOP barrier when no eligible replacement target exists. `handle-terminal-partial-buy.js` owns terminal partial-BUY classification and durable STOP acknowledgement before delegating confirmed inventory to the existing BUY-fill handler. The coordinator injects the order trace callback and BUY-fill continuation; no module introduces a second state queue or commit boundary. Direct colocated tests cover cancellation/refresh ordering, unchanged and ineligible targets, durable STOP failure, recovery deferral, and terminal partial-fill admission. All three modules remain within the LPR bounded context and preserve the existing public workflow exports and transition semantics.
