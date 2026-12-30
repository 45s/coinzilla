import {
  isCompleteBotsRuntimeStatusPayload,
  readBotsMarketRows,
  readBotsPortfolioPositions,
  readBotsRuntimeStatus,
  type BotsMarketRow,
  type BotsPortfolioPosition,
  type BotsRuntimeStatus,
} from './view-model';

export interface BotsOperatorResource {
  readonly ok: true;
  readonly data: Record<string, unknown>;
}

export interface BotsUnavailableResource {
  readonly ok: false;
  readonly error: {
    readonly code: string;
    readonly message: string;
  };
}

export type BotsSnapshotResource = BotsOperatorResource | BotsUnavailableResource;

export interface BotsSnapshotData {
  readonly status: BotsOperatorResource;
  readonly markets: BotsOperatorResource;
  readonly portfolio: BotsOperatorResource;
}

export interface BotsSnapshotUnavailableData {
  readonly status: BotsSnapshotResource;
  readonly markets: BotsSnapshotResource;
  readonly portfolio: BotsSnapshotResource;
}

export interface BotsSnapshotMessage {
  readonly type: 'bots.snapshot';
  readonly version: 1;
  readonly revision: number;
  readonly observedAt: string;
  readonly data: BotsSnapshotData;
}

export interface BotsStateUpdatedMessage {
  readonly type: 'bots.state.updated';
  readonly version: 1;
  readonly revision: number;
  readonly observedAt: string;
  readonly data: BotsSnapshotData;
}

export interface BotsStateUpdatedUnavailableMessage {
  readonly type: 'bots.state.updated.unavailable';
  readonly version: 1;
  readonly revision: number;
  readonly observedAt: string;
  readonly data: BotsSnapshotUnavailableData;
}

export interface BotsSnapshotUnavailableMessage {
  readonly type: 'bots.snapshot.unavailable';
  readonly version: 1;
  readonly revision: number;
  readonly observedAt: string;
  readonly data: BotsSnapshotUnavailableData;
}

export type BotsWebSocketMessage = BotsSnapshotMessage | BotsStateUpdatedMessage | BotsStateUpdatedUnavailableMessage | BotsSnapshotUnavailableMessage;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAvailableResource(value: unknown): value is BotsOperatorResource {
  return isRecord(value) && value['ok'] === true && isRecord(value['data']);
}

function isUnavailableResource(value: unknown): value is BotsUnavailableResource {
  if (!isRecord(value) || value['ok'] !== false || !isRecord(value['error'])) {
    return false;
  }
  const error = value['error'];
  return typeof error['code'] === 'string' && typeof error['message'] === 'string';
}

function isStatusData(value: unknown): boolean {
  return isCompleteBotsRuntimeStatusPayload(value);
}

function isMarketsData(value: unknown): boolean {
  if (!isRecord(value)
    || typeof value['observedAt'] !== 'number'
    || !Number.isSafeInteger(value['observedAt'])
    || value['observedAt'] < 0
    || typeof value['tradingEnabled'] !== 'boolean'
    || typeof value['userDataReady'] !== 'boolean'
    || typeof value['userDataStatus'] !== 'string'
    || !Array.isArray(value['markets'])) {
    return false;
  }
  return value['markets'].every((market) => isRecord(market)
    && typeof market['symbol'] === 'string'
    && typeof market['enabled'] === 'boolean'
    && typeof market['readiness'] === 'string'
    && Array.isArray(market['blockers'])
    && (market['operatorBuysPaused'] === undefined || typeof market['operatorBuysPaused'] === 'boolean')
    && (market['latestPrice'] === undefined || market['latestPrice'] === null || typeof market['latestPrice'] === 'string')
    && (market['priceFresh'] === undefined || market['priceFresh'] === null || typeof market['priceFresh'] === 'boolean'));
}

function isPositionData(value: unknown): boolean {
  if (!isRecord(value)
    || typeof value['symbol'] !== 'string'
    || typeof value['activeQuantity'] !== 'string'
    || typeof value['investedQuote'] !== 'string') {
    return false;
  }
  for (const field of ['freeQuantity', 'totalQuantity', 'quoteNetCashFlow']) {
    if (value[field] !== undefined && value[field] !== null && typeof value[field] !== 'string') {
      return false;
    }
  }
  if (value['recovery'] === null) {
    return true;
  }
  const recovery = value['recovery'];
  return isRecord(recovery)
    && typeof recovery['buyCost'] === 'string'
    && typeof recovery['netSellProceeds'] === 'string'
    && typeof recovery['outstandingRecoveryAmount'] === 'string'
    && typeof recovery['realizedNetProfit'] === 'string';
}

