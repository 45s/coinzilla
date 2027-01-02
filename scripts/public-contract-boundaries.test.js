import assert from "node:assert/strict"
import test from "node:test"

import { findPrivateBoundedContextImportViolations } from "./public-contract-boundaries.js"

const contexts = [
  {
    id: "orders",
    sourceRoots: ["apps/example/src/orders"],
    publicEntrypoints: ["apps/example/src/orders/index.js"],
  },
  {
    id: "inventory",
    sourceRoots: ["apps/example/src/inventory"],
    publicEntrypoints: ["apps/example/src/inventory/index.js"],
  },
]

test("allows cross-context imports through declared public entrypoints", () => {
  assert.deepEqual(findPrivateBoundedContextImportViolations({
    contexts,
    modules: [
      {
        file: "apps/example/src/orders/index.js",
        source: "export const api = true",
      },
      {
        file: "apps/example/src/inventory/index.js",
        source: 'export { api } from "../orders/index.js"',
      },
    ],
  }), [])
})

test("rejects cross-context imports into private implementation files", () => {
  assert.deepEqual(findPrivateBoundedContextImportViolations({
    contexts,
    modules: [
      {
        file: "apps/example/src/orders/index.js",
        source: "export const api = true",
      },
      {
        file: "apps/example/src/orders/domain/policy.js",
        source: "export const policy = true",
      },
      {
        file: "apps/example/src/inventory/index.js",
        source: 'import "../orders/domain/policy.js"',
      },
    ],
  }), [{
    file: "apps/example/src/inventory/index.js",
    import: "../orders/domain/policy.js",
    target: "apps/example/src/orders/domain/policy.js",
    sourceContext: "inventory",
    targetContext: "orders",
    rule: "context inventory must import context orders through a declared public entrypoint",
  }])
})

test("allows private imports within the same bounded context", () => {
  assert.deepEqual(findPrivateBoundedContextImportViolations({
    contexts,
    modules: [
      {
        file: "apps/example/src/orders/domain/policy.js",
        source: "export const policy = true",
      },
      {
        file: "apps/example/src/orders/application/use-case.js",
        source: 'import "../domain/policy.js"',
      },
    ],
  }), [])
})


test("uses the most specific owner for nested context source roots", () => {
  const nestedContexts = [
    {
      id: "application",
      sourceRoots: ["apps/example/src"],
      publicEntrypoints: ["apps/example/src/index.js"],
    },
    {
      id: "billing",
      sourceRoots: ["apps/example/src/billing"],
      publicEntrypoints: ["apps/example/src/billing/index.js"],
    },
    {
      id: "catalog",
      sourceRoots: ["apps/example/src/catalog"],
      publicEntrypoints: ["apps/example/src/catalog/index.js"],
    },
  ]
  const violations = findPrivateBoundedContextImportViolations({
    contexts: nestedContexts,
    modules: [
      {
        file: "apps/example/src/catalog/index.js",
        source: 'import "../billing/domain/policy.js"',
      },
      {
        file: "apps/example/src/billing/index.js",
        source: "export const api = true",
      },
      {
        file: "apps/example/src/billing/domain/policy.js",
        source: "export const policy = true",
      },
    ],
  })

  assert.equal(violations.length, 1)
  assert.equal(violations[0].sourceContext, "catalog")
  assert.equal(violations[0].targetContext, "billing")
})

test("rejects composition imports that bypass another context's public entrypoint", () => {
  const compositionContexts = [
    {
      id: "composition",
      sourceRoots: ["apps/example/src/composition"],
      publicEntrypoints: ["apps/example/src/composition/index.js"],
    },
    ...contexts,
  ]
  const violations = findPrivateBoundedContextImportViolations({
    contexts: compositionContexts,
    modules: [
      {
        file: "apps/example/src/composition/index.js",
        source: 'import "../orders/domain/policy.js"',
      },
      {
        file: "apps/example/src/orders/domain/policy.js",
        source: "export const policy = true",
      },
      {
        file: "apps/example/src/orders/index.js",
        source: "export const api = true",
      },
    ],
  })

  assert.equal(violations.length, 1)
  assert.equal(violations[0].sourceContext, "composition")
  assert.equal(violations[0].targetContext, "orders")
})


