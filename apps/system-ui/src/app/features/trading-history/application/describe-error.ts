function readStatus(error: unknown): number | null {
  if (error === null || typeof error !== 'object' || Array.isArray(error)) {
    return null;
  }
  const status = (error as Record<string, unknown>)['status'];
  return typeof status === 'number' && Number.isFinite(status) ? status : null;
}

export function describeTradingHistoryRequestError(error: unknown): string {
  const status = readStatus(error);
  if (status === 0) {
    return 'Harvester API is unreachable. Check that Harvester is running and the local API is enabled.';
  }
  if (status === 503) {
    return 'Persisted trading-history storage is unavailable (HTTP 503). Harvester cannot serve Orders, Fills or Commissions until relational history persistence is healthy. Check Harvester startup logs for HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED. Existing records have not been replaced with empty or sample data.';
  }
  const statusLabel = status === null ? '' : ` (HTTP ${status})`;
  return `Harvester request failed${statusLabel}. Retry the request or check the API logs.`;
}
