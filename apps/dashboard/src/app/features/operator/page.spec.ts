import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { OperatorComponent } from './page';

const BASE_URL = 'http://127.0.0.1:4201/api/v1/trading/operator';

function flushReadSnapshots({ http, paused = false }: { http: HttpTestingController; paused?: boolean }): void {
  const requests = http.match(() => true);
  const flush = (path: string, data: unknown): void => {
    const request = requests.find((candidate) => candidate.request.url.includes(path));
    if (!request) {
      throw new Error(`Missing Operator snapshot request: ${path}`);
    }
    request.flush({ ok: true, data });
  };

  expect(requests).toHaveLength(5);
  flush('/operator/status', { tradingEnabled: true });
  flush('/operator/markets', {
    markets: [{
      symbol: 'BTCUSDT',
      enabled: true,
      operatorBuysPaused: paused,
      readiness: 'READY',
      blockers: [],
    }],
  });
  flush('/operator/portfolio', { positions: [] });
  flush('/operator/orders', { orders: [] });
  flush('/operator/balances', { balances: [] });
}

describe('OperatorComponent', () => {
  let http: HttpTestingController;

  afterEach(() => {
    http.verify();
  });

  it('shows per-market Pause and sends the confirmed action for that market', async () => {
    await TestBed.configureTestingModule({
      imports: [OperatorComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);

    const fixture = TestBed.createComponent(OperatorComponent);
    fixture.detectChanges();
    await Promise.resolve();
    flushReadSnapshots({ http });
    await fixture.whenStable();
    fixture.detectChanges();

    // Keep the command UI test independent of the asynchronous initial refresh lifecycle.
    fixture.componentInstance.markets.set({
      markets: [{
        symbol: 'BTCUSDT',
        enabled: true,
        operatorBuysPaused: false,
        readiness: 'READY',
        blockers: [],
      }],
    });
    fixture.componentInstance.connected.set(true);
    fixture.detectChanges();

    const pauseButton = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Pause') as HTMLButtonElement;
    expect(pauseButton).toBeDefined();
    pauseButton.click();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Confirm: Pause BUYs for BTCUSDT');

    const confirmButton = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Confirm command')) as HTMLButtonElement;
    confirmButton.click();
    const command = http.expectOne(`${BASE_URL}/commands`);
    expect(command.request.method).toBe('POST');
    expect(command.request.body).toMatchObject({ command: 'pause', symbol: 'BTCUSDT' });
    expect(command.request.body.requestId).toEqual(expect.any(String));
    command.flush({ ok: true, data: { accepted: true } });
    await Promise.resolve();
    flushReadSnapshots({ http, paused: true });
    await fixture.whenStable();
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).textContent).toContain('BUYs paused');
    expect(Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'))
      .some((button) => button.textContent?.trim() === 'Unpause')).toBe(true);
  });
});
