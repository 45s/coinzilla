export type TradingBroker = string
export type TradingMarketType = string
export type TradingOrderSide = "BUY" | "SELL"
export type TradingOrderType = "MARKET" | "LIMIT"

export interface TradingConsoleWorkspace {
  readonly provider?: string
  readonly marketType?: string
  readonly symbol?: string
  readonly environment: string
  readonly connected: boolean
  readonly userDataReady: boolean
  readonly allowLiveOrderMutations: boolean
  readonly orderMutationState: string
  readonly data: Record<string, unknown>
  readonly observedAt: string
}

export interface TradingConsoleEnvelope<T> {
  readonly ok: boolean
  readonly data?: T
  readonly error?: { readonly message?: string }
  readonly errors?: readonly unknown[]
  readonly orderOutcome?: string
}

export interface TradingConsoleOrderPayload {
  readonly symbol: string
  readonly side: TradingOrderSide
  readonly orderType: TradingOrderType
  readonly tradeSide: string
  readonly qty: string
  readonly clientId: string
  readonly reduceOnly: boolean
  readonly price?: string
  readonly effect?: string
  readonly confirmation: string
}

export interface TradingConsoleSelection {
  readonly broker: TradingBroker
  readonly marketType: TradingMarketType
}

export interface TradingConsoleCapability {
  readonly symbol?: string
  readonly tradeSide: string
  readonly reduceOnly: boolean
}

export interface TradingConsoleCapabilities {
  getDefaultSelection(): TradingConsoleSelection
  get(selection: TradingConsoleSelection): TradingConsoleCapability | null
}

export interface TradingConsoleApi {
  getWorkspace(selection: TradingConsoleSelection, symbol?: string): Promise<TradingConsoleEnvelope<TradingConsoleWorkspace>>
  reconcile(selection: TradingConsoleSelection, symbol?: string): Promise<TradingConsoleEnvelope<unknown>>
  placeOrder(
    selection: TradingConsoleSelection,
    payload: TradingConsoleOrderPayload,
  ): Promise<TradingConsoleEnvelope<unknown>>
}

export interface TradingConsoleRuntime {
  now(): number
  timestamp(): string
  createId(): string
  copyText(text: string): Promise<void>
}

export interface TradingConsoleState {
  readonly broker: TradingBroker
  readonly marketType: TradingMarketType
  readonly symbol: string
  readonly workspace: TradingConsoleWorkspace | null
  readonly loading: boolean
  readonly submitting: boolean
  readonly reconciling: boolean
  readonly error: string | null
  readonly confirm: boolean
  readonly side: TradingOrderSide
  readonly orderType: TradingOrderType
  readonly qty: string
  readonly price: string
  readonly effect: string
  readonly availableSymbols: readonly string[]
  readonly diagnostics: readonly string[]
}

export interface TradingConsoleControllerOptions {
  readonly api: TradingConsoleApi
  readonly capabilities: TradingConsoleCapabilities
  readonly runtime: TradingConsoleRuntime
  readonly onStateChange: (state: TradingConsoleState) => void
}

export interface TradingConsoleController {
  getState(): TradingConsoleState
  supportedSelection(): boolean
  canReviewOrder(): boolean
  orderReviewBlockers(): readonly string[]
  selectBroker(value: TradingBroker): void
  selectMarketType(value: TradingMarketType): void
  selectSymbol(value: string): void
  availableSymbols(): readonly string[]
  setSide(value: TradingOrderSide): void
  setOrderType(value: TradingOrderType): void
  setQuantity(value: string): void
  setPrice(value: string): void
  setEffect(value: string): void
  reviewOrder(): void
  cancelOrder(): void
  refresh(): Promise<void>
  reconcile(): Promise<void>
  placeOrder(): Promise<void>
  json(value: unknown): string
  copyAll(): Promise<void>
  copy(entry: string): Promise<void>
}

interface StateManager {
  getState(): TradingConsoleState
  update(patch: Partial<TradingConsoleState>): void
}

type RecordAction = <T>(
  operation: string,
  request: unknown,
  action: () => Promise<T>,
) => Promise<T>

export function createInitialTradingConsoleState(
  selection: TradingConsoleSelection,
): TradingConsoleState {
  return {
    broker: selection.broker,
    marketType: selection.marketType,
    symbol: "",
    workspace: null,
    loading: false,
    submitting: false,
    reconciling: false,
    error: null,
    confirm: false,
    side: "BUY",
    orderType: "LIMIT",
    qty: "",
    price: "",
    effect: "GTC",
    availableSymbols: [],
    diagnostics: [],
  }
}

