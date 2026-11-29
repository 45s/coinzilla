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
  private releaseConnection: (() => void) | null = null;

  readonly searchQuery = signal('');
  readonly providerFilter = signal('all');
  readonly sideFilter = signal<SideFilter>('all');
  readonly statusFilter = signal('all');
  readonly selectedOrder = signal<OpenOrderRow | null>(null);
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
