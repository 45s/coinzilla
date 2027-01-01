export function requireString({ value, field }) {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim()) {
    throw new TypeError(["Ledger history ", field, " must be a non-empty string"].join(""))
  }
  return value
}

export function resolveAccountIdentity({ providerIdentity, environment } = {}) {
  const identity = {
    providerType: requireString({
      value: providerIdentity?.providerType,
      field: "providerType",
    }),
    providerInstanceId: requireString({
      value: providerIdentity?.providerInstanceId,
      field: "providerInstanceId",
    }),
    accountId: requireString({
      value: providerIdentity?.accountId,
      field: "accountId",
    }),
    environment: requireString({
      value: environment,
      field: "environment",
    }),
  }
  if (!["testnet", "live"].includes(identity.environment)) {
    throw new TypeError("Ledger history environment must be testnet or live")
  }
  return identity
}

export function resolveIdentity({ providerIdentity, environment, symbol } = {}) {
  return {
    ...resolveAccountIdentity({
      providerIdentity,
      environment,
    }),
    symbol: requireString({
      value: symbol,
      field: "symbol",
    }),
  }
}
