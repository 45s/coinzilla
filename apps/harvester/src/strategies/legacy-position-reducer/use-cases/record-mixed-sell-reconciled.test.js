import assert from "node:assert/strict"
import test from "node:test"
import { Asset, CanonicalOrder, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { validateFactData } from "../../../operational-state/infrastructure/fact-validation.js"
import { validateFactInput } from "../../../operational-state/infrastructure/record-validation.js"
import { recordLegacyPositionReducerMixedSellReconciled } from "./record-mixed-sell-reconciled.js"
import { createHarvesterStrategyFactValidators } from "../../../bootstrap/create-harvester-strategy-fact-validators.js"

const strategyFactValidators = createHarvesterStrategyFactValidators()

const baseAsset = new Asset({
  id: "binance:ZRO",
  code: "ZRO",
})
const quoteAsset = new Asset({
  id: "binance:USDT",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "ZROUSDT",
  baseAsset,
  quoteAsset,
})

function makeOrder({ status = "FILLED", executedQuantity = "5" } = {}) {
  return new CanonicalOrder({
    clientOrderId: "lpr-sell-1",
    brokerOrderId: "broker-sell-1",
    market,
    side: "SELL",
    type: "LIMIT",
    limitPrice: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "5",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: executedQuantity,
      asset: baseAsset,
    }),
    status,
    createdAt: 1,
    acknowledgedAt: 2,
    updatedAt: 3,
    completedAt: 4,
  })
}

