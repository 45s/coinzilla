import { AsyncLocalStorage } from "node:async_hooks"
import { randomBytes as nativeRandomBytes } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"

import {
  DatabaseConflictError,
  DatabaseProviderError,
  DatabaseTransactionOutcomeUnknownError,
  DatabaseTransactionUnsupportedError,
} from "../../domain/errors/database-errors.js"
import { BsonBinary } from "./bson.js"
import { createMongoRecordOperations } from "./commands.js"
import {
  normalizeMongoApplicationName,
  parseMongoConnectionString,
  performMongoHandshake,
} from "./handshake.js"
import { createMongoTransport } from "./transport.js"
import { resolveMongoSrvSeedList } from "./srv-discovery.js"

const CRUD_OPERATIONS = Object.freeze(["create", "readOne", "readMany", "update", "delete"])
const MONGO_CAPABILITIES = Object.freeze({
  transactions: Object.freeze({
    callbackMode: "asynchronous",
    nestedTransactions: false,
    multiDocument: "topology-dependent",
  }),
  queries: Object.freeze({
    equalityFilters: true,
    sorting: true,
    pagination: true,
  }),
  storage: Object.freeze({
    modes: Object.freeze(["server"]),
  }),
})
const MAX_PRIMARY_REDIRECTS = 3
const MAX_COMMIT_ATTEMPTS = 3
const MAX_ABORT_ATTEMPTS = 2

function parsePrimaryAddress(address) {
  if (typeof address !== "string" || address.trim() === "") {
    throw new TypeError("MongoDB primary address must be a non-empty string")
  }
  if (address.startsWith("[")) {
    const end = address.indexOf("]")
    if (end < 0) {
      throw new TypeError("MongoDB primary IPv6 address is invalid")
    }
    const host = address.slice(1, end)
    const portText = address.slice(end + 1).replace(/^:/, "")
    const port = portText === "" ? 27017 : Number(portText)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new TypeError("MongoDB primary port is invalid")
    }
    return { host,
port }
  }
  const separator = address.lastIndexOf(":")
  if (separator < 1) {
    return { host: address,
port: 27017 }
  }
  const host = address.slice(0, separator)
  const port = Number(address.slice(separator + 1))
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new TypeError("MongoDB primary port is invalid")
  }
  return { host,
port }
}

function firstDefined({ primary, secondary, fallback }) {
  if (primary !== undefined) {
    return primary
  }
  if (secondary !== undefined) {
    return secondary
  }
  return fallback
}

function resolveConnectionOptions({ options }) {
  const connectionString = options.uri ?? options.connectionString
  return connectionString ? parseMongoConnectionString(connectionString) : {}
}

function resolveApplicationName({ options, parsed }) {
  return normalizeMongoApplicationName(firstDefined({
    primary: options.appName,
    secondary: parsed.appName,
  }))
}

function resolveWriteConcern({ options, parsed }) {
  const configured = {
    ...parsed.writeConcern,
    ...options.writeConcern,
  }
  if (typeof configured.w === "string" && /^\d+$/u.test(configured.w)) {
    configured.w = Number(configured.w)
  }
  return Object.keys(configured).length === 0 ? undefined : configured
}

function resolveTimeouts({ options, parsed }) {
  return {
    connectTimeoutMS: firstDefined({
      primary: options.connectTimeoutMS,
      secondary: parsed.connectTimeoutMS,
      fallback: 10_000,
    }),
    socketTimeoutMS: firstDefined({
      primary: options.socketTimeoutMS,
      secondary: parsed.socketTimeoutMS,
      fallback: 30_000,
    }),
  }
}

function resolveTlsOptions({ options, parsed }) {
  const value = firstDefined({ primary: options.tls,
secondary: parsed.tls })
  if (value === true) {
    return {}
  }
  return value || null
}

function resolveOptions(options) {
  const parsed = resolveConnectionOptions({ options })
  if (parsed.srv && options.directConnection === true) {
    throw new TypeError("MongoDB directConnection=true is not supported with mongodb+srv://")
  }
  return {
    host: firstDefined({ primary: options.host,
secondary: parsed.host }),
    port: firstDefined({ primary: options.port,
secondary: parsed.port,
fallback: 27017 }),
    username: firstDefined({ primary: options.username,
secondary: parsed.username }),
    password: firstDefined({ primary: options.password,
secondary: parsed.password }),
    databaseName: firstDefined({ primary: options.databaseName,
secondary: parsed.databaseName,
fallback: "admin" }),
    authSource: firstDefined({
      primary: options.authSource,
      secondary: parsed.authSource,
      fallback: options.databaseName ?? "admin",
    }),
    authMechanism: firstDefined({ primary: options.authMechanism,
secondary: parsed.authMechanism }),
    replicaSet: firstDefined({ primary: options.replicaSet,
secondary: parsed.replicaSet }),
    directConnection: firstDefined({ primary: options.directConnection,
secondary: parsed.directConnection,
fallback: false }),
    retryWrites: firstDefined({
      primary: options.retryWrites,
      secondary: parsed.retryWrites,
      fallback: true,
    }),
    appName: resolveApplicationName({
      options,
      parsed,
    }),
    writeConcern: resolveWriteConcern({
      options,
      parsed,
    }),
    tlsOptions: resolveTlsOptions({ options,
parsed }),
    ...resolveTimeouts({
      options,
      parsed,
    }),
    transportFactory: options.transportFactory,
    handshake: options.handshake,
    randomBytes: options.randomBytes,
    srv: parsed.srv === true,
    srvHost: parsed.srvHost,
    srvServiceName: parsed.srvServiceName,
    userSpecifiedAuthSource: options.authSource !== undefined || parsed.userSpecifiedAuthSource === true,
    userSpecifiedReplicaSet: options.replicaSet !== undefined || parsed.userSpecifiedReplicaSet === true,
    dnsResolver: options.dnsResolver,
  }
}

