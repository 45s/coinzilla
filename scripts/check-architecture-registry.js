import { fileURLToPath } from "node:url"

import { findArchitectureRegistryViolations } from "./architecture-ownership-registry.js"

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url))
const violations = findArchitectureRegistryViolations({ root: repositoryRoot })

if (violations.length > 0) {
  process.stderr.write([
    "Architecture ownership registry validation failed:",
    ...violations.map((violation) => `- ${violation}`),
    "",
  ].join("\n"))
  process.exitCode = 1
} else {
  process.stdout.write("Architecture ownership registry is valid.\n")
}
