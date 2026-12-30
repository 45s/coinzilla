import { describe, expect, it, vi } from "vitest"

import {
  createInitialTradingConsoleState,
  createTradingConsoleController,
  type TradingConsoleApi,
  type TradingConsoleCapabilities,
  type TradingConsoleRuntime,
  type TradingConsoleState,
  type TradingConsoleWorkspace,
} from "./trading-console-controller"

const workspace: TradingConsoleWorkspace = {
  provider: "bitunix",
  marketType: "futures",
  symbol: "XAGUSDT",
  environment: "live",
  connected: true,
  userDataReady: true,
  allowLiveOrderMutations: true,
  orderMutationState: "READY",
  observedAt: new Date().toISOString(),
  data: { markets: { ok: true, data: [{ symbol: "XAGUSDT" }] } },
}

function fakeSizingInput(context: {
  workspace: TradingConsoleWorkspace
  symbol: string
  side: "BUY" | "SELL"
  orderType: "MARKET" | "LIMIT"
  limitPrice: string
}) {
  const read = (key: string): unknown => {
    const result = context.workspace.data[key] as { ok?: boolean; data?: unknown } | undefined
    return result?.ok === true ? result.data : null
  }
  const balances = read("balances") as Array<{ free?: { amount?: string; asset?: { code?: string } } }> | null
  const availableBalance = balances?.find((balance) => balance.free?.asset?.code === "USDT")?.free?.amount
  const prices = read("prices") as { markPrice?: string; price?: string } | null
  const filters = read("symbolFilters") as {
    basePrecision?: number
    minTradeVolume?: string
    maxLimitOrderVolume?: string
    maxMarketOrderVolume?: string
  } | null
  const settings = read("tradingSettings") as Array<{
    symbol?: string
    leverage?: number
    longLeverage?: number
    shortLeverage?: number
  }> | null
  const row = settings?.find((setting) => setting.symbol === context.symbol)
  const leverage = context.side === "BUY"
    ? row?.longLeverage ?? row?.leverage
    : row?.shortLeverage ?? row?.leverage
  const price = context.orderType === "LIMIT" && context.limitPrice.trim()
    ? context.limitPrice.trim()
    : prices?.markPrice ?? prices?.price
  if (
    typeof availableBalance !== "string"
    || typeof leverage !== "number"
    || typeof price !== "string"
    || typeof filters?.basePrecision !== "number"
    || typeof filters.minTradeVolume !== "string"
  ) return null
  const maximumQuantity = context.orderType === "LIMIT"
    ? filters.maxLimitOrderVolume
    : filters.maxMarketOrderVolume
  return {
    availableBalance,
    collateralAssetCode: "USDT",
    leverage,
    price,
    quantityPrecision: filters.basePrecision,
    minimumQuantity: filters.minTradeVolume,
    ...(typeof maximumQuantity === "string" ? { maximumQuantity } : {}),
  }
}

function createFixture(input: {
  readonly workspace?: TradingConsoleWorkspace
  readonly getWorkspace?: TradingConsoleApi["getWorkspace"]
  readonly capabilities?: TradingConsoleCapabilities
} = {}) {
  const capabilities: TradingConsoleCapabilities = input.capabilities ?? {
    getDefaultSelection: () => ({
      broker: "bitunix" as const,
      marketType: "futures" as const,
    }),
    get: (selection) => selection.broker === "bitunix" && selection.marketType === "futures"
      ? {
        symbol: "XAGUSDT",
        tradeSide: "OPEN",
        reduceOnly: false,
        getSizingInput: fakeSizingInput,
        getFuturesSettings: (currentWorkspace, symbol) => {
          const result = currentWorkspace.data["tradingSettings"] as { ok?: boolean; data?: Array<Record<string, unknown>> } | undefined
          if (result?.ok !== true || !Array.isArray(result.data)) return null
          const row = result.data.find((setting) => setting["symbol"] === symbol)
          if (!row) return null
          return {
            ...(typeof row["leverage"] === "number" ? { leverage: row["leverage"] } : {}),
            ...(typeof row["longLeverage"] === "number" ? { longLeverage: row["longLeverage"] } : {}),
            ...(typeof row["shortLeverage"] === "number" ? { shortLeverage: row["shortLeverage"] } : {}),
            ...(typeof row["marginMode"] === "string" ? { marginMode: row["marginMode"] } : {}),
          }
        },
      }
      : null,
  }
  let state: TradingConsoleState = createInitialTradingConsoleState(
    capabilities.getDefaultSelection(),
  )
  const initialWorkspace = input.workspace ?? workspace
  const api: TradingConsoleApi = {
    getWorkspace: input.getWorkspace
      ?? vi.fn(async () => ({ ok: true, data: initialWorkspace })),
    reconcile: vi.fn(async () => ({ ok: true, data: { reconciled: true } })),
    placeOrder: vi.fn(async () => ({
      ok: true,
      data: { orderId: "manual-1" },
      orderOutcome: "ACCEPTED",
    })),
  }
  let time = Date.now()
  const runtime: TradingConsoleRuntime = {
    now: () => {
      time += 5
      return time
    },
    timestamp: () => "2026-12-18T00:00:00.000Z",
    createId: () => "cz-manual-order-1",
    copyText: vi.fn(async () => undefined),
  }
  const controller = createTradingConsoleController({
    api,
    capabilities,
    runtime,
    onStateChange: (nextState) => {
      state = nextState
    },
  })
  return {
    api,
    capabilities,
    controller,
    runtime,
    getState: () => state,
  }
}

