import { assertObjectInput } from "@coinzilla/utils"
import { SECRET_ASSIGNMENT, BEARER_TOKEN, URL_CREDENTIALS, isSafeInteger, requireNonNegativeSafeInteger, requireString, requireBoolean, mapArrayWithIndex, safeError, mapData } from "./validation-primitives.js"


const STRATEGY_MODES = Object.freeze(["read-only", "conservative", "aggressive"])

const TRADING_MODES = Object.freeze(["testnet", "live"])

const OUTCOMES = Object.freeze(["success", "failed"])


const requireSafeInteger = ({ value, field }) => {
  if (!isSafeInteger(value)) {throw new TypeError(`${field} must be a safe integer other than negative zero`)}
  return value
}


const requireStrategyMode = ({ value }) => {
  if (!STRATEGY_MODES.includes(value)) {
    throw new TypeError("strategyMode must be read-only, conservative, or aggressive")
  }
  return value
}


const requireTradingMode = ({ value }) => {
  if (!TRADING_MODES.includes(value)) {
    throw new TypeError("tradingMode must be testnet or live")
  }
  return value
}


const requireConfigurationFingerprint = ({ value }) => {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) {
    throw new TypeError("configurationFingerprint must be a lowercase SHA-256 hex digest")
  }
  return value
}


const requireMarkets = ({ value }) => {
  if (!Array.isArray(value)) {
    throw new TypeError("enabledMarkets must be an array")
  }
  const markets = mapArrayWithIndex({
    values: value,
    mapper: ({ value: symbol, index }) => requireString({
      value: symbol,
      field: `enabledMarkets[${index}]`,
    }),
  })
  if (new Set(markets).size !== markets.length) {
    throw new TypeError("enabledMarkets must not contain duplicates")
  }
  return markets
}


const BUILD_METADATA_SOURCES = Object.freeze(["git", "environment", "unavailable"])

const WORKING_TREE_STATES = Object.freeze(["clean", "dirty", "unknown"])


