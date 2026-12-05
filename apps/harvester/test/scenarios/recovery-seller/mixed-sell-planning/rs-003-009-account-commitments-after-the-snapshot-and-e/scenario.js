import { defineScenario } from "../../../shared/define-scenario.js"
import { createConcurrentReservationScenario, withHsrExecution } from "../../scenarios/mixed-sell-planning-factory.js"

export const scenario = defineScenario(withHsrExecution(createConcurrentReservationScenario()))
