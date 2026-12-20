# CLI source identity rollout

The canonical policy is defined in [Engineering Standards](../../ENGINEERING_STANDARDS.md#executable-cli-identity--mandatory). Every maintained user-invoked executable CLI must expose a side-effect-free `--version` (or equivalent) and print its package, command, package version, full Git commit (or explicit `unknown`), worktree state, and runtime version before operational work.

## Shared implementation

`scripts/cli-identity.js` resolves package metadata and Git identity, formats the banner, and prints it. It reports unavailable Git metadata as `unknown` and never invents a version. Entry points must print identity before loading credentials, contacting services, changing branches, writing reports, or performing mutations. Keep operational imports lazy when module initialization could cause work before the banner.

## Migrated entrypoints in this increment

| Package | Command | Entrypoint | Version-path guarantee |
| --- | --- | --- | --- |
| `@coinzilla/brokers` | `bitunix:healthcheck` | `packages/brokers/scripts/bitunix/run-healthcheck.js` | Prints identity before mode parsing or environment-file loading; `--version` does not load credentials or contact Bitunix. |
| `@coinzilla/notifiers` | `test:telegram-smoke` | `packages/notifiers/scripts/telegram-smoke.js` | Prints identity before lazy-loading the Telegram adapter; `--version` does not require credentials or send a message. |
| `@coinzilla/harvester` | `legacy-position-reducer:stop` | `apps/harvester/scripts/legacy-position-reducer-stop.js` | Prints identity before parsing/authentication; `--version` does not inspect OS identity, read evidence, create a store, or resolve STOP. |
| `@coinzilla/harvester` | `youtube-manager:backup` | `apps/harvester/scripts/youtube-manager-backup.js` | Prints identity before loading `.env` or opening SQLite; `--version` does not read credentials, open the database or create a backup. |
| `@coinzilla/harvester` | `youtube-manager:restore` | `apps/harvester/scripts/youtube-manager-restore.js` | Prints identity before loading `.env` or validating restore inputs; `--version` does not read credentials, inspect backup files or mutate a database. |

## Compatibility entrypoints

The historical `apps/harvester/scripts/recovery-seller-stop.js` path is a thin compatibility wrapper over the canonical Legacy Position Reducer command. It preserves the old parser/runner exports and reports the compatibility alias in its source-identity banner.

## Inventory boundary and remaining work

This is an incremental inventory, not a claim that every repository script is a user-facing CLI. The Legacy Position Reducer STOP command is migrated. Archive collection/publication commands now use `scripts/cli-identity.js` for exact-checkout commit and worktree resolution while preserving their established application-specific banner prefix; package-qualified banner normalization remains tracked under [issue #1631](https://github.com/45s/coinzilla/issues/1631). Other Harvester operational commands and root developer-maintenance commands still require entrypoint-by-entrypoint classification and migration under that issue. Test files, helper modules, generated files, and non-user-invoked tooling are not treated as independent operational CLIs. Record each justified exception before declaring the repository-wide inventory complete.

## Verification

- Shared helper: `node --test scripts/cli-identity.test.js`.
- Harvester STOP command: `node --test apps/harvester/src/application/operator/legacy-position-reducer-stop-command.test.js` and `node apps/harvester/scripts/legacy-position-reducer-stop.js --version`.
- YouTube Manager backup/restore CLIs: `node --test apps/harvester/scripts/youtube-manager-cli-identity.test.js` and both package commands with `--version`.
- Notifiers: `pnpm --filter @coinzilla/notifiers test`.
- Brokers: `pnpm --filter @coinzilla/brokers test`.
- Repository JavaScript syntax and strict ESLint checks are required on the exact PR head.
- Automated verification must not perform LIVE exchange calls, order mutations, or real Telegram delivery.
