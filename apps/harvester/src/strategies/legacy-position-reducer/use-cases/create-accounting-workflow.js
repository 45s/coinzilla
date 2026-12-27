/**
 * Legacy Position Reducer accounting transaction coordinator.
 *
 * BUY-fill attribution, SELL-cycle reservation, terminal mixed-SELL allocation,
 * commission handling, and durable fact commitment share one atomic accounting
 * boundary. Splitting these steps into independent state-mutating workflows
 * would permit partial Portfolio/RecoveryLedger/reservation publication.
 * Pure allocation and validation calculations live in local helpers with
 * direct tests; state-mutating steps stay in this coordinator and preserve
 * the single account-wide serialization and commit boundary.
 */

import { randomUUID } from "node:crypto"
import { ensure, toResult } from "@coinzilla/utils"
import { Portfolio } from "../../../domain/portfolio/portfolio.js"
import { OrderRegistry } from "../../../domain/orders/order-registry.js"

import {
  createLegacyPositionMap,
  initializeLegacyPositionsTransition,
  getLegacyPositionRecord,
  createAdditionalTrackedQuoteCashFlow,
  createAdditionalTrackedBaseQuantity,
} from "../domain/legacy-accounting-state.js"
import {
  createLegacyPositionReducerExecutionCallbacks,
} from "./order-callbacks.js"
import { calculateLegacyPositionReducerBuyExecutionVwap } from "./helpers/buy-execution-calculations.js"
import { applyLegacyPositionReducerBuyFillTransition } from "./buy-fill-accounting.js"
import { createLegacyPositionReducerCycleStateApi } from "./cycle-state.js"
import { createLegacyPositionReducerSellReservationOperations } from "./sell-cycle-reservations.js"
import { createLegacyPositionReducerTransitionSnapshot } from "./transition-snapshot.js"
import { reconcileTerminalMixedSellTransition } from "./terminal-mixed-sell-accounting.js"

function createSerializedWorkflowOperation({ state, transition } = {}) {
  return (input = {}) => {
    const task = state.updateQueue.then(async () => {
      try {
        return toResult({
          data: await transition({
            state,
            ...input,
          }),
        })
      } catch (error) {
        return toResult({ error })
      }
    })
    state.updateQueue = task.then(() => undefined, () => undefined)
    return task
  }
}

function validateSharedLegacyPositionReducerWorkflowState({
  sharedState,
  initialPortfolio,
  initialOrderRegistry,
  initialLegacyPositions,
} = {}) {
  if (sharedState === undefined) {
    return
  }
  ensure.object({
    value: sharedState,
    name: "sharedState",
    errMsg: "sharedState must be an account workflow state object",
  })
  if (!(sharedState.portfolio instanceof Portfolio)) {
    throw new TypeError("sharedState.portfolio must be a Portfolio")
  }
  if (!(sharedState.orderRegistry instanceof OrderRegistry)) {
    throw new TypeError("sharedState.orderRegistry must be an OrderRegistry")
  }
  if (typeof sharedState.updateQueue?.then !== "function") {
    throw new TypeError("sharedState.updateQueue must be a Promise-like queue")
  }
  if (initialPortfolio !== undefined && initialPortfolio !== sharedState.portfolio) {
    throw new TypeError("initialPortfolio must match sharedState.portfolio")
  }
  if (initialOrderRegistry !== undefined && initialOrderRegistry !== sharedState.orderRegistry) {
    throw new TypeError("initialOrderRegistry must match sharedState.orderRegistry")
  }
  if (initialLegacyPositions.length > 0) {
    throw new TypeError("initialLegacyPositions cannot be combined with sharedState")
  }
}

function ensureLegacyPositionReducerWorkflowMaps(state) {
  const properties = [
    ["legacyPositionReducerBuyExecutionByCycle", "sharedState.legacyPositionReducerBuyExecutionByCycle must be a Map"],
    ["legacyPositionReducerSellReservations", "sharedState.legacyPositionReducerSellReservations must be a Map"],
    ["legacyPositionReducerCycleStates", "sharedState.legacyPositionReducerCycleStates must be a Map"],
    ["legacyPositionReducerCycleOutcomes", "sharedState.legacyPositionReducerCycleOutcomes must be a Map"],
  ]
  for (const [property, errorMessage] of properties) {
    if (state[property] === undefined && !Object.isFrozen(state)) {
      state[property] = new Map()
    }
    if (!(state[property] instanceof Map)) {
      throw new TypeError(errorMessage)
    }
  }
}

