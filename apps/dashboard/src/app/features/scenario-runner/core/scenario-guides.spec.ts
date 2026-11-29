import { describe, expect, it } from 'vitest';
import { getScenarioGuide } from './scenario-guides';
describe('generic Scenario Runner guide projection', () => {
  const details = { title: 'Example lifecycle', description: 'A source-published example lifecycle.', preconditions: ['Initial record exists.'], initialState: { state: 'ready' }, inputEvents: [{ type: 'STARTED', sequence: 1 }, { type: 'COMPLETED', sequence: 2 }], expectedState: { state: 'complete' }, expectedOrders: [], expectedAccounting: { reconciled: true }, expectedSideEffects: [], invariants: ['The final state is persisted.'] };
  it('projects arbitrary backend metadata without strategy knowledge', () => {
    const guide = getScenarioGuide({ scenarioName: 'Fallback title', executable: false, details });
    expect(guide?.title).toBe('Example lifecycle');
    expect(guide?.availability).toBe('INSPECTION_ONLY');
    expect(guide?.steps.map((step) => step.label)).toEqual(['Declared initial state', 'Input event 1: STARTED', 'Input event 2: COMPLETED', 'Declared expected outcomes']);
    expect(guide?.steps.every((step) => step.kind !== 'production-flow')).toBe(true);
    expect(guide?.expectedOutcome).toContain('"reconciled": true');
    expect(guide?.limitations.join(' ')).toContain('not an execution trace');
  });
  it('reflects the executable flag supplied by the backend', () => expect(getScenarioGuide({ scenarioName: 'Executable example', executable: true, details })?.availability).toBe('EXECUTABLE'));
  it('does not invent a guide when details are absent', () => expect(getScenarioGuide({ scenarioName: 'No details', executable: false })).toBeNull());
});
