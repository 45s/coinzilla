import assert from "node:assert/strict"
import { readFile, readdir } from "node:fs/promises"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { findDddLayerDependencyViolations } from "../../../../scripts/ddd-layer-boundaries.js"

const repositoryRoot = fileURLToPath(new URL("../../../../", import.meta.url))
const harvesterRoot = path.join(repositoryRoot, "apps/harvester")
const sourceRoot = path.join(harvesterRoot, "src")
const layerRoots = {
  domain: "apps/harvester/src/domain",
  application: "apps/harvester/src/application",
  useCases: "apps/harvester/src/use-cases",
  infrastructure: "apps/harvester/src/infrastructure",
  bootstrap: "apps/harvester/src",
}
const forbiddenExternalPackages = [
  "@coinzilla/brokers",
  "@binance/connector",
  "binance-api-node",
  "ccxt",
  "bitunix-sdk",
  "react",
  "react-dom",
  "@angular",
  "vue",
  "svelte",
  "express",
  "fastify",
  "@nestjs",
]
const forbiddenImportSpecifiers = {
  domain: forbiddenExternalPackages,
  application: forbiddenExternalPackages,
  useCases: forbiddenExternalPackages,
}
const forbiddenDependencies = {
  domain: ["application", "useCases", "infrastructure", "bootstrap"],
  application: ["infrastructure", "bootstrap"],
  useCases: ["infrastructure", "bootstrap"],
  infrastructure: ["bootstrap"],
}

async function collectProductionModules({ directory, relativeDirectory = "" }) {
  const entries = await readdir(directory, { withFileTypes: true })
  const modules = []

  for (const entry of entries) {
    const relativePath = path.posix.join(relativeDirectory, entry.name)
    const absolutePath = path.join(directory, entry.name)

    if (entry.isDirectory()) {
      modules.push(...await collectProductionModules({
        directory: absolutePath,
        relativeDirectory: relativePath,
      }))
    } else if (
      entry.isFile() &&
      entry.name.endsWith(".js") &&
      !entry.name.endsWith(".test.js") &&
      !entry.name.endsWith(".integration.js")
    ) {
      modules.push({
        file: path.posix.join("apps/harvester/src", relativePath),
        source: await readFile(absolutePath, "utf8"),
      })
    }
  }

  return modules
}

test("Harvester production dependencies follow inward DDD layer direction", async () => {
  const modules = await collectProductionModules({ directory: sourceRoot })
  const violations = findDddLayerDependencyViolations({
    modules,
    layerRoots,
    forbiddenDependencies,
    forbiddenImportSpecifiers,
  })

  assert.deepEqual(
    violations,
    [],
    [
      "Harvester production dependencies must point inward:",
      "domain -> domain; application/use-cases -> domain and application ports; infrastructure -> inward contracts; bootstrap -> all layers.",
      "Resolve violations by moving the contract inward or injecting a port; do not add allowlist exceptions.",
      JSON.stringify(violations, null, 2),
    ].join("\n"),
  )
})
