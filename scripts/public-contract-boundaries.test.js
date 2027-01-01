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
      { file: "apps/example/src/orders/index.js", source: "export const api = true" },
      { file: "apps/example/src/inventory/index.js", source: 'export { api } from "../orders/index.js"' },
    ],
  }), [])
})

test("rejects cross-context imports into private implementation files", () => {
  assert.deepEqual(findPrivateBoundedContextImportViolations({
    contexts,
    modules: [
      { file: "apps/example/src/orders/index.js", source: "export const api = true" },
      { file: "apps/example/src/orders/domain/policy.js", source: "export const policy = true" },
      { file: "apps/example/src/inventory/index.js", source: 'import "../orders/domain/policy.js"' },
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
      { file: "apps/example/src/orders/domain/policy.js", source: "export const policy = true" },
      { file: "apps/example/src/orders/application/use-case.js", source: 'import "../domain/policy.js"' },
    ],
  }), [])
})
