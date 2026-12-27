import assert from "node:assert/strict"
import nodeTest from "node:test"

import { StrategyId } from "../domain/strategy-ids.js"
import { createSubmissionGate } from "./create-submission-gate.js"
import { createConservativeSubmissionPolicy } from "../../strategies/coin-grabber/conservative/index.js"
import { createLegacyPositionReducerSubmissionPolicy } from "../../strategies/legacy-position-reducer/index.js"

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(`[create-submission-gate.test.js] ${name}`, ...testArgs)
}

function createDependencies({ recoverySubmissionAllowed = false } = {}) {
  return {
    strategyId: StrategyId.COIN_GRABBER,
    strategySubmissionPolicies: {
      [StrategyId.COIN_GRABBER]: createConservativeSubmissionPolicy(),
      [StrategyId.LEGACY_POSITION_REDUCER]: createLegacyPositionReducerSubmissionPolicy(),
    },
    state: {
      shutdownBuyGate: true,
      paused: new Set(),
      operatorPausedMarkets: new Set(),
      volatilityProtection: new Map(),
      prices: new Map([
        ["DOGEUSDT", {
          price: "100",
          timestamp: 1,
        }],
      ]),
      books: new Map(),
    },
    isShutdownRecoverySubmissionAllowed: () => recoverySubmissionAllowed,
    isStopping: () => true,
    hasBlockingOpenOrdersForSymbol: () => false,
    canTrade: () => false,
    getAccountSafetyBlocker: () => null,
    getPortfolio: () => ({
      getPosition: () => undefined,
    }),
    getRecoveryLedger: () => undefined,
    isMarketPriceFresh: () => true,
    getVolatilityData: () => ({ ok: false }),
    isVolatilityProtectionEnabledForSymbol: () => false,
    isMarketBookFresh: () => true,
    isPostOnlyOrderCrossing: () => false,
  }
}

function createOrder({ side, type = "LIMIT" } = {}) {
  return {
    market: { symbol: "DOGEUSDT" },
    side,
    type,
    limitPrice: { amount: "100" },
  }
}

function createVolatilityProtectedDependencies() {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  dependencies.state.volatilityProtection.set("DOGEUSDT", {
    mode: "PROTECTED",
    reason: "HIGH_VOLATILITY",
  })
  dependencies.canTrade = () => true
  dependencies.isStopping = () => false
  dependencies.isMarketPriceFresh = () => true
  dependencies.getVolatilityData = () => ({
    ok: true,
    data: {
      status: {
        isReady: true,
        isFresh: true,
      },
      metrics: { volatilityRatio: "2" },
    },
  })
  dependencies.isVolatilityProtectionEnabledForSymbol = () => true
  return dependencies
}

test("passes strategy ownership to the per-market external-order submission gate", () => {
  const dependencies = createDependencies()
  dependencies.isStopping = () => false
  dependencies.isShutdownRecoverySubmissionAllowed = () => false
  dependencies.state.shutdownBuyGate = false
  let observedInput
  dependencies.hasBlockingOpenOrdersForSymbol = (input) => {
    observedInput = input
    return true
  }

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "SELL" }),
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position-1",
      cycleId: "lpr-cycle-1",
    },
  })

  assert.equal(result.allowed, false,
    "An unowned order covered by the LPR pair policy must block LPR submission.")
  assert.equal(result.reason, "UNOWNED_OPEN_ORDERS_PRESENT",
    "The final submission gate must identify the unowned external-order blocker.")
  assert.deepEqual(observedInput, {
    symbol: "DOGEUSDT",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  }, "The shared submission gate must pass the actual strategy owner to the external-order policy lookup.")
})

test("market-owned volatility protection blocks Legacy Position Reducer recovery BUY submissions", () => {
  const gate = createSubmissionGate(createVolatilityProtectedDependencies())
  const result = gate({
    order: createOrder({ side: "BUY" }),
    purpose: "RECOVERY_BUY",
  })

  assert.equal(result.allowed, false, "The shared market protection gate must block an RS recovery BUY.")
  assert.equal(result.reason, "VOLATILITY_PROTECTION_ACTIVE")
})

