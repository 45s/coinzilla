import test from "node:test"
import assert from "node:assert/strict"
import { calculateLegacyPositionReducerSellPlan } from "./calculate-sell-plan.js"

const validInput = {
  recoveryQuantity: "1",
  configuredLegacyQuantity: "0.01",
  legacyRemainingQuantity: "0.01",
  verifiedUnreservedLegacyQuantity: "0.01",
  recoveryCostBasis: "10",
  legacyAverageCost: "20",
  minProfit: "0.01",
  quoteFeeRate: "0",
  baseFeeRate: "0",
  thirdAssetFeeQuoteValue: "0",
  priceTickSize: "0.01",
  quantityStepSize: "0.01",
}


test("returns a frozen deterministic plan without mutating caller input", () => {
  const input = Object.freeze({ ...validInput })
  const first = calculateLegacyPositionReducerSellPlan(input)
  const second = calculateLegacyPositionReducerSellPlan(input)

  assert.equal(Object.isFrozen(first), true,
    "The SELL plan must be immutable before any application workflow consumes it.")
  assert.deepEqual(second, first,
    "Identical immutable inputs must produce identical deterministic plans.")
  assert.equal(input.legacyRemainingQuantity, "0.01",
    "Planning must not mutate the caller's authorized legacy remainder.")
  assert.equal(input.verifiedUnreservedLegacyQuantity, "0.01",
    "Planning must not mutate the verified Spot custody snapshot.")
})

test("uses recovery and combined-cycle targets while reporting legacy break-even separately", () => {
  const plan = calculateLegacyPositionReducerSellPlan(validInput)

  assert.equal(plan.recoveryRequiredNetQuoteProceeds, "10.1101",
    "Recovery's allocated proceeds must independently cover recovery cost plus minProfit.")
  assert.equal(plan.legacyRequiredNetQuoteProceeds, "0.2",
    "Legacy break-even reports only the historical cost of the legacy slice and is never scaled across the mixed SELL.")
  assert.equal(plan.combinedRequiredNetQuoteProceeds, "10.21",
    "The combined cycle must independently recover both costs plus minProfit.")
  assert.equal(plan.requiredNetQuoteProceeds, "10.21",
    "The SELL target must be the greater of recovery and combined-cycle requirements, not the legacy break-even diagnostic.")
  assert.equal(plan.grossQuoteProceeds, "10.21",
    "With no quote or third-asset fee, gross proceeds equal the recovery/combined required net proceeds.")
  assert.equal(plan.quantity, "1.01",
    "The SELL quantity must contain the full recovery tranche and authorized legacy slice.")
  assert.equal(plan.price, "10.11",
    "The minimum price must recover both actual cycle costs plus minProfit at the configured tick.")
})

test("raises the SELL target to prevent legacy profit subsidizing a recovery shortfall", () => {
  const plan = calculateLegacyPositionReducerSellPlan({
    ...validInput,
    legacyAverageCost: "0.01",
  })

  assert.equal(plan.recoveryRequiredNetQuoteProceeds, "10.1101",
    "Recovery allocation must receive enough proceeds to earn minProfit independently.")
  assert.equal(plan.legacyRequiredNetQuoteProceeds, "0.0001",
    "Legacy break-even must remain the cost of the legacy slice itself, not a target scaled over the mixed SELL.")
  assert.equal(plan.combinedRequiredNetQuoteProceeds, "10.0101",
    "Combined target remains separately visible.")
  assert.equal(plan.requiredNetQuoteProceeds, "10.1101",
    "The recovery allocation target must dominate when legacy cost is too small.")
  assert.equal(plan.price, "10.01",
    "The minimum price must satisfy recovery profitability even when legacy is profitable.")
})

test("grosses up quote commission after selecting recovery and combined profitability targets", () => {
  const plan = calculateLegacyPositionReducerSellPlan({
    ...validInput,
    quoteFeeRate: "0.01",
  })

  assert.equal(plan.requiredNetQuoteProceeds, "10.21",
    "Quote fees must not change the recovery/combined required net proceeds.")
  assert.equal(plan.grossQuoteProceeds, "10.313131313131313131313131313131313132",
    "Gross quote proceeds must cover the recovery and combined-cycle target after quote commission.")
  assert.equal(plan.price, "10.22",
    "The fee-adjusted price must round upward to the exchange tick.")
})


test("grosses up quote fees and a supplied third-asset quote amount as pure arithmetic", () => {
  const plan = calculateLegacyPositionReducerSellPlan({
    ...validInput,
    quoteFeeRate: "0.01",
    thirdAssetFeeQuoteValue: "0.05",
  })

  assert.equal(plan.requiredNetQuoteProceeds, "10.21",
    "The recovery/combined target must be selected before fee gross-up.")
  assert.equal(plan.grossQuoteProceeds, "10.363636363636363636363636363636363637",
    "Quote and third-asset fees must be added after selecting the greater recovery/combined target.")
  assert.equal(plan.price, "10.27",
    "The fee-adjusted mixed SELL price must round upward to the configured tick.")
})

