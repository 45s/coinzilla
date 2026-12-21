import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from "@angular/core"

import type {
  TradingBroker,
  TradingMarketType,
  TradingOrderSide,
  TradingOrderType,
} from "./application/trading-console-controller"
import { TradingConsoleFacade } from "./infrastructure/trading-console-facade"

@Component({
  selector: "app-trading",
  standalone: true,
  templateUrl: "./page.html",
  styleUrl: "./page.css",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TradingComponent implements OnInit {
  private readonly console = inject(TradingConsoleFacade)

  readonly broker = this.console.broker
  readonly marketType = this.console.marketType
  readonly supportedSelection = this.console.supportedSelection
  readonly workspace = this.console.workspace
  readonly symbol = this.console.symbol
  readonly availableSymbols = this.console.availableSymbols
  readonly marketQuery = signal("")
  readonly filteredSymbols = computed(() => {
    const query = this.marketQuery().trim().toUpperCase()
    return this.availableSymbols().filter((marketSymbol) => marketSymbol.toUpperCase().includes(query))
  })
  readonly loading = this.console.loading
  readonly submitting = this.console.submitting
  readonly reconciling = this.console.reconciling
  readonly error = this.console.error
  readonly confirm = this.console.confirm
  readonly side = this.console.side
  readonly orderType = this.console.orderType
  readonly qty = this.console.qty
  readonly price = this.console.price
  readonly effect = this.console.effect
  readonly diagnostics = this.console.diagnostics
  readonly canReviewOrder = this.console.canReviewOrder

  ngOnInit(): void {
    void this.console.start()
  }

  selectBroker(value: string): void {
    this.marketQuery.set("")
    this.console.selectBroker(value as TradingBroker)
  }

  selectMarketType(value: string): void {
    this.marketQuery.set("")
    this.console.selectMarketType(value as TradingMarketType)
  }

  setMarketQuery(value: string): void {
    this.marketQuery.set(value)
  }

  selectMarketFromInput(value: string): void {
    const selectedSymbol = this.availableSymbols().find(
      (marketSymbol) => marketSymbol.toUpperCase() === value.trim().toUpperCase(),
    )
    this.marketQuery.set("")
    if (selectedSymbol) {
      this.console.selectSymbol(selectedSymbol)
    }
  }

  setSide(value: TradingOrderSide): void {
    this.console.setSide(value)
  }

  setOrderType(value: string): void {
    this.console.setOrderType(value as TradingOrderType)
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

  reviewOrder(): void {
    this.console.reviewOrder()
  }

  cancelOrder(): void {
    this.console.cancelOrder()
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

  json(value: unknown): string {
    return this.console.json(value)
  }

  copyAll(): void {
    void this.console.copyAll()
  }

  copy(entry: string): void {
    void this.console.copy(entry)
  }
}
