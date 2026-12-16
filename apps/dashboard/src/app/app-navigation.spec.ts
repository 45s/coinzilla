import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { describe, expect, it } from 'vitest';

import { AppComponent } from './app';
import { HarvesterAvailabilityService } from './harvester-availability.service';

describe('workspace navigation shell', () => {
  it('keeps broker section navigation inside a sticky header across the page', async () => {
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

    const header = root.querySelector('.workspace-header');
    const sectionNavigation = root.querySelector('.section-nav');
    expect(header, 'The topbar and broker navigation must share one sticky workspace header.').not.toBeNull();
    expect(sectionNavigation, 'Selecting Brokers must render Markets, Orders, History and Ledger navigation.').not.toBeNull();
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
