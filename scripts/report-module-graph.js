import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { assertNoDependencyCycles, createRepositoryModuleGraphReport } from "./repository-module-graph-report.js"

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const report = createRepositoryModuleGraphReport({
  repositoryRoot,
})
const lines = [
  "Repository source dependency graph (enforced)",
  `Production JavaScript modules: ${report.moduleCount}`,
  `Resolved relative dependency edges: ${report.relativeEdgeCount}`,
  `Cycle components: ${report.cycles.length}`,
  ...report.cycles.map((component) => `Cycle component: [${component.join(", ")}]`),
  "Production module dependency cycles are forbidden.",
]

process.stdout.write(`${lines.join("\n")}\n`)
assertNoDependencyCycles({ cycles: report.cycles })
