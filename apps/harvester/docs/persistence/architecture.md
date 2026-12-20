# Harvester persistence architecture

**Owner:** Harvester
**Scope:** `apps/harvester` only
**Status:** provider profiles, capability validation, application ports and persistence-owned resource lifecycle are implemented; Journal and ADR-0001 retain their independent data authorities.

## 1. Dependency direction

Persistence configuration and provider selection are infrastructure concerns. Domain models, application use cases, and strategy modules consume Harvester-owned contracts and do not select or instantiate storage providers.

```mermaid
flowchart TD
  D[Domain models and invariants] --> A[Application use cases and persistence ports]
  A --> I[Infrastructure repository adapters]
  B[Bootstrap composition] --> C[Persistence profile resolver and capability registry]
  C --> I
  I --> S[SQLite provider]
  I --> M[MongoDB provider]
  I --> F[ADR-0001 JSONL Operational State Store]
  J[Journal service] -. independent evidence boundary .-> B
```

The profile resolver is authoritative for provider settings. It runs after application configuration is loaded and before persistence providers are opened. The registry rejects unsupported provider/profile combinations and missing capabilities; it does not silently select a fallback.

The application contract remains bounded-context-specific. Non-Ledger database-backed repository ports live under `src/persistence/application/ports/`; thin compatibility re-exports for Trading Session and Trading History Query remain in `src/application/ports/` so existing application use cases retain their application-facing contract paths. Other application ports, including the independent ADR-0001 Operational State Store port, remain with their owning application contexts. Ledger-specific execution, historical-order and cursor ports live in `src/ledger/application/ports/`; accounting, synchronization, query and Binance-position use cases live in `src/ledger/use-cases/`; and Ledger provider/repository adapters live in `src/ledger/infrastructure/`. This keeps all Ledger-owned logic together while leaving generic persistence composition and relational trading-history infrastructure under `src/persistence/`. Ledger-owned direct tests live under `src/ledger/` and are registered at their canonical paths in the Harvester targeted-test manifest and critical-behavior coverage contract. No duplicate Ledger implementation or compatibility facade remains under the generic domain, use-case or persistence roots; runtime composition and regression tests import the canonical Ledger modules directly. Existing ports cover order history, fill history, trading-history queries, trading-session history, and Operational State Store access. The Operational State Store port remains the application contract for its append-only recovery, account-snapshot, submission-intent/outcome and STOP facts; those facts are not duplicated as generic database repositories. Ledger has separate execution, read-query, historical-order and cursor ports under its own application boundary. There is no universal repository interface that combines order history, Ledger executions, operational recovery facts, and Journal evidence.

## 2. Persistence inventory and ownership

| Responsibility | Owning context and implementation | Data / consumers | Required or optional | Consistency and failure behavior |
|---|---|---|---|---|
| Relational trading history | Harvester application ports; infrastructure in `src/persistence/infrastructure/prepare-order-history-persistence.js`, repositories, observers and `relational-migrations.js` | Legacy `harvester_orders`, relational `orders`, `fills`, `fill_commissions`, sync cursors and diagnostic runtime errors; startup history sync and read-only history API | Disabled by default; independently enabled | SQLite file is isolated by validated `TRADING_MODE`. Existing legacy history remains usable if the relational projection fails. The relational projection is never treated as order ownership, Portfolio state, or recovery authority. Observer writes remain asynchronous and outside trading-critical paths. |
| Compact Ledger | Harvester Ledger domain, use cases, application ports and provider/repository adapters under `src/ledger/` | `ledger_positions`, temporary `ledger_position_rebuilds`, pending/unresolved `ledger_orders`, `ledger_history_sync_cursors`, `ledger_sync_status`; legacy `ledger_executions` is read-only | MongoDB enabled by default; SQLite is an optional independent peer store | One exact-decimal position per account/environment/market; no new permanent per-fill records. Available stores continue during a peer-store outage and the run is marked partial; page checkpoints advance only after all available-store writes succeed. Coverage and cross-store divergence remain explicit. |
| Operational State Store (ADR-0001) | Harvester recovery-facts bounded context; `src/infrastructure/operational-state/create-file-store.js`, bootstrap preparation and projection | Append-only `facts.jsonl` plus hash-chained `manifest.jsonl`; recovery and safety-fact consumers | Required when the existing recovery or Legacy Position Reducer durable STOP configuration requires it; otherwise not constructed | Durable append and verified checkpoint ordering are mandatory. Partial/corrupt history fails closed. No memory fallback, database replacement, dual-write, or automatic repair is allowed. Its JSONL provider is intentionally fixed until an accepted ADR authorizes parity and cutover. |
| Dormant trading-session history adapter | Harvester application port/domain/use case plus `src/persistence/infrastructure/trading-session-repository.js` and `create-trading-session-history-observer.js` | `harvester_trading_sessions` collection | Not active in runtime composition; retained only with isolated unit tests | Uses provider-neutral CRUD/transaction APIs but has no current startup writer or database lifecycle. It is not a configured runtime profile and must not be treated as a live persistence dependency. Any reactivation must be explicitly composed through the registry and capability-checked. |
| Journal | Process evidence infrastructure; `packages/journal` adapter prepared by Harvester | Ordered process-scoped JSONL lifecycle, broker, order, fill and account evidence; replay and forensic tools | Required for broker-capable trading | Append/flush/close ordering and required pre-side-effect flush barriers remain unchanged. Journal is not a database provider and is not interchangeable with reporting history. |
| Relational-history backups | Harvester infrastructure `src/persistence/infrastructure/trading-history-backups/` | Versioned SQLite backup manifest, backup, verification, rotation and restore tooling | Operationally required before destructive schema migration; not a trading-state authority | Backup is verified before migration. Restore targets a new staging file and never overwrites an open/original database. |
| Process/account locks | Process coordination infrastructure under `src/infrastructure/process-lock/` and `src/infrastructure/process/` | Single-writer coordination across Harvester processes and provider accounts | Required for process ownership | These are coordination resources, not business repositories or a selectable database profile. Their identity and lock semantics are unchanged by this architecture. |
| Runtime diagnostics and logs | Logging infrastructure and process log/error buffers | DEBUG/TRACE/terminal logs and the optional `runtime_errors` relational projection | Logs remain independent; relational diagnostics optional | Logs are diagnostic evidence only. They do not become trading or persistence authority. |

