import type { LedgerGateway } from './ports';

export function createLedgerLoader({ gateway }: { readonly gateway: LedgerGateway }) {
  return Object.freeze({
    load: () => gateway.getSnapshot(),
  });
}
