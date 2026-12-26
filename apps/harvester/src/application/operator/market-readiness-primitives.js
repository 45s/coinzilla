import { createCheck } from "./readiness-report-primitives.js"


export function createMarketCheck(options = {}) {
  return createCheck({
    ...options,
    scope: "MARKET",
  })
}
