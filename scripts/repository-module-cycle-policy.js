/**
 * Enforce the repository's production-module dependency-cycle policy.
 *
 * @param {{cycles: string[][]}} report Repository module graph report.
 * @returns {{status: "passed", cycleCount: 0}} Successful policy result.
 */
export function assertRepositoryModuleCyclePolicy({ cycles } = {}) {
  if (!Array.isArray(cycles)) {
    throw new TypeError("Repository module cycle report cycles must be an array.")
  }

  for (const [index, cycle] of cycles.entries()) {
    if (!Array.isArray(cycle) || cycle.length === 0 ||
        cycle.some((modulePath) => typeof modulePath !== "string" || modulePath.length === 0)) {
      throw new TypeError(
        `Repository module cycle report cycles[${index}] must be a non-empty array of module paths.`,
      )
    }
  }

  if (cycles.length > 0) {
    const detailLines = []
    for (const [index, cycle] of cycles.entries()) {
      detailLines.push(`  ${index + 1}. ${cycle.join(" -> ")}`)
    }
    const details = detailLines.join("\n")
    throw new Error(
      `Repository module dependency cycles are forbidden (${cycles.length} cycle components):\n${details}`,
    )
  }

  return {
    status: "passed",
    cycleCount: 0,
  }
}
