import { Linter } from "eslint"
import { extractModuleImports } from "./module-import-analysis.js"

const SOURCE_MODULE_SPECIFIER_PATTERN = /\.(?:[cm]?js|tsx?)$/i

function isSupportedModuleUrlSpecifier(specifier) {
  return SOURCE_MODULE_SPECIFIER_PATTERN.test(specifier)
}

function isTypeScriptImportMetaUrl({ node, typescript }) {
  return Boolean(node) &&
    typescript.isPropertyAccessExpression(node) &&
    node.name.text === "url" &&
    typescript.isMetaProperty(node.expression) &&
    node.expression.keywordToken === typescript.SyntaxKind.ImportKeyword &&
    node.expression.name.text === "meta"
}

function isJavaScriptImportMetaUrl(node) {
  return node?.type === "MemberExpression" &&
    node.computed === false &&
    node.property.type === "Identifier" &&
    node.property.name === "url" &&
    node.object.type === "MetaProperty" &&
    node.object.meta.name === "import" &&
    node.object.property.name === "meta"
}

function addTypeScriptModuleUrlImport({ node, imports, typescript }) {
  if (!typescript.isNewExpression(node) || !typescript.isIdentifier(node.expression) ||
    node.expression.text !== "URL") {
    return
  }
  const [specifier, base] = node.arguments ?? []
  if (specifier && typescript.isStringLiteral(specifier) &&
    isTypeScriptImportMetaUrl({
      node: base,
      typescript,
    }) &&
    isSupportedModuleUrlSpecifier(specifier.text)) {
    imports.push({
      specifier: specifier.text,
      kind: "module-url",
    })
  }
}

function addTypeScriptDynamicImport({ node, file, imports, uncertainties, typescript }) {
  if (!typescript.isCallExpression(node) || node.expression.kind !== typescript.SyntaxKind.ImportKeyword) {
    return
  }
  const [argument] = node.arguments
  if (argument && typescript.isStringLiteral(argument)) {
    imports.push({
      specifier: argument.text,
      kind: "dynamic-import",
    })
    return
  }
  uncertainties.push({
    file,
    kind: "computed-dynamic-import",
    detail: "Non-literal TypeScript import() target",
  })
}

function addTypeScriptRequire({ node, file, imports, uncertainties, typescript }) {
  if (!typescript.isCallExpression(node) || !typescript.isIdentifier(node.expression) ||
    node.expression.text !== "require") {
    return
  }
  const [argument] = node.arguments
  if (argument && typescript.isStringLiteral(argument)) {
    imports.push({
      specifier: argument.text,
      kind: "require",
    })
    return
  }
  uncertainties.push({
    file,
    kind: "computed-require",
    detail: "Non-literal TypeScript require() target",
  })
}

