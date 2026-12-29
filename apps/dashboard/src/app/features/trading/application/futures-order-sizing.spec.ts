import { describe, expect, it } from "vitest"

import { calculateFuturesOrderQuantity } from "./futures-order-sizing"

describe("Futures order sizing", () => {
  it.each([
    [1, "0.1"],
    [2, "0.2"],
    [5, "0.5"],
    [10, "1"],
    [25, "2.5"],
    [50, "5"],
    [100, "10"],
  ])("calculates a %i percent initial-margin budget using exact decimals", (percentage: number, quantity: string) => {
    const result = calculateFuturesOrderQuantity({
      availableBalance: "100.00",
      percentage,
      leverage: 10,
      price: "100.00",
      quantityPrecision: 3,
      minimumQuantity: "0.001",
    })

    expect(result).toEqual({
      ok: true,
      quantity,
      marginBudget: percentage.toString(),
    })
  })

  it("preserves an exact integer quantity at zero decimal precision and exact min/max boundaries", () => {
    expect(calculateFuturesOrderQuantity({
      availableBalance: "100",
      percentage: 1,
      leverage: 1,
      price: "1",
      quantityPrecision: 0,
      minimumQuantity: "1",
      maximumQuantity: "1",
    })).toEqual({
      ok: true,
      quantity: "1",
      marginBudget: "1",
    })
  })

  it("rejects zero balances, zero prices, zero minimums and malformed maximums", () => {
    const base = {
      percentage: 10,
      leverage: 5,
      price: "100",
      quantityPrecision: 3,
      minimumQuantity: "0.001",
    }
    expect(calculateFuturesOrderQuantity({
      ...base,
      availableBalance: "0",
    })).toEqual({ ok: false, reason: "Available Futures collateral balance is unavailable." })
    expect(calculateFuturesOrderQuantity({
      ...base,
      availableBalance: "100",
      price: "0",
    })).toEqual({ ok: false, reason: "A fresh positive order price is required." })
    expect(calculateFuturesOrderQuantity({
      ...base,
      availableBalance: "100",
      minimumQuantity: "0",
    })).toEqual({ ok: false, reason: "Verified Futures minimum quantity is unavailable." })
    expect(calculateFuturesOrderQuantity({
      ...base,
      availableBalance: "100",
      maximumQuantity: "unknown",
    })).toEqual({ ok: false, reason: "Calculated quantity exceeds the exchange maximum of unknown." })
  })

  it("floors quantity to exchange precision without floating-point arithmetic", () => {
    const result = calculateFuturesOrderQuantity({
      availableBalance: "123.456789",
      percentage: 25,
      leverage: 7,
      price: "3.14159",
      quantityPrecision: 4,
      minimumQuantity: "0.0001",
    })

    expect(result).toEqual({
      ok: true,
      quantity: "68.7707",
      marginBudget: "30.86419725",
    })
  })

  it("rejects a quantity above the exchange maximum", () => {
    expect(calculateFuturesOrderQuantity({
      availableBalance: "100",
      percentage: 100,
      leverage: 10,
      price: "100",
      quantityPrecision: 3,
      minimumQuantity: "0.001",
      maximumQuantity: "5",
    })).toEqual({
      ok: false,
      reason: "Calculated quantity exceeds the exchange maximum of 5.",
    })
  })

  it("rejects unsupported percentages and quantities that round to zero", () => {
    expect(calculateFuturesOrderQuantity({
      availableBalance: "100",
      percentage: 3,
      leverage: 10,
      price: "100",
      quantityPrecision: 3,
      minimumQuantity: "0.001",
    })).toEqual({ ok: false, reason: "Choose one of the supported balance percentages." })

    expect(calculateFuturesOrderQuantity({
      availableBalance: "1",
      percentage: 1,
      leverage: 1,
      price: "1000000",
      quantityPrecision: 3,
      minimumQuantity: "0.001",
    })).toEqual({ ok: false, reason: "Calculated quantity rounds to zero at the exchange precision." })
  })

  it("rejects a quantity below the exchange minimum", () => {
    const result = calculateFuturesOrderQuantity({
      availableBalance: "1",
      percentage: 10,
      leverage: 1,
      price: "1000",
      quantityPrecision: 4,
      minimumQuantity: "0.001",
    })

    expect(result).toEqual({
      ok: false,
      reason: "Calculated quantity is below the exchange minimum of 0.001.",
    })
  })

  it.each([
    [{ availableBalance: "", percentage: 10, leverage: 5, price: "100", quantityPrecision: 3, minimumQuantity: "0.001" }, "Available Futures collateral balance is unavailable."],
    [{ availableBalance: "100", percentage: 10, leverage: 5, price: "", quantityPrecision: 3, minimumQuantity: "0.001" }, "A fresh positive order price is required."],
    [{ availableBalance: "100", percentage: 10, leverage: 0, price: "100", quantityPrecision: 3, minimumQuantity: "0.001" }, "Current symbol leverage is unavailable."],
    [{ availableBalance: "100", percentage: 10, leverage: 5, price: "100", quantityPrecision: -1, minimumQuantity: "0.001" }, "Verified Futures quantity precision is unavailable."],
    [{ availableBalance: "100", percentage: 10, leverage: 5, price: "100", quantityPrecision: 3, minimumQuantity: "" }, "Verified Futures minimum quantity is unavailable."],
  ])("fails closed for incomplete sizing inputs", (
    input: Parameters<typeof calculateFuturesOrderQuantity>[0],
    reason: string,
  ) => {
    expect(calculateFuturesOrderQuantity(input)).toEqual({ ok: false, reason })
  })

  it("rejects malformed and non-positive decimal values", () => {
    expect(calculateFuturesOrderQuantity({
      availableBalance: "1e3",
      percentage: 10,
      leverage: 5,
      price: "100",
      quantityPrecision: 3,
      minimumQuantity: "0.001",
    })).toEqual({ ok: false, reason: "Available Futures collateral balance is unavailable." })
  })
})
