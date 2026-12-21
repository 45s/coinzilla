import { makeCase, custodySource } from "../../scenarios/authorization-custody-factory.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody.scenario.test.js"

export const scenario = makeCase({
    id: "RS-001-014",
    name: "missing balances and Spot custody below aggregate Portfolio base fail closed",
    input: {
      authorizedQuantity: "1",
      portfolioQuantity: "2",
      spotTotal: "1.99",
    },
    step: "reject-incomplete-or-short-custody",
    expected: {
      missingBalanceRejected: true,
      portfolioCustodyShortfallRejected: true,
    },
    mustNot: [
      "infer Spot quantity from EARN or off-Spot inventory",
      "sell base already attributed to the shared Portfolio",
    ],
    implementation: [custodySource],
    status: "PARTIAL",
    subcases: [
      {
        id: "RS-001-014-A",
        description: "missing authorized Spot balance fails closed",
        status: "TEST-MAPPED",
        test: {
          file: testFile,
          title: "RS-001-014: missing balances and Spot custody below aggregate Portfolio base fail closed",
        },
        evidence: null,
      },
      {
        id: "RS-001-014-B",
        description: "Spot total below aggregate Portfolio base fails closed",
        status: "TEST-MAPPED",
        test: {
          file: testFile,
          title: "RS-001-014: missing balances and Spot custody below aggregate Portfolio base fail closed",
        },
        evidence: null,
      },
      {
        id: "RS-001-014-C",
        description: "stale or incomplete snapshot freshness metadata fails closed",
        status: "BLOCKED",
        test: null,
        blocker: {
          reason: "The current account snapshot interface has no authoritative freshness/completeness contract.",
          unblockCondition: "Add an approved freshness/completeness contract at the account snapshot boundary and test its rejection behavior.",
        },
        evidence: null,
      },
    ],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody/rs-001-014-missing-balances-and-spot-custody-below-aggregate-port/execution.test.js",
    caseTestTitle: "RS-001-014 executes its canonical authorization/custody business contract through HSR",
})