test("market-owned volatility protection permits explicitly purposed Legacy Position Reducer recovery SELLs", () => {
  const gate = createSubmissionGate(createVolatilityProtectedDependencies())
  const result = gate({
    order: createOrder({ side: "SELL" }),
    purpose: "RECOVERY_SELL",
  })

  assert.deepEqual(result, { allowed: true }, "The shared volatility gate must retain the explicit recovery-SELL exception.")
})

test("market-scoped strategy safety pause blocks only its symbol and preserves the recovery SELL exception", () => {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  dependencies.state.paused.add("DOGEUSDT")
  dependencies.state.durablePausedMarkets = new Set(["DOGEUSDT"])
  dependencies.state.prices.set("BTCUSDT", {
    price: "100",
    timestamp: 1,
  })
  dependencies.canTrade = () => true
  dependencies.isStopping = () => false
  const gate = createSubmissionGate(dependencies)

  const blockedBuy = gate({
    order: createOrder({ side: "BUY" }),
    purpose: "STANDING_BUY",
  })
  const blockedOrdinarySell = gate({
    order: createOrder({ side: "SELL" }),
    purpose: "STANDING_SELL",
  })
  const recoverySell = gate({
    order: createOrder({ side: "SELL" }),
    purpose: "RECOVERY_SELL",
  })
  const unrelatedMarketBuy = gate({
    order: {
      ...createOrder({ side: "BUY" }),
      market: { symbol: "BTCUSDT" },
    },
    purpose: "STANDING_BUY",
  })

  assert.equal(blockedBuy.reason, "MARKET_PAUSED")
  assert.equal(blockedOrdinarySell.reason, "MARKET_PAUSED")
  assert.deepEqual(recoverySell, { allowed: true })
  assert.deepEqual(unrelatedMarketBuy, { allowed: true })
})

test("fails closed instead of applying another strategy's submission policy", () => {
  const dependencies = createDependencies()
  delete dependencies.strategySubmissionPolicies[StrategyId.LEGACY_POSITION_REDUCER]
  const gate = createSubmissionGate(dependencies)

  const result = gate({
    order: {
      side: "BUY",
      market: { symbol: "ADAUSDT" },
    },
    purpose: "RECOVERY_BUY",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position",
      cycleId: "lpr-cycle",
    },
  })

  assert.equal(result.allowed, false)
  assert.equal(result.reason, "STRATEGY_SUBMISSION_POLICY_UNAVAILABLE")
})

test("keeps the shutdown gate active for untagged SELL submissions", () => {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = true
  const gate = createSubmissionGate(dependencies)

  const result = gate({
    order: {
      side: "SELL",
      market: { symbol: "ADAUSDT" },
    },
    purpose: null,
  })

  assert.equal(result.allowed, false)
  assert.equal(result.reason, "CONSERVATIVE_SHUTDOWN_RECOVERY_SELL_ONLY")
})

test("blocks every BUY at the final submission gate after shutdown", () => {
  const gate = createSubmissionGate(createDependencies())
  const result = gate({
    order: createOrder({ side: "BUY" }),
    purpose: "STANDING_BUY",
  })

  assert.equal(result.allowed, false, "Expected result.allowed to equal false in \"blocks every BUY at the final submission gate after shutdown\".")
  assert.equal(result.reason, "CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE", "Expected result.reason to equal \"CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE\" in \"blocks every BUY at the final submission gate after shutdown\".")
})

test("allows only the explicitly authorized recovery SELL after shutdown", () => {
  const gate = createSubmissionGate(createDependencies({
    recoverySubmissionAllowed: true,
  }))
  const result = gate({
    order: createOrder({ side: "SELL" }),
    purpose: "RECOVERY_SELL",
  })

  assert.deepEqual(result, { allowed: true }, "Expected result to match the expected structure in \"allows only the explicitly authorized recovery SELL after shutdown\".")
})

test("blocks an ordinary SELL while Conservative shutdown permits recovery SELL only", () => {
  const gate = createSubmissionGate(createDependencies())
  const result = gate({
    order: createOrder({ side: "SELL" }),
    purpose: "NORMAL_SELL",
  })

  assert.equal(result.allowed, false, "Expected result.allowed to equal false in \"blocks an ordinary SELL while Conservative shutdown permits recovery SELL only\".")
  assert.equal(result.reason, "CONSERVATIVE_SHUTDOWN_RECOVERY_SELL_ONLY", "Expected result.reason to equal \"CONSERVATIVE_SHUTDOWN_RECOVERY_SELL_ONLY\" in \"blocks an ordinary SELL while Conservative shutdown permits recovery SELL only\".")
})



