import { StrategyId, normalizeStrategyId } from "../../../../shared/domain/strategy-ids.js"

import { createConservativeStrategyError, CONSERVATIVE_STRATEGY_ERROR_CODES } from "../domain/strategy-error.js"
function isConservativeStrategyId(strategyId) {
  try {
    return normalizeStrategyId({ strategyId }) === StrategyId.COIN_GRABBER
  } catch {
    return false
  }
}

function requireSafeSequence({ sequence,
  factId }) {
  const numericSequence = Number(sequence)
  if (!Number.isSafeInteger(numericSequence) || numericSequence < 0 || String(numericSequence) !== sequence) {
    throw createConservativeStrategyError({ code: CONSERVATIVE_STRATEGY_ERROR_CODES.OPERATIONAL_STATE_SEQUENCE_OUT_OF_RANGE,
message: `Operational State record ${factId} exceeds the safe recovery sequence range`,
context: { factId } })
  }
  return numericSequence
}

function projectConservativeRecoveryFillBoundary({
      record,
      state,
    }) {
  const appliedFillIds = state.cycleFillIdsByMarket.get(record.data.marketId) ?? []
  if (appliedFillIds.includes(record.data.fillId)) {
    throw createConservativeStrategyError({ code: CONSERVATIVE_STRATEGY_ERROR_CODES.RECOVERY_FILL_IDENTITY_DUPLICATE,
message: `Durable recovery cycle contains a duplicate applied fill identity: ${record.data.fillId}`,
context: { fillId: record.data.fillId,
marketId: record.data.marketId } })
  }
  appliedFillIds.push(record.data.fillId)
  state.cycleFillIdsByMarket.set(record.data.marketId, appliedFillIds)
}

function projectRecoveryCycleOutcome({
      record,
      state,
    }) {
  const expectedFillIds = state.cycleFillIdsByMarket.get(record.data.marketId) ?? []
  if (JSON.stringify(expectedFillIds) !== JSON.stringify(record.data.appliedFillIds)) {
    throw createConservativeStrategyError({ code: CONSERVATIVE_STRATEGY_ERROR_CODES.RECOVERY_CYCLE_OUTCOME_MISMATCH,
message: `Durable recovery-cycle outcome does not match the exact applied-fill boundary for ${record.data.marketId}`,
context: { marketId: record.data.marketId } })
  }
  const fact = Object.freeze({
    factId: record.factId,
    sequence: record.sequence,
    data: record.data,
  })
  if (record.factType === "RECOVERY_CYCLE_COMPLETED") {
    state.recoveryCycleCompletedFacts.push(fact)
    state.cycleFillIdsByMarket.set(record.data.marketId, [])
    return
  }
  state.recoveryCycleNotCompletedFacts.push(fact)
}

function mapCompletedRecoveryCycles({ cycles,
  facts }) {
  const mappedCycles = []
  for (const cycle of cycles) {
    const fact = facts.find(({ data }) =>
      data.sellOrderClientId === cycle.completedOrderClientId &&
      data.sellOrderBrokerOrderId === cycle.completedOrderBrokerOrderId &&
      data.marketId === cycle.marketId &&
      data.symbol === cycle.symbol
    )
    if (!fact) {
      throw createConservativeStrategyError({ code: CONSERVATIVE_STRATEGY_ERROR_CODES.RECOVERY_CYCLE_COMPLETION_FACT_MISSING,
message: `Canonical recovery-cycle projection has no matching durable completion fact for ${cycle.symbol}`,
context: { symbol: cycle.symbol,
marketId: cycle.marketId } })
    }
    mappedCycles.push(Object.freeze({
      ...cycle,
      cycleId: fact.data.cycleId,
      appliedFillIds: Object.freeze([...fact.data.appliedFillIds]),
      buyCost: fact.data.buyCost,
      spent: fact.data.spent,
      netSellProceeds: fact.data.netSellProceeds,
      realizedNetProfit: fact.data.realizedNetProfit,
      minProfit: fact.data.minProfit,
      activeQuantity: fact.data.activeQuantity,
      keepQuantity: fact.data.keepQuantity,
      freeQuantity: fact.data.freeQuantity,
      inventoryDisposition: fact.data.inventoryDisposition,
      sellOrderClientId: fact.data.sellOrderClientId,
      sellOrderBrokerOrderId: fact.data.sellOrderBrokerOrderId,
      factId: fact.factId,
      // Keep the synthetic replay sequence in the same ordering domain as
      // projected fills. The durable stream sequence is separate metadata.
      durableSequence: requireSafeSequence({ sequence: fact.sequence,
factId: fact.factId }),
    }))
  }
  if (mappedCycles.length !== facts.length) {
    throw createConservativeStrategyError({ code: CONSERVATIVE_STRATEGY_ERROR_CODES.RECOVERY_CYCLE_COMPLETION_FACTS_NOT_ONE_TO_ONE,
message: "Durable recovery-cycle completion facts do not map one-to-one to canonical completed cycles" })
  }
  return Object.freeze(mappedCycles)
}