function extractJSDocImports({ source }) {
  const imports = []
  const comments = source.matchAll(/\/\*\*[\s\S]*?\*\//g)
  const importPattern = /\bimport\(\s*["']([^"']+)["']\s*\)(?:\.\s*([A-Za-z_$][\w$]*))?/g
  for (const [comment] of comments) {
    for (const match of comment.matchAll(importPattern)) {
      imports.push({
        specifier: match[1],
        name: match[2] ?? null,
      })
    }
  }
  return imports
}

function createTypeScriptImportVisitor({ file, imports, uncertainties, typescript }) {
  return function visit(node) {
    if ((typescript.isImportDeclaration(node) || typescript.isExportDeclaration(node)) &&
      node.moduleSpecifier && typescript.isStringLiteral(node.moduleSpecifier)) {
      imports.push({
        specifier: node.moduleSpecifier.text,
        kind: typescript.isImportDeclaration(node) ? "import" : "re-export",
      })
    }
    addTypeScriptModuleUrlImport({
      node,
      imports,
      typescript,
    })
    addTypeScriptDynamicImport({
      node,
      file,
      imports,
      uncertainties,
      typescript,
    })
    addTypeScriptRequire({
      node,
      file,
      imports,
      uncertainties,
      typescript,
    })
    typescript.forEachChild(node, visit)
  }
}

function throwTypeScriptParseError({ file, sourceFile }) {
  if (sourceFile.parseDiagnostics.length === 0) {
    return
  }
  const [diagnostic] = sourceFile.parseDiagnostics
  const location = sourceFile.getLineAndCharacterOfPosition(diagnostic.start ?? 0)
  throw new SyntaxError(`${file}:${location.line + 1}:${location.character + 1} TypeScript parse error`)
}

function extractTypeScriptImports({ file, source, typescript }) {
  const sourceFile = typescript.createSourceFile(
    file,
    source,
    typescript.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? typescript.ScriptKind.TSX : typescript.ScriptKind.TS,
  )
  const imports = []
  const uncertainties = []
  const visit = createTypeScriptImportVisitor({
    file,
    imports,
    uncertainties,
    typescript,
  })
  visit(sourceFile)
  throwTypeScriptParseError({
    file,
    sourceFile,
  })
  return {
    imports,
    uncertainties,
  }
}
function createJavaScriptUncertaintyRule({ file, uncertainties, moduleUrlImports }) {
  return {
    create() {
      return {
        NewExpression(node) {
          if (node.callee.type === "Identifier" && node.callee.name === "URL") {
            const [specifier, base] = node.arguments
            if (specifier?.type === "Literal" && typeof specifier.value === "string" &&
              isJavaScriptImportMetaUrl(base) && isSupportedModuleUrlSpecifier(specifier.value)) {
              moduleUrlImports.push({
                specifier: specifier.value,
                kind: "module-url",
              })
            }
          }
        },
        ImportExpression(node) {
          if (node.source.type !== "Literal" || typeof node.source.value !== "string") {
            uncertainties.push({
              file,
              kind: "computed-dynamic-import",
              detail: "Non-literal JavaScript import() target",
            })
          }
        },
        CallExpression(node) {
          if (node.callee.type === "Identifier" && node.callee.name === "require" &&
            (node.arguments[0]?.type !== "Literal" || typeof node.arguments[0]?.value !== "string")) {
            uncertainties.push({
              file,
              kind: "computed-require",
              detail: "Non-literal JavaScript require() target",
            })
          }
          if (node.callee.type === "MemberExpression" &&
            node.callee.object.type === "MetaProperty" && node.callee.property.name === "glob") {
            uncertainties.push({
              file,
              kind: "bundler-glob-loading",
              detail: "import.meta.glob targets are not expanded by this analyzer",
            })
          }
        },
      }
    },
  }
}

function extractJavaScriptUncertainties({ file, source }) {
  const uncertainties = []
  const moduleUrlImports = []
  const linter = new Linter()
  const messages = linter.verify(source, {
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
    },
    plugins: {
      reachability: {
        rules: {
          uncertainty: createJavaScriptUncertaintyRule({
            file,
            uncertainties,
            moduleUrlImports,
          }),
        },
      },
    },
    rules: {
      "reachability/uncertainty": "error",
    },
  })
  const parseError = messages.find(({ fatal }) => fatal)
  if (parseError) {
    throw new SyntaxError(file + ":" + parseError.line + ":" + parseError.column + " " + parseError.message)
  }
  return {
    imports: moduleUrlImports,
    uncertainties,
  }
}


function collectTypeScriptBindings({ file, source, typescript }) {
  const sourceFile = typescript.createSourceFile(file, source, typescript.ScriptTarget.Latest, true)
  const imports = []
  const exports = []
  function addNamedImports({ node, specifier }) {
    const bindings = node.importClause?.namedBindings
    if (bindings && typescript.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        imports.push({
          specifier,
          name: element.propertyName?.text ?? element.name.text,
        })
      }
    }
  }
  function addExportedDeclarations({ node }) {
    if (!typescript.canHaveModifiers(node)) {
      return
    }
    const modifiers = typescript.getModifiers(node) ?? []
    if (!modifiers.some((modifier) => modifier.kind === typescript.SyntaxKind.ExportKeyword)) {
      return
    }
    if (typescript.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (typescript.isIdentifier(declaration.name)) {
          exports.push(declaration.name.text)
        }
      }
    } else if ((typescript.isFunctionDeclaration(node) || typescript.isClassDeclaration(node)) && node.name) {
      exports.push(node.name.text)
    }
  }
  function visit(node) {
    if (typescript.isImportDeclaration(node) && typescript.isStringLiteral(node.moduleSpecifier)) {
      addNamedImports({
        node,
        specifier: node.moduleSpecifier.text,
      })
    }
    if (typescript.isExportDeclaration(node) && node.moduleSpecifier &&
      typescript.isStringLiteral(node.moduleSpecifier) && node.exportClause &&
      typescript.isNamedExports(node.exportClause)) {
      for (const element of node.exportClause.elements) {
        imports.push({
          specifier: node.moduleSpecifier.text,
          name: element.propertyName?.text ?? element.name.text,
        })
        exports.push(element.name.text)
      }
    }
    addExportedDeclarations({ node })
    typescript.forEachChild(node, visit)
  }
  visit(sourceFile)
  return {
    imports,
    exports,
  }
}


