const HISTORICAL_PATHS = [
  /^apps\/harvester\/docs\/archive\/audits\/(?:evidence|reports)\/.+\.md$/,
  /^apps\/harvester\/docs\/archive\/audits\/(?:ddd-clean-architecture-audit|ROADMAP_HISTORY)\.md$/,
  /^apps\/harvester\/docs\/archive\/audits\/sessions\/AUDIT_SESSION_.+\.md$/,
  /^apps\/harvester\/docs\/archive\/plans\/domain-first-delivery-plan\.md$/,
  /^apps\/harvester\/docs\/archive\/task-records\/.+/,
  /^apps\/harvester\/docs\/archive\/incidents\/(?!README\.md$).+/,
  /^apps\/harvester\/AUDIT(?:_|\.|$)/,
  /^apps\/harvester\/docs\/audits\/(?:README_HISTORY|ROADMAP_HISTORY)\.md$/,
  /^apps\/harvester\/docs\/audits\/AUDIT(?:_[A-Z0-9_-]+)?\.md$/,
  /^apps\/harvester\/docs\/audits\/(?:evidence|reports|sessions)\/(?!README\.md$).+/,
  /^apps\/harvester\/docs\/incidents\/(?!README\.md$).+/,
  /^apps\/harvester\/docs\/tasks\/(?!README\.md$).+/,
  /^apps\/harvester\/docs\/DDD_CLEAN_ARCHITECTURE_AUDIT\.md$/,
  /^apps\/harvester\/docs\/DOMAIN_FIRST_DELIVERY_PLAN\.md$/,
  /^docs\/archive\/roadmap-history-\d{4}-\d{2}-\d{2}\.md$/,
  /^docs\/audits\/(?!README\.md$).+/,
  /^docs\/ai-agent\/repository-engineering-audit\.md$/,
]

const TEMPLATE_HEADING_EXEMPTIONS = [
  /^\.github\/ISSUE_TEMPLATE\//,
  /^\.github\/PULL_REQUEST_TEMPLATE\.md$/,
]

function matchesAny({ path, patterns }) {
  return patterns.some((pattern) => pattern.test(path))
}

function normalizeRepositoryMarkdownPath(path) {
  const normalizedPath = path.replaceAll("\\", "/").replace(/^\.\//, "")
  if (/^(?:apps|docs|\.github)\//.test(normalizedPath)) {
    return normalizedPath
  }
  const repositoryPathIndexes = ["/apps/", "/docs/", "/.github/"]
    .map((segment) => normalizedPath.indexOf(segment))
    .filter((index) => index >= 0)
  const repositoryPathIndex = repositoryPathIndexes.length === 0
    ? undefined
    : Math.min(...repositoryPathIndexes)
  return repositoryPathIndex === undefined
    ? normalizedPath
    : normalizedPath.slice(repositoryPathIndex + 1)
}

/**
 * Classify a repository-relative Markdown path for style and anchor enforcement.
 *
 * @param {string} path Repository-relative Markdown/MDX path.
 * @returns {"historical" | "github-template" | "maintained" | "unknown"}
 */
export function classifyMarkdownPath(path) {
  if (typeof path !== "string" || path.length === 0) {
    return "unknown"
  }
  const repositoryPath = normalizeRepositoryMarkdownPath(path)
  if (matchesAny({
    path: repositoryPath,
    patterns: HISTORICAL_PATHS,
  })) {
    return "historical"
  }
  if (matchesAny({
    path: repositoryPath,
    patterns: TEMPLATE_HEADING_EXEMPTIONS,
  })) {
    return "github-template"
  }
  return "maintained"
}

/**
 * Whether a document is historical evidence excluded from blocking enforcement.
 *
 * @param {string} path Repository-relative path.
 * @returns {boolean}
 */
export function isHistoricalPath(path) {
  return classifyMarkdownPath(path) === "historical"
}

/**
 * Whether GitHub's issue/PR template heading conventions are exempt.
 *
 * @param {string} path Repository-relative path.
 * @returns {boolean}
 */
export function isTemplateHeadingExempt(path) {
  return classifyMarkdownPath(path) === "github-template"
}
