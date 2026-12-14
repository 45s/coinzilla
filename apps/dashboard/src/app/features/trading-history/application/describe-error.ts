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
    return 'Harvester API is unavailable. Check that Harvester is running and the local API is enabled.';
  }
  const statusLabel = status === null ? '' : ` (HTTP ${status})`;
  return `Harvester request failed${statusLabel}. Retry the request or check the API logs.`;
}
