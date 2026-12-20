import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-002-buy-policy-blocks-known-readiness-failures-and-l/execution.test.js"

export const scenario = makeBuyCase({
    id: "RS-002-002",
    name: "BUY policy blocks known stops, waits for incomplete reconciliation and latches STOP for missing or orphaned evidence",
    layer: "DOMAIN",
    stepType: "evaluate-recovery-buy-policy-scenario",
    input: {
      cases: [
        {
          id: "operator-stopped",
          overrides: { strategyStopped: true },
        },
        {
          id: "market-paused",
          overrides: { marketPaused: true },
        },
        {
          id: "reconciliation-incomplete",
          overrides: { reconciliationComplete: false },
        },
        {
          id: "missing-readiness",
          overrides: { reconciliationComplete: undefined },
        },
        {
          id: "invalid-market-metadata",
          overrides: { marketMetadata: null },
        },
      ],
    },
    expected: {
      cases: [
        {
          id: "operator-stopped",
          outcome: "BLOCK",
          reasonCode: "STRATEGY_STOPPED",
          action: null,
          stopStatus: "CLEAR",
          orderIdentity: null,
        },
        {
          id: "market-paused",
          outcome: "BLOCK",
          reasonCode: "MARKET_PAUSED",
          action: null,
          stopStatus: "CLEAR",
          orderIdentity: null,
        },
        {
          id: "reconciliation-incomplete",
          outcome: "WAIT",
          reasonCode: "RECONCILIATION_INCOMPLETE",
          action: null,
          stopStatus: "CLEAR",
          orderIdentity: null,
        },
        {
          id: "missing-readiness",
          outcome: "BLOCK",
          reasonCode: "UNEXPECTED_OR_UNMODELED_CONDITION",
          action: null,
          stopStatus: "STOPPED",
          orderIdentity: null,
        },
        {
          id: "invalid-market-metadata",
          outcome: "BLOCK",
          reasonCode: "UNEXPECTED_OR_UNMODELED_CONDITION",
          action: null,
          stopStatus: "STOPPED",
          orderIdentity: null,
        },
      ],
    },
    rules: ["RS_BUY_READINESS_REQUIRED", "RS_UNKNOWN_OUTCOME_NO_RETRY"],
    status: "PARTIAL",
    subcases: [
      {
        id: "RS-002-002-A",
        description: "readiness, missing-evidence and orphaned-commitment gates",
        status: "TEST-MAPPED",
        test: {
          file: testFile,
          title: "RS-002-002 executes its canonical LPR readiness WAIT behavior through HSR",
        },
        evidence: null,
      },
      {
        id: "RS-002-002-B",
        description: "authorization, legacy-basis and authoritative account-snapshot gates",
        status: "BLOCKED",
        test: null,
        blocker: {
          reason: "The BUY policy evaluator does not own the operator legacy-basis or account-snapshot contract; the scenario runner has not yet composed the real authorization and account-snapshot application boundary.",
          unblockCondition: "Add a composed application scenario through the real legacy authorization/custody context and shared action authorizer, proving missing/invalid basis and missing/stale account snapshots produce zero BUY submissions.",
        },
        evidence: null,
      },
    ],
      caseTestFile: "apps/harvester/test/scenarios/recovery-seller/buy-accounting/rs-002-002-buy-policy-blocks-known-readiness-failures-and-l/execution.test.js",
    caseTestTitle: "RS-002-002 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
