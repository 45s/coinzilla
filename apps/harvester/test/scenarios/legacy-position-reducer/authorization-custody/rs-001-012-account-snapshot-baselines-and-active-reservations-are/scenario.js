import { makeCase, allocatorSource } from "../../scenarios/authorization-custody-factory.js"

export const scenario = makeCase({
    id: "RS-001-012",
    name: "account snapshot baselines and active reservations are not subtracted twice",
    input: {
      quoteFreeBalance: "100",
      baseFreeBalance: "5",
      activeBaseQuantity: "7",
      portfolioBaseBalance: "5",
      portfolioBaseBalanceBaseline: "5",
      additionalTrackedBaseBalance: "2",
      additionalTrackedBaseBalanceBaseline: "2",
      committedBase: "1",
      committedBaseBalance: "1",
      committedBaseBalanceBaseline: "0",
      requestedSellQuantity: "4",
    },
    step: "allocate-base-commitment",
    expected: {
      executableActionCount: 1,
      deferredActionCount: 0,
      remainingBaseBalance: "0",
      remainingActiveBase: "2",
    },
    mustNot: [
      "subtract snapshot-relative Portfolio or legacy baselines twice",
      "release or ignore a current active base reservation",
    ],
    implementation: [allocatorSource, "apps/harvester/src/use-cases/strategy-account-balance-context.js"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody/rs-001-012-account-snapshot-baselines-and-active-reservations-are/execution.test.js",
    caseTestTitle: "RS-001-012 executes its canonical authorization/custody business contract through HSR",
})
