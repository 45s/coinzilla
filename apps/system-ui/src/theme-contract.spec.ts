import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dashboardStyles = readFileSync('src/styles.css', 'utf8');
const ledgerStyles = readFileSync('src/app/features/ledger/page.css', 'utf8');
const appStyles = readFileSync('src/app/app.css', 'utf8');
const ledgerTemplate = readFileSync('src/app/features/ledger/page.html', 'utf8');
const dashboardHtml = readFileSync('src/index.html', 'utf8');

describe('dashboard theme surface contract', () => {
  it('defines only the simple light and dark theme selectors', () => {
    expect(dashboardStyles, 'the shared stylesheet must define the Light palette').toContain('html[data-theme="light"]');
    expect(dashboardStyles, 'the shared stylesheet must define the Dark palette').toContain('html[data-theme="dark"]');
    for (const legacyTheme of ['staradmin', 'current', 'midnight', 'oled', 'green', 'arctic', 'warm', 'system']) {
      expect(dashboardStyles, `legacy theme ${legacyTheme} must not remain selectable in the shared stylesheet`)
        .not.toContain(`data-theme="${legacyTheme}"`);
    }
  });

  it('sets Light before Angular starts to avoid a first-paint theme flash', () => {
    expect(dashboardHtml, 'the initial document must render with the Light default before app startup').toContain('<html lang="en" data-theme="light">');
  });

  it('uses white, black and grey neutral surfaces with high-contrast theme text', () => {
    const lightPalette = dashboardStyles.match(/html\[data-theme="light"\]\s*\{([^}]*)\}/)?.[1] ?? '';
    const darkPalette = dashboardStyles.match(/html\[data-theme="dark"\]\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(lightPalette, 'Light must use a white card surface').toContain('--surface-bg: #ffffff;');
    expect(lightPalette, 'Light must use black primary text').toContain('--text: #111111;');
    expect(lightPalette, 'Light must use a grey page canvas').toContain('--page-bg: #f3f4f6;');
    expect(darkPalette, 'Dark must use a near-black page canvas').toContain('--page-bg: #080b10;');
    expect(darkPalette, 'Dark must use white primary text').toContain('--text: #ffffff;');
    expect(darkPalette, 'Dark must use charcoal card surfaces').toContain('--surface-bg: #151c26;');
  });

  it('uses explicit semantic colors for status and interaction', () => {
    expect(dashboardStyles, 'success and profit must use green').toContain('--success: #008a36;');
    expect(dashboardStyles, 'failure and loss must use red').toContain('--danger: #d71920;');
    expect(dashboardStyles, 'warnings and pending states must use yellow').toContain('--warning: #8a6500;');
    expect(dashboardStyles, 'navigation and primary actions must use blue').toContain('--accent-blue: #0866cc;');
    expect(dashboardStyles, 'secondary text and separators must use grey tokens').toContain('--muted: #555d68;');
  });

  it('keeps Ledger status and profit/loss colors semantic and theme-aware', () => {
    expect(ledgerStyles, 'positive Ledger values must use the semantic success token').toContain('var(--success)');
    expect(ledgerStyles, 'negative Ledger values must use the semantic danger token').toContain('var(--danger)');
    expect(ledgerStyles, 'pending Ledger states must use the semantic warning token').toContain('var(--warning)');
    expect(ledgerStyles, 'Ledger separators must use the selected theme border token').toContain('var(--line)');
    expect(dashboardStyles, 'Ledger table headings must use a distinct raised surface in both themes').toContain('html[data-theme] .ledger-page thead { background: var(--raised-bg); }');
    expect(ledgerStyles, 'Ledger must not retain the former low-contrast green').not.toContain('#65d6ad');
    expect(ledgerStyles, 'Ledger must not retain the former low-contrast red').not.toContain('#e59a9a');
  });
});


