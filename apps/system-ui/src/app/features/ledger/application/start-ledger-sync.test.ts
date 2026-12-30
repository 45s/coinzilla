import { describe, expect, it, vi } from 'vitest';

import { createLedgerSynchronizer } from './start-ledger-sync';

describe('Ledger synchronization use case', () => {
  it('sends one explicit synchronization command through the gateway', async () => {
    const result = [{ status: 'running' as const, runId: 'run-1' }];
    const gateway = {
      getSnapshot: vi.fn(),
      startSynchronization: vi.fn(async () => result),
      getSynchronizationStatuses: vi.fn(),
    };
    const synchronizer = createLedgerSynchronizer({ gateway });

    await expect(synchronizer.start()).resolves.toBe(result);
    expect(gateway.startSynchronization).toHaveBeenCalledOnce();
    expect(gateway.getSnapshot).not.toHaveBeenCalled();
  });
});
