import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

export const ignoredRepositoryDirectories = new Set([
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

  function visit({ directory, relativeDirectory }) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (ignoredRepositoryDirectories.has(entry.name)) {
          continue
        }
        visit({
          directory: join(directory, entry.name),
          relativeDirectory: relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name,
        })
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

  visit({
    directory: root,
    relativeDirectory: "",
  })
  return documents.sort((...comparison) => comparison[0].path.localeCompare(comparison[1].path))
}
