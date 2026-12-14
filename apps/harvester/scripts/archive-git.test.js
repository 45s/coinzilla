import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";

import { runArchiveGit } from "./archive-git.js";

function createChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  return child;
}

test("captures command output and invokes Git with safe process options", async () => {
  const child = createChild();
  let invocation;
  const result = runArchiveGit(["status", "--short"], {
    cwd: "/fixture",
    spawnImpl: (...args) => {
      invocation = args;
      return child;
    },
  });

  child.stdout.write("  clean\n");
  child.stderr.write("ignored on success");
  child.emit("close", 0);

  assert.equal(await result, "clean", "successful commands must return trimmed stdout");
  assert.equal(invocation[0], "git", "archive commands must execute Git directly");
  assert.deepEqual(invocation[1], ["status", "--short"], "Git arguments must be passed as an argument array");
  assert.deepEqual(invocation[2], {
    cwd: "/fixture",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  }, "Git child processes must hide windows and capture both output streams");
});

test("streams clone and push progress to the injected stderr writer", async () => {
  const child = createChild();
  const progress = [];
  const result = runArchiveGit(["push", "origin", "HEAD"], {
    spawnImpl: () => child,
    writeProgress: (chunk) => progress.push(chunk),
  });

  child.stdout.write(" pushed\n");
  child.stderr.write("remote: receiving objects\n");
  child.emit("close", 0);

  assert.equal(await result, "pushed", "push output must be trimmed before returning");
  assert.deepEqual(progress, ["remote: receiving objects\n"], "progress output must not be swallowed by the command runner");
});

test("includes captured stderr in nonzero command failures", async () => {
  const child = createChild();
  const result = runArchiveGit(["status"], {
    spawnImpl: () => child,
  });

  child.stderr.write("not a repository");
  child.emit("close", 128);

  await assert.rejects(
    result,
    /git status failed with exit code 128: not a repository/,
    "nonzero commands must include the exit code and captured stderr",
  );
});

test("propagates spawn failures without rewriting the original error", async () => {
  const child = createChild();
  const result = runArchiveGit(["fetch"], {
    spawnImpl: () => child,
  });
  const failure = Object.assign(new Error("git executable unavailable"), {
    code: "ENOENT",
  });

  child.emit("error", failure);

  await assert.rejects(result, (error) => error === failure, "spawn errors must propagate unchanged");
});
