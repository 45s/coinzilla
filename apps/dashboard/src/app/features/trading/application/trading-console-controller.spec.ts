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
  observedAt: "2026-12-18T00:00:00.000Z",
  data: { markets: { ok: true, data: [{ symbol: "XAGUSDT" }] } },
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
      ? { symbol: "XAGUSDT", tradeSide: "OPEN", reduceOnly: false }
      : null,
  }
  let state: TradingConsoleState = createInitialTradingConsoleState(
    capabilities.getDefaultSelection(),
  )
  const api: TradingConsoleApi = {
    getWorkspace: input.getWorkspace
      ?? vi.fn(async () => ({ ok: true, data: input.workspace ?? workspace })),
    reconcile: vi.fn(async () => ({ ok: true, data: { reconciled: true } })),
    placeOrder: vi.fn(async () => ({
      ok: true,
      data: { orderId: "manual-1" },
      orderOutcome: "ACCEPTED",
    })),
  }
  let time = 100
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

  it("requires a connected reconciled LIVE workspace before reviewing or placing an order", async () => {
    const fixture = createFixture({
      workspace: {
        ...workspace,
        connected: false,
      },
    })
    await fixture.controller.refresh()
    fixture.controller.setQuantity("1.250")
    fixture.controller.reviewOrder()
    await fixture.controller.placeOrder()

    expect(fixture.controller.canReviewOrder()).toBe(false)
    expect(fixture.getState().confirm).toBe(false)
    expect(fixture.api.placeOrder).not.toHaveBeenCalled()
  })

  it("submits exact decimal input only after review and refreshes the workspace", async () => {
    const fixture = createFixture()
    await fixture.controller.refresh()
    fixture.controller.setQuantity("1.250")
    fixture.controller.setPrice("25.50")
    fixture.controller.setSide("SELL")
    fixture.controller.reviewOrder()

    expect(fixture.getState().confirm).toBe(true)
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
    expect(fixture.getState().confirm).toBe(false)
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


  it("blocks order review when any account-wide snapshot is incomplete", async () => {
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
    fixture.controller.reviewOrder()

    expect(fixture.controller.canReviewOrder()).toBe(false)
    expect(fixture.getState().confirm).toBe(false)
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

  it("explains every independent gate that prevents order review", async () => {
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
    expect(fixture.controller.orderReviewBlockers(), "All independent backend and snapshot gates must be reported together.").toEqual([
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
    expect(fixture.controller.orderReviewBlockers(), "Missing required order inputs must be explained before review.").toEqual([
      "Enter a positive contract quantity.",
      "Enter a positive limit price.",
    ])
    fixture.controller.setQuantity("1")
    fixture.controller.setPrice("25")
    expect(fixture.controller.orderReviewBlockers(), "A fully configured and authorized workspace must have no review blockers.") .toEqual([])
    expect(fixture.controller.canReviewOrder(), "The existing review gate must remain open only when all requirements are satisfied.").toBe(true)
  })

rt { describe, expect, it, vi } from "vitest"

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
  observedAt: "2026-12-18T00:00:00.000Z",
  data: { markets: { ok: true, data: [{ symbol: "XAGUSDT" }] } },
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
      ? { symbol: "XAGUSDT", tradeSide: "OPEN", reduceOnly: false }
      : null,
  }
  let state: TradingConsoleState = createInitialTradingConsoleState(
    capabilities.getDefaultSelection(),
  )
  const api: TradingConsoleApi = {
    getWorkspace: input.getWorkspace
      ?? vi.fn(async () => ({ ok: true, data: input.workspace ?? workspace })),
    reconcile: vi.fn(async () => ({ ok: true, data: { reconciled: true } })),
    placeOrder: vi.fn(async () => ({
      ok: true,
      data: { orderId: "manual-1" },
      orderOutcome: "ACCEPTED",
    })),
  }
  let time = 100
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

  it("requires a connected reconciled LIVE workspace before reviewing or placing an order", async () => {
    const fixture = createFixture({
      workspace: {
        ...workspace,
        connected: false,
      },
    })
    await fixture.controller.refresh()
    fixture.controller.setQuantity("1.250")
    fixture.controller.reviewOrder()
    await fixture.controller.placeOrder()

    expect(fixture.controller.canReviewOrder()).toBe(false)
    expect(fixture.getState().confirm).toBe(false)
    expect(fixture.api.placeOrder).not.toHaveBeenCalled()
  })

  it("submits exact decimal input only after review and refreshes the workspace", async () => {
    const fixture = createFixture()
    await fixture.controller.refresh()
    fixture.controller.setQuantity("1.250")
    fixture.controller.setPrice("25.50")
    fixture.controller.setSide("SELL")
    fixture.controller.reviewOrder()

    expect(fixture.getState().confirm).toBe(true)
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
    expect(fixture.getState().confirm).toBe(false)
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


  it("blocks order review when any account-wide snapshot is incomplete", async () => {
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
    fixture.controller.reviewOrder()

    expect(fixture.controller.canReviewOrder()).toBe(false)
    expect(fixture.getState().confirm).toBe(false)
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

  it("explains every independent gate that prevents order review", async () => {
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
    expect(fixture.controller.orderReviewBlockers(), "All independent backend and snapshot gates must be reported together.").toEqual([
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
    expect(fixture.controller.orderReviewBlockers(), "Missing required order inputs must be explained before review.").toEqual([
      "Enter a positive contract quantity.",
      "Enter a positive limit price.",
    ])
    fixture.controller.setQuantity("1")
    fixture.controller.setPrice("25")
    expect(fixture.controller.orderReviewBlockers(), "A fully configured and authorized workspace must have no review blockers.") .toEqual([])
    expect(fixture.controller.canReviewOrder(), "The existing review gate must remain open only when all requirements are satisfied.").toBe(true)
  })

  it("rejects a market symbol that is not present in the verified catalog", async () => {
    const fixture = createFixture()
    await fixture.controller.refresh()
    fixture.controller.selectSymbol("NOTLISTEDUSDT")
    expect(fixture.getState().symbol, "Unlisted free text must never become the active market.").toBe("XAGUSDT")
    expect(fixture.api.getWorkspace, "Rejecting an unlisted symbol must not dispatch a workspace request.").toHaveBeenCalledOnce()
  })
})
