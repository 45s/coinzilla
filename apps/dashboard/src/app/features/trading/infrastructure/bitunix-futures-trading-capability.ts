import { Injectable } from "@angular/core"

import type {
  TradingConsoleCapabilities,
  TradingConsoleCapability,
  TradingConsoleSelection,
} from "../application/trading-console-controller"

@Injectable({ providedIn: "root" })
export class BitunixFuturesTradingCapability implements TradingConsoleCapabilities {
  getDefaultSelection(): TradingConsoleSelection {
    return {
      broker: "bitunix",
      marketType: "futures",
    }
  }

  get(selection: TradingConsoleSelection): TradingConsoleCapability | null {
    if (selection.broker !== "bitunix" || selection.marketType !== "futures") {
      return null
    }
    return {
      symbol: "XAGUSDT",
      tradeSide: "OPEN",
      reduceOnly: false,
    }
  }
}
