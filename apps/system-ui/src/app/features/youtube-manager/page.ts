import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';

import { createYouTubeManagerUseCases } from './application/youtube-manager-use-cases';
import { YouTubeManagerApi } from './api';
import { YouTubeManagerBrowserPlatform } from './platform/youtube-manager-browser-platform';
import { refreshTokenHealth as calculateRefreshTokenHealth } from './domain/refresh-token-health';
import type { CommentDraft, CommentSubmission, YouTubeAccount } from './contracts';
import {
  accountLabel,
  canPublishAccountComment,
  connectedAccounts,
  latestSubmissionForDraft,
  parseYouTubeVideoId,
  publishedCommentForAccount,
  reconcileUnresolvedAccountVideos as reconcileAccountVideoLocks,
  statusLabel,
} from './domain/youtube-manager-rules';

type SessionState = 'checking' | 'authenticated' | 'unavailable';

function getErrorStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const status = (error as { readonly status?: unknown }).status;
  return typeof status === 'number' ? status : null;
}

function resolveOAuthCallbackFailureMessage(code: string | undefined): string {
  const messages: Readonly<Record<string, string>> = {
    OAUTH_ACCESS_DENIED: 'Google authorization was denied. Try again and grant the requested YouTube comment permission.',
    OAUTH_STATE_INVALID: 'The Google authorization request expired or could not be verified. Start a new connection.',
    OAUTH_REDIRECT_MISMATCH: 'The Google OAuth callback does not match the configured redirect URI. Verify YOUTUBE_MANAGER_GOOGLE_REDIRECT_URI.',
    OAUTH_CODE_MISSING: 'Google did not return an authorization code. Start a new connection.',
    GOOGLE_AUTHORIZATION_CODE_EXCHANGE_FAILED: 'Google rejected the authorization-code exchange. Verify the OAuth client ID, client secret, redirect URI and consent configuration.',
    YOUTUBE_SCOPE_NOT_GRANTED: 'The required YouTube comment permission was not granted. Reconnect the account and approve the YouTube comment scope.',
    GOOGLE_ACCOUNT_LINK_FAILED: 'Google identity could not be verified or the account credentials could not be saved. Check the Harvester YouTube Manager log for the underlying reason.',
    GOOGLE_TEMPORARILY_UNAVAILABLE: 'Google OAuth is temporarily unavailable. Check Harvester connectivity and the YouTube Manager log.',
    YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_KEY_UNAVAILABLE: 'Harvester is missing the encryption key version required by this OAuth operation. Restore that historical key in YOUTUBE_MANAGER_CREDENTIAL_KEYS, then start a new Google connection.',
    YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_FAILED: 'Stored OAuth credentials could not be authenticated and decrypted. Verify the configured credential key ring and inspect the Harvester log.',
    YOUTUBE_MANAGER_OAUTH_VERIFIER_ROTATION_CONFLICT: 'Pending OAuth state changed before its verifier could be rotated. Start a new Google connection.',
    YOUTUBE_MANAGER_OAUTH_CALLBACK_FAILED: 'Google authorization failed. Check the Harvester YouTube Manager log for the underlying reason.',
  };
  if (code && messages[code]) return `CODE: ${code} — ${messages[code]}`;
  return code
    ? `CODE: ${code} — Google authorization was not completed. Check the Harvester YouTube Manager log for the underlying reason.`
    : 'Google authorization was not completed. You can try connecting the account again.';
}

function replaceInternalDraftTerminology(message: string): string {
  return message.replace(/drafts?/gi, (match) => match.toLowerCase() === 'drafts' ? 'comments' : 'comment');
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null) {
    const payload = (error as {
      readonly error?: {
        readonly error?: {
          readonly code?: unknown;
          readonly message?: unknown;
          readonly reason?: unknown;
        };
      };
    }).error;
    const code = payload?.error?.code;
    const message = payload?.error?.message;
    const reason = payload?.error?.reason;
    if (typeof message === 'string' && message.trim() !== '') {
      const safeCode = typeof code === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(code)
        ? `CODE: ${code} — `
        : '';
      const diagnosticMessage = `${safeCode}${message}`;
      return replaceInternalDraftTerminology(typeof reason === 'string' && reason.trim() !== ''
        ? `${diagnosticMessage} REASON: ${reason}`
        : diagnosticMessage);
    }
    const status = getErrorStatus(error);
    if (status === 0) return "Harvester's local API is unavailable. Check that Harvester is running.";
    if (status !== null) return replaceInternalDraftTerminology(fallback);
  }
  if (error instanceof Error && error.message.trim() !== '') {
    return replaceInternalDraftTerminology(error.message);
  }
  return replaceInternalDraftTerminology(fallback);
}