test("blocks a Conservative BUY while the Position still has active recovery inventory", () => {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  dependencies.canTrade = () => true
  dependencies.isStopping = () => false
  dependencies.getPortfolio = () => ({
    getPosition: () => ({
      positionId: "doge-conservative-position",
      quantity: { amount: "99" },
      spent: { amount: "10" },
    }),
  })
  dependencies.getRecoveryLedger = () => ({
    buyCost: "10",
    netSellProceeds: "0",
  })

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "STANDING_BUY",
  })

  assert.deepEqual(result, {
    allowed: false,
    reason: "CONSERVATIVE_RECOVERY_CYCLE_ACTIVE",
    explanation: "REASON: Conservative BUY skipped because recovery accounting still contains unresolved inventory or basis (activeQuantity=99, positionSpent=10, ledgerBuyCost=10, netSellProceeds=0); the previous recovery cycle is not complete.",
    details: {
      symbol: "DOGEUSDT",
      positionId: "doge-conservative-position",
      activeQuantity: "99",
      positionSpent: "10",
      netSellProceeds: "0",
    },
  }, "The final application gate must block stale BUY intents while recovery inventory remains active.")
})

test("blocks a Conservative BUY after SELL proceeds recover cost but before cycle completion resets the Position", () => {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  dependencies.canTrade = () => true
  dependencies.isStopping = () => false
  dependencies.getPortfolio = () => ({
    getPosition: () => ({
      positionId: "doge-conservative-position",
      quantity: { amount: "0" },
      spent: { amount: "10" },
    }),
  })
  dependencies.getRecoveryLedger = () => ({
    buyCost: "10",
    netSellProceeds: "10.02",
  })

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "STANDING_BUY",
  })

  assert.equal(result.allowed, false, "Profit realization alone must not release BUY admission before cycle completion.")
  assert.equal(result.reason, "CONSERVATIVE_RECOVERY_CYCLE_ACTIVE")
})

test("allows a Conservative BUY only after recovery basis and cycle totals have been reset", () => {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  dependencies.canTrade = () => true
  dependencies.isStopping = () => false
  dependencies.getPortfolio = () => ({
    getPosition: () => ({
      positionId: "doge-conservative-position",
      quantity: { amount: "0" },
      spent: { amount: "0" },
    }),
  })
  dependencies.getRecoveryLedger = () => ({
    buyCost: "0",
    netSellProceeds: "0",
  })

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "STANDING_BUY",
  })

  assert.deepEqual(result, { allowed: true }, "A fully reset Position and RecoveryLedger make the next cycle eligible.")
})


test("blocks a Conservative BUY while an owned recovery SELL remains active after accounting totals reset", () => {
  for (const status of ["PENDING", "OPEN", "PARTIALLY_FILLED", "UNKNOWN"]) {
    const { dependencies, activeOrder } = createActiveRecoverySellDependencies({
      status,
      clientOrderId: `doge-recovery-sell-${status}`,
    })
    const marketId = activeOrder.market.id
    const positionId = JSON.stringify([marketId, StrategyId.COIN_GRABBER])
    dependencies.getPortfolio = () => ({
      getPosition: () => ({
        positionId,
        quantity: { amount: "0" },
        spent: { amount: "0" },
      }),
    })
    dependencies.getRecoveryLedger = () => ({
      buyCost: "0",
      netSellProceeds: "0",
    })

    const result = createSubmissionGate(dependencies)({
      order: {
        ...createOrder({ side: "BUY" }),
        market: {
          id: marketId,
          symbol: "DOGEUSDT",
        },
      },
      purpose: "STANDING_BUY",
    })

    assert.deepEqual(result, {
      allowed: false,
      reason: "CONSERVATIVE_RECOVERY_CYCLE_ACTIVE",
      explanation: `REASON: Conservative BUY skipped because a recovery SELL is still active for this market (clientOrderId=${activeOrder.clientOrderId}, status=${status}); the previous recovery cycle is not complete.`,
      details: {
        symbol: "DOGEUSDT",
        activeRecoverySellClientOrderId: activeOrder.clientOrderId,
        activeRecoverySellStatus: status,
      },
    }, `An owned ${status} recovery SELL must keep BUY admission closed even when Position and RecoveryLedger projections appear reset.`)
  }
})

