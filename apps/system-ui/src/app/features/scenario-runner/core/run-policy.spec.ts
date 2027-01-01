import { describe, expect, it } from 'vitest';

import { canReplayScenarioRun, countRawSearchMatches } from './run-policy';

describe('Scenario Runner policy', () => {
  it('allows replay only for terminal run statuses', () => {
    for (const status of ['Completed', 'Failed', 'Cancelled', 'Timed out']) {
      expect(canReplayScenarioRun({ status }), `A terminal status ${status} must be replayable.`).toBe(true);
    }
    for (const status of ['Queued', 'Running', 'Cancelling', 'Unknown']) {
      expect(canReplayScenarioRun({ status }), `A non-terminal status ${status} must not be replayable.`).toBe(false);
    }
  });

  it('counts case-insensitive non-overlapping raw JSON matches and handles empty queries', () => {
    expect(countRawSearchMatches({ source: '{"symbol":"BTCUSDT","note":"btc"}', query: 'btc' }), 'Raw evidence search must be case-insensitive.').toBe(2);
    expect(countRawSearchMatches({ source: 'banana', query: 'ana' }), 'Search matches must be counted without overlapping occurrences.').toBe(1);
    expect(countRawSearchMatches({ source: 'anything', query: '   ' }), 'Whitespace-only search must have no active match count.').toBeNull();
    expect(countRawSearchMatches({ source: 'anything', query: 'missing' }), 'A non-matching search must return zero.').toBe(0);
  });
});
