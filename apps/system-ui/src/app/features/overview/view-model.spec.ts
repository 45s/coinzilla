import { describe, expect, it } from 'vitest';

import { countConnectedServices } from './view-model';

describe('countConnectedServices', () => {
  it('counts only connected services and handles empty or incomplete states', () => {
    expect(countConnectedServices([
      { state: 'connected' },
      { state: 'offline' },
      { state: 'connected' },
      { state: 'connecting' },
    ])).toBe(2);
    expect(countConnectedServices([])).toBe(0);
  });
});
