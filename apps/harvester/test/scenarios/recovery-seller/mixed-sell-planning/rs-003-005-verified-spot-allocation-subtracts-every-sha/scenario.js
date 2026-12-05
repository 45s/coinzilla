import { defineScenario } from "../../../shared/define-scenario.js"
import { createSpotAllocationScenario, testFile, withHsrExecution } from "../../scenarios/mixed-sell-planning-factory.js"

export const scenario = defineScenario(withHsrExecution(createSpotAllocationScenario({
    id: "RS-003-005",
    name: "verified Spot allocation subtracts every shared Portfolio position across markets and strategies",
    input: {
      spotFreeQuantity: "5",
      spotLockedQuantity: "0.5",
      acquisitions: [
        {
          symbol: "ZROUSDT",
          quoteCode: "USDT",
          tradeId: "cg-zro-usdt",
          positionId: "cg-zro-usdt-position",
          strategy: "CG",
          quantity: "2",
          quoteQuantity: "20",
        },
        {
          symbol: "ZROFDUSD",
          quoteCode: "FDUSD",
          tradeId: "rs-zro-fdusd",
          positionId: "rs-zro-fdusd-position",
          strategy: "RS",
          quantity: "3",
          quoteQuantity: "30",
        },
      ],
      legacyPositions: [
        {
          symbol: "ZROUSDT",
          quoteCode: "USDT",
          originalQuantity: "40",
          remainingQuantity: "40",
        },
        {
          symbol: "ZROFDUSD",
          quoteCode: "FDUSD",
          originalQuantity: "10",
          remainingQuantity: "10",
        },
      ],
    },
    expected: {
      allocations: [{
        assetId: "binance:ZRO",
        amount: "0.5",
      }],
    },
    subcases: [{
      id: "RS-003-005-A",
      description: "aggregate all CG and RS Portfolio base quantities across markets before legacy Spot allocation",
      status: "TEST-MAPPED",
      test: {
        file: testFile,
        title: "RS-003-005: verified Spot allocation subtracts every shared Portfolio position across markets and strategies",
      },
      evidence: null,
    }],
  })))
