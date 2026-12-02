# Workspace artifact audit — 2026-12-02

**Scope:** package dependencies, package scripts, executable script targets and configuration.
**Audited base:** `develop` at `78b78041f9d90c709d1490f5dc33607220a4c07d`.
**Task:** [#2081](https://github.com/45s/coinzilla/issues/2081), Phase 5 of [#2071](https://github.com/45s/coinzilla/issues/2071).

## Result

No dependency, package script, executable script, configuration file or asset was proven obsolete by the available repository evidence. Nothing was deleted and no manifest, lockfile, runtime or CI behavior was changed.

This is an explicit retain disposition, not a claim that static inspection can prove every possible external/operator invocation. Absence of a code import is not sufficient evidence to remove a declared command or dependency.

## Workspace manifests and dependencies

All 11 root/workspace manifests were inspected. They declare 32 direct dependencies: 16 workspace dependencies and 16 external dependencies.

| Manifest | Direct dependencies | Disposition |
| --- | ---: | --- |
| `package.json` | 3 external | Retain — repository ESLint configuration and commands |
| `apps/dashboard/package.json` | 13 external | Retain — Angular runtime, compiler, build, CLI, TypeScript and test/coverage toolchain |
| `apps/harvester/package.json` | 8 workspace | Retain — application composition dependencies |
| `packages/brokers/package.json` | 2 workspace | Retain — entities and shared utilities |
| `packages/db/package.json` | 1 workspace | Retain — shared utilities |
| `packages/entities/package.json` | 1 workspace | Retain — shared utilities |
| `packages/event-bus/package.json` | 1 workspace | Retain — shared utilities |
| `packages/indicators/package.json` | 1 workspace | Retain — shared utilities |
| `packages/journal/package.json` | 2 workspace | Retain — event bus and shared utilities |
| `packages/notifiers/package.json` | 0 | Retain — no direct dependency declared |
| `packages/utils/package.json` | 0 | Retain — no direct dependency declared |
| **Total** | **32** | **No confirmed removals** |

The exact direct dependency inventory is:

- Root: `@eslint/js`, `eslint`, `globals`.
- Dashboard: `@angular/common`, `@angular/compiler`, `@angular/core`, `@angular/platform-browser`, `rxjs`, `tslib`, `@angular/build`, `@angular/cli`, `@angular/compiler-cli`, `@vitest/coverage-v8`, `jsdom`, `typescript`, `vitest`.
- Harvester: `@coinzilla/brokers`, `@coinzilla/entities`, `@coinzilla/event-bus`, `@coinzilla/indicators`, `@coinzilla/journal`, `@coinzilla/notifiers`, `@coinzilla/utils`, `@coinzilla/db`.
- Brokers: `@coinzilla/entities`, `@coinzilla/utils`.
- Database: `@coinzilla/utils`.
- Entities: `@coinzilla/utils`.
- Event Bus: `@coinzilla/utils`.
- Indicators: `@coinzilla/utils`.
- Journal: `@coinzilla/event-bus`, `@coinzilla/utils`.
- Notifiers and Utils: no direct dependencies.

The root ESLint configuration and root quality scripts account for the root tooling dependencies. Dashboard's Angular builder/bootstrap, TypeScript configuration and test/coverage scripts account for its framework and test toolchain. Workspace dependencies remain explicit package edges; the existing `check:workspace-dependency-policy` test/check validates the approved manifest graph and dependency direction. No edge was removed based solely on static import absence.

## Package script inventory

All 95 declared script names were reviewed. They remain supported package commands; lack of a second in-repository caller is not proof that a developer/operator command is unused.

- Root (32): `lint`, `lint:changed`, `lint:fix`, `test`, `test:coverage`, `test:external-links`, `test:module-dependency-analysis`, `test:sync-main`, `check:agent-policy`, `check:external-links`, `check:helper-names`, `check:helper-names:changed`, `check:helper-policy`, `check:module-names`, `check:module-names:changed`, `check:syntax`, `check:test-matrix`, `check:workspace-dependency-policy`, `quality`, `report:large-modules`, `report:module-graph`, `db:export`, `sync:main`, `server`, `client`, `app`, `server:prod`, `client:prod`, `app:prod`, `task:preflight`, `test:task-preflight`, `report:source-reachability`.
- Dashboard (5): `start`, `build`, `test`, `test:coverage`, `test:architecture`.
- Harvester (32): `test`, `test:coverage`, `start`, `dev`, `testnet:orders`, `testnet:cancel-orders`, `testnet:balances`, `testnet:sell-zro`, `testnet:history`, `testnet:trades`, `journal:balance-audit`, `recovery:market`, `testnet:audit`, `testnet`, `test:targeted`, `test:scenario-sandbox-e2e`, `config:symbol`, `volatility:calibrate`, `operational-state:init`, `operational-state:init:dev`, `persistence:export`, `persistence:backup`, `persistence:restore-check`, `check:reliability`, `check:critical-coverage`, `operational-state:diagnose`, `operational-state:reset:dev`, `archive:push`, `archive:debug`, `scenarios:conservative`, `recovery:account-blockers`, `archive:debug:publish`.
- Brokers (7): `test`, `test:coverage`, `test:watch`, `test:integration`, `test:user-data-integration`, `test:websocket`, `bitunix:healthcheck`.
- Database (2): `test`, `test:coverage`.
- Entities (3): `test`, `test:watch`, `test:coverage`.
- Event Bus (2): `test`, `test:coverage`.
- Indicators (2): `test`, `test:coverage`.
- Journal (3): `test`, `test:coverage`, `lint`.
- Notifiers (4): `lint`, `test`, `test:coverage`, `test:telegram-smoke`.
- Utils (3): `test`, `test:watch`, `test:coverage`.

Every literal local JavaScript file target found in a package script resolves to a tracked file in that package. The Harvester targeted-test runner is invoked by `.github/workflows/harvester-targeted-tests.yml`; its `test:targeted` command is an active CI entry point.

The Harvester manifest contains 204 `config.targetedTestFiles` entries: all 204 are unique and all 204 paths exist in the tracked tree. The targeted-test runner independently rejects duplicate, missing, absolute, invalid-extension and out-of-package paths. The two similarly named `start-harvester.test.js` entries are different files in different directories, not duplicates.

Root dependency-policy, syntax, module-analysis, helper-policy, test-matrix and source-report commands are referenced by root package scripts and/or the repository quality workflow. Harvester reliability/scenario and Windows integration commands are wired to package scripts and workflow steps.

## Configuration disposition

- Dashboard `angular.json` selects `src/main.ts`, `src/index.html`, the application tsconfig, public assets and maintained CSS files; these are active build inputs.
- Dashboard application/spec tsconfigs are referenced by Angular build/test configuration.
- Harvester `config.targetedTestFiles` is consumed by the active targeted-test runner and CI workflow.
- `pnpm-workspace.yaml`, package manifests, lockfile importers and the dependency-policy allowlist define the active workspace graph.
- No configuration or asset was deleted. Files not individually proven unused remain retained.

## Post-Phase-4 revalidation

After Phase 4 merged as `78b78041f9d90c709d1490f5dc33607220a4c07`, the manifest/script audit was repeated against that exact `develop` tree. The totals remained 11 manifests, 32 direct dependencies and 95 package scripts; every literal local JavaScript target still resolved, and all 204 Harvester targeted-test paths remained unique and present. The Phase 5 PR branch was synchronized to include the merged Phase 4 base.

## Verification boundaries

This phase is an inventory/disposition audit, not a replacement dependency checker. The repository already has a required workspace dependency-policy check and a production dependency vulnerability audit. Neither is an unused-dependency proof. Dynamic framework/plugin loading and external operator invocation remain reasons to retain uncertain candidates.

No production source, public API, dependency version, lockfile, trading behavior, broker behavior, persistence behavior, or CI gate was changed.
