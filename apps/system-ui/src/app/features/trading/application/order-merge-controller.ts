export interface MergeableOrder {
  readonly brokerOrderId: string
  readonly symbol: string
  readonly side: string
  readonly type: string
  readonly status: string
  readonly remainingQuantity: string
  readonly limitPrice: string
  readonly timeInForce: string
}

export interface MergePreview {
  readonly sourceOrders: readonly MergeableOrder[]
  readonly replacement: {
    readonly symbol: string
    readonly side: string
    readonly quantity: string
    readonly price: string
    readonly timeInForce: string
    readonly sourceOrderIds: readonly string[]
  }
}

export interface MergeEnvelope<T> {
  readonly ok: boolean
  readonly data?: T
  readonly error?: { readonly code?: string; readonly message?: string }
}

export interface MergeSelection {
  readonly broker: string
  readonly marketType: string
  readonly providerInstanceId?: string
  readonly accountId?: string
  readonly environment?: string
  readonly symbol?: string
}

export interface MergeWorkspace {
  readonly provider?: string
  readonly connected: boolean
  readonly userDataReady: boolean
  readonly allowLiveOrderMutations: boolean
  readonly orderMutationState: string
  readonly mergeAvailable?: boolean
  readonly data: Record<string, unknown>
}

export interface OrderMergeApi {
  previewMergeOrders(selection: MergeSelection, sourceOrderIds: readonly string[]): Promise<MergeEnvelope<MergePreview>>
  mergeOrders(selection: MergeSelection, sourceOrderIds: readonly string[]): Promise<MergeEnvelope<unknown>>
}

export interface OrderMergeState {
  readonly selectedOrderIds: readonly string[]
  readonly preview: MergePreview | null
  readonly confirmation: string
  readonly busy: boolean
  readonly result: MergeEnvelope<unknown> | null
  readonly error: string | null
}

export interface OrderMergeController {
  getState(): OrderMergeState
  availableOrders(): readonly MergeableOrder[]
  selectOrder(orderId: string, selected: boolean): void
  setConfirmation(value: string): void
  preview(): Promise<void>
  merge(): Promise<void>
  clear(): void
}

const EMPTY_STATE: OrderMergeState = Object.freeze({
  selectedOrderIds: [],
  preview: null,
  confirmation: "",
  busy: false,
  result: null,
  error: null,
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readMergeableOrders(workspace: MergeWorkspace | null): readonly MergeableOrder[] {
  if (workspace?.mergeAvailable !== true) return []
  const result = workspace.data["mergeableOrders"]
  if (!isRecord(result) || result["ok"] !== true || !Array.isArray(result["data"])) {
    return []
  }
  return result["data"].filter((value): value is MergeableOrder => isRecord(value)
    && typeof value["brokerOrderId"] === "string"
    && typeof value["symbol"] === "string"
    && typeof value["side"] === "string"
    && value["type"] === "LIMIT"
    && typeof value["status"] === "string"
    && ["OPEN", "PARTIALLY_FILLED"].includes(value["status"])
    && typeof value["remainingQuantity"] === "string"
    && typeof value["limitPrice"] === "string"
    && typeof value["timeInForce"] === "string")
}

function messageOf<T>(result: MergeEnvelope<T>, fallback: string): string {
  return result.error?.message ?? fallback
}

export function createOrderMergeController(options: {
  readonly api: OrderMergeApi
  readonly getSelection: () => MergeSelection
  readonly getWorkspace: () => MergeWorkspace | null
  readonly refresh: () => Promise<void>
  readonly onStateChange: (state: OrderMergeState) => void
}): OrderMergeController {
  let state = EMPTY_STATE

  function update(patch: Partial<OrderMergeState>): void {
    state = { ...state, ...patch }
    options.onStateChange(state)
  }

  function availableOrders(): readonly MergeableOrder[] {
    return readMergeableOrders(options.getWorkspace())
  }

  function selectOrder(orderId: string, selected: boolean): void {
    const candidate = availableOrders().find(order => order.brokerOrderId === orderId)
    if (!candidate) return
    if (selected) {
      const firstSelected = availableOrders().find(order =>
        state.selectedOrderIds.includes(order.brokerOrderId))
      if (firstSelected && (firstSelected.symbol !== candidate.symbol || firstSelected.side !== candidate.side)) {
        update({
          error: "Select Binance orders from the same market and side.",
        })
        return
      }
    }
    const next = selected
      ? [...new Set([...state.selectedOrderIds, orderId])]
      : state.selectedOrderIds.filter(id => id !== orderId)
    update({
      selectedOrderIds: next,
      preview: null,
      result: null,
      error: null,
      confirmation: "",
    })
  }

  async function preview(): Promise<void> {
    if (state.busy) return
    if (state.selectedOrderIds.length < 2) {
      update({ error: "Select at least two compatible open LIMIT orders." })
      return
    }
    update({ busy: true, error: null, preview: null, result: null, confirmation: "" })
    try {
      const result = await options.api.previewMergeOrders(
        options.getSelection(),
        [...state.selectedOrderIds],
      )
      if (result.ok !== true || !result.data) {
        update({ error: messageOf(result, "The selected orders cannot be merged.") })
        return
      }
      update({ preview: result.data })
    } catch (error) {
      update({ error: error instanceof Error ? error.message : "Merge preview failed." })
    } finally {
      update({ busy: false })
    }
  }

  async function merge(): Promise<void> {
    if (state.busy || !state.preview) return
    const workspace = options.getWorkspace()
    if (workspace?.mergeAvailable !== true) {
      update({ error: "This broker instance does not expose the complete verified order-merge capability." })
      return
    }
    if (!workspace.connected || !workspace.userDataReady
      || !workspace.allowLiveOrderMutations || workspace.orderMutationState !== "READY") {
      update({ error: "A reconciled private session and authorized order mutations are required." })
      return
    }
    if (state.confirmation !== "MERGE SELECTED ORDERS") {
      update({ error: "Type MERGE SELECTED ORDERS to confirm the cancel-and-replace operation." })
      return
    }
    update({ busy: true, error: null, result: null })
    try {
      const result = await options.api.mergeOrders(
        options.getSelection(),
        [...state.selectedOrderIds],
      )
      update({
        result,
        error: result.ok === true ? null : messageOf(result, "Order merge was not confirmed."),
      })
      await options.refresh()
      if (result.ok === true) {
        update({
          selectedOrderIds: [],
          preview: null,
          confirmation: "",
        })
      }
    } catch (error) {
      update({
        error: error instanceof Error ? error.message : "Order merge outcome is unknown.",
      })
      await options.refresh()
    } finally {
      update({ busy: false })
    }
  }

  function clear(): void {
    if (state.busy) return
    update({
      selectedOrderIds: [],
      preview: null,
      confirmation: "",
      result: null,
      error: null,
    })
  }

  return Object.freeze({
    getState: () => state,
    availableOrders,
    selectOrder,
    setConfirmation: (value: string) => update({ confirmation: value, error: null }),
    preview,
    merge,
    clear,
  })
}
