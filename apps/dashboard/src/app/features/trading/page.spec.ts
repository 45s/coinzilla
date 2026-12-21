import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { TradingComponent } from './page';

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

const workspace = {
  provider: 'bitunix',
  marketType: 'futures',
  symbol: 'XAGUSDT',
  environment: 'live',
  connected: true,
  userDataReady: true,
  allowLiveOrderMutations: true,
  orderMutationState: 'READY',
  observedAt: '2026-12-18T00:00:00.000Z',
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

  async function createFixture(snapshot = workspace) {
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

    expect(text).not.toContain('exchange environment');
    expect(text).not.toContain('ORDER ENTRY LOCKED');
    expect(text).toContain('XAGUSDT futures');
    expect(text).toContain('RECONCILED');
    expect(text).toContain('Bitunix');
  });

  it('defaults every new manual order to LIMIT and always exposes market selection', async () => {
    const fixture = await createFixture();
    const root = fixture.nativeElement as HTMLElement;
    const orderType = Array.from(root.querySelectorAll('label'))
      .find((label) => label.textContent?.includes('Order type'))
      ?.querySelector('select') as HTMLSelectElement;
    const marketSelector = Array.from(root.querySelectorAll('label'))
      .find((label) => label.textContent?.includes('Market / Symbol'))
      ?.querySelector('select') as HTMLSelectElement;

    expect(orderType.value).toBe('LIMIT');
    expect(marketSelector).toBeTruthy();
    expect(marketSelector.value).toBe('XAGUSDT');
    expect(root.querySelector('.warning')).toBeNull();
  });

  it('requires operator review and explicit confirmation before submission', async () => {
    const fixture = await createFixture();
    const quantity = fixture.nativeElement.querySelector(
      'input[inputmode="decimal"]',
    ) as HTMLInputElement;
    quantity.value = '1';
    quantity.dispatchEvent(new Event('input'));
    const price = fixture.nativeElement.querySelectorAll('input[inputmode="decimal"]')[1] as HTMLInputElement;
    price.value = '25.50';
    price.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(fixture.componentInstance.canReviewOrder()).toBe(true);

    const review = findButton(fixture.nativeElement as HTMLElement, 'Review live order');
    review.click();
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).textContent)
      .toContain('Confirm real exchange order?');
    expect(http.match(`${BASE}/orders`)).toHaveLength(0);
  });

  it('submits one exact-decimal order only after explicit confirmation', async () => {
    const fixture = await createFixture();
    const quantity = fixture.nativeElement.querySelector(
      'input[inputmode="decimal"]',
    ) as HTMLInputElement;
    quantity.value = '1.25';
    quantity.dispatchEvent(new Event('input'));
    const price = fixture.nativeElement.querySelectorAll('input[inputmode="decimal"]')[1] as HTMLInputElement;
    price.value = '25.50';
    price.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const review = findButton(fixture.nativeElement as HTMLElement, 'Review live order');
    review.click();
    fixture.detectChanges();

    const submit = findButton(fixture.nativeElement as HTMLElement, 'PLACE LIVE ORDER');
    submit.click();

    const orderRequest = http.expectOne(`${BASE}/orders`);
    expect(orderRequest.request.body.qty).toBe('1.25');
    expect(orderRequest.request.body.symbol).toBe('XAGUSDT');
    expect(orderRequest.request.body.clientId.length).toBeLessThanOrEqual(32);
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

    expect((fixture.nativeElement as HTMLElement).textContent)
      .toContain('RECONCILIATION_REQUIRED');
  });

  it('requires private-session reconciliation to clear the order gate', async () => {
    const fixture = await createFixture({
      ...workspace,
      orderMutationState: 'RECONCILIATION_REQUIRED',
    });

    const reconcile = findButton(fixture.nativeElement as HTMLElement, 'Reconcile private session');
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

  it('keeps Binance and Spot selectable without sending unsupported requests', async () => {
    const fixture = await createFixture();
    const broker = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
    broker.value = 'binance';
    broker.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).textContent).toContain('OUT OF SCOPE');
    http.expectNone(`${BASE}/workspace`);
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
    const marketLabel = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('label'),
    ).find((label) => label.textContent?.includes('Market / Symbol'));
    const marketSelect = marketLabel?.querySelector('select') as HTMLSelectElement;
    marketSelect.value = 'BTCUSDT';
    marketSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    http.expectOne(`${BASE}/workspace?symbol=BTCUSDT`).flush({
      ok: true,
      data: { ...snapshot, symbol: 'BTCUSDT', orderMutationState: 'RECONCILIATION_REQUIRED' },
    });
    await flushApplicationWorkflows();
    fixture.detectChanges();

    findButton(fixture.nativeElement as HTMLElement, 'Reconcile private session').click();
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
    findButton(fixture.nativeElement as HTMLElement, 'Review live order').click();
    fixture.detectChanges();
    findButton(fixture.nativeElement as HTMLElement, 'PLACE LIVE ORDER').click();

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

  it('filters the live market catalog while typing and changes market only after exact selection', async () => {
    const snapshot = { ...workspace, data: { ...workspace.data, markets: { ok: true, data: [{ symbol: 'XAGUSDT' }, { symbol: 'BTCUSDT' }, { symbol: 'ETHUSDT' }] } } };
    const fixture = await createFixture(snapshot);
    const root = fixture.nativeElement as HTMLElement;
    const marketInput = root.querySelector('input[list="trading-market-options"]') as HTMLInputElement;
    const options = () => Array.from(root.querySelectorAll<HTMLOptionElement>('#trading-market-options option')).map((option) => option.value);
    expect(marketInput, 'The Trading sidebar must expose a searchable market input').toBeTruthy();
    marketInput.value = 'btc';
    marketInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(options(), 'Typing must filter the actual exchange catalog case-insensitively').toEqual(['BTCUSDT']);
    expect(root.querySelector('.order-panel h2')?.textContent, 'Typing a query must not switch the active market').toContain('XAGUSDT');
    http.expectNone(BASE + '/workspace?symbol=BTCUSDT');
    marketInput.value = 'BTCUSDT';
    marketInput.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    http.expectOne(BASE + '/workspace?symbol=BTCUSDT').flush({ ok: true, data: { ...snapshot, symbol: 'BTCUSDT', orderMutationState: 'RECONCILIATION_REQUIRED' } });
    await flushApplicationWorkflows();
    fixture.detectChanges();
    expect(root.querySelector('.order-panel h2')?.textContent, 'Selecting a listed symbol must switch the active Trading market').toContain('BTCUSDT');
  });

  it('rejects arbitrary market text without changing the active market or requesting a workspace', async () => {
    const fixture = await createFixture();
    const root = fixture.nativeElement as HTMLElement;
    const marketInput = root.querySelector('input[list="trading-market-options"]') as HTMLInputElement;
    marketInput.value = 'NOTAREALMARKET';
    marketInput.dispatchEvent(new Event('input'));
    marketInput.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(root.querySelector('.order-panel h2')?.textContent, 'Unlisted text must not replace the exchange-selected market').toContain('XAGUSDT');
    expect(fixture.componentInstance.canReviewOrder(), 'An arbitrary search query must not alter the valid selected market or enable a new order').toBe(true);
    http.expectNone(BASE + '/workspace?symbol=NOTAREALMARKET');
  });

  it('places broker and market configuration in a left sidebar beside the trading workspace', async () => {
    const fixture = await createFixture();
    const root = fixture.nativeElement as HTMLElement;
    const layout = root.querySelector('.dashboard-grid');
    const sidebar = layout?.querySelector(':scope > .configuration-panel');
    const workspacePanel = layout?.querySelector(':scope > .trading-content');

    expect(sidebar, 'The Trading page must render a dedicated configuration sidebar').not.toBeNull();
    expect(workspacePanel, 'The Trading page must keep its operational content in a separate workspace').not.toBeNull();
    if (!sidebar || !workspacePanel) return;

    expect(
      sidebar.compareDocumentPosition(workspacePanel) & Node.DOCUMENT_POSITION_FOLLOWING,
      'The configuration sidebar must precede the operational workspace in document order',
    ).toBeTruthy();
    expect(
      sidebar!.textContent,
      'Broker and market selectors must be grouped in the left configuration sidebar',
    ).toContain('Broker');
    expect(
      sidebar!.textContent,
      'Market type and symbol selection must stay beside the broker selector',
    ).toContain('Market type');
    expect(
      sidebar!.textContent,
      'The active market selector must remain in the configuration sidebar',
    ).toContain('Market / Symbol');
    expect(
      sidebar!.querySelectorAll('select').length,
      'Broker and market type must remain native configuration selectors beside the searchable market input',
    ).toBe(2);
    expect(
      sidebar!.querySelector('input[list="trading-market-options"]'),
      'The available market must be selectable through a searchable input',
    ).not.toBeNull();
    expect(
      sidebar!.querySelector('select')?.value,
      'The broker selector must remain interactive inside the configuration sidebar',
    ).toBe('bitunix');
    expect(
      workspacePanel!.querySelector('.status'),
      'Exchange status must remain in the right operational workspace',
    ).not.toBeNull();
    expect(
      workspacePanel!.querySelector('.order-panel'),
      'Manual order entry must remain in the right operational workspace',
    ).not.toBeNull();
    expect(
      workspacePanel!.querySelector('.data-panel'),
      'Exchange snapshots must remain in the right operational workspace',
    ).not.toBeNull();
    expect(
      workspacePanel!.querySelector('.debug'),
      'Request and response diagnostics must remain in the right operational workspace',
    ).not.toBeNull();
  });
});
