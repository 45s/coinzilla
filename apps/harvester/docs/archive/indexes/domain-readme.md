# Harvester domain documentation

- [Financial configuration](./FINANCIAL_CONFIGURATION.md) — shared fee-rate, investment-limit and order-quantity vocabulary, units, and strategy-specific exceptions.

- [Scenario Runner architecture](feature/scenario-runner-architecture.md) — implemented Harvester scenario execution architecture, application-owned scenario registrations/executors, generic infrastructure runner boundary and Dashboard integration.
- [Repository test scenario catalog](../../../../docs/testing/SCENARIO_CATALOG.md) — cross-workspace human-readable behavior scenarios, inputs/outputs, subcases, implementation links, and named test mappings.
- [Domain Scenario Testing Methodology](../../../../docs/testing/DOMAIN_SCENARIO_TESTING.md) — canonical strategy-neutral method for scenario design, lifecycle/accounting proof, fixtures, adversarial cases and evidence.

- [Conservative Domain Specification](CONSERVATIVE_DOMAIN_SPECIFICATION.md) — **sole authoritative Conservative behavior contract**.
- [Accounting invariants](ACCOUNTING_INVARIANTS.md) — implementation/regression verification matrix and current verification boundary.
- [Domain test inventory](DOMAIN_TEST_INVENTORY.md) — source-driven behavior-to-test map, test-quality findings and prioritized improvements.
- [Conservative domain scenario tests](CONSERVATIVE_DOMAIN_SCENARIO_TESTS.md) — Conservative-specific behavior examples, conceptual lifecycle model, and executable scenario registry/runner guidance; uses the shared methodology above. Business coverage remains tracked in [#1763](https://github.com/45s/coinzilla/issues/1763); registry and reporting tooling is tracked in [#1797](https://github.com/45s/coinzilla/issues/1797).
- [Domain glossary](DOMAIN_GLOSSARY.md) — domain terms and ownership boundaries.
- [Portfolio domain](portfolio.md) — Portfolio concepts, fill application and domain boundaries.
- [Conservative behavior baseline](CONSERVATIVE_BEHAVIOR_BASELINE.md) — superseded historical pointer only; never use as current rules.
- [Legacy Position Reducer policy blocker audit](LEGACY_POSITION_REDUCER_POLICY_BLOCKERS.md) — source-based CG comparison, current LPR gaps, owner decisions and execution gates.

- [Legacy Position Reducer Domain Specification](legacy-position-reducer-domain-specification.md) — draft LPR contract, legacy accounting and profitability invariants, and concurrent operation with CG.
- [Legacy Position Reducer Domain Scenario Testing Playbook](legacy-position-reducer-scenario-testing.md) — detailed AI-agent contract for LPR scenario matrices, schemas, financial oracles, test layers, file trees, evidence and issue synchronization.
- [Legacy Position Reducer Runtime Flows](legacy-position-reducer-runtime-flows.md) — source-verified startup/event entry points, decision flows, order/fill lifecycle schemas and current implementation gaps.
- [Legacy Position Reducer Runtime Audit — 2026-11-25](../audits/reports/2026-11-25_17-15-00_recovery-seller-runtime-audit.md) — historical findings and verification boundary for source baseline `ebeaf346fbaa44ae75ba6fd9256bfdd1ba01d765`.
- [Legacy Position Reducer Implementation Roadmap](legacy-position-reducer-implementation-roadmap.md) — LPR-1–LPR-5 implementation and offline acceptance are complete; remaining scenario-coverage, terminal-SELL/STOP and operator-resolution gates stay tracked here and in their GitHub issues. It does not authorize exchange sessions.

Other documents may explain or verify behavior, but must link to the canonical specification rather than define competing strategy rules.
