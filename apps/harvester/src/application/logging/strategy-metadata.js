import { StrategyId } from "../../domain/strategies/strategy-ids.js"

export const strategyMetadataById = Object.freeze({
  [StrategyId.COIN_GRABBER]: Object.freeze({
    displayName: "Coin Grabber",
    logMarker: "🟡 CG",
  }),
  [StrategyId.COIN_GRABBER_AGGRESSIVE]: Object.freeze({
    displayName: "Coin Grabber Aggressive",
    logMarker: "🟠 GC-A",
  }),
  [StrategyId.LEGACY_POSITION_REDUCER]: Object.freeze({
    displayName: "Legacy Position Reducer",
    logMarker: "🟣 LPR",
  }),
  // Historical log records retain their original serialized identity.
  "RS_recoverySeller": Object.freeze({
    displayName: "Legacy Position Reducer",
    logMarker: "🟣 LPR",
  }),
  "recovery-seller": Object.freeze({
    displayName: "Legacy Position Reducer",
    logMarker: "🟣 LPR",
  }),
})
