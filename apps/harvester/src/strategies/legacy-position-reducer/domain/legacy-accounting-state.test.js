import test from "node:test"
import assert from "node:assert/strict"
import { Asset, Balance, Market, Quantity } from "@coinzilla/entities"
import { Portfolio } from "../../../domain/portfolio/portfolio.js"
import { createLegacyPosition } from "./legacy-position.js"
import {
  LegacyPositionReducerAccountingError,
  LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES,
} from "./accounting-error.js"
import {
  createAdditionalTrackedBaseQuantity,
  createAdditionalTrackedQuoteCashFlow,
  createLegacyPositionMap,
  createLegacySpotPositions,
  getLegacyPositionRecord,
  initializeLegacyPositionsTransition,
} from "./legacy-accounting-state.js"

const btcAsset = new Asset({
  id: "asset:BTC",
  code: "BTC",
})
const usdtAsset = new Asset({
  id: "asset:USDT",
  code: "USDT",
})
const fdusdAsset = new Asset({
  id: "asset:FDUSD",
  code: "FDUSD",
})
const btcUsdtMarket = new Market({
  venue: "binance",
  symbol: "BTCUSDT",
  baseAsset: btcAsset,
  quoteAsset: usdtAsset,
})
const btcFdusdMarket = new Market({
  venue: "binance",
  symbol: "BTCFDUSD",
  baseAsset: btcAsset,
  quoteAsset: fdusdAsset,
})

function createRecord({
  market = btcUsdtMarket,
  invested = "200",
  quantity = "2",
  remainingQuantity = quantity,
  realizedQuoteProceeds = "0",
  realizedCostBasis = "0",
  realizedProfit = "0",
  appliedFillIds = [],
  appliedFillFingerprints = [],
} = {}) {
  return {
    market,
    position: Object.freeze({
      ...createLegacyPosition({
        invested,
        quantity,
      }),
      remainingQuantity,
    }),
    accounting: {
      realizedQuoteProceeds,
      realizedCostBasis,
      realizedProfit,
      appliedFillIds,
      appliedFillFingerprints,
    },
  }
}

function createBalance({
  asset,
  free,
  locked = "0",
}) {
  return new Balance({
    free: new Quantity({
      amount: free,
      asset,
    }),
    locked: new Quantity({
      amount: locked,
      asset,
    }),
  })
}

test("creates an immutable market-keyed legacy position map and normalizes historical Fill IDs", () => {
  const legacyPositionMap = createLegacyPositionMap([
    createRecord({
      appliedFillIds: ["legacy-fill-1"],
    }),
  ])
  const record = legacyPositionMap.get(btcUsdtMarket.id)

  assert.equal(legacyPositionMap.size, 1, "Exactly one configured legacy market must be registered.")
  assert.deepEqual(record.accounting.appliedFillIds, ["legacy-fill-1"], "Legacy Fill IDs without fingerprints must remain readable as historical identity records.")
  assert.deepEqual(record.accounting.appliedFillFingerprints, [], "Missing historical fingerprints must normalize to an empty immutable list.")
  assert.equal(Object.isFrozen(record), true, "A registered market record must not be mutable.")
  assert.equal(Object.isFrozen(record.accounting), true, "Normalized accounting identity must not be mutable.")
})

test("rejects duplicate markets and malformed legacy accounting identity", () => {
  assert.throws(
    () => createLegacyPositionMap([
      createRecord(),
      createRecord(),
    ]),
    /already has a Position/,
    "Two legacy declarations for the same market must not overwrite each other.",
  )

  assert.throws(
    () => createLegacyPositionMap([
      createRecord({
        appliedFillIds: [],
        appliedFillFingerprints: [{
          id: "unknown-fill",
          fillFingerprint: "fill-fingerprint",
          allocationFingerprint: "allocation-fingerprint",
        }],
      }),
    ]),
    /identity history is invalid/,
    "A legacy Fill fingerprint without its matching Fill ID must be rejected.",
  )
})

