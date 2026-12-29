import { StrategyId } from "../shared/domain/strategy-ids.js"
import { createStrategySubmissionOwnershipValidator } from "../shared/domain/orders/strategy-submission-ownership.js"
import { validateAggressiveSubmissionOwnership } from "../strategies/coin-grabber/aggressive/index.js"
import { validateConservativeSubmissionOwnership } from "../strategies/coin-grabber/conservative/index.js"
import { validateLegacyPositionReducerSubmissionOwnership } from "../strategies/legacy-position-reducer/index.js"
import { validateGridSubmissionOwnership } from "../strategies/grid/index.js"

export function createHarvesterStrategySubmissionOwnershipValidator() {
  return createStrategySubmissionOwnershipValidator({
    validatorsByStrategyId: {
      [StrategyId.COIN_GRABBER_AGGRESSIVE]: validateAggressiveSubmissionOwnership,
      [StrategyId.COIN_GRABBER]: validateConservativeSubmissionOwnership,
      [StrategyId.LEGACY_POSITION_REDUCER]: validateLegacyPositionReducerSubmissionOwnership,
      [StrategyId.GRID]: validateGridSubmissionOwnership,
    },
  })
}