test("does not apply the Conservative recovery BUY gate to Legacy Position Reducer orders", () => {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  dependencies.canTrade = () => true
  dependencies.isStopping = () => false
  dependencies.getPortfolio = () => ({
    getPosition: () => ({
      quantity: { amount: "99" },
      spent: { amount: "10" },
    }),
  })
  dependencies.getRecoveryLedger = () => ({
    buyCost: "10",
    netSellProceeds: "0",
  })

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "RECOVERY_BUY",
    ownership: { strategyId: StrategyId.LEGACY_POSITION_REDUCER },
  })

  assert.deepEqual(result, { allowed: true }, "The Conservative Position gate must not block the independent Legacy Position Reducer strategy.")
})

const CONSERVATIVE_MARKET_ID = "binance:spot:DOGEUSDT"
const ACTIVE_RECOVERY_SELL_STATUSES = new Set(["PENDING", "OPEN", "PARTIALLY_FILLED", "UNKNOWN"])
const CONSERVATIVE_POSITION_ID = JSON.stringify([
  CONSERVATIVE_MARKET_ID,
  StrategyId.COIN_GRABBER,
])

function createActiveRecoverySellDependencies({
  status = "PENDING",
  clientOrderId = "existing-recovery-sell",
  strategyId = StrategyId.COIN_GRABBER,
  positionId = CONSERVATIVE_POSITION_ID,
} = {}) {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  const activeOrder = {
    clientOrderId,
    brokerOrderId: "broker-existing-recovery-sell",
    market: {
      id: CONSERVATIVE_MARKET_ID,
      symbol: "DOGEUSDT",
    },
    side: "SELL",
    status,
  }
  dependencies.state.registry = {
    getActiveOrders: ({ marketId } = {}) => marketId === CONSERVATIVE_MARKET_ID &&
      ACTIVE_RECOVERY_SELL_STATUSES.has(status)
      ? [activeOrder]
      : [],
    getOwnership: ({ clientOrderId: requestedClientOrderId } = {}) =>
      requestedClientOrderId === activeOrder.clientOrderId
        ? {
          strategyId,
          positionId,
          purpose: "RECOVERY_SELL",
        }
        : undefined,
  }
  dependencies.canTrade = () => true
  dependencies.isStopping = () => false
  return {
    dependencies,
    activeOrder,
  }
}

function createRecoverySellCandidate({ clientOrderId = "new-recovery-sell" } = {}) {
  return {
    clientOrderId,
    ...createOrder({ side: "SELL" }),
    market: {
      id: CONSERVATIVE_MARKET_ID,
      symbol: "DOGEUSDT",
    },
  }
}

test("blocks a second Conservative recovery SELL while its Position has an active order reservation", () => {
  for (const status of ["PENDING", "OPEN", "PARTIALLY_FILLED", "UNKNOWN"]) {
    const { dependencies, activeOrder } = createActiveRecoverySellDependencies({
      status,
    })
    const gate = createSubmissionGate(dependencies)
    const result = gate({
      order: createRecoverySellCandidate(),
      purpose: "RECOVERY_SELL",
    })

    assert.deepEqual(result, {
      allowed: false,
      reason: "RECOVERY_SELL_ALREADY_ACTIVE",
      explanation: `REASON: Conservative recovery SELL skipped because another Conservative-owned recovery SELL is already active for this market (clientOrderId=${activeOrder.clientOrderId}, status=${status}).`,
      details: {
        symbol: "DOGEUSDT",
        existingClientOrderId: activeOrder.clientOrderId,
        existingStatus: status,
      },
    }, `An existing ${status} Conservative recovery SELL must reserve its Position against a second submission.`)
  }
})

test("allows the current PENDING recovery SELL through its post-registration gate recheck", () => {
  const { dependencies } = createActiveRecoverySellDependencies({
    status: "PENDING",
    clientOrderId: "new-recovery-sell",
  })
  const gate = createSubmissionGate(dependencies)
  const result = gate({
    order: createRecoverySellCandidate(),
    purpose: "RECOVERY_SELL",
  })

  assert.deepEqual(result, {
    allowed: true,
  }, "The recovery SELL must not block itself after its PENDING order has been registered.")
})

