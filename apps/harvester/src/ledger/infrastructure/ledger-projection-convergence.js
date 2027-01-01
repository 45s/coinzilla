function assertProjectionIdentifier({ record, field, storeName } = {}) {
  const value = record?.[field]
  if (typeof value !== "string" || !value.trim()) {
    const error = new TypeError(
      `Ledger ${storeName} projection record ${field} must be a non-empty string`,
    )
    error.name = "LedgerProjectionRecordError"
    error.code = "LEDGER_PROJECTION_RECORD_INVALID"
    error.context = Object.freeze({
      storeName,
      field,
      valueType: typeof value,
    })
    throw error
  }
  return value
}

function compareProjectionRecords({ records, field } = {}) {
  const [left, right] = records
  if (left[field] < right[field]) {
    return -1
  }
  if (left[field] > right[field]) {
    return 1
  }
  return 0
}

export function normalizePositionProjection({ records, storeName } = {}) {
  return records.map((record) => ({
    marketId: assertProjectionIdentifier({
      record,
      field: "marketId",
      storeName,
    }),
    summary: record.summary,
    lastOrderId: record.lastOrderId,
    lastTradeId: record.lastTradeId,
    lastExecutedAt: record.lastExecutedAt,
    coverage: record.coverage,
  })).sort((...pair) => compareProjectionRecords({
    records: pair,
    field: "marketId",
  }))
}

export function normalizePendingProjection({ records, storeName } = {}) {
  return records.map((record) => ({
    id: assertProjectionIdentifier({
      record,
      field: "id",
      storeName,
    }),
    marketId: record.market?.id,
    symbol: record.symbol,
    brokerOrderId: record.brokerOrderId,
    clientOrderId: record.clientOrderId,
    side: record.side,
    type: record.type,
    status: record.status,
    price: record.price,
    quantity: record.quantity,
    executedQuantity: record.executedQuantity,
    reconciledFillQuantity: record.reconciledFillQuantity ?? "0",
    lastReconciledTradeId: record.lastReconciledTradeId ?? null,
    remainingQuantity: record.remainingQuantity,
    lastSourceEventId: record.lastSourceEventId ?? null,
    lastSourceEventTimestamp: record.lastSourceEventTimestamp ?? null,
    reconciliationState: record.reconciliationState ?? null,
  })).sort((...pair) => compareProjectionRecords({
    records: pair,
    field: "id",
  }))
}

function resolveProjectionConvergenceState({ storeCount, converged } = {}) {
  if (storeCount < 2) {
    return "single_store"
  }
  return converged ? "converged" : "diverged"
}

/**
 * Read and compare normalized account projections from every configured store.
 */
export function createProjectionConvergenceReader({ stores } = {}) {
  return async function getProjectionConvergence({ providerIdentity, environment } = {}) {
    const scope = {
      providerIdentity,
      environment,
    }
    const projections = await Promise.all(stores.map(async (store) => {
      const [positions, pendingOrders] = await Promise.all([
        store.positionRepository.listPositions({ scope }),
        store.orderRepository.listPendingOrders({
          providerIdentity,
          environment,
        }),
      ])
      return {
        positions: normalizePositionProjection({
          records: positions,
          storeName: store.name,
        }),
        pendingOrders: normalizePendingProjection({
          records: pendingOrders,
          storeName: store.name,
        }),
      }
    }))
    const baseline = JSON.stringify(projections[0])
    const converged = projections.every((projection) => JSON.stringify(projection) === baseline)
    return Object.freeze({
      state: resolveProjectionConvergenceState({
        storeCount: stores.length,
        converged,
      }),
      stores: Object.freeze(Object.fromEntries(stores.map((...entry) => {
        const [store, index] = entry
        return [
          store.name,
          Object.freeze({
            positions: projections[index].positions.length,
            pendingOrders: projections[index].pendingOrders.length,
          }),
        ]
      }))),
    })
  }
}
