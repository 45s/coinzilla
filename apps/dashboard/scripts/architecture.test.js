import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const featureRoot = resolve(scriptDirectory, "../src/app/features");

function collectTypeScriptFiles({ directory }) {
  const entries = readdirSync(directory, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const filePath = join(directory, entry.name);
    if (entry.isDirectory()) {
      return collectTypeScriptFiles({ directory: filePath });
    }
    if (entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.(?:test|spec)\.tsx?$/.test(entry.name)) {
      return [filePath];
    }
    return [];
  });
}

function isCoreModule({ filePath }) {
  const segments = relative(featureRoot, filePath).split(sep);
  const namedModel = /(?:^|[\\/])(?:[a-z0-9-]*model)\\.tsx?$/.test(filePath);\n  return namedModel || segments.some((segment) => ["domain", "application", "core"].includes(segment));
}

function findBoundaryViolations({ filePath, source }) {
  const relativePath = relative(featureRoot, filePath);
  const violations = [];
  const frameworkImport = /(?:from\s*|import\s*\()\s*["'](?:@angular\/|rxjs(?:\/|["']))/;
  const infrastructureImport = /(?:from\s*|import\s*\()\s*["'][^"']*(?:\/infrastructure\/|\/adapters\/)/;
  const browserRuntime = /\b(?:window|document|navigator|localStorage|sessionStorage|WebSocket|HTMLElement|Element|MutationObserver|requestAnimationFrame|cancelAnimationFrame|fetch|setTimeout|clearTimeout)\b/;

  if (frameworkImport.test(source)) {
    violations.push(relativePath + ": imports Angular or RxJS in a framework-independent layer");
  }
  if (infrastructureImport.test(source)) {
    violations.push(relativePath + ": imports an infrastructure or adapter implementation inward");
  }
  if (browserRuntime.test(source)) {
    violations.push(relativePath + ": accesses browser/runtime APIs in a framework-independent layer");
  }
  return violations;
}

describe("Dashboard architecture boundaries", () => {
  it("keeps domain, application and core modules independent from Angular and infrastructure", () => {
    const sourceFiles = collectTypeScriptFiles({ directory: featureRoot });
    const coreFiles = sourceFiles.filter((filePath) => isCoreModule({ filePath }));
    const violations = coreFiles.flatMap((filePath) => findBoundaryViolations({
      filePath,
      source: readFileSync(filePath, "utf8"),
    }));

    assert.ok(coreFiles.length > 0, "The architecture check must discover Dashboard core modules.");
    assert.deepEqual(
      violations,
      [],
      "Framework-independent modules must not import Angular/RxJS, browser APIs, or outer adapters.",
    );
  });
});