function assertDatabaseName({ value, label, maximumBytes = 63 }) {
  if (typeof value !== "string" || value.trim() === "" || !value.isWellFormed()) {
    throw new TypeError(`MongoDB provider ${label} must be a non-empty string`)
  }
  if (/[\\/\\\\."$*<>:|?]/u.test(value) || value.includes("\0")) {
    throw new TypeError(`MongoDB provider ${label} contains an unsupported character`)
  }
  if (Buffer.byteLength(value, "utf8") > maximumBytes) {
    throw new TypeError(`MongoDB provider ${label} must not exceed the portable ${maximumBytes}-byte limit`)
  }
}

function assertHostAndPort({ options }) {
  if (typeof options.host !== "string" || options.host.trim() === "") {
    throw new TypeError("MongoDB provider requires a host or mongodb:// URI")
  }
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
    throw new TypeError("MongoDB provider port must be between 1 and 65535")
  }
}

function assertCredentials({ options }) {
  if (options.username !== undefined && (typeof options.username !== "string"
    || options.username.length === 0
    || !/^[\x20-\x7e]+$/.test(options.username))) {
    throw new TypeError("MongoDB provider username must be a non-empty string")
  }
  if (options.username !== undefined && typeof options.password !== "string") {
    throw new TypeError("MongoDB provider password must be a string when username is configured")
  }
  if (options.username === undefined && options.password !== undefined) {
    throw new TypeError("MongoDB provider password requires a username")
  }
  if (options.username === undefined && options.authMechanism !== undefined) {
    throw new TypeError("MongoDB provider authMechanism requires a username")
  }
}

function assertConnectionPolicy({ options }) {
  if (typeof options.directConnection !== "boolean") {
    throw new TypeError("MongoDB provider directConnection must be a boolean")
  }
  if (options.replicaSet !== undefined && (typeof options.replicaSet !== "string" || options.replicaSet.trim() === "")) {
    throw new TypeError("MongoDB provider replicaSet must be a non-empty string")
  }
  if (options.authMechanism !== undefined && !["SCRAM-SHA-256", "SCRAM-SHA-1"].includes(options.authMechanism)) {
    throw new TypeError("MongoDB provider authMechanism must be SCRAM-SHA-256 or SCRAM-SHA-1")
  }
  if (options.authSource !== undefined) {
    assertDatabaseName({ value: options.authSource,
label: "authSource" })
  }
}

function assertTimeouts({ options }) {
  for (const [name, value] of Object.entries({
    connectTimeoutMS: options.connectTimeoutMS,
    socketTimeoutMS: options.socketTimeoutMS,
  })) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new TypeError(`MongoDB provider ${name} must be a positive safe integer`)
    }
  }
}

function assertTlsOptions({ options }) {
  if (options.tlsOptions !== null && (typeof options.tlsOptions !== "object" || Array.isArray(options.tlsOptions))) {
    throw new TypeError("MongoDB provider TLS options must be an object or disabled")
  }
}

function assertProviderFunctions({ options }) {
  for (const [name, value] of Object.entries({
    transportFactory: options.transportFactory,
    handshake: options.handshake,
    randomBytes: options.randomBytes,
  })) {
    if (value !== undefined && typeof value !== "function") {
      throw new TypeError(`MongoDB provider ${name} must be a function`)
    }
  }
}

function assertWriteConcern({ options }) {
  const { writeConcern } = options
  if (writeConcern === undefined) {
    return
  }
  if (!isPlainDocument(writeConcern)) {
    throw new TypeError("MongoDB provider writeConcern must be a plain object")
  }
  const supportedKeys = new Set(["w", "journal", "wtimeoutMS"])
  for (const key of Object.keys(writeConcern)) {
    if (!supportedKeys.has(key)) {
      throw new TypeError(`MongoDB provider writeConcern option ${key} is not supported`)
    }
  }
  if (writeConcern.w !== undefined) {
    const validNumber = Number.isSafeInteger(writeConcern.w) && writeConcern.w > 0
    const validMode = typeof writeConcern.w === "string" && writeConcern.w.trim() !== ""
    if (!validNumber && !validMode) {
      throw new TypeError("MongoDB provider writeConcern.w must be a positive safe integer or non-empty string mode")
    }
  }
  if (writeConcern.journal !== undefined && typeof writeConcern.journal !== "boolean") {
    throw new TypeError("MongoDB provider writeConcern.journal must be a boolean")
  }
  if (writeConcern.wtimeoutMS !== undefined
    && (!Number.isSafeInteger(writeConcern.wtimeoutMS) || writeConcern.wtimeoutMS < 0)) {
    throw new TypeError("MongoDB provider writeConcern.wtimeoutMS must be a non-negative safe integer")
  }
}

