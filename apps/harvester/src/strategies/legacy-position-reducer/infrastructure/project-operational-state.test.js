import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { LegacyPositionReducerAccountingError } from "../domain/accounting-error.js"
import {
  createLegacyPositionReducerOperationalStateProjector,
  isLegacyPositionReducerOrder,
} from "./project-operational-state.js"

const STRATEGY_ID = StrategyId.LEGACY_POSITION_REDUCER

function createHarness() {
  const projector = createLegacyPositionReducerOperationalStateProjector()
  const strategyState = projector.createState()
  const projectionState = { orderIntents: new Map() }
  return {
    projector,
    strategyState,
    projectionState,
    project(record) {
      return projector.projectRecord({
        record,
        projectionState,
        strategyState,
      })
    },
  }
}

function createIntentData(overrides = {}) {
  return {
    strategyId: STRATEGY_ID,
    clientOrderId: "lpr-client-1",
    cycleId: "lpr-cycle-1",
    positionId: "lpr-position-1",
    marketId: "venue:BTCUSDT",
    venue: "venue",
    symbol: "BTCUSDT",
    baseAssetId: "asset:BTC",
    quoteAssetId: "asset:USDT",
    side: "SELL",
    purpose: "RECOVERY_SELL",
    ...overrides,
  }
}

function createIntentRecord(overrides = {}) {
  return {
    factType: "ORDER_SUBMISSION_INTENT",
    factId: "intent-fact-1",
    sequence: 1,
    data: createIntentData(overrides),
  }
}

function createOutcomeRecord({ intent, overrides = {} } = {}) {
  return {
    factType: "ORDER_SUBMISSION_OUTCOME",
    factId: "outcome-fact-1",
    sequence: 2,
    data: {
      ...intent,
      outcome: "ACKNOWLEDGED",
      status: "FILLED",
      brokerOrderId: "lpr-broker-1",
      ...overrides,
    },
  }
}

function createFillRecord({ intent, overrides = {} } = {}) {
  return {
    factType: "EXECUTION_FILL_APPLIED",
    factId: "fill-fact-1",
    sequence: 3,
    data: {
      clientOrderId: intent.clientOrderId,
      marketId: intent.marketId,
      symbol: intent.symbol,
      side: intent.side,
      brokerOrderId: "lpr-broker-1",
      fillId: "fill-1",
      quantity: "1",
      price: "10",
      ...overrides,
    },
  }
}

function createReconciledSellRecord({ intent, overrides = {} } = {}) {
  return {
    factType: "LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED",
    factId: "reconciled-fact-1",
    sequence: 4,
    data: {
      cycleId: intent.cycleId,
      marketId: intent.marketId,
      venue: intent.venue,
      symbol: intent.symbol,
      baseAssetId: intent.baseAssetId,
      quoteAssetId: intent.quoteAssetId,
      sellOrderClientId: intent.clientOrderId,
      sellOrderBrokerOrderId: "lpr-broker-1",
      terminalStatus: "FILLED",
      appliedFillIds: ["fill-1"],
      accountingApplied: true,
      eligible: true,
      ...overrides,
    },
  }
}

test("identifies only canonical LPR orders while accepting the bounded historical strategy alias", () => {
  assert.equal(isLegacyPositionReducerOrder({ order: { strategyId: STRATEGY_ID } }), true)
  assert.equal(isLegacyPositionReducerOrder({ order: { strategyId: "RS" } }), true)
  assert.equal(isLegacyPositionReducerOrder({ order: { strategyId: StrategyId.COIN_GRABBER } }), false)
  assert.equal(isLegacyPositionReducerOrder({ order: { strategyId: "unknown" } }), false)
  assert.equal(isLegacyPositionReducerOrder({ order: null }), false)
})

test("projects canonical LPR intents, outcomes, cancellations, fills and immutable lifecycle state", () => {
  const harness = createHarness()
  const intent = createIntentData()
  assert.equal(harness.project(createIntentRecord()), true)
  assert.equal(harness.project(createOutcomeRecord({
    intent,
    overrides: { status: "OPEN" },
  })), true)
  assert.equal(harness.project({
    factType: "ORDER_CANCELLATION_OUTCOME",
    factId: "cancel-fact-1",
    sequence: 3,
    data: {
      ...intent,
      outcome: "CANCELED",
      status: "CANCELED",
    },
  }), true)
  assert.equal(harness.project(createFillRecord({ intent })), true)

  const projection = harness.projector.createProjection({ strategyState: harness.strategyState })
  assert.equal(projection.legacyPositionReducerLifecycle.candidateOnly, true)
  assert.equal(projection.legacyPositionReducerLifecycle.restorationEnabled, false)
  assert.equal(projection.legacyPositionReducerLifecycle.requiresExchangeReconciliation, true)
  assert.equal(projection.legacyPositionReducerLifecycle.ordersByCycle.length, 1)
  assert.equal(projection.legacyPositionReducerLifecycle.appliedFillsByCycle[0].fills.length, 1)
  assert.equal(projection.legacyPositionReducerLifecycle.ordersByCycle[0].orders[0].status, "CANCELED")
  assert.equal(harness.projector.isOwnedOperationalRecord({
    record: { data: { clientOrderId: intent.clientOrderId } },
    orderIntents: harness.projectionState.orderIntents,
  }), true)
  assert.equal(harness.projector.isOwnedOperationalRecord({
    record: { data: { strategyId: StrategyId.COIN_GRABBER } },
    orderIntents: harness.projectionState.orderIntents,
  }), false)
})

