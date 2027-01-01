# Architecture ownership registry

The [ownership registry](./ownership-registry.json) is the machine-readable source of truth for repository workspace ownership, bounded-context source roots, public contracts, task-routing documentation, verification commands and functional requirement/test traceability.

## Ownership rules

- Every production source file resolves to exactly one owner: the context with the longest matching source root. A workspace-level context may provide fallback ownership while a more specific bounded context owns its subtrees.
- A context must belong to an existing workspace, and its source roots must remain inside that workspace.
- Context documentation and test entrypoints must point to existing repository paths.
- Functional requirements must name an owning context, observable behavior, implementation source, authoritative living documentation, executable tests and verification commands.
- Harvester DDD layer roots, forbidden dependencies and forbidden external imports are consumed by the existing AST boundary test.
- System UI layer classification, framework-independent layers, browser runtime globals and forbidden dependency direction are consumed by the existing TypeScript AST architecture test.
- The agent-policy check uses workspace entries to verify that every nested AGENTS.md has an owner. Do not maintain a second ownership list in Markdown.

## Updating the registry

Update ownership-registry.json in the same PR when adding or moving a workspace, bounded context, source root, public contract, functional requirement, documentation entrypoint, or verification command.

Use the longest applicable context source root when describing a source change. Do not add speculative contexts or requirement IDs. Prefer linking the existing authoritative specification and behavior tests rather than copying business rules into this registry.

Architecture exceptions are denied by default. A necessary exception must identify the exact source/import/target/layer edge, owning context, concrete rationale, linked tracking issue and a future ISO expiry date. Expired or undocumented exceptions fail registry validation and do not suppress DDD violations.

## Verification

Run these checks from the repository root:

- pnpm run check:architecture-registry
- pnpm run check:agent-policy
- pnpm run check:pr-completeness
- pnpm run test:module-dependency-analysis
- pnpm --filter @coinzilla/harvester test
- pnpm --filter @coinzilla/system-ui test:architecture

The registry validator checks path existence, unique ownership, workspace/package identity, declared package scripts, architecture policy metadata, documented exceptions and requirement-to-source-to-test links. The detailed workspace package dependency allowlist remains in Domain ownership (docs/engineering/DOMAIN_OWNERSHIP.md); it describes package dependency edges, not source ownership.
