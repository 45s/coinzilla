import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LedgerComponent } from './page';

const scope = {
  providerType: 'binance',
  providerInstanceId: 'binance-primary',
  accountId: 'account-one',
};

function createSnapshot() {
  return {
    marketSummaries: [{
      environment: 'testnet',
      ...scope,
      marketId: 'binance:DOGEUSDT',
      symbol: 'DOGEUSDT',
      baseAssetCode: 'DOGE',
      quoteAssetCode: 'USDT',
      accountingStatus: 'available' as const,
      executionCount: 2,
      buyExecutionCount: 1,
      sellExecutionCount: 1,
      totalBoughtQuantity: '2.00000000',
      totalBoughtValue: '20.00000000',
      averageBuyPrice: '10.00000000',
      totalSoldQuantity: '1.00000000',
      totalSoldValue: '15.00000000',
      averageSellPrice: '15.00000000',
      realizedProfitLoss: '5.00000000',
      remainingQuantity: '1.00000000',
      remainingCostBasis: '10.00000000',
      averageEntryPrice: '10.00000000',
      hasActivePosition: true,
    }],
    positions: [{
      environment: 'testnet',
      ...scope,
      marketId: 'binance:DOGEUSDT',
      symbol: 'DOGEUSDT',
      baseAssetCode: 'DOGE',
      quoteAssetCode: 'USDT',
      remainingQuantity: '1.00000000',
      averageEntryPrice: '10.00000000',
      remainingCostBasis: '10.00000000',
      currentPrice: null,
      unrealizedProfitLoss: null,
      valuationStatus: 'unavailable' as const,
    }],
    executions: [{
      id: 'execution-1',
      environment: 'testnet',
      ...scope,
      marketId: 'binance:DOGEUSDT',
      market: {
        id: 'binance:DOGEUSDT',
        venue: 'binance',
        symbol: 'DOGEUSDT',
        baseAsset: { id: 'asset:DOGE', code: 'DOGE' },
        quoteAsset: { id: 'asset:USDT', code: 'USDT' },
      },
      symbol: 'DOGEUSDT',
      tradeId: 'trade-1',
      brokerOrderId: 'order-1',
      clientOrderId: null,
      side: 'BUY' as const,
      price: { amount: '10.00000000', asset: { id: 'asset:USDT', code: 'USDT' } },
      quantity: { amount: '2.00000000', asset: { id: 'asset:DOGE', code: 'DOGE' } },
      quoteQuantity: { amount: '20.00000000', asset: { id: 'asset:USDT', code: 'USDT' } },
      liquidityRole: null,
      commissionStatus: 'COMPLETE',
      executedAt: 1_795_000_000_000,
      commissions: [],
    }],
    syncStatuses: [],
  };
}


function flushStorageStatus(http: HttpTestingController, state: 'connected' | 'not_configured' | 'unavailable' = 'connected', hasExecutions = true): void {
  http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger/storage-status').flush({
    ok: true,
    data: {
      state,
      configured: state !== 'not_configured',
      databaseName: state === 'not_configured' ? null : 'coinzilla_ledger',
      checkedAt: '2026-11-30T10:00:00.000Z',
      latencyMs: state === 'connected' ? 8 : null,
      collections: state === 'connected'
        ? { executions: hasExecutions, orders: true, syncCursors: true, syncStatuses: true }
        : null,
      errorCode: state === 'connected' ? null : 'LEDGER_MONGODB_NOT_CONFIGURED',
    },
  });
}

