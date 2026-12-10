# Harvester documentation inventory

- Status: Frozen historical inventory; 42-file baseline dispositions complete; all 4 initial REVIEW candidates have verified KEEP/SUPERSEDE dispositions; 46 post-baseline additions are recorded through the 2026-11-18 checkpoint; no REVIEW candidates remained at that checkpoint
- Type: Documentation inventory
- Owner: Harvester
- Inventory baseline: `develop` at `cea27e580f9f9bf3d7fa109b9e6353f68aef9ff2`
- Latest verified checkpoint: `develop` at `0f827ba7551be61a1be58f8dced191fb0a090870`; 94 Harvester Markdown/MDX paths (six additions, one removal since the 89-path checkpoint)
- Inventory date: 2026-11-09 (baseline); latest verification: 2026-11-18
- Tracking: [#795](https://github.com/45s/coinzilla/issues/795)
- Policy: [Documentation Governance](../../../../docs/DOCUMENTATION_GOVERNANCE.md)

## Scope and method

The GitHub recursive Git tree endpoint returned a complete tree (`truncated: false`) for the baseline commit. This inventory includes every tracked Markdown file under `apps/harvester/` at that baseline: **42 files**. File sizes are bytes from the Git tree.

Each document was fetched for a first-pass title, heading, date, link and purpose review. The file list and byte sizes remain the original recursive-tree baseline; content dispositions are updated as review progresses. **KEEP does not mean every statement is currently verified**; it means preserve the file at its current path and maintain its stated authority. REVIEW means no move, merge, split or archive is authorized until the stated questions and inbound references are resolved.

## Disposition rules

- **KEEP** — preserve current location and content for now; maintain its index and authority boundaries.
- **SUPERSEDE** — retain the prior document and its provenance, but clearly identify the successor and stop treating the old plan/guidance as current.
- **REVIEW** — investigate content, status and references before deciding whether to keep, merge, split, supersede or archive.
- No file is deleted or moved by this inventory.
- Historical reports, exchange exports, logs, evidence and completed AI task briefs are preserved.

## File-by-file inventory

| Path | Size (bytes) | Category | Current disposition | Rationale / next review |
| --- | ---: | --- | --- | --- |
| `apps/harvester/AGENTS.md` | 6404 | Governance | **KEEP** | Mandatory domain instructions; link to root governance and local index. |
| `apps/harvester/AUDIT.md` | 121678 | Historical evidence | **MOVE** | Primary Conservative audit record; moved to `apps/harvester/docs/audits/reports/AUDIT.md` in PR #951; preserve baseline, findings and provenance. |
| `apps/harvester/AUDIT_DOGE_TRADES_2026-11-06.md` | 10187 | Historical evidence | **MOVE** | Exchange trade export snapshot; moved to `apps/harvester/docs/audits/evidence/AUDIT_DOGE_TRADES_2026-11-06.md` in PR #951; preserve raw rows and source references. |
| `apps/harvester/AUDIT_EXECUTION_HISTORY.md` | 48396 | Historical evidence | **MOVE** | Detailed order/fill chronology; moved to `apps/harvester/docs/audits/reports/AUDIT_EXECUTION_HISTORY.md` in PR #951; remains distinct from findings register and audit narrative. |
| `apps/harvester/AUDIT_FINDINGS.md` | 129985 | Historical evidence | **MOVE** | Findings register with individual evidence status; moved to `apps/harvester/docs/audits/reports/AUDIT_FINDINGS.md` in PR #951; do not merge by filename similarity. |
| `apps/harvester/AUDIT_LOG_EVIDENCE_2026-11-06.md` | 9832 | Historical evidence | **MOVE** | moved to `apps/harvester/docs/audits/evidence/AUDIT_LOG_EVIDENCE_2026-11-06.md` in PR #951; integrity and log evidence addendum. |
| `apps/harvester/AUDIT_SESSION_2026-11-08.md` | 65234 | Historical evidence | **MOVE** | moved to `apps/harvester/docs/audits/sessions/AUDIT_SESSION_2026-11-08.md` in PR #951; reconnect incident/session audit snapshot. |
| `apps/harvester/AUDIT_SESSION_2026-11-08_16-33-33.md` | 32983 | Historical evidence | **MOVE** | moved to `apps/harvester/docs/audits/sessions/AUDIT_SESSION_2026-11-08_16-33-33.md` in PR #951; distinct afternoon session snapshot, not a duplicate of the earlier 2026-11-08 report. |
| `apps/harvester/AUDIT_SESSION_2026-11-09_11-33-00.md` | 25236 | Historical evidence | **MOVE** | moved to `apps/harvester/docs/audits/sessions/AUDIT_SESSION_2026-11-09_11-33-00.md` in PR #951; recovery forensic session; original filename/timezone note retained. |
| `apps/harvester/AUDIT_ZRO_TRADES_2026-11-06.md` | 9500 | Historical evidence | **MOVE** | Exchange trade export snapshot; moved to `apps/harvester/docs/audits/evidence/AUDIT_ZRO_TRADES_2026-11-06.md` in PR #951; preserve raw rows and source references. |
| `apps/harvester/README.md` | 56063 | Entry point | **SPLIT** | Reworked into a 14 KB navigation/setup entry point; detailed procedures link to canonical architecture, Journal, logging and TESTNET guides; historical 2026-11-04 README notes preserved in `docs/audits/README_HISTORY.md`. PR #836 historically enabled only ZROFDUSD; the current default pairs are LINKFDUSD and ZROFDUSD; the illustrative ZROUSDT example is explicitly distinguished from live config and the runbook hold; the interactive menu and its read-only audit/destructive action boundaries are linked to their canonical guides. |
| `apps/harvester/ROADMAP.md` | 274026 | Roadmap | **SPLIT** | Historical sections moved to `apps/harvester/docs/audits/ROADMAP_HISTORY.md`; 157 original headings remain as compatibility anchors. Active roadmap reduced from 273,540 to 101,170 characters. Current TESTNET blockers now include the PR #836 pair-scope mismatch; the earlier pair statement is explicitly historical. Further concision review remains. |
| `apps/harvester/docs/AUDIT_WORKING_RULES.md` | 653 | Agent/audit guidance | **KEEP** | Short pointer to repository-wide workflow; do not duplicate global policy. |
| `apps/harvester/docs/CONSERVATIVE_SESSION_AUDIT.md` | 5197 | Audit procedure | **KEEP** | Date-independent session audit checklist; strategy authority remains the canonical domain specification. |
| `apps/harvester/docs/DDD_CLEAN_ARCHITECTURE_AUDIT.md` | 46513 | Historical architecture audit | **KEEP** | Historical architecture assessment, not current architecture authority. |
| `apps/harvester/docs/DOMAIN_FIRST_DELIVERY_PLAN.md` | 3760 | Historical delivery plan | **SUPERSEDE** | Retained at its original path with an explicit 2026-11-09 superseded notice; current priorities are in `apps/harvester/ROADMAP.md` and Conservative rules remain solely in the canonical domain specification. Known inbound navigation link updated; historical checklist retained, not a current gate. |
| `apps/harvester/docs/INCIDENT_AUDIT_PLAYBOOK.md` | 13976 | Audit procedure | **KEEP** | Reusable incident evidence workflow; retain as the audit process guide. |
| `apps/harvester/docs/JOURNAL_EVIDENCE_CONTRACT.md` | 6889 | Contract | **KEEP** | Harvester-owned Journal evidence contract; verify against current event DTOs when changed. |
| `apps/harvester/docs/JOURNAL_INTEGRATION_ROADMAP.md` | 29252 | Detailed implementation plan | **KEEP** | Retains unique staged integration acceptance criteria and the still-open Step 8 closeout. Step 1–4 milestone/status text was reconciled with merged PRs #453, #455, #456 and #458; current runtime authority links to Journal Operations and Trading First. |
| `apps/harvester/docs/JOURNAL_OPERATIONS.md` | 36399 | Operations | **KEEP** | Source-verified Journal operations, per-process session-directory layout, cumulative diagnostic locations, legacy history reading, and separate process/writer locks. |
| `apps/harvester/docs/LOGGING.md` | 10688 | Operations | **KEEP** | Source-verified cumulative and per-process log destinations, session identity, append/exclusive-create behavior, and terminal capture. |
| `apps/harvester/docs/README.md` | 2332 | Index | **KEEP** | Harvester documentation entry point; runbook link now surfaces the CLOSED / PAUSED pair-scope mismatch and directs readers to reconcile before any future session. |
| `apps/harvester/docs/TESTNET_VALIDATION_RUNBOOK.md` | 30942 | Safety runbook | **KEEP** | Controlled TESTNET procedure; preserves the prior DOGEUSDT/ZROUSDT plan as historical evidence, records PR #836's ZROFDUSD-only config, and blocks execution until scope is reconciled; strict authorization and regional pause remain. |
| `apps/harvester/docs/TRADING_FIRST.md` | 33635 | Agent/product priority | **KEEP** | Canonical Harvester trading priority and exchange-safety entry point. |
| `apps/harvester/docs/architecture.md` | 54830 | Architecture | **KEEP** | Current application architecture; inspect embedded historical sections before any split. |
| `apps/harvester/docs/architecture/BROKER_HARVESTER_TRADING_FLOW.md` | 9306 | Architecture diagram | **KEEP** | Visual broker/Harvester flow; complementary to the text version. |
| `apps/harvester/docs/architecture/BROKER_HARVESTER_TRADING_FLOW_TEXT.md` | 7241 | Architecture diagram text | **KEEP** | Text alternative to the visual flow; do not assume duplicate without user/readability rationale. |
| `apps/harvester/docs/audits/INVESTIGATION_TEMPLATE.md` | 1102 | Template | **KEEP** | Reusable investigation template. |
| `apps/harvester/docs/audits/README.md` | 1005 | Index | **KEEP** | Historical audit/evidence index; include every application-level snapshot. |
| `apps/harvester/docs/domain/ACCOUNTING_INVARIANTS.md` | 9482 | Domain verification | **KEEP** | Accounting verification matrix; current verification status must remain explicit. |
| `apps/harvester/docs/domain/CONSERVATIVE_BEHAVIOR_BASELINE.md` | 1010 | Superseded pointer | **KEEP** | Already explicitly superseded and points to canonical spec; retain for inbound-link compatibility. |
| `apps/harvester/docs/domain/CONSERVATIVE_DOMAIN_SPECIFICATION.md` | 23090 | Canonical domain specification | **KEEP** | Sole authoritative Conservative behavior contract; minimum-profit denomination is quote-asset units, including the current ZROFDUSD/FDUSD configuration. |
| `apps/harvester/docs/domain/DOMAIN_GLOSSARY.md` | 6964 | Domain reference | **KEEP** | Domain vocabulary and responsibility boundaries. |
| `apps/harvester/docs/domain/portfolio.md` | 14533 | Domain reference | **KEEP** | Portfolio concepts and invariants; ensure it does not redefine strategy behavior. |
| `apps/harvester/docs/incidents/2026-11-05-user-data-stream-recovery.md` | 8105 | Incident record | **KEEP** | Dated incident record with source issue and evidence. |
| `apps/harvester/docs/infrastructure/broker-port-and-adapter.md` | 11802 | Infrastructure contract | **KEEP** | Harvester-owned broker port/adapter boundary. |
| `apps/harvester/docs/plans/DOCUMENTATION_MIGRATION.md` | 8818 | Migration plan | **KEEP** | Active phased documentation migration plan tracked by #795. |
| `apps/harvester/docs/tasks/AI_TASK_JOURNAL_INTEGRATION.md` | 4738 | Historical AI task brief | **KEEP** | Completed task handoff/history; not current agent policy or active task status. |
| `apps/harvester/docs/tasks/AI_TASK_TESTNET_INCIDENT_FOLLOWUP.md` | 16548 | Historical AI task brief | **KEEP** | Explicitly historical; old assertions defer to canonical domain specification. |
| `apps/harvester/docs/tasks/AI_TASK_USER_DATA_STREAM_RECOVERY.md` | 9681 | Historical AI task brief | **KEEP** | Implementation task history linked to #626/PR #627; not current agent policy. |
| `apps/harvester/docs/testnet-order-tools.md` | 16286 | Operational tool guide | **KEEP** | Current standalone TESTNET command procedures and destructive authorization boundaries are checked against package scripts; PR #808 corrected the history argument example. Current ownership diagnostics are aligned with `create-user-data-event-handler.js` and `OrderRegistry`; dated `666845`/client-ID investigation snapshots now point to `ROADMAP_HISTORY.md` rather than posing as current instructions. The ZROUSDT market-sell helper and ZROUSDT/DOGEUSDT history defaults are explicitly labeled legacy and not authorized by the paused runbook; the interactive menu is documented as a wrapper for order tools plus the exchange-read-only account audit and local Journal audit; the account-wide cancel is explicitly marked as proceeding without interactive confirmation. Inbound links from `apps/harvester/README.md` and `docs/README.md` are preserved. |
| `apps/harvester/docs/trading-strategies.md` | 20794 | Strategy overview | **KEEP** | Conservative section delegates all behavior to the canonical domain specification; Aggressive is explicitly exploratory/disabled. Current implementation status now reflects merged PR #653, closed audit #645 and paused/unverified TESTNET acceptance. |

## Post-baseline additions — current 61-file checkpoint after PR #1013

The 42-file table above remains a frozen baseline. A complete recursive Git tree comparison at `dcb0b64ece84ea2f3a41f5a110e559a01797ac6d` (`truncated: false`) found **57 tracked Harvester Markdown/MDX files**: 15 additions relative to the 42-file baseline. The source-verified `develop` tree at `515324a6b1cb872b99593bdf448d1914b005bfcb` contained **58**: the 2026-11-10 process-restart audit report was the sixteenth post-baseline addition. Merged PR #1003 added the accepted recovery ADR as the seventeenth addition; the `develop` tree at `bbd80b93cc0b8ab09172119c0d2d87617257a159` contained **59**. PR #1013 added `exchange-trading-constraints.md` and `volatility-protection.md`, bringing the historical `develop` tree at `b5fc236987833da4374258da876b412be3c48759` to 61 tracked Harvester Markdown/MDX files (19 additions relative to the frozen baseline). The current complete `develop` tree at `7590d332a307c7ef7bea37f0ba8721b399bd96e8` contains **81 tracked Harvester Markdown/MDX files** (39 additions relative to the frozen 42-file baseline); 20 paths added since the 61-file checkpoint are listed below. PR #951 added three audit-category indexes and relocated nine historical records without changing the total file count for those records; PRs #964 and #968 updated living roadmap, operations and domain-accounting guidance without adding or removing Markdown/MDX paths. PR #1021 updates existing documentation only and adds no Markdown/MDX paths. Additions are recorded separately so the original baseline byte sizes and paths remain intact.

| Added path | Purpose | Disposition |
| --- | --- | --- |
| `apps/harvester/docs/architecture/README.md` | Local index for Harvester architecture documentation. | **KEEP** |
| `apps/harvester/docs/architecture/decisions/0001-application-owned-recovery-facts.md` | Accepted application-owned durable-fact contract for process-restart recovery; design only, runtime replay remains disabled (merged PR #1003). | **KEEP** |
| `apps/harvester/docs/audits/reports/2026-11-10_18-44-49_restart-recovery-audit.md` | Source-based process-restart recovery findings, safety blockers and sequenced implementation gates; no runtime changes. | **KEEP** |
| `apps/harvester/docs/audits/README_HISTORY.md` | Preserved historical README material and navigation. | **KEEP** |
| `apps/harvester/docs/audits/ROADMAP_HISTORY.md` | Preserved historical roadmap material, provenance and compatibility anchors. | **KEEP** |
| `apps/harvester/docs/domain/README.md` | Local index for Harvester domain documentation. | **KEEP** |
| `apps/harvester/docs/domain/DOMAIN_TEST_INVENTORY.md` | Source-driven behavior-to-test map, regression evidence and prioritized domain test-quality improvements (added in PR #917). | **KEEP** |
| `apps/harvester/docs/error-vocabulary.md` | Maintained source-verified error vocabulary and recovery classifications. | **KEEP** |
| `apps/harvester/docs/exchange-trading-constraints.md` | Canonical exchange-neutral trading-constraint contract and Binance fail-closed mapping (PR #1013). | **KEEP** |
| `apps/harvester/docs/volatility-protection.md` | Per-market protection contract, candle data requirements, recovery-SELL exception and implementation roadmap; data collection is merged in PR #1037 and runtime protection in PR #1041. Historical threshold calibration remains open. | **KEEP** |
| `apps/harvester/docs/incidents/README.md` | Local index for Harvester incident records. | **KEEP** |
| `apps/harvester/docs/infrastructure/README.md` | Local index for Harvester infrastructure documentation. | **KEEP** |
| `apps/harvester/docs/operations/README.md` | Local index for Harvester operating procedures and runbooks. | **KEEP** |
| `apps/harvester/docs/plans/HARVESTER_DOCUMENTATION_INVENTORY.md` | This file; detailed Harvester documentation inventory and disposition record. | **KEEP** |
| `apps/harvester/docs/plans/README.md` | Local index for Harvester plans and migration tracking. | **KEEP** |
| `apps/harvester/docs/tasks/README.md` | Local index for Harvester task records and historical handoffs. | **KEEP** |
| `apps/harvester/docs/audits/reports/README.md` | Index for historical audit narratives, findings and execution chronology (PR #951). | **KEEP** |
| `apps/harvester/docs/audits/sessions/README.md` | Index for distinct historical session audits (PR #951). | **KEEP** |
| `apps/harvester/docs/audits/evidence/README.md` | Index for read-only exchange exports and log-integrity evidence (PR #951). | **KEEP** |

## Source-verified documentation updates — PR #1021

PR #1021 updates existing Harvester README, roadmap, Volatility Protection, architecture flow and BrokerPort/adapter guidance to match the implemented candle-history service, freshness handling, gap backfill and shutdown-drain guarantees. It adds no Markdown/MDX paths. Candle measurement collection is implemented; the high-volatility trading policy, central order gate and owned-BUY cancellation remain separate unimplemented work.

## Historical recursive additions — develop checkpoint 0a51d603

The complete recursive tree at `7590d332a307c7ef7bea37f0ba8721b399bd96e8` contains 81 Harvester Markdown/MDX files; the historical changed-path comparison through `develop` `0a51d6034a6ff6473d9a9005b74744fd048c9135` confirms that 81-file path set. The following 20 Harvester paths were added since the prior 61-file checkpoint; no Harvester Markdown/MDX paths were removed:

| Added path | Purpose |
| --- | --- |
| `apps/harvester/docs/SHUTDOWN_LOGGING_REDESIGN.md` | Accepted shutdown phase logging design and implementation contract. |
| `apps/harvester/docs/architecture/OPERATOR_CONTROL_DESIGN.md` | Current transport-independent operator-control architecture and Command Center contract. |
| `apps/harvester/docs/architecture/decisions/0002-transport-independent-operator-control.md` | Accepted operator-control ownership and market-pause decision. |
| `apps/harvester/docs/architecture/decisions/0003-process-lifetime-operator-pause.md` | Accepted process-lifetime pause boundary. |
| `apps/harvester/docs/architecture/decisions/0004-startup-open-orders-are-external.md` | Accepted startup open-order ownership decision. |
| `apps/harvester/docs/audits/reports/2026-11-13_source-domain-correctness-audit.md` | Dated source/domain correctness audit. |
| `apps/harvester/docs/audits/reports/2026-11-15_f055-shutdown-recovery.md` | Dated shutdown recovery finding. |
| `apps/harvester/docs/audits/sessions/AUDIT_SESSION_2026-11-12_19-27-13Z.md` | Preserved session audit. |
| `apps/harvester/docs/audits/sessions/AUDIT_SESSION_2026-11-12_19-27-13Z_ORDER_FILL_LEDGER.md` | Matching session order/fill ledger. |
| `apps/harvester/docs/audits/sessions/AUDIT_SESSION_2026-11-13_15-50-59Z.md` | Preserved session audit. |
| `apps/harvester/docs/audits/sessions/AUDIT_SESSION_2026-11-13_15-50-59Z_ORDER_FILL_LEDGER.md` | Matching session order/fill ledger. |
| `apps/harvester/docs/audits/sessions/AUDIT_SESSION_2026-11-14_23-41-12Z.md` | Preserved session audit. |
| `apps/harvester/docs/domain/legacy-position-reducer-domain-specification.md` | Proposed Legacy Position Reducer domain specification. |
| `apps/harvester/docs/domain/legacy-position-reducer-implementation-roadmap.md` | Proposed Legacy Position Reducer implementation roadmap. |
| `apps/harvester/docs/operations/submission-deferrals.md` | Order-submission deferral operations guide. |
| `apps/harvester/docs/operations/telegram-command-center.md` | Telegram Command Center runbook. |
| `apps/harvester/docs/operator-control/README.md` | Operator-control capability index. |
| `apps/harvester/docs/plans/STARTUP_EXTERNAL_ORDER_BOUNDARY.md` | Startup order ownership design/implementation record. |
| `apps/harvester/docs/plans/WORKFLOW_PIPELINE_MIGRATION.md` | Workflow-pipeline migration plan. |
| `apps/harvester/docs/recovery/README.md` | Recovery documentation index. |

## Historical recursive additions — develop checkpoint 37aa07ec

The complete recursive tree at `37aa07ec4c6421bd6c8b10084d734dc4ad9ed47c` contains **85 Harvester Markdown/MDX paths**. Four paths were added since the historical 81-file checkpoint at `0a51d6034a6ff6473d9a9005b74744fd048c9135`; no Harvester Markdown/MDX paths were removed:

| Added path | Purpose |
| --- | --- |
| `apps/harvester/docs/architecture/decisions/0005-emergency-buy-pause.md` | Accepted emergency BUY pause and owned-order cancellation decision (merged PR #1267). |
| `apps/harvester/docs/audits/sessions/AUDIT_SESSION_2026-11-17_08-48-56Z.md` | Preserved 2026-11-17 session audit evidence. |
| `apps/harvester/docs/infrastructure/provider-instance-registry.md` | Provider identity/registry architecture and lifecycle contract (merged PR #1383). |
| `apps/harvester/docs/persistence/README.md` | Harvester-owned persistence architecture and database integration boundary. |

## Last complete recursive inventory checkpoint — develop commit 007f631a

The complete recursive tree at `007f631a3db04b1a2d1ca3d21bb9af65123bd014` contained **86 Harvester Markdown/MDX paths**: one path was added since the 85-file checkpoint at `37aa07ec4c6421bd6c8b10084d734dc4ad9ed47c`; no paths were removed through this checkpoint. Later `develop` changes have not yet been included in a new complete recursive path count.

| Added path | Purpose |
| --- | --- |
| `apps/harvester/docs/domain/LEGACY_POSITION_REDUCER_POLICY_BLOCKERS.md` | Dated source/test audit of Conservative behavior, Legacy Position Reducer policy implementation, owner decisions and remaining fail-closed LPR-4/LPR-5 boundaries. |

## Content-based findings

1. The Conservative audit, findings register, execution history and trade/log/session records are distinct evidence artifacts with different roles. PR #951 moved them into reports, sessions and evidence archives; similar topic or filename does not establish duplication.
2. `AUDIT_SESSION_2026-11-08.md` and `AUDIT_SESSION_2026-11-08_16-33-33.md` describe distinct sessions/time windows and must not be merged by date alone.
3. `CONSERVATIVE_BEHAVIOR_BASELINE.md` already declares itself superseded and points to the canonical domain specification. Preserve it for inbound-link compatibility.
4. `CONSERVATIVE_SESSION_AUDIT.md` is a reusable checklist, while `INCIDENT_AUDIT_PLAYBOOK.md` is a broader incident workflow; they serve different purposes.
5. The two broker/Harvester flow documents are visual and text alternatives, not automatically redundant.
6. Three `AI_TASK_*.md` files are task briefs/handoff history, not current agent policy. Their historical task context should remain discoverable but must not be treated as active instructions.
7. The baseline sizes of `ROADMAP.md`, `README.md`, and `architecture.md` identify the largest living documents for separate content review. The large historical audit records are now grouped under `docs/audits/`; size alone is not grounds for splitting or rewriting evidence.
8. `DOMAIN_FIRST_DELIVERY_PLAN.md` is superseded as a task tracker but retained at its original path; `trading-strategies.md` is a non-authoritative strategy overview whose Conservative content points to the canonical specification and whose Aggressive material remains exploratory.
9. `JOURNAL_INTEGRATION_ROADMAP.md` remains a useful active implementation plan because Step 8 is still open; its original Step 1–4 status notes were stale and have been reconciled with merged PRs and current operational documentation.
10. `testnet-order-tools.md` remains the canonical TESTNET operator guide. Historical ownership findings are preserved in `ROADMAP_HISTORY.md`; current diagnostics now document the source-confirmed `OWNERSHIP_INTEGRITY` fields and broker-order-ID-first registry behavior. No further split is justified because command procedures and current troubleshooting form one operational subject.
11. The TESTNET order-history example was corrected in [PR #808](https://github.com/45s/coinzilla/pull/808); the runbook's account-wide cancellation and ZRO-sale authorization boundaries were checked against current scripts.
12. PR #964 updated the living roadmap, Journal Operations and Trading First guidance for authoritative recovery of ambiguous order identity and shutdown ownership. The `UNKNOWN → OPEN` transition requires a matching owned client order ID and assigned broker order ID; duplicates are idempotent, conflicts remain rejected, and uncertain placement is never retried. Startup status uses validated `TRADING_MODE`, not `NODE_ENV`.
13. PR #968 updated the living roadmap, Accounting Invariants, Domain Test Inventory and Portfolio domain guidance for snapshot-relative account allocation. Each account snapshot captures quote cash flow, total Portfolio base (active plus retained free), and active BUY/SELL commitments by asset ID; allocation applies only post-snapshot deltas while pair-specific investment and active SELL inventory remain separate. The eight required scenario families and recovery event-sequence recapture are covered; exact PR #968 head passed 914/914 offline Harvester tests and all seven workflows. No TESTNET/account operation was performed.

## Remaining review work

- [x] Trace inbound links for `testnet-order-tools.md`: Harvester README sections for standalone order/balance/history/trade tools and the Harvester documentation index both point to the canonical runbook; both links remain valid.
- [x] Resolve all initial Harvester REVIEW candidates with evidence-based KEEP/SUPERSEDE dispositions.
- [x] Complete the evidence-led disposition pass for maintained Harvester documents. Paths with current source evidence are recorded; remaining claims without a distinct source-review record are explicitly **not independently revalidated** and must not be treated as current behavior until owner/source review.
- [x] Reviewed the current consolidation candidates: audit/session evidence, Conservative baseline/specification, Journal integration roadmap, backup runbook vs persistence roadmap, and Bitunix API/polling/workflow/readiness docs remain distinct by purpose and authority; no additional merge/split is justified.
- [x] Historical findings remain unchanged; current corrections are recorded in living indexes/roadmaps and this dated inventory checkpoint.
- [x] All original Harvester REVIEW candidates have explicit KEEP/SUPERSEDE dispositions; current 94-path inventory includes the latest additions and the PR #1455 retirement.
- [x] Updated the Harvester docs/infrastructure/operations/plans indexes and root inventory for the reviewed additions/removal; no additional migration is proposed.

## Source-verified documentation updates — PR #1041

Merged PR #1041 implements and wires the per-market protection state machine, central order-submission gate, explicit recovery-SELL purpose, owned-BUY cancellation/reconciliation and freshness monitoring. The regression matrix and all seven required workflows passed on exact PR head `e20d726b6707a0dbee0e5ae188b462a4427a16c3`. The initial warning/protection/recovery thresholds remain provisional pending representative offline historical market-data validation. No TESTNET/LIVE exchange operation was performed or authorized.

## Post-baseline additions — startup open-order boundary

The following maintained documents were added for #1157 and completed in PR #1166. They are outside the frozen 42-file baseline above and must be included in the next complete recursive tree verification.

| Added path | Purpose |
| --- | --- |
| `apps/harvester/docs/architecture/decisions/0004-startup-open-orders-are-external.md` | Accepted and implemented ownership decision for all orders in the startup snapshot. |
| `apps/harvester/docs/plans/STARTUP_EXTERNAL_ORDER_BOUNDARY.md` | Completed design, original acceptance criteria, TDD sequence and implementation closeout. |

## Historical recursive additions — develop checkpoint 543753da

The complete recursive tree at `543753da5938eba2d95ad19d74c3f98a991e6461` contained **89 Harvester Markdown/MDX paths** at that historical checkpoint. A direct path comparison against the 86-file checkpoint `ea6110fb39c1c86acfbf9673910965e7f698d511` found three additions and zero removals.

| Added path | Purpose and disposition |
| --- | --- |
| `apps/harvester/docs/CONSERVATIVE_RECOVERY_LIFECYCLE_AUDIT.md` | Maintained source/test evidence map for the Conservative ADA recovery lifecycle follow-up; KEEP and link from the Harvester roadmap. |
| `apps/harvester/docs/infrastructure/bitunix-read-only-observer.md` | At this 543753 checkpoint it was a maintained interim observer guide. It was later **RETIRED** with the observer runtime/configuration/adapter in merged PR #1455; see the current removal disposition below. Preserve this row as historical inventory provenance only. |
| `apps/harvester/docs/persistence/sqlite-integration-blueprint.md` | Source-verified inventory, repository boundaries, environment isolation, operational constraints and phased persistence migration plan; KEEP as the design/audit authority, with implementation status delegated to the persistence README and #1327. |

This historical path inventory does not imply that all behavior claims in the 89 files were source-verified. Full-tree maintained Markdown style and local-anchor enforcement were completed in merged PR #1434 (closes #1402); S-10 source dispositions and reference decisions are recorded in #1401/#1403 and combined draft PR #1628.

## Current recursive inventory checkpoint — develop `0f827ba7551be61a1be58f8dced191fb0a090870` (2026-11-21)

The complete recursive Git tree at this checkpoint contains **94 Harvester Markdown/MDX paths**. A direct path-set comparison with the 89-path checkpoint above found **six additions and one removal** (net +5). The additions below have initial purpose classifications; these are not claims that every behavior statement has passed the #1401 source audit.

| Added path | Initial classification / disposition |
| --- | --- |
| `apps/harvester/docs/architecture/decisions/0006-market-pause-cancels-owned-buys.md` | **KEEP — accepted decision.** Matches the owned-BUY pause/cancel contract delivered by merged PR #1436; exact-head tests and required CI passed. |
| `apps/harvester/docs/architecture/strategy-extensibility-audit-roadmap.md` | **KEEP — draft discussion, not a runtime contract.** Owner-approved direction and LPR-4/LPR-5 completion match merged PR #1515; referenced source paths exist. |
| `apps/harvester/docs/audits/sessions/AUDIT_SESSION_2026-11-19_02-16-31Z.md` | Historical session evidence; preserve original conclusions, timestamp and provenance. |
| `apps/harvester/docs/infrastructure/execution-routing.md` | **KEEP — current infrastructure contract.** Matches merged PR #1455, source and targeted tests; Binance remains the only registered Harvester execution provider. |
| `apps/harvester/docs/operations/trading-history-backups.md` | **KEEP — current operational runbook.** Commands, paths, online/WAL-safe backup, restore-check, manifest, retention and permissions match merged PR #1567, implementation and exact-head CI. |
| `apps/harvester/docs/persistence/trading-history-roadmap.md` | **KEEP — current persistence roadmap.** Phases 1–3 and the Phase 6 backup slice match merged PRs #1555, #1557, #1559 and #1567; remaining Phase 6 work stays planned. |

### Removed Harvester path

| Removed path | Disposition and evidence |
| --- | --- |
| `apps/harvester/docs/infrastructure/bitunix-read-only-observer.md` | **RETIRED** with the interim Bitunix observer runtime/configuration/adapter in merged [PR #1455](https://github.com/45s/coinzilla/pull/1455). That PR explicitly removed the observer-only runtime and its documentation; Bitunix remains unregistered until [#1185](https://github.com/45s/coinzilla/issues/1185) and the complete-provider gate in [ADR-0004](../../../../docs/architecture/decisions/ADR-0004-complete-bitunix-provider-integration.md). The current execution-routing guide covers general provider routing, not a replacement observer contract. Preserve this row as migration provenance; do not restore the retired guide as current guidance. |

The current count is a path-completeness result. Historical audits and session records remain preserved; no historical conclusions or timestamps were rewritten. The S-10 disposition/reference pass is recorded in draft PR #1628; maintained claims without a distinct source-review record are explicitly marked not independently revalidated and must not be treated as current behavior.

## S-10 factual-review boundary — 2026-11-21

All 94 current Harvester Markdown/MDX paths have a path-level inventory entry or dated historical addition/removal disposition. The six additions since the 89-path checkpoint have individual source/status evidence; the interim observer guide is retired with PR #1455. Existing source-verification records from PRs #883, #895, #906, #909, #964, #968, #1037, #1041 and #1415 remain the evidence for their respective documents. The S-10 pass also corrected the Legacy Position Reducer implementation roadmap to reflect merged PR #1515 and its successful exact-head workflows, and fixed the Conservative Domain Specification's duplicate section number plus all three inbound anchors.

**Not verified:** a KEEP disposition alone does not prove every statement in the remaining maintained Harvester docs. Documents without one of the source-verification records above or a later explicit S-10 evidence row remain not independently revalidated; preserve them, do not rewrite them speculatively, and require owner/source review before future behavior changes.

## Pending addition — PR #1718 (2026-11-22)

| Path | Initial classification / disposition |
| --- | --- |
| `apps/harvester/docs/architecture/decisions/0007-initialize-empty-operational-state-ledger.md` | **KEEP — accepted decision, pending merge.** Normal startup initializes only a missing or empty Operational State Store directory, verifies a complete existing ledger, and refuses partial, unexpected, or corrupt contents without repair. It supersedes only ADR-0001's explicit-only genesis rule. |

The recursive counts above remain the 2026-11-21 `develop` checkpoint; PR #1718 is listed separately until merged.
