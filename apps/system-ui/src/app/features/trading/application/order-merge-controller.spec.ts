import { describe, expect, it, vi } from "vitest"
import { createOrderMergeController, type MergeableOrder } from "./order-merge-controller"

const orders: readonly MergeableOrder[] = [
  {
    brokerOrderId: "order-1",
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    status: "OPEN",
    remainingQuantity: "1",
    limitPrice: "100",
    timeInForce: "GTC",
  },
  {
    brokerOrderId: "order-2",
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    status: "PARTIALLY_FILLED",
    remainingQuantity: "2",
    limitPrice: "110",
    timeInForce: "GTC",
  },
]

function setup() {
  let workspace = {
    connected: true,
    userDataReady: true,
    allowLiveOrderMutations: true,
    mergeAvailable: true,
    orderMutationState: "READY",
    data: { mergeableOrders: { ok: true, data: orders } },
  }
  const previewMergeOrders = vi.fn(async () => ({
    ok: true as const,
    data: {
      sourceOrders: orders,
      replacement: {
        symbol: "BTCUSDT",
        side: "BUY",
        quantity: "3",
        price: "106.66",
        timeInForce: "GTC",
        sourceOrderIds: ["order-1", "order-2"],
      },
    },
  }))
  const mergeOrders = vi.fn(async () => ({ ok: true as const, data: { orderId: "replacement" } }))
  const refresh = vi.fn(async () => undefined)
  const onStateChange = vi.fn()
  const controller = createOrderMergeController({
    api: { previewMergeOrders, mergeOrders },
    getSelection: () => ({ broker: "binance", marketType: "spot" }),
    getWorkspace: () => workspace,
    refresh,
    onStateChange,
  })
  return {
    controller,
    previewMergeOrders,
    mergeOrders,
    refresh,
    onStateChange,
    setWorkspace(value: typeof workspace) { workspace = value },
  }
}

describe("order merge controller", () => {
  it("selects only normalized open LIMIT orders from the broker snapshot", () => {
    const { controller } = setup()
    controller.selectOrder("order-1", true)
    controller.selectOrder("unknown", true)

    expect(controller.getState().selectedOrderIds).toEqual(["order-1"])
    expect(controller.availableOrders()).toHaveLength(2)
  })

  it("prevents selecting BUY and SELL orders into one replacement", () => {
    const { controller, setWorkspace } = setup()
    const sellOrder: MergeableOrder = {
      brokerOrderId: "order-sell",
      symbol: "BTCUSDT",
      side: "SELL",
      type: "LIMIT",
      status: "OPEN",
      remainingQuantity: "1",
      limitPrice: "120",
      timeInForce: "GTC",
    }
    setWorkspace({
      connected: true,
      userDataReady: true,
      allowLiveOrderMutations: true,
      mergeAvailable: true,
      orderMutationState: "READY",
      data: { mergeableOrders: { ok: true, data: [...orders, sellOrder] } },
    })

    controller.selectOrder("order-1", true)
    controller.selectOrder("order-sell", true)

    expect(controller.getState().selectedOrderIds).toEqual(["order-1"])
    expect(controller.getState().error).toContain("same market and side")
  })

  it("requests a server-authoritative preview for selected order IDs", async () => {
    const { controller, previewMergeOrders } = setup()
    controller.selectOrder("order-1", true)
    controller.selectOrder("order-2", true)
    await controller.preview()

    expect(previewMergeOrders).toHaveBeenCalledWith(
      { broker: "binance", marketType: "spot" },
      ["order-1", "order-2"],
    )
    expect(controller.getState().preview?.replacement.quantity).toBe("3")
  })

  it("does not call the merge endpoint without explicit typed confirmation", async () => {
    const { controller, mergeOrders } = setup()
    controller.selectOrder("order-1", true)
    controller.selectOrder("order-2", true)
    await controller.preview()
    await controller.merge()

    expect(mergeOrders).not.toHaveBeenCalled()
    expect(controller.getState().error).toContain("Type MERGE SELECTED ORDERS")
  })

  it("requires reconciled and authorized workspace before mutation", async () => {
    const state = setup()
    state.controller.selectOrder("order-1", true)
    state.controller.selectOrder("order-2", true)
    await state.controller.preview()
    state.setWorkspace({
      connected: true,
      userDataReady: false,
      allowLiveOrderMutations: true,
      orderMutationState: "RECONCILIATION_REQUIRED",
      mergeAvailable: true,
      data: { mergeableOrders: { ok: true, data: orders } },
    })
    state.controller.setConfirmation("MERGE SELECTED ORDERS")
    await state.controller.merge()

    expect(state.mergeOrders).not.toHaveBeenCalled()
    expect(state.controller.getState().error).toContain("reconciled private session")
  })

  it("submits the selected IDs after typed confirmation and refreshes the workspace", async () => {
    const state = setup()
    state.controller.selectOrder("order-1", true)
    state.controller.selectOrder("order-2", true)
    await state.controller.preview()
    state.controller.setConfirmation("MERGE SELECTED ORDERS")
    await state.controller.merge()

    expect(state.mergeOrders).toHaveBeenCalledWith(
      { broker: "binance", marketType: "spot" },
      ["order-1", "order-2"],
    )
    expect(state.refresh).toHaveBeenCalledOnce()
    expect(state.controller.getState().selectedOrderIds).toEqual([])
  })

  it("clears preview whenever the selection changes", async () => {
    const { controller } = setup()
    controller.selectOrder("order-1", true)
    controller.selectOrder("order-2", true)
    await controller.preview()
    controller.selectOrder("order-2", false)

    expect(controller.getState().preview).toBeNull()
    expect(controller.getState().selectedOrderIds).toEqual(["order-1"])
  })
})
