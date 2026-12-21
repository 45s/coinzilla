import { makeCase, custodySource, allocatorSource } from "../../scenarios/authorization-custody-factory.js"

export const scenario = makeCase({
    id: "RS-001-007",
    name: "a SELL larger than verified Spot quantity is blocked without consuming off-Spot inventory",
    input: {
      spotTotal: "0.005",
      portfolioQuantity: "0",
      authorizedQuantity: "1",
      requestedSellQuantity: "0.01",
    },
    step: "block-sell-above-verified-spot",
    expected: {
      verifiedSpotQuantity: "0.005",
      allocationOk: false,
      errorName: "RangeError",
    },
    mustNot: [
      "increase the SELL quantity with EARN or off-Spot inventory",
      "silently treat the unverified remainder as available base",
    ],
    implementation: [custodySource, allocatorSource],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody/rs-001-007-a-sell-larger-than-verified-spot-quantity-is-blocked-w/execution.test.js",
    caseTestTitle: "RS-001-007 executes its canonical authorization/custody business contract through HSR",
})
