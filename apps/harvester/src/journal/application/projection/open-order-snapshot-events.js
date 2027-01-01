import { JournalProjectionError, JOURNAL_PROJECTION_ERROR_CODES } from "../journal-projection-error.js"
import { compareDecimal } from "@coinzilla/utils"
import { requireString, requireDecimal } from "./projection-primitives.js"
import { ORDER_SIDES } from "./event-contracts.js"


function normalizeOpenOrder({ order, index }) {
  const brokerOrderId = requireString({
    value: order?.brokerOrderId,
    field: `orders[${index}].brokerOrderId`,
  })
  const symbol = requireString({ value: order?.symbol,
field: `orders[${index}].symbol` })
  if (!ORDER_SIDES.has(order?.side)) {
    throw new TypeError(`orders[${index}].side must be BUY or SELL`)
  }
  const type = requireString({ value: order?.type,
field: `orders[${index}].type` })
  const quantity = requireDecimal({
    value: order?.quantity,
    field: `orders[${index}].quantity`,
    positive: true,
  })
  const executedQuantity = requireDecimal({
    value: order?.executedQuantity,
    field: `orders[${index}].executedQuantity`,
  })
  const price = order?.price === undefined
    ? undefined
    : requireDecimal({ value: order.price,
field: `orders[${index}].price`,
positive: true })
  if (compareDecimal({ left: executedQuantity,
right: quantity }) > 0) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.OPEN_ORDER_SNAPSHOT_INVALID,
      message: "Open-order snapshot executed quantity exceeds original quantity",
    })
  }
  return Object.freeze({
    ...(order?.clientOrderId === undefined ? {} : {
      clientOrderId: requireString({
        value: order.clientOrderId,
        field: `orders[${index}].clientOrderId`,
      }),
    }),
    brokerOrderId,
    symbol,
    side: order.side,
    type,
    ...(price === undefined ? {} : { price }),
    quantity,
    executedQuantity,
    status: requireString({ value: order.status,
field: `orders[${index}].status` }),
  })
}


function normalizeOpenOrderSnapshotOrders({ orders }) {
  const normalizedOrders = []
  for (const [index, order] of orders.entries()) {
    normalizedOrders.push(normalizeOpenOrder({ order,
index }))
  }
  const identities = normalizedOrders.map(({ symbol, brokerOrderId }) => `${symbol}:${brokerOrderId}`)
  if (new Set(identities).size !== identities.length) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.OPEN_ORDER_SNAPSHOT_INVALID,
      message: "Open-order snapshot contains duplicate order identities",
    })
  }
  return normalizedOrders
}


function normalizeOpenOrderBlockReasons({ blockReasons }) {
  const normalizedReasons = []
  for (const [index, reason] of blockReasons.entries()) {
    normalizedReasons.push(requireString({ value: reason,
field: `blockReasons[${index}]` }))
  }
  return normalizedReasons
}


function assertReconciledOpenOrderMatchesOwnership({ order, state }) {
  if (order.status !== "NEW" && order.status !== "PARTIALLY_FILLED") {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.OPEN_ORDER_SNAPSHOT_INVALID,
      message: "RECONCILED open-order snapshot contains a non-active order",
    })
  }
  if (typeof order.clientOrderId !== "string") {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.OPEN_ORDER_SNAPSHOT_INVALID,
      message: "RECONCILED open-order snapshot order is missing clientOrderId",
    })
  }
  const owned = state.ordersByClientId.get(order.clientOrderId)
  if (
    !owned ||
    owned.brokerOrderId !== order.brokerOrderId ||
    owned.symbol !== order.symbol ||
    owned.side !== order.side ||
    owned.type !== order.type ||
    compareDecimal({ left: owned.quantity,
right: order.quantity }) !== 0 ||
    compareDecimal({ left: owned.cumulativeFillQuantity,
right: order.executedQuantity }) !== 0 ||
    (owned.price === undefined
      ? order.price !== undefined
      : order.price === undefined || compareDecimal({ left: owned.price,
right: order.price }) !== 0)
  ) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.OPEN_ORDER_SNAPSHOT_INVALID,
      message: `RECONCILED open-order snapshot contradicts durable Harvester ownership for ${order.clientOrderId}`,
    })
  }
}