function validateLegacyPositionReducerWorkflowState(state) {
  if (!(state.portfolio instanceof Portfolio)) {
    throw new TypeError("initialPortfolio must be a Portfolio")
  }
  if (!(state.orderRegistry instanceof OrderRegistry)) {
    throw new TypeError("initialOrderRegistry must be an OrderRegistry")
  }
  ensureLegacyPositionReducerWorkflowMaps(state)
}

function createLegacyPositionReducerWorkflowState({
  sharedState,
  initialPortfolio,
  initialOrderRegistry,
  initialLegacyPositions,
} = {}) {
  validateSharedLegacyPositionReducerWorkflowState({
    sharedState,
    initialPortfolio,
    initialOrderRegistry,
    initialLegacyPositions,
  })
  const state = sharedState
    ? {
        get portfolio() {
          return sharedState.portfolio
        },
        set portfolio(value) {
          sharedState.portfolio = value
        },
        get orderRegistry() {
          return sharedState.orderRegistry
        },
        set orderRegistry(value) {
          sharedState.orderRegistry = value
        },
        get updateQueue() {
          return sharedState.updateQueue
        },
        set updateQueue(value) {
          sharedState.updateQueue = value
        },
        legacyPositions: createLegacyPositionMap(initialLegacyPositions),
        legacyPositionReducerBuyExecutionByCycle: sharedState.legacyPositionReducerBuyExecutionByCycle instanceof Map
          ? sharedState.legacyPositionReducerBuyExecutionByCycle
          : new Map(),
        legacyPositionReducerSellReservations: sharedState.legacyPositionReducerSellReservations instanceof Map
          ? sharedState.legacyPositionReducerSellReservations
          : new Map(),
        legacyPositionReducerCycleStates: sharedState.legacyPositionReducerCycleStates instanceof Map
          ? sharedState.legacyPositionReducerCycleStates
          : new Map(),
        legacyPositionReducerCycleOutcomes: sharedState.legacyPositionReducerCycleOutcomes instanceof Map
          ? sharedState.legacyPositionReducerCycleOutcomes
          : new Map(),
      }
    : {
        portfolio: initialPortfolio ?? new Portfolio(),
        orderRegistry: initialOrderRegistry ?? OrderRegistry.empty(),
        legacyPositions: createLegacyPositionMap(initialLegacyPositions),
        legacyPositionReducerBuyExecutionByCycle: new Map(),
        legacyPositionReducerSellReservations: new Map(),
        legacyPositionReducerCycleStates: new Map(),
        legacyPositionReducerCycleOutcomes: new Map(),
        updateQueue: Promise.resolve(),
      }
  validateLegacyPositionReducerWorkflowState(state)
  return state
}


function createRejectPendingSellSubmissionOperation({ state, reservationOperations } = {}) {
  return createSerializedWorkflowOperation({
    state,
    transition: ({ state: currentState, order, ownership }) => {
      const result = currentState.orderRegistry.removePending({
        clientOrderId: order.clientOrderId,
      })
      if (!result.removed) {
        throw new Error("Legacy Position Reducer rejected SELL submission was not a removable pending order")
      }
      const reservation = reservationOperations.releaseRejectedSellCycle({
        state: currentState,
        order,
        ownership,
      })
      currentState.orderRegistry = result.registry
      return Object.freeze({
        ...result,
        ...reservation,
        ownership,
      })
    },
  })
}

