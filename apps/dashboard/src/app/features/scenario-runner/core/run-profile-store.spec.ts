import { describe, expect, it, vi } from 'vitest';
import { createScenarioRunProfileStore, type ScenarioRunProfile } from './run-profile-store';

const profile: ScenarioRunProfile = {
  id: 'profile-1',
  name: 'Buy-first path',
  catalogKey: 'opaque::canonical-scenario',
  inputJson: '{"quantity":"1"}',
  replaySequence: [{ transitionId: 'first', event: { type: 'BUY_FILLED' } }],
  updatedAt: '2026-12-05T10:00:00.000Z',
};

function createStorage(initial: string | null = null) {
  let value = initial;
  return {
    getItem: vi.fn(() => value),
    setItem: vi.fn((_key: string, next: string) => { value = next; }),
  };
}

describe('Scenario Run Profile store', () => {
  it('persists profiles and reloads immutable snapshots', () => {
    const storage = createStorage();
    const first = createScenarioRunProfileStore(storage);
    expect(first.save(profile)).toEqual([profile]);
    const reloaded = createScenarioRunProfileStore(storage);
    expect(reloaded.list()).toEqual([profile]);
    expect(Object.isFrozen(reloaded.list()[0])).toBe(true);
  });

  it('updates an existing profile by identity and removes profiles', () => {
    const storage = createStorage();
    const store = createScenarioRunProfileStore(storage);
    store.save(profile);
    store.save({ ...profile, name: 'Updated path' });
    expect(store.list()).toHaveLength(1);
    expect(store.list()[0].name).toBe('Updated path');
    expect(store.remove(profile.id)).toEqual([]);
  });

  it('does not overwrite corrupted saved data', () => {
    const storage = createStorage('{broken');
    const store = createScenarioRunProfileStore(storage);
    expect(() => store.list()).toThrow(/invalid JSON/);
    expect(() => store.save(profile)).toThrow(/invalid JSON/);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('fails explicitly when persistent browser storage is unavailable', () => {
    const store = createScenarioRunProfileStore();
    expect(store.list()).toEqual([]);
    expect(() => store.save(profile)).toThrow(/storage is disabled/);
  });
});
