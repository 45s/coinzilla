import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { OperatorApi } from './api';
import { OperatorComponent } from './page';

describe('OperatorComponent', () => {
  it('shows per-market Pause and sends the confirmed action for that market', async () => {
    let paused = false;
    const api = {
      loadWorkspace: vi.fn(async () => ({
        status: { tradingEnabled: true },
        markets: {
          markets: [{
            symbol: 'BTCUSDT',
            enabled: true,
            operatorBuysPaused: paused,
            readiness: 'READY',
            blockers: [],
          }],
        },
        positions: { positions: [] },
        orders: { orders: [] },
        balances: { balances: [] },
      })),
      executeCommand: vi.fn(async () => {
        paused = true;
        return { ok: true, data: { accepted: true } };
      }),
    };
    await TestBed.configureTestingModule({
      imports: [OperatorComponent],
      providers: [{ provide: OperatorApi, useValue: api }],
    }).compileComponents();

    const fixture = TestBed.createComponent(OperatorComponent);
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

    const buttons = (): HTMLButtonElement[] =>
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));
    const pauseButton = buttons().find((button) => button.textContent?.trim() === 'Pause');
    expect(pauseButton).toBeDefined();
    pauseButton?.click();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Confirm: Pause BUYs for BTCUSDT');

    const confirmButton = buttons().find((button) => button.textContent?.includes('Confirm command'));
    expect(confirmButton).toBeDefined();
    const confirmSpy = vi.spyOn(fixture.componentInstance, 'confirmCommand');
    confirmButton?.click();
    const confirmation = confirmSpy.mock.results[0]?.value as Promise<void>;
    await confirmation;
    fixture.detectChanges();

    expect(api.executeCommand).toHaveBeenCalledOnce();
    expect(api.executeCommand).toHaveBeenCalledWith(expect.objectContaining({
      command: 'pause',
      symbol: 'BTCUSDT',
      requestId: expect.any(String),
    }));
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('BUYs paused');
    expect(buttons().some((button) => button.textContent?.trim() === 'Unpause')).toBe(true);
  });
});
