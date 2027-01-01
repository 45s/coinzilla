# GitHub Actions Workflows

This page summarizes the workflows in `.github/workflows/` and what each one verifies. Workflow definitions and the live GitHub ruleset remain the sources of truth; update this page when their triggers, jobs, or required status contexts change.

## Workflow overview

| Workflow file | Triggers | Purpose and principal checks | Ruleset requirement (`main` + `develop`) |
| --- | --- | --- | --- |
| `quality-gate.yml` (**JavaScript Syntax**) | Pull requests; pushes to `main`/`develop`; manual dispatch | Runs `actionlint`; an independent workspace-quality job with JavaScript syntax and strict full-workspace ESLint (`pnpm lint`, zero errors and warnings); and, for PRs targeting `develop`, an independent `Check strict ESLint for changed files` job. The required `Check JavaScript syntax` aggregator fails unless the workspace job and every applicable changed-file check succeed. The workflow also runs agent-policy/domain-ownership checks, Both active rulesets preserve the same six required contexts and strict freshness; neither requires approving reviews or code-owner reviews. mandatory helper purity/unit-test policy, changed-helper naming enforcement on PRs to `develop`, the tested workspace test-matrix guard, focused AST module-dependency tests, a report-only relative-import source graph/cycle baseline, and a blocking workspace package dependency/public-import policy across `apps/`, `packages/`, and `scripts/`, the report-only full-tree Markdown baseline, maintained Markdown style/anchor gates, changed-file Markdown style enforcement, the machine-readable architecture ownership registry; change-aware PR completeness validation; and mocked external-link checker unit tests. | `actionlint` and `Check JavaScript syntax` are separate required contexts in both active rulesets. |
| `unit-tests.yml` (**Unit Tests**) | Pull requests; pushes to `main`/`develop`; manual dispatch | Runs the eleven-package unit-test matrix plus the dedicated Utils job offline. The Utils job keeps the existing `packages/utils tests` check name. Manual `develop` dispatch can explicitly opt into read-only Binance TESTNET integration. | `Run package tests` and `packages/utils tests` in both active rulesets. |
| `test-coverage.yml` (**Test Coverage**) | Pull requests; pushes to `main`/`develop`; manual dispatch | Runs all twelve workspace packages once through their package-owned `test:coverage` scripts. Entities now has a package-scoped 90% line / 85% branch / 85% function threshold. | `Workspace test coverage` in both active rulesets. |
| `utils-unit-tests.yml` | Removed | Utils tests now run once in `unit-tests.yml`; the job name remains `packages/utils tests` so the existing ruleset context is preserved. | No separate workflow. |
| `dependency-audit.yml` (**Dependency Audit**) | Pull requests; pushes to `main`/`develop`; manual dispatch; weekly schedule | Audits production dependencies with the high-severity threshold. | `Audit production dependencies` in both active rulesets. |
| `harvester-targeted-tests.yml` (**Harvester Targeted Tests**) | Pull requests; manual dispatch | Runs `pnpm --filter @coinzilla/harvester test:targeted`. | Additional PR workflow; not required by either active ruleset. |
| `harvester-process-lock.yml` (**Harvester Process Lock**) | Path-filtered pull requests/pushes; manual dispatch | Runs the process-lock regression test on Ubuntu and Windows when process-lock code, Harvester entrypoint, or this workflow changes. | Additional path-filtered workflow; not required by either active ruleset. |
| `external-links.yml` (**External Documentation Links**) | Pull requests to `develop` changing Markdown/MDX or checker sources; weekly schedule; manual dispatch | Checks changed maintained Markdown/MDX; weekly/manual full-tree scans include historical docs and are report-only. DNS answers are validated and connections pinned before requests; redirects are independently revalidated. | Additional advisory workflow; not one of the six `develop-core` required contexts. |
| `governance-drift-review.yml` (**Repository Governance Drift Review**) | Monthly schedule; manual dispatch | Opens one monthly issue for an evidence-based review of live rulesets, review ownership, required CI contexts, workflow action pins/permissions, security setup, package matrices, architecture exceptions and governance documentation. It uses the runner's GitHub CLI and a narrowly scoped `issues: write` token; it does not change repository settings. | Additional maintenance workflow; not a required context. |

## Dependabot version updates

The version-update schedule, ecosystem grouping, open-PR limits and target branch are configured in [`.github/dependabot.yml`](../.github/dependabot.yml). npm and GitHub Actions version-update PRs are configured to target `develop`; patch/minor updates are grouped and major updates remain separate for manual review. This configuration is read from the repository default branch (`main`), so the target-branch change becomes effective after it reaches `main` through the approved release PR. Dependabot security-update PRs continue to target the default branch and must be handled under the security-remediation process in the [dependency audit playbook](./dependency-audit-playbook.md).

