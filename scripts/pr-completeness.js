import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const SOURCE_PATH_PATTERN = /^(?:apps|packages)\/.+\/(?:src|scripts)\/.+\.(?:[cm]?[jt]sx?)$/i
const TEST_PATH_PATTERN = /(?:^|\/)(?:test|tests|__tests__)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$/i
const ARCHITECTURE_PATH_PATTERN = /\/(?:domain|application|infrastructure|bootstrap)\//
const TITLE_PATTERN = /^(?:feat|fix|refactor|docs|test|chore|ci|perf|build|revert)\([a-z0-9-]+\): .{12,}$/i

const section = ({ body, heading }) => {
  const lines = body.split(/\r?\n/)
  const headingLine = ["## ", heading].join("")
  const start = lines.findIndex((line) => line.trim() === headingLine)
  if (start === -1) {
    return ""
  }
  const followingLines = lines.slice(start + 1)
  const nextHeading = followingLines.findIndex((line) => line.startsWith("## "))
  return followingLines.slice(0, nextHeading === -1 ? undefined : nextHeading).join("\n").trim()
}
const hasContent = (value) => (
  value.length > 0 &&
  !/^(?:<!--.*?-->|N\/A|none|todo|tbd|\[.*\])$/i.test(value.trim())
)

const getProductionSourceFiles = ({ paths }) => (
  paths.filter((path) => SOURCE_PATH_PATTERN.test(path) && !TEST_PATH_PATTERN.test(path))
)

const getContextRootMatches = ({ sourceFile, contexts }) => {
  const matches = []
  for (const context of contexts) {
    const roots = Array.isArray(context.sourceRoots) ? context.sourceRoots : []
    for (const root of roots) {
      if (sourceFile.startsWith(`${root}/`)) {
        matches.push({
          id: context.id,
          root,
        })
      }
    }
  }
  return matches
}

const getMostSpecificContextIds = ({ sourceFiles, contexts }) => {
  const matchingContextIds = new Set()
  for (const sourceFile of sourceFiles) {
    const matches = getContextRootMatches({
      sourceFile,
      contexts,
    })
    const longestRootLength = Math.max(0, ...matches.map(({ root }) => root.length))
    for (const match of matches) {
      if (match.root.length === longestRootLength) {
        matchingContextIds.add(match.id)
      }
    }
  }
  return [...matchingContextIds]
}

