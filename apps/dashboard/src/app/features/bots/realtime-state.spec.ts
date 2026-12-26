import { describe, expect, it } from 'vitest';

import {
  applyBotsWebSocketMessage,
  createEmptyBotsRealtimeState,
  parseBotsWebSocketMessage,
  type BotsWebSocketMessage,
} from './realtime';

const availableMessage = {
  type: 'bots.snapshot',
  version: 1,
  revision: 2,
  observedAt: '2026-11-29T12:00:00.000Z',
  data: {
    status: {
      ok: true as const,
      data: {
        observedAt: 120000,
        runtimeState: 'RUNNING',
        tradingEnabled: true,
        readiness: { state: 'READY', blockers: [] },
        userData: { ready: true, status: 'READY' },
        markets: { configured: 1, enabled: 1, blocked: 0 },
      },
    },
    markets: {
      ok: true as const,
      data: {
        observedAt: 120000,
        tradingEnabled: true,
        userDataReady: true,
        userDataStatus: 'READY',
        markets: [{ symbol: 'BTCUSDT', enabled: true, readiness: 'READY', blockers: [] }],
      },
    },
    portfolio: {
      ok: true as const,
      data: { observedAt: 120000, positions: [] },
    },
  },
} satisfies BotsWebSocketMessage;

const unavailableMessage = {
  type: 'bots.snapshot.unavailable',
  version: 1,
  revision: 3,
  observedAt: '2026-11-29T12:01:00.000Z',
  data: {
    status: { ok: false as const, error: { code: 'UNAVAILABLE', message: 'Status unavailable' } },
    markets: { ok: false as const, error: { code: 'UNAVAILABLE', message: 'Markets unavailable' } },
    portfolio: { ok: false as const, error: { code: 'UNAVAILABLE', message: 'Portfolio unavailable' } },
  },
} satisfies BotsWebSocketMessage;

describe('Bots realtime state transition', () => {
  it('applies only newer complete snapshots and marks them fresh', () => {
    const transition = applyBotsWebSocketMessage({
      state: createEmptyBotsRealtimeState(),
      message: availableMessage,
    });
    expect(transition.accepted, 'A newer complete snapshot must be accepted.').toBe(true);
    expect(transition.snapshotUpdated, 'A complete snapshot must be marked as updated.').toBe(true);
    expect(transition.state, 'A complete snapshot must update runtime, markets, positions and revision atomically.').toMatchObject({
      revision: 2,
      freshness: 'fresh',
      status: { runtimeState: 'RUNNING' },
      markets: [{ symbol: 'BTCUSDT' }],
      positions: [],
      observedAt: '2026-11-29T12:00:00.000Z',
      errorMessage: null,
    });
  });

  it('ignores stale or duplicate revisions without changing state', () => {
    const state = applyBotsWebSocketMessage({
      state: createEmptyBotsRealtimeState(),
      message: availableMessage,
    }).state;
    const transition = applyBotsWebSocketMessage({ state, message: availableMessage });
    expect(transition.accepted, 'A duplicate revision must be ignored.').toBe(false);
    expect(transition.state, 'Ignoring a duplicate revision must preserve the exact prior state.').toBe(state);
  });


  it('rejects snapshots with negative timestamps or market counts before they can become fresh', () => {
    const statusData = availableMessage.data.status.data;
    const negativeStatusTimestamp = {
      ...availableMessage,
      data: {
        ...availableMessage.data,
        status: { ok: true as const, data: { ...statusData, observedAt: -1 } },
      },
    };
    const negativeStatusCount = {
      ...availableMessage,
      data: {
        ...availableMessage.data,
        status: {
          ok: true as const,
          data: { ...statusData, markets: { configured: -1, enabled: 1, blocked: 0 } },
        },
      },
    };
    const negativeMarketsTimestamp = {
      ...availableMessage,
      data: {
        ...availableMessage.data,
        markets: { ok: true as const, data: { ...availableMessage.data.markets.data, observedAt: -1 } },
      },
    };
    const negativePortfolioTimestamp = {
      ...availableMessage,
      data: {
        ...availableMessage.data,
        portfolio: { ok: true as const, data: { ...availableMessage.data.portfolio.data, observedAt: -1 } },
      },
    };
    const preEpochEnvelope = { ...availableMessage, observedAt: '1969-12-31T23:59:59.999Z' };

    expect(parseBotsWebSocketMessage(JSON.stringify(negativeStatusTimestamp)), 'A negative runtime timestamp must be rejected at the WebSocket boundary.').toBeNull();
    expect(parseBotsWebSocketMessage(JSON.stringify(negativeStatusCount)), 'A negative runtime market count must be rejected at the WebSocket boundary.').toBeNull();
    expect(parseBotsWebSocketMessage(JSON.stringify(negativeMarketsTimestamp)), 'A negative market resource timestamp must be rejected.').toBeNull();
    expect(parseBotsWebSocketMessage(JSON.stringify(negativePortfolioTimestamp)), 'A negative portfolio resource timestamp must be rejected.').toBeNull();
    expect(parseBotsWebSocketMessage(JSON.stringify(preEpochEnvelope)), 'A pre-epoch envelope timestamp must not be treated as an authoritative snapshot.').toBeNull();
  });

  it('does not apply a malformed status as a fresh snapshot when called directly', () => {
    const state = createEmptyBotsRealtimeState();
    const malformedMessage = {
      ...availableMessage,
      data: {
        ...availableMessage.data,
        status: { ok: true as const, data: { ...availableMessage.data.status.data, observedAt: -1 } },
      },
    };

    const transition = applyBotsWebSocketMessage({ state, message: malformedMessage });
    expect(transition.accepted, 'Malformed status data must not advance the accepted snapshot revision.').toBe(false);
    expect(transition.snapshotUpdated, 'Malformed status data must never be marked as fresh.').toBe(false);
    expect(transition.state, 'Rejecting a malformed status must preserve the previous realtime state.').toBe(state);
  });

  it('retains the last complete snapshot when a newer read model becomes unavailable', () => {
    const state = applyBotsWebSocketMessage({
      state: createEmptyBotsRealtimeState(),
      message: availableMessage,
    }).state;
    const transition = applyBotsWebSocketMessage({ state, message: unavailableMessage });
    expect(transition.state, 'Unavailable resources must not erase the last authoritative snapshot.').toMatchObject({
      revision: 3,
      freshness: 'stale',
      status: state.status,
      markets: state.markets,
      positions: state.positions,
      errorMessage: 'A Harvester operator read model is unavailable. The last complete snapshot is retained.',
    });
    expect(transition.snapshotUpdated, 'An unavailable update must not be treated as a new complete snapshot.').toBe(false);
  });

  it('marks the snapshot unavailable when no complete snapshot has ever arrived', () => {
    const transition = applyBotsWebSocketMessage({
      state: createEmptyBotsRealtimeState(),
      message: unavailableMessage,
    });
    expect(transition.state, 'An initial unavailable read model must remain unavailable without fabricating data.').toMatchObject({
      revision: 3,
      freshness: 'unavailable',
      status: null,
      errorMessage: 'A Harvester operator read model is unavailable. Waiting for a complete snapshot.',
    });
  });
});