function createJavaScriptBindingRule({ imports, exports }) {
  return {
    create() {
      return {
        ImportDeclaration(node) {
          for (const specifier of node.specifiers) {
            if (specifier.type === "ImportSpecifier") {
              imports.push({
                specifier: node.source.value,
                name: specifier.imported.name ?? specifier.imported.value,
              })
            }
          }
        },
        ExportNamedDeclaration(node) {
          if (node.source && node.specifiers.length > 0) {
            for (const specifier of node.specifiers) {
              imports.push({
                specifier: node.source.value,
                name: specifier.local.name ?? specifier.local.value,
              })
            }
          }
          if (node.declaration?.id?.name) {
            exports.push(node.declaration.id.name)
          }
          for (const declaration of node.declaration?.declarations ?? []) {
            if (declaration.id.type === "Identifier") {
              exports.push(declaration.id.name)
            }
          }
          for (const specifier of node.specifiers) {
            exports.push(specifier.exported.name ?? specifier.exported.value)
          }
        },
      }
    },
  }
}

function collectJavaScriptBindings({ source }) {
  const imports = []
  const exports = []
  const linter = new Linter()
  linter.verify(source, {
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
    },
    plugins: {
      bindings: {
        rules: {
          collect: createJavaScriptBindingRule({
            imports,
            exports,
          }),
        },
      },
    },
    rules: {
      "bindings/collect": "error",
    },
  })
  return {
    imports,
    exports,
  }
}


function appendJSDocImports({ analysis, bindings, source }) {
  const jsDocImports = extractJSDocImports({ source })
  analysis.imports.push(...jsDocImports.map(({ specifier }) => ({
    specifier,
    kind: "jsdoc-import",
  })))
  bindings.imports.push(...jsDocImports
    .filter(({ name }) => name)
    .map(({ specifier, name }) => ({
      specifier,
      name,
    })))
}

function analyzeModule({ file, source, typescript }) {
  const isTypeScript = file.endsWith(".ts") || file.endsWith(".tsx")
  let analysis = {
    imports: [],
    uncertainties: [],
  }
  let bindings = {
    imports: [],
    exports: [],
  }
  if (isTypeScript && typescript) {
    analysis = extractTypeScriptImports({
      file,
      source,
      typescript,
    })
    bindings = collectTypeScriptBindings({
      file,
      source,
      typescript,
    })
  } else if (isTypeScript) {
    analysis.uncertainties.push({
      file,
      kind: "typescript-parser-unavailable",
      detail: "Dashboard TypeScript compiler API could not be loaded",
    })
  } else {
    const javascriptAnalysis = extractJavaScriptUncertainties({
      file,
      source,
    })
    analysis.imports = [
      ...extractModuleImports({
        file,
        source,
      }),
      ...javascriptAnalysis.imports,
    ]
    analysis.uncertainties = javascriptAnalysis.uncertainties
    bindings = collectJavaScriptBindings({ source })
  }
  appendJSDocImports({
    analysis,
    bindings,
    source,
  })
  return {
    ...analysis,
    bindings,
  }
}

export function analyzeModules({ modules, typescript }) {
  const analyses = new Map()
  const uncertainties = []
  for (const { file, source } of modules) {
    const analysis = analyzeModule({
      file,
      source,
      typescript,
    })
    analyses.set(file, analysis)
    uncertainties.push(...analysis.uncertainties)
  }
  return {
    analyses,
    uncertainties,
  }
}
