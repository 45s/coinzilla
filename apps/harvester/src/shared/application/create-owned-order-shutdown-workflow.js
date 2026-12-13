import { createOwnedBuyShutdownWorkflow } from "./create-owned-buy-shutdown-workflow.js"
import { createOwnedSellShutdownWorkflow } from "./create-owned-sell-shutdown-workflow.js"

export function createOwnedOrderShutdownWorkflow(dependencies = {}) {
  const buyWorkflow = createOwnedBuyShutdownWorkflow(dependencies)
  const sellWorkflow = createOwnedSellShutdownWorkflow(dependencies)
  return Object.freeze({
    ...buyWorkflow,
    ...sellWorkflow,
  })
}
