import { Broker } from "../../../src/index.js"

/**
 * Construct the Bitunix Spot LIVE-mode facade while keeping mutations explicitly gated.
 *
 * @param {{credentials: {apiKey: string, apiSecret: string}, allowLiveOrderMutations: boolean, dependencies?: object, BrokerClass?: typeof Broker}} options
 * @returns {Broker}
 */
export function createOperatorBroker({
  credentials,
  allowLiveOrderMutations,
  dependencies,
  BrokerClass = Broker,
} = {}) {
  if (
    !credentials
    || typeof credentials.apiKey !== "string"
    || typeof credentials.apiSecret !== "string"
  ) {
    throw new TypeError("Operator Broker requires parsed Bitunix API credentials")
  }
  if (typeof allowLiveOrderMutations !== "boolean") {
    throw new TypeError("Operator Broker requires an explicit mutation permission")
  }
  return new BrokerClass({
    provider: "bitunix",
    apiKey: credentials.apiKey,
    apiSecret: credentials.apiSecret,
    tradingMode: "live",
    providerOptions: {
      allowLiveOrderMutations,
      ...(dependencies === undefined ? {} : { dependencies }),
    },
  })
}
