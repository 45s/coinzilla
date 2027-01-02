# Harvester pre-launch component configuration matrix

**Scope:** startup-time application configuration in `apps/harvester/config/index.js`, validated by `validateAppConfig()` before runtime composition. Changes take effect on the next process launch. This is not a runtime toggle or kill-switch registry.

The shipped Operational State Store component is `components.recoveryOperationStore.enabled: false`. This switch controls only the ADR-0001 store's availability for process-restart recovery; it does not enable or disable the strategy's process-restart recovery behavior, startup history synchronization, Telegram operator control, or LPR. Enabled LPR markets independently require the store for durable STOP/process-boundary facts. It does not delete or modify existing recovery-facts files.

The first newly explicit component selector is `components.tradingHistoryApi.enabled`, introduced in [PR #1966](https://github.com/45s/coinzilla/pull/1966). The `components` namespace is intentionally allow-listed: adding a component requires typed validation, a startup-composition guard, regression coverage, and a safety/dependency review.

Environment-only deployment overrides are also available for pre-launch selection. They are disable-only: unset preserves app configuration, `false` disables, and `true` permits the configured state but never enables a config-disabled component. Non-empty values must be exactly lowercase `true` or `false`; blank is treated as unset, and malformed values fail before runtime resource acquisition.

- `HARVESTER_GRID_ENABLED`, `HARVESTER_LPR_ENABLED`, `HARVESTER_CG_CONSERVATIVE_ENABLED`, and `HARVESTER_CG_AGGRESSIVE_ENABLED` independently select strategy runtimes. The Conservative CG switch disables the current CG parent runtime because Conservative is its only executable mode. Aggressive CG remains deferred and cannot be enabled by its switch.
- `HARVESTER_SU_API_ENABLED=false` disables the entire shared local HTTP/WebSocket listener consumed by System UI, including Trading Console/history, Ledger, operator-command, Market Screener, Scenario Runner, WebSocket and YouTube routes. It does not disable trading, broker sessions, accounting, reconciliation, Journal or safety barriers. UI operator-command endpoints are unavailable; Telegram operator control remains independent.
- `HARVESTER_YOUTUBE_MANAGER_ENABLED=false` skips only YouTube Manager database/feature initialization and its route registration. Other shared API routes remain available.
- Root launcher `SYSTEM_UI_ENABLED=false` skips System UI start/build commands, including the frontend portion of `pnpm run app` and `pnpm run app:prod`; Harvester remains selected. This variable belongs in the root launcher process environment.

## Configuration matrix

| Component / capability | Existing configuration | Default / current contract | Classification and safe boundary |
| --- | --- | --- | --- |
| Shared local System UI HTTP/WebSocket API listener | `components.tradingHistoryApi.enabled`; disable-only `HARVESTER_SU_API_ENABLED` | `true` | Hosts Trading Console/history, Ledger, operator commands, Market Screener, Scenario Runner, WebSocket and YouTube routes. Config `false` or `HARVESTER_SU_API_ENABLED=false` skips the complete listener. Trading, broker sessions, accounting, reconciliation, Journal and safety barriers remain active. UI operator-command endpoints are unavailable while off; Telegram control remains independent. |
| ADR-0001 Operational State Store component | `components.recoveryOperationStore.enabled` | `false` | Controls only whether the process-restart recovery capability may require/use the store. It does not control process-restart strategy enablement, history synchronization, Telegram operator control, or LPR. Enabled LPR markets independently require the store for durable STOP/process-boundary facts. |
| Relational trading-history persistence (SQLite) | `components.localTradingHistory.enabled` | `false` | Optional reporting/history projection. OFF means no SQLite file is opened, migrated, observed, or written. Existing database files remain untouched. Explicitly opt in only when this history is needed. |
| Ledger persistence (MongoDB) | `components.ledger.enabled` | `true` | Independent optional Ledger provider. Requires `HARVESTER_LEDGER_MONGODB_URI`; unavailable MongoDB does not block trading and Ledger API returns HTTP 503. |
| Outbound Telegram notifications | `notifications.telegram.enabled` | `true` | Optional outbound observer. Bot token/chat ID remain environment-only. Outbound notifications and inbound operator control are configured independently. |
| Inbound Telegram Command Center | `operatorControl.telegram.enabled` | `true` in source config; independent of `components.recoveryOperationStore.enabled` | Telegram operator control is governed by its own enabled setting and requires its configured credentials/allowlist. The Operational State Store switch does not disable Telegram startup. |
| Conservative Coin Grabber strategy | `strategies.CG_coinGrabber.enabled`; `settings.conservative.enabled`; disable-only `HARVESTER_CG_CONSERVATIVE_ENABLED` | Both `true` | Optional at deployment startup. `HARVESTER_CG_CONSERVATIVE_ENABLED=false` disables the current CG parent runtime and excludes its markets/routes; other enabled strategies continue. |
| Aggressive strategy mode | `settings.aggressive.enabled`; `HARVESTER_CG_AGGRESSIVE_ENABLED` | `false` | Deferred. The environment switch can disable the standalone aggressive strategy record but cannot enable or activate the deferred runtime. |
| Grid strategy | `strategies.grid.enabled` plus per-market `enabled` and `tradingEnvironment`; disable-only `HARVESTER_GRID_ENABLED` | Optional, config-owned | `HARVESTER_GRID_ENABLED=false` removes Grid markets/routes while preserving enabled CG/LPR routes. |
| YouTube Manager feature | Disable-only `HARVESTER_YOUTUBE_MANAGER_ENABLED` | Enabled when configured | `false` skips feature/database initialization and route registration only; the shared System UI API listener and other routes remain available. |
| CG process-restart recovery | `settings.processRecovery.enabled` | `false` | Deferred. Validation rejects enabling it until complete history discovery, authoritative reconciliation, readiness, and crash/restart acceptance exist. |
| Per-market CG / LPR participation | `strategies.<id>.pairs.<symbol>.enabled` and `tradingEnvironment` | Explicit per pair | Strategy-owned market-selection control. Disabling a market does not prove its owned orders, inventory, or recovery obligations are settled. |
| Legacy Position Reducer strategy | `strategies.legacy-position-reducer.enabled` plus per-market `enabled` and `tradingEnvironment`; disable-only `HARVESTER_LPR_ENABLED` | `true` in source config | Independent optional trading strategy. `HARVESTER_LPR_ENABLED=false` removes its execution routes/markets without disabling other strategies. When LPR markets remain configured as enabled, the Operational State Store is still prepared and verified so durable STOP/process-boundary facts are not bypassed by disabling strategy evaluations. |
| Logging transports / diagnostic categories | No user-facing `appConfig` switch | Console INFO, DEBUG/TRACE file transports, and runtime-error buffer are composed by `configureHarvesterLogging()` | Required operational evidence. No generic disable flag is introduced. Diagnostic verbosity/category selection must never suppress mandatory WARN/ERROR, security, or audit records. |
| Journal | No user-facing `appConfig` switch; lower-level `prepareOptionalJournal({ enabled })` is a programmatic helper | Enabled by default composition | Broker-connected startup requires Journal readiness and durable flush capability. Its helper-level optional mode is not an operator-facing trading switch; do not disable it for trading. |
| Operational State Store (ADR-0001) | Fixed JSONL store; required by CG process-restart recovery or any enabled LPR market | Constructed for the default enabled LPR configuration | This is not SQLite and has no database-provider switch. With the recovery Operation Store component OFF and LPR ON, it is still initialized-if-empty, verified and used for LPR durable facts; previous CG process state is not replayed. With both capabilities OFF, it is not required. Existing partial/corrupt ledgers fail closed. |
| Relational trading-history persistence | `components.localTradingHistory.enabled` | Prepared independently from the local API | Disabled by default. When explicitly enabled, it persists current-session order/fill history and may perform startup exchange-history synchronization. It is not trading or recovery authority. CG process-restart recovery remains controlled by the strategy-level `settings.processRecovery` switch. |
| Broker/provider instances | `brokers.instances[]`, `required`, and `executionRouting.routes` | Provider identity/routes are explicit when configured; `required` defaults to required | Provider selection and startup-failure policy, not a generic feature flag. An optional provider failure must not silently reroute execution or make an uncovered market appear ready. |

## Validation and composition rules

1. Validate the complete named `appConfig` before acquiring runtime resources or starting providers.
2. Unknown component names, unknown component fields, and non-boolean `enabled` values fail with a path-specific `ConfigValidationError`.
3. Missing `components` remains backward-compatible for injected/legacy configurations; the shipped config explicitly sets API default to `true`, the recovery Operation Store component to `false`, SQLite history to `false`, and MongoDB Ledger to `true`.
4. A disabled optional component is not constructed or started. Its shared dependencies are not disabled unless they have their own independently audited lifecycle and safety contract.
5. Trading, current-session order/fill accounting, authoritative startup PREFLIGHT reconciliation, readiness gates, account STOPs, durable Journal barriers, and mandatory logs remain enforced independently. Operational State Store integrity is mandatory whenever enabled LPR or process-restart recovery requires the store.
6. Never infer safety from a disabled UI/observer/API, a missing provider, an unavailable history database, or an empty in-memory strategy registry.

## Source contracts

- [Application config validator](../../src/infrastructure/config/app-config.js)
- [Shipped application config](../../config/index.js)
- [Trading-history API lifecycle](../../src/index.js)
- [Journal operations and durability contract](../journal/journal-operations.md)
- [Telegram Command Center operator contract](../operations/telegram-command-center.md)
- [Harvester roadmap](../../ROADMAP.md)
