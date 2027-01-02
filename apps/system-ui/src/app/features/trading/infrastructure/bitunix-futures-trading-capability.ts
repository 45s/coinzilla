import { Injectable } from "@angular/core"

import type {
  TradingConsoleCapabilities,
  TradingConsoleCapability,
  TradingConsoleSelection,
  TradingConsoleSizingContext,
  TradingConsoleSizingInput,
  TradingConsoleWorkspace,
  FuturesTradingSettingsView,
} from "../application/trading-console-controller"

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function readResultData(context: TradingConsoleSizingContext, key: string): unknown {
  const result = asRecord(context.workspace.data[key])
  return result?.["ok"] === true ? result["data"] : null
}

function readAvailableUsdtBalance(context: TradingConsoleSizingContext): string | null {
  const balances = readResultData(context, "balances")
  if (!Array.isArray(balances)) return null
  for (const value of balances) {
    const balance = asRecord(value)
    const free = asRecord(balance?.["free"])
    const asset = asRecord(free?.["asset"])
    if (asset?.["code"] === "USDT" && typeof free?.["amount"] === "string") {
      return free["amount"]
    }
  }
  return null
}

function readSizingSettings(context: TradingConsoleSizingContext): Record<string, unknown> | null {
  const settings = readResultData(context, "tradingSettings")
  if (!Array.isArray(settings)) return null
  return settings.map(asRecord).find((item) => item?.["symbol"] === context.symbol) ?? null
}

function getFuturesSettings(workspace: TradingConsoleWorkspace, symbol: string): FuturesTradingSettingsView | null {
  const result = asRecord(workspace.data["tradingSettings"])
  const settings = result?.["ok"] === true ? result["data"] : null
  if (!Array.isArray(settings)) return null
  const row = settings.map(asRecord).find((item) => item?.["symbol"] === symbol)
  if (!row) return null
  return {
    ...(typeof row["leverage"] === "number" ? { leverage: row["leverage"] } : {}),
    ...(typeof row["longLeverage"] === "number" ? { longLeverage: row["longLeverage"] } : {}),
    ...(typeof row["shortLeverage"] === "number" ? { shortLeverage: row["shortLeverage"] } : {}),
    ...(typeof row["marginMode"] === "string" ? { marginMode: row["marginMode"] } : {}),
  }
}

function getSizingInput(context: TradingConsoleSizingContext): TradingConsoleSizingInput | null {
  const filters = asRecord(readResultData(context, "symbolFilters"))
  const prices = asRecord(readResultData(context, "prices"))
  const settings = readSizingSettings(context)
  const availableBalance = readAvailableUsdtBalance(context)
  const leverage = context.side === "BUY"
    ? settings?.["longLeverage"] ?? settings?.["leverage"]
    : settings?.["shortLeverage"] ?? settings?.["leverage"]
  const price = context.orderType === "LIMIT" && context.limitPrice.trim().length > 0
    ? context.limitPrice.trim()
    : typeof prices?.["markPrice"] === "string" ? prices["markPrice"]
      : typeof prices?.["price"] === "string" ? prices["price"] : ""
  const quantityPrecision = filters?.["basePrecision"]
  const minimumQuantity = filters?.["minTradeVolume"]
  const maximumQuantity = context.orderType === "LIMIT"
    ? filters?.["maxLimitOrderVolume"]
    : filters?.["maxMarketOrderVolume"]
  if (
    availableBalance === null
    || typeof leverage !== "number"
    || leverage <= 0
    || typeof quantityPrecision !== "number"
    || typeof minimumQuantity !== "string"
    || !price
  ) {
    return null
  }
  return {
    availableBalance,
    collateralAssetCode: "USDT",
    leverage,
    price,
    quantityPrecision,
    minimumQuantity,
    ...(typeof maximumQuantity === "string" ? { maximumQuantity } : {}),
  }
}

@Injectable({ providedIn: "root" })
export class BitunixFuturesTradingCapability implements TradingConsoleCapabilities {
  getDefaultSelection(): TradingConsoleSelection {
    return {
      broker: "bitunix",
      marketType: "futures",
    }
  }

  get(selection: TradingConsoleSelection): TradingConsoleCapability | null {
    if (selection.broker === "binance" && selection.marketType === "spot") {
      return {
        tradeSide: "OPEN",
        reduceOnly: false,
        supportsManualOrderSubmission: false,
      }
    }
    if (selection.broker === "bitunix" && selection.marketType === "futures") {
      return {
        tradeSide: "OPEN",
        reduceOnly: false,
        getSizingInput,
        getFuturesSettings,
      }
    }
    return null
  }
}
