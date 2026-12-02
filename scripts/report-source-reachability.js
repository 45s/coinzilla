import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { printCliIdentity } from "./cli-identity.js"
import { createSourceReachabilityReport } from "./source-reachability.js"

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const identityOptions = {
  packageRoot: repositoryRoot,
  repositoryRoot,
  scriptName: "report:source-reachability",
}

printCliIdentity(identityOptions)

if (!process.argv.includes("--version")) {
  const report = createSourceReachabilityReport({ repositoryRoot })
  const lines = [
    "Source reachability report (report-only; no files are changed)",
    `Production source modules: ${report.moduleCount}`,
    `Declared entry points: ${report.entryPoints.length}`,
    `Reachable modules: ${report.reachableModules.length}`,
    `Unreachable candidates: ${report.unreachableCandidates.length}`,
    `Unused named-export candidates: ${report.unusedNamedExportCandidates.length}`,
    `Dynamic-loading uncertainties: ${report.uncertainties.length}`,
    `Resolved source edges: ${report.edgeCount}`,
    "",
    "Unreachable candidates:",
    ...report.unreachableCandidates.map((file) => `  - ${file}`),
    "",
    "Unused named-export candidates:",
    ...report.unusedNamedExportCandidates.map(({ file, name }) => `  - ${file}#${name}`),
    "",
    "Uncertainties:",
    ...report.uncertainties.map(({ file, kind, detail }) => `  - ${file} [${kind}]: ${detail}`),
    "",
    "Limitations:",
    ...report.limitations.map((limitation) => `  - ${limitation}`),
  ]
  process.stdout.write(`${lines.join("\n")}\n`)
}
