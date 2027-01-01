import { isDirectExecution } from "./cli-identity.js";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

import { runGitCommand } from "./lib/git/run-git-command.js";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const javascriptExtensions = /\.(?:js|mjs|cjs)$/i;
const strictRules = {
  complexity: ["error", { max: 15 }],
  "max-params": ["error", 1],
  "max-lines-per-function": [
    "error",
    {
      max: 60,
      skipBlankLines: true,
      skipComments: true,
    },
  ],
  "max-statements": ["error", 30],
  "max-depth": ["error", 3],
  "max-nested-callbacks": ["error", 2],
};

const harvesterStrictRules = {
  "max-lines": [
    "error",
    {
      max: 600,
      skipBlankLines: true,
      skipComments: true,
    },
  ],
};

function runGit({ cwd, args }) {
  const result = runGitCommand({
    cwd,
    args,
  });
  if (result.error) {
    throw result.error;
  }
  return result.stdout;
}

/**
 * Parse Git's NUL-delimited name-status output and keep JavaScript destinations.
 *
 * @param {{ output: string }} input
 * @returns {string[]}
 */
export function parseChangedPaths({ output }) {
  const entries = output.split("\0");
  const paths = new Set();

  for (let index = 0; index < entries.length;) {
    const status = entries[index];
    index += 1;

    if (!status) {
      continue;
    }

    const isRenameOrCopy = status.startsWith("R") || status.startsWith("C");
    if (isRenameOrCopy) {
      if (!entries[index] || !entries[index + 1]) {
        throw new Error(`Git returned an incomplete ${status} file-status record.`);
      }
      index += 1;
    }

    const changedPath = entries[index];
    index += 1;

    if (!changedPath && status !== "D") {
      throw new Error(`Git returned an incomplete ${status} file-status record.`);
    }

    if (
      changedPath
      && /^(?:A|C|M|R|T)/.test(status)
      && javascriptExtensions.test(changedPath)
    ) {
      paths.add(changedPath);
    }
  }

  return [...paths].toSorted();
}

/**
 * Resolve the common ancestor and return changed JavaScript destination paths.
 *
 * @param {{ cwd: string, baseRef: string, headRef: string }} input
 * @returns {Promise<string[]>}
 */
function resolveMergeBase({ cwd, baseRef, headRef }) {
  try {
    return runGit({
      cwd,
      args: ["merge-base", baseRef, headRef],
    }).trim();
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    throw new Error(
      `Unable to determine merge base between "${baseRef}" and "${headRef}". Fetch the target branch and complete Git history. Git reported: ${detail}`,
      { cause: error },
    );
  }
}

function getGitChangedOutputs({ cwd, mergeBase, headRef }) {
  try {
    const diffArguments = [
      "diff",
      "--name-status",
      "-z",
      "--find-renames",
      "--find-copies",
      "--find-copies-harder",
      "--diff-filter=ACMRT",
    ];
    return {
      changed: runGit({
        cwd,
        args: [...diffArguments, mergeBase, headRef],
      }),
      workingTree: runGit({
        cwd,
        args: [...diffArguments, headRef],
      }),
      untracked: runGit({
        cwd,
        args: ["ls-files", "--others", "--exclude-standard", "-z"],
      }),
    };
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    throw new Error(
      `Unable to compare changed files from merge base "${mergeBase}" to "${headRef}". Git reported: ${detail}`,
      { cause: error },
    );
  }
}

export async function getChangedFiles({ cwd, baseRef, headRef }) {
  if (!baseRef || !headRef) {
    throw new Error("Both base and head Git refs are required for strict changed-file lint.");
  }

  const mergeBase = resolveMergeBase({
    cwd,
    baseRef,
    headRef,
  });
  if (!mergeBase) {
    throw new Error(
      `Git returned an empty merge base for "${baseRef}" and "${headRef}". Strict lint cannot continue.`,
    );
  }

  const outputs = getGitChangedOutputs({
    cwd,
    mergeBase,
    headRef,
  });
  const changed = parseChangedPaths({
    output: outputs.changed + outputs.workingTree,
  });
  const untracked = outputs.untracked
    .split("\0")
    .filter((path) => path && javascriptExtensions.test(path));

  return [...new Set([...changed, ...untracked])].toSorted();
}

/**
 * Extend canonical workspace rules with strict changed-file and Harvester module-size policies.
 *
 * @param {{ cwd?: string }} input
 * @returns {ESLint}
 */
export function createStrictESLint({ cwd = repositoryRoot } = {}) {
  return new ESLint({
    cwd,
    overrideConfig: [
      {
        rules: strictRules,
      },
      {
        files: ["apps/harvester/**/*.{js,mjs,cjs}"],
        // These canonical HSR scenario catalogs are intentionally consolidated; other strict rules still apply.
        ignores: [
          "**/*.test.js",
          "**/*.spec.js",
          "apps/harvester/test/scenarios/legacy-position-reducer/executors/production-simple-cycle.js",
          "apps/harvester/test/scenarios/legacy-position-reducer/runtime-scenario.js",
        ],
        rules: harvesterStrictRules,
      },
    ],
  });
}

/**
 * Lint each selected file in its entirety; ignored or unprocessable files remain failures.
 *
 * @param {{ files: string[], cwd?: string }} input
 * @returns {Promise<{ errorCount: number, warningCount: number, results: object[] }>}
 */
export async function lintChangedFiles({ files, cwd = repositoryRoot }) {
  if (files.length === 0) {
    return {
      errorCount: 0,
      warningCount: 0,
      results: [],
    };
  }

  const eslint = createStrictESLint({ cwd });
  const results = await eslint.lintFiles(files.map((file) => resolve(cwd, file)));
  let errorCount = 0;
  let warningCount = 0;
  for (const result of results) {
    errorCount += result.errorCount;
    warningCount += result.warningCount;
  }

  return {
    errorCount,
    warningCount,
    results,
  };
}

async function run() {
  const cwd = process.cwd();
  const baseRef = process.env.LINT_CHANGED_BASE_REF || "origin/develop";
  const headRef = process.env.LINT_CHANGED_HEAD_REF || "HEAD";
  const files = await getChangedFiles({
    cwd,
    baseRef,
    headRef,
  });

  if (files.length === 0) {
    process.stdout.write(
      `No changed JavaScript files to lint (merge base of ${baseRef} and ${headRef}).\n`,
    );
    return;
  }

  process.stdout.write(
    `Strictly linting ${files.length} changed JavaScript file(s) against the merge base of ${baseRef} and ${headRef}.\n`,
  );

  const { errorCount, warningCount, results } = await lintChangedFiles({
    cwd,
    files,
  });
  const eslint = createStrictESLint({ cwd });
  const formatter = await eslint.loadFormatter("stylish");
  const formatted = formatter.format(results);

  if (formatted) {
    process.stdout.write(formatted);
  }

  if (errorCount > 0 || warningCount > 0) {
    process.stderr.write(
      `Strict changed-file ESLint failed: ${errorCount} error(s), ${warningCount} warning(s).\n`,
    );
    process.exitCode = 1;
    return;
  }

  process.stdout.write(
    `Strict changed-file ESLint passed for ${files.length} file(s).\n`,
  );
}

const isMainModule = isDirectExecution({ moduleUrl: import.meta.url });

if (isMainModule) {
  run().catch((error) => {
    process.stderr.write(`Strict changed-file ESLint could not run: ${error.message}\n`);
    process.exitCode = 1;
  });
}
