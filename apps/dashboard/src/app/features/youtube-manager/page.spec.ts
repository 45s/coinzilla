import { HttpErrorResponse } from '@angular/common/http';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { YouTubeManagerApi } from './api';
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
  };

  beforeEach(async () => {
    api = {
      getSession: vi.fn().mockResolvedValue({ authenticated: true }),
      listAccounts: vi.fn().mockResolvedValue({ accounts: [account] }),
      listDrafts: vi.fn().mockResolvedValue({ drafts: [draft] }),
      listSubmissions: vi.fn().mockResolvedValue({ submissions: [] }),
      submitDraft: vi.fn().mockResolvedValue({ submission: unknownSubmission }),
    };
    await TestBed.configureTestingModule({
      imports: [YouTubeManagerComponent],
      providers: [{ provide: YouTubeManagerApi, useValue: api }],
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

  it('requires a separate browser confirmation for each individual public comment', async () => {
    const confirm = vi.spyOn(window, 'confirm');
    confirm.mockReturnValueOnce(false).mockReturnValueOnce(true);
    const randomUUID = vi.spyOn(window.crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000001');

    await fixture.componentInstance.submitComment(draft);
    expect(api.submitDraft).not.toHaveBeenCalled();

    api.listSubmissions.mockResolvedValue({ submissions: [unknownSubmission] });
    await fixture.componentInstance.submitComment(draft);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(randomUUID).toHaveBeenCalledTimes(1);
    expect(api.submitDraft).toHaveBeenCalledTimes(1);
    expect(api.submitDraft).toHaveBeenCalledWith('draft-1', '00000000-0000-4000-8000-000000000001');
    expect(fixture.componentInstance.noticeMessage()).toContain('outcome is unknown');
    expect(fixture.componentInstance.canSubmitDraft(draft)).toBe(false);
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
});
