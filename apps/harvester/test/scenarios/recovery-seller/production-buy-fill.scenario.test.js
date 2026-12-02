import nodeTest from "node:test"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"
import { rm } from "node:fs/promises"
import {
  Fill,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { createProductionBuyFillFixture } from "./production-buy-fill-fixture.js"
import { runRecoverySellerApplicationScenario } from "./runners/run-application-scenario.js"
import { recoverySellerProductionBuyFillScenarios } from "./scenarios/production-buy-fill.js"

const isDirectTestExecution = process.env.NODE_TEST_CONTEXT !== undefined &&
  resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)

function registerScenarioTest(...args) {
  if (isDirectTestExecution) {
    nodeTest(...args)
  }
}

function createConflictingFill({ fill, market }) {
  return new Fill({
    tradeId: fill.tradeId,
    brokerOrderId: fill.brokerOrderId,
    clientOrderId: fill.clientOrderId,
    providerInstanceId: fill.providerInstanceId,
    providerType: fill.providerType,
    accountId: fill.accountId,
    market,
    side: "BUY",
    price: fill.price,
    quantity: new Quantity({
      amount: "6999",
      asset: market.baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "11.492358",
      asset: market.quoteAsset,
    }),
    liquidityRole: fill.liquidityRole,
    executedAt: fill.executedAt,
    commissions: fill.commissions,
    commissionStatus: "COMPLETE",
  })
}

function assertScenarioInput({ input, fixture }) {
  assert.equal(input.market, fixture.market.symbol, "The scenario input must select the production fixture market.")
  assert.equal(input.grossBase, fixture.fill.quantity.amount, "The scenario gross quantity must match the canonical Fill.")
  assert.equal(input.baseCommission, fixture.fill.commissions[0].amount.amount, "The scenario commission must match the canonical Fill.")
  assert.equal(input.actualQuoteCost, fixture.fill.quoteQuantity.amount, "The scenario quote cost must match actual executed quote quantity.")
}

async function readDurableFillFacts({ store }) {
  const readback = await store.readAll()
  assert.equal(readback.ok, true, readback.errors?.[0]?.message ?? "Durable scenario facts must be readable.")
  const { records } = readback.data
  return {
    intents: records.filter(({ factType }) => factType === "ORDER_SUBMISSION_INTENT"),
    acknowledgements: records.filter(({ factType }) => factType === "ORDER_SUBMISSION_OUTCOME"),
    fills: records.filter(({ factType }) => factType === "EXECUTION_FILL_APPLIED"),
  }
}

function assertPersistedFillEvidence({ facts, input }) {
  const [intentFact] = facts.intents
  const [fillFact] = facts.fills
  assert.equal(fillFact.data.quoteQuantity, input.actualQuoteCost, "The durable Fill fact must retain actual executed quote quantity.")
  assert.equal(intentFact.data.strategyId, input.strategyId, "The durable submission intent must retain RS strategy ownership.")
  assert.equal(intentFact.data.positionId, input.positionId, "The durable submission intent must retain RS Position ownership.")
  assert.equal(intentFact.data.cycleId, input.cycleId, "The durable submission intent must retain RS cycle ownership.")
  return {
    intentFact,
    fillFact,
  }
}

function createProductionBuyFillResult({ facts, fixture, first, duplicate, conflict, position, portfolioBeforeConflict, intentFact, fillFact }) {
  return {
    durableIntentCount: facts.intents.length,
    durableAcknowledgementCount: facts.acknowledgements.length,
    durableFillCount: facts.fills.length,
    fillAppendBeforePortfolioCommit: fixture.positionAtFillAppend() === undefined,
    applied: first.data.applied,
    duplicateApplied: duplicate.data.applied,
    conflictingDeliveryRejected: !conflict.ok,
    portfolioUnchangedAfterConflict: fixture.context.recoverySellerWorkflow.getPortfolio() === portfolioBeforeConflict,
    netBase: position.baseQuantity.amount,
    spentQuote: position.spent.amount,
    commissionAmount: fillFact.data.commissions[0].amount,
    commissionAsset: fillFact.data.commissions[0].assetCode,
    strategyId: intentFact.data.strategyId,
    positionId: intentFact.data.positionId,
    cycleId: intentFact.data.cycleId,
  }
}

