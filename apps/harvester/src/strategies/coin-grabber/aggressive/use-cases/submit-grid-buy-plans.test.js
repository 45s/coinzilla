import assert from "node:assert/strict"
import test from "node:test"
import {
  captureAggressiveGridAnchor,
  createAggressiveGridRuntimeState,
  reconcileAggressiveGridRuntimeState,
} from "../domain/grid-runtime-state.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { submitAggressiveGridBuyPlans } from "./submit-grid-buy-plans.js"

function createGridState() {
  const initialState = createAggressiveGridRuntimeState({
    gridDepth: 3,
  })
  const reconciledState = reconcileAggressiveGridRuntimeState({
    state: initialState,
    snapshot: {
      complete: true,
      buyReservations: [],
      activeLots: [],
    },
  })
  return captureAggressiveGridAnchor({
    state: reconciledState,
    gridAnchorPrice: "100",
  })
}

function createSubmissionFixture({
  submissionResult,
  isCurrentProcessClientOrderId = () => true,
  getOrder = () => undefined,
} = {}) {
  let gridState = createGridState()
  const submittedDecisions = []
  const dependencies = {
    transitionAggressiveGridState: async ({ transition }) => {
      gridState = transition(gridState)
      return gridState
    },
    state: {
      registry: {
        getOrder,
      },
    },
    submit: async ({ decision }) => {
      submittedDecisions.push(decision)
      return typeof submissionResult === "function"
        ? submissionResult(decision)
        : submissionResult
    },
  }
  dependencies.submit.isCurrentProcessClientOrderId = isCurrentProcessClientOrderId
  return {
    dependencies,
    submittedDecisions,
    getGridState: () => gridState,
  }
}

function createDecision({ blockers = [] } = {}) {
  return {
    action: "NO_ACTION",
    blockers,
    buyPlans: [{
      level: 1,
      price: "99",
      quantity: "1",
      quoteFeeRate: "0.001",
      quoteCommitment: "99.099",
    }],
  }
}

const context = {
  marketId: "binance:DOGEUSDT",
  pairConfig: {
    gridDepth: 3,
  },
  marketMetadata: {
    market: {
      id: "binance:DOGEUSDT",
      symbol: "DOGEUSDT",
    },
  },
}

test("submits a reserved GC grid BUY and records the canonical broker order ID", async () => {
  const fixture = createSubmissionFixture({
    submissionResult: (decision) => ({
      ok: true,
      data: {
        submittedOrders: decision.actions.map((action) => ({
          clientOrderId: action.clientOrderId,
          brokerOrderId: "broker-buy-1",
        })),
      },
    }),
  })

  const result = await submitAggressiveGridBuyPlans({
    ...context,
    dependencies: fixture.dependencies,
    decision: createDecision(),
  })

  assert.equal(result.ok, true)
  assert.equal(fixture.submittedDecisions.length, 1)
  const [action] = fixture.submittedDecisions[0].actions
  assert.equal(action.side, "BUY")
  assert.equal(action.type, "LIMIT")
  assert.equal(action.quoteFeeRate, "0.001")
  assert.equal(action.strategyId, StrategyId.COIN_GRABBER_AGGRESSIVE)
  assert.equal(action.positionId, `${StrategyId.COIN_GRABBER_AGGRESSIVE}:binance:DOGEUSDT`)
  assert.equal(action.purpose, "GRID_BUY")
  assert.match(action.clientOrderId, /^[0-9a-f]{32}$/)
  assert.equal(fixture.getGridState().buyReservations.length, 1)
  assert.equal(fixture.getGridState().buyReservations[0].reservationId, action.clientOrderId)
  assert.equal(fixture.getGridState().buyReservations[0].status, "SUBMITTED")
  assert.equal(fixture.getGridState().buyReservations[0].brokerOrderId, "broker-buy-1")
  assert.equal(result.data.decision.action, "BUY")
})

