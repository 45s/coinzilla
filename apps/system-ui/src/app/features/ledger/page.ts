import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  NgZone,
  OnDestroy,
  OnInit,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';

import { createIntervalTimer } from '../../platform/interval-timer';
import { LedgerApi } from './api';
import { ExchangesApi } from '../exchanges/api';
import type { ExchangeAccountData, ExchangeAccountPosition, ExchangeAccountPositions } from '../exchanges/contracts';
import {
  createInitialLedgerDashboardState,
  createLedgerDashboardController,
} from './application/ledger-dashboard';
import { isLedgerSynchronizationRunning } from './application/is-sync-running';
import { createBinancePositionLoader } from './application/load-binance-positions';
import type { LedgerDashboardState } from './application/ledger-dashboard';

type BinancePositionState = Record<string, {
  readonly data: ExchangeAccountPositions | null;
  readonly error: string | null;
}>;
import {
  formatLedgerAccount,
  formatLedgerBroker,
  formatLedgerEnvironment,
  formatLedgerMoney,
  formatLedgerPositionValue,
  formatLedgerSyncStatus,
  formatLedgerTimestamp,
} from './view-model';

@Component({
  selector: 'app-ledger',
  standalone: true,
  imports: [DatePipe],
  templateUrl: './page.html',
  styleUrl: './page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LedgerComponent implements OnInit, OnDestroy {
  readonly state = signal<LedgerDashboardState>(createInitialLedgerDashboardState());

  private readonly api = inject(LedgerApi);
  private readonly exchangesApi = inject(ExchangesApi);
  private releaseExchangeConnection: (() => void) | null = null;
  readonly activeTab = signal<'mongodb' | 'binance'>('mongodb');
  readonly binancePositions = signal<BinancePositionState>({});
  readonly binancePositionsLoading = signal(false);
  private readonly zone = inject(NgZone);
  private readonly loadBinancePositionResults = createBinancePositionLoader({ gateway: this.api });
  private readonly controller = createLedgerDashboardController({
    gateway: this.api,
    onStateChange: (state) => this.state.set(state),
  });
  private automaticRefreshPending = false;
  private lastLoadedBinanceAccountIds = '';
  private readonly liveRefreshTimer = this.zone.runOutsideAngular(() => createIntervalTimer({
    callback: () => void this.refreshLiveLedger(),
    intervalMs: 5_000,
  }));

  readonly snapshot = computed(() => this.state().snapshot);
  readonly binanceAccounts = computed(() => this.exchangesApi.accounts()
    .filter((account) => account.providerType.toLowerCase() === 'binance'));
  readonly exchangeLoading = this.exchangesApi.loading;
  readonly exchangeErrorMessage = this.exchangesApi.errorMessage;
  readonly marketSummaries = computed(() => this.snapshot()?.marketSummaries ?? []);
  readonly positions = computed(() => this.snapshot()?.positions ?? []);
  readonly pendingOrders = computed(() => this.snapshot()?.pendingOrders ?? []);
  readonly syncStatuses = computed(() => this.state().syncStatuses);
  readonly storageStatus = computed(() => this.state().storageStatus);
  readonly projectionConvergence = computed(() => this.snapshot()?.projectionConvergence ?? []);
  readonly storageStores = computed(() => {
    const stores = this.storageStatus()?.stores;
    if (!stores) {
      return [];
    }
    return [
      { name: 'MongoDB Ledger', key: 'mongodb', status: stores.mongodb },
      { name: 'SQLite Trading History', key: 'sqlite', status: stores.sqlite },
    ];
  });
  readonly marketsWithHistory = computed(() => this.marketSummaries().length);
  readonly syncRunning = computed(() => isLedgerSynchronizationRunning(
    this.syncStatuses(),
    this.state().syncResults,
  ));
  readonly canSynchronize = computed(() => this.syncStatuses().length > 0
    && !this.state().synchronizing
    && !this.syncRunning());
  readonly environmentLabels = computed(() => [...new Set([
    ...this.marketSummaries().map((summary) => summary.environment),
    ...this.syncStatuses().map((entry) => entry.environment),
  ])].map(formatLedgerEnvironment));

  constructor() {
    effect(() => {
      const accounts = this.binanceAccounts();
      const accountIds = accounts.map((account) => account.providerInstanceId).sort().join('|');
      if (accounts.length === 0) {
        this.lastLoadedBinanceAccountIds = '';
        return;
      }
      if (this.activeTab() !== 'binance' || accountIds === this.lastLoadedBinanceAccountIds) {
        return;
      }
      this.lastLoadedBinanceAccountIds = accountIds;
      void this.loadBinancePositions();
    });
  }

  ngOnInit(): void {
    this.releaseExchangeConnection = this.exchangesApi.connect();
    void this.load();
    this.liveRefreshTimer.start();
  }

  ngOnDestroy(): void {
    this.liveRefreshTimer.stop();
    this.releaseExchangeConnection?.();
    this.releaseExchangeConnection = null;
  }

  async load(): Promise<void> {
    await this.controller.refresh();
  }

  async refresh(): Promise<void> {
    if (this.activeTab() === 'binance') {
      await this.loadBinancePositions({ forceRefresh: true });
    }
    this.exchangesApi.refresh();
    await this.controller.refresh();
  }

  selectTab(tab: 'mongodb' | 'binance'): void {
    this.activeTab.set(tab);
  }

  async loadBinancePositions({ forceRefresh = false }: { readonly forceRefresh?: boolean } = {}): Promise<void> {
    const accounts = this.binanceAccounts();
    if (accounts.length === 0 || this.binancePositionsLoading()) {
      return;
    }
    this.binancePositionsLoading.set(true);
    try {
      this.binancePositions.set(await this.loadBinancePositionResults(accounts, { forceRefresh }));
    } finally {
      this.binancePositionsLoading.set(false);
    }
  }

  async synchronizeHistory(): Promise<void> {
    await this.controller.synchronize();
  }

  async rebuildHistory(): Promise<void> {
    await this.controller.synchronize({ rebuild: true });
  }

  formatMoney(amount: string | null, assetCode?: string): string {
    return formatLedgerMoney(amount, assetCode);
  }

  formatPositionValue(value: string | null): string {
    return formatLedgerPositionValue(value);
  }

  formatTimestamp(timestamp: number | null): string {
    return formatLedgerTimestamp(timestamp);
  }

  formatEnvironment(environment: 'testnet' | 'live'): string {
    return formatLedgerEnvironment(environment);
  }

  formatBroker(providerType: string): string {
    return formatLedgerBroker(providerType);
  }

  formatPositionStatus(status: ExchangeAccountPosition['positionStatus']): string {
    if (status === 'open') {
      return 'Open position';
    }
    if (status === 'closed') {
      return 'Closed · realized history';
    }
    return 'Accounting unavailable';
  }

  formatCoverageStatus(coverage: import('./contracts').LedgerHistoryCoverage | null | undefined): string {
    if (!coverage) {
      return 'Coverage unavailable';
    }
    if (coverage.complete && coverage.retentionVerified) {
      return 'Complete · broker retention verified';
    }
    if (coverage.status === 'rebuilding') {
      return 'Rebuilding from broker history';
    }
    return 'Available broker history only · retention unverified';
  }

  formatConvergenceStatus(status: string | null | undefined): string {
    if (status === 'converged') return 'Converged';
    if (status === 'diverged') return 'Diverged';
    if (status === 'single_store') return 'Single store';
    return 'Unknown';
  }

  formatReconciliationState(state: string): string {
    return state === 'awaiting_fill_reconciliation'
      ? 'Awaiting fill reconciliation'
      : 'Pending';
  }

  formatCollectionPresence(hasRecords: boolean | null | undefined): string {
    if (hasRecords === true) {
      return 'Present';
    }
    if (hasRecords === false) {
      return 'None yet';
    }
    return '—';
  }

  formatStorageStatus(status: string | null, stale = false): string {
    let label = 'Unknown';
    if (status === 'connected') {
      label = 'Connected';
    } else if (status === 'not_configured') {
      label = 'Not configured';
    } else if (status === 'degraded') {
      label = 'Degraded';
    } else if (status === 'unavailable' || status === 'initialization_failed') {
      label = 'Unavailable';
    } else if (status === 'misconfigured') {
      label = 'Misconfigured';
    } else if (status === 'disabled') {
      label = 'Disabled';
    } else if (status === 'initializing') {
      label = 'Initializing';
    }
    return stale ? `Last known · ${label}` : label;
  }

  formatStatus(status: string | null): string {
    return formatLedgerSyncStatus(status as Parameters<typeof formatLedgerSyncStatus>[0]);
  }

  accountLabel(entry: {
    readonly environment: 'testnet' | 'live';
    readonly providerIdentity: {
      readonly providerType: string;
      readonly providerInstanceId: string;
      readonly accountId: string;
    };
  }): string {
    return formatLedgerAccount({
      environment: entry.environment,
      ...entry.providerIdentity,
    });
  }

  private async refreshLiveLedger(): Promise<void> {
    if (this.automaticRefreshPending) {
      return;
    }
    this.automaticRefreshPending = true;
    try {
      await this.controller.refresh({ includeStorageStatus: false });
      this.zone.run(() => this.state.set(this.controller.getState()));
    } finally {
      this.automaticRefreshPending = false;
    }
  }
}
