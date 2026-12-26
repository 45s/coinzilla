# Harvester scenario source of truth

**Canonical location:** this directory (`apps/harvester/test/scenarios`).

**Migration:** tracked by [#2043 — Make every Harvester scenario single-source and DSR-executable](https://github.com/45s/coinzilla/issues/2043). The former source/catalogue split has been removed. This document is the mandatory current contract for every existing and future strategy.

## Meaning of “scenario”

A Harvester **scenario** is a complete, deterministic business behavior that can be inspected and launched from Dashboard Scenario Runner (DSR). A scenario that exists only as a Jest test, metadata/catalog entry, fixture, or source-specific adapter is not complete.

## What is a scenario (and what is only a test)?

A scenario is not a filename convention. A file does not become a scenario by being placed under this directory or by ending in `scenario.js`.

A canonical scenario describes a complete, meaningful business behavior that has a stable identity and can be inspected, independently reasoned about, and launched through DSR. It owns the scenario-specific setup, ordered events/actions, expected outcomes, independent oracle, forbidden outcomes, and execution entry (directly or through cohesive modules in this directory).

An ordinary test verifies a narrower implementation contract: a function, class, mapper, validation rule, error branch, adapter contract, or isolated integration. Put it beside the production module or in the appropriate package test suite. Do not put every test case in `test/scenarios`.

Use this decision:

| Question | If yes | If no |
| --- | --- | --- |
| Does it describe a complete business behavior with a stable domain identity? | Continue evaluating it as a scenario. | It is an ordinary test. |
| Does it have an independent expected outcome/oracle and explicit safety assertions? | Continue evaluating it as a scenario. | It is an ordinary test or an incomplete scenario proposal. |
| Can DSR discover and execute this exact definition through the production behavior, with only external ports simulated? | It qualifies as an executable scenario. | Mark it BLOCKED/incomplete; do not disguise it as a scenario test. |

A scenario may have supplemental tests. Those tests must import and exercise the canonical scenario or verify a distinct layer-specific contract; they must not create another sequence, fixture, expected-value set, or oracle for the same behavior.

## Canonical definition

Each scenario has one canonical definition under this directory. The definition owns or references, as one cohesive scenario contract:

- stable scenario ID, family and human-readable name;
- domain/layer, authority, priority and readiness;
- validated supported input schema and default input;
- configuration fields and coverage references;
- Given/When/Then, subcases and forbidden outcomes;
- implementation, test and evidence metadata;
- expected outcomes, independent financial/accounting oracle and safety assertions.

The execution entry must call the real production domain/application functions and composition used by Harvester. It may replace external ports (broker, exchange/account reads, clock, persistence, event source) with isolated, run-local simulations. It must not reimplement the business algorithm being tested.

Scenario-specific behavior may be split into cohesive modules inside this directory, but the canonical definition must reference those modules directly. Do not create another scenario definition or expected-value copy elsewhere.

**Ownership is strict:** scenario definitions, scenario-specific executors, fixtures, case routing, expected values, financial oracles, traces, and assertions belong under `test/scenarios`. Never create them under `src/application/scenarios`, `src/domain`, `src/bootstrap`, or `src/infrastructure/scenario-runner`. Production domain/application modules belong in `src`; scenario orchestration and scenario-only data belong in this test suite and call those production modules.

Do not add a one-line re-export in `test/scenarios` that points to a scenario implementation under `src`. That only hides the ownership violation. Move the scenario-specific implementation into the owning scenario directory and import production behavior from `src`.

Generic worker-process fixtures used only to test scenario-runner infrastructure live in `test/scenarios/shared/worker-fixtures`. They exercise isolation, guard and lifecycle boundaries; they are not business scenarios and must not contain strategy-specific behavior. The production worker, launcher and guard implementations remain under `src/infrastructure/scenario-runner`.

There are no temporary allowlists or legacy exceptions. The ownership guard must fail if any scenario-specific source remains under `src/application/scenarios` or any strategy-specific adapter, catalogue, dispatch, or business logic is placed under `src/infrastructure/scenario-runner`. Remove legacy files rather than preserving an exception.

## Operator configuration isolation in scenarios

Behavior scenarios MUST use deterministic, test-owned strategy configuration fixtures. They must not import operator-maintained market maps or derive their default inputs from the current operator values. A valid operator configuration change must not require rewriting unrelated scenario fixtures, business assertions, or financial oracles.

Only a generic configuration-contract test may import the operator-maintained market map. It must iterate the current entries dynamically and validate generic field types/invariants plus the availability of market metadata. It must not create one production behavior scenario per currently configured symbol, pin the configured market list, or assert exact operator quantities, investments, legacy balances, or fee values.

Keep the two purposes separate:

- **Behavior proof:** test-owned values exercise production strategy behavior and remain stable when operator settings or market selections change.
- **Configuration proof:** one generic test iterates the current operator entries and checks their contract without hard-coded market names or expected amounts.

Exchange-derived market precision/filter metadata is separate from operator-owned strategy settings. Use the appropriate metadata for rounding and filter assertions; do not copy it into strategy configuration.

## Shared definition and execution contract — mandatory for every strategy

The scenario architecture is strategy-neutral. Legacy Position Reducer and Conservative are consumers of the same shared contract; future strategies must use it rather than create parallel abstractions.

### Definition factory

- The only definition factory is `defineScenario({...})`, located in `test/scenarios/shared/define-scenario.js`.
- A scenario is a plain JavaScript object. Do not create a `Scenario` class, class hierarchy, constructor-based model, or strategy-specific factory.
- The factory validates the complete common definition envelope: identity, family, name, authority, layer, priority, config fields, coverage references, Given/When/Then, `mustNot`, unique subcase/step identifiers, implementation/test/evidence metadata, optional supported JSON Schema/default input, and execution/readiness consistency.
- The factory clones caller data before freezing it. It must never freeze or otherwise mutate caller-owned input. It rejects functions, accessors, symbols, sparse arrays, non-finite numbers, and non-plain runtime objects. Plain cyclic data graphs are cloned safely; input-schema defaults must satisfy the declared schema.
- Strategy-specific validators may add domain catalogue/reference checks. They must not duplicate, weaken, or replace common definition validation.
- Definitions contain data and stable executor IDs only; never functions, closures, mutable runtime state, or business execution logic.
- The shared execution contract accepts only the exact object identity returned by `defineScenario`; Executor bindings may optionally provide a `createHarvesterOptions` function for application-level scenarios. The shared execution contract then starts the real `startHarvester()` composition with those run-local simulated ports, passes the returned runtime to the same canonical executor, and requires confirmed runtime cleanup before reporting completion. This factory is a function binding, not duplicated scenario metadata; the runner itself imports no strategy or use-case implementation. shallow-frozen or hand-built deep-frozen lookalikes are not canonical definitions.

### Shared execution contract

Every runner resolves and invokes an executor through `test/scenarios/shared/execution-contract.js`. `createScenarioExecutorRegistry()` binds unique executor IDs to functions only. `executeScenario()` accepts only factory-produced canonical definitions, passes the definition, run identity, validated input, strategy context and cancellation signal, then returns a strategy-neutral structured result. DSR catalogue projections must resolve each declared executor ID to a registered function before advertising the scenario as `EXECUTABLE`; an unresolved binding is `BLOCKED` with a readiness reason, before launch. The shared contract does not own worker lifecycle, isolation, scheduling, persistence, or timeout; those remain runner infrastructure responsibilities.

Application-level executors that inject simulated execution reports may call the returned Harvester runtime's `refreshAccountSnapshot()` operation after draining the production user-data queue. This delegates to the same account snapshot manager and broker read used by the runtime; it is not a scenario-side balance mutation or a replacement for production fill accounting. The operation is part of the runtime contract so isolated HSR executions can reconcile their run-local simulated account state through production composition.

### Discovery and runner behavior

- Strategy registries compose immutable definitions and reject duplicate scenario IDs. Public DSR catalogues are projections of the same canonical definitions, never independent metadata sources.
- Per-case folders pair `scenario.js` with `execution.test.js`; registry discovery derives the scenario and subcase test mappings from that sibling file, so category-level tests cannot remain the hidden execution owner.
- All strategies use the same shared execution contract. Strategy-specific executors and adapters live under their owning `test/scenarios` directories.
- `src/infrastructure/scenario-runner` is generic infrastructure only: worker lifecycle, scheduling, isolation, cancellation, timeout, transport, and result serialization. It must not contain or statically import strategy-owned scenario definitions, executors, adapters, catalogues, dispatch, or business logic.
- Generic infrastructure receives strategy execution bindings through an explicit composition boundary; it must not own or discover strategy-specific modules itself.
- New strategies reuse this architecture. They do not create another factory, registry architecture, or runner implementation.

### Required architecture regression tests

Tests must prove common factory validation and caller-safe deep immutability; strategy-specific validation; unique IDs at registry composition; executor resolution and fail-closed ambiguity; DSR execution of the exact canonical definition; absence of scenario-specific infrastructure ownership; and offline production-flow execution with independent financial/accounting assertions.

A scenario that lacks a faithful production-flow executor or verified isolation remains explicitly BLOCKED, with the exact missing proof recorded in its canonical definition. Never advertise a blocked scenario as executable.

## Conservative Dashboard Scenario Runner acceptance

The canonical Conservative inventory contains 23 scenarios, each stored in a per-business-case folder with one `scenario.js` and a sibling `execution.test.js`. The Conservative registry recursively discovers those definitions; category-level acceptance tests are supplementary and consume the discovered registry. DSR readiness is an execution contract, not a test-mapping label:

- All 23 canonical IDs must have strategy-owned executor bindings and validated input schemas.
- The public catalogue must expose all 23 as `EXECUTABLE`; a missing binding or invalid schema is a test failure, not a reason to silently omit a scenario.
- `production-flow-dsr-acceptance.scenario.test.js` must be part of `apps/harvester/package.json` `config.targetedTestFiles`.
- Acceptance submits every scenario through the public Harvester API, waits for its production executor, checks independent assertions and production traces, then reads each run through the public history detail endpoint and verifies the complete 23-run history list.
- Every executor must call real production domain/application functions. Do not satisfy this contract with test-only handlers, copied business rules, synthetic success results, or scenario-runner infrastructure.
- External dependencies and persistence are run-local simulations only. A simulated durable acknowledgement is not proof of disk durability, process restart, or OS-level isolation.
- Scenario definitions and executors remain under the strategy-owned `test/scenarios` tree. `src/infrastructure/scenario-runner` remains generic execution infrastructure only.

The exact public API acceptance is the source of truth for DSR executability. A catalogue projection test or a suite of mapped unit tests is not a substitute for running all 23 scenarios through DSR.

## DSR and infrastructure boundary

DSR discovers canonical definitions through the Harvester Scenario Runner API. The catalogue is derived from those definitions; no independent IDs, metadata, input schemas, expected outcomes or readiness lists are maintained in Dashboard or infrastructure.

The generic runner owns worker lifecycle, scheduling, cancellation, timeout, isolation, generic transport, and result handling only. Strategy-specific worker bindings belong to strategy-owned scenario code and are supplied through composition, not imported by generic infrastructure. The HTTP host requires explicit canonical `strategyRegistrations`; it does not infer a default strategy from a legacy scenario catalogue.

## Tests

A scenario test imports and runs the canonical scenario definition. It may add layer-specific checks, but must not maintain a second sequence or oracle for the same behavior. Every scenario advertised as executable must also have an API-level DSR acceptance test that obtains it from the public catalogue, submits it through the public run endpoint, and verifies its production trace and independent assertions. Direct executor or adapter tests are supplemental and cannot establish DSR launchability. Executor IDs remain server-side Harvester bindings; the public DTO exposes readiness and input contracts, not internal executor implementation details. Promotion from BLOCKED requires a scenario-owned executor, a validated input contract, test-first production-flow assertions, and that same API-level acceptance.

**DSR acceptance isolation is part of the proof.** API acceptance tests must use the repository's trusted guarded-simulation launcher or a genuinely verified OS sandbox launcher. Never attach a fabricated `isolationAttestation`, invent binary digests, or claim cgroup verification for a plain child-process launcher. The Node guarded-simulation boundary is sufficient for repository-owned, simulation-only scenario execution, but it is not OS-level isolation; tests and evidence must report those two states separately.

## Safety

All DSR scenario execution is offline and isolated. Never use live broker credentials, live account state, production persistence, or LIVE/TESTNET order placement. Fail closed if a scenario lacks a safe executable entry or cannot resolve its required production composition.

HSR order cancellation is also simulation-only. The public broker `cancelOrder` port is routed to the explicit in-memory `cancelSimulatedOrder` adapter; it never reaches a provider cancellation API. Batch cancellation, amendment, replacement, and unknown broker mutations remain blocked by the HSR boundary.

### Legacy Position Reducer terminal SELL event handling

The offline production-cycle scenario reconciles the terminal SELL's canonical fills and commits mixed accounting before the user-data event status handler runs. A committed Legacy Position Reducer terminal SELL is acknowledged by the LPR-specific handler; it must short-circuit the generic Conservative filled-SELL completion path. The scenario asserts durable accounting, cycle closure, reservation release and next-cycle admission.

For `EXECUTION_FILL_APPLIED`, the operational-state callback envelope is `{ fill, order, ownership }`. The durable Operational State Store record contains the canonical Fill fields in `record.data`; ownership and order context are handled by their own lifecycle facts.

## Legacy Position Reducer Dashboard Scenario Runner acceptance

The canonical Legacy Position Reducer inventory contains 132 scenarios, all stored in per-business-case folders with sibling `scenario.js` and `execution.test.js` files. Its registry recursively discovers those definitions. Category-level acceptance tests are supplementary and import the discovered registry; duplicate category scenario arrays are not permitted. The public API acceptance must discover all 132 from the strategy-owned registry, validate their published input schemas, submit every scenario through the public Harvester run API, verify completion and independent production-function assertions, and check each run through public history detail/list routes. The Windows local Scenario Runner integration must exercise the same complete inventory. DSR executability is not domain verification: TEST-MAPPED/PARTIAL statuses remain unchanged until their named business evidence meets the Legacy Position Reducer scenario-testing playbook. The process worker uses guarded run-local simulation; it does not claim OS-level sandbox isolation, production disk durability, process restart restoration or live exchange behavior.

## Harvester Scenario Runner (HSR)

The implementation for [#2076](https://github.com/45s/coinzilla/issues/2076) reuses the canonical DSR scenario definitions and production-flow executors. HSR is an automated server-side/CI execution host; it is not a second scenario catalogue or a strategy-specific runner implementation.

Run the complete HSR acceptance independently with `pnpm --filter @coinzilla/harvester test:hsr`. It executes every canonical executable business scenario through its real production domain/application path (including `startHarvester()` for application-composition scenarios) and checks actual output against its explicit expected Then state plus independent named assertions; it does not compare DSR and HSR outputs or invoke a live broker.

### Shared composition

- DSR API composition obtains canonical registrations from `test/scenarios/shared/scenario-runner-strategy-registrations.js`; the isolated worker receives strategy IDs and lazy execution bindings from `test/scenarios/shared/worker-adapters.js`.
- The public DSR catalogue publishes a stable `strategyKey` and display `strategyName` for generic strategy-first filtering; `strategyId` remains an opaque routing token and is never a UI label.
- Worker bindings dynamically import only the selected strategy runner after `scenario-worker.js` installs its isolation guards. Catalogue registration stays outside the worker process.
- Strategy executor registries also resolve executor IDs lazily, importing only the selected executor after the worker guards are active.
- DSR and HSR consume the same canonical `getScenarioRunnerStrategyRegistrations()` definitions and shared execution contract: ordered scenarios use `executeScenario()` and graph scenarios use `executeScenarioGraph()`. HSR business acceptance checks actual results against the scenario's expected Then state.
- The public catalogue is a projection of canonical definitions. The host preserves canonical `defaultInput` first and falls back to legacy `input`, cloning and freezing the exposed value.
- HSR discovers its executable inventory from the actual DSR catalogue. Blocked scenarios must carry a concrete readiness reason; preliminary scenarios are not misreported as executable or blocked.

### Business-behavior contract — mandatory

A scenario exists to prove a Harvester business rule, not to prove that DSR or HSR can execute a request.

Every executable scenario must state the business contract in Given / When / Then terms:

- **Given:** exact initial trading state: market/configuration, balances, positions/inventory, existing BUY and SELL orders, market/reference prices, filters, ownership and relevant fill facts.
- **When:** the business event or action: BUY/SELL submission, fill, partial fill, cancellation, market update, broker rejection, or other domain event.
- **Then:** exact expected business outcome: orders created/cancelled/retained (side, price, quantity and identity where relevant), fills and commissions, balances, positions, reservations, accounting, cycle/strategy state, and forbidden side effects.

### Human-readable DSR scenario contract

New scenarios must be understandable from DSR without opening source code. When applicable, structure `Given` with these explicit fields:

- `businessSituation`: one plain-English sentence explaining what happened and what the strategy must do;
- `configuration`: the complete relevant strategy/pair settings and exchange filters used by the runtime input;
- `initialState`: balances, legacy position, exchange positions and open orders before the first event.

Keep the displayed configuration consistent with the actual scenario `input`; do not maintain two different sets of values. Use meaningful graph node labels that describe business state, not implementation names. Use ordered `When` events with explicit input values, then assert the actual production order side, price, quantity and status in the execution test. DSR renders these generic fields as readable sections and preserves the full Given/When/Then contract; it must not calculate or invent values.

The expected outcome belongs to the canonical scenario and must be checked independently of the production result. New and updated executable scenarios must use a machine-readable `then` object. For structured Then contracts, HSR compares every declared canonical fact recursively against actual production state. Executors whose raw output shape differs from Then must provide a `businessState` projection derived from actual runtime output and operational evidence; it must never copy values from the expected object. Additional diagnostic or unrelated strategy facts may accompany the raw output. An executor's echoed `expected` field is never accepted as proof of actual behavior. Some existing Conservative definitions still have a legacy descriptive `expectedState`; for those, HSR relies on the executor's named assertions, each of which must expose actual and expected business values and pass. Treat those legacy descriptions as migration debt, not as a substitute for structured expected outcomes.

A concrete scenario contract should look like this (illustrative values; each real scenario uses its strategy's actual rules):

```js
given: {
  input: {
    market: "ADAUSDT",
    balances: { ADA: "0", USDT: "1000" },
    orders: [
      { side: "BUY", price: "0.50", quantity: "100" },
      { side: "SELL", price: "0.60", quantity: "25" },
    ],
    marketPrice: "0.55",
  },
},
when: [{
  type: "apply-buy-fill",
  inputKey: "input",
  saveAs: "actual",
}],
then: {
  orders: [
    // Exact expected remaining/new BUY and SELL orders.
  ],
  balances: {
    // Exact expected post-event balances.
  },
  positions: {
    // Exact expected inventory and cost basis.
  },
},
```

Do not use placeholder comments in a real executable scenario: its `then` must contain concrete expected values for every business fact the scenario claims to verify.

Do not derive expected values by calling the production decision function under test or inject the expected answer into runtime state.

HSR acceptance enumerates the canonical strategy registrations (not the host's lossy catalogue DTO), verifies that every declared executable scenario remains launchable after HSR isolation/input validation, and runs the canonical definition through its registered production executor with run-local simulated external ports. It checks every expected business fact in `then` against the actual production result and requires independent named business assertions to pass. A `when` value is an ordered array of event/action steps and is validated as such. Production traces are diagnostic evidence; trace presence, runner completion, API acceptance, run history, and DSR/HSR output equality are not substitutes for business assertions.

DSR and HSR are execution/presentation hosts for the same canonical business scenario. They may have separate host/API contract tests, but do not create a DSR-vs-HSR parity test as evidence of business correctness: when both hosts delegate to the same runner/executor, that comparison is tautological.

### Production Harvester runtime orchestration

Failed production-flow acceptance reports the exact failed assertion names with their actual and expected values, so a red run identifies the violated runtime contract rather than only returning a generic failure. The process-adapter acceptance validates the same `production-harvester-runtime` result, business output, configured SELL quantity, one-BUY/one-SELL counts, named assertions and production trace as the in-process DSR adapter; legacy `production-runtime-evaluator` output is not an alternate execution path.

Application-level scenarios execute inside the same production composition used by the running application: the shared scenario orchestrator starts `startHarvester()` with run-local simulated external ports, passes the returned runtime to the canonical scenario executor, and always stops that runtime before reporting completion. The orchestrator owns only startup/execution/cleanup lifecycle; scenario setup, events, expected outcomes and assertions remain in the owning scenario files. It must not reproduce strategy or use-case composition. The Legacy Position Reducer production-flow scenario sends its simulated BUY execution report through the production user-data event path and awaits `harvester.drainUserDataEvents()` before advancing to the next market-price decision. Its successful single-cycle fixture caps LPR investment at the exact notional of the initial BUY, preventing an unrelated second BUY from changing the intended one-BUY/one-SELL lifecycle. The result asserts one BUY submission, one SELL submission, no STOP fact, and a drained user-data queue. `sellQuantity` is the configured legacy inventory slice added to net recovery inventory for each cycle. The SELL quantity is calculated from the recovery Position plus verified, unreserved legacy inventory, subject to base-fee, quantity-step, minimum-notional, `keepQuantity`, and profitability constraints. A scenario must explicitly seed `given.accountBalances.baseFree` for any legacy slice; `legacyPosition.quantity` is not exchange custody. Changing the budget or sell target in this test-owned fixture requires updating only this scenario's assertions and expected lifecycle; changing operator configuration must not require scenario changes.
The injected scenario clock is shared by the production trading engine and simulated broker. Each graph `MARKET_TICK` advances that clock before publishing its matching book-ticker and price events, keeping market-data freshness and order lifecycle timestamps monotonic; graph executors must not mix wall-clock timestamps with the run clock.
The market-data book-ticker subscription resolves the active trading engine's book processor at event time. This is required because subscriptions are established before the trading engine is activated; capturing the pre-activation placeholder would silently discard every book update.
The run-local operational-state store uses a synchronous append callback for recovery lifecycle intents because the production Journal contract requires that intent publication to complete before flush. Its records are isolated to the worker run and are not persistent across worker processes.

### Isolation and broker safety

- The worker installs isolation guards before dynamically importing strategy-owned executors. Bootstrap denials preserve the typed safety code and attempted module path in the failed run diagnostic. Runtime failures preserve non-default error names, stable codes and attempted operations across worker IPC; the parent process adapter restores those fields and the generic runner retains them in failed-run diagnostics so broker-boundary denials remain actionable and machine-readable.
- The worker denies the production `@coinzilla/brokers` package, direct broker implementation and Harvester adapter source imports, production database/journal packages, direct persistence/journal source imports, and the production Operational State file store. The sole journal-source exception is `src/infrastructure/journal/project-harvester-journal-recovery.js`, a pure in-memory projection with no file I/O that production-flow scenarios use to project simulated journal facts.
- Network modules/APIs, filesystem writes and writable handles are denied. `process.getBuiltinModule()` is filtered against the module denylist, while `process.binding()`, `process._linkedBinding()` and `process.dlopen()` are blocked so low-level Node APIs cannot bypass module, network or filesystem restrictions. Filesystem content and metadata reads are limited to the repository runtime. Synchronous, callback and promise APIs guard file reads, `stat`/`access`/`realpath`/`readlink`, and directory enumeration; sensitive directory entries are filtered, while recursive enumeration, `opendir`, `glob` and filesystem watches are blocked. The same policy covers open handles, Blob (`fs.openAsBlob`) and streams, including sensitive environment files, database snapshots and credential/key material inside the checkout. Filesystem mutations are blocked across path, file-descriptor and `FileHandle` APIs, including recursive `fs.cp`, `fs.cpSync`, `fs.promises.cp`, metadata changes and writes. Source-code directories named `persistence` or `user-data` are not sensitive data by themselves; production persistence modules remain denied by the module-resolution boundary, and only JavaScript production handlers under `src/bootstrap/user-data` are exempt from the path-segment deny rule. User-data files and sensitive data remain blocked. The worker environment is allowlisted and does not inherit caller credentials or account secrets.
- Each HSR run receives its own worker process and freshly composed run-local production runtime with simulated external dependencies. Concurrent graph branches have independent portfolio/accounting state, broker/order registries, user-data streams, operational stores, clocks, adapter state and diagnostics. Existing worker cancellation, timeout, termination and cleanup controls remain authoritative.
- The HTTP host does not trust public `osSandboxVerified` / `simulationBoundaryVerified` booleans. Only an adapter created by `createProcessScenarioAdapter` carries an internal factory identity; the host derives its isolation readiness from that identity and the factory-verified launcher. Caller-supplied adapters remain BLOCKED even if they set those public fields to `true`.
- `createHsrBrokerBoundary()` admits only plain-object simulation brokers with an explicit data-property `simulationOnly: true` marker. It permits explicit public market-data reads and maps the production `placeOrder` port to the simulation-only `submitSimulatedOrder` operation. Cancellation, amendment/replacement, compatibility aliases and unknown/future methods fail with `HsrBrokerOperationBlockedError` / `NOT_ALLOWED_IN_HSR`. The internal simulation submission method is never exposed through the guarded port.
- Safe reads execute with the guarded facade as their receiver; they cannot reach blocked methods through `this`. Each blocked operation is appended to the supplied run-local scenario trace as `BROKER_OPERATION_BLOCKED`, retained by `getBlockedOperations()`, and optionally forwarded through `onBlocked`. The boundary never returns the original broker, exposes its prototype, or fabricates a successful order acknowledgement.

The Node guarded-simulation launcher is not an OS sandbox; its simulation-boundary evidence must not be represented as OS-sandbox attestation. The Linux Bubblewrap profile mounts the Harvester package manifest, canonical `test/scenarios` runtime tree and only the required `test/bootstrap/broker-test-support.js` helper read-only; it does not mount the rest of the test suite. Its seccomp filter explicitly denies `clone3` child-process creation in addition to the existing fork/vfork and network restrictions. It permits the initial `execve` that Bubblewrap needs to launch the worker and denies `execveat` as an alternate execution path.

### DSR presentation

The DSR remains strategy-neutral. Its existing generic presentation renders backend status, independent assertions, ordered trace, diagnostics and the raw result payload. It must not recreate strategy logic or derive expected outcomes in the Dashboard. A canonical scenario may publish the backward-compatible `nextScenarioId` and additional `nextScenarioIds` branch targets. The HSR host validates every target against the same strategy catalogue, and DSR renders one navigation button for each available target without interpreting scenario meaning. Following a link changes the selected scenario; it does not transfer a runtime, broker order, Portfolio or graph session between HSR runs. Each scenario remains independently executable.

## Per-business-case folder layout

Every canonical business case is organized so its behavior can be understood without searching a strategy catalogue:

```text
test/scenarios/
  <strategy>/
    <business-sequence>/
      <case-name>/
        scenario.js
        execution.test.js
```

- `scenario.js` is the sole canonical definition and must use the shared `defineScenario({...})` contract. It owns Given/When/Then, stable identity, inputs, independent expected outcomes, forbidden outcomes and the executor ID.
- `execution.test.js` imports that sibling definition, executes that exact scenario through HSR, and asserts actual production business results against its canonical Then/oracles.
- The business-sequence folder names the actual ordered trading sequence (for example, `buy-sell-buy` when a completed SELL is followed by the next BUY). A case-name subfolder distinguishes materially different cases with the same sequence.
- Shared fixtures, production-flow executors, HSR worker/host infrastructure and strategy-neutral contracts remain in their existing shared/strategy-owned support directories. They are not copied into each business-case folder.
- DSR and HSR continue to consume the same canonical definition. The per-case test is an execution proof, not a second scenario source or a replacement catalogue.

The current canonical inventory is migrated to the per-business-case layout: 132 Legacy Position Reducer scenarios and 23 Conservative scenarios. Each `scenario.js` is the sole definition; the strategy registry discovers it recursively, and each case has a sibling `execution.test.js` that runs that exact definition through HSR. Category-level `.scenario.test.js` files remain supplementary and import the discovered registry; they must not retain duplicate scenario data. The shared targeted-test discovery entry point imports every nested `execution.test.js`, so new per-case scenarios require neither a manual registry import nor a `targetedTestFiles` entry. The production HSR full-cycle proof is `RS-RUNTIME-FULL-CYCLE-001`: BUY market tick/fill → LPR recovery SELL market tick/fill → terminal reconciliation fact and exact-once Portfolio accounting.

### Representative self-contained business case

The full Legacy Position Reducer simple cycle is organized at:

```text
legacy-position-reducer/
  buy-sell-buy/
    production-simple-cycle/
      scenario.js
      execution.test.js
```

This sequence is BUY Fill → profitable mixed SELL → terminal SELL reconciliation/accounting → next-cycle BUY. The sibling execution test runs the canonical definition through the process-backed HSR host and checks the actual production output against the definition's Then state. Its executor remains in the Legacy Position Reducer executor support directory.

## Directed graph extension

The shared `defineScenario({...})` contract accepts an optional `graph` alongside the existing Given/When/Then fields. A graph is a directed business-state model, not a replacement scenario format.

- `startNodeId` identifies the initial node.
- `maxTransitions` is a required positive safe integer that bounds every automated traversal, including cycles.
- `nodes` use stable unique IDs and one of `STATE`, `CHECKPOINT`, `EVENT`, or `TERMINAL`. Optional `expectedState` and `assertions` are declarative checkpoint evidence.
- `transitions` use stable unique IDs, existing source/target node IDs and a non-empty external `eventType`. Optional `guard` is declarative data, never executable code.
- Branches, multiple incoming edges, converging paths and cycles are supported. Every node must be reachable from the start and must have a path to an explicit terminal node. Terminal nodes cannot have outgoing edges.
- The graph is validated by the shared canonical scenario factory and frozen with the rest of the definition. Existing scenario IDs and Given/When/Then contracts remain unchanged when no graph is supplied.

This schema validation establishes structural graph validity only. Production graph execution still requires a registered executor with production options, event injection, evidence capture and guard evaluation. DSR is read-only: it displays canonical graph nodes and transitions but does not author graphs, manage sessions, select transitions or execute manual steps. Persistent sessions and reusable profiles are deferred to [#2087](https://github.com/45s/coinzilla/issues/2087). A graph is not fully covered merely because it is structurally valid or visible in DSR.

## Directed graph execution contract

The application-level `createScenarioGraphExecution({...})` controller operates on a validated canonical graph and an isolated run context. It does not implement trading policy.

- `applyEvent` is the production event-injection port. The controller forwards the selected external event and transition; production behavior determines the actual decision and state changes.
- `captureEvidence` records the resulting production output and independently inspected business evidence for that step.
- `evaluateGuard` evaluates declarative transition guards against the current run context. A guarded transition is unavailable if no evaluator is supplied; guard failures are fail-closed.
- Manual hosts call `step({ transitionId, event })`. Automatic hosts provide a transition selector and event factory to `runAutomatically`.
- Event types must match the selected transition. Invalid selections are rejected before production event injection.
- Graph-mode run records keep the replay sequence separate from scenario input. The validated execution payload must cross the process-worker IPC boundary as its own field and reach the selected worker adapter unchanged; it must never be merged into or substituted for scenario input.
- A graph-mode worker request must dispatch to the shared `executeScenarioGraph` contract with the canonical graph definition and registered production event, evidence and guard ports. HSR executes the canonical graph through the isolated production worker. DSR only renders the canonical graph and never submits transitions or infers guards, current nodes or transition availability. Executing the legacy ordered scenario contract is not proof of graph execution.
- Graph-host requests carry the accepted replay prefix and optional next step in a separate `execution` payload, not inside scenario `input`. The runner accepts only plain JSON data, clones the payload before queueing, records a digest and immutable replay copy, and forwards a separate clone to the selected adapter. Scenario input and graph execution events remain distinct; caller mutations cannot rewrite the accepted execution sequence.
- Every successful step records its event, production result, evidence, path and transition identity. Handler/evidence failures mark the execution failed; a transition limit or a path with no eligible transition is reported explicitly.
- Each controller instance owns its own path and history. Production startup may emit events and operational-state facts before a test's explicit mutation; isolation assertions must snapshot each branch's initial queue/store state and verify only the selected branch's delta, never assume queues or stores begin empty. Its `context` is a branch-owned production runtime object and may contain functions, adapters, mutable registries and other non-serializable ports; the controller preserves that reference and does not clone or freeze it. The host must construct a fresh production composition for every branch and must not share mutable order registries, portfolio/accounting state, broker event subscriptions/fill queues, event-publisher queues, clocks, operational-state stores or adapter state across branches. The Legacy Position Reducer integration tests mutate one branch's event queues, publisher, portfolio and operational facts and verify the sibling branch remains unchanged. Reset/replay creates a fresh context and replays the recorded external event sequence; runtime state is never reversed by undoing mutations. This graph-level replay is distinct from the Scenario Runner exact-run `/replay` endpoint, which remains fail-closed until trusted build-artifact provenance verification is integrated; a blocked exact replay retains the original input and graph execution payload but does not execute a new worker.

This controller is the shared application primitive. Legacy Position Reducer has canonical per-case graph definitions and a production-backed HSR path. DSR renders only backend-published canonical graph definitions and scenario steps. Reusable graph/profile CRUD, batch comparisons and persistent manual session controls are deferred to [#2087](https://github.com/45s/coinzilla/issues/2087). Dashboard must not infer transition guards or execution state.

### Legacy Position Reducer production graph binding

The `legacy-position-reducer.production-harvester-runtime` executor registers both graph ports alongside its normal production executor and startup-options factory. The historical `recovery-seller.production-harvester-runtime` executor ID remains a compatibility alias for previously published scenario definitions; new scenarios must use the canonical LPR executor ID. Its graph event adapter accepts the declared `MARKET_TICK` event, starts the production market-data path, and publishes the event through the run-local market-data adapter into the started `startHarvester()` composition. It also accepts `BUY_FILL` / `BUY_PARTIAL_FILL` as fill events and `BUY_CANCELED` / `BUY_EXPIRED` as terminal order events, sending each simulated execution report through the production user-data handler. The evidence adapter reads acknowledged orders and fills from that branch's simulation broker submissions/history; it does not infer or synthesize an order or Portfolio result from the graph transition. A graph request must reach `executeScenarioGraph()` through the Legacy Position Reducer runner adapter, keeping `execution.replaySequence` / `execution.nextStep` separate from validated scenario input. The graph integration regression asserts that each selected event advances the graph and that recorded evidence contains the actual production BUY order, fill and Portfolio accounting.

### BUY order lifecycle continuation graphs — #2103

The production-backed lifecycle graphs cover the first partial BUY fill creating one mixed recovery/legacy SELL while the BUY remains open, a later partial fill recalculating that same Position's SELL target, completion after multiple partial fills, and BUY cancellation/expiry after partial execution. If an existing SELL is locally UNKNOWN, production cancellation must resolve it through the canonical broker lookup before attempting cancellation; unresolved or mismatched identity remains fail-closed. Per-case execution tests are discovered through the shared scenario-execution discovery entry point; do not add them individually to `targetedTestFiles`. GRAPH-004 publishes GRAPH-005, GRAPH-007 and GRAPH-008 as independent DSR branches; GRAPH-005 links to GRAPH-006 for full completion after a second partial fill. GRAPH-009 independently proves the 40 + 40 ARB second-partial-BUY branch and its 81 ARB single SELL. The ineligible-replacement path durably latches LPR STOP while preserving the active SELL and BUY; failed pre-registration SELL-intent persistence latches STOP without creating an active UNKNOWN order or calling the broker. Every graph starts from the same scenario-owned ARBUSDT test fixture, independent of operator configuration, and sends incremental exchange events through the production user-data handler, asserting no more than one active recovery SELL for the Position. The proof is limited to actual order status, confirmed fill quantities, exact quote cost, actual broker/client order identity at every checkpoint, Portfolio exact-once application, and the absence of an unauthorized recovery SELL. The adapter's existing `BUY_CANCELED` and `BUY_EXPIRED` events are used directly. BUY rejection is not represented because no production `BUY_REJECTED` event contract exists. Verification passed through the Windows local Harvester HTTP API and the targeted HSR regression suite.

If a graph definition lacks an executor binding with production options, event injection and evidence capture ports, it is not graph-executable. Do not fall back to the ordered scenario executor for graph-mode requests.

### Cross-strategy concurrent-order graph — partial coverage

The cross-strategy case is defined at:

```text
legacy-position-reducer/
  runtime/
    rs-runtime-graph-concurrent-orders-002-conservative-buy-and-recovery-seller-sell-are-executable/ (historical folder name; both order owners remain canonical Conservative and LPR).
      scenario.js
      execution.test.js
```

It runs both strategies through one real `startHarvester()` composition on the same market. The bounded graph covers both BUY/SELL fill orderings, partial and full fills, strategy/side-scoped rejection, cancellation and expiry. Its independent production evidence asserts that simulated broker fills are applied exactly once to the live Portfolio, retain the registered strategy/Position ownership, and do not leave negative Portfolio quantities or cost basis.

This graph remains marked `PARTIAL` and `BLOCKED` from HSR execution. Its cross-strategy production-flow proof is tracked separately in [#2088](https://github.com/45s/coinzilla/issues/2088). It is not complete financial/accounting proof: exact commissions and fee assets, quote/base balance deltas, position cost-basis reconciliation, Legacy Position Reducer sell-cycle reservations and ledger state, late/unknown broker outcomes, and the full stale-price/filter/reconciliation safety matrix still require explicit independent Then assertions. DSR keeps the canonical steps and graph visible for review, but HSR must not execute it until those invariants are covered.

The representative Legacy Position Reducer graph is `legacy-position-reducer/market-tick/buy-submission/scenario.js`; its sibling `execution.test.js` runs through the process-backed HSR host. The shared HSR inventory acceptance derives the bounded initial transition/event from the canonical graph and its `When` data, then requires actual business assertions from the registered production evidence port. The HTTP integration regression submits the separate `execution` payload to the public run API and verifies that the run record preserves input and replay/event data independently through worker IPC and result retrieval. Unknown graph transitions fail the worker run, retain the separate input and execution payloads for diagnosis, and expose the graph-controller failure in run diagnostics. Unknown execution modes fail closed rather than falling back to ordered execution. Production graph evidence contains actual acknowledged simulation-broker orders, canonical Then comparisons and broker-boundary assertions.
