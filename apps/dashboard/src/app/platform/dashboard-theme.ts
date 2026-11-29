import {
  DASHBOARD_THEME_STORAGE_KEY,
  readSavedDashboardTheme,
  type DashboardTheme,
  type DashboardThemeStorageReader,
} from '../app-model';

interface DashboardThemeStorage extends DashboardThemeStorageReader {
  setItem(key: string, value: string): void;
}

export interface DashboardThemePort {
  readSavedTheme(): DashboardTheme;
  apply(theme: DashboardTheme): void;
  save(theme: DashboardTheme): void;
}

export function createBrowserDashboardThemePort(document: Document): DashboardThemePort {
  let storage: DashboardThemeStorage | null = null;
  try {
    storage = document.defaultView?.localStorage ?? null;
  } catch {
    storage = null;
  }

  return {
    readSavedTheme: () => readSavedDashboardTheme(storage),
    apply(theme): void {
      if (document.documentElement) {
        document.documentElement.dataset['theme'] = theme;
      }
    },
    save(theme): void {
      try {
        storage?.setItem(DASHBOARD_THEME_STORAGE_KEY, theme);
      } catch {
        // Keep the selected theme usable when browser storage is unavailable.
      }
    },
  };
}
