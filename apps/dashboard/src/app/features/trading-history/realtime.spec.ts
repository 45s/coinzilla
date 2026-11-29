import { describe, expect, it } from 'vitest';

import { parseTradingHistoryUpdatedEvent } from './realtime';

describe('Trading History event parser', () => {
  it('extracts resource invalidations from supported update events', () => {
    expect(parseTradingHistoryUpdatedEvent({
      serializedMessage: '{"type":"trading-history.updated","resources":["orders","fills"]}',
    }), 'Supported events must expose their affected resource names.').toEqual({
      resources: ['orders', 'fills'],
    });
  });

  it('keeps metadata refreshes valid when resources are omitted', () => {
    expect(parseTradingHistoryUpdatedEvent({
      serializedMessage: '{"type":"trading-history.updated"}',
    }), 'A valid update without resource names must still trigger metadata refresh.').toEqual({ resources: [] });
  });

  it('ignores unrelated or malformed transport messages', () => {
    for (const serializedMessage of ['{"type":"other"}', 'not-json', 'null', '[]']) {
      expect(parseTradingHistoryUpdatedEvent({ serializedMessage }), 'Unrelated and malformed events must be ignored.').toBeNull();
    }
  });
});