function makeFill({ clientOrderId = "lpr-sell-1", brokerOrderId = "broker-sell-1", tradeId = "trade-1" } = {}) {
  return new Fill({
    tradeId,
    brokerOrderId,
    clientOrderId,
    market,
    side: "SELL",
    price: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "5",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "10",
      asset: quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

const ownership = {
  strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  purpose: "RECOVERY_SELL",
  cycleId: "lpr-cycle-1",
  positionId: "lpr-position-1",
}

test("persists a durable reconciliation boundary for the exact terminal LPR SELL and fill set", async () => {
  let appended
  const result = await recordLegacyPositionReducerMixedSellReconciled({
    operationalStateStore: {
      append: async (fact) => {
        appended = fact
        return {
          ok: true,
          data: { durable: true },
        }
      },
    },
    terminalOrder: makeOrder(),
    ownership,
    canonicalFills: [makeFill()],
    accountingApplied: true,
    eligible: false,
  })

  assert.equal(result.ok, true, "A complete canonical terminal SELL must persist its reconciliation boundary.")
  assert.equal(appended.factType, "LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED", "The writer must append the canonical LPR reconciliation fact.")
  assert.match(appended.factId, /^legacy-position-reducer-mixed-sell-reconciled:/)
  assert.equal(
    validateFactInput({
      fact: appended,
      runtimeSessionId: "lpr-reconciliation-test-session",
      strategyFactValidators,
    }).factType,
    "LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED",
  )
  const historicalFact = {
    ...appended,
    factId: appended.factId.replace(
      "legacy-position-reducer-mixed-sell-reconciled:",
      "recovery-seller-mixed-sell-reconciled:",
    ),
    factType: "RECOVERY_SELLER_MIXED_SELL_RECONCILED",
  }
  assert.doesNotThrow(() => validateFactData({
    factType: historicalFact.factType,
    data: historicalFact.data,
    factId: historicalFact.factId,
    runtimeSessionId: "lpr-reconciliation-test-session",
    strategyFactValidators,
  }), "Historical RS facts remain readable at the explicit persisted-fact boundary.")
  assert.throws(
    () => validateFactInput({
      fact: historicalFact,
      runtimeSessionId: "lpr-reconciliation-test-session",
      strategyFactValidators,
    }),
    /read-only/,
    "New writes must not re-emit the historical RS fact type.",
  )
  assert.equal(appended.data.terminalStatus, "FILLED", "The fact must preserve the terminal broker order status.")
  assert.deepEqual(appended.data.appliedFillIds, [makeFill().id], "The fact must bind the exact canonical SELL fill set.")
  assert.equal(appended.data.accountingApplied, true, "The fact may only be written after both accounting projections commit.")
  assert.equal(appended.data.eligible, false, "The fact must preserve the explicit profitability eligibility result.")
})


test("persists a durable boundary for an explicitly unfilled terminal LPR SELL", async () => {
  let appended
  const result = await recordLegacyPositionReducerMixedSellReconciled({
    operationalStateStore: {
      append: async (fact) => {
        appended = fact
        return {
          ok: true,
          data: { durable: true },
        }
      },
    },
    terminalOrder: makeOrder({
      status: "CANCELED",
      executedQuantity: "0",
    }),
    ownership,
    canonicalFills: [],
    accountingApplied: false,
    eligible: false,
  })

  assert.equal(result.ok, true, "A broker-confirmed zero-fill terminal SELL must release its durable reservation.")
  assert.deepEqual(appended.data.appliedFillIds, [], "The durable boundary must preserve the empty canonical fill set.")
  assert.equal(appended.data.accountingApplied, false, "An unfilled order must not claim accounting was applied.")
  assert.equal(appended.data.terminalStatus, "CANCELED", "The durable boundary must retain the broker's terminal status.")
  assert.equal(
    validateFactInput({
      fact: appended,
      runtimeSessionId: "lpr-zero-fill-reconciliation-test-session",
      strategyFactValidators,
    }).factType,
    "LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED",
    "The exact zero-fill fact emitted by the production writer must pass the registered durable fact validator.",
  )
})

test("does not persist a terminal boundary for incomplete or foreign accounting evidence", async () => {
  let appendCount = 0
  const operationalStateStore = {
    append: async () => {
      appendCount += 1
      return {
          ok: true,
          data: { durable: true },
        }
    },
  }
  const missingFill = await recordLegacyPositionReducerMixedSellReconciled({
    operationalStateStore,
    terminalOrder: makeOrder(),
    ownership,
    canonicalFills: [],
    accountingApplied: true,
    eligible: true,
  })
  const foreignFill = await recordLegacyPositionReducerMixedSellReconciled({
    operationalStateStore,
    terminalOrder: makeOrder(),
    ownership,
    canonicalFills: [makeFill({ brokerOrderId: "foreign-broker-order" })],
    accountingApplied: true,
    eligible: true,
  })
  const uncommitted = await recordLegacyPositionReducerMixedSellReconciled({
    operationalStateStore,
    terminalOrder: makeOrder(),
    ownership,
    canonicalFills: [makeFill()],
    accountingApplied: false,
    eligible: true,
  })

  assert.equal(missingFill.ok, false, "An empty terminal fill set must not release the SELL reservation.")
  assert.equal(missingFill.errors[0].code, "RS_MIXED_SELL_RECONCILIATION_INVALID", "Missing fills must produce the stable RS reconciliation error code.")
  assert.equal(foreignFill.ok, false, "A fill owned by another broker order must not be accepted.")
  assert.equal(foreignFill.errors[0].code, "RS_MIXED_SELL_RECONCILIATION_INVALID", "Foreign fills must produce the stable RS reconciliation error code.")
  assert.equal(uncommitted.ok, false, "Accounting that did not commit must not produce a terminal fact.")
  assert.equal(uncommitted.errors[0].code, "RS_MIXED_SELL_ACCOUNTING_NOT_COMMITTED", "Uncommitted accounting must produce its distinct stable error code.")
  assert.equal(appendCount, 0, "Invalid reconciliation evidence must be rejected before any durable append.")
})


test("fails closed when the durable reconciliation append throws or is not confirmed durable", async () => {
  const appendFailure = new Error("operational state disk unavailable")
  const failedAppend = await recordLegacyPositionReducerMixedSellReconciled({
    operationalStateStore: {
      append: async () => {
        throw appendFailure
      },
    },
    terminalOrder: makeOrder(),
    ownership,
    canonicalFills: [makeFill()],
    accountingApplied: true,
    eligible: false,
  })
  assert.equal(failedAppend.ok, false)
  assert.equal(failedAppend.errors[0].code, "RS_MIXED_SELL_DURABLE_FACT_COMMIT_FAILED")
  assert.equal(failedAppend.errors[0].cause, appendFailure,
    "The original durable append failure must remain available as the accounting error cause.")

  const unconfirmedAppend = await recordLegacyPositionReducerMixedSellReconciled({
    operationalStateStore: {
      append: async () => ({
        ok: true,
        data: { durable: false },
      }),
    },
    terminalOrder: makeOrder(),
    ownership,
    canonicalFills: [makeFill()],
    accountingApplied: true,
    eligible: false,
  })
  assert.equal(unconfirmedAppend.ok, false)
  assert.equal(unconfirmedAppend.errors[0].code, "RS_MIXED_SELL_DURABLE_FACT_COMMIT_FAILED",
    "An append without durable acknowledgement must not create a terminal reconciliation boundary.")
})
