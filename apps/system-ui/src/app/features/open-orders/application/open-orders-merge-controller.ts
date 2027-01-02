import type { MergePreview, MergeSelection } from "../../trading/application/order-merge-controller"

export interface OpenOrdersMergeCandidate {
  readonly brokerOrderId: string | null
  readonly symbol: string
  readonly side: string
  readonly type: string
  readonly status: string
  readonly account: {
    readonly providerType: string
    readonly connected: boolean
    readonly providerInstanceId: string
    readonly accountId: string
    readonly environment: string
  }
}

export interface OpenOrdersMergeApi {
  previewMergeOrders(selection: MergeSelection, sourceOrderIds: readonly string[]): Promise<{
    readonly ok: boolean
    readonly data?: MergePreview
    readonly error?: { readonly message?: string; readonly code?: string }
  }>
  mergeOrders(selection: MergeSelection, sourceOrderIds: readonly string[]): Promise<{
    readonly ok: boolean
    readonly error?: { readonly message?: string; readonly code?: string }
    readonly mutationOutcome?: string
    readonly orderOutcome?: string
  }>
}

export interface OpenOrdersMergeState {
  readonly selectedOrders: readonly OpenOrdersMergeCandidate[]
  readonly preview: MergePreview | null
  readonly error: string | null
  readonly result: string | null
  readonly busy: boolean
  readonly outcomeUnknown: boolean
}

const CONFIRMATION = "MERGE SELECTED ORDERS"
const UNKNOWN_OUTCOME_MESSAGE = "The merge outcome is unknown. Do not retry. Reconcile Binance Open Orders and restart Harvester before another merge."

function orderKey(order: OpenOrdersMergeCandidate): string {
  return [order.account.providerInstanceId, order.account.accountId, order.account.environment, order.symbol, order.brokerOrderId ?? ""].join(":")
}

function sameScope(left: OpenOrdersMergeCandidate, right: OpenOrdersMergeCandidate): boolean {
  return left.account.providerInstanceId === right.account.providerInstanceId
    && left.account.accountId === right.account.accountId
    && left.account.environment === right.account.environment
    && left.symbol === right.symbol
    && left.side === right.side
}

export class OpenOrdersMergeController {
  private selectedOrders: OpenOrdersMergeCandidate[] = []
  private preview: MergePreview | null = null
  private error: string | null = null
  private result: string | null = null
  private busy = false
  private outcomeUnknown = false

  constructor(private readonly api: OpenOrdersMergeApi) {}

  getState(): OpenOrdersMergeState {
    return {
      selectedOrders: [...this.selectedOrders],
      preview: this.preview,
      error: this.error,
      result: this.result,
      busy: this.busy,
      outcomeUnknown: this.outcomeUnknown,
    }
  }

  canSelect(order: OpenOrdersMergeCandidate): boolean {
    return !this.outcomeUnknown
      && order.account.providerType === "binance"
      && order.account.connected === true
      && order.account.providerInstanceId.trim().length > 0
      && order.account.accountId.trim().length > 0
      && ["testnet", "live"].includes(order.account.environment)
      && order.brokerOrderId !== null
      && order.brokerOrderId.trim().length > 0
      && order.type === "LIMIT"
      && ["OPEN", "PARTIALLY_FILLED", "NEW"].includes(order.status)
      && ["BUY", "SELL"].includes(order.side)
      && order.symbol.trim().length > 0
      && order.symbol !== "—"
  }

  isSelected(order: OpenOrdersMergeCandidate): boolean {
    const key = orderKey(order)
    return this.selectedOrders.some(selected => orderKey(selected) === key)
  }

  toggle(order: OpenOrdersMergeCandidate, checked: boolean): void {
    if (this.outcomeUnknown) {
      this.error = UNKNOWN_OUTCOME_MESSAGE
      return
    }
    if (this.busy || !this.canSelect(order)) return
    const key = orderKey(order)
    if (!checked) {
      this.selectedOrders = this.selectedOrders.filter(selected => orderKey(selected) !== key)
      this.resetPreview()
      return
    }
    if (this.isSelected(order)) return
    const first = this.selectedOrders[0]
    if (first && !sameScope(first, order)) {
      this.error = "Select orders from the same Binance account, market and side."
      return
    }
    this.selectedOrders = [...this.selectedOrders, order]
    this.resetPreview()
  }