test("does not treat a Legacy Position Reducer order as a Conservative Position reservation", () => {
  const { dependencies } = createActiveRecoverySellDependencies({
    status: "OPEN",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  })
  const gate = createSubmissionGate(dependencies)
  const result = gate({
    order: createRecoverySellCandidate(),
    purpose: "RECOVERY_SELL",
  })

  assert.deepEqual(result, {
    allowed: true,
  }, "The Conservative admission guard must not block an order owned by the separate Legacy Position Reducer strategy.")
})


test("releases the Conservative recovery SELL reservation after terminal order transitions", () => {
  for (const status of ["FILLED", "CANCELED", "REJECTED", "EXPIRED"]) {
    const { dependencies } = createActiveRecoverySellDependencies({
      status,
    })
    const gate = createSubmissionGate(dependencies)
    const result = gate({
      order: createRecoverySellCandidate(),
      purpose: "RECOVERY_SELL",
    })

    assert.deepEqual(result, {
      allowed: true,
    }, `A canonical ${status} SELL must release the Position reservation for a later recovery intent.`)
  }
})


test("blocks a Conservative-owned active SELL when its persisted Position identity is stale or absent", () => {
  for (const positionId of ["stale-position-id", null]) {
    const { dependencies, activeOrder } = createActiveRecoverySellDependencies({
      status: "OPEN",
      positionId,
    })
    const gate = createSubmissionGate(dependencies)
    const result = gate({
      order: createRecoverySellCandidate(),
      purpose: "RECOVERY_SELL",
    })

    assert.deepEqual(result, {
      allowed: false,
      reason: "RECOVERY_SELL_ALREADY_ACTIVE",
      explanation: `REASON: Conservative recovery SELL skipped because another Conservative-owned recovery SELL is already active for this market (clientOrderId=${activeOrder.clientOrderId}, status=OPEN).`,
      details: {
        symbol: "DOGEUSDT",
        existingClientOrderId: activeOrder.clientOrderId,
        existingStatus: "OPEN",
      },
    }, "A stale or absent ownership Position ID must not release an active SELL reservation for the same Conservative market.")
  }
})


test("an account safety blocker overrides every order path, including shutdown recovery SELL", () => {
  const dependencies = createDependencies({ recoverySubmissionAllowed: true })
  dependencies.getAccountSafetyBlocker = () => ({
    scope: "ACCOUNT",
    reason: "LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION",
    blockerId: "account-blocker-1",
  })
  const gate = createSubmissionGate(dependencies)
  const cases = [
    {
      side: "BUY",
      purpose: "STANDING_BUY",
    },
    {
      side: "BUY",
      purpose: "RECOVERY_SELL",
    },
    {
      side: "SELL",
      purpose: "STANDING_BUY",
    },
    {
      side: "SELL",
      purpose: "RECOVERY_SELL",
    },
  ]

  for (const { side, purpose } of cases) {
    const result = gate({
      order: createOrder({ side }),
      purpose,
    })

    assert.equal(result.allowed, false, `${side}/${purpose} must remain blocked`)
    assert.equal(result.reason, "ACCOUNT_SAFETY_BLOCKER_ACTIVE")
    assert.deepEqual(result.details, {
      symbol: "DOGEUSDT",
      blockerReason: "LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION",
      blockerId: "account-blocker-1",
    })
  }
})

