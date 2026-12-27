import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { isLegacyPositionReducerOrder } from "../index.js"
import { projectHarvesterJournalRecovery as projectHarvesterJournalRecoveryWithoutPolicy } from "../../../journal/infrastructure/project-harvester-journal-recovery-with-deferrals.js"
import { createHarvesterStrategySubmissionOwnershipValidator } from "../../../../../../bootstrap/create-harvester-strategy-submission-ownership-validator.js"
import { createHarvesterJournalReplayAdapters } from "../../../shared/bootstrap/create-harvester-journal-replay-adapters.js"

const validateStrategySubmissionOwnership = createHarvesterStrategySubmissionOwnershipValidator()
const strategyReplayAdapters = createHarvesterJournalReplayAdapters()
const projectHarvesterJournalRecovery = (options = {}) =>
  projectHarvesterJournalRecoveryWithoutPolicy({
    validateStrategySubmissionOwnership,
    isStrategyManagedSellOrder: ({ order } = {}) => isLegacyPositionReducerOrder({ order }),
    strategyProjectionAdapters: strategyReplayAdapters,
    ...options,
  })

function journalRecord({ name, data, lineNumber }) {
  const id = name
  return {
    id,
    payload: {
      id,
      name,
      data,
    },
    position: {
      fileName: "session.jsonl",
      lineNumber,
    },
  }
}

function legacyPositionReducerJournalRecords() {
  const ownership = {
    purpose: "RECOVERY_BUY",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "lpr-position-1",
    cycleId: "lpr-cycle-1",
  }
  const clientOrderId = "lpr-client-1"
  const brokerOrderId = "lpr-broker-1"
  const intent = {
    clientOrderId,
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    price: "100",
    quantity: "1",
    ...ownership,
  }
  return [
    journalRecord({
      name: "order.submission_requested",
      data: {
        ...intent,
        status: "PENDING",
      },
      lineNumber: 1,
    }),
    journalRecord({
      name: "order.submitted",
      data: {
        ...intent,
        brokerOrderId,
        status: "NEW",
      },
      lineNumber: 2,
    }),
    journalRecord({
      name: "execution.fill_applied",
      data: {
        fillId: "binance:BTCUSDT:trade-rs-1",
        tradeId: "trade-rs-1",
        brokerOrderId,
        clientOrderId,
        symbol: "BTCUSDT",
        side: "BUY",
        price: "100",
        quantity: "0.4",
        quoteQuantity: "40",
        liquidityRole: "MAKER",
        commissions: [],
        commissionStatus: "COMPLETE",
        ...ownership,
      },
      lineNumber: 3,
    }),
  ]
}

test("retains LPR ownership in projected Journal orders and fills", () => {
  const result = projectHarvesterJournalRecovery({
    records: legacyPositionReducerJournalRecords(),
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.equal(result.data.orders[0].strategyId, StrategyId.LEGACY_POSITION_REDUCER)
  assert.equal(result.data.orders[0].positionId, "lpr-position-1")
  assert.equal(result.data.orders[0].cycleId, "lpr-cycle-1")
  assert.equal(result.data.orders[0].purpose, "RECOVERY_BUY")
  assert.equal(result.data.fills[0].strategyId, StrategyId.LEGACY_POSITION_REDUCER)
  assert.equal(result.data.fills[0].positionId, "lpr-position-1")
  assert.equal(result.data.fills[0].cycleId, "lpr-cycle-1")
  assert.equal(result.data.fills[0].purpose, "RECOVERY_BUY")
})
