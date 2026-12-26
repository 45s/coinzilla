import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting.scenario.test.js"

export const scenario = makeBuyCase({
    id: "RS-002-006",
    name: "a partial BUY Fill accounts only confirmed quantity and cost while the remaining commitment stays reserved",
    input: {
      originalQuantity: "1",
      fills: [{
        tradeId: "rs-partial-buy-fill",
        price: "10",
        quantity: "0.4",
        quoteQuantity: "4",
        baseCommission: "0.0004",
      }],
    },
    expected: {
      appliedFillIds: 1,
      position: {
        quantity: "0.3996",
        spent: "4",
      },
      executionQuantity: "0.4",
      executionVwap: "10",
    },
    status: "PARTIAL",
    subcases: [
      {
        id: "RS-002-006-A",
        description: "the confirmed partial Fill changes only net acquired RS quantity and actual quote cost",
        status: "TEST-MAPPED",
        test: {
          file: testFile,
          title: "RS-002-006: a partial BUY Fill accounts only confirmed quantity and cost while the remaining commitment stays reserved",
        },
        evidence: null,
      },
      {
        id: "RS-002-006-B",
        description: "the unfilled portion of an OPEN or PARTIALLY_FILLED BUY remains reserved in the shared account allocator",
        status: "TEST-MAPPED",
        test: {
          file: "src/use-cases/create-recovery-seller-action-authorizer.test.js",
          title: "RS-002-006-B: keeps the unfilled portion of a partially filled RS BUY reserved in account allocation",
        },
        evidence: null,
      },
    ],
    rules: ["RS_BUY_CONFIRMED_FILL_ONLY", "RS_ACCOUNT_QUOTE_RESERVATION"],
    invariants: ["RS_RESERVATION_CONSERVATION"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-006-a-partial-buy-fill-accounts-only-confirmed-quant/execution.test.js",
    caseTestTitle: "RS-002-006 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
