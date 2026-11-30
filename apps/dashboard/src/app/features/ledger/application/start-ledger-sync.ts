import type { LedgerGateway } from './ports';

export function createLedgerSynchronizer({ gateway }: { readonly gateway: Pick<LedgerGateway, 'startSynchronization'> }) {
  return Object.freeze({
    start: () => gateway.startSynchronization(),
  });
}
