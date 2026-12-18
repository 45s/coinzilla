import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const featureDirectory = new URL(".", import.meta.url)

async function readFeatureFile(relativePath: string): Promise<string> {
  return readFile(fileURLToPath(new URL(relativePath, featureDirectory)), "utf8")
}

describe("YouTube Manager framework boundary", () => {
  it("keeps domain rules and application use cases free of Angular, DOM and browser state", async () => {
    const [domain, application] = await Promise.all([
      readFeatureFile("./domain/youtube-manager-rules.ts"),
      readFeatureFile("./application/youtube-manager-use-cases.ts"),
    ])
    const core = `${domain}\n${application}`
    expect(core).not.toMatch(/@angular\\//)
    expect(core).not.toMatch(/rxjs/)
    expect(core).not.toMatch(/\\b(document|window|localStorage|sessionStorage|HTMLElement|Element)\\b/)
    expect(core).not.toMatch(/ChangeDetectionStrategy|Component\\(/)
  })

  it("keeps browser HTTP and cookie handling in the Angular infrastructure adapter", async () => {
    const api = await readFeatureFile("./api.ts")
    expect(api).toContain("YouTubeManagerApiPort")
    expect(api).toContain("HttpClient")
    expect(api).toContain("document.cookie")
    const application = await readFeatureFile("./application/youtube-manager-use-cases.ts")
    expect(application).not.toContain("document.cookie")
    expect(application).not.toContain("HttpClient")
  })
})
