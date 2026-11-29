import nodeTest from "node:test"

const test = (...args) => nodeTest(`[recovery-dust.scenario.test.js] ${args[0]}`, ...args.slice(1))
import assert from "node:assert/strict"
import { evaluateRecoveryCompletion } from "../../../../src/domain/strategies/conservative/recovery-completion.js"

const profitableCompletion = {
  sellOrderFullyFilled: true,
  spent: "10",
  netSellProceeds: "10.01",
  activeQuantity: "1.04",
  keepQuantity: "1",
  minProfit: "0.01",
}

test("CON-RECOVERY-002-A: the actual ZRO 0.005 remainder is retained above 0.01 keepQuantity when a 0.01 step makes it unsellable", () => {
  const result = evaluateRecoveryCompletion({
    sellOrderFullyFilled: true,
    spent: "5.405",
    netSellProceeds: "5.41779678",
    activeQuantity: "0.015",
    keepQuantity: "0.01",
    minProfit: "0.01",
    inventoryDisposition: {
      status: "EXCHANGE_CONSTRAINED_DUST",
      quantity: "0.005",
      reason: "QUANTITY_INCREMENT",
      quantityStepSize: "0.01",
      evaluatedQuantity: "0",
      evaluatedPrice: "1.089",
      evaluatedNotional: "0.005445",
    },
  })

  assert.equal(result.eligible, true, "A fully reconciled profitable cycle must complete when its exact excess remainder is valid quantity-step dust.")
  assert.equal(result.pause, false, "Valid exchange-constrained dust must not pause the market after all completion gates pass.")
  assert.equal(result.freeQuantity, "0.015", "Retained inventory must equal the configured 0.01 keepQuantity plus the exact 0.005 dust bonus.")
  assert.equal(result.realizedNetProfit, "0.01279678", "Completion must use actual net proceeds minus the full accumulated BUY cost.")
  assert.equal(result.dust.quantity, "0.005", "The complete physical residual must be retained rather than sold or discarded.")
  assert.equal(result.dust.reason, "QUANTITY_INCREMENT", "The retained remainder must preserve its actual limiting exchange filter.")
})

test("CON-RECOVERY-002-B: a positive fee-adjusted candidate below one quantity step is valid QUANTITY_INCREMENT dust", () => {
  const result = evaluateRecoveryCompletion({
    ...profitableCompletion,
    activeQuantity: "1.1",
    inventoryDisposition: {
      status: "EXCHANGE_CONSTRAINED_DUST",
      quantity: "0.1",
      reason: "QUANTITY_INCREMENT",
      quantityStepSize: "0.2",
      evaluatedQuantity: "0.1",
    },
  })

  assert.equal(result.eligible, true, "A positive fee-adjusted candidate below one exchange step is valid constrained dust, not invalid evidence.")
  assert.equal(result.dust.quantity, "0.1", "The physical residual must remain exact even when the fee-adjusted candidate is positive.")
  assert.equal(result.freeQuantity, "1.1", "The next cycle must receive keepQuantity plus the retained 0.1 bonus.")
})

test("CON-RECOVERY-003-A: a residual below minimum quantity is retained only with matching MIN_QUANTITY evidence", () => {
  const result = evaluateRecoveryCompletion({
    ...profitableCompletion,
    inventoryDisposition: {
      status: "EXCHANGE_CONSTRAINED_DUST",
      quantity: "0.04",
      reason: "MIN_QUANTITY",
      minimumQuantity: "0.05",
      evaluatedQuantity: "0.04",
    },
  })

  assert.equal(result.eligible, true, "A residual below the positive minimum quantity may be retained after every other completion gate passes.")
  assert.deepEqual(result.dust, {
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity: "0.04",
    reason: "MIN_QUANTITY",
    minimumQuantity: "0.05",
    evaluatedQuantity: "0.04",
  }, "The retained dust record must prove that the evaluated candidate is below the exchange minimum quantity.")
  assert.equal(result.freeQuantity, "1.04", "The retained amount must include both the configured keep quantity and the 0.04 dust bonus.")
})

test("CON-RECOVERY-003-B: a quantity-valid residual below minimum notional is retained only with positive evaluated notional", () => {
  const result = evaluateRecoveryCompletion({
    ...profitableCompletion,
    inventoryDisposition: {
      status: "EXCHANGE_CONSTRAINED_DUST",
      quantity: "0.04",
      reason: "MIN_NOTIONAL",
      minimumQuantity: "0.01",
      minimumNotional: "5",
      evaluatedQuantity: "0.04",
      evaluatedNotional: "0.004",
    },
  })

  assert.equal(result.eligible, true, "A quantity-valid residual may be retained as MIN_NOTIONAL dust only when its positive evaluated notional is below the positive filter minimum.")
  assert.equal(result.dust.reason, "MIN_NOTIONAL", "The disposition must preserve the actual limiting filter rather than relabeling it as quantity dust.")
  assert.equal(result.dust.evaluatedNotional, "0.004", "The exact positive evaluated notional must remain part of the normalized domain evidence.")
  assert.equal(result.freeQuantity, "1.04", "The residual must be retained as a bonus on top of keepQuantity.")
})

