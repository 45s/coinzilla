import type {
  LedgerSnapshot,
  LedgerStorageStatus,
  LedgerSyncStartResult,
  LedgerSyncStatus,
} from '../contracts';
import { createLedgerLoader } from './load-ledger';
import { createLedgerSynchronizer } from './start-ledger-sync';
import type { LedgerGateway } from './ports';
import { describeLedgerRequestError } from './describe-error';
import { describeLedgerSyncStartResults } from './describe-sync-start-results';

export interface LedgerDashboardState {
  readonly phase: 'idle' | 'loading' | 'ready' | 'error';
  readonly snapshot: LedgerSnapshot | null;
  readonly storageStatus: LedgerStorageStatus | null;
  readonly storageStatusErrorMessage: string | null;
  readonly syncStatuses: readonly LedgerSyncStatus[];
  readonly syncResults: readonly LedgerSyncStartResult[];
  readonly loading: boolean;
  readonly synchronizing: boolean;
  readonly errorMessage: string | null;
  readonly updatedAt: string | null;
}

export interface LedgerDashboardController {
  getState(): LedgerDashboardState;
  refresh(options?: { readonly includeStorageStatus?: boolean }): Promise<void>;
  synchronize(options?: { readonly rebuild?: boolean }): Promise<readonly LedgerSyncStartResult[]>;
}

export function createInitialLedgerDashboardState(): LedgerDashboardState {
  return Object.freeze({
    phase: 'idle',
    snapshot: null,
    storageStatus: null,
    storageStatusErrorMessage: null,
    syncStatuses: Object.freeze([]),
    syncResults: Object.freeze([]),
    loading: false,
    synchronizing: false,
    errorMessage: null,
    updatedAt: null,
  });
}

function reconcileStartResults(
  results: readonly LedgerSyncStartResult[],
  statuses: readonly LedgerSyncStatus[],
): readonly LedgerSyncStartResult[] {
  return results.map((result) => {
    if (!result.providerIdentity || !result.environment) {
      return result;
    }
    const matchingStatus = statuses.find((entry) =>
      entry.environment === result.environment
      && entry.providerIdentity.providerType === result.providerIdentity?.providerType
      && entry.providerIdentity.providerInstanceId === result.providerIdentity?.providerInstanceId
      && entry.providerIdentity.accountId === result.providerIdentity?.accountId);
    if (!matchingStatus?.status) {
      return result;
    }
    return Object.freeze({
      ...result,
      status: matchingStatus.status.status,
    });
  });
}

export function createLedgerDashboardController({
  gateway,
  onStateChange,
  now = () => new Date().toISOString(),
}: {
  readonly gateway: LedgerGateway;
  readonly onStateChange: (state: LedgerDashboardState) => void;
  readonly now?: () => string;
}): LedgerDashboardController {
  const loader = createLedgerLoader({ gateway });
  const synchronizer = createLedgerSynchronizer({ gateway });
  let state = createInitialLedgerDashboardState();

  function publish(changes: Partial<LedgerDashboardState>): void {
    state = Object.freeze({
      ...state,
      ...changes,
    });
    onStateChange(state);
  }

  async function refresh({ includeStorageStatus = true }: { readonly includeStorageStatus?: boolean } = {}): Promise<void> {
    publish({
      phase: state.snapshot ? state.phase : 'loading',
      loading: true,
      errorMessage: null,
    });
    const storageStatusRequest = includeStorageStatus
      ? gateway.getStorageStatus()
        .then((storageStatus) => ({
          storageStatus,
          errorMessage: null,
        }))
        .catch((error) => ({
          storageStatus: state.storageStatus,
          errorMessage: describeLedgerRequestError(error),
        }))
      : Promise.resolve({
        storageStatus: state.storageStatus,
        errorMessage: state.storageStatusErrorMessage,
      });
    try {
      const snapshot = await loader.load();
      const storageStatus = await storageStatusRequest;
      const syncResults = reconcileStartResults(state.syncResults, snapshot.syncStatuses);
      const syncStartErrorMessage = describeLedgerSyncStartResults(syncResults);
      publish({
        phase: 'ready',
        snapshot,
        storageStatus: storageStatus.storageStatus,
        storageStatusErrorMessage: storageStatus.errorMessage,
        syncStatuses: snapshot.syncStatuses,
        syncResults,
        loading: false,
        errorMessage: syncStartErrorMessage,
        updatedAt: now(),
      });
    } catch (error) {
      const storageStatus = await storageStatusRequest;
      const syncStartErrorMessage = describeLedgerSyncStartResults(state.syncResults);
      const requestError = describeLedgerRequestError(error);
      publish({
        phase: 'error',
        storageStatus: storageStatus.storageStatus,
        storageStatusErrorMessage: storageStatus.errorMessage,
        loading: false,
        errorMessage: [requestError, syncStartErrorMessage].filter(Boolean).join(' · '),
      });
    }
  }

  async function synchronize(options: { readonly rebuild?: boolean } = {}): Promise<readonly LedgerSyncStartResult[]> {
    publish({
      synchronizing: true,
      errorMessage: null,
    });
    try {
      const results = await synchronizer.start(options);
      publish({
        syncResults: Object.freeze([...results]),
      });
      await refresh();
      return results;
    } catch (error) {
      publish({
        errorMessage: describeLedgerRequestError(error),
      });
      return [];
    } finally {
      publish({
        synchronizing: false,
      });
    }
  }

  return Object.freeze({
    getState: () => state,
    refresh,
    synchronize,
  });
}