test("rejects missing, contradictory and reused LPR durable intent ownership", () => {
  const harness = createHarness()
  assert.equal(harness.project(createIntentRecord({ strategyId: StrategyId.COIN_GRABBER })), false)
  assert.throws(
    () => harness.project(createIntentRecord({ clientOrderId: "" })),
    /missing, contradictory or reused ownership/,
  )
  assert.throws(
    () => harness.project(createIntentRecord({ purpose: "CONSERVATIVE_SELL" })),
    /missing, contradictory or reused ownership/,
  )
  assert.equal(harness.project(createIntentRecord()), true)
  assert.throws(
    () => harness.project(createIntentRecord({ sequence: 2 })),
    /missing, contradictory or reused ownership/,
  )
})

test("rejects outcomes and fills that conflict with the durable LPR order identity", () => {
  const harness = createHarness()
  const intent = createIntentData()
  assert.equal(harness.project({
    factType: "ORDER_SUBMISSION_OUTCOME",
    data: {
      ...intent,
      outcome: "REJECTED",
    },
  }), false)
  assert.equal(harness.project(createIntentRecord()), true)
  assert.throws(
    () => harness.project(createOutcomeRecord({
      intent,
      overrides: { symbol: "ETHUSDT" },
    })),
    /conflicts with its original durable order intent: symbol/,
  )
  assert.throws(
    () => harness.project(createFillRecord({ intent })),
    /no matching acknowledged broker order ownership/,
  )
  assert.throws(
    () => harness.project(createFillRecord({
      intent,
      overrides: {
        strategyId: STRATEGY_ID,
        clientOrderId: "missing-lpr-client",
      },
    })),
    /no preceding durable owned order intent/,
  )
})

test("requires an acknowledged broker identity and unique canonical fill identities", () => {
  const harness = createHarness()
  const intent = createIntentData()
  harness.project(createIntentRecord())
  harness.project(createOutcomeRecord({
    intent,
    overrides: { status: "OPEN" },
  }))
  assert.throws(
    () => harness.project(createFillRecord({
      intent,
      overrides: { brokerOrderId: "other-broker" },
    })),
    /no matching acknowledged broker order ownership/,
  )
  assert.equal(harness.project(createFillRecord({ intent })), true)
  assert.throws(
    () => harness.project(createFillRecord({
      intent,
      overrides: { factId: "duplicate-fill-fact" },
    })),
    /duplicate canonical fill identity/,
  )
})

test("projects only exact acknowledged LPR mixed-SELL reconciliation and exact fill sets", () => {
  const harness = createHarness()
  const intent = createIntentData()
  harness.project(createIntentRecord())
  harness.project(createOutcomeRecord({
    intent,
    overrides: { status: "FILLED" },
  }))
  harness.project(createFillRecord({ intent }))
  assert.equal(harness.project(createReconciledSellRecord({ intent })), true)
  const lifecycle = harness.projector.createProjection({ strategyState: harness.strategyState })
    .legacyPositionReducerLifecycle
  assert.equal(lifecycle.reconciledSellOrders.length, 1)
  assert.equal(lifecycle.ordersByCycle[0].orders[0].reconciled, true)
  assert.equal(lifecycle.ordersByCycle[0].reservedSellOrders.length, 0)
})

test("accepts a zero-fill terminal LPR SELL reconciliation without inventing fills", () => {
  const harness = createHarness()
  const intent = createIntentData()
  harness.project(createIntentRecord())
  harness.project(createOutcomeRecord({
    intent,
    overrides: { status: "CANCELED" },
  }))
  const fact = createReconciledSellRecord({
    intent,
    overrides: {
      terminalStatus: "CANCELED",
      appliedFillIds: [],
      accountingApplied: false,
      eligible: false,
    },
  })
  assert.equal(harness.project(fact), true)
  assert.equal(
    harness.projector.createProjection({ strategyState: harness.strategyState })
      .legacyPositionReducerLifecycle.reconciledSellOrders.length,
    1,
  )
})

