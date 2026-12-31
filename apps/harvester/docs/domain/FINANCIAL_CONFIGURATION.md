# Harvester strategy financial configuration

This document defines the common financial vocabulary used by strategies that
need configured investment limits, per-order quantities, and estimated maker /
taker fees. It standardizes names and units without moving strategy-specific
financial policy into shared code.

## Canonical fields and units

| Field | Unit | Meaning |
| --- | --- | --- |
| `investmentLimit` | Quote asset | Maximum strategy allocation for the configured market, enforced by that strategy's existing budget policy. |
| `orderQuantity` | Base asset | Configured quantity for one strategy BUY tranche/order before exchange-step rounding. |
| `fees.makerRate` | Fractional rate | Estimated maker commission rate; `"0.001"` means 0.1%. |
| `fees.takerRate` | Fractional rate | Estimated taker commission rate; `"0.001"` means 0.1%. |

Both `fees.makerRate` and `fees.takerRate` are required, including when a
venue charges zero; use the explicit string `"0"` rather than omitting a rate.
Financial configuration values use exact decimal strings. Do not store fee
percentages as human-readable percent numbers or mix percentage and fractional
rate units. For example, a historical `0.075%` fee setting is represented as
`"0.00075"`; it is not copied as `"0.075"`. Do not silently convert legacy
names/units at runtime.

Invalid shared financial configuration is reported as
`HarvesterFinancialConfigurationError` with a stable
`HARVESTER_FINANCIAL_CONFIGURATION_*` code and field context. Decimal parser
failures are retained as the typed error's `cause`, including when the
strategy-specific application-config validator adds the precise pair path.
Configuration failures do not escape as generic native `TypeError` or
`RangeError`.

## Ownership and policy

The shared contract validates only the common shape, decimal representation,
units and ranges. The owning strategy remains responsible for choosing which
fee rate to reserve, applying order-type rules, calculating profitability,
enforcing its investment limit, and handling strategy-specific recovery.

Configured fee rates are planning estimates/reserves only. They are not
execution facts and must never be booked as commissions. Actual confirmed
exchange fill commission amount, asset and completeness remain authoritative
for Portfolio, ledger and realized-profit accounting. Historical fills are
never recalculated from current configured rates.

An `investmentLimit` is a real strategy budget cap, not merely a sizing input.
Do not use this name for a field whose semantics only influence calculated
order sizes without enforcing a maximum quote allocation.

For LPR, the BUY policy compares outstanding recovery exposure, pending
fee-inclusive BUY commitments, and the proposed fee-inclusive BUY quote
commitment against the configured `investmentLimit`. The field is optional at
the pure-policy boundary, matching the existing policy contract; when
configured, it is enforced before an action is authorized. The account-wide
allocator independently checks free quote balance and existing account
reservations, including the estimated fee reserve for each new BUY action. `legacyPosition.invested` remains
historical cost basis and is never substituted for this recovery budget.
LPR policy and authorization fixtures must both use `investmentLimit`; a legacy
`investment` fixture must not silently bypass the pair-budget contract.

## Grid-specific sizing distinction

The independent Grid strategy's former `amount` field is Farmzilla's quote
sizing input: its initial position size is derived from
`amount / (levels × lastBuyPrice)`. The documentation explicitly does not
promise that this input is a hard quote-spend cap. It must therefore be named
`gridQuoteSizingAmount`, not `investmentLimit`.

Grid replacement sizing uses canonical executed fill quantity and actual
commission data. The existing Grid `makerFee` and `takerFee` values are
validated and copied into settings but have no production calculation consumer.
They are removed rather than presented as effective fee policy or replaced by
unused `fees` configuration. If Grid later adds a genuine fee-estimation
requirement, it must adopt the shared `fees.makerRate` / `fees.takerRate`
contract with strategy-owned reservation policy and tests.

GC Aggressive remains disabled and has no configured market-specific fee
estimates. Its domain contract nevertheless accepts the same `fees.makerRate` /
`fees.takerRate` shape as CG-C and LPR. Because its current BUY and SELL orders
are ordinary `LIMIT` orders, its strategy-owned policy reserves the higher of
the two rates. No market values are invented while its independent execution
lifecycle remains unavailable. The strategy-owned `domain/fee-rate.js` is the
only fee selector: evaluation derives its internal reserve from
`pairConfig.fees`, and no scalar `feeRate` setting or global fallback is
accepted.

## Migration invariants

- Preserve each configured quote budget, base quantity and fee economics when
  migrating CG Conservative and LPR.
- Preserve the existing zero-maker-rate post-only selection and the ordinary
  LIMIT worst-case fee reserve in each owning strategy.
- Preserve the current Grid quote-sizing values, range, level count and disabled
  defaults.
- Keep LPR `legacyPosition.invested` and `legacyPosition.quantity` as
  historical cost-basis/inventory declarations; neither is the recovery
  investment limit.
- Never change broker routing, trading environment, enabled flags, or perform
  exchange mutations as part of this configuration refactor.
