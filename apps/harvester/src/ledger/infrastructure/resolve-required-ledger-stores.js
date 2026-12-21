export function resolveRequiredLedgerStores({ appConfig, persistenceConfig } = {}) {
  const components = appConfig?.components ?? {}
  const requiredStores = []
  if (components.ledger?.enabled === true && persistenceConfig?.ledger?.enabled !== false) {
    requiredStores.push("mongodb")
  }
  if (components.localTradingHistory?.enabled === true
    && persistenceConfig?.tradingHistory?.enabled !== false) {
    requiredStores.push("sqlite")
  }
  return Object.freeze(requiredStores)
}
