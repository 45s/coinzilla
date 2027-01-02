import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { findArchitectureRegistryViolations } from "./architecture-ownership-registry.js"

const createFixture = (registry) => {
  const root = mkdtempSync(join(tmpdir(), "coinzilla-architecture-registry-"))
  mkdirSync(join(root, "app/src/domain"), { recursive: true })
  mkdirSync(join(root, "app/docs"), { recursive: true })
  mkdirSync(join(root, "app/test"), { recursive: true })
  writeFileSync(join(root, "package.json"), "{}\n")
  writeFileSync(
    join(root, "app/package.json"),
    JSON.stringify({
      name: "@example/app",
      scripts: {
        test: "node --test",
      },
    }),
  )
  writeFileSync(join(root, "app/AGENTS.md"), "# App\n")
  writeFileSync(join(root, "app/docs/README.md"), "# Docs\n")
  writeFileSync(join(root, "app/test/domain.test.js"), "export {}\n")
  writeFileSync(join(root, "app/src/domain/index.js"), "export {}\n")
  mkdirSync(join(root, "architecture"), { recursive: true })
  writeFileSync(join(root, "architecture/ownership-registry.json"), JSON.stringify(registry))
  return root
}

const validRegistry = {
  version: 1,
  workspaces: [
    {
      id: "example",
      path: "app",
      package: "@example/app",
      documentation: ["app/AGENTS.md", "app/docs/README.md"],
      verification: ["pnpm --filter @example/app test"],
    },
  ],
  functionalTestCatalog: {
    scenarioCatalog: "app/docs/README.md",
    harvesterDomainInventory: "app/docs/README.md",
  },
  architecturePolicies: {
    harvester: {
      sourceRoot: "app/src",
      layerRoots: {
        domain: ["app/src/domain"],
      },
      forbiddenDependencies: {
        domain: [],
      },
      exceptions: [],
      forbiddenImportSpecifiers: {
        domain: ["react"],
      },
    },
    systemUi: {
      sourceRoot: "app/src",
      featureRoot: "app/src/domain",
      layers: ["domain", "application", "presentation"],
      layerDirectoryNames: {
        domain: ["domain"],
      },
      frameworkIndependentLayers: ["domain", "application"],
      frameworkPackagePrefixes: ["@angular", "rxjs"],
      forbiddenDependencies: {
        domain: ["application", "presentation"],
      },
      runtimeGlobals: ["window"],
      presentationRuntimeGlobals: ["document"],
    },
  },
  functionalRequirements: [
    {
      id: "example.behavior",
      owner: "example-domain",
      requirement: "Example behavior is verified through its owning context.",
      source: ["app/src/domain"],
      tests: ["app/test/domain.test.js"],
      documentation: ["app/docs/README.md"],
      verification: ["pnpm --filter @example/app test"],
    },
  ],
  contexts: [
    {
      id: "example-domain",
      workspace: "example",
      sourceRoots: ["app/src/domain"],
      publicContracts: ["domain API"],
      publicEntrypoints: ["app/src/domain/index.js"],
      documentation: ["app/docs"],
      tests: ["app/test/domain.test.js"],
      verification: ["pnpm --filter @example/app test"],
    },
  ],
}

test("accepts a registry whose ownership and verification paths exist", (t) => {
  const root = createFixture(validRegistry)
  t.after(() => rmSync(root, {
    recursive: true,
    force: true,
  }))
  assert.deepEqual(findArchitectureRegistryViolations({ root }), [])
})

test("rejects missing source, documentation and test ownership paths", (t) => {
  const root = createFixture({
    ...validRegistry,
    contexts: [
      {
        ...validRegistry.contexts[0],
        sourceRoots: ["app/src/missing"],
        documentation: ["app/docs/missing"],
        tests: ["app/test/missing.test.js"],
      },
    ],
  })
  t.after(() => rmSync(root, {
    recursive: true,
    force: true,
  }))
  assert.deepEqual(findArchitectureRegistryViolations({ root }), [
    "Context example-domain public entrypoint is outside its source roots: app/src/domain/index.js",
    "Context example-domain references missing documentation path: app/docs/missing",
    "Context example-domain references missing sourceRoots path: app/src/missing",
    "Context example-domain references missing tests path: app/test/missing.test.js",
  ])
})

test("rejects duplicate identities and unknown workspace references", (t) => {
  const root = createFixture({
    ...validRegistry,
    contexts: [
      ...validRegistry.contexts,
      {
        ...validRegistry.contexts[0],
        workspace: "unknown",
      },
    ],
  })
  t.after(() => rmSync(root, {
    recursive: true,
    force: true,
  }))
  const violations = findArchitectureRegistryViolations({ root })
  assert.ok(violations.includes("Context id is duplicated: example-domain"))
  assert.ok(violations.includes("Context example-domain references unknown workspace: unknown"))
})

