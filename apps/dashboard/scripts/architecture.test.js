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
  const namedModel = /(?:^|[\\/])(?:[a-z0-9-]*model)\.tsx?$/.test(filePath);
  return namedModel || segments.some((segment) => ["domain", "application", "core"].includes(segment));
}

function findBoundaryViolations({ filePath, source }) {
  const relativePath = relative(featureRoot, filePath);
  const violations = [];
  const frameworkImport = /(?:from\s*|import\s*(?:\(\s*)?)\s*["'](?:@angular\/|rxjs(?:\/|["']))/;
  const infrastructureImport = /(?:from\s*|import\s*\()\s*["'][^"']*(?:\/(?:infrastructure|adapters|api|realtime|page|component)(?:\/|\.|["']))/;
  const browserRuntime = /\b(?:window|document|location|navigator|localStorage|sessionStorage|WebSocket|XMLHttpRequest|EventSource|HTMLElement|Element|MutationObserver|requestAnimationFrame|cancelAnimationFrame|fetch|setTimeout|clearTimeout|setInterval|clearInterval)\b/;

  if (frameworkImport.test(source)) {
    violations.push(`${relativePath}: imports Angular or RxJS in a framework-independent layer`);
  }
  if (infrastructureImport.test(source)) {
    violations.push(`${relativePath}: imports an infrastructure or adapter implementation inward`);
  }
  if (browserRuntime.test(source)) {
    violations.push(`${relativePath}: accesses browser/runtime APIs in a framework-independent layer`);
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
  it("keeps operator command eligibility in one shared application use case", () => {
    const sourceFiles = collectTypeScriptFiles({ directory: featureRoot });
    const commandUseCases = sourceFiles
      .filter((filePath) => relative(featureRoot, filePath).split(sep).join("/")
        .endsWith("operator/application/prepare-operator-command.ts"));

    assert.deepEqual(
      commandUseCases.map((filePath) => relative(featureRoot, filePath).split(sep).join("/")),
      ["operator/application/prepare-operator-command.ts"],
      "Bots and Operator must share one canonical command-preparation use case.",
    );

    const botsPage = readFileSync(resolve(featureRoot, "bots/page.ts"), "utf8");
    const operatorPage = readFileSync(resolve(featureRoot, "operator/page.ts"), "utf8");
    const duplicatedEligibility = /const requiresSymbol|selectedSymbol\\?\\.trim\\(\\)\\.toUpperCase|market\\.symbol === symbol && market\\.enabled/;

    assert.match(botsPage, /prepareOperatorCommand/, "Bots must delegate command eligibility to the application use case.");
    assert.match(operatorPage, /prepareOperatorCommand/, "Operator must delegate command eligibility to the application use case.");
    assert.doesNotMatch(botsPage, duplicatedEligibility, "Bots must not duplicate command-specific validation or market eligibility.");
    assert.doesNotMatch(operatorPage, duplicatedEligibility, "Operator must not duplicate command-specific validation or market eligibility.");
  });

  it("keeps authoritative runtime payload validation in the shared Bots view model", () => {
    const botsViewModel = readFileSync(resolve(featureRoot, "bots/view-model.ts"), "utf8");
    const overview = readFileSync(resolve(featureRoot, "overview/overview.ts"), "utf8");

    assert.match(botsViewModel, /export function isCompleteBotsRuntimeStatusPayload/, "The Bots view model must own the complete runtime payload contract.");
    assert.match(overview, /isCompleteBotsRuntimeStatusPayload/, "Overview must consume the shared runtime payload contract.");
    assert.doesNotMatch(overview, /function isRuntimeStatusPayload/, "Overview must not define a duplicate runtime payload validator.");
  });

});
