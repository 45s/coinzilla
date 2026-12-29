import { Injectable, computed, inject, signal } from "@angular/core"

import {
  createInitialTradingConsoleState,
  createTradingConsoleController,
  type FuturesTradingSettingsView,
  type TradingBroker,
  type TradingConsoleState,
  type TradingMarketType,
  type TradingOrderSide,
  type TradingOrderType,
} from "../application/trading-console-controller"
import { BitunixFuturesTradingCapability } from "./bitunix-futures-trading-capability"
import { TradingConsoleHttpApi } from "./trading-console-http-api"
import { TradingConsoleRuntimeAdapter } from "./trading-console-runtime"

@Injectable({ providedIn: "root" })
export class TradingConsoleFacade {
  private readonly api = inject(TradingConsoleHttpApi)
  private readonly runtime = inject(TradingConsoleRuntimeAdapter)
  private readonly capabilities = inject(BitunixFuturesTradingCapability)
  private readonly state = signal<TradingConsoleState>(
    createInitialTradingConsoleState(this.capabilities.getDefaultSelection()),
  )
  private readonly controller = createTradingConsoleController({
    api: this.api,
    capabilities: this.capabilities,
    runtime: this.runtime,
    onStateChange: (state) => this.state.set(state),
  })

  readonly broker = computed(() => this.state().broker)
  readonly marketType = computed(() => this.state().marketType)
  readonly supportedSelection = computed(() => {
    this.state()
    return this.controller.supportedSelection()
  })
  readonly supportsBalanceSizing = computed(() => {
    this.state()
    return this.controller.supportsBalanceSizing()
  })
  readonly workspace = computed(() => this.state().workspace)
  readonly symbol = computed(() => this.state().symbol || "Select a market")
  readonly availableSymbols = computed(() => {
    this.state()
    return this.controller.availableSymbols()
  })
  readonly loading = computed(() => this.state().loading)
  readonly submitting = computed(() => this.state().submitting)
  readonly reconciling = computed(() => this.state().reconciling)
  readonly error = computed(() => this.state().error)
  readonly side = computed(() => this.state().side)
  readonly orderType = computed(() => this.state().orderType)
  readonly qty = computed(() => this.state().qty)
  readonly price = computed(() => this.state().price)
  readonly effect = computed(() => this.state().effect)
  readonly diagnostics = computed(() => this.state().diagnostics)
  readonly sizingMessage = computed(() => this.state().sizingMessage)
  readonly futuresSettings = computed<FuturesTradingSettingsView | null>(() => {
    this.state()
    return this.controller.futuresSettings()
  })
  readonly canSubmitOrder = computed(() => {
    this.state()
    return this.controller.canSubmitOrder()
  })
  readonly orderSubmissionBlockers = computed(() => {
    this.state()
    return this.controller.orderSubmissionBlockers()
  })

  selectBroker(value: TradingBroker): void {
    this.controller.selectBroker(value)
  }

  selectMarketType(value: TradingMarketType): void {
    this.controller.selectMarketType(value)
  }

  selectSymbol(value: string): void {
    this.controller.selectSymbol(value)
  }

  setSide(value: TradingOrderSide): void {
    this.controller.setSide(value)
  }

  setOrderType(value: TradingOrderType): void {
    this.controller.setOrderType(value)
  }

  setBalancePercentage(value: number): void {
    this.controller.setBalancePercentage(value)
  }

  setQuantity(value: string): void {
    this.controller.setQuantity(value)
  }

  setPrice(value: string): void {
    this.controller.setPrice(value)
  }

  setEffect(value: string): void {
    this.controller.setEffect(value)
  }

  start(): Promise<void> {
    return this.controller.refresh()
  }

  refresh(): Promise<void> {
    return this.controller.refresh()
  }

  reconcile(): Promise<void> {
    return this.controller.reconcile()
  }

  placeOrder(): Promise<void> {
    return this.controller.placeOrder()
  }

  json(value: unknown): string {
    return this.controller.json(value)
  }

  copyAll(): Promise<void> {
    return this.controller.copyAll()
  }

  copy(entry: string): Promise<void> {
    return this.controller.copy(entry)
  }
}
