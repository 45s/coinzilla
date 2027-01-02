import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { findArchitectureRegistryViolations } from "./architecture-ownership-registry.js"
import { findPrivateBoundedContextImportViolations } from "./public-contract-boundaries.js"
import { collectRepositoryJavaScriptModules } from "./repository-module-discovery.js"

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url))
const registry = JSON.parse(readFileSync(new URL("../architecture/ownership-registry.json", import.meta.url), "utf8"))
const violations = [
  ...findArchitectureRegistryViolations({ root: repositoryRoot }),
  ...findPrivateBoundedContextImportViolations({
    modules: collectRepositoryJavaScriptModules({ repositoryRoot }),
    contexts: registry.contexts,
    workspaces: registry.workspaces,
  }).map(({ file, import: specifier, target, rule }) =>
    `Bounded-context import violation: ${file} imports ${specifier} -> ${target}; ${rule}`),
]

if (violations.length > 0) {
  process.stderr.write([
    "Architecture ownership registry validation failed:",
    ...violations.map((violation) => `- ${violation}`),
    "",
  ].join("\n"))
  process.exitCode = 1
} else {
  process.stdout.write("Architecture ownership registry and bounded-context public contracts are valid.\n")
}
