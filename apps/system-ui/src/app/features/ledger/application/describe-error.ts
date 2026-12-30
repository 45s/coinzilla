interface LedgerRequestError {
  readonly message?: string;
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
    readonly error?: {
      readonly code?: string;
      readonly message?: string;
    };
  };
}

export function describeLedgerRequestError(error: unknown): string {
  if (typeof error !== 'object' || error === null) {
    return 'Ledger data is currently unavailable.';
  }
  const requestError = error as LedgerRequestError;
  const payload = requestError.error?.error ?? requestError.error;
  if (typeof payload?.message === 'string' && payload.message.trim() !== '') {
    return payload.message;
  }
  if (typeof payload?.code === 'string' && payload.code.trim() !== '') {
    return `Ledger request failed (${payload.code}).`;
  }
  if (typeof requestError.message === 'string' && requestError.message.trim() !== '') {
    return requestError.message;
  }
  return 'Ledger data is currently unavailable.';
}
