import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnDestroy,
  OnInit,
  signal,
} from '@angular/core';

import { ExchangesApi } from '../exchanges/api';
import { TradingConsoleHttpApi } from '../trading/infrastructure/trading-console-http-api';
import { OpenOrdersMergeController, type OpenOrdersMergeCandidate } from './application/open-orders-merge-controller';
import { buildOpenOrdersViewModel, createOrderDetailsJson, type OpenOrderRow } from './view-model';
type SideFilter = 'all' | 'BUY' | 'SELL';

@Component({
  selector: 'app-open-orders',
  standalone: true,
  templateUrl: './page.html',
  styleUrl: './page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OpenOrdersComponent implements OnInit, OnDestroy {
  private readonly api = inject(ExchangesApi);
  private readonly mergeApi = inject(TradingConsoleHttpApi);
  private readonly mergeController = new OpenOrdersMergeController(this.mergeApi);
  private releaseConnection: (() => void) | null = null;

  readonly searchQuery = signal('');
  readonly providerFilter = signal('all');
  readonly sideFilter = signal<SideFilter>('all');
  readonly statusFilter = signal('all');
  readonly selectedOrder = signal<OpenOrderRow | null>(null);
  readonly selectedMergeOrders = signal<readonly OpenOrdersMergeCandidate[]>([]);
  readonly mergePreview = signal<ReturnType<OpenOrdersMergeController['getState']>['preview']>(null);
  readonly mergeError = signal<string | null>(null);
  readonly mergeResult = signal<string | null>(null);
  readonly mergeConfirmation = signal('');
  readonly mergeBusy = signal(false);
  readonly mergeOutcomeUnknown = signal(false);
  readonly selectedMergeOrderIds = computed(() => this.selectedMergeOrders()
    .map(order => order.brokerOrderId)
    .filter((orderId): orderId is string => orderId !== null));
  readonly accounts = this.api.accounts;
  readonly liveStatus = this.api.liveStatus;
  readonly loading = this.api.loading;
  readonly errorMessage = this.api.errorMessage;
  readonly lastUpdated = this.api.lastUpdated;
  readonly viewModel = computed(() => buildOpenOrdersViewModel({
    accounts: this.accounts(),
    searchQuery: this.searchQuery(),
    providerFilter: this.providerFilter(),
    sideFilter: this.sideFilter(),
    statusFilter: this.statusFilter(),
  }));
  readonly totalOpenOrders = computed(() => this.viewModel().totalOpenOrders);
  readonly statusOptions = computed(() => this.viewModel().statusOptions);
  readonly providerOptions = computed(() => this.viewModel().providerOptions);
  readonly orderGroups = computed(() => this.viewModel().orderGroups);
  readonly visibleOrderCount = computed(() => this.viewModel().visibleOrderCount);
  readonly orderDetailsJson = computed(() => createOrderDetailsJson({
    selectedOrder: this.selectedOrder(),
  }));

  ngOnInit(): void {
    this.releaseConnection = this.api.connect();
  }

  ngOnDestroy(): void {
    this.releaseConnection?.();
    this.releaseConnection = null;
  }

  updateSearch(event: Event): void {
    this.searchQuery.set((event.target as HTMLInputElement).value);
  }

  updateProvider(event: Event): void {
    this.providerFilter.set((event.target as HTMLSelectElement).value);
  }

  updateSide(event: Event): void {
    this.sideFilter.set((event.target as HTMLSelectElement).value as SideFilter);
  }

  updateStatus(event: Event): void {
    this.statusFilter.set((event.target as HTMLSelectElement).value);
  }

  selectOrder(order: OpenOrderRow): void {
    this.selectedOrder.set(order);
  }

  canSelectForMerge(order: OpenOrderRow): boolean {
    return this.mergeController.canSelect(order);
  }

  isMergeSelected(order: OpenOrderRow): boolean {
    return this.mergeController.isSelected(order);
  }

  toggleMergeOrder(order: OpenOrderRow, selected: boolean): void {
    if (this.mergeBusy()) return;
    const previousIds = this.selectedMergeOrderIds().join('|');
    this.mergeController.toggle(order, selected);
    this.syncMergeState();
    if (previousIds !== this.selectedMergeOrderIds().join('|')) {
      this.mergeConfirmation.set('');
    }
  }

  clearMergeSelection(): void {
    this.mergeController.clear();
    this.mergeConfirmation.set('');
    this.syncMergeState();
  }

  async previewMerge(): Promise<void> {
    this.mergeConfirmation.set('');
    const operation = this.mergeController.previewMerge();
    this.syncMergeState();
    await operation;
    this.syncMergeState();
  }

  async executeMerge(): Promise<void> {
    const operation = this.mergeController.executeMerge(this.mergeConfirmation());
    this.syncMergeState();
    await operation;
    const completed = this.mergeController.getState().result !== null;
    this.mergeConfirmation.set('');
    this.syncMergeState();
    if (completed) {
      this.mergeConfirmation.set('');
      this.refresh();
    }
  }

  private syncMergeState(): void {
    const state = this.mergeController.getState();
    this.selectedMergeOrders.set(state.selectedOrders);
    this.mergePreview.set(state.preview);
    this.mergeError.set(state.error);
    this.mergeResult.set(state.result);
    this.mergeBusy.set(state.busy);
    this.mergeOutcomeUnknown.set(state.outcomeUnknown);
  }

  refresh(): void {
    this.api.refresh();
  }

  updatedAt(): string {
    const value = this.lastUpdated();
    if (!value) return 'Waiting for first snapshot';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Time unavailable' : date.toLocaleTimeString();
  }
}