## Required status contexts on `develop`

As verified against the active repository ruleset `develop-core` on 2026-11-23, strict required-status freshness is enabled and the ruleset requires exactly these six contexts:

1. `Run package tests`
2. `Workspace test coverage`
3. `Check JavaScript syntax`
4. `packages/utils tests`
5. `Audit production dependencies`
6. `actionlint`

The two Harvester workflows and External Documentation Links run as additional checks but are not required contexts in this ruleset. A workflow trigger starting a run does not, by itself, make that check a merge requirement. Re-read the live ruleset before changing workflow names, job names, or required contexts; never infer required contexts from workflow names. The required `Check JavaScript syntax` context is an aggregator: it requires the independent workspace-quality job (including `pnpm lint`) and, for PRs targeting `develop`, the independent `Check strict ESLint for changed files` job. Either failure blocks the PR. The changed-file job fetches the target branch and complete history, computes the merge base with the PR head, and runs `pnpm lint:changed`; missing history or a missing merge base fails closed. The existing six ruleset contexts are unchanged because the required aggregator retains the existing `Check JavaScript syntax` name.

The Unit Tests and Test Coverage package matrices explicitly list workspace packages, including the new framework-neutral Charting package. When adding a package, update both matrices in the same PR; the Indicators package is included in both. Indicators coverage runs the package's 90% line / 85% branch threshold script.

## Markdown and documentation checks

The workspace-quality job in the required JavaScript Syntax workflow runs these documentation checks:

- `check-helper-policy.js` blocks discovered production helpers without directly associated tests and flags heuristic purity violations. On PRs to `develop`, `check-helper-policy.js --changed-names <base-sha>` rejects vague filenames/exported helper names only in changed helper files, avoiding unrelated legacy baseline failures. The changed-name check is part of `workspace-quality`, which feeds the required `Check JavaScript syntax` aggregator. The scanner is heuristic and cannot prove semantic clarity; reviewers must still apply the naming standard.
- The workspace package policy guard runs `pnpm run check:workspace-dependency-policy`: deterministic tests parse the canonical allowlist in [Domain Ownership](engineering/DOMAIN_OWNERSHIP.md), then the checker scans every workspace package manifest and all dependency sections, enforces the workspace protocol and allowed edges, and detects dependency cycles. It also reuses the ESLint AST extractor and production-module discovery to reject unknown `@coinzilla/*` package imports and unexported package subpaths; package roots and declared exact/wildcard `exports` subpaths are allowed. The source check covers literal ESM imports/re-exports, literal dynamic imports and literal CommonJS `require` in production `.js` files. It runs inside the existing required `Check JavaScript syntax` aggregator; no new required status context is added. It does not enforce internal layer direction or resolve computed/non-literal imports.
- `check-architecture-registry.js` validates `architecture/ownership-registry.json` against the checked-out source tree, workspace manifests, documentation entrypoints and executable test paths. The registry is the shared AI task-discovery map for workspace/context owners, public contracts and verification commands.
- `pr-completeness.js` runs only on pull requests and only applies source-specific requirements when application/package production files change. It validates scoped PR titles, issue links, acceptance criteria, owning bounded contexts, executable test evidence, documentation impact and architecture verification; documentation-only and test-only changes are not forced to satisfy production-source requirements.
- `check-agent-policy.js` enforces ownership maps, required roadmaps and entry points, balanced Markdown fences, and relative local-path existence for inline links and reference definitions. Code examples and HTML comments are excluded; malformed percent-encoded paths are reported as controlled findings. It also prints the full-tree local heading-anchor baseline as report-only. The separate `check-maintained-markdown-anchors.js` step blocks unresolved anchors from maintained source documents and leaves historical-source findings report-only; its tests cover GitHub-compatible slugs, URL-encoded paths/fragments, maintained indexes, templates and historical snapshots.
- `markdown-style-baseline.js` reports full-tree formatting/heading/fence metrics without failing on existing findings or rewriting files. `check-markdown-style.js --all-maintained` blocks all 14 style metrics across maintained Markdown/MDX paths (150 files at the current 179-file checkpoint); 29 historical paths are excluded. GitHub templates are exempt only from H1 and heading-hierarchy findings. The shared scanner excludes fenced and four-space-indented code blocks from prose/list/table metrics while continuing to analyze valid nested lists.
- On pull requests, `check-markdown-style.js` also enforces changed-line/file-level Markdown style rules against the exact PR base SHA. This is a blocking step within `Check JavaScript syntax`, not a separate status context.
- `test:module-dependency-analysis` exercises ESLint-AST import extraction, relative-path resolution, source-graph construction, iterative cycle detection, repository source discovery and report generation. `report:module-graph` scans production JavaScript under `apps/`, `packages/`, and `scripts/` (including Harvester), reports resolved relative-import edge/cycle counts, and does not fail CI solely because legacy cycle components exist. Workspace package manifest edges and package-name public-import boundaries are enforced separately by `check:workspace-dependency-policy`; internal layer-direction enforcement remains package-owned.
- `check-external-links.test.js` exercises the external URL checker with mocked fetch responses. These tests run in required CI but make no network requests.

