import assert from "node:assert/strict"
import test from "node:test"
import { parseYoutubeVideoId } from "./parse-youtube-video-id.js"

test("parses supported canonical YouTube video URL forms", () => {
  const cases = [
    "https://www.youtube.com/watch?v=abcdefghijk",
    "https://youtu.be/abcdefghijk?t=42",
    "https://m.youtube.com/shorts/abcdefghijk",
    "https://www.youtube.com/live/abcdefghijk",
    "https://www.youtube-nocookie.com/embed/abcdefghijk",
    "https://www.youtube.com/v/abcdefghijk",
  ]
  for (const url of cases) {
    assert.equal(parseYoutubeVideoId(url), "abcdefghijk")
  }
})

test("rejects non-YouTube hosts, insecure URLs, credentials and malformed identifiers", () => {
  const invalid = [
    "abcdefghijk",
    "http://www.youtube.com/watch?v=abcdefghijk",
    "https://youtube.com.evil.example/watch?v=abcdefghijk",
    "https://evil.example/watch?v=abcdefghijk",
    "https://user:pass@youtube.com/watch?v=abcdefghijk",
    "https://youtube.com/watch?v=too-short",
    "https://youtube.com/channel/abcdefghijk",
    "https://youtube.com/watch",
    " https://youtube.com/watch?v=abcdefghijk",
  ]
  for (const url of invalid) {
    assert.throws(() => parseYoutubeVideoId(url), TypeError, url)
  }
})

test("rejects non-string and empty input", () => {
  for (const value of [null, undefined, 1, "", "   "]) {
    assert.throws(() => parseYoutubeVideoId(value), TypeError)
  }
})
