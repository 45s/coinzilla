# Brokers package roadmap

**Owner:** `@coinzilla/brokers`
**Last reviewed:** 2026-12-21

> Detailed delivery history and implementation evidence from the previous roadmap are preserved in [Brokers roadmap history](../../docs/archive/roadmap-history-2026-11-26.md#brokers-roadmap). This page is the active priority index only.

## Active priorities

1. **Common exchange-neutral Broker API — [#1446](https://github.com/45s/coinzilla/issues/1446).** Maintain the capability/contract boundary; provider-specific unsupported operations must remain explicit.
2. **Bitunix Futures production exclusion.** Provider implementation merged in [PR #1806](https://github.com/45s/coinzilla/pull/1806); implementation issue [#1805](https://github.com/45s/coinzilla/issues/1805) is closed and is historical delivery evidence, not an active task. Keep Futures excluded from Harvester routing until authoritative recovery, private-channel acceptance, complete account-wide fill/fee semantics, and distributed pacing are verified. The code-side UID-scope/coordinator injection slice is in progress in [#2109](https://github.com/45s/coinzilla/issues/2109) / [PR #2110](https://github.com/45s/coinzilla/pull/2110); it does not supply a deployment backend or clear the production gate. Track cross-provider routing/readiness through open [#1339](https://github.com/45s/coinzilla/issues/1339); do not infer production readiness from the merged provider.
3. **Bitunix Spot LIVE probe matrix — [#1690](https://github.com/45s/coinzilla/issues/1690).** Live mutation probes remain explicit operator-controlled, separately approved work; no unattended live trading tests.
4. **Bitunix Futures market identity regression — [#2237](https://github.com/45s/coinzilla/issues/2237) / [PR #2237](https://github.com/45s/coinzilla/pull/2237).** Preserve the exchange-issued contract symbol independently from its base/quote asset metadata; keep catalog/filter validation strict and Spot behavior unchanged.
5. **Binance Spot dynamic price-bound response validation — [#2283](https://github.com/45s/coinzilla/issues/2283) / [PR #2284](https://github.com/45s/coinzilla/pull/2284).** Binance average-price evidence is request-scoped and its response omits `symbol`; accept that documented shape while rejecting an explicitly mismatched symbol and preserving the required averaging window, freshness and exact-price validation. In progress pending full CI and Harvester incident acceptance.
6. **Normalized dynamic order-price bounds — [#2195](https://github.com/45s/coinzilla/issues/2195) / branch `fix/lpr-dynamic-order-price-bounds-2235`.** The optional Broker operation returns current side-specific inclusive bounds from authoritative provider evidence. Providers own wire semantics; consumers fail closed when a market advertises a dynamic price band but current bounds are unavailable.

7. **Binance Spot manual-order snapshots for Merge Orders — [#2356](https://github.com/45s/coinzilla/issues/2356) / [PR #2394](https://github.com/45s/coinzilla/pull/2394).** Add exact provider-owned manual-order reads preserving time-in-force and immutable execution policy without changing the legacy Order projection. Binance Spot only; other providers remain unsupported. Offline tests are implemented; exact-head CI is running on the consolidated PR. No LIVE or TESTNET exchange mutations were performed.

## Canonical contracts and references

- Public broker contract: [BROKER_API.md](./BROKER_API.md)
- Provider implementation and acceptance: source/tests plus the linked provider audit documents
- Cross-workspace package ownership: [Domain Ownership](../../docs/engineering/DOMAIN_OWNERSHIP.md)
- CLI source identity rollout: [#1631](https://github.com/45s/coinzilla/issues/1631) and [repository inventory](../../docs/engineering/CLI_SOURCE_IDENTITY.md)
- Work status and acceptance evidence: linked GitHub issues and PRs

## Maintenance rule

Keep this file to open broker-owned priorities and blockers. Move completed task narratives to the dated history/audit record; do not copy API contracts, test matrices, or implementation logs into the roadmap.
