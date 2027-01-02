import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OpenOrdersComponent } from './page';
import { TradingConsoleHttpApi } from '../trading/infrastructure/trading-console-http-api';

class FakeWebSocket extends EventTarget {
  static instances: FakeWebSocket[] = [];

  readyState = 0;

  constructor(readonly url: string) {
    super();
    FakeWebSocket.instances.push(this);
  }

  open(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }

  receive(message: Readonly<Record<string, unknown>>): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }

  close(): void {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}

function createAccount(providerInstanceId: string, providerType: string, accountId: string, orders: readonly object[]) {
  return {
    providerInstanceId,
    providerType,
    accountId,
    environment: 'testnet',
    connected: true,
    accountSnapshot: null,
    openOrders: orders,
    errors: {},
  };
}

function createOrder(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    symbol: 'BTCUSDT',
    side: 'BUY',
    type: 'LIMIT',
    price: '65000.00000000',
    originalQuantity: '0.01000000',
    executedQuantity: '0.00400000',
    remainingQuantity: '0.00600000',
    status: 'PARTIALLY_FILLED',
    exchangeOrderId: 'exchange-order-1',
    clientOrderId: 'client-order-1',
    ...overrides,
  };
}

describe('OpenOrdersComponent', () => {
  let fixture: ComponentFixture<OpenOrdersComponent>;
  let mergeApi: { previewMergeOrders: ReturnType<typeof vi.fn>; mergeOrders: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
    mergeApi = {
      previewMergeOrders: vi.fn().mockResolvedValue({
        ok: true,
        data: {
          sourceOrders: [],
          replacement: {
            symbol: 'BTCUSDT',
            side: 'BUY',
            quantity: '0.012',
            price: '65500',
            timeInForce: 'GTC',
            sourceOrderIds: ['101', '102'],
          },
        },
      }),
      mergeOrders: vi.fn().mockResolvedValue({
        ok: true,
        data: {},
      }),
    };
    await TestBed.configureTestingModule({
      imports: [OpenOrdersComponent],
      providers: [{
        provide: TradingConsoleHttpApi,
        useValue: mergeApi,
      }],
    }).compileComponents();
    fixture = TestBed.createComponent(OpenOrdersComponent);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    vi.unstubAllGlobals();
  });

  function sendSnapshot(accounts: readonly object[]): void {
    const socket = FakeWebSocket.instances[0];
    expect(socket.url).toBe('ws://127.0.0.1:4201/api/v1/trading/events');
    socket.open();
    socket.receive({
      type: 'exchange-accounts.snapshot',
      observedAt: '2026-11-22T10:00:00.000Z',
      accounts,
    });
    fixture.detectChanges();
  }

  it('shows open orders grouped by CEX with full order details', () => {
    sendSnapshot([
      createAccount('binance-testnet', 'binance', 'primary', [createOrder()]),
      createAccount('bitunix-live', 'bitunix', 'secondary', [createOrder({
        symbol: 'ETHUSDT',
        side: 'SELL',
        status: 'NEW',
        exchangeOrderId: 'bitunix-order-2',
      })]),
    ]);

    expect(fixture.nativeElement.textContent).toContain('2 matching orders');
    expect(fixture.nativeElement.textContent).toContain('binance');
    expect(fixture.nativeElement.textContent).toContain('bitunix');
    expect(fixture.nativeElement.textContent).toContain('65000.00000000');

    const detailsButtons = fixture.nativeElement.querySelectorAll('.details-button') as NodeListOf<HTMLButtonElement>;
    detailsButtons[0].click();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('All available order fields');
    expect(fixture.nativeElement.textContent).toContain('exchange-order-1');
    expect(fixture.nativeElement.textContent).toContain('0.00600000');
  });

  it('selects Binance Spot orders and previews an authoritative merge from the Open Orders table', async () => {
    sendSnapshot([
      createAccount('binance-testnet', 'binance', 'primary', [
        createOrder({ exchangeOrderId: '101' }),
        createOrder({
          exchangeOrderId: '102',
          price: '66000.00000000',
        }),
      ]),
      createAccount('bitunix-live', 'bitunix', 'secondary', [
        createOrder({ exchangeOrderId: '201' }),
      ]),
    ]);

    const checkboxes = fixture.nativeElement.querySelectorAll('[data-testid="merge-order-checkbox"]') as NodeListOf<HTMLInputElement>;
    expect(checkboxes.length).toBe(2);
    checkboxes[0].click();
    checkboxes[1].click();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('2 orders selected');
    await fixture.componentInstance.previewMerge();
    fixture.detectChanges();

    expect(mergeApi.previewMergeOrders).toHaveBeenCalledWith(
      {
        broker: 'binance',
        marketType: 'spot',
        providerInstanceId: 'binance-testnet',
        accountId: 'primary',
        environment: 'testnet',
        symbol: 'BTCUSDT',
      },
      ['101', '102'],
    );
    expect(fixture.nativeElement.textContent).toContain('Verified replacement preview');
    expect(fixture.nativeElement.textContent).toContain('65500');
  });

  it('requires typed confirmation before requesting the Binance cancel-and-replace operation', async () => {
    sendSnapshot([
      createAccount('binance-testnet', 'binance', 'primary', [
        createOrder({ exchangeOrderId: '101' }),
        createOrder({ exchangeOrderId: '102' }),
      ]),
    ]);
    const checkboxes = fixture.nativeElement.querySelectorAll('[data-testid="merge-order-checkbox"]') as NodeListOf<HTMLInputElement>;
    checkboxes[0].click();
    checkboxes[1].click();
    await fixture.componentInstance.previewMerge();
    fixture.detectChanges();

    fixture.componentInstance.mergeConfirmation.set('MERGE SELECTED ORDERS');
    await fixture.componentInstance.executeMerge();
    fixture.detectChanges();

    expect(mergeApi.mergeOrders).toHaveBeenCalledWith(
      {
        broker: 'binance',
        marketType: 'spot',
        providerInstanceId: 'binance-testnet',
        accountId: 'primary',
        environment: 'testnet',
        symbol: 'BTCUSDT',
      },
      ['101', '102'],
    );
    expect(fixture.nativeElement.textContent).toContain('Merge completed and the replacement order was verified.');
  });

  it('locks Binance merge controls after an unknown mutation outcome', async () => {
    mergeApi.mergeOrders.mockResolvedValue({
      ok: false,
      mutationOutcome: 'UNKNOWN',
      error: {
        code: 'TRADING_CONSOLE_MERGE_REPLACEMENT_OUTCOME_UNKNOWN',
        message: 'Replacement outcome is unknown.',
      },
    });
    sendSnapshot([
      createAccount('binance-testnet', 'binance', 'primary', [
        createOrder({ exchangeOrderId: '101' }),
        createOrder({ exchangeOrderId: '102' }),
      ]),
    ]);
    const checkboxes = fixture.nativeElement.querySelectorAll('[data-testid="merge-order-checkbox"]') as NodeListOf<HTMLInputElement>;
    checkboxes[0].click();
    checkboxes[1].click();
    await fixture.componentInstance.previewMerge();
    fixture.componentInstance.mergeConfirmation.set('MERGE SELECTED ORDERS');
    await fixture.componentInstance.executeMerge();
    fixture.detectChanges();

    expect(fixture.componentInstance.mergeOutcomeUnknown()).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Do not retry');
    expect(fixture.nativeElement.querySelectorAll('[data-testid="merge-order-checkbox"]').length).toBe(0);
    expect((fixture.nativeElement.querySelector('button.merge-primary-button') as HTMLButtonElement).disabled).toBe(true);
  });

  it('filters orders by provider, symbol and side', () => {
    sendSnapshot([
      createAccount('binance-testnet', 'binance', 'primary', [createOrder()]),
      createAccount('bitunix-live', 'bitunix', 'secondary', [createOrder({
        symbol: 'ETHUSDT',
        side: 'SELL',
        exchangeOrderId: 'bitunix-order-2',
      })]),
    ]);

    const search = fixture.nativeElement.querySelector('[data-testid="order-search"]') as HTMLInputElement;
    search.value = 'ETHUSDT';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('1 matching orders');
    expect(fixture.nativeElement.textContent).toContain('ETHUSDT');
    expect(fixture.nativeElement.textContent).not.toContain('BTCUSDT');

    search.value = '';
    search.dispatchEvent(new Event('input'));
    const provider = fixture.nativeElement.querySelector('[data-testid="provider-filter"]') as HTMLSelectElement;
    provider.value = 'binance-testnet';
    provider.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('BTCUSDT');
    expect(fixture.nativeElement.textContent).not.toContain('ETHUSDT');
  });

  it('shows a truthful empty state when no connected account has open orders', () => {
    sendSnapshot([createAccount('binance-testnet', 'binance', 'primary', [])]);
    expect(fixture.nativeElement.textContent).toContain('No open orders match these filters');
  });

  it('does not render the redundant read-only footer disclaimers', () => {
    expect(fixture.nativeElement.textContent).not.toContain(
      'Read-only account-wide open orders from Harvester WebSocket snapshots. No exchange API calls or order mutations.',
    );
    expect(fixture.nativeElement.textContent).not.toContain(
      'Live open orders · Harvester WebSocket only · No order controls.',
    );
  });

  it('does not turn a failed open-order read into an empty order list', () => {
    sendSnapshot([{
      ...createAccount('binance-testnet', 'binance', 'primary', []),
      openOrders: null,
      errors: { openOrders: 'Open orders are unavailable.' },
    }]);
    expect(fixture.nativeElement.textContent).toContain('Open orders are unavailable.');
  });
});
