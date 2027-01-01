import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom, map, type Observable } from 'rxjs';

import type { MarketSource } from './market-source';

export type { MarketSource } from './market-source';

export interface MarketScreenerRow {
  readonly symbol: string;
  readonly base: string | null;
  readonly quote: string | null;
  readonly symbolStatus: string | null;
  readonly isApiSupported: boolean | null;
  readonly maxLeverage: number | null;
  readonly lastPrice: string | null;
  readonly markPrice: string | null;
  readonly open: string | null;
  readonly high: string | null;
  readonly low: string | null;
  readonly quoteVol: string | null;
  readonly baseVol: string | null;
  readonly change5m: string | null;
  readonly change1h: string | null;
  readonly change4h: string | null;
  readonly change24h: string | null;
}

export interface MarketScreenerSnapshot {
  readonly provider: 'bitunix';
  readonly marketType: 'futures';
  readonly observedAt: string;
  readonly markets: readonly MarketScreenerRow[];
}

interface MarketScreenerResponse {
  readonly ok: true;
  readonly data: MarketScreenerSnapshot;
}

const MARKET_SCREENER_URL = 'http://127.0.0.1:4201/api/v1/markets/bitunix/futures';

@Injectable({ providedIn: 'root' })
export class MarketScreenerApi {
  private readonly http = inject(HttpClient);

  readonly bitunixFuturesSnapshot = signal<MarketScreenerSnapshot | null>(null);

  loadBitunixFuturesMarkets(): Promise<MarketScreenerSnapshot> {
    return firstValueFrom(this.getBitunixFuturesMarkets());
  }

  getBitunixFuturesMarkets(): Observable<MarketScreenerSnapshot> {
    return this.http.get<MarketScreenerResponse>(MARKET_SCREENER_URL).pipe(
      map((response) => response.data),
    );
  }
}
