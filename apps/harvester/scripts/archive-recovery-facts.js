import { readFile } from "node:fs/promises"
import path from "node:path"

import { UUID_PATTERN } from "./archive-metadata.js"

/**
 * Read and validate the final committed recovery-facts checkpoint.
 *
 * @param {{recoveryFactsDirectory: string}} options
 * @returns {Promise<{dataCommitHash: string, latestManifest: object, latestFact: object, manifests: object[], facts: object[], recordCount: number}>}
 */
export async function readRecoveryFactsCheckpoint({ recoveryFactsDirectory } = {}) {
  if (typeof recoveryFactsDirectory !== "string" || recoveryFactsDirectory.length === 0) {
    throw new TypeError("A recovery-facts directory is required")
  }

  const [manifestContent, factsContent] = await Promise.all([
    readFile(path.join(recoveryFactsDirectory, "manifest.jsonl"), "utf8"),
    readFile(path.join(recoveryFactsDirectory, "facts.jsonl"), "utf8"),
  ])
  const manifestLines = manifestContent.split("\n").filter((line) => line.length > 0)
  const factLines = factsContent.split("\n").filter((line) => line.length > 0)
  if (
    manifestLines.length === 0
    || factLines.length === 0
    || manifestLines.length !== factLines.length
  ) {
    throw new Error("Recovery-facts manifest and facts ledger must both contain matching committed records.")
  }

  let manifests
  let facts
  try {
    manifests = manifestLines.map((line) => JSON.parse(line))
    facts = factLines.map((line) => JSON.parse(line))
  } catch (error) {
    throw new Error("A recovery-facts manifest/fact record is not valid JSON.", { cause: error })
  }

  const latestManifest = manifests.at(-1)
  const latestFact = facts.at(-1)
  const dataCommitHash = latestManifest?.lastCommittedDigest
  if (!isValidRecoveryFactsCheckpoint({
    latestManifest,
    latestFact,
    recordCount: factLines.length,
  })) {
    throw new Error("The latest recovery-facts manifest does not match the final committed fact record.")
  }

  return {
    dataCommitHash,
    latestManifest,
    latestFact,
    manifests,
    facts,
    recordCount: facts.length,
  }
}

function isValidRecoveryFactsCheckpoint({ latestManifest, latestFact, recordCount } = {}) {
  const dataCommitHash = latestManifest?.lastCommittedDigest
  return typeof dataCommitHash === "string"
    && /^[a-f0-9]{64}$/i.test(dataCommitHash)
    && latestFact?.digest === dataCommitHash
    && String(latestManifest?.sequence) === String(latestFact?.sequence)
    && Number(latestManifest?.recordCount) === recordCount
    && UUID_PATTERN.test(latestFact?.runtimeSessionId ?? "")
}
