import assert from "node:assert/strict";
import test from "node:test";

import { runChildProcess } from "./run-child-process.js";

test("child process runner forwards command, arguments, and execution options", () => {
  const calls = [];
  const result = runChildProcess({
    command: process.execPath,
    args: ["--version"],
    options: {
      cwd: "/fixture",
      encoding: "utf8",
      stdio: "pipe",
    },
    spawnSyncImpl: (...parameters) => {
      calls.push(parameters);
      return {
        status: 0,
        signal: null,
        stdout: "v24.0.0",
        stderr: "",
        error: undefined,
      };
    },
  });

  assert.equal(calls.length, 1, "the runner must start exactly one child process");
  assert.equal(calls[0][0], process.execPath, "the runner must preserve the requested executable");
  assert.deepEqual(
    calls[0][1],
    ["--version"],
    "the runner must preserve argument boundaries without shell parsing",
  );
  assert.deepEqual(
    calls[0][2],
    {
      cwd: "/fixture",
      encoding: "utf8",
      stdio: "pipe",
    },
    "the runner must forward process options unchanged",
  );
  assert.deepEqual(
    result,
    {
      status: 0,
      signal: null,
      stdout: "v24.0.0",
      stderr: "",
      error: null,
    },
    "the runner must normalize successful process results",
  );
});

test("child process runner preserves signal termination and partial output", () => {
  const cause = Object.assign(new Error("terminated"), {
    status: null,
    signal: "SIGTERM",
    stdout: Buffer.from("partial"),
    stderr: Buffer.from("stopped"),
  });
  const result = runChildProcess({
    command: "node",
    args: ["script.js"],
    spawnSyncImpl: () => ({
      status: null,
      signal: "SIGTERM",
      stdout: Buffer.from("partial"),
      stderr: Buffer.from("stopped"),
      error: cause,
    }),
  });

  assert.equal(result.status, null, "a signal-terminated process must not be reported as a successful exit");
  assert.equal(result.signal, "SIGTERM", "the terminating signal must remain observable");
  assert.equal(result.stdout, "partial", "partial standard output must be retained after failure");
  assert.equal(result.stderr, "stopped", "partial standard error must be retained after failure");
  assert.equal(result.error, cause, "the original spawn error must remain available");
});


test("child process runner preserves a non-zero exit status without a spawn error", () => {
  const result = runChildProcess({
    command: "node",
    args: ["failing-script.js"],
    spawnSyncImpl: () => ({
      status: 2,
      signal: null,
      stdout: "diagnostic output",
      stderr: "script failed",
      error: undefined,
    }),
  });

  assert.equal(result.status, 2, "the child process exit code must remain available to callers");
  assert.equal(result.signal, null, "a normal non-zero exit must not be misreported as signal termination");
  assert.equal(result.error, null, "a child process that starts and exits non-zero must not be reported as a spawn failure");
  assert.equal(result.stdout, "diagnostic output", "successful process startup must preserve diagnostic standard output");
  assert.equal(result.stderr, "script failed", "successful process startup must preserve diagnostic standard error");
});

test("child process runner reports unavailable executables", () => {
  const cause = Object.assign(new Error("spawn ENOENT"), {
    code: "ENOENT",
  });
  const result = runChildProcess({
    command: "missing-executable",
    args: [],
    spawnSyncImpl: () => ({
      error: cause,
      status: null,
      signal: null,
      stdout: null,
      stderr: null,
    }),
  });

  assert.equal(result.status, null, "an unavailable executable must not be represented as a zero exit");
  assert.equal(result.error, cause, "the spawn failure must be retained for diagnostics");
  assert.equal(result.stdout, "", "missing process output must normalize to an empty string");
  assert.equal(result.stderr, "", "missing process diagnostics must normalize to an empty string");
});
