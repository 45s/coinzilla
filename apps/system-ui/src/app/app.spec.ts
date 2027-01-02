import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting, type TestRequest } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { signal } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AppComponent } from './app';
import { HarvesterAvailabilityService } from './harvester-availability.service';
import { readSavedSystemUiTheme } from './app-model';
import { SYSTEM_UI_ROUTES } from './app-routing';



class BotsTestWebSocket extends EventTarget {
  static instances: BotsTestWebSocket[] = [];

  constructor(readonly url: string) {
    super();
    BotsTestWebSocket.instances.push(this);
  }

  open(): void {
    this.dispatchEvent(new Event('open'));
  }

  sendMessage(message: unknown): void {
    this.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify(message),
    }));
  }

  close(): void {
    this.dispatchEvent(new Event('close'));
  }
}

function createBotsSnapshot() {
  return {
    type: 'bots.snapshot',
    version: 1,
    revision: 1,
    observedAt: '2026-11-24T09:00:00.000Z',
    data: {
      status: {
        ok: true,
        data: {
          observedAt: 120000,
          startedAt: 60000,
          runtimeState: 'RUNNING',
          broker: 'binance',
          tradingEnabled: true,
          tradingMode: 'testnet',
          strategyMode: 'conservative-testnet',
          stopping: false,
          readiness: {
            state: 'READY',
            blockers: [],
          },
          userData: {
            ready: true,
            status: 'READY',
            ageMs: 500,
          },
          markets: {
            configured: 0,
            enabled: 0,
            blocked: 0,
          },
        },
      },
      markets: {
        ok: true,
        data: {
          observedAt: 120000,
          tradingEnabled: true,
          userDataReady: true,
          userDataStatus: 'READY',
          markets: [],
        },
      },
      portfolio: {
        ok: true,
        data: {
          observedAt: 120000,
          positions: [],
        },
      },
    },
  };
}

