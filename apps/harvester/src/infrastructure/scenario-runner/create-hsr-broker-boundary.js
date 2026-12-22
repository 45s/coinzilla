import { SystemCustomError } from "@coinzilla/utils"
import { BROKER_OPTIONAL_METHODS } from "@coinzilla/brokers"

const SAFE_SIMULATION_METHODS = new Set([
  "connect",
  "disconnect",
  "getExchangeMarkets",
  "getPrices",
  "getCandles",
  "getSymbolFilters",
  "getOrderPriceBounds",
  "getAccountSnapshot",
  "getOpenOrders",
  "getOrder",
  "getCanonicalOrder",
  "getFills",
  "getCanonicalOrderHistory",
  "subscribeForPrices",
  "subscribeForBookTicker",
  "subscribeForUserData",
  "placeOrder",
  "cancelOrder",
])
const OPTIONAL_SIMULATION_METHODS = new Set(BROKER_OPTIONAL_METHODS)
const SAFE_BROKER_PROPERTIES = new Set([
  "simulationOnly",
  "providerInstanceId",
  "providerType",
  "accountId",
  "environment",
])

const EMPTY_ARGUMENTS = Object.freeze([])

export class HsrBrokerOperationBlockedError extends SystemCustomError {
  constructor({ operation } = {}) {
    super(
      `NOT_ALLOWED_IN_HSR: Harvester Scenario Runner blocked broker operation "${operation}".`,
      {
        code: "NOT_ALLOWED_IN_HSR",
        context: {
          operation,
          boundary: "hsr-broker",
        },
      },
    )
    this.name = "HsrBrokerOperationBlockedError"
    this.operation = operation
  }
}

function isPlainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function validateSimulationBroker({ broker }) {
  if (broker === null || typeof broker !== "object" || Array.isArray(broker)) {
    throw new TypeError("HSR broker boundary requires a simulation broker object")
  }
  const prototype = Object.getPrototypeOf(broker)
  const simulationOnly = Object.getOwnPropertyDescriptor(broker, "simulationOnly")
  const capabilities = getOwnBrokerMethod({
    broker,
    method: "capabilities",
  })
  const simulatedSubmission = getOwnBrokerMethod({
    broker,
    method: "submitSimulatedOrder",
  })
  const simulatedCancellation = getOwnBrokerMethod({
    broker,
    method: "cancelSimulatedOrder",
  })
  if ((prototype !== Object.prototype && prototype !== null) ||
      simulationOnly?.value !== true ||
      typeof simulationOnly.get === "function" ||
      typeof simulationOnly.set === "function") {
    throw new TypeError("HSR broker boundary refuses a broker that is not an explicit plain-object simulation")
  }
  if (!isPlainRecord(capabilities)) {
    throw new TypeError("HSR simulation broker must expose a plain capability record")
  }
  if (typeof simulatedSubmission !== "function") {
    throw new TypeError("HSR simulation broker must expose submitSimulatedOrder instead of an exchange placeOrder operation")
  }
  if (typeof simulatedCancellation !== "function") {
    throw new TypeError("HSR simulation broker must expose cancelSimulatedOrder instead of an exchange cancelOrder operation")
  }
}

function getOwnBrokerMethod({ broker, method }) {
  const descriptor = Object.getOwnPropertyDescriptor(broker, method)
  return descriptor && Object.hasOwn(descriptor, "value")
    ? descriptor.value
    : undefined
}

function createBlockedMethod({ operation, onBlocked, blockedOperations, trace }) {
  return async function rejectHsrBrokerMutation() {
    const error = new HsrBrokerOperationBlockedError({ operation })
    const evidence = Object.freeze({
      operation,
      code: error.code,
    })
    blockedOperations.push(evidence)
    try {
      trace.push(Object.freeze({
        type: "BROKER_OPERATION_BLOCKED",
        ...evidence,
      }))
    } catch (traceError) {
      error.cause = traceError
    }
    try {
      onBlocked?.(evidence)
    } catch (diagnosticError) {
      error.cause ??= diagnosticError
    }
    throw error
  }
}

function freezeCapabilityValue(value) {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value
  }
  for (const nestedValue of Object.values(value)) {
    freezeCapabilityValue(nestedValue)
  }
  return Object.freeze(value)
}

