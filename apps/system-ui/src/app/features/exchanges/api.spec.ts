import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ExchangesApi } from './api';
import type { ExchangeAccountData } from './contracts';

class MockWebSocket extends EventTarget {
  static instances: MockWebSocket[] = [];
  readyState = 0;

  constructor(readonly url: string) {
    super();
    MockWebSocket.instances.push(this);
  }

  open(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }

  sendMessage(data: string): void {
    const event = new Event('message');
    Object.defineProperty(event, 'data', { value: data });
    this.dispatchEvent(event);
  }

  close(): void {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}

const account: ExchangeAccountData = {
  providerInstanceId: 'binance-live',
  providerType: 'binance',
  accountId: 'primary',
  environment: 'live',
  connected: true,
  accountSnapshot: {
    sourceTime: '2026-11-29T12:00:00.000Z',
    balances: [],
  },
  openOrders: [],
  errors: {},
};

describe('ExchangesApi infrastructure adapter', () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('publishes validated snapshots and releases the socket on final disconnect', () => {
    const api = new ExchangesApi();
    const release = api.connect();
    const socket = MockWebSocket.instances[0];

    expect(socket?.url).toBe('ws://127.0.0.1:4201/api/v1/trading/events');
    expect(api.liveStatus()).toBe('connecting');
    socket?.open();
    expect(api.liveStatus()).toBe('live');

    socket?.sendMessage(JSON.stringify({
      type: 'exchange-accounts.snapshot',
      observedAt: '2026-11-29T12:00:00.000Z',
      accounts: [account],
    }));

    expect(api.accounts()).toEqual([account]);
    expect(api.loading()).toBe(false);
    expect(api.lastUpdated()).toBe('2026-11-29T12:00:00.000Z');
    expect(api.errorMessage()).toBeNull();

    release();
    release();
    expect(socket?.readyState).toBe(3);
    expect(api.liveStatus()).toBe('offline');
  });

  it('shares one connection between consumers and disconnects only after the last release', () => {
    const api = new ExchangesApi();
    const releaseFirst = api.connect();
    const releaseSecond = api.connect();
    const socket = MockWebSocket.instances[0];

    expect(MockWebSocket.instances).toHaveLength(1);
    releaseFirst();
    expect(socket?.readyState).toBe(0);
    releaseSecond();
    expect(socket?.readyState).toBe(3);
  });

  it('restarts the active connection when explicitly refreshed', () => {
    const api = new ExchangesApi();
    const release = api.connect();
    const firstSocket = MockWebSocket.instances[0];
    firstSocket?.open();

    api.refresh();

    expect(firstSocket?.readyState).toBe(3);
    expect(MockWebSocket.instances).toHaveLength(2);
    expect(api.liveStatus()).toBe('connecting');
    MockWebSocket.instances[1]?.open();
    expect(api.liveStatus()).toBe('live');
    release();
  });

  it('reports malformed JSON without replacing the last valid snapshot', () => {
    const api = new ExchangesApi();
    const release = api.connect();
    const socket = MockWebSocket.instances[0];
    socket?.open();
    socket?.sendMessage(JSON.stringify({
      type: 'exchange-accounts.snapshot',
      observedAt: '2026-11-29T12:00:00.000Z',
      accounts: [account],
    }));

    socket?.sendMessage('{broken');

    expect(api.accounts()).toEqual([account]);
    expect(api.errorMessage()).toBe('Harvester sent an unreadable account snapshot.');
    release();
  });

  it('applies pushed order lifecycle snapshots immediately without reconnecting or polling', () => {
    const api = new ExchangesApi();
    const release = api.connect();
    const socket = MockWebSocket.instances[0];
    socket?.open();
    socket?.sendMessage(JSON.stringify({
      type: 'exchange-accounts.snapshot',
      observedAt: '2026-11-29T12:00:00.000Z',
      accounts: [account],
    }));

    const updatedAccount: ExchangeAccountData = {
      ...account,
      openOrders: [{
        symbol: 'BTCUSDT',
        side: 'BUY',
        status: 'PARTIALLY_FILLED',
        executedQuantity: '0.004',
        remainingQuantity: '0.006',
      }],
    };
    socket?.sendMessage(JSON.stringify({
      type: 'exchange-accounts.updated',
      observedAt: '2026-11-29T12:00:01.000Z',
      accounts: [updatedAccount],
    }));

    expect(api.accounts()).toEqual([updatedAccount]);
    expect(api.lastUpdated()).toBe('2026-11-29T12:00:01.000Z');
    expect(api.liveStatus()).toBe('live');
    expect(MockWebSocket.instances).toHaveLength(1);
    release();
  });

});
