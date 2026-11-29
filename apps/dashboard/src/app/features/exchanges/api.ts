import { Injectable, signal } from '@angular/core';

import { createReconnectingWebSocket, type ReconnectingWebSocketClient } from '../../platform/reconnecting-websocket';
import { exchangeReconnectDelayMs, exchangeReconnectStatus, parseExchangeAccountsMessage } from './realtime';

import type { ExchangeAccountData } from './contracts';

export type { ExchangeAccountData, ExchangeAccountMetadata, ExchangeAccountReadErrors, ExchangeAccountSnapshot } from './contracts';

type LiveStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

const WEBSOCKET_URL = 'ws://127.0.0.1:4201/api/v1/trading/events';

@Injectable({ providedIn: 'root' })
export class ExchangesApi {
  readonly accounts = signal<readonly ExchangeAccountData[]>([]);
  readonly liveStatus = signal<LiveStatus>('offline');
  readonly loading = signal(true);
  readonly errorMessage = signal<string | null>(null);
  readonly lastUpdated = signal<string | null>(null);

  private socketClient: ReconnectingWebSocketClient | null = null;
  private consumers = 0;

  connect(): () => void {
    this.consumers += 1;
    this.openSocket();

    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.consumers = Math.max(0, this.consumers - 1);
      if (this.consumers === 0) {
        this.disconnect();
      }
    };
  }

  refresh(): void {
    if (this.consumers === 0) {
      return;
    }
    this.disconnectSocket();
    this.openSocket();
  }

  private openSocket(): void {
    if (this.consumers === 0 || this.socketClient !== null) {
      return;
    }

    this.liveStatus.set('connecting');
    const client = createReconnectingWebSocket({
      createSocket: () => new WebSocket(WEBSOCKET_URL),
      reconnectDelayMs: exchangeReconnectDelayMs,
      resetBackoffOnOpen: true,
      onOpen: () => {
        this.liveStatus.set('live');
        this.errorMessage.set(null);
      },
      onMessage: (_socket, event) => {
        if (typeof event.data === 'string') {
          this.receiveSnapshot(event.data);
        }
      },
      onClose: () => {
        if (this.consumers > 0) {
          this.liveStatus.set('reconnecting');
        }
      },
      onError: () => {
        this.liveStatus.set('offline');
        this.errorMessage.set('The local Harvester WebSocket is unavailable.');
      },
      onReconnectScheduled: (attempt) => {
        this.liveStatus.set(exchangeReconnectStatus(attempt));
      },
      onReconnectAttempt: () => {
        this.liveStatus.set('reconnecting');
      },
      onConnectError: () => {
        this.liveStatus.set('offline');
        this.errorMessage.set('Cannot connect to local Harvester at 127.0.0.1:4201.');
      },
    });

    this.socketClient = client;
    client.start();
  }

  private receiveSnapshot(serializedMessage: string): void {
    const result = parseExchangeAccountsMessage(serializedMessage);
    if (result.kind === 'invalid-json') {
      this.errorMessage.set('Harvester sent an unreadable account snapshot.');
      return;
    }
    if (result.kind === 'ignored') {
      return;
    }

    this.accounts.set(result.accounts);
    this.loading.set(false);
    this.errorMessage.set(null);
    this.lastUpdated.set(result.observedAt);
  }

  private disconnectSocket(): void {
    this.socketClient?.stop();
    this.socketClient = null;
  }

  private disconnect(): void {
    this.disconnectSocket();
    this.liveStatus.set('offline');
  }
}