function isPortfolioData(value: unknown): boolean {
  if (!isRecord(value)
    || typeof value['observedAt'] !== 'number'
    || !Number.isSafeInteger(value['observedAt'])
    || value['observedAt'] < 0
    || !Array.isArray(value['positions'])) {
    return false;
  }
  return value['positions'].every(isPositionData);
}

function isStatusResource(value: unknown): value is BotsSnapshotResource {
  return isUnavailableResource(value)
    || (isAvailableResource(value) && isStatusData(value['data']));
}

function isMarketsResource(value: unknown): value is BotsSnapshotResource {
  return isUnavailableResource(value)
    || (isAvailableResource(value) && isMarketsData(value['data']));
}

function isPortfolioResource(value: unknown): value is BotsSnapshotResource {
  return isUnavailableResource(value)
    || (isAvailableResource(value) && isPortfolioData(value['data']));
}

function isSnapshotData(value: unknown): value is BotsSnapshotUnavailableData {
  return isRecord(value)
    && isStatusResource(value['status'])
    && isMarketsResource(value['markets'])
    && isPortfolioResource(value['portfolio']);
}

function isSnapshotEnvelope(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || value['version'] !== 1 || typeof value['observedAt'] !== 'string') {
    return false;
  }
  const observedAt = Date.parse(value['observedAt']);
  return Number.isSafeInteger(value['revision'])
    && Number(value['revision']) > 0
    && Number.isFinite(observedAt)
    && observedAt >= 0
    && isSnapshotData(value['data']);
}

export function parseBotsWebSocketMessage(raw: string): BotsWebSocketMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isSnapshotEnvelope(value)) {
    return null;
  }
  const { status, markets, portfolio } = value['data'] as BotsSnapshotUnavailableData;
  if (value['type'] === 'bots.snapshot') {
    if (!isAvailableResource(status) || !isAvailableResource(markets) || !isAvailableResource(portfolio)) {
      return null;
    }
    return value as unknown as BotsSnapshotMessage;
  }
  if (value['type'] === 'bots.snapshot.unavailable') {
    if (isAvailableResource(status) && isAvailableResource(markets) && isAvailableResource(portfolio)) {
      return null;
    }
    return value as unknown as BotsSnapshotUnavailableMessage;
  }
  if (value['type'] === 'bots.state.updated') {
    if (!isAvailableResource(status) || !isAvailableResource(markets) || !isAvailableResource(portfolio)) {
      return null;
    }
    return value as unknown as BotsStateUpdatedMessage;
  }
  if (value['type'] === 'bots.state.updated.unavailable') {
    if (isAvailableResource(status) && isAvailableResource(markets) && isAvailableResource(portfolio)) return null;
    return value as unknown as BotsStateUpdatedUnavailableMessage;
  }
  return null;
}

export type BotsSnapshotFreshness = 'waiting' | 'fresh' | 'stale' | 'unavailable';

export interface BotsRealtimeState {
  readonly revision: number;
  readonly status: BotsRuntimeStatus | null;
  readonly markets: readonly BotsMarketRow[];
  readonly positions: readonly BotsPortfolioPosition[];
  readonly observedAt: string | null;
  readonly freshness: BotsSnapshotFreshness;
  readonly errorMessage: string | null;
}

export interface BotsRealtimeTransition {
  readonly state: BotsRealtimeState;
  readonly accepted: boolean;
  readonly snapshotUpdated: boolean;
}

export function createEmptyBotsRealtimeState(): BotsRealtimeState {
  return {
    revision: 0,
    status: null,
    markets: [],
    positions: [],
    observedAt: null,
    freshness: 'waiting',
    errorMessage: null,
  };
}

/**
 * Applies a versioned authoritative read-model event atomically.
 * Older revisions are ignored; partial/unavailable updates never erase a
 * previously complete snapshot.
 */
