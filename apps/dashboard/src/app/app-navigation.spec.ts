import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { describe, expect, it } from 'vitest';

import { AppComponent } from './app';
import { HarvesterAvailabilityService } from './harvester-availability.service';

const providers = [
  { provide: HarvesterAvailabilityService, useValue: { state: signal<'available'>('available') } },
  provideHttpClient(), provideHttpClientTesting(),
];

describe('workspace navigation shell', () => {
  it('exposes Markets, Orders, History and Ledger as first-level navigation without Brokers', async () => {
    await TestBed.configureTestingModule({ imports: [AppComponent], providers }).compileComponents();
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const primaryLabels = Array.from(root.querySelectorAll('button.nav-item')).map((button) => button.querySelector('span:not(.nav-icon)')?.textContent?.trim());
    for (const label of ['Markets', 'Orders', 'History', 'Ledger', 'YouTube Manager']) expect(primaryLabels).toContain(label);
    expect(primaryLabels).not.toContain('Brokers');

    const marketsButton = Array.from(root.querySelectorAll('button.nav-item'))
      .find((button) => button.textContent?.includes('Markets')) as HTMLButtonElement;
    marketsButton.click();
    fixture.detectChanges();
    expect(root.querySelector('.workspace-header')).not.toBeNull();
    expect(root.querySelector('.section-nav')).toBeNull();
    expect(root.querySelector('.context-subnav')).toBeNull();
    expect(getComputedStyle(root.querySelector('.workspace-header') as HTMLElement).position).toBe('sticky');
    fixture.destroy();
  });

  it('keeps Orders and History context tabs horizontal and accessible from primary navigation', async () => {
    await TestBed.configureTestingModule({ imports: [AppComponent], providers }).compileComponents();
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    const ordersButton = Array.from(root.querySelectorAll('button.nav-item'))
      .find((button) => button.textContent?.includes('Orders')) as HTMLButtonElement;
    ordersButton.click();
    fixture.detectChanges();
    expect(Array.from(root.querySelectorAll('.context-subnav-item')).map((button) => button.textContent?.trim()))
      .toEqual(['Orders', 'Open Orders', 'Exchanges']);

    const historyButton = Array.from(root.querySelectorAll('button.nav-item'))
      .find((button) => button.textContent?.includes('History')) as HTMLButtonElement;
    historyButton.click();
    fixture.detectChanges();
    expect(Array.from(root.querySelectorAll('.context-subnav-item')).map((button) => button.textContent?.trim()))
      .toEqual(['Fills', 'Commissions']);

    const commissionsButton = Array.from(root.querySelectorAll('button.context-subnav-item'))
      .find((button) => button.textContent?.trim() === 'Commissions') as HTMLButtonElement;
    commissionsButton.click();
    fixture.detectChanges();
    expect(root.querySelector('.context-subnav-item.active')?.textContent?.trim()).toBe('Commissions');

    const strips = [root.querySelector('.primary-nav'), root.querySelector('.section-nav'), root.querySelector('.context-subnav')]
      .filter((element): element is HTMLElement => element !== null);
    expect(strips).toHaveLength(2);
    for (const strip of strips) expect(getComputedStyle(strip).overflowY).toBe('hidden');
    const header = root.querySelector('.workspace-header') as HTMLElement;
    expect(getComputedStyle(header).zIndex).toBe('20');
    expect(getComputedStyle(header).pointerEvents).toBe('auto');
    fixture.destroy();
  });

  it('hides all Harvester-dependent first-level destinations while the API is unavailable', async () => {
    const unavailable = signal<'unavailable'>('unavailable');
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: unavailable } },
        provideHttpClient(), provideHttpClientTesting(),
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const labels = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button.nav-item'))
      .map((button) => button.querySelector('span:not(.nav-icon)')?.textContent?.trim());
    expect(labels).toEqual(['Overview', 'GitHub', 'YouTube Manager']);
    const youtubeButton = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button.nav-item'))
      .find((button) => button.textContent?.includes('YouTube Manager')) as HTMLButtonElement;
    youtubeButton.click();
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('http://localhost:4300/api/v1/session')
      .flush({ error: { code: 'UNAUTHENTICATED', message: 'Pair this Dashboard.' } }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Pair this local Dashboard');
    fixture.destroy();
  });
});
