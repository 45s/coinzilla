import { readdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { runChildProcess } from "./lib/process/run-child-process.js";
import process from "node:process";
import { fileURLToPath } from "node:url";

const sourceDirectories = ["apps", "packages"];
const javascriptExtensions = new Set([".js", ".mjs", ".cjs"]);

function collectJavaScriptFiles({ directory }) {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(directory, entry.name);

      if (entry.isDirectory()) {
        return collectJavaScriptFiles({ directory: path });
      }

      if (entry.isFile() && javascriptExtensions.has(extname(entry.name))) {
        return [path];
      }

      return [];
    })
    .sort();
}

function checkJavaScriptSyntax({ files }) {
  for (const file of files) {
    const result = runChildProcess({
      command: process.execPath,
      args: ["--check", file],
      options: { stdio: "inherit" },
    });

    if (result.error) {
      process.stderr.write(`Could not check ${file}: ${result.error.message}\n`);
      return false;
    }

    if (result.status !== 0) {
      return false;
    }
  }

  process.stdout.write(`Checked ${files.length} JavaScript files.\n`);
  return true;
}

const isMainModule =
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);

if (isMainModule) {
  const root = process.cwd();
  const files = sourceDirectories.flatMap((directory) =>
    collectJavaScriptFiles({ directory: join(root, directory) }),
  );

  if (!checkJavaScriptSyntax({ files })) {
    process.exitCode = 1;
  }
}

export { collectJavaScriptFiles, checkJavaScriptSyntax };
