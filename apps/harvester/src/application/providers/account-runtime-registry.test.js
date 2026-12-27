import assert from "node:assert/strict"
import test from "node:test"
import { createAccountRuntimeRegistry, linkSharedAccountOrderRegistry } from "./account-runtime-registry.js"
import { createConservativePortfolioWorkflow } from "../../../test-support/conservative-portfolio-workflow.js"
import { createLegacyPositionReducerAccountingWorkflow } from "../../strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js"
import { Portfolio } from "../../domain/portfolio/portfolio.js"
import { OrderRegistry } from "../../domain/orders/order-registry.js"

const providers = [
  {
    providerInstanceId: "binance-testnet-one",
    providerType: "binance",
    accountId: "account-one",
    environment: "testnet",
  },
  {
    providerInstanceId: "binance-testnet-two",
    providerType: "binance",
    accountId: "account-two",
    environment: "testnet",
  },
]

test("creates independent in-memory trading state for each provider account", () => {
  const registry = createAccountRuntimeRegistry({ providers })
  const first = registry.get("binance-testnet-one")
  const second = registry.get("binance-testnet-two")

  assert.notEqual(first.state.portfolio, second.state.portfolio, "Accounts must not share Portfolio instances.")
  assert.notEqual(first.state.orderRegistry, second.state.orderRegistry, "Accounts must not share OrderRegistry instances.")
  assert.equal(Object.hasOwn(first.state, "recoveryLedgers"), false, "Conservative RecoveryLedger state must remain inside its strategy-owned capability.")
  assert.equal(Object.hasOwn(second.state, "recoveryLedgers"), false, "Conservative RecoveryLedger state must not be owned by the generic account runtime.")
  assert.equal(Object.hasOwn(first.state, "aggressiveInventoryBasisLedgers"), false, "Aggressive inventory-basis state must not be owned by the shared account runtime.")
  assert.equal(Object.hasOwn(first.state, "aggressiveGridStates"), false, "Aggressive grid state must remain inside its strategy-owned capability.")
  for (const property of [
    "legacyPositions",
    "legacyPositionReducerBuyExecutionByCycle",
    "legacyPositionReducerSellReservations",
    "legacyPositionReducerCycleStates",
    "legacyPositionReducerCycleOutcomes",
  ]) {
    assert.equal(Object.hasOwn(first.state, property), false, `LPR state ${property} must remain inside the LPR bounded context.`)
    assert.equal(Object.hasOwn(second.state, property), false, `LPR state ${property} must not be owned by the generic account runtime.`)
  }
  assert.notEqual(first.state.journalFills, second.state.journalFills, "Applied-fill identities must remain account-local.")
  assert.notEqual(first.state.pausedMarkets, second.state.pausedMarkets, "A pause in one account must not pause another account.")
  assert.notEqual(first.marketMetadata, second.marketMetadata, "Market metadata state must not be shared across account contexts.")
  assert.equal(first.identity.accountId, "account-one", "The first runtime must retain its configured account identity.")
  assert.equal(second.identity.accountId, "account-two", "The second runtime must retain its configured account identity.")
  assert.deepEqual(registry.list().map(({ providerInstanceId }) => providerInstanceId), [
    "binance-testnet-one",
    "binance-testnet-two",
  ], "Registry listing must preserve deterministic provider registration order.")
})

test("rejects duplicate provider/account/environment scopes", () => {
  const duplicateAccountProviders = [
    providers[0],
    {
      ...providers[1],
      accountId: providers[0].accountId,
    },
  ]

  assert.throws(
    () => createAccountRuntimeRegistry({ providers: duplicateAccountProviders }),
    /duplicate provider account identity/,
    "Two provider instances must not create independent runtime state for the same exchange account.",
  )
})

test("rejects incomplete or invalid provider account descriptors", () => {
  assert.throws(
    () => createAccountRuntimeRegistry({
      providers: [{
        ...providers[0],
        accountId: "",
      }],
    }),
    /accountId must be a stable non-secret identifier/,
    "An empty account identity must fail before any runtime state is created.",
  )
  assert.throws(
    () => createAccountRuntimeRegistry({ providers: [] }),
    /at least one provider account/,
    "An empty account registry must fail closed.",
  )
})


test("rejects duplicate provider instance ids and unknown account lookups", () => {
  const duplicateProviderInstances = [
    providers[0],
    {
      ...providers[1],
      providerInstanceId: providers[0].providerInstanceId,
      accountId: "account-three",
    },
  ]
  assert.throws(
    () => createAccountRuntimeRegistry({ providers: duplicateProviderInstances }),
    /duplicate providerInstanceId/,
    "A provider instance id must identify exactly one account runtime.",
  )

  const registry = createAccountRuntimeRegistry({ providers })
  assert.throws(
    () => registry.get("missing-provider"),
    /not registered/,
    "Unknown provider instances must not silently receive an account runtime.",
  )
})