function createStateManager(
  onStateChange: (state: TradingConsoleState) => void,
  defaultSelection: TradingConsoleSelection,
): StateManager {
  let state = createInitialTradingConsoleState(defaultSelection)
  function update(patch: Partial<TradingConsoleState>): void {
    state = { ...state, ...patch }
    onStateChange(state)
  }
  return {
    getState: () => state,
    update,
  }
}

function isSupportedSelection(
  state: TradingConsoleState,
  capabilities: TradingConsoleCapabilities,
): boolean {
  return capabilities.get({
    broker: state.broker,
    marketType: state.marketType,
  }) !== null
}

function readAvailableSymbols(workspace: TradingConsoleWorkspace): readonly string[] {
  const markets = workspace.data["markets"]
  if (typeof markets !== "object" || markets === null || !("ok" in markets)
    || markets.ok !== true || !("data" in markets) || !Array.isArray(markets.data)) {
    return []
  }
  return markets.data.flatMap((market) =>
    typeof market === "object" && market !== null && "symbol" in market
      && typeof market.symbol === "string"
      ? [market.symbol]
      : [],
  )
}

function hasWorkspaceReadErrors(workspace: TradingConsoleWorkspace | null): boolean {
  const errors = workspace?.data["errors"]
  return Array.isArray(errors) && errors.length > 0
}

function orderReviewBlockers(state: TradingConsoleState, capabilities: TradingConsoleCapabilities): readonly string[] {
  const blockers: string[] = []
  if (!isSupportedSelection(state, capabilities)) return ["This broker and market type are not supported for manual orders."]
  const workspace = state.workspace
  if (!workspace) blockers.push(state.error ? "Workspace unavailable: " + state.error : "Load the broker workspace before reviewing an order.")
  else {
    if (hasWorkspaceReadErrors(workspace)) blockers.push("Account snapshots are incomplete; refresh and resolve the reported read errors.")
    if (!workspace.connected) blockers.push("Broker connection is not ready.")
    if (!workspace.userDataReady) blockers.push("Private user-data session must be reconciled.")
    if (!workspace.allowLiveOrderMutations) blockers.push("Live order mutations are disabled by the backend.")
    if (workspace.orderMutationState !== "READY") blockers.push("Order gate is " + workspace.orderMutationState + "; reconcile the private session.")
  }
  if (!state.symbol.trim() || !state.availableSymbols.includes(state.symbol)) blockers.push("Select a market from the verified live exchange catalog.")
  if (!state.qty.trim()) blockers.push("Enter a positive contract quantity.")
  if (state.orderType === "LIMIT" && !state.price.trim()) blockers.push("Enter a positive limit price.")
  return blockers
}

function canReviewOrder(state: TradingConsoleState, capabilities: TradingConsoleCapabilities): boolean {
  return orderReviewBlockers(state, capabilities).length === 0
}

function redact(value: unknown): unknown {
  const serialized = JSON.stringify(value, (key, nested) =>
    /api.?key|api.?secret|signature|secret|authorization|token/i.test(key)
      ? "[REDACTED]"
      : nested,
  )
  return serialized === undefined ? null : JSON.parse(serialized)
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(
    /(api[_-]?key|api[_-]?secret|signature|secret)\s*[:=]\s*[^\s,;]+/gi,
    "$1=[REDACTED]",
  )
}

function responseError<T>(response: TradingConsoleEnvelope<T>, fallback: string): string {
  const firstError = response.errors?.[0]
  if (firstError && typeof firstError === "object" && "message" in firstError) {
    const message = firstError.message
    if (typeof message === "string") {
      return message
    }
  }
  return response.error?.message ?? fallback
}

function isFailedResponse(response: unknown): boolean {
  return typeof response === "object"
    && response !== null
    && "ok" in response
    && response.ok === false
}

