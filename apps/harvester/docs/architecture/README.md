# Harvester architecture

Read this directory only for cross-context or composition changes. [Architecture overview](overview.md) describes the current system; [startup readiness](startup-readiness.md) applies to startup/readiness work; [broker trading flow](BROKER_HARVESTER_TRADING_FLOW.md) applies to broker/order-boundary work; [operator control design](OPERATOR_CONTROL_DESIGN.md) applies to operator-control changes; [component configuration matrix](COMPONENT_CONFIGURATION_MATRIX.md) applies to composition/configuration changes. Accepted ADRs in [decisions](decisions/) are decision records, not a general reading checklist.

Strategy-first ownership and independent Journal, Ledger and Operational State boundaries are mandatory. See the parent [source-aligned map](../README.md).
