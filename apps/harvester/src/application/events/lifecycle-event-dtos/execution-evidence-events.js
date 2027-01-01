import { Fill } from "@coinzilla/entities"
import { compareDecimal, toResult } from "@coinzilla/utils"
import { requireNonNegativeSafeInteger, requireString, requireBoolean, mapProviderProvenance, mapArrayWithIndex, safeError, mapData, requireDecimalString, requireExecutionOrderFacts, mapOrderHistoryOwnership } from "./validation-primitives.js"



/** Map a canonical Fill only after both accounting projections were committed. */
const mapCommissionAmountData = ({ commission, index }) => ({
  amount: requireDecimalString({
    value: commission.amount?.amount,
    field: `commissions[${index}].amount`,
  }),
  assetId: requireString({
    value: commission.amount?.asset?.id,
    field: `commissions[${index}].assetId`,
  }),
  asset: requireString({
    value: commission.amount?.asset?.code,
    field: `commissions[${index}].asset`,
  }),
})


const hasValidMarketCommissionAssetIdentity = ({ fill, assetId, asset }) => {
  const { baseAsset, quoteAsset } = fill.market
  const isBaseAsset = assetId === baseAsset?.id
  const isQuoteAsset = assetId === quoteAsset?.id
  return !(
    (isBaseAsset && asset !== baseAsset?.code) ||
    (isQuoteAsset && asset !== quoteAsset?.code) ||
    (!isBaseAsset && !isQuoteAsset &&
      (asset === baseAsset?.code || asset === quoteAsset?.code))
  )
}


const mapCommissionAssetData = ({ fill, commission, index }) => {
  const { amount, assetId, asset } = mapCommissionAmountData({
    commission,
    index,
  })
  const isBaseAsset = assetId === fill.market.baseAsset?.id
  const isQuoteAsset = assetId === fill.market.quoteAsset?.id
  if (!hasValidMarketCommissionAssetIdentity({
    fill,
    assetId,
    asset,
  })) {
    throw new TypeError("Commission asset ID and code do not match the market asset identity")
  }
  return {
    amount,
    assetId,
    asset,
    isThirdAsset: !isBaseAsset && !isQuoteAsset,
  }
}




const mapCommissionQuoteValueData = ({
  fill,
  commission,
  index,
  isThirdAsset,
  hasPositiveCommission,
}) => {
  if (commission.quoteValue === undefined) {
    return undefined
  }
  const amount = requireDecimalString({
    value: commission.quoteValue?.amount,
    field: `commissions[${index}].quoteValue.amount`,
  })
  const assetId = requireString({
    value: commission.quoteValue?.asset?.id,
    field: `commissions[${index}].quoteValue.assetId`,
  })
  const asset = requireString({
    value: commission.quoteValue?.asset?.code,
    field: `commissions[${index}].quoteValue.asset`,
  })
  if (assetId !== fill.market.quoteAsset?.id || asset !== fill.market.quoteAsset?.code) {
    throw new TypeError("Commission quote valuation must use the market quote asset")
  }
  const comparison = compareDecimal({
    left: amount,
    right: "0",
  })
  if (comparison < 0 || (isThirdAsset && hasPositiveCommission && comparison === 0)) {
    throw new RangeError("Commission quote valuation must be positive for a non-zero third-asset fee")
  }
  return {
    amount,
    assetId,
    asset,
  }
}


const mapFillCommissionData = ({ fill, commission, index }) => {
  const {
    amount,
    assetId,
    asset,
    isThirdAsset,
  } = mapCommissionAssetData({
    fill,
    commission,
    index,
  })
  const hasPositiveCommission = compareDecimal({
    left: amount,
    right: "0",
  }) > 0
  if (isThirdAsset && hasPositiveCommission && commission.quoteValue === undefined) {
    throw new TypeError("Third-asset commission requires historical quote valuation")
  }
  const quoteValue = mapCommissionQuoteValueData({
    fill,
    commission,
    index,
    isThirdAsset,
    hasPositiveCommission,
  })
  return {
    amount,
    assetId,
    asset,
    ...(quoteValue === undefined ? {} : { quoteValue }),
  }
}


function requireFillSide({ fill }) {
  if (fill.side !== "BUY" && fill.side !== "SELL") {
    throw new TypeError("fill.side must be BUY or SELL")
  }
  return fill.side
}