describe("Trading Console application controller", () => {
  it("loads the selected broker workspace and records request evidence", async () => {
    const fixture = createFixture()
    await fixture.controller.refresh()

    expect(fixture.api.getWorkspace).toHaveBeenCalledWith({
      broker: "bitunix",
      marketType: "futures",
    })
    expect(fixture.api.getWorkspace).toHaveBeenCalledOnce()
    expect(fixture.getState().workspace).toEqual(workspace)
    expect(fixture.getState().diagnostics).toHaveLength(1)
    expect(fixture.getState().diagnostics[0]).toContain('"status": "SUCCESS"')
  })

  it("exposes Futures sizing only through the selected neutral capability", () => {
    const fixture = createFixture()
    expect(fixture.controller.supportsBalanceSizing()).toBe(true)
    fixture.controller.selectBroker("binance")
    expect(fixture.controller.supportsBalanceSizing()).toBe(false)
  })

  it("does not dispatch requests for unsupported broker or market selections", async () => {
    const fixture = createFixture()
    fixture.controller.selectBroker("binance")
    await fixture.controller.refresh()
    fixture.controller.selectMarketType("spot")
    await fixture.controller.refresh()

    expect(fixture.controller.supportedSelection()).toBe(false)
    expect(fixture.api.getWorkspace).not.toHaveBeenCalled()
    expect(fixture.getState().workspace).toBeNull()
  })

  it("routes another broker through the same generic application port when a capability is registered", async () => {
    const fixture = createFixture({
      capabilities: {
        getDefaultSelection: () => ({
          broker: "bitunix",
          marketType: "futures",
        }),
        get: (selection) => {
          if (selection.broker === "binance" && selection.marketType === "futures") {
            return {
              symbol: "BTCUSDT",
              tradeSide: "OPEN",
              reduceOnly: false,
            }
          }
          if (selection.broker === "bitunix" && selection.marketType === "futures") {
            return {
              symbol: "XAGUSDT",
              tradeSide: "OPEN",
              reduceOnly: false,
            }
          }
          return null
        },
      },
    })
    fixture.controller.selectBroker("binance")
    await fixture.controller.refresh()

    expect(fixture.controller.supportedSelection()).toBe(true)
    expect(fixture.api.getWorkspace).toHaveBeenCalledWith({
      broker: "binance",
      marketType: "futures",
    })
  })

  it("requires a connected reconciled LIVE workspace before submitting an order", async () => {
    const fixture = createFixture({
      workspace: {
        ...workspace,
        connected: false,
      },
    })
    await fixture.controller.refresh()
    fixture.controller.setQuantity("1.250")
    await fixture.controller.placeOrder()

    expect(fixture.controller.canSubmitOrder()).toBe(false)
    expect(fixture.api.placeOrder).not.toHaveBeenCalled()
  })

  it("reads private-session startup diagnostics from the top-level workspace status contract", async () => {
    const fixture = createFixture({
      workspace: {
        ...workspace,
        userDataReady: false,
        orderMutationState: "RECONCILIATION_REQUIRED",
        status: {
          available: true,
          connected: true,
          userDataReady: false,
          orderMutationState: "RECONCILIATION_REQUIRED",
          startupError: {
            code: "BITUNIX_FUTURES_PRIVATE_SESSION_FAILED",
            message: "Private user-data subscription failed: invalid API key permissions.",
          },
        },
      },
    })
    await fixture.controller.refresh()

    expect(fixture.controller.orderSubmissionBlockers()).toContain(
      "Private user-data session is not ready: BITUNIX_FUTURES_PRIVATE_SESSION_FAILED: Private user-data subscription failed: invalid API key permissions.",
    )
  })

  it("surfaces sanitized private-session startup failures in order blockers", async () => {
    const fixture = createFixture({
      workspace: {
        ...workspace,
        userDataReady: false,
        orderMutationState: "RECONCILIATION_REQUIRED",
        status: {
          startupError: {
              code: "BITUNIX_FUTURES_PRIVATE_SESSION_FAILED",
              message: "Bitunix private WebSocket authentication failed (code 10004).",
          },
        },
      },
    })
    await fixture.controller.refresh()

    expect(fixture.controller.orderSubmissionBlockers()).toContain(
      "Private user-data session is not ready: BITUNIX_FUTURES_PRIVATE_SESSION_FAILED: Bitunix private WebSocket authentication failed (code 10004).",
    )
    expect(fixture.controller.canSubmitOrder()).toBe(false)
    await fixture.controller.placeOrder()
    expect(fixture.api.placeOrder).not.toHaveBeenCalled()
  })

  it("redacts credentials from private-session startup failure blockers", async () => {
    const fixture = createFixture({
      workspace: {
        ...workspace,
        userDataReady: false,
        status: {
          startupError: {
              message: "Private session rejected apiSecret=do-not-show-this-value",
          },
        },
      },
    })
    await fixture.controller.refresh()

    const blocker = fixture.controller.orderSubmissionBlockers().find((item) =>
      item.startsWith("Private user-data session is not ready:"),
    )
    expect(blocker).toContain("apiSecret=[REDACTED]")
    expect(blocker).not.toContain("do-not-show-this-value")
  })

  it("redacts authorization headers and bearer tokens from private-session blockers", async () => {
    const fixture = createFixture({
      workspace: {
        ...workspace,
        userDataReady: false,
        status: {
          startupError: {
              message: "Private session rejected Authorization: Bearer abc.def.ghi; token=private-token",
          },
        },
      },
    })
    await fixture.controller.refresh()

    const blocker = fixture.controller.orderSubmissionBlockers().find((item) =>
      item.startsWith("Private user-data session is not ready:"),
    )
    expect(blocker).not.toContain("abc.def.ghi")
    expect(blocker).not.toContain("private-token")
    expect(blocker).toContain("Authorization: [REDACTED]")
    expect(blocker).toContain("token=[REDACTED]")
  })

  it("surfaces private WebSocket authentication and recovery status when no startup error exists", async () => {
    const fixture = createFixture({
      workspace: {
        ...workspace,
        userDataReady: false,
        userDataStatus: {
          state: "open",
          authenticated: false,
          recoveryRequired: true,
        },
      },
    })
    await fixture.controller.refresh()

    expect(fixture.controller.orderSubmissionBlockers()).toContain(
      "Private user-data session is not ready: WebSocket state=open; authentication not acknowledged; recovery required.",
    )
  })

  it("keeps generic reconciliation guidance when no startup failure is reported", async () => {
    const fixture = createFixture({
      workspace: { ...workspace, userDataReady: false },
    })
    await fixture.controller.refresh()

    expect(fixture.controller.orderSubmissionBlockers()).toContain(
      "Private user-data session must be reconciled.",
    )
  })

  it("fails closed when workspace or verified Futures symbol metadata is unavailable", async () => {
    const emptyFixture = createFixture()
    emptyFixture.controller.setBalancePercentage(10)
    expect(emptyFixture.getState().sizingMessage).toContain("Futures account data is unavailable")

    const incompleteFixture = createFixture({
      workspace: { ...workspace, observedAt: new Date().toISOString() },
    })
    await incompleteFixture.controller.refresh()
    incompleteFixture.controller.setBalancePercentage(10)
    expect(incompleteFixture.getState().qty).toBe("")
    expect(incompleteFixture.getState().sizingMessage).toContain("Verified balance, price, leverage and exchange quantity rules")
  })

  it("uses the collateral asset supplied by a different Futures capability", async () => {
    const fixture = createFixture({
      capabilities: {
        getDefaultSelection: () => ({ broker: "hyperliquid", marketType: "futures" }),
        get: () => ({
          tradeSide: "OPEN",
          reduceOnly: false,
          getSizingInput: () => ({
            availableBalance: "100",
            collateralAssetCode: "USDC",
            leverage: 5,
            price: "10",
            quantityPrecision: 2,
            minimumQuantity: "0.01",
          }),
        }),
      },
    })
    await fixture.controller.refresh()
    fixture.controller.setBalancePercentage(10)
    expect(fixture.getState().qty).toBe("5")
    expect(fixture.getState().sizingMessage).toContain(
      "10% of available USDC balance (10 USDC initial-margin budget) at 5x",
    )
  })

  it("sets quantity from a verified available-balance percentage using current leverage and metadata", async () => {
    const sizingWorkspace: TradingConsoleWorkspace = {
      ...workspace,
      observedAt: new Date().toISOString(),
      data: {
        ...workspace.data,
        balances: { ok: true, data: [{ free: { amount: "100.00", asset: { code: "USDT" } } }] },
        prices: { ok: true, data: { symbol: "XAGUSDT", price: "100", markPrice: "100" } },
        symbolFilters: { ok: true, data: { basePrecision: 3, minTradeVolume: "0.001" } },
        tradingSettings: { ok: true, data: [{ symbol: "XAGUSDT", leverage: 10, longLeverage: 10, shortLeverage: 5, marginMode: "CROSS" }] },
      },
    }
    const fixture = createFixture({ workspace: sizingWorkspace })
    await fixture.controller.refresh()
    fixture.controller.setBalancePercentage(25)

    expect(fixture.getState().qty).toBe("2.5")
    expect(fixture.getState().sizingMessage).toContain("25% of available USDT balance (25 USDT initial-margin budget) at 10x")
  })

  it("recalculates percentage sizing when limit price and order type change", async () => {
    const sizingWorkspace: TradingConsoleWorkspace = {
      ...workspace,
      observedAt: new Date().toISOString(),
      data: {
        ...workspace.data,
        balances: { ok: true, data: [{ free: { amount: "100", asset: { code: "USDT" } } }] },
        prices: { ok: true, data: { markPrice: "100" } },
        symbolFilters: { ok: true, data: { basePrecision: 3, minTradeVolume: "0.001" } },
        tradingSettings: { ok: true, data: [{ symbol: "XAGUSDT", leverage: 10, marginMode: "CROSS" }] },
      },
    }
    const fixture = createFixture({ workspace: sizingWorkspace })
    await fixture.controller.refresh()
    fixture.controller.setBalancePercentage(10)
    expect(fixture.getState().qty).toBe("1")
    expect(fixture.getState().sizingMessage).toContain("current market-price estimate")

    fixture.controller.setPrice("200")
    expect(fixture.getState().qty).toBe("0.5")
    expect(fixture.getState().sizingMessage).toContain("entered limit price")

    fixture.controller.setOrderType("MARKET")
    expect(fixture.getState().qty).toBe("1")
  })

  it("recalculates a selected percentage after the available balance refreshes", async () => {
    const createSizingWorkspace = (balance: string): TradingConsoleWorkspace => ({
      ...workspace,
      observedAt: new Date().toISOString(),
      data: {
        ...workspace.data,
        balances: { ok: true, data: [{ free: { amount: balance, asset: { code: "USDT" } } }] },
        prices: { ok: true, data: { markPrice: "100" } },
        symbolFilters: { ok: true, data: { basePrecision: 3, minTradeVolume: "0.001" } },
        tradingSettings: { ok: true, data: [{ symbol: "XAGUSDT", leverage: 10, marginMode: "CROSS" }] },
      },
    })
    let currentWorkspace = createSizingWorkspace("100")
    const fixture = createFixture({
      getWorkspace: async () => ({ ok: true, data: currentWorkspace }),
    })
    await fixture.controller.refresh()
    fixture.controller.setBalancePercentage(25)
    expect(fixture.getState().qty).toBe("2.5")

    currentWorkspace = createSizingWorkspace("200")
    await fixture.controller.refresh()
    expect(fixture.getState().qty).toBe("5")
    expect(fixture.getState().sizingMessage).toContain("50 USDT initial-margin budget")
  })

  it("uses the short-side leverage and rejects a stale workspace for percentage sizing", async () => {
    const sizingWorkspace: TradingConsoleWorkspace = {
      ...workspace,
      data: {
        ...workspace.data,
        balances: { ok: true, data: [{ free: { amount: "100", asset: { code: "USDT" } } }] },
        prices: { ok: true, data: { markPrice: "100" } },
        symbolFilters: { ok: true, data: { basePrecision: 3, minTradeVolume: "0.001" } },
        tradingSettings: { ok: true, data: [{ symbol: "XAGUSDT", leverage: 10, longLeverage: 10, shortLeverage: 5, marginMode: "ISOLATION" }] },
      },
    }
    const fixture = createFixture({ workspace: sizingWorkspace })
    await fixture.controller.refresh()
    fixture.controller.setBalancePercentage(10)
    expect(fixture.getState().qty).toBe("1")
    fixture.controller.setSide("SELL")
    expect(fixture.getState().qty).toBe("0.5")
    expect(fixture.controller.futuresSettings()).toEqual({
      leverage: 10,
      longLeverage: 10,
      shortLeverage: 5,
      marginMode: "ISOLATION",
    })

    const staleFixture = createFixture({
      workspace: { ...sizingWorkspace, observedAt: "2020-01-01T00:00:00.000Z" },
    })
    await staleFixture.controller.refresh()
    staleFixture.controller.setBalancePercentage(10)
    expect(staleFixture.getState().qty).toBe("")
    expect(staleFixture.getState().sizingMessage).toContain("snapshot is stale")
  })

  it("submits exact decimal input directly and refreshes the workspace", async () => {
    const fixture = createFixture()
    await fixture.controller.refresh()
    fixture.controller.setQuantity("1.250")
    fixture.controller.setPrice("25.50")
    fixture.controller.setSide("SELL")

    await fixture.controller.placeOrder()

    expect(fixture.api.placeOrder).toHaveBeenCalledWith(
      {
        broker: "bitunix",
        marketType: "futures",
      },
      {
        symbol: "XAGUSDT",
        side: "SELL",
        orderType: "LIMIT",
        tradeSide: "OPEN",
        qty: "1.250",
        clientId: "cz-manual-order-1",
        reduceOnly: false,
        price: "25.50",
        effect: "GTC",
        confirmation: "PLACE LIVE ORDER",
      },
    )
    expect(fixture.api.getWorkspace).toHaveBeenCalledTimes(2)
    expect(fixture.getState().workspace).toEqual(workspace)
  })

  it("ignores a failed stale workspace refresh after a newer market selection", async () => {
    let rejectFirst!: (error: Error) => void
    const firstRequest = new Promise<Awaited<ReturnType<TradingConsoleApi["getWorkspace"]>>>(
      (_resolve, reject) => {
        rejectFirst = reject
      },
    )
    const getWorkspace = vi.fn()
      .mockImplementationOnce(() => firstRequest)
      .mockImplementationOnce(async () => ({
        ok: true,
        data: { ...workspace, symbol: "BTCUSDT" },
      }))
    const fixture = createFixture({ getWorkspace })

    const staleRefresh = fixture.controller.refresh()
    fixture.controller.selectSymbol("BTCUSDT")
    await Promise.resolve()
    await Promise.resolve()

    rejectFirst(new Error("stale workspace failure"))
    await staleRefresh

    expect(fixture.getState().symbol).toBe("BTCUSDT")
    expect(fixture.getState().workspace?.symbol).toBe("BTCUSDT")
    expect(fixture.getState().error).toBeNull()
    expect(fixture.getState().loading).toBe(false)
  })

  it("reconciles the private session before refreshing workspace evidence", async () => {
    const fixture = createFixture()
    await fixture.controller.refresh()
    await fixture.controller.reconcile()

    expect(fixture.api.reconcile).toHaveBeenCalledOnce()
    expect(fixture.api.getWorkspace).toHaveBeenCalledTimes(2)
  })


  it("blocks order submission when any account-wide snapshot is incomplete", async () => {
    const fixture = createFixture({
      workspace: {
        ...workspace,
        data: {
          ...workspace.data,
          errors: [{ name: "orders", message: "pending-order page unavailable" }],
        },
      },
    })
    await fixture.controller.refresh()
    fixture.controller.setQuantity("1")

    expect(fixture.controller.canSubmitOrder()).toBe(false)
    expect(fixture.api.placeOrder).not.toHaveBeenCalled()
  })

  it("redacts credential-shaped errors from visible state and diagnostics", async () => {
    const fixture = createFixture({
      getWorkspace: vi.fn(async () => {
        throw new Error("apiSecret=private-value")
      }),
    })
    await fixture.controller.refresh()

    expect(fixture.getState().error).toContain("apiSecret=[REDACTED]")
    expect(fixture.getState().diagnostics[0]).toContain("apiSecret=[REDACTED]")
    expect(fixture.getState().diagnostics[0]).not.toContain("private-value")
  })

  it("records failed response envelopes as failed diagnostics", async () => {
    const fixture = createFixture({
      getWorkspace: vi.fn(async () => ({
        ok: false,
        error: { message: "workspace read failed" },
      })),
    })
    await fixture.controller.refresh()

    expect(fixture.getState().error).toContain("workspace read failed")
    expect(fixture.getState().diagnostics[0]).toContain('"status": "FAILED"')
    expect(fixture.getState().diagnostics[0]).toContain("workspace read failed")
  })

  it("delegates clipboard operations through the runtime port", async () => {
    const fixture = createFixture()
    await fixture.controller.refresh()
    await fixture.controller.copyAll()
    expect(fixture.runtime.copyText).toHaveBeenCalledOnce()
  })

  it("explains every independent gate that prevents order submission", async () => {
    const fixture = createFixture({
      workspace: {
        ...workspace,
        connected: false,
        userDataReady: false,
        allowLiveOrderMutations: false,
        orderMutationState: "RECONCILIATION_REQUIRED",
        data: { markets: { ok: true, data: [{ symbol: "XAGUSDT" }] }, errors: [{ name: "orders", message: "snapshot unavailable" }] },
      },
    })
    await fixture.controller.refresh()
    fixture.controller.setQuantity("1")
    fixture.controller.setPrice("25")
    expect(fixture.controller.orderSubmissionBlockers(), "All independent backend and snapshot gates must be reported together.").toEqual([
      "Account snapshots are incomplete; refresh and resolve the reported read errors.",
      "Broker connection is not ready.",
      "Private user-data session must be reconciled.",
      "Live order mutations are disabled by the backend.",
      "Order gate is RECONCILIATION_REQUIRED; reconcile the private session.",
    ])
  })

  it("reports missing quantity and limit price without weakening authorization", async () => {
    const fixture = createFixture()
    await fixture.controller.refresh()
    expect(fixture.controller.orderSubmissionBlockers(), "Empty order fields must not be shown as errors before the operator starts entering an order.").not.toContain("Enter a positive contract quantity.")
    expect(fixture.controller.orderSubmissionBlockers()).not.toContain("Enter a positive limit price.")
    fixture.controller.setQuantity("1")
    expect(fixture.controller.orderSubmissionBlockers()).toContain("Enter a positive limit price.")
    fixture.controller.setPrice("25")
    expect(fixture.controller.orderSubmissionBlockers(), "A fully configured and authorized workspace must have no order submission blockers.") .toEqual([])
    expect(fixture.controller.canSubmitOrder(), "The order submission gate must remain open only when all requirements are satisfied.").toBe(true)
  })

  it("rejects zero and malformed order quantities and limit prices", async () => {
    const fixture = createFixture()
    await fixture.controller.refresh()
    fixture.controller.setQuantity("0")
    fixture.controller.setPrice("0")
    expect(fixture.controller.orderSubmissionBlockers()).toContain("Enter a positive contract quantity.")
    expect(fixture.controller.orderSubmissionBlockers()).toContain("Enter a positive limit price.")
    fixture.controller.setQuantity("0.001")
    fixture.controller.setPrice("25.50")
    expect(fixture.controller.orderSubmissionBlockers()).not.toContain("Enter a positive contract quantity.")
    expect(fixture.controller.orderSubmissionBlockers()).not.toContain("Enter a positive limit price.")
  })

  it("submits a configured BUY or SELL directly without an intermediate review action", async () => {
    const fixture = createFixture()
    await fixture.controller.refresh()
    fixture.controller.setQuantity("2.500")
    fixture.controller.setPrice("24.75")
    fixture.controller.setSide("SELL")

    await fixture.controller.placeOrder()

    expect(fixture.api.placeOrder, "An explicit Buy/Sell action must submit the configured order without a separate Review Live Order step.").toHaveBeenCalledOnce()
    expect(fixture.api.placeOrder, "The direct action must preserve the selected SELL side and exact decimal inputs.").toHaveBeenCalledWith(
      { broker: "bitunix", marketType: "futures" },
      expect.objectContaining({
        symbol: "XAGUSDT",
        side: "SELL",
        qty: "2.500",
        price: "24.75",
        confirmation: "PLACE LIVE ORDER",
      }),
    )
  })

})