const findGeneralViolations = ({ title, body }) => {
  const violations = []
  if (!TITLE_PATTERN.test(title ?? "")) {
    violations.push("PR title must use a scoped conventional format and describe a concrete outcome")
  }
  if (!hasContent(section({
    body,
    heading: "Summary",
  }))) {
    violations.push("PR description must contain a non-empty Summary")
  }
  if (!/(?:#\d+|github\.com\/[^\s)]+\/issues\/\d+)/i.test(body)) {
    violations.push("PR description must link at least one related GitHub issue")
  }
  if (/\b(?:WIP|unfinished implementation|do not merge)\b/i.test(body)) {
    violations.push("PR description must not present work-in-progress as a completed delivery")
  }
  return violations
}

const findSourceChangeViolations = ({ body, sourceFiles, changedDocs, contexts }) => {
  const violations = []
  const acceptanceCriteria = section({
    body,
    heading: "Acceptance criteria",
  })
  if (!/^\s*-\s+\[[ xX]\]\s+.{10,}/m.test(acceptanceCriteria)) {
    violations.push("Source changes require at least one meaningful, observable acceptance criterion")
  }
  const documentationImpact = section({
    body,
    heading: "Documentation impact",
  })
  if (!hasContent(documentationImpact)) {
    violations.push("Source changes require an explicit Documentation impact assessment")
  }
  const ownerIds = getMostSpecificContextIds({
    sourceFiles,
    contexts,
  })
  const ownershipSection = section({
    body,
    heading: "Architecture ownership and functional traceability",
  }) || section({
    body,
    heading: "Ownership",
  })
  if (ownerIds.length === 0) {
    violations.push("Changed application/package source has no bounded-context owner in the architecture registry")
  } else if (!ownerIds.some((id) => ownershipSection.includes(id))) {
    violations.push(`PR description must identify an owning bounded context: ${ownerIds.join(", ")}`)
  }
  const traceability = section({
    body,
    heading: "Architecture ownership and functional traceability",
  })
  if (!/(?:\.test\.(?:js|ts)|test\/(?:scenarios|architecture)|pnpm (?:--filter|run))/i.test(traceability)) {
    violations.push("Source changes must identify relevant executable tests and verification commands")
  }
  if (!changedDocs && !/(?:no functional behavior|no contract|documentation is unchanged|documentation impact: none)/i.test(body)) {
    violations.push("Source changes without documentation updates must explain why no living functional documentation changed")
  }
  const requiresArchitectureCheck = sourceFiles.some((path) => ARCHITECTURE_PATH_PATTERN.test(path))
  if (requiresArchitectureCheck &&
      !/(?:check:architecture-registry|test:module-dependency-analysis|layer-dependency-direction\.test\.js)/i.test(body)) {
    violations.push("Architecture-sensitive changes must identify the applicable architecture verification")
  }
  return violations
}

const findCompletionViolations = ({ body, sourceFiles }) => {
  if (sourceFiles.length === 0) {
    return []
  }
  const completion = section({
    body,
    heading: "Completion report",
  })
  return hasContent(completion)
    ? []
    : ["Source changes require a non-empty Completion report with implementation and remaining limitations"]
}

/**
 * Check whether a pull request description contains actionable ownership and evidence.
 * @param {{title: string, body: string, changedFiles: string[], ownershipRegistry: object}} options
 * @returns {string[]} Deterministic PR completeness violations.
 */
export function findPrCompletenessViolations({ title, body, changedFiles, ownershipRegistry }) {
  const safeBody = typeof body === "string" ? body : ""
  const paths = Array.isArray(changedFiles) ? changedFiles : []
  const sourceFiles = getProductionSourceFiles({ paths })
  const changedDocs = paths.some((path) => /\.(?:md|mdx)$/i.test(path))
  const contexts = Array.isArray(ownershipRegistry?.contexts) ? ownershipRegistry.contexts : []
  const violations = findGeneralViolations({
    title,
    body: safeBody,
  })
  if (sourceFiles.length > 0) {
    violations.push(...findSourceChangeViolations({
      body: safeBody,
      sourceFiles,
      changedDocs,
      contexts,
    }))
  }
  violations.push(...findCompletionViolations({
    body: safeBody,
    sourceFiles,
  }))
  return [...new Set(violations)].sort()
}

const readPullRequestEvent = () => {
  const eventPath = process.env.GITHUB_EVENT_PATH
  if (!eventPath) {
    throw new Error("GITHUB_EVENT_PATH is required for pull-request completeness validation")
  }
  const event = JSON.parse(readFileSync(eventPath, "utf8"))
  if (!event.pull_request) {
    throw new Error("Pull-request event payload is missing pull_request")
  }
  return event.pull_request
}

const getChangedFiles = ({ pullRequest }) => {
  const output = execFileSync(
    "git",
    [
      "diff",
      "--name-only",
      pullRequest.base.sha,
      pullRequest.head.sha,
    ],
    {
      encoding: "utf8",
    },
  )
  return output.trim().split("\n").filter(Boolean)
}

const run = () => {
  const pullRequest = readPullRequestEvent()
  const repositoryRoot = process.cwd()
  const registryPath = join(repositoryRoot, "architecture/ownership-registry.json")
  const ownershipRegistry = JSON.parse(readFileSync(registryPath, "utf8"))
  const changedFiles = getChangedFiles({ pullRequest })
  const violations = findPrCompletenessViolations({
    title: pullRequest.title,
    body: pullRequest.body,
    changedFiles,
    ownershipRegistry,
  })
  if (violations.length > 0) {
    const messages = ["PR completeness validation failed:"]
    messages.push(...violations.map((value) => `- ${value}`))
    process.stderr.write(`${messages.join("\n")}\n`)
    process.exitCode = 1
    return
  }
  process.stdout.write(`PR completeness validated for ${changedFiles.length} changed files.\n`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  run()
}