test("adds a supplied third-asset quote amount in pure planner arithmetic", () => {
  const plan = calculateLegacyPositionReducerSellPlan({
    ...validInput,
    recoveryQuantity: "1",
    legacyRemainingQuantity: "0",
    verifiedUnreservedLegacyQuantity: "0",
    thirdAssetFeeQuoteValue: "0.05",
  })

  assert.equal(plan.requiredNetQuoteProceeds, "10.01",
    "Recovery-only target must include the configured minimum profit.")
  assert.equal(plan.grossQuoteProceeds, "10.06",
    "Third-asset commission value must be added to required gross proceeds.")
  assert.equal(plan.price, "10.06",
    "The price must cover the quote-valued third-asset fee.")
})

test("grosses up base-asset commission without dropping the authorized legacy slice", () => {
  const plan = calculateLegacyPositionReducerSellPlan({
    ...validInput,
    baseFeeRate: "0.01",
  })

  assert.equal(plan.quantity, "1",
    "Exchange-aligned SELL quantity must not exceed verified available base.")
  assert.equal(plan.baseFeeQuantity, "0.01",
    "Base fee quantity must be calculated from the gross SELL quantity.")
  assert.equal(plan.baseDebitQuantity, "1.01",
    "Base debit must include the actual base-denominated fee allowance.")
  assert.equal(plan.legacyQuantity, "0.01",
    "The authorized legacy slice must remain included.")
  assert.equal(plan.legacyBaseDebitQuantity, "0.01",
    "Legacy base debit must include its allocated base commission without exceeding the authorized legacy quantity.")
  assert.equal(plan.legacyRequiredNetQuoteProceeds, "0.2",
    "The legacy break-even diagnostic is only the historical cost of the legacy debit; it is never scaled across the mixed SELL.")
  assert.equal(plan.requiredNetQuoteProceeds, "10.21",
    "The mixed SELL floor must use recovery and combined-cycle targets, not the legacy break-even diagnostic.")
  assert.equal(plan.recoveryRequiredNetQuoteProceeds, "10.1101",
    "Recovery target must remain independent of the legacy allocation after exact base-fee allocation.")
  assert.notEqual(plan.legacySellQuantity, "0",
    "The eligible legacy slice must remain in the mixed SELL after base-fee gross-up.")
})

test("rounds the minimum price upward to the exchange price tick", () => {
  const plan = calculateLegacyPositionReducerSellPlan({
    ...validInput,
    priceTickSize: "0.1",
  })

  assert.equal(plan.requiredNetQuoteProceeds, "10.21",
    "The required proceeds must satisfy recovery and combined-cycle profitability.")
  assert.equal(plan.price, "10.2",
    "The calculated minimum price must be rounded upward to the configured tick.")
})

test("fails closed when the quantity step cannot include the full base-fee-adjusted inventory", () => {
  assert.throws(
    () => calculateLegacyPositionReducerSellPlan({
      ...validInput,
      baseFeeRate: "0.02",
      quantityStepSize: "0.1",
    }),
    /cannot include the full recovery and authorized legacy quantities/,
    "The planner must not oversell or silently omit inventory to fit a quantity step.",
  )
})

test("uses the smaller remaining authorized legacy quantity", () => {
  const plan = calculateLegacyPositionReducerSellPlan({
    ...validInput,
    configuredLegacyQuantity: "0.05",
    legacyRemainingQuantity: "0.01",
    verifiedUnreservedLegacyQuantity: "0.01",
  })

  assert.equal(plan.legacyQuantity, "0.01",
    "Legacy quantity must be capped at the smaller authorized remainder.")
  assert.equal(plan.legacyCostBasis, "0.2",
    "Historical cost must use the fixed average for the actual allocated quantity.")
  assert.equal(plan.requiredNetQuoteProceeds, "10.21",
    "The smaller legacy slice contributes only its actual historical cost to the combined-cycle target.")
})

test("does not silently omit authorized legacy inventory when Spot availability is unverified or reserved", () => {
  assert.throws(
    () => calculateLegacyPositionReducerSellPlan({
      ...validInput,
      verifiedUnreservedLegacyQuantity: "0",
    }),
    /Authorized legacy inventory remains/,
    "Missing verified unreserved Spot custody must block mixed SELL planning.",
  )
})

