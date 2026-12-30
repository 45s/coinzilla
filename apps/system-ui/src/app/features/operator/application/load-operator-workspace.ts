import type { OperatorEnvelope } from '../contracts';

export interface OperatorWorkspaceGateway {
  loadStatus(): Promise<OperatorEnvelope<unknown>>;
  loadMarkets(): Promise<OperatorEnvelope<unknown>>;
  loadPortfolio(): Promise<OperatorEnvelope<unknown>>;
  loadOrders(): Promise<OperatorEnvelope<unknown>>;
  loadBalances(): Promise<OperatorEnvelope<unknown>>;
}

export interface OperatorWorkspaceSnapshot {
  readonly status: unknown;
  readonly markets: unknown;
  readonly positions: unknown;
  readonly orders: unknown;
  readonly balances: unknown;
}

export async function loadOperatorWorkspace(input: {
  readonly gateway: OperatorWorkspaceGateway;
}): Promise<OperatorWorkspaceSnapshot> {
  const [status, markets, portfolio, orders, balances] = await Promise.all([
    input.gateway.loadStatus(),
    input.gateway.loadMarkets(),
    input.gateway.loadPortfolio(),
    input.gateway.loadOrders(),
    input.gateway.loadBalances(),
  ]);

  return {
    status: status.data,
    markets: markets.data,
    positions: portfolio.data,
    orders: orders.data,
    balances: balances.data,
  };
}
