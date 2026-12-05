import { createConcurrentReservationScenario, withHsrExecution } from "../../scenarios/mixed-sell-planning-factory.js"

export const scenario = withHsrExecution(createConcurrentReservationScenario())
