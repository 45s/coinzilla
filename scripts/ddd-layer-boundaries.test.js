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


const strategySourceRoot = "apps/harvester/src"
const strategyModules = [
  {
    file: "apps/harvester/src/strategies/coin-grabber/aggressive/domain/decision.js",
    source: "export const decision = true\n",
  },
  {
    file: "apps/harvester/src/strategies/coin-grabber/aggressive/use-cases/evaluate.js",
    source: 'import "../../../../shared/domain/policy.js"\n',
  },
  {
    file: "apps/harvester/src/strategies/coin-grabber/conservative/domain/decision.js",
    source: "export const decision = false\n",
  },
  {
    file: "apps/harvester/src/strategies/legacy-position-reducer/domain/decision.js",
    source: "export const decision = true\n",
  },
  {
    file: "apps/harvester/src/shared/domain/policy.js",
    source: "export const policy = true\n",
  },
  {
    file: "apps/harvester/src/shared/application/contract.js",
    source: 'import "../domain/policy.js"\n',
  },
  {
    file: "apps/harvester/src/index.js",
    source: 'import "./strategies/coin-grabber/aggressive/index.js"\n',
  },
  {
    file: "apps/harvester/src/strategies/coin-grabber/aggressive/index.js",
    source: 'export { decision } from "./domain/decision.js"\n',
  },
]

test("strategy modules cannot depend on another strategy's implementation", async () => {
  const { findStrategyBoundaryViolations } = await import("./ddd-layer-boundaries.js")
  const violations = findStrategyBoundaryViolations({
    sourceRoot: strategySourceRoot,
    modules: [
      ...strategyModules,
      {
        file: "apps/harvester/src/strategies/coin-grabber/aggressive/use-cases/cross-import.js",
        source: 'import "../../conservative/domain/decision.js"\n',
      },
    ],
  })

  assert.deepEqual(violations, [{
    file: "apps/harvester/src/strategies/coin-grabber/aggressive/use-cases/cross-import.js",
    import: "../../conservative/domain/decision.js",
    target: "apps/harvester/src/strategies/coin-grabber/conservative/domain/decision.js",
    rule: "strategy coin-grabber/aggressive must not depend on strategy coin-grabber/conservative",
  }], "A strategy defect fix must not be able to couple its implementation to another strategy's private modules.")
})

test("shared modules cannot import strategy implementations and composition uses public entrypoints", async () => {
  const { findStrategyBoundaryViolations } = await import("./ddd-layer-boundaries.js")
  const violations = findStrategyBoundaryViolations({
    sourceRoot: strategySourceRoot,
    modules: [
      ...strategyModules,
      {
        file: "apps/harvester/src/shared/domain/strategy-leak.js",
        source: 'import "../../strategies/legacy-position-reducer/domain/decision.js"\n',
      },
      {
        file: "apps/harvester/src/startup.js",
        source: 'import "./strategies/coin-grabber/aggressive/domain/decision.js"\n',
      },
    ],
  })

  assert.deepEqual(violations, [
    {
      file: "apps/harvester/src/shared/domain/strategy-leak.js",
      import: "../../strategies/legacy-position-reducer/domain/decision.js",
      target: "apps/harvester/src/strategies/legacy-position-reducer/domain/decision.js",
      rule: "shared domain must not depend on strategy legacy-position-reducer",
    },
    {
      file: "apps/harvester/src/startup.js",
      import: "./strategies/coin-grabber/aggressive/domain/decision.js",
      target: "apps/harvester/src/strategies/coin-grabber/aggressive/domain/decision.js",
      rule: "only root composition and root bootstrap may import strategy public entrypoints",
    },
  ], "Shared modules must remain strategy-neutral and application composition must use a strategy's public API.")
})

test("strategy and shared DDD layers follow inward dependency direction", async () => {
  const { findStrategyBoundaryViolations } = await import("./ddd-layer-boundaries.js")
  const violations = findStrategyBoundaryViolations({
    sourceRoot: strategySourceRoot,
    modules: [
      ...strategyModules,
      {
        file: "apps/harvester/src/strategies/coin-grabber/aggressive/domain/invalid.js",
        source: 'import "../use-cases/evaluate.js"\n',
      },
      {
        file: "apps/harvester/src/shared/domain/invalid.js",
        source: 'import "../infrastructure/adapter.js"\n',
      },
      {
        file: "apps/harvester/src/shared/infrastructure/adapter.js",
        source: "export const adapter = true\n",
      },
    ],
  })

  assert.deepEqual(violations, [
    {
      file: "apps/harvester/src/shared/domain/invalid.js",
      import: "../infrastructure/adapter.js",
      target: "apps/harvester/src/shared/infrastructure/adapter.js",
      rule: "shared domain must not depend on shared infrastructure",
    },
    {
      file: "apps/harvester/src/strategies/coin-grabber/aggressive/domain/invalid.js",
      import: "../use-cases/evaluate.js",
      target: "apps/harvester/src/strategies/coin-grabber/aggressive/use-cases/evaluate.js",
      rule: "strategy coin-grabber/aggressive domain must not depend on its use-cases layer",
    },
  ], "Every strategy and shared bounded context must enforce the same inward DDD dependency direction.")
})


