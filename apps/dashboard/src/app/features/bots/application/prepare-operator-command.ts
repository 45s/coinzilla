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

export type PendingOperatorCommand = {
  readonly ok: true;
  readonly command: OperatorCommandName;
  readonly symbol?: string;
  readonly label: string;
};

export type PrepareOperatorCommandResult = PendingOperatorCommand | {
  readonly ok: false;
  readonly reason: 'symbol-required' | 'market-not-enabled';
  readonly message: string;
};

/**
 * Applies the Dashboard operator-command selection rules without depending on
 * Angular, browser APIs, or the transport used to submit the command.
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

  const labels: Record<OperatorCommandName, string> = {
    pause: `Pause BUYs for ${symbol}`,
    unpause: `Resume BUYs for ${symbol}`,
    pauseallbuys: 'Pause BUYs across all markets',
    resumeallbuys: 'Resume BUYs across all markets',
  };

  return {
    ok: true,
    command: input.command,
    ...(requiresSymbol ? { symbol } : {}),
    label: labels[input.command],
  };
}