test("rejects paths that escape the repository", (t) => {
  const root = createFixture({
    ...validRegistry,
    contexts: [
      {
        ...validRegistry.contexts[0],
        sourceRoots: ["../outside"],
      },
    ],
  })
  t.after(() => rmSync(root, {
    recursive: true,
    force: true,
  }))
  assert.ok(
    findArchitectureRegistryViolations({ root }).some((value) =>
      value.includes("invalid repository-relative sourceRoots path"),
    ),
  )
})

test("rejects verification commands that do not exist in the owning workspace manifest", (t) => {
  const root = createFixture({
    ...validRegistry,
    workspaces: [
      {
        ...validRegistry.workspaces[0],
        verification: ["pnpm --filter @example/app test:missing"],
      },
    ],
  })
  t.after(() => rmSync(root, {
    recursive: true,
    force: true,
  }))
  assert.ok(
    findArchitectureRegistryViolations({ root }).some((value) =>
      value.includes("missing script: test:missing"),
    ),
  )
})

test("rejects functional requirements without a known owner or existing source/test paths", (t) => {
  const root = createFixture({
    ...validRegistry,
    functionalRequirements: [
      {
        ...validRegistry.functionalRequirements[0],
        owner: "missing-context",
        source: ["app/src/missing"],
        tests: ["app/test/missing.test.js"],
      },
    ],
  })
  t.after(() => rmSync(root, {
    recursive: true,
    force: true,
  }))
  const violations = findArchitectureRegistryViolations({ root })
  assert.ok(violations.some((value) => value.includes("unknown owner: missing-context")))
  assert.ok(violations.some((value) => value.includes("missing source path: app/src/missing")))
  assert.ok(violations.some((value) => value.includes("missing tests path: app/test/missing.test.js")))
})

test("rejects undocumented or expired DDD boundary exceptions", (t) => {
  const root = createFixture({
    ...validRegistry,
    architecturePolicies: {
      ...validRegistry.architecturePolicies,
      harvester: {
        ...validRegistry.architecturePolicies.harvester,
        exceptions: [
          {
            file: "app/src/domain/policy.js",
            import: "../infrastructure/client.js",
            target: "app/src/infrastructure/client.js",
            sourceLayer: "domain",
            targetLayer: "infrastructure",
            owner: "example-domain",
            reason: "",
            trackingIssue: "",
            expiresOn: "2000-01-01",
          },
        ],
      },
    },
  })
  t.after(() => rmSync(root, {
    recursive: true,
    force: true,
  }))
  assert.ok(
    findArchitectureRegistryViolations({ root }).some((value) =>
      value.includes("must include a known owner, exact edge, rationale, tracking issue and non-expired ISO expiry date"),
    ),
  )
})

test("rejects source roots shared by multiple bounded contexts", (t) => {
  const root = createFixture({
    ...validRegistry,
    contexts: [
      ...validRegistry.contexts,
      {
        ...validRegistry.contexts[0],
        id: "duplicate-owner",
      },
    ],
  })
  t.after(() => rmSync(root, {
    recursive: true,
    force: true,
  }))
  assert.ok(
    findArchitectureRegistryViolations({ root }).some((value) =>
      value.includes("is owned by both example-domain and duplicate-owner"),
    ),
  )
})


test("rejects public entrypoints outside owned roots or missing from source", (t) => {
  const root = createFixture({
    ...validRegistry,
    contexts: [
      {
        ...validRegistry.contexts[0],
        publicEntrypoints: ["app/src/missing/index.js"],
      },
    ],
  })
  t.after(() => rmSync(root, {
    recursive: true,
    force: true,
  }))
  const violations = findArchitectureRegistryViolations({ root })
  assert.ok(violations.some((value) => value.includes("outside its source roots")))
  assert.ok(violations.some((value) => value.includes("references missing public entrypoint")))
})


test("rejects public entrypoints claimed by multiple bounded contexts", (t) => {
  const root = createFixture({
    ...validRegistry,
    contexts: [
      ...validRegistry.contexts,
      {
        ...validRegistry.contexts[0],
        id: "nested-context",
        sourceRoots: ["app/src"],
      },
    ],
  })
  t.after(() => rmSync(root, {
    recursive: true,
    force: true,
  }))
  assert.ok(
    findArchitectureRegistryViolations({ root }).some((value) =>
      value.includes("Public entrypoint app/src/domain/index.js is owned by both")),
  )
})