describe('AppComponent', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    BotsTestWebSocket.instances = [];
  });

  it('uses the full-width page container for Overview, Bots and Orders', async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: signal<'available'>('available') } },
        provideHttpClient(), provideRouter(SYSTEM_UI_ROUTES),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    const router = TestBed.inject(Router);
    fixture.detectChanges();

    const pageContent = (): HTMLElement => {
      const element = (fixture.nativeElement as HTMLElement).querySelector('.page-content');
      if (!(element instanceof HTMLElement)) {
        throw new Error('The active workspace must render its shared page-content container.');
      }
      return element;
    };

    await router.navigateByUrl('/trading');
    fixture.detectChanges();
    expect(pageContent().classList.contains('page-content-wide'),
      'Overview must use the full-width layout instead of the centered 1440px content cap.').toBe(true);

    await router.navigateByUrl('/trading/bots');
    fixture.detectChanges();
    expect(pageContent().classList.contains('page-content-wide'),
      'Bots must use the same full-width layout as the other data workspaces.').toBe(true);

    await router.navigateByUrl('/trading/orders');
    fixture.detectChanges();
    expect(pageContent().classList.contains('page-content-wide'),
      'Orders must use the full-width layout so its history table can use the available workspace.').toBe(true);

    await router.navigateByUrl('/trading/console');
    fixture.detectChanges();
    expect(pageContent().classList.contains('page-content-wide'),
      'The targeted full-width class must not be applied indiscriminately to unrelated workspaces.').toBe(false);

    fixture.destroy();
  });

  it('uses full width for Orders subpages and removes the specified explanatory footers', async () => {
    vi.stubGlobal('WebSocket', BotsTestWebSocket as unknown as typeof WebSocket);
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: signal<'available'>('available') } },
        provideHttpClient(), provideRouter(SYSTEM_UI_ROUTES),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    const router = TestBed.inject(Router);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const pageContent = (): HTMLElement => {
      const element = root.querySelector('.page-content');
      if (!(element instanceof HTMLElement)) {
        throw new Error('The active workspace must render its shared page-content container.');
      }
      return element;
    };
    const removedFooterCopy = [
      'Live runtime, market and Portfolio snapshots · Read only',
      'Live Harvester strategy mode and market snapshots · BUY controls require confirmation',
      'Explicitly confirmed Bitunix Futures orders · LIVE only',
      'Read-only persisted Harvester records',
      'Read-only Ledger · Harvester owns broker synchronization, persistence and accounting.',
      'Broker execution history · Harvester-owned accounting · Read only',
    ];

    for (const route of ['/trading/orders/exchanges', '/trading/orders/open']) {
      await router.navigateByUrl(route);
      fixture.detectChanges();

      expect(pageContent().classList.contains('page-content-wide'),
        `${route} must use the full available workspace width.`).toBe(true);
      for (const footerCopy of removedFooterCopy) {
        expect(root.textContent).not.toContain(footerCopy);
      }
    }

    for (const route of ['/trading', '/trading/bots', '/trading/console', '/trading/orders', '/trading/ledger']) {
      await router.navigateByUrl(route);
      fixture.detectChanges();

      expect(root.querySelector('.page-footer'),
        `${route} must not render the removed explanatory footer.`).toBeNull();
      for (const footerCopy of removedFooterCopy) {
        expect(root.textContent).not.toContain(footerCopy);
      }
    }

    await router.navigateByUrl('/github');
    fixture.detectChanges();
    expect(pageContent().classList.contains('page-content-wide'),
      'The GitHub PR workspace must retain its full-width layout.').toBe(true);
    expect(root.querySelector('.page-footer'),
      'The GitHub PRs page must not render the explanatory public/read-only footer.').toBeNull();
    expect(root.textContent).not.toContain('Public GitHub pull requests · Local-only labels · No GitHub mutations');

    fixture.destroy();
  });

  it('preserves a deep link while Harvester availability is still being checked', async () => {
    const state = signal<'checking' | 'available' | 'unavailable'>('checking');
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state } },
        provideHttpClient(), provideHttpClientTesting(), provideRouter(SYSTEM_UI_ROUTES),
      ],
    }).compileComponents();

    const router = TestBed.inject(Router);
    await router.navigateByUrl('/markets');
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(router.url, 'the startup checking state must preserve the requested Market Screener after its legacy URL redirects').toBe('/trading/markets');
    expect(fixture.componentInstance.activePage()).toBe('markets');

    state.set('unavailable');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.url, 'a confirmed Harvester outage must retain the fail-closed Overview redirect').toBe('/trading');

    fixture.destroy();
  });

  it('renders the Coinzilla dashboard shell and the live Overview workspace', async () => {
    vi.stubGlobal('WebSocket', BotsTestWebSocket as unknown as typeof WebSocket);
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: signal<'available'>('available') } },
        provideHttpClient(), provideHttpClientTesting(), provideRouter(SYSTEM_UI_ROUTES),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('http://127.0.0.1:4201/api/v1/trading/operator/status')
      .flush({ ok: true, data: createBotsSnapshot().data.status.data });
    await fixture.whenStable();

    const renderedRoot = fixture.nativeElement as HTMLElement;
    const renderedText = renderedRoot.textContent as string;
    const brandMark = renderedRoot.querySelector('.brand-mascot') as HTMLImageElement | null;

    expect(
      brandMark?.getAttribute('src'),
      'The approved mascot must load from a same-origin static asset rather than a remote embedded image.',
    ).toBe('/coinzilla-mark.svg');

    expect(renderedRoot.querySelector('.sidebar'), 'the dashboard must not reserve a fixed left sidebar for primary navigation').toBeNull();
    expect(renderedRoot.querySelector('.topbar .primary-nav'), 'primary workspace navigation must live in the horizontal top bar').not.toBeNull();
    expect(renderedRoot.querySelector('.topbar .breadcrumb'), 'the shared header must not show a redundant Workspace/page breadcrumb.').toBeNull();
    expect(renderedText, 'The dashboard shell must retain its product identity.').toContain('coinzilla');
    expect(renderedText, 'The primary navigation must retain Overview.').toContain('Overview');
    expect(renderedText, 'The dashboard shell must identify the Overview as a live Harvester view.').toContain('LIVE SYSTEM VIEW');
    expect(renderedText, 'The Overview shell must no longer label its live data as a preview.').not.toContain('PREVIEW');
    expect(renderedText, 'The Overview shell must not describe live data as fictional.').not.toContain('fictional demo data');
    expect(renderedText, 'Overview must show its live system-health panel.').toContain('System health');
    expect(renderedText, 'Overview must not render the removed fictional performance chart.').not.toContain('Portfolio performance');
    fixture.destroy();
  });

  it('provides a dedicated Bots workspace from the live Harvester snapshot stream', async () => {
    vi.stubGlobal('WebSocket', BotsTestWebSocket as unknown as typeof WebSocket);
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: signal<'available'>('available') } },
        provideHttpClient(), provideHttpClientTesting(), provideRouter(SYSTEM_UI_ROUTES),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('http://127.0.0.1:4201/api/v1/trading/operator/status')
      .flush({ ok: true, data: createBotsSnapshot().data.status.data });
    await fixture.whenStable();
    await TestBed.inject(Router).navigateByUrl('/trading');
    await fixture.whenStable();
    fixture.detectChanges();
    const botsButton = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('a.section-nav-item'))
      .find((button) => button.textContent?.includes('Bots')) as HTMLAnchorElement | undefined;
    expect(botsButton, 'The Trading workspace navigation must expose Bots as a contextual destination.').toBeDefined();
    if (!botsButton) return;

    botsButton.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const socket = BotsTestWebSocket.instances.at(-1);
    if (!socket) throw new Error('Bots workspace did not open its WebSocket connection.');
    socket.open();
    socket.sendMessage(createBotsSnapshot());
    fixture.detectChanges();

    http.expectNone('http://127.0.0.1:4201/api/v1/trading/operator/status');
    http.expectNone('http://127.0.0.1:4201/api/v1/trading/operator/markets');
    http.expectNone('http://127.0.0.1:4201/api/v1/trading/operator/portfolio');

    const renderedText = (fixture.nativeElement as HTMLElement).textContent as string;
    expect(renderedText, 'The Bots workspace must identify itself as a live Harvester control surface.').toContain('HARVESTER / BOT CONTROL');
    expect(renderedText, 'The Bots workspace must summarize the active runtime strategy mode.').toContain('Strategy mode');
    expect(renderedText, 'The Bots workspace must expose process uptime.').toContain('Running time');
    expect(renderedText, 'The Bots workspace must expose configured market controls.').toContain('Market controls');
    expect(renderedText, 'The Bots workspace must show the Portfolio position view.').toContain('Portfolio positions');

    fixture.destroy();
    vi.unstubAllGlobals();
    BotsTestWebSocket.instances = [];
  });

  it('navigates to real-record Orders, Fills and Commissions pages', async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: signal<'available'>('available') } },
        provideHttpClient(), provideRouter(SYSTEM_UI_ROUTES),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    await TestBed.inject(Router).navigateByUrl('/trading');
    await fixture.whenStable();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const ordersButton = Array.from(root.querySelectorAll('a.section-nav-item'))
      .find((button) => button.textContent?.includes('Orders')) as HTMLAnchorElement;
    ordersButton.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Persisted history unavailable');
    expect(fixture.nativeElement.textContent).toContain('Orders');

    const ledgerButton = Array.from(root.querySelectorAll('a.section-nav-item'))
      .find((button) => button.textContent?.includes('Ledger')) as HTMLAnchorElement;
    ledgerButton.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const historyButton = Array.from(root.querySelectorAll('a.context-subnav-item'))
      .find((button) => button.textContent?.includes('History')) as HTMLAnchorElement;
    historyButton.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const fillsButton = Array.from(root.querySelectorAll('a.context-subnav-item'))
      .find((button) => button.textContent?.includes('Fills')) as HTMLAnchorElement;
    fillsButton.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Fills');

    const commissionsButton = Array.from(root.querySelectorAll('a.context-subnav-item'))
      .find((button) => button.textContent?.includes('Commissions')) as HTMLAnchorElement;
    commissionsButton.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Commissions');
  });

  it('navigates to the separate live Open Orders page without replacing persisted order history', async () => {
    class TestWebSocket extends EventTarget {
      constructor(readonly url: string) { super(); }
      close(): void { this.dispatchEvent(new Event('close')); }
    }
    vi.stubGlobal('WebSocket', TestWebSocket as unknown as typeof WebSocket);
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: signal<'available'>('available') } },
        provideHttpClient(), provideRouter(SYSTEM_UI_ROUTES),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    await TestBed.inject(Router).navigateByUrl('/trading');
    await fixture.whenStable();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const ordersTab = Array.from(root.querySelectorAll('a.section-nav-item'))
      .find((button) => button.textContent?.includes('Orders')) as HTMLAnchorElement;
    ordersTab.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const openOrdersButton = Array.from(root.querySelectorAll('a.context-subnav-item'))
      .find((button) => button.textContent?.includes('Open Orders')) as HTMLAnchorElement;
    expect(openOrdersButton).toBeDefined();
    openOrdersButton.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Open Orders');
    expect(fixture.nativeElement.textContent).toContain('HARVESTER / LIVE ACCOUNT SNAPSHOTS');
    expect(fixture.nativeElement.textContent).toContain('Waiting for open-order snapshots');

    fixture.destroy();
    vi.unstubAllGlobals();
  });

  it('automatically refreshes GitHub PRs on every page visit and retains manual Refresh as a backup', async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: signal<'available'>('available') } },
        provideHttpClient(), provideHttpClientTesting(), provideRouter(SYSTEM_UI_ROUTES),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const router = TestBed.inject(Router);
    const http = TestBed.inject(HttpTestingController);
    const openPullRequestsUrl = 'https://api.github.com/repos/45s/coinzilla/pulls?state=open&per_page=100&page=1';
    const mergedPullRequestsUrl = 'https://api.github.com/repos/45s/coinzilla/pulls?state=closed&per_page=100&page=1';
    const flushMergedRefresh = async (message: string): Promise<void> => {
      const pending: { value?: TestRequest } = {};
      await vi.waitFor(() => {
        pending.value = http.expectOne(mergedPullRequestsUrl, message);
      });
      if (!pending.value) throw new Error('The GitHub merged-PR refresh request did not arrive.');
      pending.value.flush([]);
    };

    const githubButton = Array.from(root.querySelectorAll('a.nav-item'))
      .find((button) => button.textContent?.includes('GitHub')) as HTMLAnchorElement;
    expect(githubButton, 'GitHub must remain an independent top-level destination.').toBeDefined();
    githubButton.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const initialOpenRequest = http.expectOne(openPullRequestsUrl, 'Entering GitHub must automatically fetch the latest open PRs.');
    expect(initialOpenRequest.request.method, 'The automatic open-PR refresh must remain a read-only GET.').toBe('GET');
    initialOpenRequest.flush([]);
    await fixture.whenStable();
    await flushMergedRefresh('Entering GitHub must also refresh its merged-PR summary.');
    expect(root.querySelector('.topbar .breadcrumb'), 'The GitHub page must omit the redundant global breadcrumb.').toBeNull();
    const topbarText = root.querySelector('.topbar')?.textContent ?? '';
    expect(topbarText, 'The shared header must not show page-specific API labels or the removed CZ control.').not.toMatch(/PUBLIC READ ONLY|GITHUB API|\\bCZ\\b/);
    expect(root.querySelector('.topbar button.theme-toggle'), 'The theme control must remain in the shared header.').not.toBeNull();
    expect(root.querySelector('.page-content')?.classList.contains('page-content-wide'),
      'The GitHub PR workspace must use the available page width.').toBe(true);
    expect(root.querySelector('.page-footer'),
      'The GitHub page must not render an explanatory footer.').toBeNull();
    expect(root.textContent).not.toContain('Public GitHub pull requests · Local-only labels · No GitHub mutations');

    await router.navigateByUrl('/trading');
    await fixture.whenStable();
    fixture.detectChanges();
    await router.navigateByUrl('/github');
    await fixture.whenStable();
    fixture.detectChanges();

    const revisitOpenRequest = http.expectOne(openPullRequestsUrl, 'Revisiting GitHub must trigger a fresh open-PR request without pressing Refresh.');
    expect(revisitOpenRequest.request.method, 'A revisit refresh must remain a read-only GET.').toBe('GET');
    revisitOpenRequest.flush([]);
    await fixture.whenStable();
    await flushMergedRefresh('Revisiting GitHub must refresh the merged-PR summary as well.');

    const manualRefresh = root.querySelector<HTMLButtonElement>('.floating-refresh-button');
    expect(manualRefresh, 'The manual Refresh button must remain available as a backup.').not.toBeNull();
    await vi.waitFor(() => expect(manualRefresh?.disabled, 'The automatic revisit refresh must finish before exercising the manual backup.').toBe(false));
    manualRefresh?.click();
    const manualOpenRequest = http.expectOne(openPullRequestsUrl, 'The manual backup button must still request current open PR data.');
    expect(manualOpenRequest.request.method, 'Manual refresh must remain a read-only GET.').toBe('GET');
    manualOpenRequest.flush([]);
    await fixture.whenStable();
    fixture.detectChanges();
    await flushMergedRefresh('Manual refresh must also update the merged-PR summary.');

    fixture.destroy();
  });

  it('exposes independent tools and groups all trading destinations', async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: signal<'available'>('available') } },
        provideHttpClient(), provideRouter(SYSTEM_UI_ROUTES),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    await TestBed.inject(Router).navigateByUrl('/trading');
    await fixture.whenStable();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const labels = Array.from(root.querySelectorAll('a.nav-item')).map((button) => button.textContent?.replace(/\\s+/g, ' ').trim());
    const githubButton = Array.from(root.querySelectorAll('a.nav-item'))
      .find((button) => button.textContent?.includes('GitHub'));

    expect(
      githubButton?.querySelector('svg.nav-icon-github'),
      'The GitHub destination must render a recognizable GitHub mark instead of a Unicode branch glyph.',
    ).not.toBeNull();
    expect(labels).toEqual(['⇧Trading', 'GitHub', '▶Scenario Runner', 'YTYouTube Manager']);
    expect(labels.some((label) => label?.includes('Brokers'))).toBe(false);

    const botsButton = Array.from(root.querySelectorAll('a.section-nav-item'))
      .find((button) => button.textContent?.includes('Bots')) as HTMLAnchorElement;
    botsButton.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const botTabs = Array.from(root.querySelectorAll('.section-nav-item'));
    expect(botTabs.map((tab) => tab.textContent?.trim())).toEqual([
      'Overview', 'Bots', 'Markets', 'Trading Console', 'Orders', 'Ledger',
    ]);
    fixture.destroy();
  });

  it('offers only Light and Dark themes and persists the selected theme', async () => {
    window.localStorage.removeItem('coinzilla.dashboard.theme');
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: signal<'available'>('available') } },
        provideHttpClient(), provideRouter(SYSTEM_UI_ROUTES),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const themeToggle = root.querySelector('button.theme-toggle') as HTMLButtonElement | null;
    expect(root.querySelector('select[aria-label="SystemUi theme"]'), 'Theme selection must not use a dropdown.').toBeNull();
    expect(themeToggle, 'The top bar must expose a direct one-click theme toggle.').not.toBeNull();
    expect(themeToggle?.getAttribute('aria-label'), 'A Light theme must announce the action to switch to Dark.').toBe('Switch to Dark theme');
    expect(themeToggle?.getAttribute('aria-pressed'), 'The toggle must expose Dark as inactive while Light is selected.').toBe('false');
    expect(document.documentElement.dataset['theme'], 'The root document must receive the default Light palette.').toBe('light');

    themeToggle?.click();
    fixture.detectChanges();

    expect(document.documentElement.dataset['theme'], 'One click must activate the Dark palette.').toBe('dark');
    expect(window.localStorage.getItem('coinzilla.dashboard.theme'), 'The selected Dark palette must persist across page reloads.').toBe('dark');
    expect(themeToggle?.getAttribute('aria-label'), 'A Dark theme must announce the action to switch back to Light.').toBe('Switch to Light theme');
    expect(themeToggle?.getAttribute('aria-pressed'), 'The toggle must expose Dark as active after selection.').toBe('true');

    themeToggle?.click();
    fixture.detectChanges();
    expect(document.documentElement.dataset['theme'], 'A second click must restore the Light palette.').toBe('light');

    fixture.destroy();
    window.localStorage.removeItem('coinzilla.dashboard.theme');
  });

  it('defaults to Light and normalizes stored theme preferences', () => {
    window.localStorage.setItem('coinzilla.dashboard.theme', 'dark');
    expect(readSavedSystemUiTheme(window.localStorage), 'A previously saved Dark palette must take precedence over the default.').toBe('dark');
    expect(readSavedSystemUiTheme(undefined), 'A fresh SystemUi install must use the Light default.').toBe('light');
    expect(readSavedSystemUiTheme({
      getItem: () => 'not-a-theme',
    }), 'An invalid saved theme must safely fall back to Light.').toBe('light');
    expect(readSavedSystemUiTheme({
      getItem: () => { throw new Error('storage unavailable'); },
    }), 'Unavailable browser storage must safely fall back to Light.').toBe('light');
    window.localStorage.removeItem('coinzilla.dashboard.theme');
  });
  it('hides Harvester-dependent navigation and blocks direct page selection while unavailable', async () => {
    vi.stubGlobal('WebSocket', BotsTestWebSocket as unknown as typeof WebSocket);
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: signal<'unavailable'>('unavailable') } },
        provideHttpClient(), provideHttpClientTesting(), provideRouter(SYSTEM_UI_ROUTES),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    TestBed.inject(HttpTestingController)
      .expectOne('http://127.0.0.1:4201/api/v1/trading/operator/status')
      .error(new ProgressEvent('error'));

    const root = fixture.nativeElement as HTMLElement;
    const labels = Array.from(root.querySelectorAll('a.nav-item')).map((button) => button.textContent?.replace(/\s+/g, ' ').trim());
    expect(labels, 'offline navigation must retain Trading Overview and independent GitHub access').toEqual([
      '⇧Trading', 'GitHub',
    ]);

    fixture.componentInstance.selectSubPage('orders');
    expect(fixture.componentInstance.activePage(), 'direct selection of persisted Orders must be rejected while Harvester is offline').toBe('overview');
    fixture.componentInstance.selectSubPage('markets');
    expect(fixture.componentInstance.activePage(), 'the Market Screener must be gated because its snapshot is served by Harvester').toBe('overview');
    fixture.componentInstance.selectSection('bots');
    expect(fixture.componentInstance.activePage(), 'direct selection of the Bots section must be rejected while Harvester is offline').toBe('overview');
    fixture.destroy();
    vi.unstubAllGlobals();
  });

  it('returns an open dependent workspace to Overview on outage and restores navigation on recovery', async () => {
    vi.stubGlobal('WebSocket', BotsTestWebSocket as unknown as typeof WebSocket);
    const state = signal<'checking' | 'available' | 'unavailable'>('available');
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state } },
        provideHttpClient(), provideHttpClientTesting(), provideRouter(SYSTEM_UI_ROUTES),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    TestBed.inject(HttpTestingController)
      .expectOne('http://127.0.0.1:4201/api/v1/trading/operator/status')
      .flush({ ok: true, data: createBotsSnapshot().data.status.data });
    await TestBed.inject(Router).navigateByUrl('/trading');
    await fixture.whenStable();
    fixture.detectChanges();

    const bots = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('a.section-nav-item'))
      .find((button) => button.textContent?.includes('Bots')) as HTMLAnchorElement;
    bots.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.componentInstance.activePage(), 'a reachable Harvester must permit opening Bots').toBe('bots');

    state.set('unavailable');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.componentInstance.activePage(), 'an outage must evict the user from a dependent workspace').toBe('overview');
    expect(
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('a.nav-item'))
        .map((button) => button.textContent?.replace(/\s+/g, ' ').trim()),
      'offline primary navigation must hide all Harvester-dependent workspaces',
    ).toEqual(['⇧Trading', 'GitHub']);

    state.set('available');
    fixture.detectChanges();
    expect(
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('a.section-nav-item'))
        .some((button) => button.textContent?.includes('Bots')),
      'a successful recovery must restore the Bots navigation entry',
    ).toBe(true);
    fixture.destroy();
    vi.unstubAllGlobals();
  });

});
