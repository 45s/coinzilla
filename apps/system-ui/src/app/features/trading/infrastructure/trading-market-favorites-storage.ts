import { DOCUMENT } from "@angular/common";
import { Injectable, inject } from "@angular/core";

import { getBrowserStorage } from "../../../platform/browser-storage";

const FAVORITES_KEY = "coinzilla.trading.favorite-markets.v1";

@Injectable({ providedIn: "root" })
export class TradingMarketFavoritesStorage {
  private readonly storage = getBrowserStorage(inject(DOCUMENT).defaultView ?? null);

  read(): string | null {
    try {
      return this.storage?.getItem(FAVORITES_KEY) ?? null;
    } catch {
      return null;
    }
  }

  write(value: string): boolean {
    try {
      if (!this.storage) return false;
      this.storage.setItem(FAVORITES_KEY, value);
      return true;
    } catch {
      return false;
    }
  }
}
