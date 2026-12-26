import assert from "node:assert/strict"
import { it } from "node:test"
import { Asset, Commission, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import {
  DECIMAL_ROUNDING_MODES,
  divideDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import { calculateMarketLedger } from "./calculate-market-ledger.js"

const baseAsset = new Asset({
  id: "asset:DOGE",
  code: "DOGE",
})
const quoteAsset = new Asset({
  id: "asset:USDT",
  code: "USDT",
})
const thirdAsset = new Asset({
  id: "asset:BNB",
  code: "BNB",
})
const market = new Market({
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset,
  quoteAsset,
})

function makeFill({
  tradeId,
  side = "BUY",
  quantity,
  quoteQuantity,
  commissions = [],
  accountId = "account-testnet",
  providerType = "binance",
  executedAt,
} = {}) {
  const price = divideDecimal({
    left: quoteQuantity,
    right: quantity,
    scale: 8,
    rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
  })
  return new Fill({
    tradeId,
    brokerOrderId: `order-${tradeId}`,
    providerInstanceId: "binance-primary",
    providerType,
    accountId,
    market,
    side,
    price: new Money({
      amount: price,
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
    executedAt: executedAt ?? Number(tradeId.replace("trade-", "")),
    commissions,
    commissionStatus: "COMPLETE",
  })
}

function makeCommission({ amount, asset, quoteValueAmount }) {
  return new Commission({
    amount: new Money({
      amount,
      asset,
    }),
    ...(quoteValueAmount === undefined ? {} : {
      quoteValue: new Money({
        amount: quoteValueAmount,
        asset: quoteAsset,
      }),
    }),
  })
}

function calculateOverSell() {
  return calculateMarketLedger({
    market,
    fills: [
      makeFill({
        tradeId: "trade-1",
        quantity: "2",
        quoteQuantity: "20",
      }),
      makeFill({
        tradeId: "trade-2",
        side: "SELL",
        quantity: "3",
        quoteQuantity: "36",
      }),
    ],
  })
}

function calculateUnknownCommission() {
  const fill = new Fill({
    tradeId: "trade-1",
    brokerOrderId: "order-1",
    providerInstanceId: "binance-primary",
    providerType: "binance",
    accountId: "account-testnet",
    market,
    side: "BUY",
    price: new Money({
      amount: "10",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "1",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "10",
      asset: quoteAsset,
    }),
    executedAt: 1,
    commissionStatus: "UNKNOWN",
  })
  return calculateMarketLedger({
    market,
    fills: [fill],
  })
}

  function calculateMixedAccountScope() {
  return calculateMarketLedger({
    market,
    fills: [
      makeFill({
        tradeId: "trade-1",
        quantity: "1",
        quoteQuantity: "10",
        accountId: "account-one",
      }),
      makeFill({
        tradeId: "trade-2",
        quantity: "1",
        quoteQuantity: "10",
        accountId: "account-two",
      }),
    ],
  })
}

function calculateDuplicateExecution() {
  const execution = makeFill({
    tradeId: "trade-1",
    quantity: "1",
    quoteQuantity: "10",
  })
  return calculateMarketLedger({
    market,
    fills: [execution, execution],
  })
}

it("calculates weighted-average cost, realized profit and remaining inventory across multiple buys and a partial sell", () => {
    const summary = calculateMarketLedger({
      market,
      fills: [
        makeFill({
          tradeId: "trade-1",
          quantity: "10",
          quoteQuantity: "100",
        }),
        makeFill({
          tradeId: "trade-2",
          quantity: "10",
          quoteQuantity: "200",
        }),
        makeFill({
          tradeId: "trade-3",
          side: "SELL",
          quantity: "5",
          quoteQuantity: "100",
        }),
      ],
    })

    assert.deepEqual(summary, {
      marketId: market.id,
      totalBoughtQuantity: "20",
      totalBoughtValue: "300",
      averageBuyPrice: "15",
      totalSoldQuantity: "5",
      totalSoldValue: "100",
      averageSellPrice: "20",
      realizedProfitLoss: "25",
      remainingQuantity: "15",
      remainingCostBasis: "225",
      averageEntryPrice: "15",
      hasActivePosition: true,
      feesByAsset: [],
    }, "Weighted-average accounting must allocate 75 quote cost to the five-unit SELL and retain 225 quote cost for fifteen units.")
  })

  it("includes base and quote commissions in inventory and realized profit calculations without floating-point arithmetic", () => {
    const summary = calculateMarketLedger({
      market,
      fills: [
        makeFill({
          tradeId: "trade-1",
          quantity: "10",
          quoteQuantity: "100",
          commissions: [
            makeCommission({
              amount: "1",
              asset: baseAsset,
            }),
            makeCommission({
              amount: "1",
              asset: quoteAsset,
            }),
          ],
        }),
        makeFill({
          tradeId: "trade-2",
          side: "SELL",
          quantity: "4",
          quoteQuantity: "60",
          commissions: [
            makeCommission({
              amount: "1",
              asset: baseAsset,
            }),
            makeCommission({
              amount: "2",
              asset: quoteAsset,
            }),
          ],
        }),
      ],
    })
    const allocatedCost = divideDecimal({
      left: "505",
      right: "9",
      scale: 36,
      rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
    })
    const expectedRemainingCost = divideDecimal({
      left: "404",
      right: "9",
      scale: 36,
      rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
    })
    const expectedProfit = subtractDecimal({
      left: "58",
      right: allocatedCost,
    })

    assert.equal(summary.totalBoughtQuantity, "10", "Gross BUY execution quantity must remain visible in history totals.")
    assert.equal(summary.totalBoughtValue, "100", "BUY execution value must preserve the broker-reported gross quote quantity.")
    assert.equal(summary.remainingQuantity, "4", "BUY and SELL base fees must both change held inventory.")
    assert.equal(summary.remainingCostBasis, expectedRemainingCost, "Remaining cost basis must use exact weighted-average allocation.")
    assert.equal(summary.realizedProfitLoss, expectedProfit, "Realized P/L must include quote fees and all base units debited by the SELL.")
  })

  it("keeps a fully closed market in history but marks it as having no active position", () => {
    const summary = calculateMarketLedger({
      market,
      fills: [
        makeFill({
          tradeId: "trade-1",
          quantity: "2",
          quoteQuantity: "20",
        }),
        makeFill({
          tradeId: "trade-2",
          side: "SELL",
          quantity: "2",
          quoteQuantity: "24",
        }),
      ],
    })

    assert.equal(summary.remainingQuantity, "0", "A fully closed market must have zero remaining inventory.")
    assert.equal(summary.remainingCostBasis, "0", "A fully closed market must release its complete cost basis.")
    assert.equal(summary.realizedProfitLoss, "4", "A fully closed market must retain realized profit in its historical summary.")
    assert.equal(summary.hasActivePosition, false, "A fully closed market must not appear in active positions.")
  })

  it("rejects a SELL that exceeds known inventory instead of creating a negative position", () => {
    assert.throws(
      calculateOverSell,
      /exceeds remaining inventory/,
      "A market ledger must fail closed when confirmed SELL executions exceed available inventory.",
    )
  })

  it("rejects unknown commission status rather than treating unavailable fees as zero", () => {
    assert.throws(
      calculateUnknownCommission,
      /complete commission data/,
      "Unavailable commission data must not silently produce a zero-fee accounting result.",
    )
  })

it("uses verified quote valuations for third-asset commissions", () => {
  const summary = calculateMarketLedger({
    market,
    fills: [
      makeFill({
        tradeId: "trade-1",
        quantity: "1",
        quoteQuantity: "10",
        commissions: [makeCommission({
          amount: "0.1",
          asset: thirdAsset,
          quoteValueAmount: "2",
        })],
      }),
      makeFill({
        tradeId: "trade-2",
        side: "SELL",
        quantity: "1",
        quoteQuantity: "15",
      }),
    ],
  })

  assert.equal(summary.realizedProfitLoss, "3", "A third-asset fee must increase acquisition cost by its verified quote valuation.")
  assert.equal(summary.remainingQuantity, "0", "A fully sold position must not retain inventory after third-asset fee accounting.")
})

it("preserves very small decimal quantities and quote values exactly", () => {
  const summary = calculateMarketLedger({
    market,
    fills: [
      makeFill({
        tradeId: "trade-1",
        quantity: "0.00000003",
        quoteQuantity: "0.00000009",
      }),
      makeFill({
        tradeId: "trade-2",
        side: "SELL",
        quantity: "0.00000001",
        quoteQuantity: "0.00000005",
      }),
    ],
  })

  assert.equal(summary.realizedProfitLoss, "0.00000002", "Small execution values must not be rounded through binary floating-point arithmetic.")
  assert.equal(summary.remainingQuantity, "0.00000002", "Exact partial fills must retain the correct residual base quantity.")
  assert.equal(summary.remainingCostBasis, "0.00000006", "Exact weighted-average cost allocation must preserve the remaining quote cost.")
})

it("rejects executions from different accounts in one market projection", () => {
  assert.throws(
    calculateMixedAccountScope,
    /one provider instance and account/,
    "A market projection must never combine executions from separate broker accounts.",
  )
})

it("rejects duplicate canonical execution identities instead of double counting them", () => {
  assert.throws(
    calculateDuplicateExecution,
    /duplicate execution identity/,
    "A repeated broker execution must not be counted twice in a market projection.",
  )
})


it("orders same-timestamp Binance executions by numeric trade ID rather than lexical fill ID", () => {
  const summary = calculateMarketLedger({
    market,
    fills: [
      makeFill({
        tradeId: "9",
        quantity: "1",
        quoteQuantity: "10",
        executedAt: 100,
      }),
      makeFill({
        tradeId: "10",
        side: "SELL",
        quantity: "1",
        quoteQuantity: "12",
        executedAt: 100,
      }),
    ],
  })

  assert.equal(summary.remainingQuantity, "0", "A same-millisecond BUY trade 9 must precede SELL trade 10 according to Binance's numeric execution sequence.")
  assert.equal(summary.realizedProfitLoss, "2", "Same-timestamp numeric execution ordering must preserve the valid realized profit.")
})

it("rejects a same-timestamp SELL whose numeric Binance trade ID precedes the BUY", () => {
  assert.throws(
    () => calculateMarketLedger({
      market,
      fills: [
        makeFill({
          tradeId: "10",
          quantity: "1",
          quoteQuantity: "10",
          executedAt: 100,
        }),
        makeFill({
          tradeId: "9",
          side: "SELL",
          quantity: "1",
          quoteQuantity: "12",
          executedAt: 100,
        }),
      ],
    }),
    /exceeds remaining inventory/,
    "A lexically later BUY must not be moved ahead of an earlier numeric SELL when both share the same exchange millisecond.",
  )
})


function calculateFeeTotals() {
  return calculateMarketLedger({
    market,
    fills: [
      makeFill({
        tradeId: "trade-1",
        quantity: "10",
        quoteQuantity: "100",
        commissions: [
          makeCommission({
            amount: "0.25",
            asset: baseAsset,
          }),
          makeCommission({
            amount: "0.5",
            asset: quoteAsset,
          }),
          makeCommission({
            amount: "0.1",
            asset: thirdAsset,
            quoteValueAmount: "2",
          }),
        ],
      }),
      makeFill({
        tradeId: "trade-2",
        side: "SELL",
        quantity: "1",
        quoteQuantity: "12",
        commissions: [
          makeCommission({
            amount: "0.05",
            asset: thirdAsset,
            quoteValueAmount: "1",
          }),
        ],
      }),
    ],
  })
}

it("preserves exact cumulative commission totals by asset in a compact market summary", () => {
  const summary = calculateFeeTotals()

  assert.deepEqual(summary.feesByAsset, [
    {
      assetId: "asset:BNB",
      assetCode: "BNB",
      amount: "0.15",
      quoteValueAmount: "3",
      valuationStatus: "complete",
    },
    {
      assetId: "asset:DOGE",
      assetCode: "DOGE",
      amount: "0.25",
      quoteValueAmount: null,
      valuationStatus: "not_required",
    },
    {
      assetId: "asset:USDT",
      assetCode: "USDT",
      amount: "0.5",
      quoteValueAmount: "0.5",
      valuationStatus: "complete",
    },
  ], "Compact market summaries must retain exact per-asset fee totals and distinguish inventory fees from quote-valued fees.")
})


it("orders same-timestamp numeric trade IDs consistently for every provider", () => {
  const summary = calculateMarketLedger({
    market,
    fills: [
      makeFill({
        tradeId: "9",
        providerType: "provider-test",
        quantity: "1",
        quoteQuantity: "10",
        executedAt: 100,
      }),
      makeFill({
        tradeId: "10",
        providerType: "provider-test",
        side: "SELL",
        quantity: "1",
        quoteQuantity: "12",
        executedAt: 100,
      }),
    ],
  })

  assert.equal(summary.remainingQuantity, "0",
    "Same-millisecond fills must use the canonical numeric trade sequence independently of provider identity.")
  assert.equal(summary.realizedProfitLoss, "2",
    "Provider-neutral numeric trade ordering must preserve the correct realized profit.")
})

it("preserves broker page order for same-timestamp opaque trade IDs", () => {
  const summary = calculateMarketLedger({
    market,
    fills: [
      makeFill({
        tradeId: "z-buy",
        providerType: "provider-test",
        quantity: "1",
        quoteQuantity: "10",
        executedAt: 100,
      }),
      makeFill({
        tradeId: "a-sell",
        providerType: "provider-test",
        side: "SELL",
        quantity: "1",
        quoteQuantity: "12",
        executedAt: 100,
      }),
    ],
  })

  assert.equal(summary.remainingQuantity, "0",
    "When provider trade IDs are opaque, stable sorting must preserve the broker's page order instead of guessing from lexical identity.")
  assert.equal(summary.realizedProfitLoss, "2",
    "Opaque same-timestamp IDs must not reorder valid broker-reported execution history.")
})
