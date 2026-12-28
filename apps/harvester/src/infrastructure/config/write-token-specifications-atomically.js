import { open, readFile, rename, stat, unlink, writeFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { validateTokenSpecifications } from "./token-specifications.js"

async function removeIfPresent(filePath) {
  try {
    await unlink(filePath)
  } catch (error) {
    if (error?.code !== "ENOENT") throw error
  }
}

async function acquireLock({ lockPath, retryAttempts, retryDelayMs }) {
  let lastError
  for (let attempt = 0; attempt <= retryAttempts; attempt += 1) {
    try {
      return await open(lockPath, "wx", 0o600)
    } catch (error) {
      if (error?.code !== "EEXIST") throw error
      lastError = error
      if (attempt < retryAttempts) {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, retryDelayMs))
      }
    }
  }
  throw new Error("Market specification synchronization lock is still held after waiting: " + lockPath, { cause: lastError })
}
/**
 * Atomically persist a validated token registry while serializing concurrent writers.
 * Existing market entries are preserved; callers supply a merged registry built from
 * the latest read, and this writer re-reads under the lock before applying additions.
 */
export async function writeTokenSpecificationsAtomically({
  specificationPath,
  tokenSpecifications,
  lockRetryAttempts = 40,
  lockRetryDelayMs = 50,
} = {}) {
  if (typeof specificationPath !== "string" || !specificationPath.trim()) {
    throw new TypeError("specificationPath must be a non-empty file path")
  }
  validateTokenSpecifications(tokenSpecifications)
  if (!Number.isInteger(lockRetryAttempts) || lockRetryAttempts < 0 ||
      !Number.isInteger(lockRetryDelayMs) || lockRetryDelayMs < 0) {
    throw new TypeError("Market specification lock retry settings must be non-negative integers")
  }
  const absolutePath = path.resolve(specificationPath)
  const directory = path.dirname(absolutePath)
  const fileName = path.basename(absolutePath)
  const lockPath = `${absolutePath}.market-specifications.lock`
  const temporaryPath = path.join(directory, `.${fileName}.${randomUUID()}.tmp.json`)
  let lockHandle
  let temporaryCreated = false
  try {
    lockHandle = await acquireLock({ lockPath, retryAttempts: lockRetryAttempts, retryDelayMs: lockRetryDelayMs })
    await lockHandle.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }), "utf8")
    let current = {}
    try {
      current = validateTokenSpecifications(JSON.parse(await readFile(absolutePath, "utf8")))
    } catch (cause) {
      if (cause?.code !== "ENOENT") throw new Error(`Unable to read current market specifications at ${absolutePath}`, { cause })
    }
    const merged = { ...tokenSpecifications }
    for (const [baseAsset, token] of Object.entries(current)) {
      const candidate = merged[baseAsset]
      merged[baseAsset] = candidate
        ? { ...candidate, markets: { ...candidate.markets, ...token.markets } }
        : token
    }
    validateTokenSpecifications(merged)
    const mode = await stat(absolutePath).then((info) => info.mode & 0o777).catch((error) => {
      if (error?.code === "ENOENT") return 0o644
      throw error
    })
    temporaryCreated = true
    await writeFile(temporaryPath, `${JSON.stringify(merged, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode })
    validateTokenSpecifications(JSON.parse(await readFile(temporaryPath, "utf8")))
    await rename(temporaryPath, absolutePath)
    temporaryCreated = false
  } finally {
    if (temporaryCreated) await removeIfPresent(temporaryPath)
    if (lockHandle) {
      try {
        await lockHandle.close()
      } finally {
        await removeIfPresent(lockPath)
      }
    }
  }
}
