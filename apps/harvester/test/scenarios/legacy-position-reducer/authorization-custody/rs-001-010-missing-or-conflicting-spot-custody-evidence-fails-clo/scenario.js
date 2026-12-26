import { makeCase, custodySource } from "../../scenarios/authorization-custody-factory.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody.scenario.test.js"

export const scenario = makeCase({
    id: "RS-001-010",
    name: "missing or conflicting Spot custody evidence fails closed",
    input: {
      authorizedQuantity: "1",
    },
    step: "reject-invalid-custody-evidence",
    expected: {
      missingBalanceRejected: true,
      duplicateBalanceRejected: true,
    },
    mustNot: [
      "interpret a missing base balance as zero available inventory",
      "choose one of two conflicting balances arbitrarily",
    ],
    implementation: [custodySource],
    status: "PARTIAL",
    subcases: [
      {
        id: "RS-001-010-A",
        description: "missing authorized base balance fails closed",
        status: "TEST-MAPPED",
        test: {
          file: testFile,
          title: "RS-001-010: missing or conflicting Spot custody evidence fails closed",
        },
        evidence: null,
      },
      {
        id: "RS-001-010-B",
        description: "duplicate conflicting balances for one asset fail closed",
        status: "TEST-MAPPED",
        test: {
          file: testFile,
          title: "RS-001-010: missing or conflicting Spot custody evidence fails closed",
        },
        evidence: null,
      },
      {
        id: "RS-001-010-C",
        description: "stale account snapshot age is rejected before custody is used",
        status: "BLOCKED",
        test: null,
        blocker: {
          reason: "The canonical Balance/account-snapshot contract used by this domain boundary does not expose an authoritative freshness timestamp or stale marker.",
          unblockCondition: "Define and implement an authoritative account-snapshot freshness contract in a separately approved production change, then add an application-boundary scenario.",
        },
        evidence: null,
      },
    ],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody/rs-001-010-missing-or-conflicting-spot-custody-evidence-fails-clo/execution.test.js",
    caseTestTitle: "RS-001-010 executes its canonical authorization/custody business contract through HSR",
})
