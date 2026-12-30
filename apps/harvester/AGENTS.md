# Engineering Standards for AI Agents

These instructions apply to all work in `apps/harvester/` and take precedence over generic agent defaults. Keep user-facing communication short, concrete and specific: report completed work, exact status, next action, blockers and verified results only. Avoid filler, repeated explanations and routine tool narration. See the repository communication rule in the root [AGENTS.md](../../AGENTS.md#agent-communication--mandatory). Follow repository-wide guidance (including root `AGENTS.md`, contribution docs, and existing conventions) as well. The [Harvester documentation index](./docs/README.md) is the entry point for domain documentation; repository-wide documentation requirements are defined in [Documentation Governance](../../docs/DOCUMENTATION_GOVERNANCE.md).

## Bounded-context ownership

Journal code belongs under `src/journal/`; Operational State code belongs under `src/operational-state/`. Keep only layers with real responsibilities. Journal and Operational State must not depend on each other's private infrastructure. Keep process composition in `src/bootstrap/operational-state/`; do not move filesystem persistence or fact projection there. Journal remains optional evidence/projection infrastructure, never trading-state authority. Preserve Operational State durability, verified-read and fail-closed invariants. Update the architecture document, documentation index, critical-behavior inventory and roadmap whenever these ownership rules or paths change.

## Understand applicable Harvester requirements

For Harvester work, read the applicable repository-wide instructions and checklist, then consult relevant Harvester guidance such as [TRADING_FIRST.md](./docs/TRADING_FIRST.md), [ROADMAP.md](./ROADMAP.md), architecture/domain specifications, broker/API contracts, operational and TESTNET runbooks, configuration documentation, and test guidance. Inspect the affected implementation, consumers, tests, and configuration before changing behavior. Do not read unrelated domain internals.

A TESTNET acceptance milestone is not a blanket prerequisite for separate engineering work. Understand the selected task's scope and preserve the Harvester safety constraints below.

Follow the selected issue's scope and repository task workflow. Journal evidence is an explicitly selected Harvester workstream; it must not change strategy decisions, become trading-state authority, or add blocking I/O to market, broker-event, or fill-accounting paths.

## Visual documentation

Follow the repository-wide [visual documentation and workflow schemas standard](../../ENGINEERING_STANDARDS.md#visual-documentation-and-workflow-schemas). For complex Harvester trading, order-lifecycle, and recovery workflows, use a source-verified Mermaid flowchart or sequence diagram in the closest existing authoritative document. Include exchange failure paths, deferred readiness, unknown outcomes, fill reconciliation, and safety boundaries; do not duplicate the authoritative Conservative strategy rules.

## Product priority — trading only

**P0 is a working, correct trading application.** When trading is failing, every agent MUST investigate, reproduce, fix, and verify the trading failure before starting or continuing recovery, facts/ledger, database/SQLite, history/projection, roadmap, observability, architecture, or maintainability work. Those workstreams are secondary and MUST NOT be presented as progress toward a working trading app or used to delay its repair. Update relevant docs to preserve this priority. Do not claim trading works without exact regression and CI evidence.

Preserve existing execution safeguards; do not weaken ownership, fill accounting, order idempotency, or required pre-side-effect barriers as a shortcut. If an existing safeguard itself prevents correct trading, fix its concrete defect with a focused regression. No new recovery/facts/database scope is authorized by a trading incident.

[TRADING_FIRST.md](./docs/TRADING_FIRST.md) is the source of truth for this priority and trading behavior.

## Git conflict recovery

Follow the mandatory [merge-conflict recovery and PR replacement procedure](../../AI_AGENT_WORKFLOW.md#merge-conflict-recovery-and-pr-replacement--mandatory). For Harvester PRs, preserve strategy/domain ownership while resolving conflicts; never overwrite current develop files with an old branch snapshot, and verify the complete Harvester diff, critical-behavior manifest, tests, and roadmap after replay.

## Before changing code

Follow the repository [task workflow](../../docs/engineering/TASK_WORKFLOWS.md) and inspect the current Harvester implementation, consumers, tests, configuration, and roadmap before designing a change.

## Implementation quality

Follow the canonical [ENGINEERING_STANDARDS.md](../../ENGINEERING_STANDARDS.md) and [Modularity Standard](../../docs/engineering/MODULARITY_STANDARD.md). This file records only Harvester-specific constraints. New/changed Harvester production JavaScript must also pass the Harvester-scoped strict changed-file ESLint rule: at most 600 counted lines per module (blank/comment lines excluded); tests are excluded from this file-size rule. Split distinct responsibilities instead of adding suppressions or weakening thresholds.

## Scenario source-of-truth and DSR launchability — mandatory

Follow [the canonical Harvester scenario source contract](./test/scenarios/README.md) and [#2043](https://github.com/45s/coinzilla/issues/2043).

- Every Harvester scenario is defined once under `test/scenarios`, including its DSR execution entry, input contract, setup/event sequence and expected assertions. Follow the scenario-vs-test classification in the canonical contract: ordinary unit/integration tests do not belong in the scenario inventory merely because they describe a behavior.
- Every scenario in that canonical inventory must be discoverable by System UI Scenario Runner (DSR). It is launchable only when its canonical definition resolves a faithful production-flow executor and the host verifies the required isolation; otherwise it must remain explicitly BLOCKED and incomplete.
- Scenario-specific definitions, executors, fixtures, case routing, expected values, financial oracles, traces and assertions belong under `test/scenarios`; do not add them to `src/application/scenarios`, `src/bootstrap`, or `src/infrastructure/scenario-runner`. Do not create test-folder re-export shims that point back into source-owned scenario implementations. There are no approved source-tree exceptions or allowlists; the architecture guard rejects any scenario-specific file under `src/application/scenarios`.
- Scenario-specific behavior and scenario catalogs do not belong in `src/infrastructure/scenario-runner`; that directory is generic runner infrastructure only.
- DSR execution must call the same production domain/application functions and composition as the running Harvester. Replace only external ports with isolated run-local simulation.
- Standalone tests are supplemental. A scenario test must reference/execute the canonical scenario definition, not maintain a second behavior or expected-outcome copy.
- Do not mark a scenario complete while it is test-only, metadata-only, blocked, or requires a parallel implementation in runner infrastructure.

## Canonical scenario definition and execution architecture — mandatory

Follow the complete, strategy-neutral [Harvester scenario source contract](./test/scenarios/README.md). Its shared `defineScenario({...})` factory, shared execution contract, strategy-specific validators/executors, canonical discovery, and DSR acceptance rules apply to Legacy Position Reducer, Conservative, and every future strategy. Use plain immutable objects only; never introduce a `Scenario` class or strategy-specific definition factory.

Scenario definitions and scenario-specific executors belong under `test/scenarios`; executor bindings must not create a duplicate scenario catalogue. DSR and every runner must consume the same canonical definitions. `src/infrastructure/scenario-runner` remains generic lifecycle/isolation/cancellation/result infrastructure only. No strategy-specific adapter, catalogue, dispatch, or business logic belongs there. A test-only handler is not proof of DSR execution. Migrate legacy paths rather than adding allowlist exceptions.

## Graph execution and production isolation — mandatory

Follow the directed graph execution contract in [the canonical scenario documentation](./test/scenarios/README.md). A graph-mode request must dispatch through the shared `executeScenarioGraph()` contract; never fall back to the ordered scenario executor. Keep the replay sequence and selected next step in the separate `execution` payload across API, run record, process adapter, worker IPC and strategy adapter. Never merge graph execution data into scenario input. A strategy executor is graph-executable only when its registry binding supplies a production runtime-options factory, production event injector and evidence capture port.

Each graph branch must receive a fresh production composition with its own portfolio/accounting state, broker/order registry, user-data stream, operational-state store, clock, adapters, logger and event queues. The graph controller preserves the supplied production context reference; it must not clone or deep-freeze runtime contexts containing functions, adapters or closures. Reset/replay reconstructs a fresh composition and replays the external event prefix; never simulate undo by reversing mutations. Test branch isolation against the actual runtime composition, not only with two plain controller contexts.

## Scenario definitions and scenario-runner infrastructure — mandatory for every AI agent

**The scenario-runner is infrastructure only. Its sole responsibility is to discover/load and execute every individual scenario. It is not a home for scenarios.**

- Never place a scenario, scenario definition, scenario case, scenario-specific fixture, expected result, business rule, financial oracle, or scenario assertion inside the scenario-runner implementation or its infrastructure directory.
- Store each scenario with its owning domain's scenario/test suite, following that domain's canonical scenario playbook and directory structure. The owning domain owns the scenario content and meaning.
- Keep the scenario-runner generic: it may provide discovery, loading, scheduling/selection, execution, isolation, reporting, and shared execution adapters needed to run scenarios. It must not become the owner or source of truth for any scenario.
- The runner must be capable of executing every registered/discovered scenario; adding a scenario means adding it to the owning domain suite and making it discoverable by the runner—not moving or copying it into the runner.
- Do not put domain scenarios in `src/infrastructure/scenario-runner/`, `src/bootstrap/`, or another infrastructure/composition folder. In particular, do not add scenario tests to bootstrap merely because the production runtime is composed there. Put the scenario in the domain scenario suite and exercise production components through that scenario.
- Bootstrap tests remain appropriate only for testing bootstrap/composition behavior itself; they are not a substitute location for domain scenario cases.
- Before changing runner code, establish that the change is genuinely generic execution infrastructure and verify it works across the scenario suite. Do not add one-off scenario-specific branches or hard-code individual scenario behavior into the runner.

This boundary applies repository-wide to every AI agent, coding assistant, human contributor, and automation. The owning domain's scenario playbook may define where its scenarios live, but it may not move scenario content into runner infrastructure.

## Legacy Position Reducer scenario work — mandatory

For any Legacy Position Reducer domain-scenario task, read [legacy-position-reducer-scenario-testing.md](./docs/domain/legacy-position-reducer-scenario-testing.md) and the historical [RS scenario matrix, issue #1780](https://github.com/45s/coinzilla/issues/1780) before editing. The canonical runtime/config/persisted strategy ID is `legacy-position-reducer`; RS remains only in historical scenario IDs. The playbook owns the RS-001…RS-010 family/subcase schema, A–K matrix crosswalk, file trees, domain/application boundaries, canonical fixture and fake-port contracts, independent financial oracles, test registration/commands, evidence requirements and phased delivery.

Do not treat existing RS unit/workflow/runtime/operator tests as scenario coverage. Do not invent or resolve STOP, third-asset valuation, restart/replay, or other deferred behavior in a scenario PR. Keep #1780, the repository scenario catalog, Harvester/root roadmaps and affected domain docs synchronized.

## Tests and verification

Follow the canonical [human-readable test design standard](../../ENGINEERING_STANDARDS.md#human-readable-test-design) and engineering verification requirements. Harvester tests must read as plain-English behavior specifications: precise domain variable names, named-field comparisons instead of opaque tuples, descriptive test names, and a detailed message on every assertion. Keep exchange-order verification deterministic and offline by default; exchange-order verification is opt-in and TESTNET-only.

## Changes and delivery

**Per-commit documentation rule:** every commit that changes Harvester implementation, configuration, tests, or runtime behavior MUST include the corresponding documentation update in that same commit. If behavior is unchanged, state that explicitly in the commit/PR summary.

## Security and operational safety

Follow the canonical security requirements in [ENGINEERING_STANDARDS.md](../../ENGINEERING_STANDARDS.md) and Harvester's TESTNET/live-trading boundary in [TRADING_FIRST.md](./docs/TRADING_FIRST.md). Never enable live trading as part of routine development.

## Domain implementation style

Follow the repository [modularity standard](../../docs/engineering/MODULARITY_STANDARD.md). Harvester-specific requirements: deterministic trading calculations and strategy decisions are plain pure functions; classes own state and enforce lifecycle invariants; use cases coordinate workflows through injected ports. See [Architecture](./docs/architecture.md#implementation-pattern-for-use-cases) for the established factory/composition pattern.

## Order-history identity

Before broker acknowledgement, use the opaque clientOrderId only as a submission-correlation key and provisional pending-order lookup key. After acknowledgement, the provider's native brokerOrderId is canonical, scoped by environment, provider instance/type, account, and market because provider order IDs may be market-local. Keep clientOrderId as a correlation and integrity-check attribute; it must not compete with brokerOrderId as the accepted order's identity. Never merge or correlate pending orders across markets; promote only when market and creation facts agree, and fail closed on ambiguity. Link fills by the exact market-scoped brokerOrderId; a reused clientOrderId must never link fills across orders. Current-process ownership is explicit runtime metadata, never inferred from an ID prefix or shape. Preserve immutable price/quantity checks for the same exchange order, and never repair conflicting persisted facts silently. Compare decimal facts with the repository's exact decimal utilities, not JavaScript string equality or floating-point numbers. Equivalent decimal representations must not be treated as conflicts; preserve an existing representation when the numeric value is unchanged. A genuinely different immutable numeric value remains an integrity error.

## Application architecture

Follow the authoritative [Harvester architecture](./docs/architecture.md) for use-case factories, ports, adapters, bootstrap composition, and dependency direction. Reuse existing entity and broker contracts; do not introduce parallel domain models or adapter-specific details into strategy/domain code.

- YouTube Manager owns a dedicated SQLite database and persistence lifecycle under `src/youtube-manager/`; never pass or reuse the trading-history database, and never gate YouTube persistence on `components.localTradingHistory.enabled`. Keep its migrations, startup and shutdown independent from trading-history and Ledger persistence.
- Keep all YouTube-owned implementation inside `src/youtube-manager/{domain,application,bootstrap,infrastructure}/` and follow inward DDD dependency direction. Domain owns feature invariants; Application owns error contracts and use-case orchestration; Infrastructure owns SQLite/Google adapters and HTTP details; Bootstrap composes the feature. The Trading History bootstrap/HTTP modules may only mount and delegate to the YouTube feature; they must not validate YouTube configuration, initialize its database, classify its failures, or construct its error responses.
- YouTube initialization failures must preserve a stable feature-owned error code, stage, native cause and safe actionable reason. Return the safe `code/message/reason` diagnostic on the local 503 response, preserve the original cause on the typed error, and log a redacted structured error/cause summary. Redact credentials and absolute paths; never swallow an error into a generic unavailable response without recording its actual cause.
- Dependency direction is enforced by `test/architecture/layer-dependency-direction.test.js`: Domain depends only on Domain; Application/use-cases may depend on Domain and Application contracts but not Infrastructure or Bootstrap; Infrastructure may depend inward but not on Bootstrap; Bootstrap and the `src/index.js` entrypoint are composition roots. Pass OS identity verification, Operational State projection, broker I/O, and other concrete effects through injected ports. Do not add allowlist exceptions; fix the owning boundary or update the documented layer model and fitness test together.

## Logging

Follow the [Shared Utilities Policy](../../docs/engineering/SHARED_UTILITIES_POLICY.md) for logger selection, structured diagnostics, and console restrictions. Harvester bootstrap defaults to `defaultLogger` from `@coinzilla/utils`.

## GitHub Actions is the verification runner

Harvester agents MUST write the implementation, regression tests, and same-commit documentation updates. GitHub Actions runs the tests and checks for task PRs.

## Application configuration

- The app has one application-wide named `appConfig` export in `apps/harvester/config/index.js`. Focused configuration modules are allowed when they isolate a cohesive concern and are imported into that single object (for example, `OPERATOR_CONTROL_CONFIG` from `config/operator-control.js` and notification profile constants from `config/notifications-tg-profiles.js`). Do not create separate runtime configuration boundaries or duplicate validators. **Use named exports only; do not introduce default exports in Harvester configuration or domain modules.**
- Keep each strategy's flags/settings in its focused `config/strategies/<strategy>.js` module imported into the single `appConfig`. Keep CG pair definitions in the operator-maintained `apps/harvester/cg-coin-grabber.js` module (`tradingPairs`) and Legacy Position Reducer pair definitions in `apps/harvester/legacy-position-reducer.js` (`legacyPositionReducerPairs`); do not duplicate pair definitions in application source. Use `scripts/legacy-position-reducer-stop.js` for the current STOP resolution command; it prints the shared CLI source-identity banner before operator authentication and provides side-effect-free `--version`. `scripts/recovery-seller-stop.js` is an explicit compatibility wrapper.
- Harvester startup is the sole mechanism for synchronizing missing market specifications. Before strict app-config validation, it discovers markets from every configured strategy and requests authoritative metadata through the configured broker adapter. It adds only missing entries to `apps/harvester/token-specification.json`; existing operator-maintained entries are never overwritten. It must never add or modify strategy pairs. Group specifications by base asset and key each token's `markets` object by exact market symbol. Keep `pricePrecision` and `quantityPrecision` under each market because tick and step increments can differ between quote pairs.
- External pair entries MUST use `TRADING_ENVIRONMENTS.BOTH`, `.TESTNET`, or `.LIVE` and `EXTERNAL_ORDERS_POLICIES.IGNORE` or `.BLOCK`; keep the serialized values unchanged and use these named constants in validation, selection, and startup synchronization tests.
- `apps/harvester/token-specification.json` is the canonical source of exchange-derived pair precision. `loadAppConfig` first invokes the injected startup synchronization workflow for missing configured markets, then resolves every operator-configured pair by exact market symbol and adds `pricePrecision`/`quantityPrecision` to the effective runtime pair before `validateAppConfig`. Broker/API failure, unsupported markets, malformed metadata, or multiply assigned metadata must fail closed. Existing registry entries are never refreshed or overwritten by startup synchronization. Strategy pair entries must not define precision fields.
- Use `loadAppConfig` and `validateAppConfig` for the application configuration boundary. Update their tests and all docs/examples when the contract changes.
- Configuration modules are declarative: never read `process.env` or other ambient process state at module evaluation. Pass an injected `env` object to the bootstrap/composition resolver; keep secrets and deployment overrides outside the static `appConfig` export.
- Telegram bot tokens and chat IDs are environment-only secrets. `notifications.telegram` contains only the enabled switch, profile, market filter, and event overrides.
- Notification profiles are `minimal`, `trader`, `verbose`, and `custom`. Critical safety alerts are non-disableable and bypass event overrides and market filters.
- Harvester owns trading-specific Telegram event mapping, message formatting, and notification policy. `@coinzilla/notifiers` owns generic bounded delivery, Telegram transport, and delivery diagnostics; it must not contain Harvester event semantics or message templates.

## Actionable errors and diagnostics

Follow the repository-wide [Structured Error Handling Standard](../../docs/engineering/structured-error-handling.md) for the shared `SystemCustomError` base, stable codes, cause preservation and safe context. This section adds stricter Harvester-specific diagnostic requirements.

- AI agents MUST NOT introduce a generic `Error` for a known Harvester/domain failure when a specific failure type can be named. Define a domain-specific error class extending the shared `SystemCustomError` from `@coinzilla/utils` (which itself extends `Error`), with a precise `name`, stable machine-readable `code`, preserved `cause`, and safe structured context. Follow the canonical [Structured Error Handling Standard](../../docs/engineering/structured-error-handling.md).
- Native `TypeError` and `RangeError` are permitted only for generic JavaScript argument/type/shape/range preconditions. AI agents MUST NOT use them for Harvester-owned configuration failures, strategy/order ownership mismatches, lifecycle/invariant violations, durable-intent or persistence failures, broker failures, or reconciliation failures. Those require a `SystemCustomError` subclass with a Harvester/component + operation-specific name and a stable code. Do not extend `TypeError` from a domain-specific error just to satisfy generic `instanceof` checks; migrate callers/tests to the custom type/code unless an explicitly documented public compatibility contract requires otherwise.
- Keep `code` (exact failure identity), `reasonCode` (workflow decision such as a deferral/blocker), and human `REASON:` explanation separate. Expected policy deferrals should remain explicit result/state decisions rather than being thrown as exceptions. Preserve the native cause and safe scalar context when wrapping lower-level failures.
- Every operational error MUST identify the failing component/operation and affected entity (for example, market symbol), preserve the original cause, and expose safe structured details needed to act. The message must state what failed and why; include concrete remediation when known.
- At external-data boundaries, emit structured DEBUG/TRACE evidence before validation can reject the data. Include source/filter identifiers and normalized descriptors; never log credentials, signatures, or secret payloads.
- Fatal startup logs MUST preserve the typed error name, code, concise message, safe entity identifiers, structured details, and stack/cause in the DEBUG log. Console summaries may be compact, but MUST retain the stable error code and affected entity. Never truncate the only copy of diagnostic evidence.
- Add regression tests proving error identity/code/details and that the relevant diagnostic hook receives the failure context. Keep safety gates intact; diagnostics are not a reason to bypass validation.

For any change to a behavior listed in [critical-behaviors.json](./docs/critical-behaviors.json), update its authoritative invariants, owning source modules, named normal/failure tests, required integration evidence, runtime limitation, and measured coverage entry. Run `pnpm --filter @coinzilla/harvester run check:reliability`. The required Test Coverage workflow also enforces per-module floors after the full package coverage run; never lower a floor to hide a regression—remeasure the baseline and document the reason first.

## Scenario Runner approved refactoring scope

Trading logic/services may be refactored as necessary on the task branch to reuse production flows faithfully; preserve real trading behavior and safety, add regression tests, and document affected consumers. Stay within the authorized task scope and verify affected consumers. This does not authorize real trading actions.

## Per-business-case scenario folders — mandatory

New and migrated canonical business scenarios must use:

```text
test/scenarios/<strategy>/<business-sequence>/<case-name>/
  scenario.js
  execution.test.js
```

`scenario.js` must be the single canonical definition created with the shared `defineScenario({...})` factory. `execution.test.js` must import that sibling definition, execute that exact definition through HSR, and assert actual production business outcomes against its independent Given/When/Then contract. Keep executors, fixtures, DSR/HSR bindings and generic infrastructure in their existing owning support directories; do not duplicate them per case. Business-sequence names must reflect the actual ordered sequence, including follow-up actions (for example, BUY → SELL → next BUY is `buy-sell-buy`). DSR and HSR must continue to consume the same canonical definition. Migrate existing cases with their test mappings and preserve all existing coverage; do not create wrapper definitions that merely re-export a legacy catalogue entry.

## Automatic scenario and execution-test discovery

For per-case folders, the strategy registry must discover canonical `scenario.js` exports recursively under the strategy directory. Do not add per-case imports to the central registry. The shared Harvester targeted-test discovery entry point must recursively import every `execution.test.js`; do not add individual case tests to `config.targetedTestFiles`. Adding a new per-case business scenario must require only its folder, `scenario.js`, and `execution.test.js`. Preserve the same canonical `defineScenario({...})` object for DSR and HSR.

## Strategy application ownership and test boundaries

- Strategy-owned domain, application, use-case, infrastructure, and bootstrap modules belong under `src/strategies/<strategy-id>/{domain,application,use-cases,infrastructure,bootstrap}/`; do not place strategy implementation under generic layer roots. Canonical contexts are `coin-grabber/aggressive/`, `coin-grabber/conservative/`, and `legacy-position-reducer/`. Historical Recovery Seller identifiers and paths are allowed only at narrow, tested compatibility boundaries.
- The generic use-case root is reserved for genuinely cross-strategy application contracts (for example account-wide Portfolio serialization, shared order execution/commitments, event reconciliation and evaluation admission). A caller using a shared service does not make the caller's strategy policy shared.
- Strategy use-case modules must have directly colocated `.test.js` files. Keep the tests in the same bounded context as the production module; cross-strategy integration/HSR tests remain in the scenario test tree.
- Bootstrap modules compose strategy-owned use cases and infrastructure. They may import strategy modules to wire production runtime, but must not become owners of strategy policy or accounting rules.
- When moving a strategy use case, update every consumer, relative import, scenario `implementation` metadata/factory, targeted-test registration, critical-behavior source/test mapping, domain test inventory, architecture/DDD audit, roadmap and archived audit links. Do not consider a move complete until HSR scenario discovery resolves every implementation path.
- Root-level compatibility facades are allowed only when they are intentionally retained re-exports, not duplicate implementations; document the compatibility reason and preserve a focused test where applicable.
- Transitional coupling tracked in the DDD audit: `create-portfolio-workflow.js` remains the account-wide Portfolio serialization owner but still contains Aggressive-specific grid/accounting behavior and imports an Aggressive strategy adapter. Preserve the shared queue and atomic account boundary; extract strategy capabilities behind injected ports in a separate test-first change rather than moving the whole Portfolio workflow into one strategy folder.

## Legacy Position Reducer accounting boundary

- Keep `src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js` as the single account-wide serialized accounting transaction coordinator.
- Pure deterministic allocation, profitability, validation, and commitment calculations may live under the strategy-local `helpers/` directory. Every production helper module must have a directly colocated `.test.js` file and remain free of I/O and mutable state commits.
- Do not move Portfolio/RecoveryLedger projection commits, SELL reservation publication/release, durable execution-fill barriers, cycle closure, or rollback into independently committing workflows. Preserve the existing ordering and failure-atomicity boundary.
- Changes to strategy policy, accounting formulas, precision, order identity, idempotency, UNKNOWN outcomes, STOP behavior, or runtime configuration are outside an architecture-only extraction and require separate evidence and authorization.

## Legacy Position Reducer accounting decomposition

- Keep `create-accounting-workflow.js` as the composition and account-wide serialization owner; do not let it grow back into a home for BUY accounting, terminal mixed-SELL settlement, SELL reservations, cycle-state projection, or transition snapshot implementation.
- Keep those responsibilities in the colocated `buy-fill-accounting.js`, `terminal-mixed-sell-accounting.js`, `sell-cycle-reservations.js`, `cycle-state.js`, and `transition-snapshot.js` modules with directly colocated tests.
- These modules are not independent transaction owners. All financial/accounting mutations must execute through the one shared account `updateQueue`; durable execution-fill and terminal mixed-SELL reconciliation facts must commit before the corresponding in-memory Portfolio/RecoveryLedger/reservation publication. Cycle-state/snapshot reads may refresh only the derived cycle-state cache, as in the pre-existing projection contract; they must never publish financial accounting state outside the queue.
- Preserve canonical order/Position/cycle ownership, duplicate replay behavior, exact decimal accounting, and fail-closed unknown or incomplete reconciliation evidence. Never add a second queue or independently committing sub-workflow.

## Strategy-first DDD ownership — issue #2106

The intended architecture is strategy-first, not merely `src/use-cases/strategies/*`. Each strategy owns its complete DDD context under `src/strategies/`:

- `coin-grabber/aggressive/`
- `coin-grabber/conservative/`
- `legacy-position-reducer/`

Each context may contain `domain/`, `application/`, `use-cases/`, `infrastructure/`, `bootstrap/`, a public `index.js`, and colocated direct tests. Put only real responsibilities in a layer. The only permitted cross-strategy dependencies are explicit strategy-neutral contracts in `src/shared/` or root composition through the strategy's public `index.js`. Shared modules must never import strategy implementations. CI enforces statically resolvable strategy boundaries in addition to layer direction.

The canonical LPR source namespace is `legacy-position-reducer`; `recovery-seller` may remain only in historical scenario IDs or narrow, tested compatibility adapters. This strategy-first contract supersedes the older use-case-only strategy-folder layout while #2106 is in progress. See [Strategy-first DDD architecture](./docs/architecture.md#harvester-strategy-first-ddd-architecture) and [issue #2106](https://github.com/45s/coinzilla/issues/2106).

### Journal and strategy replay ownership

Journal application must remain strategy-neutral. Do not place strategy identifiers, legacy purpose/mode inference, strategy-specific cancellation reasons, order ownership construction, recovery ledgers, trailing-buy state, recovery-cycle validation, event interpretation, fully-filled SELL outcome tracking and pause classification, or strategy-specific replay accumulators in Journal modules. Journal may coordinate these concerns only through generic capabilities injected by the composition root. Each strategy owns its legacy identity resolver, replay metadata preparation, replay state, cancellation interpretation, order-restoration state and restored-state projection. Only root `src/bootstrap/` composition modules may import strategy public entrypoints to wire capabilities. Modules under `src/shared/` must remain strategy-neutral and must never import strategy implementations. Composition must not duplicate strategy policy. Strategy-specific projection and restored-state extensions must be passed through as opaque values; Journal must not inspect or name their fields. Operational State owns durable-fact identity constraints, record-envelope schema, canonical serialization and digest semantics. Strategy fact validators consume the public Operational State application identity contract plus generic shared primitives such as SHA-256; they must never import private Operational State infrastructure. Add architecture fitness tests for both forbidden ownership and allowed public-facade direction whenever these boundaries change.
