import { describe, expect, it } from 'vitest';
import {
  createScenarioGraphSessionView,
  createScenarioGraphStepExecution,
  createScenarioGraphReplayExecution,
  type ScenarioGraph,
} from './graph-workspace';

const graph: ScenarioGraph = {
  startNodeId: 'start',
  maxTransitions: 2,
  nodes: [
    { id: 'start', kind: 'STATE' },
    { id: 'done', kind: 'TERMINAL' },
  ],
  transitions: [
    { id: 'advance', from: 'start', to: 'done', eventType: 'MARKET_TICK' },
  ],
};

describe('scenario graph workspace core', () => {
  it('projects current node, replay prefix and available transitions from backend evidence', () => {
    const view = createScenarioGraphSessionView({
      graph,
      output: {
        currentNodeId: 'start',
        status: 'PAUSED',
        history: [],
        availableTransitionIds: ['advance'],
      },
    });
    expect(view.currentNode?.id).toBe('start');
    expect(view.availableTransitions.map(({ id }) => id)).toEqual(['advance']);
    expect(view.completedSteps).toEqual([]);
  });

  it('does not infer unguarded transition availability when backend state omits it', () => {
    const view = createScenarioGraphSessionView({
      graph,
      output: {
        currentNodeId: 'start',
        status: 'PAUSED',
        history: [],
      },
    });
    expect(view.availableTransitions,
      'Dashboard must not infer an available transition when Harvester omitted authoritative availability evidence.').toEqual([]);
    expect(view.unavailableTransitions.map(({ id }) => id),
      'A transition without backend availability evidence must remain unavailable in the presentation.').toEqual(['advance']);
  });

  it('shows only transitions approved by the backend guard evaluation', () => {
    const guardedGraph: ScenarioGraph = {
      startNodeId: 'start',
      maxTransitions: 2,
      nodes: [
        { id: 'start', kind: 'STATE' },
        { id: 'orders-open', kind: 'CHECKPOINT' },
        { id: 'buy-rejected', kind: 'TERMINAL' },
        { id: 'sell-filled', kind: 'TERMINAL' },
      ],
      transitions: [
        { id: 'open-orders', from: 'start', to: 'orders-open', eventType: 'MARKET_TICK' },
        {
          id: 'reject-buy',
          from: 'start',
          to: 'buy-rejected',
          eventType: 'MARKET_TICK',
          guard: { type: 'input-equals', key: 'rejectSide', value: 'BUY' },
        },
        {
          id: 'fill-sell',
          from: 'start',
          to: 'sell-filled',
          eventType: 'SELL_FILL',
          guard: { type: 'order-status', side: 'SELL', status: 'OPEN' },
        },
      ],
    };
    const view = createScenarioGraphSessionView({
      graph: guardedGraph,
      output: {
        currentNodeId: 'start',
        status: 'PAUSED',
        history: [],
        availableTransitionIds: ['open-orders', 'reject-buy'],
      },
    });
    expect(view.availableTransitions.map(({ id }) => id)).toEqual(['open-orders', 'reject-buy']);
    expect(view.unavailableTransitions.map(({ id }) => id)).toEqual(['fill-sell']);
  });

  it('fails closed for guarded transitions when no backend guard state is available', () => {
    const guardedGraph: ScenarioGraph = {
      ...graph,
      transitions: [{
        ...graph.transitions[0],
        guard: { type: 'order-status', side: 'SELL', status: 'OPEN' },
      }],
    };
    const view = createScenarioGraphSessionView({
      graph: guardedGraph,
      output: {
        currentNodeId: 'start',
        status: 'PAUSED',
        history: [],
      },
    });
    expect(view.availableTransitions).toEqual([]);
    expect(view.unavailableTransitions.map(({ id }) => id)).toEqual(['advance']);
  });

  it('uses backend session state when displaying a saved replay prefix', () => {
    const resumableGraph: ScenarioGraph = {
      startNodeId: 'start',
      maxTransitions: 2,
      nodes: [
        { id: 'start', kind: 'STATE' },
        { id: 'checkpoint', kind: 'CHECKPOINT' },
        { id: 'done', kind: 'TERMINAL' },
      ],
      transitions: [
        { id: 'advance', from: 'start', to: 'checkpoint', eventType: 'MARKET_TICK' },
        { id: 'finish', from: 'checkpoint', to: 'done', eventType: 'ORDER_FILLED' },
      ],
    };
    const view = createScenarioGraphSessionView({
      graph: resumableGraph,
      output: {
        currentNodeId: 'checkpoint',
        status: 'PAUSED',
        history: [],
        availableTransitionIds: ['finish'],
      },
      replaySequence: [{
        transitionId: 'advance',
        event: { type: 'MARKET_TICK', price: '2' },
      }],
    });
    expect(view.currentNode?.id).toBe('checkpoint');
    expect(view.status).toBe('PAUSED');
    expect(view.availableTransitions.map(({ id }) => id)).toEqual(['finish']);
  });

  it('does not reconstruct current node from a replay path when backend state is absent', () => {
    const view = createScenarioGraphSessionView({
      graph: {
        startNodeId: 'start',
        maxTransitions: 2,
        nodes: [
          { id: 'start', kind: 'STATE' },
          { id: 'checkpoint', kind: 'CHECKPOINT' },
        ],
        transitions: [
          { id: 'advance', from: 'start', to: 'checkpoint', eventType: 'MARKET_TICK' },
        ],
      },
      replaySequence: [{
        transitionId: 'advance',
        event: { type: 'MARKET_TICK' },
      }],
    });
    expect(view.currentNode?.id).toBe('start');
    expect(view.status).toBe('READY');
    expect(view.availableTransitions).toEqual([]);
  });

  it('does not offer transitions for a stale canonical graph session', () => {
    const view = createScenarioGraphSessionView({
      graph,
      output: { status: 'STALE', currentNodeId: 'start' },
    });
    expect(view.availableTransitions).toEqual([]);
  });

  it('does not offer transitions after the backend cancels a graph session', () => {
    const view = createScenarioGraphSessionView({
      graph,
      output: { currentNodeId: 'start', status: 'CANCELLED', history: [] },
    });
    expect(view.availableTransitions).toEqual([]);
  });

  it('does not offer another transition while the backend session is running', () => {
    const view = createScenarioGraphSessionView({
      graph,
      output: { currentNodeId: 'start', status: 'RUNNING', history: [] },
    });
    expect(view.availableTransitions, 'A running backend session must not advertise transitions as available.').toEqual([]);
  });

  it('does not offer transitions after a terminal backend result', () => {
    const view = createScenarioGraphSessionView({
      graph,
      output: { currentNodeId: 'done', status: 'COMPLETED', history: [] },
    });
    expect(view.availableTransitions).toEqual([]);
  });

  it('creates a typed graph step and preserves the accepted event prefix', () => {
    const execution = createScenarioGraphStepExecution({
      graphId: 'saved-graph',
      graph,
      completedSteps: [{ transitionId: 'first', event: { type: 'MARKET_TICK', price: '3' } }],
      transition: graph.transitions[0],
      eventJson: '{"price":"2"}',
    });
    expect(execution).toEqual({
      mode: 'graph',
      graphId: 'saved-graph',
      graph,
      replaySequence: [{ transitionId: 'first', event: { type: 'MARKET_TICK', price: '3' } }],
      nextStep: { transitionId: 'advance', event: { price: '2', type: 'MARKET_TICK' } },
    });
  });

  it('turns a saved complete path into a replay request without inventing events', () => {
    expect(createScenarioGraphReplayExecution({
      replaySequence: [
        { transitionId: 'first', event: { type: 'MARKET_TICK', price: '3' } },
        { transitionId: 'second', event: { type: 'MARKET_TICK', price: '2' } },
      ],
    })).toEqual({
      mode: 'graph',
      replaySequence: [{ transitionId: 'first', event: { type: 'MARKET_TICK', price: '3' } }],
      nextStep: { transitionId: 'second', event: { type: 'MARKET_TICK', price: '2' } },
    });
    expect(createScenarioGraphReplayExecution({ replaySequence: [] })).toBeUndefined();
  });

  it('rejects invalid JSON, non-object events and event-type mismatches', () => {
    expect(() => createScenarioGraphStepExecution({
      completedSteps: [],
      transition: graph.transitions[0],
      eventJson: '{',
    })).toThrow(/valid JSON/);
    expect(() => createScenarioGraphStepExecution({
      completedSteps: [],
      transition: graph.transitions[0],
      eventJson: '[]',
    })).toThrow(/JSON object/);
    expect(() => createScenarioGraphStepExecution({
      completedSteps: [],
      transition: graph.transitions[0],
      eventJson: '{"type":"SELL_FILLED"}',
    })).toThrow(/MARKET_TICK/);
  });
});
