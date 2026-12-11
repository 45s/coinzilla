import assert from "node:assert/strict"
import test from "node:test"

import { findDddLayerDependencyViolations } from "./ddd-layer-boundaries.js"

const layerRoots = {
  domain: "apps/example/src/domain",
  application: "apps/example/src/application",
  infrastructure: "apps/example/src/infrastructure",
  bootstrap: "apps/example/src/bootstrap",
}
const forbiddenDependencies = {
  domain: ["application", "infrastructure", "bootstrap"],
  application: ["infrastructure", "bootstrap"],
  infrastructure: ["bootstrap"],
}
const forbiddenFixtureModules = [
  {
    file: "apps/example/src/domain/policy.js",
    source: 'import "../application/use-case.js"\nimport "../infrastructure/client.js"\n',
  },
  {
    file: "apps/example/src/application/use-case.js",
    source: 'import "../infrastructure/client.js"\n',
  },
  {
    file: "apps/example/src/infrastructure/adapter.js",
    source: 'import "../bootstrap/composition.js"\n',
  },
  {
    file: "apps/example/src/bootstrap/composition.js",
    source: 'import "../infrastructure/adapter.js"\nimport "../application/use-case.js"\n',
  },
  {
    file: "apps/example/src/application/port.js",
    source: "export const port = true\n",
  },
  {
    file: "apps/example/src/infrastructure/client.js",
    source: "export const client = true\n",
  },
]

test("detects every forbidden inward dependency and preserves import evidence", () => {
  assert.deepEqual(
    findDddLayerDependencyViolations({
      layerRoots,
      forbiddenDependencies,
      modules: forbiddenFixtureModules,
    }),
    [
      {
        file: "apps/example/src/application/use-case.js",
        import: "../infrastructure/client.js",
        target: "apps/example/src/infrastructure/client.js",
        sourceLayer: "application",
        targetLayer: "infrastructure",
        rule: "application must not depend on infrastructure",
      },
      {
        file: "apps/example/src/domain/policy.js",
        import: "../application/use-case.js",
        target: "apps/example/src/application/use-case.js",
        sourceLayer: "domain",
        targetLayer: "application",
        rule: "domain must not depend on application",
      },
      {
        file: "apps/example/src/domain/policy.js",
        import: "../infrastructure/client.js",
        target: "apps/example/src/infrastructure/client.js",
        sourceLayer: "domain",
        targetLayer: "infrastructure",
        rule: "domain must not depend on infrastructure",
      },
      {
        file: "apps/example/src/infrastructure/adapter.js",
        import: "../bootstrap/composition.js",
        target: "apps/example/src/bootstrap/composition.js",
        sourceLayer: "infrastructure",
        targetLayer: "bootstrap",
        rule: "infrastructure must not depend on bootstrap",
      },
    ],
  )
})

test("allows inward dependencies and composition-root wiring", () => {
  assert.deepEqual(findDddLayerDependencyViolations({
    layerRoots,
    forbiddenDependencies,
    modules: [
      {
        file: "apps/example/src/domain/policy.js",
        source: "export const policy = true\n",
      },
      {
        file: "apps/example/src/application/use-case.js",
        source: 'import "../domain/policy.js"\n',
      },
      {
        file: "apps/example/src/infrastructure/adapter.js",
        source: 'import "../application/use-case.js"\nimport "../domain/policy.js"\n',
      },
      {
        file: "apps/example/src/bootstrap/composition.js",
        source: 'import "../application/use-case.js"\nimport "../infrastructure/adapter.js"\n',
      },
    ],
  }), [])
})

test("does not infer boundaries from unrelated paths or unresolved imports", () => {
  assert.deepEqual(findDddLayerDependencyViolations({
    layerRoots,
    forbiddenDependencies,
    modules: [
      {
        file: "apps/example/src/domain/policy.js",
        source: 'import "@coinzilla/entities"\nimport "./missing.js"\n',
      },
      {
        file: "apps/other/src/infrastructure/adapter.js",
        source: 'import "../bootstrap/composition.js"\n',
      },
    ],
  }), [])
})


test("domain rejects broker packages and exchange SDK imports, including subpaths", () => {
  const violations = findDddLayerDependencyViolations({
    modules: [{
      file: "apps/example/src/domain/policy.js",
      source: [
        'import { Broker } from "@coinzilla/brokers"',
        'import { Spot } from "@binance/connector/spot"',
        'import ccxt from "ccxt"',
        'import React from "react"',
      ].join("\n"),
    }],
    layerRoots,
    forbiddenDependencies,
    forbiddenImportSpecifiers: {
      domain: ["@coinzilla/brokers", "@binance/connector", "ccxt", "react"],
    },
  })

  assert.deepEqual(violations, [
    {
      file: "apps/example/src/domain/policy.js",
      import: "@binance/connector/spot",
      target: "@binance/connector/spot",
      sourceLayer: "domain",
      targetLayer: "external",
      rule: "domain must not import @binance/connector",
    },
    {
      file: "apps/example/src/domain/policy.js",
      import: "@coinzilla/brokers",
      target: "@coinzilla/brokers",
      sourceLayer: "domain",
      targetLayer: "external",
      rule: "domain must not import @coinzilla/brokers",
    },
    {
      file: "apps/example/src/domain/policy.js",
      import: "ccxt",
      target: "ccxt",
      sourceLayer: "domain",
      targetLayer: "external",
      rule: "domain must not import ccxt",
    },
    {
      file: "apps/example/src/domain/policy.js",
      import: "react",
      target: "react",
      sourceLayer: "domain",
      targetLayer: "external",
      rule: "domain must not import react",
    },
  ])
})
test("application workflows reject direct broker-package dependencies", () => {
  const violations = findDddLayerDependencyViolations({
    modules: [{
      file: "apps/example/src/application/submit-order.js",
      source: 'import { Broker } from "@coinzilla/brokers"',
    }],
    layerRoots,
    forbiddenDependencies,
    forbiddenImportSpecifiers: {
      application: ["@coinzilla/brokers"],
    },
  })

  assert.deepEqual(violations, [{
    file: "apps/example/src/application/submit-order.js",
    import: "@coinzilla/brokers",
    target: "@coinzilla/brokers",
    sourceLayer: "application",
    targetLayer: "external",
    rule: "application must not import @coinzilla/brokers",
  }])
})
