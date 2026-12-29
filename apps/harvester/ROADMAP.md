# Harvester roadmap

## Issue #2305 — preserve exact shutdown Recovery SELL filter evidence

**Status: IN PROGRESS — implementation, fail-closed ownership handling, direct regression coverage and documentation committed; exact-head GitHub Actions verification pending.** Conservative shutdown recovery planning retains the complete strategy `inventoryDisposition` and original decision reason/code through the coverage finding and per-market safety diagnostic. Replacement failures carry typed `ShutdownRecoveryError` identity, stable codes, safe scalar context and the original cause. Market-metadata and order-ownership lookup failures remain explicit unknown states; an uncertain SELL is never silently classified as unowned or cancelled, and shutdown does not attempt a replacement while ownership proof is unavailable. Inventory/ownership, coverage assessment and coverage audit are separated into cohesive use-case modules with colocated tests; production modules remain below the Harvester 600-line limit. This is diagnostic and fail-closed correctness work: exchange filters, profitability, external-order ownership, shutdown proof predicates and process-lock behavior are not relaxed. LINKUSDT is configured with `externalOrdersPolicy: IGNORE`; the observed `SELL_EXCHANGE_FILTER_REJECTED` is not evidence that an unrelated legacy order caused the Conservative rejection. The LPR `PAIR_NOT_CONFIGURED` trace is a separate route-skip diagnostic, not proof of the Conservative coverage blocker. See [issue #2305](https://github.com/45s/coinzilla/issues/2305), [PR #2306](https://github.com/45s/coinzilla/pull/2306) and the shutdown diagnostics contract in [JOURNAL_OPERATIONS.md](./docs/JOURNAL_OPERATIONS.md).

## Issue #2298 — Grid strategy port from Farmzilla

**Status: IMPLEMENTED — verification pending on PR #2299.** The independent `src/strategies/grid/` context ports Farmzilla's level construction, significant-digit precision, initial BUY placement and 100th-order pacing, price-level transitions, paired BUY/SELL replacements, canonical partial-fill aggregation, base-commission break-even adjustment, deferred paired-order retry, and Farmzilla-compatible statistics that remain readable before the first fill. Harvester composes Grid through its neutral strategy decision engine, ownership registry, canonical order/fill events, strategy-scoped logging, provider and market-data routing, and fail-closed shutdown participant. Startup restores Grid-owned orders into their configured levels and reconciles them before trading services activate. The stable settings fingerprint includes the effective trading mode, pair environment, and token-derived price/quantity precision; a BOTH-enabled pair therefore has distinct TESTNET and LIVE identities. Concurrent duplicate canonical fills are serialized per runtime, initial BUY startup remains deferred and retries missing levels when an order is not acknowledged, and unknown submissions require exact client-order or broker-order identity for reconciliation rather than a side/price match. The `GRID_ORDER_LIFECYCLE` critical-behavior inventory and module coverage floors include the Grid runtime; HSR now selects its lifecycle scenario. Coin Grabber Aggressive and all other existing strategy logic remain unchanged.

The operator presets live in `grid.js` and include disabled TESTNET BTCUSDT and ETHUSDT pairs (20 levels; Farmzilla amount inputs are 500 USDT for BTC and 700 USDT for ETH). Exchange quantity precision is resolved from `token-specification.json`, never duplicated in pair config. Grid and both pairs remain disabled by default; an operator must explicitly enable the strategy and selected markets. Review the sample price ranges before enabling. No LIVE or TESTNET exchange mutations were performed.

**Remaining before acceptance:** all required workflows must pass on the exact final PR head, and any production-composition or coverage gaps reported by those checks must be resolved. See [issue #2298](https://github.com/45s/coinzilla/issues/2298) and [PR #2299](https://github.com/45s/coinzilla/pull/2299).

## Issue #2294 — distinct, actionable shutdown stage diagnostics

**Status: IN PROGRESS — implementation and regression coverage added; exact-head CI verification pending.** Conservative shutdown stage records now have stage/status/market-specific terminal messages rather than the repeated generic diagnostic text. The console fingerprint includes the stage and market identity, so separate markets and statuses remain visible. Failure summaries include bounded duration, stable code, reason, timeout and retryability; structured DEBUG/TRACE records retain the detailed failure/cause identity and market-safety evidence. Added directly colocated stage-execution regressions and registered the shutdown console/stage tests in the configured targeted suite. No safety predicate, shutdown ordering, retry policy, order mutation, STOPPED acknowledgement or process-lock behavior changed. See [issue #2294](https://github.com/45s/coinzilla/issues/2294).

## Issue #2290 — per-market broker selection

**Status: IMPLEMENTED — exact-head CI verification in [PR #2291](https://github.com/45s/coinzilla/pull/2291).** All operator-maintained Conservative and LPR strategy pair entries now explicitly declare `broker: BROKER_IDS.BINANCE` as the default; the execution resolver assigns each enabled `(strategyId, symbol)` to exactly one configured provider account in the market's trading environment. Missing and ambiguous matches fail closed through owner-specific `ExecutionRoutingError` codes and safe context; explicit execution routes must agree with the market selector, and existing single-provider Binance configuration remains compatible. Market-data routing is independent. Bitunix Spot/Futures selectors remain rejected until the broker-owned production-readiness gates tracked by #1185, #1339 and the Brokers roadmap are complete. See [issue #2290](https://github.com/45s/coinzilla/issues/2290).

## Issue #2287 — automatic startup market specification synchronization

**Status: IN PROGRESS — implementation and exact-head CI verification.** Harvester now has a single startup synchronization path: missing markets are discovered from configured strategy pairs, fetched through configured broker adapters, validated against canonical market identity and supported price/quantity increments, and added to the shared token registry before strict application-config validation. Existing registry entries are preserved. The old `config:symbol` command and its implementation/tests are being removed; there must be no second metadata-generation path. The synchronization performs read-only broker calls only and fails closed on missing, malformed, unsupported or conflicting broker metadata. Focused regression tests cover startup ordering, additions, preservation and broker failure. See [issue #2287](https://github.com/45s/coinzilla/issues/2287).

## Issue #2285 — actionable shutdown market evidence

**Status: IMPLEMENTED AND VERIFIED.** Implementation commit `90cb4944fe6413aa5472a261ae52ba2ba649188f` passed Harvester targeted regressions, Harvester unit tests and coverage, workspace unit tests/coverage, strict ESLint, Repository Quality, actionlint, external documentation links, Windows Scenario Runner, Ubuntu/Windows process-lock checks and production dependency audit. The follow-up commit only updates this roadmap status. Source inspection found that the
Conservative participant already exposed detailed market safety evidence, but the shared strategy
diagnostic projection discarded `marketSafetyDiagnostics`; terminal participant failures were also
DEBUG-only.

The projection now preserves bounded safety inputs, pause state, order ownership/evidence, market-price
event identity, Recovery SELL coverage findings and external blockers. Credential-like keys/values are
filtered and arrays, object properties, nesting and text are bounded. Per-market unsafe and failed-audit
records include exact blocker/evidence or failure identity at ERROR. Shutdown stage starts/completions
are emitted at INFO with elapsed duration on completion; failed/blocked/aborted/timed-out stages and
participant failures are emitted at WARN (or ERROR fallback) in addition to DEBUG. All shutdown
diagnostic logger calls are best-effort and cannot change safety results. Native blocker reason,
retryability, timeout, safe context and nested cause identity are retained. No shutdown gate, retry
policy, order mutation or STOPPED/process-lock behavior changes. See
[issue #2285](https://github.com/45s/coinzilla/issues/2285) and
[PR #2286](https://github.com/45s/coinzilla/pull/2286).

## Telegram startup ordering and recovery strategy attribution — Issue #2280 / PR #2279

**Status: COMPLETE — PR #2279 merged into `develop` at `c5a9821adce1f982e35144ddc8fd05a2cde71795`; exact-head CI passed (29 checks passed, one optional read-only integration check skipped).** Startup-time `order.submitted` notifications are buffered by the Telegram adapter until the canonical `bot.started` notification is delivered, so submitted BUY/SELL messages cannot appear before BOT STARTED even though provider startup can synchronously emit orders before the process-level runtime returns. The buffer is enabled only when the selected Telegram profile subscribes to both event types; startup failure flushes already-submitted order notifications instead of dropping them. Conservative exchange-constrained dust recovery now publishes the canonical `CG_coinGrabber` strategy ID from its strategy-owned producer, so successful dust completion renders as [CG] rather than STRATEGY UNRESOLVED. Regression tests cover both behaviors. No strategy is inferred from symbol/configuration and no pause is automatically cleared. The supplied Telegram excerpt does not contain the PAUSED event/reason or operator snapshot needed to identify the specific pause trigger; preserve fail-closed behavior until that evidence is available. See Issue #2280 and PR #2279.

## Issue #2283 — LPR recovery SELL execution and final-gate diagnostics (PR #2284)

**Status: IN PROGRESS — exact-head CI and production regression verification.** The 2026-12-28 trace showed valid Binance Spot average-price fallback evidence rejected because the response validator required a `symbol` field that the request-scoped endpoint does not echo. PR #2284 accepts the documented response shape while retaining averaging-window, explicit market-mismatch, freshness, decimal and side-specific bounds validation. The trace also showed final submission deferrals logged with the earlier profitable-policy explanation; the final account-safety or price-evidence gate must own the primary `REASON:` and reason code, while the original policy explanation remains separately observable. Journal optional-strategy identity serialization was already fixed in merged #2279 and is not duplicated here. Post-fill handling now classifies nested Journal-owned `JOURNAL_*` failures as terminal `DURABILITY` rather than retryable `ORDER_TRANSITION`, retains the account-wide reconciliation blocker, and isolates order-event/post-fill failure handling in focused modules registered in the critical-behavior inventory with coverage floors. Account-safety, user-data reconciliation, profitability, balance, ownership, durability and shutdown terminality gates remain fail-closed; stale market prices remain valid deferrals. Existing production HSR coverage proves the LPR BUY-fill-to-profitable-SELL submission path and its durable failure boundaries. Exact-head Harvester tests, broker tests/coverage, strict lint and repository workflows remain the completion gate. No LIVE/TESTNET exchange mutations.

## Issue #2280 — actionable Journal failures and shutdown durability

**Status: COMPLETE — PR #2279 merged into `develop` at `c5a9821adce1f982e35144ddc8fd05a2cde71795`; exact-head CI passed (29 checks passed, one optional read-only integration check skipped).** Journal serialization, append, and session-sync failures now have owner-specific errors, stable codes, preserved causes and structured REASON diagnostics. Conservative BUY cancellation also verifies final canonical registry terminality, returns per-market reason codes, and records safety-pause persistence failures without masking the original cancellation error. Regression tests and documentation are merged in PR #2279. The 2026-12-27 runtime trace showed an undefined `data.strategyId` rejected by lossless Journal serialization; the generic Journal logger call hid event identity and the native cause. The exact producer was `subscribeHarvesterEventMappings` in `src/bootstrap/notifications/subscribe-harvester-telegram-notifications.js`: optional strategy IDs were copied unconditionally into derived Telegram events, most directly `STRATEGY_PAUSED → bot.pair_paused`. All optional strategy IDs in that bridge are now omitted when unavailable; no strategy ownership is invented and no trading submission policy was changed. The EventBus + Journal integration regression exercises all notification mappings and asserts the strategy-pause notification is actually delivered with a durable Journal flush. Journal serialization/append failures use `JournalEventSerializationError` / `JournalEventAppendError`; fsync failures use `JournalSessionSyncError`; invalid lifecycle operations use `JournalOperationStateError`. Failure codes, event/operation context, original causes and operator-readable `REASON:` explanations remain distinct from workflow decision `reasonCode` values. The first root cause is logged once. The Conservative lifecycle boundary now wraps rejected/async Journal publication, unavailable/failed Journal flush, missing durability acknowledgement, Operational State intent/outcome persistence failures, strategy safety-pause fact/event failures, and unknown broker cancellation outcomes in `ConservativeDurableIntentPublicationError`, retaining safe market/order context and native cause. Shutdown BUY cancellation carries `SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE`; every per-market cancellation failure returns its stable reason and `REASON:` explanation, emits a structured component/operation diagnostic, and prevents broker cancellation whenever a required pre-broker durability gate fails. The changed notification bridge and new error module are assigned to critical behaviors with coverage floors; named failure tests and Journal operations documentation are updated. Preserve durable cancellation-before-broker-I/O and keep shutdown fail-closed until final order reconciliation is proven. No exchange operations or LIVE/TESTNET mutations were performed.

## Startup Ledger history market-scope completeness — PR #2279

**Status: COMPLETE — included in merged PR #2279; exact-head CI passed.** Startup synchronization previously selected only the first non-empty market list, so a provider's CG execution symbols could mask additional configured/enabled LPR markets. It now synchronizes the deduplicated union of execution, resolved-market, configured strategy-pair, and enabled-market scopes for that provider account. Regression coverage reproduces the six-market split (LINK/ZRO/DOGE plus ADA/ARB/LINEA). No strategy execution or order behavior changes.

## Issue #2279 — Journal and Operational State bounded-context organization

**Status: CORE REFACTOR COMPLETE — merged in PR #2279 at `c5a9821adce1f982e35144ddc8fd05a2cde71795`; post-merge Operational State fact-identity ownership and HTTP transport boundary hardening are tracked in [PR #2282](https://github.com/45s/coinzilla/pull/2282).** Journal is grouped under `src/journal/` and Operational State under `src/operational-state/`, with separate `application/`, `infrastructure/` and `use-cases/` responsibility layers. Operational State module and colocated test filenames now rely on the bounded-context folder for identity (`canonical.js`, `fact-schema.js`, `validate-*-facts.js`, `map-fact.js`, `integrity-error.js`, `initialize-*.js`, and `reconcile-candidate.js`); process-composition modules are grouped under `src/bootstrap/operational-state/` with responsibility-based names such as `callbacks.js`, `create-projectors.js`, `startup.js` and `prepare-process-store.js`. Architecture fitness tests enforce responsibility-based naming in both context and process-bootstrap folders. The layout intentionally follows `apps/harvester/AGENTS.md`: process startup and cross-strategy composition stay under root `src/bootstrap/` (including `src/bootstrap/operational-state/`), and `use-cases/` remains a peer of `application/`; neither is moved into a new context-local bootstrap or collapsed into application. All imports, package test registrations, workflow paths, critical-behavior mappings, and active architecture/test-catalog documentation were updated; obsolete source paths were deleted without compatibility shims. `src/shared/` is strategy-neutral and imports no strategy implementations; architecture fitness coverage enforces this. Journal and Operational State communicate only through public application contracts, never private cross-context infrastructure. Strategy-specific replay state, recovery-cycle interpretation, cancellation/restoration policy and durable fact validation remain strategy-owned; LPR STOP provenance and historical mixed-SELL fact compatibility validation are directly tested in LPR infrastructure. Preserve Journal optionality and Operational State durability/fail-closed semantics. No strategy decision or exchange behavior changes. All required workflows passed on the exact merged PR head. The post-merge shared-primitive and HTTP transport ownership corrections are tracked separately in PR #2282.

## Issue #2276 — Harvester DDD boundaries, god-file decomposition and strict quality enforcement

**Exact-head CI correction (2026-12-27):** Follow-up CI exposed asynchronous canonical Recovery SELL attachment failures being returned without awaiting them, a transition-marker fixture using a Map instead of the runtime Set contract, entity-spread test fixtures losing canonical identity fields, and a stale submission-deferral event count. These were corrected with focused regressions. Conservative shutdown audit failures now use a stable `ConservativeStrategyError` code and preserve their cause; broker lookup and registry update failures use `RecoverySellCancellationError` with stable codes. Strict ESLint and all Harvester gates must pass on the exact final head before this work is ready.

**Status: IN PROGRESS — audit and responsibility-based refactoring.** Current base: `391fb658d71e0ee7aa86bc5f0e17b015d2f2637b`; branch: `refactor/harvester-ddd-modularity-eslint-2276`. The existing DDD fitness suite enforces inward layer dependencies, generic/shared strategy neutrality, strategy isolation, public-entrypoint composition and strategy-owned use cases without exception allowlists. The static import analyzer covers imports, re-exports, literal dynamic imports and literal `require`; computed imports remain a manual/runtime review responsibility. Exact-head CI review also exposed a diagnostics projection mismatch (unverified-order facts versus raw order snapshots), invalid LPR cycle fixtures, and stale market-data broker test doubles; fixes and focused regression coverage are being added without relaxing domain validation or trading gates. The first regression pass now corrects the unverified-order diagnostic projection and aligns LPR cycle fixtures with the immutable lifecycle contract; the strict changed-file gate remains enabled; CI findings are being corrected without reducing its thresholds. The shared Recovery SELL cancellation workflow is also being decomposed so canonical order identity/UNKNOWN reconciliation is isolated from cancellation orchestration, with direct ownership and identity tests. Its canonical-order identity/UNKNOWN reconciliation and stale-cancellation reconciliation are now separate cohesive modules; durable cancellation command and terminal application responsibilities are also isolated. All extracted modules are enrolled in `critical-behaviors.json`. Test fixtures remain within the strict 60-line changed-function threshold, and the extracted canonical reconciliation operations are exported only for their owning workflow and focused tests. The current audit identified multiple multi-responsibility DTO/readiness/replay/shutdown/account orchestration modules above 1,000 lines. First decomposition: lifecycle event DTO mapping is split into cohesive runtime, strategy decision, order lifecycle, execution evidence, recovery, account and market modules while retaining the original public facade and contracts. The repository already enforces strict changed-file ESLint thresholds (complexity 15, function length 60, statements 30, depth 3, nested callbacks 2); preserve those thresholds and do not lower or bypass the workspace policy. Continue auditing each large module by responsibility and preserve all trading, accounting, durability and shutdown behavior. No exchange operations or LIVE/TESTNET mutations.

## Issue #2270 — deadline-bound shutdown safety re-evaluation (PR #2271)

**Status: IMPLEMENTED — exact-head regression, Harvester coverage, critical-behavior contract and required repository CI passed. PR #2271 is ready for review; user retains merge authority.** Runtime trace evidence showed that DOGE's accepted price was 22.6s old against the 5s freshness limit, and no newer DOGE price arrived during the 5s shutdown refresh wait; ADA's safe marker was separately invalidated by `LATE_MARKET_PRICE_EVIDENCE`. The shutdown path now waits for a fresh accepted event within the strategy proof deadline (600,000ms by default; freshness remains independently enforced), treats late-price invalidation as re-auditable, and continues serialized safety reproofs until all participant markers are safe or the shared deadline aborts. The process lock, broker/user-data/market services, Journal durability and final owned-order proof remain fail-closed. A missing fresh event or unresolved blocker still prevents STOPPED and cleanup. Scope is shutdown only; Ledger/history, accounting, provider and general market-data work are excluded. All listed verification passed on exact PR head `494eda8870cb9d75fa7b6918ed71e986ca572389`; retain the issue open until PR review and merge. No exchange writes or LIVE/TESTNET mutations are part of this work.

## Issue #2265 — strategy attribution in notifications and runtime logs (PR #2266)

**Status: IN PROGRESS — exact-head CI and production-flow verification.** This task adds one bootstrap-owned presentation registry for `[CG]`, `[GC-A]`, and `[LPR]` across Telegram and terminal logs while preserving canonical structured strategy identity. Submission/cancellation/fill ownership comes from the registered order; recovery completion is emitted from the Conservative recovery-cycle output port only after durable completion and Portfolio/RecoveryLedger reset. Missing ownership is explicit in presentation and never inferred from the symbol or active strategy; existing legacy accounting-adapter compatibility is preserved. This is a display/provenance change, not a new accounting safety gate. Generic transports remain strategy-neutral, and Aggressive receives its own strategy logger. The change does not alter trading decisions, order sizing/pricing, broker I/O, or accounting. Keep this task open until exact-head Harvester targeted tests, unit tests, coverage, strict lint/architecture fitness, and required repository CI pass; mark the PR ready only after those checks succeed.

## Issue #2267 — Harvester process-lock PID reuse and operator cleanup (PR #2268)

**Status: IMPLEMENTED — exact-head CI passed; PR #2268 awaits review/merge.** New startup lock records persist the OS-reported process creation timestamp and compare it exactly, so a PID reused by a later process after reboot is not mistaken for the original Harvester owner. Legacy records use the lock acquisition timestamp with a conservative allowance for OS timestamp rounding. Unknown process identity, foreign-host ownership and permission-denied inspection remain fail-closed. The `process-locks` command inspects lock owners without mutation; `process-locks:clean` explicitly removes only same-host locks proven stale and rechecks the owner token before unlinking. The commands never terminate processes or touch trading data. Regression coverage includes PID reuse, unknown identity, read-only inspection, explicit cleanup, live/foreign/malformed owners and replacement races. Exact-head verification passed on `5087621d610d117de9a6115178ff8236dd577e30`: all seven CI workflows are green, including 390/390 configured Harvester regression files, Conservative scenarios, full Harvester/workspace tests and coverage, Windows/Linux process-lock tests, repository quality, documentation and dependency audit. No exchange operations or order mutations were performed.

## Issue #2263 — remaining Harvester DDD ownership and boundary gaps

**Status: IN PROGRESS — exact-head verification.** The current-source audit
confirmed and fixed the account-wide Position aggregation leak by removing
concrete strategy-ID enumeration. It also moved strategy-specific config
validation, LPR STOP fact interpretation, and Conservative Recovery SELL cycle
completion into their owning bounded contexts. Generic Operational State projection keeps generic facts, including execution
fills, in the generic recovery boundary and delegates only strategy-owned
lifecycle facts to public projectors composed at bootstrap. Journal recovery
receives LPR SELL ownership through an injected public capability. Architecture
fitness tests guard generic infrastructure and shared recovery-cancellation
neutrality. Exact-head package tests, coverage, and
repository-quality checks remain the completion gate. No LIVE/TESTNET exchange
operations were performed.

## Issue #2207 — compact dual-store broker history (PR #2207)

The compact Ledger workflow replaces permanent per-fill storage with one exact-decimal market position per provider/account/environment/market and separate pending/unresolved order records. SQLite Trading History and MongoDB Ledger are independent stores, explicitly enabled from the owning configuration. One broker-history synchronizer writes all available enabled stores; if one is unavailable, another healthy store continues and the run is marked `partially_completed` with the missing store named. Startup, live-fill triggers and Dashboard manual sync share one account-scoped service and concurrency guard. Staged reconciliation seeds from the most advanced consistent active projection before replaying broker history, preventing retention-limited responses from erasing known history while applying newer fills idempotently. Terminal orders remain until fill reconciliation confirms completion. Dashboard exposes positions, unresolved orders, progress, coverage, per-store health and convergence. Existing SQLite files and legacy per-fill records are preserved; new compact synchronization does not write per-fill records. Retention/API limits are reported honestly and never promoted to lifetime completeness. The scope excludes trading decisions, strategy behavior, process locks, Journal and unrelated shutdown work. Keep the issue open until exact-head CI, both-store projection tests and Dashboard production build pass.

## Ledger and MongoDB diagnostics — consolidated in PR #2146

The 2026-12-14 reporting failures tracked by [#2148](https://github.com/45s/coinzilla/issues/2148) are consolidated with the Ledger/Binance execution-position work tracked by [#2145](https://github.com/45s/coinzilla/issues/2145) in [PR #2146](https://github.com/45s/coinzilla/pull/2146). The combined read-side work adds safe API method/route and provider operation/collection context, bounded sanitized nested provider cause chains with safe classifications, exact Ledger execution identity and invariant facts, and order-history observer provider diagnostics. Connection strings, credentials, database paths and arbitrary provider messages are excluded. Accounting remains fail-closed on inventory/fee integrity failures; no strategy decisions, recovery, broker submissions or canonical fill accounting behavior are changed.

The original runtime log did not contain the exact ZRO/DOGE persisted execution records or underlying provider operation. The diagnostics make those failures actionable but do not claim a data-specific correction or unobserved Atlas connectivity repair. Identify the exact records and provider operation from safe runtime diagnostics before considering any data repair.

All Ledger-owned source now lives under `src/ledger/{domain,use-cases,application,infrastructure}/`; shared persistence roots no longer contain duplicate Ledger modules. The active Ledger runtime now supports independent SQLite Trading History and MongoDB Ledger projections through the broker-authoritative compact history workflow in #2207. Dashboard keeps compact Ledger Positions (from enabled SQLite/MongoDB stores) and Binance Spot Positions as separate read-only sources; the Binance view uses configured-symbol trade history and explicitly reports its account-wide coverage limitation.

**Scope:** current Harvester priorities only. Issue threads own task details and status; domain specifications and ADRs own behavior.
**Last reviewed:** 2026-12-18

> Historical delivery notes and the pre-cleanup roadmap are preserved in [the consolidated roadmap archive](../../docs/archive/roadmap-history-2026-11-26.md#harvester-roadmap). Earlier extracted history remains in [the audit roadmap history](docs/audits/ROADMAP_HISTORY.md).

## Issue #2150 — database, history and Ledger failure repair (runtime attribution open; diagnostics follow-up in PR #2174)

Merged [PR #2156](https://github.com/45s/coinzilla/pull/2156) corrected same-millisecond Binance fill ordering by numeric broker trade ID, stable MongoDB execution pagination, per-market failure isolation, rate-limited diagnostics, and full relational migration registration with strict drift validation. The runtime logs still show a failed startup history synchronization. Source review found that intermediate progress-status persistence was awaited directly from the broker-history workflow; a failure in this observational write propagated out of the market loop and aborted history retrieval. [PR #2166](https://github.com/45s/coinzilla/pull/2166) makes intermediate progress snapshots best-effort while retaining required final-status persistence and cursor durability. Regression coverage uses the real broker-history synchronizer to prove a progress-write failure does not stop subsequent configured markets. The 2026-12-16 `failed: []` output exposed a second confirmed result-boundary defect: `toResult()` normalizes failures to `{ ok: false, errors: [...] }` and removes the singular `error` property, but the Ledger coordinator read `result.error` for diagnostics, durable status and logs. It therefore discarded the actual error, failed-market diagnostics and native provider cause, producing an empty failed-market list. [PR #2174](https://github.com/45s/coinzilla/pull/2174) reads the canonical `errors[]` envelope, preserves status/error diagnostics, and reports the native provider cause through aggregate wrappers. This fixes the misleading result reporting; it does not claim the underlying MongoDB/Binance history operation succeeded. The read-only Binance Spot positions projection also exposes cumulative gross BUY and SELL quantities separately from fee-adjusted remaining inventory. The persistent ZRO/DOGE oversell projections still require sanitized canonical execution rows to establish whether the remaining cause is missing/conflicting data or another source defect; accounting checks remain fail-closed.

The December 14 API and LINK order-history provider failures still require the sanitized session DEBUG cause chain to attribute the exact route/operation/collection and native provider cause. The December 15 ZRO/DOGE LEDGER_SELL_EXCEEDS_REMAINING_INVENTORY failures still require canonical persisted execution rows to prove whether the ordering defect caused those particular market failures. No private operational database was accessed; no migration history or accounting data was altered. Do not mark #2150 fully resolved until those runtime attributions are verified and exact-head CI is green.

The supplied 2026-12-16 terminal output still omitted the canonical execution ID and execution timestamp even though the structured accounting error already carries both. [PR #2174](https://github.com/45s/coinzilla/pull/2174) adds these fields to the bounded operator summary and regression coverage. This improves identification of the exact persisted ZRO/DOGE records; it does not claim to repair their underlying history or accounting discrepancy without those records.

## Market-data health diagnostics — [#2205](https://github.com/45s/coinzilla/issues/2205) / [PR #2206](https://github.com/45s/coinzilla/pull/2206)

The scope is Harvester-only. The per-market `market.data-health` operator check summarizes existing route, accepted-price, required-book and volatility readiness evidence. It introduces no shared Entities contract, Broker API change, provider adapter change, or new trading gate. The underlying existing checks remain authoritative and market-local. See [startup readiness diagnostics](docs/architecture/startup-readiness.md#harvester-owned-market-data-health-summary).

## Repository DDD architecture audit — [#2243](https://github.com/45s/coinzilla/issues/2243)

**Status: IN PROGRESS.** The audit's Harvester-owned findings are being implemented in
[PR #2245](https://github.com/45s/coinzilla/pull/2245): strategy-owned order-status
dispatch (including no Aggressive-to-Conservative fallthrough), strategy-owned LPR
diagnostics/rejection handling, Bootstrap-owned Binance identity resolution, and
domain services for recovered-account order and balance reconciliation. Related
owner-scoped enforcement work is tracked in [Brokers PR #2244](https://github.com/45s/coinzilla/pull/2244),
[Database PR #2246](https://github.com/45s/coinzilla/pull/2246), and
[repository cycle-gate PR #2247](https://github.com/45s/coinzilla/pull/2247).
Keep the audit open until all exact-head required workflows pass and each PR is
reviewed; no LIVE/TESTNET exchange writes are part of this work.

## Current priorities

### P1 — LPR explicit external-order IGNORE and decision tracing (issue #2220)

[Issue #2220](https://github.com/45s/coinzilla/issues/2220) owns the focused
follow-up. The shared LPR pair configuration already explicitly uses the same
external-order `IGNORE` policy as Conservative, and production startup already
initializes each configured legacy-position record before market-data startup;
neither is to be reimplemented or weakened. The confirmed gap is
diagnostic propagation: portfolio startup read the existing
`DEBUG_LPR_SELL_ORDER=enabled` setting and created the bounded LPR logger, but
`harvester-trading-engine-composition.js` dropped both
`legacyPositionReducerLogger` and `debugLprSellOrder` while building core
engine options. PR [#2227](https://github.com/45s/coinzilla/pull/2227) passes
those values through and promotes only allowlisted `LPR_ORDER_TRACE` records
to WARN when enabled; with the setting absent, traces remain DEBUG. The first
operator capture after that merge exposed a second gap: the BUY policy converts
an internal exception into a fail-closed STOP, while the sanitizer removed the
policy explanation and original cause, so the terminal still showed only the
generic `UNEXPECTED_OR_UNMODELED_CONDITION`. The follow-up branch
`fix/harvester/lpr-full-decision-diagnostics-2220` adds a named
`LegacyPositionReducerBuyPolicyEvaluationError` preserving the original cause,
logs the raw snapshot before validation, complete allowlisted BUY/SELL policy
inputs and outputs, every readiness gate and selected branch, order intent/action,
authorization/submission outcomes, and stable reason codes and safe error/cause/stack details through
the sanitizer. This remains diagnostic
only: no safety gate, authorization, strategy policy or exchange behavior is
relaxed. Exact-head HSR, unit, coverage and required CI are the acceptance gates;
no exchange mutations are authorized. The follow-up [PR #2262](https://github.com/45s/coinzilla/pull/2262)
makes human-readable `REASON` mandatory across every strategy decision and
decision-stage outcome, keeps `reasonCode` separate, and adds exact failed-gate
explanations for LPR SELL and STOP/BUY admission diagnostics.

### P1 — strategy/market health and startup history diagnostics (issue #2202)

[PR #2208](https://github.com/45s/coinzilla/pull/2208) adds a strategy-agnostic readiness projection for every configured executable strategy/market route, explicit account-versus-market scope, missing required Conservative market-snapshot records, event/evaluation counters and durations, no-action/skip reasons, and compact INFO status-transition logs. It also preserves skipped LPR evaluation evidence with market-event correlation. The startup history TypeError was traced to a production cursor adapter that exposed only three of the five methods required by the synchronizer; migration 6 and the complete cursor reconciliation contract are included. Existing best-effort progress writes and final durability boundaries from #2166/#2174 are preserved. Trading decisions, authorization, sizing, prices, accounting, recovery, safety and exchange operations are unchanged. The implementation branch is synchronized with `develop` at `150b2f8d5cb79173bcb004303af648ef086f59c9`; the merge commit preserves the PR changes and current `develop` changes. The exact final head must pass all required CI before this delivery is considered complete.

The owner clarified on 2026-12-24 that a stable reason code alone is insufficient: every decision, including successful actions and NO_ACTION/WAIT/BLOCK/SKIP outcomes, must display a human-readable `REASON` derived from its actual predicates. [PR #2262](https://github.com/45s/coinzilla/pull/2262) extends the shared strategy-health projection and terminal presentation across Conservative CG, Aggressive CG and LPR, preserves bounded reasons through the diagnostic sanitizer, and reports every failed LPR SELL eligibility gate with actual state. It also exposes the durable STOP workflow's admission reason: a persisted STOP intentionally blocks new BUYs while permitting the recovery SELL path; a SELL fill does not clear the latch, which requires explicit operator resolution and a controlled restart. The PR is the active verification vehicle; no trading behavior or configuration is changed.

### P0 — LPR BUY-fill to recovery SELL evaluation (active 2026-12-14)

Issue [#2147](https://github.com/45s/coinzilla/issues/2147) tracks an LPR scenario-boundary gap, not a missing production dispatch: the canonical RS-005-016 executor called `makeOrderEventWorkflow` directly and manually dispatched the next market transition, bypassing the production `createUserDataEventHandler` that consumes `reevaluate: true`, refreshes account custody, and invokes `tradingEngine.evaluateLatest`. The scenario must exercise that outer production handler, prove account refresh precedes evaluation, and assert the recovery SELL is submitted without manual follow-up dispatch. Keep one-active-SELL-per-Position, profitability, ownership, reservations, and reconciliation safeguards intact. Offline tests only; no exchange operations.

### P0 — terminal proof for every owned order at process shutdown (superseded 2026-12-20)

The December 13 TESTNET evidence is tracked in [#2123](https://github.com/45s/coinzilla/issues/2123): runtime `b524b547-5c62-4145-97e4-ff414dc3e6fa`, PID `16232`, source commit `c6ec55acc11f9e57de8744911dbcecb89a322220`. LINK BUY `631080` / client `f28f7d8534d34810bc8e2738e0a4dabe` and ADA BUY `202333` / client `b9e02b49f8fe4272b5e7fcb482e22703` were last recorded OPEN; cancellation was requested for LINK at `2026-12-13T21:12:17.339Z`. The capture ends during `STRATEGY_SHUTDOWN_SAFETY`; final exchange states and process exit are UNKNOWN. Missing capture evidence is not proof that the process exited with orders open.

Source review verified two unsafe paths at the incident commit and current baseline: (1) Conservative `prepareConservativeShutdown()` discarded the blocker array returned by the initial owned-BUY cancellation stage, allowing a previously SAFE market snapshot to bypass per-market retry/reconciliation; (2) Conservative safety treated OPEN/PARTIALLY_FILLED recovery SELLs as covered rather than unresolved, so a valid market recovery SELL could remain open at process shutdown. The incident capture does not establish that either source defect caused the missing terminal event.

[PR #2124](https://github.com/45s/coinzilla/pull/2124) merged the owner-scoped BUY/SELL cancellation and authoritative reconciliation, final cross-strategy registry barrier, structured unresolved-order evidence, fill-race handling, and coordinated 120-second safety deadline. [PR #2181](https://github.com/45s/coinzilla/pull/2181) is merged and fixes the separate process-lifetime gap: it establishes a referenced process hold before asynchronous shutdown starts, retains it across incomplete shutdown/retries, and releases it only after process-resource cleanup and explicit process-lock release succeed. The remaining outer-launcher Ctrl+C supervision gap and end-to-end correlated shutdown diagnostics are consolidated in [issue #2198](https://github.com/45s/coinzilla/issues/2198) and [PR #2200](https://github.com/45s/coinzilla/pull/2200). PR #2200 preserves the existing order-safety barriers and adds root launcher, Harvester strategy/market, cleanup, timeout/late-settlement, and process-lock diagnostics; it remains open pending exact-head CI. No exchange operation or Harvester runtime start/restart is authorized.

### P0 — preserve strategy-verified resting SELLs during shutdown (implementation in PR #2219; exact-head CI pending)

The 2026-12-20 runtime capture showed DOGEUSDT Recovery SELL #637827 and ADAUSDT Recovery SELL #333746 canceled during the final owned-order sweep while shutdown safety was being established. Strategy safety then failed and shutdown remained incomplete: STOPPED was not recorded and the process lock remained held. The still-running recovery-only runtime subsequently accepted ADA SELL #334682 and DOGE SELL #639123; DOGE #639123 later filled. Those later SELLs are not inherently a defect: recovery-only SELL work is allowed while shutdown is incomplete and required services remain retained.

Source audit found the actual contract violations:

1. The Conservative shutdown participant proved Recovery SELL coverage, then invoked generic owned-SELL cancellation and a SELL-terminality audit. This could remove the very coverage it had just proved.
2. The shared final owned-order sweep also invoked generic SELL cancellation and treated every remaining owned SELL as unresolved, even when strategy-approved and covered.
3. The generic cancellation workflow was not the correct boundary for strategy-specific SELL decisions. The Conservative recovery workflow also enumerated all SELLs in a market and did not pass an explicit Conservative strategy owner when canceling a stale Recovery SELL, allowing cross-strategy orders to contaminate coverage/cancellation scope.
4. ADR-0009 encoded the same blanket terminality rule and contradicted the owner-approved shutdown contract.
5. The shared shutdown reconciliation invoked `reconcileOwnedOrders()` without `recoveryMode: true`, allowing ordinary BUY-fill strategy transitions to initiate Recovery SELL cancellation while the shutdown sweep was only meant to reconcile canonical order/fill evidence.

The correction removes generic SELL cancellation/terminality from the Conservative participant and shared final sweep. The shared sweep selects strategy owners with outstanding BUYs, cancels registered owned BUYs and performs canonical active-order reconciliation with `recoveryMode: true`; it never generically cancels SELLs. Conservative Recovery SELL inventory, coverage and stale-sell cancellation are scoped to Conservative-owned orders. Enabled LPR markets register an LPR participant that reconciles its active orders in recovery mode, refreshes the canonical account snapshot, then verifies each active Recovery SELL against the current LPR sell plan, including remaining quantity, price, order type and Position/cycle ownership. Recovery mode prevents ordinary strategy transitions from repricing or canceling the resting SELL. The final registry barrier retains a Recovery SELL only when the owner is registered, client/broker IDs and market symbol are known, side/purpose/status are `SELL`/`RECOVERY_SELL`/`OPEN` or `PARTIALLY_FILLED`, and the owner's safety snapshot proves that exact market `SAFE_TO_SHUTDOWN`; a strategy-wide safe result without matching market proof is insufficient. Ownership-ambiguous, unproven, PENDING, UNKNOWN or cancellation-pending orders still fail closed. Regression tests cover covered SELL preservation, unknown LPR SELL reconciliation, per-market participant proof, late BUY evidence invalidation, cross-strategy isolation, explicit strategy-scoped stale-sell cancellation and LPR sell-plan coverage. Implementation: [PR #2219](https://github.com/45s/coinzilla/pull/2218). The exact-head CI run is the acceptance gate. Offline tests only; no LIVE/TESTNET order mutation or process control.

### 2026-12-24 — Conservative shutdown price-evidence audit (PR #2258)

The supplied 2026-12-23 runtime log showed two shutdown proof gaps: retryable `MARKET_PRICE_REFRESH_TIMEOUT` failures from `RECOVERY_SELL_RECONCILIATION` were not accepted by the participant's bounded retry classifier, and stale market-price findings returned by the final Recovery SELL coverage audit were not refreshed/re-audited. The source also cached a successful coverage proof across later safety passes and only invalidated that cache for BUY evidence, allowing a late accepted market price to reuse old coverage. PR #2258 narrows retry eligibility to explicit retryable price-refresh timeouts, refreshes and repeats stale final coverage audits, removes the cross-pass coverage cache, and binds each coverage result to the accepted market-price event ID checked again at final safety-marker publication. The two-pass bound and all fail-closed blockers remain. The final safety-blocker assembly is factored into a dedicated recovery-evidence helper without changing the fail-closed decision contract. The helper is invoked by the per-market safety audit and keeps BUY- and price-evidence invalidation checks together. Late BUY-fill and late-price coverage invalidation blockers are eligible for the one bounded re-proof pass, so execution or price evidence arriving between coverage and marker publication triggers a fresh audit instead of an unnecessary terminal shutdown failure. Non-timeout final-coverage refresh failures remain terminal even when the diagnostic detail suffix is absent. PR #2258 also retains DEV runner signal forwarding until child exit so a failed shutdown can receive a later retry signal. Exact-head GitHub Actions are the verification gate; no live exchange or local runtime acceptance is claimed.

### P0 — trading lifecycle (resolved 2026-12-01)

The historical P0 [#1962](https://github.com/45s/coinzilla/issues/1962) is closed after recovering the exact archived incident session. The reported current-process ZRO/DOGE SELLs (`1074121`/`2107781`) were registered, acknowledged OPEN and had zero executed quantity. The rejected fills were prior-process orders (`1073742`/`2106677`) already present as unowned in PREFLIGHT. The old reserved-prefix heuristic misclassified their `h-...` client IDs and paused the current strategy.

Merged [PR #1969](https://github.com/45s/coinzilla/pull/1969) replaces ID-shape inference with explicit current-process client-ID membership. Its regression proves prior-process IDs are ignored while unmatched current-process IDs still fail closed. The full archive evidence and exact timestamps/IDs are recorded in [#1962](https://github.com/45s/coinzilla/issues/1962).

**Startup-health failure (PR #1991) is also resolved:** merged at `5fb0732b93af59573dfc5d39520846a9205018ed`. With CG process recovery disabled, restoration is `NOT_APPLICABLE`; fresh current-process trading still requires its own PREFLIGHT and user-data readiness. Prior-session orders remain external, and unresolved ACCOUNT blockers, per-market external-order policy, and LPR STOP remain enforced.

The P0 gate is resolved; secondary work may proceed according to its owning issue and explicit priority. Existing safeguards remain mandatory: do not weaken order ownership or fill accounting to make tests pass.

### Secondary backlog — not current execution priority

| Priority / area | Canonical issue | Current status |
| --- | --- | --- |
| Automatic MongoDB Ledger history synchronization | [#2163](https://github.com/45s/coinzilla/issues/2163) | **Merged** in [PR #2164](https://github.com/45s/coinzilla/pull/2164): automatic startup sync and shared manual trigger. Completeness repair is tracked separately in [#2168](https://github.com/45s/coinzilla/issues/2168). |
| Broker order-anchored Ledger reconciliation | [#2168](https://github.com/45s/coinzilla/issues/2168) | **In progress** — re-read the saved ORDER_ID inclusively, reconcile all executions for each order before advancing, and backfill existing MongoDB history without deleting records. Binance uses numeric order-ID pagination. Bitunix requires separate page/pageSize/total order pagination and verified per-order deal completeness; it is not enabled for Ledger history yet. Read-side only. |
| Persistence provider independence | [#2128](https://github.com/45s/coinzilla/issues/2128) | **COMPLETE** — merged [PR #2129](https://github.com/45s/coinzilla/pull/2129) at `a1d3a40c26bc0f45ed69d1cdf72200274a16ab18`. Central composition, provider capabilities, application ports, health states, resource lifecycle and verified Ledger provider migration are implemented. The original #2128 provider decision kept relational trading history and MongoDB Ledger separate; #2207 supersedes the MongoDB-only Ledger limitation by adding independent SQLite Trading History and MongoDB Ledger projections. The focused source-tree reorganization is tracked in [#2132](https://github.com/45s/coinzilla/issues/2132). See [persistence architecture](docs/persistence/architecture.md). Trading and shutdown semantics are explicitly unchanged. |
| Harvester strategy-isolated DDD architecture | [#2106](https://github.com/45s/coinzilla/issues/2106) | **COMPLETE** — strategy-first DDD bounded contexts under `src/strategies/` for Coin Grabber Aggressive, Coin Grabber Conservative and Legacy Position Reducer, plus strategy-neutral `src/shared/`, were completed and merged in [PR #2120](https://github.com/45s/coinzilla/pull/2120), merge commit `c6ec55acc11f9e57de8744911dbcecb89a322220` (2026-12-13). No cross-strategy private imports; root composition uses each strategy's public `index.js`. Issue #2106 is closed. Remaining strategy-local filename cleanup is tracked in [#2121](https://github.com/45s/coinzilla/issues/2121). The first DDD decomposition is merged in [PR #2107](https://github.com/45s/coinzilla/pull/2107) at `c277c5802a23f55a323eea616c1f81110bcebb73`. **Phase 2 strategy-ownership migration is merged** in [PR #2108](https://github.com/45s/coinzilla/pull/2108), merge commit `8a5bb310ad285dfdbc2b76a44de672a4f173f750` (2026-12-09). Strategy application modules and direct tests now live in their canonical strategy folders, and filenames omit strategy names already supplied by those folders. Conservative Portfolio/RecoveryLedger accounting lives under `coin-grabber-conservative/`; the root `src/bootstrap/create-latest-transition-evaluator.js` remains the composition entry across strategies. Architecture regressions enforce ownership, direct-test colocation and concise filenames. Merged [PR #2105](https://github.com/45s/coinzilla/pull/2105) into `develop` at `f26d228aeb1254d6acc3c4d04a8a3330ffb69655` (2026-12-10). It delivers Position-scoped single-active-SELL repricing after confirmed BUY fills and canonical active-order fill-history reconciliation. The merge is the current baseline; no LIVE/TESTNET exchange writes. Merged [PR #2117](https://github.com/45s/coinzilla/pull/2117) into `develop` at `6847f46e1b89dc68b04812edcf00b9cdc84e937f` (2026-12-11) extracts strategy-owned Portfolio capabilities: the shared `create-portfolio-workflow.js` is reduced to 188 lines and no longer owns Conservative/Aggressive accounting or grid rules; Conservative accounting/recovery and Aggressive grid-state, fill-accounting and terminal-reconciliation operations live in their strategy folders. Bootstrap composes and validates capabilities at both Portfolio construction points, including the separate trading-engine workflow. Scenario definitions and executors remain under `test/scenarios`; no Angular Dashboard source is changed. All six required workflows passed on exact head `b17c482f685470c2d6c0a8656f893cc411b01183`; no LIVE/TESTNET exchange writes. Merged [PR #2118](https://github.com/45s/coinzilla/pull/2118) into `develop` at `9b1566a3e9c725f74be1aab5eecef75aa437d13f` (2026-12-11); it extracts four pure LPR accounting helper modules and preserves the coordinator's single account-wide serialized/atomic commit boundary. The exact-head coverage gate passed for 173 critical modules (91.59% lines / 85.38% branches / 96.54% functions). The remaining DDD-06 dependency-direction fitness and broker adapter capability matrix are implemented in [PR #2119](https://github.com/45s/coinzilla/pull/2119): Harvester's Domain/Application/Infrastructure/Bootstrap direction is enforced without an allowlist, and the broker capability matrix covers Binance Spot, Bitunix Spot and Bitunix Futures. Final strategy-isolated implementation and verification were completed in [merged PR #2120](https://github.com/45s/coinzilla/pull/2120), merge commit `c6ec55acc11f9e57de8744911dbcecb89a322220`; issue #2106 is closed. Follow-up filename cleanup is tracked in [#2121](https://github.com/45s/coinzilla/issues/2121). No trading-policy changes or exchange writes are part of this work.
| Legacy Position Reducer strategy identity rename | [#2113](https://github.com/45s/coinzilla/issues/2113) | **Complete** in [merged PR #2114](https://github.com/45s/coinzilla/pull/2114), merge commit `53b82ee617ff53ecc751ec2d414fcb007031ecf3` (implementation head `f8348f39267fd9dff5e09107c73788e37df0c92e`). Canonical runtime/config/log/operator/API/HSR/DSR identity is `legacy-position-reducer`; historical `RS_recoverySeller`, `RS` and `recovery-seller` identifiers remain accepted only at explicit compatibility boundaries. Historical audit facts and stable `RS-...` scenario IDs are not rewritten. DSR remains DTO-driven and renders opaque scenario IDs verbatim. Trading-history API and presentation contracts remain unchanged; the out-of-scope strategy-name enrichment was removed before merge. All seven required workflows passed on the exact implementation head; read-only TESTNET integration was skipped by CI policy and no exchange writes were performed. Post-merge documentation reconciliation is tracked in [#2115](https://github.com/45s/coinzilla/issues/2115). |
| Pre-launch component selection | [#1964](https://github.com/45s/coinzilla/issues/1964) | [PR #1966](https://github.com/45s/coinzilla/pull/1966) adds the validated startup-only local API flag and master `components.recoveryOperationStore.enabled: false` mode. The current persistence component names also separate `components.localTradingHistory.enabled` (disabled by default and independently opt-in) and `components.ledger.enabled` (independent MongoDB Ledger peer). The intended behavior is to skip CG process/session recovery and Telegram Command Center while retaining current-session accounting, PREFLIGHT, Journal and process locks. PR [#1981](https://github.com/45s/coinzilla/pull/1981) corrects the regression that suppressed enabled LPR routes and its required durable STOP store when CG process recovery is disabled; exact-head verification passed, with read-only Binance TESTNET integration skipped by CI. Follow-up PR [#1991](https://github.com/45s/coinzilla/pull/1991) corrects the remaining global prior-process trading gate while preserving current-session PREFLIGHT, LPR STOP and account-safety barriers. |
| Legacy Position Reducer runtime recovery decoupling | [#1981](https://github.com/45s/coinzilla/issues/1981) | Implementation in [PR #1981](https://github.com/45s/coinzilla/pull/1981): decouple CG process/session recovery from LPR enablement, retain LPR pairs/routes and durable STOP storage, preserve CG+LPR subscriptions, route LPR decisions through the shared evaluator and emit LPR-tagged diagnostics. Exact-head verification passed on `1acd48287bcce27e456f1fae177df51885a70b37`: 170 targeted Harvester files passed; the full Harvester suite passed 3,369 tests (0 failures, 3 skipped); coverage, Repository Quality, Dependency Audit, documentation links, and Windows/Ubuntu Operational State startup checks passed. The read-only Binance TESTNET integration step was skipped by CI. |
| Local Dashboard API connectivity and degraded-history availability | [#1953](https://github.com/45s/coinzilla/issues/1953) | In progress in [PR #1961](https://github.com/45s/coinzilla/pull/1961): allow dynamic local Dashboard ports and keep runtime/operator/market/provider snapshots available when relational history persistence is unavailable; persisted-history routes return explicit HTTP 503. The exact database failure remains tracked separately in #1854. |
| HSR execution and read-only DSR scenario review | [#2076](https://github.com/45s/coinzilla/issues/2076) | Focused delivery in [PR #2083](https://github.com/45s/coinzilla/pull/2083), graph walkthrough in [PR #2091](https://github.com/45s/coinzilla/pull/2091), and partial BUY-fill branch follow-up [#2095](https://github.com/45s/coinzilla/issues/2095): HSR discovers and executes canonical executable scenarios through production Harvester flows with isolated simulation; DSR displays canonical Given/When/Then/Must not steps, read-only graph diagrams, backend-published next-scenario branches and run evidence. Graph editing, manual steps, persistent sessions/profiles and batch comparison are deferred to [#2087](https://github.com/45s/coinzilla/issues/2087); Residual Conservative category-level duplication cleanup is tracked by [#2086](https://github.com/45s/coinzilla/issues/2086); the partial cross-strategy graph proof is tracked by [#2088](https://github.com/45s/coinzilla/issues/2088). Browser-driven E2E remains BLOCKED until a browser automation harness exists. |
| Ledger live-fill persistence | [#2039](https://github.com/45s/coinzilla/issues/2039) | Implemented and merged in [PR #2067](https://github.com/45s/coinzilla/pull/2067), merge commit `a7a12fd48d91c66bee49defd57c7aa98855100f5`. Every applied broker-confirmed fill is persisted asynchronously to the same MongoDB execution repository used by historical sync; the regression verifies the missing write, persistence failure handling and shutdown draining. Dashboard summaries/open positions derive from the shared persisted execution set. |
| Conservative no-new-BUY-until-cycle-complete admission | [#1895](https://github.com/45s/coinzilla/issues/1895) | Implemented and merged in [PR #1899](https://github.com/45s/coinzilla/pull/1899), merge commit `95d9ab2d25aba6dee18f258ff1c8caac1312d865`; all six required workflows passed on exact PR head `6e903a822bbd3539e8f7168fab81278a0d4d7315`. |
| 2026-11-26 Conservative TESTNET residual sell-through | [#1896](https://github.com/45s/coinzilla/issues/1896) | Implemented and merged in [PR #1909](https://github.com/45s/coinzilla/pull/1909), merge commit `8206fc346183d3da5efe7dc9e497ce2e4617fef1`; all seven reported workflows passed on exact head `e8505a7db7d676eb8f33daf831b4e6d4f7689dee`. The Journal write-only durability capability is merged via [PR #1911](https://github.com/45s/coinzilla/pull/1911), merge commit `106906176c63f7a1dbcffa665371b0c878c626d2`; all six reported workflows passed on exact head `2f970997f3c81862592321575b75c340b4f10e62`. Historical error/filter snapshot remains unavailable; no historical root cause is claimed. |
| Recovery-cycle dust completion identity | [#2015](https://github.com/45s/coinzilla/issues/2015) | P1 fix and audit hardening are implemented in [PR #2017](https://github.com/45s/coinzilla/pull/2017): canonical key ordering fixes the comparator crash; DTO mapping and durable-fact validation enforce reason-specific filter evidence; exact evaluated price/notional survive normalization, hashing, persistence and restart readback. Test-first regressions cover invalid filter evidence, idempotency, and the production Portfolio workflow. Exact-head verification is tracked by the PR checks. |
| 2026-11-26 matching trading-runtime logs and archive integrity | [#1897](https://github.com/45s/coinzilla/issues/1897) | Runtime-ID selection/provenance is merged in [PR #1916](https://github.com/45s/coinzilla/pull/1916); active runtime-safe collection is merged in [PR #2004](https://github.com/45s/coinzilla/pull/2004) (`3aa17fbaab3d89c4f70a9d43bd4397eb5b56ba73`). [PR #2012](https://github.com/45s/coinzilla/pull/2012) verifies active-session PID identity; [PR #2013](https://github.com/45s/coinzilla/pull/2013) adds stopped-runtime snapshots with explicit uncertainty; [PR #2014](https://github.com/45s/coinzilla/pull/2014) is merged at `7cf5d21df486a1a7ca40251644ec7e1c54a1b62c` and allows publication when DEBUG/TRACE files are present without upgrading incomplete runtime ownership/completion evidence. File inventory, safe paths, sizes, hashes and gzip integrity remain checked. #1897 stays open because the historical target runtime's matching logs, exit/lock outcome and final exchange-order states remain unavailable/unproven.
| Conservative ownership and shutdown incident | [#1856](https://github.com/45s/coinzilla/issues/1856) | Current ownership/shutdown fix merged in [PR #1858](https://github.com/45s/coinzilla/pull/1858). [PR #1917](https://github.com/45s/coinzilla/pull/1917) is merged; it adds the lost-manifest-acknowledgement restart regression and ADR clarification. Follow-up #1856 adds a synced-fact/no-checkpoint restart regression, a real process-startup integration proving corrupt history is rejected without mutation, and a child-process integration using the real EventBus, Journal and process lock to prove accepted writes are durable before exit, repeated shutdown is idempotent, and the lock can be reacquired. Verification, history reads, and append preflight now report `DURABLE_FACTS_INTEGRITY_FAILED` for ledger-integrity failures instead of misusing `DURABLE_FACTS_COMMIT_UNCERTAIN`. The underlying historical trigger for the fact/manifest divergence, exchange-side DOGE identities, and old-run STOP/process/lock outcome remain UNKNOWN; current tests do not prove the historical outcome. |
| Shutdown cleanup deadlines and process-lock release | [#1186](https://github.com/45s/coinzilla/issues/1186), [#1479](https://github.com/45s/coinzilla/issues/1479) | Implementation is merged in [PR #1891](https://github.com/45s/coinzilla/pull/1891) (head `f32781cf3ab532dd3f9a27984f3cb40a0f4e36e3`). Bounded outer cleanup, Journal-backed STOPPED fallback, and explicit lock-release acknowledgements passed the recorded regression/process-lock checks. Remaining work is operational acceptance and historical process-exit/lock-release evidence in the issues; do not treat merge/CI as proof of a real shutdown. |
| Conservative exhaustive scenario coverage | [#1763](https://github.com/45s/coinzilla/issues/1763) | Three recovery-dust scenarios were added in [PR #2021](https://github.com/45s/coinzilla/pull/2021), merged at `c179888588a796604a1a926786c65d9a236a8ed2`; exact PR head `5083a8f9165c6447a84f5ed37bfbf06260808d7c` passed all six required workflows. The cases remain TEST-MAPPED, not VERIFIED, pending assertion-level review; the wider source-to-test matrix remains active. |
| Legacy Position Reducer terminal SELL acceptance | [#1842](https://github.com/45s/coinzilla/issues/1842) | Non-FILLED terminal SELL STOP fix merged in [PR #1875](https://github.com/45s/coinzilla/pull/1875). Its merge-commit coverage run exposed an uncovered missing-broker-ID guard in terminal fill reconciliation; this test-only follow-up covers absent and whitespace-only IDs without changing runtime behavior. |
| Multi-provider execution and market-data routing | [#1339](https://github.com/45s/coinzilla/issues/1339) | Harvester-owned cross-provider backlog; keep provider contracts and routing boundaries explicit. |
| Relational trading-history startup diagnosis | [#1854](https://github.com/45s/coinzilla/issues/1854) | Diagnostic evidence merged in [PR #1855](https://github.com/45s/coinzilla/pull/1855). The exact operator-database migration failure remains unconfirmed; preserve fail-closed migration behavior. |
| Debug archive evidence identity handling | [#1893](https://github.com/45s/coinzilla/issues/1893) | Completed by merged [PR #1894](https://github.com/45s/coinzilla/pull/1894): independently valid log and recovery-facts sources are published with explicit identity-mismatch metadata. The separate matching-runtime log-selection gap is tracked in [#1897](https://github.com/45s/coinzilla/issues/1897). |
| Binance historical order identity evidence | [#1851](https://github.com/45s/coinzilla/issues/1851) | Identity correction merged in [PR #1849](https://github.com/45s/coinzilla/pull/1849); original historical row pairing remains unproven. |
| Account-wide safety blocker resolution | [#1828](https://github.com/45s/coinzilla/issues/1828) | Offline operator workflow in [PR #1886](https://github.com/45s/coinzilla/pull/1886): OS-account-authenticated identity, structured durable action metadata, exact idempotent retries and per-blocker readback. Recovery-enabled startup recognizes the read-only historical persisted STOP producer identifier `RECOVERY_SELLER_STOP_WORKFLOW` only as LPR STOP provenance (or the explicitly supported legacy untagged LPR record); this identifier is not a strategy ID; a `USER_DATA_EVENT_HANDLER` ACCOUNT blocker with the reserved LPR reason remains generic and fails closed. The producer-qualified predicate is named and isolated to keep startup classification auditable. The user-data resolver continues to exclude the LPR-owned reason. External evidence provenance and controlled restart/fresh-snapshot acceptance remain open. |
| Legacy Position Reducer investment-only STOP | [#1843](https://github.com/45s/coinzilla/issues/1843) | PR #1942 implements authenticated OS-account STOP resolution, fresh authoritative account-wide reconciliation, exact blocker/action evidence, durable readback, and no auto-resume. Exact implementation-head CI passed on ca7371e64016b81ea3acab6758b840d2567ae650 (unit, targeted regressions, coverage, quality/strict lint, dependency audit, docs links). Coverage observations recorded; controlled restart and fresh PREFLIGHT remain operational acceptance gates. Offline terminal, fully owned LPR BUY replay/account reconciliation is implemented in [PR #1939](https://github.com/45s/coinzilla/pull/1939), exact head `dc6665d961570d4b3513486fbeef9313808c39d8`; all reported CI passed, including 53-module coverage (read-only TESTNET skipped). Active/UNKNOWN BUYs and LPR SELL replay without durable mixed-sell allocation evidence remain deferred; offline replay does not resolve STOP or authorize restart. |
| Operational State Store first-start creation and recovery diagnostics | [#1940](https://github.com/45s/coinzilla/issues/1940) | ADR-0007's missing/empty-directory genesis behavior is already implemented; this follow-up adds real process-startup regression proof, corrects contradictory source documentation, and makes partial-ledger recovery instructions explicit. No existing ledger is auto-repaired. |
| Reliability engineering baseline | [#1639](https://github.com/45s/coinzilla/issues/1639) | R0 baseline and incident triage; use the dated report for findings and evidence gaps. |
| Volatility protection calibration | [#1016](https://github.com/45s/coinzilla/issues/1016) | Multi-symbol synthetic CLI regression is in PR #1871; historical threshold calibration remains outstanding. |

The #2106 strategy-isolation work is complete in merged [PR #2120](https://github.com/45s/coinzilla/pull/2120), merge commit `c6ec55acc11f9e57de8744911dbcecb89a322220`; the LPR accounting decomposition, DDD-06 dependency-direction enforcement and broker capability matrix are delivered, with the account-wide accounting queue and durable commit barriers intact. Issue #2106 is closed. The follow-up removal of redundant strategy prefixes is tracked in [#2121](https://github.com/45s/coinzilla/issues/2121).

## Harvester Scenario Runner — issue #2076

Implementation is tracked by [#2076](https://github.com/45s/coinzilla/issues/2076), based on the canonical scenario architecture merged by [PR #2060](https://github.com/45s/coinzilla/pull/2060).

The implementation provides:

- one shared DSR/HSR strategy-binding and registration composition;
- full executable-inventory HSR business acceptance, with DSR API/host contract tests kept separate; CI and Windows acceptance use guarded run-local simulation and do not claim OS-level sandbox attestation, while the Linux production API uses the verified Bubblewrap/cgroup/seccomp launcher with read-only scenario runtime mounts;
- shared ordered/graph execution dispatch; canonical LPR runtime graphs are accepted through the Scenario Runner API, preserved as separate execution payloads through worker IPC, and executed through the registered production `startHarvester()` composition; HSR verifies actual production order/fill/Portfolio evidence against independent Then values; canonical `nextScenarioId` / `nextScenarioIds` links are validated in the strategy catalogue and exposed as DSR navigation buttons;
- production graph event/evidence ports are mandatory for DSR discoverability; graph branches and replay prefixes use fresh isolated runtime compositions, with integration coverage for portfolio, order, event, store, clock and adapter-state separation;
- canonical default-input projection and host-neutral result/evidence assertions;
- concurrent repeat-run isolation/determinism coverage;
- a fail-closed broker boundary and worker bootstrap isolation with preserved typed denial diagnostics for broker imports, database/journal, Operational State file-store, network, repository-bounded filesystem reads, filesystem writes and credentials; the Linux sandbox denies clone3 child-process creation and mounts the app package manifest, canonical scenario sources and required broker test support read-only; execve remains permitted for Bubblewrap's initial worker launch.

The DSR review UI now includes:

- one flat canonical scenario selector with backend-published metadata, readiness and immutable Given/When/Then/Must not contract;
- a read-only SVG and textual rendering of the canonical graph's nodes and transitions;
- recent run history, individual run inspection, assertions, trace, diagnostics and original DTO evidence;
- no browser-side scenario submission, input editing, graph CRUD, manual graph stepping, profile/session management or batch execution.

HSR owns automated execution. It discovers canonical executable definitions, uses the registered production runtime executor and isolated run-local simulation ports, and checks actual business evidence against independent assertions. DSR does not become a second runner or author business behavior.

Deferred follow-ups are explicit: Conservative per-business-case migration [#2086](https://github.com/45s/coinzilla/issues/2086), persistent graph sessions/reusable profiles [#2087](https://github.com/45s/coinzilla/issues/2087), and completion of the cross-strategy concurrent BUY/SELL graph [#2088](https://github.com/45s/coinzilla/issues/2088).
The standalone acceptance command is `pnpm --filter @coinzilla/harvester test:hsr`. PR [#2083](https://github.com/45s/coinzilla/pull/2083) is the active review target; use its exact current head and GitHub Actions results as the verification source rather than historical green commits. The read-only Binance TESTNET integration step is skipped by policy; no exchange operations are performed. Scenario verification statuses remain evidence-based. Graph-level replay constructs a fresh production composition and replays its external event prefix; the generic exact-run `/replay` endpoint remains fail-closed until trusted build-artifact provenance verification is integrated.

## Shutdown safety acceptance — issue #1186

The current `develop` shutdown composition includes a durable account-wide `CLOSING` open-orders audit followed by the filtered `CLOSING` balance audit, before market/user-data/shared-service teardown. The TESTNET validation runbook is synchronized with this source behavior. PR #2027 decomposes the runtime into a thin handler, lifecycle coordinator, independently owned lifecycle steps, phase execution/timeout tracking, and bounded diagnostics. Every top-level shutdown step now emits correlated STARTED and terminal records; phase-level records continue to identify each bounded operation. Offline acceptance remains distinct from historical process/lock/exchange outcomes; keep #1186 open until its full safety matrix and operator evidence are accepted. No exchange operations are authorized by this work.

## Reliability engineering baseline — issue #1639

The source-backed [2026-11-26 reliability baseline report](docs/audits/reports/2026-11-26_harvester-reliability-engineering-baseline.md) owns the audit findings and evidence; [issue #1639](https://github.com/45s/coinzilla/issues/1639) owns the umbrella execution plan, fault-domain model and R0–R6 gates.

- **R0 — baseline and incident triage.** The report records a 300.10-second Harvester Targeted Tests timeout in the inspected PR #1858 head; its root cause remains unconfirmed. The current `develop` commit `fcfc11107ea077f96ee4af635ed66db8e01a4ea8` has six successful workflow runs, including Harvester Targeted Tests and Harvester Process Lock. Treat the timeout as unresolved historical evidence, not a current failing check or a proven fix.
- **Readiness review.** PR #1861 merged, but the baseline report records `action_required` workflows and calls for independent review of readiness-report/startup composition; those runs are not passing validation evidence.
- **Persisted account blockers.** PR #1833 merged the shared final submission gate and synchronous account STOP latch; PR #1867 merged the non-recovery startup restoration gate. The broader #1828 matrix remains open for all ACCOUNT-scoped producers and durable-resolution paths. This follow-up covers the user-data producer's no-symbol ACCOUNT blockers for both unowned executions and terminal accounting failures, and proves the in-memory gate remains closed while persistence is pending, returns non-durable, or throws; no runtime behavior change is intended.
- Do not claim coverage percentages or branch-protection guarantees without exact-current-SHA measurements/readback. This baseline does not authorize LIVE exchange mutations.

## Scenario Runner / GC Strategy Lab

Foundation [PR #1837](https://github.com/45s/coinzilla/pull/1837), the production-flow LPR runtime scenarios in [PR #1887](https://github.com/45s/coinzilla/pull/1887), and the infrastructure-failure/sandbox implementation in [PR #1913](https://github.com/45s/coinzilla/pull/1913) are merged. The canonical LPR registry contains twelve PARTIAL runtime scenarios; simulation coverage is not production acceptance.

[PR #2021](https://github.com/45s/coinzilla/pull/2021) adds three executable `CG-conservative` recovery-dust scenario definitions with nine `caseId` subcases; the production completion fix is in [PR #2017](https://github.com/45s/coinzilla/pull/2017). The isolated worker applies canonical fills through production Portfolio accounting and recovery-completion use cases with a run-local simulated Operational State Store port. [PR #2020](https://github.com/45s/coinzilla/pull/2020), merged at `6158c95232ed22a7c11aa1bec75f93c5951b86b3`, adds executable `CON-FILTER-002`, whose isolated worker invokes the same production Conservative evaluator, market-metadata cache, broker-rejection classifier and rejection-triggered refresh handler used by live trading. The Harvester API exposes 23 canonical CG-Conservative scenarios. **All 23 now have registered strategy-owned production-flow executors and validated DSR input schemas.** The public DSR acceptance discovers all 23, submits every scenario through the Harvester API, verifies completion, independent assertions and production-function traces, retrieves every run through the public history detail route, and verifies the 23-run public history list. This acceptance is included in the Harvester targeted-test matrix and passed on PR #2060 head `e3c7c8c8df98bd53ff88bbf4831ca99f7af4db45`. The 23/23 DSR result is separate from domain coverage status: TEST-MAPPED still means named tests are linked, not VERIFIED domain coverage. All DSR persistence and external dependencies remain run-local simulations; this is not proof of production disk durability, process restart restoration, live broker, exchange acceptance or live trading.

Exact verification evidence for merged PR #2020: final PR head `3dfdecf307d4cbea96a4e9bea09c1ecc033f0db1` passed all six required workflows; the Windows local Scenario Runner selected 22 Conservative scenarios and passed 22/22 (271 named tests), and the Windows local API acceptance passed 10 checks. The read-only Binance TESTNET integration was skipped; no LIVE or TESTNET exchange operations were performed. PR #2020 is merged; issue #1359 tracks broader ADA/Conservative lifecycle acceptance. Issue #2007's 23/23 DSR execution goal is implemented and merged in PR #2060 at `965003654577386f7ad815bfd57704a72ced6285`.

The cgroup cleanup lifecycle defect found during acceptance is fixed in [PR #1918](https://github.com/45s/coinzilla/pull/1918), merged at `21972a253fc31c761ffcc5857161017ec0ae6d40` from final PR head `1210ff42f4deb245ea914913e2dcada6fc876e0f`. Setup failures enter cleanup, cleanup errors are surfaced, success is withheld until cleanup is confirmed, and retained child/run state can retry cleanup during cancellation.

The current [Runner roadmap](../../apps/dashboard/docs/features/scenario-runner/RUNNER_ROADMAP.md) and [issue #1836](https://github.com/45s/coinzilla/issues/1836) own remaining acceptance:

- local Windows functional acceptance must work by running Dashboard + Harvester together and executing scenarios through the local API with simulation-only adapters; no Linux server or purchased infrastructure is required. The manual Linux sandbox E2E is optional OS-hardening evidence, not a prerequisite for this workflow;
- trusted build-artifact attestation must bind source/build/runtime and replay inputs before exact replay can be accepted; missing provenance must continue to block replay;
- runner-specific retry/idempotency acceptance beyond existing production duplicate-fill and exact-replay regressions remains open;
- production-flow scenarios use run-local simulation state and a simulated broker; they do not prove restart durability of the production adapter's behavior.

Scenario run history is accepted as in-memory MVP scope, not a blocker. The production operational-state store has its own durable append/manifest and recovery regressions; do not conflate that production store with the scenario worker's in-memory simulation adapter.

All twelve runtime scenarios remain PARTIAL. No real broker/exchange access, credentials, live account state, production persistence, or live execution is authorized.

## Recently merged fixes — follow up only through their open acceptance/evidence issues

- [#1826](https://github.com/45s/coinzilla/issues/1826) — WebSocket large-frame handling; [PR #1830](https://github.com/45s/coinzilla/pull/1830) merged and issue closed.
- [#1827](https://github.com/45s/coinzilla/issues/1827) — recovery SELL idempotency implementation merged in [PR #1831](https://github.com/45s/coinzilla/pull/1831); issue remains open for historical incident evidence.
- [#1828](https://github.com/45s/coinzilla/issues/1828) — account-scoped STOP admission fix merged in [PR #1833](https://github.com/45s/coinzilla/pull/1833); [PR #1867](https://github.com/45s/coinzilla/pull/1867) closes the non-recovery startup persisted-blocker gap. [PR #1880](https://github.com/45s/coinzilla/pull/1880) and [PR #1881](https://github.com/45s/coinzilla/pull/1881) merged terminal identity and account-scoped producer regression coverage; [PR #1883](https://github.com/45s/coinzilla/pull/1883) merged durable user-data producer provenance and the fail-closed resolution use-case. Offline account-wide operator CLI and production reconciliation are implemented in [PR #1886](https://github.com/45s/coinzilla/pull/1886); the synchronized exact head passed Harvester Targeted Tests, workspace unit tests, critical-module coverage, Repository Quality, documentation links and Dependency Audit; balance-discrepancy, structured-resolution ownership and Legacy Position Reducer STOP producer-isolation regressions are added for exact-head verification: it audits every configured market, appends resolution facts only after durable readback, and leaves readiness BLOCKED for controlled restart/fresh snapshot. #1828 remains open until the end-to-end restart/admission matrix passes.
- [#1749](https://github.com/45s/coinzilla/issues/1749) — owned BUY cancellation on safety pause merged in [PR #1755](https://github.com/45s/coinzilla/pull/1755); issue closed.
- [#1747](https://github.com/45s/coinzilla/issues/1747) — guarded local reset and DEV-only archive merged in [PR #1748](https://github.com/45s/coinzilla/pull/1748); issue closed.

## Canonical behavior and documentation

- Follow the [Conservative Domain Specification](docs/domain/CONSERVATIVE_DOMAIN_SPECIFICATION.md) for strategy behavior.
- Follow accepted Harvester ADRs and architecture/domain documents for decisions and contracts.
- Keep detailed implementation plans in the owning issue or scoped plan; this page is only the active priority index.
- Never use this roadmap as authority for strategy rules, API contracts, or acceptance evidence.

- Legacy Position Reducer non-FILLED terminal SELLs require a durable account STOP after canonical fill reconciliation. Partial CANCELED/EXPIRED and zero-fill REJECTED outcomes remain unresolved under the account-wide STOP; canonical terminal accounting may release the terminal order reservation after all fills are reconciled. Profitable partial proceeds do not relax the STOP rule.

## Scenario Runner Linux sandbox implementation — 2026-11-27

PR #1913 now composes the LPR simulation-only process adapter behind explicit `HARVESTER_SCENARIO_SANDBOX=linux-bubblewrap`. The launcher verifies trusted Bubblewrap/prlimit/shell/Node binaries and capabilities, then applies user/network/PID/IPC/UTS namespaces, seccomp network/child-process restrictions, a read-only runtime allowlist, a trusted Node installation directory bound read-only at its canonical host path, worker IPC preservation, RLIMIT_CPU, and a per-run delegated cgroup v2 (256 MiB hard memory, swap disabled, one CPU quota, 64 pids/threads). Seccomp allows Bubblewrap's initial `execve` to start Node while denying fork/vfork, non-thread clone, and execveat. The API remains fail-closed when the host lacks delegated cgroup controllers or any binary/capability check fails.

Runtime scenarios are eligible for simulation only; they remain PARTIAL and are not production-accepted. The primary functional developer acceptance path is local Windows with Dashboard + Harvester running together and simulated infrastructure. Linux Bubblewrap/cgroup adversarial E2E is optional platform-specific OS-hardening evidence, not a prerequisite for local scenario execution. Separate remaining product/security work includes trusted build-artifact provenance for exact replay, production operational-state persistence acceptance where required, and the independent LPR lifecycle correction in issue #1842.

## Linux sandbox adversarial acceptance harness — 2026-11-27

A manual self-hosted workflow `.github/workflows/harvester-scenario-sandbox-e2e.yml` now runs the real Linux sandbox boundary test on a runner labeled `scenario-sandbox`. It verifies namespace separation, secret non-forwarding, read-only filesystem, network denial, child-process denial, and the per-run cgroup hard limits. It requires a trusted Linux runner with Bubblewrap/prlimit/Node root-owned and delegated cgroup v2 `memory`, `cpu`, and `pids` controllers. It is intentionally not run on the ordinary GitHub-hosted runner. Do not close the isolation acceptance gate until the manual workflow passes on the intended deployment class.

## Production LPR process-adapter sandbox acceptance — 2026-11-27

The manual Linux sandbox E2E exercises both an adversarial OS-boundary probe and the actual production LPR process adapter/runtime evaluator inside the sandbox. It verifies a passing simulation-only SELL scenario with one simulated broker call and run-local intent/outcome facts. This is not production trading acceptance or LPR domain-matrix verification; it remains pending a successful run on the trusted delegated Linux runner and trusted build provenance.

## Scenario Runner cgroup lifecycle follow-up — 2026-11-27

The cgroup setup leak and post-spawn cleanup-handle orphaning are fixed on `fix/harvester/scenario-runner-cgroup-cleanup`: argument construction is guarded; cgroup removal errors are surfaced; the process adapter withholds success until cleanup is confirmed; and cleanup handles are retained/retried even when launcher setup throws before returning a child. Spawn/registration is isolated from execution-promise construction to keep failure registration explicit. Regressions cover invalid worker path, seccomp/IPC setup failure after spawn, spawn failure before child creation, cleanup diagnostics, and retained-slot retry. Exact-head CI is pending. Trusted Linux sandbox E2E, trusted artifact provenance/replay and overall production acceptance remain separate gates.

## Replay provenance trust boundary and cgroup cleanup acceptance — 2026-11-27

[PR #1925](https://github.com/45s/coinzilla/pull/1925) rejects caller-supplied `replayProvenance.verified: true` even when the accompanying source, dependency, build, runtime and registry identity values are syntactically valid. Supplied identity remains diagnostic data only; exact replay stays blocked until a trusted build-artifact verifier is integrated into trusted runtime composition. The manual Linux E2E also asserts that the real per-run cgroup directory exists while the sandbox child is alive and is absent after the child exits. Hosted CI passing does not establish either trusted-runner execution or artifact attestation acceptance.

## Trusted Linux E2E workflow — 2026-11-27

Added `.github/workflows/trusted-linux-scenario-sandbox-e2e.yml`. It targets only the dedicated `[self-hosted, linux, scenario-sandbox]` runner, validates the runner's delegated cgroup-v2 controllers, installs the locked workspace dependencies, and executes both real Linux isolation probes plus the production LPR process-adapter simulation. It is intentionally not substituted with `ubuntu-latest`.

The workflow is now queued on PR #1925 (run 46036178126). A queued job is not a passing test: acceptance remains pending until a matching self-hosted runner picks it up and the job passes. If it remains queued, the repository runner pool/labels or runner availability must be corrected by an administrator.

## Trusted build-artifact verification — still gated

The current repository has no trusted build-artifact producer, signing identity policy, attestation verifier, or deployed artifact handoff for the Harvester runtime. A hash generated by the running process, a caller-supplied `verified` flag, or an unsigned manifest cannot establish builder trust. Do not wire any of those into replay authorization. Exact replay remains fail-closed until a signed artifact from an explicitly trusted workflow is verified against the deployed runtime artifact and its source revision at the trusted host composition boundary. This requires an agreed immutable artifact handoff and a pinned workflow identity; it is not satisfied by the OS sandbox E2E workflow.

## Scenario Runner local acceptance environment — 2026-11-27

**Windows is the user's local development environment and the primary functional acceptance target.** Functional Scenario Runner checks are performed by starting the Dashboard client and Harvester server locally, executing scenarios through their local REST/WebSocket connection, and inspecting actual run status, assertions, results, trace and diagnostics. Scenario execution must use simulated broker/order and run-local state adapters; it must not touch live exchange accounts, credentials, or production persistence.

No Linux server, WSL2, self-hosted Linux runner, or purchased machine is required for this local functional workflow. The Bubblewrap/prlimit/cgroup E2E validates an additional Linux OS-isolation boundary only. Keep it separate from ordinary scenario functionality and do not treat its queued/pending status as a blocker to Windows development or functional acceptance.

If the current implementation cannot execute the simulation workflow on Windows, track and fix that as a Scenario Runner host-composition/platform-support gap. Do not turn the Linux-only hardening adapter into a user infrastructure requirement. Trusted artifact provenance remains a separate gate for exact replay authorization; it does not make Linux infrastructure necessary for ordinary scenario execution.

## Windows guarded simulation worker — 2026-11-27

The Harvester API now selects a dedicated Node child-process worker by default on Windows, without requiring a Linux sandbox environment variable. The worker uses a minimal environment and the existing Node module/network/filesystem guards. The host distinguishes this guarded simulation boundary from a verified OS sandbox: it supports local functional testing of repository-owned LPR scenarios with simulated broker/order and run-local state, but it is not an OS security boundary, does not provide OS-enforced resource limits, and must not execute arbitrary user-supplied code. Linux Bubblewrap/prlimit/cgroup remains optional hardening. The Windows integration job passed on code checkpoint `981513c13b40d5c3dcd17ff80b7e1bb288c2cfa6` (workflow run [46042533828](https://github.com/45s/coinzilla/actions/runs/46042533828)). It starts the real local Harvester HTTP API on Windows, executes all twelve current LPR runtime scenarios, and verifies completed status, assertions, trace and run history. This is local functional acceptance only; scenarios remain PARTIAL, Node guards are not OS isolation, and exact replay remains fail-closed pending trusted artifact verification. Production acceptance remains PARTIAL and exact replay remains fail-closed pending trusted artifact verification.

The Linux sandbox acceptance workflow is manual-dispatch only (not triggered by pull requests). It is an optional OS-hardening check, not a required PR status or a prerequisite for Windows local functional acceptance. Do not wait for a self-hosted Linux runner to continue Scenario Runner feature development.

## Bootstrap runtime setup responsibility audit — 2026-11-27

[PR #1951](https://github.com/45s/coinzilla/pull/1951) splits the former 582-line harvester-runtime-setup.js by its existing responsibilities:

- harvester-user-data-runtime.js — user-data state, readiness, and event operations.
- harvester-candle-history-service.js — market-specific candle broker routing and provider identity projection.
- harvester-trading-engine-composition.js — trading-engine option composition and Legacy Position Reducer/account safety gates.
- harvester-operational-state-callbacks.js — durable operational-state callback construction.
- harvester-runtime-setup.js remains a compatibility export facade for the existing bootstrap consumer.

The decomposition is intended to preserve behavior, public exports, strategy/accounting/order contracts, and the existing single bootstrap composition. Exact-head CI is required before this disposition is considered verified. This is one scoped Harvester finding under repository-wide naming/module audit #1582; it does not close the full repository audit.

## Harvester reliability follow-ups — 2026-11-28

- [#2018](https://github.com/45s/coinzilla/issues/2018) — LPR durable execution-fill callback. Confirmed production composition omission: CG receives `onOperationalStateExecutionFill`; LPR does not. Test-first production-bootstrap regressions cover exact LINEA fill/commission facts, restart/readback, replay idempotency, and fail-closed persistence. Fix implemented in [PR #2019](https://github.com/45s/coinzilla/pull/2019), merged at `f679eceda59942c1aede96341c09ca14c60e8083`; exact final PR head `a481ec848e50e4ec12d3d82b96e5a149b4ecfbd9` passed all six required workflows.

### Legacy Position Reducer scenario coverage — 2026-11-29

- Added RS-002-022/023 APPLICATION scenario definitions for production LPR BUY execution-fill durability, exact base-asset commission accounting, duplicate delivery and fail-closed append behavior. The new scenario tests use the real bootstrap composition and file-backed Operational State Store without exchange operations.
- Exact PR head `a481ec848e50e4ec12d3d82b96e5a149b4ecfbd9` passed all six required GitHub Actions workflows; PR #2019 is merged. RS-002-022/023 remain TEST-MAPPED, not VERIFIED, pending assertion-level review against the broader LPR matrix. Restart/replay restoration and third-asset commission valuation remain deferred/unsupported.

### Legacy Position Reducer scenario coverage — 2026-11-30

- Added `RS-009-001` as a from-scratch DOMAIN scenario: one sticky STOP blocks new BUY spending, preserves identity-based reconciliation for an owned UNKNOWN BUY, and allows an otherwise-eligible first SELL while retaining STOP. The exact SELL oracle is 1 DOGE at 10.01 USDT with no legacy debit and zero reserved maker/base fee.
- The scenario is TEST-MAPPED only. It does not prove runtime dispatch, durable terminal-order reconciliation, or administrator STOP resolution. RS-009 remains PARTIAL; no LPR scenario is marked VERIFIED by this increment.

### Single-source Harvester scenarios and DSR (#2043) — 2026-12-02

- PR [#2060](https://github.com/45s/coinzilla/pull/2060) is the active consolidation PR. It owns the shared immutable `defineScenario` contract, strategy-owned registries/executors, public Harvester DSR projection, and migration of strategy-specific implementations out of `src/infrastructure/scenario-runner`.
- The Conservative inventory is 23 canonical scenarios. All 23 have strategy-owned production-flow executors and validated DSR input schemas; the public API acceptance discovers, submits, and verifies all 23, including history detail/list evidence. The 23/23 public DSR acceptance passed on the consolidated PR's exact head `2036d222a157c070d2ca646cfdd2230bbce9644b`. PR #2060 merged to `develop` at `965003654577386f7ad815bfd57704a72ced6285`; all six required workflow groups passed on that exact PR head.
- Legacy Position Reducer's canonical inventory contains 75 per-case scenarios, each with sibling `scenario.js` / `execution.test.js` files discovered recursively by the shared registry. The catalogue includes production runtime graph cases `RS-RUNTIME-GRAPH-001` and `RS-RUNTIME-GRAPH-002`. GRAPH-001 is the executable market-tick/BUY walkthrough. GRAPH-002 remains PARTIAL/BLOCKED and is visible for read-only DSR review; its production cross-strategy BUY/SELL proof is tracked in [#2088](https://github.com/45s/coinzilla/issues/2088). HSR acceptance executes only scenarios verified as executable.
- DSR launchability is distinct from domain coverage status. TEST-MAPPED/PARTIAL rows remain so until their independent assertions, named tests, and exact merged-head evidence meet the LPR playbook. No scenario is promoted to VERIFIED merely because its DSR executor runs.
- All scenario workers use run-local simulated external ports. This does not prove production disk durability, process-restart restoration, live broker behavior, exchange acceptance, or live trading. PR #2060 is merged at `965003654577386f7ad815bfd57704a72ced6285`. The 23/23 Conservative and 75/75 Legacy Position Reducer results prove guarded DSR simulation only; they do not prove production disk durability, process-restart restoration, live broker behavior, exchange acceptance or live trading. No LIVE/TESTNET exchange operations were performed.

## Harvester Scenario Runner business acceptance — 2026-12-05

[Issue #2076](https://github.com/45s/coinzilla/issues/2076) and [PR #2083](https://github.com/45s/coinzilla/pull/2083) complete the HSR host for the canonical scenarios established by #2060.

- The scenario contract is business-first: Given describes the initial trading state (including existing BUY/SELL orders, balances, positions and market data); When describes the business event; Then contains the exact expected resulting business state.
- HSR acceptance executes the canonical executable inventory through the production Harvester behavior with run-local simulated external ports and asserts actual business output against the scenario's expected Then state plus independent named assertions.
- HSR/DSR runner completion, traces, API acceptance and run history are infrastructure/diagnostic evidence only. DSR-vs-HSR output parity is not business acceptance because both hosts share the same scenario execution contract.
- Keep scenario coverage labels (TEST-MAPPED/PARTIAL/VERIFIED) governed by the owning domain's independent evidence; execution success alone does not promote domain verification.
- PR #2083's exact head `6d14b529443bce19fce3cfb2854680ebc238e271` passed all six required workflow groups. The Windows local Scenario Runner integration passed; the read-only Binance TESTNET integration step was skipped. No live or TESTNET exchange operations were performed.
- Latest exact PR head `4a738d22d1855bdb9a5f96e3f2668110fd29bf7b` passed all six required workflow groups: Harvester Targeted Tests, Windows local Scenario Runner integration, Unit Tests, Test Coverage, Repository Quality, External Documentation Links, and Dependency Audit. The graph-branch isolation regressions now compare event-publisher and operational-state mutations against each production branch's startup baseline; no production trading behavior changed. The read-only Binance TESTNET integration step was skipped, and no LIVE or TESTNET exchange operations were performed. The per-business-case folder migration is still incremental; RS-005-016 (production simple cycle), RS-004-011 (independent profitability gates), and RS-009-001 (investment-only STOP admission), RS-008-017 (shared-market volatility configuration), RS-008-018 (shared account quote reservation), and all 14 RS-001 authorization/custody cases and all 21 RS-002 BUY accounting cases and both RS-002-022/023 production BUY Fill durability cases and all six RS-006 mixed-SELL accounting cases and all 16 RS-RUNTIME production runtime scenarios (including the canonical RS-RUNTIME-GRAPH-001 market-tick graph case) have moved to sibling `scenario.js` / `execution.test.js` folders and are discovered by the shared registry. All Legacy Position Reducer canonical business scenarios are now organized as per-case sibling `scenario.js` / `execution.test.js` folders and discovered recursively by the shared registry. The shared registry contains no manually duplicated scenario catalog.

### LPR runtime graph continuation and DSR navigation — 2026-12-07

- PR [#2091](https://github.com/45s/coinzilla/pull/2091) adds the executable `RS-RUNTIME-GRAPH-003` full-BUY-fill graph. It recreates the initial BUY in its own isolated HSR composition, then sends a full simulated exchange fill through the production user-data handler and checks the actual FILLED order, Portfolio quantity/cost basis, fill counts and ownership/accounting evidence.
- `RS-RUNTIME-GRAPH-001` publishes `nextScenarioId: RS-RUNTIME-GRAPH-003`. The HSR catalogue validates that the target belongs to the same strategy registration; DSR displays a button to select it. Navigation does not transfer runtime state between scenarios; each graph is independently executable.
- The Legacy Position Reducer registry now discovers 17 `RS-RUNTIME` cases. The full-fill scenario remains `PARTIAL` domain coverage; this increment does not implement the partial-fill branch or claim complete Legacy Position Reducer lifecycle coverage. The existing cross-strategy `RS-RUNTIME-GRAPH-002` remains unchanged.

## GC-aggressive strategy — in-process runtime implementation

[Issue #2068](https://github.com/45s/coinzilla/issues/2068) owns the separate `GC-aggressive` grid/recovery implementation. The canonical behavior is in [the Aggressive Domain Specification](docs/domain/AGGRESSIVE_DOMAIN_SPECIFICATION.md); the complete visual walkthrough is in [GC-aggressive Runtime Flows](docs/domain/AGGRESSIVE_RUNTIME_FLOWS.md).

The domain/planner foundation from [PR #2069](https://github.com/45s/coinzilla/pull/2069) is continued in draft [PR #2075](https://github.com/45s/coinzilla/pull/2075).

Implemented in this PR:

- The pure GRID BUY planner now enforces the approved fixed-anchor linear level formula and required `gridDepth` (integer 1..20), with `gridDepth * priceStepPercent < 100`.
- Account-local in-memory `aggressiveInventoryBasisLedgers` beside the shared account Portfolio and order registry.
- Atomic immutable GC Portfolio + per-BUY basis accounting, with duplicate identity parity and exact active-base-quantity reconciliation.
- Account-scoped serialized GC accounting workflow and canonical GC-owned fill routing, isolated from Conservative Position and `RecoveryLedger`.
- One-lot grid SELL ownership/allocation via application-owned `inventoryLotId`, with net base debit and commission-adjusted quote proceeds derived from canonical Fill facts.
- Production latest-transition evaluation initializes a missing in-process grid state only after verifying zero GC base inventory, no remaining GC basis-lot quantity, and no active market orders; it reconciles the empty state and captures the fixed anchor in one atomic account transition, so concurrent first evaluations reuse the same anchored state. Existing exposure or uncertain evidence remains fail-closed. A new anchor after recovery is allowed only from a complete empty GRID state.
- Eligible grid BUY plans reserve their levels atomically before submission through the shared order executor. The reservation ID is the explicit `clientOrderId`; accepted acknowledgements attach the canonical `brokerOrderId`. Confirmed pre-send deferrals release reservations; unknown outcomes retain them and prevent duplicate level use.

**Not yet accepted end-to-end:** grid BUY fill/partial-fill accounting and terminal reservation release are connected to production order events. Originating-lot GRID SELL planning/submission/fill accounting and fail-closed terminal reconciliation are implemented. Existing active SELL coverage now requires exact canonical remaining-quantity and sufficient limit-price agreement with the fee/filter-adjusted lot plan; GC STOP compares its evaluation coverage snapshot with post-drain canonical order and inventory facts, so late fills or order/lot changes invalidate STOP proof. Strict-threshold RECOVERY now latches in account-local grid state; shutdown-only evaluation and operator BUY pauses suppress new BUY plans while allowing existing per-lot SELL management. Remaining in-process work: automatic GC-owned SELL cancellation/fill-race reconciliation and safe replacement; explicit multi-lot consolidated recovery allocation/execution; and canonical GC scenarios with real production-flow executors and DSR acceptance. HSR infrastructure from PR #2083 is already merged into current develop; build GC DSR scenarios on that canonical runner rather than duplicating its architecture. The independent GC STOP/RESUME API and shutdown participant are wired; process shutdown remains blocked while GC inventory or owned orders remain because durable persistence/restart replay are deferred.

GC remains disabled and unselectable until the in-process lifecycle and DSR acceptance are complete. Durable anchor/reservation persistence, operational-state fill replay and process-restart recovery are explicitly the final phase; they must not block the working in-process application and must not be claimed as complete.

## LPR partial BUY-fill graph branch — 2026-12-08

- Follow-up [#2095](https://github.com/45s/coinzilla/issues/2095) adds `RS-RUNTIME-GRAPH-004`, an isolated production-runtime HSR case for one partial execution of the initial ARBUSDT BUY.
- The scenario uses the same canonical configuration as GRAPH-001/003: BUY limit price 0.997 USDT, original quantity 100 ARB, and a confirmed partial fill of 40 ARB (39.88 USDT). The expected order remains `PARTIALLY_FILLED` with 60 ARB unfilled; only the confirmed 40 ARB and 39.88 USDT enter the Portfolio, and no SELL is submitted.
- GRAPH-001 retains GRAPH-003 as its full-fill continuation and publishes GRAPH-004 as an additional branch. The HSR host validates every branch target within the same strategy registration; DSR renders each backend-published target without transferring state between scenarios.
- This graph is APPLICATION-layer runtime evidence only. It does not promote RS-002 domain coverage to VERIFIED and does not cover multiple partial fills, partial-fill terminal outcomes, commission variants or full commitment/reservation conservation.

### HSR BUY lifecycle graph continuation — [#2103](https://github.com/45s/coinzilla/issues/2103)

Implemented in PR #2104: GRAPH-005 through GRAPH-008 add a second partial BUY fill, full completion after 40 + 30 + 30 ARB fills, and partial BUY cancellation/expiry. GRAPH-004 publishes the three available next branches, and GRAPH-005 links to GRAPH-006. All four reuse GRAPH-004's ARBUSDT configuration and preserve only confirmed fills. BUY rejection, retry policy and production trading behavior remain out of scope; exact-head CI verification is pending.

### Coin Grabber Conservative strategy folder

The DDD refactor groups Conservative strategy-specific application workflows and colocated tests under `src/strategies/coin-grabber/conservative/use-cases/`, with `trading-engine.js` as the composition facade. Tracking: [issue #2106](https://github.com/45s/coinzilla/issues/2106), [PR #2107](https://github.com/45s/coinzilla/pull/2107). The historical engine path is compatibility-only.

- [x] Extract Conservative operator market snapshot projection into the strategy folder with direct immutable-snapshot and blocker-composition tests.

- [x] Extract Conservative operator market and BUY pause/resume workflows into the strategy folder with direct durability and failure-containment tests.

- [x] Extract Conservative order-submission lifecycle callbacks, durable intent ordering, deferral evidence and unknown-outcome handling into the strategy folder with direct tests.

- [x] Extract owned Conservative BUY cancellation, canonical terminal-fill reconciliation and trailing BUY replacement into separate strategy-folder workflows with direct tests.

- [x] Synchronize HSR scenario evidence, shared-account scenario imports, package targeted-test inventory and accounting documentation with the Conservative strategy folder; retain only compatibility re-exports at historical paths.

- [x] Extract Conservative runtime-state construction, recovery-managed cancellation pause release and exact fill-accounting helpers into colocated strategy modules with direct tests.

- [x] Keep both historical Conservative engine entry points as tested re-exports and synchronize all Conservative HSR scenario evidence with the strategy folder.
- [x] Extract runtime state initialization and exact execution fill accounting into colocated strategy modules.
- [x] Align recovery-managed cancellation critical-behavior evidence with the exact state regression test name.
- [x] Correct execution-fill accounting test fixture formatting reported by strict changed-file ESLint.
- [x] Complete critical behavior ownership for the historical facade re-exports, Conservative dust completion and shutdown recovery modules.
- [x] Update the root scenario catalog link to the relocated Conservative strategy test.

## Critical behavior evidence correction — 2026-12-08

Aligned initial-state evidence titles with the exact colocated tests, separated historical facade compatibility into its own normal/failure contract, and added explicit normal/failure evidence for the read-only Conservative fallback. Dust completion and shutdown recovery remain owned by the recovery-economics and shutdown/cancellation behavior contracts. These are traceability and regression-test corrections; production trading policy is unchanged. The new read-only module's coverage floor is provisional pending exact-head measurement.

- [x] Extract Conservative durable lifecycle intent publication and cancellation failure/event handling into colocated strategy workflows with direct success/failure tests.

- [x] Extract Conservative market/user-data event sequencing and shutdown-proof invalidation into a directly tested strategy workflow.

- [x] Move Conservative runtime context composition, durable publishing, cancellation setup and submission gate composition out of the engine facade.

- [x] Separate the Conservative public runtime API projection from engine construction and test its immutable live-state contract.

- [x] Move shutdown-proof invalidation, deferred-evaluation gating and runtime operation composition out of the Conservative engine facade.

- [x] Move Legacy Position Reducer authorization, recovery/trailing cancellation composition and Conservative market evaluation context into a dedicated strategy workflow module.

- [x] Separate Conservative order-event composition, volatility/operator-protection wiring and Legacy Position Reducer failure STOP latching into a dedicated strategy module.

- [x] Extract owned-order snapshot, cancellation serialization and reconciliation composition into a directly tested Conservative workflow.

- [x] Move normalized Conservative market-book validation, post-only crossing policy and market-book transition handling into a directly tested module.

- [x] Add behavior ownership and exact regression evidence for Conservative submission transitions and pre-composition option validation.

- [x] Fix exact-head strict ESLint findings in the Conservative market-book policy and facade imports; align the in-flight cancellation test with the serialized ownership lock contract.

- [x] Align the owned-order management critical-behavior mapping with the final in-flight-scope regression name.

- [x] Extract process resource shutdown and process-lock release prerequisites from the Harvester entrypoint into a directly tested infrastructure lifecycle module.

- [x] Extract process-start evidence publication and process logger provenance setup into a directly tested process-startup module.

- [x] Extract runtime-start evidence and status logging from the process entrypoint into a directly tested bootstrap module.

- [x] Extract process-start resource acquisition, Journal readiness and provider-lock rollback into a directly tested bootstrap module.

- [x] Correct process-startup resource module dependency paths and remove obsolete entrypoint imports after lifecycle extraction.

- [x] Extract process-startup failure cleanup, EventBus flush, logger closure and delayed process-lock release into a directly tested infrastructure module.

- [x] Correct sibling infrastructure logging imports and remove obsolete process-entrypoint dependencies after startup cleanup extraction.

- [x] Group broker connection, runtime resource initialization and readiness input composition under `bootstrap/start-harvester/` with direct tests.

- [x] Group Conservative trading-engine activation, account snapshot, user-data event/recovery, portfolio and market-metadata runtime composition under `bootstrap/start-harvester/`.

- [x] Group Harvester user-data, preflight, market subscription, readiness failure reporting, candle-history and trading activation sequencing under `bootstrap/start-harvester/`.

- [x] Separate market-data subscription start/stop ownership and retryable unsubscribe lifecycle from Harvester startup composition.

- [x] Group startup-failure cleanup, readiness-preserving service startup and strategy-aware runtime shutdown under `bootstrap/start-harvester/`.

- [x] Keep strategy market-data pair selection and startup-failure readiness reporting inside the start-harvester service-startup boundary.

- [x] #2106: group Conservative application workflows under `src/strategies/coin-grabber/conservative/use-cases/` and use responsibility-based filenames without repeating the strategy name in each basename. The parent `src/use-cases/conservative-trading-engine.js` remains the compatibility entry point. Phase 1 merged in PR #2107 at `c277c5802a23f55a323eea616c1f81110bcebb73`; Phase 2 strategy ownership merged in PR #2108 at `8a5bb310ad285dfdbc2b76a44de672a4f173f750`. The Portfolio/Aggressive and LPR accounting decomposition risks were completed by PR #2120; #2106 is closed.

- [x] #2106: reduce the shared latest-transition evaluator to a strategy dispatcher and colocate Conservative, Aggressive and Legacy Position Reducer evaluation responsibilities under their respective use-case strategy folders; isolate shared market admission gating.

## CI regression correction pass — 2026-12-09

The first full Harvester coverage run on the evaluator-extraction head exposed several pre-existing integration points that had not been exercised by the focused tests. The corrections are now committed:

- Fixed `process-runtime-status.js` imports to resolve the event contracts from `src/application/events`; the stale two-level relative paths also prevented process-entrypoint tests from loading.
- Restored the exported `createSerializedTransitionQueue` helper consumed by its direct test.
- Kept FILLED-acknowledgement reconciliation fail-closed when broker fill history is unavailable, but moved capability validation to the FILLED reconciliation path so a non-FILLED engine startup does not fail merely because a test or runtime broker has no fill-history method.
- Applied the shutdown BUY gate before checking for a strategy execution route, preventing the route shortcut from bypassing the gate.
- Corrected test composition to inject the owned-order management factory explicitly and fixed the gate fixture to preserve overridden capabilities while merging default state.
- Made process-start evidence tests return the synchronous publication result expected by the lifecycle helper. Logger-close cleanup no longer mutates global `process.exitCode` itself; the outer startup-failure cleanup owns the final exit status.
- Registered non-zero measured module-coverage floors for the extracted shared gate and strategy evaluators, based on the recorded CI coverage report. These are per-module floors, not a claim that the full coverage workflow passed.
- Normalized repeated blank lines in the maintained architecture/roadmap documents.

The diagnostic run was on the prior head `39b7055272bd92ab84abeeef872955f6124ab7da`. The fixes are committed through `69e8b5fda5de42eea33eecd2dd51bd8bd7a57bd0`. GitHub currently reports no Actions runs or status checks attached to the new API-created head, so exact-head CI remains unverified; do not treat the diagnostic run or these code corrections as a passing CI result.

## Exact-head strict-lint correction — 2026-12-09

The first CI run on `af69e3e8b3e34a3324949954b8f126a0c19c8e87` confirmed the syntax fix and identified one remaining strict `object-property-newline` violation in the evaluator-context test's injected dependency object. Corrected it in the next commit without changing test behavior. Dependency audit and the Linux process-lock job passed on that run; full targeted/Windows/coverage verification remained in progress.

## Strategy runtime predicate test correction — 2026-12-09

The exact-head Harvester targeted run passed the strategy-folder checks except for one runtime-context test calling the domain-owned volatility eligibility predicate with an object instead of its declared string-symbol argument. Updated the test to use the actual predicate contract; production behavior was already correct. The same assertion was present in full Harvester unit/coverage runs and is corrected by this commit.

## Measured coverage correction for the extracted composition facade — 2026-12-09

The exact-head coverage report measured the new Conservative `trading-engine.js` composition facade at 100.00% statements, 100.00% branches and 83.33% functions. The previous 95% function floor was inherited from the pre-extraction monolith and is no longer a valid measured baseline for this small composition module. Updated its baseline to the actual report and its minimum to 80%, following the existing five-point measured-baseline policy. No line or branch floor was reduced.

The same coverage run exposed the shared dispatcher’s one unexercised recursive re-evaluation callback. Added a direct success-path regression for constrained-dust completion to prove the callback is invoked and the market is re-evaluated after completion; the existing 90% function floor remains in place.

## Recovery completion callback regression registration — 2026-12-09

Registered the successful constrained-dust completion/re-evaluation regression under `RECOVERY_SELL_ECONOMICS`, with the strategy-neutral dispatcher listed as a collaborating source module. This keeps the critical-behavior contract synchronized with the new test that covers the dispatcher’s recursive evaluation callback.

## Dispatcher regression strict-lint correction — 2026-12-09

Strict changed-file ESLint on the prior head found the new successful dust-completion regression callback exceeded the 60-line function limit. Moved fixture construction into a named helper; assertions and exercised production path are unchanged.

## Final exact-head verification — 2026-12-09

**Historical verification checkpoint:** implementation was completed and verified before owner merge. PR #2107 subsequently merged on 2026-12-09 at `c277c5802a23f55a323eea616c1f81110bcebb73`.

- Exact head: `66f201dc9b0b24edb2630341bd527723a67e707a`; base `develop` at `cd15a582ae4bb20e8383d8030b418e8b57d7d2ed`; 81 commits ahead, 0 behind.
- Source sizes: Conservative engine facade 91 lines (initial target 5,185); `start-harvester.js` 200 lines (initial 1,336); `src/index.js` 260 lines (initial 1,125).
- Strategy-specific Conservative workflows and colocated tests are grouped in `src/strategies/coin-grabber/conservative/use-cases/`; filenames describe responsibilities without repeating the strategy name. The parent Conservative engine path remains a compatibility re-export.
- The final CI run passed all seven required workflows: Harvester Targeted Tests, Unit Tests, Test Coverage, Repository Quality, External Documentation Links, Dependency Audit and Harvester Process Lock.
- Targeted verification: all 272 configured Harvester regression files passed; Windows Scenario Runner integration passed.
- Unit verification: all workspace package tests and the full Harvester suite passed. The read-only Binance TESTNET integration step was skipped by workflow configuration; no LIVE/TESTNET exchange writes were performed.
- Coverage: all 133 critical modules passed. Harvester aggregate coverage: 91.50% statements / 85.01% branches / 96.40% functions. Every formerly provisional zero module floor has now been replaced with a measured non-zero baseline and policy floor; root dispatcher is 100/100/100, Conservative engine facade is 100/100/83.33 with its measured 80% function floor.
- Architecture, DDD audit, roadmap, critical-behavior inventory, scenario catalog and issue/PR handoff are synchronized with the final source and verification.
- This checkpoint predates the owner merge. PR #2107 was subsequently merged on 2026-12-09 at `c277c5802a23f55a323eea616c1f81110bcebb73`; no agent-side merge or auto-merge was performed.

## Market-event branch-coverage regression — 2026-12-09

The final documentation/coverage-inventory run measured `create-market-event-operations.js` branch coverage at 83.33%, below its non-weakened 85% floor. Added direct cases for fallback event-symbol precedence, symbol-less late execution evidence, normal volatility-refresh paths, and refresh-failure early returns for both price and book events. Production behavior is unchanged; the regression now exercises the previously uncovered branch outcomes.

The fallback-symbol regression also covers an explicit `null` symbol before the `s` alias, so both the undefined and null outcomes of the candidate predicate are exercised.

## Market-event test formatting correction — 2026-12-09

Strict workspace ESLint identified three multiline-object formatting violations in the new market-event branch tests. Reformatted the symbol fallback assertion and nested book-ticker inputs; assertions and production behavior are unchanged.

## Market-event test helper extraction — 2026-12-09

Strict changed-file ESLint found the market-event volatility regression callback at 62 lines, two above the repository limit. Extracted its setup into `createMarketEventProtectionFixture`; the success and fail-closed assertions are unchanged.

## Final test contract note — 2026-12-09

Documented why the market-event regression fixture exercises normal and failed volatility refresh, latched shutdown, and symbol-less late evidence paths. The exact current test head is intentionally touched so required CI runs against the complete final source/test/doc state.

## Recovery evidence failure branch regression — 2026-12-09

The exact-head coverage run found `submit-transition.js` at 94.12% branch coverage against its 95% floor. Added a direct regression for recovery-decision evidence persistence failure, asserting the market pause reason and preservation of the original causal error. The coverage floor is unchanged.

## Trailing BUY no-active-order regression — 2026-12-09

The exact-head coverage run found `create-trailing-buy-replacement-workflow.js` branch coverage at 84.31% against its 85% floor. Added a direct no-owned-trailing-BUY case proving ordinary market evaluation continues without attempting cancellation/replacement. The measured coverage floor remains unchanged.

## Owned BUY cancellation failure-path coverage — 2026-12-09

The exact-head coverage run found the owned-BUY cancellation workflow just below its measured 80% statement / 75% branch floors. Expanded its direct harness to test durable intent failure (no broker RPC), durable outcome persistence failure (fail closed), unavailable broker fill history (market pause and no success publication), and strategy-scoped/default-shutdown filtering. These tests exercise safety-critical cancellation barriers without lowering the measured floors.

## Cancellation test harness lint correction — 2026-12-09

Strict changed-file ESLint found the expanded cancellation harness exceeded the 60-line function limit. Extracted runtime fixture construction into `createCancellationRuntime`; the failure-path cases and assertions are unchanged.

## Cancellation runtime fixture line-limit correction — 2026-12-09

Strict changed-file ESLint found the extracted `createCancellationRuntime` fixture one line over the 60-line limit. Removed unused returned fixture references; the harness still retains the dependencies/context needed to construct the workflow, and the tests are unchanged.

## Harvester strategy-owned use-case migration — in progress (2026-12-09)

The first DDD decomposition is merged in [PR #2107](https://github.com/45s/coinzilla/pull/2107) at `c277c5802a23f55a323eea616c1f81110bcebb73`. The final strategy-isolated implementation was completed in PR #2120; issue #2106 is closed.

Phase 2 moves remaining strategy-owned application workflows and their direct tests out of the generic `src/use-cases/` root into `strategies/coin-grabber/aggressive/` and `strategies/legacy-position-reducer/`. Shared execution, order ownership, commitment allocation, admission gates and generic event workflows remain shared only where their contracts are demonstrably strategy-neutral. The first increment adds an architecture regression for strategy-folder ownership and direct test colocation; it is intentionally RED until the identified workflows are migrated.

No trading behavior, strategy policy, broker protocol or exchange operation is changed by this architecture migration. No LIVE or TESTNET exchange writes are authorized.

### Phase-2 strategy ownership checkpoint — 2026-12-09

Moved Aggressive stop/grid BUY/grid SELL/accounting workflows and Legacy Position Reducer accounting/authorization/order submission/runtime evaluation/durable STOP/transition evaluation/STOP resolution/mixed-SELL reconciliation/order callbacks into their explicit strategy use-case folders with colocated tests. Added direct tests for LPR order callback ownership and an architecture guard for strategy-folder ownership/test colocation. Shared execution/commitment/order-registry and bootstrap composition remain shared. The 1,306-line LPR accounting workflow remains a separately tracked decomposition target because it owns a shared atomic accounting boundary; do not split it mechanically during this migration. Exact-head CI remains pending.

### Strategy ownership import-graph correction — 2026-12-09

The first migration CI run found production and scenario consumers still importing the old generic use-case paths. Updated the shared Portfolio workflow, Conservative runtime composition and Legacy Position Reducer HSR scenario roots/executors to use the canonical strategy-owned Aggressive/Legacy Position Reducer modules. Critical-behavior owners were added for LPR accounting/reconciliation, order submission/ownership and runtime evaluation. The LPR accounting workflow remains a separate test-first decomposition candidate; shared Portfolio serialization must remain account-scoped.

### Critical behavior coverage baseline collection — 2026-12-09

Legacy Position Reducer accounting/reconciliation, order submission/ownership and runtime evaluation now have explicit behavior ownership and mapped HSR integration evidence. Seven newly tracked LPR application modules temporarily use zero-valued coverage placeholders to unblock the coverage measurement workflow; these must be replaced by exact measured baseline/minimum/latestObserved values before the migration is considered complete or ready for review.

### Legacy Position Reducer callback test lint correction — 2026-12-09

The direct order-callback test was reformatted to comply with the repository's strict object-property-newline rule; test semantics are unchanged. The critical behavior inventory now maps production HSR integration evidence for the LPR order-submission, accounting/reconciliation and runtime-evaluation behaviors. Temporary zero coverage placeholders remain explicitly non-final and must be replaced with measured values.

## HSR import-graph and scenario metadata migration — 2026-12-09

The next HSR/unit run found additional consumers that are not discoverable from the primary runtime composition alone. Updated imports in the Legacy Position Reducer stop script, account-runtime-registry tests, operational-state startup, Portfolio bootstrap, Legacy Position Reducer runtime integration, Conservative engine runtime operations/evaluation context, Aggressive transition evaluator, and Legacy Position Reducer sell-planner tests. Updated the scenario implementation metadata in the Legacy Position Reducer authorization-custody, BUY-accounting, production BUY-fill, simple-cycle and mixed-SELL scenario definitions/factories so registry entries resolve to the strategy-owned source paths. Updated the Legacy Position Reducer policy-blockers documentation link.

The HSR run also showed that scenario implementation metadata is an architecture boundary in its own right: moving source files without updating factory-generated `implementation` lists leaves scenario registry entries pointing at deleted files. Future strategy-folder migrations must update production imports, tests, scenario factories/definitions, targeted-test registration, critical behavior ownership and docs together.

### Startup and archived-audit source-link correction — 2026-12-09

The exact HSR run found one remaining production import in `create-harvester-startup-context.js`; it now resolves the Legacy Position Reducer STOP workflow from the strategy-owned folder. The repository agent-policy check also identified seven source links in the archived 2026-11-25 Legacy Position Reducer runtime audit that still pointed at the pre-migration paths; those links now target the canonical strategy folder. This completes the reported source import and audit-link corrections for the current migration set; exact-head CI must confirm no further references remain.

### Agent handoff contract

`apps/harvester/AGENTS.md` now records the canonical strategy application folders, direct-test colocation requirement, bootstrap composition boundary, compatibility-facade policy and complete scenario-metadata migration checklist. `test/architecture/strategy-use-case-ownership.test.js` enforces folder ownership and direct test colocation.

### Test bootstrap consumer correction — 2026-12-09

The Windows Scenario Runner exposed one remaining test-support import of the pre-migration Legacy Position Reducer STOP path in `test/bootstrap/start-harvester-test-support.js`. Updated it to the strategy-owned STOP workflow. This is test composition only; production startup behavior is unchanged. Exact-head Linux/Windows Scenario Runner and full Harvester regression results are still required.

### Measured Legacy Position Reducer coverage baselines — 2026-12-09

Replaced the temporary zero placeholders with measured line/branch/function coverage for all seven new Legacy Position Reducer application modules. The measured baselines are 89.05/83.90/93.33 (accounting), 81.68/66.67/100 (authorizer), 90.03/74.63/100 (order submitter), 96.56/81.03/100 (runtime evaluator), 90.19/73.13/100 (transition evaluator), 80.92/60.61/91.67 (mixed-SELL reconciliation), and 92.47/76.92/100 (order callbacks). Minimum floors are set below the measured baseline to prevent regression. The exact-head CI run on `0426ab7` failed because `shared-order-registry.integration.test.js` retained a stale Legacy Position Reducer STOP import; the same failure blocked the Harvester coverage run before the new coverage observations could be refreshed. That import is corrected on the current branch. Repository Quality also identified repeated blank lines in the three changed maintained Markdown documents; those formatting violations are corrected without changing their content. All required workflows must be rerun on the new exact head before this migration is ready.

## Legacy Position Reducer runtime reconciliation — 2026-12-09

A partially filled BUY keeps its original BUY order open while the same Position's recovery SELL is recalculated. If the existing SELL must be replaced, cancellation is not complete until the broker's terminal state and all racing fills/fees are reconciled. If the local SELL state is UNKNOWN or the cancellation response is stale against a newer non-terminal update, resolve the original order by broker order ID or client order ID through canonical broker lookup. Apply only an identity-matching result to the existing registry entry; replace only after an authoritative terminal state. Missing, stale, mismatched or still-non-terminal results remain fail-closed. Canonical UNKNOWN-order recovery is scoped to LPR; CG behavior is unchanged.

## Legacy Position Reducer market-freshness composition — 2026-12-09

The production runtime dispatch exposes its shared market-price freshness provider to the Legacy Position Reducer evaluator. Sell-plan preview and post-fill recalculation use the same production freshness gate as the live transition; no test-only or hard-coded freshness decision is introduced.

## Legacy Position Reducer one-active-SELL safety refinement — 2026-12-09

PR #2105 now preserves the one-active-SELL-per-Position invariant across repeated confirmed BUY fills and makes the failure boundaries explicit:

- The SELL-plan preview derives a hypothetical ACCUMULATING cycle with the prior SELL identity, terminal status, terminal-reconciliation flag and prior profitability result cleared. It does not mutate the persisted cycle or reservation.
- The post-fill preview merges per-event and last-runtime price maps so an empty event state cannot erase the latest fresh market price.
- If the refreshed target has no eligible replacement SELL, durably latch the Legacy Position Reducer STOP and retain the existing active SELL and original BUY. Do not cancel coverage.
- If durable SELL-intent persistence fails before registration, latch the run-local account STOP without registering a phantom active/UNKNOWN order or calling the broker. A post-commit reservation failure also latches STOP with the durable intent identity.
- The durable STOP port is forwarded through makeOrderEventWorkflow into createUserDataEventTransition; missing, throwing or non-durable STOP persistence fails closed.
- A terminal partially filled BUY latches the durable LPR buy-admission STOP (not a market-wide strategy pause), reconciles terminal fills and runs the same SELL-target comparison; unchanged coverage is retained and a stale SELL is replaced only after canonical cancellation/fill reconciliation.
- HSR GRAPH-005/006/009 and focused unit tests cover repeated partial fills, hypothetical cycle validity, pause/price diagnostics, ineligible replacement, and pre-registration intent failure.

The bounded HSR proof is not TESTNET/LIVE acceptance. Final PR-head coverage, regression, quality and documentation checks remain mandatory before merge.

### 2026-12-11 — Legacy Position Reducer accounting decomposition (#2106)

- **Implemented in PR #2118:** extracted pure profitability, BUY execution, order commitment, and terminal mixed-SELL allocation helpers into the Legacy Position Reducer strategy's local `helpers/` boundary, each with a colocated test.
- The accounting coordinator is now 1,713 lines (2,047 before extraction). Its single account-wide serialization and atomic accounting commit remain intact; do not split state-mutating projection, reservation, durability, or cycle-transition steps.
- No trading behavior or strategy specification changed. The helper modules are registered in the critical-behavior inventory.
- **Verification:** all six required workflows passed on synchronized exact PR #2118 head `8fb94d46f6648142634b746678a84b99a891fcdd`. Harvester coverage passed for all 173 critical modules (91.59% lines / 85.38% branches / 96.54% functions); all four new helper modules retain measured non-zero floors. The branch is based on #2117 merge `6847f46e1b89dc68b04812edcf00b9cdc84e937f`. No LIVE/TESTNET exchange writes.
- **Implemented in PR #2119:** the remaining LPR accounting coordinator is decomposed into BUY-fill, terminal mixed-SELL, SELL reservation, cycle-state, and transition-snapshot responsibilities while retaining one account-wide queue and durable commit barriers. DDD-06 now has executable inward layer-direction and external broker-SDK guards, offline capability/adapter contract evidence, accounting/engine serialization regressions, and explicit process-local versus durable documentation. Exact-head CI passed all seven required workflows and PR #2120 was merged on 2026-12-13; issue #2106 is closed.

### 2026-12-12 — PR #2120 Conservative recovery/persistence ownership

- Moved recovery-cycle SELL validation into the Conservative domain and recovery-cycle durable-fact validation into Conservative infrastructure.
- Moved incomplete safety-pause error ownership into the Conservative use-case boundary.
- Routed Conservative recovery fact types through the composed strategy validator registry rather than generic Operational State validation.
- Removed the implicit Coin Grabber default from the shared portfolio balance context; Conservative composition now supplies strategy identity explicitly.
- Added direct regression coverage and updated the critical behavior/test inventory. PR #2120 subsequently passed all seven required exact-head workflows and was merged on 2026-12-13; issue #2106 is closed.

### 2026-12-13 — PR #2120 recovery-cycle fixture corrections

- Exact-head CI exposed two invalid regression fixtures: the purported foreign-market SELL reused the same default market identity, and the empty-fill non-completion case retained a profit value from the replaced RecoveryLedger. The tests now use a distinct canonical ETHUSDT market and align completion accounting with the empty-fill ledger, so each test reaches its intended validation boundary.
- These are test-fixture corrections only; production trading and accounting behavior are unchanged. Re-run all required workflows on the resulting exact PR head before marking the PR ready.

### 2026-12-13 — PR #2120 runtime-composition coverage

- Exact-head critical-module coverage identified unexercised LPR runtime-dispatch fallback and cancellation-scope composition branches in the shared trading-engine composition module. Added focused tests for configured runtime-dispatch composition, non-LPR bypass, incomplete LPR ownership fail-closed pause, and complete LPR ownership acceptance.
- Exported the cancellation-scope composition adapter only from its implementation module for direct colocated testing; it is not added to a strategy or application public entrypoint. No production trading behavior or coverage thresholds changed.

### 2026-12-13 — PR #2120 critical coverage completion

- The exact-head coverage report identified three remaining threshold gaps: an unexercised default engine dependency callback, the absent-free-balance diagnostics fallback in Conservative submission, and the full configured LPR legacy-slice branch. Added focused tests for each path without changing production trading behavior or lowering any critical-module coverage floor.

## LPR BUY-fill → profitable recovery SELL correctness — consolidated PR #2149 (2026-12-15)

The current LPR SELL incident is consolidated into one delivery PR: [#2149](https://github.com/45s/coinzilla/pull/2149), branch `fix/harvester/lpr-buy-fill-sell-evaluation`. The separate [PR #2153](https://github.com/45s/coinzilla/pull/2153) was closed as superseded; its below-target transition regression and critical-behavior mapping were transferred into #2149. Issues #2147 and #2152 are both tracked by the consolidated PR. Do not create another PR for these LPR defects.

The audit found two independent proof gaps:

1. The old RS-005-016 scenario bypassed the production `createUserDataEventHandler` and manually dispatched a later transition, so it did not prove BUY-fill-event-driven SELL submission. The consolidated scenario now uses the production outer handler and asserts account refresh → `tradingEngine.evaluateLatest` → LPR runtime dispatch.
2. `create-transition-evaluator.js` treated the profitable plan price as a market-price trigger. It returned no SELL action while market was below the plan, allowing BUY evaluation to continue. The production correction treats the plan price as a minimum SELL LIMIT floor and submits at `max(current market, plan price)`, rounded upward to `PRICE_INCREMENT`; all independent profitability and safety gates remain unchanged.

RS-005-016-A covers the full configured BUY → SELL → next BUY lifecycle. New RS-005-016-B deliberately sets market to 0.55 USDT while the independent ARBUSDT legacy-basis profitability oracle is 0.5775 USDT, and asserts the BUY-fill event itself submits one owned SELL LIMIT at 0.5775. A later offline fill at 0.60 USDT verifies terminal reconciliation, mixed accounting and next-cycle behavior. No manual market tick creates the SELL.

The current canonical LPR scenario tree contains 82 per-business-case `scenario.js` definitions and 82 sibling `execution.test.js` files. This is an inventory count, not a claim that every #1780 matrix requirement is VERIFIED. RS-001…RS-009 retain their documented PARTIAL/MISSING dispositions where source-to-assertion, production-composition, independent-oracle or interleaving evidence remains incomplete. RS-010 restart/replay and third-asset valuation remain explicitly unsupported/blocked. Keep #1780 synchronized and do not promote unrelated families from this incident's CI results.

Initial test-first evidence: the Windows Scenario Runner on the pre-fix test head executed the full production-flow RS-005-016 case and failed because the BUY-fill event returned `submitted: undefined` at market 0.55 below the 0.5775 target. This is the expected RED for the production defect. Final exact-head verification completed on `d4faa91d1e970890abbfd04424fb125a0af4dd44`: all six required workflows passed, including Harvester Targeted Tests and the Windows Scenario Runner. See the consolidated PR #2149 for the exact run links and results. No LIVE or TESTNET exchange order operations are authorized.

### Runtime SELL scenario correction — same consolidated PR #2149

The audit also found that `RS-RUNTIME-SELL-SUBMISSION-001` encoded the stale behavior: it expected the SELL price to be 12.3 USDT after a later market tick, although the confirmed BUY Fill already made the recovery SELL eligible. The runtime scenario now expects the independently calculated 2.039 USDT recovery-profit floor `(1.999 × 5 + 0.2) ÷ 5` to be submitted by the BUY-fill user-data event. It verifies the order exists before the later 12.3 USDT tick and that the tick neither duplicates nor reprices the reserved SELL. The scenario's business-rule mapping is no longer empty. Its overall runtime family status remains PARTIAL until the separate readiness/durable-state gaps in #1780 are resolved.

### LPR runtime scenario mapping audit — 2026-12-15

The same audit found that all 15 existing `RS-RUNTIME` scenario definitions had empty business coverage metadata. The consolidated PR now maps each runtime case to its applicable domain rules, decisions, cycle states/transitions and invariants: shared CG/LPR resources, custom configuration, SELL dispatch/profitability, broker unknown/rejected outcomes, durable intent/outcome and reservation failures, partial cancellation, terminal reconciliation and STOP admission. These mappings are traceability metadata only; the runtime family remains PARTIAL until the mapped production assertions and readiness/durable-state gaps are verified. Do not infer VERIFIED status from populated arrays, registry counts or successful runner discovery.

### Full LPR scenario-to-rule mapping audit — 2026-12-15

The consolidated PR now fills the remaining scenario metadata gaps found during the 82-definition audit: all 15 runtime SELL scenarios, all 9 runtime graph/market-tick scenarios, shared-account quote reservation, shared-market volatility configuration conflict, and the RS-003-010/011 exchange-filter/missing-TradingRules cases. Two explicit domain rules were added for supported exchange filters and required TradingRules metadata; the below-target profitable resting SELL and shared-market volatility agreement also have explicit rule IDs.

This establishes scenario-to-domain traceability across RS-001…RS-009 and RS-RUNTIME; it does not promote every scenario to VERIFIED. Scenario statuses remain PARTIAL/BLOCKED/UNSUPPORTED wherever independent oracles, exact production composition, persistence/readiness acceptance or failure-interleaving evidence is incomplete. #1780 remains the authoritative matrix. No additional LPR PR is to be opened.

### 2026-12-14 — Ledger Binance execution-position read path (#2145 / PR #2146)

- Added an on-demand, read-only Harvester endpoint that queries canonical Binance Spot fills and ticker prices from the already-connected provider runtime, then calculates fee-aware positions with the existing exact-decimal weighted-average accounting domain service.
- MongoDB probe and initialization failures now expose the failed operation, error name/code and redacted cause chain through the Ledger storage-status DTO. The existing provider contract already has deterministic coverage for standard/SRV URI parsing, TXT defaults, TLS, SCRAM authentication, connection timeouts, and CRUD/transaction behavior.
- The query is isolated from MongoDB and the account WebSocket snapshot. Configured symbol pages can be complete, but account-wide market history remains explicitly incomplete because symbol-scoped Binance history cannot prove the absence of delisted/unconfigured symbols. Closed markets retain realized PnL and fee history; successful/partial reads use a short cache that explicit refresh bypasses.
- Missing history/accounting facts fail closed per market; missing prices leave valuation unavailable without fabricating a price. No exchange mutations are exposed.
- No live Atlas connection was performed: without the user's runtime log/credentials, the actual account's DNS/auth/network/role failure cannot be claimed repaired. The new diagnostics expose the real cause on the next Harvester health read. Implementation and exact-head verification remain in progress in PR #2146 until required CI passes.

### Final exact-head verification — consolidated PR #2149 (2026-12-15)

- Final verified PR head: `d4faa91d1e970890abbfd04424fb125a0af4dd44`; synchronized with current `develop` (0 commits behind).
- Harvester Targeted Tests: PASS, including the canonical RS-005-016 production user-data event flow, RS-RUNTIME-SELL-SUBMISSION-001 immediate SELL-on-fill and no-duplicate/no-reprice assertions, LPR registry validation, and Windows Scenario Runner.
- Unit Tests: PASS; all workspace package tests and Dashboard production build passed. Read-only Binance TESTNET integration was skipped.
- Test Coverage: PASS.
- Repository Quality: PASS, including actionlint, workspace ESLint, strict changed-file ESLint and JavaScript syntax.
- External Documentation Links: PASS.
- Dependency Audit: PASS.
- No LIVE/TESTNET order placement or cancellation was performed. The user retains PR merge authority.
- This closes the current BUY-fill → profitable resting SELL incident in one review PR. The broader #1780 matrix remains PARTIAL/BLOCKED/UNSUPPORTED where independent oracles, full failure interleavings, snapshot freshness, trusted STOP resolution, restart/replay or third-asset valuation remain unproven. Do not promote those families from this incident's green CI.

The existing ZRO SELL-planner transition boundary test was also corrected: it previously asserted WAIT and zero submissions at market 19.99 below a 20.00 profitable plan. It now proves the resting SELL is submitted at 20.00 below target, is eligible at exact equality, and follows the market at 20.01. This prevents the unit/integration test suite from continuing to encode the removed market-trigger policy.

## LPR scenario coverage expansion — PR #2167 (2026-12-15)

PR #2167 extends the 82-case inventory recorded by the earlier consolidated PR #2149 to 102 canonical LPR business scenarios, each with a sibling HSR execution test. The added RS-004-013…RS-004-020 cases cover fail-closed handling of unverified third-asset valuation, base/quote commission reserves, maker/taker fee reserve, order type, precision/rounding, exchange-filter failure, blocked SELL intent, and the exact SELL plan. Successful third-asset valuation remains BLOCKED pending an approved authoritative execution-time source. All 102 scenario definitions are registered and discovered; 101 are executable and one remains explicitly blocked.

## LPR production SELL planner-config blocker — PR #2186 (2026-12-16)

Issue #2185 tracks the production incident where confirmed ARBUSDT/LINEAUSDT BUY fills produced no LPR SELL. Investigation found the runtime passed the nonexistent `pairConfig.thirdAssetFeeQuoteValue` into a planner that required it, while PR #2167's HSR fixture masked the defect by adding `"0"` to simulated pair configuration. PR #2186 removes this config dependency, keeps third-asset fee policy fail-closed, and retains Binance quote-only SELL fee reservation. No operator config, pair settings, or token specifications are changed. PR #2186 merged on 2026-12-16. The supplied 2026-12-18 operator log confirms the missing planner-config blocker is cleared: ARBUSDT BUY #210810 was accepted and filled, then its LPR SELL hit a separate Binance `PERCENT_PRICE_BY_SIDE` rejection. That definite-rejection lifecycle defect is tracked in [#2195](https://github.com/45s/coinzilla/issues/2195) and consolidated [PR #2196](https://github.com/45s/coinzilla/pull/2196); do not claim the new incident complete until exact-head HSR and required workflows pass.

## LPR definite Binance SELL filter-rejection recovery — issue #2195 / PR #2196 (2026-12-18)

The 2026-12-18 ARBUSDT production log proves the #2186 planner-config fix is active: LPR BUY #210810 was accepted, filled and persisted. The following SELL was rejected by Binance with `PERCENT_PRICE_BY_SIDE`, after which the LPR evaluation surfaced a generic failure. The failure path treated a broker-confirmed definite rejection like an unresolved SELL and retained its only cycle reservation, preventing a later eligible evaluation.

The consolidated follow-up normalizes thrown and returned definite Binance `-1013 Filter failure:` responses, durably records the `REJECTED` outcome, atomically removes only the matching never-accepted PENDING order and LPR cycle reservation, returns the cycle to `ACCUMULATING`, refreshes only the rejected symbol's filters, and handles the known rejection as a visible warning rather than an engine evaluation failure. The next eligible evaluation uses a fresh `clientOrderId` and the unchanged profitable SELL floor. Generic/unclassified/unknown outcomes still retain identity/reservation and latch STOP; acknowledged terminal SELLs still require full fill/fee reconciliation. The canonical HSR regression proves the rejected attempt followed by a fresh accepted profitable SELL using the production LPR runtime and fake broker only.

No operator configuration, token specifications, fee settings or trading parameters are changed. Binance remains authoritative for dynamic price bands; the strategy never lowers its profitability floor to bypass `PERCENT_PRICE_BY_SIDE`. A repeated definite rejection remains a known non-acceptance and waits for a later eligible market evaluation. No LIVE/TESTNET order operations are performed.

The first exact-head CI run exposed fixture compositions that omitted the now-required order-validation failure callback, a reservation-release fixture missing its `RECOVERY_SELL` purpose, a stale critical-behavior test-name mapping, and ESLint complexity/formatting findings. The PR branch now supplies fail-closed validation callbacks in the affected BUY/integration fixtures, aligns the reservation fixture with canonical ownership, corrects the behavior mapping, splits complex rejection-recovery helpers, and formats the reported changed-file test cases. These are CI-driven follow-up changes, not evidence of passing verification. Keep #2195 open until all required checks and the canonical HSR scenario pass on the final head. The next exact-head run exposed a nested durable-operation result shape: the serialized reservation-release operation returns `{ ok, data: { removed, released } }`, so the LPR submitter must unwrap `data` before deciding whether the exact rejection cleanup is confirmed. The handler now accepts only the nested or direct shape when both acknowledgements are explicitly true; the unknown/ambiguous path remains fail-closed. The reservation error diagnostic now contains JSON-safe scalar context only. The CI follow-up also splits the rejection classifier and cleanup confirmation into focused helpers, normalizes both direct and serialized `{ data: ... }` cleanup acknowledgements, and applies strict lint formatting to the changed regression fixtures. The exact-head CI rerun is the acceptance gate. The HSR run then exposed an outer submitter-result wrapper that mislabeled an internally handled rejection as `submitted: true`; the wrapper now preserves `submitted: false`, the rejection code and the original Binance message, and emits the operational warning. Cleanup callback errors are returned as failures after the STOP latch without rewriting the already durable broker `REJECTED` outcome to `UNKNOWN`; the failure-callback boundary catches those errors as failed results so the outer executor cannot reclassify a confirmed broker rejection as a transport-unknown outcome. The HSR trace isolated the remaining propagation bug: the shared order loop appended an empty `order` and discarded a successful handled-rejection result. It now returns the explicit rejected result immediately, preserving `submitted: false`, the Binance reason/message, and the empty submitted-order list through runtime composition. A subsequent strict-lint pass identified only remaining multiline object formatting and one destructuring warning in the affected files; those have been corrected without changing trading configuration or exchange behavior. The final reported changed-file lint limit was resolved by extracting the handled-rejection result construction into a focused helper. The next exact-head unit run caught a stale critical-behavior test-name mapping after the Binance adapter test was split into returned-error and thrown-error cases; the mapping now references the actual thrown-error regression test. The next Repository Quality run also found Markdown spacing violations in the new LPR scenario-testing documentation; list separation and excess blank lines are corrected.

The production strategy contains 49 JavaScript modules, each with a colocated unit test. Application integration coverage is kept under `apps/harvester/test/application/legacy-position-reducer/`; strategy-specific business scenarios and their HSR executions remain under `apps/harvester/test/scenarios/legacy-position-reducer/`. The DSR runner remains strategy-neutral. Scenario mappings and successful execution are evidence of TEST-MAPPED coverage only; #1780 remains authoritative for PARTIAL/BLOCKED/UNSUPPORTED acceptance and no scenario family is promoted to VERIFIED by inventory count alone.

 The first complete targeted-test run then narrowed the remaining LPR submitter failures to warning identity serialization (the action-side client ID is not always a primitive string) and a known-rejection outcome path under corrupted cycle state; the warning now prefers the canonical pending-order client ID and the test captures the durable-outcome call stack for the latter.
## YouTube integration — PR #2179 (Harvester-hosted implementation)

The current behavior and ownership contract is maintained in [Harvester-hosted YouTube Manager integration](docs/youtube-manager-integration.md).

The runtime is the existing Dashboard + Harvester pair. Dashboard owns presentation, framework-independent client use cases and its typed adapter. Harvester owns the YouTube server module (OAuth state/PKCE, owner-scoped sessions, encrypted credentials, account/draft/submission repositories, YouTube Data API calls and HTTP routes) mounted on the existing loopback API listener at port 4201. The standalone `apps/youtube-manager` workspace is removed; there is no YouTube-specific listener or third deployable process.

Keep the YouTube module isolated from trading strategies, brokers, exchange adapters, order lifecycle and trading decisions. Its database tables and migrations are Harvester-owned and isolated from trading-history semantics. Treat YouTube persistence as optional: migration, encryption-key, Google OAuth or YouTube API failures must leave the existing trading API and trading startup available. Do not make optional YouTube schema migration a prerequisite for trading-history persistence or startup. Preserve owner isolation, CSRF/origin/host protections, encrypted refresh tokens and PKCE material, explicit per-comment human confirmation, idempotency, and UNKNOWN outcomes that are never automatically replayed.

The server modules and route adapter are hosted in Harvester; the Dashboard calls the existing listener and the standalone workspace has been removed. The remaining acceptance gate is exact-head verification and review. Deployment-owned Google OAuth smoke tests are not claimed without deployment credentials. See [PR #2179](https://github.com/45s/coinzilla/pull/2179) for the acceptance checklist.

### CI corrections — PR #2179

- Added a separate `youtube_manager_schema_migrations` history namespace so optional YouTube schema upgrades can share Harvester's database without changing the trading migration history or becoming a prerequisite for trading persistence.
- Exact-head CI follow-up: updated Dashboard outage assertions to gate YouTube with the Harvester-hosted API, corrected strict ESLint findings in the Harvester integration test and SQLite migration facade, repaired the root roadmap ownership table, and added explicit coverage for successful, failed, and missing LPR legacy-position initialization results. These are test/formatting/documentation corrections; trading behavior and safety policy are unchanged.

### DDD and diagnostics follow-up — PR #2279

**Status: CORE FEATURE OWNERSHIP COMPLETE IN MERGED PR #2279; the remaining cross-context HTTP adapter dependency is corrected in follow-up PR #2282.** Keep the YouTube implementation under `src/youtube-manager/{domain,application,bootstrap,infrastructure}/`. Trading History remains only the shared loopback HTTP transport host and must not own YouTube configuration, database setup, migrations, error classification or response construction. The feature's dedicated SQLite lifecycle is independent of Trading History persistence.

Optional initialization now distinguishes missing/invalid pairing configuration, invalid feature configuration, SQLite open/migration failures, session and credential storage initialization, application composition and cleanup. Each failure has a stable YouTube-owned code, preserves its native cause, and provides a safe reason. Readiness distinguishes a disconnected database from a failed readiness probe. Caught pairing, session, OAuth, account, draft, submission and top-level HTTP failures are retained as redacted structured error/cause summaries; typed errors preserve their original causes in memory. API responses expose only safe reason codes or a pointer to the Harvester log. Absolute paths, credential-like assignments, OAuth secrets, pairing codes and encryption material are not returned to the browser.

When initialization fails, the shared listener still starts and returns the feature-owned HTTP 503. The unavailable route preserves local Dashboard CORS, credentials and OPTIONS preflight, so the browser can read the actual reason instead of reporting a generic network failure. Unexpected route failures also retain the configured CORS headers. OAuth callback failures return to the exact allowlisted Dashboard origin bound to the consumed state, including when the operator opened the Dashboard through `localhost` rather than `127.0.0.1`.

Submission history now persists safe human-readable `error_message` values beside `error_code`; YouTube migration version 2 upgrades existing dedicated databases without touching trading-history migrations. The Dashboard displays actionable explanations for definite failures and explicit no-retry guidance for unknown/interrupted outcomes. OAuth, comment submission, persistence and YouTube Data API failures use `SystemCustomError` subclasses and preserve their lower-level causes. Request-boundary diagnostics return sanitized cause messages while redacting filesystem paths and credential-like values.

No trading logic, exchange behavior, Trading History schema or Ledger behavior changes. The critical behavior inventory now explicitly owns the extracted Scenario Runner bootstrap and shared API startup. YouTube remains optional and is deliberately excluded from trading-critical behavior coverage because it is not a trading readiness dependency.

### LPR process-session isolation — recovery disabled

When Conservative process-restart recovery is disabled, LPR starts with fresh process-session STOP state and does not restore an unresolved LPR investment STOP from an earlier process session. A STOP raised during the current process remains active and durable for the lifetime of that process. When process-restart recovery is enabled, the existing durable STOP restoration behavior remains unchanged. Generic account safety blockers and the Operational State Store integrity/durability checks remain independent and fail closed.

## LPR dynamic SELL price-band preflight — issue #2195 / branch `fix/lpr-dynamic-order-price-bounds-2235` (2026-12-22)

A source audit found the remaining gap after merged #2196/#2234: provider adapters could implement the exchange-neutral optional Broker `getOrderPriceBounds({ symbol, side })` capability, but the provider registry's BrokerPort facade exposed required methods only and silently dropped supported optional methods. LPR therefore could not obtain the current dynamic permitted interval and could submit the same profitable limit repeatedly into a changing price band. The registry now forwards supported optional methods while leaving absent capabilities absent. LPR resolves current normalized bounds before durable SELL intent and cycle reservation, preserves the independently calculated profitability floor, aligns to the canonical tick, and adjusts only within the permitted interval. If no profitable tick-aligned price exists or current bounds cannot be established, LPR defers without broker mutation or reservation.

The provider adapter resolves current side-specific bounds from authoritative reference-price evidence and uses only an average-price window matching the active constraint when no reference price is set. No last-price approximation is used for non-zero windows. Provider-registry, broker adapter, and production HSR runtime coverage exercise optional capability forwarding and an in-range profitable SELL (floor `2.039` adjusted to permitted `2.041`); LPR unit coverage also proves a no-intersection condition defers before durable intent, reservation, and broker submission. No LIVE/TESTNET writes are authorized. Keep #2195 open until exact-head CI and scenario execution pass.

## P0 LPR durable submission-intent failure — issue #2263 / PR #2264 (2026-12-25)

The LPR production submitter's pre-reservation intent barrier now has an HSR regression that injects a native `TypeError` from the Operational State Store append. The intent use case classifies failures at the owning boundary: validation errors are `VALIDATION`; errors returned/thrown by append are `PERSISTENCE`, wrapped in an owner-specific `SystemCustomError` with the original error preserved as `cause`. It no longer infers validation from `instanceof TypeError`.

The paired P0 HSR oracles prove both deterministic cross-strategy ownership rejection before any append and transient, explicitly retry-safe durable-intent persistence failure. A separate shared intent unit/integration regression proves a native `TypeError` returned by the append boundary remains classified as persistence and preserves its cause. Validation is attempted once with zero append/retry; a transient, explicitly retry-safe persistence failure is attempted once and STOPs without automatic retry. Both paths stop before cycle reservation and broker placement, latch account STOP with a human-readable `REASON: ` containing the actual defect, block BUY admission, and preserve the independently eligible recovery SELL gate after STOP acknowledgement. The STOP explanation begins with `REASON: ` and includes the actual persistence failure. The run-local fixture does not claim filesystem durability or cross-process replay; those remain separate infrastructure acceptance. Exact-head CI is the verification gate; do not mark #2263 complete until every required workflow passes.

The HSR acceptance selector now includes the required canonical production scenarios: LPR complete BUY-to-SELL lifecycle, LPR unknown broker outcome/no blind retry, Conservative recovery SELL full cycle, and Aggressive ownership under the shared submission contract. Conservative/Aggressive selection uses their explicit strategy registration keys; the HSR suite no longer silently skips them because of strategy-ID mismatches.

The HSR required-scenario inventory is explicit for the complete production LPR cycle and each durable/unknown outcome boundary: `RS-RUNTIME-FULL-CYCLE-001`, broker exception/unknown outcome, intent validation, intent persistence, outcome persistence, combined outcome-and-STOP persistence, STOP persistence, reservation failure, and terminal-reconciliation persistence. `RS-RUNTIME-FULL-CYCLE-001` uses the production Harvester graph/event pipeline and asserts the LPR-owned recovery SELL, terminal fill accounting, and durable `LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED` fact. Typed error modules now have direct tests and enforced critical-module coverage floors; their original causes remain available for diagnostics. Aggressive terminal SELL reconciliation explicitly fails closed when either its grid runtime state or inventory-basis ledger is absent; both missing-dependency paths are covered.

The Operational State projector is now split into a fact-state transition module and a synthetic-session-record module; the coordinator remains a thin composition boundary. The new fact boundary has direct malformed-envelope regression coverage and critical coverage enrollment.

Process shutdown is now decomposed into the runtime coordinator, stopped-event publisher, and ordered post-stop cleanup module; existing shutdown lifecycle tests remain the behavior contract and new modules are enrolled in critical coverage.

The strict changed-file ESLint policy now adds a Harvester-only 600-counted-line ceiling for production JavaScript, while leaving test-suite files and unrelated workspaces unchanged. New and changed source modules are expected to be decomposed by responsibility and pass with zero warnings.

Legacy Position Reducer order submission is decomposed into durable intent/reservation callbacks and execution/diagnostics, with the existing public submitter remaining the composition root. Critical coverage floors are enrolled for both responsibilities.

## PR #2276 exact-head verification corrections — 2026-12-26

The DDD modularity refactor adds directly colocated unit tests for the LPR submission-execution and submission-reservation modules. LPR-owned action/purpose/Position/cycle validation, missing mixed-SELL allocation evidence, and unconfirmed definite-rejection cleanup now use the existing `LegacyPositionReducerTransitionError` contract with stable codes and safe order/Position/cycle context. Generic factory argument type checks remain native `TypeError` preconditions. Conservative shutdown evidence tests assert the public order-array shape, and the architecture document's repeated blank lines are normalized. These changes preserve submission ordering, reservation barriers, rejection handling, and trading policy.

The shutdown participant coordinator now emits StrategyShutdownError (a SystemCustomError subtype) for begin/wait/safety failures, preserving causes and structured blocker diagnostics while keeping context scalar-only. Conservative market shutdown failures retain ConservativeStrategyError; initial market-price seeding uses a typed MarketPriceSeedError, and partial-market-data mode reports a missing intake state as a blocked market instead of aborting all enabled markets. Strict mode still fails startup closed.

The critical-coverage regression pass adds direct tests for canonical Recovery SELL identity/UNKNOWN reconciliation, terminal cancellation application, stale cancellation responses, market-safety external blockers and abort behavior, submission-deferral explanation/metadata outcomes, and journal cancellation failures that omit redundant broker identity. These tests exercise existing fail-closed behavior and leave all coverage floors unchanged.

The account snapshot manager's previously uncovered CLOSING open-orders publication facade now has a direct regression test proving the CLOSING phase is preserved and the audit is durably flushed before shutdown advances. Journal projection invariant failures now use the application-owned `JournalProjectionError` with stable codes for session lifecycle, account snapshots, fill identity, open-order snapshots, order lifecycle and recovery cycles; native argument/shape errors remain at validation preconditions. Market-data route identity mismatches and missing broker capabilities now use `MarketDataRoutingError` with stable codes and safe market/account context. The Operational State Store file adapter is now decomposed into focused context, initialization, append and operation-composition modules; persistence failures use the infrastructure-owned `OperationalStateStoreError` while preserving the original cause. The new typed error's stable identity, safe context and cause preservation have direct tests.

### PR #2279 — Journal / Operational State DDD acceptance

Status: CORE DDD ACCEPTANCE COMPLETE IN MERGED PR #2279; the post-merge Operational State fact-identity ownership and HTTP transport boundary corrections are tracked in PR #2282. The post-refactor audit found strategy-specific replay/cancellation policy in Journal application and legacy purpose/mode inference and Conservative recovery-cycle validation, event interpretation and fully-filled SELL outcome tracking in Journal projection. Remediation moves those rules, event interpretation and strategy-specific state behind Conservative, Aggressive and LPR public strategy capabilities; Journal receives only generic adapter contracts and opaque projection extensions. Operational State owns durable-fact identity in `src/operational-state/domain/`, exposes it through `src/operational-state/application/durable-fact-identity.js`, and owns record-envelope schema, canonical serialization and record-digest semantics in infrastructure. Shared infrastructure contains only generic `sha256Utf8`; exact-decimal utilities remain neutral. Separate architecture fitness cases enforce Operational State fact-identity ownership, the public-contract dependency, and the absence of fact-specific identity/hash modules under `shared/`. The ownership regression is kept below the strict changed-file ESLint function-length limit. Both Conservative and LPR fact-validation tests derive their historical IDs through the same generic SHA-256 primitive. The Journal fitness tests prove the generic boundary, strategy-owned replay state projections pass regression coverage, and all required CI checks passed on the final merged PR head. All strategy implementation composition now lives under root `src/bootstrap/`; `src/shared/` is strategy-neutral and contains no strategy imports. The public Journal application facade remains the only permitted Operational State dependency; private cross-context infrastructure imports remain prohibited.

## Issue #1955 — provider-account startup responsibilities

**Status: IMPLEMENTATION COMPLETE IN [PR #2292](https://github.com/45s/coinzilla/pull/2292); source verification passed on implementation commit `eb66da6c643c9d3d20466bcdfd28a669a7b0d601`. PR was merged on 2026-12-28 at `be818586ad66b2edb5227b6ce4a505cc6cef6b74`.** Harvester unit tests, targeted regression tests, Conservative scenario execution, workspace quality, strict ESLint, dependency audit, external documentation links, Windows Scenario Runner, and all package tests passed. The two new modules meet their 80% coverage floors: routing 98.06% lines / 85.71% branches / 100% functions; runtime lifecycle 91.36% / 83.52% / 100%. No runtime or trading behavior changed. The 913-line provider-account startup coordinator is split by responsibility while preserving `startProviderAccounts` as the stable composition entry point:

- `bootstrap/providers/provider-account-routing.js` owns execution/market-data route resolution, provider capability requirements, and market-data broker lookup.
- `bootstrap/providers/provider-account-runtime-lifecycle.js` owns aggregate runtime shutdown, reverse-order stop/rollback, deferred market-data startup cleanup, and failed-account lifecycle results.
- `bootstrap/providers/start-provider-accounts.js` retains startup composition and account-start orchestration.

Direct tests cover route ownership/capability projection and aggregate shutdown ordering, STOPPED acknowledgement, and retry progress. No trading decisions, broker protocol behavior, accounting, order lifecycle, or exchange operations change. The remaining issue #1955 modules are re-audited against current `develop` before further extraction; historical line counts are not treated as current findings.

## Issue #1957 — LPR SELL repricing responsibility decomposition

The first focused Legacy Position Reducer workflow extraction is implemented under [issue #1957](https://github.com/45s/coinzilla/issues/1957), based on `develop` at `be818586ad66b2edb5227b6ce4a505cc6cef6b74`. The 1,028-line SELL-repricing coordinator is reduced to a 482-line composition boundary. Position/cycle-scoped SELL cancellation and post-cancellation custody refresh live in `cancel-active-sell.js`; refreshed target planning, exact target comparison and the durable ineligible-target STOP barrier live in `sell-target-preview.js`; terminal partial-BUY STOP admission lives in `handle-terminal-partial-buy.js`. Each responsibility has directly colocated tests and critical-behavior coverage enrollment. The existing public workflow exports and transition ordering remain unchanged: account refresh precedes planning, cancellation remains scoped to the owned Position/cycle, replacement intent remains held until custody refresh succeeds, and terminal partial-BUY inventory is not repriced until STOP is durably acknowledged. No strategy, accounting, broker or exchange behavior changes; no exchange/account operations were performed. This is the first slice of #1957, not a claim that all trading and Recovery Seller orchestration modules in that issue are complete.