function mapRecoveryCycleEvaluations({ evaluations,
  facts }) {
  const mappedEvaluations = []
  for (const evaluation of evaluations) {
    const fact = facts.find(({ data }) =>
      data.sellOrderClientId === evaluation.sellOrderClientId &&
      data.sellOrderBrokerOrderId === evaluation.sellOrderBrokerOrderId &&
      data.marketId === evaluation.marketId &&
      data.symbol === evaluation.symbol &&
      data.outcome === evaluation.outcome &&
      data.reason === evaluation.reason
    )
    if (!fact) {
      throw createConservativeStrategyError({ code: CONSERVATIVE_STRATEGY_ERROR_CODES.RECOVERY_CYCLE_NOT_COMPLETED_FACT_MISSING,
message: `Canonical recovery-cycle evaluation has no matching durable NOT_COMPLETED fact for ${evaluation.symbol}`,
context: { symbol: evaluation.symbol,
marketId: evaluation.marketId } })
    }
    mappedEvaluations.push(Object.freeze({
      ...evaluation,
      evaluationId: fact.data.evaluationId,
      appliedFillIds: Object.freeze([...fact.data.appliedFillIds]),
      buyCost: fact.data.buyCost,
      spent: fact.data.spent,
      netSellProceeds: fact.data.netSellProceeds,
      realizedNetProfit: fact.data.realizedNetProfit,
      minProfit: fact.data.minProfit,
      activeQuantity: fact.data.activeQuantity,
      keepQuantity: fact.data.keepQuantity,
      sellOrderClientId: fact.data.sellOrderClientId,
      sellOrderBrokerOrderId: fact.data.sellOrderBrokerOrderId,
      factId: fact.factId,
      // Keep the synthetic replay sequence in the same ordering domain as
      // projected fills. The durable stream sequence is separate metadata.
      durableSequence: requireSafeSequence({ sequence: fact.sequence,
factId: fact.factId }),
    }))
  }
  if (mappedEvaluations.length !== facts.length) {
    throw createConservativeStrategyError({ code: CONSERVATIVE_STRATEGY_ERROR_CODES.RECOVERY_CYCLE_NOT_COMPLETED_FACTS_NOT_ONE_TO_ONE,
message: "Durable recovery-cycle NOT_COMPLETED facts do not map one-to-one to canonical evaluations" })
  }
  return Object.freeze(mappedEvaluations)
}

function mapRecoveryCycleCompletedFact({ data }) {
  return [{
    name: "recovery.cycle_completed",
    data: {
      symbol: data.symbol,
      marketId: data.marketId,
      freeQuantity: data.freeQuantity,
      keepQuantity: data.keepQuantity,
      minProfit: data.minProfit,
      realizedNetProfit: data.realizedNetProfit,
      sellOrderClientId: data.sellOrderClientId,
      sellOrderBrokerOrderId: data.sellOrderBrokerOrderId,
      ...(data.inventoryDisposition == null ? {} : { dust: data.inventoryDisposition }),
    },
  }]
}

function mapRecoveryCycleNotCompletedFact({ data }) {
  return [{
    name: "recovery.cycle_not_completed",
    data: {
      symbol: data.symbol,
      marketId: data.marketId,
      sellOrderClientId: data.sellOrderClientId,
      sellOrderBrokerOrderId: data.sellOrderBrokerOrderId,
      outcome: data.outcome,
      reason: data.reason,
      realizedNetProfit: data.realizedNetProfit,
      activeQuantity: data.activeQuantity,
      keepQuantity: data.keepQuantity,
      minProfit: data.minProfit,
    },
  }]
}

export function createConservativeOperationalStateProjector() {
  return Object.freeze({
    strategyId: StrategyId.COIN_GRABBER,
    createState() {
      return {
        cycleFillIdsByMarket: new Map(),
        recoveryCycleCompletedFacts: [],
        recoveryCycleNotCompletedFacts: [],
      }
    },
    mapFact({ record } = {}) {
      if (record.factType === "RECOVERY_CYCLE_COMPLETED") {
        return mapRecoveryCycleCompletedFact({ data: record.data })
      }
      if (record.factType === "RECOVERY_CYCLE_NOT_COMPLETED") {
        return mapRecoveryCycleNotCompletedFact({ data: record.data })
      }
      return []
    },
    supportsFactType(factType) {
      return factType === "RECOVERY_CYCLE_COMPLETED" ||
        factType === "RECOVERY_CYCLE_NOT_COMPLETED"
    },
    projectRecord({ record,
      projectionState,
      strategyState } = {}) {
      if (this.supportsFactType(record.factType)) {
        projectRecoveryCycleOutcome({ record,
          state: strategyState })
        return true
      }
      if (record.factType === "EXECUTION_FILL_APPLIED") {
        const intent = record.data.clientOrderId == null
          ? undefined
          : projectionState.orderIntents.get(record.data.clientOrderId)
        const owner = intent?.strategyId ?? record.data.strategyId
        if (!isConservativeStrategyId(owner)) {
          return false
        }
        projectConservativeRecoveryFillBoundary({ record,
          state: strategyState })
        return true
      }
      return false
    },
    createProjection({ projected,
      strategyState } = {}) {
      return {
        recoveryCycles: mapCompletedRecoveryCycles({
          cycles: projected.data.recoveryCycles,
          facts: strategyState.recoveryCycleCompletedFacts,
        }),
        recoveryCycleEvaluations: mapRecoveryCycleEvaluations({
          evaluations: projected.data.recoveryCycleEvaluations,
          facts: strategyState.recoveryCycleNotCompletedFacts,
        }),
      }
    },
  })
}
