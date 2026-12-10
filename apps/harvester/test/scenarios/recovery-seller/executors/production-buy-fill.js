import assert from "node:assert/strict"
import { rm } from "node:fs/promises"
import {
  Fill,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { StrategyId } from "../../../../src/domain/strategies/strategy-ids.js"
import { createProductionBuyFillFixture } from "../production-buy-fill-fixture.js"

function assertScenarioInputMatchesProductionFixture({ input, fixture }) {
  const expected = {
    market: fixture.market.symbol,
    grossBase: fixture.fill.quantity.amount,
    baseCommission: fixture.fill.commissions[0].amount.amount,
    netBase: "6993",
    actualQuoteCost: fixture.fill.quoteQuantity.amount,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: fixture.ownership.positionId,
    cycleId: fixture.ownership.cycleId,
  }
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(input[key], value,
      `Canonical LPR BUY scenario input ${key} must match the real production Fill fixture.`)
  }
}

function createConflictingBuyFill({ fill, market }) {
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

async function readDurableBuyFillRecords({ store }) {
  const readback = await store.readAll()
  assert.equal(readback.ok, true,
    readback.errors?.[0]?.message ?? "The production BUY scenario must read back durable facts.")
  return readback.data.records
}

async function executeSuccessfulProductionBuyFill({ fixture, input }) {
  assertScenarioInputMatchesProductionFixture({
    input,
    fixture,
  })
  const workflow = fixture.context.legacyPositionReducerWorkflow
  const first = await workflow.applyBuyFill({ fill: fixture.fill })
  assert.equal(first.ok, true,
    first.errors?.[0]?.message ?? "The production LPR BUY Fill must apply after its durable append.")
  const duplicate = await workflow.applyBuyFill({ fill: fixture.fill })
  assert.equal(duplicate.ok, true,
    duplicate.errors?.[0]?.message ?? "An identical canonical BUY Fill must be accepted idempotently.")
  const portfolioBeforeConflict = workflow.getPortfolio()
  const conflict = await workflow.applyBuyFill({
    fill: createConflictingBuyFill({
      fill: fixture.fill,
      market: fixture.market,
    }),
  })
  assert.equal(conflict.ok, false,
    "A conflicting delivery under an accepted canonical Fill identity must be rejected.")
  assert.equal(workflow.getPortfolio(), portfolioBeforeConflict,
    "A conflicting Fill delivery must leave the accepted Portfolio projection unchanged.")

  const position = workflow.getPortfolio().getPosition({
    positionId: fixture.ownership.positionId,
  })
  const records = await readDurableBuyFillRecords({ store: fixture.store })
  const intents = records.filter(({ factType }) => factType === "ORDER_SUBMISSION_INTENT")
  const acknowledgements = records.filter(({ factType }) =>
    factType === "ORDER_SUBMISSION_OUTCOME")
  const fills = records.filter(({ factType }) => factType === "EXECUTION_FILL_APPLIED")
  const [intentFact] = intents
  const [fillFact] = fills
  assert.ok(intentFact, "The production fixture must durably record the owned BUY intent.")
  assert.ok(acknowledgements[0], "The production fixture must durably record the broker acknowledgement.")
  assert.ok(fillFact, "The production workflow must durably record the canonical BUY Fill.")

  return {
    durableIntentCount: intents.length,
    durableAcknowledgementCount: acknowledgements.length,
    durableFillCount: fills.length,
    fillAppendBeforePortfolioCommit: fixture.positionAtFillAppend() === undefined,
    applied: first.data.applied,
    duplicateApplied: duplicate.data.applied,
    conflictingDeliveryRejected: !conflict.ok,
    portfolioUnchangedAfterConflict: workflow.getPortfolio() === portfolioBeforeConflict,
    netBase: position.baseQuantity.amount,
    spentQuote: position.spent.amount,
    commissionAmount: fillFact.data.commissions[0].amount,
    commissionAsset: fillFact.data.commissions[0].assetCode,
    strategyId: intentFact.data.strategyId,
    positionId: intentFact.data.positionId,
    cycleId: intentFact.data.cycleId,
  }
}

async function executeFailedProductionBuyFill({ fixture, input }) {
  assertScenarioInputMatchesProductionFixture({
    input,
    fixture,
  })
  const workflow = fixture.context.legacyPositionReducerWorkflow
  const initialPortfolio = workflow.getPortfolio()
  const result = await workflow.applyBuyFill({ fill: fixture.fill })
  assert.equal(result.ok, false,
    "A failed durable BUY Fill append must reject accounting before Portfolio publication.")
  const records = await readDurableBuyFillRecords({ store: fixture.store })
  const fills = records.filter(({ factType }) => factType === "EXECUTION_FILL_APPLIED")
  return {
    durableFillCount: fills.length,
    applied: result.ok && result.data?.applied === true,
    positionExists: Boolean(workflow.getPortfolio().getPosition({
      positionId: fixture.ownership.positionId,
    })),
    portfolioUnchanged: workflow.getPortfolio() === initialPortfolio,
  }
}

function createProductionBuyFillAssertions({ actual, expected }) {
  return Object.entries(expected).map(([name, value]) =>
    Object.freeze({
      name,
      passed: Object.is(actual[name], value),
      actual: actual[name],
      expected: value,
    }))
}

function createProductionBuyFillTrace() {
  return Object.freeze([
    Object.freeze({
      id: "production-startup",
      kind: "production-application",
      label: "Compose the real Harvester LPR runtime and run-local Operational State Store",
      source: "createHarvesterStartupContext",
    }),
    Object.freeze({
      id: "submission-lifecycle",
      kind: "production-application",
      label: "Record owned BUY submission intent and broker acknowledgement",
      source: "onOperationalStateSubmissionIntent/onOperationalStateSubmissionOutcome",
    }),
    Object.freeze({
      id: "canonical-buy-fill",
      kind: "production-application",
      label: "Persist canonical BUY Fill before applying Portfolio accounting",
      source: "createLegacyPositionReducerAccountingWorkflow.applyBuyFill",
    }),
  ])
}

function createProductionBuyFillResult({ definition, runId, input, actual }) {
  const expected = definition.then
  const assertions = createProductionBuyFillAssertions({
    actual,
    expected,
  })
  return Object.freeze({
    runId,
    strategyId: "legacy-position-reducer",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input,
    output: actual,
    expected,
    assertions: Object.freeze(assertions),
    passed: assertions.every((assertion) => assertion.passed),
    trace: createProductionBuyFillTrace(),
    diagnostics: Object.freeze([]),
    source: "production-application-workflow",
  })
}

async function cleanupProductionBuyFillFixture({ fixture }) {
  if (fixture.directory) {
    await rm(fixture.directory, {
      recursive: true,
      force: true,
    })
  }
}

export async function executeProductionBuyFillScenario({
  definition,
  runId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  if (!definition || typeof definition.id !== "string") {
    throw new TypeError("A canonical Legacy Position Reducer BUY scenario definition is required")
  }
  const scenarioInput = {
    ...definition.given.input,
    ...(input ?? {}),
  }
  const persistenceFailure = scenarioInput.persistenceFailure === true
  const fixture = await createProductionBuyFillFixture({
    persistenceFailure,
    runLocalSimulation: true,
  })
  try {
    const actual = persistenceFailure
      ? await executeFailedProductionBuyFill({
        fixture,
        input: scenarioInput,
      })
      : await executeSuccessfulProductionBuyFill({
        fixture,
        input: scenarioInput,
      })
    if (signal?.aborted) {
      throw new Error("Scenario worker was cancelled")
    }
    return createProductionBuyFillResult({
      definition,
      runId,
      input: scenarioInput,
      actual,
    })
  } finally {
    await cleanupProductionBuyFillFixture({ fixture })
  }
}
