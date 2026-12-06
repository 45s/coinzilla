import { SystemCustomError } from "@coinzilla/utils"

const SAFE_SIMULATION_METHODS = new Set([
  "connect",
  "disconnect",
  "getExchangeMarkets",
  "getPrices",
  "getCandles",
  "getSymbolFilters",
  "getAccountSnapshot",
  "getOpenOrders",
  "getOrder",
  "getFills",
  "getCanonicalOrderHistory",
  "subscribeForPrices",
  "subscribeForBookTicker",
  "subscribeForUserData",
  "placeOrder",
])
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
    const simulatedSubmission = getOwnBrokerMethod({
      broker,
      method: "submitSimulatedOrder",
    })
    return (...arguments_) => {
      trace.push(Object.freeze({
        type: "SIMULATED_BROKER_OPERATION",
        operation: property,
      }))
      return Reflect.apply(simulatedSubmission, broker, arguments_)
    }
  }
  if (!SAFE_SIMULATION_METHODS.has(property)) {
    return createBlockedMethod({
      operation: property,
      onBlocked,
      blockedOperations,
      trace,
    })
  }
  const operation = getOwnBrokerMethod({
    broker,
    method: property,
  })
  if (typeof operation !== "function") {
    throw new TypeError(`HSR simulation broker is missing permitted simulation method "${property}".`)
  }
  return (...arguments_) => {
    return Reflect.apply(operation, guardedBroker, arguments_)
  }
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
 * Expose only run-local simulated public market-data reads. Every other broker
 * method—including current mutations, compatibility aliases and future methods—
 * is a typed fail-closed rejection. The concrete broker is never returned.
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
