import { open, readFile, rename, stat, unlink, writeFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { validateTokenSpecifications } from "./token-specifications.js"

async function removeIfPresent(filePath) {
  try {
    await unlink(filePath)
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error
    }
  }
}

async function acquireLock({ lockPath, retryAttempts, retryDelayMs }) {
  let lastError
  for (let attempt = 0; attempt <= retryAttempts; attempt += 1) {
    try {
      return await open(lockPath, "wx", 0o600)
    } catch (error) {
      if (error?.code !== "EEXIST") {
        throw error
      }
      lastError = error
      if (attempt < retryAttempts) {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, retryDelayMs))
      }
    }
  }
  throw new Error(
    `Market specification synchronization lock is still held after waiting: ${lockPath}`,
    { cause: lastError },
  )
}

async function readCurrentSpecifications({ specificationPath }) {
  try {
    return validateTokenSpecifications(
      JSON.parse(await readFile(specificationPath, "utf8")),
    )
  } catch (error) {
    if (error?.code === "ENOENT") {
      return {}
    }
    throw new Error(
      `Unable to read current market specifications at ${specificationPath}`,
      { cause: error },
    )
  }
}

function mergeCurrentSpecifications({ current, candidate }) {
  const merged = { ...candidate }
  for (const [baseAsset, token] of Object.entries(current)) {
    const nextToken = merged[baseAsset]
    merged[baseAsset] = nextToken
      ? {
        ...nextToken,
        markets: {
          ...nextToken.markets,
          ...token.markets,
        },
      }
      : token
  }
  return validateTokenSpecifications(merged)
}

async function resolveFileMode({ specificationPath }) {
  try {
    return (await stat(specificationPath)).mode & 0o777
  } catch (error) {
    if (error?.code === "ENOENT") {
      return 0o644
    }
    throw error
  }
}

async function writeTemporarySpecifications({ temporaryPath, tokenSpecifications, mode }) {
  const content = `${JSON.stringify(tokenSpecifications, null, 2)}\n`
  await writeFile(temporaryPath, content, {
    encoding: "utf8",
    flag: "wx",
    mode,
  })
  validateTokenSpecifications(
    JSON.parse(await readFile(temporaryPath, "utf8")),
  )
}

function createWritePaths({ specificationPath }) {
  const absolutePath = path.resolve(specificationPath)
  const directory = path.dirname(absolutePath)
  const fileName = path.basename(absolutePath)
  return {
    absolutePath,
    lockPath: `${absolutePath}.market-specifications.lock`,
    temporaryPath: path.join(
      directory,
      `.${fileName}.${randomUUID()}.tmp.json`,
    ),
  }
}

async function persistRegistryUnderLock({ absolutePath, temporaryPath, tokenSpecifications }) {
  const current = await readCurrentSpecifications({
    specificationPath: absolutePath,
  })
  const merged = mergeCurrentSpecifications({
    current,
    candidate: tokenSpecifications,
  })
  const mode = await resolveFileMode({
    specificationPath: absolutePath,
  })
  await writeTemporarySpecifications({
    temporaryPath,
    tokenSpecifications: merged,
    mode,
  })
  await rename(temporaryPath, absolutePath)
}

async function cleanupWriteArtifacts({ temporaryPath, temporaryCreated, lockHandle, lockPath }) {
  if (temporaryCreated) {
    await removeIfPresent(temporaryPath)
  }
  if (lockHandle) {
    try {
      await lockHandle.close()
    } finally {
      await removeIfPresent(lockPath)
    }
  }
}

function throwWriteErrors(options) {
  const { operationError, cleanupError } = options
  if (operationError && cleanupError) {
    throw new AggregateError(
      [operationError, cleanupError],
      "Market specification write failed and cleanup was incomplete",
    )
  }
  if (operationError) {
    throw operationError
  }
  if (cleanupError) {
    throw cleanupError
  }
}
async function replaceRegistryAtomically(options) {
  const {
    specificationPath,
    tokenSpecifications,
    lockRetryAttempts,
    lockRetryDelayMs,
  } = options
  const { absolutePath, lockPath, temporaryPath } = createWritePaths({
    specificationPath,
  })
  let lockHandle
  let temporaryCreated = false
  let operationError

  try {
    lockHandle = await acquireLock({
      lockPath,
      retryAttempts: lockRetryAttempts,
      retryDelayMs: lockRetryDelayMs,
    })
    await lockHandle.writeFile(
      JSON.stringify({
        pid: process.pid,
        createdAt: new Date().toISOString(),
      }),
      "utf8",
    )
    temporaryCreated = true
    await persistRegistryUnderLock({
      absolutePath,
      temporaryPath,
      tokenSpecifications,
    })
    temporaryCreated = false
  } catch (error) {
    operationError = error
  }

  let cleanupError
  try {
    await cleanupWriteArtifacts({
      temporaryPath,
      temporaryCreated,
      lockHandle,
      lockPath,
    })
  } catch (error) {
    cleanupError = error
  }

  throwWriteErrors({
    operationError,
    cleanupError,
  })
}

/**
 * Atomically persist a validated token registry while serializing concurrent writers.
 * Existing market entries are preserved; additions are merged with the latest file
 * contents while the exclusive lock is held.
 */
export async function writeTokenSpecificationsAtomically(options = {}) {
  const {
    specificationPath,
    tokenSpecifications,
    lockRetryAttempts = 40,
    lockRetryDelayMs = 50,
  } = options
  if (typeof specificationPath !== "string" || !specificationPath.trim()) {
    throw new TypeError("specificationPath must be a non-empty file path")
  }
  validateTokenSpecifications(tokenSpecifications)
  if (
    !Number.isInteger(lockRetryAttempts) ||
    lockRetryAttempts < 0 ||
    !Number.isInteger(lockRetryDelayMs) ||
    lockRetryDelayMs < 0
  ) {
    throw new TypeError("Market specification lock retry settings must be non-negative integers")
  }

  await replaceRegistryAtomically({
    specificationPath,
    tokenSpecifications,
    lockRetryAttempts,
    lockRetryDelayMs,
  })
}
