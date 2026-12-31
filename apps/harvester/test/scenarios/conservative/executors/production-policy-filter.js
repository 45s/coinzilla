import {
  assertNotCancelled,
  createAssertion,
  createMarketMetadata,
  createRecoveryState,
  createResult,
  evaluatePolicy,
  recordEvaluation,
  selectAction,
} from "./production-policy-shared.js"

function evaluateFilterCase({ trace, name, overrides }) {
  const recoveryState = createRecoveryState()
  const decision = evaluatePolicy({
    ...recoveryState,
    marketMetadata: createMarketMetadata({
      overrides,
    }),
  })
  recordEvaluation({
    trace,
    name,
    decision,
  })
  return decision
}

function selectSell({ decision }) {
  const action = selectAction({
    decision,
    side: "SELL",
    purpose: "RECOVERY_SELL",
  })
  return action
    ? {
      quantity: action.quantity,
      price: action.price,
    }
    : null
}

function selectDisposition({ decision }) {
  return decision.inventoryDisposition
    ? {
      status: decision.inventoryDisposition.status,
      reason: decision.inventoryDisposition.reason,
    }
    : null
}

function evaluateBasicFilterCases({ trace }) {
  return {
    validSell: evaluateFilterCase({
      trace,
      name: "valid-precision",
      overrides: {},
    }),
    minimumPrice: evaluateFilterCase({
      trace,
      name: "minimum-price",
      overrides: {
        MIN_PRICE: "0.103",
      },
    }),
    maximumPrice: evaluateFilterCase({
      trace,
      name: "maximum-price",
      overrides: {
        MAX_PRICE: "0.101",
      },
    }),
  }
}

function evaluateQuantityFilterCases({ trace }) {
  return {
    maximumQuantity: evaluateFilterCase({
      trace,
      name: "maximum-quantity",
      overrides: {
        MAX_QUANTITY: "50",
      },
    }),
    maximumNotional: evaluateFilterCase({
      trace,
      name: "maximum-notional",
      overrides: {
        MAX_NOTIONAL: "5.1",
      },
    }),
    minimumQuantity: evaluateFilterCase({
      trace,
      name: "minimum-quantity",
      overrides: {
        MIN_QUANTITY: "100",
      },
    }),
    minimumNotional: evaluateFilterCase({
      trace,
      name: "minimum-notional",
      overrides: {
        MIN_NOTIONAL: "10.1",
      },
    }),
  }
}

function createFilterOutput({ basic, quantity }) {
  return {
    validSell: selectSell({
      decision: basic.validSell,
    }),
    minimumPriceSell: selectSell({
      decision: basic.minimumPrice,
    }),
    maximumPriceDisposition: selectDisposition({
      decision: basic.maximumPrice,
    }),
    maximumQuantitySell: selectSell({
      decision: quantity.maximumQuantity,
    }),
    maximumNotionalSell: selectSell({
      decision: quantity.maximumNotional,
    }),
    minimumQuantityDisposition: selectDisposition({
      decision: quantity.minimumQuantity,
    }),
    minimumNotionalDisposition: selectDisposition({
      decision: quantity.minimumNotional,
    }),
  }
}

function createFilterPrecisionAssertions({ output }) {
  return [
    createAssertion({
      name: "valid recovery SELL uses exact tick and step precision",
      actual: output.validSell,
      expected: {
        quantity: "99",
        price: "0.102",
      },
    }),
    createAssertion({
      name: "minimum price is rounded upward to the valid tick",
      actual: output.minimumPriceSell,
      expected: {
        quantity: "99",
        price: "0.103",
      },
    }),
    createAssertion({
      name: "maximum price blocks an unplaceable recovery SELL",
      actual: output.maximumPriceDisposition,
      expected: {
        status: "PRICE_FILTER_BLOCKED",
        reason: "MAX_PRICE",
      },
    }),
  ]
}

function createFilterQuantityAssertions({ output }) {
  return [
    createAssertion({
      name: "maximum quantity caps the current SELL",
      actual: output.maximumQuantitySell,
      expected: {
        quantity: "50",
        price: "0.102",
      },
    }),
    createAssertion({
      name: "maximum notional caps the current SELL at a valid quantity step",
      actual: output.maximumNotionalSell,
      expected: {
        quantity: "50",
        price: "0.102",
      },
    }),
    createAssertion({
      name: "minimum quantity rejects a non-executable residual",
      actual: output.minimumQuantityDisposition,
      expected: {
        status: "EXCHANGE_CONSTRAINED_DUST",
        reason: "MIN_QUANTITY",
      },
    }),
    createAssertion({
      name: "minimum notional rejects a non-executable residual",
      actual: output.minimumNotionalDisposition,
      expected: {
        status: "EXCHANGE_CONSTRAINED_DUST",
        reason: "MIN_NOTIONAL",
      },
    }),
  ]
}

export async function executeConservativeFilterScenario({ runId, signal } = {}) {
  assertNotCancelled({
    signal,
    stage: "before filter evaluation",
  })
  const trace = []
  const basic = evaluateBasicFilterCases({
    trace,
  })
  const quantity = evaluateQuantityFilterCases({
    trace,
  })
  const output = createFilterOutput({
    basic,
    quantity,
  })
  const assertions = [
    ...createFilterPrecisionAssertions({
      output,
    }),
    ...createFilterQuantityAssertions({
      output,
    }),
  ]
  assertNotCancelled({
    signal,
    stage: "after filter evaluation",
  })
  return createResult({
    runId,
    output,
    assertions,
    trace,
  })
}
