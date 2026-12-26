import { isIP } from "node:net"

import { authenticateMongoScram } from "./scram.js"

const MIN_SUPPORTED_WIRE_VERSION = 13
const MAX_SUPPORTED_WIRE_VERSION = 25
const SUPPORTED_AUTH_MECHANISMS = Object.freeze(["SCRAM-SHA-256", "SCRAM-SHA-1"])

function parseBooleanOption({ value, name }) {
  if (value === null) {
    return false
  }
  if (value === "true" || value === "1") {
    return true
  }
  if (value === "false" || value === "0") {
    return false
  }
  throw new TypeError(`MongoDB URI option ${name} must be true or false`)
}

function parsePositiveInteger({ value, name, fallback }) {
  if (value === null) {
    return fallback
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new TypeError(`MongoDB URI option ${name} must be a positive safe integer`)
  }
  return parsed
}

function parseNonNegativeInteger({ value, name }) {
  if (value === null) {
    return undefined
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new TypeError(`MongoDB URI option ${name} must be a non-negative safe integer`)
  }
  return parsed
}

function parseWriteConcernW({ value }) {
  if (value === null) {
    return undefined
  }
  if (value.trim() === "") {
    throw new TypeError("MongoDB URI option w must be a non-empty integer or string mode")
  }
  const numeric = Number(value)
  if (!Number.isNaN(numeric)) {
    if (!Number.isSafeInteger(numeric) || numeric < 0) {
      throw new TypeError("MongoDB URI option w must be a non-negative safe integer or string mode")
    }
    if (numeric === 0) {
      throw new TypeError("MongoDB unacknowledged write concern w=0 is not supported")
    }
    return numeric
  }
  return value
}

export function normalizeMongoApplicationName(value) {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== "string" || !value.isWellFormed()) {
    throw new TypeError("MongoDB appName must be a well-formed string")
  }
  let name = ""
  let byteLength = 0
  for (const character of value) {
    const characterBytes = Buffer.byteLength(character, "utf8")
    if (byteLength + characterBytes > 128) {
      break
    }
    name += character
    byteLength += characterBytes
  }
  return name
}

function parseApplicationName({ url }) {
  const value = getMongoUriOption({
    url,
    name: "appName",
  })
  if (value === null) {
    return undefined
  }
  return normalizeMongoApplicationName(value)
}

function parseRetryWritesOption({ url }) {
  const value = getMongoUriOption({
    url,
    name: "retryWrites",
  })
  return value === null
    ? true
    : parseBooleanOption({
      value,
      name: "retryWrites",
    })
}

function parseWriteConcernOptions({ url }) {
  const w = parseWriteConcernW({
    value: getMongoUriOption({
      url,
      name: "w",
    }),
  })
  const journalValue = getMongoUriOption({
    url,
    name: "journal",
  })
  const journal = journalValue === null
    ? undefined
    : parseBooleanOption({
      value: journalValue,
      name: "journal",
    })
  const wtimeoutMS = parseNonNegativeInteger({
    value: getMongoUriOption({
      url,
      name: "wtimeoutMS",
    }),
    name: "wtimeoutMS",
  })
  if (w === undefined && journal === undefined && wtimeoutMS === undefined) {
    return undefined
  }
  return {
    ...(w === undefined ? {} : { w }),
    ...(journal === undefined ? {} : { journal }),
    ...(wtimeoutMS === undefined ? {} : { wtimeoutMS }),
  }
}

function assertMongoConnectionString({ connectionString }) {
  if (typeof connectionString !== "string" || connectionString.trim() === "") {
    throw new TypeError("MongoDB connection string must be a non-empty string")
  }
  const normalized = connectionString.toLowerCase()
  if (!normalized.startsWith("mongodb://") && !normalized.startsWith("mongodb+srv://")) {
    throw new TypeError("MongoDB connection string must use mongodb:// or mongodb+srv://")
  }
}

