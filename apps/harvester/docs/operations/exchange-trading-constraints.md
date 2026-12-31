# Exchange trading constraints

## Purpose

Harvester's strategy and domain logic must not depend on provider filter names or wire payloads. Exchange adapters translate venue metadata and live reference-price evidence into canonical market facts and explicitly report constraints that the current domain cannot validate.

This document describes the current Spot LIMIT / LIMIT_MAKER boundary. It does not claim support for other exchanges or for MARKET, iceberg, algorithmic, trailing-stop, or order-list orders.

## Safety contract

1. Static rules that Harvester understands are normalized into canonical `Market` and `TradingRules` entities. Decimal values remain exact strings.
2. An adapter returns `unvalidatedConstraints`, an immutable array of exchange-neutral descriptors. Each descriptor has:
   - `type`: canonical constraint category;
   - `scope`: `SYMBOL`, `EXCHANGE`, or `ACCOUNT`;
   - `sourceFilterType`: adapter diagnostic identifying the source rule.
3. The domain readiness gate preserves this array for diagnostics but does not block startup solely because it is non-empty. Harvester validates supported static rules; LPR resolves dynamic price bands at SELL submission through normalized broker bounds. Remaining unvalidated constraints stay provider-authoritative.
4. Filters explicitly irrelevant to the currently supported order types may be excluded by the adapter. The exclusion list must be justified by the actual order types Harvester can submit and covered by adapter tests.
5. An absent filter is not the same as an active but unvalidated filter. An empty array means the adapter inspected all required metadata sources and found no applicable unvalidated constraints.
6. If an authoritative metadata source cannot be retrieved or is malformed, the adapter returns failure. It must not return apparently complete metadata.
7. LPR requests fresh normalized bounds from the optional broker `getOrderPriceBounds({ symbol, side })` operation for every SELL when the broker exposes it, so a dynamic constraint added after startup is still detected. If metadata advertises `DYNAMIC_PRICE_BAND` but the operation is absent, or current bounds are unsupported, malformed or unavailable, LPR defers before durable intent/reservation and broker mutation. The provider registry must preserve every optional BrokerPort method actually supplied by the adapter; an implemented capability must not disappear when the provider is registered, and an unsupported optional method remains absent.

## Current Binance mapping

The Binance adapter reads public `exchangeInfo` and authenticated `myFilters` for each requested symbol. `myFilters` is symbol-specific and returns the account-relevant symbol, exchange and asset filter collections; it may repeat ordinary static filters already present in `exchangeInfo`, which are not treated as unknown constraints.

| Provider source | Canonical constraint | Scope | Required evidence |
|---|---|---|---|
| `PERCENT_PRICE` | `DYNAMIC_PRICE_BAND` | Symbol | Current reference price, or an average price matching the exact configured window |
| `PERCENT_PRICE_BY_SIDE` | `DYNAMIC_PRICE_BAND` | Symbol | Current reference price plus side-specific multipliers |
| `MAX_POSITION` | `BASE_ASSET_POSITION_LIMIT` | Account | Requires free + locked base balance and open BUY quantity |
| `MAX_NUM_ORDERS` | `OPEN_ORDER_COUNT_PER_MARKET` | Account | Requires authoritative current open-order count |
| `EXCHANGE_MAX_NUM_ORDERS` | `OPEN_ORDER_COUNT_EXCHANGE_WIDE` | Exchange | Requires authoritative exchange-wide open-order count |
| `MAX_ASSET` | `ASSET_ORDER_LIMIT` | Account | Applies to a base-asset quantity or quote-asset notional per order |
| Any unrecognized active filter | `UNMODELED_EXCHANGE_CONSTRAINT` | Its source scope | Applicability and enforcement are unknown |

The adapter does not guess that the last traded price is equivalent to the venue's reference-price definition. The LPR consumer receives only normalized inclusive price bounds; provider protocol fields remain inside the provider adapter. The adapter also does not assume Harvester's own open-order registry is the complete account-wide order count.

### Explicitly excluded filter families

The current Conservative execution path submits ordinary `LIMIT` or `LIMIT_MAKER` orders only. Therefore, the adapter may exclude filters that apply exclusively to unsupported order types or features, such as MARKET lot-size rules, algorithmic-order counts, iceberg rules, trailing-delta rules, order-list counts, and order-amend limits. If Harvester adds one of those order types or features, its exclusion must be revisited before enabling it.

