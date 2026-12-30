import assert from "node:assert/strict";
import ts from "typescript";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(scriptDirectory, "../src/app");
const featureRoot = resolve(appRoot, "features");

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

function isOperatorCommandUseCase(filePath) {
  return relative(featureRoot, filePath).split(sep).join("/")
    .endsWith("operator/application/prepare-operator-command.ts");
}

function normalizeFeaturePath(filePath) {
  return relative(featureRoot, filePath).split(sep).join("/");
}


function readTypeScriptSource({ filePath }) {
  return ts.createSourceFile(
    filePath,
    readFileSync(filePath, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
}

const RUNTIME_GLOBALS = new Set([
  "window", "document", "navigator", "localStorage", "sessionStorage",
  "Window", "Document", "Storage", "Crypto", "crypto", "Clipboard", "HTMLElement",
  "MessageEvent", "CloseEvent", "Event", "EventTarget", "AbortController", "Blob", "File", "FileReader",
  "FormData", "Request", "Response", "Headers", "URL",
  "WebSocket", "EventSource", "XMLHttpRequest", "MutationObserver",
  "requestAnimationFrame", "cancelAnimationFrame", "fetch",
  "setTimeout", "clearTimeout", "setInterval", "clearInterval",
]);

const PRESENTATION_RUNTIME_GLOBALS = new Set([
  "window", "document", "navigator", "localStorage", "sessionStorage",
  "Storage", "crypto", "Crypto", "Clipboard", "Blob", "File", "FileReader",
  "FormData", "Request", "Response", "Headers", "URL",
  "WebSocket", "MessageEvent", "CloseEvent", "EventSource", "XMLHttpRequest",
  "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame",
  "fetch", "setTimeout", "clearTimeout", "setInterval", "clearInterval",
]);

function hasDecorator({ sourceFile, decoratorName }) {
  let found = false;
  function visit(node) {
    if (ts.canHaveDecorators(node)) {
      const decorators = ts.getDecorators(node) ?? [];
      found = decorators.some(({ expression }) => ts.isCallExpression(expression)
        && ts.isIdentifier(expression.expression)
        && expression.expression.text === decoratorName);
    }
    if (!found) {
      ts.forEachChild(node, visit);
    }
  }
  visit(sourceFile);
  return found;
}

function isPropertyNameIdentifier(node) {
  const { parent } = node;
  return (ts.isPropertyAccessExpression(parent) && parent.name === node)
    || (ts.isPropertyAssignment(parent) && parent.name === node)
    || (ts.isMethodDeclaration(parent) && parent.name === node)
    || (ts.isPropertyDeclaration(parent) && parent.name === node)
    || (ts.isPropertySignature(parent) && parent.name === node)
    || (ts.isQualifiedName(parent) && parent.right === node);
}

function containsRuntimeEffect({ sourceFile, forbiddenGlobals = RUNTIME_GLOBALS }) {
  let found = false;
  function visit(node) {
    if (ts.isIdentifier(node) && forbiddenGlobals.has(node.text) && !isPropertyNameIdentifier(node)) {
      found = true;
      return;
    }
    if (!found) {
      ts.forEachChild(node, visit);
    }
  }
  visit(sourceFile);
  return found;
}

function findPresentationViolations({ filePath, sourceFile }) {
  const violations = [];
  const relativePath = relative(featureRoot, filePath);
  if (containsRuntimeEffect({
    sourceFile,
    forbiddenGlobals: PRESENTATION_RUNTIME_GLOBALS,
  })) {
    violations.push(`${relativePath}: Angular presentation must delegate browser/runtime effects to platform adapters`);
  }
  for (const specifier of getModuleSpecifiers({ sourceFile })) {
    if (specifier === "rxjs" || specifier.startsWith("rxjs/") || specifier === "@angular/common/http") {
      violations.push(`${relativePath}: Angular presentation must not own HTTP or RxJS transport`);
    }
  }
  return violations;
}

function getModuleLayer({ filePath, sourceFile }) {
  const relativePath = relative(resolve(scriptDirectory, "../src/app"), filePath);
  const segments = relativePath.split(sep);
  if (segments.includes("domain")) {
    return "domain";
  }
  if (segments.includes("application")) {
    return "application";
  }
  if (segments.includes("core")) {
    return "core";
  }
  if (segments.includes("platform") || segments.includes("infrastructure") || segments.includes("adapters")) {
    return "infrastructure";
  }
  if (hasDecorator({
    sourceFile,
    decoratorName: "Component",
  })) {
    return "presentation";
  }
  if (hasDecorator({
    sourceFile,
    decoratorName: "Injectable",
  }) || containsRuntimeEffect({ sourceFile })) {
    return "infrastructure";
  }
  if (/(?:^|[\\/])contracts\.tsx?$/i.test(filePath)) {
    return "contracts";
  }
  return segments.length === 1 ? "composition" : "core";
}

function getModuleSpecifiers({ sourceFile }) {
  const specifiers = [];
  for (const statement of sourceFile.statements) {
    const isModuleDeclaration = ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement);
    if (isModuleDeclaration && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
      specifiers.push(statement.moduleSpecifier.text);
    }
  }
  function visit(node) {
    const isDynamicImport = ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length === 1
      && ts.isStringLiteral(node.arguments[0]);
    if (isDynamicImport) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return specifiers;
}

function resolveImportedSource({ specifier, importerPath }) {
  if (!specifier.startsWith(".")) {
    return null;
  }
  const resolution = ts.resolveModuleName(
    specifier,
    importerPath,
    {
      module: ts.ModuleKind.Preserve,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
    },
    ts.sys,
  ).resolvedModule;
  return resolution?.resolvedFileName ?? null;
}

function createSourceMap({ sourceFiles }) {
  const sourceByPath = new Map();
  for (const filePath of sourceFiles) {
    sourceByPath.set(resolve(filePath), readTypeScriptSource({ filePath }));
  }
  return sourceByPath;
}

function createLayerMap({ sourceByPath }) {
  const layers = new Map();
  for (const [filePath, sourceFile] of sourceByPath) {
    layers.set(filePath, getModuleLayer({
      filePath,
      sourceFile,
    }));
  }
  return layers;
}

function isFrameworkIndependentLayer(layer) {
  return ["domain", "application", "core", "contracts"].includes(layer);
}

function isFrameworkSpecifier(specifier) {
  return specifier.startsWith("@angular/") || specifier === "rxjs" || specifier.startsWith("rxjs/");
}

function getForbiddenDependencyLayers(layer) {
  switch (layer) {
    case "domain":
      return ["application", "infrastructure", "presentation"];
    case "application":
      return ["infrastructure", "presentation"];
    case "core":
      return ["application", "infrastructure", "presentation"];
    case "contracts":
      return ["infrastructure", "presentation"];
    case "infrastructure":
      return ["presentation"];
    default:
      return [];
  }
}

function findModuleImportViolations({ filePath, sourceFile, layers }) {
  const layer = layers.get(filePath);
  const relativePath = relative(featureRoot, filePath);
  const violations = [];
  for (const specifier of getModuleSpecifiers({ sourceFile })) {
    if (isFrameworkIndependentLayer(layer) && isFrameworkSpecifier(specifier)) {
      violations.push(`${relativePath}: ${layer} imports framework package ${specifier}`);
      continue;
    }
    const importedPath = resolveImportedSource({
      specifier,
      importerPath: filePath,
    });
    if (!importedPath) {
      continue;
    }
    const resolvedPath = resolve(importedPath);
    if (!layers.has(resolvedPath)) {
      continue;
    }
    const dependencyLayer = layers.get(resolvedPath);
    const forbidden = getForbiddenDependencyLayers(layer);
    if (forbidden.includes(dependencyLayer)) {
      violations.push(`${relativePath}: ${layer} depends on ${dependencyLayer} module ${relative(featureRoot, resolvedPath)}`);
    }
  }
  return violations;
}

function findModuleViolations({ filePath, sourceFile, layers }) {
  const layer = layers.get(filePath);
  const violations = [];
  if (isFrameworkIndependentLayer(layer) && containsRuntimeEffect({ sourceFile })) {
    violations.push(`${relative(featureRoot, filePath)}: framework-independent core contains a browser/runtime dependency`);
  }
  if (layer === "presentation") {
    violations.push(...findPresentationViolations({
      filePath,
      sourceFile,
    }));
  }
  return [
    ...violations,
    ...findModuleImportViolations({
      filePath,
      sourceFile,
      layers,
    }),
  ];
}

function findDependencyDirectionViolations({ sourceFiles }) {
  const sourceByPath = createSourceMap({ sourceFiles });
  const layers = createLayerMap({ sourceByPath });
  const violations = [];
  for (const [filePath, sourceFile] of sourceByPath) {
    violations.push(...findModuleViolations({
      filePath,
      sourceFile,
      layers,
    }));
  }
  return violations;
}

describe("Dashboard dependency graph", () => {
  it("enforces dependency direction using resolved TypeScript imports across every feature", () => {
    const sourceFiles = collectTypeScriptFiles({ directory: resolve(scriptDirectory, "../src/app") });
    const violations = findDependencyDirectionViolations({ sourceFiles });
    assert.deepEqual(
      violations,
      [],
      "Domain and application modules must depend inward; infrastructure must not depend on Angular presentation modules.",
    );
  });

  it("detects direct browser globals without treating property names as runtime access", () => {
    const directAccess = ts.createSourceFile(
      "component.ts",
      "const value = window.localStorage;",
      ts.ScriptTarget.Latest,
      true,
    );
    const propertyNamesOnly = ts.createSourceFile(
      "component.ts",
      "const view = { document: 'label' }; class Example { readonly document = view; }",
      ts.ScriptTarget.Latest,
      true,
    );

    assert.equal(containsRuntimeEffect({ sourceFile: directAccess }), true);
    assert.equal(containsRuntimeEffect({ sourceFile: propertyNamesOnly }), false);
  });

  it("recognizes Angular presentation and infrastructure decorators from TypeScript syntax", () => {
    const component = ts.createSourceFile(
      "component.ts",
      "@Component({ standalone: true }) export class ExampleComponent {}",
      ts.ScriptTarget.Latest,
      true,
    );
    const adapter = ts.createSourceFile(
      "adapter.ts",
      "@Injectable({ providedIn: 'root' }) export class ExampleAdapter {}",
      ts.ScriptTarget.Latest,
      true,
    );
    assert.equal(
      hasDecorator({
        sourceFile: component,
        decoratorName: "Component",
      }),
      true,
      "The analyzer must discover presentation modules from Angular component decorators.",
    );
    assert.equal(
      hasDecorator({
        sourceFile: adapter,
        decoratorName: "Injectable",
      }),
      true,
      "The analyzer must discover infrastructure adapters from Angular injectable decorators.",
    );
  });
});

describe("Dashboard shell boundaries", () => {
  it("keeps navigation and theme policies pure and browser effects in the platform adapter", () => {
    const app = readFileSync(resolve(appRoot, "app.ts"), "utf8");
    const model = readFileSync(resolve(appRoot, "app-model.ts"), "utf8");
    const themeAdapter = readFileSync(resolve(appRoot, "platform/dashboard-theme.ts"), "utf8");

    assert.match(app, /getDashboardActiveLabel/, "The shell must delegate navigation projections.");
    assert.match(app, /selectDashboardSection/, "The shell must delegate section transitions.");
    assert.match(app, /createBrowserDashboardThemePort/, "The shell must delegate browser theme effects.");
    assert.match(model, /export function getDashboardHistoryResource/, "History resource routing must live outside Angular.");
    assert.match(model, /export function isDashboardPrimaryTabActive/, "Navigation tab activation must live outside Angular.");
    assert.doesNotMatch(app, /window|document|localStorage|Storage/, "The root Angular component must not access browser APIs directly.");
    assert.match(themeAdapter, /export function createBrowserDashboardThemePort/, "Theme persistence and DOM updates must live in infrastructure.");
  });
});

describe("GitHub PR label boundaries", () => {
  it("keeps label persistence contracts and selectors browser-independent", () => {
    const page = readFileSync(resolve(featureRoot, "github-prs/page.ts"), "utf8");
    const labelStore = readFileSync(resolve(featureRoot, "github-prs/label-store.ts"), "utf8");
    const refreshUseCase = readFileSync(resolve(featureRoot, "github-prs/application/refresh-dashboard.ts"), "utf8");

    assert.match(refreshUseCase, /createGitHubPullRequestsDashboardRefresher/, "Refresh concurrency must live in the application layer.");
    assert.match(page, /dashboardRefresher[.]refresh/, "The component must delegate refresh concurrency to the application layer.");
    assert.doesNotMatch(page, /refreshInFlight/, "The component must not own the refresh single-flight policy.");
    assert.match(labelStore, /export function labelsForPullRequest/, "Assigned-label projection must live in the label store.");
    assert.match(labelStore, /export function isLabelAssignedToPullRequest/, "Label membership policy must live in the label store.");
    assert.match(labelStore, /export function countPullRequestsWithUnavailableCommits/, "Unavailable-commit counting must live outside Angular.");
    assert.doesNotMatch(labelStore, /\bStorage\b|\bcrypto\b|localStorage/, "The label store must not depend on browser APIs.");
    assert.match(page, /browserActions[.]createId\(\)/, "Label identity generation must use the browser infrastructure adapter.");
    assert.match(page, /labelsForPullRequest|isLabelAssignedToPullRequest/, "The component must delegate label selectors.");
    assert.match(page, /countPullRequestsWithUnavailableCommits/, "The component must delegate unavailable-commit counting.");
  });
});

describe("Exchange realtime boundaries", () => {
  it("delegates socket lifecycle and event interpretation to tested framework-independent modules", () => {
    const exchangeApi = readFileSync(resolve(featureRoot, "exchanges/api.ts"), "utf8");
    const exchangeRealtime = readFileSync(resolve(featureRoot, "exchanges/realtime.ts"), "utf8");

    assert.match(exchangeApi, /createReconnectingWebSocket/, "Exchanges must use the shared socket lifecycle adapter.");
    assert.match(exchangeApi, /parseExchangeAccountsMessage/, "Exchanges must delegate protocol parsing.");
    assert.doesNotMatch(
      exchangeApi,
      /addEventListener|setTimeout|setInterval|JSON\.parse|RECONNECT_DELAYS_MS/,
      "The exchange adapter must not own transport listeners, timers, or payload parsing.",
    );
    assert.match(exchangeRealtime, /export function exchangeReconnectDelayMs/, "Retry delay policy must be framework-independent.");
    assert.match(exchangeRealtime, /export function exchangeReconnectStatus/, "Reconnect exhaustion policy must be framework-independent.");
  });
});

describe("Operator application boundaries", () => {
  it("keeps command eligibility, request errors, and submission in application use cases", () => {
    const sourceFiles = collectTypeScriptFiles({ directory: featureRoot });
    const commandUseCases = sourceFiles.filter(isOperatorCommandUseCase);
    const botsPage = readFileSync(resolve(featureRoot, "bots/page.ts"), "utf8");
    const operatorPage = readFileSync(resolve(featureRoot, "operator/page.ts"), "utf8");
    const operatorErrorMapper = readFileSync(resolve(featureRoot, "operator/application/describe-error.ts"), "utf8");
    const operatorCommandUseCase = readFileSync(resolve(featureRoot, "operator/application/submit-operator-command.ts"), "utf8");
    const duplicatedEligibility = /const requiresSymbol|selectedSymbol.{0,8}trim|market[.]symbol === symbol && market[.]enabled/;

    assert.deepEqual(
      commandUseCases.map(normalizeFeaturePath),
      ["operator/application/prepare-operator-command.ts"],
      "Bots and Operator must share one canonical command-preparation use case.",
    );
    assert.match(botsPage, /prepareOperatorCommand/, "Bots must delegate command eligibility.");
    assert.match(operatorPage, /prepareOperatorCommand/, "Operator must delegate command eligibility.");
    assert.doesNotMatch(botsPage, duplicatedEligibility, "Bots must not duplicate command validation.");
    assert.doesNotMatch(operatorPage, duplicatedEligibility, "Operator must not duplicate command validation.");
    assert.match(operatorErrorMapper, /export function describeOperatorRequestError/, "Request errors must be interpreted outside Angular.");
    assert.match(botsPage, /describeOperatorRequestError/, "Bots must share the framework-independent error policy.");
    assert.match(operatorPage, /describeOperatorRequestError/, "Operator must share the framework-independent error policy.");
    assert.doesNotMatch(botsPage, /HttpErrorResponse|private describeError/, "Bots must not interpret Angular HTTP errors.");
    assert.doesNotMatch(operatorPage, /HttpErrorResponse|private describeError/, "Operator must not interpret Angular HTTP errors.");
    assert.match(operatorCommandUseCase, /export async function submitOperatorCommand/, "Command submission must live in an application use case.");
    assert.match(botsPage, /submitOperatorCommand/, "Bots must delegate command submission.");
    assert.match(operatorPage, /submitOperatorCommand/, "Operator must delegate command submission.");
    assert.doesNotMatch(botsPage, /createOperatorCommandRequest|Date[.]now\(\)|Math[.]random\(\)/, "Bots must not build request identities or payloads.");
    assert.doesNotMatch(operatorPage, /createOperatorCommandRequest|Date[.]now\(\)|Math[.]random\(\)/, "Operator must not build request identities or payloads.");
    assert.doesNotMatch(botsPage, /firstValueFrom|from ['"]rxjs['"]/, "Bots must not own RxJS transport conversion.");
    assert.doesNotMatch(operatorPage, /firstValueFrom|from ['"]rxjs['"]|Promise[.]all/, "Operator must not own transport conversion or workspace orchestration.");
  });

  it("loads the Operator workspace through the application and Promise-based API ports", () => {
    const operatorPage = readFileSync(resolve(featureRoot, "operator/page.ts"), "utf8");
    const operatorWorkspaceUseCase = readFileSync(resolve(featureRoot, "operator/application/load-operator-workspace.ts"), "utf8");
    const operatorApi = readFileSync(resolve(featureRoot, "operator/api.ts"), "utf8");

    assert.match(operatorWorkspaceUseCase, /export async function loadOperatorWorkspace/, "Workspace loading must live in the application layer.");
    assert.match(operatorApi, /loadOperatorWorkspace/, "The Angular API adapter must delegate workspace loading.");
    assert.match(operatorApi, /executeCommand/, "The Angular API adapter must expose a Promise-based command boundary.");
    assert.match(operatorPage, /loadWorkspace/, "Operator must use the application workspace workflow.");
  });
});

describe("Overview presentation boundaries", () => {
  it("uses Promise-based transport and framework-independent health projections", () => {
    const overviewPage = readFileSync(resolve(featureRoot, "overview/overview.ts"), "utf8");
    const overviewModel = readFileSync(resolve(featureRoot, "overview/view-model.ts"), "utf8");

    assert.match(overviewPage, /loadStatusSnapshot/, "Overview must consume the Promise-based Operator API adapter.");
    assert.doesNotMatch(overviewPage, /firstValueFrom|from ['"]rxjs['"]/, "Overview must not own RxJS transport conversion.");
    assert.match(overviewModel, /export function countConnectedServices/, "Health counts must live outside Angular.");
    assert.match(overviewPage, /countConnectedServices/, "Overview must delegate health projections.");
  });

  it("uses the shared authoritative Bots runtime payload contract", () => {
    const botsViewModel = readFileSync(resolve(featureRoot, "bots/view-model.ts"), "utf8");
    const overview = readFileSync(resolve(featureRoot, "overview/overview.ts"), "utf8");

    assert.match(botsViewModel, /export function isCompleteBotsRuntimeStatusPayload/, "The Bots view model must own the complete runtime payload contract.");
    assert.match(overview, /isCompleteBotsRuntimeStatusPayload/, "Overview must consume the shared runtime payload contract.");
    assert.doesNotMatch(overview, /function isRuntimeStatusPayload/, "Overview must not define a duplicate runtime payload validator.");
  });
});

describe("Market Screener application boundaries", () => {
  it("keeps filter, label, request-error, and persistence policies outside its component", () => {
    const model = readFileSync(resolve(featureRoot, "market-screener/model.ts"), "utf8");
    const page = readFileSync(resolve(featureRoot, "market-screener/page.ts"), "utf8");
    const api = readFileSync(resolve(featureRoot, "market-screener/api.ts"), "utf8");
    const errorMapper = readFileSync(resolve(featureRoot, "market-screener/application/describe-error.ts"), "utf8");

    assert.match(model, /export function filterMarketRows/, "Market filtering must live in the framework-independent model.");
    assert.match(model, /export function prepareMarketLabel/, "Market label validation must live in the framework-independent model.");
    assert.match(model, /export function createScreenerPreset/, "Preset creation must live in the framework-independent model.");
    assert.match(model, /export function countActiveScreenerFilters/, "Active-filter counting must live in the framework-independent model.");
    assert.match(model, /export function reconcileMarketMovementFilter/, "Movement-window transitions must live in the framework-independent model.");
    assert.match(model, /export function createMarketLabelId/, "Label identity formatting must live in the framework-independent model.");
    assert.match(errorMapper, /export function describeMarketScreenerRequestError/, "Request errors must be interpreted outside Angular.");
    assert.match(api, /loadBitunixFuturesMarkets\(\): Promise/, "The API adapter must expose a Promise-based market gateway.");
    assert.match(page, /filterMarketRows/, "The component must delegate filtering.");
    assert.match(page, /countActiveScreenerFilters/, "The component must delegate active-filter counting.");
    assert.match(page, /reconcileMarketMovementFilter/, "The component must delegate movement-window transitions.");
    assert.match(page, /createMarketLabelId/, "The component must delegate label identity formatting.");
    assert.match(page, /describeMarketScreenerRequestError/, "The component must delegate request error interpretation.");
    assert.doesNotMatch(page, /firstValueFrom|HttpErrorResponse|requestErrorMessage/, "The component must not own transport conversion or HTTP error policy.");
    assert.doesNotMatch(page, /localStorage|document\.cookie/, "The component must not implement browser persistence.");
    assert.match(page, /createBrowserScreenerPreferences/, "The component must delegate browser persistence to its adapter.");
  });
});

describe("Exchanges and Open Orders projection boundaries", () => {
  it("keeps exchange account mapping and open-order grouping outside components", () => {
    const exchanges = readFileSync(resolve(featureRoot, "exchanges/page.ts"), "utf8");
    const exchangeModel = readFileSync(resolve(featureRoot, "exchanges/view-model.ts"), "utf8");
    const openOrders = readFileSync(resolve(featureRoot, "open-orders/page.ts"), "utf8");
    const openOrdersModel = readFileSync(resolve(featureRoot, "open-orders/view-model.ts"), "utf8");

    assert.match(exchangeModel, /export function filterExchangeAccounts/, "Exchange filtering must live in its view model.");
    assert.match(exchangeModel, /export function readExchangeBalances/, "Balance mapping must live in its view model.");
    assert.match(exchanges, /filterExchangeAccounts/, "Exchanges must delegate account filtering.");
    assert.match(exchanges, /readExchangeBalances/, "Exchanges must delegate balance mapping.");
    assert.match(openOrdersModel, /export function buildOpenOrdersViewModel/, "Open-order grouping must live in its view model.");
    assert.match(openOrders, /buildOpenOrdersViewModel/, "Open Orders must delegate grouping and filtering.");
  });
});

describe("Trading History and Scenario Runner projection boundaries", () => {
  it("keeps resource filters and scenario replay eligibility outside components", () => {
    const historyPage = readFileSync(resolve(featureRoot, "trading-history/page.ts"), "utf8");
    const historyModel = readFileSync(resolve(featureRoot, "trading-history/view-model.ts"), "utf8");
    const scenarioPage = readFileSync(resolve(featureRoot, "scenario-runner/page.ts"), "utf8");
    const scenarioPolicy = readFileSync(resolve(featureRoot, "scenario-runner/core/run-policy.ts"), "utf8");

    assert.match(historyModel, /export function createTradingHistoryFilters/, "History query mapping must live in a framework-independent view model.");
    assert.match(historyModel, /export function formatTradingHistoryAmount/, "History amount projection must live outside Angular.");
    assert.match(historyPage, /createTradingHistoryFilters/, "Trading History must delegate API filter mapping.");
    assert.match(scenarioPolicy, /export function canReplayScenarioRun/, "Replay eligibility must live in Scenario Runner core.");
    assert.match(scenarioPage, /canReplayScenarioRun/, "Scenario Runner must delegate replay eligibility.");
  });
});

describe("Trading History application boundaries", () => {
  it("keeps record loading, detail routing, error mapping, and realtime policies outside Angular", () => {
    const page = readFileSync(resolve(featureRoot, "trading-history/page.ts"), "utf8");
    const api = readFileSync(resolve(featureRoot, "trading-history/api.ts"), "utf8");
    const loader = readFileSync(resolve(featureRoot, "trading-history/application/record-loader.ts"), "utf8");
    const errorMapper = readFileSync(resolve(featureRoot, "trading-history/application/describe-error.ts"), "utf8");
    const realtime = readFileSync(resolve(featureRoot, "trading-history/realtime.ts"), "utf8");

    assert.match(page, /createTradingHistoryRecordLoader/, "The page must delegate record refresh orchestration.");
    assert.match(page, /loadTradingHistoryRecordDetail/, "The page must delegate resource-specific detail loading.");
    assert.match(page, /planTradingHistoryRefresh/, "The page must delegate realtime event interpretation.");
    assert.match(page, /tradingHistoryReconnectDelayMs/, "The page must delegate reconnect scheduling policy.");
    assert.match(api, /implements TradingHistoryRecordGateway/, "The HTTP adapter must implement the application gateway.");
    assert.match(loader, /export function createTradingHistoryRecordLoader/, "Record loading coordination must live in the application layer.");
    assert.match(loader, /export async function loadTradingHistoryRecordDetail/, "Detail loading must live in the application layer.");
    assert.match(errorMapper, /export function describeTradingHistoryRequestError/, "Request error interpretation must live outside Angular.");
    assert.match(realtime, /export function tradingHistoryReconnectStatus/, "Reconnect exhaustion policy must remain framework-independent.");
    assert.doesNotMatch(page, /firstValueFrom|HttpErrorResponse|refreshPromise|refreshPending|activeQueryKey|reconnectDelays/, "The page must not own RxJS conversion, HTTP interpretation, request coalescing, or retry policy.");
  });
});

describe("Dashboard realtime boundaries", () => {
  it("keeps authoritative Bots snapshot transitions in a shared framework-independent reducer", () => {
    const realtime = readFileSync(resolve(featureRoot, "bots/realtime.ts"), "utf8");
    const botsPage = readFileSync(resolve(featureRoot, "bots/page.ts"), "utf8");
    const overview = readFileSync(resolve(featureRoot, "overview/overview.ts"), "utf8");
    const scenarioRunner = readFileSync(resolve(featureRoot, "scenario-runner/page.ts"), "utf8");
    const tradingHistory = readFileSync(resolve(featureRoot, "trading-history/page.ts"), "utf8");
    const exchangesApi = readFileSync(resolve(featureRoot, "exchanges/api.ts"), "utf8");

    assert.match(realtime, /export function applyBotsWebSocketMessage/, "The shared realtime module must own revision and snapshot transitions.");
    assert.match(realtime, /export function botsReconnectDelayMs/, "Bots reconnect timing must live outside Angular.");
    assert.match(realtime, /export function botsReconnectStatus/, "Bots retry exhaustion must live outside Angular.");
    assert.match(realtime, /export function planBotsCommandAcceptance/, "Command acceptance freshness must live outside Angular.");
    assert.match(realtime, /export function planBotsCommandSnapshotUpdate/, "Snapshot synchronization transitions must live outside Angular.");
    assert.match(botsPage, /botsReconnectDelayMs/, "Bots must delegate reconnect timing.");
    assert.match(botsPage, /planBotsCommandAcceptance/, "Bots must delegate command acceptance decisions.");
    assert.match(botsPage, /planBotsCommandSnapshotUpdate/, "Bots must delegate snapshot synchronization decisions.");
    assert.doesNotMatch(botsPage, /lastRevision === revisionBeforeCommand/, "Bots must not implement command freshness policy in the component.");
    assert.match(overview, /botsReconnectDelayMs/, "Overview must share the Bots reconnect policy.");
    assert.match(scenarioRunner, /scenarioRunnerReconnectDelayMs/, "Scenario Runner must delegate retry timing.");
    assert.match(tradingHistory, /tradingHistoryReconnectDelayMs/, "Trading History must delegate retry timing.");
    assert.match(exchangesApi, /exchangeReconnectDelayMs/, "Exchanges must delegate retry timing.");
    assert.doesNotMatch(botsPage, /RECONNECT_DELAYS_MS|Math[.]min\(1_000/, "Bots must not implement reconnect scheduling.");
    assert.doesNotMatch(overview, /RECONNECT_DELAYS_MS|Math[.]min\(1_000/, "Overview must not implement reconnect scheduling.");
    assert.doesNotMatch(scenarioRunner, /Math[.]min\(1_000/, "Scenario Runner must not implement reconnect scheduling.");
    assert.doesNotMatch(tradingHistory, /reconnectDelays|Math[.]min\(1_000/, "Trading History must not implement reconnect scheduling.");
    assert.doesNotMatch(exchangesApi, /RECONNECT_DELAYS_MS|Math[.]min\(1_000/, "Exchanges must not implement reconnect scheduling.");
    assert.match(botsPage, /applyBotsWebSocketMessage/, "Bots must delegate snapshot transitions.");
    assert.match(overview, /applyBotsWebSocketMessage/, "Overview must use the same snapshot transition policy.");
    assert.doesNotMatch(botsPage, /message\.revision <= this\.lastRevision/, "Bots must not duplicate revision policy.");
    assert.doesNotMatch(overview, /message\.revision <= this\.lastRevision/, "Overview must not duplicate revision policy.");
  });
});

describe("Dashboard browser effect boundaries", () => {
  it("keeps browser effects behind platform adapters", () => {
    const botsPage = readFileSync(resolve(featureRoot, "bots/page.ts"), "utf8");
    const exchangesPage = readFileSync(resolve(featureRoot, "exchanges/page.ts"), "utf8");
    const marketScreenerPage = readFileSync(resolve(featureRoot, "market-screener/page.ts"), "utf8");
    const openOrdersPage = readFileSync(resolve(featureRoot, "open-orders/page.ts"), "utf8");
    const operatorPage = readFileSync(resolve(featureRoot, "operator/page.ts"), "utf8");
    const overviewPage = readFileSync(resolve(featureRoot, "overview/overview.ts"), "utf8");
    const scenarioRunnerPage = readFileSync(resolve(featureRoot, "scenario-runner/page.ts"), "utf8");
    const jsonTreeComponent = readFileSync(resolve(featureRoot, "scenario-runner/json-tree.component.ts"), "utf8");
    const tradingHistoryPage = readFileSync(resolve(featureRoot, "trading-history/page.ts"), "utf8");
    const githubPrsPage = readFileSync(resolve(featureRoot, "github-prs/page.ts"), "utf8");
    const directBrowserEffects = /new[ ]+WebSocket|new[ ]+EventSource|XMLHttpRequest|fetch[ ]*[(]|setTimeout[ ]*[(]|clearTimeout[ ]*[(]|setInterval[ ]*[(]|clearInterval[ ]*[(]|localStorage|sessionStorage|document[.]cookie|navigator[.]clipboard|URL[.]createObjectURL[ ]*[(]|document[.]createElement[ ]*[(]/;
    const featurePages = [
      ["Bots", botsPage],
      ["Exchanges", exchangesPage],
      ["Market Screener", marketScreenerPage],
      ["Open Orders", openOrdersPage],
      ["Operator", operatorPage],
      ["Overview", overviewPage],
      ["Scenario Runner", scenarioRunnerPage],
      ["Scenario Runner JSON tree", jsonTreeComponent],
      ["Trading History", tradingHistoryPage],
      ["GitHub PRs", githubPrsPage],
    ];
    for (const [name, source] of featurePages) {
      assert.doesNotMatch(source, directBrowserEffects, `${name} must delegate browser storage, clipboard, timer and transport effects to infrastructure adapters.`);
    }

  });

});

describe("Dashboard socket lifecycle boundaries", () => {
  it("keeps socket lifecycle and realtime transport effects behind platform adapters", () => {
    const botsPage = readFileSync(resolve(featureRoot, "bots/page.ts"), "utf8");
    const overviewPage = readFileSync(resolve(featureRoot, "overview/overview.ts"), "utf8");
    const scenarioRunnerPage = readFileSync(resolve(featureRoot, "scenario-runner/page.ts"), "utf8");
    const tradingHistoryPage = readFileSync(resolve(featureRoot, "trading-history/page.ts"), "utf8");

    const socketFeaturePages = [
      ["Bots", botsPage],
      ["Overview", overviewPage],
      ["Scenario Runner", scenarioRunnerPage],
      ["Trading History", tradingHistoryPage],
    ];
    for (const [name, source] of socketFeaturePages) {
      assert.match(source, /createReconnectingWebSocket/, `${name} must delegate socket lifecycle to the infrastructure adapter.`);
    }
    assert.doesNotMatch(scenarioRunnerPage, /JSON[.]parse *[(] *String *[(] *message[.]data/, "Scenario Runner transport event parsing must remain in framework-independent core.");
    assert.match(tradingHistoryPage, /parseTradingHistoryUpdatedEvent/, "Trading History must delegate event parsing to its pure protocol module.");
    assert.doesNotMatch(tradingHistoryPage, /JSON[.]parse/, "Trading History event JSON parsing must remain outside the Angular component.");
  });

});

describe("Dashboard clipboard, storage, and timer boundaries", () => {
  it("keeps clipboard, storage, and timer effects behind platform adapters", () => {
    const exchangesPage = readFileSync(resolve(featureRoot, "exchanges/page.ts"), "utf8");
    const marketScreenerPage = readFileSync(resolve(featureRoot, "market-screener/page.ts"), "utf8");
    const scenarioRunnerPage = readFileSync(resolve(featureRoot, "scenario-runner/page.ts"), "utf8");
    const jsonTreeComponent = readFileSync(resolve(featureRoot, "scenario-runner/json-tree.component.ts"), "utf8");
    const tradingHistoryPage = readFileSync(resolve(featureRoot, "trading-history/page.ts"), "utf8");
    const githubPrsPage = readFileSync(resolve(featureRoot, "github-prs/page.ts"), "utf8");

    assert.match(scenarioRunnerPage, /createBrowserActions/, "Scenario Runner must delegate clipboard and download behavior to browser actions.");
    assert.match(tradingHistoryPage, /createDebouncedTask/, "Trading History must delegate metadata refresh debouncing to the platform adapter.");
    assert.match(githubPrsPage, /createBrowserActions/, "GitHub PRs must delegate clipboard writes to browser actions.");
    assert.match(githubPrsPage, /getBrowserStorage/, "GitHub PRs must obtain local storage through the platform adapter.");
    assert.match(githubPrsPage, /createIntervalTimer/, "GitHub PRs must delegate relative-time timer lifecycle.");
    assert.match(jsonTreeComponent, /createBrowserActions/, "The Scenario Runner JSON tree must delegate clipboard writes.");
    assert.match(exchangesPage, /getBrowserStorage/, "Exchanges must obtain favorites storage through the platform adapter.");
    assert.match(marketScreenerPage, /createBrowserScreenerPreferences/, "Market Screener must delegate browser persistence to its adapter.");

  });

});

describe("GitHub PR refresh application boundaries", () => {
  it("keeps GitHub PR refresh orchestration and error mapping in the application layer", () => {
    const githubPrsPage = readFileSync(resolve(featureRoot, "github-prs/page.ts"), "utf8");
    const githubPrsRefresh = readFileSync(resolve(featureRoot, "github-prs/application/refresh-dashboard.ts"), "utf8");
    const githubPrsErrorMapper = readFileSync(resolve(featureRoot, "github-prs/application/describe-error.ts"), "utf8");

    assert.match(githubPrsPage, /createGitHubPullRequestsDashboardRefresher/, "The GitHub PR page must compose its application refresh workflow.");
    assert.match(githubPrsPage, /dashboardRefresher[.]refresh/, "The GitHub PR page must delegate refresh coordination to its application use case.");
    assert.doesNotMatch(githubPrsPage, /loadOpenPullRequests|loadMergedPullRequests/, "The GitHub PR page must not orchestrate separate API requests.");
    assert.match(githubPrsRefresh, /GitHubPullRequestsGateway/, "The refresh use case must depend on a feature gateway contract.");
    assert.doesNotMatch(githubPrsRefresh, /@angular[.]|HttpClient|HttpErrorResponse/, "The refresh use case must remain framework-independent.");
    assert.match(githubPrsErrorMapper, /describeGitHubPullRequestError/, "GitHub API error policy must be exposed as a pure application function.");
  });
});

describe("Trading Console provider boundaries", () => {
  it("keeps provider identifiers out of generic application code and templates", () => {
    const controller = readFileSync(resolve(featureRoot, "trading/application/trading-console-controller.ts"), "utf8");
    const sizing = readFileSync(resolve(featureRoot, "trading/application/futures-order-sizing.ts"), "utf8");
    const template = readFileSync(resolve(featureRoot, "trading/page.html"), "utf8");
    assert.doesNotMatch(controller, /bitunix|binance|hyperliquid|BITUNIX_/i);
    assert.doesNotMatch(sizing, /bitunix|binance|hyperliquid|BITUNIX_/i);
    assert.doesNotMatch(template, /broker\(\)\s*===\s*['"]bitunix/i);
    assert.doesNotMatch(template, /Bitunix does not publish/);
  });
});