test("initializes new legacy markets without mutating the original map", () => {
  const existingRecord = createRecord()
  const state = {
    legacyPositions: new Map(),
  }

  const result = initializeLegacyPositionsTransition({
    state,
    records: [existingRecord],
  })

  assert.deepEqual(result, {
    initialized: 1,
  }, "The transition must report the number of newly initialized markets.")
  assert.equal(state.legacyPositions.size, 1, "The state must contain the newly initialized market.")
  assert.equal(state.legacyPositions.has(btcUsdtMarket.id), true, "The market must be keyed by its canonical market identity.")
})

test("rejects duplicate initialization without replacing the existing state map", () => {
  const existingMap = new Map([
    [btcUsdtMarket.id, createRecord()],
  ])
  const state = {
    legacyPositions: existingMap,
  }

  assert.throws(
    () => initializeLegacyPositionsTransition({
      state,
      records: [createRecord()],
    }),
    /already has a Position/,
    "A second initialization for the same market must fail instead of replacing its authorization or accounting.",
  )
  assert.equal(state.legacyPositions, existingMap, "A rejected transition must preserve the exact original map reference.")
})

test("looks up only configured legacy markets", () => {
  const legacyPositionMap = createLegacyPositionMap([
    createRecord(),
  ])
  const state = {
    legacyPositions: legacyPositionMap,
  }

  assert.equal(
    getLegacyPositionRecord({
      state,
      marketId: btcUsdtMarket.id,
    }),
    legacyPositionMap.get(btcUsdtMarket.id),
    "Lookup must return the exact immutable record registered for the market.",
  )
  assert.throws(
    () => getLegacyPositionRecord({
      state,
      marketId: "market:missing",
    }),
    /no configured Position/,
    "A missing market must not silently receive a fabricated legacy position.",
  )
  assert.throws(
    () => getLegacyPositionRecord({
      state,
      marketId: "",
    }),
    /marketId/,
    "A lookup without a market identity must fail validation.",
  )
})

test("projects legacy Spot authorization without changing its historical basis", () => {
  const legacyPositionMap = createLegacyPositionMap([
    createRecord({
      remainingQuantity: "1.25",
    }),
  ])
  const positions = createLegacySpotPositions({
    legacyPositions: legacyPositionMap,
  })

  assert.deepEqual(
    positions,
    [{
      market: btcUsdtMarket,
      originalQuantity: "2",
      remainingQuantity: "1.25",
    }],
    "The Spot projection must expose original authorization and remaining quantity separately without rewriting invested basis.",
  )
})

test("aggregates realized quote proceeds by quote asset in stable order", () => {
  const legacyPositionMap = createLegacyPositionMap([
    createRecord({
      market: btcUsdtMarket,
      realizedQuoteProceeds: "12.5",
      realizedCostBasis: "10",
      realizedProfit: "2.5",
    }),
    createRecord({
      market: btcFdusdMarket,
      realizedQuoteProceeds: "3.25",
      realizedCostBasis: "3",
      realizedProfit: "0.25",
    }),
  ])

  assert.deepEqual(
    createAdditionalTrackedQuoteCashFlow({
      legacyPositions: legacyPositionMap,
    }),
    [
      {
        assetId: fdusdAsset.id,
        amount: "3.25",
      },
      {
        assetId: usdtAsset.id,
        amount: "12.5",
      },
    ],
    "Quote cash flow must be grouped by the actual quote asset and returned in deterministic asset-ID order.",
  )
})

test("derives additional legacy Spot quantity only from the current shared Portfolio snapshot", () => {
  const portfolio = new Portfolio()
  const state = {
    portfolio,
    legacyPositions: createLegacyPositionMap([
      createRecord({
        remainingQuantity: "1.5",
      }),
    ]),
  }

  assert.deepEqual(
    createAdditionalTrackedBaseQuantity({
      state,
      balances: [
        createBalance({
          asset: btcAsset,
          free: "1.5",
        }),
      ],
      portfolio,
    }),
    [{
      assetId: btcAsset.id,
      amount: "1.5",
    }],
    "Verified untracked Spot BTC must be capped by the remaining operator-authorized legacy quantity.",
  )

  assert.throws(
    () => createAdditionalTrackedBaseQuantity({
      state,
      balances: [
        createBalance({
          asset: btcAsset,
          free: "1.5",
        }),
      ],
      portfolio: new Portfolio(),
    }),
    /current shared Portfolio snapshot/,
    "A stale or independently reconstructed Portfolio must never be used to establish legacy custody.",
  )
})


