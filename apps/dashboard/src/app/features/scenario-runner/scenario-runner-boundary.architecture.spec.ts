import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sourcePaths = [
  'src/app/features/scenario-runner/application.ts',
  'src/app/features/scenario-runner/core/run-contract.ts',
  'src/app/features/scenario-runner/core/graph-workspace.ts',
  'src/app/features/scenario-runner/core/workspace-contract.ts',
  'src/app/features/scenario-runner/core/create-scenario-run-presentation.ts',
  'src/app/features/scenario-runner/page.ts',
  'src/app/features/scenario-runner/page.html',
];

describe('Dashboard Scenario Runner ownership boundary', () => {
  it('keeps strategy and trading semantics out of application and presentation code', () => {
    const sources = sourcePaths.map((path) => readFileSync(path, 'utf8'));
    const combined = sources.join('\\n');

    // Strategy identity is generic backend metadata; domain names and trading rules stay backend-owned.
    expect(combined).not.toMatch(/\\b(?:strategyId|Recovery Seller|Conservative|RS-|CG-|profitability|accounting|brokerOrderId)\\b/i);
    expect(combined).not.toMatch(/\\b(?:BUY|SELL|STOP)\\b/);
  });

  it('keeps the opaque routing field in the adapter and uses backend-published strategy metadata', () => {
    const adapter = readFileSync('src/app/features/scenario-runner/api.ts', 'utf8');
    const application = readFileSync('src/app/features/scenario-runner/application.ts', 'utf8');

    expect(adapter).toMatch(/strategyId/);
    expect(adapter).toMatch(/registrationId/);
    expect(adapter).toMatch(/strategyKey/);
    expect(adapter).toMatch(/strategyName/);
    expect(application).toMatch(/readonly strategyKey: string/);
    expect(application).toMatch(/readonly strategyName: string/);
    expect(adapter).not.toMatch(/\\b(?:Recovery Seller|Conservative|RS-|CG-|BUY|SELL|STOP)\\b/i);
  });
});
