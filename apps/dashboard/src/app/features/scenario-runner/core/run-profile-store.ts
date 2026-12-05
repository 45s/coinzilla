import type { ScenarioGraphReplayStep } from './graph-workspace';

export interface ScenarioRunProfile {
  readonly id: string;
  readonly name: string;
  readonly scenarioId: string;
  readonly inputJson: string;
  readonly replaySequence: readonly ScenarioGraphReplayStep[];
  readonly updatedAt: string;
}

export interface ScenarioRunProfileStore {
  list(): readonly ScenarioRunProfile[];
  save(profile: ScenarioRunProfile): readonly ScenarioRunProfile[];
  remove(profileId: string): readonly ScenarioRunProfile[];
}

const STORAGE_KEY = 'coinzilla.dsr.run-profiles.v1';
const MAX_PROFILES = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isReplayStep(value: unknown): value is ScenarioGraphReplayStep {
  return isRecord(value) && typeof value['transitionId'] === 'string' &&
    isRecord(value['event']) && typeof value['event']['type'] === 'string';
}

function normalizeProfiles(value: unknown): readonly ScenarioRunProfile[] {
  if (!Array.isArray(value)) {
    throw new TypeError('Saved DSR profiles have an invalid format.');
  }
  const profiles = value.map((item) => {
    if (!isRecord(item) || typeof item['id'] !== 'string' ||
        typeof item['name'] !== 'string' || !item['name'].trim() ||
        typeof item['scenarioId'] !== 'string' ||
        typeof item['inputJson'] !== 'string' ||
        typeof item['updatedAt'] !== 'string' ||
        !Array.isArray(item['replaySequence']) ||
        !item['replaySequence'].every(isReplayStep)) {
      throw new TypeError('A saved DSR profile is invalid.');
    }
    return Object.freeze({
      id: item['id'],
      name: item['name'],
      scenarioId: item['scenarioId'],
      inputJson: item['inputJson'],
      replaySequence: Object.freeze(item['replaySequence'].map((step) => Object.freeze({
        transitionId: step.transitionId,
        event: Object.freeze({ ...step.event }),
      }))),
      updatedAt: item['updatedAt'],
    });
  });
  if (profiles.length > MAX_PROFILES || new Set(profiles.map(({ id }) => id)).size !== profiles.length) {
    throw new TypeError('Saved DSR profiles exceed the limit or contain duplicate identities.');
  }
  return Object.freeze(profiles);
}

/** Browser-storage adapter for reusable, user-authored run profiles. */
export function createScenarioRunProfileStore(storage?: Pick<Storage, 'getItem' | 'setItem'>): ScenarioRunProfileStore {
  let cache: readonly ScenarioRunProfile[] | null = null;

  function read(): readonly ScenarioRunProfile[] {
    if (cache) {
      return cache;
    }
    const serialized = storage?.getItem(STORAGE_KEY);
    if (serialized === null || serialized === undefined) {
      cache = Object.freeze([]);
      return cache;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized);
    } catch {
      throw new TypeError('Saved DSR profiles contain invalid JSON and were not overwritten.');
    }
    cache = normalizeProfiles(parsed);
    return cache;
  }

  function write(profiles: readonly ScenarioRunProfile[]): readonly ScenarioRunProfile[] {
    if (!storage) {
      throw new Error('Persistent DSR profiles are unavailable because browser storage is disabled.');
    }
    const normalized = normalizeProfiles(profiles);
    storage.setItem(STORAGE_KEY, JSON.stringify(normalized));
    cache = normalized;
    return cache;
  }

  return Object.freeze({
    list: () => read(),
    save(profile) {
      const current = read().filter((item) => item.id !== profile.id);
      return write([...current, profile].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)));
    },
    remove(profileId) {
      return write(read().filter((item) => item.id !== profileId));
    },
  });
}
