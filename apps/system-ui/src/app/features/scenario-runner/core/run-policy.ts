const REPLAYABLE_STATUSES = new Set(['Completed', 'Failed', 'Cancelled', 'Timed out']);

export function canReplayScenarioRun({ status }: { readonly status: string }): boolean {
  return REPLAYABLE_STATUSES.has(status);
}

export function countRawSearchMatches({ source, query }: {
  readonly source: string;
  readonly query: string;
}): number | null {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return null;

  const normalizedSource = source.toLocaleLowerCase();
  let count = 0;
  let offset = 0;
  while (offset < normalizedSource.length) {
    const match = normalizedSource.indexOf(normalizedQuery, offset);
    if (match < 0) break;
    count += 1;
    offset = match + normalizedQuery.length;
  }
  return count;
}
