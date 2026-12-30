import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const marketStyles = readFileSync('src/app/features/market-screener/page.css', 'utf8');
const shellStyles = readFileSync('src/app/app.css', 'utf8');

describe('market screener theme contract', () => {
  it('uses active theme tokens for page typography and feature surfaces', () => {
    expect(marketStyles).toContain('color: var(--text);');
    expect(marketStyles).toContain('background: var(--panel-bg);');
    expect(marketStyles).toContain('background: var(--surface-bg);');
    expect(marketStyles).toContain('color: var(--text-soft);');
  });

  it('uses active theme tokens for source, search and movement controls', () => {
    expect(marketStyles).toContain('background: var(--control-bg);');
    expect(marketStyles).toContain('border: 1px solid var(--line);');
    expect(marketStyles).toContain('color: var(--muted);');
  });

  it('binds contextual navigation to the active theme panel surface', () => {
    const sectionNav = shellStyles.match(/\.section-nav \{([^}]*)\}/)?.[1];

    expect(sectionNav).toContain('background: var(--panel-bg);');
    expect(sectionNav).not.toContain('var(--panel, #fff)');
  });

  it('uses the available viewport width for the Markets workspace at desktop and mobile sizes', () => {
    const fullWidthLayout = shellStyles.match(/\.page-content:has\(app-market-screener\) \{([^}]*)\}/)?.[1];

    expect(fullWidthLayout, 'Markets must opt out of the shared 1440px centered page cap.').toBeDefined();
    expect(fullWidthLayout, 'Markets must fill the main panel width.').toContain('width: 100%;');
    expect(fullWidthLayout, 'Markets must not inherit a maximum content width.').toContain('max-width: none;');
    expect(fullWidthLayout, 'Markets must retain comfortable horizontal gutters.').toContain('padding: 18px 24px 14px;');
  });

  it('does not hardcode the legacy dark panel colors in the Markets stylesheet', () => {
    expect(marketStyles).not.toContain('#111a27');
    expect(marketStyles).not.toContain('#151e2b');
    expect(marketStyles).not.toContain('#141c29');
  });
});