test("blocks a BUY when a durable account-scoped safety blocker is active", () => {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  dependencies.canTrade = () => true
  dependencies.isStopping = () => false
  dependencies.getAccountSafetyBlocker = () => ({
    scope: "ACCOUNT",
    reason: "LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION",
    blockerId: "incident-sequence-13",
  })
  const gate = createSubmissionGate(dependencies)
  const result = gate({
    order: createOrder({ side: "BUY" }),
    purpose: "STANDING_BUY",
  })

  assert.equal(result.allowed, false)
  assert.equal(result.reason, "ACCOUNT_SAFETY_BLOCKER_ACTIVE")
  assert.deepEqual(result.details, {
    symbol: "DOGEUSDT",
    blockerReason: "LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION",
    blockerId: "incident-sequence-13",
  })
})
test("blocks a Conservative BUY while RecoveryLedger buyCost remains non-zero after Position reset", () => {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  dependencies.canTrade = () => true
  dependencies.isStopping = () => false
  dependencies.getPortfolio = () => ({
    getPosition: () => ({
      positionId: "doge-conservative-position",
      quantity: { amount: "0" },
      spent: { amount: "0" },
    }),
  })
  dependencies.getRecoveryLedger = () => ({
    buyCost: "10",
    netSellProceeds: "0",
  })

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "STANDING_BUY",
  })

  assert.equal(result.allowed, false)
  assert.equal(result.reason, "CONSERVATIVE_RECOVERY_CYCLE_ACTIVE")
  assert.deepEqual(result.details, {
    symbol: "DOGEUSDT",
    positionId: "doge-conservative-position",
    activeQuantity: "0",
    positionSpent: "0",
    netSellProceeds: "0",
  })
})

test("fails closed when Conservative recovery admission dependencies are unavailable", () => {
  const configurations = [
    (dependencies) => {
      dependencies.getPortfolio = undefined
    },
    (dependencies) => {
      dependencies.getRecoveryLedger = undefined
    },
    (dependencies) => {
      dependencies.getPortfolio = () => {
        throw new Error("portfolio unavailable")
      }
    },
    (dependencies) => {
      dependencies.getPortfolio = () => ({})
    },
    (dependencies) => {
      dependencies.getRecoveryLedger = () => {
        throw new Error("recovery ledger unavailable")
      }
    },
  ]

  for (const configure of configurations) {
    const dependencies = createDependencies()
    dependencies.state.shutdownBuyGate = false
    dependencies.canTrade = () => true
    dependencies.isStopping = () => false
    configure(dependencies)

    const result = createSubmissionGate(dependencies)({
      order: createOrder({ side: "BUY" }),
      purpose: "STANDING_BUY",
    })

    assert.equal(result.allowed, false)
    assert.equal(result.reason, "CONSERVATIVE_RECOVERY_STATE_UNAVAILABLE")
  }
})

test("fails closed when Conservative recovery admission accounting contains an invalid decimal", () => {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  dependencies.canTrade = () => true
  dependencies.isStopping = () => false
  dependencies.getPortfolio = () => ({
    getPosition: () => ({
      quantity: { amount: "not-a-decimal" },
      spent: { amount: "0" },
    }),
  })
  dependencies.getRecoveryLedger = () => ({
    buyCost: "0",
    netSellProceeds: "0",
  })

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "STANDING_BUY",
  })

  assert.equal(result.allowed, false)
  assert.equal(result.reason, "CONSERVATIVE_RECOVERY_STATE_UNAVAILABLE")
})


test("blocks Legacy Position Reducer BUY spending while its STOP is durably active", () => {
  const dependencies = createVolatilityProtectedDependencies()
  dependencies.isLegacyPositionReducerBuyAdmissionBlocked = () => true
  dependencies.isLegacyPositionReducerSellAdmissionBlocked = () => false
  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "RECOVERY_BUY",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position-1",
      cycleId: "lpr-cycle-1",
    },
  })

  assert.equal(result.allowed, false,
    "A durable Legacy Position Reducer STOP must block new RS BUY spending.")
  assert.equal(result.reason, "LPR_STOP_BUY_GATE_ACTIVE",
    "The final submission gate must identify the RS investment-only STOP.")
})

test("allows the first owned Legacy Position Reducer SELL while durable STOP blocks BUYs", () => {
  const dependencies = createVolatilityProtectedDependencies()
  dependencies.isLegacyPositionReducerBuyAdmissionBlocked = () => true
  dependencies.isLegacyPositionReducerSellAdmissionBlocked = () => false
  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "SELL" }),
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position-1",
      cycleId: "lpr-cycle-1",
    },
  })

  assert.deepEqual(result, { allowed: true },
    "A persisted LPR STOP must not block an independently eligible first recovery SELL.")
})

