import { HttpErrorResponse } from '@angular/common/http';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { YouTubeManagerApi } from './api';
import { YouTubeManagerBrowserPlatform } from './platform/youtube-manager-browser-platform';
import { YouTubeManagerComponent } from './page';
import type { CommentDraft, CommentSubmission, YouTubeAccount } from './contracts';

const account: YouTubeAccount = {
  id: 'account-1',
  email: 'channel@example.com',
  displayName: 'Channel Owner',
  status: 'connected',
  scopes: ['openid', 'https://www.googleapis.com/auth/youtube.force-ssl'],
  createdAt: '2026-12-18T00:00:00.000Z',
  updatedAt: '2026-12-18T00:00:00.000Z',
  disconnectedAt: null,
};

const internalDraft: CommentDraft = {
  id: 'comment-record-1',
  accountId: 'account-1',
  videoId: 'abcdefghijk',
  body: 'one human-written comment',
  status: 'draft',
  createdAt: '2026-12-18T00:00:00.000Z',
  updatedAt: '2026-12-18T00:00:00.000Z',
};

const readyRecord: CommentDraft = { ...internalDraft, status: 'ready' };

const succeededSubmission: CommentSubmission = {
  id: 'submission-1',
  draftId: internalDraft.id,
  accountId: account.id,
  submissionKey: '00000000-0000-4000-8000-000000000001',
  attemptNumber: 1,
  status: 'succeeded',
  youtubeCommentId: 'youtube-comment-1',
  errorCode: null,
  errorMessage: null,
  createdAt: '2026-12-18T00:00:00.000Z',
  completedAt: '2026-12-18T00:00:01.000Z',
};

const unknownSubmission: CommentSubmission = {
  ...succeededSubmission,
  id: 'submission-unknown',
  status: 'unknown',
  youtubeCommentId: null,
  errorCode: 'youtube_network_outcome_unknown',
  errorMessage: 'The YouTube request outcome is unknown. Do not retry this draft automatically.',
};

