import { makeCase, workflowSource } from "../../scenarios/authorization-custody-factory.js"

export const scenario = makeCase({
    id: "RS-001-008",
    name: "external manual and startup-snapshot orders are not adopted as RS-owned",
    layer: "APPLICATION",
    input: { externalOrderClientId: "manual-order-1" },
    step: "reject-external-buy-fill",
    expected: {
      ok: false,
      portfolioPositions: 0,
      appliedFillIds: 0,
    },
    mustNot: [
      "infer RS ownership from a matching market or symbol",
      "apply an external/manual Fill to an RS Position",
    ],
    implementation: [workflowSource],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody/rs-001-008-external-manual-and-startup-snapshot-orders-are-not-ad/execution.test.js",
    caseTestTitle: "RS-001-008 executes its canonical authorization/custody business contract through HSR",
})
