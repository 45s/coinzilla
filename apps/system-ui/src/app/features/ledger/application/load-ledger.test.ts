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
      getStorageStatus: vi.fn(async () => ({
        state: 'connected' as const,
        configured: true,
        databaseName: 'coinzilla_ledger',
        checkedAt: '2026-11-30T10:00:00.000Z',
        latencyMs: 5,
        collections: { executions: false, orders: false, syncCursors: false, syncStatuses: false },
        errorCode: null,
      })),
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