test("allows workspace package imports through their declared root entrypoints", () => {
  const packageContexts = [
    {
      id: "orders",
      workspace: "orders",
      sourceRoots: ["apps/example/src/orders"],
      publicEntrypoints: ["apps/example/src/orders/index.js"],
    },
    {
      id: "inventory",
      workspace: "inventory",
      sourceRoots: ["packages/inventory/src"],
      publicEntrypoints: ["packages/inventory/src/index.js"],
    },
  ]
  const violations = findPrivateBoundedContextImportViolations({
    contexts: packageContexts,
    workspaces: [
      {
        id: "orders",
        path: "apps/example",
        package: "@example/orders",
      },
      {
        id: "inventory",
        path: "packages/inventory",
        package: "@example/inventory",
      },
    ],
    modules: [
      {
        file: "apps/example/src/orders/index.js",
        source: 'import "@example/inventory"',
      },
      {
        file: "packages/inventory/src/index.js",
        source: "export const api = true",
      },
    ],
  })

  assert.deepEqual(violations, [])
})

test("rejects workspace package subpath imports that are not declared public", () => {
  const packageContexts = [
    {
      id: "orders",
      workspace: "orders",
      sourceRoots: ["apps/example/src/orders"],
      publicEntrypoints: ["apps/example/src/orders/index.js"],
    },
    {
      id: "inventory",
      workspace: "inventory",
      sourceRoots: ["packages/inventory/src"],
      publicEntrypoints: ["packages/inventory/src/index.js"],
    },
  ]
  const violations = findPrivateBoundedContextImportViolations({
    contexts: packageContexts,
    workspaces: [
      {
        id: "orders",
        path: "apps/example",
        package: "@example/orders",
      },
      {
        id: "inventory",
        path: "packages/inventory",
        package: "@example/inventory",
      },
    ],
    modules: [
      {
        file: "apps/example/src/orders/index.js",
        source: 'import "@example/inventory/domain/policy"',
      },
      {
        file: "packages/inventory/src/index.js",
        source: "export const api = true",
      },
      {
        file: "packages/inventory/src/domain/policy.js",
        source: "export const policy = true",
      },
    ],
  })

  assert.equal(violations.length, 1)
  assert.equal(violations[0].sourceContext, "orders")
  assert.equal(violations[0].targetContext, "inventory")
  assert.equal(violations[0].import, "@example/inventory/domain/policy")
})


test("rejects unresolved relative imports from owned contexts", () => {
  const violations = findPrivateBoundedContextImportViolations({
    contexts,
    modules: [
      {
        file: "apps/example/src/orders/index.js",
        source: 'import "./missing.js"',
      },
    ],
  })

  assert.equal(violations.length, 1)
  assert.equal(violations[0].target, "<unresolved relative import>")
  assert.equal(violations[0].sourceContext, "orders")
})


test("allows the two explicit scenario-runner test support imports", () => {
  const violations = findPrivateBoundedContextImportViolations({
    contexts,
    modules: [
      {
        file: "apps/example/src/orders/index.js",
        source: 'import "../../../test/scenarios/shared/worker-adapters.js"',
      },
    ],
  })

  assert.deepEqual(violations, [])
})

