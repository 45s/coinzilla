import type { LedgerGateway } from './ports';

export function createLedgerSynchronizer({ gateway }: { readonly gateway: LedgerGateway }) {
  return Object.freeze({
    start: () => gateway.startSynchronization(),
  });
}
