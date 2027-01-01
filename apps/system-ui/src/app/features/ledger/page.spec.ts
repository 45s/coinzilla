import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { signal } from '@angular/core';

import { ExchangesApi } from '../exchanges/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LedgerComponent } from './page';


const exchangeAccountsApi = {
  accounts: signal([{
    providerInstanceId: 'binance-primary',
    providerType: 'binance',
    accountId: 'account-one',
    environment: 'testnet' as const,
    connected: true,
    accountSnapshot: {
      sourceTime: '2026-12-14T12:00:00.000Z',
      balances: [
        {
          asset: { code: 'USDT' },
          free: { amount: '100.25' },
          locked: { amount: '10.00' },
          total: { amount: '110.25' },
        },
        {
          asset: { code: 'DOGE' },
          free: { amount: '250' },
          locked: { amount: '0' },
          total: { amount: '250' },
        },
      ],
    },
    openOrders: [],
    errors: {},
  }]),
  liveStatus: signal('live'),
  loading: signal(false),
  errorMessage: signal(null),
  lastUpdated: signal('2026-12-14T12:00:00.000Z'),
  connect: vi.fn(() => () => {}),
};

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
    positions: [
      {
        environment: 'testnet',
        ...scope,
        marketId: 'binance:DOGEUSDT',
        symbol: 'DOGEUSDT',
        baseAssetCode: 'DOGE',
        quoteAssetCode: 'USDT',
        remainingQuantity: '1.00000000',
        averageEntryPrice: '10.00000000',
        remainingCostBasis: '10.00000000',
        currentPrice: '12.345678',
        unrealizedProfitLoss: '0.0004',
        valuationStatus: 'available' as const,
      },
      {
        environment: 'live',
        providerType: 'bitunix',
        providerInstanceId: 'bitunix-primary',
        accountId: 'account-two',
        marketId: 'bitunix:DOGEUSDT',
        symbol: 'DOGEUSDT',
        baseAssetCode: 'DOGE',
        quoteAssetCode: 'USDT',
        remainingQuantity: '3.00000000',
        averageEntryPrice: '0.10000000',
        remainingCostBasis: '0.30000000',
        currentPrice: '0.098765',
        unrealizedProfitLoss: '-0.123456',
        valuationStatus: 'available' as const,
      },
    ],
    executions: [],
    /* Legacy per-fill records are intentionally absent from compact Ledger snapshots. */

    syncStatuses: [],
  };
}


async function expectRequestEventually(http: HttpTestingController, url: string) {
  let request: ReturnType<HttpTestingController['expectOne']> | undefined;
  await vi.waitFor(() => {
    request = http.expectOne(url);
  });
  return request!;
}