const requireNullableBuildText = ({ value, field, maxLength }) => {
  if (value === null) {return null}
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${field} must be a non-empty string or null`)
  }
  return value.trim()
    .replace(/[\r\n]+/g, " ")
    .replace(SECRET_ASSIGNMENT, "$1$2[REDACTED]")
    .replace(BEARER_TOKEN, "Bearer [REDACTED]")
    .replace(URL_CREDENTIALS, "$1[REDACTED]@")
    .slice(0, maxLength)
}


const requireBuildSource = ({ value }) => {
  assertObjectInput({ input: value,
    operation: "Harvester process-start source mapping" })
  const branch = requireNullableBuildText({ value: value.branch,
    field: "source.branch",
    maxLength: 160 })
  const commit = requireNullableBuildText({ value: value.commit,
    field: "source.commit",
    maxLength: 64 })
  if (commit !== null && !/^[a-f0-9]{40,64}$/i.test(commit)) {
    throw new TypeError("source.commit must be a 40–64 character hexadecimal SHA or null")
  }
  const commitMessage = requireNullableBuildText({ value: value.commitMessage,
    field: "source.commitMessage",
    maxLength: 240 })
  const commitDate = requireNullableBuildText({ value: value.commitDate,
    field: "source.commitDate",
    maxLength: 64 })
  if (commitDate !== null && Number.isNaN(Date.parse(commitDate))) {
    throw new TypeError("source.commitDate must be a valid timestamp or null")
  }
  if (!WORKING_TREE_STATES.includes(value.workingTree)) {
    throw new TypeError("source.workingTree must be clean, dirty, or unknown")
  }
  if (!BUILD_METADATA_SOURCES.includes(value.metadataSource)) {
    throw new TypeError("source.metadataSource must be git, environment, or unavailable")
  }
  return {
    branch,
    commit: commit?.toLowerCase() ?? null,
    shortCommit: commit?.slice(0, 8).toLowerCase() ?? null,
    commitMessage,
    commitDate: commitDate === null ? null : new Date(commitDate).toISOString(),
    workingTree: value.workingTree,
    metadataSource: value.metadataSource,
  }
}


/**
 * Map process-start facts to a small sanitized allowlisted DTO.
 * Extra input properties (including credentials and account data) are ignored.
 */
export const mapHarvesterProcessStartedData = (input = {}) =>
  mapData({
    input,
    operation: "Harvester process-start event mapping",
    mapper: ({
      application,
      version,
      runtimeSessionId,
      processId,
      startedAt,
      source,
    }) => {
      const normalizedStartedAt = requireString({ value: startedAt,
        field: "startedAt" })
      const startedAtDate = new Date(normalizedStartedAt)
      if (Number.isNaN(startedAtDate.getTime()) || startedAtDate.toISOString() !== normalizedStartedAt) {
        throw new TypeError("startedAt must be a canonical UTC ISO timestamp")
      }
      if (!Number.isSafeInteger(processId) || processId <= 0) {
        throw new TypeError("processId must be a positive safe integer")
      }
      return {
        application: requireString({ value: application,
          field: "application" }).slice(0, 80),
        version: requireString({ value: version,
          field: "version" }).slice(0, 80),
        runtimeSessionId: requireString({ value: runtimeSessionId,
          field: "runtimeSessionId" }).slice(0, 128),
        processId,
        startedAt: new Date(normalizedStartedAt).toISOString(),
        source: requireBuildSource({ value: source }),
      }
    },
  })


/** Map successful runtime startup facts to a small allowlisted DTO. */
export const mapHarvesterStartedData = (input = {}) =>
  mapData({
    input,
    operation: "Harvester started event mapping",
    mapper: ({
      broker,
      strategyMode,
      enabledMarkets,
      tradingEnabled,
      tradingMode,
    }) => ({
      broker: requireString({ value: broker,
        field: "broker" }),
      strategyMode: requireStrategyMode({ value: strategyMode }),
      enabledMarkets: requireMarkets({ value: enabledMarkets }),
      tradingEnabled: requireBoolean({ value: tradingEnabled,
        field: "tradingEnabled" }),
      tradingMode: requireTradingMode({ value: tradingMode }),
    }),
  })


/** Map a startup failure without exposing stack traces, causes, or raw Error objects. */
export const mapHarvesterStartupFailedData = (input = {}) =>
  mapData({
    input,
    operation: "Harvester startup-failed event mapping",
    mapper: ({ stage, error }) => ({
      stage: requireString({ value: stage,
        field: "stage" }),
      error: safeError({ error }),
    }),
  })


/** Map a completed shutdown attempt. */
export const mapHarvesterStoppedData = (input = {}) =>
  mapData({
    input,
    operation: "Harvester stopped event mapping",
    mapper: ({ reason, outcome, error }) => {
      if (!OUTCOMES.includes(outcome)) {
        throw new TypeError("outcome must be success or failed")
      }
      return {
        reason: requireString({ value: reason,
          field: "reason" }),
        outcome,
        ...(error === undefined ? {} : { error: safeError({ error }) }),
      }
    },
  })


/** Map only non-secret effective configuration facts, never the full config. */
export const mapConfigValidatedData = (input = {}) =>
  mapData({
    input,
    operation: "Configuration-validated event mapping",
    mapper: ({
      enabledMarkets,
      strategyMode,
      tradingMode,
      configurationFingerprint,
      tradingEnabled,
    }) => ({
      enabledMarkets: requireMarkets({ value: enabledMarkets }),
      strategyMode: requireStrategyMode({ value: strategyMode }),
      tradingMode: requireTradingMode({ value: tradingMode }),
      configurationFingerprint: requireConfigurationFingerprint({ value: configurationFingerprint }),
      tradingEnabled: requireBoolean({ value: tradingEnabled,
        field: "tradingEnabled" }),
    }),
  })


export const mapBrokerConnectedData = (input = {}) =>
  mapData({
    input,
    operation: "Broker-connected event mapping",
    mapper: ({ broker }) => ({
      broker: requireString({ value: broker,
        field: "broker" }),
    }),
  })


export const mapBrokerConnectionFailedData = (input = {}) =>
  mapData({
    input,
    operation: "Broker-connection-failed event mapping",
    mapper: ({ broker, error }) => ({
      broker: requireString({ value: broker,
        field: "broker" }),
      error: safeError({ error }),
    }),
  })


export const mapBrokerDisconnectedData = (input = {}) =>
  mapData({
    input,
    operation: "Broker-disconnected event mapping",
    mapper: ({ broker, outcome, error }) => {
      if (!OUTCOMES.includes(outcome)) {
        throw new TypeError("outcome must be success or failed")
      }
      return {
        broker: requireString({ value: broker,
          field: "broker" }),
        outcome,
        ...(error === undefined ? {} : { error: safeError({ error }) }),
      }
    },
  })


const STREAM_KINDS = Object.freeze(["user-data", "market-price"])


const requireStream = ({ value }) => {
  if (!STREAM_KINDS.includes(value)) {
    throw new TypeError("stream must be user-data or market-price")
  }
  return value
}


const optionalMarket = ({ value, stream }) => {
  if (stream === "market-price") {
    return requireString({ value,
      field: "market" })
  }
  if (value !== undefined) {
    throw new TypeError("market is only valid for market-price streams")
  }
  return undefined
}


export const mapBrokerSubscriptionEstablishedData = (input = {}) =>
  mapData({
    input,
    operation: "Broker-subscription-established event mapping",
    mapper: ({ broker, stream, market }) => {
      const normalizedStream = requireStream({ value: stream })
      const normalizedMarket = optionalMarket({ value: market,
        stream: normalizedStream })
      return {
        broker: requireString({ value: broker,
          field: "broker" }),
        stream: normalizedStream,
        ...(normalizedMarket === undefined ? {} : { market: normalizedMarket }),
      }
    },
  })


export const mapBrokerSubscriptionFailedData = (input = {}) =>
  mapData({
    input,
    operation: "Broker-subscription-failed event mapping",
    mapper: ({ broker, stream, market, error }) => {
      const normalizedStream = requireStream({ value: stream })
      const normalizedMarket = optionalMarket({ value: market,
        stream: normalizedStream })
      return {
        broker: requireString({ value: broker,
          field: "broker" }),
        stream: normalizedStream,
        ...(normalizedMarket === undefined ? {} : { market: normalizedMarket }),
        error: safeError({ error }),
      }
    },
  })


export const mapBrokerStatusChangedData = (input = {}) =>
  mapData({
    input,
    operation: "Broker-status-changed event mapping",
    mapper: ({
      broker,
      stream,
      status,
      recoveryRequired,
      attempt,
      code,
      error,
    }) => {
      const normalizedStream = requireStream({ value: stream })
      if (typeof recoveryRequired !== "boolean") {
        throw new TypeError("recoveryRequired must be a boolean")
      }
      if (attempt !== undefined) {requireNonNegativeSafeInteger({ value: attempt,
        field: "attempt" })}
      if (code !== undefined && code !== null) {requireSafeInteger({ value: code,
        field: "code" })}
      return {
        broker: requireString({ value: broker,
          field: "broker" }),
        stream: normalizedStream,
        status: requireString({ value: status,
          field: "status" }),
        recoveryRequired,
        ...(attempt === undefined ? {} : { attempt }),
        ...(code === undefined || code === null ? {} : { code }),
        ...(error === undefined ? {} : { error: safeError({ error }) }),
      }
    },
  })
