import { describe, expect, it } from 'vitest';

import { parseScenarioRunnerUpdateEvent } from './scenario-runner-event';

describe('Scenario Runner realtime event parser', () => {
  it('returns a normalized run id for a valid update event', () => {
    const event = JSON.stringify({
      type: 'scenario-runner.update',
      data: { runId: ' run-42 ' },
    });

    expect(parseScenarioRunnerUpdateEvent(event), 'A valid Scenario Runner update must yield its normalized run id.').toBe('run-42');
  });

  it('ignores unrelated events and update events without a run id', () => {
    expect(
      parseScenarioRunnerUpdateEvent(JSON.stringify({ type: 'heartbeat', data: { runId: 'run-1' } })),
      'Unrelated transport events must not trigger run refreshes.',
    ).toBeNull();
    expect(
      parseScenarioRunnerUpdateEvent(JSON.stringify({ type: 'scenario-runner.update', data: {} })),
      'An update without a run id must not trigger a refresh.',
    ).toBeNull();
    expect(
      parseScenarioRunnerUpdateEvent(JSON.stringify({ type: 'scenario-runner.update', data: { runId: '   ' } })),
      'A whitespace-only run id must not be accepted.',
    ).toBeNull();
  });

  it('ignores malformed or non-string transport payloads', () => {
    expect(parseScenarioRunnerUpdateEvent('{invalid json'), 'Malformed JSON must be ignored without throwing.').toBeNull();
    expect(parseScenarioRunnerUpdateEvent({ type: 'scenario-runner.update' }), 'Non-string event payloads must be ignored.').toBeNull();
  });
});