export async function runProductionBuyFill({ input, inMemory = false }) {
  const fixture = await createProductionBuyFillFixture({ inMemory })
  try {
    assertScenarioInput({
      input,
      fixture,
    })
    const workflow = fixture.context.recoverySellerWorkflow
    const first = await workflow.applyBuyFill({
      fill: fixture.fill,
    })
    assert.equal(first.ok, true, first.errors?.[0]?.message ?? "The canonical RS BUY Fill must be applied after durable recording.")
    const duplicate = await workflow.applyBuyFill({
      fill: fixture.fill,
    })
    assert.equal(duplicate.ok, true, duplicate.errors?.[0]?.message ?? "An identical canonical Fill delivery must be accepted idempotently.")
    const portfolioBeforeConflict = workflow.getPortfolio()
    const conflict = await workflow.applyBuyFill({
      fill: createConflictingFill({
        fill: fixture.fill,
        market: fixture.market,
      }),
    })
    assert.equal(conflict.ok, false, "A reused canonical Fill identity with conflicting execution facts must be rejected.")
    assert.equal(workflow.getPortfolio(), portfolioBeforeConflict, "A conflicting Fill must not mutate the accepted Portfolio projection.")
    const position = workflow.getPortfolio().getPosition({
      positionId: fixture.ownership.positionId,
    })
    const facts = await readDurableFillFacts({
      store: fixture.store,
    })
    const { intentFact, fillFact } = assertPersistedFillEvidence({
      facts,
      input,
    })
    return createProductionBuyFillResult({
      facts,
      fixture,
      first,
      duplicate,
      conflict,
      position,
      portfolioBeforeConflict,
      intentFact,
      fillFact,
    })
  } finally {
    if (!fixture.inMemory) {
      await rm(fixture.directory, {
        recursive: true,
        force: true,
      })
    }
  }
}

export async function runProductionBuyFillFailure({ inMemory = false } = {}) {
  const fixture = await createProductionBuyFillFixture({
    persistenceFailure: true,
    inMemory,
  })
  try {
    const workflow = fixture.context.recoverySellerWorkflow
    const initialPortfolio = workflow.getPortfolio()
    const result = await workflow.applyBuyFill({
      fill: fixture.fill,
    })
    assert.equal(result.ok, false, result.errors?.[0]?.message ?? "A failed durable Fill append must fail the accounting workflow.")
    assert.match(result.errors?.[0]?.message ?? "", /scenario execution-fill durable append failed/, "The durable append failure must remain observable.")
    const facts = await readDurableFillFacts({
      store: fixture.store,
    })
    return {
      durableFillCount: facts.fills.length,
      applied: result.ok && result.data.applied,
      positionExists: Boolean(workflow.getPortfolio().getPosition({
        positionId: fixture.ownership.positionId,
      })),
      portfolioUnchanged: workflow.getPortfolio() === initialPortfolio,
    }
  } finally {
    await rm(fixture.directory, {
      recursive: true,
      force: true,
    })
  }
}

async function executeScenario({ scenario, handler }) {
  const execution = await runRecoverySellerApplicationScenario({
    scenario,
    handlers: {
      "apply-production-rs-buy-fill": handler,
    },
  })
  return execution.results[0]
}

registerScenarioTest("RS-002-022: production composition durably records an owned BUY Fill before committing exact net inventory", async () => {
  const scenario = recoverySellerProductionBuyFillScenarios.find(({ id }) => id === "RS-002-022")
  const actual = await executeScenario({
    scenario,
    handler: runProductionBuyFill,
  })
  assert.deepEqual(actual, scenario.then, "The production RS BUY scenario must preserve ownership, commission evidence, exact accounting, and durable-before-projection ordering.")
})

registerScenarioTest("RS-002-023: a failed durable BUY Fill append leaves the RS Portfolio unchanged", async () => {
  const scenario = recoverySellerProductionBuyFillScenarios.find(({ id }) => id === "RS-002-023")
  const actual = await executeScenario({
    scenario,
    handler: runProductionBuyFillFailure,
  })
  assert.deepEqual(actual, scenario.then, "A failed durable RS BUY Fill append must leave the Portfolio unchanged and create no durable Fill fact.")
})
