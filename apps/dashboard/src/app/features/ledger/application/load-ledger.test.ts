import { describe, expect, it, vi } from 'vitest';

import type { LedgerSnapshot, LedgerSyncStatus } from '../contracts';
import { createLedgerLoader } from './load-ledger';

describe('Ledger loading use case', () => {
  it('returns the authoritative snapshot from the Ledger gateway without calculating accounting data', async () => {
    const snapshot: LedgerSnapshot = {
      marketSummaries: [],
      positions: [],
      executions: [],
      syncStatuses: [],
    };
    const gateway = {
      getSnapshot: vi.fn(async () => snapshot),
      startSynchronization: vi.fn(),
      getSynchronizationStatuses: vi.fn(async () => [] as readonly LedgerSyncStatus[]),
    };
    const loader = createLedgerLoader({ gateway });

    await expect(loader.load()).resolves.toEqual(snapshot);
    expect(gateway.getSnapshot).toHaveBeenCalledOnce();
    expect(gateway.getSynchronizationStatuses).toHaveBeenCalledOnce();
    expect(gateway.startSynchronization).not.toHaveBeenCalled();
  });
});
