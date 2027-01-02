import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { TradingComponent } from './page';
import type { TradingConsoleWorkspace } from './application/trading-console-controller';

const BASE = 'http://127.0.0.1:4201/api/v1/trading/console/bitunix/futures';
async function flushApplicationWorkflows(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function findButton(root: HTMLElement, label: string): HTMLButtonElement {
  const button = Array.from(root.querySelectorAll<HTMLButtonElement>('button'))
    .find((candidate) => candidate.textContent?.includes(label));
  if (!button) {
    throw new Error(`Expected a button containing: ${label}`);
  }
  return button;
}

const workspace: TradingConsoleWorkspace = {
  provider: 'bitunix',
  marketType: 'futures',
  symbol: 'XAGUSDT',
  environment: 'live',
  connected: true,
  userDataReady: true,
  allowLiveOrderMutations: true,
  orderMutationState: 'READY',
  observedAt: new Date().toISOString(),
  data: {
    markets: { ok: true, data: [{ symbol: 'XAGUSDT' }] },
    balances: { ok: true, data: [] },
    positions: { ok: true, data: [] },
    orders: { ok: true, data: [] },
    tradingSettings: { ok: true, data: {} },
  },
};

describe('TradingComponent', () => {
  let http: HttpTestingController;

  afterEach(() => {
    try {
      http?.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  async function createFixture(snapshot: TradingConsoleWorkspace = workspace) {
    snapshot = { ...snapshot, observedAt: new Date().toISOString() };
    await TestBed.configureTestingModule({
      imports: [TradingComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(TradingComponent);
    fixture.detectChanges();
    http.expectOne(`${BASE}/workspace`).flush({ ok: true, data: snapshot });
    await flushApplicationWorkflows();
    fixture.detectChanges();
    return fixture;
  }

  it('loads the actual Bitunix Futures workspace and LIVE-only boundary', async () => {
    const fixture = await createFixture();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';

    expect(text, 'The manual trading page must not expose a fabricated exchange environment field.').not.toContain('exchange environment');
    expect(text, 'The page must not show the obsolete generic order lock banner.').not.toContain('ORDER ENTRY LOCKED');
    expect(text, 'The configuration must show the market selector and the selected exchange symbol separately.').toContain('Market / Symbol');
    expect((fixture.nativeElement as HTMLElement).querySelector('.market-selector select')?.textContent, 'The selected live catalog symbol must be present in the market options.').toContain('XAGUSDT');
    expect(text, 'A reconciled private user-data session must be visible.').toContain('RECONCILED');
    expect(text, 'The selected broker must be visible in the operator configuration.').toContain('Bitunix');
  });

  it('does not show empty quantity and limit-price errors before order entry starts', async () => {
    const fixture = await createFixture();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text, 'An untouched empty quantity field must not appear as a validation error on initial load.').not.toContain('Enter a positive contract quantity.');
    expect(text, 'An untouched empty limit-price field must not appear as a validation error on initial load.').not.toContain('Enter a positive limit price.');
  });

  it('shows visible feedback when copying diagnostics cannot be completed', async () => {
    const fixture = await createFixture();
    await fixture.componentInstance.copyAll();
    fixture.detectChanges();
    const feedback = (fixture.nativeElement as HTMLElement).querySelector('.copy-feedback[role="status"]');
    expect(feedback?.textContent, 'A failed copy action must announce a visible accessible status message.').toContain('Copy failed.');
  });

  it('defaults every new manual order to LIMIT and always exposes market selection', async () => {
    const fixture = await createFixture();
    const root = fixture.nativeElement as HTMLElement;
    const orderType = Array.from(root.querySelectorAll('label'))
      .find((label) => label.textContent?.includes('Order type'))
      ?.querySelector('select') as HTMLSelectElement;
    const marketSelector = root.querySelector(
      '.market-selector select[aria-label="Select trading market"]',
    ) as HTMLSelectElement;

    expect(orderType.value).toBe('LIMIT');
    expect(marketSelector, 'Market selection must use a native, non-editable dropdown').toBeTruthy();
    expect(marketSelector.value).toBe('XAGUSDT');
    expect(root.querySelector('.market-selector input[aria-label="Search markets"]'), 'The selector must provide a search input while selection remains restricted to catalog options.').not.toBeNull();
    expect(root.querySelector('.warning')).toBeNull();
  });

  it('does not expose a separate review button or confirmation modal', async () => {
    const fixture = await createFixture();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent, 'The obsolete Review live order action must be removed.').not.toContain('Review live order');
    expect(root.querySelector('.confirm'), 'A separate confirmation modal must not interrupt the explicit Buy/Sell action.').toBeNull();
    expect(findButton(root, 'BUY / LONG'), 'The configured order must be directly submittable with an explicit Buy action.').toBeTruthy();
    expect(findButton(root, 'SELL / SHORT'), 'The configured order must be directly submittable with an explicit Sell action.').toBeTruthy();
  });

  it('shows current leverage and margin mode and applies balance sizing presets', async () => {
    const snapshot = {
      ...workspace,
      data: {
        ...workspace.data,
        balances: { ok: true, data: [{ free: { amount: '100.00', asset: { code: 'USDT' } } }] },
        prices: { ok: true, data: { symbol: 'XAGUSDT', price: '100', markPrice: '100' } },
        symbolFilters: { ok: true, data: { basePrecision: 3, minTradeVolume: '0.001' } },
        tradingSettings: {
          ok: true,
          data: [{ symbol: 'XAGUSDT', marginMode: 'CROSS', leverage: 10, longLeverage: 10, shortLeverage: 5 }],
        },
      },
    };
    const fixture = await createFixture(snapshot);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain('LONG 10x / SHORT 5x');
    expect(root.textContent).toContain('CROSS');
    expect(root.querySelectorAll('.sizing-presets button')).toHaveLength(7);

    findButton(root, '25%').click();
    fixture.detectChanges();
    const quantity = root.querySelector('input[inputmode="decimal"]') as HTMLInputElement;
    expect(quantity.value).toBe('2.5');
    expect(root.textContent).toContain('25 USDT initial-margin budget');
  });

  it('submits one exact-decimal order directly from the explicit Buy action', async () => {
    const fixture = await createFixture();
    const quantity = fixture.nativeElement.querySelector('input[inputmode="decimal"]') as HTMLInputElement;
    quantity.value = '1.25';
    quantity.dispatchEvent(new Event('input'));
    const price = fixture.nativeElement.querySelectorAll('input[inputmode="decimal"]')[1] as HTMLInputElement;
    price.value = '25.50';
    price.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    findButton(fixture.nativeElement as HTMLElement, 'BUY / LONG').click();

    const orderRequest = http.expectOne(`${BASE}/orders`);
    expect(orderRequest.request.body.side, 'The Buy action must submit BUY rather than merely changing a selected side.').toBe('BUY');
    expect(orderRequest.request.body.qty, 'The order quantity must preserve its exact decimal string.').toBe('1.25');
    expect(orderRequest.request.body.symbol, 'The order must use the selected exchange-listed symbol.').toBe('XAGUSDT');
    expect(orderRequest.request.body.clientId.length, 'Every direct submission must carry a bounded unique client ID.').toBeLessThanOrEqual(32);
    orderRequest.flush({
      ok: true,
      data: { orderId: 'manual-1' },
      mutationOutcome: 'CONFIRMED',
      orderOutcome: 'ACCEPTED',
    });

    await flushApplicationWorkflows();
    http.expectOne(`${BASE}/workspace?symbol=XAGUSDT`).flush({
      ok: true,
      data: { ...workspace, orderMutationState: 'RECONCILIATION_REQUIRED' },
    });
    await flushApplicationWorkflows();
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).textContent).toContain('RECONCILIATION_REQUIRED');
  });

  it('shows the top-level private-session startup error in Trading diagnostics', async () => {
    const fixture = await createFixture({
      ...workspace,
      userDataReady: false,
      orderMutationState: 'RECONCILIATION_REQUIRED',
      status: {
        available: true,
        connected: true,
        userDataReady: false,
        orderMutationState: 'RECONCILIATION_REQUIRED',
        startupError: {
          code: 'BITUNIX_FUTURES_PRIVATE_SESSION_FAILED',
          message: 'Private user-data subscription failed: invalid API key permissions.',
        },
      },
    });
    const root = fixture.nativeElement as HTMLElement;

    expect(root.textContent).toContain(
      'Private user-data session is not ready: BITUNIX_FUTURES_PRIVATE_SESSION_FAILED: Private user-data subscription failed: invalid API key permissions.',
    );
  });

  it('requires private-session reconciliation to clear the order gate', async () => {
    const fixture = await createFixture({
      ...workspace,
      orderMutationState: 'RECONCILIATION_REQUIRED',
    });

    const reconcile = findButton(fixture.nativeElement as HTMLElement, 'Retry private-session reconciliation');
    reconcile.click();

    http.expectOne(`${BASE}/reconcile`).flush({
      ok: true,
      data: { reconciled: true },
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    http.expectOne(`${BASE}/workspace?symbol=XAGUSDT`).flush({ ok: true, data: workspace });
    await flushApplicationWorkflows();
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).textContent).toContain('READY');
  });

  it('loads Binance Spot open orders and completes the merge from the Trading page', async () => {
    const fixture = await createFixture();
    const root = fixture.nativeElement as HTMLElement;
    const binanceBase = 'http://127.0.0.1:4201/api/v1/trading/console/binance/spot';
    const broker = root.querySelector('.selectors select') as HTMLSelectElement;
    broker.value = 'binance';
    broker.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const initialWorkspace = http.expectOne(`${binanceBase}/workspace`);
    initialWorkspace.flush({
      ok: true,
      data: {
        provider: 'binance',
        marketType: 'spot',
        providerInstanceId: 'binance-testnet',
        accountId: 'primary',
        environment: 'testnet',
        connected: true,
        userDataReady: true,
        allowLiveOrderMutations: true,
        orderMutationState: 'READY',
        mergeAvailable: true,
        reconciliationSupported: false,
        observedAt: new Date().toISOString(),
        data: {
          markets: { ok: true, data: [{ symbol: 'BTCUSDT' }] },
          mergeableOrders: { ok: true, data: [] },
        },
      },
    });
    await flushApplicationWorkflows();
    fixture.detectChanges();

    const market = root.querySelector('.market-selector select') as HTMLSelectElement;
    market.value = 'BTCUSDT';
    market.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    http.expectOne(`${binanceBase}/workspace?symbol=BTCUSDT`).flush({
      ok: true,
      data: {
        provider: 'binance',
        marketType: 'spot',
        providerInstanceId: 'binance-testnet',
        accountId: 'primary',
        environment: 'testnet',
        symbol: 'BTCUSDT',
        connected: true,
        userDataReady: true,
        allowLiveOrderMutations: true,
        orderMutationState: 'READY',
        mergeAvailable: true,
        reconciliationSupported: false,
        observedAt: new Date().toISOString(),
        data: {
          markets: { ok: true, data: [{ symbol: 'BTCUSDT' }] },
          mergeableOrders: {
            ok: true,
            data: ['101', '102'].map((brokerOrderId) => ({
              brokerOrderId,
              providerInstanceId: 'binance-testnet',
              accountId: 'primary',
              environment: 'testnet',
              symbol: 'BTCUSDT',
              side: 'BUY',
              type: 'LIMIT',
              status: 'OPEN',
              remainingQuantity: '0.001',
              limitPrice: '65000',
              timeInForce: 'GTC',
            })),
          },
        },
      },
    });
    await flushApplicationWorkflows();
    fixture.detectChanges();

    const checkboxes = Array.from(root.querySelectorAll<HTMLInputElement>('.merge-order input[type="checkbox"]'));
    expect(checkboxes).toHaveLength(2);
    for (const checkbox of checkboxes) {
      checkbox.checked = true;
      checkbox.dispatchEvent(new Event('change'));
    }
    fixture.detectChanges();
    findButton(root, 'Preview merge').click();

    const previewRequest = http.expectOne(`${binanceBase}/merge-preview`);
    expect(previewRequest.request.body.sourceOrderIds).toEqual(['101', '102']);
    expect(previewRequest.request.body.providerInstanceId).toBe('binance-testnet');
    expect(previewRequest.request.body.accountId).toBe('primary');
    expect(previewRequest.request.body.environment).toBe('testnet');
    previewRequest.flush({
      ok: true,
      data: {
        sourceOrders: [],
        replacement: {
          symbol: 'BTCUSDT',
          side: 'BUY',
          quantity: '0.002',
          price: '65000',
          timeInForce: 'GTC',
          sourceOrderIds: ['101', '102'],
        },
      },
    });
    await flushApplicationWorkflows();
    fixture.detectChanges();

    const confirmation = root.querySelector('.merge-confirmation input') as HTMLInputElement;
    confirmation.value = 'MERGE SELECTED ORDERS';
    confirmation.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    findButton(root, 'Cancel sources and place replacement').click();

    const mergeRequest = http.expectOne(`${binanceBase}/merge`);
    expect(mergeRequest.request.body.sourceOrderIds).toEqual(['101', '102']);
    expect(mergeRequest.request.body.confirmation).toBe('MERGE SELECTED ORDERS');
    mergeRequest.flush({
      ok: true,
      data: { replacementOrder: { brokerOrderId: '201' } },
      mutationOutcome: 'CONFIRMED',
      orderOutcome: 'CONFIRMED',
    });
    await flushApplicationWorkflows();
    http.expectOne(`${binanceBase}/workspace?symbol=BTCUSDT`).flush({
      ok: true,
      data: {
        provider: 'binance',
        marketType: 'spot',
        providerInstanceId: 'binance-testnet',
        accountId: 'primary',
        environment: 'testnet',
        symbol: 'BTCUSDT',
        connected: true,
        userDataReady: true,
        allowLiveOrderMutations: true,
        orderMutationState: 'READY',
        mergeAvailable: true,
        reconciliationSupported: false,
        observedAt: new Date().toISOString(),
        data: {
          markets: { ok: true, data: [{ symbol: 'BTCUSDT' }] },
          mergeableOrders: { ok: true, data: [] },
        },
      },
    });
    await flushApplicationWorkflows();
    fixture.detectChanges();

    expect(root.textContent).toContain('Replacement order confirmed');
  });

  it('selects any active Futures market and reconciles that market before order entry', async () => {
    const snapshot = {
      ...workspace,
      data: {
        ...workspace.data,
        markets: { ok: true, data: [{ symbol: 'XAGUSDT' }, { symbol: 'BTCUSDT' }] },
      },
    };
    const fixture = await createFixture(snapshot);
    const marketSelect = fixture.nativeElement.querySelector(
      '.market-selector select[aria-label="Select trading market"]',
    ) as HTMLSelectElement;
    marketSelect.value = 'BTCUSDT';
    marketSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    http.expectOne(`${BASE}/workspace?symbol=BTCUSDT`).flush({
      ok: true,
      data: { ...snapshot, symbol: 'BTCUSDT', orderMutationState: 'RECONCILIATION_REQUIRED' },
    });
    await flushApplicationWorkflows();
    fixture.detectChanges();

    findButton(fixture.nativeElement as HTMLElement, 'Retry private-session reconciliation').click();
    const reconciliation = http.expectOne(`${BASE}/reconcile`);
    expect(reconciliation.request.body.symbol).toBe('BTCUSDT');
    reconciliation.flush({ ok: true, data: { reconciled: true } });
    await flushApplicationWorkflows();
    http.expectOne(`${BASE}/workspace?symbol=BTCUSDT`).flush({
      ok: true,
      data: { ...snapshot, symbol: 'BTCUSDT', orderMutationState: 'READY' },
    });
    await flushApplicationWorkflows();
    fixture.detectChanges();

    const quantity = fixture.nativeElement.querySelector(
      'input[inputmode="decimal"]',
    ) as HTMLInputElement;
    quantity.value = '0.5';
    quantity.dispatchEvent(new Event('input'));
    const price = fixture.nativeElement.querySelectorAll('input[inputmode="decimal"]')[1] as HTMLInputElement;
    price.value = '25.50';
    price.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    findButton(fixture.nativeElement as HTMLElement, 'SELL / SHORT').click();

    const order = http.expectOne(`${BASE}/orders`);
    expect(order.request.body.symbol).toBe('BTCUSDT');
    expect(order.request.body.qty).toBe('0.5');
    order.flush({
      ok: true,
      data: { orderId: 'manual-btc-1' },
      mutationOutcome: 'CONFIRMED',
      orderOutcome: 'ACCEPTED',
    });
    await flushApplicationWorkflows();
    http.expectOne(`${BASE}/workspace?symbol=BTCUSDT`).flush({
      ok: true,
      data: { ...snapshot, symbol: 'BTCUSDT', orderMutationState: 'RECONCILIATION_REQUIRED' },
    });
    await flushApplicationWorkflows();
  });

  it('shows only live catalog symbols in a non-editable market dropdown', async () => {
    const snapshot = {
      ...workspace,
      data: {
        ...workspace.data,
        markets: { ok: true, data: [{ symbol: 'XAGUSDT' }, { symbol: 'BTCUSDT' }, { symbol: 'ETHUSDT' }] },
      },
    };
    const fixture = await createFixture(snapshot);
    const root = fixture.nativeElement as HTMLElement;
    const marketSelect = root.querySelector(
      '.market-selector select[aria-label="Select trading market"]',
    ) as HTMLSelectElement;
    const options = Array.from(marketSelect.options).map((option) => option.value);

    expect(marketSelect.tagName).toBe('SELECT');
    expect(options).toEqual(['XAGUSDT', 'BTCUSDT', 'ETHUSDT']);
    expect(root.querySelector('.market-selector input[aria-label="Search markets"]'), 'The market selector must expose search rather than free-form symbol entry.').not.toBeNull();
    expect(root.querySelector('.market-selector datalist')).toBeNull();
  });

  it('disables market selection when the live catalog is unavailable', async () => {
    const snapshot = {
      ...workspace,
      data: { ...workspace.data, markets: { ok: false, data: [{ symbol: 'UNVERIFIEDUSDT' }] } },
    };
    const fixture = await createFixture(snapshot);
    const marketSelect = fixture.nativeElement.querySelector(
      '.market-selector select[aria-label="Select trading market"]',
    ) as HTMLSelectElement;

    expect(marketSelect.disabled).toBe(true);
    expect(Array.from(marketSelect.options).map((option) => option.value)).toEqual(['']);
    expect(marketSelect.options[0].disabled).toBe(true);
    expect(marketSelect.options[0].textContent).toContain('No markets available');
  });

  it('keeps every position setting with broker selection in the configuration sidebar', async () => {
    const fixture = await createFixture({
      ...workspace,
      data: {
        ...workspace.data,
        markets: { ok: true, data: [{ symbol: 'XAGUSDT' }, { symbol: 'BTCUSDT' }] },
      },
    });
    const root = fixture.nativeElement as HTMLElement;
    const sidebar = root.querySelector('.configuration-panel') as HTMLElement;
    const orderPanel = root.querySelector('.order-panel') as HTMLElement;
    const selectors = sidebar.querySelector('.selectors') as HTMLElement;
    const labels = Array.from(selectors.querySelectorAll('label')).map((label) => label.textContent ?? '');
    const marketSelect = sidebar.querySelector('.market-selector select') as HTMLSelectElement;

    expect(sidebar, 'A dedicated left configuration panel must exist').not.toBeNull();
    expect(labels.some((label) => label.includes('Broker')), 'Broker selection must remain in configuration').toBe(true);
    expect(labels.some((label) => label.includes('Market type')), 'Market type must remain beside broker selection').toBe(true);
    expect(labels.some((label) => label.includes('Market / Symbol')), 'The live market selector must be in configuration').toBe(true);
    expect(labels.some((label) => label.includes('Order type')), 'Order type must be configured in the sidebar').toBe(true);
    expect(labels.some((label) => label.includes('Quantity')), 'Position quantity must be configured in the sidebar').toBe(true);
    expect(labels.some((label) => label.includes('Limit price')), 'Position price must be configured in the sidebar').toBe(true);
    expect(labels.some((label) => label.includes('Time in force')), 'Time in force must be configured in the sidebar').toBe(true);
    expect(marketSelect, 'The live market dropdown must exist inside the configuration panel').toBeTruthy();
    if (!marketSelect) return;
    expect(marketSelect.disabled, 'A loaded market catalog must leave the native dropdown enabled').toBe(false);
    expect(Array.from(marketSelect.options).map((option) => option.value), 'Only live catalog symbols may be selectable')
      .toEqual(['XAGUSDT', 'BTCUSDT']);

    expect(selectors.querySelector('.order-actions'), 'Direct BUY/SELL submission controls must be owned by the configuration panel').not.toBeNull();
    expect(selectors.textContent, 'The configuration must not expose a redundant order-review action.').not.toContain('Review live order');
    expect(orderPanel, 'The separate right-hand order-entry panel must be removed entirely').toBeNull();
    expect(root.querySelector('.trading-content .order-actions'), 'No BUY/SELL actions may remain in the right-hand workspace').toBeNull();
    expect(root.querySelector('.trading-content .prepare'), 'No order-review action may remain in the right-hand workspace').toBeNull();
    expect(root.querySelector('.trading-content .confirm'), 'No order-confirmation workflow may remain in the right-hand workspace').toBeNull();
    expect(selectors.querySelector('.confirm'), 'No separate live-order confirmation modal may remain in Configuration').toBeNull();
  });

  it('changes the selected market from the configuration panel and reloads its workspace', async () => {
    const fixture = await createFixture({
      ...workspace,
      data: {
        ...workspace.data,
        markets: { ok: true, data: [{ symbol: 'XAGUSDT' }, { symbol: 'BTCUSDT' }] },
      },
    });
    const marketSelect = fixture.nativeElement.querySelector(
      '.configuration-panel .market-selector select[aria-label="Select trading market"]',
    ) as HTMLSelectElement;
    expect(marketSelect, 'The market dropdown must be rendered in configuration before selection').toBeTruthy();
    if (!marketSelect) return;

    marketSelect.value = 'BTCUSDT';
    marketSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const request = http.expectOne(`${BASE}/workspace?symbol=BTCUSDT`);
    expect(request.request.method, 'Changing the market must request the selected workspace').toBe('GET');
    expect(marketSelect.disabled, 'A verified market dropdown must stay interactive while its workspace refresh is pending').toBe(false);
    marketSelect.value = 'XAGUSDT';
    marketSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    const latestRequest = http.expectOne(`${BASE}/workspace?symbol=XAGUSDT`);
    latestRequest.flush({
      ok: true,
      data: {
        ...workspace,
        symbol: 'XAGUSDT',
        orderMutationState: 'RECONCILIATION_REQUIRED',
        data: {
          ...workspace.data,
          markets: { ok: true, data: [{ symbol: 'XAGUSDT' }, { symbol: 'BTCUSDT' }] },
        },
      },
    });
    request.flush({
      ok: true,
      data: {
        ...workspace,
        symbol: 'BTCUSDT',
        orderMutationState: 'RECONCILIATION_REQUIRED',
        data: {
          ...workspace.data,
          markets: { ok: true, data: [{ symbol: 'XAGUSDT' }, { symbol: 'BTCUSDT' }] },
        },
      },
    });
    await flushApplicationWorkflows();
    fixture.detectChanges();

    expect(marketSelect.value, 'The configuration dropdown must reflect the most recently selected market').toBe('XAGUSDT');
    expect((fixture.nativeElement as HTMLElement).querySelector('.data-panel')?.textContent,
      'The right-hand workspace must remain a broker-snapshot panel rather than an order-entry panel')
      .toContain('Actual broker responses');
  });

  it('retains the last verified market catalog when a selected-market refresh fails', async () => {
    const fixture = await createFixture({
      ...workspace,
      data: {
        ...workspace.data,
        markets: { ok: true, data: [{ symbol: 'XAGUSDT' }, { symbol: 'BTCUSDT' }] },
      },
    });
    const initialSelect = fixture.nativeElement.querySelector(
      '.market-selector select[aria-label="Select trading market"]',
    ) as HTMLSelectElement;
    expect(initialSelect, 'A successful workspace load must expose the native market dropdown').toBeTruthy();
    if (!initialSelect) return;

    initialSelect.value = 'BTCUSDT';
    initialSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    http.expectOne(`${BASE}/workspace?symbol=BTCUSDT`).flush({
      ok: false,
      error: { message: 'Selected-market workspace refresh failed' },
    });
    await flushApplicationWorkflows();
    fixture.detectChanges();

    const marketSelect = fixture.nativeElement.querySelector(
      '.market-selector select[aria-label="Select trading market"]',
    ) as HTMLSelectElement;
    expect(marketSelect, 'A failed symbol refresh must not remove the configuration control').toBeTruthy();
    if (!marketSelect) return;
    expect(Array.from(marketSelect.options).map((option) => option.value),
      'The last verified exchange catalog must remain available for recovery selection')
      .toEqual(['XAGUSDT', 'BTCUSDT']);
    expect(marketSelect.disabled, 'A retained catalog must allow the operator to select another market after a read failure')
      .toBe(false);
  });

  it('searches the verified catalog and persists favorites without selecting typed text', async () => {
    localStorage.setItem('coinzilla.trading.favorite-markets.v1', JSON.stringify(['STALEUSDT']));
    const snapshot = {
      ...workspace,
      data: { ...workspace.data, markets: { ok: true, data: [{ symbol: 'XAGUSDT' }, { symbol: 'BTCUSDT' }, { symbol: 'ETHUSDT' }] } },
    };
    const fixture = await createFixture(snapshot);
    const root = fixture.nativeElement as HTMLElement;
    const search = root.querySelector('input[aria-label="Search markets"]') as HTMLInputElement;
    search.value = 'btc';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const marketSelect = root.querySelector('.market-selector select') as HTMLSelectElement;
    expect(Array.from(marketSelect.options).map((option) => option.value), 'Search must filter the verified catalog case-insensitively.').toEqual(['BTCUSDT']);
    expect(fixture.componentInstance.symbol(), 'Typing a query must not select or submit a free-form symbol.').toBe('XAGUSDT');
    expect(http.match(BASE + '/workspace?symbol=BTCUSDT'), 'Typing must not trigger a market workspace request.').toHaveLength(0);
    marketSelect.value = 'BTCUSDT';
    marketSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    http.expectOne(BASE + '/workspace?symbol=BTCUSDT').flush({ ok: true, data: { ...snapshot, symbol: 'BTCUSDT' } });
    await flushApplicationWorkflows();
    fixture.detectChanges();
    const favorite = root.querySelector('button[aria-label="Add BTCUSDT favorite"]') as HTMLButtonElement;
    expect(favorite, 'The selected verified market must expose an accessible favorite control.').not.toBeNull();
    favorite.click();
    fixture.detectChanges();
    expect(JSON.parse(localStorage.getItem('coinzilla.trading.favorite-markets.v1') ?? '[]'), 'Favorite changes must persist as a browser-local preference.').toContain('BTCUSDT');
    findButton(root, '★ Favorites').click();
    fixture.detectChanges();
    expect(Array.from(marketSelect.options).map((option) => option.value), 'Favorites must intersect with the verified catalog and exclude stale favorites.').toEqual(['BTCUSDT']);
    localStorage.removeItem('coinzilla.trading.favorite-markets.v1');
  });
  it('previews selected broker orders and requires typed confirmation before merge', async () => {
    const mergeableOrders = [
      {
        brokerOrderId: 'order-1', symbol: 'XAGUSDT', side: 'BUY', type: 'LIMIT',
        status: 'OPEN', remainingQuantity: '1', limitPrice: '100', timeInForce: 'GTC',
      },
      {
        brokerOrderId: 'order-2', symbol: 'XAGUSDT', side: 'BUY', type: 'LIMIT',
        status: 'OPEN', remainingQuantity: '2', limitPrice: '110', timeInForce: 'GTC',
      },
    ];
    const fixture = await createFixture({
      ...workspace,
      mergeAvailable: true,
      data: { ...workspace.data, mergeableOrders: { ok: true, data: mergeableOrders } },
    });
    const root = fixture.nativeElement as HTMLElement;
    const checkboxes = Array.from(root.querySelectorAll<HTMLInputElement>('.merge-order input[type="checkbox"]'));
    expect(checkboxes).toHaveLength(2);
    checkboxes.forEach((checkbox) => {
      checkbox.checked = true;
      checkbox.dispatchEvent(new Event('change'));
    });
    fixture.detectChanges();

    findButton(root, 'Preview merge').click();
    fixture.detectChanges();
    const previewRequest = http.expectOne(BASE + '/merge-preview');
    expect(previewRequest.request.method).toBe('POST');
    expect(previewRequest.request.body).toEqual({
      sourceOrderIds: ['order-1', 'order-2'],
      providerInstanceId: undefined,
      accountId: undefined,
      environment: 'live',
      symbol: 'XAGUSDT',
    });
    previewRequest.flush({
      ok: true,
      data: {
        sourceOrders: mergeableOrders,
        replacement: {
          symbol: 'XAGUSDT', side: 'BUY', quantity: '3', price: '106.66',
          timeInForce: 'GTC', sourceOrderIds: ['order-1', 'order-2'],
        },
      },
    });
    await flushApplicationWorkflows();
    fixture.detectChanges();
    expect(root.querySelector('.merge-preview')?.textContent).toContain('106.66');

    findButton(root, 'Cancel sources and place replacement').click();
    fixture.detectChanges();
    expect(http.match(BASE + '/merge'), 'A merge must not be submitted before the explicit phrase is entered.').toHaveLength(0);

    const confirmation = root.querySelector('.merge-confirmation input') as HTMLInputElement;
    confirmation.value = 'MERGE SELECTED ORDERS';
    confirmation.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    findButton(root, 'Cancel sources and place replacement').click();
    fixture.detectChanges();
    const mergeRequest = http.expectOne(BASE + '/merge');
    expect(mergeRequest.request.method).toBe('POST');
    expect(mergeRequest.request.body).toEqual({
      sourceOrderIds: ['order-1', 'order-2'],
      providerInstanceId: undefined,
      accountId: undefined,
      environment: 'live',
      symbol: 'XAGUSDT',
      confirmation: 'MERGE SELECTED ORDERS',
    });
    mergeRequest.flush({ ok: true, data: { replacementOrder: { brokerOrderId: 'replacement-1' } } });
    await flushApplicationWorkflows();
    http.expectOne(BASE + '/workspace?symbol=XAGUSDT').flush({ ok: true, data: {
      ...workspace,
      mergeAvailable: true,
      data: { ...workspace.data, mergeableOrders: { ok: true, data: [] } },
    } });
    await flushApplicationWorkflows();
    fixture.detectChanges();
    expect(root.querySelector('.merge-success')?.textContent).toContain('Replacement order confirmed');
  });

});
