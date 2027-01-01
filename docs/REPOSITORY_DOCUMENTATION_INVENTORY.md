# Repository documentation inventory

**Purpose:** current navigation and cleanup register—not a historical checkpoint ledger.
**Last tree audit:** `develop` at `8bdbdfd502beba3cd1b96134649e130d7dc85da6` (2026-12-02); complete recursive Git tree (`truncated: false`).
**Tracked Markdown files:** 228 on `develop` at the audited commit.
**Path-policy classification:** 189 maintained, 36 historical, 3 GitHub templates (228 total), using `scripts/markdown-path-policy.js`.
**Policy:** [Documentation Governance](DOCUMENTATION_GOVERNANCE.md).

> The previous detailed inventory and dated recursive checkpoints are preserved in [REPOSITORY_DOCUMENTATION_INVENTORY_2026-11-26](archive/roadmap-history-2026-11-26.md#inventory). This page is the current entry point; counts must be refreshed from the recursive Git tree when the inventory is audited again.

## 2026-12-02 AI-context and dead-content follow-up

This follow-up reduces repeated instruction loading without changing domain behavior:

- Root `AGENTS.md` is now a short navigation/invariants page; detailed scenario, engineering, documentation and workflow rules remain in their canonical documents.
- The workflow introduction now points to progressive context loading and summarizes delivery once; the detailed branch, commit, synchronization, handoff and release procedures remain below it.
- Repeated repository-preflight boilerplate was removed from the Journal, Entities, Utils, Database, Notifiers and Brokers package instructions. The Event Bus instructions now follow the repository's GitHub Issue task-contract rule instead of contradicting it.
- Historical audit reports, task briefs, ADRs, incident evidence and dated roadmap archives were retained. Age or length alone is not a deletion criterion.

### Source-code disposition

The report-only entry-point-aware source graph introduced in Phase 3 and corrected in Phase 4 is the current discovery tool; the older `report:module-graph` remains a dependency/cycle report. Phase 4 removed only three files with direct evidence of obsolescence: one unreferenced SQLite migration re-export and one duplicate Harvester process-error helper plus its superseded test. The active logging helper retains the consolidated diagnostic tests. No trading, broker, order-submission, persistence or runtime execution behavior changed.

The final report still identifies 40 unreachable-module candidates and 77 unused named-export candidates. Every remaining candidate is explicitly recorded as `retain-unresolved` in the [Phase 4 source reachability disposition](engineering/source-reachability-disposition.json). Static absence is not deletion authorization; these items remain until their runtime, CLI, test, package, compatibility and domain-owner contracts are individually proven obsolete.

### Phase 2 entry-point coverage review — 2026-12-02

The complete recursive Git tree at the audited commit contains 1,954 tracked files, including 228 Markdown/MDX documents. Under `apps/`, `packages/` and `scripts/`, the tree contains 1,513 JavaScript files and 142 TypeScript files (these raw counts include tests and fixtures).

The current `pnpm run report:module-graph` implementation is not an unused-code proof:

- `scripts/repository-module-discovery.js` inventories only production `.js` files under `apps/`, `packages/` and `scripts/`; it intentionally excludes test, fixture, generated, mock, vendor and support directories.
- System UI production code is TypeScript; the 142 `.ts` files are outside this graph.
- `scripts/module-import-analysis.js` records static imports, re-exports, literal dynamic imports and literal CommonJS `require`, while `scripts/module-import-resolution.js` resolves only relative JavaScript paths.
- The graph reports modules, resolved relative edges and cycles. It does not compute reachability from application bootstraps, package `main`/`exports`, package scripts, workspace commands or CI workflows; it does not identify unused named exports or resolve computed dynamic imports and package/bare specifiers.
- Package manifests were reviewed for their declared public entry points and executable scripts. In particular, Harvester exposes many operational scripts that must be treated as entry points even when no source file imports them.

At the Phase 2 baseline no production module, export, script or dependency was classified as confirmed dead. Phases 3 and 4 subsequently added application/package/CLI/workflow entry points, TypeScript/Angular bootstrap tracing, workspace package imports, module-relative worker/config URLs, JSDoc type imports and public re-export propagation. Remaining static candidates are still advisory and must not be deleted without owner and consumer verification.

The 2026-12-02 counts above replace the prior 2026-11-26 checkpoint. They were recalculated from the complete recursive Git tree at the exact audited `develop` commit using the repository's current Markdown path-classification rules.

### Phase 3 entry-point-aware reachability analyzer — 2026-12-02

Implemented in [PR #2074](https://github.com/45s/coinzilla/pull/2074), the new `pnpm run report:source-reachability` command provides a deterministic, report-only source reachability and named-export candidate report.

- Entry points are derived from root/workspace package `main` and `exports`, Angular `angular.json` browser bootstraps, every root/package script declaration, and direct Node script commands in GitHub Actions workflows. Commands that cannot be mapped to one source file remain visible as command-only entry points.
- The source inventory covers production JavaScript and TypeScript/TSX under `apps/`, `packages/` and `scripts/`, excluding tests, fixtures, generated output, vendor and support folders.
- Static relative imports, re-exports, literal dynamic imports, literal CommonJS `require`, TypeScript imports, and workspace package imports are traced without executing application code. Phase 4 also resolves dotted extensionless TypeScript paths, local `new URL("./module.js", import.meta.url)` targets, JSDoc `import()` type references, and package re-export chains.
- Computed `import()`/`require()` and `import.meta.glob` are emitted as uncertainty. External dependencies and Node built-ins are outside the workspace source graph.
- Unreachable modules and named exports with no static named-import consumer are candidates only. Reflection, registries, computed loading, test-only consumers, and other runtime composition can invalidate static conclusions; manual verification remains mandatory.
- The report never deletes files, edits package manifests, or blocks CI. It is a discovery aid, not proof that any candidate is safe to remove. Test files and scenario suites are scanned as named-export consumers but are not production roots.

The existing `pnpm run report:module-graph` remains the narrower JavaScript relative-import/cycle baseline. The new report complements it rather than silently changing its existing output contract.

### Phase 5 workspace dependency, script and configuration audit — 2026-12-02

The Phase 5 inventory is recorded in [Workspace artifact audit](engineering/WORKSPACE_ARTIFACT_AUDIT_2026-12-02.md) for [issue #2081](https://github.com/45s/coinzilla/issues/2081).

- Rechecked all 11 root/workspace package manifests on `develop` after Phase 4 merged: 32 direct dependencies (16 workspace edges and 16 external dependencies) and 95 declared package scripts.
- Every literal local JavaScript target found in package scripts resolves to a tracked file. The Harvester targeted-test list contains 204 unique paths, all present in the tree; its runner is exercised by the targeted-tests workflow.
- System UI Angular build metadata and Harvester targeted-test configuration are active inputs. Existing workspace dependency-policy and dependency-audit workflows remain in place.
- No dependency, script, configuration or asset was proven obsolete, so none was removed. Uncertain external/operator entry points remain retained; this is not a claim that static inspection proves every possible external invocation.

### Phase 7 source candidate ownership review — 2026-12-02

The initial Phase 7 review is recorded in [Source reachability Phase 7 review](engineering/SOURCE_REACHABILITY_PHASE7_REVIEW_2026-12-02.md).

- Reviewed the Aggressive strategy, trading-session history/persistence, market-readiness error and shutdown lifecycle compatibility candidate groups.
- Retained all reviewed production candidates: each is safety-sensitive, documented/tested, or lacks complete current-branch consumer and deprecation evidence.
- No production implementation or tests changed. The remaining 35 module candidates and 77 named-export candidates remain unresolved pending further owner-by-owner review.

### Phase 6 test-fixture ownership audit — 2026-12-02

The Phase 6 audit is recorded in [Test-fixture ownership audit](engineering/TEST_FIXTURE_OWNERSHIP_AUDIT_2026-12-02.md) for [issue #2084](https://github.com/45s/coinzilla/issues/2084).

- Audited the five test-only candidates retained from Phase 4 and verified their consumers: three scenario-runner worker processes, Harvester trading-history backup support, and Brokers Bitunix Futures mutation fixtures.
- All five are active test support, not dead code. Relocated them out of production `src` trees into the owning test-support areas; preserved all tests/assertions and updated only test imports/worker paths.
- The worker fixtures remain under the existing `test/scenarios/shared` worker allowlist. No worker allowlist, isolation policy, production implementation, package export or runtime behavior changed.
- Updated the five Phase 4 candidate dispositions with new paths and consumer evidence. The other 35 module candidates and 77 export candidates remain unresolved.

## Canonical sources by information type

| Information | Single source of truth |
| --- | --- |
| Repository overview and setup | Root [README](../README.md) |
| Agent instructions | Root [AGENTS.md](../AGENTS.md), with scoped instructions only where needed |
| Engineering requirements | [ENGINEERING_STANDARDS.md](../ENGINEERING_STANDARDS.md) and linked canonical standards |
| Agent branch/PR/handoff workflow | [AI_AGENT_WORKFLOW.md](../AI_AGENT_WORKFLOW.md) |
| Cross-workspace active priorities | Root [ROADMAP.md](../ROADMAP.md) |
| App/package active priorities | Owning app/package `ROADMAP.md` |
| Runtime/domain behavior | Accepted domain specification and tests |
| Architecture decisions | Accepted ADR in the owning architecture directory |
| Work status and task details | GitHub Issue / PR |
| Audit/session facts | Dated audit report and its evidence artifacts; historical, not behavior authority |

## Cleanup scope and disposition

The 2026-11-26 cleanup reduced active roadmap/status pages to concise owner, priority, and canonical-reference indexes. The consolidated archive preserves the prior contents of the pages shortened in this pass:

- [Root roadmap](../ROADMAP.md): cross-workspace priorities and ownership links.
- [Harvester roadmap](../apps/harvester/ROADMAP.md): current safety/correctness priorities.
- [System UI](../apps/system-ui/ROADMAP.md), [Database](../packages/db/ROADMAP.md), [Entities](../packages/entities/ROADMAP.md), and [Notifiers](../packages/notifiers/ROADMAP.md): active owner/status indexes.
- [Brokers](../packages/brokers/ROADMAP.md), [Event Bus](../packages/event-bus/ROADMAP.md), [Journal](../packages/journal/ROADMAP.md), and [Utils](../packages/utils/ROADMAP.md): active priorities and canonical contracts.
- [Harvester Journal integration](../apps/harvester/docs/archive/plans/journal-integration-roadmap.md): active Step 8 closeout index. [Strategy-extensibility audit](../apps/harvester/docs/archive/plans/strategy-extensibility-audit-roadmap.md): historical pointer; its full discussion is archived. [Trading history](../apps/harvester/docs/persistence/trading-history-roadmap.md): retained canonical phased plan; only tracking/status references were corrected.
- [This inventory](REPOSITORY_DOCUMENTATION_INVENTORY.md): current canonical map and tree-specific count.
- The 2026-11-26 Harvester reliability baseline is retained as dated audit evidence and linked from the Harvester docs index; current priorities remain in the concise Harvester roadmap and issue #1639.

The complete prior roadmap contents and inventory checkpoint are preserved in the dated archive linked above. No application/package runtime source, domain specification, ADR, or audit evidence was deleted or rewritten. The Markdown path-policy tooling and its regression test were updated to classify this dated roadmap-history bundle as historical documentation.

The follow-up content review corrected stale Harvester architecture-index descriptions that still presented the completed strategy-extensibility work as an active S-3 roadmap, corrected the Harvester scenario-catalog index description, and made the superseded Domain First delivery plan's historical status consistent throughout. The strategy discussion remains discoverable through its short historical pointer and consolidated archive. The Harvester documentation inventory is now explicitly labeled as a frozen 2026-11-18 checkpoint, and the Legacy Position Reducer roadmap indexes describe the completed LPR-1–LPR-5 implementation plus the remaining scenario, terminal-SELL/STOP and operator-resolution gates instead of an obsolete six-phase implementation plan. Current Markdown path-policy counts are centralized in this inventory; the governance and style standards now link here instead of embedding moving repository counts. The Database architecture index was also aligned with the concise active-priority roadmap rather than describing removed implementation phases.

## Next audit tasks

1. Review covered 17 roadmap/planning documents (excluding archived audit/history files): 11 were reduced to concise owner/status indexes, five specialized plans were retained while their work remains active, and the completed strategy-extensibility discussion was converted to a historical pointer. Retain the five specialized plans while their work remains active: [Scenario Runner](../apps/system-ui/docs/features/scenario-runner/RUNNER_ROADMAP.md), [Bitunix Spot](../packages/brokers/docs/ROADMAP.md), [legacy position reducer implementation](../apps/harvester/docs/archive/plans/legacy-position-reducer-implementation-roadmap.md), [trading history](../apps/harvester/docs/persistence/trading-history-roadmap.md), and [indicators](../packages/indicators/ROADMAP.md). These are scoped implementation plans, not duplicate package-wide roadmaps. The completed strategy-extensibility discussion is now a short historical pointer; its full text is in the [consolidated archive](archive/roadmap-history-2026-11-26.md#strategy-extensibility-architecture-discussion).
2. Reviewed root and scoped `AGENTS.md` files. Retained domain ownership, architecture and safety constraints; removed redundant repository-wide Preflight, branch/PR lifecycle and remote-execution rules from System UI/Harvester instructions, which now defer to the root canonical workflow. Other scoped instructions remain where they express genuine domain-specific requirements. Do not remove domain safety text merely to reduce length.
3. Large audit/session/history documents remain evidence-bearing records. Retain source commit, limitations, and unique evidence; consolidate only demonstrably duplicated summaries after checking inbound references. The repository-engineering audit brief and audit report have different purposes and are not interchangeable.
4. Check inbound links before any later file deletion or rename; update the inventory only after the tree and link checks pass.
5. Refresh the Markdown count from a recursive tree at the commit being audited. Do not reuse prior checkpoint counts as current.

## Disposition rule

- **Keep** canonical current guidance, accepted decisions, specifications, and unique evidence.
- **Consolidate** duplicate summaries and repeated rules into one owned document.
- **Archive** completed plans and historical snapshots when provenance or evidence is useful.
- **Delete** only when the content is redundant, superseded, has no unique evidence, and all inbound references have been checked.

## Package roadmap consolidation — 2026-11-26

The second cleanup pass reduced four high-volume package roadmaps to active priority indexes and preserved their complete prior contents in the consolidated dated archive:

- [Brokers roadmap history](archive/roadmap-history-2026-11-26.md#brokers-roadmap) — prior 250 KB roadmap.
- [Journal roadmap history](archive/roadmap-history-2026-11-26.md#journal-roadmap) — prior 48 KB roadmap.
- [Event Bus roadmap history](archive/roadmap-history-2026-11-26.md#event-bus-roadmap) — prior 27 KB roadmap.
- [Utils roadmap history](archive/roadmap-history-2026-11-26.md#utils-roadmap) — prior 21 KB roadmap.

No package source, public API, tests, README, domain specification, or ADR was changed. Active pages now point to canonical API/readme/source and issues; detailed delivery evidence remains in the archive. It is provenance, not current instructions or status authority.

## Roadmap consolidation — 2026-11-26

Additional active roadmap pages were reduced to concise owner/status/next-action indexes; full prior contents were preserved in the consolidated archive:

- [System UI roadmap history](archive/roadmap-history-2026-11-26.md#dashboard-roadmap) — feature-specific Scenario Runner decisions remain in its dedicated roadmap.
- [Database roadmap history](archive/roadmap-history-2026-11-26.md#database-roadmap) — completed infrastructure delivery and provider-neutral contract notes.
- [Entities roadmap history](archive/roadmap-history-2026-11-26.md#entities-roadmap) — detailed FR contract execution notes.
- [Notifiers roadmap history](archive/roadmap-history-2026-11-26.md#notifiers-roadmap) — completed phases and validation records.
- [Harvester Journal integration history](archive/roadmap-history-2026-11-26.md#harvester-journal-integration) — staged PR-by-PR integration evidence; Step 8 closeout remains open.

The active pages now point to canonical READMEs, contracts, tests, issues, or feature roadmaps instead of repeating completed phase histories. The consolidated archive preserves provenance but is not current task-status authority. The original 214-file `develop` base had 178 maintained, 33 historical, and 3 GitHub templates. Current `develop` at `fcfc11107ea077f96ee4af635ed66db8e01a4ea8` has 215 files (178 maintained, 34 historical, 3 templates), including the new dated Harvester reliability report. The synchronized cleanup PR tree has 216 files (178 maintained, 35 historical, 3 templates); the consolidated roadmap archive is the one additional historical file.

### Phase 4 verified source cleanup and candidate dispositions — 2026-12-02

Implemented in [PR #2078](https://github.com/45s/coinzilla/pull/2078), tracked by [issue #2077](https://github.com/45s/coinzilla/issues/2077). The report was generated from commit `3ac0fb767a585b9fde02e70ad71865c182dbb094` against `develop` base `8bdbdfd502beba3cd1b96134649e130d7dc85da6`.

- Production source modules: 785; test consumers analyzed: 861; declared entry points: 308.
- Reachable modules: 745; unreachable-module candidates: 40; unused named-export candidates: 77.
- Dynamic-loading uncertainties: 2; resolved source edges: 1,733.
- Removed: `packages/db/src/sqlite-migrations.js` (unreferenced, non-exported compatibility re-export); `apps/harvester/src/infrastructure/process/describe-process-error.js` and its test (duplicate, production-unreferenced helper; tests consolidated into the active logging helper).
- Updated the Harvester critical-behavior path inventory to protect the two actual process-safety modules rather than treating the entire directory as critical.
- Added regression tests for dotted TypeScript import paths, module-relative worker/config URLs, JSDoc type imports, package re-exported APIs, and CLI entrypoint exports.
- All 40 remaining module candidates and all 77 remaining named-export candidates are recorded individually with a `retain-unresolved` disposition and review rationale in [source-reachability-disposition.json](engineering/source-reachability-disposition.json). No candidate was removed solely because the static report could not find a consumer.

The report remains advisory and non-blocking. The final PR restores the normal concise report command; verbose output was used only to capture this disposition inventory.
