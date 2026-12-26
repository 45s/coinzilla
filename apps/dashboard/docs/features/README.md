# Dashboard feature specifications

This index lists durable feature behavior contracts owned by the Dashboard application. The repository-wide authoring and AI-agent usage rules are defined in the [Feature Specification Standard](../../../../docs/FEATURE_SPECIFICATION_STANDARD.md).

## Architecture rule

Dashboard feature business logic and domain/application modules MUST be framework-independent. DDD/clean architecture is mandatory; UI frameworks are presentation adapters only. See [Dashboard AGENTS.md](../../AGENTS.md) for the enforceable rule.

## Features

- [Ledger](ledger/SPEC.md) — read-only market accounting, remaining positions, recent executions and one-shot history synchronization through Harvester.
- [Scenario Runner](scenario-runner/SPEC.md) — generic Harvester API client for scenario DTO discovery, schema-driven input, run submission and evidence presentation. See its [implementation roadmap](scenario-runner/RUNNER_ROADMAP.md).
- [GitHub PR Dashboard](github-pr-dashboard/SPEC.md) — read-only overview of open coinzilla pull requests, current head-commit timestamps and Dashboard-local work labels. Includes domain scenarios and schemas.

## Creating a feature specification

Before adding a feature folder, follow the repository [Feature Specification Standard](../../../../docs/FEATURE_SPECIFICATION_STANDARD.md). Search existing documentation first, create only the files justified by the feature, and link the specification from this index and the Dashboard roadmap when it becomes planned or active.
