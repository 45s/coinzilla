# Legacy Position Reducer (LPR)

**Owner:** `src/strategies/legacy-position-reducer/`.

LPR is the canonical strategy identity. Recovery Seller is a deprecated historical name, not a separate strategy. `RECOVERY_SELL` is an order purpose and does not define strategy ownership. LPR is independently optional: when `strategies.legacy-position-reducer.enabled` is `false`, retained pair presets do not activate LPR, require LPR execution configuration, or require LPR market precision metadata. Other enabled strategies continue through startup independently.

Read [domain specification](legacy-position-reducer-domain-specification.md) for policy and invariants. Read [runtime flows](legacy-position-reducer-runtime-flows.md) for lifecycle work, the current [Harvester roadmap](../../../ROADMAP.md) only when task scope or delivery status changes, [scenario playbook](legacy-position-reducer-scenario-testing.md) only for scenario/test tasks, and [STOP resolution](operator-stop-resolution.md) only for operator STOP-resolution work. The old policy-blocker audit and implementation-plan history are archived and are not current instructions. Do not load the entire scenario playbook for unrelated implementation tasks.
