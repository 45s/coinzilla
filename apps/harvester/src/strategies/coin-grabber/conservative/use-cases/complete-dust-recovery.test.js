import assert from "node:assert/strict"
import nodeTest from "node:test"
import { completeDustRecoveryIfNeeded } from "./complete-dust-recovery.js"

function createDustRecoveryState({ symbol, sellOrder }) {
  return {
    completedRecoverySellSymbols: new Set([symbol]),
    completedRecoverySellOrdersBySymbol: new Map(
      sellOrder ? [[symbol, sellOrder]] : [],
    ),
    trailingBuy: new Map(),
  }
}

function createDustRecoveryCalls() {
  return {
    pauses: [],
    completions: [],
    events: [],
    evaluations: [],
  }
}

function createDustRecoveryDependencies({ symbol, state, calls }) {
  return {
    state,
    pairs: {
      [symbol]: {
        keepQuantity: "10",
        minProfit: "0.01",
      },
    },
    pause: async (input) => {
      calls.pauses.push(input)
    },
    completeRecoveryCycle: async (input) => {
      calls.completions.push(input)
      return {
        ok: true,
        data: {
          eligible: true,
          freeQuantity: "10",
          realizedNetProfit: "0.02",
        },
      }
    },
    eventPublisher: {
      publish: (event) => {
        calls.events.push(event)
      },
    },
    evaluateLatestTransition: async (input) => {
      calls.evaluations.push(input)
    },
    publishRecoveryCycleNotCompleted: (input) => {
      calls.events.push(input)
    },
  }
}

function createDustRecoveryContext({ symbol }) {
  return {
    symbol,
    metadata: {
      market: {
        id: "binance:ADAUSDT",
      },
    },
    decision: {
      inventoryDisposition: {
        status: "EXCHANGE_CONSTRAINED_DUST",
      },
    },
    effectiveActions: [],
  }
}

function createDustRecoveryHarness({ completedSellOrder = true } = {}) {
  const symbol = "ADAUSDT"
  const sellOrder = completedSellOrder
    ? { clientOrderId: "recovery-sell-ada" }
    : undefined
  const state = createDustRecoveryState({
    symbol,
    sellOrder,
  })
  const calls = createDustRecoveryCalls()
  return {
    calls,
    context: createDustRecoveryContext({ symbol }),
    dependencies: createDustRecoveryDependencies({
      symbol,
      state,
      calls,
    }),
    state,
    symbol,
    sellOrder,
  }
}

nodeTest("does nothing when the transition is not an exchange-constrained dust completion", async () => {
  const harness = createDustRecoveryHarness()
  harness.context.decision.inventoryDisposition.status = "RETAINED_INVENTORY"

  const result = await completeDustRecoveryIfNeeded({
    dependencies: harness.dependencies,
    context: harness.context,
  })

  assert.equal(result, null, "A non-dust transition must not run recovery completion")
  assert.deepEqual(harness.calls.completions, [], "A non-dust transition must not complete a recovery cycle")
  assert.deepEqual(harness.calls.pauses, [], "A non-dust transition must not pause the market")
})

nodeTest("fails closed and pauses when the completed Recovery SELL identity is missing", async () => {
  const harness = createDustRecoveryHarness({
    completedSellOrder: false,
  })

  const result = await completeDustRecoveryIfNeeded({
    dependencies: harness.dependencies,
    context: harness.context,
  })

  assert.equal(result.ok, false, "Missing completed SELL identity must reject dust completion")
  assert.equal(
    harness.calls.pauses[0].reason,
    "RECOVERY_CYCLE_SELL_IDENTITY_MISSING",
    "The market pause must identify the missing Recovery SELL identity",
  )
  assert.deepEqual(harness.calls.completions, [], "Recovery completion must not run without the completed SELL identity")
})

nodeTest("publishes completion and clears the completed Recovery SELL state after eligible dust completion", async () => {
  const harness = createDustRecoveryHarness()

  const result = await completeDustRecoveryIfNeeded({
    dependencies: harness.dependencies,
    context: harness.context,
  })

  assert.equal(result, null, "An eligible completion without follow-up actions must finish without another evaluation")
  assert.equal(
    harness.calls.completions[0].sellOrder,
    harness.sellOrder,
    "Recovery completion must use the exact completed SELL identity",
  )
  assert.equal(harness.calls.events.length, 1, "An eligible completion must publish one recovery-cycle completion event")
  assert.equal(
    harness.calls.events[0].data.strategyId,
    "CG_coinGrabber",
    "Dust recovery completion must retain the canonical Conservative strategy identity",
  )
  assert.equal(
    harness.calls.events[0].data.freeQuantity,
    "10",
    "The completion event must publish the validated free quantity",
  )
  assert.equal(harness.state.completedRecoverySellSymbols.has(harness.symbol), false, "Completed SELL symbol state must be cleared")
  assert.equal(harness.state.completedRecoverySellOrdersBySymbol.has(harness.symbol), false, "Completed SELL identity must be cleared")
  assert.equal(harness.state.trailingBuy.get(harness.symbol), true, "Trailing BUY evaluation must be re-enabled after completion")
})
