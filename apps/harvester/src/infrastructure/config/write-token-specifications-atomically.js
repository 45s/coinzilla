import { randomUUID } from "node:crypto"
import { readFile, rename, stat, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { validateTokenSpecifications } from "./token-specifications.js"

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
        ...token,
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

async function removeTemporaryFile({ temporaryPath }) {
  try {
    await unlink(temporaryPath)
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error
    }
  }
}

async function replaceRegistryAtomically({ specificationPath, tokenSpecifications }) {
  const absolutePath = path.resolve(specificationPath)
  const directory = path.dirname(absolutePath)
  const fileName = path.basename(absolutePath)
  const temporaryPath = path.join(
    directory,
    `.${fileName}.${randomUUID()}.tmp.json`,
  )
  const mode = await resolveFileMode({ specificationPath: absolutePath })
  let temporaryCreated = false
  let operationError
  try {
    await writeFile(temporaryPath, `${JSON.stringify(tokenSpecifications, null, 2)}\\n`, {
      encoding: "utf8",
      flag: "wx",
      mode,
    })
    temporaryCreated = true
    validateTokenSpecifications(
      JSON.parse(await readFile(temporaryPath, "utf8")),
    )
    await rename(temporaryPath, absolutePath)
    temporaryCreated = false
  } catch (error) {
    operationError = error
  }

  let cleanupError
  if (temporaryCreated) {
    try {
      await removeTemporaryFile({ temporaryPath })
    } catch (error) {
      cleanupError = error
    }
  }
  if (operationError && cleanupError) {
    throw new AggregateError(
      [operationError, cleanupError],
      "Market specification replacement failed and temporary-file cleanup was incomplete",
    )
  }
  if (operationError) {
    throw operationError
  }
  if (cleanupError) {
    throw cleanupError
  }
}

/**
 * Atomically persist a validated token registry.
 * Existing operator-maintained market entries always win over synchronization candidates.
 */
export async function writeTokenSpecificationsAtomically(options = {}) {
  const { specificationPath, tokenSpecifications } = options
  if (typeof specificationPath !== "string" || !specificationPath.trim()) {
    throw new TypeError("specificationPath must be a non-empty file path")
  }
  validateTokenSpecifications(tokenSpecifications)
  const current = await readCurrentSpecifications({ specificationPath })
  const merged = mergeCurrentSpecifications({
    current,
    candidate: tokenSpecifications,
  })
  await replaceRegistryAtomically({
    specificationPath,
    tokenSpecifications: merged,
  })
}
