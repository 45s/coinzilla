import assert from "node:assert/strict"
import test from "node:test"
import { handleRecoveryCompletedEvent,
  handleRecoveryNotCompletedEvent } from "./project-journal-recovery-cycles.js"

const completedData = (overrides = {}) => ({ symbol: "BTCUSDT",
  marketId: "market-1",
  freeQuantity: "1",
  keepQuantity: "1",
  minProfit: "0.01",
  realizedNetProfit: "0.01",
  ...overrides })
const completedState = (order = { clientOrderId: "sell-1",
  brokerOrderId: "broker-1",
  outcome: "FILLED" }) => ({ lastFullyFilledSellBySymbol: new Map([["BTCUSDT", order]]),
  cycles: [],
  recoveryCycleEvaluations: [] })
const nonCompletion = (overrides = {}) => ({ symbol: "BTCUSDT",
  marketId: "market-1",
  sellOrderClientId: "sell-1",
  sellOrderBrokerOrderId: "broker-1",
  outcome: "BLOCKED",
  reason: "RECOVERY_SELL_FAILED_MIN_PROFIT",
  realizedNetProfit: "0",
  activeQuantity: "1",
  keepQuantity: "1",
  minProfit: "0.01",
  ...overrides })

test("completes a recovery cycle only after validated SELL and profit evidence", () => {
  const state = completedState()
  handleRecoveryCompletedEvent({ data: completedData(),
    sequence: 10,
    state })
  assert.equal(state.cycles[0].completedOrderClientId, "sell-1")
  assert.equal(state.lastFullyFilledSellBySymbol.size, 0)
})

test("validates each supported exchange-constrained dust reason", () => {
  for (const [reason, dust] of [
    ["MIN_QUANTITY", { status: "EXCHANGE_CONSTRAINED_DUST",
      reason: "MIN_QUANTITY",
      quantity: "0.1",
      minimumQuantity: "1",
      evaluatedQuantity: "0.1" }],
    ["MIN_NOTIONAL", { status: "EXCHANGE_CONSTRAINED_DUST",
      reason: "MIN_NOTIONAL",
      quantity: "0.1",
      minimumQuantity: "0.01",
      minimumNotional: "10",
      evaluatedQuantity: "0.1",
      evaluatedNotional: "1" }],
    ["QUANTITY_INCREMENT", { status: "EXCHANGE_CONSTRAINED_DUST",
      reason: "QUANTITY_INCREMENT",
      quantity: "0.1",
      quantityStepSize: "1",
      evaluatedQuantity: "0" }],
  ]) {
    const state = completedState()
    handleRecoveryCompletedEvent({ data: completedData({ dust,
      freeQuantity: "1.1" }),
      sequence: 11,
      state })
    assert.equal(state.cycles[0].dust.reason, reason)
  }
})

test("rejects invalid completion profit, quantity, dust and preceding SELL evidence", () => {
  const cases = [
    [completedData({ minProfit: "0.001" }), completedState(), /at least 0.01/],
    [completedData({ realizedNetProfit: "0" }), completedState(), /does not meet minProfit/],
    [completedData({ freeQuantity: "2" }), completedState(), /keepQuantity plus validated dust/],
    [completedData({ dust: { status: "EXCHANGE_CONSTRAINED_DUST",
      reason: "MIN_QUANTITY",
      quantity: "1",
      minimumQuantity: "1",
      evaluatedQuantity: "1" },
      freeQuantity: "2" }), completedState(), /below the minimum/],
    [completedData(), completedState(null), /no preceding fully filled/],
    [completedData(), completedState({ clientOrderId: "sell-1",
      brokerOrderId: "broker-1",
      outcome: "BLOCKED" }), /blocked non-completion/],
  ]
  for (const [data, state, expected] of cases) {
    assert.throws(() => handleRecoveryCompletedEvent({
      data,
      sequence: 12,
      state,
    }), expected)
  }
})

test("records valid residual and profit-target non-completion evaluations", () => {
  for (const data of [
    nonCompletion({ outcome: "CONTINUE_SELL_THROUGH",
      reason: "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
      realizedNetProfit: "0.02",
      activeQuantity: "2" }),
    nonCompletion({ outcome: "CONTINUE_SELL_THROUGH",
      reason: "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
      realizedNetProfit: "0",
      activeQuantity: "2" }),
  ]) {
    const state = completedState()
    handleRecoveryNotCompletedEvent({ data,
      sequence: 20,
      state })
    assert.equal(state.recoveryCycleEvaluations[0].outcome, data.outcome)
  }
})

test("rejects invalid non-completion reasons and stale SELL identity", () => {
  const cases = [
    [nonCompletion({ outcome: "UNKNOWN" }), /outcome is invalid/],
    [nonCompletion({ outcome: "CONTINUE_SELL_THROUGH",
      reason: "OTHER",
      activeQuantity: "2" }), /unsupported reason/],
    [nonCompletion({ outcome: "CONTINUE_SELL_THROUGH",
      reason: "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
      activeQuantity: "1" }), /above keepQuantity/],
    [nonCompletion({ sellOrderClientId: "other" }), /does not match the latest fully filled SELL/],
    [nonCompletion(), /already has a terminal BLOCKED outcome/],
  ]
  for (const [data, expected] of cases) {
    const order = data.outcome === "BLOCKED"
      ? {
        clientOrderId: "sell-1",
        brokerOrderId: "broker-1",
        outcome: "BLOCKED",
      }
      : undefined
    assert.throws(() => handleRecoveryNotCompletedEvent({
      data,
      sequence: 21,
      state: completedState(order),
    }), expected)
  }
})