test("derives missing historical Fill IDs from persisted Fill fingerprints", () => {
  const record = createRecord({
    appliedFillFingerprints: [{
      id: "historical-fill-2",
      fillFingerprint: "fill-fingerprint-2",
      allocationFingerprint: "allocation-fingerprint-2",
    }],
  })
  delete record.accounting.appliedFillIds

  const positions = createLegacyPositionMap([record])
  assert.deepEqual(
    positions.get(btcUsdtMarket.id).accounting.appliedFillIds,
    ["historical-fill-2"],
    "Historical fingerprint records must deterministically restore their canonical Fill IDs.",
  )
})


test("reports LPR accounting invariants with stable owner-specific errors", () => {
  assert.throws(() => createLegacyPositionMap([createRecord(), createRecord()]), (error) =>
    error instanceof LegacyPositionReducerAccountingError &&
    !(error instanceof TypeError) &&
    error.code === LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.DUPLICATE_MARKET_POSITION &&
    error.context.marketId === btcUsdtMarket.id);

  const state = { legacyPositions: createLegacyPositionMap([createRecord()]) };
  assert.throws(() => getLegacyPositionRecord({
    state,
    marketId: "market:missing",
  }), (error) =>
    error instanceof LegacyPositionReducerAccountingError &&
    !(error instanceof TypeError) &&
    error.code === LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.POSITION_NOT_CONFIGURED &&
    error.context.marketId === "market:missing");
});


test("rejects non-positive legacy Position amounts", () => {
  const record = createRecord()
  const invalidAmounts = [
    ["invested", "0"],
    ["originalQuantity", "0"],
    ["averageCost", "0"],
  ]

  for (const [field, value] of invalidAmounts) {
    const invalidRecord = {
      ...record,
      position: {
        ...record.position,
        [field]: value,
      },
    }
    assert.throws(
      () => createLegacyPositionMap([invalidRecord]),
      (error) => error instanceof LegacyPositionReducerAccountingError &&
        error.code === LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.POSITION_AMOUNT_INVALID,
      `A non-positive ${field} must be rejected as a structured accounting error.`,
    )
  }
})

test("rejects remaining Position quantity outside the original authorized quantity", () => {
  const record = createRecord()
  const invalidRemainingQuantities = ["-1", "3"]

  for (const remainingQuantity of invalidRemainingQuantities) {
    const invalidRecord = {
      ...record,
      position: {
        ...record.position,
        remainingQuantity,
      },
    }
    assert.throws(
      () => createLegacyPositionMap([invalidRecord]),
      (error) => error instanceof LegacyPositionReducerAccountingError &&
        error.code === LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.POSITION_QUANTITY_OUT_OF_RANGE,
      "Remaining Position quantity outside the original authorization must fail closed.",
    )
  }
})

test("rejects negative accounting totals and mismatched realized profit", () => {
  const negativeTotals = [
    createRecord({ realizedQuoteProceeds: "-1" }),
    createRecord({ realizedCostBasis: "-1" }),
  ]

  for (const record of negativeTotals) {
    assert.throws(
      () => createLegacyPositionMap([record]),
      (error) => error instanceof LegacyPositionReducerAccountingError &&
        error.code === LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.ACCOUNTING_TOTALS_INVALID,
      "Negative realized proceeds or cost basis must be rejected.",
    )
  }

  assert.throws(
    () => createLegacyPositionMap([
      createRecord({
        realizedQuoteProceeds: "10",
        realizedCostBasis: "2",
        realizedProfit: "0",
      }),
    ]),
    (error) => error instanceof LegacyPositionReducerAccountingError &&
      error.code === LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.REALIZED_PROFIT_MISMATCH,
    "Realized profit must exactly equal proceeds minus cost basis.",
  )
})

test("rejects initial legacy records whose market is not a canonical Market", () => {
  const record = createRecord()
  const invalidRecord = {
    ...record,
    market: {
      id: "not-a-canonical-market",
    },
  }

  assert.throws(
    () => createLegacyPositionMap([invalidRecord]),
    (error) => error instanceof LegacyPositionReducerAccountingError &&
      error.code === LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.POSITION_RECORD_INVALID,
    "Initial legacy records must carry a canonical Market instance.",
  )
})
