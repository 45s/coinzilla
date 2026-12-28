import { createAggressiveOperationalStateProjector } from "../../strategies/coin-grabber/aggressive/index.js"
import { createConservativeOperationalStateProjector } from "../../strategies/coin-grabber/conservative/index.js"
import { createLegacyPositionReducerOperationalStateProjector } from "../../strategies/legacy-position-reducer/index.js"

/** Compose each strategy-owned durable projection adapter at the process-composition boundary. */
export function createHarvesterOperationalStateProjectors() {
  return Object.freeze([
    createAggressiveOperationalStateProjector(),
    createConservativeOperationalStateProjector(),
    createLegacyPositionReducerOperationalStateProjector(),
  ])
}
