# Coinzilla

Coinzilla is a pnpm workspace containing the project's applications and shared packages.

## Development workflow

AI agents and contributors must follow [AI_AGENT_WORKFLOW.md](AI_AGENT_WORKFLOW.md). Work is integrated into `develop` through short-lived task branches and automated checks. `main` is reserved for milestone/release PRs that receive final human approval.

See [the contributing guide](docs/contributing.md), [domain ownership map](docs/workspace-package-map.md), [engineering standards](ENGINEERING_STANDARDS.md), and the [JavaScript and JSDoc standard](docs/engineering/JAVASCRIPT_JSDOC_STANDARD.md).

See the [documentation index](docs/README.md) for repository-wide guidance, application documentation and historical records. [Documentation Governance](docs/DOCUMENTATION_GOVERNANCE.md) defines how documentation is owned, maintained and verified.

See the [architecture documentation](docs/architecture/README.md) for Coinzilla-wide architecture principles and decisions.

## Synchronizing the dedicated main worktree

The separate `harvy-main` worktree uses the local `main-work` branch to track `origin/main`. From the repository root of that worktree, run:

```sh
pnpm run sync:main
```

The command fetches `origin/main` and fast-forwards `main-work` only when the worktree is clean and the local history is an ancestor of the fetched remote history. It requires the current branch to be exactly `main-work`; it never switches branches, stashes changes, resets commits, or cleans files.

If the worktree is dirty, the branch is detached or incorrect, the fetch fails, or local commits are ahead/diverged, the command stops with an explanation. Commit or move your changes, or reconcile the history manually, before retrying. Ignored files are not treated as untracked changes by Git.

## Requirements

- Node.js 24 or newer
- pnpm `12.11.2` (the version declared in the root `package.json`)

## Getting started

Install dependencies from the repository root:

```sh
pnpm install
```

### Application commands

| Command | Behavior |
| --- | --- |
| `pnpm run server` | Harvester development mode |
| `pnpm run system-ui` | System UI development server (canonical) |
| `pnpm run client` | Compatibility alias for the System UI development server |
| `pnpm run app` | Both development servers |
| `pnpm run server:prod` | Harvester production runtime |
| `pnpm run system-ui:prod` | System UI production build (canonical) |
| `pnpm run client:prod` | Compatibility alias for the System UI production build |
| `pnpm run app:prod` | Harvester production runtime + System UI build |

The production System UI build output must be served by your production web server. The `app:prod` command runs the Harvester runtime alongside the System UI build; it does not start a System UI production web server. Set `SYSTEM_UI_ENABLED=false` in the root `.env` file (or root launcher process environment) to omit System UI startup/build from composite commands or make explicit `client` / `system-ui` launcher commands successful no-ops; Harvester remains selected. Root frontend launcher scripts load `.env` when it exists. Unset preserves the existing behavior. See [`.env.example`](./.env.example). On interactive Ctrl+C, the root launcher leaves foreground child processes to handle the interrupt and waits for their graceful shutdown; it does not send a second termination signal. If a child reports an incomplete shutdown, its non-zero exit status is preserved. The launcher emits structured DEBUG records for signal receipt, child termination requests, child exit results and shutdown-status overrides.

Run the unit tests:

```sh
pnpm test
```

Unit tests should be deterministic and must not require local environment files, API credentials, or live exchange access. Broker tests that call Binance are kept in separate integration-test files and are excluded from the default test command. The Brokers package uses native WebSocket API and Streams clients; it does not use the Binance REST API or a third-party Binance SDK.

To run the broker integration tests locally, copy `packages/brokers/.env.example` to `packages/brokers/.env.development`. Integration suites remain skipped unless the explicit opt-in and non-placeholder Binance TESTNET credentials are configured; no credentials are needed for the default unit tests.

```sh
pnpm --filter @coinzilla/brokers test:integration
```

To run the focused broker integration suites:

```sh
pnpm --filter @coinzilla/brokers test:websocket
pnpm --filter @coinzilla/brokers test:user-data-integration
```

Integration tests need network access and use TESTNET only. The WebSocket order-lifecycle suite can create and cancel a TESTNET order only when its separate mutation opt-in is enabled; the user-data session suite is read-only. These suites are intentionally not part of the default test/CI unit-test run. Never use production credentials for these tests or commit real credentials. See the [Brokers README](packages/brokers/README.md#testnet-integration-tests) for the complete safety gates and permissions.

To run the utility package tests directly:

```sh
pnpm --filter @coinzilla/utils test
```

To keep utility tests running while editing:

```sh
pnpm --filter @coinzilla/utils test:watch
```

## Bitunix Spot health check

Store `BITUNIX_API_KEY` and `BITUNIX_API_SECRET` in `packages/brokers/.env.development`. Run the package-owned command from that directory:

```sh
cd packages/brokers
node scripts/bitunix-healthcheck.js
```

The command must start from a clean `develop` checkout. It creates and pushes a timestamped report-only branch, then returns the local checkout to `develop`. Only sanitized diagnostics are committed; credentials and account values remain local. It does not place/cancel orders or perform withdrawals/transfers. See the [Brokers README](packages/brokers/README.md) for permissions, report contents, and failure behavior.

## Workspace layout

- `apps/*` — application workspaces, including the Harvester trading runtime and Angular System UI client
- `packages/*` — shared packages
- `packages/utils` — shared utility functions and Node.js tests
- `packages/indicators` — reusable technical indicators over normalized market candles

## Utilities package

The `@coinzilla/utils` package uses Node.js built-in modules and the built-in `node:test` runner. Its source entry point is `packages/utils/src/index.js`.

```js
import {
  calculateTimeDiff,
  trimAndUppercase,
  generateUUID,
  formatTimeRelatively,
} from '@coinzilla/utils'

const hours = calculateTimeDiff({
  start: new Date('2026-01-01T00:00:00Z'),
  end: new Date('2026-01-01T02:30:00Z'),
}) // 2.5

trimAndUppercase('coinzilla') // 'COINZILLA'
generateUUID() // UUID v4 string
formatTimeRelatively({ value: -5, unit: 'minute' }) // '5 minutes ago'
```

## Continuous integration

GitHub Actions runs the repository's checks on Node.js 24.x (the supported Node.js line):

- **JavaScript Syntax** runs workspace ESLint, JavaScript syntax, agent-policy and documentation checks; pull requests to `develop` also run strict changed-file ESLint. **actionlint** is a separate required status context in the same workflow.
- **Unit Tests** installs dependencies with `pnpm install --frozen-lockfile` and runs `pnpm test`.
- **Utils Unit Tests** independently discovers all Utils tests recursively with `find packages/utils/src -type f -name '*.test.js' -print0 | xargs -0 node --test`.
- **Test Coverage** runs workspace coverage and enforces package-specific coverage thresholds.
- **Dependency Audit** runs `pnpm audit --prod --audit-level high` on pull requests, pushes to `main` and `develop`, and a weekly schedule.

The Unit Tests and Utils Unit Tests workflows overlap with other workspace/package checks. Keep their independent status checks until branch-protection requirements have been reviewed; removing a workflow can invalidate a required status check.

A workflow reporting success does not, by itself, prevent merging. The active `core` ruleset protects `main` and `develop-core` protects `develop`; both currently require the same six status contexts documented in [`docs/ci-workflows.md`](docs/ci-workflows.md). The root `ROADMAP.md` records the verified configuration; re-check live rulesets before changing workflow names or removing checks.
