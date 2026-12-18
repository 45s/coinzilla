import { HttpClient, HttpErrorResponse } from "@angular/common/http"
import { Injectable, inject } from "@angular/core"
import { firstValueFrom } from "rxjs"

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
export class TradingConsoleHttpApi implements TradingConsoleApi {
  private readonly http = inject(HttpClient)

  getWorkspace(
    selection: TradingConsoleSelection,
  ): Promise<TradingConsoleEnvelope<TradingConsoleWorkspace>> {
    return this.get<TradingConsoleWorkspace>(selectedRoute(selection), "/workspace")
  }

  reconcile(selection: TradingConsoleSelection): Promise<TradingConsoleEnvelope<unknown>> {
    return this.post<unknown>(selectedRoute(selection), "/reconcile", {})
  }

  placeOrder(
    selection: TradingConsoleSelection,
    payload: TradingConsoleOrderPayload,
  ): Promise<TradingConsoleEnvelope<unknown>> {
    return this.post<unknown>(selectedRoute(selection), "/orders", payload)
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