describe('YouTubeManagerComponent', () => {
  let fixture: ComponentFixture<YouTubeManagerComponent>;
  let api: {
    getSession: ReturnType<typeof vi.fn>;
    listAccounts: ReturnType<typeof vi.fn>;
    listDrafts: ReturnType<typeof vi.fn>;
    listSubmissions: ReturnType<typeof vi.fn>;
    createDraft: ReturnType<typeof vi.fn>;
    markDraftReady: ReturnType<typeof vi.fn>;
    cancelDraft: ReturnType<typeof vi.fn>;
    submitDraft: ReturnType<typeof vi.fn>;
    disconnectAccount: ReturnType<typeof vi.fn>;
  };
  let platform: {
    createSubmissionKey: ReturnType<typeof vi.fn>;
    navigate: ReturnType<typeof vi.fn>;
    readOAuthCallbackResult: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    api = {
      getSession: vi.fn().mockResolvedValue({ authenticated: true }),
      listAccounts: vi.fn().mockResolvedValue({ accounts: [account] }),
      listDrafts: vi.fn().mockResolvedValue({ drafts: [internalDraft] }),
      listSubmissions: vi.fn().mockResolvedValue({ submissions: [] }),
      createDraft: vi.fn().mockResolvedValue({ draft: internalDraft }),
      markDraftReady: vi.fn().mockResolvedValue({ draft: readyRecord }),
      cancelDraft: vi.fn().mockResolvedValue({ draft: { ...internalDraft, status: 'cancelled' } }),
      submitDraft: vi.fn().mockResolvedValue({ submission: succeededSubmission }),
      disconnectAccount: vi.fn().mockResolvedValue({ disconnected: true }),
    };
    platform = {
      createSubmissionKey: vi.fn().mockReturnValue('00000000-0000-4000-8000-000000000001'),
      navigate: vi.fn(),
      readOAuthCallbackResult: vi.fn().mockReturnValue(null),
    };
    await TestBed.configureTestingModule({
      imports: [YouTubeManagerComponent],
      providers: [
        { provide: YouTubeManagerApi, useValue: api },
        { provide: YouTubeManagerBrowserPlatform, useValue: platform },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(YouTubeManagerComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.pairingState(), 'The local session must initialize before page assertions.').toBe('authenticated'));
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  function enterComment(): void {
    const component = fixture.componentInstance;
    component.updateSelectedAccount({ target: { value: account.id } } as unknown as Event);
    component.updateVideoUrl({ target: { value: 'https://youtu.be/abcdefghijk' } } as unknown as Event);
    component.updateCommentBody({ target: { value: 'one human-written comment' } } as unknown as Event);
  }

  it('renders a direct publish composer with no draft workflow or confirmation dialog', () => {
    const root = fixture.nativeElement as HTMLElement;
    const visibleText = root.textContent?.toLowerCase() ?? '';

    expect(visibleText, 'The page must expose a direct publish action.').toContain('publish comment');
    expect(visibleText, 'Internal persistence terminology must not leak into the Dashboard UI.').not.toContain('draft');
    expect(root.querySelector('button.confirm-button'), 'The extra confirmation action must be absent.').toBeNull();
    expect(root.querySelectorAll('input, textarea').length, 'The comment composer must use ordinary editable fields.').toBeGreaterThan(0);
  });

  it('publishes one comment through the existing server safeguards from a single click', async () => {
    enterComment();
    api.listSubmissions.mockResolvedValue({ submissions: [succeededSubmission] });
    const component = fixture.componentInstance;
    expect(component.canPublishComment(), 'A selected connected account, video URL and comment must enable publishing.').toBe(true);

    await component.publishComment();

    expect(api.createDraft, 'The Dashboard must create the server-owned submission record from the composer input.').toHaveBeenCalledWith({
      accountId: account.id,
      videoUrl: 'https://youtu.be/abcdefghijk',
      body: 'one human-written comment',
    });
    expect(api.markDraftReady, 'The internal record must be prepared without exposing an intermediate UI step.').toHaveBeenCalledWith(internalDraft.id);
    expect(api.submitDraft, 'The Publish click must submit the prepared record exactly once.').toHaveBeenCalledWith(
      internalDraft.id,
      '00000000-0000-4000-8000-000000000001',
    );
    expect(component.videoUrl(), 'The video URL should clear after a durable submission result is returned.').toBe('');
    expect(component.commentBody(), 'The comment text should clear after a durable submission result is returned.').toBe('');
    expect(component.noticeMessage(), 'A successful publish must provide an inline result.').toContain('confirmed');
    expect(component.submissions(), 'The returned durable submission must appear in history.').toContainEqual(succeededSubmission);
  });

  it('keeps the composer input when record creation fails', async () => {
    enterComment();
    api.createDraft.mockRejectedValue(new Error('CSRF validation failed.'));

    await fixture.componentInstance.publishComment();

    expect(fixture.componentInstance.videoUrl(), 'A failed pre-submission request must preserve the video URL.').toBe('https://youtu.be/abcdefghijk');
    expect(fixture.componentInstance.commentBody(), 'A failed pre-submission request must preserve the comment text.').toBe('one human-written comment');
    expect(fixture.componentInstance.errorMessage(), 'The operator must see the safe request failure inline.').toContain('CSRF validation failed');
    expect(api.submitDraft, 'A failed record creation must never reach YouTube submission.').not.toHaveBeenCalled();
  });

  it('cancels an internal record if preparation fails before submission starts', async () => {
    enterComment();
    api.markDraftReady.mockRejectedValue(new Error('Preparation failed.'));

    await fixture.componentInstance.publishComment();

    expect(api.cancelDraft, 'A record that failed before submission must be cleaned up where safe.').toHaveBeenCalledWith(internalDraft.id);
    expect(api.submitDraft, 'Preparation failure must prevent the YouTube mutation.').not.toHaveBeenCalled();
    expect(fixture.componentInstance.commentBody(), 'The composer must retain the comment after preparation failure.').toBe('one human-written comment');
  });

  it('does not retry or leave the composer armed when a submission outcome is unknown', async () => {
    enterComment();
    api.submitDraft.mockRejectedValue(new Error('The response was interrupted.'));
    api.listSubmissions.mockResolvedValue({ submissions: [unknownSubmission] });

    await fixture.componentInstance.publishComment();
    await fixture.componentInstance.publishComment();

    expect(api.submitDraft, 'An unknown outcome must not trigger a second submission attempt.').toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.commentBody(), 'An already-recorded unknown attempt must clear the composer to prevent accidental duplication.').toBe('');
    expect(fixture.componentInstance.noticeMessage(), 'The unknown outcome must explain that the comment must not be repeated.').toContain('Do not publish this comment again');
    expect((fixture.nativeElement as HTMLElement).textContent?.toLowerCase(), 'Internal record terminology must never leak through provider error messages.').not.toContain('draft');
  });

  it('blocks another publish while the previous request outcome cannot be checked', async () => {
    enterComment();
    api.submitDraft.mockRejectedValue(new Error('The response was interrupted.'));
    api.listSubmissions.mockRejectedValueOnce(new Error('History is temporarily unavailable.'));

    await fixture.componentInstance.publishComment();

    expect(fixture.componentInstance.canPublishComment(), 'The composer must remain locked while the server outcome cannot be inspected.').toBe(false);
    await fixture.componentInstance.publishComment();
    expect(api.submitDraft, 'An unavailable history must never permit a blind second submission.').toHaveBeenCalledTimes(1);

    api.listSubmissions.mockResolvedValue({ submissions: [] });
    await fixture.componentInstance.refreshData();
    expect(fixture.componentInstance.canPublishComment(), 'A successful history refresh with no recorded attempt must release the composer.').toBe(true);
  });

  it('disconnects the selected account directly without a browser confirmation dialog', async () => {
    await fixture.componentInstance.disconnectAccount(account);

    expect(api.disconnectAccount, 'The explicit Disconnect click must call the account disconnect use case.').toHaveBeenCalledWith(account.id);
  });

  it('renders the unpaired state when the local server has no valid session', async () => {
    fixture.destroy();
    api.getSession.mockRejectedValue(new HttpErrorResponse({ status: 401 }));
    fixture = TestBed.createComponent(YouTubeManagerComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.pairingState(), 'An expired local session must return the page to pairing.').toBe('unpaired'));
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent, 'The unpaired state must explain how to restore local access.').toContain('Pair this local Dashboard');
  });

  it('preserves typed Google OAuth callback failures after account connection', async () => {
    fixture.destroy();
    platform.readOAuthCallbackResult.mockReturnValue('authorization_failed:YOUTUBE_SCOPE_NOT_GRANTED');
    fixture = TestBed.createComponent(YouTubeManagerComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.errorMessage(), 'A denied YouTube scope must remain actionable after the OAuth redirect.').toContain('YouTube comment permission was not granted'));
  });

  it('displays safe diagnostics returned by the local service', async () => {
    api.listAccounts.mockRejectedValue(new HttpErrorResponse({
      status: 503,
      error: {
        error: {
          code: 'OAUTH_UNAVAILABLE',
          message: 'Google authorization is temporarily unavailable.',
          reason: 'The credential store could not be opened.',
        },
      },
    }));

    await fixture.componentInstance.refreshData();

    expect(fixture.componentInstance.errorMessage(), 'The Dashboard must preserve the service code, message and safe reason.').toBe(
      'CODE: OAUTH_UNAVAILABLE — Google authorization is temporarily unavailable. REASON: The credential store could not be opened.',
    );
  });
});
