/**
 * GC-aggressive remains intentionally unavailable until its independent
 * grid, per-fill SELL, recovery and shutdown lifecycle is production-accepted.
 */
export const GC_AGGRESSIVE_RUNTIME_ACCEPTANCE_COMPLETE = false

export const GC_AGGRESSIVE_CONFIG = Object.freeze({
  enabled: false,
  pairs: Object.freeze({}),
})