test("blocks Legacy Position Reducer SELL while STOP persistence is unverified", () => {
  const dependencies = createVolatilityProtectedDependencies()
  dependencies.isLegacyPositionReducerBuyAdmissionBlocked = () => true
  dependencies.isLegacyPositionReducerSellAdmissionBlocked = () => true
  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "SELL" }),
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position-1",
      cycleId: "lpr-cycle-1",
    },
  })

  assert.equal(result.allowed, false,
    "No RS order may pass while STOP persistence is pending or unverified.")
  assert.equal(result.reason, "LPR_STOP_PERSISTENCE_UNVERIFIED",
    "The gate must distinguish unverified STOP persistence from a durable investment STOP.")
})

test("blocks Legacy Position Reducer submission while SELL persistence gate is active even if BUY gate is clear", () => {
  const dependencies = createVolatilityProtectedDependencies()
  dependencies.isLegacyPositionReducerBuyAdmissionBlocked = () => false
  dependencies.isLegacyPositionReducerSellAdmissionBlocked = () => true
  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "SELL" }),
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position-1",
      cycleId: "lpr-cycle-1",
    },
  })

  assert.equal(result.allowed, false,
    "An explicitly pending or unverified SELL persistence gate must block even with BUY admission clear.")
  assert.equal(result.reason, "LPR_STOP_PERSISTENCE_UNVERIFIED")
})

test("fails closed when Legacy Position Reducer STOP BUY gate is active but SELL persistence gate is unavailable", () => {
  const dependencies = createVolatilityProtectedDependencies()
  dependencies.isLegacyPositionReducerBuyAdmissionBlocked = () => true
  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "SELL" }),
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position-1",
      cycleId: "lpr-cycle-1",
    },
  })

  assert.equal(result.allowed, false,
    "An active LPR STOP cannot authorize recovery SELL when persistence verification is unavailable.")
  assert.equal(result.reason, "LPR_STOP_PERSISTENCE_UNVERIFIED")
})

test("generic ACCOUNT blockers still block a Legacy Position Reducer recovery SELL", () => {
  const dependencies = createVolatilityProtectedDependencies()
  dependencies.getAccountSafetyBlocker = () => ({
    scope: "ACCOUNT",
    reason: "USER_DATA_RECONCILIATION_REQUIRED",
    blockerId: "account-blocker-1",
  })
  dependencies.isLegacyPositionReducerBuyAdmissionBlocked = () => true
  dependencies.isLegacyPositionReducerSellAdmissionBlocked = () => false
  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "SELL" }),
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position-1",
      cycleId: "lpr-cycle-1",
    },
  })

  assert.equal(result.allowed, false,
    "The LPR-specific SELL exception must never bypass an independent generic ACCOUNT blocker.")
  assert.equal(result.reason, "ACCOUNT_SAFETY_BLOCKER_ACTIVE")
})

test("Legacy Position Reducer STOP does not block Conservative orders", () => {
  const dependencies = createVolatilityProtectedDependencies()
  dependencies.isLegacyPositionReducerBuyAdmissionBlocked = () => true
  dependencies.isLegacyPositionReducerSellAdmissionBlocked = () => false
  dependencies.isVolatilityProtectionEnabledForSymbol = () => false
  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "STANDING_BUY",
    ownership: {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "cg-position-1",
    },
  })

  assert.deepEqual(result, { allowed: true },
    "An LPR investment STOP must remain strategy-scoped and must not stop Conservative orders.")
})

test("blocks a BUY in a market-scoped operator buy pause", () => {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  dependencies.state.operatorBuyPausedMarkets = new Set(["DOGEUSDT"])
  dependencies.canTrade = () => true
  dependencies.isStopping = () => false
  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "STANDING_BUY",
  })
  assert.equal(result.allowed, false, "A market-scoped operator BUY pause must block the final BUY submission gate.")
  assert.equal(result.reason, "OPERATOR_MARKET_BUYS_PAUSED", "The blocker must identify the market-scoped operator BUY pause.")
})

test("blocks every BUY while the operator has paused BUY placement globally", () => {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  dependencies.state.operatorAllBuysPaused = true
  dependencies.canTrade = () => true
  dependencies.isStopping = () => false

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "STANDING_BUY",
  })

  assert.equal(result.reason, "OPERATOR_ALL_BUYS_PAUSED")
})

