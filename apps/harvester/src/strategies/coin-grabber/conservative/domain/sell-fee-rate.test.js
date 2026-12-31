import assert from "node:assert/strict"
import test from "node:test"
import { calculateSellFeeRate } from "./sell-fee-rate.js"

const fees = ({ makerRate, takerRate }) => ({
  makerRate,
  takerRate,
})

test("reserves zero when both configured execution fee rates are zero", () => {
  assert.deepEqual(calculateSellFeeRate({
    fees: fees({
      makerRate: "0",
      takerRate: "0",
    })
  }), {
    feeRate: "0",
    reservedRate: "0",
    reservedRole: "MAKER",
  })
})

test("reserves the higher taker rate for ordinary LIMIT orders", () => {
  assert.deepEqual(calculateSellFeeRate({
    fees: fees({
      makerRate: "0.00075",
      takerRate: "0.001",
    })
  }), {
    feeRate: "0.001",
    reservedRate: "0.001",
    reservedRole: "TAKER",
  })
})

test("reserves the higher maker rate when maker is more expensive", () => {
  assert.deepEqual(calculateSellFeeRate({
    fees: fees({
      makerRate: "0.002",
      takerRate: "0.001",
    })
  }), {
    feeRate: "0.002",
    reservedRate: "0.002",
    reservedRole: "MAKER",
  })
})

test("uses maker rate for LIMIT_MAKER even when taker rate is higher", () => {
  assert.deepEqual(calculateSellFeeRate({
    fees: fees({
      makerRate: "0",
      takerRate: "0.00075",
    }),
    orderType: "LIMIT_MAKER",
  }), {
    feeRate: "0",
    reservedRate: "0",
    reservedRole: "MAKER",
  })
})

test("rejects missing fee configuration", () => {
  assert.throws(() => calculateSellFeeRate({}))
})

test("rejects invalid fractional fee rates", () => {
  for (const feeRates of [
    {
      makerRate: "-0.001",
      takerRate: "0.001",
    },
    {
      makerRate: "1",
      takerRate: "0.001",
    },
    {
      makerRate: "0.001",
      takerRate: "-0.001",
    },
    {
      makerRate: "0.001",
      takerRate: "1",
    },
    {
      makerRate: undefined,
      takerRate: "0.001",
    },
    {
      makerRate: "0.001",
      takerRate: undefined,
    },
  ]) {
    assert.throws(() => calculateSellFeeRate({
      fees: feeRates,
    }))
  }
})
