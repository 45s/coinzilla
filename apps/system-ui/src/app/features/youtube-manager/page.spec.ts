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
  youtubeChannelId: 'youtube-channel-1',
  channelTitle: 'Channel One',
  avatarUrl: 'https://yt3.example/avatar.jpg',
  status: 'connected',
  scopes: ['openid', 'https://www.googleapis.com/auth/youtube.force-ssl'],
  createdAt: '2026-12-18T00:00:00.000Z',
  updatedAt: '2026-12-18T00:00:00.000Z',
  refreshTokenUpdatedAt: '2026-12-18T00:00:00.000Z',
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
  errorCode: 'YOUTUBE_DRAFT_OUTCOME_UNKNOWN',
  errorMessage: 'The YouTube request outcome is unknown. Do not retry this draft automatically.',
};

describe('YouTubeManagerComponent', () => {
  let fixture: ComponentFixture<YouTubeManagerComponent>;
  let api: {
    getSession: ReturnType<typeof vi.fn>;
    getVideoUrl: ReturnType<typeof vi.fn>;
    saveVideoUrl: ReturnType<typeof vi.fn>;
    listAccounts: ReturnType<typeof vi.fn>;
    beginGoogleAuthorization: ReturnType<typeof vi.fn>;
    listDrafts: ReturnType<typeof vi.fn>;
    listSubmissions: ReturnType<typeof vi.fn>;
    createDraft: ReturnType<typeof vi.fn>;
    markDraftReady: ReturnType<typeof vi.fn>;
    cancelDraft: ReturnType<typeof vi.fn>;
    submitDraft: ReturnType<typeof vi.fn>;
    updatePublishedComment: ReturnType<typeof vi.fn>;
    disconnectAccount: ReturnType<typeof vi.fn>;
  };
  let platform: {
    createSubmissionKey: ReturnType<typeof vi.fn>;
    startInterval: ReturnType<typeof vi.fn>;
    navigate: ReturnType<typeof vi.fn>;
    addAccountLoginHint: ReturnType<typeof vi.fn>;
    readOAuthCallbackResult: ReturnType<typeof vi.fn>;
    fetchVideoTitle: ReturnType<typeof vi.fn>;
    loadAccountOrder: ReturnType<typeof vi.fn>;
    saveAccountOrder: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    api = {
      getSession: vi.fn().mockResolvedValue({ authenticated: true }),
      getVideoUrl: vi.fn().mockResolvedValue({ videoUrl: '', revision: 0 }),
      saveVideoUrl: vi.fn().mockImplementation(async ({ videoUrl, expectedRevision }) => ({ videoUrl, revision: expectedRevision + 1 })),
      listAccounts: vi.fn().mockResolvedValue({ accounts: [account] }),
      beginGoogleAuthorization: vi.fn().mockResolvedValue({ authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test&prompt=consent' }),
      listDrafts: vi.fn().mockResolvedValue({ drafts: [internalDraft] }),
      listSubmissions: vi.fn().mockResolvedValue({ submissions: [] }),
      createDraft: vi.fn().mockResolvedValue({ draft: internalDraft }),
      markDraftReady: vi.fn().mockResolvedValue({ draft: readyRecord }),
      cancelDraft: vi.fn().mockResolvedValue({ draft: { ...internalDraft, status: 'cancelled' } }),
      submitDraft: vi.fn().mockResolvedValue({ submission: succeededSubmission }),
      updatePublishedComment: vi.fn().mockResolvedValue({ comment: { ...internalDraft, body: "updated comment" } }),
      disconnectAccount: vi.fn().mockResolvedValue({ disconnected: true }),
    };
    platform = {
      createSubmissionKey: vi.fn().mockReturnValue('00000000-0000-4000-8000-000000000001'),
      startInterval: vi.fn(() => () => undefined),
      navigate: vi.fn(),
      addAccountLoginHint: vi.fn((url: string, email?: string) => {
        const target = new URL(url);
        if (email) target.searchParams.set('login_hint', email);
        return target.toString();
      }),
      readOAuthCallbackResult: vi.fn().mockReturnValue(null),
      fetchVideoTitle: vi.fn().mockResolvedValue('Video title'),
      loadAccountOrder: vi.fn().mockReturnValue([]),
      saveAccountOrder: vi.fn(),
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
    await vi.waitFor(() => {
      expect(fixture.componentInstance.sessionState(), 'Local session initializes before page assertions.')
        .toBe('authenticated');
      expect(api.getVideoUrl, 'The shared video URL must be requested after the session is established.')
        .toHaveBeenCalledOnce();
      expect(fixture.componentInstance.videoUrl(), 'The component must finish restoring the server-owned URL before page assertions.')
        .toBe('');
    });
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  function enterComment(): void {
    const component = fixture.componentInstance;
    component.updateVideoUrl({ target: { value: 'https://youtu.be/abcdefghijk' } } as unknown as Event);
    component.updateCommentBody(account.id, { target: { value: 'one human-written comment' } } as unknown as Event);
  }

  it('renders a direct publish composer with no draft workflow or confirmation dialog', () => {
    const root = fixture.nativeElement as HTMLElement;
    const visibleText = root.textContent?.toLowerCase() ?? '';

    expect(visibleText, 'The page must expose a direct publish action.').toContain('publish');
    expect(visibleText, 'Internal persistence terminology must not leak into the Dashboard UI.').not.toContain('draft');
    expect(root.querySelector('button.confirm-button'), 'The extra confirmation action must be absent.').toBeNull();
    expect(root.querySelectorAll('input, textarea').length, 'Composer fields render.').toBeGreaterThan(0);
  });

  it('places the video URL field in the page header and removes comment activity', () => {
    const root = fixture.nativeElement as HTMLElement;
    const videoTarget = root.querySelector('.page-actions .page-video-target');
    expect(root.querySelector('.page-actions #youtube-video-url'),
      'The header input must be the primary place to select a YouTube video.').not.toBeNull();
    expect(videoTarget?.children[0]?.classList.contains('video-url-input-wrap'),
      'The URL input must occupy the first, one-third column.').toBe(true);
    expect(videoTarget?.children[1]?.classList.contains('video-title-preview'),
      'The video title must occupy the second, two-thirds column.').toBe(true);
    expect(videoTarget?.children[1]?.textContent?.trim(),
      'An empty selection must reserve the title column instead of collapsing the layout.')
      .toBe('Video title will appear here');
    expect(root.querySelector('.history-panel'),
      'The separate Comment activity block must not be rendered.').toBeNull();
    expect(root.textContent, 'The removed activity heading must not remain in the page.')
      .not.toContain('Comment activity');
    expect(
      Array.from(root.querySelectorAll('button')).some((button) =>
        ['Refresh', 'Disconnect Dashboard'].includes(button.textContent?.trim() ?? '')),
      'Session controls must be replaced by the video URL input.',
    ).toBe(false);
  });

  it('keeps the video URL, fetched title, and Google connect action in one compact header row', async () => {
    const component = fixture.componentInstance;
    component.updateVideoUrl({ target: { value: 'https://youtu.be/abcdefghijk' } } as unknown as Event);
    await vi.waitFor(() => expect(component.videoTitle()).toBe('Video title'));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const videoTarget = root.querySelector('.page-actions .page-video-target');
    expect(videoTarget?.querySelector('.video-url-input-wrap input'),
      'The URL field must occupy the first column of the video selector.').not.toBeNull();
    expect(videoTarget?.querySelector('.video-title-preview')?.textContent,
      'The fetched title must occupy the adjacent title column.').toContain('Video title');
    expect(videoTarget?.nextElementSibling?.classList.contains('google-connect-button'),
      'Google connect must remain the final, separate action in the same header row.').toBe(true);
  });

  it('stacks the compact reconnect action beneath the drag handle and targets the matching Google account', async () => {
    const root = fixture.nativeElement as HTMLElement;
    const identity = root.querySelector('.account-comment-card .account-identity');
    const actionStack = identity?.querySelector('.account-identity-actions');
    const dragHandle = actionStack?.querySelector('.account-drag-handle');
    const reconnect = actionStack?.querySelector<HTMLButtonElement>('.account-reconnect-button');

    expect(actionStack, 'The account controls must share a narrow vertical column.').not.toBeNull();
    expect(actionStack?.children.length, 'Only the drag handle and reconnect control belong in the stack.')
      .toBe(2);
    expect(reconnect, 'Each account must expose its own compact reconnect action.').not.toBeNull();
    expect(reconnect?.previousElementSibling, 'Reconnect must sit directly below the six-dot drag handle.')
      .toBe(dragHandle);
    expect(reconnect?.getAttribute('aria-label'), 'The control must identify the account it reconnects.')
      .toBe('Reconnect Google account for channel@example.com');

    reconnect?.click();
    await vi.waitFor(() => expect(platform.navigate, 'Reconnect must start the existing Google OAuth flow.')
      .toHaveBeenCalledOnce());

    expect(api.beginGoogleAuthorization, 'Use the existing server-owned OAuth/PKCE flow.')
      .toHaveBeenCalledOnce();
    expect(platform.addAccountLoginHint, 'The browser adapter must build the account-specific Google login hint.')
      .toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?client_id=test&prompt=consent', 'channel@example.com');
    expect(platform.navigate, 'Navigate using the adapter-produced authorization URL.')
      .toHaveBeenCalledWith(expect.stringContaining('login_hint=channel%40example.com'));
  });

  it("renders the persisted YouTube channel avatar and channel title in each account row", () => {
    const root = fixture.nativeElement as HTMLElement;
    const avatar = root.querySelector<HTMLImageElement>(".account-avatar img");
    expect(avatar?.getAttribute("src"), "The account row must use the server-persisted YouTube channel thumbnail URL.").toBe("https://yt3.example/avatar.jpg");
    expect(avatar?.getAttribute("referrerpolicy"), "External avatar requests must not disclose the Dashboard referrer.").toBe("no-referrer");
    expect(root.querySelector(".account-main strong")?.textContent, "The YouTube channel title must be the primary account label.").toContain("Channel One");
  });

  it('renders every connected account with its own comment editor and no account dropdown', () => {
    const secondAccount: YouTubeAccount = {
      ...account,
      id: 'account-2',
      email: 'second@example.com',
      displayName: 'Second Channel',
    };
    api.listAccounts.mockResolvedValue({ accounts: [account, secondAccount] });
    fixture.componentInstance.accounts.set([account, secondAccount]);
    fixture.componentInstance.videoUrl.set('https://youtu.be/abcdefghijk');
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('select[name="accountId"]'), 'Account choice must not be hidden in a dropdown.')
      .toBeNull();
    expect(root.querySelectorAll('.account-comment-card'), 'Every connected account must have a visible comment card.')
      .toHaveLength(2);
    expect(root.querySelector('[data-account-id="account-1"] textarea'), 'The first account needs its own editor.')
      .not.toBeNull();
    expect(
      root.querySelector('[data-account-id="account-2"] textarea'),
      'The second account needs an independent editor.',
    ).not.toBeNull();
  });

  it('prefills only the matching account editor with its previous successful comment', async () => {
    const secondAccount: YouTubeAccount = {
      ...account,
      id: 'account-2',
      email: 'second@example.com',
      displayName: 'Second Channel',
    };
    api.listAccounts.mockResolvedValue({ accounts: [account, secondAccount] });
    fixture.componentInstance.accounts.set([account, secondAccount]);
    api.listDrafts.mockResolvedValue({ drafts: [internalDraft] });
    api.listSubmissions.mockResolvedValue({ submissions: [succeededSubmission] });

    await fixture.componentInstance.refreshData();
    fixture.componentInstance.updateVideoUrl({
      target: { value: 'https://youtu.be/abcdefghijk' },
    } as unknown as Event);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const firstEditor = root.querySelector<HTMLTextAreaElement>('[data-account-id="account-1"] textarea');
    const secondEditor = root.querySelector<HTMLTextAreaElement>('[data-account-id="account-2"] textarea');
    expect(firstEditor?.value, 'The matching account must see its previously published text in an editable input.')
      .toBe('one human-written comment');
    expect(secondEditor?.value, 'An account without a prior comment must start with an empty input.')
      .toBe('');
    expect(root.querySelector('[data-account-id="account-1"] .update-comment-button'),
      'A known successful comment must expose Update rather than Publish.').not.toBeNull();
    expect(root.querySelector('[data-account-id="account-2"] .publish-comment-button'),
      'An account without a previous comment must expose Publish.').not.toBeNull();

    fixture.componentInstance.updateCommentBody('account-2', {
      target: { value: 'a separate second-account comment' },
    } as unknown as Event);
    fixture.detectChanges();
    expect(firstEditor?.value, 'Editing one account must not change another account\'s existing comment.')
      .toBe('one human-written comment');
    expect(secondEditor?.value, 'Each account must retain its own independent text.')
      .toBe('a separate second-account comment');

    fixture.componentInstance.updateVideoUrl({
      target: { value: 'https://youtu.be/zyxwvutsrqp' },
    } as unknown as Event);
    fixture.detectChanges();
    expect(firstEditor?.value, 'Changing videos must not carry stale text into the next video.')
      .toBe('');
    expect(secondEditor?.value, 'Changing videos must clear every account editor before loading matching history.')
      .toBe('');
  });

  it('publishes one comment through the existing server safeguards from a single click', async () => {
    enterComment();
    api.listSubmissions.mockResolvedValue({ submissions: [succeededSubmission] });
    const component = fixture.componentInstance;
    expect(
      component.canPublishForAccount(account.id),
      'Valid input enables publishing for its connected account.',
    ).toBe(true);

    await component.publishComment(account.id);

    expect(api.createDraft, 'Create one server-owned record.').toHaveBeenCalledWith({
      accountId: account.id,
      videoUrl: 'https://youtu.be/abcdefghijk',
      body: 'one human-written comment',
    });
    expect(api.markDraftReady, 'Prepare the record internally.').toHaveBeenCalledWith(internalDraft.id);
    expect(api.submitDraft, 'The Publish click must submit the prepared record exactly once.').toHaveBeenCalledWith(
      internalDraft.id,
      '00000000-0000-4000-8000-000000000001',
    );
    expect(
      component.videoUrl(),
      'Keep the video selected while preparing comments for other accounts.',
    ).toBe('https://youtu.be/abcdefghijk');
    expect(
      component.commentBodyForAccount(account.id),
      'Keep the account-specific comment visible after publishing.',
    ).toBe('one human-written comment');
    expect(component.noticeMessage(), 'A successful publish must provide an inline result.').toContain('confirmed');
    expect(component.submissions(), 'Show durable submission in history.').toContainEqual(succeededSubmission);
  });

  it('updates the previously published comment for only the matching account', async () => {
    api.listSubmissions.mockResolvedValue({ submissions: [succeededSubmission] });
    await fixture.componentInstance.refreshData();
    fixture.componentInstance.updateVideoUrl({
      target: { value: 'https://youtu.be/abcdefghijk' },
    } as unknown as Event);
    fixture.componentInstance.updateCommentBody(account.id, {
      target: { value: 'edited comment body' },
    } as unknown as Event);

    await fixture.componentInstance.updatePublishedComment(account.id);

    expect(api.updatePublishedComment, 'Update the exact prior submission, not a new comment.')
      .toHaveBeenCalledWith(succeededSubmission.id, 'edited comment body');
    expect(api.createDraft, 'Editing must not create a duplicate comment record.')
      .not.toHaveBeenCalled();
    expect(api.submitDraft, 'Editing must not insert another YouTube comment.')
      .not.toHaveBeenCalled();
    expect(fixture.componentInstance.drafts()[0].body, 'Refresh the displayed persisted comment body after update.')
      .toBe('updated comment');
  });

  it('keeps the composer input when record creation fails', async () => {
    enterComment();
    api.createDraft.mockRejectedValue(new Error('CSRF validation failed.'));

    await fixture.componentInstance.publishComment(account.id);

    expect(fixture.componentInstance.videoUrl(), 'Preserve URL before submission.')
      .toBe('https://youtu.be/abcdefghijk');
    expect(fixture.componentInstance.commentBodyForAccount(account.id), 'Preserve comment before submission.')
      .toBe('one human-written comment');
    expect(fixture.componentInstance.errorMessage(), 'Show request failure inline.')
      .toContain('CSRF validation failed');
    expect(api.submitDraft, 'A failed record creation must never reach YouTube submission.').not.toHaveBeenCalled();
  });

  it('cancels an internal record if preparation fails before submission starts', async () => {
    enterComment();
    api.markDraftReady.mockRejectedValue(new Error('Preparation failed.'));

    await fixture.componentInstance.publishComment(account.id);

    expect(api.cancelDraft, 'Clean up failed preparation.').toHaveBeenCalledWith(internalDraft.id);
    expect(api.submitDraft, 'Preparation failure must prevent the YouTube mutation.').not.toHaveBeenCalled();
    expect(fixture.componentInstance.commentBodyForAccount(account.id), 'Keep comment after preparation failure.')
      .toBe('one human-written comment');
  });

  it('does not retry or leave the composer armed when a submission outcome is unknown', async () => {
    enterComment();
    api.submitDraft.mockRejectedValue(new Error('The response was interrupted.'));
    api.listSubmissions.mockResolvedValue({ submissions: [unknownSubmission] });

    await fixture.componentInstance.publishComment(account.id);
    await fixture.componentInstance.publishComment(account.id);

    expect(api.submitDraft, 'Do not retry unknown outcomes.').toHaveBeenCalledTimes(1);
    expect(
      fixture.componentInstance.commentBodyForAccount(account.id),
      'Keep the text visible while the account outcome is unresolved.',
    ).toBe('one human-written comment');
    expect(fixture.componentInstance.noticeMessage(), 'Explain no-retry requirement.')
      .toContain('Do not publish this comment again');
    expect(
      (fixture.nativeElement as HTMLElement).textContent?.toLowerCase(),
      'Hide internal terminology in history.',
    ).not.toContain('draft');
  });

  it('blocks another publish while the previous request outcome cannot be checked', async () => {
    enterComment();
    api.submitDraft.mockRejectedValue(new Error('The response was interrupted.'));
    api.listSubmissions.mockRejectedValueOnce(new Error('History is temporarily unavailable.'));

    await fixture.componentInstance.publishComment(account.id);

    expect(
      fixture.componentInstance.canPublishForAccount(account.id),
      'Lock only the affected account while outcome is unresolved.',
    ).toBe(false);
    await fixture.componentInstance.publishComment(account.id);
    expect(api.submitDraft, 'Never retry without history.').toHaveBeenCalledTimes(1);

    api.listSubmissions.mockResolvedValue({ submissions: [] });
    await fixture.componentInstance.refreshData();
    expect(
      fixture.componentInstance.canPublishForAccount(account.id),
      'Release after authoritative empty history.',
    ).toBe(true);
  });

  it('disconnects the selected account directly without a browser confirmation dialog', async () => {
    await fixture.componentInstance.disconnectAccount(account);

    expect(api.disconnectAccount, 'Disconnect on explicit click.').toHaveBeenCalledWith(account.id);
  });

  it('shows a local API error rather than a pairing prompt when session creation fails', async () => {
    fixture.destroy();
    api.getSession.mockRejectedValue(new HttpErrorResponse({ status: 503 }));
    fixture = TestBed.createComponent(YouTubeManagerComponent);
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(fixture.componentInstance.sessionState()).toBe('unavailable');
    });
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Pair this local Dashboard');
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('one-time pairing code');
  });

  it('preserves typed Google OAuth callback failures after account connection', async () => {
    fixture.destroy();
    platform.readOAuthCallbackResult.mockReturnValue('authorization_failed:YOUTUBE_SCOPE_NOT_GRANTED');
    fixture = TestBed.createComponent(YouTubeManagerComponent);
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(fixture.componentInstance.errorMessage(), 'Preserve actionable OAuth failure.')
        .toContain('YouTube comment permission was not granted');
    });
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

    expect(fixture.componentInstance.errorMessage(), 'Preserve safe service diagnostics.').toBe(
      'CODE: OAUTH_UNAVAILABLE — Google authorization is temporarily unavailable. '
        + 'REASON: The credential store could not be opened.',
    );
  });
  
  it('keeps account rows compact and shows only the applicable action', async () => {
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).not.toContain('Video comments by account');
    expect(root.textContent).not.toContain('Every connected account has its own independent comment editor.');
    expect(root.querySelector('.google-connect-button'), 'Google connect is beside the video URL.').not.toBeNull();
    expect(root.querySelector('.account-comment-card .publish-comment-button'), 'A new comment has Publish only.').not.toBeNull();
    expect(root.querySelector('.account-comment-card .update-comment-button'), 'A new comment must not also show Edit.').toBeNull();

    api.listSubmissions.mockResolvedValue({ submissions: [succeededSubmission] });
    await fixture.componentInstance.refreshData();
    fixture.componentInstance.videoUrl.set('https://youtu.be/abcdefghijk');
    fixture.detectChanges();

    expect(root.querySelector('.account-comment-card .update-comment-button'), 'An existing comment has Edit only.').not.toBeNull();
    expect(root.querySelector('.account-comment-card .publish-comment-button'), 'An existing comment must not also show Publish.').toBeNull();
  });


  it('loads the selected video title and ignores a stale metadata response', async () => {
    const resolveFirst = vi.fn();
    platform.fetchVideoTitle
      .mockImplementationOnce(() => new Promise<string>((resolve) => resolveFirst.mockImplementation(resolve)))
      .mockResolvedValueOnce('Latest video');
    const component = fixture.componentInstance;
    component.updateVideoUrl({ target: { value: 'https://youtu.be/abcdefghijk' } } as unknown as Event);
    component.updateVideoUrl({ target: { value: 'https://youtu.be/zyxwvutsrqp' } } as unknown as Event);
    await vi.waitFor(() => expect(component.videoTitle()).toBe('Latest video'));
    resolveFirst('Stale video');
    await Promise.resolve();
    expect(component.videoTitle(), 'A late response for the previous URL must not replace the current title.')
      .toBe('Latest video');
  });

  it('reorders account cards and persists the selected order locally', () => {
    const secondAccount: YouTubeAccount = { ...account, id: 'account-2', email: 'second@example.com' };
    fixture.componentInstance.accounts.set([account, secondAccount]);
    const transfer = {
      effectAllowed: '',
      dropEffect: '',
      setData: vi.fn(),
      getData: vi.fn().mockReturnValue('account-1'),
    };
    fixture.componentInstance.onAccountDragStart('account-1', { dataTransfer: transfer } as unknown as DragEvent);
    fixture.componentInstance.onAccountDrop('account-2', {
      preventDefault: vi.fn(),
      dataTransfer: transfer,
    } as unknown as DragEvent);
    expect(fixture.componentInstance.connectedAccounts().map((item) => item.id),
      'Dragging a card onto another card must change the rendered order.').toEqual(['account-2', 'account-1']);
    expect(platform.saveAccountOrder, 'The new account order must persist in browser-local storage.')
      .toHaveBeenCalledWith(['account-2', 'account-1']);
  });


  it('does not fetch video metadata for an invalid URL', () => {
    const component = fixture.componentInstance;
    component.updateVideoUrl({ target: { value: 'not a YouTube URL' } } as unknown as Event);
    expect(platform.fetchVideoTitle, 'Invalid URLs must not trigger a third-party metadata request.')
      .not.toHaveBeenCalled();
    expect(component.videoTitleLoading()).toBe(false);
    expect(component.videoTitleError()).toBe(false);
  });

  it('shows an unavailable state when video metadata cannot be fetched', async () => {
    platform.fetchVideoTitle.mockRejectedValueOnce(new Error('YouTube metadata unavailable'));
    const component = fixture.componentInstance;
    component.updateVideoUrl({ target: { value: 'https://youtu.be/abcdefghijk' } } as unknown as Event);
    await vi.waitFor(() => expect(component.videoTitleError()).toBe(true));
    expect(component.videoTitleLoading()).toBe(false);
    expect(component.videoTitle()).toBeNull();
  });

  it('renders a visual-only token lifetime bar beneath each account identity', () => {
    fixture.componentInstance.healthNow.set(Date.parse("2026-12-30T00:00:00.000Z"));
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const identity = root.querySelector('.account-comment-card .account-identity');
    const health = identity?.querySelector('.account-token-health');
    const fill = health?.querySelector<HTMLElement>('.account-token-health-fill');
    expect(health, "Each connected account card must show its refresh-token lifetime bar.").not.toBeNull();
    expect(fill, "The token lifetime bar must contain a proportional fill element.").not.toBeNull();
    expect(fill?.getAttribute('role'), "The token bar must expose progressbar semantics.").toBe("progressbar");
    expect(fill?.getAttribute('aria-label'), "The visual bar must be accessible without visible status copy.").toBe("Google refresh token lifetime");
    expect(fill?.classList.contains('health-red'), "An expired seven-day token must use the red threshold.").toBe(true);
    expect(Number.parseFloat(fill?.style.width ?? ''), "An expired token must render an empty bar.").toBe(0);
    expect(health?.textContent?.trim(), "The health indicator must not show textual status or remaining time.").toBe("");
  });

  it('clears the selected video URL and its dependent preview state from the header control', async () => {
    const component = fixture.componentInstance;
    component.updateVideoUrl({ target: { value: 'https://youtu.be/abcdefghijk' } } as unknown as Event);
    component.updateCommentBody(account.id, { target: { value: 'comment text' } } as unknown as Event);
    await vi.waitFor(() => expect(component.videoTitle()).toBe('Video title'));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const clearButton = root.querySelector<HTMLButtonElement>('.clear-video-url-button');
    expect(clearButton, 'A non-empty video URL must expose a dedicated clear control.').not.toBeNull();
    clearButton?.click();
    fixture.detectChanges();

    expect(component.videoUrl(), 'Clear must empty the selected video URL.').toBe('');
    expect(component.videoTitle(), 'Clear must remove the previous video title preview.').toBeNull();
    expect(component.videoTitleLoading(), 'Clear must stop the previous title loading state.').toBe(false);
    expect(component.videoTitleError(), 'Clear must remove the previous title error state.').toBe(false);
    expect(component.commentBodies(), 'Changing the selected video must clear account-specific comment text.').toEqual({});
    expect(root.querySelector('.clear-video-url-button'), 'The clear control must disappear when the field is empty.').toBeNull();
  });

  it('uses distinct visual action classes for publishing and editing comments', async () => {
    const root = fixture.nativeElement as HTMLElement;
    const publish = root.querySelector<HTMLButtonElement>('.publish-comment-button');
    expect(publish?.classList.contains('action-publish'), 'New comments must use the publish action color.').toBe(true);

    api.listSubmissions.mockResolvedValue({ submissions: [succeededSubmission] });
    await fixture.componentInstance.refreshData();
    fixture.componentInstance.videoUrl.set('https://youtu.be/abcdefghijk');
    fixture.detectChanges();

    const edit = root.querySelector<HTMLButtonElement>('.update-comment-button');
    expect(edit?.classList.contains('action-edit'), 'Existing comments must use a distinct edit action color.').toBe(true);
    expect(edit?.classList.contains('action-publish'), 'Edit must not reuse the publish action color.').toBe(false);
  });



  it('restores the last URL from Harvester after the browser session is established', async () => {
    fixture.destroy();
    api.getVideoUrl.mockResolvedValueOnce({
      videoUrl: 'https://youtu.be/abcdefghijk',
      revision: 4,
    });
    fixture = TestBed.createComponent(YouTubeManagerComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.videoUrl(),
      'The input must be populated from the shared server setting.').toBe('https://youtu.be/abcdefghijk'));
    expect(api.getVideoUrl, 'Initialization must restore the database-backed URL after session authentication.')
      .toHaveBeenCalledTimes(2);
  });

  it('persists a changed URL and persists clear as an empty shared value', async () => {
    const component = fixture.componentInstance;
    component.updateVideoUrl({ target: { value: 'https://youtu.be/zyxwvutsrqp' } } as unknown as Event);
    await vi.waitFor(() => expect(api.saveVideoUrl, 'A changed URL must be saved to Harvester.')
      .toHaveBeenCalledWith({ videoUrl: 'https://youtu.be/zyxwvutsrqp', expectedRevision: 0 }));
    component.clearVideoUrl();
    await vi.waitFor(() => expect(api.saveVideoUrl, 'Clear must persist an empty URL for every browser.')
      .toHaveBeenCalledWith({ videoUrl: '', expectedRevision: 1 }));
  });

  it('reloads the current revision and retries instead of overwriting another browser change', async () => {
    api.saveVideoUrl
      .mockRejectedValueOnce(new HttpErrorResponse({ status: 409 }))
      .mockResolvedValueOnce({ videoUrl: 'https://youtu.be/newestvalue1', revision: 6 });
    api.getVideoUrl
      .mockResolvedValueOnce({ videoUrl: 'https://youtu.be/otherbrowser1', revision: 5 });
    fixture.componentInstance.updateVideoUrl({
      target: { value: 'https://youtu.be/newestvalue1' },
    } as unknown as Event);
    await vi.waitFor(() => expect(api.saveVideoUrl, 'A stale revision must be retried after reading the latest server revision.')
      .toHaveBeenCalledTimes(2));
    expect(api.saveVideoUrl.mock.calls[0][0].expectedRevision,
      'The first write must use the revision loaded during initialization.').toBe(0);
    expect(api.saveVideoUrl.mock.calls[1][0].expectedRevision,
      'The retry must use the revision read after the conflict.').toBe(5);
    expect(fixture.componentInstance.videoUrl(),
      'A concurrent update must not replace the operator\'s current input.').toBe('https://youtu.be/newestvalue1');
  });

  it('shows a visible error when the shared URL cannot be saved', async () => {
    api.saveVideoUrl.mockRejectedValue(new Error('Shared setting write failed.'));
    fixture.componentInstance.updateVideoUrl({
      target: { value: 'https://youtu.be/failedwrite1' },
    } as unknown as Event);
    await vi.waitFor(() => expect(fixture.componentInstance.errorMessage(),
      'A failed shared-setting write must be surfaced instead of silently losing the operator\'s selection.')
      .toContain('Shared setting write failed.'));
  });

  it('shows a visible error when the shared URL cannot be loaded', async () => {
    fixture.destroy();
    api.getVideoUrl.mockRejectedValue(new Error('Shared setting unavailable.'));
    fixture = TestBed.createComponent(YouTubeManagerComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.errorMessage(),
      'A failed shared-setting read must not silently appear as an empty selection.')
      .toContain('Shared setting unavailable.'));
  });

});
