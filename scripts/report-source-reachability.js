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

printCliIdentity({
  ...identityOptions,
  stdout: process.argv.includes("--json") ? process.stderr : process.stdout,
})

if (!process.argv.includes("--version")) {
  const report = createSourceReachabilityReport({ repositoryRoot })
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else {
    const lines = [
      "Source reachability report (report-only; no files are changed)",
      `Production source modules: ${report.moduleCount}`,
      `Test consumers analyzed: ${report.testConsumerCount}`,
      `Declared entry points: ${report.entryPoints.length}`,
      `Reachable modules: ${report.reachableModules.length}`,
      `Unreachable candidates: ${report.unreachableCandidates.length}`,
      `Unused named-export candidates: ${report.unusedNamedExportCandidates.length}`,
      `Dynamic-loading uncertainties: ${report.uncertainties.length}`,
      `Resolved source edges: ${report.edgeCount}`,
    ]
    if (process.argv.includes("--verbose")) {
      lines.push(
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
      )
    }
    process.stdout.write(`${lines.join("\n")}\n`)
  }
}