function createRecorder({
  runtime,
  stateManager,
}: {
  runtime: TradingConsoleRuntime
  stateManager: StateManager
}): RecordAction {
  return async function record<T>(
    operation: string,
    request: unknown,
    action: () => Promise<T>,
  ): Promise<T> {
    const started = runtime.now()
    const entry: Record<string, unknown> = {
      at: runtime.timestamp(),
      operation,
      request: redact(request),
    }
    try {
      const response = await action()
      Object.assign(entry, {
        response: redact(response),
        durationMs: Math.round(runtime.now() - started),
        status: isFailedResponse(response) ? "FAILED" : "SUCCESS",
      })
      return response
    } catch (error) {
      Object.assign(entry, {
        error: errorMessage(error),
        durationMs: Math.round(runtime.now() - started),
        status: "FAILED",
      })
      throw error
    } finally {
      const state = stateManager.getState()
      stateManager.update({
        diagnostics: [JSON.stringify(entry, null, 2), ...state.diagnostics].slice(0, 30),
      })
    }
  }
}

function createWorkspaceRefresh({
  api,
  capabilities,
  stateManager,
  record,
}: {
  api: TradingConsoleApi
  capabilities: TradingConsoleCapabilities
  stateManager: StateManager
  record: RecordAction
}): () => Promise<void> {
  let latestRefreshId = 0
  return async function refresh(): Promise<void> {
    if (!isSupportedSelection(stateManager.getState(), capabilities)) {
      return
    }
    const refreshId = ++latestRefreshId
    stateManager.update({ loading: true, error: null })
    const state = stateManager.getState()
    try {
      const selection = {
        broker: state.broker,
        marketType: state.marketType,
      }
      const result = await record(
        "GET workspace",
        selection,
        () => state.symbol
          ? api.getWorkspace(selection, state.symbol)
          : api.getWorkspace(selection),
      )
      if (!result.ok || !result.data) {
        throw new Error(responseError(result, "Workspace unavailable"))
      }
      const currentState = stateManager.getState()
      if (
        refreshId !== latestRefreshId
        || currentState.broker !== selection.broker
        || currentState.marketType !== selection.marketType
        || currentState.symbol !== state.symbol
      ) {
        return
      }
      stateManager.update({
        workspace: result.data,
        symbol: state.symbol || result.data.symbol || "",
        availableSymbols: readAvailableSymbols(result.data),
      })
    } catch (error) {
      const currentState = stateManager.getState()
      if (
        refreshId !== latestRefreshId
        || currentState.broker !== state.broker
        || currentState.marketType !== state.marketType
        || currentState.symbol !== state.symbol
      ) {
        return
      }
      stateManager.update({
        workspace: null,
        confirm: false,
        error: errorMessage(error),
      })
    } finally {
      if (refreshId === latestRefreshId) {
        stateManager.update({ loading: false })
      }
    }
  }
}

function createPrivateSessionReconciler({
  api,
  capabilities,
  stateManager,
  record,
  refresh,
}: {
  api: TradingConsoleApi
  capabilities: TradingConsoleCapabilities
  stateManager: StateManager
  record: RecordAction
  refresh: () => Promise<void>
}): () => Promise<void> {
  return async function reconcile(): Promise<void> {
    const state = stateManager.getState()
    if (
      !isSupportedSelection(state, capabilities)
      || !state.workspace?.connected
      || state.reconciling
    ) {
      return
    }
    stateManager.update({ reconciling: true, error: null })
    try {
      const selection = {
        broker: state.broker,
        marketType: state.marketType,
      }
      const result = await record(
        "POST reconcile private account",
        selection,
        () => api.reconcile(selection, state.symbol),
      )
      if (!result.ok) {
        throw new Error(responseError(result, "Private account reconciliation failed"))
      }
      await refresh()
    } catch (error) {
      stateManager.update({
        workspace: null,
        confirm: false,
        error: errorMessage(error),
      })
    } finally {
      stateManager.update({ reconciling: false })
    }
  }
}

function createOrderPayload(
  state: TradingConsoleState,
  runtime: TradingConsoleRuntime,
  capability: TradingConsoleCapability,
): TradingConsoleOrderPayload {
  return {
    symbol: state.symbol,
    side: state.side,
    orderType: state.orderType,
    tradeSide: capability.tradeSide,
    qty: state.qty,
    clientId: runtime.createId(),
    reduceOnly: capability.reduceOnly,
    ...(state.orderType === "LIMIT"
      ? {
        price: state.price,
        effect: state.effect,
      }
      : {}),
    confirmation: "PLACE LIVE ORDER",
  }
}