test("selects the most specific matching root, not an unrelated longer root", () => {
  const nestedContexts = [
    {
      id: "host",
      sourceRoots: [
        "apps/example/src",
        "apps/example/src/infrastructure/a/very/deep/root",
      ],
      publicEntrypoints: ["apps/example/src/index.js"],
    },
    {
      id: "shared",
      sourceRoots: ["apps/example/src/shared"],
      publicEntrypoints: ["apps/example/src/shared/index.js"],
    },
    {
      id: "feature",
      sourceRoots: ["apps/example/src/feature"],
      publicEntrypoints: ["apps/example/src/feature/index.js"],
    },
  ]
  const violations = findPrivateBoundedContextImportViolations({
    contexts: nestedContexts,
    modules: [
      {
        file: "apps/example/src/feature/index.js",
        source: 'import "../shared/private-policy.js"',
      },
      {
        file: "apps/example/src/shared/index.js",
        source: "export const api = true",
      },
      {
        file: "apps/example/src/shared/private-policy.js",
        source: "export const policy = true",
      },
    ],
  })

  assert.equal(violations.length, 1)
  assert.equal(violations[0].targetContext, "shared")
})


test("allows workspace package subpaths only when the resolved file is registered", () => {
  const packageContexts = [
    {
      id: "orders",
      workspace: "orders",
      sourceRoots: ["apps/example/src/orders"],
      publicEntrypoints: ["apps/example/src/orders/index.js"],
    },
    {
      id: "inventory",
      workspace: "inventory",
      sourceRoots: ["packages/inventory/src"],
      publicEntrypoints: [
        "packages/inventory/src/index.js",
        "packages/inventory/src/domain/policy.js",
      ],
    },
  ]
  const violations = findPrivateBoundedContextImportViolations({
    contexts: packageContexts,
    workspaces: [
      {
        id: "orders",
        path: "apps/example",
        package: "@example/orders",
      },
      {
        id: "inventory",
        path: "packages/inventory",
        package: "@example/inventory",
      },
    ],
    modules: [
      {
        file: "apps/example/src/orders/index.js",
        source: 'import "@example/inventory/domain/policy"',
      },
      {
        file: "packages/inventory/src/index.js",
        source: "export const api = true",
      },
      {
        file: "packages/inventory/src/domain/policy.js",
        source: "export const policy = true",
      },
    ],
  })

  assert.deepEqual(violations, [])
})


test("rejects private package subpaths between bounded contexts in the same workspace", () => {
  const harvesterContexts = [
    {
      id: "host",
      workspace: "harvester",
      sourceRoots: ["apps/example/src/bootstrap"],
      publicEntrypoints: ["apps/example/src/bootstrap/index.js"],
    },
    {
      id: "ledger",
      workspace: "harvester",
      sourceRoots: ["apps/example/src/ledger"],
      publicEntrypoints: ["apps/example/src/ledger/index.js"],
    },
  ]
  const violations = findPrivateBoundedContextImportViolations({
    contexts: harvesterContexts,
    workspaces: [{
      id: "harvester",
      path: "apps/example",
      package: "@example/harvester",
    }],
    modules: [
      {
        file: "apps/example/src/bootstrap/index.js",
        source: 'import "@example/harvester/ledger/infrastructure/private-store"',
      },
      {
        file: "apps/example/src/ledger/index.js",
        source: "export const api = true",
      },
      {
        file: "apps/example/src/ledger/infrastructure/private-store.js",
        source: "export const store = true",
      },
    ],
  })

  assert.equal(violations.length, 1)
  assert.equal(violations[0].sourceContext, "host")
  assert.equal(violations[0].targetContext, "ledger")
  assert.equal(violations[0].target, "apps/example/src/ledger/infrastructure/private-store.js")
})


test("rejects unresolved workspace package imports instead of treating them as public", () => {
  const packageContexts = [{
    id: "orders",
    workspace: "orders",
    sourceRoots: ["apps/example/src/orders"],
    publicEntrypoints: ["apps/example/src/orders/index.js"],
  }]
  const violations = findPrivateBoundedContextImportViolations({
    contexts: packageContexts,
    workspaces: [{
      id: "orders",
      path: "apps/example",
      package: "@example/orders",
    }],
    modules: [{
      file: "apps/example/src/orders/index.js",
      source: 'import "@example/orders/missing/private-module"',
    }],
  })

  assert.equal(violations.length, 1)
  assert.equal(violations[0].targetContext, "unknown")
  assert.match(violations[0].rule, /unresolved workspace import/)
})
