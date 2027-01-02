export function createFillRepository({ scope, counters, positionRepositories, orderRepository } = {}) {
  return Object.freeze({
    upsertPage: async ({ canonicalFills, environment, lastTradeId, lastExecutedAt, updatedAt } = {}) => {
      if (!Array.isArray(canonicalFills) || canonicalFills.length === 0
        || environment !== scope.environment) {
        throw new TypeError("Ledger compact fill-page persistence requires canonical fills in the active environment")
      }
      const [{ market }] = canonicalFills
      const writes = await Promise.allSettled(positionRepositories.map((positionRepository) =>
        positionRepository.applyFillPage({
          scope: {
            providerIdentity: scope.providerIdentity,
            environment,
          },
          market,
          lastTradeId,
          lastExecutedAt,
          updatedAt,
          fills: canonicalFills,
        })))
      const failures = writes.filter((result) => result.status === "rejected")
      if (failures.length > 0) {
        const error = new AggregateError(
          failures.map((result) => result.reason),
          "Ledger compact position page did not persist to every available store",
        )
        error.code = "LEDGER_COMPACT_DUAL_STORE_WRITE_FAILED"
        throw error
      }
      await orderRepository.applyFillPage({ fills: canonicalFills })
      const applied = writes.some((result) => result.value?.applied === true)
      if (applied) {
        counters.executionsInserted += canonicalFills.length
      } else {
        counters.executionsDuplicate += canonicalFills.length
      }
      return Object.freeze({
        applied,
        stores: Object.freeze(writes.map((result) => result.value)),
      })
    },
  })
}