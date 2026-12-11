import { createPortfolioWorkflow } from "../src/use-cases/create-portfolio-workflow.js"
import { createPortfolioCapabilities as createConservativePortfolioCapabilities } from "../src/use-cases/strategies/coin-grabber-conservative/create-portfolio-capabilities.js"

export function createConservativePortfolioWorkflow(options = {}) {
  return createPortfolioWorkflow({
    ...options,
    createPortfolioCapabilities: (capabilityOptions) =>
      createConservativePortfolioCapabilities(capabilityOptions),
  })
}
