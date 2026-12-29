import { NOTIFICATIONS_TG_PROFILES } from "./notifications-tg-profiles.js";
import { OPERATOR_CONTROL_CONFIG } from "./operator-control.js";
import { CG_COIN_GRABBER_CONFIG } from "./strategies/cg-coin-grabber.js";
import { LEGACY_POSITION_REDUCER_CONFIG } from "./strategies/legacy-position-reducer.js";
import { GC_AGGRESSIVE_CONFIG } from "./strategies/gc-aggressive.js";
import { GRID_CONFIG } from "./strategies/grid.js";
import { StrategyId } from "../src/shared/domain/strategy-ids.js";

export const appConfig = {
  components: {
    tradingHistoryApi: {
      enabled: true,
    },
    recoveryOperationStore: {
      enabled: false,
    },
    localTradingHistory: {
      enabled: false,
    },
    ledger: {
      enabled: true,
    },
  },
  notifications: {
    telegram: {
      enabled: true,
      profile: NOTIFICATIONS_TG_PROFILES.TRADER,
      markets: [],
      events: {},
    },
  },
  operatorControl: OPERATOR_CONTROL_CONFIG,
  strategies: {
    [StrategyId.COIN_GRABBER]: CG_COIN_GRABBER_CONFIG,
    [StrategyId.COIN_GRABBER_AGGRESSIVE]: GC_AGGRESSIVE_CONFIG,
    [StrategyId.LEGACY_POSITION_REDUCER]: LEGACY_POSITION_REDUCER_CONFIG,
    [StrategyId.GRID]: GRID_CONFIG,
  },
};
