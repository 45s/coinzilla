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
  it('labels Binance and Bitunix from the persisted provider type', () => {
    expect(viewModel.formatLedgerBroker('binance'), 'Binance positions must show their recorded broker.').toBe('Binance');
    expect(viewModel.formatLedgerBroker('bitunix'), 'Bitunix positions must show their recorded broker.').toBe('Bitunix');
  });

  it('preserves unknown provider types instead of guessing a broker', () => {
    expect(viewModel.formatLedgerBroker('custom-venue'), 'Unknown provider names must remain visible without being mapped to a known broker.').toBe('custom-venue');
  });
});
