import { defineScenario } from "../../../shared/define-scenario.js"
import { createAccountWideReservationScenario, withHsrExecution } from "../../scenarios/mixed-sell-planning-factory.js"

export const scenario = defineScenario(withHsrExecution(createAccountWideReservationScenario()))
