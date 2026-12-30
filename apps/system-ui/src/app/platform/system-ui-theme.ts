import {
  SYSTEM_UI_THEME_STORAGE_KEY,
  readSavedSystemUiTheme,
  type SystemUiTheme,
  type SystemUiThemeStorageReader,
} from '../app-model';

interface SystemUiThemeStorage extends SystemUiThemeStorageReader {
  setItem(key: string, value: string): void;
}

export interface SystemUiThemePort {
  readSavedTheme(): SystemUiTheme;
  apply(theme: SystemUiTheme): void;
  save(theme: SystemUiTheme): void;
}

export function createBrowserSystemUiThemePort(document: Document): SystemUiThemePort {
  let storage: SystemUiThemeStorage | null = null;
  try {
    storage = document.defaultView?.localStorage ?? null;
  } catch {
    storage = null;
  }

  return {
    readSavedTheme: () => readSavedSystemUiTheme(storage),
    apply(theme): void {
      if (document.documentElement) {
        document.documentElement.dataset['theme'] = theme;
      }
    },
    save(theme): void {
      try {
        storage?.setItem(SYSTEM_UI_THEME_STORAGE_KEY, theme);
      } catch {
        // Keep the selected theme usable when browser storage is unavailable.
      }
    },
  };
}
