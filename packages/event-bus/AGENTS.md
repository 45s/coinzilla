# Event Bus agent instructions

Use the repository's [AI Task Compliance Standard](../../docs/engineering/AI_TASK_COMPLIANCE_STANDARD.md) for progressive context loading. Read this package's roadmap when its current priorities affect the task; inspect relevant implementation, package metadata, tests and consumers before changing behavior.

## Ownership

This package owns event publication/subscription contracts, dispatch behavior and event-bus lifecycle. `src/index.js` is the public export boundary; preserve its intentional API.

## Package rules

- Keep modules responsibility-focused. `event-bus.js` coordinates the feature; place focused behavior in cohesive modules. Reserve `utils/` for genuinely generic functionality reused by multiple modules.
- Prefer a functional core for deterministic validation, transformations and policy decisions. Isolate I/O, time, randomness, scheduling, logging and mutable lifecycle state.
- Preserve useful error context. Use structured logs at meaningful boundaries, avoid duplicate/noisy logs, and never log secrets or sensitive payloads.
- Add deterministic tests for behavior changes and regression tests for defects. Cover relevant boundaries, malformed input, rejection/error paths, re-entrancy, concurrency, lifecycle and cleanup.
- Run `pnpm --filter @coinzilla/event-bus test` and `pnpm --filter @coinzilla/event-bus test:coverage`, then applicable repository checks.
- Update `ROADMAP.md` when implementation status, guarantees, coverage or architectural decisions change.
- Use GitHub Issues as the live task contract for non-trivial work, as required by the repository workflow. Keep the roadmap as a concise priority index rather than a duplicate issue history.

Never claim a check passed unless it was actually executed and passed.
