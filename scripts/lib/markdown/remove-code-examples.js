const BACKTICK = String.fromCharCode(96)

/**
 * Remove fenced and inline code before scanning Markdown destinations.
 *
 * @param {string} content
 * @returns {string}
 */
export function removeCodeExamples(content) {
  const output = []
  let activeFence = null
  const fencePattern = new RegExp(`^ {0,3}(${BACKTICK}{3,}|~{3,})`)
  const closingFencePattern = new RegExp(`^ {0,3}(?:${BACKTICK}{3,}|~{3,})\\s*const BACKTICK = String.fromCharCode(96)

/**
 * Remove fenced and inline code before scanning Markdown destinations.
 *
 * @param {string} content
 * @returns {string}
 */
export function removeCodeExamples(content) {
  const output = []
  let activeFence = null
  const fencePattern = new RegExp(`^ {0,3}(${BACKTICK}{3,}|~{3,})`)
  const closingFencePattern = )
  const inlineCodePattern = new RegExp(`(${BACKTICK}+)[\\s\\S]*?\\1`, "g")

  for (const line of content.split(/\r?\n/)) {
    const fence = line.match(fencePattern)
    if (activeFence) {
      if (
        fence
        && fence[1][0] === activeFence.character
        && fence[1].length >= activeFence.length
        && closingFencePattern.test(line)
      ) {
        activeFence = null
      }
      continue
    }
    if (fence) {
      activeFence = {
        character: fence[1][0],
        length: fence[1].length,
      }
      continue
    }
    output.push(line)
  }

  return output.join("\n").replace(inlineCodePattern, "")
}
