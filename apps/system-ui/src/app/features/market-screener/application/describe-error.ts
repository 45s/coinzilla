export function describeMarketScreenerRequestError(error: unknown): string {
  if (error !== null && typeof error === 'object' && !Array.isArray(error)) {
    const status = (error as Record<string, unknown>)['status'];
    if (status === 0) {
      return 'Cannot reach local Harvester at 127.0.0.1:4201.';
    }
    if (typeof status === 'number' && Number.isFinite(status)) {
      return `Market data request failed (${status}).`;
    }
  }
  return error instanceof Error ? error.message : 'Market data request failed.';
}
