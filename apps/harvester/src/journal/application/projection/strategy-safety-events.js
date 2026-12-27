import { requireString } from "./projection-primitives.js"


export function handleStrategyPausedEvent({ data, state }) {
  const symbol = requireString({ value: data.symbol,
field: "symbol" })
  const reason = requireString({ value: data.reason,
field: "reason" })
  state.pausedMarkets.set(symbol, reason)
}


export function handleExecutionSafetyEvent({ data, name, sequence, state }) {
  const symbol = requireString({ value: data.symbol,
field: `${name} symbol` })
  const reason = requireString({
    value: data.reason ?? data.error?.message ?? data.error?.code ?? name,
    field: `${name} reason`,
  })
  state.stickySafetyBlockers.push(Object.freeze({
    eventName: name,
    symbol,
    reason,
    ...(data.clientOrderId === undefined ? {} : {
      clientOrderId: requireString({
        value: data.clientOrderId,
        field: `${name} clientOrderId`,
      }),
    }),
    ...(data.brokerOrderId === undefined ? {} : {
      brokerOrderId: requireString({
        value: data.brokerOrderId,
        field: `${name} brokerOrderId`,
      }),
    }),
    ...(data.fillId === undefined ? {} : {
      fillId: requireString({ value: data.fillId,
field: `${name} fillId` }),
    }),
    sequence,
  }))
}