function cloneCapabilities({ capabilities }) {
  if (capabilities === undefined) {
    return undefined
  }
  try {
    return freezeCapabilityValue(structuredClone(capabilities))
  } catch {
    throw new TypeError("HSR simulation broker capabilities must be serializable data")
  }
}

function createSimulatedBrokerOperation({ operation, broker, method, trace }) {
  const simulatedOperation = getOwnBrokerMethod({
    broker,
    method,
  })
  return (...arguments_) => {
    trace.push(Object.freeze({
      type: "SIMULATED_BROKER_OPERATION",
      operation,
    }))
    return Reflect.apply(simulatedOperation, broker, arguments_)
  }
}

function resolveSafeSimulationMethod({ property, broker, guardedBroker }) {
  const operation = getOwnBrokerMethod({
    broker,
    method: property,
  })
  if (typeof operation !== "function") {
    if (OPTIONAL_SIMULATION_METHODS.has(property)) {
      return undefined
    }
    throw new TypeError(`HSR simulation broker is missing permitted simulation method "${property}".`)
  }
  return (...arguments_) => Reflect.apply(operation, guardedBroker, arguments_)
}

function resolveGuardedBrokerProperty({
  property,
  broker,
  capabilities,
  guardedBroker,
  onBlocked,
  blockedOperations,
  trace,
}) {
  if (property === "then") {
    return undefined
  }
  if (property === "capabilities") {
    return capabilities
  }
  if (typeof property !== "string") {
    return undefined
  }
  if (SAFE_BROKER_PROPERTIES.has(property)) {
    return getOwnBrokerMethod({
      broker,
      method: property,
    })
  }
  if (property === "placeOrder") {
    return createSimulatedBrokerOperation({
      operation: property,
      broker,
      method: "submitSimulatedOrder",
      trace,
    })
  }
  if (property === "cancelOrder") {
    return createSimulatedBrokerOperation({
      operation: property,
      broker,
      method: "cancelSimulatedOrder",
      trace,
    })
  }
  if (!SAFE_SIMULATION_METHODS.has(property)) {
    return createBlockedMethod({
      operation: property,
      onBlocked,
      blockedOperations,
      trace,
    })
  }
  return resolveSafeSimulationMethod({
    property,
    broker,
    guardedBroker,
  })
}

function createGuardedBroker({
  broker,
  onBlocked,
  blockedOperations,
  trace,
}) {
  const capabilities = cloneCapabilities({
    capabilities: getOwnBrokerMethod({
      broker,
      method: "capabilities",
    }),
  })
  const target = Object.create(null)
  const guardedBroker = new Proxy(target, {
    get(...argumentsList) {
      const [, property] = argumentsList
      return resolveGuardedBrokerProperty({
        property,
        broker,
        capabilities,
        guardedBroker,
        onBlocked,
        blockedOperations,
        trace,
      })
    },
    getPrototypeOf() {
      return null
    },
    set() {
      return false
    },
    defineProperty() {
      return false
    },
    deleteProperty() {
      return false
    },
    ownKeys() {
      return EMPTY_ARGUMENTS
    },
  })
  return guardedBroker
}

/**
 * Expose run-local simulation reads plus explicit in-memory order placement and
 * cancellation adapters. Public placeOrder/cancelOrder calls are routed only to
 * submitSimulatedOrder/cancelSimulatedOrder; all other mutations, compatibility
 * aliases and future methods fail closed. The concrete broker is never returned.
 *
 * @param {{broker: object, trace?: object[], onBlocked?: (entry: {operation: string, code: string}) => void}} options
 * @returns {{broker: object, getBlockedOperations: () => Array<{operation: string, code: string}>, getTrace: () => object[]}}
 */
export function createHsrBrokerBoundary({ broker, trace = [], onBlocked } = {}) {
  validateSimulationBroker({ broker })
  if (!Array.isArray(trace)) {
    throw new TypeError("HSR broker boundary trace must be an array")
  }
  if (onBlocked !== undefined && typeof onBlocked !== "function") {
    throw new TypeError("HSR broker boundary onBlocked must be a function")
  }
  const blockedOperations = []
  return Object.freeze({
    broker: createGuardedBroker({
      broker,
      onBlocked,
      blockedOperations,
      trace,
    }),
    getBlockedOperations: () => Object.freeze([...blockedOperations]),
    getTrace: () => Object.freeze([...trace]),
  })
}
