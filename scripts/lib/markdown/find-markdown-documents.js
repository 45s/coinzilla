import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const ignoredMarkdownDirectories = new Set([
  ".git", "node_modules", ".pnpm-store", ".cache", ".turbo", ".next",
  "coverage", "dist", "build", "vendor", "tmp",
])

/**
 * Discover repository Markdown/MDX documents while excluding generated/vendor trees.
 *
 * @param {string} root Repository root.
 * @returns {{path: string, content: string}[]} Sorted Markdown documents.
 */
export function findMarkdownDocuments(root) {
  const documents = []

  function visit(directory, relativeDirectory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (ignoredMarkdownDirectories.has(entry.name)) {
          continue
        }
        visit(
          join(directory, entry.name),
          relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name,
        )
        continue
      }

      if (!entry.isFile() || !/\.mdx?$/i.test(entry.name)) {
        continue
      }
      const documentPath = relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name
      documents.push({
        path: documentPath,
        content: readFileSync(join(directory, entry.name), "utf8"),
      })
    }
  }

  visit(root, "")
  return documents.sort((left, right) => left.path.localeCompare(right.path))
}
