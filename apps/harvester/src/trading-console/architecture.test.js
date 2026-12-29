import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const useCasesDirectory = fileURLToPath(new URL("./use-cases/", import.meta.url))
const PROVIDER_COUPLING = /bitunix|binance|hyperliquid|BITUNIX_|Binance|Bitunix|Hyperliquid/

async function listJavaScriptFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      return listJavaScriptFiles(path)
    }
    return entry.isFile() && entry.name.endsWith(".js") && !entry.name.endsWith(".test.js") ? [path] : []
  }))
  return nested.flat()
}

test("Trading Console application use cases contain no provider implementation vocabulary", async () => {
  const files = await listJavaScriptFiles(useCasesDirectory)
  const violations = []
  for (const path of files) {
    const source = await readFile(path, "utf8")
    if (PROVIDER_COUPLING.test(source) || /environment\s*:\s*["\'](?:live|testnet)["\']/.test(source)) {
      violations.push(path.replace(useCasesDirectory, ""))
    }
  }
  assert.deepEqual(
    violations,
    [],
    "Provider identifiers, error codes, protocol vocabulary, and adapter assumptions must stay outside generic Trading Console use cases.",
  )
})
