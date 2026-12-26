import { describe, expect, it } from 'vitest';

import { isLedgerSynchronizationRunning } from './is-sync-running';

describe('Ledger synchronization state policy', () => {
  it('recognizes an active account synchronization', () => {
    expect(isLedgerSynchronizationRunning([{
      environment: 'testnet',
      providerIdentity: {
        providerType: 'binance',
        providerInstanceId: 'binance-primary',
        accountId: 'account-one',
      },
      status: {
        runId: 'run-1',
        status: 'running',
        startedAt: '2026-11-30T10:00:00.000Z',
        completedAt: null,
        marketsAttempted: [],
        marketsQueried: [],
        marketsFailed: [],
        ordersObserved: 0,
        fillsObserved: 0,
        fillsPersisted: 0,
        executionsInserted: 0,
        executionsDuplicate: 0,
        errorCode: null,
      },
    }])).toBe(true);
  });

  it('does not mistake missing or terminal statuses for an active sync', () => {
    expect(isLedgerSynchronizationRunning([])).toBe(false);
    expect(isLedgerSynchronizationRunning([{
      environment: 'testnet',
      providerIdentity: {
        providerType: 'binance',
        providerInstanceId: 'binance-primary',
        accountId: 'account-one',
      },
      status: null,
    }])).toBe(false);
  });
});
