import { makeCase, basisSource } from "../../scenarios/authorization-custody-factory.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody.scenario.test.js"

export const scenario = makeCase({
    id: "RS-001-003",
    name: "missing, zero, negative or malformed legacy basis fails closed",
    input: {
      cases: [
        {
          id: "missing-invested",
          input: {
            quantity: "10",
          },
        },
        {
          id: "zero-invested",
          input: {
            invested: "0",
            quantity: "10",
          },
        },
        {
          id: "negative-invested",
          input: {
            invested: "-1",
            quantity: "10",
          },
        },
        {
          id: "malformed-invested",
          input: {
            invested: "invalid",
            quantity: "10",
          },
        },
        {
          id: "missing-quantity",
          input: {
            invested: "50",
          },
        },
        {
          id: "zero-quantity",
          input: {
            invested: "50",
            quantity: "0",
          },
        },
        {
          id: "negative-quantity",
          input: {
            invested: "50",
            quantity: "-10",
          },
        },
        {
          id: "malformed-quantity",
          input: {
            invested: "50",
            quantity: "invalid",
          },
        },
      ],
    },
    step: "create-legacy-position",
    expected: {
      cases: [
        {
          id: "missing-invested",
          errorName: "TypeError",
          averageCost: null,
        },
        {
          id: "zero-invested",
          errorName: "RangeError",
          averageCost: null,
        },
        {
          id: "negative-invested",
          errorName: "RangeError",
          averageCost: null,
        },
        {
          id: "malformed-invested",
          errorName: "TypeError",
          averageCost: null,
        },
        {
          id: "missing-quantity",
          errorName: "TypeError",
          averageCost: null,
        },
        {
          id: "zero-quantity",
          errorName: "RangeError",
          averageCost: null,
        },
        {
          id: "negative-quantity",
          errorName: "RangeError",
          averageCost: null,
        },
        {
          id: "malformed-quantity",
          errorName: "TypeError",
          averageCost: null,
        },
      ],
    },
    mustNot: [
      "create a zero-cost or negative-cost legacy Position",
      "normalize missing or malformed invested/quantity values",
      "replace invalid basis with current market value or wallet balance",
    ],
    implementation: [basisSource],
    status: "TEST-MAPPED",
    subcases: [
      ...[
        ["A", "missing invested amount is rejected"],
        ["B", "zero invested amount is rejected"],
        ["C", "negative invested amount is rejected"],
        ["D", "malformed invested amount is rejected"],
        ["E", "missing original quantity is rejected"],
        ["F", "zero original quantity is rejected"],
        ["G", "negative original quantity is rejected"],
        ["H", "malformed original quantity is rejected"],
      ].map(([suffix, description]) => ({
        id: `RS-001-003-${suffix}`,
        description,
        status: "TEST-MAPPED",
        test: {
          file: testFile,
          title: "RS-001-003: missing, zero, negative or malformed legacy basis fails closed",
        },
        evidence: null,
      })),
    ],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody/rs-001-003-missing-zero-negative-or-malformed-legacy-basis-fails-/execution.test.js",
    caseTestTitle: "RS-001-003 executes its canonical authorization/custody business contract through HSR",
})
