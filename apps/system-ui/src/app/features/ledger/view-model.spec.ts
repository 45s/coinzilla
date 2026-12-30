import { describe, expect, it } from 'vitest';

import * as viewModel from './view-model';

describe('Ledger position value formatting', () => {
  const formatPositionValue = Reflect.get(viewModel, 'formatLedgerPositionValue') as
    | ((value: string | null) => string)
    | undefined;

  it('exposes a dedicated exact-decimal position formatter', () => {
    expect(formatPositionValue).toBeTypeOf('function');
  });

  it('renders unavailable nullable position values as an em dash', () => {
    expect(formatPositionValue?.(null)).toBe('—');
  });

  it('rounds decimal strings to exactly three fractional digits', () => {
    expect(formatPositionValue?.('1.2344')).toBe('1.234');
    expect(formatPositionValue?.('1.2345')).toBe('1.235');
    expect(formatPositionValue?.('12')).toBe('12.000');
    expect(formatPositionValue?.('0.1')).toBe('0.100');
  });

  it('carries rounding across the integer boundary and preserves sign', () => {
    expect(formatPositionValue?.('999.9995')).toBe('1000.000');
    expect(formatPositionValue?.('-12.3456')).toBe('-12.346');
  });

  it('does not display a non-zero value as zero when it is smaller than one thousandth', () => {
    expect(formatPositionValue?.('0.0004')).toBe('<0.001');
    expect(formatPositionValue?.('-0.0004')).toBe('-<0.001');
  });

  it('preserves invalid decimal strings rather than fabricating a rounded value', () => {
    expect(formatPositionValue?.('Unavailable')).toBe('Unavailable');
    expect(formatPositionValue?.('1e-8')).toBe('1e-8');
  });
});


describe('Ledger broker label formatting', () => {
  const formatBroker = Reflect.get(viewModel, 'formatLedgerBroker') as
    | ((providerType: string) => string)
    | undefined;

  it('exposes a dedicated broker label formatter', () => {
    expect(formatBroker, 'Ledger must expose a broker label formatter for provider identities.').toBeTypeOf('function');
  });

  it('labels Binance and Bitunix from the persisted provider type', () => {
    expect(formatBroker?.('binance'), 'Binance positions must show their recorded broker.').toBe('Binance');
    expect(formatBroker?.('bitunix'), 'Bitunix positions must show their recorded broker.').toBe('Bitunix');
  });

  it('preserves unknown provider types instead of guessing a broker', () => {
    expect(formatBroker?.('custom-venue'), 'Unknown provider names must remain visible without being mapped to a known broker.').toBe('custom-venue');
  });
});


describe('Ledger money display formatting', () => {
  it('rounds persisted decimal strings to the Binance tab three-decimal display precision without changing source values', () => {
    expect(viewModel.formatLedgerMoney('175.9033224388367935033867899484981', 'USDT'), 'Long persisted decimals must be compacted to three fractional digits.').toBe('175.903 USDT');
    expect(viewModel.formatLedgerMoney('0.0004', 'DOGE'), 'Non-zero quantities below display precision must remain visibly non-zero.').toBe('<0.001 DOGE');
    expect(viewModel.formatLedgerMoney('-0.0004', 'USDT'), 'Negative sub-thousandth values must retain their sign.').toBe('-<0.001 USDT');
    expect(viewModel.formatLedgerMoney(null, 'USDT'), 'Unavailable values must remain explicit and must not be rounded to zero.').toBe('Unavailable');
    expect(viewModel.formatLedgerMoney('unavailable', 'USDT'), 'Non-decimal status text must remain unchanged.').toBe('unavailable USDT');
  });
});
