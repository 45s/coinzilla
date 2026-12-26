import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting.scenario.test.js"

export const scenario = makeBuyCase({
    id: "RS-002-010",
    name: "zero commission and multiple supported commission records are accounted exactly",
    stepType: "apply-recovery-buy-fee-record-scenarios",
    input: {
      zeroCommission: {
        originalQuantity: "1",
        fills: [{
          tradeId: "rs-zero-fee-buy-fill",
          price: "10",
          quantity: "1",
          quoteQuantity: "10",
        }],
      },
      multipleFeeRecords: {
        originalQuantity: "1",
        fills: [{
          tradeId: "rs-multiple-fee-buy-fill",
          price: "10",
          quantity: "1",
          quoteQuantity: "10",
          baseCommissions: ["0.001", "0.002"],
          quoteCommissions: ["0.01", "0.02"],
        }],
      },
    },
    expected: {
      zeroCommission: {
        appliedFillIds: 1,
        position: {
          quantity: "1",
          spent: "10",
        },
        executionQuantity: "1",
        executionVwap: "10",
      },
      multipleFeeRecords: {
        appliedFillIds: 1,
        position: {
          quantity: "0.997",
          spent: "10.03",
        },
        executionQuantity: "1",
        executionVwap: "10",
      },
    },
    subcases: [
      {
        id: "RS-002-010-A",
        description: "a canonical BUY Fill with no commission records preserves gross base and quote amounts",
        status: "TEST-MAPPED",
        test: {
          file: testFile,
          title: "RS-002-010: zero commission and multiple supported commission records are accounted exactly",
        },
        evidence: null,
      },
      {
        id: "RS-002-010-B",
        description: "multiple supported base and quote commission records are summed exactly by asset",
        status: "TEST-MAPPED",
        test: {
          file: testFile,
          title: "RS-002-010: zero commission and multiple supported commission records are accounted exactly",
        },
        evidence: null,
      },
    ],
    rules: ["RS_BUY_NET_BASE_AFTER_FEES", "RS_BUY_ACTUAL_QUOTE_COST"],
    invariants: ["RS_QUANTITY_CONSERVATION", "RS_FINANCIAL_CONSERVATION"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-010-zero-commission-and-multiple-supported-commissio/execution.test.js",
    caseTestTitle: "RS-002-010 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
