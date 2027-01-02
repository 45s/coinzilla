import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from "@angular/core"
import { filterMarketSymbols, normalizeFavoriteSymbols, toggleFavoriteSymbol } from "./application/trading-market-selector"

import type {
  TradingBroker,
  TradingMarketType,
  TradingOrderSide,
  TradingOrderType,
} from "./application/trading-console-controller"
import { TradingConsoleFacade } from "./infrastructure/trading-console-facade"
import { TradingMarketFavoritesStorage } from "./infrastructure/trading-market-favorites-storage"

@Component({
  selector: "app-trading",
  standalone: true,
  templateUrl: "./page.html",
  styleUrl: "./page.css",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TradingComponent implements OnInit {
  private readonly console = inject(TradingConsoleFacade)
  private readonly favoritesStorage = inject(TradingMarketFavoritesStorage)

  readonly broker = this.console.broker
  readonly marketType = this.console.marketType
  readonly supportedSelection = this.console.supportedSelection
  readonly supportsBalanceSizing = this.console.supportsBalanceSizing
  readonly workspace = this.console.workspace
  readonly symbol = this.console.symbol
  readonly availableSymbols = this.console.availableSymbols
  readonly loading = this.console.loading
  readonly submitting = this.console.submitting
  readonly reconciling = this.console.reconciling
  readonly error = this.console.error
  readonly orderType = this.console.orderType
  readonly qty = this.console.qty
  readonly price = this.console.price
  readonly effect = this.console.effect
  readonly diagnostics = this.console.diagnostics
  readonly sizingMessage = this.console.sizingMessage
  readonly futuresSettings = this.console.futuresSettings
  readonly canSubmitOrder = this.console.canSubmitOrder
  readonly orderSubmissionBlockers = this.console.orderSubmissionBlockers
  readonly mergeableOrders = this.console.mergeableOrders
  readonly mergeState = this.console.mergeState
  readonly copyFeedback = signal<string | null>(null)
  readonly marketQuery = signal("")
  readonly favoritesOnly = signal(false)
  readonly favoriteSymbols = signal(this.readFavorites())
  readonly filteredSymbols = computed(() => {
    const catalog = this.availableSymbols()
    const favoriteSet = new Set(this.favoriteSymbols())
    const visible = this.favoritesOnly() ? catalog.filter((symbol) => favoriteSet.has(symbol.toUpperCase())) : catalog
    return filterMarketSymbols(visible, this.marketQuery())
  })

  private readFavorites(): readonly string[] {
    try {
      return normalizeFavoriteSymbols(JSON.parse(this.favoritesStorage.read() ?? "[]"))
    } catch {
      return []
    }
  }

  setMarketQuery(value: string): void { this.marketQuery.set(value) }

  toggleFavoritesOnly(): void { this.favoritesOnly.update((value) => !value) }

  isFavorite(symbol: string): boolean { return this.favoriteSymbols().includes(symbol.toUpperCase()) }

  toggleFavorite(symbol: string): void {
    const next = toggleFavoriteSymbol(this.favoriteSymbols(), symbol)
    this.favoriteSymbols.set(next)
    this.favoritesStorage.write(JSON.stringify(next))
  }

  ngOnInit(): void {
    void this.console.start()
  }

  selectBroker(value: string): void {
    this.console.selectBroker(value as TradingBroker)
    this.console.selectMarketType(value === "binance" ? "spot" : "futures")
  }

  selectMarketType(value: string): void {
    this.console.selectMarketType(value as TradingMarketType)
  }

  selectSymbol(value: string): void {
    if (this.availableSymbols().includes(value)) {
      this.console.selectSymbol(value)
    }
  }

  setSide(value: TradingOrderSide): void {
    this.console.setSide(value)
  }

  submitOrder(value: TradingOrderSide): Promise<void> {
    this.console.setSide(value)
    return this.console.placeOrder()
  }

  setOrderType(value: string): void {
    this.console.setOrderType(value as TradingOrderType)
  }

  setBalancePercentage(value: number): void {
    this.console.setBalancePercentage(value)
  }

  setQuantity(value: string): void {
    this.console.setQuantity(value)
  }

  setPrice(value: string): void {
    this.console.setPrice(value)
  }

  setEffect(value: string): void {
    this.console.setEffect(value)
  }

  refresh(): Promise<void> {
    return this.console.refresh()
  }

  reconcile(): Promise<void> {
    return this.console.reconcile()
  }

  placeOrder(): Promise<void> {
    return this.console.placeOrder()
  }

  selectMergeOrder(orderId: string, selected: boolean): void {
    this.console.selectMergeOrder(orderId, selected)
  }

  setMergeConfirmation(value: string): void {
    this.console.setMergeConfirmation(value)
  }

  previewMerge(): Promise<void> {
    return this.console.previewMerge()
  }

  mergeSelectedOrders(): Promise<void> {
    return this.console.mergeSelectedOrders()
  }

  clearMergeSelection(): void {
    this.console.clearMergeSelection()
  }

  json(value: unknown): string {
    return this.console.json(value)
  }

  async copyAll(): Promise<void> {
    try {
      await this.console.copyAll()
      this.copyFeedback.set("All diagnostics copied to clipboard.")
    } catch {
      this.copyFeedback.set("Copy failed. Clipboard access is unavailable in this browser context.")
    }
  }

  async copy(entry: string): Promise<void> {
    try {
      await this.console.copy(entry)
      this.copyFeedback.set("Diagnostic copied to clipboard.")
    } catch {
      this.copyFeedback.set("Copy failed. Clipboard access is unavailable in this browser context.")
    }
  }
}
