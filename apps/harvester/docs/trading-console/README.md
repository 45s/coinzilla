# Trading Console

**Owner:** `src/trading-console/`. Read the [Trading History API contract](api/trading-history.md) only for API/history-consumer changes. Keep application/business logic independent of Angular/React/Vue presentation frameworks. Do not load strategy internals unless consuming a strategy-owned public contract.


## Merge open orders

The Harvester-owned merge use case accepts only broker order IDs from the client. The broker port supplies the normalized open-order snapshot, current market rules, exact individual cancellation, authoritative cancellation readback, and canonical replacement submission. Browser-provided order objects or market filters are never accepted as execution inputs.

A provider instance exposes merge only when it implements the complete manual-order capability: `listMergeableOrders`, `readOrders`, `readMarketRules`, `cancelOrder`, `submitOrder`, and a live `isMutationReady()` check. The normalized order snapshot must include provider-instance/account/environment identity, exact original/executed/remaining quantities, exact limit price, order type, time-in-force, expiry, and every immutable execution attribute needed to recreate the order. Missing or unsupported fields mean that provider instance does not support merge.

The read-only preview re-reads selected orders and exchange market rules server-side. Execution repeats the authoritative read immediately before cancellation, verifies each exact canceled order and unchanged fill quantities, then submits one replacement. Unknown cancellation or replacement outcomes are never replayed automatically. Live mutation additionally requires the existing private-session reconciliation and explicit provider mutation authorization. Bitunix Futures currently exposes the merge endpoints as explicit `NOT_IMPLEMENTED` results until its provider-owned exact manual-order readback and cancellation contract is available. The UI/API therefore reports the capability as unsupported instead of guessing TIF or Futures position semantics; no source cancellation or replacement submission is attempted. No TIF, position semantics, account scope, or exchange filter is inferred.
