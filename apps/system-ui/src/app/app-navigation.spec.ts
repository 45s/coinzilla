import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { signal } from '@angular/core';
import { describe, expect, it } from 'vitest';

import { AppComponent } from './app';
import { HarvesterAvailabilityService } from './harvester-availability.service';
import { SYSTEM_UI_ROUTES } from './app-routing';

const providers = [
  { provide: HarvesterAvailabilityService, useValue: { state: signal<'available'>('available') } },
  provideHttpClient(), provideHttpClientTesting(), provideRouter(SYSTEM_UI_ROUTES),
];

describe('workspace navigation shell', () => {
  it('exposes Markets, Orders, History and Ledger as first-level navigation without Brokers', async () => {
    await TestBed.configureTestingModule({ imports: [AppComponent], providers }).compileComponents();
    const fixture = TestBed.createComponent(AppComponent);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/overview');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const primaryLabels = Array.from(root.querySelectorAll('a.nav-item')).map((button) => button.querySelector('span:not(.nav-icon)')?.textContent?.trim());
    for (const label of ['Markets', 'Orders', 'History', 'Ledger', 'YouTube Manager']) expect(primaryLabels).toContain(label);
    expect(primaryLabels).not.toContain('Brokers');

    const marketsLink = Array.from(root.querySelectorAll('a.nav-item'))
      .find((link) => link.textContent?.includes('Markets')) as HTMLAnchorElement;
    expect(marketsLink.getAttribute('href')).toBe('/markets');
    marketsLink.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.url).toBe('/markets');
    expect(root.querySelector('.workspace-header')).not.toBeNull();
    expect(root.querySelector('.section-nav')).toBeNull();
    expect(root.querySelector('.context-subnav')).toBeNull();
    expect(getComputedStyle(root.querySelector('.workspace-header') as HTMLElement).position).toBe('sticky');
    fixture.destroy();
  });

  it('keeps Orders and History context tabs horizontal and accessible from primary navigation', async () => {
    await TestBed.configureTestingModule({ imports: [AppComponent], providers }).compileComponents();
    const fixture = TestBed.createComponent(AppComponent);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/overview');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    const ordersLink = Array.from(root.querySelectorAll('a.nav-item'))
      .find((link) => link.textContent?.includes('Orders')) as HTMLAnchorElement;
    ordersLink.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.url).toBe('/orders');
    expect(Array.from(root.querySelectorAll('.context-subnav-item')).map((button) => button.textContent?.trim()))
      .toEqual(['Orders', 'Open Orders', 'Exchanges']);

    const historyLink = Array.from(root.querySelectorAll('a.nav-item'))
      .find((link) => link.textContent?.includes('History')) as HTMLAnchorElement;
    historyLink.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.url).toBe('/history/fills');
    expect(Array.from(root.querySelectorAll('.context-subnav-item')).map((button) => button.textContent?.trim()))
      .toEqual(['Fills', 'Commissions']);

    const commissionsLink = Array.from(root.querySelectorAll('a.context-subnav-item'))
      .find((link) => link.textContent?.trim() === 'Commissions') as HTMLAnchorElement;
    expect(commissionsLink.getAttribute('href')).toBe('/history/commissions');
    commissionsLink.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.url).toBe('/history/commissions');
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

  it('opens every workspace and subpage directly from its canonical URL', async () => {
    await TestBed.configureTestingModule({ imports: [AppComponent], providers }).compileComponents();
    const fixture = TestBed.createComponent(AppComponent);
    const router = TestBed.inject(Router);
    const destinations = [
      ['/overview', 'overview', 'overview'],
      ['/bots', 'bots', 'bots'],
      ['/bots/operators', 'bots', 'operator'],
      ['/bots/orders', 'bots', 'orders'],
      ['/markets', 'markets', 'markets'],
      ['/trading-console', 'trading', 'trading'],
      ['/orders', 'orders', 'orders'],
      ['/orders/open', 'orders', 'open-orders'],
      ['/orders/exchanges', 'orders', 'exchanges'],
      ['/history/fills', 'history', 'fills'],
      ['/history/commissions', 'history', 'commissions'],
      ['/ledger', 'ledger', 'ledger'],
      ['/github', 'github', 'github-prs'],
      ['/scenario-runner', 'scenario-runner', 'scenario-runner'],
      ['/youtube-manager', 'youtube-manager', 'youtube-manager'],
    ] as const;

    for (const [url, section, page] of destinations) {
      await router.navigateByUrl(url);
      fixture.detectChanges();
      expect(router.url, `Direct navigation must retain ${url}.`).toBe(url);
      expect(fixture.componentInstance.activeSection(), `Route ${url} must select its owning section.`).toBe(section);
      expect(fixture.componentInstance.activePage(), `Route ${url} must select its exact subpage.`).toBe(page);
    }

    await router.navigateByUrl('/not-a-dashboard-page');
    fixture.detectChanges();
    expect(router.url).toBe('/overview');
    expect(fixture.componentInstance.activePage()).toBe('overview');
    fixture.destroy();
  });

  it('hides all Harvester-dependent first-level destinations while the API is unavailable', async () => {
    const unavailable = signal<'unavailable'>('unavailable');
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: unavailable } },
        provideHttpClient(), provideHttpClientTesting(), provideRouter(SYSTEM_UI_ROUTES),
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const labels = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('a.nav-item'))
      .map((button) => button.querySelector('span:not(.nav-icon)')?.textContent?.trim());
    expect(labels).toEqual(['Overview', 'GitHub']);
    await TestBed.inject(Router).navigateByUrl('/youtube-manager');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(TestBed.inject(Router).url).toBe('/overview');
    expect(fixture.componentInstance.activePage()).toBe('overview');
    TestBed.inject(HttpTestingController).expectNone((request) => request.url.includes('/youtube-manager/'));
    fixture.destroy();
  });
});