describe('compact Ledger density contract', () => {
  it('uses compact spacing for the header, storage, metrics, synchronization and tables', () => {
    expect(ledgerStyles, 'The Ledger must use a compact vertical rhythm.').toContain('.ledger-page { gap: 8px; }');
    expect(ledgerStyles, 'The source tabs must use compact height.').toContain('.ledger-tabs .ledger-tab { min-height: 30px;');
    expect(ledgerStyles, 'The MongoDB storage heading must not reserve a tall panel header.').toContain('.storage-panel .panel-heading { min-height: 42px;');
    expect(ledgerStyles, 'Summary cards must use compact padding.').toContain('.metrics-grid .metric-card { gap: 3px; padding: 8px 12px;');
    expect(ledgerStyles, 'Synchronization account rows must use compact padding.').toContain('.sync-panel .account-row { padding: 6px 12px;');
    expect(ledgerStyles, 'Ledger table cells must use compact padding.').toContain('.ledger-table th, .ledger-table td { padding: 6px 8px;');
  });
});


describe('Ledger position visual semantics', () => {
  it('defines distinct metric colors in both themes', () => {
    const lightPalette = dashboardStyles.match(/html\[data-theme="light"\]\s*\{([^}]*)\}/)?.[1] ?? '';
    const darkPalette = dashboardStyles.match(/html\[data-theme="dark"\]\s*\{([^}]*)\}/)?.[1] ?? '';
    for (const palette of [lightPalette, darkPalette]) {
      expect(palette).toContain('--metric-quantity:');
      expect(palette).toContain('--metric-cost:');
      expect(palette).toContain('--metric-current:');
    }
  });

  it('keeps the Ledger content inset from the viewport on desktop and mobile', () => {
    expect(appStyles).toMatch(/\.page-content:has\(app-ledger\)\s*\{[^}]*padding:\s*18px 24px 16px;/);
    expect(appStyles).toMatch(/\.page-content:has\(app-ledger\)\s*\{[^}]*padding:\s*16px 18px 14px;/);
    expect(appStyles).toMatch(/\.page-content:has\(app-ledger\)\s*\{[^}]*padding:\s*12px 12px 10px;/);
  });

  it('applies metric colors only to the matching Binance position columns', () => {
    expect(ledgerTemplate).toContain('class="numeric metric-quantity"');
    expect(ledgerTemplate).toContain('[class.metric-cost]="position.averagePrice !== null"');
    expect(ledgerTemplate).toContain('[class.metric-cost]="position.invested !== null"');
    expect(ledgerTemplate).toContain('[class.metric-current]="position.currentPrice !== null"');
    expect(ledgerTemplate).toContain("position.realizedProfitLoss !== null && !position.realizedProfitLoss.startsWith('-')");
    expect(ledgerStyles).toContain('.metric-quantity {');
    expect(ledgerStyles).toContain('color: var(--metric-quantity);');
    expect(ledgerStyles).toContain('color: var(--metric-cost);');
    expect(ledgerStyles).toContain('color: var(--metric-current);');
    expect(ledgerStyles).toContain('.position-pnl {');
  });
  it('ensures position metric colors override the global themed table-cell color rule', () => {
    expect(dashboardStyles, 'The global table-cell rule is a known cascade constraint that position metrics must override.')
      .toContain('html[data-theme] td');
    expect(ledgerStyles, 'Quantity color must use a selector more specific than html[data-theme] td.')
      .toContain('.binance-positions td.metric-quantity');
    expect(ledgerStyles, 'Average price and invested cost must use a selector more specific than html[data-theme] td.')
      .toContain('.binance-positions td.metric-cost');
    expect(ledgerStyles, 'Current price must use a selector more specific than html[data-theme] td.')
      .toContain('.binance-positions td.metric-current');
    expect(ledgerStyles, 'Positive PnL must use a selector more specific than html[data-theme] td.')
      .toContain('.binance-positions td.position-pnl.positive');
    expect(ledgerStyles, 'Negative PnL must use a selector more specific than html[data-theme] td.')
      .toContain('.binance-positions td.position-pnl.negative');
  });

});
