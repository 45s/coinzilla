import path from "node:path"

function createMissingError({ filePath }) {
  const error = new Error(`ENOENT: no such file or directory, lstat '${filePath}'`)
  error.code = "ENOENT"
  return error
}

function createFileSystemStat({ mode, directory }) {
  return {
    mode,
    isDirectory: () => directory,
    isFile: () => !directory,
    isSymbolicLink: () => false,
  }
}

function createMemoryFileHandle({ entry, append }) {
  return {
    async writeFile(content) {
      entry.content = append
        ? entry.content + String(content)
        : String(content)
    },
    async sync() {},
    async close() {},
  }
}

function createDirectoryTree({ directories, directory, mode }) {
  const absolute = path.resolve(directory)
  const root = path.parse(absolute).root
  let current = root
  directories.set(root, mode)
  for (const part of path.relative(root, absolute).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    directories.set(current, mode)
  }
}

export function createInMemoryOperationalStateFileSystem() {
  const directories = new Map()
  const files = new Map()

  async function mkdir(directory, { recursive = false, mode = 0o700 } = {}) {
    const absolute = path.resolve(directory)
    if (recursive) {
      createDirectoryTree({ directories, directory: absolute, mode })
      return absolute
    }
    const parent = path.dirname(absolute)
    if (!directories.has(parent)) {
      throw createMissingError({ filePath: parent })
    }
    directories.set(absolute, mode)
    return absolute
  }

  async function open(filePath, flags, mode = 0o600) {
    const absolute = path.resolve(filePath)
    if (directories.has(absolute)) {
      return createMemoryFileHandle({
        entry: { content: "" },
        append: false,
      })
    }
    let entry = files.get(absolute)
    if (flags === "wx") {
      if (entry) {
        const error = new Error("EEXIST")
        error.code = "EEXIST"
        throw error
      }
      entry = { content: "", mode }
      files.set(absolute, entry)
    } else if (flags.startsWith("a")) {
      entry ??= { content: "", mode }
      files.set(absolute, entry)
    } else if (!entry) {
      throw createMissingError({ filePath: absolute })
    }
    return createMemoryFileHandle({
      entry,
      append: flags.startsWith("a"),
    })
  }

  async function readFile(filePath) {
    const entry = files.get(path.resolve(filePath))
    if (!entry) {
      throw createMissingError({ filePath })
    }
    return entry.content
  }

  async function readdir(directory) {
    const absolute = path.resolve(directory)
    if (!directories.has(absolute)) {
      throw createMissingError({ filePath: absolute })
    }
    const children = new Set()
    for (const filePath of files.keys()) {
      if (path.dirname(filePath) === absolute) {
        children.add(path.basename(filePath))
      }
    }
    for (const directoryPath of directories.keys()) {
      if (directoryPath !== absolute && path.dirname(directoryPath) === absolute) {
        children.add(path.basename(directoryPath))
      }
    }
    return [...children]
  }

  async function lstat(filePath) {
    const absolute = path.resolve(filePath)
    if (directories.has(absolute)) {
      return createFileSystemStat({
        mode: 0o40700 | directories.get(absolute),
        directory: true,
      })
    }
    const entry = files.get(absolute)
    if (entry) {
      return createFileSystemStat({
        mode: 0o100600 | entry.mode,
        directory: false,
      })
    }
    throw createMissingError({ filePath: absolute })
  }

  async function chmod(filePath, mode) {
    const absolute = path.resolve(filePath)
    if (directories.has(absolute)) {
      directories.set(absolute, mode)
      return
    }
    const entry = files.get(absolute)
    if (!entry) {
      throw createMissingError({ filePath: absolute })
    }
    entry.mode = mode
  }

  return Object.freeze({
    mkdir,
    open,
    readFile,
    readdir,
    lstat,
    chmod,
  })
}
