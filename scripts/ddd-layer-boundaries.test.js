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