## Current behavior and limitations

## Startup market-specification synchronization

Before strict strategy-pair configuration resolution, Harvester identifies configured markets that are absent from the centralized token-specification registry and requests their metadata through the configured broker adapters' read-only market-metadata capability. It persists only complete, validated canonical facts (market identity, exact increments, precision, supported order types, all canonical trading-rule statuses/values, and unvalidated-constraint diagnostics). The process never places or mutates orders.

Existing registry entries are operator-maintained and are not refreshed or overwritten by this startup operation. Missing or conflicting broker metadata, unsupported constraints, and broker configuration errors fail startup with a diagnostic rather than creating guessed defaults. The existing registry is re-read immediately before persistence; existing market entries win over synchronization candidates. The validated result is written to a uniquely named temporary file in the same directory and atomically renamed over the canonical registry, so an interrupted write cannot leave the canonical JSON partially written. The temporary file is removed after a successful write or handled failure; no separate market-specification lock file or lock-retry mechanism is maintained. The strategy pair configuration remains the source of strategy parameters; the registry remains the shared source of market metadata.

Every configured provider instance used for metadata synchronization must have a valid, distinct credential environment-variable mapping. If no broker is configured, startup reports that the missing market specifications cannot be synchronized.
## Harvester filter-request policy

- Bootstrap fetches exchange metadata once for every configured symbol and validates order-readiness constraints for enabled markets; disabled markets retain canonical metadata without order-readiness validation. Harvester reuses each process-local snapshot. There is no periodic TTL refresh or background polling.
- Recovery SELL planning/completion and trailing-BUY replacement use the cached startup snapshot. Elapsed time alone never causes another `exchangeInfo` or `myFilters` request.
- Only a definite broker rejection classified as `BROKER_ERROR_CODES.DEFINITE_EXCHANGE_FILTER_REJECTED` with mutation outcome `REJECTED` triggers a forced filter refresh for the rejected symbol. A successful refresh replaces that symbol's cached snapshot for the next eligible evaluation.
- The rejected order is removed as a definite rejection and is not blindly retried. A later strategy evaluation may plan a new order using the refreshed rules.
- If the rejection-triggered refresh fails or returns metadata for another market, Harvester preserves the typed error/cause, pauses the affected market, and prevents further submission until valid filters are available.
- Transport failures, ambiguous/UNKNOWN submission outcomes, post-only rejections, and unrelated broker errors do not trigger filter refreshes.

The Binance broker method itself still queries public `exchangeInfo` and authenticated `myFilters` whenever `getSymbolFilters({ symbol })` is explicitly called. The application policy above controls when those potentially expensive requests occur.

- The eight static rule types already represented by `TradingRules` continue to be validated before strategy activation and before order submission.
- The adapter now preserves dynamic, account-level, exchange-wide, and unknown applicable filters.
- Enabled-market readiness does not block solely on these unvalidated descriptors. It retains them in validated market metadata and TRACE diagnostics; LPR uses the dynamic-price descriptor to require a current normalized price interval, while other unvalidated constraints remain visible for future local validation.
- Dynamic price-band evaluation is implemented for LPR SELL submission through the optional exchange-neutral `getOrderPriceBounds({ symbol, side })` broker operation. The provider adapter resolves the current permitted interval from authoritative reference-price evidence; LPR never parses provider filters or response fields. The preflight runs after the final SELL limit is planned and tick-aligned, but before durable submission intent, cycle reservation, or broker mutation.
- A definite Binance `-1013` response whose message begins `Filter failure:` is normalized inside the Binance provider implementation to the shared `BROKER_ERROR_CODES.DEFINITE_EXCHANGE_FILTER_REJECTED` signal with mutation outcome `REJECTED`, whether the broker RPC throws or returns its failure. Harvester does not parse Binance codes or messages. An explicitly `outcomeUnknown` error is never normalized this way and remains subject to the existing UNKNOWN reconciliation path.
- For Legacy Position Reducer SELLs only, a durably recorded definite pre-acceptance rejection removes the exact never-accepted `PENDING` order and releases only its matching unacknowledged cycle reservation atomically; the cycle returns to `ACCUMULATING`. A later eligible market evaluation uses a fresh `clientOrderId`. LPR BUY filter rejections retain the existing STOP behavior. An unclassified/unknown submission, a broker-acknowledged order, a mismatched reservation, or a failed cleanup remains fail-closed and retains the original reservation/identity.
- LPR intersects the current permitted interval with its independently calculated profitable SELL floor. It may raise the order price to the permitted lower bound or cap an overly aggressive price at the permitted upper bound only when the result remains at or above the original profitability floor and aligned to the canonical price increment. If no valid tick-aligned profitable price exists, the decision is deferred before reservation/submission; inventory remains available and no repeated rejected order is sent. Missing or failed bounds evidence also defers the order.
- Position, asset-order and order-count constraints are **not evaluated locally**. Binance enforces these limits and may reject an order when an account, asset, symbol, or exchange-wide limit is reached. A definite rejection is surfaced as a rejection; it is not proof that the order was accepted or left in an UNKNOWN state.
- Account filters are loaded through authenticated Binance `myFilters` with the requested symbol. If that call fails or its required arrays are missing, market metadata loading fails closed. Repeated static filters in its symbol-filter collection are ignored because their canonical static equivalents are already normalized from `exchangeInfo`.
- Binance documents `myFilters` at IP request weight 40. Each explicit broker `getSymbolFilters` call fetches it; Harvester limits those calls to startup and a definite filter rejection. Keep this request policy synchronized with the rejection classification and regression scenario.
- This is a Binance implementation of a venue-neutral contract. No other exchange adapter is added by this change.