function extractSingleSeedAuthority({ connectionString }) {
  const schemeLength = connectionString.toLowerCase().startsWith("mongodb+srv://")
    ? "mongodb+srv://".length
    : "mongodb://".length
  const [authority] = connectionString.slice(schemeLength).split(/[/?#]/, 1)
  const hostList = authority.slice(authority.lastIndexOf("@") + 1)
  if (hostList.includes(",")) {
    throw new TypeError("MongoDB URI must specify a single seed host")
  }
  return authority
}

function parseMongoUrl({ connectionString }) {
  let url
  try {
    url = new URL(connectionString)
  } catch (error) {
    throw new TypeError("MongoDB connection string is invalid", { cause: error })
  }
  if (url.hash !== "") {
    throw new TypeError("MongoDB URI fragments are not supported")
  }
  if (url.username === "" && url.password !== "") {
    throw new TypeError("MongoDB URI password requires a username")
  }
  return url
}

function getMongoUriOption({ url, name }) {
  const normalizedName = name.toLowerCase()
  for (const [key, value] of url.searchParams.entries()) {
    if (key.toLowerCase() === normalizedName) {
      return value
    }
  }
  return null
}

function hasMongoUriOption({ url, name }) {
  return getMongoUriOption({
    url,
    name,
  }) !== null
}

function validateSupportedMongoUriOptions({ url }) {
  const supportedOptions = new Set([
    "authsource",
    "tls",
    "ssl",
    "authmechanism",
    "replicaset",
    "connecttimeoutms",
    "sockettimeoutms",
    "loadbalanced",
    "compressors",
    "readpreference",
    "retrywrites",
    "directconnection",
    "srvservicename",
    "w",
    "journal",
    "wtimeoutms",
    "appname",
  ])
  const seenOptions = new Set()
  for (const key of url.searchParams.keys()) {
    const normalizedKey = key.toLowerCase()
    if (!supportedOptions.has(normalizedKey)) {
      throw new TypeError(`MongoDB URI option ${key} is not supported`)
    }
    if (seenOptions.has(normalizedKey)) {
      throw new TypeError(`MongoDB URI option ${key} must not be repeated`)
    }
    seenOptions.add(normalizedKey)
  }
}

function validateSrvServiceName({ url, srv }) {
  if (hasMongoUriOption({
      url,
      name: "srvServiceName",
    }) && !srv) {
    throw new TypeError("MongoDB URI option srvServiceName is only supported with mongodb+srv://")
  }
  const serviceName = getMongoUriOption({
      url,
      name: "srvServiceName",
    })
  if (serviceName !== null
    && (serviceName.length < 1 || serviceName.length > 62
      || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/iu.test(serviceName))) {
    throw new TypeError("MongoDB SRV service name is invalid")
  }
}

function validateMongoUriFeatureSupport({ url, srv }) {
  if (hasMongoUriOption({
      url,
      name: "tls",
    }) && hasMongoUriOption({
      url,
      name: "ssl",
    })) {
    throw new TypeError("MongoDB URI cannot specify both tls and ssl")
  }
  if (parseBooleanOption({
    value: getMongoUriOption({
      url,
      name: "loadBalanced",
    }),
    name: "loadBalanced",
  })) {
    throw new TypeError("MongoDB load-balanced topology is not supported")
  }
  if (hasMongoUriOption({
      url,
      name: "compressors",
    })
    && getMongoUriOption({
      url,
      name: "compressors",
    }) !== "") {
    throw new TypeError("MongoDB wire compression is not supported")
  }
  if (hasMongoUriOption({
      url,
      name: "readPreference",
    })
    && getMongoUriOption({
      url,
      name: "readPreference",
    }) !== "primary") {
    throw new TypeError("MongoDB provider supports primary read preference only")
  }
  if (srv && parseBooleanOption({
    value: getMongoUriOption({
      url,
      name: "directConnection",
    }),
    name: "directConnection",
  })) {
    throw new TypeError("MongoDB directConnection=true is not supported with mongodb+srv://")
  }
}

function validateMongoUriOptions({ url, srv }) {
  validateSupportedMongoUriOptions({ url })
  validateSrvServiceName({
    url,
    srv,
  })
  validateMongoUriFeatureSupport({
    url,
    srv,
  })
}

function parseDatabaseName({ url }) {
  const databaseName = decodeURIComponent(url.pathname.slice(1)) || "admin"
  if (/[\\/\\\\."$*<>:|?]/u.test(databaseName) || databaseName.includes("\0")) {
    throw new TypeError("MongoDB database name contains an unsupported character")
  }
  return databaseName
}

function parseCredentials({ url, authority }) {
  const userInfo = authority.includes("@") ? authority.slice(0, authority.lastIndexOf("@")) : null
  const username = url.username === "" ? undefined : decodeURIComponent(url.username)
  const hasPasswordSeparator = userInfo?.includes(":") ?? false
  const password = hasPasswordSeparator ? decodeURIComponent(url.password) : undefined
  if (userInfo !== null && username === undefined) {
    throw new TypeError("MongoDB URI password requires a username")
  }
  if (username !== undefined && password === undefined) {
    throw new TypeError("MongoDB URI username requires a password")
  }
  return { username,
password }
}

function parseMongoUriAuthenticationOptions({ url, databaseName }) {
  return {
    authSource: getMongoUriOption({
      url,
      name: "authSource",
    }) ?? databaseName,
    userSpecifiedAuthSource: hasMongoUriOption({
      url,
      name: "authSource",
    }),
    authMechanism: getMongoUriOption({
      url,
      name: "authMechanism",
    }) ?? undefined,
    replicaSet: getMongoUriOption({
      url,
      name: "replicaSet",
    }) ?? undefined,
    userSpecifiedReplicaSet: hasMongoUriOption({
      url,
      name: "replicaSet",
    }),
    directConnection: parseBooleanOption({
      value: getMongoUriOption({
        url,
        name: "directConnection",
      }),
      name: "directConnection",
    }),
  }
}

function parseMongoUriTransportOptions({ url, srv, host }) {
  const tlsValue = getMongoUriOption({
    url,
    name: "tls",
  }) ?? getMongoUriOption({
    url,
    name: "ssl",
  })
  return {
    tls: tlsValue === null ? srv : parseBooleanOption({
      value: tlsValue,
      name: "tls",
    }),
    connectTimeoutMS: parsePositiveInteger({
      value: getMongoUriOption({
        url,
        name: "connectTimeoutMS",
      }),
      name: "connectTimeoutMS",
      fallback: 10_000,
    }),
    socketTimeoutMS: parsePositiveInteger({
      value: getMongoUriOption({
        url,
        name: "socketTimeoutMS",
      }),
      name: "socketTimeoutMS",
      fallback: 30_000,
    }),
    srv,
    srvHost: srv ? host : undefined,
    srvServiceName: getMongoUriOption({
      url,
      name: "srvServiceName",
    }) ?? "mongodb",
  }
}

/** Parse the supported mongodb:// and mongodb+srv:// URI forms. */
export function parseMongoConnectionString(connectionString) {
  assertMongoConnectionString({
    connectionString,
  })
  const srv = connectionString.toLowerCase().startsWith("mongodb+srv://")
  const authority = extractSingleSeedAuthority({
    connectionString,
  })
  const url = parseMongoUrl({
    connectionString,
  })
  validateMongoUriOptions({
    url,
    srv,
  })
  const databaseName = parseDatabaseName({
    url,
  })
  const credentials = parseCredentials({
    url,
    authority,
  })
  const host = url.hostname.startsWith("[")
    ? url.hostname.slice(1, -1)
    : url.hostname
  if (host === "") {
    throw new TypeError("MongoDB URI requires a host")
  }
  if (srv && url.port !== "") {
    throw new TypeError("MongoDB SRV URI must not specify a port")
  }
  if (srv && isIP(host) !== 0) {
    throw new TypeError("MongoDB SRV URI requires a DNS hostname, not an IP address")
  }
  return {
    host,
    port: url.port === "" ? 27017 : Number(url.port),
    ...credentials,
    databaseName,
    ...parseMongoUriAuthenticationOptions({
      url,
      databaseName,
    }),
    ...parseMongoUriTransportOptions({
      url,
      srv,
      host,
    }),
    retryWrites: parseRetryWritesOption({ url }),
    appName: parseApplicationName({ url }),
    writeConcern: parseWriteConcernOptions({ url }),
  }
}

function assertCommandSucceeded({ response, commandName }) {
  if (!response || Number(response.ok) !== 1) {
    throw new Error(
      `MongoDB ${commandName} command failed: ${response?.errmsg ?? "unknown server error"}`,
      {
        cause: response?.code === undefined ? undefined : { code: response.code },
      },
    )
  }
}

function detectTopology(hello) {
  if (hello.msg === "isdbgrid") {
    return "sharded"
  }
  if (typeof hello.setName === "string" && hello.setName !== "") {
    return "replicaSet"
  }
  return "standalone"
}

function selectAuthenticationMechanism({ requested, supported }) {
  if (requested !== undefined) {
    if (!SUPPORTED_AUTH_MECHANISMS.includes(requested)) {
      throw new TypeError(`Unsupported MongoDB authentication mechanism: ${requested}`)
    }
    if (supported.length > 0 && !supported.includes(requested)) {
      throw new Error(`MongoDB server does not support ${requested} authentication`)
    }
    return requested
  }
  if (supported.includes("SCRAM-SHA-256")) {
    return "SCRAM-SHA-256"
  }
  if (supported.includes("SCRAM-SHA-1")) {
    return "SCRAM-SHA-1"
  }
  return "SCRAM-SHA-256"
}

function createHelloCommand({ username, authSource, appName }) {
  const command = {
    hello: 1,
    helloOk: true,
    client: {
      driver: { name: "coinzilla-db-native",
version: "1.0.0" },
      os: { type: process.platform },
      platform: `Node.js ${process.version}`,
      ...(appName === undefined || appName.length === 0 ? {} : { application: { name: appName } }),
    },
    $db: "admin",
  }
  if (username !== undefined) {
    command.saslSupportedMechs = `${authSource}.${username}`
  }
  return command
}

function validateWireVersion({ hello }) {
  const minWireVersion = Number(hello.minWireVersion ?? 0)
  const maxWireVersion = Number(hello.maxWireVersion ?? 0)
  if (!Number.isSafeInteger(minWireVersion)
    || !Number.isSafeInteger(maxWireVersion)
    || minWireVersion < 0
    || maxWireVersion < 0
    || maxWireVersion < MIN_SUPPORTED_WIRE_VERSION
    || minWireVersion > MAX_SUPPORTED_WIRE_VERSION
    || maxWireVersion < minWireVersion) {
    throw new Error(
      `MongoDB wire protocol version range ${minWireVersion}-${maxWireVersion} is not supported; supported range is ${MIN_SUPPORTED_WIRE_VERSION}-${MAX_SUPPORTED_WIRE_VERSION}`,
    )
  }
  return { minWireVersion,
maxWireVersion }
}

function validateTopology({ hello, replicaSet }) {
  const topology = detectTopology(hello)
  if (replicaSet && hello.setName !== replicaSet) {
    throw new Error(`MongoDB server does not match requested replica set: expected ${replicaSet}, received ${hello.setName ?? "unknown"}`)
  }
  const writablePrimary = typeof hello.isWritablePrimary === "boolean"
    ? hello.isWritablePrimary
    : hello.ismaster === true
  if (!writablePrimary && typeof hello.primary !== "string") {
    throw new Error("MongoDB topology did not advertise a writable primary")
  }
  return { topology,
writablePrimary }
}

async function authenticateIfConfigured({
  transport,
  hello,
  username,
  password,
  authSource,
  authMechanism,
  randomBytes,
}) {
  if (username === undefined) {
    return null
  }
  if (typeof password !== "string") {
    throw new TypeError("MongoDB password must be a string when a username is configured")
  }
  const supported = Array.isArray(hello.saslSupportedMechs)
    ? hello.saslSupportedMechs
    : []
  const mechanism = selectAuthenticationMechanism({
    requested: authMechanism,
    supported,
  })
  await authenticateMongoScram({
    command: (input) => transport.command(input),
    username,
    password,
    authSource,
    mechanism,
    randomBytes,
  })
  return mechanism
}

/** Run hello negotiation, topology detection and optional SCRAM authentication. */
export async function performMongoHandshake({
  transport,
  databaseName = "admin",
  username,
  password,
  authSource = "admin",
  authMechanism,
  appName,
  replicaSet,
  randomBytes,
} = {}) {
  if (!transport || typeof transport.command !== "function") {
    throw new TypeError("MongoDB handshake requires a connected command transport")
  }
  if (typeof databaseName !== "string" || databaseName.trim() === "") {
    throw new TypeError("MongoDB database name must be a non-empty string")
  }
  const normalizedAppName = normalizeMongoApplicationName(appName)
  const hello = await transport.command({
    body: createHelloCommand({ username,
authSource,
appName: normalizedAppName }),
  })
  assertCommandSucceeded({ response: hello,
commandName: "hello" })
  if (hello.serviceId !== undefined) {
    throw new Error("MongoDB load-balanced topology is not supported")
  }
  const { minWireVersion, maxWireVersion } = validateWireVersion({ hello })
  const { topology, writablePrimary } = validateTopology({ hello,
replicaSet })
  if (topology === "sharded") {
    throw new Error("MongoDB sharded topology is not supported")
  }
  const mechanism = await authenticateIfConfigured({
    transport,
    hello,
    username,
    password,
    authSource,
    authMechanism,
    randomBytes,
  })
  return Object.freeze({
    topology,
    hello,
    minWireVersion,
    maxWireVersion,
    primary: writablePrimary ? null : hello.primary,
    sessionsSupported: Number.isFinite(hello.logicalSessionTimeoutMinutes)
      && hello.logicalSessionTimeoutMinutes > 0,
    transactionSupported: topology === "replicaSet"
      && Number.isFinite(hello.logicalSessionTimeoutMinutes)
      && hello.logicalSessionTimeoutMinutes > 0,
    authenticationMechanism: mechanism,
  })
}
