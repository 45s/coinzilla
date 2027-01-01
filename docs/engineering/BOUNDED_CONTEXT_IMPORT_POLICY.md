# Repository bounded-context import policy

## Contract

A bounded context owns its implementation. Code outside that context may import
only the context's declared public entrypoints; imports into implementation
subdirectories are private dependencies and must be rejected by architecture
verification.

The ownership registry is the source of truth. Each context must declare
repository-relative public entrypoint paths (not descriptive prose). The
architecture checker must validate that each entrypoint exists, belongs to one
of that context's source roots, and is claimed by only one context before using
it as an allow-list.

## Enforcement requirements

- Resolve relative imports to repository files before evaluating ownership.
- Resolve workspace package imports through the owning workspace and its
  declared public entrypoint paths, including when both contexts belong to the
  same workspace. Root package imports are allowed only when the package root
  entrypoint is registered; package subpaths must be declared explicitly rather
  than inferred from a package name. Existing cross-context
  file-level APIs are registered by exact path when no facade index exists.
- Permit same-context internal imports.
- Permit cross-context imports only when the resolved target is a declared
  public entrypoint.
- Permit composition-root wiring only through public entrypoints.

For Harvester, root and bootstrap composition modules belong to the
`harvester-host-application` context. Composition wiring inside that context
is internal; imports into other bounded contexts must still use their declared
public entrypoints.

- Report source file, original specifier, resolved target, owning contexts,
  and the violated public-contract rule.
- Treat unresolved imports as unknown, not as proof of a valid public import.
- Keep explicit exceptions narrow, time-bounded, issue-linked, and exact-edge
  scoped. Never use an exception to bypass a whole context.

## Required regression coverage

1. Cross-context import through a declared public entrypoint is accepted.
2. Cross-context import into a private implementation file is rejected.
3. Same-context private imports are accepted.
4. An entrypoint outside its owning source roots is rejected by registry
   validation.
5. A missing entrypoint is rejected by registry validation.
6. Nested relative paths and index-file resolution cannot bypass the policy.
7. Workspace package root imports are accepted only through registered entrypoints;
   undeclared package subpaths are rejected, including imports between contexts
   within one workspace.
8. Only the two explicitly listed scenario-runner test-support imports are exempt
   from production relative-import resolution; other unresolved imports fail closed.
9. Duplicate public entrypoint ownership across bounded contexts is rejected.

The exact scenario-runner exceptions are:

- `../../../test/scenarios/shared/scenario-runner-strategy-registrations.js`
- `../../../test/scenarios/shared/worker-adapters.js`

These are test-only adapters loaded by the Harvester scenario runner. This
allowlist is exact-specifier based; it is not a blanket exemption for imports
under test directories.

10. A composition root may import public contracts but not private internals.

## Completion evidence

The policy is not considered implemented merely because this document exists.
Completion requires executable enforcement in the repository architecture
check, fixtures covering the cases above, and passing required CI checks on
the exact pull-request head.
