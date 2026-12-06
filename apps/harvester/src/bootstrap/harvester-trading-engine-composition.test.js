import nodeTest from "node:test"
import assert from "node:assert/strict"
import {
  assertRecoverySellerRuntimeAcceptance,
  assertRecoverySellerEvaluatorConfigured,
  getHarvesterAccountSafetyBlocker,
  createHarvesterTradingEngine,
} from "./harvester-trading-engine-composition.js"
import { OrderRegistry } from "../domain/orders/order-registry.js"

const test = (...args) => nodeTest(
  `[harvester-trading-engine-composition.test.js] ${args[0]}`,
  ...args.slice(1),
)

test("rejects configured Recovery Seller routes before runtime acceptance", () => {
  assert.throws(
    () => assertRecoverySellerRuntimeAcceptance({
      recoverySellerPairs: {
        BTCUSDT: {},
      },
      acceptanceComplete: false,
    }),
    /RS-4 integration and RS-5 offline lifecycle acceptance/,
    "Configured Recovery Seller routes must stay disabled until their acceptance gates are complete.",
  )
})

test("requires a production evaluator for configured Recovery Seller routes", () => {
  assert.throws(
    () => assertRecoverySellerEvaluatorConfigured({
      recoverySellerPairs: {
        BTCUSDT: {},
      },
      evaluateRecoverySellerTransition: null,
    }),
    /production transition evaluator/,
    "Recovery Seller configuration must fail before broker connection when its evaluator is absent.",
  )
})


test("preserves the live account OrderRegistry accessor in the Conservative engine state", () => {
  let accountOrderRegistry = OrderRegistry.empty()
  const recoveredState = {}
  Object.defineProperty(recoveredState, "orderRegistry", {
    enumerable: true,
    get: () => accountOrderRegistry,
    set: (value) => {
      accountOrderRegistry = value
    },
  })

  const engineOptions = createHarvesterTradingEngine({
    makeConservativeTradingEngine: (options) => options,
    recoveredState,
    candleHistoryService: {
      getSnapshot: () => undefined,
    },
    userDataState: {
      ready: true,
    },
    accountSnapshotManagerRef: {
      current: {
        hasUnownedOpenOrdersForSymbol: () => false,
      },
    },
  })

  const replacementFromAccount = OrderRegistry.empty()
  recoveredState.orderRegistry = replacementFromAccount
  assert.equal(
    engineOptions.initialState.orderRegistry,
    replacementFromAccount,
    "Engine recovery state must read the current account registry, not a startup snapshot.",
  )

  const replacementFromEngine = OrderRegistry.empty()
  engineOptions.initialState.orderRegistry = replacementFromEngine
  assert.equal(
    recoveredState.orderRegistry,
    replacementFromEngine,
    "Engine registry replacement must update the same account-scoped registry used by RS accounting.",
  )
})

test("forwards the injected runtime clock to the Conservative engine", () => {
  const now = () => 1_800_000_000_000
  const engineOptions = createHarvesterTradingEngine({
    makeConservativeTradingEngine: (options) => options,
    recoveredState: {},
    now,
    candleHistoryService: {
      getSnapshot: () => undefined,
    },
    userDataState: {
      ready: true,
    },
    accountSnapshotManagerRef: {
      current: {
        hasUnownedOpenOrdersForSymbol: () => false,
      },
    },
  })

  assert.equal(
    engineOptions.now,
    now,
    "Order lifecycle timestamps must use the same injected clock as broker events and scenario execution.",
  )
})

test("preserves account-wide reconciliation blockers", () => {
  const blocker = getHarvesterAccountSafetyBlocker({
    userDataState: {
      accountingFailed: true,
    },
  })

  assert.deepEqual(
    blocker,
    {
      scope: "ACCOUNT",
      reason: "USER_DATA_RECONCILIATION_REQUIRED",
      blockerId: null,
    },
    "A failed account reconciliation must continue to block the account independently of strategy-specific STOP state.",
  )
})