function createLegacyPositionReducerAccountingOperations({
  state,
  reservationOperations,
  onOperationalStateExecutionFill,
  onOperationalStateLegacyPositionReducerMixedSellReconciled,
} = {}) {
  return {
    applyBuyFill: createSerializedWorkflowOperation({
      state,
      transition: ({ state: currentState, fill }) => applyLegacyPositionReducerBuyFillTransition({
        state: currentState,
        fill,
        onOperationalStateExecutionFill,
      }),
    }),
    reconcileTerminalMixedSell: createSerializedWorkflowOperation({
      state,
      transition: (input) => reconcileTerminalMixedSellTransition({
        ...input,
        onOperationalStateLegacyPositionReducerMixedSellReconciled,
      }),
    }),
    reconcileTerminalMixedSellFromCanonicalOrder: createSerializedWorkflowOperation({
      state,
      transition: ({ state: currentState, order, canonicalFills, replacementAuthorized = false }) => {
        const reconciliationInput = reservationOperations.createTerminalMixedSellReconciliationInput({
          order,
          canonicalFills,
        })
        return reconcileTerminalMixedSellTransition({
          state: currentState,
          terminalOrder: order,
          canonicalFills,
          ...reconciliationInput,
          replacementAuthorized,
          onOperationalStateLegacyPositionReducerMixedSellReconciled,
        })
      },
    }),
    reserveSellCycle: createSerializedWorkflowOperation({
      state,
      transition: (input) => reservationOperations.reserveSellCycle(input),
    }),
    rejectPendingSellSubmission: createRejectPendingSellSubmissionOperation({
      state,
      reservationOperations,
    }),
    initializeLegacyPositions: createSerializedWorkflowOperation({
      state,
      transition: initializeLegacyPositionsTransition,
    }),
  }
}
function createLegacyPositionReducerAccountingWorkflowApi({
  state,
  operations,
  createCycleId,
  cycleStateApi,
  reservationOperations,
} = {}) {
  return Object.freeze({
    ...operations,
    ...cycleStateApi,
    getTransitionSnapshot: (input = {}) =>
      createLegacyPositionReducerTransitionSnapshot({
        state,
        createCycleId,
        reservationOperations,
        ...input,
      }),
    getExecutionCallbacks: () => createLegacyPositionReducerExecutionCallbacks({
      state,
      rejectPendingSellSubmission: operations.rejectPendingSellSubmission,
    }),
    getBuyExecutionQuantity: ({ cycleId } = {}) =>
      state.legacyPositionReducerBuyExecutionByCycle.get(cycleId)?.quantity,
    getBuyExecutionVwap: ({ cycleId } = {}) =>
      calculateLegacyPositionReducerBuyExecutionVwap({
        execution: state.legacyPositionReducerBuyExecutionByCycle.get(cycleId),
      }),
    getBuyExecutionState: ({ cycleId } = {}) => {
      const execution = state.legacyPositionReducerBuyExecutionByCycle.get(cycleId)
      return execution
        ? Object.freeze({
            ...execution,
            vwap: calculateLegacyPositionReducerBuyExecutionVwap({ execution }),
          })
        : undefined
    },
    getPortfolio: () => state.portfolio,
    getOrderRegistry: () => state.orderRegistry,
    getActiveOrders: () => state.orderRegistry.getActiveOrders(),
    ...reservationOperations.createSellReservationApi(),
    getLegacyPosition: ({ marketId } = {}) => getLegacyPositionRecord({
      state,
      marketId,
    }).position,
    getLegacyAccounting: ({ marketId } = {}) => getLegacyPositionRecord({
      state,
      marketId,
    }).accounting,
    getAdditionalTrackedBaseQuantity: ({ balances, portfolio = state.portfolio } = {}) =>
      createAdditionalTrackedBaseQuantity({
        state,
        balances,
        portfolio,
      }),
    getAdditionalTrackedQuoteCashFlow: () => createAdditionalTrackedQuoteCashFlow({
      legacyPositions: state.legacyPositions,
    }),
  })
}
/**
 * Compose the LPR accounting modules over the shared account state.
 * The account-wide queue remains the sole serialization and publication boundary.
 *
 * @param {object} options - Domain entities, durable-fact ports, and account-level accounting dependencies.
 * @returns {object} Serialized LPR accounting and account-snapshot provider operations.
 */
export function createLegacyPositionReducerAccountingWorkflow({
  initialPortfolio,
  initialOrderRegistry,
  initialLegacyPositions = [],
  onOperationalStateExecutionFill,
  onOperationalStateLegacyPositionReducerMixedSellReconciled,
  sharedState,
  createCycleId = randomUUID,
} = {}) {
  const durableMixedSellReconciliation = onOperationalStateLegacyPositionReducerMixedSellReconciled
  ensure.function({
    value: createCycleId,
    name: "createCycleId",
  })
  if (onOperationalStateExecutionFill !== undefined) {
    ensure.function({
      value: onOperationalStateExecutionFill,
      name: "onOperationalStateExecutionFill",
    })
  }
  if (durableMixedSellReconciliation !== undefined) {
    ensure.function({
      value: durableMixedSellReconciliation,
      name: "onOperationalStateLegacyPositionReducerMixedSellReconciled",
    })
  }
  const state = createLegacyPositionReducerWorkflowState({
    sharedState,
    initialPortfolio,
    initialOrderRegistry,
    initialLegacyPositions,
  })
  const reservationOperations = createLegacyPositionReducerSellReservationOperations({ state })
  const cycleStateApi = createLegacyPositionReducerCycleStateApi({
    state,
    createCycleId,
  })
  const operations = createLegacyPositionReducerAccountingOperations({
    state,
    reservationOperations,
    onOperationalStateExecutionFill,
    onOperationalStateLegacyPositionReducerMixedSellReconciled: durableMixedSellReconciliation,
  })
  return createLegacyPositionReducerAccountingWorkflowApi({
    state,
    operations,
    createCycleId,
    cycleStateApi,
    reservationOperations,
  })
}
