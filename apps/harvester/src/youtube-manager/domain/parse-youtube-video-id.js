const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtube-nocookie.com",
])

function isSupportedYoutubeUrl(url) {
  return url.protocol === "https:"
    && url.username === ""
    && url.password === ""
    && YOUTUBE_HOSTS.has(url.hostname.toLowerCase())
}

function extractVideoId(url) {
  const hostname = url.hostname.toLowerCase()
  if (hostname === "youtu.be") {
    return url.pathname.split("/").filter(Boolean)[0]
  }
  if (url.pathname === "/watch") {
    return url.searchParams.get("v")
  }
  const segments = url.pathname.split("/").filter(Boolean)
  const supportedPath = ["shorts", "live", "embed", "v"].includes(segments[0])
  return segments.length === 2 && supportedPath ? segments[1] : undefined
}

/**
 * Resolve a YouTube video identifier from a supported canonical URL.
 * Bare IDs are deliberately rejected so callers must confirm the target URL.
 *
 * @param {string} input
 * @returns {string}
 */
export function parseYoutubeVideoId(input) {
  if (typeof input !== "string" || input.trim() === "" || input !== input.trim()) {
    throw new TypeError("A YouTube video URL is required.")
  }
  let url
  try {
    url = new URL(input)
  } catch {
    throw new TypeError("The video URL is invalid.")
  }
  if (!isSupportedYoutubeUrl(url)) {
    throw new TypeError("The video URL must use a supported HTTPS YouTube host.")
  }
  const candidate = extractVideoId(url)
  if (typeof candidate !== "string" || !VIDEO_ID_PATTERN.test(candidate)) {
    throw new TypeError("The URL does not identify a valid YouTube video.")
  }
  return candidate
}
