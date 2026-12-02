/**
 * Build a report-only source reachability view from repository entry points.
 *
 * @param {{repositoryRoot: string, typescript?: object}} options
 * @returns {object}
 */
export function createSourceReachabilityReport({ repositoryRoot, typescript }) {
  return {
    mode: "report-only",
    repositoryRoot,
    typescript,
    entryPoints: [],
    reachableModules: [],
    unreachableCandidates: [],
    uncertainties: [],
  }
}
