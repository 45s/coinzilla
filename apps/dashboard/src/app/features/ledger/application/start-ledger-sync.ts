import type { LedgerGateway } from './ports';

export function createLedgerSynchronizer({ gateway }: { readonly gateway: Pick<LedgerGateway, 'startSynchronization'> }) {
  return Object.freeze({
    start: (options?: { readonly rebuild?: boolean }) => gateway.startSynchronization(options),
  });
}
