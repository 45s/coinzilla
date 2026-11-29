import { describe, expect, it, vi } from 'vitest';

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

    expect(theme.readSavedTheme()).toBe('light');
    theme.apply('staradmin');
    theme.save('staradmin');

    expect(document.documentElement.dataset['theme']).toBe('staradmin');
    expect(storage.setItem).toHaveBeenCalledWith('coinzilla.dashboard.theme', 'staradmin');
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

    expect(theme.readSavedTheme()).toBe('staradmin');
    expect(() => theme.save('light')).not.toThrow();
    theme.apply('light');
    expect(document.documentElement.dataset['theme']).toBe('light');
  });
});
