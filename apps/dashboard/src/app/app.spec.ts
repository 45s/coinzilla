import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AppComponent } from './app';
import { HarvesterAvailabilityService } from './harvester-availability.service';
import { readSavedDashboardTheme } from './app-model';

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

  it('renders the Coinzilla dashboard shell and the live Overview workspace', async () => {
    vi.stubGlobal('WebSocket', BotsTestWebSocket as unknown as typeof WebSocket);
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: signal<'available'>('available') } },
        provideHttpClient(), provideHttpClientTesting(),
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

    expect(renderedRoot.querySelector('.sidebar'), 'the dashboard must not reserve a fixed left sidebar for primary navigation').toBeNull();
    expect(renderedRoot.querySelector('.topbar .primary-nav'), 'primary workspace navigation must live in the horizontal top bar').not.toBeNull();
    expect(renderedRoot.querySelector('.topbar .breadcrumb'), 'horizontal navigation must preserve the workspace breadcrumb').not.toBeNull();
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
        provideHttpClient(), provideHttpClientTesting(),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('http://127.0.0.1:4201/api/v1/trading/operator/status')
      .flush({ ok: true, data: createBotsSnapshot().data.status.data });
    await fixture.whenStable();
    const botsButton = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button.nav-item'))
      .find((button) => button.textContent?.includes('Bots')) as HTMLButtonElement | undefined;
    expect(botsButton, 'The primary navigation must expose Bots as a separate workspace.').toBeDefined();
    if (!botsButton) return;

    botsButton.click();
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
        provideHttpClient(),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const brokersButton = Array.from(root.querySelectorAll('button.nav-item'))
      .find((button) => button.textContent?.includes('Brokers')) as HTMLButtonElement;
    brokersButton.click();
    fixture.detectChanges();
    const ordersButton = Array.from(root.querySelectorAll('button.section-nav-item'))
      .find((button) => button.textContent?.includes('Orders')) as HTMLButtonElement;
    ordersButton.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Connecting to Harvester');
    expect(fixture.nativeElement.textContent).toContain('Orders');

    const historyButton = Array.from(root.querySelectorAll('button.section-nav-item'))
      .find((button) => button.textContent?.includes('History')) as HTMLButtonElement;
    historyButton.click();
    fixture.detectChanges();

    const fillsButton = Array.from(root.querySelectorAll('button.context-subnav-item'))
      .find((button) => button.textContent?.includes('Fills')) as HTMLButtonElement;
    fillsButton.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Fills');

    const commissionsButton = Array.from(root.querySelectorAll('button.context-subnav-item'))
      .find((button) => button.textContent?.includes('Commissions')) as HTMLButtonElement;
    commissionsButton.click();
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
        provideHttpClient(),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const brokersButton = Array.from(root.querySelectorAll('button.nav-item'))
      .find((button) => button.textContent?.includes('Brokers')) as HTMLButtonElement;
    brokersButton.click();
    fixture.detectChanges();
    const ordersTab = Array.from(root.querySelectorAll('button.section-nav-item'))
      .find((button) => button.textContent?.includes('Orders')) as HTMLButtonElement;
    ordersTab.click();
    fixture.detectChanges();
    const openOrdersButton = Array.from(root.querySelectorAll('button.context-subnav-item'))
      .find((button) => button.textContent?.includes('Open Orders')) as HTMLButtonElement;
    expect(openOrdersButton).toBeDefined();
    openOrdersButton.click();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Open Orders');
    expect(fixture.nativeElement.textContent).toContain('HARVESTER / LIVE ACCOUNT SNAPSHOTS');
    expect(fixture.nativeElement.textContent).toContain('Waiting for open-order snapshots');

    fixture.destroy();
    vi.unstubAllGlobals();
  });

  it('navigates to the read-only GitHub PRs page and loads public GitHub data', async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: signal<'available'>('available') } },
        provideHttpClient(), provideHttpClientTesting(),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const githubButton = Array.from(root.querySelectorAll('button.nav-item'))
      .find((button) => button.textContent?.includes('GitHub')) as HTMLButtonElement;
    expect(githubButton).toBeDefined();
    githubButton.click();
    fixture.detectChanges();

    const request = TestBed.inject(HttpTestingController)
      .expectOne('https://api.github.com/repos/45s/coinzilla/pulls?state=open&per_page=100&page=1');
    expect(root.querySelector('.topbar .breadcrumb')?.textContent).toContain('GitHub');
    expect(root.textContent).toContain('PUBLIC READ ONLY');
    expect(
      root.querySelector('.page-content')?.classList.contains('page-content-wide'),
      'The GitHub PR workspace must use the available page width.',
    ).toBe(true);
    expect(
      root.querySelector('.page-footer')?.textContent,
      'The redundant Dashboard brand footer must be hidden on the GitHub page.',
    ).not.toContain('Coinzilla Dashboard');
    expect(
      root.querySelector('.page-footer')?.classList.contains('page-footer-github'),
      'The remaining GitHub status note must stay aligned to the right.',
    ).toBe(true);
    request.flush([]);

    fixture.destroy();
  });

  it('shows section-specific tabs and keeps future destinations visibly unavailable', async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: signal<'available'>('available') } },
        provideHttpClient(),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const brokersButton = Array.from(root.querySelectorAll('button.nav-item'))
      .find((button) => button.textContent?.includes('Brokers')) as HTMLButtonElement;
    brokersButton.click();
    fixture.detectChanges();

    let tabs = Array.from(root.querySelectorAll('.section-nav-item'));
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual(['Markets', 'Orders', 'History', 'Ledger']);

    const ordersTab = tabs.find((tab) => tab.textContent?.trim() === 'Orders') as HTMLButtonElement;
    ordersTab.click();
    fixture.detectChanges();
    expect(ordersTab.classList.contains('active')).toBe(true);
    let secondaryTabs = Array.from(root.querySelectorAll('.context-subnav-item'));
    expect(secondaryTabs.map((tab) => tab.textContent?.trim())).toEqual(['Orders', 'Open Orders', 'Exchanges']);
    expect(secondaryTabs[0]?.getAttribute('aria-current')).toBe('page');

    const historyTab = tabs.find((tab) => tab.textContent?.trim() === 'History') as HTMLButtonElement;
    historyTab.click();
    fixture.detectChanges();
    expect(historyTab.classList.contains('active')).toBe(true);
    secondaryTabs = Array.from(root.querySelectorAll('.context-subnav-item'));
    expect(secondaryTabs.map((tab) => tab.textContent?.trim())).toEqual(['Fills', 'Commissions']);
    expect(secondaryTabs[0]?.classList.contains('active')).toBe(true);
    secondaryTabs[1]?.dispatchEvent(new Event('click'));
    fixture.detectChanges();
    expect(historyTab.classList.contains('active')).toBe(true);
    expect(root.querySelectorAll('.context-subnav-item')[1]?.getAttribute('aria-current')).toBe('page');

    const botsButton = Array.from(root.querySelectorAll('button.nav-item'))
      .find((button) => button.textContent?.includes('Bots')) as HTMLButtonElement;
    botsButton.click();
    fixture.detectChanges();
    tabs = Array.from(root.querySelectorAll('.section-nav-item'));
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([
      'Operators', 'Orders', 'Positions SOON', 'Portfolio',
    ]);
    expect(tabs[2]?.getAttribute('aria-disabled')).toBe('true');
    expect(root.querySelectorAll('.context-subnav-item')).toHaveLength(0);

    fixture.destroy();
  });

  it('offers only Light and Dark themes and persists the selected theme', async () => {
    window.localStorage.removeItem('coinzilla.dashboard.theme');
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: HarvesterAvailabilityService, useValue: { state: signal<'available'>('available') } },
        provideHttpClient(),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const themeToggle = root.querySelector('button.theme-toggle') as HTMLButtonElement | null;
    expect(root.querySelector('select[aria-label="Dashboard theme"]'), 'Theme selection must not use a dropdown.').toBeNull();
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
    expect(readSavedDashboardTheme(window.localStorage), 'A previously saved Dark palette must take precedence over the default.').toBe('dark');
    expect(readSavedDashboardTheme(undefined), 'A fresh Dashboard install must use the Light default.').toBe('light');
    expect(readSavedDashboardTheme({
      getItem: () => 'not-a-theme',
    }), 'An invalid saved theme must safely fall back to Light.').toBe('light');
    expect(readSavedDashboardTheme({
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
        provideHttpClient(), provideHttpClientTesting(),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    TestBed.inject(HttpTestingController)
      .expectOne('http://127.0.0.1:4201/api/v1/trading/operator/status')
      .error(new ProgressEvent('error'));

    const root = fixture.nativeElement as HTMLElement;
    const labels = Array.from(root.querySelectorAll('button.nav-item')).map((button) => button.textContent?.replace(/\\s+/g, ' ').trim());
    expect(labels, 'offline navigation must retain only independent Overview and GitHub entry points').toEqual([
      '◫ Overview', '⑂ GitHub',
    ]);

    fixture.componentInstance.selectSubPage('orders');
    expect(fixture.componentInstance.activePage(), 'direct selection of persisted Orders must be rejected while Harvester is offline').toBe('overview');
    fixture.componentInstance.selectSubPage('markets');
    expect(fixture.componentInstance.activePage(), 'the Market Screener must be gated because its snapshot is served by Harvester').toBe('overview');
    fixture.componentInstance.selectSection('bots');
    expect(fixture.componentInstance.activePage(), 'direct selection of the Bots section must be rejected while Harvester is offline').toBe('overview');
    fixture.componentInstance.selectSection('brokers');
    expect(fixture.componentInstance.activePage(), 'the Brokers section must be rejected because every current destination depends on Harvester').toBe('overview');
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
        provideHttpClient(), provideHttpClientTesting(),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    TestBed.inject(HttpTestingController)
      .expectOne('http://127.0.0.1:4201/api/v1/trading/operator/status')
      .flush({ ok: true, data: createBotsSnapshot().data.status.data });

    const bots = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button.nav-item'))
      .find((button) => button.textContent?.includes('Bots')) as HTMLButtonElement;
    bots.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.activePage(), 'a reachable Harvester must permit opening Bots').toBe('bots');

    state.set('unavailable');
    fixture.detectChanges();
    expect(fixture.componentInstance.activePage(), 'an outage must evict the user from a dependent workspace').toBe('overview');
    expect(
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button.nav-item'))
        .map((button) => button.textContent?.replace(/\\s+/g, ' ').trim()),
      'offline primary navigation must hide all Harvester-dependent workspaces',
    ).toEqual(['◫ Overview', '⑂ GitHub']);

    state.set('available');
    fixture.detectChanges();
    expect(
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button.nav-item'))
        .some((button) => button.textContent?.includes('Bots')),
      'a successful recovery must restore the Bots navigation entry',
    ).toBe(true);
    fixture.destroy();
    vi.unstubAllGlobals();
  });

});
