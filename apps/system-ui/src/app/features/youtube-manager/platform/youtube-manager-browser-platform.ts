import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';

export type YouTubeManagerOAuthCallbackResult =
  | 'connected'
  | 'authorization_failed'
  | `authorization_failed:${string}`
  | 'unavailable'
  | null;

@Injectable({ providedIn: 'root' })
export class YouTubeManagerBrowserPlatform {
  private readonly document = inject(DOCUMENT);

  startInterval(callback: () => void, intervalMs: number): () => void {
    const view = this.document.defaultView;
    if (!view) return () => undefined;
    const handle = view.setInterval(callback, intervalMs);
    return () => view.clearInterval(handle);
  }

  createSubmissionKey(): string | null {
    const crypto = this.document.defaultView?.crypto;
    return crypto?.randomUUID?.() ?? null;
  }

  addAccountLoginHint(authorizationUrl: string, email?: string): string {
    const target = new URL(authorizationUrl);
    if (email) target.searchParams.set('login_hint', email);
    return target.toString();
  }

  navigate(url: string): void {
    this.document.defaultView?.location.assign(url);
  }

  async fetchVideoTitle(videoUrl: string): Promise<string | null> {
    const view = this.document.defaultView;
    if (!view) return null;
    const endpoint = new URL('https://www.youtube.com/oembed');
    endpoint.searchParams.set('url', videoUrl);
    endpoint.searchParams.set('format', 'json');
    const response = await view.fetch(endpoint.toString(), { headers: { accept: 'application/json' } });
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    if (typeof payload !== 'object' || payload === null || !('title' in payload)) return null;
    const title = (payload as { readonly title?: unknown }).title;
    return typeof title === 'string' && title.trim() ? title.trim() : null;
  }

  loadAccountOrder(): readonly string[] {
    try {
      const raw = this.document.defaultView?.localStorage.getItem('youtube-manager-account-order');
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string') ? parsed : [];
    } catch {
      return [];
    }
  }

  saveAccountOrder(accountIds: readonly string[]): void {
    try {
      this.document.defaultView?.localStorage.setItem('youtube-manager-account-order', JSON.stringify(accountIds));
    } catch {
      // Keep the current in-memory order when browser storage is unavailable.
    }
  }

  readOAuthCallbackResult(): YouTubeManagerOAuthCallbackResult {
    const view = this.document.defaultView;
    if (!view) return null;
    const query = new URLSearchParams(view.location.search);
    const result = query.get('youtubeManager');
    if (
      result !== 'connected'
      && result !== 'authorization_failed'
      && result !== 'unavailable'
    ) {
      return null;
    }
    const callbackErrorCode = query.get('youtubeManagerErrorCode');
    query.delete('youtubeManager');
    query.delete('youtubeManagerErrorCode');
    const nextSearch = query.toString();
    const nextUrl = view.location.pathname
      + (nextSearch ? `?${nextSearch}` : '')
      + view.location.hash;
    view.history.replaceState(null, '', nextUrl);
    if (
      result === 'authorization_failed'
      && typeof callbackErrorCode === 'string'
      && /^[A-Z0-9_]{1,80}$/.test(callbackErrorCode)
    ) {
      return `authorization_failed:${callbackErrorCode}`;
    }
    return result;
  }
}