function assertProviderOptions(options) {
  assertHostAndPort({ options })
  assertDatabaseName({ value: options.databaseName,
label: "databaseName" })
  assertCredentials({ options })
  assertConnectionPolicy({ options })
  assertWriteConcern({ options })
  assertTimeouts({ options })
  assertTlsOptions({ options })
  assertProviderFunctions({ options })
}

function createSessionCommandBody({ body, session }) {
  const database = body.$db
  const commandBody = { ...body }
  delete commandBody.$db
  const sessionBody = {
    ...commandBody,
    lsid: session.lsid,
    txnNumber: session.txnNumber,
    autocommit: false,
  }
  if (!session.started) {
    sessionBody.startTransaction = true
    sessionBody.readConcern = { level: "snapshot" }
    session.started = true
  }
  sessionBody.$db = database
  return sessionBody
}

function refreshSessionRecoveryToken({ response, session }) {
  if (session.topology !== "sharded" || Number(response?.ok) !== 1) {
    return
  }
  if (!isPlainDocument(response.recoveryToken)) {
    throw new DatabaseProviderError({
      operation: "transaction",
      cause: new TypeError("Sharded MongoDB transaction response omitted a valid recoveryToken"),
    })
  }
  session.recoveryToken = response.recoveryToken
}

function assertSessionCommandSucceeded({ response }) {
  if (response && Number(response.ok) === 1
    && !(Array.isArray(response.writeErrors) && response.writeErrors.length > 0)
    && !response.writeConcernError) {
    return
  }
  const failure = response?.writeErrors?.[0] ?? response?.writeConcernError ?? response
  throw createServerCommandError(failure ?? {})
}

async function sendSessionCommand({
  transport,
  session,
  body,
  sequences,
  timeoutMS,
  operation,
}) {
  const sessionBody = createSessionCommandBody({ body,
session })
  const response = await transport.command({
    body: sessionBody,
    sequences,
    timeoutMS,
    operation,
    transaction: true,
  })
  refreshSessionRecoveryToken({ response,
session })
  assertSessionCommandSucceeded({ response })
  return response
}

function createTransactionCommand({ transport, session }) {
  let queue = Promise.resolve()
  let firstError = null
  const runSessionCommand = ({ body, sequences, timeoutMS, operation }) => {
    const queuedOperation = queue.then(() => {
      if (firstError) {
        throw firstError
      }
      return sendSessionCommand({
        transport,
        session,
        body,
        sequences,
        timeoutMS,
        operation,
      })
    })
    queuedOperation.catch(() => {})
    queue = queuedOperation.catch((error) => {
      firstError ??= error
    })
    return queuedOperation
  }
  runSessionCommand.drain = async () => {
    await queue
    if (firstError) {
      throw firstError
    }
  }
  runSessionCommand.failure = () => firstError
  return runSessionCommand
}