function createOrderSubmitter({
  api,
  capabilities,
  runtime,
  stateManager,
  record,
  refresh,
}: {
  api: TradingConsoleApi
  capabilities: TradingConsoleCapabilities
  runtime: TradingConsoleRuntime
  stateManager: StateManager
  record: RecordAction
  refresh: () => Promise<void>
}): () => Promise<void> {
  return async function placeOrder(): Promise<void> {
    const state = stateManager.getState()
    const selection = {
      broker: state.broker,
      marketType: state.marketType,
    }
    const capability = capabilities.get(selection)
    if (
      !state.confirm
      || state.submitting
      || !capability
      || !canReviewOrder(state, capabilities)
    ) {
      return
    }
    stateManager.update({ submitting: true, error: null })
    const payload = createOrderPayload(state, runtime, capability)
    try {
      const result = await record(
        "POST place futures order",
        { selection, payload },
        () => api.placeOrder(selection, payload),
      )
      if (!result.ok) {
        throw new Error(responseError(
          result,
          "Order outcome: " + (result.orderOutcome ?? "unknown"),
        ))
      }
      stateManager.update({ confirm: false })
      await refresh()
    } catch (error) {
      const message = errorMessage(error)
      stateManager.update({ confirm: false })
      await refresh()
      stateManager.update({ error: message })
    } finally {
      stateManager.update({ submitting: false })
    }
  }
}

function createSelectionActions({
  stateManager,
  capabilities,
  refresh,
}: {
  stateManager: StateManager
  capabilities: TradingConsoleCapabilities
  refresh: () => Promise<void>
}): {
  selectBroker(value: TradingBroker): void
  selectMarketType(value: TradingMarketType): void
  selectSymbol(value: string): void
} {
  function refreshIfSupported(): void {
    if (isSupportedSelection(stateManager.getState(), capabilities)) {
      void refresh()
    } else {
      stateManager.update({ error: null })
    }
  }
  return {
    selectBroker(value) {
      stateManager.update({ broker: value, symbol: "", workspace: null, availableSymbols: [], confirm: false })
      refreshIfSupported()
    },
    selectMarketType(value) {
      stateManager.update({ marketType: value, symbol: "", workspace: null, availableSymbols: [], confirm: false })
      refreshIfSupported()
    },
    selectSymbol(value) {
      if (!stateManager.getState().availableSymbols.includes(value)) return
      stateManager.update({ symbol: value, workspace: null, confirm: false })
      refreshIfSupported()
    },
  }
}

export function createTradingConsoleController(
  options: TradingConsoleControllerOptions,
): TradingConsoleController {
  const stateManager = createStateManager(
    options.onStateChange,
    options.capabilities.getDefaultSelection(),
  )
  const record = createRecorder({
    runtime: options.runtime,
    stateManager,
  })
  const refresh = createWorkspaceRefresh({
    api: options.api,
    capabilities: options.capabilities,
    stateManager,
    record,
  })
  const reconcile = createPrivateSessionReconciler({
    api: options.api,
    capabilities: options.capabilities,
    stateManager,
    record,
    refresh,
  })
  const placeOrder = createOrderSubmitter({
    api: options.api,
    capabilities: options.capabilities,
    runtime: options.runtime,
    stateManager,
    record,
    refresh,
  })
  const selection = createSelectionActions({
    stateManager,
    capabilities: options.capabilities,
    refresh,
  })
  return Object.freeze({
    getState: stateManager.getState,
    supportedSelection: () => isSupportedSelection(
      stateManager.getState(),
      options.capabilities,
    ),
    canReviewOrder: () => canReviewOrder(
      stateManager.getState(),
      options.capabilities,
    ),
    orderReviewBlockers: () => orderReviewBlockers(stateManager.getState(), options.capabilities),
    ...selection,
    availableSymbols: () => stateManager.getState().availableSymbols,
    setSide: (value: TradingOrderSide) => stateManager.update({ side: value }),
    setOrderType: (value: TradingOrderType) => stateManager.update({ orderType: value }),
    setQuantity: (value: string) => stateManager.update({ qty: value }),
    setPrice: (value: string) => stateManager.update({ price: value }),
    setEffect: (value: string) => stateManager.update({ effect: value }),
    reviewOrder: () => {
      if (canReviewOrder(stateManager.getState(), options.capabilities)) {
        stateManager.update({ confirm: true })
      }
    },
    cancelOrder: () => stateManager.update({ confirm: false }),
    refresh,
    reconcile,
    placeOrder,
    json: (value: unknown) => JSON.stringify(value, null, 2) ?? "No data",
    copyAll: () => options.runtime.copyText(
      stateManager.getState().diagnostics.join("\n\n"),
    ),
    copy: (entry: string) => options.runtime.copyText(entry),
  })
}
