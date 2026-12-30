import { describe, expect, it, vi } from 'vitest';

import { getBrowserStorage } from './browser-storage';

describe('browser storage infrastructure adapter', () => {
  it('returns the supplied browser storage when accessible', () => {
    const storage = {
      getItem: vi.fn(),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(),
      length: 0,
    } as unknown as Storage;
    const windowLike = { localStorage: storage } as unknown as Window;

    expect(getBrowserStorage(windowLike), 'The adapter must return the browser storage instance supplied by its environment.').toBe(storage);
  });

  it('returns no storage when the browser window is unavailable', () => {
    expect(getBrowserStorage(null), 'Server-side or unavailable browser environments must not expose storage.').toBeUndefined();
  });

  it('returns no storage when access to localStorage throws', () => {
    const windowLike = Object.defineProperty({}, 'localStorage', {
      get: () => {
        throw new Error('storage blocked');
      },
    }) as unknown as Window;

    expect(getBrowserStorage(windowLike), 'Privacy-mode or blocked storage access must be handled without throwing.').toBeUndefined();
  });
});
