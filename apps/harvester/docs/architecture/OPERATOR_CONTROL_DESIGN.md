# Harvester operator control

> **Status: ACCEPTED IMPLEMENTATION CONTRACT; current runtime caveat below.** Architectural decisions are recorded in [ADR-0002](./decisions/0002-transport-independent-operator-control.md), the initial process-lifetime scope is clarified by [ADR-0003](./decisions/0003-process-lifetime-operator-pause.md), startup order ownership is defined by [ADR-0004](./decisions/0004-startup-open-orders-are-external.md), and the separate emergency BUY contract is defined by [ADR-0005](./decisions/0005-emergency-buy-pause.md). Telegram is enabled by default and requires an environment-backed allowlist and bot token. Since PR #1211, Telegram-only startup does not create or require an Operational State Store when restart recovery is disabled; in that default configuration pause/resume state is process-local. When a store is explicitly supplied, durable-before-apply remains required. Operator pause state is never restored after restart.

## Goal

Provide one Harvester-owned application capability that authorized operators can invoke through different transports. Telegram is the first inbound adapter. A future web/HTTP adapter must reuse the same application use cases; it must not implement a second trading-control workflow.

**Core rule: transports translate identity and syntax; the Harvester application owns authorization and behavior.**

## Current implementation baseline

- Outbound Telegram notifications remain in `notifications.telegram` and `@coinzilla/notifiers`.
- The Conservative engine exposes a serialized operator-pause boundary separate from safety pause state; the implementation and regression tests are in [PR #1045](https://github.com/45s/coinzilla/pull/1045).
- `src/application/operator/create-harvester-operator.js` composes explicit pause/resume use cases with actor-role authorization and an optional Operational State Store append port (ADR-0001 record contract).
- When the store is supplied, use cases pass its append callback into the engine transition; the engine changes in-memory state only after a confirmed durable commit. Without a store, the engine applies its process-local operator pause directly.
- The Telegram Command Center is a feature module under `src/infrastructure/telegram/operator/`. Its `index.js` exposes the public factory/parser, and `adapter.js` composes validation, transport, handlers, polling and lifecycle. The parent `telegram-operator-adapter.js` remains a compatibility re-export so existing bootstrap imports do not change. Effectful responsibilities (transport, polling, routing, callback/control execution and lifecycle) remain at the feature root; pure command/interaction mapping and formatting remain independently testable. These modules remain infrastructure-owned and do not introduce Telegram dependencies into application/domain layers. PR #1067 wires the adapter lifecycle into Harvester bootstrap; the current default is enabled.
- The Operational State Store adapter and integrity checks are composed for restart recovery when configured. Telegram-only control does not create or require the store; never create a second writer for an explicitly supplied store. **Restart restoration is out of scope:** the initial operator pause lasts only for the current process and is not replayed after restart. A prior process session is handled by the recovery workflow only when restart recovery is enabled.

## DDD ownership and source layout

`HarvesterOperator` is an application facade over explicit use cases. It is not a Domain Entity, aggregate, strategy, broker adapter, or generic command bus.

```text
apps/harvester/src/
  application/
    operator/
      authorize-operator-actor.js
      create-harvester-operator.js
    ports/
      store.port.js
  use-cases/
    operator-control/
      pause-market.js
      resume-market.js
      buy-controls.js
    errors/
      operator-buy-cancellation-incomplete-error.js
  infrastructure/
    telegram/
      telegram-operator-adapter.js       # backwards-compatible public re-export
      telegram-operator-keyboard.test.js # established targeted integration suite
      format-telegram-operator-response.test.js # established targeted formatter suite
      operator/
        index.js                          # public feature exports
        adapter.js                        # validation and dependency composition
        lifecycle.js                      # startup, command registration, stop and cancellation
        handlers.js                       # injected handler composition and diagnostics
        routing.js                        # authorized message/callback dispatch
        commands.js                       # command vocabulary and pure parsing
        interaction.js                    # identity normalization and authorization
        callbacks.js                      # confirmation, cancellation and navigation
        messages.js                       # authorized text-command dispatch
        keyboard.js                       # persistent/inline keyboard and help
        pages.js                          # read-only query execution and rendering
        controls.js                       # application control invocation and replies
        transport.js                      # Telegram Bot API and message transport
        updates.js                        # update processing, serial polling and retry
        diagnostics.js                    # safe correlated interaction diagnostics
        format-response.js                # operator snapshot formatting
        adapter.test.js                   # public adapter integration contracts
        commands.test.js
        interaction.test.js
        callbacks.test.js
        controls.test.js
        pages.test.js
        routing.test.js
        transport.test.js
        updates.test.js
        lifecycle.test.js
        diagnostics.test.js
  bootstrap/
    operator-control/
      prepare-telegram-operator-control.js # runtime lifecycle composition
```

The engine remains under `src/strategies/coin-grabber/conservative/use-cases/trading-engine.js` because it coordinates existing application workflows and serialized broker/market transitions. Domain strategy policies remain transport- and persistence-independent.

Do not create `packages/operator`, `packages/operators` or `packages/commands` now. Extract a shared package only after a second real application proves that actor, authorization, request/result and idempotency semantics are genuinely shared without Harvester trading dependencies.

## Telegram adapter test boundaries

The adapter contract is verified offline at two levels:

- Public-adapter integration tests preserve command dispatch, private-chat authorization, callback confirmation/replay, query/control routing, serial polling, retry behavior, startup and shutdown.
- Focused module tests exercise command parsing, Telegram identity/interaction normalization, callback confirmation consumption, application-control mapping, read-only page queries, Bot API transport semantics, update polling and lifecycle cancellation.
- Dedicated keyboard, diagnostics and response-formatting suites preserve the persistent/inline keyboard contract, safe correlated error reporting, and operator snapshot presentation.

These are offline characterization tests; this checkpoint changes no runtime behavior. Their source follows the repository's zero-warning ESLint rules without suppressions. All Telegram transport and application dependencies are injected or mocked. The tests do not call the live Telegram API, place exchange orders, or require TESTNET/LIVE credentials. Keep focused tests beside the operator feature modules and retain public-adapter integration coverage for cross-module behavior. The established keyboard and response-formatting targeted-test entry points remain at the parent Telegram path because Harvester's configured targeted-test list references those exact paths.

## Architecture flow

The application capability is shared by inbound adapters. Only the adapter changes when another transport is introduced.

```mermaid
flowchart TB
  subgraph IN["Inbound adapters"]
    TG["Telegram Long Polling"]
    HTTP["Future HTTP adapter"]
    CLI["Possible CLI adapter"]
  end
  subgraph APP["Harvester application"]
    AUTH["Resolve trusted actor"]
    OP["HarvesterOperator facade"]
    PAUSE["pauseMarket use case"]
    RESUME["resumeMarket use case"]
    BUYCONTROLS["pause/resume BUY controls"]
    FACTS["Operational State Store port"]
  end
  subgraph ENGINE["Harvester trading application"]
    SERIAL["Serialized engine transition"]
    STATE["Independent market/global operator gates"]
    POLICY["Conservative strategy policy"]
    CANCEL["Owned BUY cancellation + fill reconciliation"]
    EXEC["Existing order execution workflow"]
  end
  TG --> AUTH
  HTTP --> AUTH
  CLI --> AUTH
  AUTH --> OP
  OP --> PAUSE
  OP --> RESUME
  OP --> BUYCONTROLS
  PAUSE --> SERIAL
  RESUME --> SERIAL
  BUYCONTROLS --> SERIAL
  SERIAL --> FACTS
  FACTS --> STATE
  STATE --> POLICY
  STATE --> CANCEL
  POLICY --> EXEC
  CANCEL --> EXEC
```

A pause transition commits its fact from inside the engine's serialized transition before applying the operator state:

```mermaid
sequenceDiagram
  participant T as Inbound adapter
  participant O as HarvesterOperator
  participant U as market BUY pause use case
  participant E as Conservative engine
  participant F as Operational State Store port
  T->>O: pauseMarket(actor, requestId, symbol)
  O->>U: authorize trusted actor
  U->>E: pauseBuys(symbol, beforeApply)
  E->>F: append OPERATOR_MARKET_BUYS_PAUSED
  F-->>E: committed durable fact
  E->>E: activate market BUY gate
  E->>E: cancel owned BUYs and reconcile racing fills
  E-->>U: structured result
  U-->>O: application result
  O-->>T: transport response
```

If the durable append fails or is uncertain, the engine does not mutate operator state. If the process crashes after the fact is committed but before the in-memory update, the fact remains in the durable stream but is not replayed by this initial scope. A process restart starts without the operator pause; an operator who still wants the market paused must issue the command again.

## Application contracts

### Actor and request

Adapters resolve an authenticated external principal to a trusted application actor. The application requires the `trading-operator` role.

```js
const actor = {
  id: "telegram-user:12345",
  roles: ["trading-operator"],
}

await operator.pauseMarket({
  actor,
  requestId: "telegram:1001",
  symbol: "LINKUSDT",
})
```

The actor contains no Telegram chat object, HTTP request, session cookie or transport-specific method. The request ID is stable across retries and bounded to 256 characters.

### Durable fact contract

The application writes through the Operational State Store port. It does not use Journal, EventBus or notifier delivery as control-state persistence.

```js
{
  factId: "operator-control:telegram:1001",
  factType: "OPERATOR_MARKET_BUYS_PAUSED",
  data: {
    requestId: "telegram:1001",
    actorId: "telegram-user:12345",
    symbol: "LINKUSDT"
  }
}
```

The Operational State Store adapter must return `durable: true` only after the record and committed head satisfy ADR-0001. Exact duplicate fact identity/payload is idempotent; reuse of a fact identity with different data is an integrity failure.

The engine executes the append callback inside its serialized transition. Only a successful durable commit is followed by the in-memory operator state change. PR #1067 wires the same process-owned ADR-0001 store into the operator facade; the operator must not open an independent store instance. The initial process-lifetime scope deliberately does not restore operator facts at startup; the Operational State Store candidate projection excludes them while continuing to project durable strategy pauses and sticky safety blockers. This limitation is explicit and is not a dependency on full recovery.

Emergency BUY controls use the same port and process-owned store. Their facts are `OPERATOR_ALL_BUYS_PAUSED`, `OPERATOR_ALL_BUYS_RESUMED`, `OPERATOR_MARKET_BUYS_PAUSED`, and `OPERATOR_MARKET_BUYS_RESUMED`. Global facts omit `symbol`; market facts include the validated configured symbol. These facts are audit evidence for the current process and are not projected or replayed after restart.

## Read-only query contract

The application facade exposes two explicit read-only methods to authenticated operators:

- `getStatus({ actor })` returns the process lifecycle, broker identity, trading mode, strategy mode, user-data readiness and last status-event age, global readiness blockers, and configured/enabled/blocked market counts.
- `getMarkets({ actor })` returns one immutable snapshot per configured market: enabled state, canonical base/quote assets, latest normalized price and source timestamp, price freshness, operator/safety/recovery pause ownership, pending replacement/repricing state, volatility-protection state, and stable blocker codes.

Both queries enforce the `trading-operator` role before reading runtime or engine state. The engine builds market snapshots inside its serialized transition queue; bootstrap contributes only a read-only process/user-data snapshot. The application combines these sources and returns immutable DTOs. Telegram formats those DTOs but does not inspect engine state, Portfolio, RecoveryLedger, OrderRegistry or broker APIs.

A market with trading disabled is reported as `OBSERVATION_ONLY`; it is not described as trading-ready. An enabled market remains `BLOCKED` while user-data readiness is closed or any market-local blocker is active. Missing market prices/metadata are reported as unavailable, never as healthy. A failed snapshot is returned as a failed application result rather than a partial healthy response.

### Trading visibility queries (CC-2)

The application facade also exposes three authorized read-only queries:

- `getPositions({ actor })` projects canonical Portfolio positions. Active strategy inventory and retained free inventory remain separate; invested quote and quote cash flow come from Position accounting. Per-market RecoveryLedger values expose buy cost, net sell proceeds, outstanding recovery amount and realized net profit. These are Harvester accounting projections, not a wallet-balance estimate.
- `getOrders({ actor })` combines the engine's active canonical OrderRegistry entries with the account-wide broker open-order snapshot. Registry entries are labelled `HARVESTER`; unmatched exchange orders are labelled `EXTERNAL`. Matching uses broker order identity and client order identity. External orders are never adopted into OrderRegistry or mutated. If the account-wide open-order read fails, the query fails as a whole rather than returning a misleading partial list.
- `getBalances({ actor })` projects the latest canonical AccountSnapshot, preserving its exchange `sourceTime` and the age measured at query time. Free and locked balances are exchange account availability, not strategy ownership; total is their exact decimal sum. Missing, malformed or future-dated snapshots fail closed.

Bootstrap supplies the Portfolio, RecoveryLedger, AccountSnapshot and account-wide open-order providers. The application use case owns actor authorization, validation, immutable DTO projection and typed query failures. Telegram only parses commands and formats these DTOs. The account-wide open-order call is read-only; none of these queries can place, cancel, adopt or modify an order or change accounting state. The DTO timestamp records when the application assembled the response; balance age is separately measured from the exchange snapshot source time.

## Application result shape

The application returns the repository's structured result envelope. A successful pause includes the configured market and whether it was already paused:

```js
{
  ok: true,
  data: {
    symbol: "LINKUSDT",
    paused: true,
    alreadyPaused: false,
    durable: true
  },
  errors: []
}
```

A rejected request uses a stable error code, for example `OPERATOR_UNAUTHORIZED`, `INVALID_OPERATOR_REQUEST_ID`, `INVALID_OPERATOR_MARKET` or `SAFETY_BLOCKER_ACTIVE`. Transport adapters map these codes to concise messages; they must not expose stack traces or internal storage details.

A successful emergency BUY pause additionally reports the number of confirmed owned BUY cancellations and reconciled fills:

```js
{
  ok: true,
  data: {
    symbol: "LINKUSDT", // omitted for the global scope
    paused: true,
    alreadyPaused: false,
    canceled: 2,
    reconciled: 1,
    unresolved: 0
  },
  errors: []
}
```

If cancellation cannot be confirmed, the result uses `OPERATOR_BUY_CANCELLATION_INCOMPLETE`; the gate remains active and the Telegram adapter warns that cancellation is unresolved.

## Market-scoped BUY pause semantics

The public `pauseMarket` / `resumeMarket` facade methods, Telegram `/pause SYMBOL` / `/resume SYMBOL` commands, and confirmed keyboard Pause/Resume actions all use the same market-scoped BUY-only control as `pauseBuys({ symbol })` / `resumeBuys({ symbol })`. The facade names remain stable for transport compatibility; they no longer invoke the legacy non-canceling engine market-pause operation.

- Activate the market BUY gate inside the serialized engine transition before starting cancellation.
- Block new BUY decisions, trailing-BUY replacement/repricing and final BUY submissions for the selected market.
- Cancel active BUY orders owned by the current process through the existing cancellation/reconciliation workflow.
- Reconcile and account cancellation-racing fills before reporting successful completion.
- Allow Conservative recovery SELL decisions and submissions.
- Continue market prices, broker/user-data intake, fill accounting and reconciliation.
- Do not cancel, adopt or modify startup-snapshot, manual, external or prior-process orders under ADR-0004.
- Do not affect unrelated markets. A global BUY pause remains an independent scope.

A successful response requires no current-process-owned active BUY to remain in the requested market scope. If cancellation is unresolved, the BUY gate remains active and the operation returns `OPERATOR_BUY_CANCELLATION_INCOMPLETE`; the operator must inspect `/orders` and diagnostics. This is not an exchange-wide kill switch. The pause is process-local and is not restored after restart.

## Global emergency BUY pause semantics

The global emergency BUY controls remain exposed as `pauseAllBuys()` and `resumeAllBuys()`. The market-scoped `pauseBuys({ symbol })` / `resumeBuys({ symbol })` methods remain available as compatibility application aliases for the public `pauseMarket` / `resumeMarket` facade methods.

- Global pause blocks every new BUY decision, BUY replacement/repricing and final BUY submission across configured markets.
- Market pause applies the same BUY-only gate to one configured market.
- Activating either pause applies its gate inside the serialized engine transition, then cancels active BUY orders owned by the current process through the existing cancellation/reconciliation workflow.
- A successful response requires that no current-process-owned active BUY remains in the requested scope. Cancellation-racing fills are reconciled and accounted before acknowledgement.
- Only current-process-owned OrderRegistry BUY orders are cancellation candidates. Startup-snapshot, manual and other external orders remain untouched under ADR-0004.
- The BUY gate itself does not suppress recovery SELL decisions/submissions, market-price intake, user-data intake, fill accounting or reconciliation. Recovery SELLs are never cancellation candidates. If an owned BUY cancellation is unconfirmed, that order remains UNKNOWN and existing order-integrity blockers may still defer conflicting same-market activity until reconciliation; this is not a broad pause created by the emergency BUY control.
- Global and per-market scopes are independent. The effective gate is their union; resuming one scope never clears another active scope.
- If cancellation is unconfirmed or an active owned BUY remains unresolved, the BUY gate stays active and the operation returns `OPERATOR_BUY_CANCELLATION_INCOMPLETE`. The operator must not assume the exchange has no resting BUYs.
- Emergency BUY pause is process-lifetime only and is not restored after restart. Orders from a previous process are external under ADR-0004 and are not canceled by a repeated emergency pause in the new process; reconcile those explicitly through the exchange/operator recovery procedure. When a store is supplied, its fact is committed before the in-memory gate is applied; no separate store or replay mechanism is added.

This is a BUY-side emergency exposure control, not a market shutdown or exchange-wide cancel-all operation.

### Resume safety

The Telegram adapter exposes `/start`, `/help`, `/status`, `/markets`, `/pause <SYMBOL>`, `/resume <SYMBOL>`, `/pauseallbuys`, `/resumeallbuys`, `/pausebuys <SYMBOL>`, and `/resumebuys <SYMBOL>`. Telegram command names are lowercase; the application facade uses camelCase methods. Read commands use the same authorized application facade as state-changing commands; they never call the broker or mutate trading state.

`/resume SYMBOL` removes only the market-scoped operator BUY gate. It does not clear strategy, safety, recovery, volatility or startup-readiness blockers; those gates remain active and continue to block BUYs. A remaining global BUY-pause scope also continues to block BUYs.

## First transport: Telegram

The first adapter uses Telegram Bot API Long Polling; its module and runtime lifecycle are implemented and tested offline. Inbound runtime control is enabled by default. Startup requires a valid allowlist and bot token. A verified Operational State Store is required only when restart recovery is enabled or a store is explicitly supplied.

- Configuration belongs under `operatorControl.telegram`, independent from `notifications.telegram`.
- Inbound control defaults enabled. Set `operatorControl.telegram.enabled: false` only to disable it intentionally. `TELEGRAM_USER_ID` seeds the allowlist from the runtime environment. Bootstrap validates it and startup fails closed if no valid allowed user ID or bot token is available.
- Accept private chats only; do not accept group commands.
- Resolve `message.from.id` through the allowlist to a trusted `trading-operator` actor. Never authorize based on a display name, message text, chat title or caller-supplied role.
- Use Telegram `update_id` as the stable request identity. When a store is supplied, its durable fact ID is the final idempotency boundary; without one, operator pause state is process-local.
- Process updates serially. Retry transport failures without advancing the update offset; preserve the same correlation ID when Telegram redelivers an update.
- Start and stop the poller with the Harvester runtime. Telegram-only startup does not require an Operational State Store append capability. When a store is supplied, failed or uncertain appends must fail closed before applying state. Do not require full recovery projection for this process-lifetime capability and do not claim a pause survives restart.
- Reuse the existing `TELEGRAM_BOT_TOKEN` environment secret. Never commit credentials.
- Keep outbound notification delivery independent and best-effort.

The target configuration is intentionally separate from outbound notification policy and defaults enabled:

```json
{
  "operatorControl": {
    "telegram": {
      "enabled": true,
      "allowedUserIds": []
    }
  }
}
```

When enabled, `allowedUserIds` contains decimal Telegram user-ID strings. The existing bot token remains in `TELEGRAM_BOT_TOKEN`. The initial runtime configuration validation and lifecycle wiring were implemented in PR #1067. The feature now defaults enabled; startup still fails closed without its required environment-backed identity and token. The Operational State Store is conditional on restart recovery or explicit store injection.

## Telegram Command Center expansion

The initial `/pause <SYMBOL>` adapter is the foundation, not the finished operator experience. The Command Center is tracked in [issue #1077](https://github.com/45s/coinzilla/issues/1077) and is the highest-priority Harvester workstream. Delivery is phased:

1. **CC-1 — Operator essentials:** `/start`, `/help`, `/status`, `/markets`, `/pause SYMBOL`, `/resume SYMBOL`, `/pauseallbuys`, `/resumeallbuys`, `/pausebuys SYMBOL`, `/resumebuys SYMBOL`; status and market queries must be read-only application snapshots with explicit readiness, blockers and freshness.
2. **CC-2 — Trading visibility:** `/positions`, `/orders`, `/balances`; distinguish Harvester-owned orders from external/manual orders and expose accounting/source freshness.
3. **CC-3 — Proactive alerts:** lifecycle/readiness, safety blockers, execution/recovery events and Telegram health; reuse `@coinzilla/notifiers` and never block trading transitions.
4. **CC-4 — Usability and hardening:** Telegram command menu, authorized inline navigation/refresh, one-time confirmations for inline pause/resume controls, callback authorization/idempotency/retry/outage/shutdown coverage and an operator runbook.

The adapter exposes `/start` and `/help`, routes `/pause <SYMBOL>` and `/resume <SYMBOL>` through the market BUY pause/resume use cases, and exposes `/status` and `/markets` through the read-only query facade. Resume clears only the operator BUY gate; other safety, recovery, volatility and startup-readiness blockers remain active and continue to block BUYs. Status/market query failures are reported as unavailable and never trigger a trading action.

The normal market `/pause SYMBOL` command and confirmed Pause button activate the market BUY gate and cancel only current-process-owned BUY orders through the engine workflow. The matching Resume actions clear only that market BUY gate. Recovery SELLs and accounting continue; startup-snapshot/manual/external/prior-process orders remain untouched. Global BUY commands remain separate. No account-wide cancel-all, arbitrary order placement, configuration/strategy edit, arbitrary command execution, safety bypass or HTTP server is included. ADR-0001 Steps 8–9 remain deferred and do not block CC. The operator BUY pause remains process-lifetime only and is not restored after restart.

## Inline Command Center interaction (CC-4)

Telegram startup registers the supported text-command menu through `setMyCommands`; registration is best-effort and does not affect adapter authorization or text-command availability. Long polling explicitly requests both `message` and `callback_query` updates. Inline navigation and refresh call only the existing authorized application read queries and edit the current private-chat message; they never call broker APIs or mutate trading state.

Market rows expose an inline pause or resume request according to the current read-only `operatorBuysPaused` snapshot field. Selecting a control displays a confirmation prompt and performs no application call. The pending confirmation is bound to the allowlisted Telegram user ID, private chat ID, originating message ID, exact action and market, and expires after five minutes. A valid confirmation is consumed before dispatch and uses the callback query ID as its stable application request ID. Stale, replayed, malformed, mismatched and unauthorized callbacks do not reach operator use cases. Cancel removes the pending request without changing operator state. Telegram callback acknowledgements and message edits are transport-only; application authorization remains authoritative, and durable-before-apply applies when an Operational State Store is supplied.

Typed `/pause SYMBOL` and `/resume SYMBOL` remain explicit command invocations and retain their existing stable update-derived request IDs. All other pages remain read-only. The adapter clears pending inline confirmations during shutdown.

## Failure behavior

| Condition | Behavior |
| --- | --- |
| Unauthorized actor | Reject before engine/store access. |
| Missing/invalid request ID or symbol | Return a stable application error; do not append a fact. |
| Unknown configured market | Engine rejects before applying state. |
| Durable fact write failed or uncertain (when a store is supplied) | No state transition and no successful acknowledgement. |
| Process restart after a pause | The initial scope does not replay operator facts. The process starts without the operator pause; the operator must issue `/pause <SYMBOL>` again if needed. |
| Existing BUY fills during `/pause SYMBOL` cancellation | Reconcile and account the fill normally; keep the BUY gate active; continue recovery SELL behavior; suppress new BUY intents. |
| Emergency BUY cancellation is unresolved | Keep the requested BUY gate active; return `OPERATOR_BUY_CANCELLATION_INCOMPLETE`; tell the operator to inspect `/orders` and diagnostics. Never claim the emergency pause fully canceled all owned BUYs. |
| Global/market BUY pauses overlap | Effective BUY gate remains active until both applicable scopes are resumed. |
| Resume while another safety/recovery blocker exists | Remove only the operator BUY pause; preserve the other blocker, which continues to block BUYs. |
| Telegram transport failure | Log actionable diagnostics; never mutate trading state outside the application use case. |

## TDD and delivery sequence

1. **Engine semantics — implemented:** RED/GREEN tests cover market isolation, BUY suppression, owned-BUY cancellation, cancellation-racing fill reconciliation, recovery SELL continuity, external-order isolation, durable-before-apply and independent global/market pause scopes.
2. **Application capability — implemented:** tests cover actor-role authorization, stable fact identity/payload, durable append ordering, failed persistence and transport-neutral facade.
3. **Durable append — implemented foundation:** use the existing ADR-0001 append-only stream and committed-head contract for pause/resume acknowledgements. Do not create an operator-specific store.
4. **Restart restoration — explicitly out of scope:** the initial operator pause is process-lifetime only. Do not add projection, recovery replay or a startup-readiness dependency to this operator-control task. Track full restart recovery separately under ADR-0001 / issue #654.
5. **Telegram adapter — implemented in PR #1045:** parser, private-chat allowlist, serial polling, update idempotency, replies, retry/backoff and graceful stop, with mocked transport tests.
6. **Configuration/bootstrap — updated in PR #1211:** enabled-by-default `operatorControl.telegram` configuration, allowlist/token validation, poller startup before trading subscriptions and poller shutdown before broker disconnect. Telegram-only control no longer creates/requires an Operational State Store when restart recovery is disabled; explicitly supplied stores retain durable-before-apply behavior.
7. **Verification — completed for the initial process-lifetime rollout in PR #1067:** the runtime/config/lifecycle integration passed its exact-head required CI and merged. The read-only TESTNET integration was skipped; no exchange operations were performed.
8. **CC-1 read-only visibility — implemented in PR #1081:** engine market snapshots are serialized and immutable; application queries enforce actor authorization and combine runtime readiness with market-local blockers; Telegram formats `/status` and `/markets` without broker access or trading-state mutation.
9. **CC-2/CC-3 — implemented in PRs #1086 and #1087:** read-only positions/orders/balances queries and proactive readiness/recovery/delivery-health alerts reuse existing application/notifier boundaries.
10. **CC-4 usability and hardening — merged in PR #1088:** `setMyCommands` registration is best-effort; long polling accepts message and callback-query updates; private-chat-authorized inline navigation/refresh calls only existing read queries; enabled-market pause/resume buttons require a five-minute, one-time confirmation bound to the originating user/chat/message. Callback replay, malformed input, unauthorized identity, unchanged-message refresh, menu-registration failure, retry and shutdown paths are regression-tested. Exact PR head `afda070a565f42e546bfb0a76096939427451111` passed 1,479/1,479 Harvester tests, workspace unit tests and coverage, JavaScript syntax, Utils tests, dependency audit, actionlint and external documentation-link validation. No TESTNET/LIVE exchange operation was performed.
11. **Emergency BUY pause — in progress in issue #1267 / PR #1267:** add global and market-scoped application controls, independent resume semantics, BUY-only evaluation/submission gates, current-process-owned BUY cancellation through the existing reconciliation workflow, recovery SELL continuity, Telegram lowercase commands, and explicit process-lifetime documentation. Required regressions cover overlapping scopes, cancellation races, unresolved cancellation and external-order isolation. No live Telegram or exchange operation is part of CI.

## References

- [ADR-0002 — Transport-independent operator control](./decisions/0002-transport-independent-operator-control.md)
- [ADR-0005 — Emergency BUY pause](./decisions/0005-emergency-buy-pause.md)
- [ADR-0001 — Application-owned durable facts](./decisions/0001-application-owned-recovery-facts.md)
- [Harvester roadmap](../../ROADMAP.md)
- [Harvester architecture](overview.md)
- [Harvester documentation index](../README.md)
- [Trading First](../operations/trading-first.md)

## Telegram interaction diagnostics

The Telegram adapter owns transport-level interaction diagnostics; the application facade remains the authority for read-only queries and pause/resume state changes. Each inbound update is correlated as `telegram:<update_id>`, including retries of the same update. The adapter records authorization, query/application invocation, callback acknowledgement, and response-delivery stages without moving business logic into Telegram.

For state-changing interactions, diagnostics distinguish whether the application use case was invoked, whether it completed, and whether the state changed. A failed callback acknowledgement before operation invocation is retried without advancing the update offset. A failed Telegram response after a completed application operation is reported as a delivery failure, not as an application-operation failure. Original thrown exceptions and nested causes are retained at the interaction boundary; non-exception failures carry a stable classification.

The exact lifecycle events, safe fields, failure interpretation and operational verification limits are documented in the [Telegram Command Center runbook](../operations/telegram-command-center.md) and [Harvester logging standard](../observability/logging.md).

Conservative implementation and its strategy-specific workflows are grouped under `src/strategies/coin-grabber/conservative/use-cases/`; `trading-engine.js` is the strategy composition facade. Generic orchestration stays outside this folder.