test("allows recovery-only SELL only after the authorized legacy quantity is exhausted", () => {
  const plan = calculateLegacyPositionReducerSellPlan({
    ...validInput,
    legacyRemainingQuantity: "0",
    verifiedUnreservedLegacyQuantity: "0",
  })

  assert.equal(plan.legacyQuantity, "0",
    "No legacy quantity may be added after its authorized allocation is exhausted.")
  assert.equal(plan.quantity, "1",
    "Recovery-only quantity must remain the actual recovery inventory.")
  assert.equal(plan.recoveryRequiredNetQuoteProceeds, "10.01",
    "Recovery-only operation must still meet the recovery minProfit gate.")
  assert.equal(plan.legacyRequiredNetQuoteProceeds, "0",
    "The legacy profitability gate is not applicable after exhaustion.")
  assert.equal(plan.combinedRequiredNetQuoteProceeds, "10.01",
    "Recovery-only combined target must include recovery cost and minProfit.")
  assert.equal(plan.requiredNetQuoteProceeds, "10.01",
    "Recovery-only planning must continue using the recovery and combined gates.")
})


test("fails closed when decimal precision cannot represent the authorized legacy allocation", () => {
  assert.throws(
    () => calculateLegacyPositionReducerSellPlan({
      ...validInput,
      configuredLegacyQuantity: "0.0000000000000000000000000000000000001",
      legacyRemainingQuantity: "0.0000000000000000000000000000000000001",
      verifiedUnreservedLegacyQuantity: "0.0000000000000000000000000000000000001",
      quantityStepSize: "0.0001",
    }),
    /precision cannot represent the authorized legacy allocation/,
    "Rounding must never allocate more legacy base than verified Spot custody authorizes.",
  )
})

test("fails closed when decimal precision would omit the recovery allocation", () => {
  assert.throws(
    () => calculateLegacyPositionReducerSellPlan({
      ...validInput,
      recoveryQuantity: "0.0000000000000000000000000000000000001",
      configuredLegacyQuantity: "1",
      legacyRemainingQuantity: "1",
      verifiedUnreservedLegacyQuantity: "1",
      quantityStepSize: "0.0001",
    }),
    /precision cannot represent the recovery allocation/,
    "Rounding must not silently assign the entire mixed SELL to legacy inventory.",
  )
})

test("rejects invalid fee rates", () => {
  assert.throws(
    () => calculateLegacyPositionReducerSellPlan({
      ...validInput,
      quoteFeeRate: "1",
    }),
    /quoteFeeRate/,
    "Quote fee rates at or above 100% cannot produce a valid net-proceeds plan.",
  )
})

test("rejects minProfit below the existing Conservative quote-asset minimum", () => {
  assert.throws(
    () => calculateLegacyPositionReducerSellPlan({
      ...validInput,
      minProfit: "0.009",
    }),
    /minProfit must be at least 0.01/,
    "Legacy Position Reducer must enforce the existing per-pair minimum profit floor rather than accepting a smaller positive amount.",
  )
})


test("plans a supported quote/base-fee SELL without an operator third-asset valuation setting", () => {
  const input = { ...validInput }
  delete input.thirdAssetFeeQuoteValue
  const plan = calculateLegacyPositionReducerSellPlan(input)

  assert.deepEqual(plan, calculateLegacyPositionReducerSellPlan(validInput),
    "The production LPR plan must not require an operator-configured third-asset quote amount when the SELL fee policy is quote/base and third-asset fees are rejected separately.")
})


test("prices the complete recovery plus legacy slice against their combined actual costs", () => {
  const result = calculateLegacyPositionReducerSellPlan({
    recoveryQuantity: "100",
    configuredLegacyQuantity: "0.1",
    legacyRemainingQuantity: "100",
    verifiedUnreservedLegacyQuantity: "0.1",
    recoveryCostBasis: "12",
    legacyAverageCost: "1",
    minProfit: "0.01",
    quoteFeeRate: "0",
    baseFeeRate: "0",
    thirdAssetFeeQuoteValue: "0",
    priceTickSize: "0.0001",
    quantityStepSize: "0.0001",
  })

  assert.equal(result.quantity, "100.1",
    "The mixed SELL must contain 100 recovery ADA plus the configured 0.1 legacy ADA.")
  assert.equal(result.legacyCostBasis, "0.1",
    "Only the 0.1 ADA legacy slice included in this cycle contributes its 0.1 USDT historical cost.")
  assert.equal(result.legacyRequiredNetQuoteProceeds, "0.1",
    "The legacy break-even diagnostic remains the 0.1 USDT cost of the 0.1 ADA slice; it must not be scaled across 100.1 ADA.")
  assert.equal(result.recoveryRequiredNetQuoteProceeds, "12.02201",
    "The recovery allocation target must still protect the recovery BUY cost plus minProfit.")
  assert.equal(result.combinedRequiredNetQuoteProceeds, "12.11",
    "The complete cycle must recover 12 USDT recovery cost plus 0.1 USDT legacy-slice cost and 0.01 USDT minProfit.")
  assert.equal(result.requiredNetQuoteProceeds, "12.11",
    "The mixed SELL target must use combined actual cycle cost, not require the legacy slice to break even independently.")
  assert.equal(result.price, "0.121",
    "The exact exchange-tick price must generate at least 12.11 USDT gross proceeds across 100.1 ADA.")
})
