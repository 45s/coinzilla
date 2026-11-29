import nodeTest from "node:test"

const test = (...args) => nodeTest(`[recovery-dust.scenario.test.js] ${args[0]}`, ...args.slice(1))
import assert from "node:assert/strict"
import { executeConservativeScenario } from "../../../../src/infrastructure/scenario-runner/cg-conservative-scenario-adapter.js"

async function runApplicationScenario({ scenarioId, caseId }) {
  const result = await executeConservativeScenario({
    runId: `test-${scenarioId}-${caseId}`,
    scenarioId,
    input: { caseId },
  })

  assert.equal(result.passed, true,
    `The ${scenarioId}/${caseId} business scenario must pass through production application workflows. Failed assertions: ${JSON.stringify(result.assertions.filter((assertion) => !assertion.passed))}`)
  assert.equal(result.source, "production-application-workflow",
    "Recovery-dust scenarios must execute the production Portfolio application workflow, not call the domain policy in isolation.")
  assert.ok(result.trace.some((step) => step.source === "createPortfolioWorkflow.updateTradingAccounting"),
    "The scenario trace must prove canonical BUY and SELL fills passed through production trading accounting.")
  assert.ok(result.trace.some((step) => step.source === "createPortfolioWorkflow.completeRecoveryCycle"),
    "The scenario trace must prove the recovery completion decision passed through the production Portfolio workflow.")
  return result
}

test("CON-RECOVERY-002-A: the actual ZRO 0.005 remainder is retained above 0.01 keepQuantity when a 0.01 step makes it unsellable", async () => {
  const result = await runApplicationScenario({
    scenarioId: "CON-RECOVERY-002",
    caseId: "zro-quantity-step",
  })

  assert.equal(result.output.realizedNetProfit, "0.01279678",
    "The incident-shaped ZRO scenario must derive realized profit from the canonical BUY and SELL fills after the actual quote commission.")
  assert.equal(result.output.freeQuantity, "0.015",
    "The completed cycle must retain 0.01 keepQuantity plus the exact 0.005 quantity-step dust.")
  assert.equal(result.output.inventoryDisposition?.evaluatedNotional, "0.005445",
    "The completion fact must preserve the exact decision-time notional used to classify the 0.005 residual.")
})

test("CON-RECOVERY-002-B: a positive fee-adjusted candidate below one quantity step is valid QUANTITY_INCREMENT dust", async () => {
  const result = await runApplicationScenario({
    scenarioId: "CON-RECOVERY-002",
    caseId: "positive-sub-step",
  })

  assert.equal(result.output.eligible, true,
    "A positive 0.1 candidate below the 0.2 quantity step must remain valid constrained dust.")
  assert.equal(result.output.freeQuantity, "1.1",
    "The completed cycle must retain the 1.0 keep quantity plus the exact 0.1 physical residual.")
})

test("CON-RECOVERY-003-A: a residual below minimum quantity is retained only with matching MIN_QUANTITY evidence", async () => {
  const result = await runApplicationScenario({
    scenarioId: "CON-RECOVERY-003",
    caseId: "minimum-quantity",
  })

  assert.equal(result.output.inventoryDisposition?.reason, "MIN_QUANTITY",
    "The completed-cycle fact must retain the reason-specific minimum-quantity evidence.")
  assert.equal(result.output.freeQuantity, "1.04",
    "A valid 0.04 residual must be retained above the configured 1.0 keep quantity.")
})

test("CON-RECOVERY-003-B: a quantity-valid residual below minimum notional is retained only with positive evaluated notional", async () => {
  const result = await runApplicationScenario({
    scenarioId: "CON-RECOVERY-003",
    caseId: "minimum-notional",
  })

  assert.equal(result.output.inventoryDisposition?.reason, "MIN_NOTIONAL",
    "The completed-cycle fact must retain MIN_NOTIONAL rather than relabeling the limiting exchange filter.")
  assert.equal(result.output.inventoryDisposition?.evaluatedNotional, "4",
    "The completed-cycle fact must preserve the exact positive evaluated notional below the exchange minimum.")
})

test("CON-RECOVERY-004-A: sellable residual above keepQuantity is not classified as dust", async () => {
  const result = await runApplicationScenario({
    scenarioId: "CON-RECOVERY-004",
    caseId: "sellable-residual",
  })

  assert.equal(result.output.eligible, false,
    "A sellable 0.04 residual must keep the recovery cycle open instead of completing as dust.")
  assert.equal(result.output.reason, "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
    "The application workflow must preserve the sell-through disposition for ordinary residual inventory.")
  assert.equal(result.output.completionFactCount, 0,
    "A sellable residual must not append a completed-cycle fact.")
})

test("CON-RECOVERY-004-B: zero evaluated notional fails closed instead of authorizing MIN_NOTIONAL dust", async () => {
  const result = await runApplicationScenario({
    scenarioId: "CON-RECOVERY-004",
    caseId: "zero-notional",
  })

  assert.equal(result.output.reason, "INVALID_EXCHANGE_CONSTRAINED_DUST_EVIDENCE",
    "Zero evaluated notional must remain an invalid-dust failure at the production application boundary.")
  assert.equal(result.output.pause, true,
    "Malformed MIN_NOTIONAL evidence must retain the fail-closed market-pause outcome.")
  assert.equal(result.output.completionFactCount, 0,
    "Invalid zero-notional evidence must never be durably recorded as a completed cycle.")
})

test("CON-RECOVERY-004-C: dust cannot bypass the terminal FILLED recovery SELL requirement", async () => {
  const result = await runApplicationScenario({
    scenarioId: "CON-RECOVERY-004",
    caseId: "non-terminal-sell",
  })

  assert.equal(result.output.completionAccepted, false,
    "A PARTIALLY_FILLED recovery SELL must be rejected before the cycle completion workflow can advance.")
  assert.equal(result.output.reason, "TERMINAL_SELL_REJECTED",
    "A non-terminal SELL must retain the terminal-order rejection rather than a dust-completion result.")
  assert.equal(result.output.completionFactCount, 0,
    "A non-terminal recovery SELL must never append a completed-cycle fact.")
})

test("CON-RECOVERY-004-D: dust cannot bypass the configured minimum realized-profit requirement", async () => {
  const result = await runApplicationScenario({
    scenarioId: "CON-RECOVERY-004",
    caseId: "below-minimum-profit",
  })

  assert.equal(result.output.reason, "RECOVERY_SELL_FAILED_MIN_PROFIT",
    "A valid dust disposition must not bypass the independent minimum realized-profit gate.")
  assert.equal(result.output.pause, true,
    "A fully filled recovery SELL below minimum profit must preserve the fail-closed pause.")
  assert.equal(result.output.completionFactCount, 0,
    "A cycle below the minimum realized-profit requirement must not append a completion fact.")
})

test("CON-RECOVERY-004-E: a price-filter block is never reclassified as exchange-constrained dust", async () => {
  const result = await runApplicationScenario({
    scenarioId: "CON-RECOVERY-004",
    caseId: "price-filter-blocked",
  })

  assert.equal(result.output.eligible, false,
    "A price-filter block is not one of the approved exchange-constrained dust reasons.")
  assert.equal(result.output.reason, "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
    "Unsupported price-filter evidence must not be normalized into a dust completion.")
  assert.equal(result.output.completionFactCount, 0,
    "A price-filter block must never append a completed-cycle fact.")
})