  clear(): void {
    if (this.busy) return
    this.selectedOrders = []
    this.preview = null
    if (!this.outcomeUnknown) {
      this.error = null
    }
    this.result = null
  }

  async previewMerge(): Promise<void> {
    if (this.busy) return
    if (this.outcomeUnknown) {
      this.error = UNKNOWN_OUTCOME_MESSAGE
      return
    }
    const first = this.selectedOrders[0]
    const sourceOrderIds = this.selectedOrders.map(order => order.brokerOrderId).filter(
      (orderId): orderId is string => orderId !== null,
    )
    if (!first || sourceOrderIds.length < 2) {
      this.error = "Select at least two Binance Spot LIMIT orders."
      return
    }
    this.busy = true
    this.error = null
    this.result = null
    this.preview = null
    try {
      const response = await this.api.previewMergeOrders(this.selection(first), sourceOrderIds)
      if (response.ok !== true || !response.data) {
        if (response.error?.code === "TRADING_CONSOLE_MERGE_RECONCILIATION_REQUIRED") {
          this.outcomeUnknown = true
        }
        this.error = this.outcomeUnknown
          ? UNKNOWN_OUTCOME_MESSAGE
          : response.error?.message ?? "The selected Binance orders cannot be merged."
        return
      }
      this.preview = response.data
    } catch (error) {
      this.error = error instanceof Error ? error.message : "Binance merge preview failed."
    } finally {
      this.busy = false
    }
  }

  async executeMerge(confirmation: string): Promise<void> {
    if (this.busy || !this.preview) return
    if (this.outcomeUnknown) {
      this.error = UNKNOWN_OUTCOME_MESSAGE
      return
    }
    if (confirmation !== CONFIRMATION) {
      this.error = `Type ${CONFIRMATION} to confirm the cancel-and-replace operation.`
      return
    }
    const first = this.selectedOrders[0]
    if (!first) return
    const sourceOrderIds = this.selectedOrders.map(order => order.brokerOrderId).filter(
      (orderId): orderId is string => orderId !== null,
    )
    this.busy = true
    this.error = null
    this.result = null
    try {
      const response = await this.api.mergeOrders(this.selection(first), sourceOrderIds)
      if (response.ok === true) {
        this.selectedOrders = []
        this.preview = null
        this.result = "Merge completed and the replacement order was verified."
      } else if (this.hasUnknownOutcome(response)) {
        this.outcomeUnknown = true
        this.preview = null
        this.error = UNKNOWN_OUTCOME_MESSAGE
      } else {
        this.error = response.error?.message
          ?? "The merge was not confirmed. Review the current Open Orders state before another attempt."
      }
    } catch {
      this.outcomeUnknown = true
      this.preview = null
      this.error = UNKNOWN_OUTCOME_MESSAGE
    } finally {
      this.busy = false
    }
  }

  private hasUnknownOutcome(response: {
    readonly mutationOutcome?: string
    readonly orderOutcome?: string
    readonly error?: { readonly code?: string }
  }): boolean {
    return response.mutationOutcome === "UNKNOWN"
      || response.orderOutcome === "UNKNOWN"
      || response.error?.code === "TRADING_CONSOLE_MERGE_RECONCILIATION_REQUIRED"
      || response.error?.code?.includes("OUTCOME_UNKNOWN") === true
  }

  private selection(order: OpenOrdersMergeCandidate): MergeSelection {
    return {
      broker: "binance",
      marketType: "spot",
      providerInstanceId: order.account.providerInstanceId,
      accountId: order.account.accountId,
      environment: order.account.environment,
      symbol: order.symbol,
    }
  }

  private resetPreview(): void {
    this.preview = null
    this.error = null
    this.result = null
    if (!this.outcomeUnknown) {
      this.error = null
    }
  }
}
