import {
  ChangeDetectionStrategy,
  Component,
  Input,
  computed,
  inject,
  signal,
  type OnChanges,
  type OnDestroy,
  type OnInit,
  type SimpleChanges,
} from '@angular/core';

import { TradingHistoryApi } from './api';
import { describeTradingHistoryRequestError } from './application/describe-error';
import {
  createTradingHistoryRecordLoader,
  loadTradingHistoryRecordDetail,
  TRADING_HISTORY_PAGE_SIZE,
} from './application/record-loader';
import { createReconnectingWebSocket, type ReconnectingWebSocketClient } from '../../platform/reconnecting-websocket';
import { createDebouncedTask } from '../../platform/debounced-task';
import {
  parseTradingHistoryUpdatedEvent,
  planTradingHistoryRefresh,
  tradingHistoryReconnectDelayMs,
  tradingHistoryReconnectStatus,
  TRADING_HISTORY_METADATA_REFRESH_DELAY_MS,
} from './realtime';
import type {
  FillCommission,
  TradingEnvironment,
  TradingHistoryDetail,
  TradingHistoryPage,
  TradingHistoryRecord,
  TradingHistoryResource,
} from './contracts';
import {
  createTradingHistoryDetailEntries,
  createTradingHistoryFilters,
  formatTradingHistoryAmount,
  formatTradingHistoryAmountLabel,
  formatTradingHistoryAsset,
  formatTradingHistoryOrderReference,
  formatTradingHistoryQuoteAmount,
  formatTradingHistoryTradeReference,
  formatTradingHistoryPrice,
  formatTradingHistoryPriceLabel,
  formatTradingHistoryReference,
  formatTradingHistoryStatus,
  formatTradingHistoryStatusLabel,
  formatTradingHistoryTimestamp,
  type TradingHistoryDetailEntry,
} from './view-model';

