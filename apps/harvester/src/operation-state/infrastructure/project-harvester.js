import { toResult } from "@coinzilla/utils"
import { createOperationalStateIntegrityError } from "./operational-state-integrity-error.js"
import { projectHarvesterJournalRecovery } from "../../journal/application/index.js"
import {
  createOperationalProjectionState,
  processOperationalStateRecord,
} from "./project-harvester-facts.js"
import { createSyntheticJournalRecords } from "./project-harvester-session-records.js"

function createOperationalProjectionResult({ projected,
  state,
  strategyProjectors = [] }) {
  const strategyProjection = {}
  for (const projector of strategyProjectors) {
    const strategyState = state.strategyStates.get(projector.strategyId)
    const projectedData = projector.createProjection?.({
      projected,
      strategyState,
    }) ?? {}
    for (const [key, value] of Object.entries(projectedData)) {
      if (Object.hasOwn(strategyProjection, key)) {
        throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_PROJECTION_FIELD_CONFLICT",
message: `Multiple strategy projectors attempted to publish projection field: ${key}`,
context: { field: key } })
      }
      strategyProjection[key] = value
    }
  }
  const stickySafetyBlockers = Object.freeze([...state.activeBlockers.values()].map((blocker) =>
    Object.freeze({
      ...blocker,
      scope: blocker.scope,
    })
  ))
  const pausedMarkets = Object.freeze([...state.strategyPauses].map(([symbol, pause]) =>
    Object.freeze({
      symbol,
      reason: pause.reason,
    })
  ))
  return toResult({
    data: Object.freeze({
      ...projected.data,
      ...strategyProjection,
      orderSubmissionOutcomes: Object.freeze(state.orderSubmissionOutcomes),
      orderCancellationOutcomes: Object.freeze(state.orderCancellationOutcomes),
      source: "DURABLE_FACTS",
      candidateOnly: true,
      restorationEnabled: false,
      requiresExchangeReconciliation: true,
      historyCoverageComplete: false,
      marketHistoryCoverage: Object.freeze(state.marketHistoryCoverage),
      pausedMarkets,
      stickySafetyBlockers,
      sessions: projected.data.sessions,
    }),
  })
}





/**
 * Project the application-owned durable stream into the existing canonical
 * recovery reducer. The Journal is not read or trusted here: this adapter
 * translates verified Operational State Store records into the reducer's domain-event vocabulary.
 *
 * This is a candidate projection only. It never performs broker reads, mutates
 * orders, or opens the trading-readiness gate. Exchange and history completeness
 * remain mandatory independent reconciliation steps.
 *
 * @param {object} options
 * @param {object[]} options.records Verified, globally ordered Operational State Store record records.
 * @returns {object} Candidate recovery projection.
 */
export function projectHarvesterOperationalState({ records,
  strategyProjectors = [],
  validateStrategySubmissionOwnership,
  strategyReplayAdapters } = {}) {
  try {
    if (!Array.isArray(records)) {
      throw new TypeError("Operational State Store projection requires a verified records array")
    }
    const strategyIds = strategyProjectors.map((projector) => projector.strategyId)
    if (strategyIds.some((strategyId) => typeof strategyId !== "string" || !strategyId.trim()) ||
        new Set(strategyIds).size !== strategyIds.length ||
        strategyProjectors.some((projector) => typeof projector.createState !== "function")) {
      throw new TypeError("Operational State Store projection requires unique strategy-owned projector contracts")
    }
    const state = createOperationalProjectionState({ strategyProjectors })
    for (const [index, rawRecord] of records.entries()) {
      processOperationalStateRecord({ rawRecord,
index,
state,
strategyProjectors })
    }
    const syntheticRecords = createSyntheticJournalRecords({ state,
strategyProjectors })
    const projected = projectHarvesterJournalRecovery({
      records: syntheticRecords,
      validateStrategySubmissionOwnership,
      isStrategyManagedSellOrder: strategyReplayAdapters?.isStrategyManagedSellOrder,
      strategyProjectionAdapters: strategyReplayAdapters,
    })
    if (projected?.ok !== true) {
      return projected
    }
    return createOperationalProjectionResult({ projected,
state,
strategyProjectors })
  } catch (error) {
    return toResult({ error })
  }
}
