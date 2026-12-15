import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dashboardStyles = readFileSync('src/styles.css', 'utf8');
const ledgerStyles = readFileSync('src/app/features/ledger/page.css', 'utf8');

describe('dashboard theme surface contract', () => {
  it('defines only the simple light and dark theme selectors', () => {
    expect(dashboardStyles).toContain('html[data-theme="light"]');
    expect(dashboardStyles).toContain('html[data-theme="dark"]');
    for (const legacyTheme of ['staradmin', 'current', 'midnight', 'oled', 'green', 'arctic', 'warm', 'system']) {
      expect(dashboardStyles).not.toContain(`data-theme="${legacyTheme}"`);
    }
  });

  it('uses neutral high-contrast surfaces and semantic status colors', () => {
    for (const token of ['--page-bg', '--surface-bg', '--panel-bg', '--line', '--text', '--text-soft',
      '--accent-blue', '--success', '--danger', '--warning', '--muted']) {
      expect(dashboardStyles).toContain(token);
    }
    expect(dashboardStyles).toContain('--success: #008a36;');
    expect(dashboardStyles).toContain('--danger: #d71920;');
    expect(dashboardStyles).toContain('--warning: #8a6500;');
    expect(dashboardStyles).toContain('--accent-blue: #0866cc;');
  });

  it('keeps Ledger status and profit/loss colors semantic and theme-aware', () => {
    expect(ledgerStyles).toContain('var(--success)');
    expect(ledgerStyles).toContain('var(--danger)');
    expect(ledgerStyles).toContain('var(--warning)');
    expect(ledgerStyles).toContain('var(--line)');
    expect(ledgerStyles).not.toContain('#65d6ad');
    expect(ledgerStyles).not.toContain('#e59a9a');
  });
});
