import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';

import { createReconnectingWebSocket, type ReconnectingWebSocketClient } from '../../platform/reconnecting-websocket';

import { OperatorApi } from '../operator/api';
import {
  formatBotsRuntimeDuration,
  groupBotsMarkets,
  type BotsMarketRow,
  type BotsPortfolioPosition,
  type BotsRuntimeStatus,
} from './view-model';
import {
  applyBotsWebSocketMessage,
  botsReconnectDelayMs,
  botsReconnectStatus,
  parseBotsWebSocketMessage,
  planBotsCommandAcceptance,
  planBotsCommandSnapshotUpdate,
} from './realtime';
import { describeOperatorRequestError } from '../operator/application/describe-error';
import { prepareOperatorCommand, type OperatorCommandName } from '../operator/application/prepare-operator-command';
import { submitOperatorCommand } from '../operator/application/submit-operator-command';

interface PendingCommand {
  readonly command: OperatorCommandName;
  readonly symbol?: string;
  readonly label: string;
}

type SocketState = 'connecting' | 'live' | 'reconnecting' | 'offline';
type SnapshotFreshness = 'waiting' | 'fresh' | 'stale' | 'unavailable';

@Component({
  selector: 'app-bots',
  standalone: true,
  templateUrl: './page.html',
  styleUrl: './page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BotsComponent implements OnInit, OnDestroy {
  private readonly api = inject(OperatorApi);
  private connectionId = 0;
  private socketClient: ReconnectingWebSocketClient | null = null;
  private lastRevision = 0;
  private pendingCommandSnapshotLabel: string | null = null;
  private destroyed = false;

  readonly socketState = signal<SocketState>('connecting');
  readonly snapshotFreshness = signal<SnapshotFreshness>('waiting');
  readonly lastObservedAt = signal<string | null>(null);
  readonly connected = computed(() => this.socketState() === 'live' && this.snapshotFreshness() === 'fresh');
  readonly loading = signal(true);
  readonly commandRunning = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly successMessage = signal<string | null>(null);
  readonly status = signal<BotsRuntimeStatus | null>(null);
  readonly markets = signal<readonly BotsMarketRow[]>([]);
  readonly positions = signal<readonly BotsPortfolioPosition[]>([]);
  readonly pendingCommand = signal<PendingCommand | null>(null);

  readonly runtimeDuration = computed(() => formatBotsRuntimeDuration(this.status()));
  readonly marketGroups = computed(() => groupBotsMarkets(this.markets()));
  readonly activeMarkets = computed(() => this.marketGroups().active);
  readonly blockedMarkets = computed(() => this.marketGroups().blocked);
  readonly disabledMarkets = computed(() => this.marketGroups().disabled);

  ngOnInit(): void {
    this.connectToStream();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.connectionId += 1;
    this.socketClient?.stop();
    this.socketClient = null;
  }

  private connectToStream(): void {
    if (this.destroyed) return;
    const connectionId = ++this.connectionId;
    this.socketState.set('connecting');
    this.loading.set(this.status() === null);
    const client = createReconnectingWebSocket({
      createSocket: () => this.api.createEventSocket(),
      reconnectDelayMs: botsReconnectDelayMs,
      closeCode: 1000,
      closeReason: 'Bots page destroyed',
      onOpen: () => {
        if (connectionId !== this.connectionId || this.destroyed) return;
        this.socketState.set('live');
      },
      onMessage: (_socket, event) => this.handleSocketMessage(connectionId, event.data),
      onClose: () => {
        if (connectionId !== this.connectionId || this.destroyed) return;
        const hadSnapshot = this.status() !== null;
        this.lastRevision = 0;
        this.socketState.set('reconnecting');
        this.loading.set(false);
        this.snapshotFreshness.set(hadSnapshot ? 'stale' : 'waiting');
      },
      onReconnectScheduled: (attempt) => {
        if (connectionId === this.connectionId) {
          this.socketState.set(botsReconnectStatus(attempt));
        }
      },
      onReconnectAttempt: () => {
        if (connectionId === this.connectionId && !this.destroyed) this.socketState.set('reconnecting');
      },
      onConnectError: () => {
        if (connectionId !== this.connectionId || this.destroyed) return;
        this.socketState.set('offline');
        this.loading.set(false);
        if (this.lastRevision > 0) this.snapshotFreshness.set('stale');
      },
    });
    this.socketClient = client;
    client.start();
  }

  private handleSocketMessage(connectionId: number, data: unknown): void {
    if (connectionId !== this.connectionId || typeof data !== 'string') return;
    const message = parseBotsWebSocketMessage(data);
    if (!message) return;
    const transition = applyBotsWebSocketMessage({
      state: {
        revision: this.lastRevision,
        status: this.status(),
        markets: this.markets(),
        positions: this.positions(),
        observedAt: this.lastObservedAt(),
        freshness: this.snapshotFreshness(),
        errorMessage: this.errorMessage(),
      },
      message,
    });
    if (!transition.accepted) return;
    this.lastRevision = transition.state.revision;
    this.status.set(transition.state.status);
    this.markets.set(transition.state.markets);
    this.positions.set(transition.state.positions);
    this.lastObservedAt.set(transition.state.observedAt);
    this.snapshotFreshness.set(transition.state.freshness);
    this.loading.set(false);
    this.errorMessage.set(transition.state.errorMessage);
    const snapshotPlan = planBotsCommandSnapshotUpdate({
      pendingSnapshotLabel: this.pendingCommandSnapshotLabel,
      snapshotUpdated: transition.snapshotUpdated,
    });
    this.pendingCommandSnapshotLabel = snapshotPlan.pendingSnapshotLabel;
    if (snapshotPlan.successMessage !== null) {
      this.successMessage.set(snapshotPlan.successMessage);
    }
    if (transition.snapshotUpdated) {
      this.socketClient?.resetBackoff();
    }
  }

  requestCommand(command: OperatorCommandName, selectedSymbol?: string): void {
    const prepared = prepareOperatorCommand({
      command,
      selectedSymbol,
      markets: this.markets(),
    });
    if (!prepared.ok) {
      this.errorMessage.set(prepared.message);
      return;
    }
    this.errorMessage.set(null);
    this.successMessage.set(null);
    const labels: Record<OperatorCommandName, string> = {
      pause: `Pause BUYs for ${prepared.symbol ?? ''}`,
      unpause: `Resume BUYs for ${prepared.symbol ?? ''}`,
      pauseallbuys: 'Pause BUYs across all markets',
      resumeallbuys: 'Resume BUYs across all markets',
    };
    this.pendingCommand.set({
      command: prepared.command,
      ...(prepared.symbol ? { symbol: prepared.symbol } : {}),
      label: labels[prepared.command],
    });
  }

  cancelCommand(): void {
    this.pendingCommand.set(null);
  }

  async confirmCommand(): Promise<void> {
    const pending = this.pendingCommand();
    if (!pending || this.commandRunning() || !this.connected()) return;
    const revisionBeforeCommand = this.lastRevision;
    this.commandRunning.set(true);
    this.errorMessage.set(null);
    this.successMessage.set(null);
    try {
      const result = await submitOperatorCommand({
        gateway: this.api,
        command: pending.command,
        selectedSymbol: pending.symbol,
        markets: this.markets(),
      });
      if (!result.ok) {
        this.errorMessage.set(result.message);
        return;
      }
      this.pendingCommand.set(null);
      const acceptancePlan = planBotsCommandAcceptance({
        commandLabel: pending.label,
        revisionBeforeCommand,
        currentRevision: this.lastRevision,
      });
      this.snapshotFreshness.set(acceptancePlan.snapshotFreshness);
      this.pendingCommandSnapshotLabel = acceptancePlan.pendingSnapshotLabel;
      this.successMessage.set(acceptancePlan.successMessage);
    } catch (error) {
      this.errorMessage.set(describeOperatorRequestError({
        error,
        operation: 'command',
        fallbackMessage: 'Bots workspace command failed.',
      }));
    } finally {
      this.commandRunning.set(false);
    }
  }

  formatStartedAt(timestamp: number | null): string {
    return timestamp === null ? 'Not reported' : new Date(timestamp).toLocaleString();
  }

  formatObservedAt(timestamp: string | null): string {
    return timestamp === null ? 'No authoritative snapshot yet' : new Date(timestamp).toLocaleString();
  }

}
