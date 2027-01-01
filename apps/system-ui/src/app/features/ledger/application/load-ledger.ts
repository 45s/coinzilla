import type { LedgerGateway } from './ports';

export function createLedgerLoader({ gateway }: { readonly gateway: Pick<LedgerGateway, 'getSnapshot' | 'getSynchronizationStatuses'> }) {
  return Object.freeze({
    load: async () => {
      const [snapshot, syncStatuses] = await Promise.all([
        gateway.getSnapshot(),
        gateway.getSynchronizationStatuses(),
      ]);
      return Object.freeze({
        ...snapshot,
        syncStatuses: Object.freeze([...syncStatuses]),
      });
    },
  });
}