function mapFillIdentityData({ fill }) {
  return {
    fillId: requireString({
      value: fill.id,
      field: "fillId",
    }),
    tradeId: requireString({
      value: fill.tradeId,
      field: "tradeId",
    }),
    brokerOrderId: requireString({
      value: fill.brokerOrderId,
      field: "brokerOrderId",
    }),
    ...(fill.clientOrderId === undefined ? {} : {
      clientOrderId: requireString({
        value: fill.clientOrderId,
        field: "clientOrderId",
      }),
    }),
    ...mapProviderProvenance({
      value: fill,
      field: "fill",
    }),
  }
}


function mapFillExecutionData({ fill }) {
  return {
    symbol: requireString({
      value: fill.market.symbol,
      field: "symbol",
    }),
    side: requireFillSide({ fill }),
    price: requireDecimalString({
      value: fill.price?.amount,
      field: "price",
    }),
    quantity: requireDecimalString({
      value: fill.quantity?.amount,
      field: "quantity",
    }),
    quoteQuantity: requireDecimalString({
      value: fill.quoteQuantity?.amount,
      field: "quoteQuantity",
    }),
    liquidityRole: requireString({
      value: fill.liquidityRole,
      field: "liquidityRole",
    }),
    ...(fill.executedAt === undefined ? {} : {
      executedAt: requireNonNegativeSafeInteger({
        value: fill.executedAt,
        field: "fill.executedAt",
      }),
    }),
    commissions: mapArrayWithIndex({
      values: fill.commissions,
      mapper: ({ value: commission, index }) => mapFillCommissionData({
        fill,
        commission,
        index,
      }),
    }),
    commissionStatus: requireString({
      value: fill.commissionStatus,
      field: "commissionStatus",
    }),
  }
}


function mapFillAppliedFields({ fill, ownership }) {
  if (!(fill instanceof Fill)) {
    throw new TypeError("fill must be a canonical Fill")
  }
  return {
    ...mapFillIdentityData({ fill }),
    ...mapFillExecutionData({ fill }),
    ...(ownership === undefined ? {} : mapOrderHistoryOwnership({ ownership })),
  }
}


export const mapFillAppliedData = (input = {}) =>
  mapData({
    input,
    operation: "Fill-applied event mapping",
    mapper: ({ fill, ownership }) => mapFillAppliedFields({
      fill,
      ownership,
    }),
  })



const requireExecutionFillFacts = ({ fill }) => {
  if (!(fill instanceof Fill)) {throw new TypeError("fill must be a canonical Fill")}
  return {
    fillId: requireString({ value: fill.id,
      field: "fillId" }),
    ...mapProviderProvenance({
          value: fill,
          field: "fill",
        }),
    fillBrokerOrderId: requireString({ value: fill.brokerOrderId,
      field: "fillBrokerOrderId" }),
    fillSymbol: requireString({ value: fill.market?.symbol,
      field: "fillSymbol" }),
    fillSide: fill.side === "BUY" || fill.side === "SELL"
      ? fill.side
      : (() => { throw new TypeError("fill.side must be BUY or SELL") })(),
  }
}


/** Map an order update that cannot be associated with a Harvester-owned order. */
export const mapExecutionUnownedOrderData = (input = {}) =>
  mapData({
    input,
    operation: "Execution-unowned-order event mapping",
    mapper: ({ order }) => ({
      ...requireExecutionOrderFacts({ order }),
      reason: "UNKNOWN_OR_EXTERNAL_ORDER_EVENT",
    }),
  })


/** Map a missing or identity-mismatched Fill without exposing the raw event. */
export const mapExecutionInvalidFillData = (input = {}) =>
  mapData({
    input,
    operation: "Execution-invalid-Fill event mapping",
    mapper: ({ order, fill, reason, error }) => {
      if (!["MISSING_FILL", "IDENTITY_MISMATCH"].includes(reason)) {
        throw new TypeError("reason must be MISSING_FILL or IDENTITY_MISMATCH")
      }
      return {
        ...requireExecutionOrderFacts({ order }),
        reason,
        ...(fill === undefined ? {} : requireExecutionFillFacts({ fill })),
        ...(error === undefined ? {} : { error: safeError({ error }) }),
      }
    },
  })


