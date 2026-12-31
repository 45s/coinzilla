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
  it('groups trading destinations beneath Trading and keeps independent tools at the top level', async () => {
    await TestBed.configureTestingModule({ imports: [AppComponent], providers }).compileComponents();
    const fixture = TestBed.createComponent(AppComponent);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/trading');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    const primaryLabels = Array.from(root.querySelectorAll('a.nav-item'))
      .map((link) => link.querySelector('span:not(.nav-icon)')?.textContent?.trim());
    expect(primaryLabels, 'The primary navigation must contain Trading and the three independent tools only.')
      .toEqual(['Trading', 'GitHub', 'Scenario Runner', 'YouTube Manager']);
    expect(primaryLabels, 'The removed Brokers grouping must not return to primary navigation.').not.toContain('Brokers');

    const tradingTabs = Array.from(root.querySelectorAll('a.section-nav-item'));
    expect(tradingTabs.map((link) => link.textContent?.trim()), 'Trading must expose each related workspace as a contextual tab.')
      .toEqual(['Overview', 'Bots', 'Markets', 'Trading Console', 'Orders', 'Ledger']);
    expect((tradingTabs.find((link) => link.textContent?.trim() === 'Markets') as HTMLAnchorElement).getAttribute('href'),
      'The Markets tab must use its canonical Trading route.').toBe('/trading/markets');

    const marketsLink = tradingTabs.find((link) => link.textContent?.trim() === 'Markets') as HTMLAnchorElement;
    marketsLink.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.url, 'Selecting Markets must navigate within the Trading workspace.').toBe('/trading/markets');
    expect(root.querySelector('.workspace-header'), 'The sticky workspace header must remain present on Markets.').not.toBeNull();
    expect(root.querySelector('.context-subnav'), 'Markets must not render unrelated nested tabs.').toBeNull();
    expect(getComputedStyle(root.querySelector('.workspace-header') as HTMLElement).position,
      'The shared workspace header must remain sticky while changing trading destinations.').toBe('sticky');
    fixture.destroy();
  });

  it('nests Orders tabs and Ledger History with accessible active links', async () => {
    await TestBed.configureTestingModule({ imports: [AppComponent], providers }).compileComponents();
    const fixture = TestBed.createComponent(AppComponent);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/trading');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    const ordersLink = Array.from(root.querySelectorAll('a.section-nav-item'))
      .find((link) => link.textContent?.trim() === 'Orders') as HTMLAnchorElement;
    expect(ordersLink?.getAttribute('href'), 'Orders must link to its nested Trading route.').toBe('/trading/orders');
    ordersLink.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.url, 'Opening Orders must use the grouped route.').toBe('/trading/orders');
    expect(Array.from(root.querySelectorAll('.context-subnav-item')).map((link) => link.textContent?.trim()),
      'Orders must expose Open Orders and Exchanges as its nested destinations.')
      .toEqual(['Open Orders', 'Exchanges']);

    const openOrders = Array.from(root.querySelectorAll('.context-subnav-item'))
      .find((link) => link.textContent?.trim() === 'Open Orders') as HTMLAnchorElement;
    expect(openOrders.getAttribute('href'), 'Open Orders must use its canonical nested route.').toBe('/trading/orders/open');
    openOrders.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('.context-subnav-item.active')?.textContent?.trim(),
      'The selected Open Orders tab must remain visibly active.').toBe('Open Orders');

    const ledgerLink = Array.from(root.querySelectorAll('a.section-nav-item'))
      .find((link) => link.textContent?.trim() === 'Ledger') as HTMLAnchorElement;
    ledgerLink.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.url, 'Opening Ledger must stay within the Trading workspace.').toBe('/trading/ledger');
    expect(Array.from(root.querySelectorAll('.context-subnav-item')).map((link) => link.textContent?.trim()),
      'Ledger must expose Ledger and History, not a peer History workspace.')
      .toEqual(['Ledger', 'History']);

    const historyLink = Array.from(root.querySelectorAll('.context-subnav-item'))
      .find((link) => link.textContent?.trim() === 'History') as HTMLAnchorElement;
    historyLink.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.url, 'Opening Ledger History must select the canonical Fills landing route.')
      .toBe('/trading/ledger/history/fills');
    expect(Array.from(root.querySelectorAll('.ledger-history-subnav .context-subnav-item')).map((link) => link.textContent?.trim()),
      'Ledger History must expose Fills and Commissions as its record-type tabs.')
      .toEqual(['Fills', 'Commissions']);

    const commissionsLink = Array.from(root.querySelectorAll('.ledger-history-subnav .context-subnav-item'))
      .find((link) => link.textContent?.trim() === 'Commissions') as HTMLAnchorElement;
    expect(commissionsLink.getAttribute('href'), 'Commissions must use its canonical Ledger History URL.')
      .toBe('/trading/ledger/history/commissions');
    commissionsLink.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.url, 'Selecting Commissions must retain the nested Ledger History route.')
      .toBe('/trading/ledger/history/commissions');
    expect(root.querySelector('.ledger-history-subnav .context-subnav-item.active')?.textContent?.trim(),
      'The selected Commissions record type must remain visibly active.').toBe('Commissions');

    const strips = Array.from(root.querySelectorAll('.primary-nav, .section-nav, .context-subnav'));
    expect(strips, 'The shell must show primary, Trading, Ledger and Ledger History navigation on Commissions.').toHaveLength(4);
    for (const strip of strips) {
      expect(getComputedStyle(strip).overflowY, 'Navigation strips must remain horizontal without vertical scrolling.').toBe('hidden');
    }
    const header = root.querySelector('.workspace-header') as HTMLElement;
    expect(getComputedStyle(header).zIndex, 'The sticky navigation header must remain above page content.').toBe('20');
    expect(getComputedStyle(header).pointerEvents, 'The sticky navigation header must remain interactive.').toBe('auto');
    fixture.destroy();
  });

  it('resolves canonical workspace routes and preserves every legacy bookmark', async () => {
    await TestBed.configureTestingModule({ imports: [AppComponent], providers }).compileComponents();
    const fixture = TestBed.createComponent(AppComponent);
    const router = TestBed.inject(Router);
    const destinations = [
      ['/trading', 'trading', 'overview'],
      ['/trading/bots', 'trading', 'bots'],
      ['/trading/bots/operators', 'trading', 'operator'],
      ['/trading/markets', 'trading', 'markets'],
      ['/trading/console', 'trading', 'trading'],
      ['/trading/demo', 'trading', 'trading-demo'],
      ['/trading/orders', 'trading', 'orders'],
      ['/trading/orders/open', 'trading', 'open-orders'],
      ['/trading/orders/exchanges', 'trading', 'exchanges'],
      ['/trading/ledger', 'trading', 'ledger'],
      ['/trading/ledger/history/fills', 'trading', 'fills'],
      ['/trading/ledger/history/commissions', 'trading', 'commissions'],
      ['/github', 'github', 'github-prs'],
      ['/scenario-runner', 'scenario-runner', 'scenario-runner'],
      ['/youtube-manager', 'youtube-manager', 'youtube-manager'],
    ] as const;
    for (const [url, section, page] of destinations) {
      await router.navigateByUrl(url);
      fixture.detectChanges();
      expect(router.url, `Canonical navigation must retain ${url}.`).toBe(url);
      expect(fixture.componentInstance.activeSection(), `Route ${url} must select its owning section.`).toBe(section);
      expect(fixture.componentInstance.activePage(), `Route ${url} must select its exact subpage.`).toBe(page);
    }

    await router.navigateByUrl('/trading/console');
    fixture.detectChanges();
    expect(Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.context-subnav-item')).map((link) => link.textContent?.trim()))
      .toEqual(['Live Trading', 'Demo']);
    const demoLink = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.context-subnav-item'))
      .find((link) => link.textContent?.trim() === 'Demo') as HTMLAnchorElement;
    expect(demoLink.getAttribute('href')).toBe('/trading/demo');
    demoLink.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.url).toBe('/trading/demo');
    expect((fixture.nativeElement as HTMLElement).querySelector('.context-subnav-item.active')?.textContent?.trim()).toBe('Demo');
    const legacyDestinations = [
      ['/overview', '/trading'],
      ['/bots', '/trading/bots'],
      ['/bots/operators', '/trading/bots/operators'],
      ['/bots/orders', '/trading/orders'],
      ['/markets', '/trading/markets'],
      ['/trading-console', '/trading/console'],
      ['/orders', '/trading/orders'],
      ['/orders/open', '/trading/orders/open'],
      ['/orders/exchanges', '/trading/orders/exchanges'],
      ['/ledger', '/trading/ledger'],
      ['/history/fills', '/trading/ledger/history/fills'],
      ['/history/commissions', '/trading/ledger/history/commissions'],
    ] as const;
    for (const [legacyUrl, canonicalUrl] of legacyDestinations) {
      await router.navigateByUrl(legacyUrl);
      expect(router.url, `Legacy bookmark ${legacyUrl} must redirect to ${canonicalUrl}.`).toBe(canonicalUrl);
    }
    fixture.destroy();
  });

  it('keeps independent tools visible offline and blocks Harvester-dependent routes', async () => {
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
    const root = fixture.nativeElement as HTMLElement;
    const labels = Array.from(root.querySelectorAll('a.nav-item'))
      .map((link) => link.querySelector('span:not(.nav-icon)')?.textContent?.trim());
    expect(labels, 'Offline navigation must retain the Trading landing page and independent GitHub tool.')
      .toEqual(['Trading', 'GitHub']);

    await TestBed.inject(Router).navigateByUrl('/youtube-manager');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(TestBed.inject(Router).url, 'An unavailable Harvester must redirect a protected tool to Trading Overview.')
      .toBe('/trading');
    expect(fixture.componentInstance.activePage(), 'Trading Overview must remain available during a Harvester outage.')
      .toBe('overview');
    TestBed.inject(HttpTestingController).expectNone(
      (request) => request.url.includes('/youtube-manager/'),
    );
    fixture.destroy();
  });
});
