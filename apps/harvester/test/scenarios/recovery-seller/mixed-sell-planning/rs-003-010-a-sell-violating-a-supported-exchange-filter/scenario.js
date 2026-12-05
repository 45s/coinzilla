import { defineScenario } from "../../../shared/define-scenario.js"
import { createExchangeFilterScenario, withHsrExecution } from "../../scenarios/mixed-sell-planning-factory.js"

export const scenario = defineScenario(withHsrExecution(createExchangeFilterScenario()))