function assertSharedPortfolioProperty({ state, conservative, legacyPositionReducer } = {}) {
  const nextPortfolio = new Portfolio()
  state.portfolio = nextPortfolio
  assert.equal(conservative.getPortfolio(), nextPortfolio)
  assert.equal(legacyPositionReducer.getPortfolio(), nextPortfolio)
  assert.throws(() => {
    state.portfolio = {}
  }, /must be a Portfolio/)
}

function assertSharedOrderRegistryProperty({ state, legacyPositionReducer } = {}) {
  const nextOrderRegistry = OrderRegistry.empty()
  state.orderRegistry = nextOrderRegistry
  assert.equal(legacyPositionReducer.getOrderRegistry(), nextOrderRegistry)
  assert.throws(() => {
    state.orderRegistry = {}
  }, /must be an OrderRegistry/)
}

test("keeps engine registry replacements visible to every account workflow", () => {
  const accountState = createAccountRuntimeRegistry({ providers }).get("binance-testnet-one").state
  const engineState = {
    registry: accountState.orderRegistry,
  }
  linkSharedAccountOrderRegistry({
    state: engineState,
    initialState: accountState,
  })
  const replacement = OrderRegistry.empty()

  engineState.registry = replacement

  assert.equal(accountState.orderRegistry, replacement)
  assert.equal(engineState.registry, replacement)
})

test("shares one account Portfolio, OrderRegistry, and serialized queue across CG and RS workflows", () => {
  const accountRuntime = createAccountRuntimeRegistry({ providers }).get("binance-testnet-one")
  const { state } = accountRuntime
  const conservative = createConservativePortfolioWorkflow({
    sharedState: state,
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
  })
  const legacyPositionReducer = createLegacyPositionReducerAccountingWorkflow({ sharedState: state })

  assert.equal(conservative.getPortfolio(), state.portfolio)
  assert.equal(legacyPositionReducer.getPortfolio(), state.portfolio)
  assert.equal(legacyPositionReducer.getOrderRegistry(), state.orderRegistry)
  assertSharedPortfolioProperty({
    state,
    conservative,
    legacyPositionReducer,
  })
  assertSharedOrderRegistryProperty({
    state,
    legacyPositionReducer,
  })
  const queuedTransition = Promise.resolve()
  state.updateQueue = queuedTransition
  assert.equal(state.updateQueue, queuedTransition)
  assert.equal(Object.isFrozen(state), true)
})

test("serializes CG and RS engine transitions through one account-level queue", async () => {
  const accountRuntime = createAccountRuntimeRegistry({ providers }).get("binance-testnet-one")
  const events = []
  let releaseFirst
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve
  })

  const first = accountRuntime.state.runTransition({
    task: async () => {
      events.push("first-started")
      await firstGate
      events.push("first-finished")
      return "first"
    },
  })
  await Promise.resolve()
  const second = accountRuntime.state.runTransition({
    task: async () => {
      events.push("second-started")
      return "second"
    },
  })
  await Promise.resolve()

  assert.deepEqual(
    events,
    ["first-started"],
    "A second strategy transition must wait while the first account transition is active.",
  )
  releaseFirst()
  const results = await Promise.all([first, second])

  assert.deepEqual(results, ["first", "second"], "The shared account queue must preserve each transition result.")
  assert.deepEqual(
    events,
    ["first-started", "first-finished", "second-started"],
    "CG and RS transitions must execute in one deterministic account-level order.",
  )
})


test("rejects non-object and unsupported environment provider descriptors", () => {
  assert.throws(
    () => createAccountRuntimeRegistry({ providers: [null] }),
    /identity descriptors/,
    "A null provider descriptor must be rejected before identity fields are read.",
  )
  assert.throws(
    () => createAccountRuntimeRegistry({
      providers: [{
        ...providers[0],
        environment: "sandbox",
      }],
    }),
    /environment must be "testnet" or "live"/,
    "Only explicitly supported trading environments may receive account runtime state.",
  )
})

test("does not link engine registry when the account registry property is absent or immutable", () => {
  const absentState = {}
  linkSharedAccountOrderRegistry({
    state: absentState,
    initialState: {},
  })
  assert.equal(Object.hasOwn(absentState, "registry"), false,
    "A missing account registry descriptor must leave the engine state unchanged.")

  const immutableState = Object.freeze({
    orderRegistry: OrderRegistry.empty(),
  })
  const engineState = {}
  linkSharedAccountOrderRegistry({
    state: engineState,
    initialState: immutableState,
  })
  assert.equal(Object.hasOwn(engineState, "registry"), false,
    "A non-writable registry without a setter must not be linked.")
})
