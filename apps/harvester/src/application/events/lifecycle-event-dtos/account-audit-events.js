import { addDecimal } from "@coinzilla/utils"
import { requireNonNegativeSafeInteger, requireString, mapData, mapArrayWithIndex, requireDecimalString } from "./validation-primitives.js"


export const mapAccountOpenOrdersCapturedData = (input = {}) =>
  mapData({
    input,
    operation: "Account-open-orders-captured event mapping",
    mapper: ({ phase, observedAt, orders, readiness, blockReasons = [] }) => {
      if (!["OPENING", "CLOSING", "PREFLIGHT", "RECOVERY"].includes(phase)) {
        throw new TypeError("phase must be OPENING, CLOSING, PREFLIGHT, or RECOVERY")
      }
      const normalizedObservedAt = requireNonNegativeSafeInteger({
        value: observedAt,
        field: "observedAt",
      })
      if (!Array.isArray(orders)) {
        throw new TypeError("orders must be an array")
      }
      if (!["READY", "RECONCILED", "BLOCKED"].includes(readiness)) {
        throw new TypeError("readiness must be READY or BLOCKED")
      }
      if (!Array.isArray(blockReasons) || blockReasons.some((reason) => typeof reason !== "string" || !reason.trim())) {
        throw new TypeError("blockReasons must contain non-empty strings")
      }
      const mappedOrders = mapArrayWithIndex({
        values: orders,
        mapper: ({ value: order, index }) => mapAccountOpenOrder({
          order,
          index,
        }),
      }).sort((...orderPair) => {
        const [left, right] = orderPair
        return left.symbol.localeCompare(right.symbol) ||
          left.brokerOrderId.localeCompare(right.brokerOrderId)
      })
      const identities = mappedOrders.map(({ symbol, brokerOrderId }) => `${symbol}:${brokerOrderId}`)
      if (new Set(identities).size !== identities.length) {
        throw new TypeError("orders must not contain duplicate symbol/brokerOrderId identities")
      }
      assertAccountOpenOrdersReadiness({
        readiness,
        mappedOrders,
        blockReasons,
      })
      return {
        phase,
        observedAt: normalizedObservedAt,
        readiness,
        orderCount: mappedOrders.length,
        orders: mappedOrders,
        blockReasons: [...blockReasons],
      }
    },
  })


export const mapAccountSnapshotCapturedData = (input = {}) =>
  mapData({
    input,
    operation: "Account-snapshot-captured event mapping",
    mapper: ({
      phase, snapshot, allowedAssetCodes, auditStatus = "COMPLETE", auditReasons = [],
    }) => {
      requireAccountSnapshotPhase({ phase })
      requireAccountSnapshotAuditStatus({ auditStatus })
      if (!snapshot || !Array.isArray(snapshot.balances)) {
        throw new TypeError("snapshot must contain sourceTime and canonical balances")
      }
      const sourceTime = requireNonNegativeSafeInteger({
        value: snapshot.sourceTime,
        field: "snapshot.sourceTime",
      })
      requireAccountSnapshotAuditReasons({ auditReasons })
      const selectedBalances = selectAccountSnapshotBalances({
        snapshot,
        allowedAssetCodes,
      })
      const balances = mapArrayWithIndex({
        values: selectedBalances,
        mapper: ({ value: balance, index }) => mapAccountSnapshotBalance({
          balance,
          index,
        }),
      }).sort((...balancePair) => {
        const [left, right] = balancePair
        return left.asset.localeCompare(right.asset)
      })
      assertUniqueAccountSnapshotBalances({ balances })
      assertAccountSnapshotAuditStatus({
        auditStatus,
        auditReasons,
      })
      return {
        phase,
        auditStatus,
        sourceTime,
        assetCount: balances.length,
        balances,
        auditReasons: [...auditReasons],
      }
    },
  })


/** Map configured trading-pair balances into an exact-decimal account audit event. */
const requireAccountSnapshotPhase = ({ phase }) => {
  if (!["OPENING", "CLOSING", "PREFLIGHT", "RECOVERY", "COMMISSION_BASELINE"].includes(phase)) {
    throw new TypeError("phase must be OPENING, CLOSING, PREFLIGHT, RECOVERY, or COMMISSION_BASELINE")
  }
}


const requireAccountSnapshotAuditStatus = ({ auditStatus }) => {
  if (!["COMPLETE", "INCOMPLETE"].includes(auditStatus)) {
    throw new TypeError("auditStatus must be COMPLETE or INCOMPLETE")
  }
}


const requireAccountSnapshotAuditReasons = ({ auditReasons }) => {
  if (!Array.isArray(auditReasons) || auditReasons.some((reason) => typeof reason !== "string" || !reason.trim())) {
    throw new TypeError("auditReasons must contain non-empty strings")
  }
}


