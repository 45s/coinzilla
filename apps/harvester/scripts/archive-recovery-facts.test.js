import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"

import { readRecoveryFactsCheckpoint } from "./archive-recovery-facts.js"

const RUNTIME_SESSION_ID = "ebe7c1d3-ff7d-47db-b2fe-2e5ec9594c1c"
const DATA_COMMIT_HASH = "a".repeat(64)

function createRecords({
  runtimeSessionId = RUNTIME_SESSION_ID,
  digest = DATA_COMMIT_HASH,
} = {}) {
  const fact = {
    factType: "PROCESS_STARTED",
    sequence: 1,
    runtimeSessionId,
    digest,
    factId: "recovery-fact-1",
    timestamp: "2026-12-14T00:00:00.000Z",
  }
  const manifest = {
    sequence: 1,
    recordCount: 1,
    lastCommittedDigest: DATA_COMMIT_HASH,
  }
  return {
    fact,
    manifest,
  }
}

async function withRecoveryDirectory({
  callback,
  facts,
  manifests,
} = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-recovery-facts-"))
  try {
    const records = createRecords()
    const factContent = `${(facts ?? [records.fact]).map((record) => JSON.stringify(record)).join("\n")}\n`
    const manifestContent = `${(manifests ?? [records.manifest]).map((record) => JSON.stringify(record)).join("\n")}\n`
    await writeFile(path.join(directory, "facts.jsonl"), factContent, "utf8")
    await writeFile(path.join(directory, "manifest.jsonl"), manifestContent, "utf8")
    return await callback(directory)
  } finally {
    await rm(directory, {
      recursive: true,
      force: true,
    })
  }
}

test("reads the complete ledger and validates its final committed checkpoint", async () => {
  await withRecoveryDirectory({
    callback: async (recoveryFactsDirectory) => {
      const checkpoint = await readRecoveryFactsCheckpoint({ recoveryFactsDirectory })

      assert.equal(checkpoint.dataCommitHash, DATA_COMMIT_HASH, "the checkpoint must expose the verified committed digest")
      assert.equal(checkpoint.latestFact.runtimeSessionId, RUNTIME_SESSION_ID, "the checkpoint must expose the latest fact's runtime identity")
      assert.equal(checkpoint.recordCount, 1, "the checkpoint record count must match the complete fact ledger")
      assert.equal(checkpoint.facts.length, 1, "the complete fact ledger must be returned for runtime correlation")
      assert.equal(checkpoint.manifests.length, 1, "the complete checkpoint ledger must be returned for archive verification")
    },
  })
})

test("rejects a checkpoint whose recordCount does not match the fact ledger", async () => {
  await withRecoveryDirectory({
    callback: async (recoveryFactsDirectory) => {
      await assert.rejects(
        readRecoveryFactsCheckpoint({ recoveryFactsDirectory }),
        /does not match the final committed fact record/,
        "a manifest recordCount that exceeds the fact ledger must not be treated as a committed checkpoint",
      )
    },
    manifests: [{
      sequence: 1,
      recordCount: 2,
      lastCommittedDigest: DATA_COMMIT_HASH,
    }],
  })
})

test("rejects manifest and fact ledgers with different line counts", async () => {
  const firstFact = createRecords().fact
  await withRecoveryDirectory({
    callback: async (recoveryFactsDirectory) => {
      await assert.rejects(
        readRecoveryFactsCheckpoint({ recoveryFactsDirectory }),
        /matching committed records/,
        "manifest and fact ledgers with different record counts must not be accepted",
      )
    },
    facts: [
      firstFact,
      {
        ...firstFact,
        sequence: 2,
      },
    ],
  })
})

test("rejects malformed JSON in either recovery-facts ledger", async () => {
  await withRecoveryDirectory({
    callback: async (recoveryFactsDirectory) => {
      await writeFile(path.join(recoveryFactsDirectory, "facts.jsonl"), "{not-json}\n", "utf8")
      await assert.rejects(
        readRecoveryFactsCheckpoint({ recoveryFactsDirectory }),
        /not valid JSON/,
        "malformed recovery evidence must fail before archive metadata is produced",
      )
    },
  })
})

test("rejects a final fact whose digest does not match the manifest checkpoint", async () => {
  await withRecoveryDirectory({
    callback: async (recoveryFactsDirectory) => {
      await assert.rejects(
        readRecoveryFactsCheckpoint({ recoveryFactsDirectory }),
        /does not match the final committed fact record/,
        "a final fact with a different digest must not be accepted as the committed checkpoint",
      )
    },
    facts: [{
      ...createRecords().fact,
      digest: "b".repeat(64),
    }],
  })
})

test("rejects a final fact without a valid runtime session identity", async () => {
  await withRecoveryDirectory({
    callback: async (recoveryFactsDirectory) => {
      await assert.rejects(
        readRecoveryFactsCheckpoint({ recoveryFactsDirectory }),
        /does not match the final committed fact record/,
        "archive recovery evidence must identify a valid runtime session",
      )
    },
    facts: [{
      ...createRecords().fact,
      runtimeSessionId: "unknown",
    }],
  })
})
