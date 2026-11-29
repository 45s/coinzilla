import { describe, expect, it } from 'vitest';

import { parseTradingHistoryUpdatedEvent } from './realtime';

describe('Trading History event parser', () => {
  it('extracts resource invalidations from supported update events', () => {
    expect(parseTradingHistoryUpdatedEvent({
      serializedMessage: '{"type":"trading-history.updated","resources":["orders","fills"]}',
    }), 'Supported events must expose their affected resource names.').toEqual({
      kind: 'updated',
      resources: ['orders', 'fills'],
    });
  });

  it('keeps metadata refreshes valid when resources are omitted', () => {
    expect(parseTradingHistoryUpdatedEvent({
      serializedMessage: '{"type":"trading-history.updated"}',
    }), 'A valid update without resource names must still trigger metadata refresh.').toEqual({ kind: 'updated', resources: [] });
  });

  it('distinguishes unrelated events from malformed transport messages', () => {
    expect(parseTradingHistoryUpdatedEvent({
      serializedMessage: '{"type":"other"}',
    }), 'A valid event for another feature must be ignored without closing the stream.').toEqual({ kind: 'ignored' });
    for (const serializedMessage of ['not-json', 'null', '[]']) {
      expect(parseTradingHistoryUpdatedEvent({ serializedMessage }), 'Malformed transport messages must be identified for connection recovery.').toEqual({ kind: 'invalid' });
    }
  });
});