test("CON-RECOVERY-004-A: sellable residual above keepQuantity is not classified as dust", () => {
  const result = evaluateRecoveryCompletion(profitableCompletion)

  assert.equal(result.eligible, false, "An ordinary residual without a proven exchange constraint must keep the recovery cycle open.")
  assert.equal(result.pause, false, "Sellable residual inventory requires further sell-through rather than a false dust-completion pause.")
  assert.equal(result.reason, "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH", "The decision must distinguish sellable residual inventory from validated dust.")
  assert.equal(result.freeQuantity, "0", "No retained inventory may be allocated before the remaining sellable quantity is reconciled.")
})

test("CON-RECOVERY-004-B: zero evaluated notional fails closed instead of authorizing MIN_NOTIONAL dust", () => {
  const result = evaluateRecoveryCompletion({
    ...profitableCompletion,
    inventoryDisposition: {
      status: "EXCHANGE_CONSTRAINED_DUST",
      quantity: "0.04",
      reason: "MIN_NOTIONAL",
      minimumQuantity: "0.01",
      minimumNotional: "5",
      evaluatedQuantity: "0.04",
      evaluatedNotional: "0",
    },
  })

  assert.equal(result.eligible, false, "Zero evaluated notional is not authoritative proof that a positive residual is below MIN_NOTIONAL.")
  assert.equal(result.pause, true, "Malformed dust evidence must fail closed with a market pause.")
  assert.equal(result.reason, "INVALID_EXCHANGE_CONSTRAINED_DUST_EVIDENCE", "The failure must identify invalid dust evidence, not ordinary sell-through.")
  assert.equal(result.freeQuantity, "0", "Invalid evidence must never transfer residual inventory into retained free quantity.")
})

test("CON-RECOVERY-004-C: dust cannot bypass the terminal FILLED recovery SELL requirement", () => {
  const result = evaluateRecoveryCompletion({
    ...profitableCompletion,
    sellOrderFullyFilled: false,
    inventoryDisposition: {
      status: "EXCHANGE_CONSTRAINED_DUST",
      quantity: "0.04",
      reason: "MIN_QUANTITY",
      minimumQuantity: "0.05",
      evaluatedQuantity: "0.04",
    },
  })

  assert.equal(result.eligible, false, "A valid dust classification cannot complete a cycle while its recovery SELL is not fully filled and reconciled.")
  assert.equal(result.reason, "RECOVERY_SELL_NOT_FULLY_FILLED", "The terminal-order gate must remain the controlling rejection reason.")
  assert.equal(result.freeQuantity, "0", "No retained quantity may be allocated before terminal SELL completion.")
})

test("CON-RECOVERY-004-D: dust cannot bypass the configured minimum realized-profit requirement", () => {
  const result = evaluateRecoveryCompletion({
    ...profitableCompletion,
    netSellProceeds: "10.009",
    inventoryDisposition: {
      status: "EXCHANGE_CONSTRAINED_DUST",
      quantity: "0.04",
      reason: "MIN_QUANTITY",
      minimumQuantity: "0.05",
      evaluatedQuantity: "0.04",
    },
  })

  assert.equal(result.eligible, false, "Exchange-constrained dust cannot compensate for a recovery cycle that misses its configured minimum profit.")
  assert.equal(result.pause, true, "A fully filled recovery SELL below the minimum realized profit must retain the fail-closed pause.")
  assert.equal(result.reason, "RECOVERY_SELL_FAILED_MIN_PROFIT", "The rejection must identify the unmet realized-profit gate.")
  assert.equal(result.freeQuantity, "0", "No dust or keep quantity may be transferred when the profit gate fails.")
})

test("CON-RECOVERY-004-E: a price-filter block is never reclassified as exchange-constrained dust", () => {
  const result = evaluateRecoveryCompletion({
    ...profitableCompletion,
    inventoryDisposition: {
      status: "PRICE_FILTER_BLOCKED",
      quantity: "0.04",
      reason: "MIN_PRICE",
    },
  })

  assert.equal(result.eligible, false, "A price-filter failure is not one of the supported residual dust reasons and cannot authorize completion.")
  assert.equal(result.dust, undefined, "A blocked price filter must never be normalized into an exchange-constrained dust record.")
  assert.equal(result.freeQuantity, "0", "A price-filter failure must not transfer residual inventory into the retained allocation.")
})
