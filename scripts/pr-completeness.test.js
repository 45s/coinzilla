import assert from "node:assert/strict"
import test from "node:test"

import { findPrCompletenessViolations } from "./pr-completeness.js"

const ownershipRegistry = {
  contexts: [
    {
      id: "harvester-lpr",
      sourceRoots: ["apps/harvester/src/strategies/legacy-position-reducer"],
    },
  ],
}

const completeBody = `## Summary

Refactor LPR runtime composition into cohesive readiness and diagnostic modules.

## Acceptance criteria

- [x] Preserve LPR runtime admission and diagnostic behavior.

## Architecture ownership and functional traceability

- **Owning context:** harvester-lpr
- **Executable tests:** apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-runtime-evaluator.test.js
- **Verification:** pnpm --filter @coinzilla/harvester test

## Documentation impact

No functional behavior or public contract changed; existing functional documentation remains authoritative.

## Completion report

- **Implementation:** Extracted readiness and diagnostics responsibilities.
- **Risks / known limitations:** None.

Related issue: #2332
`

test("accepts source changes with ownership, test evidence and explicit documentation impact", () => {
  assert.deepEqual(
    findPrCompletenessViolations({
      title: "refactor(repo): isolate LPR runtime responsibilities",
      body: completeBody,
      changedFiles: [
        "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-runtime-evaluator.js",
        "apps/harvester/src/strategies/legacy-position-reducer/use-cases/runtime-readiness.js",
      ],
      ownershipRegistry,
    }),
    [],
  )
})

test("rejects source changes without ownership, test evidence, issue link or completion details", () => {
  const violations = findPrCompletenessViolations({
    title: "update stuff",
    body: "## Summary\n\nChanged source files.",
    changedFiles: ["apps/harvester/src/strategies/legacy-position-reducer/domain/policy.js"],
    ownershipRegistry,
  })
  assert.ok(violations.some((value) => value.includes("scoped conventional format")))
  assert.ok(violations.some((value) => value.includes("related GitHub issue")))
  assert.ok(violations.some((value) => value.includes("owning bounded context")))
  assert.ok(violations.some((value) => value.includes("executable tests")))
  assert.ok(violations.some((value) => value.includes("documentation updates")))
  assert.ok(violations.some((value) => value.includes("Completion report")))
})

test("does not require functional ownership metadata for documentation-only changes", () => {
  assert.deepEqual(
    findPrCompletenessViolations({
      title: "docs(repo): clarify AI task routing",
      body: "## Summary\n\nClarifies task routing.\n\nRelated issue: #2332",
      changedFiles: [
        "docs/engineering/DOMAIN_OWNERSHIP.md",
        "apps/harvester/docs/README.md",
        "apps/system-ui/AGENTS.md",
      ],
      ownershipRegistry,
    }),
    [],
  )
})

test("rejects architecture-sensitive source changes without architecture verification", () => {
  const body = completeBody.replace(
    "pnpm --filter @coinzilla/harvester test",
    "pnpm --filter @coinzilla/harvester test",
  )
  assert.ok(
    findPrCompletenessViolations({
      title: "refactor(repo): isolate LPR runtime responsibilities",
      body,
      changedFiles: ["apps/harvester/src/strategies/legacy-position-reducer/domain/policy.js"],
      ownershipRegistry,
    }).some((value) => value.includes("architecture verification")),
  )
})

test("selects the most-specific bounded-context owner over workspace fallback", () => {
  const nestedOwnership = {
    contexts: [
      {
        id: "harvester-root",
        sourceRoots: ["apps/harvester/src"],
      },
      {
        id: "harvester-lpr",
        sourceRoots: ["apps/harvester/src/strategies/legacy-position-reducer"],
      },
    ],
  }
  assert.deepEqual(
    findPrCompletenessViolations({
      title: "refactor(repo): isolate LPR runtime responsibilities",
      body: completeBody,
      changedFiles: [
        "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-runtime-evaluator.js",
      ],
      ownershipRegistry: nestedOwnership,
    }),
    [],
  )
})
