import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { createYouTubeManagerUseCases } from './application/youtube-manager-use-cases';
import { YouTubeManagerApi } from './api';
import { YouTubeManagerBrowserPlatform } from './platform/youtube-manager-browser-platform';
import type { CommentDraft, CommentSubmission, YouTubeAccount } from './contracts';
import {
  accountLabel,
  accountsRequiringReauthorization,
  canCreateDraft,
  connectedAccounts,
  latestSubmissionForDraft,
  statusLabel,
} from './domain/youtube-manager-rules';

type PairingState = 'checking' | 'unpaired' | 'authenticated' | 'unavailable';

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
      return typeof reason === 'string' && reason.trim() !== ''
        ? `${diagnosticMessage} REASON: ${reason}`
        : diagnosticMessage;
    }
    const status = getErrorStatus(error);
    if (status === 0) return "Harvester's local API is unavailable. Check that Harvester is running.";
    if (status !== null) return fallback;
  }
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message;
  }
  return fallback;
}

@Component({
  selector: 'app-youtube-manager',
  standalone: true,
  imports: [DatePipe],
  templateUrl: './page.html',
  styleUrl: './page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class YouTubeManagerComponent {
  private readonly api = inject(YouTubeManagerApi);
  private readonly useCases = createYouTubeManagerUseCases(this.api);
  private readonly platform = inject(YouTubeManagerBrowserPlatform);

  readonly pairingState = signal<PairingState>('checking');
  readonly pairingCode = signal('');
  readonly accounts = signal<readonly YouTubeAccount[]>([]);
  readonly drafts = signal<readonly CommentDraft[]>([]);
  readonly submissions = signal<readonly CommentSubmission[]>([]);
  readonly selectedAccountId = signal('');
  readonly videoUrl = signal('');
  readonly commentBody = signal('');
  readonly editingDraftId = signal<string | null>(null);
  readonly editAccountId = signal('');
  readonly editVideoUrl = signal('');
  readonly editBody = signal('');
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly noticeMessage = signal<string | null>(null);

  readonly connectedAccounts = computed(() => connectedAccounts(this.accounts()));
  readonly reauthorizationAccounts = computed(() => accountsRequiringReauthorization(this.accounts()));
  readonly canCreateDraft = computed(() => canCreateDraft({
    accounts: this.accounts(),
    selectedAccountId: this.selectedAccountId(),
    videoUrl: this.videoUrl(),
    body: this.commentBody(),
  }) && !this.saving());

  constructor() {
    void this.initialize();
  }

  async initialize(): Promise<void> {
    const callbackResult = this.platform.readOAuthCallbackResult();
    try {
      const session = await this.useCases.getSession();
      if (!session.authenticated) {
        this.pairingState.set('unpaired');
        this.showOAuthCallbackResult(callbackResult);
        return;
      }
      this.pairingState.set('authenticated');
      await this.refreshData();
      this.showOAuthCallbackResult(callbackResult);
    } catch (error) {
      if (getErrorStatus(error) === 401) {
        this.pairingState.set('unpaired');
        this.showOAuthCallbackResult(callbackResult);
        return;
      }
      this.pairingState.set('unavailable');
      this.errorMessage.set(getErrorMessage(error, "The Harvester-hosted YouTube Manager endpoint could not be checked."));
      this.showOAuthCallbackResult(callbackResult);
    }
  }

  updatePairingCode(event: Event): void {
    this.pairingCode.set((event.target as HTMLInputElement).value);
  }

  updateSelectedAccount(event: Event): void {
    this.selectedAccountId.set((event.target as HTMLSelectElement).value);
  }

  updateVideoUrl(event: Event): void {
    this.videoUrl.set((event.target as HTMLInputElement).value);
  }

  updateCommentBody(event: Event): void {
    this.commentBody.set((event.target as HTMLTextAreaElement).value);
  }

  updateEditAccount(event: Event): void {
    this.editAccountId.set((event.target as HTMLSelectElement).value);
  }

  updateEditVideoUrl(event: Event): void {
    this.editVideoUrl.set((event.target as HTMLInputElement).value);
  }

  updateEditBody(event: Event): void {
    this.editBody.set((event.target as HTMLTextAreaElement).value);
  }

  async pair(): Promise<void> {
    this.saving.set(true);
    this.errorMessage.set(null);
    try {
      await this.useCases.pair(this.pairingCode());
      this.pairingCode.set('');
      this.pairingState.set('authenticated');
      await this.refreshData();
      this.noticeMessage.set('This Dashboard is paired with the local YouTube Manager.');
    } catch (error) {
      this.errorMessage.set(getErrorMessage(error, "Pairing failed. Check the one-time code and Harvester configuration."));
    } finally {
      this.saving.set(false);
    }
  }

  async refreshData(): Promise<void> {
    if (this.pairingState() !== 'authenticated') return;
    this.loading.set(true);
    this.errorMessage.set(null);
    try {
      const data = await this.useCases.loadDashboardData();
      this.accounts.set(data.accounts);
      this.drafts.set(data.drafts);
      this.submissions.set(data.submissions);
      const selectedAccountId = this.selectedAccountId();
      if (
        selectedAccountId
        && !data.accounts.some((account) => account.id === selectedAccountId && account.status === 'connected')
      ) {
        this.selectedAccountId.set('');
      }
    } catch (error) {
      this.errorMessage.set(getErrorMessage(error, 'YouTube Manager data could not be loaded.'));
    } finally {
      this.loading.set(false);
    }
  }

  async connectGoogle(): Promise<void> {
    this.saving.set(true);
    this.errorMessage.set(null);
    try {
      const authorizationUrl = await this.useCases.beginGoogleAuthorization();
      this.platform.navigate(authorizationUrl);
    } catch (error) {
      this.errorMessage.set(getErrorMessage(error, 'Google authorization could not be started.'));
      this.saving.set(false);
    }
  }

  async disconnectAccount(account: YouTubeAccount): Promise<void> {
    const confirmed = this.platform.confirm(
      `Disconnect ${account.email ?? account.displayName ?? 'this YouTube account'}? Its stored refresh credential will be revoked and deleted.`,
    );
    if (!confirmed) return;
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

  async createDraft(): Promise<void> {
    if (!this.canCreateDraft()) return;
    this.saving.set(true);
    this.errorMessage.set(null);
    try {
      await this.useCases.createDraft({
        accountId: this.selectedAccountId(),
        videoUrl: this.videoUrl(),
        body: this.commentBody(),
      }, this.accounts());
      this.videoUrl.set('');
      this.commentBody.set('');
      this.noticeMessage.set('Draft saved and assigned to the selected connected account. Nothing has been posted.');
      await this.refreshData();
    } catch (error) {
      this.errorMessage.set(getErrorMessage(error, 'The comment draft could not be saved.'));
    } finally {
      this.saving.set(false);
    }
  }

  prepareEdit(draft: CommentDraft): void {
    this.editingDraftId.set(draft.id);
    this.editAccountId.set(draft.accountId);
    this.editVideoUrl.set(`https://www.youtube.com/watch?v=${draft.videoId}`);
    this.editBody.set(draft.body);
  }

  stopEditing(): void {
    this.editingDraftId.set(null);
  }

  async saveEdit(draft: CommentDraft): Promise<void> {
    this.saving.set(true);
    this.errorMessage.set(null);
    try {
      await this.useCases.updateDraft(draft, {
        accountId: this.editAccountId(),
        videoUrl: this.editVideoUrl(),
        body: this.editBody(),
      }, this.accounts(), this.submissions());
      this.editingDraftId.set(null);
      this.noticeMessage.set('Draft updated. Review it and prepare it again before submission.');
      await this.refreshData();
    } catch (error) {
      this.errorMessage.set(getErrorMessage(error, 'The draft could not be updated.'));
    } finally {
      this.saving.set(false);
    }
  }

  async markReady(draft: CommentDraft): Promise<void> {
    this.saving.set(true);
    this.errorMessage.set(null);
    try {
      await this.useCases.prepareDraft(draft, this.accounts());
      this.noticeMessage.set('Draft prepared. Submission still requires a separate confirmation.');
      await this.refreshData();
    } catch (error) {
      this.errorMessage.set(getErrorMessage(error, 'The draft could not be prepared.'));
    } finally {
      this.saving.set(false);
    }
  }

  async cancelDraft(draft: CommentDraft): Promise<void> {
    const confirmed = this.platform.confirm('Cancel this draft? No YouTube comment will be submitted.');
    if (!confirmed) return;
    this.saving.set(true);
    this.errorMessage.set(null);
    try {
      await this.useCases.cancelDraft(draft, this.submissions());
      this.noticeMessage.set('Draft cancelled.');
      await this.refreshData();
    } catch (error) {
      this.errorMessage.set(getErrorMessage(error, 'The draft could not be cancelled.'));
    } finally {
      this.saving.set(false);
    }
  }

  async submitComment(draft: CommentDraft): Promise<void> {
    const account = this.accounts().find((entry) => entry.id === draft.accountId);
    const confirmed = this.platform.confirm(
      `Submit this one comment to video ${draft.videoId} using ${account?.email ?? account?.displayName ?? 'the assigned account'}?\n\n${draft.body}\n\nThis action posts a real public YouTube comment and cannot be automatically undone.`,
    );
    if (!confirmed) return;
    const submissionKey = this.platform.createSubmissionKey();
    if (!submissionKey) {
      this.errorMessage.set('A secure browser random-number generator is required to confirm a submission.');
      return;
    }
    this.saving.set(true);
    this.errorMessage.set(null);
    try {
      const response = await this.useCases.submitDraft({
        draft,
        accounts: this.accounts(),
        submissions: this.submissions(),
        confirmed: true,
        submissionKey,
      });
      this.submissions.update((current) => [
        ...current.filter((submission) => submission.id !== response.submission.id),
        response.submission,
      ]);
      if (response.submission.status === 'unknown') {
        this.noticeMessage.set(response.submission.errorMessage
          ?? 'The YouTube request outcome is unknown. Do not submit this draft again; inspect its history first.');
      } else if (response.submission.status === 'succeeded') {
        this.noticeMessage.set('YouTube confirmed the comment submission.');
      } else {
        this.noticeMessage.set([
          `The comment was not confirmed as posted (${response.submission.errorCode ?? 'request failed'}).`,
          response.submission.errorMessage,
        ].filter(Boolean).join(' '));
      }
      await this.refreshData();
    } catch (error) {
      const message = getErrorMessage(error, 'The submission result could not be confirmed. Check history before taking any further action.');
      await this.refreshData();
      this.errorMessage.set(message);
    } finally {
      this.saving.set(false);
    }
  }

  async logout(): Promise<void> {
    this.saving.set(true);
    this.errorMessage.set(null);
    try {
      await this.useCases.logout();
      this.accounts.set([]);
      this.drafts.set([]);
      this.submissions.set([]);
      this.pairingState.set('unpaired');
      this.noticeMessage.set('The local Dashboard session was revoked.');
    } catch (error) {
      this.errorMessage.set(getErrorMessage(error, 'The local session could not be revoked.'));
    } finally {
      this.saving.set(false);
    }
  }

  latestSubmission(draftId: string): CommentSubmission | null {
    return latestSubmissionForDraft(this.submissions(), draftId);
  }

  canSubmitDraft(draft: CommentDraft): boolean {
    return this.useCases.canSubmitDraft({
      draft,
      accounts: this.accounts(),
      submissions: this.submissions(),
    }) && !this.saving();
  }

  canEditDraft(draft: CommentDraft): boolean {
    return this.useCases.canEditDraft(draft, this.submissions());
  }

  canCancelDraft(draft: CommentDraft): boolean {
    return this.useCases.canCancelDraft(draft, this.submissions());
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