describe('LedgerComponent', () => {
  let fixture: ComponentFixture<LedgerComponent>;
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [LedgerComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    }).compileComponents();

    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(LedgerComponent);
  });

  afterEach(() => {
    fixture.destroy();
    http.verify();
    TestBed.resetTestingModule();
  });

  it('renders persisted market accounting, active positions and execution history', async () => {
    fixture.detectChanges();
    http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger').flush({
      ok: true,
      data: createSnapshot(),
    });
    http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger/sync-status').flush({
      ok: true,
      data: [{
        environment: 'testnet',
        providerIdentity: scope,
        status: null,
      }],
    });
    flushStorageStatus(http);
    await vi.waitFor(() => expect(fixture.componentInstance.state().phase).toBe('ready'));
    fixture.detectChanges();

    const rendered = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(rendered).toContain('Ledger');
    expect(rendered).toContain('DOGEUSDT');
    expect(rendered).toContain('5.00000000 USDT');
    expect(rendered).toContain('1.00000000 DOGE');
    expect(rendered).toContain('20.00000000 USDT');
    expect(rendered).toContain('COMPLETE');
    expect(rendered).toContain('MongoDB storage');
    expect(rendered).toContain('Connected');
    expect(rendered).toContain('Total executions');
    expect(rendered).toContain('BUY executions');
    expect(rendered).toContain('SELL executions');
    expect(rendered).not.toContain('DEMO');
  });

  it('starts a one-shot sync and displays the returned account status', async () => {
    fixture.detectChanges();
    http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger').flush({
      ok: true,
      data: createSnapshot(),
    });
    http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger/sync-status').flush({
      ok: true,
      data: [{
        environment: 'testnet',
        providerIdentity: scope,
        status: null,
      }],
    });
    flushStorageStatus(http);
    await vi.waitFor(() => expect(fixture.componentInstance.state().phase).toBe('ready'));
    fixture.detectChanges();

    const syncButton = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Sync history')) as HTMLButtonElement;
    expect(syncButton.disabled).toBe(false);
    syncButton.click();
    fixture.detectChanges();

    http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger/sync').flush({
      ok: true,
      data: [{
        status: 'running',
        runId: 'run-1',
        environment: 'testnet',
        providerIdentity: scope,
      }],
    });
    await vi.waitFor(() => expect(fixture.componentInstance.state().syncResults).toHaveLength(1));
    http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger').flush({
      ok: true,
      data: createSnapshot(),
    });
    http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger/sync-status').flush({
      ok: true,
      data: [{
        environment: 'testnet',
        providerIdentity: scope,
        status: {
          runId: 'run-1',
          status: 'running',
          startedAt: '2026-11-30T10:00:00.000Z',
          completedAt: null,
          marketsAttempted: [],
          marketsQueried: [],
          marketsFailed: [],
          ordersObserved: 0,
          fillsObserved: 0,
          fillsPersisted: 0,
          executionsInserted: 0,
          executionsDuplicate: 0,
          errorCode: null,
        },
      }],
    });
    flushStorageStatus(http);
    await vi.waitFor(() => expect(fixture.componentInstance.syncStatuses()[0]?.status?.status).toBe('running'));
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Running');
  });

  it('shows unavailable API state instead of fabricated zero records', async () => {
    fixture.detectChanges();
    http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger').flush({
      ok: false,
      error: {
        code: 'LEDGER_MONGODB_UNAVAILABLE',
        message: 'Ledger persistence is unavailable.',
      },
    }, {
      status: 503,
      statusText: 'Service Unavailable',
    });
    http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger/sync-status').flush({
      ok: true,
      data: [],
    });
    flushStorageStatus(http);
    await vi.waitFor(() => expect(fixture.componentInstance.state().phase).toBe('error'));
    fixture.detectChanges();

    const rendered = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(rendered).toContain('Ledger is unavailable');
    expect(rendered).toContain('MongoDB storage');
    expect(rendered).toContain('Connected');
    expect(rendered).not.toContain('Markets tracked');
  });

  it('refreshes persisted executions while the Ledger page remains open', async () => {
    vi.useFakeTimers();
    try {
      fixture.detectChanges();
      http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger').flush({
        ok: true,
        data: createSnapshot(),
      });
      http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger/sync-status').flush({
        ok: true,
        data: [],
      });
      flushStorageStatus(http);
      await fixture.whenStable();

      await vi.advanceTimersByTimeAsync(5_000);
      http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger').flush({
        ok: true,
        data: createSnapshot(),
      });
      http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger/sync-status').flush({
        ok: true,
        data: [],
      });
      await fixture.whenStable();

      expect(fixture.componentInstance.state().phase).toBe('ready');
    } finally {
      vi.useRealTimers();
    }
  });

});


describe('Ledger empty MongoDB state', () => {
  let fixture: ComponentFixture<LedgerComponent>;
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [LedgerComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(LedgerComponent);
  });

  afterEach(() => {
    fixture.destroy();
    http.verify();
    TestBed.resetTestingModule();
  });

  it('distinguishes a connected empty database from an unavailable database', async () => {
    fixture.detectChanges();
    http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger').flush({
      ok: true,
      data: { marketSummaries: [], positions: [], executions: [], syncStatuses: [] },
    });
    http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger/sync-status').flush({ ok: true, data: [] });
    flushStorageStatus(http, 'connected', false);
    await vi.waitFor(() => expect(fixture.componentInstance.state().phase).toBe('ready'));
    fixture.detectChanges();

    const rendered = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(rendered).toContain('Connected');
    expect(rendered).toContain('no executions have been imported yet');
    expect(rendered).toContain('Sync history');
  });
});