The networked **External Documentation Links** workflow is an advisory check for changed maintained Markdown/MDX on pull requests to `develop`; weekly and manual runs report on the full `develop` tree. It resolves and validates every A/AAAA answer, pins each HTTP(S) connection to vetted addresses, and revalidates redirects. It sends no credentials and is not one of the six required contexts. The CLI and workflow follow the [documented reliability policy](MARKDOWN_STYLE.md); required CI remains network-free.

## CodeQL analysis

**Status: disabled by the repository owner on 2026-11-27.** The owner disabled CodeQL default setup in GitHub repository settings. The former manual-only `.github/workflows/codeql.yml` is removed in this task, so the `develop` source no longer defines an automatic or manual CodeQL scan. No local query pack, custom configuration, SARIF verifier, or dedicated query-regression workflow is maintained.

CodeQL is not one of the six required status contexts in either active branch ruleset. Disabling CodeQL stops future analyses; it does **not** fix, dismiss, or clear findings from earlier scans. The historical investigations and implementation outcomes remain recorded in [#1674](https://github.com/45s/coinzilla/issues/1674), [#1857](https://github.com/45s/coinzilla/issues/1857), [#1765](https://github.com/45s/coinzilla/issues/1765), and [#1693](https://github.com/45s/coinzilla/issues/1693). No alert-clearance claim is made.

The connected GitHub integration cannot read back the CodeQL default-setup setting or active alert inventory. The disabled setting is based on the repository owner's confirmation; future governance reviews must verify it in GitHub settings. Re-enabling CodeQL requires an explicit owner decision and a corresponding update to this document and the workflow inventory.

## Task-readiness tooling (local only)

Task Preflight is not a development-process, GitHub Actions, or branch-protection requirement. The repository retains its validator and tests as optional local developer tooling; no issue reports, attestations, or evidence comments are required. CI and branch protection remain independent of Task Preflight. The repository no longer owns a custom CodeQL query-regression workflow or configuration; see the CodeQL analysis section above.

The parser fix replaces the overlapping comment regex with HTML-tokenizer-aware scanning: abrupt empty-comment endings (`<!-->` and `<!--->`), normal `-->`, incorrectly closed `--!>`, nested opener text, and EOF are covered. A final opener guard prevents comment delimiters from being recreated by later prompt/Markdown normalization. The synchronized task branch passed the full local CodeQL selection and all 29 task-preflight tests on commit `de9577bc5979782fc9b3602d9775f12db47f30c9` in [run 45139230437](https://github.com/45s/coinzilla/actions/runs/45139230437): zero target SARIF results, 29 tests passed, 0 failed. This remains historical local CLI evidence, not active GitHub alert clearance. The parser correction is merged; issue #1765 is closed as not planned for the final active-scan confirmation because the repository owner subsequently disabled CodeQL.

## Triggers and optional broker validation

- **JavaScript Syntax**, **Unit Tests** (including the Utils job), and **Test Coverage** run for pull requests, pushes to `main`/`develop`, and manual dispatch.
- **Dependency Audit** has the same triggers plus a weekly scheduled run on Monday at 07:23 UTC.
- **Harvester Targeted Tests** runs for pull requests and manual dispatch.
- **Harvester Process Lock** runs for matching path changes on pull requests/pushes to `main`/`develop`, plus manual dispatch.
- **External Documentation Links** runs on matching Markdown/MDX or checker-source pull requests targeting `develop`; it also runs a full-tree report-only scan every Monday at 08:00 UTC and on manual dispatch.

The `unit-tests.yml` workflow exposes an opt-in `run_broker_testnet_read_only` dispatch input on `develop`. The TESTNET job uses repository secrets only in its final integration step; checkout, tool setup, and dependency installation do not receive exchange credentials. It rejects missing or case-insensitive placeholder credentials before running the read-only broker integration suite. Order mutations and externally triggered user-data event waiting are fixed to `0`; the job does not upload integration artifacts.

Pull-request package tests do not contact Binance or any exchange endpoint. The only Binance TESTNET connection in this workflow is the explicitly dispatched `broker-testnet-read-only` job on `develop`; it requires the opt-in input and valid TESTNET credentials, and its order-mutation/user-data-waiting settings remain fixed to `0`. Do not dispatch it unless the task has explicit TESTNET authorization.

## Active repository rulesets

Live GitHub rulesets were verified on 2026-11-23:

| Ruleset | Target branch | Required status contexts |
| --- | --- | --- |
| `core` | `main` | `Run package tests`, `Workspace test coverage`, `Check JavaScript syntax`, `packages/utils tests`, `Audit production dependencies`, `actionlint` |
| `develop-core` | `develop` | The same six contexts. |

Both rulesets are active, require status checks to be up to date with the target branch, and require review threads to be resolved. Neither currently requires an approving review count. Both disallow non-fast-forward updates and branch deletion.

**External Documentation Links is deliberately not a required context.** It performs DNS-pinned network requests against changed maintained Markdown/MDX and scheduled/manual full-tree scans. Required CI remains network-free; an advisory network failure must not be treated as a branch-protection bypass or a reason to weaken the six required contexts.

## Local equivalents

Run these commands from the repository root with the Node.js and pnpm versions specified in the root `package.json`:

```sh
# Workspace package tests
pnpm test

# Full-workspace strict lint (zero errors and warnings; blocking in CI)
pnpm lint

# Auto-fix supported ESLint findings across the workspace
pnpm lint:fix

# Local aggregate: workspace tests, strict full-workspace ESLint, syntax, agent-policy, and mocked external-link tests
# (does not run the report-only Markdown baseline, maintained Markdown gates, changed-file style gate, or live URL checks)
pnpm run quality

# Report-only full-tree Markdown formatting baseline
node --test scripts/markdown-style-baseline.test.js
node scripts/markdown-style-baseline.js

# Agent policy (includes the report-only full-tree heading-anchor scan)
pnpm run check:agent-policy

# Full-tree maintained Markdown style gate (all 14 style metrics)
node --test scripts/markdown-path-policy.test.js scripts/check-markdown-style.test.js
node scripts/check-markdown-style.js --all-maintained

# Maintained-source local heading-anchor gate (historical sources report-only)
node --test scripts/check-maintained-markdown-anchors.test.js
node scripts/check-maintained-markdown-anchors.js

# Offline external-link checker unit tests (mocked responses; no network)
pnpm run test:external-links

# Manual/local full-tree external URL report (network requests; report-only)
pnpm run check:external-links

# Changed-file Markdown style; use the exact 40-character PR base SHA
BASE_SHA="replace-with-exact-pr-base-sha"
node --test scripts/check-markdown-style.test.js
node scripts/check-markdown-style.js "$BASE_SHA"

# Focused Utils tests
pnpm --filter @coinzilla/utils test

# AST dependency-analysis tests and report-only repository source graph
pnpm run test:module-dependency-analysis
pnpm run report:module-graph

# Workspace test/coverage matrix consistency guard
pnpm run check:test-matrix

# Workspace test coverage
pnpm run test:coverage

# Package-scoped Entities coverage (90% lines / 85% branches / 85% functions)
pnpm --filter @coinzilla/entities run test:coverage

# Production dependency audit
pnpm audit --prod --audit-level high

# Harvester targeted and process-lock tests
pnpm --filter @coinzilla/harvester test:targeted
pnpm --filter @coinzilla/harvester exec node --test src/infrastructure/process-lock/acquire-harvester-process-lock.test.js
```

The package test commands and pull-request workflow remain deterministic, credential-free, and offline. The read-only TESTNET integration is opt-in through manual `workflow_dispatch` and must only be used when separately authorized.

## Failure triage

1. Open the failed run in the repository's **Actions** tab and select the failed job.
2. Read the first failing command and its output before changing code or workflow configuration.
3. Reproduce the relevant command locally when possible.
4. Fix the underlying issue rather than skipping, weakening, or masking the check.
5. Re-run the relevant tests and checks, then confirm the pull request's checks have completed successfully.

The coverage workflow emits command output in the Actions job log; it does not write a custom step summary. A failed coverage command still fails the job.

## Periodic governance maintenance

The monthly `Repository Governance Drift Review` workflow opens one issue per month and avoids duplicate issues on reruns. GitHub scheduled workflows run from the repository default branch (`main`), so the monthly schedule becomes active after this workflow reaches `main` through the normal release PR; manual dispatch is available once the workflow exists on the default branch. The review is evidence-driven and read-only: it records live ruleset/branch-protection settings, required status contexts, exact-head CI, action pinning and permissions, security/code-scanning setup, package test-matrix consistency, policy exceptions, and documentation freshness. The checklist and evidence requirements are in [Repository Governance Drift Review](engineering/REPOSITORY_GOVERNANCE_REVIEW.md). The workflow does not mutate GitHub settings or make security alerts blocking by itself.
