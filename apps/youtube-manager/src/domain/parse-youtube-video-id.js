const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtube-nocookie.com",
])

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
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || !YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) {
    throw new TypeError("The video URL must use a supported HTTPS YouTube host.")
  }
  let candidate
  if (url.hostname.toLowerCase() === "youtu.be" || url.hostname.toLowerCase() === "www.youtu.be") {
    [candidate] = url.pathname.split("/").filter(Boolean)
  } else if (url.pathname === "/watch") {
    candidate = url.searchParams.get("v")
  } else {
    const segments = url.pathname.split("/").filter(Boolean)
    if (segments.length === 2 && ["shorts", "live", "embed", "v"].includes(segments[0])) {
      [, candidate] = segments
    }
  }
  if (typeof candidate !== "string" || !VIDEO_ID_PATTERN.test(candidate)) {
    throw new TypeError("The URL does not identify a valid YouTube video.")
  }
  return candidate
}
