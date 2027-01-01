import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { OperatorApi } from './api';
import { describeOperatorRequestError } from './application/describe-error';
import { prepareOperatorCommand, type OperatorCommandName } from './application/prepare-operator-command';
import { submitOperatorCommand } from './application/submit-operator-command';
import { readOperatorMarkets } from './view-model';

interface PendingCommand {
  readonly command: OperatorCommandName;
  readonly symbol?: string;
  readonly label: string;
}
@Component({
  selector: 'app-operator',
  standalone: true,
  templateUrl: './page.html',
  styleUrl: './page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OperatorComponent {
  private readonly api = inject(OperatorApi);

  readonly connected = signal(false);
  readonly loading = signal(false);
  readonly commandRunning = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly successMessage = signal<string | null>(null);
  readonly status = signal<unknown>(null);
  readonly markets = signal<unknown>(null);
  readonly positions = signal<unknown>(null);
  readonly orders = signal<unknown>(null);
  readonly balances = signal<unknown>(null);
  readonly pendingCommand = signal<PendingCommand | null>(null);
  readonly marketRows = computed(() => readOperatorMarkets(this.markets()));

  constructor() {
    void this.refresh();
  }

  async refresh(): Promise<void> {
    this.loading.set(true);
    this.errorMessage.set(null);
    try {
      const snapshot = await this.api.loadWorkspace();
      this.status.set(snapshot.status);
      this.markets.set(snapshot.markets);
      this.positions.set(snapshot.positions);
      this.orders.set(snapshot.orders);
      this.balances.set(snapshot.balances);
      this.connected.set(true);
    } catch (error) {
      this.connected.set(false);
      this.errorMessage.set(describeOperatorRequestError({
        error,
        operation: 'request',
        fallbackMessage: 'Operator request failed.',
      }));
    } finally {
      this.loading.set(false);
    }
  }

  requestCommand(command: OperatorCommandName, selectedSymbol?: string): void {
    const prepared = prepareOperatorCommand({
      command,
      selectedSymbol,
      markets: this.marketRows(),
    });
    if (!prepared.ok) {
      this.errorMessage.set(prepared.message);
      return;
    }
    const labels: Record<OperatorCommandName, string> = {
      pause: `Pause BUYs for ${prepared.symbol ?? ''}`,
      unpause: `Unpause BUYs for ${prepared.symbol ?? ''}`,
      pauseallbuys: 'Pause BUYs across all markets',
      resumeallbuys: 'Resume BUYs across all markets',
    };
    this.errorMessage.set(null);
    this.successMessage.set(null);
    this.pendingCommand.set({
      command: prepared.command,
      ...(prepared.symbol ? { symbol: prepared.symbol } : {}),
      label: labels[prepared.command],
    });
  }

  cancelCommand(): void {
    this.pendingCommand.set(null);
  }

  async confirmCommand(): Promise<void> {
    const pending = this.pendingCommand();
    if (!pending || this.commandRunning() || !this.connected()) return;
    this.commandRunning.set(true);
    this.errorMessage.set(null);
    this.successMessage.set(null);
    try {
      const result = await submitOperatorCommand({
        gateway: this.api,
        command: pending.command,
        selectedSymbol: pending.symbol,
        markets: this.marketRows(),
      });
      if (!result.ok) {
        this.errorMessage.set(result.message);
        return;
      }
      this.pendingCommand.set(null);
      this.successMessage.set(`${pending.label} completed. Harvester accepted the command.`);
      await this.refresh();
    } catch (error) {
      this.errorMessage.set(describeOperatorRequestError({
        error,
        operation: 'request',
        fallbackMessage: 'Operator request failed.',
      }));
    } finally {
      this.commandRunning.set(false);
    }
  }

  formatJson(value: unknown): string {
    return value === null ? 'Waiting for Harvester…' : JSON.stringify(value, null, 2) ?? String(value);
  }

}