function isPlainDocument(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function createSession({ state, randomBytes }) {
  state.nextTransactionNumber += 1n
  return {
    lsid: {
      id: new BsonBinary({ bytes: randomBytes(16),
subtype: 4 }),
    },
    txnNumber: state.nextTransactionNumber,
    topology: state.handshake?.topology,
    recoveryToken: undefined,
    started: false,
  }
}

function hasErrorLabel({ response, label }) {
  return Array.isArray(response?.errorLabels) && response.errorLabels.includes(label)
}

function hasAmbiguousWriteConcern(response) {
  const error = response?.writeConcernError ?? response
  return error?.code === 64
    || error?.codeName === "WriteConcernTimeout"
    || error?.errInfo?.wtimeout === true
}

function isRetryableTransactionError(error) {
  return error?.outcomeUnknown === true
    || hasErrorLabel({ response: error,
label: "RetryableWriteError" })
    || hasAmbiguousWriteConcern(error)
    || error?.code === 50
    || error?.codeName === "MaxTimeMSExpired"
}

function createServerCommandError(response) {
  const error = new Error(response?.errmsg ?? "MongoDB transaction command failed")
  error.code = response?.code
  error.errorLabels = response?.errorLabels ?? []
  return error
}

function toMongoWriteConcern({ writeConcern }) {
  if (!writeConcern) {
    return undefined
  }
  const concern = {}
  if (writeConcern.w !== undefined) {
    concern.w = writeConcern.w
  }
  if (writeConcern.journal !== undefined) {
    concern.j = writeConcern.journal
  }
  if (writeConcern.wtimeoutMS !== undefined) {
    concern.wtimeout = writeConcern.wtimeoutMS
  }
  return Object.keys(concern).length === 0 ? undefined : concern
}

function createCommitCommand({ session, writeConcern }) {
  const configuredConcern = toMongoWriteConcern({ writeConcern })
  return {
    commitTransaction: 1,
    lsid: session.lsid,
    txnNumber: session.txnNumber,
    autocommit: false,
    writeConcern: {
      w: "majority",
      wtimeout: 10000,
      ...configuredConcern,
    },
    $db: "admin",
  }
}

function refreshRecoveryToken({ response, session }) {
  if (session.topology === "sharded"
    && Number(response?.ok) === 1
    && isPlainDocument(response.recoveryToken)) {
    session.recoveryToken = response.recoveryToken
  }
}

function isAmbiguousCommitResponse({ response }) {
  return hasAmbiguousWriteConcern(response)
    || hasErrorLabel({ response,
label: "UnknownTransactionCommitResult" })
    || hasErrorLabel({ response,
label: "RetryableWriteError" })
    || response?.code === 50
    || response?.codeName === "MaxTimeMSExpired"
}

async function sendCommitAttempt({ transport, session, body }) {
  if (session.recoveryToken !== undefined) {
    body.recoveryToken = session.recoveryToken
  } else {
    delete body.recoveryToken
  }
  const response = await transport.command({ body,
operation: "commit" })
  refreshRecoveryToken({ response,
session })
  if (Number(response?.ok) === 1 && !response.writeConcernError) {
    return { committed: true }
  }
  const serverFailure = response?.writeConcernError
    ? { ...response.writeConcernError,
errorLabels: response.errorLabels }
    : response
  const error = createServerCommandError(serverFailure)
  if (isAmbiguousCommitResponse({ response })) {
    return { committed: false,
error }
  }
  throw new DatabaseProviderError({ operation: "transaction",
cause: error })
}

async function commitMongoTransaction({ transport, session, writeConcern }) {
  const body = createCommitCommand({
    session,
    writeConcern,
  })
  let ambiguous = false
  let lastError
  for (let attempt = 0; attempt < MAX_COMMIT_ATTEMPTS; attempt += 1) {
    try {
      const result = await sendCommitAttempt({ transport,
session,
body })
      if (result.committed) {
        return
      }
      ambiguous = true
      lastError = result.error
    } catch (error) {
      if (!ambiguous && error instanceof DatabaseProviderError) {
        throw error
      }
      if (!ambiguous && error?.outcomeUnknown === false) {
        throw new DatabaseProviderError({ operation: "transaction",
cause: error })
      }
      // Once a commit request may have reached the server, a later error such
      // as NoSuchTransaction cannot prove whether the earlier commit succeeded.
      ambiguous = true
      lastError = error
    }
    if (attempt + 1 < MAX_COMMIT_ATTEMPTS) {
      await delay(20 * (attempt + 1))
    }
  }
  throw new DatabaseTransactionOutcomeUnknownError({ cause: lastError })
}

function createAbortCommand({ session, writeConcern }) {
  const configuredConcern = toMongoWriteConcern({ writeConcern })
  return {
    abortTransaction: 1,
    lsid: session.lsid,
    txnNumber: session.txnNumber,
    autocommit: false,
    ...(configuredConcern ? { writeConcern: configuredConcern } : {}),
    $db: "admin",
  }
}

function isAbortCommandSuccessful({ response }) {
  return Number(response?.ok) === 1 && !response.writeConcernError
}

function shouldRetryAbort({ error, attempt }) {
  return attempt + 1 < MAX_ABORT_ATTEMPTS && isRetryableTransactionError(error)
}

async function abortMongoTransaction({ transport, session, writeConcern }) {
  const body = createAbortCommand({
    session,
    writeConcern,
  })
  for (let attempt = 0; attempt < MAX_ABORT_ATTEMPTS; attempt += 1) {
    try {
      if (session.recoveryToken !== undefined) {
        body.recoveryToken = session.recoveryToken
      } else {
        delete body.recoveryToken
      }
      const response = await transport.command({ body,
operation: "abort" })
      if (session.topology === "sharded"
        && Number(response?.ok) === 1
        && isPlainDocument(response.recoveryToken)) {
        session.recoveryToken = response.recoveryToken
      }
      if (isAbortCommandSuccessful({ response })) {
        return
      }
      if (!shouldRetryAbort({ error: response,
attempt })) {
        return
      }
    } catch (error) {
      if (!shouldRetryAbort({ error,
attempt })) {
        return
      }
    }
  }
}

function assertTransactionCanStart({ state, transactionScope, work }) {
  if (typeof work !== "function") {
    throw new TypeError("A MongoDB transaction callback is required")
  }
  if (transactionScope.getStore()) {
    throw new DatabaseTransactionUnsupportedError({ capability: "nestedTransactions" })
  }
  if (!state.handshake?.transactionSupported) {
    throw new DatabaseTransactionUnsupportedError()
  }
}

function createTrackedTransactionOperations({ operations, command }) {
  const pendingOperations = new Set()
  let firstOperationError = null
  const tracked = Object.fromEntries(CRUD_OPERATIONS.map((operation) => [
    operation,
    (input) => {
      const pending = operations[operation](input)
      pendingOperations.add(pending)
      pending.then(
        () => pendingOperations.delete(pending),
        (error) => {
          pendingOperations.delete(pending)
          firstOperationError ??= error
        },
      )
      return pending
    },
  ]))
  tracked.drain = async () => {
    while (pendingOperations.size > 0) {
      await Promise.allSettled([...pendingOperations])
    }
    if (firstOperationError) {
      throw firstOperationError
    }
    await command.drain()
  }
  return tracked
}

function isPromiseLike({ value }) {
  return value !== null
    && (typeof value === "object" || typeof value === "function")
    && typeof value.then === "function"
}

async function handleTransactionCallbackFailure({
  error,
  transactionOperations,
  command,
  session,
  state,
}) {
  let transactionError = error
  try {
    await transactionOperations.drain()
  } catch (drainError) {
    if (transactionError !== drainError && transactionError?.cause !== drainError) {
      transactionError = new AggregateError(
        [transactionError, drainError],
        "MongoDB transaction callback and pending command both failed",
        { cause: transactionError },
      )
    }
  }
  if (transactionError === command.failure()) {
    transactionError = transactionError?.code === 11000 || transactionError?.code === 11001
      ? new DatabaseConflictError({ cause: transactionError })
      : new DatabaseProviderError({ operation: "transaction",
cause: transactionError })
  }
  if (session.started) {
    await abortMongoTransaction({ transport: state.transport,
session,
writeConcern: state.options.writeConcern })
  }
  throw transactionError
}

async function runTransactionCallback({
  transactionScope,
  session,
  work,
  transactionOperations,
  command,
  state,
}) {
  let callbackResult
  try {
    const result = await transactionScope.run(session, () => {
      callbackResult = work(transactionOperations)
      return callbackResult
    })
    await transactionOperations.drain()
    if (session.started && !isPromiseLike({ value: callbackResult })) {
      throw new TypeError("MongoDB transaction callbacks must await asynchronous CRUD operations")
    }
    return result
  } catch (error) {
    return handleTransactionCallbackFailure({
      error,
      transactionOperations,
      command,
      session,
      state,
    })
  }
}

async function commitStartedTransaction({ session, state }) {
  if (!session.started) {
    return
  }
  try {
    await commitMongoTransaction({ transport: state.transport,
session,
writeConcern: state.options.writeConcern })
  } catch (error) {
    if (error instanceof DatabaseTransactionOutcomeUnknownError) {
      throw error
    }
    await abortMongoTransaction({ transport: state.transport,
session,
writeConcern: state.options.writeConcern })
    throw error
  }
}

async function runMongoTransaction({
  state,
  randomBytes,
  transactionScope,
  work,
  transportFactory,
  handshake,
}) {
  if (state.lifecycle === "connected") {
    await ensureMongoTransport({
      state,
      transportFactory,
      handshake,
    })
  }
  assertTransactionCanStart({ state,
transactionScope,
work })
  const session = createSession({ state,
randomBytes })
  const command = createTransactionCommand({ transport: state.transport,
session })
  const operations = createMongoRecordOperations({
    command,
    databaseName: state.options.databaseName,
  })
  const transactionOperations = createTrackedTransactionOperations({ operations,
command })
  const result = await runTransactionCallback({
    transactionScope,
    session,
    work,
    transactionOperations,
    command,
    state,
  })
  await commitStartedTransaction({ session,
state })
  return result
}

function createTransactionRunner({
  state,
  randomBytes,
  transportFactory,
  handshake,
}) {
  const transactionScope = new AsyncLocalStorage()
  return (work) => runMongoTransaction({
    state,
    randomBytes,
    transactionScope,
    work,
    transportFactory,
    handshake,
  })
}

function createProviderState(options) {
  return {
    options,
    lifecycle: "idle",
    transport: null,
    handshake: null,
    connectPromise: null,
    nextTransactionNumber: 0n,
    activeOperations: new Set(),
    closePromise: null,
    reconnectPromise: null,
  }
}

async function runTrackedOperation({ state, work }) {
  if (state.lifecycle !== "connected") {
    throw new Error("MongoDB provider must be connected before starting work")
  }
  const operation = Promise.resolve().then(work)
  state.activeOperations.add(operation)
  try {
    return await operation
  } finally {
    state.activeOperations.delete(operation)
  }
}

function createTransport({ options, transportFactory }) {
  return transportFactory({
    host: options.host,
    port: options.port,
    tls: options.tlsOptions,
    connectTimeoutMS: options.connectTimeoutMS,
    socketTimeoutMS: options.socketTimeoutMS,
  })
}

async function resolveProviderSeeds({ state }) {
  if (!state.options.srv) {
    return
  }
  const discovery = await resolveMongoSrvSeedList({
    srvHost: state.options.srvHost,
    srvServiceName: state.options.srvServiceName,
    authSource: state.options.authSource,
    userSpecifiedAuthSource: state.options.userSpecifiedAuthSource,
    replicaSet: state.options.replicaSet,
    userSpecifiedReplicaSet: state.options.userSpecifiedReplicaSet,
    dnsResolver: state.options.dnsResolver,
  })
  const [firstSeed] = discovery.hosts
  state.options = {
    ...state.options,
    host: firstSeed.host,
    port: firstSeed.port,
    seeds: discovery.hosts,
    authSource: discovery.authSource,
    replicaSet: discovery.replicaSet,
  }
}

function createSeedTransport({ state, current, transportFactory }) {
  const transport = createTransport({
    options: {
      ...state.options,
      ...current,
    },
    transportFactory,
  })
  state.transport = transport
  return transport
}

async function performSeedHandshake({ state, transport, handshake }) {
  await transport.connect()
  return handshake({
    transport,
    databaseName: state.options.databaseName,
    username: state.options.username,
    password: state.options.password,
    authSource: state.options.authSource,
    authMechanism: state.options.authMechanism,
    appName: state.options.appName,
    replicaSet: state.options.replicaSet,
  })
}

function resolvePrimaryRedirect({ result, current, redirect, directConnection }) {
  if (!result.primary || result.topology !== "replicaSet") {
    return null
  }
  if (directConnection) {
    throw new Error("MongoDB directConnection target is not the writable replica-set primary")
  }
  if (redirect === MAX_PRIMARY_REDIRECTS) {
    throw new Error("MongoDB replica-set primary discovery exceeded the redirect limit")
  }
  const next = parsePrimaryAddress(result.primary)
  if (next.host === current.host && next.port === current.port) {
    throw new Error("MongoDB replica-set primary discovery returned the current non-primary seed")
  }
  return next
}

async function closeFailedSeedTransport({ transport, state, error }) {
  try {
    await transport?.close()
  } catch (closeError) {
    if (state.transport === transport) {
      state.transport = null
    }
    throw new AggregateError(
      [error, closeError],
      "MongoDB seed connection and cleanup failed",
      { cause: closeError },
    )
  }
  if (state.transport === transport) {
    state.transport = null
  }
}

async function connectToSeed({ state, seed, transportFactory, handshake }) {
  let current = seed
  for (let redirect = 0; redirect <= MAX_PRIMARY_REDIRECTS; redirect += 1) {
    let transport
    try {
      transport = createSeedTransport({
        state,
        current,
        transportFactory,
      })
      const result = await performSeedHandshake({
        state,
        transport,
        handshake,
      })
      const next = resolvePrimaryRedirect({
        result,
        current,
        redirect,
        directConnection: state.options.directConnection,
      })
      if (next) {
        await transport.close()
        state.transport = null
        current = next
        continue
      }
      state.handshake = result
      return
    } catch (error) {
      await closeFailedSeedTransport({
        transport,
        state,
        error,
      })
      throw error
    }
  }
}

async function connectToPrimary({ state, transportFactory, handshake }) {
  const seeds = state.options.seeds ?? [{
    host: state.options.host,
    port: state.options.port,
  }]
  const failures = []
  for (const seed of seeds) {
    try {
      await connectToSeed({
        state,
        seed,
        transportFactory,
        handshake,
      })
      return
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length === 1) {
    throw failures[0]
  }
  throw new AggregateError(
    failures,
    "MongoDB provider could not connect using any discovered seed",
    { cause: failures[0] },
  )
}

async function connectProvider({ state, transportFactory, handshake }) {
  if (state.lifecycle === "connected") {
    await ensureMongoTransport({
      state,
      transportFactory,
      handshake,
    })
    return
  }
  if (state.lifecycle === "connecting") {
    await state.connectPromise
    return
  }
  if (state.lifecycle === "closing" || state.lifecycle === "closed") {
    throw new Error(`Cannot connect MongoDB provider while ${state.lifecycle}`)
  }
  state.lifecycle = "connecting"
  state.connectPromise = (async () => {
    try {
      await resolveProviderSeeds({ state })
      await connectToPrimary({ state,
transportFactory,
handshake })
      state.lifecycle = "connected"
    } catch (error) {
      let connectionError = error
      try {
        await state.transport?.close()
      } catch (closeError) {
        connectionError = new AggregateError(
          [connectionError, closeError],
          "MongoDB provider connection and cleanup failed",
          { cause: connectionError },
        )
      }
      state.transport = null
      state.handshake = null
      state.lifecycle = "idle"
      throw new DatabaseProviderError({ operation: "connect",
cause: connectionError })
    }
  })()
  try {
    await state.connectPromise
  } finally {
    state.connectPromise = null
  }
}

async function reconnectProvider({ state, failedTransport, transportFactory, handshake }) {
  if (state.reconnectPromise) {
    await state.reconnectPromise
    return
  }
  if (state.transport !== failedTransport && state.transport !== null) {
    return
  }
  const reconnectPromise = (async () => {
    try {
      await failedTransport?.close()
    } catch {
      // The failed transport is already unusable; primary discovery owns the replacement connection.
    }
    if (state.transport === failedTransport) {
      state.transport = null
    }
    state.handshake = null
    await connectToPrimary({
      state,
      transportFactory,
      handshake,
    })
  })()
  state.reconnectPromise = reconnectPromise
  try {
    await reconnectPromise
  } catch (error) {
    state.transport = null
    state.handshake = null
    throw error
  } finally {
    if (state.reconnectPromise === reconnectPromise) {
      state.reconnectPromise = null
    }
  }
}
function isTransportUnavailable({ transport }) {
  return !transport || transport.state === "closed" || transport.state === "closing"
}

async function ensureMongoTransport({ state, transportFactory, handshake }) {
  if (state.reconnectPromise) {
    await state.reconnectPromise
  }
  const { transport } = state
  if (!isTransportUnavailable({ transport })) {
    return transport
  }
  await reconnectProvider({
    state,
    failedTransport: transport,
    transportFactory,
    handshake,
  })
  return state.transport
}

function canReplayMongoCommand({ commandInput, error }) {
  const { operation } = commandInput
  const { body } = commandInput
  if (body.getMore !== undefined || body.killCursors !== undefined) {
    return false
  }
  if (operation === "readOne" || operation === "readMany") {
    return true
  }
  return ["create", "update", "delete"].includes(operation)
    && error?.outcomeUnknown === false
}

async function executeMongoCommandWithRecovery({
  state,
  transport,
  commandInput,
  transportFactory,
  handshake,
}) {
  try {
    return await transport.command(commandInput)
  } catch (error) {
    const transportUnavailable = isTransportUnavailable({ transport })
      || state.transport !== transport
    if (!transportUnavailable) {
      throw error
    }
    try {
      await reconnectProvider({
        state,
        failedTransport: transport,
        transportFactory,
        handshake,
      })
    } catch {
      throw error
    }
    if (!canReplayMongoCommand({
      commandInput,
      error,
    })) {
      throw error
    }
    return state.transport.command(commandInput)
  }
}


function hasErrorLabelInResponse({ value, label }) {
  return Array.isArray(value?.errorLabels) && value.errorLabels.includes(label)
}

function createRetryableWriteServerError({ response }) {
  const error = new Error(response?.errmsg ?? "MongoDB retryable write failed")
  error.code = response?.code
  error.codeName = response?.codeName
  error.errorLabels = response?.errorLabels ?? []
  return error
}

function isRetryableWriteTransportError({ error }) {
  return error?.outcomeUnknown === true
}

async function sendFirstRetryableWriteAttempt({ transport, command }) {
  try {
    const response = await transport.command(command)
    if (!hasErrorLabelInResponse({
      value: response,
      label: "RetryableWriteError",
    })) {
      return {
        response,
        error: null,
      }
    }
    return {
      response: null,
      error: createRetryableWriteServerError({ response }),
    }
  } catch (error) {
    if (!isRetryableWriteTransportError({ error })) {
      throw error
    }
    return {
      response: null,
      error,
    }
  }
}

async function executeRetryableWrite({
  state,
  commandInput,
  transportFactory,
  handshake,
  randomBytes,
}) {
  const session = createSession({
    state,
    randomBytes,
  })
  const retryableCommand = {
    ...commandInput,
    body: {
      ...commandInput.body,
      lsid: session.lsid,
      txnNumber: session.txnNumber,
    },
  }
  const firstTransport = state.transport
  const firstAttempt = await sendFirstRetryableWriteAttempt({
    transport: firstTransport,
    command: retryableCommand,
  })
  if (!firstAttempt.error) {
    return firstAttempt.response
  }
  try {
    await reconnectProvider({
      state,
      failedTransport: firstTransport,
      transportFactory,
      handshake,
    })
  } catch {
    throw firstAttempt.error
  }
  if (!state.handshake?.sessionsSupported || state.handshake.topology === "standalone") {
    throw firstAttempt.error
  }
  const response = await state.transport.command(retryableCommand)
  if (hasErrorLabelInResponse({
    value: response,
    label: "NoWritesPerformed",
  })) {
    throw firstAttempt.error
  }
  return response
}

async function executeMongoProviderCommand({
  state,
  commandInput,
  transportFactory,
  handshake,
  randomBytes,
}) {
  const transport = await ensureMongoTransport({
    state,
    transportFactory,
    handshake,
  })
  const isSingleDocumentWrite = ["create", "update", "delete"].includes(commandInput.operation)
  const canRetry = isSingleDocumentWrite
    && state.options.retryWrites
    && state.handshake?.sessionsSupported === true
    && state.handshake.topology !== "standalone"
  if (canRetry) {
    return executeRetryableWrite({
      state,
      commandInput,
      transportFactory,
      handshake,
      randomBytes,
    })
  }
  return executeMongoCommandWithRecovery({
    state,
    transport,
    commandInput,
    transportFactory,
    handshake,
  })
}

async function closeProvider({ state }) {
  if (state.lifecycle === "closed") {
    return
  }
  if (state.lifecycle === "connecting") {
    try {
      await state.connectPromise
    } catch {
      state.lifecycle = "closed"
      return
    }
  }
  if (state.lifecycle === "idle") {
    state.lifecycle = "closed"
    return
  }
  if (state.lifecycle === "closing" && state.closePromise) {
    await state.closePromise
    return
  }
  state.lifecycle = "closing"
  state.closePromise = (async () => {
    await Promise.allSettled([...state.activeOperations])
    try {
      await state.transport?.close()
      state.transport = null
      state.handshake = null
      state.lifecycle = "closed"
    } catch (error) {
      state.closePromise = null
      throw new DatabaseProviderError({ operation: "close",
cause: error })
    }
  })()
  await state.closePromise
}

function createReadTransactionOperations({
  state,
  transportFactory,
  handshake,
  randomBytes,
}) {
  return createMongoRecordOperations({
    command: (commandInput) => executeMongoProviderCommand({
      state,
      commandInput,
      transportFactory,
      handshake,
      randomBytes,
    }),
    databaseName: state.options.databaseName,
  })
}

async function runReadTransaction({
  state,
  work,
  transportFactory,
  handshake,
  randomBytes,
}) {
  if (typeof work !== "function") {
    throw new TypeError("A MongoDB read transaction callback is required")
  }
  return runTrackedOperation({ state,
work: async () => {
    const operations = createReadTransactionOperations({
      state,
      transportFactory,
      handshake,
      randomBytes,
    })
    let readOperationPromise = null
    const invokeRead = ({ method, input }) => {
      if (readOperationPromise) {
        return Promise.resolve(readOperationPromise).then(() => {
          throw new Error("MongoDB read transaction supports one provider-neutral read operation")
        })
      }
      readOperationPromise = operations[method](input)
      return readOperationPromise
    }
    const readContext = Object.freeze({
      create() {
        throw new Error("MongoDB read transaction cannot execute mutations")
      },
      readOne(input) {
        return invokeRead({ method: "readOne",
input })
      },
      readMany(input) {
        return invokeRead({ method: "readMany",
input })
      },
      update() {
        throw new Error("MongoDB read transaction cannot execute mutations")
      },
      delete() {
        throw new Error("MongoDB read transaction cannot execute mutations")
      },
    })
    try {
      const result = await work(readContext)
      if (readOperationPromise) {
        await readOperationPromise
      }
      return result
    } catch (error) {
      await readOperationPromise?.catch(() => {})
      throw error
    }
  } })
}

async function executeProviderOperation({
  state,
  operation,
  input,
  transportFactory,
  handshake,
  randomBytes,
}) {
  return runTrackedOperation({ state,
work: async () => {
    if (!CRUD_OPERATIONS.includes(operation)) {
      throw new TypeError(`Unsupported MongoDB CRUD operation: ${operation}`)
    }
    const operations = createMongoRecordOperations({
      command: (commandInput) => executeMongoProviderCommand({
        state,
        commandInput,
        transportFactory,
        handshake,
        randomBytes,
      }),
      databaseName: state.options.databaseName,
      writeConcern: state.options.writeConcern,
    })
    return operations[operation](input)
  } })
}

/**
 * Create a dependency-free MongoDB implementation of the provider-neutral API.
 *
 * Supports mongodb:// seeds and initial mongodb+srv:// DNS discovery, TCP/TLS, SCRAM-SHA-256/SCRAM-SHA-1,
 * standalone/replica-set topology detection, provider-neutral CRUD, write concern and bounded single-document
 * retryable writes on replica sets with logical-session support.
 * Multi-document transactions are available only when the connected topology
 * supports logical sessions and transaction semantics.
 *
 * @param {object} options
 * @param {string} [options.uri] MongoDB connection URI.
 * @param {string} [options.connectionString] Alias for uri.
 * @param {string} [options.host] MongoDB seed host when no URI is provided.
 * @param {number} [options.port=27017] MongoDB seed port.
 * @param {string} [options.databaseName=admin] Target database name.
 * @param {string} [options.username] Authentication username.
 * @param {string} [options.password] Authentication password.
 * @param {string} [options.authSource] Authentication database.
 * @param {string} [options.authMechanism] SCRAM-SHA-256 or SCRAM-SHA-1.
 * @param {string} [options.appName] Application name advertised in MongoDB client metadata (truncated to 128 UTF-8 bytes).
 * @param {string} [options.replicaSet] Expected replica-set name.
 * @param {boolean} [options.directConnection=false] Disable replica-set primary redirection.
 * @param {boolean|object} [options.tls] Enable TLS defaults or provide TLS options.
 * @param {number} [options.connectTimeoutMS=10000] TCP connection timeout.
 * @param {number} [options.socketTimeoutMS=30000] MongoDB command timeout.
 * @param {boolean} [options.retryWrites=true] Enable replica-set single-document retryable writes.
 * @param {{w?: number|string, journal?: boolean, wtimeoutMS?: number}} [options.writeConcern] Default MongoDB write concern.
 * @param {Function} [options.transportFactory] Internal transport factory override for tests.
 * @param {Function} [options.handshake] Internal handshake override for tests.
 * @param {Function} [options.randomBytes] Internal random source override for tests.
 * @param {{resolveSrv: Function, resolveTxt: Function}} [options.dnsResolver] Internal DNS resolver override for tests.
 * @returns {import("../../application/ports/database-provider.js").DatabaseProvider}
 */
export function createMongoProvider(options = {}) {
  const resolvedOptions = resolveOptions(options)
  assertProviderOptions(resolvedOptions)
  const transportFactory = options.transportFactory ?? createMongoTransport
  const handshake = options.handshake ?? performMongoHandshake
  const randomBytes = options.randomBytes ?? nativeRandomBytes
  const state = createProviderState(resolvedOptions)
  const runTransaction = createTransactionRunner({
    state,
    randomBytes,
    transportFactory,
    handshake,
  })
  return Object.freeze({
    connect: () => connectProvider({ state,
transportFactory,
handshake }),
    close: () => closeProvider({ state }),
    withTransaction: (work) => runTrackedOperation({
      state,
      work: () => runTransaction(work),
    }),
    withReadTransaction: (work) => runReadTransaction({
      state,
      work,
      transportFactory,
      handshake,
      randomBytes,
    }),
    execute: (input) => executeProviderOperation({
      state,
      transportFactory,
      handshake,
      randomBytes,
      ...input,
    }),
    capabilities: MONGO_CAPABILITIES,
  })
}
