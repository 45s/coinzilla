import { describe, expect, it } from "vitest"

import { BitunixFuturesTradingCapability } from "./bitunix-futures-trading-capability"
import type { TradingConsoleWorkspace } from "../application/trading-console-controller"

function createWorkspace(): TradingConsoleWorkspace {
  return {
    provider: "bitunix",
    marketType: "futures",
    symbol: "BTCUSDT",
    environment: "live",
    connected: true,
    userDataReady: true,
    allowLiveOrderMutations: true,
    orderMutationState: "READY",
    observedAt: "2026-12-29T10:00:00.000Z",
    data: {
      balances: {
        ok: true,
        data: [{ free: { amount: "125.5000", asset: { code: "USDT" } } }],
      },
      prices: {
        ok: true,
        data: { symbol: "BTCUSDT", markPrice: "50000", price: "49999" },
      },
      symbolFilters: {
        ok: true,
        data: {
          basePrecision: 3,
          minTradeVolume: "0.001",
          maxLimitOrderVolume: "100",
          maxMarketOrderVolume: "50",
        },
      },
      tradingSettings: {
        ok: true,
        data: [{
          symbol: "BTCUSDT",
          leverage: 10,
          longLeverage: 12,
          shortLeverage: 5,
          marginMode: "CROSS",
        }],
      },
    },
  }
}

describe("Bitunix Futures Trading capability", () => {
  it("maps account and exchange metadata into the neutral sizing input using LONG leverage", () => {
    const capability = new BitunixFuturesTradingCapability().get({
      broker: "bitunix",
      marketType: "futures",
    })
    expect(capability).not.toBeNull()
    const input = capability?.getSizingInput?.({
      workspace: createWorkspace(),
      symbol: "BTCUSDT",
      side: "BUY",
      orderType: "MARKET",
      limitPrice: "",
    })
    expect(input).toEqual({
      availableBalance: "125.5000",
      collateralAssetCode: "USDT",
      leverage: 12,
      price: "50000",
      quantityPrecision: 3,
      minimumQuantity: "0.001",
      maximumQuantity: "50",
    })
  })

  it("maps SHORT leverage and the entered limit price without mutating account settings", () => {
    const capability = new BitunixFuturesTradingCapability().get({
      broker: "bitunix",
      marketType: "futures",
    })
    const input = capability?.getSizingInput?.({
      workspace: createWorkspace(),
      symbol: "BTCUSDT",
      side: "SELL",
      orderType: "LIMIT",
      limitPrice: "51000.25",
    })
    expect(input).toEqual({
      availableBalance: "125.5000",
      collateralAssetCode: "USDT",
      leverage: 5,
      price: "51000.25",
      quantityPrecision: 3,
      minimumQuantity: "0.001",
      maximumQuantity: "100",
    })
  })

  it("maps provider trading settings into the neutral display contract", () => {
    const capability = new BitunixFuturesTradingCapability().get({
      broker: "bitunix",
      marketType: "futures",
    })
    expect(capability?.getFuturesSettings?.(createWorkspace(), "BTCUSDT")).toEqual({
      leverage: 10,
      longLeverage: 12,
      shortLeverage: 5,
      marginMode: "CROSS",
    })
  })

  it("fails closed when the exchange sizing metadata is incomplete", () => {
    const capability = new BitunixFuturesTradingCapability().get({
      broker: "bitunix",
      marketType: "futures",
    })
    const workspace = createWorkspace()
    workspace.data["symbolFilters"] = { ok: true, data: {} }
    expect(capability?.getSizingInput?.({
      workspace,
      symbol: "BTCUSDT",
      side: "BUY",
      orderType: "MARKET",
      limitPrice: "",
    })).toBeNull()
  })
})