@Component({
  selector: 'app-youtube-manager',
  standalone: true,
  templateUrl: './page.html',
  styleUrl: './page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class YouTubeManagerComponent {
  private readonly api = inject(YouTubeManagerApi);
  private readonly useCases = createYouTubeManagerUseCases(this.api);
  private readonly platform = inject(YouTubeManagerBrowserPlatform);
  private readonly destroyRef = inject(DestroyRef);

  readonly sessionState = signal<SessionState>('checking');
  readonly accounts = signal<readonly YouTubeAccount[]>([]);
  readonly drafts = signal<readonly CommentDraft[]>([]);
  readonly submissions = signal<readonly CommentSubmission[]>([]);
  readonly videoUrl = signal('');
  readonly commentBodies = signal<Readonly<Record<string, string>>>({});
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly unresolvedAccountVideos = signal<readonly string[]>([]);
  readonly errorMessage = signal<string | null>(null);
  readonly noticeMessage = signal<string | null>(null);
  readonly healthNow = signal(Date.now());
  readonly videoTitle = signal<string | null>(null);
  readonly videoTitleLoading = signal(false);
  readonly videoTitleError = signal(false);
  readonly accountOrder = signal<readonly string[]>(this.platform.loadAccountOrder());
  private videoTitleRequest = 0;
  private videoUrlEdited = false;
  private draggedAccountId: string | null = null;

  readonly connectedAccounts = computed(() => {
    const accounts = connectedAccounts(this.accounts());
    const order = this.accountOrder();
    return [...accounts].sort((left, right) => {
      const leftIndex = order.indexOf(left.id);
      const rightIndex = order.indexOf(right.id);
      if (leftIndex < 0 && rightIndex < 0) return 0;
      if (leftIndex < 0) return 1;
      if (rightIndex < 0) return -1;
      return leftIndex - rightIndex;
    });
  });

  constructor() {
    const stopHealthClock = this.platform.startInterval(
      () => this.healthNow.set(Date.now()),
      60_000,
    );
    this.destroyRef.onDestroy(stopHealthClock);
    void this.initialize();
  }

  refreshTokenHealth(account: YouTubeAccount) {
    return calculateRefreshTokenHealth({
      refreshTokenUpdatedAt: account.refreshTokenUpdatedAt,
      now: this.healthNow(),
    });
  }

  async initialize(): Promise<void> {
    const callbackResult = this.platform.readOAuthCallbackResult();
    try {
      const session = await this.useCases.getSession();
      if (!session.authenticated) {
        this.sessionState.set('unavailable');
        this.errorMessage.set('The local YouTube Manager did not establish a browser session. Reload the page and check the Harvester API logs.');
        this.showOAuthCallbackResult(callbackResult);
        return;
      }
      this.sessionState.set('authenticated');
      let sharedSettingError: unknown = null;
      try {
        const setting = await this.useCases.loadSharedVideoUrl();
        if (!this.videoUrlEdited) {
          this.videoUrl.set(setting.videoUrl);
          void this.loadVideoTitle(setting.videoUrl);
        }
      } catch (error) {
        sharedSettingError = error;
      }
      await this.refreshData();
      if (sharedSettingError) {
        this.errorMessage.set(getErrorMessage(sharedSettingError, 'The shared video URL could not be loaded.'));
      }
      this.showOAuthCallbackResult(callbackResult);
    } catch (error) {
      this.sessionState.set('unavailable');
      this.errorMessage.set(getErrorMessage(error, "The Harvester-hosted YouTube Manager endpoint could not be checked."));
      this.showOAuthCallbackResult(callbackResult);
    }
  }

  updateVideoUrl(event: Event): void {
    const videoUrl = (event.target as HTMLInputElement).value.trim();
    this.videoUrlEdited = true;
    this.videoUrl.set(videoUrl);
    this.commentBodies.set({});
    void this.loadVideoTitle(videoUrl);
    this.persistSelectedVideoUrl();
  }

  clearVideoUrl(): void {
    this.videoUrlEdited = true;
    this.videoUrl.set('');
    this.commentBodies.set({});
    this.videoTitleRequest += 1;
    this.videoTitle.set(null);
    this.videoTitleError.set(false);
    this.videoTitleLoading.set(false);
    this.persistSelectedVideoUrl();
  }

  private persistSelectedVideoUrl(): void {
    void this.useCases.persistSharedVideoUrl(this.videoUrl()).catch((error) => {
      this.errorMessage.set(getErrorMessage(error, 'The shared video URL could not be saved.'));
    });
  }

  private async loadVideoTitle(videoUrl: string): Promise<void> {
    const request = ++this.videoTitleRequest;
    this.videoTitle.set(null);
    this.videoTitleError.set(false);
    if (!parseYouTubeVideoId(videoUrl)) {
      this.videoTitleLoading.set(false);
      return;
    }
    this.videoTitleLoading.set(true);
    try {
      const title = await this.platform.fetchVideoTitle(videoUrl);
      if (request !== this.videoTitleRequest) return;
      this.videoTitle.set(title);
      this.videoTitleError.set(!title);
    } catch {
      if (request !== this.videoTitleRequest) return;
      this.videoTitleError.set(true);
    } finally {
      if (request === this.videoTitleRequest) this.videoTitleLoading.set(false);
    }
  }

  onAccountDragStart(accountId: string, event: DragEvent): void {
    this.draggedAccountId = accountId;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', accountId);
    }
  }

  onAccountDragOver(event: DragEvent): void {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  }

  onAccountDrop(targetAccountId: string, event: DragEvent): void {
    event.preventDefault();
    const sourceAccountId = this.draggedAccountId ?? event.dataTransfer?.getData('text/plain') ?? '';
    this.draggedAccountId = null;
    if (!sourceAccountId || sourceAccountId === targetAccountId) return;
    const current = this.connectedAccounts().map((account) => account.id);
    const sourceIndex = current.indexOf(sourceAccountId);
    const targetIndex = current.indexOf(targetAccountId);
    if (sourceIndex < 0 || targetIndex < 0) return;
    current.splice(sourceIndex, 1);
    current.splice(targetIndex, 0, sourceAccountId);
    this.accountOrder.set(current);
    this.platform.saveAccountOrder(current);
  }

  onAccountDragEnd(): void {
    this.draggedAccountId = null;
  }

  updateCommentBody(accountId: string, event: Event): void {
    const body = (event.target as HTMLTextAreaElement).value;
    this.commentBodies.update((current) => ({ ...current, [accountId]: body }));
  }

  async refreshData(): Promise<boolean> {
    if (this.sessionState() !== 'authenticated') return false;
    this.loading.set(true);
    this.errorMessage.set(null);
    try {
      const data = await this.useCases.loadDashboardData();
      this.accounts.set(data.accounts);
      this.drafts.set(data.drafts);
      this.submissions.set(data.submissions);
      this.reconcileUnresolvedAccountVideos(data.drafts, data.submissions);
      return true;
    } catch (error) {
      this.errorMessage.set(getErrorMessage(error, 'YouTube Manager data could not be loaded.'));
      return false;
    } finally {
      this.loading.set(false);
    }
  }

  async connectGoogle(account?: YouTubeAccount): Promise<void> {
    this.saving.set(true);
    this.errorMessage.set(null);
    try {
      const authorizationUrl = await this.useCases.beginGoogleAuthorization();
      const target = new URL(authorizationUrl);
      if (account?.email) {
        target.searchParams.set('login_hint', account.email);
      }
      this.platform.navigate(target.toString());
    } catch (error) {
      const fallback = account
        ? 'Google account reconnection could not be started.'
        : 'Google authorization could not be started.';
      this.errorMessage.set(getErrorMessage(error, fallback));
      this.saving.set(false);
    }
  }

  async disconnectAccount(account: YouTubeAccount): Promise<void> {
    this.saving.set(true);
    this.errorMessage.set(null);
    try {
      await this.useCases.disconnectAccount(account.id);
      this.noticeMessage.set('The YouTube account was disconnected and its stored credential was deleted.');
      await this.refreshData();
    } catch (error) {
      this.errorMessage.set(getErrorMessage(error, 'The account could not be disconnected.'));
    } finally {
      this.saving.set(false);
    }
  }

  hasInactiveAccounts(): boolean {
    return this.accounts().some((account) => account.status !== 'connected');
  }

  private accountVideoKey(accountId: string, videoId: string): string {
    return `${accountId}:${videoId}`;
  }

  private addUnresolvedAccountVideo(accountId: string, videoId: string): void {
    const key = this.accountVideoKey(accountId, videoId);
    this.unresolvedAccountVideos.update((current) => current.includes(key) ? current : [...current, key]);
  }

  private reconcileUnresolvedAccountVideos(
    drafts: readonly CommentDraft[],
    submissions: readonly CommentSubmission[],
  ): void {
    this.unresolvedAccountVideos.set(reconcileAccountVideoLocks({
      keys: this.unresolvedAccountVideos(),
      drafts,
      submissions,
    }));
  }

  existingPublishedComment(accountId: string): ReturnType<typeof publishedCommentForAccount> {
    const videoId = parseYouTubeVideoId(this.videoUrl());
    if (!videoId) return null;
    return publishedCommentForAccount({
      accountId,
      videoId,
      drafts: this.drafts(),
      submissions: this.submissions(),
    });
  }

  commentBodyForAccount(accountId: string): string {
    if (Object.hasOwn(this.commentBodies(), accountId)) return this.commentBodies()[accountId] ?? '';
    return this.existingPublishedComment(accountId)?.draft.body ?? '';
  }

  canPublishForAccount(accountId: string): boolean {
    const videoId = parseYouTubeVideoId(this.videoUrl());
    if (!videoId || this.saving()) return false;
    if (this.unresolvedAccountVideos().includes(this.accountVideoKey(accountId, videoId))) return false;
    return canPublishAccountComment({
      accountId,
      videoId,
      body: this.commentBodyForAccount(accountId),
      accounts: this.accounts(),
      drafts: this.drafts(),
      submissions: this.submissions(),
      blockedAccountVideos: this.unresolvedAccountVideos(),
    });
  }

  canUpdateForAccount(accountId: string): boolean {
    const existing = this.existingPublishedComment(accountId);
    const body = this.commentBodyForAccount(accountId).trim();
    return Boolean(existing && body && body.length <= 10_000 && !this.saving());
  }

  async publishComment(accountId: string): Promise<void> {
    if (!this.canPublishForAccount(accountId)) return;
    const submissionKey = this.platform.createSubmissionKey();
    if (!submissionKey) {
      this.errorMessage.set('A secure browser random-number generator is required to publish a comment.');
      return;
    }
    this.saving.set(true);
    this.errorMessage.set(null);
    this.noticeMessage.set(null);
    try {
      const result = await this.useCases.publishComment({
        input: {
          accountId,
          videoUrl: this.videoUrl(),
          body: this.commentBodyForAccount(accountId),
        },
        accounts: this.accounts(),
        submissionKey,
      });
      if (!result.ok) {
        const videoId = parseYouTubeVideoId(this.videoUrl());
        if (videoId) this.addUnresolvedAccountVideo(accountId, videoId);
        const historyLoaded = await this.refreshData();
        const persisted = latestSubmissionForDraft(this.submissions(), result.submissionRecordId);
        if (persisted && ['pending', 'unknown', 'succeeded'].includes(persisted.status)) {
          this.errorMessage.set(null);
          this.noticeMessage.set(persisted.status === 'succeeded'
            ? 'YouTube confirmed the comment was published.'
            : 'The result is not confirmed. Do not publish this comment again until its status is resolved.');
        } else if (!historyLoaded) {
          this.noticeMessage.set('Publish response interrupted; refresh comment activity before publishing again.');
        } else {
          this.errorMessage.set(getErrorMessage(
            result.error,
            'The comment could not be published. Your input has been kept.',
          ));
        }
        return;
      }
      this.submissions.update((current) => [
        ...current.filter((submission) => submission.id !== result.submission.id),
        result.submission,
      ]);
      if (result.submission.status === 'unknown' || result.submission.status === 'pending') {
        const videoId = parseYouTubeVideoId(this.videoUrl());
        if (videoId) this.addUnresolvedAccountVideo(accountId, videoId);
      }
      await this.refreshData();
      this.showSubmissionResult(result.submission);
    } catch (error) {
      const message = getErrorMessage(error, 'The comment could not be published. Your input has been kept.');
      await this.refreshData();
      this.errorMessage.set(message);
    } finally {
      this.saving.set(false);
    }
  }

  async updatePublishedComment(accountId: string): Promise<void> {
    if (!this.canUpdateForAccount(accountId)) return;
    const existing = this.existingPublishedComment(accountId);
    if (!existing) return;
    this.saving.set(true);
    this.errorMessage.set(null);
    this.noticeMessage.set(null);
    try {
      const result = await this.useCases.updatePublishedComment(
        existing.submission.id,
        this.commentBodyForAccount(accountId),
      );
      this.drafts.update((current) => current.map((draft) =>
        draft.id === result.comment.id ? result.comment : draft));
      this.noticeMessage.set(`Updated the existing comment for ${this.accountLabelForId(accountId)}.`);
    } catch (error) {
      this.errorMessage.set(getErrorMessage(
        error,
        'The existing YouTube comment could not be updated. Your input has been kept.',
      ));
    } finally {
      this.saving.set(false);
    }
  }

  private showSubmissionResult(submission: CommentSubmission): void {
    if (submission.status === 'unknown' || submission.status === 'pending') {
      this.noticeMessage.set(
        submission.errorMessage
          ?? 'The result is not confirmed. Do not publish this comment again; inspect its history.',
      );
      return;
    }
    if (submission.status === 'succeeded') {
      this.noticeMessage.set('YouTube confirmed the comment was published.');
      return;
    }
    this.noticeMessage.set([
      `YouTube did not confirm publication (${(submission.errorCode ? replaceInternalDraftTerminology(submission.errorCode) : 'request failed')}).`,
      submission.errorMessage
        ? replaceInternalDraftTerminology(submission.errorMessage)
        : null,
    ].filter(Boolean).join(' '));
  }

  async logout(): Promise<void> {
    this.saving.set(true);
    this.errorMessage.set(null);
    try {
      await this.useCases.logout();
      this.accounts.set([]);
      this.drafts.set([]);
      this.submissions.set([]);
      this.commentBodies.set({});
      this.unresolvedAccountVideos.set([]);
      this.videoUrl.set('');
      this.videoUrlEdited = false;
      this.sessionState.set('checking');
      await this.initialize();
      this.noticeMessage.set('The local Dashboard session was revoked.');
    } catch (error) {
      this.errorMessage.set(getErrorMessage(error, 'The local session could not be revoked.'));
    } finally {
      this.saving.set(false);
    }
  }

  videoIdForSubmission(submission: CommentSubmission): string | null {
    return this.drafts().find((draft) => draft.id === submission.draftId)?.videoId ?? null;
  }

  submissionErrorMessage(submission: CommentSubmission): string | null {
    return submission.errorMessage
      ? replaceInternalDraftTerminology(submission.errorMessage)
      : null;
  }

  submissionErrorCode(submission: CommentSubmission): string | null {
    return submission.errorCode
      ? replaceInternalDraftTerminology(submission.errorCode)
      : null;
  }

  accountLabelForId(accountId: string): string {
    const account = this.accounts().find((entry) => entry.id === accountId);
    return account ? accountLabel(account) : 'Assigned account';
  }

  statusLabel(status: string): string {
    return statusLabel(status);
  }

  accountLabel(account: YouTubeAccount): string {
    return accountLabel(account);
  }

  private showOAuthCallbackResult(
    result: ReturnType<YouTubeManagerBrowserPlatform['readOAuthCallbackResult']>,
  ): void {
    if (result === 'connected') {
      this.noticeMessage.set('Google account connected. Refreshing account state…');
    }
    if (result === 'authorization_failed' || result?.startsWith('authorization_failed:')) {
      const code = result.includes(':') ? result.split(':', 2)[1] : undefined;
      this.errorMessage.set(resolveOAuthCallbackFailureMessage(code));
    }
    if (result === 'unavailable') {
      this.errorMessage.set("Google OAuth is not configured in Harvester's YouTube Manager settings.");
    }
  }
}