Account snapshot evidence is written through the ADR-0001 Operational State Store and Journal; the account snapshot itself is not a separate SQLite/MongoDB repository. Other transient in-memory state (Portfolio, RecoveryLedger, OrderRegistry, reservations and active runtime state) remains owned by its existing domain/application runtime. This task does not serialize or restore it through a reporting database.

## 3. Provider profiles

| Profile | Default | Supported providers | Capability requirements | Configuration |
|---|---|---|---|---|
| `tradingHistory` | enabled by default, optional | `sqlite` | Generic record CRUD, unique record identity, read-after-write, graceful close, relational migrations and transactional migration support | `HARVESTER_LOCAL_TRADING_HISTORY_ENABLED`; `HARVESTER_LOCAL_TRADING_HISTORY_PROVIDER` |
| `ledger` | enabled by default, optional; MongoDB is not configured until a URI is supplied | `mongodb` only | Generic record CRUD, unique record identity, read-after-write and graceful close | `HARVESTER_LEDGER_ENABLED`; `HARVESTER_LEDGER_PROVIDER`; provider-specific settings below |
| `operationalState` | fixed JSONL implementation; constructed only when existing application configuration requires it | `jsonl` only | Durable append, ordered writes, verified checkpoint and graceful close | `HARVESTER_OPERATIONAL_STATE_PROVIDER=jsonl`; `OPERATIONAL_STATE_DIRECTORY` |

Boolean environment overrides accept exactly `true` or `false`. Unsupported provider names, malformed booleans, and provider/profile capability mismatches are rejected before provider initialization. A required profile cannot be disabled.

### Named component configuration

The single `appConfig.components` object uses resource-specific names rather than a generic `recovery` switch:

| Component | Default | Owns |
|---|---:|---|
| `processRecovery` | `false` | Process-restart restoration and its dependent startup history/reconnect/operator-control workflows. It does not control LPR activation. |
| `localTradingHistory` | `false` | SQLite relational order/fill history and the independent SQLite peer for compact Ledger projections. When explicitly disabled, startup returns before database path resolution, SQLite connection, migrations, observer subscription, or writes. |
| `ledger` | `true` | Optional MongoDB Ledger persistence. It remains independent of SQLite history. |
| `tradingHistoryApi` | `true` | Optional local read-only API listener. Enabling the listener does not implicitly enable SQLite persistence. |

The fixed ADR-0001 Operational State Store is a separate JSONL durability boundary, not a SQLite database component or selectable provider. It is constructed only when process-restart recovery or an enabled LPR market requires it. LPR continues to require its durable STOP facts even while process-restart restoration is disabled. The separate strategy-level `strategies.CG_coinGrabber.settings.processRecovery.enabled` flag remains an independent safety gate; the current validator rejects enabling that unfinished restart-restoration capability.

