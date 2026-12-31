# Architecture decisions

Accepted architecture decisions are durable contracts. Read only the decision that governs the behavior being changed; a link is not a requirement to load every ADR.

| ADR | Decision | Consult when |
| --- | --- | --- |
| [0001 — Application-owned recovery facts](0001-application-owned-recovery-facts.md) | Durable Operational State fact ownership and restart-recovery boundaries | Changing durable facts, recovery projection or restart restoration |
| [0002 — Transport-independent operator control](0002-transport-independent-operator-control.md) | Operator-control application and transport ownership | Changing operator-control contracts or adapters |
| [0003 — Process-lifetime operator pause](0003-process-lifetime-operator-pause.md) | Process-lifetime pause semantics | Changing pause lifetime or restoration behavior |
| [0004 — Startup open orders are external](0004-startup-open-orders-are-external.md) | Ownership of startup-snapshot exchange orders | Changing startup reconciliation or external-order handling |
| [0005 — Emergency BUY pause](0005-emergency-buy-pause.md) | Emergency BUY admission/cancellation behavior | Changing emergency pause behavior |
| [0006 — Market pause cancels owned BUYs](0006-market-pause-cancels-owned-buys.md) | Market pause ownership and BUY cancellation | Changing market pause/resume behavior |
| [0007 — Initialize empty Operational State ledger](0007-initialize-empty-operational-state-ledger.md) | Safe genesis behavior for missing/empty store | Changing first-start initialization or corruption handling |
| [0008 — Strategy safety pause cancels owned BUYs](0008-strategy-safety-pause-cancels-owned-buys.md) | Strategy-originated pause and recovery SELL exception | Changing strategy safety pause behavior |
| [0009 — Shutdown requires terminal owned orders](0009-shutdown-requires-terminal-owned-orders.md) | Shutdown order-terminality proof | Changing shutdown safety or owned-order lifecycle |
| [0010 — Preserve verified resting SELLs on shutdown](0010-preserve-strategy-verified-resting-sells-on-shutdown.md) | Preservation of strategy-verified resting SELLs | Changing shutdown SELL handling |

If a decision has changed, preserve the original ADR and create a superseding ADR with explicit links. Do not silently rewrite decision history.
