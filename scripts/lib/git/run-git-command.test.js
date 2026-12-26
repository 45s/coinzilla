import assert from "node:assert/strict";
import test from "node:test";

import { runGitCommand } from "./run-git-command.js";

test("Git command runner preserves successful stdout without trimming", () => {
  const calls = [];
  const result = runGitCommand({
    cwd: "/fixture",
    args: ["diff", "--name-status", "-z"],
    execFileSyncImpl: (...args) => {
      calls.push(args);
      return "M\0scripts/example.js\0";
    },
  });

  assert.deepEqual(result, {
    status: 0,
    stdout: "M\0scripts/example.js\0",
    stderr: "",
    error: null,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "git");
  assert.deepEqual(calls[0][1], ["diff", "--name-status", "-z"]);
  assert.equal(calls[0][2].cwd, "/fixture");
  assert.equal(calls[0][2].encoding, "utf8");
  assert.deepEqual(calls[0][2].stdio, ["ignore", "pipe", "pipe"]);
});

test("Git command runner returns failure status and diagnostics without throwing", () => {
  const cause = Object.assign(new Error("git exited"), {
    status: 128,
    stdout: Buffer.from("partial output"),
    stderr: Buffer.from("not a repository"),
  });

  const result = runGitCommand({
    cwd: "/outside",
    args: ["rev-parse", "--show-toplevel"],
    execFileSyncImpl: () => {
      throw cause;
    },
  });

  assert.equal(result.status, 128);
  assert.equal(result.stdout, "partial output");
  assert.equal(result.stderr, "not a repository");
  assert.equal(result.error, cause);
});

test("Git command runner preserves platform-specific window handling when requested", () => {
  let options;
  runGitCommand({
    cwd: "/fixture",
    args: ["status", "--short"],
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 1024,
    windowsHide: true,
    execFileSyncImpl: (...parameters) => {
      const [, , suppliedOptions] = parameters;
      options = suppliedOptions;
      return "";
    },
  });

  assert.equal(options.windowsHide, true);
  assert.deepEqual(options.stdio, ["ignore", "pipe", "ignore"]);
  assert.equal(options.maxBuffer, 1024);
});

test("Git command runner normalizes failures without an exit status", () => {
  const cause = Object.assign(new Error("git executable is unavailable"), {
    code: "ENOENT",
  });

  const result = runGitCommand({
    cwd: "/fixture",
    args: ["status"],
    execFileSyncImpl: () => {
      throw cause;
    },
  });

  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "git executable is unavailable");
  assert.equal(result.error, cause);
});
