import { HttpClient, HttpErrorResponse } from "@angular/common/http"
import { Injectable, inject } from "@angular/core"
import { firstValueFrom } from "rxjs"

import type { MergeEnvelope, MergePreview, MergeSelection, OrderMergeApi } from "../application/order-merge-controller"

import type {
  TradingConsoleApi,
  TradingConsoleEnvelope,
  TradingConsoleOrderPayload,
  TradingConsoleSelection,
  TradingConsoleWorkspace,
} from "../application/trading-console-controller"

const API = "http://127.0.0.1:4201/api/v1/trading/console"

function selectedRoute(selection: TradingConsoleSelection): string {
  return `${API}/${selection.broker}/${selection.marketType}`
}

function describeHttpError(error: unknown): string {
  const payload = error instanceof HttpErrorResponse ? error.error : null
  const providerMessage = payload?.errors?.[0]?.message
    ?? payload?.error?.message
    ?? payload?.message
  let message: string
  if (typeof providerMessage === "string") {
    message = providerMessage
  } else if (error instanceof Error) {
    message = error.message
  } else {
    message = String(error)
  }
  return message.replace(
    /(api[_-]?key|api[_-]?secret|signature|secret)\s*[:=]\s*[^\s,;]+/gi,
    "$1=[REDACTED]",
  )
}

@Injectable({ providedIn: "root" })
export class TradingConsoleHttpApi implements TradingConsoleApi, OrderMergeApi {
  private readonly http = inject(HttpClient)

  getWorkspace(
    selection: TradingConsoleSelection,
    symbol?: string,
  ): Promise<TradingConsoleEnvelope<TradingConsoleWorkspace>> {
    const query = symbol ? `?symbol=${encodeURIComponent(symbol)}` : ""
    return this.get<TradingConsoleWorkspace>(selectedRoute(selection), `/workspace${query}`)
  }

  reconcile(selection: TradingConsoleSelection, symbol?: string): Promise<TradingConsoleEnvelope<unknown>> {
    return this.post<unknown>(selectedRoute(selection), "/reconcile", { symbol })
  }

  placeOrder(
    selection: TradingConsoleSelection,
    payload: TradingConsoleOrderPayload,
  ): Promise<TradingConsoleEnvelope<unknown>> {
    return this.post<unknown>(selectedRoute(selection), "/orders", payload)
  }

  previewMergeOrders(
    selection: MergeSelection,
    sourceOrderIds: readonly string[],
  ): Promise<MergeEnvelope<MergePreview>> {
    return this.post<MergePreview>(selectedRoute(selection), "/merge-preview", {
      sourceOrderIds,
      symbol: selection.symbol,
      providerInstanceId: selection.providerInstanceId,
      accountId: selection.accountId,
      environment: selection.environment,
    })
  }

  mergeOrders(
    selection: MergeSelection,
    sourceOrderIds: readonly string[],
  ): Promise<MergeEnvelope<unknown>> {
    return this.post<unknown>(selectedRoute(selection), "/merge", {
      sourceOrderIds,
      symbol: selection.symbol,
      providerInstanceId: selection.providerInstanceId,
      accountId: selection.accountId,
      environment: selection.environment,
      confirmation: "MERGE SELECTED ORDERS",
    })
  }

  private async get<T>(base: string, path: string): Promise<TradingConsoleEnvelope<T>> {
    try {
      return await firstValueFrom(
        this.http.get<TradingConsoleEnvelope<T>>(`${base}${path}`),
      )
    } catch (error) {
      throw new Error(describeHttpError(error))
    }
  }

  private async post<T>(
    base: string,
    path: string,
    body: unknown,
  ): Promise<TradingConsoleEnvelope<T>> {
    try {
      return await firstValueFrom(
        this.http.post<TradingConsoleEnvelope<T>>(`${base}${path}`, body),
      )
    } catch (error) {
      throw new Error(describeHttpError(error))
    }
  }
}
