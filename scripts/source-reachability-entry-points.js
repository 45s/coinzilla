import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, posix } from "node:path"
import { resolveSourcePath } from "./source-reachability-discovery.js"

const normalizePath = ({ path }) => path.replaceAll("\\", "/")
const NODE_COMMAND_PATTERN = /(?:^|[\s;&|])node(?:\.exe)?\s+(?:(?:--[^\s]+)\s+)*(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g

function collectExportTargets({ value }) {
  if (typeof value === "string") {
    return [value]
  }
  if (!value || typeof value !== "object") {
    return []
  }
  return Object.values(value).flatMap((item) => collectExportTargets({ value: item }))
}

function addEntryPoint({ entryPoints, sourceFiles, base, kind, source, command }) {
  const target = normalizePath({ path: base })
  entryPoints.push({
    file: resolveSourcePath({
      base: target,
      sourceFiles,
    }),
    target,
    kind,
    source,
    command: command ?? null,
  })
}

function collectNodeCommandTargets({ command }) {
  const targets = []
  const pattern = new RegExp(NODE_COMMAND_PATTERN.source, "g")
  for (const match of command.matchAll(pattern)) {
    const [, doubleQuoted, singleQuoted, unquoted] = match
    const target = doubleQuoted ?? singleQuoted ?? unquoted
    if (target && !target.startsWith("-") && !target.includes("*")) {
      targets.push(target.replaceAll("\\", "/").replace(/^\.\//, ""))
    }
  }
  return targets
}

function addPackageEntryPoints({ entryPoints, sourceFiles, directory, manifest }) {
  if (manifest.main) {
    addEntryPoint({
      entryPoints,
      sourceFiles,
      base: posix.join(directory, manifest.main),
      kind: "package-main",
      source: `${directory}/package.json`,
    })
  }
  for (const target of collectExportTargets({ value: manifest.exports })) {
    if (target.startsWith("./")) {
      addEntryPoint({
        entryPoints,
        sourceFiles,
        base: posix.join(directory, target.slice(2)),
        kind: "package-export",
        source: `${directory}/package.json`,
      })
    }
  }
  const bins = typeof manifest.bin === "string"
    ? { [manifest.name ?? "cli"]: manifest.bin }
    : manifest.bin ?? {}
  for (const target of Object.values(bins)) {
    addEntryPoint({
      entryPoints,
      sourceFiles,
      base: posix.join(directory, target),
      kind: "package-bin",
      source: `${directory}/package.json#bin`,
    })
  }
}

function addPackageScriptEntryPoints({ entryPoints, sourceFiles, directory, manifest }) {
  for (const [name, command] of Object.entries(manifest.scripts ?? {})) {
    const prefix = directory === "." ? "" : `${directory}/`
    const source = `${prefix}package.json#scripts.${name}`
    const targets = collectNodeCommandTargets({ command })
    if (targets.length === 0) {
      entryPoints.push({
        file: null,
        target: null,
        kind: "package-script-command",
        source,
        command,
      })
    }
    for (const target of targets) {
      addEntryPoint({
        entryPoints,
        sourceFiles,
        base: posix.join(directory, target),
        kind: "package-script",
        source,
        command,
      })
    }
  }
}

function addAngularEntryPoints({ entryPoints, sourceFiles, repositoryRoot, directory }) {
  const configPath = join(repositoryRoot, directory, "angular.json")
  if (!existsSync(configPath)) {
    return
  }
  const angular = JSON.parse(readFileSync(configPath, "utf8"))
  for (const [name, project] of Object.entries(angular.projects ?? {})) {
    const browser = project.architect?.build?.options?.browser ??
      project.targets?.build?.options?.browser
    if (browser) {
      addEntryPoint({
        entryPoints,
        sourceFiles,
        base: posix.join(directory, browser),
        kind: "application-bootstrap",
        source: `${directory}/angular.json#${name}.build.browser`,
      })
    }
  }
}

function addWorkflowCommand({ entryPoints, source, command }) {
  entryPoints.push({
    file: null,
    target: null,
    kind: "workflow-command",
    source,
    command,
  })
}

function addWorkflowRunCommand({ line, runBlockIndent, entryPoints, source }) {
  const runMatch = line.match(/^(\s*)(?:-\s*)?run:\s*(.*)$/)
  if (runMatch) {
    const command = runMatch[2].trim()
    addWorkflowCommand({
      entryPoints,
      source,
      command,
    })
    return ["|", "|-", "|+", ">", ">-", ">+"].includes(command) ? runMatch[1].length : -1
  }
  if (runBlockIndent < 0 || line.trim().length === 0) {
    return runBlockIndent
  }
  const indent = line.match(/^\s*/)[0].length
  if (indent > runBlockIndent) {
    addWorkflowCommand({
      entryPoints,
      source,
      command: line.trim(),
    })
    return runBlockIndent
  }
  return -1
}

function addWorkflowScriptEntryPoints({ line, entryPoints, sourceFiles, source }) {
  const targets = collectNodeCommandTargets({ command: line })
  for (const target of targets) {
    addEntryPoint({
      entryPoints,
      sourceFiles,
      base: target,
      kind: "workflow-script",
      source,
      command: line.trim(),
    })
  }
}

function addWorkflowEntryPoints({ entryPoints, sourceFiles, repositoryRoot }) {
  const directory = join(repositoryRoot, ".github", "workflows")
  if (!existsSync(directory)) {
    return
  }
  const workflowFiles = readdirSync(directory).filter((name) => /\.ya?ml$/i.test(name)).sort()
  for (const name of workflowFiles) {
    const source = \`.github/workflows/\${name}\`
    const content = readFileSync(join(directory, name), "utf8")
    let runBlockIndent = -1
    for (const line of content.split("\n")) {
      runBlockIndent = addWorkflowRunCommand({
        line,
        runBlockIndent,
        entryPoints,
        source,
      })
      addWorkflowScriptEntryPoints({
        line,
        entryPoints,
        sourceFiles,
        source,
      })
    }
  }
}
/**
 * Derive package, application, CLI and CI entry points from repository metadata.
 *
 * @param {{repositoryRoot: string, sourceFiles: string[], packages: Array<object>}} options
 * @returns {{entryPoints: Array<object>, packageByName: Map<string, object>}}
 */
export function collectEntryPoints({ repositoryRoot, sourceFiles, packages }) {
  const entryPoints = []
  const packageByName = new Map()
  for (const { directory, manifest } of packages) {
    if (manifest.name) {
      packageByName.set(manifest.name, {
        directory,
        manifest,
      })
    }
    addPackageEntryPoints({
      entryPoints,
      sourceFiles,
      directory,
      manifest,
    })
    addPackageScriptEntryPoints({
      entryPoints,
      sourceFiles,
      directory,
      manifest,
    })
    addAngularEntryPoints({
      entryPoints,
      sourceFiles,
      repositoryRoot,
      directory,
    })
  }
  addWorkflowEntryPoints({
    entryPoints,
    sourceFiles,
    repositoryRoot,
  })
  const unique = new Map()
  for (const entryPoint of entryPoints) {
    unique.set(JSON.stringify(entryPoint), entryPoint)
  }
  return {
    entryPoints: [...unique.entries()].sort().map(([, entryPoint]) => entryPoint),
    packageByName,
  }
}
