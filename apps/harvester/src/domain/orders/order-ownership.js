import { normalizeStrategyId } from "../../shared/domain/strategy-ids.js"

function validateOwnershipShape({ ownership } = {}) {
  if (!ownership || typeof ownership !== "object" || Array.isArray(ownership)) {
    throw new TypeError("Order ownership must be an object")
  }
  const strategyId = normalizeStrategyId({
    strategyId: ownership.strategyId,
    errorMessage: "Order ownership requires a non-empty strategyId",
  })
  if (typeof ownership.positionId !== "string" || !ownership.positionId.trim()) {
    throw new TypeError("Order ownership requires a non-empty positionId")
  }
  if (typeof ownership.purpose !== "string" || !ownership.purpose.trim()) {
    throw new TypeError("Order ownership requires a non-empty purpose")
  }
  if (ownership.cycleId !== undefined &&
      (typeof ownership.cycleId !== "string" || !ownership.cycleId.trim())) {
    throw new TypeError("Order ownership cycleId must be a non-empty string when provided")
  }
  if (ownership.inventoryLotId !== undefined &&
      (typeof ownership.inventoryLotId !== "string" || !ownership.inventoryLotId.trim())) {
    throw new TypeError("Order ownership inventoryLotId must be a non-empty string when provided")
  }
  return strategyId
}

function validateOwnershipIdentity({ ownership, clientOrderId, brokerOrderId } = {}) {
  if (typeof clientOrderId !== "string" || !clientOrderId.trim()) {
    throw new TypeError("Order ownership requires a non-empty clientOrderId")
  }
  if (ownership.clientOrderId !== undefined && ownership.clientOrderId !== clientOrderId) {
    throw new Error("Order ownership clientOrderId does not match its canonical order")
  }
  if (ownership.brokerOrderId !== undefined && ownership.brokerOrderId !== brokerOrderId) {
    throw new Error("Order ownership brokerOrderId does not match its canonical order")
  }
}

/**
 * Normalize and freeze application-owned attribution for one canonical order.
 *
 * @param {object} options
 * @param {object} options.ownership Strategy and Position attribution.
 * @param {string} options.clientOrderId Original Harvester client order identity.
 * @param {string} [options.brokerOrderId] Exchange-assigned order identity, once known.
 * @returns {object} Immutable order ownership record.
 */
export function createOrderOwnership({ ownership, clientOrderId, brokerOrderId } = {}) {
  const strategyId = validateOwnershipShape({ ownership })
  validateOwnershipIdentity({
    ownership,
    clientOrderId,
    brokerOrderId,
  })

  const normalized = {
    clientOrderId,
    strategyId,
    positionId: ownership.positionId.trim(),
  }
  if (brokerOrderId !== undefined) {
    normalized.brokerOrderId = brokerOrderId
  }
  normalized.purpose = ownership.purpose.trim()
  if (typeof ownership.cycleId === "string") {
    normalized.cycleId = ownership.cycleId.trim()
  }
  if (typeof ownership.inventoryLotId === "string") {
    normalized.inventoryLotId = ownership.inventoryLotId.trim()
  }
  return Object.freeze(normalized)
}

/**
 * Validate ownership records against the canonical orders they attribute.
 *
 * @param {object} options
 * @param {import("@coinzilla/entities").CanonicalOrder[]} options.orders
 * @param {object[]} options.ownerships
 * @returns {ReadonlyArray<object>} Validated immutable ownership records.
 */