## Why unvalidated filters are preserved instead of blocking readiness

“Do not block” does **not** mean “assume valid”, “drop the filter”, or “skip Binance enforcement”. It separates checks Harvester can prove locally from constraints whose authoritative inputs or semantics it does not own:

- **Dynamic price bands** (`PERCENT_PRICE`, `PERCENT_PRICE_BY_SIDE`) depend on provider reference-price/weighted-average semantics and side-specific multipliers. The provider adapter owns this calculation and exposes only normalized inclusive bounds. A last-trade ticker is used only when the active constraint explicitly defines a zero-minute window; it is never substituted for a different reference-price definition.
- **Order-count constraints** (`MAX_NUM_ORDERS`, `EXCHANGE_MAX_NUM_ORDERS`) depend on current symbol- or exchange-wide open-order counts, not merely Harvester's local order registry.
- **Position and asset limits** (`MAX_POSITION`, `MAX_ASSET`) depend on current account balances, locked assets, and venue-defined asset/order calculations.
- **Unknown active filters** have unknown applicability and must remain visible rather than being silently discarded.

These constraints are retained as immutable `unvalidatedConstraints` diagnostics (`type`, `scope`, `sourceFilterType`). They are not claimed to have passed local validation. Binance evaluates them when an order is submitted and can definitively reject an order. A definite filter rejection is handled as `DEFINITE_EXCHANGE_FILTER_REJECTED`; it must not become an ambiguous/UNKNOWN order or a phantom reservation. This avoids a false safety claim while also avoiding a blanket startup/configuration outage for constraints the application cannot independently evaluate. Supported static price/quantity/notional rules, required metadata completeness, and supported order types remain locally validated and fail closed.

