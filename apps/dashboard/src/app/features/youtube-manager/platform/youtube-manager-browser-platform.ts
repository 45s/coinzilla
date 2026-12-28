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

  confirm(message: string): boolean {
    return this.document.defaultView?.confirm(message) ?? false;
  }

  createSubmissionKey(): string | null {
    const crypto = this.document.defaultView?.crypto;
    return crypto?.randomUUID?.() ?? null;
  }

  navigate(url: string): void {
    this.document.defaultView?.location.assign(url);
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