export function validateOrderOwnerships({ orders, ownerships } = {}) {
  if (!Array.isArray(ownerships)) {
    throw new TypeError("OrderRegistry.ownerships must be an array")
  }
  const normalizedOwnerships = ownerships.map((ownership) => {
    const order = orders.find((item) => item.clientOrderId === ownership?.clientOrderId)
    if (!order) {
      throw new Error("Order ownership must reference a registered canonical order")
    }
    return createOrderOwnership({
      ownership,
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
  })
  const clientOrderIds = normalizedOwnerships.map((ownership) => ownership.clientOrderId)
  const brokerOrderKeys = normalizedOwnerships
    .filter((ownership) => ownership.brokerOrderId !== undefined)
    .map((ownership) => {
      const order = orders.find((item) => item.clientOrderId === ownership.clientOrderId)
      return `${order.market.id}:${ownership.brokerOrderId}`
    })
  if (new Set(clientOrderIds).size !== clientOrderIds.length) {
    throw new TypeError("OrderRegistry cannot contain duplicate ownership clientOrderIds")
  }
  if (new Set(brokerOrderKeys).size !== brokerOrderKeys.length) {
    throw new TypeError("OrderRegistry cannot contain duplicate ownership brokerOrderIds")
  }
  return Object.freeze(normalizedOwnerships)
}

/**
 * Resolve order ownership by Harvester client identity, exchange identity, or both.
 *
 * @param {object} options
 * @param {object[]} options.ownerships
 * @param {string} [options.clientOrderId]
 * @param {string} [options.brokerOrderId]
 * @returns {object|undefined} Matching immutable ownership record.
 */
function validateOwnershipLookup({ clientOrderId, brokerOrderId }) {
  if (clientOrderId === undefined && brokerOrderId === undefined) {
    throw new TypeError("OrderRegistry.getOwnership requires clientOrderId or brokerOrderId")
  }
  if (clientOrderId !== undefined && (typeof clientOrderId !== "string" || !clientOrderId.trim())) {
    throw new TypeError("OrderRegistry.getOwnership clientOrderId must be a non-empty string")
  }
  if (brokerOrderId !== undefined && (typeof brokerOrderId !== "string" || !brokerOrderId.trim())) {
    throw new TypeError("OrderRegistry.getOwnership brokerOrderId must be a non-empty string")
  }
}

function findOwnershipByClientId({ ownerships, clientOrderId }) {
  return clientOrderId === undefined
    ? undefined
    : ownerships.find((ownership) => ownership.clientOrderId === clientOrderId)
}

function findOwnershipByBrokerId({ ownerships, brokerOrderId }) {
  return brokerOrderId === undefined
    ? undefined
    : ownerships.find((ownership) => ownership.brokerOrderId === brokerOrderId)
}

export function findOrderOwnership({ ownerships, clientOrderId, brokerOrderId } = {}) {
  validateOwnershipLookup({
    clientOrderId,
    brokerOrderId,
  })
  const byClientOrderId = findOwnershipByClientId({
    ownerships,
    clientOrderId,
  })
  const byBrokerOrderId = findOwnershipByBrokerId({
    ownerships,
    brokerOrderId,
  })
  if (clientOrderId !== undefined && brokerOrderId !== undefined &&
      byClientOrderId !== byBrokerOrderId) {
    throw new Error("Order ownership clientOrderId and brokerOrderId identify different registered orders")
  }
  return byClientOrderId ?? byBrokerOrderId
}

/**
 * Compare two normalized ownership records without changing their identities.
 *
 * @param {object} options
 * @param {object} options.current
 * @param {object} options.next
 * @returns {boolean} Whether every ownership field matches.
 */
export function hasSameOrderOwnership({ current, next } = {}) {
  return JSON.stringify(current) === JSON.stringify(next)
}

/**
 * Attach a broker identity without changing the original client or strategy ownership.
 *
 * @param {object} options
 * @param {object[]} options.ownerships
 * @param {string} options.clientOrderId
 * @param {string} options.brokerOrderId
 * @returns {ReadonlyArray<object>} Updated immutable ownership records.
 */
export function attachBrokerOrderIdToOwnership({ ownerships, clientOrderId, brokerOrderId } = {}) {
  return Object.freeze(ownerships.map((ownership) => {
    if (ownership.clientOrderId !== clientOrderId) {
      return ownership
    }
    return Object.freeze({
      ...ownership,
      brokerOrderId,
    })
  }))
}
