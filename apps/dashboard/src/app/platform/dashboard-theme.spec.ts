import { describe, expect, it, vi } from 'vitest';

import { createBrowserDashboardThemePort } from './dashboard-theme';
import type { DashboardTheme } from '../app-model';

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

    expect(theme.readSavedTheme()).toBe('light');
    theme.apply('dark' as DashboardTheme);
    theme.save('dark' as DashboardTheme);

    expect(document.documentElement.dataset['theme']).toBe('dark');
    expect(storage.setItem).toHaveBeenCalledWith('coinzilla.dashboard.theme', 'dark');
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

    expect(theme.readSavedTheme()).toBe('light');
    expect(() => theme.save('light')).not.toThrow();
    theme.apply('light');
    expect(document.documentElement.dataset['theme']).toBe('light');
  });
});