The component values are the master enablement gates. An explicit component `false` cannot be overridden by an environment `true`; this prevents a stale local environment variable from silently reactivating a paused subsystem. The matching environment profile variables (`HARVESTER_LOCAL_TRADING_HISTORY_ENABLED` and `HARVESTER_LEDGER_ENABLED`) may force an enabled component OFF and must be exactly `true` or `false`. For older injected configurations that omit a component selector, the environment value remains a compatibility override. Enable SQLite history by setting `components.localTradingHistory.enabled: true`; the default is disabled. An explicit component `false` cannot be overridden by an environment `true`.

### Provider capability boundary

| Capability | SQLite | MongoDB | ADR-0001 JSONL |
|---|---|---|---|
| Generic record CRUD | Yes | Yes | No |
| Unique record identity | Yes, collection + ID primary key | Yes, provider record identity | Fact identity/integrity rules, not CRUD |
| Atomic provider writes | Yes, transactional SQLite writes | Yes, single-document writes | Not declared as a generic atomic-write capability |
| Multi-record transactions | Yes | Not guaranteed by the default provider/topology; not required by Ledger | No |
| Idempotent business operations | Repository-owned, not a provider guarantee | Repository-owned, not a provider guarantee | Fact identity/replay rules, not generic idempotent CRUD |
| Read-after-write / consistent reads | Yes | Yes, primary read path | Ordered stream reads |
| Crash consistency | SQLite transaction/journal contract | Not declared by the current provider configuration | Yes, through ordered durable append, hash-chain/checkpoint verification and fail-closed handling of partial/corrupt tails |
| Persistence health | Bounded CRUD probe | Bounded CRUD probe | Store verification/replay checks |
| Recovery replay | No | No | Yes |
| Multi-record transaction | Synchronous SQLite transaction | Topology-dependent; standalone does not support multi-document transactions | Not applicable |
| Harvester relational schema migrations | Yes | No | No |
| Ordered durable append + hash-chained checkpoint | Not the ADR-0001 contract | Not the ADR-0001 contract | Yes |

The `ledger` provider profile remains MongoDB-only, while the compact Ledger coordinator also writes its projection to the independent SQLite `localTradingHistory` peer when that component is enabled. The stores are peers, not fallbacks: a healthy store continues when its peer is unavailable, and the run remains partial until both converge. The relational trading-history profile remains SQLite-only because its schema migrations, relational constraints, backup/restore and direct query contract cannot be satisfied by the MongoDB provider. The registry rejects MongoDB for that profile rather than pretending method-name similarity is capability parity.

The Operational State Store and Journal are deliberately not part of the SQLite/MongoDB provider switch. A future replacement requires accepted ADR-0001 contract parity, crash/durability/integrity/backup/restore proof, rollback plan and owner approval. No such cutover is performed here.

## 4. Ledger provider configuration

MongoDB is the only active Ledger provider; `HARVESTER_LEDGER_PROVIDER=sqlite` is rejected before a provider is opened:

- `HARVESTER_LEDGER_PROVIDER=mongodb`
- `HARVESTER_LEDGER_MONGODB_URI`
- `HARVESTER_LEDGER_MONGODB_DATABASE` (default `coinzilla_ledger`)

SQLite is not selectable through `HARVESTER_LEDGER_PROVIDER`; that provider selector remains MongoDB-only. The active compact Ledger coordinator uses the separate `localTradingHistory` SQLite profile as a peer projection store backed by the existing mode-isolated `harvester.db`. Legacy standalone Ledger SQLite stores (including `ledger.db`) remain offline migration/archival sources and are not selected at runtime. Ledger record collections and IDs retain the provider-neutral `@coinzilla/db` record contract.

Set `HARVESTER_LEDGER_ENABLED=false` to disable the optional Ledger profile. Disabled, not configured, and unavailable are separate health states. No unavailable provider is replaced with a memory repository or no-op writer.

Set `HARVESTER_LOCAL_TRADING_HISTORY_ENABLED=false` to disable optional trading-history persistence. The existing relational profile accepts only SQLite; `HARVESTER_LOCAL_TRADING_HISTORY_PROVIDER=mongodb` is rejected until a MongoDB adapter can prove the full relational migration/query/backup contract.

## 5. Startup, health and resource lifecycle

