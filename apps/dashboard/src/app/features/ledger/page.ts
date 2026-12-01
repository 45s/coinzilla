import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  NgZone,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';

import { createIntervalTimer } from '../../platform/interval-timer';
import { LedgerApi } from './api';
import {
  createInitialLedgerDashboardState,
  createLedgerDashboardController,
} from './application/ledger-dashboard';
import { isLedgerSynchronizationRunning } from './application/is-sync-running';
import type { LedgerDashboardState } from './application/ledger-dashboard';
import {
  formatLedgerAccount,
  formatLedgerCommissionSummary,
  formatLedgerEnvironment,
  formatLedgerMoney,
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
  private readonly zone = inject(NgZone);
  private readonly controller = createLedgerDashboardController({
    gateway: this.api,
    onStateChange: (state) => this.state.set(state),
  });
  private automaticRefreshPending = false;
  private readonly liveRefreshTimer = this.zone.runOutsideAngular(() => createIntervalTimer({
    callback: () => void this.refreshLiveLedger(),
    intervalMs: 5_000,
  }));

  readonly snapshot = computed(() => this.state().snapshot);
  readonly marketSummaries = computed(() => this.snapshot()?.marketSummaries ?? []);
  readonly positions = computed(() => this.snapshot()?.positions ?? []);
  readonly executions = computed(() => this.snapshot()?.executions ?? []);
  readonly syncStatuses = computed(() => this.state().syncStatuses);
  readonly storageStatus = computed(() => this.state().storageStatus);
  readonly totalExecutions = computed(() => this.marketSummaries()
    .reduce((total, summary) => total + summary.executionCount, 0));
  readonly buyExecutions = computed(() => this.marketSummaries()
    .reduce((total, summary) => total + summary.buyExecutionCount, 0));
  readonly sellExecutions = computed(() => this.marketSummaries()
    .reduce((total, summary) => total + summary.sellExecutionCount, 0));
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

  ngOnInit(): void {
    void this.load();
    this.liveRefreshTimer.start();
  }

  ngOnDestroy(): void {
    this.liveRefreshTimer.stop();
  }

  async load(): Promise<void> {
    await this.controller.refresh();
  }

  async refresh(): Promise<void> {
    await this.controller.refresh();
  }

  async synchronizeHistory(): Promise<void> {
    await this.controller.synchronize();
  }

  formatCommissionSummary(execution: import('./contracts').LedgerExecution): string {
    return formatLedgerCommissionSummary(execution);
  }

  formatMoney(amount: string | null, assetCode?: string): string {
    return formatLedgerMoney(amount, assetCode);
  }

  formatTimestamp(timestamp: number | null): string {
    return formatLedgerTimestamp(timestamp);
  }

  formatEnvironment(environment: 'testnet' | 'live'): string {
    return formatLedgerEnvironment(environment);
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
    } else if (status === 'unavailable') {
      label = 'Unavailable';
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
