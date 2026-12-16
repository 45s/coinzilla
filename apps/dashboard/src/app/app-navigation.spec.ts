import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { describe, expect, it } from 'vitest';

import { AppComponent } from './app';
import { HarvesterAvailabilityService } from './harvester-availability.service';

describe('workspace navigation shell', () => {
  it('exposes Markets, Orders, History and Ledger as first-level navigation without Brokers', async () => {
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
    const primaryLabels = Array.from(root.querySelectorAll('button.nav-item')).map((button) => button.textContent?.trim());
    expect(primaryLabels, 'Markets, Orders, History and Ledger must be directly accessible in the primary navigation.').toContain('Markets');
    expect(primaryLabels, 'Orders must be promoted out of the removed Brokers section.').toContain('Orders');
    expect(primaryLabels, 'History must be promoted out of the removed Brokers section.').toContain('History');
    expect(primaryLabels, 'Ledger must be promoted out of the removed Brokers section.').toContain('Ledger');
    expect(primaryLabels, 'The Brokers wrapper must no longer appear in the primary navigation.').not.toContain('Brokers');
    const marketsButton = Array.from(root.querySelectorAll('button.nav-item'))
      .find((button) => button.textContent?.includes('Markets')) as HTMLButtonElement;
    marketsButton.click();
    fixture.detectChanges();

    const header = root.querySelector('.workspace-header');
    const sectionNavigation = root.querySelector('.section-nav');
    expect(header, 'The first-level navigation must remain inside the sticky workspace header.').not.toBeNull();
    expect(sectionNavigation, 'Promoted pages must not render the removed Brokers section navigation.').toBeNull();
    expect(
      getComputedStyle(header as HTMLElement).position,
      'The complete workspace header must remain sticky while the page content scrolls.',
    ).toBe('sticky');

    fixture.destroy();
  });
  it('keeps horizontal navigation strips from becoming nested vertical scroll containers', async () => {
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
    const brokersButton = Array.from(root.querySelectorAll('button.nav-item'))
      .find((button) => button.textContent?.includes('Brokers')) as HTMLButtonElement;
    brokersButton.click();
    fixture.detectChanges();
    const historyButton = Array.from(root.querySelectorAll('button.section-nav-item'))
      .find((button) => button.textContent?.trim() === 'History') as HTMLButtonElement;
    historyButton.click();
    fixture.detectChanges();

    const navigationStrips = [
      root.querySelector('.primary-nav'),
      root.querySelector('.section-nav'),
      root.querySelector('.context-subnav'),
    ].filter((element): element is HTMLElement => element !== null);

    expect(navigationStrips).toHaveLength(3);
    for (const strip of navigationStrips) {
      expect(
        getComputedStyle(strip).overflowY,
        'Horizontal navigation must never create its own vertical scroll area.',
      ).toBe('hidden');
    }

    const workspaceHeader = root.querySelector('.workspace-header') as HTMLElement;
    expect(getComputedStyle(workspaceHeader).zIndex).toBe('20');
    expect(getComputedStyle(workspaceHeader).pointerEvents).toBe('auto');

    const commissionsButton = Array.from(root.querySelectorAll('button.context-subnav-item'))
      .find((button) => button.textContent?.trim() === 'Commissions') as HTMLButtonElement;
    commissionsButton.click();
    fixture.detectChanges();
    expect(root.querySelector('.context-subnav-item.active')?.textContent?.trim()).toBe('Commissions');

    fixture.destroy();
  });

});
