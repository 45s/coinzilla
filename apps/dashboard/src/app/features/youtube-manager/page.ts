import { DOCUMENT, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';

import { YouTubeManagerApi } from './api';
import type { CommentDraft, CommentSubmission, YouTubeAccount } from './contracts';

type PairingState = 'checking' | 'unpaired' | 'authenticated' | 'unavailable';

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof HttpErrorResponse) {
    const message = error.error?.error?.message;
    if (typeof message === 'string' && message.trim() !== '') return message;
    if (error.status === 0) return 'YouTube Manager is unavailable. Check that its local service is running.';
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
  private readonly document = inject(DOCUMENT);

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

  readonly connectedAccounts = computed(() => this.accounts().filter((account) => account.status === 'connected'));
  readonly reauthorizationAccounts = computed(() => this.accounts().filter((account) => account.status === 'reauthorization_required'));
  readonly canCreateDraft = computed(() => this.selectedAccountId() !== ''
    && this.connectedAccounts().some((account) => account.id === this.selectedAccountId())
    && this.videoUrl().trim() !== ''
    && this.commentBody().trim() !== ''
    && this.commentBody().trim().length <= 10_000
    && !this.saving());

  constructor() {
    void this.initialize();
  }

  async initialize(): Promise<void> {
    this.readOAuthCallbackResult();
    try {
      const session = await this.api.getSession();
      if (!session.authenticated) {
        this.pairingState.set('unpaired');
        return;
      }
      this.pairingState.set('authenticated');
      await this.refreshData();
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 401) {
        this.pairingState.set('unpaired');
        return;
      }
      this.pairingState.set('unavailable');
      this.errorMessage.set(getErrorMessage(error, 'The local YouTube Manager session could not be checked.'));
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
    const code = this.pairingCode().trim();
    if (code.length < 32) {
      this.errorMessage.set('Enter the one-time pairing code supplied by the local service operator.');
      return;
    }
    this.saving.set(true);
    this.errorMessage.set(null);
    try {
      await this.api.pair(code);
      this.pairingCode.set('');
      this.pairingState.set('authenticated');
      await this.refreshData();
      this.noticeMessage.set('This Dashboard is paired with the local YouTube Manager.');
    } catch (error) {
      this.errorMessage.set(getErrorMessage(error, 'Pairing failed. Check the one-time code and local service configuration.'));
    } finally {
      this.saving.set(false);
    }
  }

  async refreshData(): Promise<void> {
    if (this.pairingState() !== 'authenticated') return;
    this.loading.set(true);
    this.errorMessage.set(null);
    try {
      const [accounts, drafts, submissions] = await Promise.all([
        this.api.listAccounts(),
        this.api.listDrafts(),
        this.api.listSubmissions(),
      ]);
      this.accounts.set(accounts.accounts);
      this.drafts.set(drafts.drafts);
      this.submissions.set(submissions.submissions);
      if (!this.selectedAccountId() || !accounts.accounts.some((account) => account.id === this.selectedAccountId() && account.status === 'connected')) {
        this.selectedAccountId.set(accounts.accounts.find((account) => account.status === 'connected')?.id ?? '');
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
      const { authorizationUrl } = await this.api.beginGoogleAuthorization();
      const url = new URL(authorizationUrl);
      if (url.origin !== 'https://accounts.google.com' || url.pathname !== '/o/oauth2/v2/auth') {
        throw new Error('The local service returned an invalid Google authorization URL.');
      }
      this.document.defaultView?.location.assign(url.toString());
    } catch (error) {
      this.errorMessage.set(getErrorMessage(error, 'Google authorization could not be started.'));
      this.saving.set(false);
    }
  }

  async disconnectAccount(account: YouTubeAccount): Promise<void> {
    const confirmed = this.document.defaultView?.confirm(
      `Disconnect ${account.email ?? account.displayName ?? 'this YouTube account'}? Its stored refresh credential will be revoked and deleted.`,
    );
    if (!confirmed) return;
    this.saving.set(true);
    this.errorMessage.set(null);
    try {
      await this.api.disconnectAccount(account.id);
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
      await this.api.createDraft({
        accountId: this.selectedAccountId(),
        videoUrl: this.videoUrl().trim(),
        body: this.commentBody().trim(),
      });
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
      await this.api.updateDraft(draft.id, {
        accountId: this.editAccountId(),
        videoUrl: this.editVideoUrl().trim(),
        body: this.editBody().trim(),
      });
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
      await this.api.markDraftReady(draft.id);
      this.noticeMessage.set('Draft prepared. Submission still requires a separate confirmation.');
      await this.refreshData();
    } catch (error) {
      this.errorMessage.set(getErrorMessage(error, 'The draft could not be prepared.'));
    } finally {
      this.saving.set(false);
    }
  }

  async cancelDraft(draft: CommentDraft): Promise<void> {
    const confirmed = this.document.defaultView?.confirm('Cancel this draft? No YouTube comment will be submitted.');
    if (!confirmed) return;
    this.saving.set(true);
    this.errorMessage.set(null);
    try {
      await this.api.cancelDraft(draft.id);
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
    const confirmed = this.document.defaultView?.confirm(
      `Submit this one comment to video ${draft.videoId} using ${account?.email ?? account?.displayName ?? 'the assigned account'}?\n\n${draft.body}\n\nThis action posts a real public YouTube comment and cannot be automatically undone.`,
    );
    if (!confirmed) return;
    const crypto = this.document.defaultView?.crypto;
    const randomUUID = crypto?.randomUUID?.bind(crypto);
    if (!randomUUID) {
      this.errorMessage.set('A secure browser random-number generator is required to confirm a submission.');
      return;
    }
    this.saving.set(true);
    this.errorMessage.set(null);
    try {
      const response = await this.api.submitDraft(draft.id, randomUUID());
      if (response.submission.status === 'unknown') {
        this.noticeMessage.set('The YouTube request outcome is unknown. Do not submit this draft again; inspect its history first.');
      } else if (response.submission.status === 'succeeded') {
        this.noticeMessage.set('YouTube confirmed the comment submission.');
      } else {
        this.noticeMessage.set(`The comment was not confirmed as posted (${response.submission.errorCode ?? 'request failed'}).`);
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
      await this.api.logout();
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
    return this.submissions().filter((submission) => submission.draftId === draftId)
      .sort((left, right) => right.attemptNumber - left.attemptNumber)[0] ?? null;
  }

  canSubmitDraft(draft: CommentDraft): boolean {
    const latest = this.latestSubmission(draft.id);
    const assignedAccount = this.accounts().find((account) => account.id === draft.accountId);
    return draft.status === 'ready'
      && assignedAccount?.status === 'connected'
      && (!latest || latest.status === 'failed')
      && !this.saving();
  }

  canEditDraft(draft: CommentDraft): boolean {
    const latest = this.latestSubmission(draft.id);
    return (draft.status === 'draft' || draft.status === 'ready')
      && (!latest || latest.status === 'failed');
  }

  canCancelDraft(draft: CommentDraft): boolean {
    return !this.latestSubmission(draft.id) && (draft.status === 'draft' || draft.status === 'ready');
  }

  accountLabelForId(accountId: string): string {
    const account = this.accounts().find((entry) => entry.id === accountId);
    return account ? this.accountLabel(account) : 'Assigned account';
  }

  statusLabel(status: string): string {
    return status.replaceAll('_', ' ').toUpperCase();
  }

  accountLabel(account: YouTubeAccount): string {
    return account.email ?? account.displayName ?? account.id;
  }

  private readOAuthCallbackResult(): void {
    const view = this.document.defaultView;
    if (!view) return;
    const query = new URLSearchParams(view.location.search);
    const result = query.get('youtubeManager');
    if (result === 'connected') this.noticeMessage.set('Google account connected. Refreshing account state…');
    if (result === 'authorization_failed') this.errorMessage.set('Google authorization was not completed. You can try connecting the account again.');
    if (result === 'unavailable') this.errorMessage.set('Google OAuth is not configured on the local YouTube Manager service.');
    if (result) {
      query.delete('youtubeManager');
      const nextSearch = query.toString();
      view.history.replaceState(null, '', view.location.pathname + (nextSearch ? `?${nextSearch}` : '') + view.location.hash);
    }
  }
}
