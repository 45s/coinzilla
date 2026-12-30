import { describe, expect, it, vi } from 'vitest';

import { submitOperatorCommand } from './submit-operator-command';

const markets = [
  { symbol: 'BTCUSDT', enabled: true },
  { symbol: 'ADAUSDT', enabled: false },
];

describe('submitOperatorCommand', () => {
  it('revalidates the selected market and sends a normalized command request', async () => {
    const gateway = {
      executeCommand: vi.fn().mockResolvedValue({
        ok: true,
        data: { accepted: true },
      }),
    };

    const result = await submitOperatorCommand({
      gateway,
      command: 'pause',
      selectedSymbol: ' btcusdt ',
      markets,
    });

    expect(result).toMatchObject({
      ok: true,
      prepared: {
        command: 'pause',
        symbol: 'BTCUSDT',
      },
      response: {
        data: {
          accepted: true,
        },
      },
    });
    expect(gateway.executeCommand).toHaveBeenCalledWith({
      command: 'pause',
      symbol: 'BTCUSDT',
      requestId: expect.stringMatching(/^dashboard-\d+-[a-z0-9]+$/),
    });
  });

  it('does not send commands for markets that became disabled after confirmation was opened', async () => {
    const gateway = {
      executeCommand: vi.fn(),
    };

    await expect(submitOperatorCommand({
      gateway,
      command: 'pause',
      selectedSymbol: 'ADAUSDT',
      markets,
    })).resolves.toMatchObject({
      ok: false,
      reason: 'market-not-enabled',
    });
    expect(gateway.executeCommand).not.toHaveBeenCalled();
  });

  it('sends global commands without a market symbol', async () => {
    const gateway = {
      executeCommand: vi.fn().mockResolvedValue({
        ok: true,
        data: { accepted: true },
      }),
    };

    await submitOperatorCommand({
      gateway,
      command: 'pauseallbuys',
      markets,
    });

    expect(gateway.executeCommand).toHaveBeenCalledWith({
      command: 'pauseallbuys',
      requestId: expect.any(String),
    });
  });

  it('propagates gateway failures for the component to present', async () => {
    const gateway = {
      executeCommand: vi.fn().mockRejectedValue(new Error('Harvester unavailable.')),
    };

    await expect(submitOperatorCommand({
      gateway,
      command: 'pauseallbuys',
      markets,
    })).rejects.toThrow('Harvester unavailable.');
  });
});
