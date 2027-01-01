# Charting package instructions

This package owns only framework- and renderer-neutral chart data and interaction primitives.

- Keep production implementation in vanilla JavaScript ES modules.
- Keep browser APIs, DOM access, SVG/canvas rendering, Angular, React, Vue, RxJS and vendor-specific chart APIs out of this package.
- Preserve a deliberate public API through `src/index.js`; keep implementation modules private.
- Keep TypeScript declaration files accurate and limited to the public JavaScript contract.
- Use native Node.js tests; no browser or framework test environment is required.
- Follow the repository JavaScript/JSDoc, ESLint, modularity and test-first standards.
- Update README and ROADMAP with public contract or behavior changes.
- Renderer-specific DOM and SVG integration belongs in the consuming application's presentation adapter; do not add framework or renderer dependencies to this package.
