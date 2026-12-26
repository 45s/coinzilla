# Engineering documentation

Canonical repository-wide engineering guidance is linked below. Policy ownership is defined in [Documentation Governance](../DOCUMENTATION_GOVERNANCE.md).

- [CLI source identity rollout](CLI_SOURCE_IDENTITY.md) — shared helper, migrated CLI entrypoints and remaining inventory scope for #1631
- [Workspace artifact audit](WORKSPACE_ARTIFACT_AUDIT_2026-12-02.md) — evidence and dispositions for all workspace dependencies, package scripts and selected configuration reviewed in Phase 5 (#2081).
- [Test-fixture ownership audit](TEST_FIXTURE_OWNERSHIP_AUDIT_2026-12-02.md) — Phase 6 consumer evidence and test-support relocations (#2084).
- [Source reachability Phase 7 review](SOURCE_REACHABILITY_PHASE7_REVIEW_2026-12-02.md) — initial owner/consumer review of remaining production-source candidates; records why safety-sensitive or insufficiently proven candidates are retained.
- [Domain ownership](DOMAIN_OWNERSHIP.md) — paths, responsibilities and local instruction files
- [Task workflows](TASK_WORKFLOWS.md) — practical task-specific checklists
- [AI refactoring and code audit standard](AI_REFACTORING_AUDIT_STANDARD.md) — mandatory evidence-led process for AI refactoring and code audits
- [Cross-domain requests](CROSS_DOMAIN_REQUESTS.md) — coordination across ownership boundaries
- [Modularity standard](MODULARITY_STANDARD.md)
- [Pure module template](PURE_MODULE_TEMPLATE.md) — optional starting shape with a source-backed example and direct-test pattern
- [Domain policy template](DOMAIN_POLICY_TEMPLATE.md) — optional pure decision pattern with a behavior-matrix test example
- [Stateful lifecycle template](STATEFUL_LIFECYCLE_TEMPLATE.md) — state ownership, transition design and deterministic lifecycle tests
- [Application handler template](APPLICATION_HANDLER_TEMPLATE.md) — dependency-injected orchestration and port-interaction tests
- [Infrastructure adapter template](INFRASTRUCTURE_ADAPTER_TEMPLATE.md) — provider-port implementation, capability declaration and reusable contract tests
- [AI task standards and verification guide](AI_TASK_COMPLIANCE_STANDARD.md) — relevant standards discovery and engineering verification
- [Engineering standards and enforcement matrix](ENGINEERING_STANDARDS_MATRIX.md) — maintained standards index and evidence from the completed #1568 initiative
- [Configuration standard](CONFIGURATION_STANDARD.md) — configuration ownership, validation, defaults, environment access, secrets and migration
- [Shared utilities policy](SHARED_UTILITIES_POLICY.md)
- [JavaScript and JSDoc standard](JAVASCRIPT_JSDOC_STANDARD.md)
- [Structured error handling standard](structured-error-handling.md) — shared error contract and incremental adoption
- [Logging and observability standard](LOGGING_OBSERVABILITY_STANDARD.md) — structured records, severity, correlation, redaction and transport ownership
- [Branch and release policy](BRANCH_AND_RELEASE_POLICY.md)
- [Definition of Done](DEFINITION_OF_DONE.md)
- [Repository test scenario catalog](../testing/SCENARIO_CATALOG.md) — the single human-readable index of important behavioral scenarios and their implementation/test mappings.

The files linked here remain authoritative for their named subjects. This index is navigational and does not restate their rules.
