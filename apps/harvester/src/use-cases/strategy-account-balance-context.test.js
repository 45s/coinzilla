import assert from "node:assert/strict"
import nodeTest from "node:test"
import { getPortfolioBalanceContext } from "./strategy-account-balance-context.js"

nodeTest("portfolio balance context requires an explicit strategy identity", () => {
  assert.throws(
    () => getPortfolioBalanceContext({
      dependencies: {},
      context: {},
    }),
    /explicit strategyId/,
  )
})
