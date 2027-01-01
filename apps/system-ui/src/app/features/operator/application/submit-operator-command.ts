import type { OperatorEnvelope } from '../contracts';
import {
  createOperatorCommandRequest,
  prepareOperatorCommand,
  type OperatorCommandMarket,
  type OperatorCommandName,
  type PrepareOperatorCommandResult,
  type PreparedOperatorCommand,
} from './prepare-operator-command';

export interface OperatorCommandGateway {
  executeCommand(command: ReturnType<typeof createOperatorCommandRequest>): Promise<OperatorEnvelope<unknown>>;
}

export interface SubmitOperatorCommandInput {
  readonly gateway: OperatorCommandGateway;
  readonly command: OperatorCommandName;
  readonly selectedSymbol?: string;
  readonly markets: readonly OperatorCommandMarket[];
}

export type SubmitOperatorCommandResult = PrepareOperatorCommandResult | {
  readonly ok: true;
  readonly prepared: PreparedOperatorCommand;
  readonly response: OperatorEnvelope<unknown>;
};

export function createOperatorCommandRequestId(): string {
  return `dashboard-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function submitOperatorCommand(input: SubmitOperatorCommandInput): Promise<SubmitOperatorCommandResult> {
  const prepared = prepareOperatorCommand({
    command: input.command,
    selectedSymbol: input.selectedSymbol,
    markets: input.markets,
  });
  if (!prepared.ok) {
    return prepared;
  }

  const request = createOperatorCommandRequest({
    command: prepared.command,
    symbol: prepared.symbol,
    requestId: createOperatorCommandRequestId(),
  });
  const response = await input.gateway.executeCommand(request);
  return {
    ok: true,
    prepared,
    response,
  };
}
