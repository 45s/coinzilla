import assert from "node:assert/strict"
import test from "node:test"
import { Asset, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { createPositionId, Position } from "../../../../domain/portfolio/position.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { RecoveryLedger } from "../domain/recovery-ledger.js"
import {
  assertConservativeAccountingProjection,
  CONSERVATIVE_ACCOUNTING_ERROR_CODES,
} from "./update-trading-accounting.js"

const baseAsset = new Asset({
  id: "ada",
  code: "ADA",
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "ADAUSDT",
  baseAsset,
  quoteAsset,
})

function createFill({ tradeId = "trade-1", quantity = "50", quoteQuantity = "6.16" } = {}) {
  return new Fill({
    tradeId,
    brokerOrderId: `order-${tradeId}`,
    market,
    side: "BUY",
    price: new Money({
      amount: "0.1232",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: quantity,
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: quoteAsset,
    }),
    commissionStatus: "COMPLETE",
  })
}

function applyPortfolioFill({ fill, positionId } = {}) {
  return new Portfolio().applyFill({
    fill,
    positionId,
    strategyId: StrategyId.COIN_GRABBER,
  }).portfolio
}

function applyLedgerFill({ fill } = {}) {
  return RecoveryLedger.empty({ market }).applyFill({ fill }).ledger
}

test("accepts matching Conservative Position and RecoveryLedger fill identities and cost basis", () => {
  const fill = createFill()
  const portfolio = applyPortfolioFill({ fill })
  const recoveryLedger = applyLedgerFill({ fill })

  assert.doesNotThrow(() =>
    assertConservativeAccountingProjection({
    portfolio,
    recoveryLedger,
    marketId: market.id,
  }),
  )
})

test("rejects the observed ADA-sized inventory when it has no canonical fill evidence", () => {
  const position = new Position({
    positionId: createPositionId({
      marketId: market.id,
      strategyId: StrategyId.COIN_GRABBER,
    }),
    strategyId: StrategyId.COIN_GRABBER,
    market,
    baseQuantity: new Quantity({
      amount: "100",
      asset: baseAsset,
    }),
    quoteNetCashFlow: new Money({
      amount: "-12.32",
      asset: quoteAsset,
    }),
    spent: new Money({
      amount: "12.32",
      asset: quoteAsset,
    }),
  })
  const portfolio = new Portfolio({
    positions: [position],
  })

  assert.throws(
    () => assertConservativeAccountingProjection({
      portfolio,
      recoveryLedger: RecoveryLedger.empty({ market }),
      marketId: market.id,
    }),
    (error) => {
      assert.equal(error.code, CONSERVATIVE_ACCOUNTING_ERROR_CODES.FILL_IDENTITY_MISMATCH)
      assert.equal(error.context.hasUntrackedInventory, true)
      return true
    },
  )
})

test("rejects a Conservative Position when its RecoveryLedger is missing", () => {
  const portfolio = applyPortfolioFill({
    fill: createFill(),
  })

  assert.throws(
    () => assertConservativeAccountingProjection({
      portfolio,
      recoveryLedger: undefined,
      marketId: market.id,
    }),
    (error) => error.code === CONSERVATIVE_ACCOUNTING_ERROR_CODES.FILL_IDENTITY_MISMATCH,
  )
})

test("rejects mismatched canonical fill fingerprints even when fill IDs match", () => {
  const portfolioFill = createFill()
  const ledgerFill = createFill({
    quantity: "49.9",
    quoteQuantity: "6.14768",
  })
  const portfolio = applyPortfolioFill({ fill: portfolioFill })
  const recoveryLedger = applyLedgerFill({ fill: ledgerFill })

  assert.throws(
    () => assertConservativeAccountingProjection({
      portfolio,
      recoveryLedger,
      marketId: market.id,
    }),
    (error) => error.code === CONSERVATIVE_ACCOUNTING_ERROR_CODES.FILL_IDENTITY_MISMATCH,
  )
})

test("rejects a cost-basis mirror that disagrees with the authoritative Position.spent", () => {
  const fill = createFill()
  const portfolio = applyPortfolioFill({ fill })
  const ledger = applyLedgerFill({ fill })
  const recoveryLedger = new RecoveryLedger({
    market,
    buyCost: "6.15",
    appliedFillIds: ledger.appliedFillIds,
    appliedFillFingerprints: ledger.appliedFillFingerprints,
  })

  assert.throws(
    () => assertConservativeAccountingProjection({
      portfolio,
      recoveryLedger,
      marketId: market.id,
    }),
    (error) => error.code === CONSERVATIVE_ACCOUNTING_ERROR_CODES.COST_BASIS_MISMATCH,
  )
})

test("rejects multiple Conservative Positions for one market rather than selecting an arbitrary projection", () => {
  const firstFill = createFill({
    tradeId: "trade-1",
  })
  const secondFill = createFill({
    tradeId: "trade-2",
  })
  const portfolio = new Portfolio({
    positions: [
      ...applyPortfolioFill({
        fill: firstFill,
        positionId: "position-one",
      }).positions,
      ...applyPortfolioFill({
        fill: secondFill,
        positionId: "position-two",
      }).positions,
    ],
    appliedFillIds: [
      ...applyPortfolioFill({
        fill: firstFill,
        positionId: "position-one",
      }).appliedFillIds,
      ...applyPortfolioFill({
        fill: secondFill,
        positionId: "position-two",
      }).appliedFillIds,
    ],
    appliedFillFingerprints: [
      ...applyPortfolioFill({
        fill: firstFill,
        positionId: "position-one",
      }).appliedFillFingerprints,
      ...applyPortfolioFill({
        fill: secondFill,
        positionId: "position-two",
      }).appliedFillFingerprints,
    ],
  })

  assert.throws(
    () => assertConservativeAccountingProjection({
      portfolio,
      recoveryLedger: undefined,
      marketId: market.id,
    }),
    (error) => error.code === CONSERVATIVE_ACCOUNTING_ERROR_CODES.FILL_IDENTITY_MISMATCH,
  )
})

test("rejects RecoveryLedger totals that have no canonical fill evidence", () => {
  const portfolio = new Portfolio()
  const recoveryLedger = new RecoveryLedger({
    market,
    buyCost: "12.32",
    netSellProceeds: "0",
  })

  assert.throws(
    () => assertConservativeAccountingProjection({
      portfolio,
      recoveryLedger,
      marketId: market.id,
    }),
    (error) => {
      assert.equal(error.code, CONSERVATIVE_ACCOUNTING_ERROR_CODES.FILL_IDENTITY_MISMATCH)
      assert.equal(error.context.hasUntrackedRecoveryTotals, true)
      return true
    },
  )
})


function hasConservativePositionSummary(error) {
  return error.context.marketPositionSummaries.some(
    (item) => item.strategyId === StrategyId.COIN_GRABBER,
  )
}

function assertBaseInventoryMismatch(error) {
  assert.equal(error.code, CONSERVATIVE_ACCOUNTING_ERROR_CODES.BASE_QUANTITY_MISMATCH)
  assert.equal(error.context.positionTotalBaseQuantity, "50")
  assert.equal(error.context.recoveryLedgerNetBaseQuantity, "99")
  assert.ok(hasConservativePositionSummary(error))
  return true
}

test("rejects base inventory divergence even when canonical fills and cost basis match", () => {
  const fill = createFill()
  const portfolio = applyPortfolioFill({ fill })
  const matchingLedger = applyLedgerFill({ fill })
  const recoveryLedger = new RecoveryLedger({
    market,
    buyCost: matchingLedger.buyCost,
    netSellProceeds: matchingLedger.netSellProceeds,
    netBaseQuantity: "99",
    appliedFillIds: matchingLedger.appliedFillIds,
    appliedFillFingerprints: matchingLedger.appliedFillFingerprints,
  })

  assert.throws(
    () => assertConservativeAccountingProjection({
      portfolio,
      recoveryLedger,
      marketId: market.id,
    }),
    assertBaseInventoryMismatch,
  )
})

test("keeps another strategy's same-market Position outside the Conservative projection", () => {
  const conservativeFill = createFill({ tradeId: "conservative-owned-fill" })
  const portfolioWithConservativeFill = applyPortfolioFill({ fill: conservativeFill })
  const legacyFill = new Fill({
    tradeId: "legacy-owned-fill",
    brokerOrderId: "legacy-owned-order",
    market,
    side: "BUY",
    price: new Money({ amount: "0.1232",
 asset: quoteAsset }),
    quantity: new Quantity({ amount: "100",
 asset: baseAsset }),
    quoteQuantity: new Money({ amount: "12.32",
 asset: quoteAsset }),
    commissionStatus: "COMPLETE",
  })
  const { portfolio } = portfolioWithConservativeFill.applyFill({
    fill: legacyFill,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  })
  const recoveryLedger = applyLedgerFill({ fill: conservativeFill })

  assert.doesNotThrow(() =>
    assertConservativeAccountingProjection({
    portfolio,
    recoveryLedger,
    marketId: market.id,
  }),
  )
})