const selectAccountSnapshotBalances = ({ snapshot, allowedAssetCodes }) => {
  if (allowedAssetCodes !== undefined && (!Array.isArray(allowedAssetCodes) || allowedAssetCodes.some((code) => typeof code !== "string" || !code.trim()))) {
    throw new TypeError("allowedAssetCodes must contain non-empty asset codes")
  }
  const allowedAssets = allowedAssetCodes === undefined ? undefined : new Set(allowedAssetCodes)
  const selectedBalances = allowedAssets === undefined
    ? snapshot.balances
    : snapshot.balances.filter((balance) => allowedAssets.has(balance?.asset?.code))
  if (allowedAssets !== undefined && selectedBalances.length !== allowedAssets.size) {
    const found = new Set(selectedBalances.map((balance) => balance.asset.code))
    const missing = [...allowedAssets].filter((code) => !found.has(code))
    throw new TypeError(`snapshot is missing configured assets: ${missing.join(", ")}`)
  }
  return selectedBalances
}


const mapAccountSnapshotBalance = ({ balance, index }) => {
  const asset = requireString({
    value: balance?.asset?.code,
    field: `balances[${index}].asset.code`,
  })
  const free = requireDecimalString({
    value: balance?.free?.amount,
    field: `balances[${index}].free`,
  })
  const locked = requireDecimalString({
    value: balance?.locked?.amount,
    field: `balances[${index}].locked`,
  })
  return {
    asset,
    free,
    locked,
    total: addDecimal({
      left: free,
      right: locked,
    }),
  }
}


const assertUniqueAccountSnapshotBalances = ({ balances }) => {
  if (new Set(balances.map(({ asset }) => asset)).size !== balances.length) {
    throw new TypeError("snapshot must not contain duplicate asset codes")
  }
}


const assertAccountSnapshotAuditStatus = ({ auditStatus, auditReasons }) => {
  if (auditStatus === "COMPLETE" && auditReasons.length > 0) {
    throw new TypeError("COMPLETE snapshot cannot contain auditReasons")
  }
  if (auditStatus === "INCOMPLETE" && auditReasons.length === 0) {
    throw new TypeError("INCOMPLETE snapshot requires auditReasons")
  }
}


/** Map the complete account-wide open-order snapshot; BLOCKED classifies audit ownership, not process startup readiness. */
const mapAccountOpenOrder = ({ order, index }) => {
  if (!order || typeof order !== "object") {
    throw new TypeError(`orders[${index}] must be a normalized broker order`)
  }
  const symbol = order.market?.symbol ?? order.symbol
  const brokerOrderId = order.brokerOrderId ?? order.id
  const price = order.limitPrice?.amount ?? order.originalPrice
  const quantity = order.originalQuantity?.amount ?? order.originalQuantity
  const executedQuantity = order.executedQuantity?.amount ?? order.executedQuantity ?? "0"
  return {
    ...mapOpenOrderIdentity({
      order,
      index,
      symbol,
      brokerOrderId,
    }),
    ...mapOpenOrderQuantities({
      order,
      index,
      price,
      quantity,
      executedQuantity,
    }),
  }
}


const assertAccountOpenOrdersReadiness = ({ readiness, mappedOrders, blockReasons }) => {
  if (readiness === "READY" && (mappedOrders.length > 0 || blockReasons.length > 0)) {
    throw new TypeError("READY open-order audit requires no open orders and no block reasons")
  }
  if (readiness === "RECONCILED" && (mappedOrders.length === 0 || blockReasons.length > 0)) {
    throw new TypeError("RECONCILED open-order audit requires owned open orders and no block reasons")
  }
  if (readiness === "BLOCKED" && blockReasons.length === 0) {
    throw new TypeError("BLOCKED open-order audit requires blockReasons")
  }
}


function mapOpenOrderIdentity({ order, index, symbol, brokerOrderId }) {
  return {
    ...(typeof order.clientOrderId === "string" && order.clientOrderId.trim()
      ? { clientOrderId: order.clientOrderId.trim() }
      : {}),
    brokerOrderId: requireString({
      value: brokerOrderId,
      field: `orders[${index}].brokerOrderId`,
    }),
    symbol: requireString({
      value: symbol,
      field: `orders[${index}].symbol`,
    }),
    side: requireOpenOrderSide({
      order,
      index,
    }),
    type: requireString({
      value: order.type,
      field: `orders[${index}].type`,
    }),
  }
}


function mapOpenOrderQuantities({ order, index, price, quantity, executedQuantity }) {
  return {
    ...(price === undefined ? {} : {
      price: requireDecimalString({
        value: price,
        field: `orders[${index}].price`,
      }),
    }),
    quantity: requireDecimalString({
      value: quantity,
      field: `orders[${index}].quantity`,
    }),
    executedQuantity: requireDecimalString({
      value: executedQuantity,
      field: `orders[${index}].executedQuantity`,
    }),
    status: requireString({
      value: order.status,
      field: `orders[${index}].status`,
    }),
  }
}


function requireOpenOrderSide({
      order,
      index,
    }) {
  if (order.side !== "BUY" && order.side !== "SELL") {
    throw new TypeError(`orders[${index}].side must be BUY or SELL`)
  }
  return order.side
}