function validateOpenOrderSnapshotReadiness({ readiness, orders, blockReasons }) {
  if (readiness === "READY" && (orders.length > 0 || blockReasons.length > 0)) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.OPEN_ORDER_SNAPSHOT_INVALID,
      message: "READY open-order snapshot requires no orders and no block reasons",
    })
  }
  if (readiness === "RECONCILED" && (orders.length === 0 || blockReasons.length > 0)) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.OPEN_ORDER_SNAPSHOT_INVALID,
      message: "RECONCILED open-order snapshot requires owned orders and no block reasons",
    })
  }
  if (readiness === "BLOCKED" && blockReasons.length === 0) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.OPEN_ORDER_SNAPSHOT_INVALID,
      message: "BLOCKED open-order snapshot must contain block reasons",
    })
  }
}


function validateOpenOrderSnapshotPhase({ phase, fileName, session }) {
  if (phase === "CLOSING" && (!session.started || session.stoppedOutcome !== undefined)) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.OPEN_ORDER_SNAPSHOT_INVALID,
      message: `CLOSING open-order snapshot requires a started Journal session that has not stopped ${fileName}`,
    })
  }
  if (phase === "RECOVERY" && !session.started) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.OPEN_ORDER_SNAPSHOT_INVALID,
      message: `RECOVERY open-order snapshot requires a started Journal session ${fileName}`,
    })
  }
  if (phase === "PREFLIGHT" && (session.started || session.hasTradingActivity)) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.OPEN_ORDER_SNAPSHOT_INVALID,
      message: `PREFLIGHT open-order snapshot must precede trading activity in Journal session ${fileName}`,
    })
  }
}


function validateOpenOrderSnapshotMetadata({ data, fileName, session }) {
  if (!["OPENING", "CLOSING", "PREFLIGHT", "RECOVERY"].includes(data.phase)) {
    throw new TypeError("Open-order snapshot phase is invalid")
  }
  validateOpenOrderSnapshotPhase({
    phase: data.phase,
    fileName,
    session,
  })
  if (!Number.isSafeInteger(data.observedAt) || data.observedAt < 0) {
    throw new TypeError("Open-order snapshot observedAt must be a non-negative safe integer")
  }
  if (session.lastOpenOrdersObservedAt !== undefined && data.observedAt < session.lastOpenOrdersObservedAt) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.OPEN_ORDER_SNAPSHOT_INVALID,
      message: `Open-order snapshot observedAt moved backwards within Journal session ${fileName}`,
    })
  }
  session.lastOpenOrdersObservedAt = data.observedAt
  if (!["READY", "RECONCILED", "BLOCKED"].includes(data.readiness)) {
    throw new TypeError("Open-order snapshot readiness is invalid")
  }
  if (!Array.isArray(data.orders) || !Array.isArray(data.blockReasons)) {
    throw new TypeError("Open-order snapshot orders and blockReasons must be arrays")
  }
  if (data.orderCount !== data.orders.length) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.OPEN_ORDER_SNAPSHOT_INVALID,
      message: "Open-order snapshot orderCount does not match orders",
    })
  }
}


export function handleOpenOrderSnapshotEvent({ data, fileName, session, state }) {
  validateOpenOrderSnapshotMetadata({ data,
fileName,
session })
  const orders = normalizeOpenOrderSnapshotOrders({ orders: data.orders })
  const blockReasons = normalizeOpenOrderBlockReasons({ blockReasons: data.blockReasons })
  validateOpenOrderSnapshotReadiness({ readiness: data.readiness,
orders,
blockReasons })
  if (data.readiness === "RECONCILED") {
    for (const order of orders) {
      assertReconciledOpenOrderMatchesOwnership({ order,
state })
    }
  }
  state.openOrderSnapshots.push(Object.freeze({
    fileName,
    phase: data.phase,
    observedAt: data.observedAt,
    readiness: data.readiness,
    orders: Object.freeze(orders),
    blockReasons: Object.freeze(blockReasons),
  }))
}
