import { makeScenario } from "../../scenarios/production-buy-fill-factory.js"

export const scenario = makeScenario({
    id: "RS-002-023",
    name: "a failed durable BUY Fill append leaves the RS Portfolio unchanged",
    testTitle: "RS-002-023: the canonical DSR scenario keeps Portfolio unchanged when durable BUY Fill append fails",
    input: {
      market: "LINEAUSDT",
      grossBase: "7000",
      baseCommission: "7",
      netBase: "6993",
      actualQuoteCost: "11.494",
      persistenceFailure: true,
      strategyId: "RS_recoverySeller",
      positionId: "rs-position-linea-1",
      cycleId: "rs-cycle-linea-1",
    },
    expected: {
      durableFillCount: 0,
      applied: false,
      positionExists: false,
      portfolioUnchanged: true,
    },
    mustNot: [
      "advance the RS Portfolio after durable fill persistence fails",
      "report the Fill as applied after an append failure",
      "retry the broker operation or create a second order from this scenario",
    ],
      caseTestFile: "apps/harvester/test/scenarios/recovery-seller/production-buy-fill/rs-002-023-failed-durable-buy-fill-append-leaves-the-rs-portfolio-unchanged/execution.test.js",
    testTitle: "RS-002-023 executes the production BUY Fill durability contract through HSR",
})
