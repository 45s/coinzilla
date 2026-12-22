import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  multiplyDecimal,
  subtractDecimal,
} from "@coinzilla/utils"

export function addAmount({ amounts, asset, amount }) {
  const current = amounts.get(asset) ?? "0"
  amounts.set(asset, addDecimal({ left: current, 
    
    right: amount }))
}

export function requireAmount({ value, field }) {
  if (typeof value !== "string") {
    throw new TypeError(`${field} must be an exact decimal string`)
  }
  
  assertDecimalString({ value, 
    field })
  return value
}

function getOrderPrice({ order }) {
  const value = order.originalPrice ?? order.limitPrice?.amount ?? order.price?.amount ?? order.price
  return typeof value === "number" ? String(value) : value
}

function getOpenOrderIdentity({ order }) {
  return {
    brokerOrderId: order.brokerOrderId ?? order.id,
    symbol: order.market?.symbol ?? order.symbol,
    clientOrderId: order.clientOrderId,
    originalQuantity: order.originalQuantity?.amount ?? order.originalQuantity,
    executedQuantity: order.executedQuantity?.amount ?? order.executedQuantity,
  }
}

function normalizeOrderStatus({ status }) {
  return status === "NEW" ? "OPEN" : status
}

function indexRecoveredOrders({ orders }) {
  const recoveredByBrokerId = new Map()
  const recoveredByClientOrderId = new Map()
  for (const order of orders) {
    if (recoveredByClientOrderId.has(order.clientOrderId)) {
      throw new Error(`Recovered OrderRegistry contains duplicate clientOrderId ${order.clientOrderId}`)
    }
    recoveredByClientOrderId.set(order.clientOrderId, order)
    if (typeof order.brokerOrderId !== "string" || !order.brokerOrderId.trim()) {
      continue
    }
    if (recoveredByBrokerId.has(order.brokerOrderId)) {
      throw new Error(`Recovered OrderRegistry contains duplicate brokerOrderId ${order.brokerOrderId}`)
    }
    recoveredByBrokerId.set(order.brokerOrderId, order)
  }
  return {
    recoveredByBrokerId,
    recoveredByClientOrderId,
  }
}

function validateExpectedOpenOrder({ order }) {
  if (!["OPEN", "PARTIALLY_FILLED"].includes(order.status)) {
    throw new Error(`Recovered active order remains unresolved and cannot pass account audit: ${order.clientOrderId}`)
  }
  if (typeof order.brokerOrderId !== "string" || !order.brokerOrderId.trim()) {
    throw new Error(`Recovered active order has no brokerOrderId: ${order.clientOrderId}`)
  }
  const remainingQuantity = subtractDecimal({
    left: order.originalQuantity.amount,
    right: order.executedQuantity.amount,
  })
  if (compareDecimal({
    left: remainingQuantity,
    right: "0",
  }) <= 0) {
    throw new Error(`Recovered active order has no remaining quantity: ${order.clientOrderId}`)
  }
  if (!["LIMIT", "LIMIT_MAKER"].includes(order.type) || !order.limitPrice) {
    throw new Error(`Recovered active order is not a supported LIMIT commitment: ${order.clientOrderId}`)
  }
  if (!["BUY", "SELL"].includes(order.side)) {
    throw new Error(`Recovered active order has an unsupported side: ${order.clientOrderId}`)
  }
  return remainingQuantity
}

function addExpectedOrderCommitment({ order, expectedByBrokerId, expectedLocked }) {
  const remainingQuantity = validateExpectedOpenOrder({ order })
  if (expectedByBrokerId.has(order.brokerOrderId)) {
    throw new Error(`Recovered OrderRegistry contains duplicate brokerOrderId ${order.brokerOrderId}`)
  }
  expectedByBrokerId.set(order.brokerOrderId, order)
  const asset = order.side === "BUY"
    ? order.market.quoteAsset.code
    : order.market.baseAsset.code
  const amount = order.side === "BUY"
    ? multiplyDecimal({
      left: remainingQuantity,
      right: order.limitPrice.amount,
    })
    : remainingQuantity
  addAmount({
    amounts: expectedLocked,
    asset,
    amount,
  })
}

export function createExpectedOrderCommitments({ recoveredState }) {
  const expectedOpenOrders = recoveredState.orderRegistry.getActiveOrders({})
  const {
    recoveredByBrokerId,
    recoveredByClientOrderId,
  } = indexRecoveredOrders({
    orders: recoveredState.orderRegistry.orders,
  })
  const expectedByBrokerId = new Map()
  const expectedLocked = new Map()
  for (const order of expectedOpenOrders) {
    addExpectedOrderCommitment({
      order,
      expectedByBrokerId,
      expectedLocked,
    })
  }
  return {
    expectedOpenOrders,
    expectedByBrokerId,
    recoveredByBrokerId,
    recoveredByClientOrderId,
    expectedLocked,
  }
}

