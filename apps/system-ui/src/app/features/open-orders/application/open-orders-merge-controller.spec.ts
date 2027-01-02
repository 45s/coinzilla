import { describe, expect, it, vi } from "vitest"

import { OpenOrdersMergeController, type OpenOrdersMergeCandidate } from "./open-orders-merge-controller"

const candidate = (id: string, overrides: Partial<OpenOrdersMergeCandidate> = {}): OpenOrdersMergeCandidate => {
  const { account, ...fields } = overrides
  return {
    brokerOrderId: id,
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    status: "PARTIALLY_FILLED",
    ...fields,
    account: {
      providerType: "binance",
      connected: true,
      providerInstanceId: "binance-testnet",
      accountId: "primary",
      environment: "testnet",
      ...account,
    },
  }
}

const preview = {
  sourceOrders: [],
  replacement: {
    symbol: "BTCUSDT",
    side: "BUY",
    quantity: "0.012",
    price: "65000",
    timeInForce: "GTC",
    sourceOrderIds: ["101", "102"],
  },
}

function createApi() {
  return {
    previewMergeOrders: vi.fn().mockResolvedValue({
      ok: true,
      data: preview,
    }),
    mergeOrders: vi.fn().mockResolvedValue({
      ok: true,
    }),
  }
}

describe("OpenOrdersMergeController", () => {
  it("allows only Binance Spot LIMIT orders with broker order IDs", () => {
    const api = createApi()
    const controller = new OpenOrdersMergeController(api)

    expect(controller.canSelect(candidate("101"))).toBe(true)
    expect(controller.canSelect(candidate("102", {
      account: {
        providerType: "bitunix",
        connected: true,
        providerInstanceId: "bitunix",
        accountId: "primary",
        environment: "live",
      },
    }))).toBe(false)
    expect(controller.canSelect(candidate("103", { type: "MARKET" }))).toBe(false)
    expect(controller.canSelect(candidate("104", { brokerOrderId: "" }))).toBe(false)
    expect(controller.canSelect(candidate("105", {
      account: {
        providerType: "binance",
        connected: false,
        providerInstanceId: "binance-testnet",
        accountId: "primary",
        environment: "testnet",
      },
    }))).toBe(false)
    expect(controller.canSelect(candidate("106", { symbol: "—" }))).toBe(false)
  })

  it("keeps selection within one account, environment, symbol and side", () => {
    const controller = new OpenOrdersMergeController(createApi())
    controller.toggle(candidate("101"), true)
    controller.toggle(candidate("102"), true)
    controller.toggle(candidate("103", { side: "SELL" }), true)
    controller.toggle(candidate("104", {
      account: {
        providerType: "binance",
        connected: true,
        providerInstanceId: "binance-live",
        accountId: "primary",
        environment: "live",
      },
    }), true)
    controller.toggle(candidate("101", { symbol: "ETHUSDT" }), true)

    expect(controller.getState().selectedOrders.map(order => order.brokerOrderId)).toEqual(["101", "102"])
    expect(controller.getState().error).toContain("same Binance account")
    expect(controller.isSelected(candidate("101", { symbol: "ETHUSDT" }))).toBe(false)
  })

  it("previews with the selected account identity, symbol and exact broker IDs", async () => {
    const api = createApi()
    const controller = new OpenOrdersMergeController(api)
    controller.toggle(candidate("101"), true)
    controller.toggle(candidate("102"), true)

    await controller.previewMerge()

    expect(api.previewMergeOrders).toHaveBeenCalledWith({
      broker: "binance",
      marketType: "spot",
      providerInstanceId: "binance-testnet",
      accountId: "primary",
      environment: "testnet",
      symbol: "BTCUSDT",
    }, ["101", "102"])
    expect(controller.getState().preview).toEqual(preview)
  })

  it("requires exact typed confirmation and clears selection only after confirmed execution", async () => {
    const api = createApi()
    const controller = new OpenOrdersMergeController(api)
    controller.toggle(candidate("101"), true)
    controller.toggle(candidate("102"), true)
    await controller.previewMerge()

    await controller.executeMerge("merge")
    expect(api.mergeOrders).not.toHaveBeenCalled()
    expect(controller.getState().error).toContain("MERGE SELECTED ORDERS")

    await controller.executeMerge("MERGE SELECTED ORDERS")
    expect(api.mergeOrders).toHaveBeenCalledWith({
      broker: "binance",
      marketType: "spot",
      providerInstanceId: "binance-testnet",
      accountId: "primary",
      environment: "testnet",
      symbol: "BTCUSDT",
    }, ["101", "102"])
    expect(controller.getState().selectedOrders).toEqual([])
    expect(controller.getState().result).toContain("replacement order was verified")
  })

  it("blocks further selection, preview and execution after an unknown mutation outcome", async () => {
    const api = createApi()
    api.mergeOrders.mockResolvedValue({
      ok: false,
      mutationOutcome: "UNKNOWN",
      error: {
        code: "TRADING_CONSOLE_MERGE_REPLACEMENT_OUTCOME_UNKNOWN",
        message: "Replacement outcome is unknown.",
      },
    })
    const controller = new OpenOrdersMergeController(api)
    controller.toggle(candidate("101"), true)
    controller.toggle(candidate("102"), true)
    await controller.previewMerge()
    await controller.executeMerge("MERGE SELECTED ORDERS")

    expect(controller.getState().outcomeUnknown).toBe(true)
    expect(controller.getState().error).toContain("Do not retry")
    expect(controller.canSelect(candidate("103"))).toBe(false)
    await controller.previewMerge()
    controller.toggle(candidate("103"), true)
    await controller.executeMerge("MERGE SELECTED ORDERS")

    expect(api.previewMergeOrders).toHaveBeenCalledTimes(1)
    expect(api.mergeOrders).toHaveBeenCalledTimes(1)
    expect(controller.getState().selectedOrders).toHaveLength(2)
  })

  it("restores the reconciliation lock from a server preview response after page reload", async () => {
    const api = createApi()
    api.previewMergeOrders.mockResolvedValue({
      ok: false,
      error: {
        code: "TRADING_CONSOLE_MERGE_RECONCILIATION_REQUIRED",
        message: "Reconcile and restart Harvester.",
      },
    })
    const controller = new OpenOrdersMergeController(api)
    controller.toggle(candidate("101"), true)
    controller.toggle(candidate("102"), true)
    await controller.previewMerge()

    expect(controller.getState().outcomeUnknown).toBe(true)
    expect(controller.getState().error).toContain("Do not retry")
    expect(controller.canSelect(candidate("103"))).toBe(false)
  })

  it("treats a lost merge response as unknown and prevents a network retry", async () => {
    const api = createApi()
    api.mergeOrders.mockRejectedValue(new Error("connection closed"))
    const controller = new OpenOrdersMergeController(api)
    controller.toggle(candidate("101"), true)
    controller.toggle(candidate("102"), true)
    await controller.previewMerge()
    await controller.executeMerge("MERGE SELECTED ORDERS")
    await controller.executeMerge("MERGE SELECTED ORDERS")

    expect(controller.getState().outcomeUnknown).toBe(true)
    expect(controller.getState().error).toContain("Do not retry")
    expect(api.mergeOrders).toHaveBeenCalledTimes(1)
  })

  it("retains selection and reports unknown execution outcomes", async () => {
    const api = createApi()
    api.mergeOrders.mockResolvedValue({
      ok: false,
      error: {
        code: "TRADING_CONSOLE_MERGE_REPLACEMENT_OUTCOME_UNKNOWN",
        message: "Replacement outcome is unknown.",
      },
    })
    const controller = new OpenOrdersMergeController(api)
    controller.toggle(candidate("101"), true)
    controller.toggle(candidate("102"), true)
    await controller.previewMerge()
    await controller.executeMerge("MERGE SELECTED ORDERS")

    expect(controller.getState().selectedOrders).toHaveLength(2)
    expect(controller.getState().outcomeUnknown).toBe(true)
    expect(controller.getState().error).toContain("Do not retry")
  })
})