test("releases a reserved GC grid BUY when the shared executor confirms deferral", async () => {
  const fixture = createSubmissionFixture({
    submissionResult: {
      ok: true,
      data: {
        deferred: true,
        submittedOrders: [],
      },
    },
  })

  const result = await submitAggressiveGridBuyPlans({
    ...context,
    dependencies: fixture.dependencies,
    decision: createDecision(),
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.deferred, true)
  assert.equal(fixture.getGridState().buyReservations.length, 0)
  assert.ok(result.data.decision.blockers.includes("AGGRESSIVE_GRID_BUY_SUBMISSION_DEFERRED"))
  assert.match(result.data.decision.reason, /^REASON: /)
})

test("retains the GC grid BUY reservation when broker submission outcome is unknown", async () => {
  const fixture = createSubmissionFixture({
    submissionResult: {
      ok: false,
      errors: [new Error("Broker request outcome is unknown.")],
    },
    isCurrentProcessClientOrderId: () => true,
  })

  const result = await submitAggressiveGridBuyPlans({
    ...context,
    dependencies: fixture.dependencies,
    decision: createDecision(),
  })

  assert.equal(result.ok, false)
  assert.equal(fixture.getGridState().buyReservations.length, 1)
  assert.equal(fixture.getGridState().buyReservations[0].status, "RESERVED")
})

test("releases the GC grid BUY reservation when failure is proven to be before submission", async () => {
  const fixture = createSubmissionFixture({
    submissionResult: {
      ok: false,
      errors: [new Error("Order validation failed before submission.")],
    },
    isCurrentProcessClientOrderId: () => false,
  })

  const result = await submitAggressiveGridBuyPlans({
    ...context,
    dependencies: fixture.dependencies,
    decision: createDecision(),
  })

  assert.equal(result.ok, false)
  assert.equal(fixture.getGridState().buyReservations.length, 0)
})

test("does not reserve or submit GC grid BUY plans when another blocker exists", async () => {
  const fixture = createSubmissionFixture({
    submissionResult: {
      ok: true,
      data: {
        submittedOrders: [],
      },
    },
  })

  const decision = createDecision({
    blockers: ["AGGRESSIVE_RECOVERY_ACTIVE"],
  })
  const result = await submitAggressiveGridBuyPlans({
    ...context,
    dependencies: fixture.dependencies,
    decision,
  })

  assert.equal(result.ok, true)
  assert.equal(fixture.submittedDecisions.length, 0)
  assert.equal(fixture.getGridState().buyReservations.length, 0)
  assert.equal(result.data.decision, decision)
})


test("fails closed when a submitted GC BUY acknowledgement has no canonical brokerOrderId", async () => {
  const fixture = createSubmissionFixture({
    submissionResult: (decision) => ({
      ok: true,
      data: {
        submittedOrders: decision.actions.map((action) => ({
          clientOrderId: action.clientOrderId,
        })),
      },
    }),
  })

  const result = await submitAggressiveGridBuyPlans({
    ...context,
    dependencies: fixture.dependencies,
    decision: createDecision(),
  })

  assert.equal(result.ok, false)
  assert.equal(fixture.getGridState().buyReservations.length, 1)
  assert.equal(fixture.getGridState().buyReservations[0].status, "RESERVED")
})

test("does not reserve or submit when the GC decision has no BUY plans", async () => {
  const fixture = createSubmissionFixture({
    submissionResult: {
      ok: true,
      data: {
        submittedOrders: [],
      },
    },
  })

  const result = await submitAggressiveGridBuyPlans({
    ...context,
    dependencies: fixture.dependencies,
    decision: {
      ...createDecision(),
      buyPlans: [],
    },
  })

  assert.equal(result.ok, true)
  assert.equal(fixture.submittedDecisions.length, 0)
  assert.equal(fixture.getGridState().buyReservations.length, 0)
})

test("does not reserve when the GC BUY submission dependencies are unavailable", async () => {
  const result = await submitAggressiveGridBuyPlans({
    ...context,
    dependencies: {},
    decision: createDecision(),
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].message, "REASON: Aggressive grid BUY execution dependencies are unavailable; no order was submitted.")
})

test("retains the reservation and pauses the market if acknowledgement state cannot be reconciled", async () => {
  const fixture = createSubmissionFixture({
    submissionResult: (decision) => ({
      ok: true,
      data: {
        submittedOrders: decision.actions.map((action) => ({
          clientOrderId: action.clientOrderId,
          brokerOrderId: "broker-buy-1",
        })),
      },
    }),
  })
  const transition = fixture.dependencies.transitionAggressiveGridState
  let transitionCount = 0
  fixture.dependencies.transitionAggressiveGridState = async (input) => {
    transitionCount += 1
    if (transitionCount === 2) {
      throw new Error("Grid acknowledgement transition failed.")
    }
    return transition(input)
  }
  const pauses = []
  fixture.dependencies.pause = async (input) => pauses.push(input)

  const result = await submitAggressiveGridBuyPlans({
    ...context,
    dependencies: fixture.dependencies,
    decision: createDecision(),
  })

  assert.equal(result.ok, false)
  assert.equal(fixture.getGridState().buyReservations.length, 1)
  assert.equal(fixture.getGridState().buyReservations[0].status, "RESERVED")
  assert.equal(pauses.length, 1)
  assert.equal(pauses[0].symbol, "DOGEUSDT")
  assert.equal(pauses[0].reason, "AGGRESSIVE_GRID_BUY_ACKNOWLEDGEMENT_RECONCILIATION_FAILED")
  assert.match(pauses[0].explanation, /^REASON: /)
})

test("retains a reservation when the submitter throws after its clientOrderId is marked in-process", async () => {
  const fixture = createSubmissionFixture({
    submissionResult: {
      ok: false,
      errors: [new Error("unused")],
    },
    isCurrentProcessClientOrderId: () => true,
  })
  fixture.dependencies.submit = async () => {
    throw new Error("Broker submission outcome is unknown.")
  }
  fixture.dependencies.submit.isCurrentProcessClientOrderId = () => true

  const result = await submitAggressiveGridBuyPlans({
    ...context,
    dependencies: fixture.dependencies,
    decision: createDecision(),
  })

  assert.equal(result.ok, false)
  assert.equal(fixture.getGridState().buyReservations.length, 1)
  assert.equal(fixture.getGridState().buyReservations[0].status, "RESERVED")
})

