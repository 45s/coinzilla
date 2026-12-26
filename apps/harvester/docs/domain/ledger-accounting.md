# Ledger accounting contract

The Ledger is a read-side accounting projection owned by Harvester. Canonical confirmed broker fills are its source of truth. Orders, current balances, strategy state and Dashboard view models are not substitutes for execution history.

## Scope and identity

A market projection is calculated from fills for exactly one canonical market and one provider instance/account. Persisted executions and synchronization state must additionally be isolated by trading environment. The canonical execution identity is the broker trade/execution ID scoped by environment, provider type, provider instance, account and market. Client order IDs are correlation data, not execution identity.

Fills are processed by exchange execution timestamp. For Binance, executions sharing one millisecond are ordered by numeric broker `tradeId` using integer comparison, never lexicographic string order. Other providers use stable canonical fill identity when no authoritative execution sequence is available. If the provider facts do not establish a valid order, the projection remains unavailable rather than guessing. Missing execution timestamps, duplicate execution IDs, mixed account provenance, unknown commission status, and market mismatches fail closed.

## Accounting method

Use weighted-average cost basis per market, independently for each broker/provider-instance/account/environment scope.

For a BUY fill:

- Gross execution totals retain the broker-reported base quantity and quote notional.
- Inventory increases by executed base quantity less base-asset commission.
- Acquisition cost increases by executed quote notional plus quote-asset commission and any third-asset commission's verified quote valuation.

For a SELL fill:

- Gross execution totals retain the broker-reported base quantity and quote notional.
- Inventory decreases by executed base quantity plus base-asset commission.
- Net proceeds equal executed quote notional less quote-asset commission and any third-asset commission's verified quote valuation.
- Cost basis is removed at the current weighted-average cost per base unit.
- Realized P/L increases by net proceeds less the allocated cost basis.

All calculations use the shared exact decimal-string arithmetic in the Utils package. No JavaScript floating-point arithmetic is used for financial values. Average prices are derived from gross broker-reported notional and gross execution quantity; fee effects are represented separately in cost basis and realized P/L.

## Data availability and integrity

The Fill commissionStatus must be COMPLETE. PARTIAL and UNKNOWN commission data are not zero-fee executions and cannot produce a complete accounting projection. Third-asset fees require an explicit quote-currency valuation stored with the commission. A SELL exceeding known remaining inventory is an integrity error with stable code `LEDGER_SELL_EXCEEDS_REMAINING_INVENTORY`; Ledger must not create negative inventory or infer missing BUY history from current balances. The failed projection diagnostic identifies the exact execution ID, broker trade ID, side and execution timestamp, plus exact debit/available-inventory values. A fee-over-quote failure likewise identifies the execution and stable invariant code. These diagnostics do not change the fail-closed accounting result.

A fully closed market remains in historical summaries with realized P/L intact, but hasActivePosition is false and no active position is emitted. A zero numeric value is distinct from unavailable or incomplete accounting data.

## Boundaries

Harvester owns ingestion, account/environment scoping, persistence, idempotency, accounting, synchronization status and all projections. The Dashboard receives versioned read DTOs and synchronization commands only. The database package remains a generic persistence provider package and contains no Ledger schemas or trading concepts.

This document defines the accounting method; API and persistence implementation details remain in their owning contracts.

## Binance read-side position projection

The Binance tab uses the same weighted-average accounting algorithm over canonical fills fetched directly from the active Binance Spot broker. It is an independent read path: MongoDB persisted executions are not copied into it, and account balances are never used to infer acquisition price or invested cost. Configured execution symbols are queried individually and paginated by broker trade ID. Partial fills are individual executions; base, quote and verified third-asset commissions follow the rules above. Missing fees, inconsistent account scope and inventory oversells fail closed.

Closed markets with valid executions remain visible with zero remaining inventory and their realized PnL/commission totals, so fully exited assets do not disappear from the execution view. The projection's coverage is deliberately partial: symbol-scoped history for configured execution markets can be fully paginated while the account-wide market universe remains unproven. Binance's current exchange catalog does not establish historical coverage for delisted or unconfigured symbols. The API and UI therefore always expose `marketHistoryPagesComplete`, `marketsQueried`, `marketUniverseComplete: false` and `complete: false`. Current-price failures leave cost basis intact and market valuation unavailable. The price observation timestamp is the local read completion time, not an exchange-provided ticker timestamp.