function validateUnownedOrderQuantities({ identity, brokerOrderId }) {
  const originalQuantity = requireAmount({
    value: identity.originalQuantity,
    field: `Unowned order ${brokerOrderId}.originalQuantity`,
  })
  const executedQuantity = requireAmount({
    value: identity.executedQuantity,
    field: `Unowned order ${brokerOrderId}.executedQuantity`,
  })
  const remainingQuantity = subtractDecimal({
    left: originalQuantity,
    right: executedQuantity,
  })
  if (compareDecimal({
    left: remainingQuantity,
    right: "0",
  }) <= 0) {
    throw new Error(`Unowned exchange order has no positive remaining quantity: ${brokerOrderId}`)
  }
  return remainingQuantity
}

function validateUnownedOrderPrice({ order, brokerOrderId }) {
  const actualPrice = requireAmount({
    value: getOrderPrice({ order }),
    field: `Unowned order ${brokerOrderId}.price`,
  })
  if (compareDecimal({
    left: actualPrice,
    right: "0",
  }) <= 0) {
    throw new Error(`Unowned exchange order price must be positive: ${brokerOrderId}`)
  }
  return actualPrice
}

function createUnownedOpenOrderCommitment({
  order,
  identity,
  brokerOrderId,
  symbol,
  marketsBySymbol,
}) {
  const externalMarket = marketsBySymbol.get(symbol)
  if (!externalMarket) {
    throw new Error(`Canonical Market metadata is missing for unowned open order ${symbol}`)
  }
  const actualStatus = normalizeOrderStatus({ status: order.status })
  if (!["OPEN", "PARTIALLY_FILLED"].includes(actualStatus)) {
    throw new Error(`Unowned exchange order has an unsupported open status: ${brokerOrderId}`)
  }
  if (!["LIMIT", "LIMIT_MAKER"].includes(order.type)) {
    throw new Error(`Unowned exchange order has an unsupported commitment type: ${brokerOrderId}`)
  }
  const remainingQuantity = validateUnownedOrderQuantities({
    identity,
    brokerOrderId,
  })
  const actualPrice = validateUnownedOrderPrice({
    order,
    brokerOrderId,
  })
  if (!["BUY", "SELL"].includes(order.side)) {
    throw new Error(`Unowned exchange order has an unsupported side: ${brokerOrderId}`)
  }
  const asset = order.side === "BUY"
    ? externalMarket.quoteAsset.code
    : externalMarket.baseAsset.code
  const amount = order.side === "BUY"
    ? multiplyDecimal({
      left: remainingQuantity,
      right: actualPrice,
    })
    : remainingQuantity
  return {
    actualStatus,
    asset,
    amount,
  }
}

function validateUnownedOpenOrder({
  order,
  identity,
  brokerOrderId,
  symbol,
  marketsBySymbol,
  expectedLocked,
  blockedMarkets,
  unownedOpenOrders,
}) {
  const commitment = createUnownedOpenOrderCommitment({
    order,
    identity,
    brokerOrderId,
    symbol,
    marketsBySymbol,
  })
  addAmount({
    amounts: expectedLocked,
    asset: commitment.asset,
    amount: commitment.amount,
  })
  blockedMarkets.add(symbol)
  unownedOpenOrders.push(Object.freeze({
    brokerOrderId,
    clientOrderId: identity.clientOrderId,
    symbol,
    side: order.side,
    type: order.type,
    status: commitment.actualStatus,
  }))
}

function validateOwnedOpenOrder({ order, identity, expected, symbol, brokerOrderId, actualOpenByBrokerId }) {
  const actualPrice = getOrderPrice({ order })
  const expectedPrice = expected.limitPrice?.amount
  const actualStatus = normalizeOrderStatus({ status: order.status })
  const expectedStatus = normalizeOrderStatus({ status: expected.status })
  if (
    expected.clientOrderId !== identity.clientOrderId ||
    expected.market.symbol !== symbol ||
    expected.side !== order.side ||
    expected.type !== order.type ||
    expectedStatus !== actualStatus ||
    compareDecimal({ left: expected.originalQuantity.amount, 
      right: identity.originalQuantity }) !== 0 ||
    compareDecimal({ left: expected.executedQuantity.amount, 
      right: identity.executedQuantity }) !== 0 ||
    compareDecimal({ left: expectedPrice, 
      right: actualPrice }) !== 0
  ) {
    throw new Error(`Exchange open-order facts contradict recovered ownership for broker order ${brokerOrderId}`)
  }
  actualOpenByBrokerId.set(brokerOrderId, order)
}

