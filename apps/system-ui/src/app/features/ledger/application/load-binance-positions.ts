import type { BinancePositionGateway } from './ports';
import type { ExchangeAccountPositions } from '../../exchanges/contracts';

export interface BinancePositionLoadResult {
  readonly data: ExchangeAccountPositions | null;
  readonly error: string | null;
}

interface BinancePositionAccount {
  readonly providerInstanceId: string;
}

type BinancePositionLoader = (
  accounts: readonly BinancePositionAccount[],
  options?: { readonly forceRefresh?: boolean },
) => Promise<Record<string, BinancePositionLoadResult>>;

export function createBinancePositionLoader({ gateway }: {
  readonly gateway: BinancePositionGateway;
}): BinancePositionLoader {
  if (typeof gateway?.getBinancePositions !== 'function') {
    throw new TypeError('Binance position loading requires a positions gateway');
  }
  return async (accounts, { forceRefresh = false } = {}) => {
    const results = await Promise.all(accounts.map(async ({ providerInstanceId }) => {
      try {
        return [providerInstanceId, {
          data: await gateway.getBinancePositions(providerInstanceId, { forceRefresh }),
          error: null,
        }] as const;
      } catch {
        return [providerInstanceId, {
          data: null,
          error: 'Harvester could not retrieve Binance execution history for this account.',
        }] as const;
      }
    }));
    return Object.fromEntries(results);
  };
}