Harvester no longer has a separate market-metadata generator. Startup retrieves canonical market metadata through the configured broker adapter before validating strategy pairs. The broker response includes supported trading rules and unvalidated-constraint diagnostics used by the existing market-readiness checks; only missing complete market specifications are added, including exact trading-rule statuses/values, supported order types and unvalidated-constraint diagnostics; existing entries are preserved. See the [startup synchronization contract](../README.md#market-specification-synchronization).

## Bitunix Spot market-rule evidence — pending Brokers integration

The Bitunix Spot market catalog does not expose a complete canonical trading-rule set. The following source analysis records the fields whose units were previously considered mappable from the official Spot market metadata and order documentation. The Harvester-specific mapping helper from PR #1209 was retired in PR #1455; this evidence is not a current runtime mapping. Any future normalization belongs in `@coinzilla/brokers` and must be reconciled with the complete broker contract in [#1185](https://github.com/45s/coinzilla/issues/1185):

- `minVolume` is the minimum trading quantity and maps to canonical `MIN_QUANTITY` using the base asset.
- `minPrice` is the minimum trading value and maps to canonical `MIN_NOTIONAL` using the quote asset.
- Missing optional minimum fields remain `UNKNOWN`; malformed or negative decimal values fail metadata conversion. The adapter emits `SUPPORTED` only for documented minimum fields that are present; all unresolved canonical constraints remain `UNKNOWN`. Minimum values are validated and compared with shared exact-decimal utilities; no floating-point conversion is used.
- `PRICE_INCREMENT`, `QUANTITY_INCREMENT`, `MIN_PRICE`, `MAX_PRICE`, `MAX_QUANTITY`, and `MAX_NOTIONAL` remain `UNKNOWN` unless official evidence establishes their exact semantics.
- `basePrecision`, `quotePrecision`, and `precisions` are not converted into tick size, step size, or depth aggregation. Their meaning is unresolved. The separate `token-specification.json` remains the sole runtime source of configured pair precision.
- The .NET reference fixture includes `maxAmount`, `maxLimitOrderAmount`, and `maxMarketOrderAmount`, but the official Spot catalog does not document their semantics. Their presence is recorded only as unvalidated source metadata; they are not mapped into maximum trading rules.
- Only an explicitly open market (`isOpen: "1"` or numeric `1`) advertises the documented `LIMIT` and `MARKET` order types. Closed or unknown market status advertises no supported order types. No `LIMIT_MAKER` or post-only support is inferred.

The previous Harvester helper was not a broker adapter and was never wired into runtime composition; it has now been removed to avoid a duplicate exchange-specific mapping boundary. The official evidence is in the [Bitunix Spot API documentation](https://www.bitunix.com/api-docs/spots/en_us/); the analysis deliberately does not reuse the .NET reference's undocumented maximum fields. Price/quantity increments remain unknown, so the current broker surface cannot satisfy the enabled-market trading-readiness gate.

## Adding another exchange later

A future adapter must:

1. fetch all authoritative public instrument/exchange constraints and private account constraints needed for the supported order types;
2. map supported static rules to the shared canonical entities;
3. emit immutable `unvalidatedConstraints` for every applicable rule not yet evaluated by domain logic so operators can diagnose venue-enforced constraints;
4. explicitly document filters excluded because Harvester does not support the associated order type or feature;
5. add offline fixtures for complete, missing, malformed, dynamic, account-scoped, and newly introduced metadata;
6. prove that incomplete or malformed metadata still fails loading and never silently becomes an empty constraint list; separately prove that a complete metadata response with unsupported descriptors does not block readiness.

Do not add venue-specific filter names to strategy or domain code. The `sourceFilterType` field is diagnostic evidence only; decisions use the canonical `type` and scope.

## Validation flow

```mermaid
flowchart TD
  A[Fetch public instrument and exchange metadata] --> B[Fetch private account constraints]
  B --> C{All required sources complete?}
  C -->|No| D[Fail metadata loading]
  C -->|Yes| E[Normalize supported static rules]
  E --> F[Preserve applicable unvalidated constraints]
  F --> G[Preserve descriptors for diagnostics]
  G --> H[Validate supported static rules and configured order policy]
  H --> I[Market may become ready; Binance enforces remaining filters on order submission]
```

The prose safety contract above is authoritative. The diagram summarizes the metadata-to-readiness boundary.

## Official Binance references

- [Spot symbol, exchange and asset filters](https://github.com/binance/binance-spot-api-docs/blob/master/filters.md) — definitions and applicability of the public filters.
- [Spot WebSocket API: Query Relevant Filters (`myFilters`)](https://developers.binance.com/en/docs/catalog/core-trading-spot-trading/api/ws-api/account) — authenticated, symbol-specific account filter source, including `MAX_ASSET`.

## Unsupported-filter diagnostics and exchange enforcement

Market metadata bootstrap emits the normalized unsupported-filter inventory at TRACE, including each canonical descriptor (`type`, `scope`, and `sourceFilterType`). These descriptors are diagnostic evidence, not startup blockers. Inspect the current process session under `logs/sessions/<session-id>/trace.log` or cumulative `logs/trace.log` when investigating a venue rejection.

Harvester continues to validate the supported static rules locally. For additional constraints that it does not evaluate, Binance is authoritative at order submission. A definite Binance filter rejection is surfaced as `DEFINITE_EXCHANGE_FILTER_REJECTED`; Harvester removes only the definitely rejected PENDING order and does not mark it UNKNOWN. Transport failures or explicitly unknown outcomes remain on the existing reconciliation path. If a venue rejection exposes a missing local rule that can be evaluated reliably, add that evaluator and regression coverage in a follow-up.