test("fails closed when the current market price is unavailable", () => {
  const dependencies = createVolatilityProtectedDependencies()
  dependencies.state.prices.delete("DOGEUSDT")

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "RECOVERY_BUY",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position-1",
      cycleId: "lpr-cycle-1",
    },
  })

  assert.equal(result.reason, "MARKET_PRICE_UNAVAILABLE")
})

test("fails closed when volatility data retrieval throws", () => {
  const dependencies = createVolatilityProtectedDependencies()
  dependencies.getVolatilityData = () => {
    throw new Error("volatility provider unavailable")
  }

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "RECOVERY_BUY",
  })

  assert.equal(result.reason, "VOLATILITY_DATA_UNAVAILABLE")
})

test("uses the default PROTECTED volatility state when no state is stored", () => {
  const dependencies = createVolatilityProtectedDependencies()
  dependencies.state.volatilityProtection.clear()
  dependencies.getVolatilityData = () => ({
    ok: true,
    data: {
      status: { isReady: true },
      metrics: { volatilityRatio: "0.5" },
    },
  })

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "RECOVERY_BUY",
  })

  assert.equal(result.allowed, false)
  assert.equal(result.reason, "VOLATILITY_PROTECTION_ACTIVE")
  assert.equal(result.details.protectionMode, "PROTECTED")
})

test("fails closed when submission ownership contains an unsupported strategy identity", () => {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  dependencies.canTrade = () => true
  dependencies.isStopping = () => false

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "RECOVERY_BUY",
    ownership: {
      strategyId: "UNSUPPORTED_STRATEGY",
      positionId: "foreign-position",
    },
  })

  assert.equal(result.reason, "STRATEGY_SUBMISSION_POLICY_UNAVAILABLE")
})

test("blocks BUY submissions when the operator pauses all markets", () => {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  dependencies.state.operatorAllBuysPaused = true
  dependencies.canTrade = () => true
  dependencies.isStopping = () => false

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "STANDING_BUY",
  })

  assert.equal(result.allowed, false)
  assert.equal(result.reason, "OPERATOR_ALL_BUYS_PAUSED")
})

test("blocks submissions when trading is disabled outside shutdown recovery", () => {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  dependencies.canTrade = () => false
  dependencies.isStopping = () => false

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "SELL" }),
    purpose: "STANDING_SELL",
  })

  assert.equal(result.allowed, false)
  assert.equal(result.reason, "TRADING_DISABLED")
})

test("blocks submissions when the current market price is unavailable", () => {
  const dependencies = createDependencies()
  dependencies.state.shutdownBuyGate = false
  dependencies.state.prices.delete("DOGEUSDT")
  dependencies.canTrade = () => true
  dependencies.isStopping = () => false

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "SELL" }),
    purpose: "STANDING_SELL",
  })

  assert.equal(result.allowed, false)
  assert.equal(result.reason, "MARKET_PRICE_UNAVAILABLE")
})

test("fails closed when volatility data retrieval throws", () => {
  const dependencies = createVolatilityProtectedDependencies()
  dependencies.getVolatilityData = () => {
    throw new Error("volatility store unavailable")
  }

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "STANDING_BUY",
  })

  assert.equal(result.allowed, false)
  assert.equal(result.reason, "VOLATILITY_DATA_UNAVAILABLE")
})



test("fails closed when the configured strategy identity is unsupported", () => {
  const dependencies = createDependencies()
  dependencies.strategyId = "UNSUPPORTED_STRATEGY"

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: "STANDING_BUY",
  })

  assert.equal(result.allowed, false)
  assert.equal(result.reason, "STRATEGY_SUBMISSION_POLICY_UNAVAILABLE")
})

test("blocks every submission when strategy identity cannot be resolved and returns an explicit reason", () => {
  const dependencies = createDependencies()
  delete dependencies.strategyId

  const result = createSubmissionGate(dependencies)({
    order: createOrder({ side: "BUY" }),
    purpose: null,
  })

  assert.equal(result.allowed, false)
  assert.equal(result.reason, "STRATEGY_IDENTITY_UNAVAILABLE")
  assert.match(result.explanation, /^REASON: /)
  assert.match(result.explanation, /no supported strategy identity/)
  assert.equal(Object.hasOwn(result, "strategyId"), false)
})