function inspectExchangeOpenOrder({ order, context }) {
  const identity = getOpenOrderIdentity({ order })
  const { brokerOrderId, symbol } = identity
  if (
    typeof brokerOrderId !== "string" ||
    !brokerOrderId.trim() ||
    typeof symbol !== "string" ||
    !symbol.trim() ||
    typeof identity.clientOrderId !== "string" ||
    !identity.clientOrderId.trim()
  ) {
    throw new Error("Exchange open-order snapshot contains an order without canonical identity")
  }
  if (context.seenOpenOrderIds.has(brokerOrderId)) {
    throw new Error(`Exchange open-order snapshot contains duplicate brokerOrderId ${brokerOrderId}`)
  }
  context.seenOpenOrderIds.add(brokerOrderId)
  const expected = context.expectedByBrokerId.get(brokerOrderId)
  if (expected) {
    validateOwnedOpenOrder({
      order,
      identity,
      expected,
      symbol,
      brokerOrderId,
      actualOpenByBrokerId: context.actualOpenByBrokerId,
    })
    return
  }
  if (context.recoveredByBrokerId.has(brokerOrderId)) {
    throw new Error(`Exchange reports a non-active recovered order as open: ${brokerOrderId}`)
  }
  if (context.recoveredByClientOrderId.has(identity.clientOrderId)) {
    throw new Error(`Unowned exchange order clientOrderId conflicts with recovered order ownership: ${identity.clientOrderId}`)
  }
  validateUnownedOpenOrder({
    order,
    identity,
    brokerOrderId,
    symbol,
    marketsBySymbol: context.marketsBySymbol,
    expectedLocked: context.expectedLocked,
    blockedMarkets: context.blockedMarkets,
    unownedOpenOrders: context.unownedOpenOrders,
  })
}

export function inspectExchangeOpenOrders({
  openOrders,
  expectedByBrokerId,
  recoveredByBrokerId,
  recoveredByClientOrderId,
  marketsBySymbol,
  expectedLocked,
}) {
  const context = {
    expectedByBrokerId,
    recoveredByBrokerId,
    recoveredByClientOrderId,
    marketsBySymbol,
    expectedLocked,
    actualOpenByBrokerId: new Map(),
    seenOpenOrderIds: new Set(),
    unownedOpenOrders: [],
    blockedMarkets: new Set(),
  }
  for (const order of openOrders) {
    inspectExchangeOpenOrder({
      order,
      context,
    })
  }
  if (context.actualOpenByBrokerId.size !== expectedByBrokerId.size) {
    const missing = [...expectedByBrokerId.keys()].filter((id) =>
      !context.actualOpenByBrokerId.has(id)
    )
    throw new Error(`Recovered active orders are missing from the exchange open-order snapshot: ${missing.join(", ")}`)
  }
  return {
    actualOpenByBrokerId: context.actualOpenByBrokerId,
    unownedOpenOrders: context.unownedOpenOrders,
    blockedMarkets: context.blockedMarkets,
    seenOpenOrderIds: context.seenOpenOrderIds,
  }
}

export function validateLockedBalances({
  expectedLocked,
  currentByAsset,
  baselineByAsset,
  thirdAssetCommissionCodes,
  marketAssetCodes,
}) {
  for (const [asset, expected] of expectedLocked) {
    const actual = currentByAsset.get(asset)?.locked ?? "0"
    if (compareDecimal({ left: actual, 
      right: expected }) !== 0) {
      throw new Error(
        `Exchange locked balance does not match recovered order commitments for ${asset}: expected ${expected}, received ${actual}`,
      )
    }
  }
  for (const [asset, actual] of currentByAsset) {
    const initialLocked = baselineByAsset.get(asset)?.locked ?? "0"
    const expected = expectedLocked.get(asset) ??
      (thirdAssetCommissionCodes.has(asset) && !marketAssetCodes.has(asset) ? initialLocked : "0")
    if (compareDecimal({ left: actual.locked, 
      right: expected }) !== 0) {
      throw new Error(
        `Exchange has unexplained locked funds for ${asset}: expected ${expected}, received ${actual.locked}`,
      )
    }
  }
}

