import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { describe, it } from "node:test"

const featureDirectory = new URL("../src/app/features/youtube-manager/", import.meta.url)

async function readFeatureFile({ path }) {
  return readFile(fileURLToPath(new URL(path, featureDirectory)), "utf8")
}

describe("YouTube Manager framework boundary", () => {
  it("keeps domain rules and application use cases free of Angular, DOM and browser state", async () => {
    const [domain, application] = await Promise.all([
      readFeatureFile({ path: "domain/youtube-manager-rules.ts" }),
      readFeatureFile({ path: "application/youtube-manager-use-cases.ts" }),
    ])
    const core = `${domain}\n${application}`
    assert.doesNotMatch(core, /@angular\//, "Framework-independent rules and use cases must not import Angular.")
    assert.doesNotMatch(core, /rxjs/, "Framework-independent rules and use cases must not import RxJS.")
    assert.doesNotMatch(core, /\b(document|window|localStorage|sessionStorage|HTMLElement|Element)\b/, "Framework-independent core must not access browser globals.")
    assert.doesNotMatch(core, /ChangeDetectionStrategy|Component\(/, "Framework-independent core must not declare UI components.")
  })

  it("keeps browser HTTP and cookie handling in the Angular infrastructure adapter", async () => {
    const api = await readFeatureFile({ path: "api.ts" })
    assert.match(api, /YouTubeManagerApiPort/, "The API adapter must implement the application-owned port.")
    assert.match(api, /HttpClient/, "Browser HTTP transport must remain in the adapter.")
    assert.match(api, /document\.cookie/, "CSRF cookie access must remain in the browser adapter.")
    assert.match(api, /harvester-api-port/, "The adapter must use the existing Harvester API port configuration.")
    assert.ok(api.includes("/api/v1/youtube-manager"), "The adapter must use the hosted Harvester route prefix.")
    assert.doesNotMatch(api, /4300|youtube-manager-api-port/, "A standalone YouTube listener must not remain in the Dashboard adapter.")
    const application = await readFeatureFile({ path: "application/youtube-manager-use-cases.ts" })
    assert.doesNotMatch(application, /document\.cookie|HttpClient/, "Application use cases must not depend on browser transport or cookies.")
  })
})
