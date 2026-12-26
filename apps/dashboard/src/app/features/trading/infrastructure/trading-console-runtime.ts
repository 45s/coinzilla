import { DOCUMENT } from "@angular/common"
import { Injectable, inject } from "@angular/core"

import { createBrowserActions } from "../../../platform/browser-actions"
import type { TradingConsoleRuntime } from "../application/trading-console-controller"

@Injectable({ providedIn: "root" })
export class TradingConsoleRuntimeAdapter implements TradingConsoleRuntime {
  private readonly actions = createBrowserActions(inject(DOCUMENT))

  now(): number {
    return Date.now()
  }

  timestamp(): string {
    return new Date().toISOString()
  }

  createId(): string {
    return `cz-${this.actions.createId().replaceAll("-", "").slice(0, 26)}`
  }

  copyText(text: string): Promise<void> {
    return this.actions.copyText(text)
  }
}
