import assert from "node:assert/strict"
import test from "node:test"
import { legacyPositionReducerPairs } from "../../legacy-position-reducer.js"
import tokenSpecifications from "../../token-specification.json" with { type: "json" }

const numericFields = [
  "minProfit",
  "sellQuantity",
  "priceStepPercent",
]

test("every configured LPR market satisfies the generic configuration contract", () => {
  for (const [symbol, pair] of Object.entries(legacyPositionReducerPairs)) {
    assert.equal(typeof pair.enabled, "boolean", `${symbol}.enabled must be boolean`)
    assert.equal(typeof pair.enableVolatilityProtection, "boolean", `${symbol}.enableVolatilityProtection must be boolean`)
    assert.equal(typeof pair.tradingEnvironment, "string", `${symbol}.tradingEnvironment must be a string`)
    assert.equal(typeof pair.externalOrdersPolicy, "string", `${symbol}.externalOrdersPolicy must be a string`)
    assert.ok(pair.legacyPosition && typeof pair.legacyPosition === "object", `${symbol}.legacyPosition must be an object`)

    for (const field of numericFields) {
      assert.equal(typeof pair[field], "number", `${symbol}.${field} must be numeric`)
      assert.ok(Number.isFinite(pair[field]), `${symbol}.${field} must be finite`)
    }

    for (const field of ["investmentLimit", "orderQuantity"]) {
      assert.equal(typeof pair[field], "string", `${symbol}.${field} must be an exact decimal string`)
      assert.ok(Number(pair[field]) > 0, `${symbol}.${field} must be positive`)
    }
    for (const field of ["makerRate", "takerRate"]) {
      assert.equal(typeof pair.fees[field], "string", `${symbol}.fees.${field} must be an exact fractional-rate string`)
      assert.ok(Number(pair.fees[field]) >= 0 && Number(pair.fees[field]) < 1, `${symbol}.fees.${field} must be a fractional rate`)
    }

    for (const field of ["sellQuantity", "priceStepPercent", "minProfit"]) {
      assert.ok(pair[field] >= 0, `${symbol}.${field} must not be negative`)
    }

    for (const field of ["invested", "quantity"]) {
      const value = pair.legacyPosition[field]
      assert.equal(typeof value, "number", `${symbol}.legacyPosition.${field} must be numeric`)
      assert.ok(Number.isFinite(value) && value >= 0, `${symbol}.legacyPosition.${field} must be finite and non-negative`)
    }

    const marketSpecification = Object.values(tokenSpecifications)
      .map(({ markets }) => markets?.[symbol])
      .find(Boolean)

    assert.ok(marketSpecification, `${symbol} must have token market metadata`)
    assert.ok(Number.isInteger(marketSpecification.pricePrecision) && marketSpecification.pricePrecision >= 0, `${symbol}.pricePrecision must be a non-negative integer`)
    assert.ok(Number.isInteger(marketSpecification.quantityPrecision) && marketSpecification.quantityPrecision >= 0, `${symbol}.quantityPrecision must be a non-negative integer`)
  }
})