@Component({
  selector: 'app-trading-history',
  standalone: true,
  templateUrl: './page.html',
  styleUrl: './page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TradingHistoryComponent implements OnInit, OnChanges, OnDestroy {
  @Input() resource: TradingHistoryResource = 'orders';

  private readonly api = inject(TradingHistoryApi);
  private connectionId = 0;
  private eventSocketClient: ReconnectingWebSocketClient | null = null;
  private readonly metadataRefresh = createDebouncedTask({
    delayMs: TRADING_HISTORY_METADATA_REFRESH_DELAY_MS,
    task: () => void this.refreshMetadata(),
  });
  private manuallyDisconnected = false;

  readonly currentResource = signal<TradingHistoryResource>('orders');
  readonly connected = signal(false);
  readonly liveStatus = signal<'connecting' | 'live' | 'reconnecting' | 'offline'>('offline');
  readonly liveStatusLabel = computed(() => {
    const labels = {
      connecting: 'Opening live connection',
      live: 'Live updates',
      reconnecting: 'Reconnecting · snapshot sync on reconnect',
      offline: 'Live updates offline',
    };
    return labels[this.liveStatus()];
  });
  readonly connecting = signal(false);
  readonly loading = signal(false);
  readonly detailsLoading = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly metadata = signal<{
    readonly environment: TradingEnvironment;
    readonly records: {
      readonly orders: number;
      readonly fills: number;
      readonly commissions: number;
    };
  } | null>(null);
  readonly page = signal<TradingHistoryPage<TradingHistoryRecord> | null>(null);
  readonly selectedRecord = signal<TradingHistoryDetail | null>(null);
  readonly symbolFilter = signal('');
  readonly sideFilter = signal('');
  readonly statusFilter = signal('');
  readonly assetFilter = signal('');
  readonly records = computed(() => this.page()?.items ?? []);
  readonly pageCount = computed(() => {
    const total = this.page()?.pagination.total ?? 0;
    return Math.max(1, Math.ceil(total / TRADING_HISTORY_PAGE_SIZE));
  });
  readonly currentPage = computed(() => Math.floor((this.page()?.pagination.offset ?? 0) / TRADING_HISTORY_PAGE_SIZE) + 1);
  readonly hasPreviousPage = computed(() => (this.page()?.pagination.offset ?? 0) > 0);
  readonly hasNextPage = computed(() => this.page()?.pagination.hasMore ?? false);
  readonly connectionTitle = computed(() => {
    if (this.connecting()) return 'Connecting to Harvester';
    return this.errorMessage() ? 'Persisted history unavailable' : 'Connect to Harvester';
  });
  readonly resourceTitle = computed(() => {
    const resource = this.currentResource();
    return resource[0].toUpperCase() + resource.slice(1);
  });
  readonly emptyMessage = computed(() => `No persisted ${this.currentResource()} found for these filters.`);
  readonly detailEntries = computed<readonly TradingHistoryDetailEntry[]>(() =>
    createTradingHistoryDetailEntries({ record: this.selectedRecord() }),
  );
  readonly detailJson = computed(() => {
    const record = this.selectedRecord();
    return record ? JSON.stringify(record, null, 2) : '';
  });
  readonly detailCommissions = computed<readonly FillCommission[]>(() => {
    const record = this.selectedRecord();
    return record && 'commissions' in record ? record.commissions : [];
  });
  private readonly recordLoader = createTradingHistoryRecordLoader({
    gateway: this.api,
    getQuery: () => ({
      resource: this.currentResource(),
      filters: this.filters(),
      limit: TRADING_HISTORY_PAGE_SIZE,
      offset: this.page()?.pagination.offset ?? 0,
    }),
    isConnected: () => this.connected(),
    setPage: (page) => this.page.set(page),
    setLoading: (loading) => this.loading.set(loading),
    clearError: () => this.errorMessage.set(null),
    onError: (error) => this.handleRequestError(error),
  });

  ngOnInit(): void {
    this.currentResource.set(this.resource);
    void this.connect();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['resource']) {
      this.currentResource.set(this.resource);
    }
    if (changes['resource'] && !changes['resource'].firstChange && this.connected()) {
      this.pageIndexReset();
      this.selectedRecord.set(null);
      void this.loadRecords();
    }
  }

  ngOnDestroy(): void {
    this.stopLiveUpdates();
  }

  updateSymbol(event: Event): void {
    this.symbolFilter.set((event.target as HTMLInputElement).value);
  }

  updateSide(event: Event): void {
    this.sideFilter.set((event.target as HTMLSelectElement).value);
  }

  updateStatus(event: Event): void {
    this.statusFilter.set((event.target as HTMLInputElement).value);
  }

  updateAsset(event: Event): void {
    this.assetFilter.set((event.target as HTMLInputElement).value);
  }

  async connect(): Promise<void> {
    this.connecting.set(true);
    this.errorMessage.set(null);
    try {
      const metadata = await this.api.getMetadata();
      this.metadata.set(metadata);
      this.connected.set(true);
      this.pageIndexReset();
      await this.loadRecords();
      this.manuallyDisconnected = false;
      this.openEventSocket();
    } catch (error) {
      this.connected.set(false);
      this.handleRequestError(error);
    } finally {
      this.connecting.set(false);
    }
  }

  disconnect(): void {
    this.stopLiveUpdates();
    this.connected.set(false);
    this.metadata.set(null);
    this.page.set(null);
    this.selectedRecord.set(null);
    this.errorMessage.set(null);
  }

  async applyFilters(): Promise<void> {
    this.pageIndexReset();
    this.selectedRecord.set(null);
    await this.loadRecords();
  }

  async clearFilters(): Promise<void> {
    this.symbolFilter.set('');
    this.sideFilter.set('');
    this.statusFilter.set('');
    this.assetFilter.set('');
    this.pageIndexReset();
    this.selectedRecord.set(null);
    await this.loadRecords();
  }

  async previousPage(): Promise<void> {
    if (!this.hasPreviousPage()) {
      return;
    }
    this.pageIndexReset(Math.max(0, (this.page()?.pagination.offset ?? 0) - TRADING_HISTORY_PAGE_SIZE));
    await this.loadRecords();
  }

  async nextPage(): Promise<void> {
    if (!this.hasNextPage()) {
      return;
    }
    this.pageIndexReset((this.page()?.pagination.offset ?? 0) + TRADING_HISTORY_PAGE_SIZE);
    await this.loadRecords();
  }

  async selectRecord(record: TradingHistoryRecord): Promise<void> {
    this.selectedRecord.set(null);
    this.detailsLoading.set(true);
    try {
      const detail = await loadTradingHistoryRecordDetail({
        gateway: this.api,
        resource: this.currentResource(),
        record,
      });
      this.selectedRecord.set(detail);
    } catch (error) {
      this.handleRequestError(error);
    } finally {
      this.detailsLoading.set(false);
    }
  }

  recordReference(record: TradingHistoryRecord): string {
    return formatTradingHistoryReference({ record });
  }

  recordPriceLabel(): string {
    return formatTradingHistoryPriceLabel({ resource: this.currentResource() });
  }

  recordStatusLabel(): string {
    return formatTradingHistoryStatusLabel({ resource: this.currentResource() });
  }

  recordStatus(record: TradingHistoryRecord): string {
    return formatTradingHistoryStatus({ record });
  }

  recordAmountLabel(): string {
    return formatTradingHistoryAmountLabel({ resource: this.currentResource() });
  }

  recordQuoteAmount(record: TradingHistoryRecord): string {
    return formatTradingHistoryQuoteAmount({ record });
  }

  recordTradeReference(record: TradingHistoryRecord): string {
    return formatTradingHistoryTradeReference({ record });
  }

  recordOrderReference(record: TradingHistoryRecord): string {
    return formatTradingHistoryOrderReference({ record });
  }

  recordAmount(record: TradingHistoryRecord): string {
    return formatTradingHistoryAmount({ record });
  }

  recordPrice(record: TradingHistoryRecord): string {
    return formatTradingHistoryPrice({ record });
  }

  recordAsset(record: TradingHistoryRecord): string {
    return formatTradingHistoryAsset({ record });
  }

  recordTimestamp(record: TradingHistoryRecord): string {
    return formatTradingHistoryTimestamp({ record });
  }

  private loadRecords({ force = false }: { readonly force?: boolean } = {}): Promise<void> {
    return this.recordLoader.load({ force });
  }

  private openEventSocket(): void {
    if (!this.connected() || this.manuallyDisconnected) return;
    const connectionId = ++this.connectionId;
    this.liveStatus.set('connecting');
    const client = createReconnectingWebSocket({
      createSocket: () => this.api.createEventSocket(),
      reconnectDelayMs: tradingHistoryReconnectDelayMs,
      resetBackoffOnOpen: true,
      onOpen: () => {
        if (connectionId !== this.connectionId || this.manuallyDisconnected) return;
        this.liveStatus.set('live');
        this.selectedRecord.set(null);
        void this.refreshMetadata();
        void this.loadRecords();
      },
      onMessage: (_socket, event) => this.handleEventSocketMessage(connectionId, event.data),
      onClose: () => {
        if (connectionId === this.connectionId && !this.manuallyDisconnected) {
          this.liveStatus.set('reconnecting');
        }
      },
      onReconnectScheduled: (attempt) => {
        if (connectionId === this.connectionId && !this.manuallyDisconnected) {
          this.liveStatus.set(tradingHistoryReconnectStatus(attempt));
        }
      },
      onReconnectAttempt: () => {
        if (connectionId === this.connectionId && !this.manuallyDisconnected) {
          this.liveStatus.set('reconnecting');
        }
      },
      onConnectError: () => {
        if (connectionId === this.connectionId && !this.manuallyDisconnected) {
          this.liveStatus.set('offline');
        }
      },
    });
    this.eventSocketClient = client;
    client.start();
  }

  private handleEventSocketMessage(connectionId: number, data: unknown): void {
    if (connectionId !== this.connectionId || typeof data !== 'string') return;
    const message = parseTradingHistoryUpdatedEvent({ serializedMessage: data });
    if (message.kind === 'invalid') {
      this.eventSocketClient?.closeCurrentSocket();
      return;
    }
    const refreshPlan = planTradingHistoryRefresh({
      event: message,
      currentResource: this.currentResource(),
    });
    if (refreshPlan.refreshMetadata) {
      this.scheduleMetadataRefresh();
    }
    if (refreshPlan.refreshRecords) {
      this.selectedRecord.set(null);
      void this.loadRecords({ force: true });
    }
  }

  private scheduleMetadataRefresh(): void {
    this.metadataRefresh.schedule();
  }

  private async refreshMetadata(): Promise<void> {
    this.metadataRefresh.cancel();
    if (!this.connected()) return;
    try {
      this.metadata.set(await this.api.getMetadata());
    } catch (error) {
      this.handleRequestError(error);
    }
  }

  private stopLiveUpdates(): void {
    this.manuallyDisconnected = true;
    this.connectionId += 1;
    this.eventSocketClient?.stop();
    this.eventSocketClient = null;
    this.metadataRefresh.cancel();
    this.liveStatus.set('offline');
  }

  private filters(): Readonly<Record<string, string>> {
    return createTradingHistoryFilters({
      resource: this.currentResource(),
      symbol: this.symbolFilter(),
      side: this.sideFilter(),
      status: this.statusFilter(),
      asset: this.assetFilter(),
    });
  }

  private handleRequestError(error: unknown): void {
    this.errorMessage.set(describeTradingHistoryRequestError(error));
  }

  private pageIndexReset(offset = 0): void {
    this.page.update((current) => current
      ? {
          ...current,
          pagination: {
            ...current.pagination,
            offset,
          },
        }
      : null);
  }

}