test("strategy domain cannot import shared infrastructure", async () => {
  const { findStrategyBoundaryViolations } = await import("./ddd-layer-boundaries.js")
  const violations = findStrategyBoundaryViolations({
    sourceRoot: strategySourceRoot,
    modules: [
      ...strategyModules,
      {
        file: "apps/harvester/src/strategies/coin-grabber/aggressive/domain/leak.js",
        source: 'import "../../../../shared/infrastructure/adapter.js"\n',
      },
      {
        file: "apps/harvester/src/shared/infrastructure/adapter.js",
        source: "export const adapter = true\n",
      },
    ],
  })

  assert.deepEqual(violations, [{
    file: "apps/harvester/src/strategies/coin-grabber/aggressive/domain/leak.js",
    import: "../../../../shared/infrastructure/adapter.js",
    target: "apps/harvester/src/shared/infrastructure/adapter.js",
    rule: "strategy coin-grabber/aggressive domain must not depend on shared infrastructure",
  }], "Strategy Domain must not gain an indirect outward dependency through shared infrastructure.")
})


test("only root composition may import strategy public entrypoints; shared bootstrap must remain strategy-neutral", async () => {
  const { findStrategyBoundaryViolations } = await import("./ddd-layer-boundaries.js")
  const violations = findStrategyBoundaryViolations({
    sourceRoot: strategySourceRoot,
    modules: [
      ...strategyModules,
      {
        file: "apps/harvester/src/shared/bootstrap/composition.js",
        source: 'import "../../strategies/coin-grabber/aggressive/index.js"\n',
      },
      {
        file: "apps/harvester/src/bootstrap/start-harvester/shutdown-lifecycle.js",
        source: 'import "../../strategies/coin-grabber/aggressive/index.js"\n',
      },
      {
        file: "apps/harvester/src/bootstrap/private-import.js",
        source: 'import "../strategies/coin-grabber/aggressive/domain/decision.js"\n',
      },
      {
        file: "apps/harvester/src/use-cases/dispatch.js",
        source: 'import "../strategies/coin-grabber/aggressive/index.js"\n',
      },
    ],
  })

  assert.deepEqual(violations, [{
    file: "apps/harvester/src/bootstrap/private-import.js",
    import: "../strategies/coin-grabber/aggressive/domain/decision.js",
    target: "apps/harvester/src/strategies/coin-grabber/aggressive/domain/decision.js",
    rule: "composition outside strategies must import coin-grabber/aggressive through its public index.js",
  }, {
    file: "apps/harvester/src/shared/bootstrap/composition.js",
    import: "../../strategies/coin-grabber/aggressive/index.js",
    target: "apps/harvester/src/strategies/coin-grabber/aggressive/index.js",
    rule: "shared bootstrap must not depend on strategy coin-grabber/aggressive",
  }, {
    file: "apps/harvester/src/use-cases/dispatch.js",
    import: "../strategies/coin-grabber/aggressive/index.js",
    target: "apps/harvester/src/strategies/coin-grabber/aggressive/index.js",
    rule: "only root composition and root bootstrap may import strategy public entrypoints",
  }], "Strategy contracts may be composed only by the application root and root bootstrap; shared bootstrap must remain neutral.")
})


test("allows an exact documented and unexpired DDD boundary exception", () => {
  const modules = [
    {
      file: "apps/example/src/domain/policy.js",
      source: 'import "../infrastructure/client.js"\n',
    },
    {
      file: "apps/example/src/infrastructure/client.js",
      source: "export const client = true\n",
    },
  ]
  assert.deepEqual(findDddLayerDependencyViolations({
    layerRoots,
    forbiddenDependencies,
    modules,
    exceptions: [{
      file: "apps/example/src/domain/policy.js",
      import: "../infrastructure/client.js",
      target: "apps/example/src/infrastructure/client.js",
      sourceLayer: "domain",
      targetLayer: "infrastructure",
      owner: "example-domain",
      reason: "Temporary adapter bridge while a stable application port is introduced.",
      trackingIssue: "https://github.com/45s/coinzilla/issues/2332",
      expiresOn: "2099-12-31",
    }],
  }), [])
})

test("does not suppress a forbidden edge with an expired DDD exception", () => {
  const modules = [
    {
      file: "apps/example/src/domain/policy.js",
      source: 'import "../infrastructure/client.js"\n',
    },
    {
      file: "apps/example/src/infrastructure/client.js",
      source: "export const client = true\n",
    },
  ]
  const violations = findDddLayerDependencyViolations({
    layerRoots,
    forbiddenDependencies,
    modules,
    exceptions: [{
      file: "apps/example/src/domain/policy.js",
      import: "../infrastructure/client.js",
      target: "apps/example/src/infrastructure/client.js",
      sourceLayer: "domain",
      targetLayer: "infrastructure",
      owner: "example-domain",
      reason: "Expired bridge.",
      trackingIssue: "https://github.com/45s/coinzilla/issues/2332",
      expiresOn: "2000-01-01",
    }],
  })
  assert.equal(violations.length, 1)
  assert.equal(violations[0].rule, "domain must not depend on infrastructure")
})
