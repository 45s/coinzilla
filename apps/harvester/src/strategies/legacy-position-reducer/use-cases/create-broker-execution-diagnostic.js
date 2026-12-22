import { emitSafeOrderDiagnostic } from "../../../application/logging/emit-safe-order-diagnostic.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"

function resolveLegacySellAction({ decision } = {}) {
  return decision?.actions?.find((action) =>
    action?.strategyId === StrategyId.LEGACY_POSITION_REDUCER && action?.side === "SELL")
}

/**
 * Create the Legacy Position Reducer diagnostic capability for shared order execution.
 * The shared executor reports neutral lifecycle facts; this strategy decides which
 * facts are relevant and how they are classified.
 *
 * @param {{logger?: object, enabled?: boolean}} options
 * @returns {(event: object) => void}
 */
export function createLegacyPositionReducerBrokerExecutionDiagnostic({
  logger,
  enabled = false,
} = {}) {
  return (event = {}) => {
    if (enabled !== true) {
      return
    }
    const action = resolveLegacySellAction({ decision: event.decision })
    const ownership = event.ownership
    if (ownership?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER && !action) {
      return
    }
    const { stage, decision, marketMetadata, error, ...details } = event
    emitSafeOrderDiagnostic({
      logger,
      record: {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        ...details,
        ...(action === undefined ? {} : { action }),
        ...(marketMetadata?.market?.symbol === undefined ? {} : { symbol: marketMetadata.market.symbol }),
        ...(error === undefined ? {} : {
          error: {
            name: error?.name,
            code: error?.code,
          },
        }),
        message: `LPR_ORDER_TRACE broker.${stage}`,
      },
      level: "debug",
    })
  }
}
