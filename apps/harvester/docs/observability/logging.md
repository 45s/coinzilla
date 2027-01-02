# Harvester logging

## Startup and account open-order notifications

The Telegram `BOT STARTED` notification identifies the broker and the validated Binance exchange environment (for example, `BOT STARTED · BINANCE · TESTNET` or `... · LIVE`). The environment comes from the effective runtime configuration's explicit `TRADING_MODE`, never from the Git branch, `NODE_ENV`, a WebSocket endpoint guess, or the user-data connection message. The canonical `harvester.started` lifecycle event carries the same allowlisted `broker` and `tradingMode` fields for structured consumers. `BOT STARTED` means the process startup lifecycle completed; it does not mean every market is ready or that user-data reconciliation is complete. The separate `USER-DATA READY` event reports that readiness transition.

The ownership boundary is defined by [Harvester ADR-0004](../architecture/decisions/0004-startup-open-orders-are-external.md) and [Journal Operations](../journal/journal-operations.md#external-open-orders-and-strategy-eligibility). When the only account open-order audit block reason is `UNOWNED_OPEN_ORDERS`, the Telegram notification is presented as an **OPEN-ORDER OWNERSHIP AUDIT**, not as a global account trading block. Its durable `readiness: BLOCKED` value describes unresolved order ownership only. The configured per-market `externalOrdersPolicy` decides whether a strategy may submit on that market: `ignore` leaves external orders unowned and untouched; `block` defers submissions for the affected symbol. Neither policy adopts or cancels an external order. If the account-wide audit is incomplete or contains any other blocker, the notification retains the distinct ACCOUNT SAFETY warning. Genuine ACCOUNT-scoped safety blockers and user-data reconciliation failures continue to fail closed.

## Conservative shutdown stage console records

Conservative shutdown stage transitions are rendered with their actual stage,
status, and market identity instead of the generic participant diagnostic
message. The compact terminal form is:

```text
22:00:48 shutdown stage OWNED_ORDER_RECONCILIATION STARTED ADAUSDT
22:00:49 shutdown stage OWNED_ORDER_RECONCILIATION COMPLETED ADAUSDT | durationMs=842
22:00:49 shutdown stage RECOVERY_SELL_COVERAGE TIMED_OUT ADAUSDT | durationMs=15000 code=RECOVERY_PRICE_REFRESH_TIMEOUT reason=FRESH_MARKET_PRICE_NOT_RECEIVED timeoutMs=15000 retryable=true
```

A different market, stage, or status produces a different console fingerprint
and cannot be hidden as a duplicate of another transition. Only genuinely
identical consecutive records may be summarized by the existing repeat counter.
The terminal line keeps the stage/market/status identity and bounded safe
failure details; the correlated DEBUG/TRACE JSONL record retains the complete
bounded structured evidence, including the operation key, native failure and
cause identity, and detailed market-safety snapshot. Credential-like or
otherwise unsafe free-form detail is omitted from the compact terminal line.
These diagnostics are observational only and never change shutdown safety.

Harvester uses the shared `Logger` and `defaultLogger` from `@coinzilla/utils`.
Do not add an application-local logger or write application diagnostics directly
to the terminal.

## Shutdown DEBUG trace

Every shutdown attempt emits correlated DEBUG diagnostics in addition to the existing operator-facing SYSTEM/INFO, WARN and ERROR phase events. Records use `diagnosticArea` and `diagnosticEvent` to distinguish the runtime lifecycle from outer process cleanup. They identify the signal/reason, shutdown phase, phase status, elapsed duration, configured deadline, pending-operation state, and bounded error identity/cause metadata where available. A timed-out operation retains its pending identity and emits a settlement diagnostic if it later completes or fails. The logger-close and final process-lock boundaries use a fallback DEBUG transport (stderr by default), so their start/result and any late settlement remain observable even when the application logger is already closed.

The root app launcher records signal receipt, whether child termination is intentionally withheld or requested, child exit code/signal, and any failure that overrides the expected signal status. Its diagnostic callback is best-effort and cannot interrupt sibling cleanup. The Harvester development runner separately records signal receipt, POSIX signal forwarding (or Windows console delivery), child close code/signal, and completion-evidence status. These runner records are written to stderr and the active terminal capture when the streams remain writable. This distinguishes a Harvester shutdown failure from a runner/child-supervision failure. DEBUG diagnostics are best-effort: a failed diagnostic write must not alter shutdown ordering, retries, safety decisions, process-lock retention, or exit status.

## Destinations and thresholds

Harvester groups process-specific files under one directory and keeps
append-only cumulative histories separately:

```text
logs/
├── cumulative/
│   ├── harvester.log
│   ├── trace.log
│   └── terminal.log
└── sessions/
    └── <UTC timestamp>-<runtime session ID>/
        ├── harvester.log
        ├── trace.log
        ├── terminal.log       # development runner only
        ├── process-identity.json
        ├── log-streams-completed.json  # written after DEBUG/TRACE transport close
        ├── process-completed.json     # written after process completion
        └── <UTC timestamp>-<runtime session ID>.jsonl
```

The DEBUG, TRACE and terminal files use short, stable names inside the same
process directory. The Journal JSONL file is created by the Journal package
using the same UTC timestamp and runtime session ID in its filename. Its
records are application events, not copies of diagnostic log lines. The
directory name, structured log files, terminal capture and
`harvester.process_started` event all share one immutable process identity.
Session files are created exclusively and are never overwritten. `configureHarvesterLogging()` persists `process-identity.json` for direct starts; when the DEV runner has already created that file, the logger verifies the runtime ID and start time rather than replacing it. After both DEBUG and TRACE transports close successfully, the logger writes `log-streams-completed.json` with the same runtime-session ID and an explicit per-stream flush result. A direct start also writes `process-completed.json` from the logger close handler. The DEV runner writes `process-completed.json` only after the child exits and only marks `logStreamsComplete=true` when the logger flush marker and terminal capture both succeeded. If the process crashes or any stream fails to close, one or both completion records are missing/incomplete and the archive collector rejects the evidence. While a process is active, the collector can instead create a separate immutable `active-process-snapshot.json` in the archive after verifying and rechecking the owning process lock; it does not write that marker into the running session directory.

When the Operational State Store is enabled, its durable `PROCESS_STARTED` fact also records the allowlisted process identity (PID, runtime-session ID, original start time, package version, source revision, and worktree state). Existing facts without this optional provenance field remain readable; new production starts include it when the entrypoint process identity is available. Debug archive tooling is read-only and does not import exchange clients or submit orders. It matches the archived committed recovery checkpoint only to a testnet or live session with the exact same runtime-session ID and process identity; the selected runtime mode is inferred from that session identity, not from `TRADING_MODE`. A stopped session must have matching process-completion and logger-flush records. A running session may be captured without stopping Harvester when a live same-host process lock matches the session PID and start time; the collector reads but never changes or removes either process lock, requires a matching host/application lock pair for each active provider fingerprint, then re-reads every lock record after copying and rejects any changed, missing, or replaced PID/start-time/token record. Active sessions are labelled `active`, and the archive records an `active-process-snapshot.json` marker bound to the process identity, recovery checkpoint, and complete host/application lock-pair inventory rather than inventing completion records. Append-only files are copied only through the byte length observed at the snapshot boundary, and the copied recovery-facts checkpoint is validated from the archive itself. If ownership is ambiguous, a stream is missing/empty, a file is replaced/truncated, or the lock changes during collection, publication is rejected. Rotated and already-compressed DEBUG/TRACE files are preserved with per-file source/archive provenance and checksums; pre-compressed rotations must successfully decompress before they can be accepted, and the publisher repeats that validation. If multiple source names normalize to the same `.gz` archive path, collection rejects the collision instead of overwriting either artifact. Active snapshot markers include the paired host/application lock inventory and are checked against the session PID and start time. Unrelated sessions remain separate evidence, and the newest session is never substituted.

The cumulative DEBUG, TRACE and terminal files append across process runs.
The console is not a file: it displays a compact INFO-and-higher summary and
remains independently configurable.

Complete console lines (timestamp, level, message, and displayed details) are
colored when stdout is an interactive terminal and `NO_COLOR` is not set.
INFO is blue and its label is omitted—the color already communicates the
level. SYSTEM is cyan and its label is also omitted for the same reason.
DEBUG remains magenta, TRACE bright magenta, SUCCESS green, WARN yellow, and
ERROR red. `SUCCESS` and `SYSTEM` retain their semantic methods in structured
log entries even though both use INFO severity for transport filtering.
Non-interactive output remains plain text. The terminal is intentionally a
summary, not a second diagnostic dump: it prints the event message plus a
small allowlist of actionable fields (including the stable `diagnosticId`
for catalogued startup failures), omits stacks/fingerprints/audit internals,
and caps ordinary lines at 200 characters. LPR SELL price-bound WAIT traces are projected into one
concise line containing the symbol, stable reason, profitability floor, and normalized broker interval.
Catalogued failures use a dedicated
operator format: stable `diagnosticId`, exact failure `stage`, the concrete
`cause`, and a short `action` are prioritized in that order. If the cause does not fit, continuation lines preserve it in bounded chunks while
the first line retains the stable identity, stage and action. The complete
original error and nested cause/stack remain in the DEBUG/TRACE session files.
The catalog source is
[`harvester-error-catalog.js`](../../src/infrastructure/logging/harvester-error-catalog.js);
its tests enforce unique codes, complete operator guidance, one-look output for
every registered entry, bounded continuations, and synchronization with the
[operator error vocabulary](./../architecture/error-vocabulary.md). Relational
history preparation reports a stable Harvester error code separately from
the native SQLite `errorCode`, and identifies connection, migration, and
backup stages. A persistence-projection failure does not authorize database
deletion, reset, or repair.

Order-history projection failures additionally show the safe validation `field`,
market `symbol`, affected `clientOrderId`, strategy/session/run and lifecycle
correlation identifiers, exact decimal quantity/price strings, bounded cause
name, safe source-file/line location, write duration, retryability and stable
`errorCode`. These are allowlisted fields; arbitrary error messages, full
stack paths, credentials and provider payloads are not copied into the
diagnostic. Those fields participate in the console duplicate fingerprint,
so different validation fields or affected orders are not collapsed into one
repeated-entry summary; exact repeats for the same field/order remain
compacted with their repeat count.
Account-history synchronization failures also retain the safe failing
market, operation stage, stable error name/code, source-file/line location,
market duration and retryability in the structured diagnostics. Failure
snapshots omit unrestricted error messages and stacks; full in-memory causes
remain available to the owning error path without being copied into the
bounded operator projection.

Ledger-specific console summaries are owned by `src/ledger/infrastructure/logging/`
and compose the domain-neutral shared formatter. The Harvester composition root injects the Ledger adapter. The shared infrastructure
formatter remains domain-neutral. Ledger accounting summaries show the canonical persisted execution ID,
execution timestamp, broker trade ID, side, exact inventory debit and remaining
inventory, plus the stable accounting invariant code. Synchronization summaries
show failed markets and safe provider cause codes. Full nested diagnostic
context remains in the DEBUG/TRACE session files.

The recovery SELL cancellation summary keeps the stable `reasonCode` separate
from a concise human-readable `REASON` (for example, `BUY filled; recalculate
recovery SELL.`). The bounded console line must retain the complete reason
rather than truncating it; full structured entries—including stack traces and
all other normalized fields—remain in the DEBUG/TRACE JSONL files. Each entry
retains its timestamp, normalized severity, logging method, and redacted,
JSON-safe structured data. A console threshold change does not change either
file threshold.

The log directory is relative to the Harvester working directory. Run
`pnpm --filter @coinzilla/harvester dev` from the repository root, or run
the package command from `apps/harvester`. The development runner resolves
the package directory from its own script location and starts the child with
that working directory, so its terminal files always live in the canonical
`apps/harvester/logs/` directory.

The development runner appends raw child stdout and stderr to
`apps/harvester/logs/cumulative/terminal.log` and the `terminal.log` inside the current process session directory.
Both files receive identical raw output. The runner opens both destinations
before starting the child; a session-name collision or stream-open failure
stops startup without overwriting an existing session. Durable file capture
applies backpressure so output is not intentionally discarded during normal
disk operation. The VS Code/console display is best-effort and bounded: if the
terminal stops consuming output, display chunks are skipped until it catches
up, while file capture continues. At shutdown, the runner reports the number
of skipped display chunks when stderr is writable. A terminal-log write
failure is reported and stops the child process; no software can guarantee
capture through a storage failure.

The standalone `pnpm --filter @coinzilla/harvester start` command creates
structured DEBUG and TRACE session files using its own process identity. It
does not run the development terminal-capture runner and therefore does not
create terminal log files.

## Message design

Log messages describe the event or state transition—not the application that
emitted it. The application identity is already known from the process and log
destination. Do not prefix messages with `Harvester`, `App`, or a subsystem
name unless that distinction is genuinely needed to disambiguate the event.

Prefer short, specific, past-tense descriptions:

| Avoid | Prefer |
| --- | --- |
| `Harvester order event processed` | `Order update processed` |
| `Harvester subscribed to market prices` | `Market data subscribed` |
| `Harvester connected and subscribed to 2 enabled markets` | `Binance market-data stream connected; subscriptions: 2.` |
| `Harvester market price error handler failed` | `Market price error handler failed` |

Keep variable context in structured fields rather than embedding it in the
message. Include only fields that help identify or diagnose the event, such as
`symbol`, `side`, `price`, `quantity`, `action`, `status`, or a concise
`reason`. Use stable field names and machine-readable values.

### Ledger live-fill persistence outcomes

The asynchronous live-fill Ledger observer reports persistence as structured
fields, not as a conclusion inferred from message text:

- `persistenceStatus` is `succeeded` only after the execution repository
  resolves, `failed` when the execution upsert rejects, and `not-persisted`
  when event validation, provider-account resolution, or canonical-fill
  validation prevents an upsert.
- `persistenceStage` identifies the operation boundary, such as
  `VALIDATE_EVENT`, `RESOLVE_ACCOUNT`, `CANONICALIZE_FILL`, or
  `UPSERT_EXECUTION`.
- `operationIdentity` retains the fill, trade, and broker-order identifiers.
- `errorCode` is present only when an error exists. The stable
  `LEDGER_LIVE_FILL_PERSISTENCE_FAILED` fallback is used only when the
  execution upsert throws without its own code.

A resolved idempotent upsert (`inserted: false`) is still a successful
persistence outcome. These diagnostics do not change repository behavior or
prove the contents of a database independently of its returned operation
result.

### INFO versus DEBUG

INFO is the operator-facing event stream. Use it for:

- Startup readiness, connection/subscription completion, and shutdown outcomes.
- Order submissions, acknowledgements, fills, cancellations, and rejects.
- Trading decisions that produce an action, a pause, or another meaningful
  state transition.
- Errors that require attention, with a concise actionable reason.

Do not emit an INFO record for every routine market tick or every
`NO_ACTION` evaluation. Those high-frequency diagnostic details belong at
DEBUG (or TRACE when they include detailed internal state). A quiet market
should not flood the operator-facing console.

### Avoid duplicate and low-value messages

- Emit one record for one meaningful event. Do not log the same event once as
  "received" and again as "processed" unless the two records describe distinct,
  actionable stages and the distinction is useful.
- Do not restate information already obvious from the message or process
  context. For example, do not include `application: "harvester"` or repeat
  the symbol in both the message and structured fields.
- Prefer a completed outcome over vague activity wording: say what connected,
  what was subscribed, what order was accepted, or what failed.
- Keep messages stable and concise; put changing values in structured fields.
  Do not include full payloads, stack traces, internal snapshots, or
  serialization details in INFO output.

### Examples

A concise operator-facing record:

```js
logger.info({
  message: "Order filled",
  symbol: "DOGEUSDT",
  side: "BUY",
  price: "0.0722",
  quantity: "400",
})
```

A routine evaluation belongs in DEBUG rather than INFO:

```js
logger.debug({
  message: "Market evaluated",
  symbol: "DOGEUSDT",
  action: "NO_ACTION",
  price: "0.07223000",
})
```

These are message-design examples, not a claim that every current call site
already follows this policy. When changing a log call, update its tests and
keep the console allowlist in sync with any new fields intended for INFO.

### Portfolio Stats

Portfolio Stats remains a structured event in DEBUG/TRACE. The operator
console renders one compact line:

`🪙 CG PORTFOLIO DOGEUSDT: amount: 3.4 | earned: 3.4 | spent: 0 | net: 0.020`

- `amount` — total base quantity: active trading inventory plus retained coins.
- `earned` — retained/free base quantity accumulated from completed recovery cycles.
- `spent` — BUY cost for the current recovery cycle. It resets to zero when that
  cycle completes; it is not lifetime spend.
- `net` — cumulative quote net cash flow from confirmed BUY/SELL fills, including
  applicable commissions, rounded to three decimal places.

The base-coin unit is implied by the market symbol. The line must not print nested
inventory/accounting JSON and must remain within the ordinary 200-character
console budget.

### Startup connection summary

Name the connected resource explicitly and keep the terminal summary compact:
`Binance market-data stream connected; subscriptions: 4.` The count is the
number of enabled market subscriptions. This summary identifies the
market-data stream only; it does not imply that user-data readiness or trading
readiness has been established. The trading-mode connection message remains
`Binance market-data stream connected; Binance trading mode is TESTNET.`

### SYSTEM lifecycle events

Use `logger.system()` for meaningful infrastructure and process lifecycle
transitions. These are operator-visible state changes, not routine diagnostics.
Examples include:

- Journal started and closed successfully.
- Broker/WebSocket API connected and disconnected.
- User-data stream established or lost, and recovery completed.
- Market/book-ticker subscriptions established and all enabled markets ready.
- Trading engine activated after startup checks pass.
- Process startup readiness and shutdown completion.

Do not use SYSTEM for every incoming event, market tick, strategy evaluation,
or repeated connection-status heartbeat. Those belong at DEBUG or INFO
according to whether they represent an operator-relevant trading event.
SYSTEM entries remain cyan, but infrastructure/application records have no decorative ownership marker. Strategy markers are reserved for records with a canonical strategy owner.

## Shutdown phase terminal records

Shutdown work phases use one compact, 24-hour local-time terminal line:

```text
21:25:57 shutdown phase MARKET_INTAKE_STOP STARTED
21:25:57 shutdown phase MARKET_INTAKE_STOP COMPLETED
21:25:57 shutdown phase BROKER_DISCONNECT FAILED
```

`STARTED` means the phase operation began, `COMPLETED` means it returned under
its existing success criteria, and `FAILED` means its existing failure
criteria were met. These labels describe the current lifecycle outcome; they
do not change shutdown ordering or failure semantics.

The shared console transport owns terminal rendering and deduplication; lifecycle owners continue emitting structured phase records rather than formatting terminal text themselves.

The phase formatter normalizes and validates the phase/status tokens and timestamp
before producing a line. Malformed records fall back to the ordinary compact-
summary path. Formatting does not mutate the structured input.

The instantaneous `SHUTDOWN_REQUESTED` and `STOP_STATE_ESTABLISHED` milestones
are printed as `shutdown requested` and `shutdown state established`, not as
work phases. All other valid phase transitions retain their actual phase
identifier and status. The terminal phase line contains no JSON details,
correlation IDs, duration, or failure prose.

Consecutive duplicate suppression remains enabled. Its fingerprint includes
the normalized phase/status pair alongside the existing log level and method,
so different phases or statuses are always visible. A bootstrap composition regression creates the startup context with an explicit LPR route, invokes its default market-price reporter, and verifies the emitted LPR strategy ID and unchanged error payload without starting a broker or trading engine.

Strategy identity is part of the console duplicate-suppression fingerprint.
Identical messages from different strategies therefore remain separate
records. Structured DEBUG/TRACE files retain the strategy ID as a field.

## Order lifecycle terminal records

Order lifecycle events use a compact terminal formatter with consistent
columns across Coin Grabber and Legacy Position Reducer. Keep the strategy marker and
label separated by one space; avoid oversized column gaps and explanatory
client-ID labels:

\`\`\`text
TIME STRATEGY STATUS ORDER SYMBOL SIDE QUANTITY @ PRICE CLIENT ID
19:14:52 🪙 CG SUBMITTED #pending ADAUSDT BUY 50.00 @ 0.15260 h-325e71ba16494aeb875e6e-3
19:14:52 🪙 CG ACCEPTED #1341114 ADAUSDT BUY 50.00 @ 0.15260
19:14:53 🔴 LPR PARTIAL FILL #1341115 ADAUSDT SELL 49.90 @ 0.15410 | Executed: 20 | Remaining: 29.90
\`\`\`

Order events are reconciled against the registered broker order ID when available, with client order ID as the fallback. Strategy identity is derived only from immutable OrderRegistry ownership:
🪙 CG for CG_coinGrabber and 🔴 LPR for legacy-position-reducer. It never changes with
order status. Unowned diagnostics have no strategy marker. Supporting the LPR
label does not enable LPR runtime execution.

Lifecycle status is plain text and never replaces the strategy identity.
Only strategy-owned records carry 🪙 CG or 🔴 LPR; unowned system/application
records have no icon. Keep the field order compact and separate every field
with a single space: time, strategy, status, broker order ID (or `#pending`),
symbol, side, quantity, price, and pending client ID when needed. Do not pad
columns with large fixed-width gaps. Keep quantities/prices exact and do not
truncate order or client IDs.

SUBMITTED is emitted after the durable submission-intent barrier and immediately
before broker I/O; because the exchange order ID does not exist yet, the order
column shows `#pending` and the detail line preserves the client order ID.
ACCEPTED follows the canonical broker acknowledgement and registry update, and
carries the exchange-assigned broker order ID.
PARTIAL FILL and terminal states are logged only after canonical fill
reconciliation. CANCEL REQUESTED is logged after the durable cancellation
intent barrier and before the broker RPC. CANCELLED is logged only when the
canonical cancellation transition has been applied. Keep cancellation outcome
quantities (for example, `Executed: 0 | Cancelled: 400`) on the same terminal
line as the cancellation event. A fill that wins a cancellation race remains
FILLED; a later stale cancellation report is shown as an unowned informational
`STALE CANCEL IGNORED` record, never as a cancellation.
Stale and duplicate order reports are discarded before terminal fill-history
reconciliation; a duplicate FILLED report is still allowed to complete any
previously unprocessed canonical fill transition.

The engine owns successful order lifecycle logging after canonical reconciliation. The user-data boundary does not emit a second raw receipt or generic processed-event line.

No-op duplicate reports do not create repeated lifecycle records. Partial
fills and partially filled cancellations append exact-decimal executed and
remaining/cancelled quantities to the same line, separated by ` | `. Full
structured exchange evidence and diagnostic context remain in the DEBUG/TRACE
files; the terminal is the compact operator view.

When a broker order ID is not available yet (for example, a pending
submission), display `#pending` in the order-ID column and append the raw client
order ID at the end of that same line. Do not add `Client:`, `Client order ID:`,
or a separate indented line. The logger never derives strategy identity from a
client-order-ID prefix.

## Legacy Position Reducer order diagnostics

Set `DEBUG_LPR_SELL_ORDER=enabled` to emit opt-in `LPR_ORDER_TRACE` warning records to the Harvester terminal. The value is resolved once at bootstrap; unset, empty, `true`, or any other value keeps these traces disabled. Ordinary operational warnings are not filtered by this switch.

The trace follows the LPR decision and order lifecycle: runtime snapshot and eligibility gates, BUY/SELL policy inputs and outputs, authorization, order intent and reservation, durable submission, broker request/acknowledgement or unknown outcome, BUY-fill repricing and SELL cancellation/reconciliation, order events, and STOP resolution. Use the stable message suffix (for example, `runtime.snapshot`, `sell_decision.output`, `broker.place_order.request`, or `repricing.sell_cancel_reconcile.result`) to locate the stage.

These records are observational only. The diagnostic boundary emits bounded, allowlisted fields and exact decimal strings; it excludes credentials, signatures, raw broker/portfolio/result objects, and free-form error messages. Missing loggers, sanitization failures, and logger transport errors must not affect strategy evaluation, order submission, accounting, reconciliation, or STOP behavior. Disable the flag after the investigation.

## Legacy Position Reducer order diagnostics

Set `DEBUG_LPR_SELL_ORDER=enabled` to emit opt-in `LPR_ORDER_TRACE` warning records to the Harvester terminal. The value is resolved once at the Harvester bootstrap boundary; unset, empty, `true`, or any other value keeps these traces disabled. Ordinary operational warnings are not filtered by this switch.

The trace follows the LPR decision and order lifecycle: runtime snapshot and eligibility gates, BUY/SELL policy inputs and outputs, authorization, order intent and reservation, durable submission, broker request/acknowledgement or unknown outcome, BUY-fill repricing and SELL cancellation/reconciliation, order events, and STOP resolution. Use the stable message suffix (for example, `runtime.snapshot`, `sell_decision.output`, `broker.place_order.request`, or `repricing.sell_cancel_reconcile.result`) to locate the stage.

These records are observational only. The diagnostic boundary emits bounded, allowlisted fields and exact decimal strings; it excludes credentials, signatures, raw broker/portfolio/result objects, and free-form error messages. Missing loggers, sanitization failures, and logger transport errors must not affect strategy evaluation, order submission, accounting, reconciliation, or STOP behavior. Disable the flag after the investigation.

## Telegram Command Center interaction diagnostics

Inbound Telegram interactions use the existing Harvester logger through a structured diagnostic boundary. Every update is correlated by `telegram:<update_id>`; redelivered updates retain the same correlation ID. The interaction record identifies message versus callback, command/action, market symbol when relevant, application query/use-case, stage, and duration where applicable.

Telegram lifecycle records are emitted at INFO so they appear in the terminal as well as the structured DEBUG log; detailed exception stacks and nested causes remain available in the structured logs. The lifecycle includes `Telegram update RECEIVED`, `Telegram interaction AUTHORIZED` / `REJECTED`, `Telegram command STARTED`, `Telegram query STARTED` / `COMPLETED`, `Telegram market selection RECEIVED`, `Telegram confirmation REQUESTED` / `RECEIVED` / `CANCELLED`, `Telegram callback ACKNOWLEDGED`, `Telegram application operation STARTED` / `COMPLETED`, `Telegram response SENT`, and `Telegram interaction FAILED` / `HANDLED`. There are no per-poll success logs. Authorization rejections use WARN; failed queries, application operations, callback acknowledgements and response delivery use ERROR.

For state-changing actions, preserve the distinction between `applicationOperationInvoked`, `applicationOperationCompleted`, and `stateChanged`. A selection or confirmation page is not a successful pause/resume. A response-delivery failure after a completed application operation must not be reported as an application-operation failure.

Thrown errors are logged once at the appropriate interaction boundary with their original name, code, message, stack, and nested cause details. Non-exception failures use a stable `failureClassification` and safe `errorMessage`; do not manufacture an exception merely to label a failed result. Read-only query failures are distinct from application-operation failures.

Never log full Telegram updates, callback payloads, bot tokens, allowlist IDs, API credentials, or full account/order payloads. Redact the configured bot token from messages and stacks. Do not log the same exception at every layer; preserve it while adding context at the boundary that owns the interaction. See the [Telegram Command Center runbook](../operations/telegram-command-center.md) for stage interpretation and operator response.

## Relational runtime-error diagnostics

Harvester captures shared-Logger ERROR records from process logging setup onward. A bounded process-start buffer bridges the period before the environment-specific relational database is ready; after migration v4, a bounded asynchronous observer writes safe summaries to `runtime_errors`, correlated by the existing `runtime_session_id`.

The relational projection is intentionally non-authoritative. It does not control readiness, order ownership, trading decisions, or recovery. Explicit strategy/order facts are stored only when present in the logger entry; unknown or external events remain unattributed. The table has no foreign keys to orders or fills because a useful diagnostic can exist without either row.

The existing per-session DEBUG/TRACE JSONL files remain the complete diagnostic record, including stack and cause details. The relational mapper stores allowlisted fields and selected history-page diagnostics, redacts credential assignments from searchable messages, and excludes raw payloads and stack traces. The pre-database buffer and database writer are bounded; their dropped/failed counters expose when the relational projection is incomplete. Such failures are reported to the session logs and never block trading or broker-event handling.

At shutdown, the error observer stops accepting new relational records and drains its queue before the relational SQLite connection closes. If the database is unavailable or a write fails, inspect the session DEBUG/TRACE logs; absence of a relational row is not proof that no runtime error occurred.

Rejected order lifecycle summaries omit the broker order ID to prioritize the
market, side, quantity, price, and concise rejection reason. Example:

```text
21:45:17 🟡 CG REJECTED LINKUSDT BUY 2 @ 9.244 | Insufficient quote balance
```

Startup's market-data connected summary reports only the subscription count
(`Binance market-data stream connected; subscriptions: 5.`). Operator-facing
console summaries abbreviate Operational State Store as `OSS`; full structured
records and diagnostic files retain their diagnostic detail.

Startup failure descriptions preserve the concrete error name, stable/native
code, message, stack and nested cause chain. Credential-bearing fragments in
those message/stack strings are redacted (bot tokens, labelled API keys,
secrets, authorization values, passwords and URL userinfo); structured context
continues through the shared logger's sensitive-field redaction. The original
in-memory Error objects are not mutated.

## Strategy and market readiness

The startup readiness report is strategy-scoped as well as process- and market-scoped. Every configured executable route is represented under `report.strategies[]`, with one entry per strategy/market pair. A missing required Conservative engine snapshot is represented explicitly as `MARKET_SNAPSHOT_UNAVAILABLE`; LPR-only routes remain visible in the strategy report even when a Conservative engine snapshot is not required.

The status fields have distinct meanings:

- `status` describes the strategy/market evaluation itself: `READY`, `IDLE`, `WAITING`, `BLOCKED`, `FAILED`, `SKIPPED`, or `DISABLED`.
- `effectiveStatus` also accounts for account-wide readiness.
- `eventDelivery` records received market events and the last receive time.
- `evaluation` records evaluation count, last evaluation time, duration, result, human-readable `REASON` and stable `reasonCode`.
- `decision` records the action, mandatory human-readable `REASON` and stable `reasonCode`. A completed no-action decision is `IDLE`, not an error.
- `intent`, `authorization`, `submission`, `orders` and `accounting` distinguish observed lifecycle facts from stages that were not attempted or not reported; every attempted, deferred, rejected or completed decision carries its own `REASON` where that stage made a decision.

Account-wide open-order and safety checks retain `scope: "ACCOUNT"`. A market can therefore report market-local `READY` while its `effectiveStatus` is `BLOCKED` or `DEGRADED` due to an account-wide blocker or warning. Do not relabel an account blocker as a market-local failure.

Market-price evaluation emits a DEBUG record for each routed strategy/market evaluation. A change in status, reason code or human-readable reason emits a compact INFO record, so the first `IDLE`/no-action decision and subsequent meaningful state transitions are visible in the terminal without promoting every market tick to INFO. Records include strategy ID, symbol, action, visible `REASON`, stable `reasonCode`, evaluation/decision identity when available, count and duration.

**Decision-reason contract:** every decision across Conservative CG, Aggressive CG, LPR and future executable strategies must emit a bounded, human-readable `REASON`, including successful BUY/SELL actions and `NO_ACTION`, `WAIT`, `BLOCK`, `SKIP`, authorization and submission outcomes. Keep the stable `reasonCode` separate. A blocked decision must identify every failed predicate and its actual versus required value; a generic `*_GATES_NOT_MET` code is not an explanation. The reason must come from the same inputs and predicates that selected the outcome, not from a later guess or generic status formatter. Terminal presentation uses the explicit `REASON` label.

Example:

```text
[HEALTH] Strategy legacy-position-reducer: IDLE
[HEALTH] [BLOCKED] legacy-position-reducer/BTCUSDT
strategyId=legacy-position-reducer symbol=BTCUSDT action=NO_ACTION
REASON=No recovery Position inventory is eligible for a SELL.
reasonCode=NO_REDUCIBLE_POSITION accountScope=BLOCKED
```

These projections and counters are observational only. They must not authorize, suppress, retry, resize, price or otherwise change a trading action. Raw broker payloads, credentials and arbitrary diagnostic objects are not copied into strategy-health records. Reasons are length-bounded and allowlisted; stable reason-code tokens remain separate from human-readable `REASON` text. Bounded malformed numeric tokens are retained only in sanitized diagnostic records so fail-closed input validation remains diagnosable. Credentials, signatures, raw provider payloads and unrestricted error bodies are rejected rather than copied.

## Startup account-history synchronization

The relational history cursor is scoped by provider instance, provider type, account, environment and symbol. Its `reconciliation_version` is zero until a complete order/trade history reconciliation has finished; only then may `markHistoryReconciled` advance it. The production cursor repository implements `get`, `saveOrderCursor`, `saveTradeCursor`, `beginHistoryReconciliation` and `markHistoryReconciled`. The synchronizer checks this complete contract before invoking history retrieval. Migration 6 adds the reconciliation-version column with a safe zero default for existing cursors.

A cursor version must never advance after incomplete pages, provider errors, mapping failures or persistence failures. Intermediate progress diagnostics remain best-effort as defined by PR #2166; final synchronization status and cursor durability retain their existing required boundaries.

## Legacy Position Reducer decision trace

LPR emits bounded `LPR_ORDER_TRACE` records for every market
evaluation and the order-decision/submission lifecycle. Every decision record
includes a human-readable `REASON` and a separate stable `reasonCode`,
including BUY/SELL eligibility, NO_ACTION/WAIT/BLOCK, authorization,
submission, broker outcomes and runtime/route skips. SELL eligibility skips
list every failed predicate and actual value; runtime snapshots expose the
authoritative STOP-workflow explanation behind BUY admission blocks. A durable
STOP intentionally blocks new BUY admission while allowing the recovery SELL
path after the STOP fact is persisted; a SELL fill does not clear that latch.
Explicit operator resolution and the required controlled restart are needed
before BUY admission can reopen. If a separate SELL safety gate is closed, its
own blocker reason must be reported; never attribute that SELL block to the
BUY-only STOP latch. Records also retain durable
intent/reservation boundaries and safe order lifecycle correlation. Records
are sanitized and failure-isolated. By default, traces are DEBUG and are written to the session
diagnostic files. Setting `DEBUG_LPR_SELL_ORDER=enabled` promotes only these
LPR trace records to WARN for terminal visibility; it does not enable or
suppress trace emission, and it never changes trading behavior. Unrelated
application records retain their original severity. The traces are evidence
for diagnosis only and never authorize, block, or otherwise influence trading.

## Grid decision and order trace

Grid has an independent opt-in `GRID_ORDER_TRACE` diagnostic stream. Set
`DEBUG_GRID_ORDER=enabled` to emit these records through `logger.debug` in
the terminal and the session DEBUG/TRACE diagnostics. The value is resolved
once during Grid runtime composition. Unset, empty, or any other value keeps
the Grid trace stream disabled. Unlike the historical LPR terminal promotion,
Grid traces are never promoted to WARN; operational ERROR records retain their
normal severity.

The trace correlates each market-price observation with its original event
timestamp/identity, configured range and budget, runtime state, account
user-data readiness predicates, warm-up decision, eligible level, and final
strategy decision/reason. Order traces cover local validation, duplicate and
in-flight checks, exact-decimal LIMIT/GTC request terms, submission-port
dispatch, shared-engine result, broker acknowledgement identity, local level
registration, deferral/rejection/UNKNOWN outcomes, and elapsed time. Fill
traces retain canonical fill identity, quantity, quote notional and commission
status, fee-aware replacement inputs/outputs, and replacement submission
results. Restore, reconciliation and shutdown traces record the evidence
needed to explain why the runtime can or cannot safely proceed.

Each record carries canonical `strategyId=grid`, market/settings identity and
an observation timestamp. Error traces retain a bounded safe name/code/message
cause chain. The logger allowlists fields and drops arbitrary nested payloads,
credentials, signatures, URLs and unsafe provider messages. Diagnostic
emission is failure-isolated: it cannot authorize, suppress, retry, resize,
reprice or otherwise change an order or safety decision. An UNKNOWN submission
continues to block new submissions until exact broker/client order identity
reconciliation proves its terminal outcome.

## Strategy labels and ownership

Terminal strategy markers and Telegram notification labels come from the same bootstrap-owned strategy metadata registry:

- `🟡 [CG]` / `[CG]` — canonical `CG_coinGrabber`.
- `🟠 [GC-A]` / `[GC-A]` — canonical `GC-aggressive`.
- `🟣 [LPR]` / `[LPR]` — canonical `legacy-position-reducer`.

Keep canonical `strategyId` as structured lifecycle/log data. The short label is display-only; historical LPR aliases resolve to the canonical LPR metadata and must never be persisted as a new strategy identity. The generic console transport consumes the injected marker map and must not hardcode strategy IDs.

Order lifecycle logs and Telegram notifications must use the owner registered for the actual broker/client order. Applied fills carry the registry-resolved owner into their lifecycle DTO, and Journal replay validates it against the original order. When ownership is absent, the order-event workflow emits the exact `ORDER_STRATEGY_OWNERSHIP_UNRESOLVED` diagnostic with `strategyId: null`. The display layer renders `[STRATEGY UNRESOLVED]` and never guesses from symbol or active strategy. Unresolved ownership is not eligible for strategy accounting: registered fills and terminal order events fail closed and are never routed through a default Conservative adapter. Legacy orders may be reconciled only after an explicit durable owner is recovered; no symbol, side, active configuration, order purpose, or client-ID heuristic may assign an unknown order. A strategy logger must preserve that explicit unresolved identity rather than replacing it with its wrapper's default strategy.

Recovery completion is a strategy-owned output port from the Conservative recovery-cycle workflow. It publishes `RECOVERY_CYCLE_COMPLETED` only after the durable cycle fact and Portfolio/RecoveryLedger reset. The event carries canonical `CG_coinGrabber`; a failed notification publication emits `RECOVERY_CYCLE_COMPLETION_PUBLICATION_FAILED` and does not roll back the completed cycle.

Aggressive portfolio diagnostics use an Aggressive-scoped strategy logger, not the Conservative logger supplied to the shared Portfolio composition. LPR diagnostics retain their canonical LPR logger. Never infer attribution from symbol, enabled strategy configuration, or order purpose.
