# Harvester local DEV reset and evidence archive

This runbook covers the local TESTNET development workflow. The debug archive collector is read-only and can preserve existing LIVE session evidence, but it does not authorize LIVE trading or exchange operations.

## Required environment

- Debug archive collection is read-only and does not require `TRADING_MODE`. When supplied, `TRADING_MODE` constrains primary-runtime selection; otherwise the latest validated eligible runtime is selected from process-session provenance.
- `HARVESTER_ARCHIVE_REMOTE=https://github.com/45s/coinzilla-archive.git` and Git access are required for `archive:push` and `archive:debug:publish`, not for local debug collection.
- Run commands from `apps/harvester`.

`archive:push` validates and publishes the full development archive. `archive:debug` collects a lightweight testnet/live runtime snapshot and may run while Harvester is active; it reads process-lock metadata read-only to identify an active owner and confirm that ownership remains stable during collection. It never stops Harvester, reclaims/deletes a lock, or mutates trading state. `archive:debug:publish` publishes an already-collected immutable snapshot and does not inspect process locks or require process-completion/logger-flush proof.

## Start and stop a DEV session

Start using the existing command:

```bash
pnpm run dev
```

The DEV runner itself requires `TRADING_MODE=testnet`. It creates the missing `logs/cumulative/` and process-session directories, records a non-secret `process-identity.json` marker with the TESTNET environment and Git provenance, and writes `process-completed.json` only after the child exits and log streams close.

Stop Harvester normally and wait for the runner to return to the shell. Do not kill the runner or delete process locks manually. An interrupted session without a valid completion marker is not eligible for archiving.

## Publish the DEV evidence archive

Run this after Harvester has stopped:

```bash
pnpm run archive:push
```

The command creates a uniquely named local snapshot in the ignored `archive-output/` directory, requires the selected completed TESTNET log session and latest recovery-facts checkpoint to have the same runtime session ID, verifies its inventory and SHA-256 checksums, publishes to the private archive repository, and verifies the remote commit and each file blob. If publication fails, the local snapshot remains for inspection/retry and source folders remain unchanged.

Each archive contains:

- `logs/sessions/`: only the newest completed TESTNET session with a valid process identity; its files are gzip-compressed.
- `logs/cumulative/`: the final 5% of structured records belonging to that selected TESTNET runtime session. Shared `terminal.log` is deliberately excluded because it has no reliable per-record environment marker; the selected session's complete terminal log is included in the compressed session directory.
- `data/`: all regular files and directories except `data/production/`. The configured `HARVESTER_DATABASE_DIRECTORY` override is honored; only non-production entries are copied.
- `recovery-facts/`: the complete Operational State Store, including facts and manifest streams.
- `data_commit_hash` and `manifest.json`: the latest committed recovery-facts checkpoint identity, file inventory, byte sizes, and SHA-256 checksums.

LIVE production database files and sidecars are never copied. Unclassified top-level entries under `logs/` cause the archive to fail closed. Symbolic links and unsupported filesystem entries are rejected.

The snapshot is a raw folder copy, not a transactional SQLite backup. Stop Harvester before archiving so SQLite files and recovery facts are quiescent.

## Collect and publish a lightweight debug archive

Collection and publication are separate commands. Collection copies available TESTNET/LIVE session evidence and recovery facts into a local timestamped archive. It does not stop Harvester, modify source logs, clear process locks, or contact an exchange.

Collect while Harvester is running or stopped:

```bash
pnpm run archive:debug
```

The archive includes every eligible session directory, including legacy log-only directories that lack a process identity; those files are retained as uncorrelated evidence rather than silently omitted. It includes terminal output, Journal JSONL, DEBUG/Harvester logs and rotations, TRACE logs and rotations, process metadata, recovery facts, a file inventory and SHA-256 checksums. It excludes all of `data/` and `logs/cumulative/`. Each stream is inventoried independently and retains its owning runtime ID. The required DEBUG and TRACE streams must be present for the selected runtime; terminal and Journal evidence are included when available and otherwise recorded as missing.

Runtime selection is independent of recovery-checkpoint recency. The manifest distinguishes the actual latest process runtime, the primary selected trading runtime, and the runtime that owns the latest recovery facts. Primary selection validates runtime ID, PID, process start timestamp, source commit, environment/mode and process outcome. Failed startup sessions remain independent evidence; conflicting or unverifiable identities are never guessed together.

The manifest records per-stream provenance plus matching, unmatched, stale, missing and conflicting evidence. Every recovery-facts record is checked for runtime ownership. Records with multiple owners produce a correlation conflict; records without a runtime ID remain uncorrelated. Recovery facts from an older runtime remain attached to that runtime and are marked stale relative to the primary runtime. Incomplete sessions remain explicitly incomplete; `matchingTradingLogsAvailable` is false when the primary session or required streams are incomplete. Archive collection does not upgrade those records or claim that logs from another session match the selected runtime.

Publish the latest collected archive:

```bash
pnpm run archive:debug:publish
```

To publish a particular collection:

```bash
pnpm run archive:debug:publish -- --archive ./archive-output/<archive-directory>
```

The publisher checks that the archive is a regular directory, that its manifest and paths are safe, that required DEBUG and TRACE files are included, and that copied files match their recorded sizes and SHA-256 hashes. It does **not** require a complete session lifecycle or matching recovery facts for the primary runtime. It publishes collected evidence as recorded, including explicit uncertainty and per-stream ownership. Publication does not inspect or modify process locks.

## Reset only local Operational State history

Archive first if you need to preserve the current session's evidence. Then ensure Harvester is stopped and run:

```bash
pnpm run operational-state:reset:dev -- --confirm
```

The command requires `TRADING_MODE=testnet`, the explicit `--confirm` argument, and an empty Harvester process-lock directory. Any lock file causes a refusal; the reset command never removes process locks.

It resolves the target using the same `OPERATIONAL_STATE_DIRECTORY` configuration as startup and only accepts a real directory whose final name is `recovery-facts`. It removes that directory only.

**The reset does not delete or modify:**

- `data/` or either SQLite database (TESTNET or LIVE).
- `logs/` or any Journal session.
- `archive-output/` or any published archive.
- Exchange balances, open orders, or account history.

On the next startup, the existing Operational State Store bootstrap initializes a fresh empty ledger because the directory is absent. It does not restore Portfolio, RecoveryLedger, or OrderRegistry from Journal/logs/database history. Process-restart restoration remains disabled. Exchange account history synchronization and startup open-order checks remain separate startup behavior; old exchange orders are not adopted or canceled by this reset.

If the target is already absent, the command refuses the missing path; it never silently treats a bad path as a successful reset. It also rejects symlink targets, invalid paths, non-TESTNET mode, missing confirmation, and any process lock.

## Directory creation

Normal startup creates missing runtime directories:

- `logs/cumulative/` and the current `logs/sessions/<session>/` through `configureHarvesterLogging`.
- `data/testnet/` and `data/production/` through the database isolation resolver, independent of `NODE_ENV`. The selected database file still depends only on validated `TRADING_MODE`.

The database path override remains an absolute local-filesystem base directory; production deployments should use a persistent local volume.
