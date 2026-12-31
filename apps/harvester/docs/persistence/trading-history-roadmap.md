> **Compact Ledger note (Issue #2207):** This document describes the legacy relational order/fill history store. The compact Ledger projection is a separate broker-authoritative read model written to both MongoDB Ledger and local SQLite Trading History when enabled. It stores one exact-decimal position per account/environment/market plus pending or unresolved orders; it does not add permanent per-fill records. The relational history tables remain intact and are not destructively reset. See [Ledger persistence](../ledger/persistence.md).

# Harvester trading-history persistence roadmap

**Status:** Active — Phases 1–3a implementation complete; Phase 4 in progress; Phase 5 and remaining Phase 6 work planned
**Type:** Domain roadmap
**Owner:** Harvester
**Tracking:** [#1327 — Provider-neutral DB API and Harvester persistence integration](https://github.com/45s/coinzilla/issues/1327); [#1851 — Binance historical order identity conflicts](https://github.com/45s/coinzilla/issues/1851)
**Related infrastructure:** [#1486 — SQLite relational-schema infrastructure](https://github.com/45s/coinzilla/issues/1486)

## Purpose and authority

This document is the canonical phased plan for readable, queryable Harvester trading history. Harvester owns its business schemas, migrations, repository ports, mapping, lifecycle projections and operational policy. The `@coinzilla/db` package owns only generic database infrastructure and provider adapters.

The [persistence README](README.md) is the current implementation and safety-boundary reference. This roadmap records delivered phases and the remaining product work; GitHub issues and pull requests remain the live task records.

This roadmap does not authorize exchange activity, change strategy behavior, or make historical data authoritative for trading or recovery.

## Current implementation baseline

- [x] Generic provider-neutral database API, built-in SQLite provider and reusable conformance infrastructure are implemented in `packages/db`.
- [x] Generic SQLite migration integrity/order hardening is complete under [#1486 / PR #1489](https://github.com/45s/coinzilla/pull/1489). This infrastructure does not define Harvester business tables.
- [x] The best-effort `harvester_orders` projection was delivered by [PR #1469](https://github.com/45s/coinzilla/pull/1469), merge commit `39f098000d6c20cb596a9e6700250faa00bbd80e`.
- [x] Relational order/fill schema, versioned Harvester migrations, legacy-order conversion, and live applied-fill persistence were delivered by [PR #1555](https://github.com/45s/coinzilla/pull/1555), merge commit `9611dee32a7d5b3efa6737f6343b8553a2235022`.
- [x] Read-only Binance startup order/trade-history synchronization was delivered by [PR #1557](https://github.com/45s/coinzilla/pull/1557), merge commit `c2b0eba34ea2778be8d70212fd5e2e3144067aa5`; its backwards-compatible pagination contract was delivered by [PR #1559](https://github.com/45s/coinzilla/pull/1559), merge commit `b06f034daecbd2b6dee9ad68b8426ca3bab106cb`.
- [x] TESTNET and LIVE use separate environment-selected SQLite files. The temporary process-ID smoke-test write and trading-session-ID projection were removed.
- [x] Routine environment-scoped online backups, restore checks, bounded retention and backup-file permissions were delivered by [PR #1567](https://github.com/45s/coinzilla/pull/1567), merge commit `5f1d4a035941db8a7e0d6cd3c401299ab3c6ef21`.

The legacy `harvester_orders` collection remains part of the compatibility/dual-write period. Its records are cumulative order snapshots, not individual executions. Never convert cumulative quantities or repeated order snapshots into fabricated fill rows.

## Non-negotiable boundaries

1. **Ownership:** Harvester owns all trading-history tables, schemas, migrations, repository ports, mapping and business persistence. Do not add Harvester tables or trading concepts to `packages/db`.
2. **Exact values:** prices, quantities, quote amounts and commissions retain exact decimal representations. Never round-trip financial values through JavaScript floating-point arithmetic.
3. **Stable provenance:** scope every order and fill by environment, provider instance/type and account. Never merge TESTNET and LIVE or different provider instances/accounts.
4. **Order identity:** use the exchange broker order ID scoped by environment, provider instance/type, account and market whenever present. Treat clientOrderId as a correlation attribute that Binance permits reusing after the previous order is FILLED. While pending, use a provisional market-scoped identity and require the same market and creation facts on acknowledgement; do not infer cross-symbol client-ID uniqueness from undocumented behavior.
5. **Fill identity:** use the provider's actual stable execution/trade ID within its environment, provider instance/type, account and market scope. Do not deduplicate only by order ID, timestamp, price or quantity.
6. **No fabricated history:** never derive individual fills, prices, fees, execution times or ownership from cumulative order quantities or lifecycle snapshots. Unknown facts remain unknown.
7. **Non-blocking persistence:** order/fill observers use bounded asynchronous work. SQLite writes must not block broker submission, user-data processing, fill application, accounting, Journal publication/flush or trading readiness. Persistence gaps remain diagnosable and must not become trading failures.
8. **Authority:** OrderRegistry remains authoritative for in-process order state and ownership. Journal remains ordered lifecycle evidence. ADR-0001 Operational State Store remains separate and unchanged. Trading-history tables are reporting/history projections, not restart restoration, order adoption, replay or trading authority.
9. **No scope resurrection:** do not reintroduce process-ID persistence, runtime-session-ID projection or a `sessions` table. No `errors` table is included in this workstream; error persistence needs a separate purpose, redaction, duplication and retention decision.
10. **Migration safety:** preserve existing `harvester_orders` history through verified, idempotent migration and retain the source during the compatibility period. Follow the backup, integrity and rollback procedure in the [persistence README](README.md).
11. **Exchange boundary:** history synchronization is read-only. It must not place, cancel or amend orders. It does not establish account-wide or historical-market completeness.

## Relational model delivered

| Table | Meaning | Identity / constraint |
| --- | --- | --- |
| `orders` | Latest canonical snapshot for one exchange order | Market-scoped environment/provider/account/exchange order ID; provisional client identity only while the exchange ID is absent |
| `fills` | One row per actual exchange execution | Environment, provider instance/type, account, market and provider trade ID |
| `fill_commissions` | Actual commission facts associated with a fill | Fill ID and commission ordinal |
| `history_sync_cursors` | Last fully persisted order/trade IDs for a configured market | Environment, provider instance/type, account and symbol |

Financial values are stored as exact decimal text. Missing values remain SQL `NULL`; a reported zero remains distinct from unknown. A fill links to an order through exact market-scoped exchange order identity when available; clientOrderId is checked but never used to merge two exchange orders. Strategy/position/cycle attribution remains nullable unless immutable ownership is established. See the [persistence README](README.md) for complete column semantics, migration behavior, indexes, provenance and rollback instructions.

## Delivered phases

### Phase 1 — Relational order/fill foundation and safe order-history migration

**Status: Complete — PR #1555.**

- Added Harvester-owned physical `orders`, `fills` and `fill_commissions` tables with versioned migrations and repository adapters using the public `@coinzilla/db` API.
- Migrated existing `harvester_orders` snapshots into relational `orders` with verified backup, source validation and idempotent conversion. The source collection remains available during dual-write compatibility.
- Preserved scoped identities, exact decimal values, nullable facts, known provenance and attribution.
- Did not synthesize fills from cumulative order quantities.

### Phase 2 — Persist actual live executions and commissions

**Status: Complete — PR #1555.**

- Persisted canonical applied fills as individual execution rows, with exact execution facts and scoped provider/account/environment/market identity.
- Persisted actual commission amount and asset in `fill_commissions`; missing exchange-supplied quote valuation remains unknown rather than estimated.
- Kept persistence on a bounded best-effort observer path. Queue overflow or write failure is observable and does not reverse or block successful fill accounting.
- Identical execution replay is idempotent; conflicting immutable facts for the same scoped execution identity are treated as an integrity failure.

### Phase 3 — Startup exchange-history synchronization

**Status: Complete — base implementation in merged PR #1557, broker pagination in merged PR #1559, and configured-market failure isolation/record-level diagnostics in merged PR #1659 (merge commit `524d76905e06135269784bec1fdf2a03e779a583`).**

- Runs a read-only Binance order/trade-history scan for each configured execution market during startup, after market metadata initialization and before trading-engine activation. It is not a separately invoked import command.
- For each configured market, completes order-history synchronization before fill-history synchronization. If the order scan fails, that market's fill scan is skipped to preserve the order-linkage prerequisite; later markets are still attempted. A fill-scan failure also leaves later markets eligible for synchronization.
- Advances each cursor only after every record in its page is persisted. Interrupted pages safely replay through idempotent persistence.
- Refreshes the oldest stored non-terminal order on subsequent startups so an order that fills while Harvester is offline can still be discovered after the forward cursor advances.
- Persists unfilled order observations as well as executions, with explicit `exchange_history` provenance. Ambiguous order/fill linkage fails closed.
- A failed scan reports per-market partial diagnostics and remains best-effort; it does not reverse accounting or change order ownership/readiness authority. Failures include the history type/stage, original page cursor, 1-based record position, exchange order/trade identity, conflicting field, bounded existing/incoming immutable values and sources, reconciliation decision, recoverability, coverage-incomplete status, underlying error code, and last successfully persisted identity. The existing `runtime_errors` projection stores only allowlisted/redacted fields; the full stack/cause remains in session JSONL logs.

**Coverage limitation:** synchronization covers only configured execution markets and exchange-available history. It does not prove account-wide, delisted/unconfigured-market or exchange-retention completeness. Orders are not adopted, strategy ownership is not inferred, and process-restart restoration is not enabled.

## Planned phases

### Phase 3a — Provider-correct exchange order identity

**Status: Implementation complete — [PR #1849](https://github.com/45s/coinzilla/pull/1849) merged. [Issue #1851](https://github.com/45s/coinzilla/issues/1851) remains open for the unproven original historical row pairing; the synthetic fixture prices are not original evidence.**

- Use market-scoped exchange order IDs as canonical identity; retain clientOrderId only for correlation and provisional pending records.
- Rebuild the v4 relational tables transactionally, preserving order/fill/commission rows and foreign-key links; verify a pre-v5 backup before migration and reject any existing fill whose parent does not match its exact exchange-order identity.
- Link fills by exact exchange order ID and market, including fills that arrive before their order record; fills without an exchange order ID fail validation rather than receiving client-only attribution. Reused client IDs cannot cross-link executions.
- Compare decimal facts with exact decimal arithmetic: equivalent string representations are accepted without rewriting the persisted representation, while genuinely different immutable values remain fatal. Keep history coverage incomplete on any page failure.
- Exact prior-row broker IDs and price values are not present in the recovered runtime logs or Library files. The committed fixtures use the observed ZRO/DOGE identifiers with explicitly synthetic prices; do not claim the original persisted row pair is independently proven.

### Phase 4 — Strategy-cycle attribution

**Status: In progress — verified live-order ownership propagation is tracked by [#1669 / PR #1669](https://github.com/45s/coinzilla/pull/1669).**

- The current slice passes immutable OrderRegistry ownership through `order.submitted`, `order.updated`, `order.cancelled`, and `order.cancel_failed`; relational fills inherit attribution only through the verified market-scoped exchange-order relationship, with clientOrderId checked when supplied.
- This does not infer or backfill ownership for legacy, exchange-history-only, external, or unknown records. It does not introduce a strategy-cycle entity or lifecycle; that remains separate work.

- Define a Harvester-owned strategy-cycle identity and lifecycle only when the actual domain model and event sequence support it.
- Attribute orders/fills only from immutable strategy ownership captured at order creation/registration, not current configuration, symbol or timestamp inference.
- Keep attribution nullable for legacy, external and unknown ownership.
- Specify partial fills, mixed ownership, replacement orders, cancellations and late-fill behavior.
- Report unattributed records separately; never fabricate ownership.

### Phase 5 — Historical analytics and reporting

- Build read-only queries/projections for order counts, execution counts, executed quantities, gross quote flows, commission totals by asset and completed strategy-cycle counts.
- Report orders, fills/executions and completed cycles as separate metrics; they are not interchangeable.
- Define realized PnL only after entry/exit allocation, inventory basis and commission-conversion rules are explicit and tested. Third-asset commissions require a defensible valuation source and timestamp.
- Define holding duration only when entry/exit execution linkage is known.
- Calculate equity and drawdown only from a defensible equity valuation time series; orders and fills alone are insufficient.
- Keep historical analytics read-only and separate from strategy decisions.

### Phase 6 — Operational hardening

**Status: Partially complete — PR #1567 delivered the routine backup and restore-check slice; remaining work is listed below.**

**Completed operational slice — PR #1567:** routine environment-scoped online backups, WAL-safe snapshots, manifest/digest verification, restore checks against a temporary candidate, bounded retention and backup-file permissions are implemented. See the [backup runbook](../operations/trading-history-backups.md) and [persistence README](README.md). Restore verification is not a database cutover; host scheduling remains operator-owned.

Remaining work:

- Enforce permissions on the main database and its directory, not only backup files.
- Add disk-space/WAL monitoring, disk-full and corruption diagnostics/response, and encrypted off-host replication.
- Define retention and archival separately for order/fill business history and operational diagnostics.
- Verify WAL/checkpoint behavior and safe shutdown/backup behavior using operational drills.
- Establish production readiness only after monitoring, failure drills and restore evidence are complete.

## Delivery and scope rules

- Keep each follow-on phase in a focused Harvester-owned issue/PR and update this roadmap when its status changes.
- Keep generic provider infrastructure in `packages/db`; no Harvester schema, SQL or business repository belongs there.
- Do not add account snapshots, strategy-cycle tables, PnL, equity/drawdown, a `sessions` table or a trading-authoritative error ledger without a separately justified and approved scope. The existing `runtime_errors` table is a separate diagnostic-only projection.
- Keep startup history synchronization read-only and best-effort. Do not expand configured-market coverage claims into account-wide completeness.
- Preserve OrderRegistry, Journal and ADR-0001 authority boundaries. No restart restoration, adoption or Journal replay is authorized by this roadmap.