test("rejects mixed-SELL reconciliation with mismatched intent, order, accounting or fill identity", () => {
  for (const changes of [
    { marketId: "other:BTCUSDT" },
    { sellOrderBrokerOrderId: "other-broker" },
    { accountingApplied: false },
    { eligible: "false" },
    { appliedFillIds: ["different-fill"] },
  ]) {
    const harness = createHarness()
    const intent = createIntentData()
    harness.project(createIntentRecord())
    harness.project(createOutcomeRecord({
    intent,
    overrides: { status: "FILLED" },
  }))
    harness.project(createFillRecord({ intent }))
    assert.throws(
      () => harness.project(createReconciledSellRecord({
        intent,
        overrides: changes,
      })),
    )
  }
})

test("supports canonical and historical LPR mixed-SELL fact types and ignores unrelated facts", () => {
  const projector = createLegacyPositionReducerOperationalStateProjector()
  assert.equal(projector.supportsFactType("LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED"), true)
  assert.equal(projector.supportsFactType("RECOVERY_SELLER_MIXED_SELL_RECONCILED"), true)
  assert.equal(projector.supportsFactType("OTHER_FACT"), false)
  const harness = createHarness()
  assert.equal(harness.project({
    factType: "OTHER_FACT",
    data: {},
  }), false)
})

test("classifies canonical LPR STOP blocker provenance and requires structured resolution", () => {
  const projector = createLegacyPositionReducerOperationalStateProjector()
  const canonical = {
    blockerId: "lpr-blocker-1",
    producer: "LEGACY_POSITION_REDUCER_STOP_WORKFLOW",
    reason: "LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION",
  }
  const structuredResolution = {
    resolution: "OPERATOR_ACTION",
    operatorId: "operator-123",
    operatorAuthMethod: "OS_ACCOUNT",
    actionId: "action-12345678",
    resolvedBy: "operator:operator-123:action-12345678",
    resolutionReason: "Reviewed exchange and ledger evidence",
    actionBlockerIds: ["lpr-blocker-1"],
  }
  assert.equal(projector.ownsSafetyBlocker({ raisedBlocker: canonical }), true)
  assert.equal(projector.validateSafetyBlockerResolution({
    raisedBlocker: canonical,
    resolution: structuredResolution,
  }), true)
  assert.throws(
    () => projector.validateSafetyBlockerResolution({
      raisedBlocker: canonical,
      resolution: {
        resolution: "OPERATOR_ACTION",
        resolvedBy: "operator:ops:action-12345678",
      },
    }),
    /structured OS-account action metadata/,
  )
  assert.throws(
    () => projector.validateSafetyBlockerResolution({
      raisedBlocker: canonical,
      resolution: { resolution: "AUTOMATIC" },
    }),
    /exclusively owned by its operator-action resolver/,
  )
})

test("classifies historical, ambiguous and unrelated STOP blocker provenance", () => {
  const projector = createLegacyPositionReducerOperationalStateProjector()
  const historical = {
    blockerId: "historical-blocker-1",
    producer: "RECOVERY_SELLER_STOP_WORKFLOW",
    reason: "RECOVERY_SELLER_UNEXPECTED_CONDITION",
  }
  assert.equal(projector.ownsSafetyBlocker({ raisedBlocker: historical }), true)
  assert.equal(projector.validateSafetyBlockerResolution({
    raisedBlocker: historical,
    resolution: {
      resolution: "OPERATOR_ACTION",
      resolvedBy: "operator:ops:action-12345678",
    },
  }), true)
  assert.throws(
    () => projector.validateSafetyBlockerResolution({
      raisedBlocker: historical,
      resolution: {
        resolution: "OPERATOR_ACTION",
        resolvedBy: "not-an-operator-action",
      },
    }),
    /dedicated operator-action identity/,
  )
  assert.throws(
    () => projector.validateSafetyBlockerResolution({
      raisedBlocker: {
        ...historical,
        producer: "UNKNOWN_PRODUCER",
      },
      resolution: {
        resolution: "OPERATOR_ACTION",
        resolvedBy: "operator:ops:action-12345678",
      },
    }),
    (error) => error instanceof LegacyPositionReducerAccountingError &&
      error.code === "HARVESTER_LPR_STOP_PROVENANCE_AMBIGUOUS",
  )
  assert.equal(projector.ownsSafetyBlocker({
    raisedBlocker: {
      reason: "UNRELATED",
      producer: "OTHER",
    },
  }), false)
  assert.equal(projector.validateSafetyBlockerResolution({
    raisedBlocker: {
      reason: "UNRELATED",
      producer: "OTHER",
    },
    resolution: {},
  }), false)
})
