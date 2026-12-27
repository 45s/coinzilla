import { DOCUMENT } from '@angular/common';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { InjectionToken, Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { YouTubeManagerApiPort } from './application/youtube-manager-use-cases';
import type { CommentDraft, CommentSubmission, YouTubeAccount } from './contracts';

export const YOUTUBE_MANAGER_API_BASE_URL = new InjectionToken<string>(
  'YOUTUBE_MANAGER_API_BASE_URL',
  {
    providedIn: 'root',
    factory: () => {
      const document = inject(DOCUMENT);
      const hostname = document.location?.hostname;
      const localHost = hostname === 'localhost'
        ? 'localhost'
        : hostname === '[::1]' || hostname === '::1'
          ? '[::1]'
          : '127.0.0.1';
      const configuredPort = document.querySelector('meta[name="harvester-api-port"]')?.getAttribute('content');
      const port = configuredPort && /^\d{1,5}$/.test(configuredPort) && Number(configuredPort) > 0 && Number(configuredPort) <= 65_535
        ? configuredPort
        : '4201';
      return `http://${localHost}:${port}/api/v1/youtube-manager`;
    },
  },
);

interface SessionResponse { readonly authenticated: boolean; }
interface PairingResponse { readonly authenticated: true; readonly csrfToken: string; }
interface AccountsResponse { readonly accounts: readonly YouTubeAccount[]; }
interface DraftsResponse { readonly drafts: readonly CommentDraft[]; }
interface SubmissionsResponse { readonly submissions: readonly CommentSubmission[]; }
interface DraftResponse { readonly draft: CommentDraft; }
interface SubmissionResponse { readonly submission: CommentSubmission; }
interface AuthorizationResponse { readonly authorizationUrl: string; }

@Injectable({ providedIn: 'root' })
export class YouTubeManagerApi implements YouTubeManagerApiPort {
  private readonly http = inject(HttpClient);
  private readonly document = inject(DOCUMENT);
  private readonly baseUrl = inject(YOUTUBE_MANAGER_API_BASE_URL);

  getSession(): Promise<SessionResponse> {
    return firstValueFrom(this.http.get<SessionResponse>(`${this.baseUrl}/session`, {
      withCredentials: true,
    }));
  }

  pair(pairingCode: string): Promise<PairingResponse> {
    return firstValueFrom(this.http.post<PairingResponse>(
      `${this.baseUrl}/pairing`,
      { pairingCode },
      { withCredentials: true },
    ));
  }

  logout(): Promise<{ readonly authenticated: false }> {
    return firstValueFrom(this.http.delete<{ readonly authenticated: false }>(
      `${this.baseUrl}/session`,
      { withCredentials: true, headers: this.csrfHeaders() },
    ));
  }

  listAccounts(): Promise<AccountsResponse> {
    return firstValueFrom(this.http.get<AccountsResponse>(`${this.baseUrl}/accounts`, {
      withCredentials: true,
    }));
  }

  beginGoogleAuthorization(): Promise<AuthorizationResponse> {
    return firstValueFrom(this.http.post<AuthorizationResponse>(
      `${this.baseUrl}/oauth/authorize`,
      {},
      { withCredentials: true, headers: this.csrfHeaders() },
    ));
  }

  disconnectAccount(accountId: string): Promise<{ readonly disconnected: true }> {
    return firstValueFrom(this.http.delete<{ readonly disconnected: true }>(
      `${this.baseUrl}/accounts/${encodeURIComponent(accountId)}`,
      { withCredentials: true, headers: this.csrfHeaders() },
    ));
  }

  listDrafts(): Promise<DraftsResponse> {
    return firstValueFrom(this.http.get<DraftsResponse>(`${this.baseUrl}/drafts`, {
      withCredentials: true,
    }));
  }

  createDraft(input: { readonly accountId: string; readonly videoUrl: string; readonly body: string }): Promise<DraftResponse> {
    return firstValueFrom(this.http.post<DraftResponse>(
      `${this.baseUrl}/drafts`,
      input,
      { withCredentials: true, headers: this.csrfHeaders() },
    ));
  }

  updateDraft(draftId: string, input: { readonly accountId: string; readonly videoUrl: string; readonly body: string }): Promise<DraftResponse> {
    return firstValueFrom(this.http.patch<DraftResponse>(
      `${this.baseUrl}/drafts/${encodeURIComponent(draftId)}`,
      input,
      { withCredentials: true, headers: this.csrfHeaders() },
    ));
  }

  markDraftReady(draftId: string): Promise<DraftResponse> {
    return firstValueFrom(this.http.post<DraftResponse>(
      `${this.baseUrl}/drafts/${encodeURIComponent(draftId)}/ready`,
      {},
      { withCredentials: true, headers: this.csrfHeaders() },
    ));
  }

  cancelDraft(draftId: string): Promise<DraftResponse> {
    return firstValueFrom(this.http.post<DraftResponse>(
      `${this.baseUrl}/drafts/${encodeURIComponent(draftId)}/cancel`,
      {},
      { withCredentials: true, headers: this.csrfHeaders() },
    ));
  }

  submitDraft(draftId: string, submissionKey: string): Promise<SubmissionResponse> {
    return firstValueFrom(this.http.post<SubmissionResponse>(
      `${this.baseUrl}/drafts/${encodeURIComponent(draftId)}/submit`,
      { confirmed: true, submissionKey },
      { withCredentials: true, headers: this.csrfHeaders() },
    ));
  }

  listSubmissions(draftId?: string): Promise<SubmissionsResponse> {
    const query = draftId ? `?draftId=${encodeURIComponent(draftId)}` : '';
    return firstValueFrom(this.http.get<SubmissionsResponse>(`${this.baseUrl}/submissions${query}`, {
      withCredentials: true,
    }));
  }

  private csrfHeaders(): HttpHeaders {
    const token = this.readCookie('youtube_manager_csrf');
    if (!token) throw new Error('The YouTube Manager session is missing its CSRF token. Pair the Dashboard again.');
    return new HttpHeaders({ 'X-CSRF-Token': token });
  }

  private readCookie(name: string): string | null {
    const cookie = this.document.cookie;
    for (const part of cookie.split(';')) {
      const separator = part.indexOf('=');
      if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
      try {
        return decodeURIComponent(part.slice(separator + 1).trim());
      } catch {
        return null;
      }
    }
    return null;
  }
}
