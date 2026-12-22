import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { createRepositoryModuleGraphReport } from "./repository-module-graph-report.js"
import { assertRepositoryModuleCyclePolicy } from "./repository-module-cycle-policy.js"

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const report = createRepositoryModuleGraphReport({
  repositoryRoot,
})

try {
  const result = assertRepositoryModuleCyclePolicy(report)
  process.stdout.write(
    [
      "Repository source dependency cycle policy passed.",
      `Production JavaScript modules: ${report.moduleCount}`,
      `Resolved relative dependency edges: ${report.relativeEdgeCount}`,
      `Cycle components: ${result.cycleCount}`,
    ].join("\n").concat("\n"),
  )
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
}
