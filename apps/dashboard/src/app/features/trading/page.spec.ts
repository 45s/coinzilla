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

    expect(text).toContain('live exchange environment');
    expect(text).toContain('XAGUSDT futures');
    expect(text).toContain('RECONCILED');
    expect(text).toContain('Bitunix');
  });

  it('requires operator review and explicit confirmation before submission', async () => {
    const fixture = await createFixture();
    const quantity = fixture.nativeElement.querySelector(
      'input[inputmode="decimal"]',
    ) as HTMLInputElement;
    quantity.value = '1';
    quantity.dispatchEvent(new Event('input'));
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
});
