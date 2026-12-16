import { describe, expect, it } from 'vitest';

import {
  getHarvesterAvailability,
  isHarvesterDependentPage,
  shouldShowHarvesterNavigation,
  type HarvesterConnectionState,
} from './harvester-availability';

describe('Harvester availability policy', () => {
  it('starts in checking and exposes no dependent navigation until reachability is proven', () => {
    const state: HarvesterConnectionState = 'checking';
    expect(getHarvesterAvailability(state), 'the initial connection state must remain explicit').toBe('checking');
    expect(shouldShowHarvesterNavigation(state), 'Harvester navigation must fail closed while the first probe is pending').toBe(false);
  });

  it('shows dependent navigation only when the status endpoint is reachable', () => {
    expect(shouldShowHarvesterNavigation('available'), 'a reachable status endpoint enables Harvester navigation').toBe(true);
    expect(shouldShowHarvesterNavigation('unavailable'), 'a failed status endpoint must hide dependent navigation').toBe(false);
  });

  it('guards every Harvester-dependent page while preserving independent pages', () => {
    for (const page of ['bots', 'operator', 'scenario-runner', 'orders', 'open-orders', 'exchanges', 'fills', 'commissions', 'ledger'] as const) {
      expect(isHarvesterDependentPage(page), `${page} must be treated as dependent on Harvester`).toBe(true);
    }
    for (const page of ['overview', 'markets', 'github-prs'] as const) {
      expect(isHarvesterDependentPage(page), `${page} must remain available without Harvester`).toBe(false);
    }
  });

  it('recovers navigation after a later successful probe', () => {
    let state: HarvesterConnectionState = 'unavailable';
    expect(shouldShowHarvesterNavigation(state), 'an offline Harvester must not expose dependent navigation').toBe(false);
    state = 'available';
    expect(shouldShowHarvesterNavigation(state), 'a successful later probe must restore dependent navigation').toBe(true);
  });
});
