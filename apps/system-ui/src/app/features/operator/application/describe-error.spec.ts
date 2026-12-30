import { describe, expect, it } from 'vitest';

import { describeOperatorRequestError } from './describe-error';

describe('describeOperatorRequestError', () => {
  it('prefers the Harvester API message when the response contains one', () => {
    expect(describeOperatorRequestError({
      error: {
        status: 409,
        error: {
          error: {
            message: 'Command is not allowed in the current state.',
          },
        },
      },
      operation: 'command',
      fallbackMessage: 'Command failed.',
    })).toBe('Command is not allowed in the current state.');
  });

  it('uses one stable connection message for network failures', () => {
    expect(describeOperatorRequestError({
      error: { status: 0 },
      operation: 'request',
      fallbackMessage: 'Request failed.',
    })).toBe('Cannot reach local Harvester at 127.0.0.1:4201.');
  });

  it('distinguishes command and read request HTTP failures', () => {
    expect(describeOperatorRequestError({
      error: { status: 503 },
      operation: 'command',
      fallbackMessage: 'Command failed.',
    })).toBe('Harvester command failed (503).');
    expect(describeOperatorRequestError({
      error: { status: 503 },
      operation: 'request',
      fallbackMessage: 'Request failed.',
    })).toBe('Harvester request failed (503).');
  });

  it('preserves ordinary Error messages and uses the fallback for unknown values', () => {
    expect(describeOperatorRequestError({
      error: new Error('Socket failed.'),
      operation: 'request',
      fallbackMessage: 'Request failed.',
    })).toBe('Socket failed.');
    expect(describeOperatorRequestError({
      error: null,
      operation: 'request',
      fallbackMessage: 'Request failed.',
    })).toBe('Request failed.');
  });
});