```mermaid
sequenceDiagram
  participant B as Harvester bootstrap
  participant C as Persistence config/registry
  participant H as Trading-history adapter
  participant L as Ledger adapter
  participant O as Operational State Store
  participant J as Journal
  B->>C: Resolve profiles and validate capabilities
  C-->>B: Validated immutable profiles
  B->>O: Prepare only when current recovery config requires it
  B->>J: Prepare process evidence Journal
  B->>H: Prepare SQLite history only when localTradingHistory is enabled
  Note over B,H: Enabled by default; explicit false skips file open, migrations, observers and writes
  B->>L: Prepare Ledger when ledger is enabled
  Note over L: MongoDB Ledger and SQLite history are independent peer stores; neither is a fallback
```

- Profile configuration and capability validation are centralized before provider startup.
- The localTradingHistory adapter owns SQLite relational preparation and supplies the independent compact Ledger projection peer when enabled (when enabled).
- The Ledger adapter owns its connection, CRUD health probe and application-port adapters; its provider close is managed by the persistence lifecycle helper.
- When enabled, SQLite history observers are drained before their database connections close by the same persistence lifecycle helper. When disabled, neither observer nor database is created. This preserves the pre-existing cleanup order.
- The Operational State Store retains its own strict initialize/verify/read contract and conditional construction.
- Journal retains its own ready/flush/close contract.
- Existing observers continue to drain before their database connections close. This change does not alter trading shutdown sequencing or Journal flush barriers.
- Provider errors are contained at their owning optional boundary. Required recovery-store verification failures remain fail-closed under ADR-0001.

## 6. Disabled, unavailable and degraded states

| State | Meaning | Required behavior |
|---|---|---|
| `not_required` | Profile is not required by the selected runtime configuration (for example, Operational State Store outside recovery mode) | Do not instantiate a provider; report not required |
| `disabled` | Explicitly disabled optional profile | Do not instantiate or open a provider; expose disabled status |
| `not_configured` | Profile enabled but required provider settings absent (for example, MongoDB URI) | Expose not-configured status; never return an empty successful repository |
| `unavailable` | Provider initialization or health check failed | Preserve safe error code/cause internally; expose unavailable state; do not silently switch provider |
| `misconfigured` | Invalid provider, malformed configuration or incompatible capabilities | Reject configuration before opening providers |
| `initializing` | Provider profile is enabled but has not completed its health check | Expose initializing; do not claim healthy readiness |
| `initialization_failed` | Provider construction, connection or repository preparation failed before readiness | Keep optional profile unavailable; required profile fails closed |
| `connected` | Provider connected and its bounded health check passed | Expose the selected provider and measured health result |
| `degraded` | Legacy trading-history projection is available but relational migration/projection setup failed | Preserve the legacy observer; report relational history as unavailable and do not present it as empty |
| `closed` | Persistence resource lifecycle has closed the provider | Reject further use; do not reopen implicitly |

An empty business collection is still a healthy connected provider. The Ledger `collections` flags indicate whether each business collection currently contains at least one record; `false` for an empty collection does not mean the provider is unavailable. Provider health is determined by the separate bounded CRUD probe.

The central composition exposes an aggregate database-persistence `operatingProfile` (it does not replace Journal readiness or its independent durability contract): `full`, `optional_disabled`, `optional_degraded`, `degraded`, `required_unavailable`, or `initializing`, alongside each profile's state/provider/code. When the optional API service starts, bootstrap emits this redacted profile snapshot as structured diagnostics; no connection URI or record contents are included.

Optional Ledger and trading-history failures do not change strategy decisions or trading readiness. The Operational State Store is different: when current runtime configuration requires it, unavailable or unverified durable state prevents unsafe broker-capable startup. It is never replaced by memory or an ordinary reporting database.

## 7. Offline Ledger data migration

The `ledger` provider selector accepts MongoDB only; the compact Ledger coordinator also uses the independently enabled localTradingHistory SQLite peer. The offline migration utility is a controlled copy/verification tool for existing MongoDB and legacy standalone Ledger SQLite stores, not a runtime provider switch. Do not change provider while Harvester is running.

1. Stop all Harvester processes that can write the selected Ledger scope.
2. Preserve the source database. The command creates and verifies an additional SQLite backup; for a MongoDB source, take and verify a provider-native backup before running the command.
3. Validate source/target provider, environment and database identity. Never infer TESTNET/LIVE.
4. Require the target collections to be empty or to contain only records with identical IDs and identical canonical JSON facts. Conflicting duplicates are fatal.
5. Copy complete records without numeric conversion; exact decimal strings, IDs, timestamps, account/provider/environment scope and cursor values must remain unchanged.
6. Verify per-collection counts and deterministic content checksums after copy.
7. Re-read the source and verify it did not change during migration. If it changed, report the migration incomplete and retain both stores.
8. Keep the source untouched until an operator independently verifies the target. If the migration fails, retain both stores and backups; repair or rerun the offline copy. Do not select legacy `ledger.db` through `HARVESTER_LEDGER_PROVIDER` on a Harvester runtime restart; the active SQLite peer remains the separate `localTradingHistory` profile.