function flushStorageStatus(http: HttpTestingController, state: 'connected' | 'not_configured' | 'unavailable' = 'connected', hasPositions = true): void {
  const checkedAt = '2026-11-30T10:00:00.000Z';
  const collections = {
    positions: hasPositions,
    orders: true,
    positionRebuilds: true,
    syncCursors: true,
    syncStatuses: true,
  };
  const createStoreStatus = ({
    provider,
    storeState,
    databaseName,
  }: {
    readonly provider: 'mongodb' | 'sqlite';
    readonly storeState: 'connected' | 'not_configured' | 'unavailable';
    readonly databaseName: string;
  }) => ({
    state: storeState,
    configured: storeState !== 'not_configured',
    provider,
    databaseName: storeState === 'not_configured' ? null : databaseName,
    checkedAt,
    latencyMs: storeState === 'connected' ? 8 : null,
    collections: storeState === 'connected' ? collections : null,
    errorCode: storeState === 'connected' ? null : 'LEDGER_STORE_NOT_CONFIGURED',
  });
  http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger/storage-status').flush({
    ok: true,
    data: {
      state,
      stores: {
        mongodb: createStoreStatus({
          provider: 'mongodb',
          storeState: state,
          databaseName: 'coinzilla_ledger',
        }),
        sqlite: createStoreStatus({
          provider: 'sqlite',
          storeState: 'connected',
          databaseName: 'harvester.db',
        }),
      },
      configuredStoreCount: state === 'not_configured' ? 1 : 2,
      connectedStoreCount: state === 'connected' ? 2 : 1,
      checkedAt,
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
        { provide: ExchangesApi, useValue: exchangeAccountsApi },
      ],
    }).compileComponents();

    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(LedgerComponent);
  });

  afterEach(() => {
    fixture?.destroy();
    vi.useRealTimers();
    try {
      http?.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  it('renders compact broker-history projections, active positions and database health', async () => {
    fixture.detectChanges();
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger')).flush({
      ok: true,
      data: createSnapshot(),
    });
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger/sync-status')).flush({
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

    const root = fixture.nativeElement as HTMLElement;
    const rendered = root.textContent ?? '';
    expect(rendered).toContain('Ledger');
    expect(rendered).toContain('DOGEUSDT');
    expect(rendered).toContain('5.000 USDT');
    expect(rendered).toContain('1.000 DOGE');
    expect(rendered).toContain('20.000 USDT');
    expect(rendered).not.toContain('trade-1');
    const openPositionsSection = Array.from(root.querySelectorAll('.ledger-panel'))
      .find((panel) => panel.querySelector('h2')?.textContent?.includes('Open positions'));
    expect(openPositionsSection?.textContent, 'Open positions must expose a broker column.').toContain('Broker');
    expect(openPositionsSection?.textContent, 'Binance must be displayed from the Binance provider identity.').toContain('Binance');
    expect(openPositionsSection?.textContent, 'Bitunix must be displayed from the Bitunix provider identity.').toContain('Bitunix');
    const openPositionRows = Array.from(openPositionsSection?.querySelectorAll('tbody tr') ?? []);
    expect(openPositionRows[0]?.querySelector('td:nth-child(2)')?.textContent?.trim(), 'The Binance broker column must align with the Binance position row.').toBe('Binance');
    expect(openPositionRows[1]?.querySelector('td:nth-child(2)')?.textContent?.trim(), 'The Bitunix broker column must align with the Bitunix position row.').toBe('Bitunix');
    expect(rendered).toContain('Database health');
    expect(rendered).toContain('MongoDB Ledger');
    expect(rendered).toContain('SQLite Trading History');
    expect(rendered).toContain('Connected');
    expect(rendered).toContain('Markets with history');
    expect(rendered).toContain('Open positions');
    expect(rendered).toContain('Pending / unresolved orders');
    expect(rendered).not.toContain('DEMO');

    const marketSummaryRow = root.querySelector('.ledger-table tbody tr');
    expect(marketSummaryRow?.querySelector('td:nth-child(3)')?.textContent, 'Market summary bought quantity and value must use three-decimal display precision.').toContain('2.000 DOGE');
    expect(marketSummaryRow?.querySelector('td:nth-child(7)')?.classList.contains('positive'), 'Positive realized P&L must use the same semantic positive color as Binance.').toBe(true);
    const openPositionRowsForFormatting = Array.from(openPositionsSection?.querySelectorAll('tbody tr') ?? []);
    expect(openPositionRowsForFormatting[0]?.querySelector('td:nth-child(3)')?.classList.contains('metric-quantity'), 'MongoDB position quantity must use the Binance quantity color.').toBe(true);
    expect(openPositionRowsForFormatting[0]?.querySelector('td:nth-child(4)')?.classList.contains('metric-cost'), 'MongoDB average entry must use the Binance cost color.').toBe(true);
    expect(openPositionRowsForFormatting[0]?.querySelector('td:nth-child(6)')?.classList.contains('metric-current'), 'Available MongoDB current prices must use the Binance current-price color.').toBe(true);
    expect(openPositionRowsForFormatting[0]?.querySelector('td:nth-child(7)')?.classList.contains('positive'), 'Positive MongoDB unrealized P&L must use the Binance positive color.').toBe(true);
    expect(openPositionRowsForFormatting[1]?.querySelector('td:nth-child(7)')?.classList.contains('negative'), 'Negative MongoDB unrealized P&L must use the Binance negative color.').toBe(true);
    expect(openPositionRowsForFormatting[0]?.textContent, 'MongoDB values smaller than the display precision must remain visible as non-zero.').toContain('<0.001 USDT');

    expect(root.querySelector('.ledger-page'), 'Ledger must retain its page root for compact layout rules.').not.toBeNull();
    expect(root.querySelector('.storage-panel'), 'MongoDB diagnostics must remain available in the compact storage panel.').not.toBeNull();
    expect(root.querySelector('.metrics-grid'), 'Execution summary metrics must remain visible in a compact row.').not.toBeNull();
    expect(root.querySelector('.sync-panel'), 'Broker synchronization status must remain visible in its compact panel.').not.toBeNull();
    expect(root.querySelector('.ledger-table'), 'The market accounting table must retain a stable compact table hook.').not.toBeNull();
  });


  it('starts a full broker-history rebuild through the same guarded Dashboard workflow', async () => {
    fixture.detectChanges();
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger')).flush({
      ok: true,
      data: createSnapshot(),
    });
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger/sync-status')).flush({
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

    const rebuildButton = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find((button: HTMLButtonElement) => button.textContent?.trim() === 'Rebuild history') as HTMLButtonElement;
    expect(rebuildButton.disabled).toBe(false);
    rebuildButton.click();
    fixture.detectChanges();

    const rebuildRequest = (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger/rebuild'));
    expect(rebuildRequest.request.method).toBe('POST');
    rebuildRequest.flush({
      ok: true,
      data: [{
        status: 'running',
        runId: 'rebuild-run-1',
        environment: 'testnet',
        providerIdentity: scope,
      }],
    });

    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger')).flush({
      ok: true,
      data: createSnapshot(),
    });
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger/sync-status')).flush({
      ok: true,
      data: [{
        environment: 'testnet',
        providerIdentity: scope,
        status: {
          runId: 'rebuild-run-1',
          status: 'running',
          startedAt: '2026-12-19T00:00:00.000Z',
          completedAt: null,
          marketsAttempted: [],
          marketsQueried: [],
          marketsFailed: [],
          ordersObserved: 0,
          fillsObserved: 0,
          fillsPersisted: 0,
          executionsInserted: 0,
          executionsDuplicate: 0,
          currentMarket: null,
          lastPersistedTradeId: null,
          lastExecutedAt: null,
          lastSuccessfulSyncAt: null,
          errorCode: null,
        },
      }],
    });
    flushStorageStatus(http);
    await vi.waitFor(() => expect(fixture.componentInstance.state().synchronizing).toBe(false));
  });

  it('separates persisted MongoDB positions from Binance execution-derived positions', async () => {
    fixture.detectChanges();
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger')).flush({
      ok: true,
      data: createSnapshot(),
    });
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger/sync-status')).flush({
      ok: true,
      data: [{ environment: 'testnet', providerIdentity: scope, status: null }],
    });
    flushStorageStatus(http);
    await vi.waitFor(() => expect(fixture.componentInstance.state().phase).toBe('ready'));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const mongoTab = Array.from(root.querySelectorAll('[role="tab"]'))
      .find((tab) => tab.textContent?.includes('Ledger Positions')) as HTMLButtonElement;
    const binanceTab = Array.from(root.querySelectorAll('[role="tab"]'))
      .find((tab) => tab.textContent?.trim() === 'Binance') as HTMLButtonElement;

    expect(mongoTab).toBeDefined();
    expect(mongoTab.getAttribute('aria-selected')).toBe('true');
    expect(binanceTab).toBeDefined();
    expect(root.textContent).toContain('Remaining cost basis');

    binanceTab.click();
    fixture.detectChanges();
    const positionsRequest = (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/exchanges/accounts/binance-primary/positions'));
    positionsRequest.flush({
      ok: true,
      data: {
        status: 'available',
        source: 'BINANCE_SPOT_EXECUTIONS',
        providerInstanceId: 'binance-primary',
        accountId: 'account-one',
        environment: 'testnet',
        historyStartTime: 0,
        marketsQueried: ['DOGEUSDT'],
        marketHistoryPagesComplete: true,
        marketUniverseComplete: false,
        complete: false,
        observedAt: '2026-12-14T12:01:00.000Z',
        errorCode: null,
        positions: [
          {
            symbol: 'DOGEUSDT',
            baseAssetCode: 'DOGE',
            quoteAssetCode: 'USDT',
            accountingStatus: 'available',
            positionStatus: 'open',
            errorCode: null,
            quantity: '1.25',
            totalBoughtQuantity: '2',
            totalSoldQuantity: '0.75',
            averagePrice: '10',
            invested: '12.5',
            currentPrice: '12',
            realizedProfitLoss: '2',
            unrealizedProfitLoss: '2.5',
            unrealizedProfitLossPercent: '20',
            fees: [{ assetCode: 'USDT', amount: '0.01' }],
            valuationStatus: 'available',
          },
          {
            symbol: 'ADAUSDT',
            baseAssetCode: 'ADA',
            quoteAssetCode: 'USDT',
            accountingStatus: 'available',
            positionStatus: 'open',
            errorCode: null,
            quantity: '5',
            totalBoughtQuantity: '5',
            totalSoldQuantity: '0',
            averagePrice: '0.5',
            invested: '2.5',
            currentPrice: '0.4',
            realizedProfitLoss: '0',
            unrealizedProfitLoss: '-0.5',
            unrealizedProfitLossPercent: '-20',
            fees: [],
            valuationStatus: 'available',
          },
          {
            symbol: 'XRPUSDT',
            baseAssetCode: 'XRP',
            quoteAssetCode: 'USDT',
            accountingStatus: 'available',
            positionStatus: 'open',
            errorCode: null,
            quantity: '0',
            totalBoughtQuantity: null,
            totalSoldQuantity: null,
            averagePrice: null,
            invested: null,
            currentPrice: null,
            realizedProfitLoss: null,
            unrealizedProfitLoss: null,
            unrealizedProfitLossPercent: null,
            fees: [],
            valuationStatus: 'unavailable',
          },
        ],
      },
    });
    await vi.waitFor(() => expect(
      fixture.componentInstance.binancePositions()['binance-primary']?.data,
      'Selecting the Binance tab must load its execution-derived positions exactly once.',
    ).toBeDefined());
    fixture.detectChanges();

    const rendered = root.textContent ?? '';
    expect(binanceTab.getAttribute('aria-selected')).toBe('true');
    expect(rendered).toContain('Binance Spot positions');
    expect(rendered).toContain('Broker');
    expect(rendered).toContain('DOGEUSDT');
    expect(rendered).toContain('1.250 DOGE');
    expect(rendered).toContain('2.000 DOGE');
    expect(rendered).toContain('0.750 DOGE');
    expect(rendered).toContain('Bought');
    expect(rendered).toContain('Sold');
    expect(rendered).toContain('10.000 USDT');
    expect(rendered).toContain('12.500 USDT');
    expect(rendered).toContain('12.000 USDT');
    expect(rendered).toContain('20.000%');
    expect(rendered).toContain('-20.000%');
    expect(rendered).toContain('2.500 USDT');
    expect(rendered).toContain('2.000 USDT');
    expect(rendered).toContain('-0.500 USDT');
    expect(rendered).toContain('0.010 USDT');
    expect(rendered).toContain('Account-wide history: incomplete');
    expect(rendered).not.toContain('MongoDB storage');
    expect(rendered).not.toContain('Binance Spot balances');
    expect(rendered).not.toContain('100.25');
    expect(rendered).not.toContain('110.25');

    const rows = Array.from(root.querySelectorAll('.binance-positions tbody tr'));
    expect(rows).toHaveLength(3);
    expect(rows[0]?.querySelector('td:nth-child(2)')?.textContent?.trim(), 'Binance-only execution rows must still identify their broker explicitly.').toBe('Binance');
    const positiveRow = rows[0];
    expect(positiveRow.querySelector('td:nth-child(3)')?.classList.contains('metric-quantity'), 'Quantity styling must remain on the quantity column after adding Broker.').toBe(true);
    expect(positiveRow.querySelector('td:nth-child(6)')?.classList.contains('metric-cost'), 'Average price styling must remain on its column after adding Broker.').toBe(true);
    expect(positiveRow.querySelector('td:nth-child(7)')?.classList.contains('metric-cost'), 'Invested cost styling must remain on its column after adding Broker.').toBe(true);
    expect(positiveRow.querySelector('td:nth-child(8)')?.classList.contains('metric-current'), 'Current price styling must remain on its column after adding Broker.').toBe(true);
    expect(positiveRow.querySelector('td:nth-child(11)')?.classList.contains('positive'), 'Realized PnL sign styling must remain aligned after adding Broker.').toBe(true);
    expect(positiveRow.querySelector('td:nth-child(10)')?.classList.contains('positive'), 'Unrealized PnL value styling must remain aligned after adding Broker.').toBe(true);
    expect(positiveRow.querySelector('td:nth-child(9)')?.classList.contains('positive'), 'Unrealized PnL percentage styling must remain aligned after adding Broker.').toBe(true);

    const negativeRow = rows[1];
    expect(negativeRow.querySelector('td:nth-child(3)')?.classList.contains('metric-quantity'), 'Negative position quantity must keep its quantity styling.').toBe(true);
    expect(negativeRow.querySelector('td:nth-child(9)')?.classList.contains('negative'), 'Negative PnL percentage must keep its sign styling.').toBe(true);
    expect(negativeRow.querySelector('td:nth-child(10)')?.classList.contains('negative'), 'Negative PnL value must keep its sign styling.').toBe(true);
    expect(negativeRow.querySelector('td:nth-child(11)')?.classList.contains('positive'), 'Positive realized PnL must keep its sign styling.').toBe(true);

    const unavailableValuesRow = rows[2];
    expect(unavailableValuesRow.querySelector('td:nth-child(6)')?.classList.contains('metric-cost'), 'Unavailable average price must not receive cost styling.').toBe(false);
    expect(unavailableValuesRow.querySelector('td:nth-child(7)')?.classList.contains('metric-cost'), 'Unavailable invested cost must not receive cost styling.').toBe(false);
    expect(unavailableValuesRow.querySelector('td:nth-child(8)')?.classList.contains('metric-current'), 'Unavailable current price must not receive current-price styling.').toBe(false);
    for (const column of [9, 10, 11]) {
      expect(unavailableValuesRow.querySelector(`td:nth-child(${column})`)?.classList.contains('positive'), 'Unavailable PnL fields must not be styled as positive.').toBe(false);
      expect(unavailableValuesRow.querySelector(`td:nth-child(${column})`)?.classList.contains('negative'), 'Unavailable PnL fields must not be styled as negative.').toBe(false);
    }
  });

  it('starts a one-shot sync and displays the returned account status', async () => {
    fixture.detectChanges();
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger')).flush({
      ok: true,
      data: createSnapshot(),
    });
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger/sync-status')).flush({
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

    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger/sync')).flush({
      ok: true,
      data: [{
        status: 'running',
        runId: 'run-1',
        environment: 'testnet',
        providerIdentity: scope,
      }],
    });
    await vi.waitFor(() => expect(fixture.componentInstance.state().syncResults).toHaveLength(1));
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger')).flush({
      ok: true,
      data: createSnapshot(),
    });
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger/sync-status')).flush({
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
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger')).flush({
      ok: false,
      error: {
        code: 'LEDGER_MONGODB_UNAVAILABLE',
        message: 'Ledger persistence is unavailable.',
      },
    }, {
      status: 503,
      statusText: 'Service Unavailable',
    });
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger/sync-status')).flush({
      ok: true,
      data: [],
    });
    flushStorageStatus(http);
    await vi.waitFor(() => expect(fixture.componentInstance.state().phase).toBe('error'));
    fixture.detectChanges();

    const rendered = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(rendered).toContain('Ledger is unavailable');
    expect(rendered).toContain('Database health');
    expect(rendered).toContain('Connected');
    expect(rendered).not.toContain('Markets tracked');
  });
});

