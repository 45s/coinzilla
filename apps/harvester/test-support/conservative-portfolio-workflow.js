import { createPortfolioWorkflow } from "../src/use-cases/create-portfolio-workflow.js"
import { createPortfolioCapabilities as createConservativePortfolioCapabilities } from "../src/strategies/coin-grabber/conservative/use-cases/create-portfolio-capabilities.js"

export function createConservativePortfolioWorkflow(options = {}) {
  return createPortfolioWorkflow({
    ...options,
    createPortfolioCapabilities: (capabilityOptions) =>
      createConservativePortfolioCapabilities(capabilityOptions),
  })
}
