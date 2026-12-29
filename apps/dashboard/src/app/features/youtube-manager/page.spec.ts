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

const unknownSubmission: CommentSubmission = {
  id: 'submission-1',
  draftId: 'draft-1',
  accountId: 'account-1',
  submissionKey: '00000000-0000-4000-8000-000000000001',
  attemptNumber: 1,
  status: 'unknown',
  youtubeCommentId: null,
  errorCode: 'youtube_network_outcome_unknown',
  errorMessage: 'The YouTube request outcome is unknown. YouTube may have accepted the comment; do not retry this draft automatically.',
  createdAt: '2026-12-18T00:00:00.000Z',
  completedAt: '2026-12-18T00:00:01.000Z',
};

const draft: CommentDraft = {
  id: 'draft-1',
  accountId: 'account-1',
  videoId: 'abcdefghijk',
  body: 'one human-written comment',
  status: 'ready',
  createdAt: '2026-12-18T00:00:00.000Z',
  updatedAt: '2026-12-18T00:00:00.000Z',
};

describe('YouTubeManagerComponent', () => {
  let fixture: ComponentFixture<YouTubeManagerComponent>;
  let api: {
    getSession: ReturnType<typeof vi.fn>;
    listAccounts: ReturnType<typeof vi.fn>;
    listDrafts: ReturnType<typeof vi.fn>;
    listSubmissions: ReturnType<typeof vi.fn>;
    submitDraft: ReturnType<typeof vi.fn>;
    createDraft: ReturnType<typeof vi.fn>;
  };
  let platform: {
    confirm: ReturnType<typeof vi.fn>;
    createSubmissionKey: ReturnType<typeof vi.fn>;
    navigate: ReturnType<typeof vi.fn>;
    readOAuthCallbackResult: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    api = {
      getSession: vi.fn().mockResolvedValue({ authenticated: true }),
      listAccounts: vi.fn().mockResolvedValue({ accounts: [account] }),
      listDrafts: vi.fn().mockResolvedValue({ drafts: [draft] }),
      listSubmissions: vi.fn().mockResolvedValue({ submissions: [] }),
      submitDraft: vi.fn().mockResolvedValue({ submission: unknownSubmission }),
      createDraft: vi.fn().mockRejectedValue(new Error('The YouTube Manager session is missing its CSRF token. Pair the Dashboard again.')),
    };
    platform = {
      confirm: vi.fn().mockReturnValue(false),
      createSubmissionKey: vi.fn().mockReturnValue(null),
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
    await vi.waitFor(() => expect(fixture.componentInstance.pairingState()).toBe('authenticated'));
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('loads only safe account metadata and does not submit drafts during initialization', () => {
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain('channel@example.com');
    expect(root.textContent).toContain('one human-written comment');
    expect(api.submitDraft).not.toHaveBeenCalled();
    expect(api.listAccounts).toHaveBeenCalledTimes(1);
    expect(api.listDrafts).toHaveBeenCalledTimes(1);
  });

  it('requires explicit account assignment instead of selecting the first connected account', () => {
    const component = fixture.componentInstance;
    expect(component.selectedAccountId()).toBe('');
    component.videoUrl.set('https://youtu.be/abcdefghijk');
    component.commentBody.set('one manually assigned comment');
    expect(component.canCreateDraft()).toBe(false);

    component.updateSelectedAccount({ target: { value: 'account-1' } } as unknown as Event);
    expect(component.selectedAccountId()).toBe('account-1');
    expect(component.canCreateDraft()).toBe(true);
  });

  it('requires a separate browser confirmation for each individual public comment', async () => {
    const confirm = platform.confirm;
    confirm.mockReturnValueOnce(false).mockReturnValueOnce(true);
    const createSubmissionKey = platform.createSubmissionKey;
    createSubmissionKey.mockReturnValue('00000000-0000-4000-8000-000000000001');

    await fixture.componentInstance.submitComment(draft);
    expect(api.submitDraft).not.toHaveBeenCalled();

    api.listSubmissions.mockResolvedValue({ submissions: [unknownSubmission] });
    await fixture.componentInstance.submitComment(draft);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(createSubmissionKey).toHaveBeenCalledTimes(1);
    expect(api.submitDraft).toHaveBeenCalledTimes(1);
    expect(api.submitDraft).toHaveBeenCalledWith('draft-1', '00000000-0000-4000-8000-000000000001');
    expect(fixture.componentInstance.noticeMessage()).toContain('outcome is unknown');
    expect(fixture.componentInstance.noticeMessage()).toContain('do not retry this draft automatically');
    expect(fixture.componentInstance.canSubmitDraft(draft)).toBe(false);
  });

  it('shows a direct publish composer without draft workflow or confirmation dialogs', () => {
    const root = fixture.nativeElement as HTMLElement;
    const visibleText = root.textContent?.toLowerCase() ?? '';

    expect(visibleText).toContain('publish comment');
    expect(visibleText).not.toContain('draft');
    expect(root.querySelector('button.confirm-button')).toBeNull();
    expect(platform.confirm).not.toHaveBeenCalled();
  });

  it('renders the unpaired state when the local server has no valid session', async () => {
    fixture.destroy();
    api.getSession.mockRejectedValue(new HttpErrorResponse({ status: 401 }));
    fixture = TestBed.createComponent(YouTubeManagerComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.pairingState()).toBe('unpaired'));
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Pair this local Dashboard');
  });

  it('preserves Google OAuth callback failures after loading authenticated data', async () => {
    fixture.destroy();
    platform.readOAuthCallbackResult.mockReturnValue('authorization_failed');
    fixture = TestBed.createComponent(YouTubeManagerComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.errorMessage()).toContain('Google authorization was not completed'));
  });

  it('shows an actionable message for a typed Google OAuth callback failure', async () => {
    fixture.destroy();
    platform.readOAuthCallbackResult.mockReturnValue('authorization_failed:YOUTUBE_SCOPE_NOT_GRANTED');
    fixture = TestBed.createComponent(YouTubeManagerComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.errorMessage()).toContain('YouTube comment permission was not granted'));
  });

  it('surfaces feature-owned browser client errors instead of replacing them with generic fallbacks', async () => {
    const component = fixture.componentInstance;
    component.selectedAccountId.set('account-1');
    component.videoUrl.set('https://youtu.be/abcdefghijk');
    component.commentBody.set('one manually assigned comment');

    await component.createDraft();

    expect(component.errorMessage()).toBe(
      'The YouTube Manager session is missing its CSRF token. Pair the Dashboard again.',
    );
  });

  it('explains missing historical encryption keys after an OAuth callback', async () => {
    fixture.destroy();
    platform.readOAuthCallbackResult.mockReturnValue(
      'authorization_failed:YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_KEY_UNAVAILABLE',
    );
    fixture = TestBed.createComponent(YouTubeManagerComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.errorMessage()).toContain('YOUTUBE_MANAGER_CREDENTIAL_KEYS'));
  });

  it('displays the safe error message returned by the local service', async () => {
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
    expect(fixture.componentInstance.errorMessage()).toBe(
      'CODE: OAUTH_UNAVAILABLE — Google authorization is temporarily unavailable. REASON: The credential store could not be opened.',
    );
  });

  it('describes the optional Harvester-hosted feature when its API is unavailable', async () => {
    fixture.destroy();
    api.getSession.mockRejectedValue(new HttpErrorResponse({
      status: 503,
      error: {
        error: {
          code: 'YOUTUBE_MANAGER_DATABASE_OPEN_FAILED',
          message: 'YouTube Manager could not open its dedicated SQLite database.',
          reason: 'SQLITE_CANTOPEN: unable to open database file',
        },
      },
    }));
    fixture = TestBed.createComponent(YouTubeManagerComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.pairingState()).toBe('unavailable'));
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('CODE: YOUTUBE_MANAGER_DATABASE_OPEN_FAILED — YouTube Manager could not open its dedicated SQLite database. REASON: SQLITE_CANTOPEN: unable to open database file');
    expect(text).toContain('does not depend on Trading History');
    expect(text).not.toContain('isolated YouTube Manager service');
    expect(text).not.toContain('does not use Harvester');
  });
});