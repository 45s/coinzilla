import { describe, expect, it, vi } from 'vitest';

import type { LedgerSnapshot, LedgerStorageStatus, LedgerSyncStatus } from '../contracts';
import type { LedgerGateway } from './ports';
import { createInitialLedgerDashboardState, createLedgerDashboardController } from './ledger-dashboard';

const connectedStorageStatus: LedgerStorageStatus = {
  state: 'connected',
  configured: true,
  databaseName: 'coinzilla_ledger',
  checkedAt: '2026-11-30T10:00:00.000Z',
  latencyMs: 8,
  collections: { executions: false, orders: false, syncCursors: false, syncStatuses: false },
  errorCode: null,
};

const emptySnapshot: LedgerSnapshot = {
  marketSummaries: [],
  positions: [],
  executions: [],
  syncStatuses: [],
};

const runningStatus: LedgerSyncStatus = {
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
};

function createGateway(overrides: Partial<LedgerGateway> = {}): LedgerGateway {
  return {
    getSnapshot: vi.fn(async () => emptySnapshot),
    getStorageStatus: vi.fn(async () => connectedStorageStatus),
    getSynchronizationStatuses: vi.fn(async () => [] as readonly LedgerSyncStatus[]),
    startSynchronization: vi.fn(async () => []),
    ...overrides,
  };
}

describe('Ledger dashboard application controller', () => {
  it('starts with an honest empty state and no fabricated records', () => {
    const state = createInitialLedgerDashboardState();

    expect(state.phase).toBe('idle');
    expect(state.snapshot).toBeNull();
    expect(state.syncStatuses).toEqual([]);
    expect(state.storageStatus).toBeNull();
    expect(state.errorMessage).toBeNull();
  });

  it('loads the authoritative snapshot and account synchronization statuses', async () => {
    const gateway = createGateway({
      getSnapshot: vi.fn(async () => emptySnapshot),
      getSynchronizationStatuses: vi.fn(async () => [runningStatus]),
    });
    const onStateChange = vi.fn();
    const controller = createLedgerDashboardController({
      gateway,
      onStateChange,
      now: () => '2026-11-30T10:05:00.000Z',
    });

    await controller.refresh();

    expect(gateway.getSnapshot).toHaveBeenCalledOnce();
    expect(gateway.getSynchronizationStatuses).toHaveBeenCalledOnce();
    expect(controller.getState()).toMatchObject({
      phase: 'ready',
      loading: false,
      updatedAt: '2026-11-30T10:05:00.000Z',
      storageStatus: connectedStorageStatus,
      syncStatuses: [runningStatus],
    });
    expect(onStateChange).toHaveBeenCalled();
  });

  it('preserves the last successful snapshot when a later refresh fails', async () => {
    const gateway = createGateway({
      getSnapshot: vi.fn()
        .mockResolvedValueOnce(emptySnapshot)
        .mockRejectedValueOnce({
          error: {
            code: 'HARVESTER_LEDGER_UNAVAILABLE',
            message: 'MongoDB is unavailable.',
          },
        }),
    });
    const controller = createLedgerDashboardController({
      gateway,
      onStateChange: () => {},
    });

    await controller.refresh();
    await controller.refresh();

    expect(controller.getState()).toMatchObject({
      phase: 'error',
      snapshot: emptySnapshot,
      errorMessage: 'MongoDB is unavailable.',
    });
  });

  it('starts a sync through the gateway and keeps the returned run visible', async () => {
    const startResult = {
      status: 'running' as const,
      runId: 'run-1',
      environment: 'testnet' as const,
      providerIdentity: runningStatus.providerIdentity,
    };
    const gateway = createGateway({
      startSynchronization: vi.fn(async () => [startResult]),
      getSynchronizationStatuses: vi.fn(async () => []),
    });
    const controller = createLedgerDashboardController({
      gateway,
      onStateChange: () => {},
    });

    await expect(controller.synchronize()).resolves.toEqual([startResult]);

    expect(gateway.startSynchronization).toHaveBeenCalledOnce();
    expect(controller.getState().syncResults).toEqual([startResult]);
  });

  it('surfaces an unavailable broker-history sync result instead of silently clearing it', async () => {
    const unavailableResult = {
      status: 'unavailable' as const,
      code: 'LEDGER_BROKER_HISTORY_UNAVAILABLE',
      environment: 'testnet' as const,
      providerIdentity: runningStatus.providerIdentity,
    };
    const gateway = createGateway({
      startSynchronization: vi.fn(async () => [unavailableResult]),
    });
    const controller = createLedgerDashboardController({
      gateway,
      onStateChange: () => {},
    });

    await controller.synchronize();
    await controller.refresh({ includeStorageStatus: false });

    expect(controller.getState().syncResults).toEqual([unavailableResult]);
    expect(controller.getState().errorMessage).toContain('LEDGER_BROKER_HISTORY_UNAVAILABLE',
      'A later status poll must not erase an unavailable sync-start result.');
  });

  it('reports API errors without converting them into a successful empty snapshot', async () => {
    const gateway = createGateway({
      getSnapshot: vi.fn().mockRejectedValue(new Error('Connection refused')),
    });
    const controller = createLedgerDashboardController({
      gateway,
      onStateChange: () => {},
    });

    await controller.refresh();

    expect(controller.getState()).toMatchObject({
      phase: 'error',
      snapshot: null,
      errorMessage: 'Connection refused',
    });
  });
});


describe('Ledger storage health presentation state', () => {
  it('keeps MongoDB health visible when execution history is unavailable', async () => {
    const gateway = createGateway({
      getSnapshot: vi.fn().mockRejectedValue({ error: { code: 'LEDGER_UNAVAILABLE', message: 'Ledger records are unavailable.' } }),
      getStorageStatus: vi.fn(async () => connectedStorageStatus),
    });
    const controller = createLedgerDashboardController({ gateway, onStateChange: () => {} });

    await controller.refresh();

    expect(controller.getState()).toMatchObject({
      phase: 'error',
      snapshot: null,
      storageStatus: connectedStorageStatus,
      storageStatusErrorMessage: null,
    });
  });

  it('preserves the last known storage status if a later health request fails', async () => {
    const gateway = createGateway({
      getStorageStatus: vi.fn()
        .mockResolvedValueOnce(connectedStorageStatus)
        .mockRejectedValueOnce(new Error('Health request failed')),
    });
    const controller = createLedgerDashboardController({ gateway, onStateChange: () => {} });

    await controller.refresh();
    await controller.refresh();

    expect(controller.getState().storageStatus).toEqual(connectedStorageStatus);
    expect(controller.getState().storageStatusErrorMessage).toBe('Health request failed');
  });
});


describe('Ledger health refresh cadence', () => {
  it('does not probe MongoDB during synchronization status polling', async () => {
    const gateway = createGateway();
    const controller = createLedgerDashboardController({ gateway, onStateChange: () => {} });

    await controller.refresh();
    await controller.refresh({ includeStorageStatus: false });

    expect(gateway.getStorageStatus).toHaveBeenCalledOnce();
    expect(gateway.getSnapshot).toHaveBeenCalledTimes(2);
    expect(gateway.getSynchronizationStatuses).toHaveBeenCalledTimes(2);
  });
});
