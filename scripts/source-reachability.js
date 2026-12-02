import { collectEntryPoints } from "./source-reachability-entry-points.js"
import {
  collectPackages,
  collectSourceFiles,
  collectTestConsumerFiles,
  loadTypeScript,
} from "./source-reachability-discovery.js"
import { createReachabilityAnalysis } from "./source-reachability-analysis.js"

/**
 * Create a deterministic, report-only reachability report for workspace source.
 *
 * The report never executes application code or deletes candidates. Computed
 * loading, runtime registries and reflective access remain explicit limitations.
 *
 * @param {{repositoryRoot: string, typescript?: object}} options
 * @returns {object}
 */
export function createSourceReachabilityReport({ repositoryRoot, typescript: suppliedTypeScript }) {
  const modules = collectSourceFiles({ repositoryRoot })
  const testModules = collectTestConsumerFiles({ repositoryRoot })
  const sourceFiles = modules.map(({ file }) => file)
  const packages = collectPackages({ repositoryRoot })
  const { entryPoints, packageByName } = collectEntryPoints({
    repositoryRoot,
    sourceFiles,
    packages,
  })
  const typescript = loadTypeScript({
    repositoryRoot,
    suppliedTypeScript,
  })
  const analysis = createReachabilityAnalysis({
    modules,
    testModules,
    entryPoints,
    packageByName,
    typescript,
  })
  return {
    mode: "report-only",
    moduleCount: modules.length,
    testConsumerCount: testModules.length,
    entryPoints,
    ...analysis,
    limitations: [
      "Computed dynamic loading and import.meta.glob are reported as uncertainty; targets are not inferred by executing code.",
      "Only workspace package imports are resolved. External dependencies and Node built-ins are outside this source graph.",
      "Named-export usage is static-import based; reflection, string-keyed registries and dynamically accessed exports may be missed.",
      "Commands without a directly identifiable Node source file remain represented as command entry points with file=null.",
      "Test files and scenario suites are scanned as named-export consumers, not production roots.",
      "Package script declarations, package binaries, and workflow run commands are represented even when no single source file can be resolved.",
    ],
  }
}
