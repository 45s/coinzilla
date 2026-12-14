import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { AppComponent } from './app';

describe('workspace navigation shell', () => {
  it('keeps broker section navigation inside a sticky header across the page', async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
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
});
