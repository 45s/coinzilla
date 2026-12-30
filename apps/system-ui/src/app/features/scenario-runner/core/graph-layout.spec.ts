import { describe, expect, it } from 'vitest';
import { createScenarioGraphLayout } from './graph-layout';
import type { ScenarioGraph } from './graph-workspace';

const graph: ScenarioGraph = {
  startNodeId: 'start',
  maxTransitions: 5,
  nodes: [
    { id: 'start', kind: 'STATE', label: 'Start' },
    { id: 'left', kind: 'CHECKPOINT' },
    { id: 'right', kind: 'CHECKPOINT' },
    { id: 'done', kind: 'TERMINAL' },
    { id: 'orphan', kind: 'STATE' },
  ],
  transitions: [
    { id: 'start-left', from: 'start', to: 'left', eventType: 'MARKET_TICK' },
    { id: 'start-right', from: 'start', to: 'right', eventType: 'MARKET_TICK' },
    { id: 'left-done', from: 'left', to: 'done', eventType: 'ORDER_FILLED' },
    { id: 'right-done', from: 'right', to: 'done', eventType: 'ORDER_FILLED' },
    { id: 'done-start', from: 'done', to: 'start', eventType: 'RESET' },
    { id: 'start-loop', from: 'start', to: 'start', eventType: 'RECHECK' },
  ],
};

describe('scenario graph layout', () => {
  it('positions nodes by backend graph reachability and retains every published edge', () => {
    const layout = createScenarioGraphLayout({ graph });
    const nodes = new Map(layout.nodes.map((item) => [item.node.id, item]));

    expect(layout.nodes.map((item) => item.node.id), 'Node identity and source order must be preserved.').toEqual([
      'start', 'left', 'right', 'done', 'orphan',
    ]);
    expect(nodes.get('left')?.x, 'Sibling nodes must share their graph depth.').toBe(nodes.get('right')?.x);
    expect(nodes.get('left')?.y, 'Sibling nodes must remain visually distinct.').not.toBe(nodes.get('right')?.y);
    expect(nodes.get('done')?.x, 'A reachable successor must appear after its predecessors.').toBeGreaterThan(nodes.get('left')?.x ?? 0);
    expect(nodes.get('orphan')?.x, 'Unreachable backend nodes must remain visible in a separate trailing layer.').toBeGreaterThan(nodes.get('done')?.x ?? 0);
    expect(layout.transitions.map((item) => item.transition.id), 'Every backend transition must be represented exactly once.').toEqual(graph.transitions.map((item) => item.id));
    expect(layout.transitions.every((item) => item.path.startsWith('M ') && item.path.includes(' C ')), 'Every edge must have a deterministic SVG path.').toBe(true);
  });

  it('lays out large backend graphs without dropping nodes or transitions', () => {
    const nodeCount = 4000;
    const largeGraph: ScenarioGraph = {
      startNodeId: 'node-0',
      maxTransitions: nodeCount - 1,
      nodes: Array.from({ length: nodeCount }, (_, index) => ({
        id: `node-${index}`,
        kind: 'STATE',
      })),
      transitions: Array.from({ length: nodeCount - 1 }, (_, index) => ({
        id: `transition-${index}`,
        from: `node-${index}`,
        to: `node-${index + 1}`,
        eventType: 'MARKET_TICK',
      })),
    };

    const layout = createScenarioGraphLayout({ graph: largeGraph });

    expect(layout.nodes, 'Every backend node must remain visible in a large graph.').toHaveLength(nodeCount);
    expect(layout.transitions, 'Every backend transition must remain visible in a large graph.').toHaveLength(nodeCount - 1);
    expect(layout.width, 'Large graphs must expand the scrollable canvas instead of clipping nodes.').toBeGreaterThan(640);
  });

  it('provides a bounded, scrollable canvas for empty and single-node graphs', () => {
    const empty = createScenarioGraphLayout({
      graph: { startNodeId: 'missing', maxTransitions: 0, nodes: [], transitions: [] },
    });
    const single = createScenarioGraphLayout({
      graph: { startNodeId: 'only', maxTransitions: 0, nodes: [{ id: 'only', kind: 'STATE' }], transitions: [] },
    });

    expect(empty.width, 'The empty canvas must remain renderable.').toBeGreaterThan(0);
    expect(empty.height, 'The empty canvas must remain renderable.').toBeGreaterThan(0);
    expect(single.nodes, 'A single backend node must be laid out.').toHaveLength(1);
    expect(single.transitions, 'A graph without transitions must not invent edges.').toHaveLength(0);
  });
});
