import { describe, expect, it, vi } from 'vitest';

import { loadOperatorWorkspace, type OperatorWorkspaceGateway } from './load-operator-workspace';

function createGateway(): OperatorWorkspaceGateway {
  return {
    loadStatus: vi.fn().mockResolvedValue({ ok: true, data: { state: 'RUNNING' } }),
    loadMarkets: vi.fn().mockResolvedValue({ ok: true, data: { markets: [] } }),
    loadPortfolio: vi.fn().mockResolvedValue({ ok: true, data: { positions: [] } }),
    loadOrders: vi.fn().mockResolvedValue({ ok: true, data: { orders: [] } }),
    loadBalances: vi.fn().mockResolvedValue({ ok: true, data: { balances: [] } }),
  };
}

describe('loadOperatorWorkspace', () => {
  it('loads all operator resources concurrently and projects their response envelopes', async () => {
    const gateway = createGateway();

    await expect(loadOperatorWorkspace({ gateway })).resolves.toEqual({
      status: { state: 'RUNNING' },
      markets: { markets: [] },
      positions: { positions: [] },
      orders: { orders: [] },
      balances: { balances: [] },
    });

    expect(gateway.loadStatus).toHaveBeenCalledOnce();
    expect(gateway.loadMarkets).toHaveBeenCalledOnce();
    expect(gateway.loadPortfolio).toHaveBeenCalledOnce();
    expect(gateway.loadOrders).toHaveBeenCalledOnce();
    expect(gateway.loadBalances).toHaveBeenCalledOnce();
  });

  it('rejects the workspace refresh when any required resource fails', async () => {
    const gateway = createGateway();
    vi.mocked(gateway.loadOrders).mockRejectedValueOnce(new Error('Orders unavailable.'));

    await expect(loadOperatorWorkspace({ gateway })).rejects.toThrow('Orders unavailable.');
    expect(gateway.loadStatus).toHaveBeenCalledOnce();
    expect(gateway.loadMarkets).toHaveBeenCalledOnce();
    expect(gateway.loadPortfolio).toHaveBeenCalledOnce();
    expect(gateway.loadOrders).toHaveBeenCalledOnce();
    expect(gateway.loadBalances).toHaveBeenCalledOnce();
  });
});
