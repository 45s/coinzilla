import { resolveSrv, resolveTxt } from "node:dns/promises"
import { isIP } from "node:net"
import { domainToASCII } from "node:url"

const TXT_OPTIONS = new Set(["authSource", "replicaSet", "loadBalanced"])
const DNS_TIMEOUT_CODE = "ETIMEOUT"

function isValidDnsLabel(label) {
  return label.length <= 63 && !label.startsWith("-") && !label.endsWith("-")
}

function normalizeDnsHost({ value, label }) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`MongoDB SRV ${label} must be a non-empty DNS hostname`)
  }
  const withoutTrailingDot = value.endsWith(".") ? value.slice(0, -1) : value
  const ascii = domainToASCII(withoutTrailingDot).toLowerCase()
  const labels = ascii.split(".")
  if (ascii === "" || ascii.length > 253 || isIP(ascii) !== 0
    || !/^[a-z0-9.-]+$/u.test(ascii) || labels.some((part) => !isValidDnsLabel(part))) {
    throw new TypeError(`MongoDB SRV ${label} is not a valid DNS hostname`)
  }
  return ascii
}

function validateSrvTarget({ target, srvHost }) {
  const targetParts = target.split(".")
  const srvParts = srvHost.split(".")
  const parentDomain = srvParts.length >= 3
    ? srvParts.slice(1).join(".")
    : srvHost
  if (srvParts.length < 3 && targetParts.length <= srvParts.length) {
    throw new TypeError("MongoDB SRV target must have an additional domain level")
  }
  if (!target.endsWith(`.${parentDomain}`)) {
    throw new TypeError("MongoDB SRV target does not share the URI hostname parent domain")
  }
}

async function resolveDnsWithTimeoutRetry({ resolver, name }) {
  try {
    return await resolver(name)
  } catch (error) {
    if (error?.code !== DNS_TIMEOUT_CODE) {
      throw error
    }
    return resolver(name)
  }
}

function validateTxtOptionValues({ options }) {
  for (const key of options.keys()) {
    if (!TXT_OPTIONS.has(key)) {
      throw new TypeError(`MongoDB SRV TXT option ${key} is not supported`)
    }
    if (options.getAll(key).length !== 1 || options.get(key) === "") {
      throw new TypeError(`MongoDB SRV TXT option ${key} must have one non-empty value`)
    }
  }
  const loadBalanced = options.get("loadBalanced")
  if (loadBalanced !== null && loadBalanced !== "true" && loadBalanced !== "false") {
    throw new TypeError("MongoDB SRV TXT loadBalanced must be true or false")
  }
  if (loadBalanced === "true") {
    throw new TypeError("MongoDB load-balanced topology is not supported")
  }
}

function parseTxtOptions({ records }) {
  if (records.length > 1) {
    throw new TypeError("MongoDB SRV DNS returned multiple TXT records; only one is allowed")
  }
  if (records.length === 0) {
    return new URLSearchParams()
  }
  if (!Array.isArray(records[0]) || records[0].some((part) => typeof part !== "string")) {
    throw new TypeError("MongoDB SRV DNS returned an invalid TXT record")
  }
  const options = new URLSearchParams(records[0].join(""))
  validateTxtOptionValues({
    options,
  })
  return options
}

function assertDnsResolver({ dnsResolver }) {
  if (typeof dnsResolver?.resolveSrv !== "function"
    || typeof dnsResolver?.resolveTxt !== "function") {
    throw new TypeError("MongoDB SRV DNS resolver must provide resolveSrv and resolveTxt functions")
  }
}

async function lookupMongoSrvRecords({ dnsResolver, srvHost, lookupName }) {
  const txtLookup = resolveDnsWithTimeoutRetry({
    resolver: dnsResolver.resolveTxt.bind(dnsResolver),
    name: srvHost,
  }).catch((error) => {
    if (error?.code === "ENODATA" || error?.code === "ENOTFOUND") {
      return []
    }
    throw error
  })
  const srvLookup = resolveDnsWithTimeoutRetry({
    resolver: dnsResolver.resolveSrv.bind(dnsResolver),
    name: lookupName,
  })
  const [srvRecords, txtRecords] = await Promise.all([
    srvLookup,
    txtLookup,
  ])
  return {
    srvRecords,
    txtRecords,
  }
}

function normalizeSrvRecords({ srvRecords, srvHost }) {
  if (!Array.isArray(srvRecords) || srvRecords.length === 0) {
    throw new TypeError("MongoDB SRV DNS lookup returned no SRV records")
  }
  const hosts = []
  const seen = new Set()
  for (const record of srvRecords) {
    const host = normalizeDnsHost({
      value: record?.name,
      label: "SRV target",
    })
    validateSrvTarget({
      target: host,
      srvHost,
    })
    const port = record?.port
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new TypeError("MongoDB SRV target port must be between 1 and 65535")
    }
    const key = `${host}:${port}`
    if (!seen.has(key)) {
      seen.add(key)
      hosts.push({
        host,
        port,
      })
    }
  }
  return hosts
}

/**
 * Resolve the initial MongoDB SRV seed list and its optional TXT defaults.
 *
 * This deliberately implements initial discovery only. It does not poll DNS
 * or monitor topology changes after the provider has connected.
 *
 * @param {object} options - SRV hostname, service name, options and DNS resolver.
 * @returns {Promise<object>} Validated seed hosts and effective authentication/topology options.
 */
export async function resolveMongoSrvSeedList({
  srvHost,
  srvServiceName = "mongodb",
  authSource,
  userSpecifiedAuthSource = false,
  replicaSet,
  userSpecifiedReplicaSet = false,
  dnsResolver = {
    resolveSrv,
    resolveTxt,
  },
} = {}) {
  assertDnsResolver({
    dnsResolver,
  })
  const normalizedSrvHost = normalizeDnsHost({
    value: srvHost,
    label: "URI hostname",
  })
  const lookupName = `_${srvServiceName}._tcp.${normalizedSrvHost}`
  const { srvRecords, txtRecords } = await lookupMongoSrvRecords({
    dnsResolver,
    srvHost: normalizedSrvHost,
    lookupName,
  })
  const hosts = normalizeSrvRecords({
    srvRecords,
    srvHost: normalizedSrvHost,
  })
  const txtOptions = parseTxtOptions({
    records: txtRecords,
  })
  return Object.freeze({
    hosts: Object.freeze(hosts.map((host) => Object.freeze(host))),
    authSource: userSpecifiedAuthSource
      ? authSource
      : txtOptions.get("authSource") ?? authSource,
    replicaSet: userSpecifiedReplicaSet
      ? replicaSet
      : txtOptions.get("replicaSet") ?? replicaSet,
  })
}
