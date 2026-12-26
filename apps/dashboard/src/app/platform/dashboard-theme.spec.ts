import { describe, expect, it, vi } from 'vitest';

import type { DashboardTheme } from '../app-model';

import { createBrowserDashboardThemePort } from './dashboard-theme';

describe('createBrowserDashboardThemePort', () => {
  it('reads, applies, and persists the selected dashboard theme', () => {
    const storage = {
      getItem: vi.fn(() => 'light'),
      setItem: vi.fn(),
    };
    const document = {
      defaultView: { localStorage: storage },
      documentElement: { dataset: {} as Record<string, string> },
    } as unknown as Document;
    const theme = createBrowserDashboardThemePort(document);

    expect(theme.readSavedTheme(), 'the stored Light choice must be restored').toBe('light');
    theme.apply('dark' as DashboardTheme);
    theme.save('dark' as DashboardTheme);

    expect(document.documentElement.dataset['theme'], 'the selected Dark theme must be applied to the document').toBe('dark');
    expect(storage.setItem, 'the selected Dark theme must be persisted for the next visit').toHaveBeenCalledWith('coinzilla.dashboard.theme', 'dark');
  });

  it('tolerates unavailable browser storage while continuing to apply the theme', () => {
    const document = {
      defaultView: {
        get localStorage(): Storage {
          throw new Error('storage unavailable');
        },
      },
      documentElement: { dataset: {} as Record<string, string> },
    } as unknown as Document;
    const theme = createBrowserDashboardThemePort(document);

    expect(theme.readSavedTheme(), 'unavailable browser storage must use the Light default').toBe('light');
    expect(() => theme.save('light'), 'theme persistence must tolerate unavailable browser storage').not.toThrow();
    theme.apply('light');
    expect(document.documentElement.dataset['theme'], 'the Light theme must still apply when storage is unavailable').toBe('light');
  });
});
