export interface DescribeOperatorRequestErrorInput {
  readonly error: unknown;
  readonly operation: 'command' | 'request';
  readonly fallbackMessage: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readApiErrorMessage(value: Record<string, unknown>): string | null {
  const body = value['error'];
  if (!isRecord(body)) {
    return null;
  }
  const apiError = body['error'];
  if (!isRecord(apiError) || typeof apiError['message'] !== 'string') {
    return null;
  }
  return apiError['message'];
}

function readHttpStatus(value: Record<string, unknown>): number | null {
  const status = value['status'];
  return typeof status === 'number' && Number.isFinite(status) ? status : null;
}

export function describeOperatorRequestError(input: DescribeOperatorRequestErrorInput): string {
  if (!isRecord(input.error)) {
    return input.error instanceof Error ? input.error.message : input.fallbackMessage;
  }

  const apiMessage = readApiErrorMessage(input.error);
  if (apiMessage !== null) {
    return apiMessage;
  }

  const status = readHttpStatus(input.error);
  if (status === 0) {
    return 'Cannot reach local Harvester at 127.0.0.1:4201.';
  }
  if (status !== null) {
    const operation = input.operation === 'command' ? 'command' : 'request';
    return `Harvester ${operation} failed (${status}).`;
  }

  return input.error instanceof Error ? input.error.message : input.fallbackMessage;
}