No startup path automatically migrates or overwrites data. The offline migration command is available as:

```bash
pnpm --filter @coinzilla/harvester ledger:migrate-provider -- --from sqlite --to mongodb --environment testnet --confirm-offline --confirm-source-backup
```

For offline archival only, the tool can also copy MongoDB to the legacy standalone SQLite `ledger.db` format with `--from mongodb --to sqlite`; that migration target cannot be selected through the active `ledger` provider selector. The active SQLite peer uses `harvester.db` through `localTradingHistory`. The `--from sqlite --to mongodb` direction populates the only supported runtime provider. For a MongoDB source, configure `HARVESTER_LEDGER_MIGRATION_SOURCE_MONGODB_URI` (or the existing `HARVESTER_LEDGER_MONGODB_URI`) and optionally `HARVESTER_LEDGER_MIGRATION_SOURCE_MONGODB_DATABASE`. For a MongoDB target, configure `HARVESTER_LEDGER_MIGRATION_TARGET_MONGODB_URI` and optionally `HARVESTER_LEDGER_MIGRATION_TARGET_MONGODB_DATABASE`. SQLite uses the explicit `--environment` and the normal `HARVESTER_DATABASE_DIRECTORY` resolver.

The command refuses same-provider migrations, requires explicit environment, offline and verified-source-backup confirmations, streams every record from the four Ledger collections in 500-record pages (bounded memory), preserves IDs and JSON decimal strings, accepts only identical pre-existing records when resuming, and rejects conflicting IDs or target-only records. It computes SHA-256 checksums over canonical record representations and verifies source stability plus exact target counts/checksums after copying. It never deletes or modifies source records. A failed/interrupted copy leaves both stores intact; rerun the same command to resume from identical IDs, then review and retain the printed per-collection count/checksum report. For SQLite sources, the command creates an additional uniquely named backup and verifies SQLite integrity plus exact provider-record count/content checksum before copying. For MongoDB sources, the operator must take and verify a provider-native backup before supplying `--confirm-source-backup`; this confirmation is an operator attestation, not a MongoDB backup tool. Keep the source and its backup until the target has been independently verified after a controlled restart. Rollback is selecting the preserved source provider on a later restart.

**Restore and rollback**

- The migration never modifies the source. Do not switch `HARVESTER_LEDGER_PROVIDER` to SQLite; the active SQLite peer is configured separately through `localTradingHistory`. If a MongoDB target needs recovery, use the verified provider-native backup or rerun the offline migration from the preserved legacy source.
- Restore a legacy Ledger SQLite backup only for offline migration-source recovery; do not replace the active `harvester.db` peer or select legacy `ledger.db` as a runtime provider. Preserve the current file and require `PRAGMA integrity_check` to return `ok` before rerunning the migration.
- Restore a MongoDB source or target with the provider's native restore tooling (for example, the managed-cluster backup/restore facility or `mongorestore`). Verify the restored database and collection counts/checksums before using it. Harvester does not automate MongoDB backup or restore.

The Operational State Store is not migrated by this process. Its ADR-0001 recovery compatibility and rollback gates remain separate.

## 8. How to add a provider

A new provider is eligible for a profile only after all of the following exist:

1. An infrastructure-owned adapter implementing the public `@coinzilla/db` provider contract or the relevant non-database application port.
2. A truthful capability declaration for transactions, identity, read consistency, durability and lifecycle.
3. Registry support for the provider/profile combination only when all profile requirements are satisfied.
4. Shared contract tests for CRUD, duplicate identity, idempotency, ordering, restart and failure semantics.
5. Composition tests proving disabled, unavailable, required, partial initialization and cleanup behavior.
6. A migration/rollback plan that preserves exact record IDs and values.
7. Updated environment/configuration documentation and provider matrix.

The active Ledger persistence tests exercise dual-store composition, independent SQLite/MongoDB health, compact projections and convergence through provider doubles on every Harvester test run. The real MongoDB integration test runs when `HARVESTER_LEDGER_MONGODB_TEST_URI` (or `MONGODB_URI`) is configured and explicitly skips when no URI is available. SQLite relational and compact-projection behavior is covered through the localTradingHistory provider.

Do not add provider selection checks to domain, application use cases, or strategies. Do not implement a future provider by returning fabricated empty records or by weakening an existing durability contract.