export function applyBotsWebSocketMessage(input: {
  readonly state: BotsRealtimeState;
  readonly message: BotsWebSocketMessage;
}): BotsRealtimeTransition {
  const { state, message } = input;
  if (message.revision <= state.revision) {
    return { state, accepted: false, snapshotUpdated: false };
  }

  if (message.type === 'bots.snapshot.unavailable' || message.type === 'bots.state.updated.unavailable') {
    const hasSnapshot = state.status !== null;
    return {
      accepted: true,
      snapshotUpdated: false,
      state: {
        ...state,
        revision: message.revision,
        freshness: hasSnapshot ? 'stale' : 'unavailable',
        errorMessage: hasSnapshot
          ? 'A Harvester operator read model is unavailable. The last complete snapshot is retained.'
          : 'A Harvester operator read model is unavailable. Waiting for a complete snapshot.',
      },
    };
  }

  if (!isStatusData(message.data.status.data)
    || !isMarketsData(message.data.markets.data)
    || !isPortfolioData(message.data.portfolio.data)) {
    return { state, accepted: false, snapshotUpdated: false };
  }

  const status = readBotsRuntimeStatus(message.data.status.data);
  if (!status) {
    const hasSnapshot = state.status !== null;
    return {
      accepted: true,
      snapshotUpdated: false,
      state: {
        ...state,
        revision: message.revision,
        freshness: hasSnapshot ? 'stale' : 'unavailable',
        errorMessage: 'Harvester returned an invalid runtime snapshot. The last complete snapshot is retained.',
      },
    };
  }

  return {
    accepted: true,
    snapshotUpdated: true,
    state: {
      revision: message.revision,
      status,
      markets: readBotsMarketRows(message.data.markets.data),
      positions: readBotsPortfolioPositions(message.data.portfolio.data),
      observedAt: message.observedAt,
      freshness: 'fresh',
      errorMessage: null,
    },
  };
}

const BOTS_RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

export function botsReconnectDelayMs(attempt: number): number {
  const normalizedAttempt = Number.isSafeInteger(attempt) ? Math.max(0, attempt) : 0;
  const index = Math.min(normalizedAttempt, BOTS_RECONNECT_DELAYS_MS.length - 1);
  return BOTS_RECONNECT_DELAYS_MS[index] ?? BOTS_RECONNECT_DELAYS_MS[0] ?? 1_000;
}

export function botsReconnectStatus(attempt: number): 'offline' | 'reconnecting' {
  const normalizedAttempt = Number.isSafeInteger(attempt) ? Math.max(0, attempt) : 0;
  return normalizedAttempt + 1 >= BOTS_RECONNECT_DELAYS_MS.length ? 'offline' : 'reconnecting';
}

export interface BotsCommandAcceptancePlan {
  readonly snapshotFreshness: 'fresh' | 'stale';
  readonly pendingSnapshotLabel: string | null;
  readonly successMessage: string;
}

export function planBotsCommandAcceptance(input: {
  readonly commandLabel: string;
  readonly revisionBeforeCommand: number;
  readonly currentRevision: number;
}): BotsCommandAcceptancePlan {
  if (input.currentRevision === input.revisionBeforeCommand) {
    return {
      snapshotFreshness: 'stale',
      pendingSnapshotLabel: input.commandLabel,
      successMessage: `${input.commandLabel} accepted; waiting for the live snapshot.`,
    };
  }
  return {
    snapshotFreshness: 'fresh',
    pendingSnapshotLabel: null,
    successMessage: `${input.commandLabel} accepted by Harvester.`,
  };
}

export interface BotsCommandSnapshotPlan {
  readonly pendingSnapshotLabel: string | null;
  readonly successMessage: string | null;
}

export function planBotsCommandSnapshotUpdate(input: {
  readonly pendingSnapshotLabel: string | null;
  readonly snapshotUpdated: boolean;
}): BotsCommandSnapshotPlan {
  if (!input.snapshotUpdated || input.pendingSnapshotLabel === null) {
    return {
      pendingSnapshotLabel: input.pendingSnapshotLabel,
      successMessage: null,
    };
  }
  return {
    pendingSnapshotLabel: null,
    successMessage: `${input.pendingSnapshotLabel} state synchronized.`,
  };
}