/** Map accounting failure after the canonical Fill has been validated. */
export const mapExecutionAccountingFailedData = (input = {}) =>
  mapData({
    input,
    operation: "Execution-accounting-failed event mapping",
    mapper: ({ order, fill, ownership, error }) => ({
      ...requireExecutionOrderFacts({ order }),
      ...requireExecutionFillFacts({ fill }),
      ...(ownership === undefined ? {} : mapOrderHistoryOwnership({ ownership })),
      error: safeError({ error }),
    }),
  })



/** Map an idempotent duplicate Fill without implying a second accounting application. */
export const mapDuplicateFillData = (input = {}) => {
  const fillResult = mapFillAppliedData(input)
  if (!fillResult.ok) {return fillResult}
  return toResult({ data: { ...fillResult.data,
    duplicate: true } })
}


function copyBrokerEvidenceStringFields({
    evidence,
    data,
  }) {
  const fields = [
    "symbol",
    "clientOrderId",
    "originalClientOrderId",
    "side",
    "orderType",
    "timeInForce",
    "executionType",
    "orderStatus",
    "rejectReason",
    "selfTradePreventionMode",
    "matchType",
  ]
  for (const field of fields) {
    if (evidence[field] === undefined) {
      continue
    }
    if (typeof evidence[field] !== "string") {
      throw new TypeError(`evidence.${field} must be a string`)
    }
    data[field] = evidence[field].slice(0, 256)
  }
  if (evidence.commissionAsset !== undefined) {
    if (evidence.commissionAsset !== null && typeof evidence.commissionAsset !== "string") {
      throw new TypeError("evidence.commissionAsset must be a string or null")
    }
    data.commissionAsset = evidence.commissionAsset
  }
}


function copyBrokerEvidenceIdentifierFields({
    evidence,
    data,
  }) {
  for (const field of ["orderId", "orderListId", "tradeId", "executionId", "tradeGroupId"]) {
    if (evidence[field] !== undefined) {
      data[field] = String(evidence[field])
    }
  }
}


function copyBrokerEvidenceDecimalFields({
    evidence,
    data,
  }) {
  const fields = [
    "orderQuantity",
    "orderPrice",
    "stopPrice",
    "icebergQuantity",
    "quoteOrderQuantity",
    "lastExecutedQuantity",
    "cumulativeExecutedQuantity",
    "lastExecutedPrice",
    "commissionAmount",
    "cumulativeQuoteQuantity",
    "lastQuoteQuantity",
  ]
  for (const field of fields) {
    if (evidence[field] !== undefined) {
      data[field] = requireDecimalString({
        value: evidence[field],
        field: `evidence.${field}`,
      })
    }
  }
}


function copyBrokerEvidenceTimestampFields({
    evidence,
    data,
  }) {
  for (const field of ["eventTime", "transactionTime", "orderCreationTime", "workingTime"]) {
    if (evidence[field] !== undefined) {
      data[field] = requireNonNegativeSafeInteger({
        value: evidence[field],
        field: `evidence.${field}`,
      })
    }
  }
}


function copyBrokerEvidenceBooleanFields({
    evidence,
    data,
  }) {
  for (const field of ["isMaker", "working"]) {
    if (evidence[field] !== undefined) {
      data[field] = requireBoolean({
        value: evidence[field],
        field: `evidence.${field}`,
      })
    }
  }
}


function mapBrokerExecutionReportEvidence({ evidence }) {
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence) ||
      evidence.schemaVersion !== 1 || evidence.source !== "binance.spot.userData.executionReport") {
    throw new TypeError("evidence must be a version 1 Binance Spot executionReport")
  }
  const data = {
    schemaVersion: 1,
    source: "binance.spot.userData.executionReport",
  }
  copyBrokerEvidenceStringFields({
    evidence,
    data,
  })
  copyBrokerEvidenceIdentifierFields({
    evidence,
    data,
  })
  copyBrokerEvidenceDecimalFields({
    evidence,
    data,
  })
  copyBrokerEvidenceTimestampFields({
    evidence,
    data,
  })
  copyBrokerEvidenceBooleanFields({
    evidence,
    data,
  })
  return data
}


/** Preserve versioned, allowlisted Binance executionReport facts separately from normalized events. */
export const mapBrokerExecutionReportData = (input = {}) =>
  mapData({
    input,
    operation: "Broker execution-report evidence mapping",
    mapper: ({ evidence }) => mapBrokerExecutionReportEvidence({ evidence }),
  })
