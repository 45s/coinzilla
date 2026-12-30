export type OperatorCommandName = 'pause' | 'unpause' | 'pauseallbuys' | 'resumeallbuys';

export interface OperatorCommandMarket {
  readonly symbol: string;
  readonly enabled: boolean;
}

export interface PrepareOperatorCommandInput {
  readonly command: OperatorCommandName;
  readonly selectedSymbol?: string;
  readonly markets: readonly OperatorCommandMarket[];
}

export type PreparedOperatorCommand = {
  readonly ok: true;
  readonly command: OperatorCommandName;
  readonly symbol?: string;
};

export type PrepareOperatorCommandResult = PreparedOperatorCommand | {
  readonly ok: false;
  readonly reason: 'symbol-required' | 'market-not-enabled';
  readonly message: string;
};

/**
 * Validates and normalizes an operator command selection before confirmation.
 * It has no knowledge of Angular, browser state, or the HTTP transport.
 */
export function prepareOperatorCommand(
  input: PrepareOperatorCommandInput,
): PrepareOperatorCommandResult {
  const requiresSymbol = input.command === 'pause' || input.command === 'unpause';
  const symbol = input.selectedSymbol?.trim().toUpperCase() ?? '';

  if (requiresSymbol && !symbol) {
    return {
      ok: false,
      reason: 'symbol-required',
      message: 'Choose a configured market before requesting Pause or Unpause.',
    };
  }

  if (requiresSymbol && !input.markets.some((market) => market.symbol === symbol && market.enabled)) {
    return {
      ok: false,
      reason: 'market-not-enabled',
      message: 'Only an enabled configured market can receive a market BUY command.',
    };
  }

  return {
    ok: true,
    command: input.command,
    ...(requiresSymbol ? { symbol } : {}),
  };
}

export interface OperatorCommandRequest {
  readonly command: OperatorCommandName;
  readonly symbol?: string;
  readonly requestId: string;
}

export function createOperatorCommandRequest(input: {
  readonly command: OperatorCommandName;
  readonly symbol?: string;
  readonly requestId: string;
}): OperatorCommandRequest {
  return {
    command: input.command,
    ...(input.symbol ? { symbol: input.symbol } : {}),
    requestId: input.requestId,
  };
}
