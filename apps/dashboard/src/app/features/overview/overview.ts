import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';

import { createReconnectingWebSocket, type ReconnectingWebSocketClient } from '../../platform/reconnecting-websocket';

import { OperatorApi } from '../operator/api';
import { applyBotsWebSocketMessage, parseBotsWebSocketMessage } from '../bots/realtime';
import { countConnectedServices } from './view-model';
import {
  isCompleteBotsRuntimeStatusPayload,
  readBotsRuntimeStatus,
  type BotsMarketRow,
  type BotsPortfolioPosition,
  type BotsRuntimeStatus,
} from '../bots/view-model';

type ConnectionState = 'checking' | 'connected' | 'offline' | 'unavailable';
type SocketState = 'connecting' | 'connected' | 'reconnecting' | 'offline';
type SnapshotState = 'waiting' | 'fresh' | 'stale' | 'unavailable';

const RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

@Component({
  selector: 'app-overview',
  standalone: true,
  templateUrl: './overview.html',
  styleUrl: './overview.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OverviewComponent implements OnInit, OnDestroy {
  private readonly api = inject(OperatorApi);
  private connectionId = 0;
  private socketClient: ReconnectingWebSocketClient | null = null;
  private lastRevision = 0;
  private destroyed = false;

  readonly markets = signal<readonly BotsMarketRow[]>([]);
  readonly positions = signal<readonly BotsPortfolioPosition[]>([]);
  readonly apiState = signal<ConnectionState>('checking');
  readonly apiDescription = signal('Checking the local Harvester API');
  readonly socketState = signal<SocketState>('connecting');
  readonly snapshotState = signal<SnapshotState>('waiting');
  readonly runtimeStatus = signal<BotsRuntimeStatus | null>(null);

  readonly services = computed(() => {
    const runtime = this.runtimeStatus();
    const socket = this.socketState();
    const snapshot = this.snapshotState();
    return [
      {
        name: 'Harvester API',
        description: this.apiDescription(),
        state: this.apiState(),
        label: this.apiState().toUpperCase(),
      },
      {
        name: 'Trading runtime',
        description: runtime ? `Runtime state: ${runtime.runtimeState}` : 'No valid runtime status received',
        state: runtime ? 'connected' as const : 'unavailable' as const,
        label: runtime?.runtimeState ?? 'UNAVAILABLE',
      },
      {
        name: 'Harvester event stream',
        description: socket === 'connected'
          ? snapshot === 'fresh' ? 'Connected · latest snapshot received' : `Connected · snapshot ${snapshot}`
          : socket === 'reconnecting' ? 'Connection lost · reconnecting' : socket === 'offline' ? 'Event stream unavailable' : 'Connecting to local event stream',
        state: socket === 'connected' && snapshot === 'fresh'
          ? 'connected' as const
          : socket === 'offline' ? 'offline' as const
            : snapshot === 'stale' ? 'offline' as const
              : 'checking' as const,
        label: socket === 'connected' && snapshot === 'fresh'
          ? 'CONNECTED'
          : socket === 'reconnecting' ? 'RECONNECTING'
            : socket === 'offline' ? 'OFFLINE'
              : snapshot === 'unavailable' ? 'UNAVAILABLE' : 'CONNECTING',
      },
    ];
  });

  readonly connectedCount = computed(() => countConnectedServices(this.services()));

  ngOnInit(): void {
    void this.checkApiStatus();
    this.connectToStream();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.connectionId += 1;
    this.socketClient?.stop();
    this.socketClient = null;
  }

  private async checkApiStatus(): Promise<void> {
    try {
      const response = await this.api.loadStatusSnapshot();
      if (this.destroyed) return;
      if (response?.ok !== true || !isCompleteBotsRuntimeStatusPayload(response?.data)) {
        this.apiState.set('unavailable');
        this.apiDescription.set('Harvester returned an invalid runtime status response');
        return;
      }
      this.apiState.set('connected');
      this.apiDescription.set('Local Harvester API responding');
      this.runtimeStatus.set(readBotsRuntimeStatus(response.data));
    } catch {
      if (this.destroyed) return;
      this.apiState.set('offline');
      this.apiDescription.set('Cannot reach Harvester at 127.0.0.1:4201');
    }
  }

  private connectToStream(): void {
    if (this.destroyed) return;
    const connectionId = ++this.connectionId;
    this.socketState.set('connecting');
    const client = createReconnectingWebSocket({
      createSocket: () => this.api.createEventSocket(),
      reconnectDelayMs: (attempt) => RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)],
      resetBackoffOnOpen: false,
      closeCode: 1000,
      closeReason: 'Overview page destroyed',
      onOpen: (_socket, attempt) => {
        if (connectionId !== this.connectionId || this.destroyed) return;
        this.socketState.set('connected');
        if (attempt > 0) void this.checkApiStatus();
      },
      onMessage: (_socket, event) => {
        if (connectionId !== this.connectionId || this.destroyed || typeof event.data !== 'string') return;
        this.handleSnapshot(event.data);
      },
      onClose: () => {
        if (connectionId !== this.connectionId || this.destroyed) return;
        this.lastRevision = 0;
        this.socketState.set('reconnecting');
        this.snapshotState.set(this.runtimeStatus() ? 'stale' : 'waiting');
      },
      onReconnectScheduled: (attempt) => {
        if (connectionId === this.connectionId && attempt + 1 >= RECONNECT_DELAYS_MS.length) {
          this.socketState.set('offline');
        }
      },
      onReconnectAttempt: () => {
        if (connectionId === this.connectionId && !this.destroyed) this.socketState.set('reconnecting');
      },
      onConnectError: () => {
        if (connectionId !== this.connectionId || this.destroyed) return;
        this.socketState.set('offline');
        this.snapshotState.set(this.runtimeStatus() ? 'stale' : 'waiting');
      },
    });
    this.socketClient = client;
    client.start();
  }

  private handleSnapshot(serializedMessage: string): void {
    const message = parseBotsWebSocketMessage(serializedMessage);
    if (!message) return;
    const transition = applyBotsWebSocketMessage({
      state: {
        revision: this.lastRevision,
        status: this.runtimeStatus(),
        markets: this.markets(),
        positions: this.positions(),
        observedAt: null,
        freshness: this.snapshotState(),
        errorMessage: null,
      },
      message,
    });
    if (!transition.accepted) return;
    this.lastRevision = transition.state.revision;
    this.runtimeStatus.set(transition.state.status);
    this.markets.set(transition.state.markets);
    this.positions.set(transition.state.positions);
    this.snapshotState.set(transition.state.freshness);
    if (transition.snapshotUpdated) {
      this.socketClient?.resetBackoff();
    }
  }

}