describe('Ledger empty MongoDB state', () => {
  let fixture: ComponentFixture<LedgerComponent>;
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [LedgerComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), { provide: ExchangesApi, useValue: exchangeAccountsApi }],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(LedgerComponent);
  });

  afterEach(() => {
    fixture?.destroy();
    try {
      http?.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  it('shows actionable and sanitized MongoDB initialization diagnostics', async () => {
    fixture.detectChanges();
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger')).flush({
      ok: true,
      data: { marketSummaries: [], positions: [], executions: [], syncStatuses: [] },
    });
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger/sync-status')).flush({ ok: true, data: [] });
    http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger/storage-status').flush({
      ok: true,
      data: {
        state: 'initialization_failed',
        configured: true,
        databaseName: 'coinzilla_ledger',
        checkedAt: '2026-12-14T12:00:00.000Z',
        latencyMs: null,
        collections: null,
        errorCode: 'LEDGER_MONGODB_UNAVAILABLE',
        failedOperation: 'initialize',
        diagnostic: {
          errorName: 'DatabaseProviderError',
          errorCode: 'MONGO_UNAVAILABLE',
          causeChain: [{
            name: 'MongoServerError',
            code: 'AuthenticationFailed',
            message: 'Authentication rejected',
          }],
        },
        stores: {
          mongodb: {
            state: 'initialization_failed',
            configured: true,
            provider: 'mongodb',
            databaseName: 'coinzilla_ledger',
            checkedAt: '2026-11-30T10:00:00.000Z',
            latencyMs: null,
            collections: null,
            errorCode: 'LEDGER_MONGODB_INITIALIZATION_FAILED',
            failedOperation: 'initialize',
            diagnostic: {
              errorName: 'DatabaseProviderError',
              errorCode: 'MONGO_UNAVAILABLE',
              causeChain: [{
                name: 'MongoServerError',
                code: 'AuthenticationFailed',
                message: 'Authentication rejected',
              }],
            },
          },
          sqlite: {
            state: 'connected',
            configured: true,
            provider: 'sqlite',
            databaseName: 'harvester.db',
            checkedAt: '2026-11-30T10:00:00.000Z',
            latencyMs: 8,
            collections: {
              positions: true,
              orders: true,
              positionRebuilds: true,
              syncCursors: true,
              syncStatuses: true,
            },
            errorCode: null,
          },
        },
        configuredStoreCount: 2,
        connectedStoreCount: 1,
      },
    });
    await vi.waitFor(() => expect(fixture.componentInstance.state().phase).toBe('ready'));
    fixture.detectChanges();

    const rendered = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(rendered).toContain('MongoDB Ledger is unavailable');
    expect(rendered).toContain('operation: initialize');
    expect(rendered).toContain('MONGO_UNAVAILABLE');
    expect(rendered).toContain('AuthenticationFailed');
    expect(rendered).toContain('Authentication rejected');
  });

  it('distinguishes a connected empty database from an unavailable database', async () => {
    fixture.detectChanges();
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger')).flush({
      ok: true,
      data: { marketSummaries: [], positions: [], executions: [], syncStatuses: [] },
    });
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger/sync-status')).flush({ ok: true, data: [] });
    flushStorageStatus(http, 'connected', false);
    await vi.waitFor(() => expect(fixture.componentInstance.state().phase).toBe('ready'));
    fixture.detectChanges();

    const rendered = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(rendered).toContain('Connected');
    expect(rendered).toContain('No broker-confirmed fills are available in the configured history window.');
    expect(rendered).toContain('Sync history');
  });

  it('renders startup synchronization progress and the last durable execution checkpoint', async () => {
    fixture.detectChanges();
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger')).flush({
      ok: true,
      data: createSnapshot(),
    });
    (await expectRequestEventually(http, 'http://127.0.0.1:4201/api/v1/trading/ledger/sync-status')).flush({
      ok: true,
      data: [{
        environment: 'testnet',
        providerIdentity: scope,
        status: {
          runId: 'startup-run',
          status: 'running',
          startedAt: '2026-12-15T06:00:00.000Z',
          completedAt: null,
          marketsAttempted: ['DOGEUSDT'],
          marketsQueried: [],
          marketsFailed: [],
          ordersObserved: 2,
          fillsObserved: 1,
          fillsPersisted: 1,
          executionsInserted: 1,
          executionsDuplicate: 0,
          currentMarket: 'DOGEUSDT',
          lastPersistedTradeId: 'trade-17',
          lastExecutedAt: 1_800_000_000_000,
          lastSuccessfulSyncAt: '2026-12-14T06:00:00.000Z',
          errorCode: null,
        },
      }],
    });
    flushStorageStatus(http);
    await vi.waitFor(() => expect(fixture.componentInstance.state().phase).toBe('ready'));
    fixture.detectChanges();

    const rendered = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(rendered).toContain('Current market: DOGEUSDT');
    expect(rendered).toContain('Last saved trade: trade-17');
    expect(rendered).toContain('Last execution:');
    expect(rendered).toContain('Last successful sync:');
  });

});
