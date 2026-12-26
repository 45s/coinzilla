import path from "node:path"

/**
 * Return true when candidate is equal to or nested within parent.
 */
export function isPathWithin({ parent, candidate }) {
  const relative = path.relative(parent, candidate)
  return relative === ""
    || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

/**
 * Reject equal or nested paths so an archive cannot recursively include its own output.
 */
export function assertPathsDoNotOverlap({ firstPath, secondPath }) {
  const first = path.resolve(firstPath)
  const second = path.resolve(secondPath)
  if (
    isPathWithin({
      parent: first,
      candidate: second,
    })
    || isPathWithin({
      parent: second,
      candidate: first,
    })
  ) {
    throw new Error(`Archive source directories must not overlap: ${first} and ${second}`)
  }
}
