import { createOwnedBuyShutdownWorkflow } from "./create-owned-buy-shutdown-workflow.js"

export function createOwnedOrderShutdownWorkflow(dependencies = {}) {
  const buyWorkflow = createOwnedBuyShutdownWorkflow(dependencies)
  return buyWorkflow
}
