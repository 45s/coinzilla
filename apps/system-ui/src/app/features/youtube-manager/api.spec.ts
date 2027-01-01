import { DOCUMENT } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { YouTubeManagerApi, YOUTUBE_MANAGER_API_BASE_URL } from './api';

describe('YOUTUBE_MANAGER_API_BASE_URL', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('preserves the localhost host when Dashboard is opened through localhost', () => {
    TestBed.configureTestingModule({
      providers: [{
        provide: DOCUMENT,
        useValue: {
          location: { hostname: 'localhost' },
          querySelector: () => null,
        } as unknown as Document,
      }],
    });

    expect(
      TestBed.inject(YOUTUBE_MANAGER_API_BASE_URL),
      'YouTube Manager must preserve the Dashboard hostname so strict session cookies and origin checks remain same-site.',
    ).toBe('http://localhost:4201/api/v1/youtube-manager');
  });

  it('preserves the IPv6 loopback hostname when Dashboard is opened through ::1', () => {
    TestBed.configureTestingModule({
      providers: [{
        provide: DOCUMENT,
        useValue: {
          location: { hostname: '[::1]' },
          querySelector: () => null,
        } as unknown as Document,
      }],
    });

    expect(
      TestBed.inject(YOUTUBE_MANAGER_API_BASE_URL),
      'The API URL must retain the IPv6 loopback host so SameSite cookies and Host/Origin checks remain valid.',
    ).toBe('http://[::1]:4201/api/v1/youtube-manager');
  });

  it('honors the configured Harvester API port while preserving the same-site hostname', () => {
    TestBed.configureTestingModule({
      providers: [{
        provide: DOCUMENT,
        useValue: {
          location: { hostname: 'localhost' },
          querySelector: () => ({
            getAttribute: () => '4321',
          }),
        } as unknown as Document,
      }],
    });

    expect(
      TestBed.inject(YOUTUBE_MANAGER_API_BASE_URL),
      'The configured Harvester API port and same-site localhost hostname must both be retained.',
    ).toBe('http://localhost:4321/api/v1/youtube-manager');
  });
});

describe('YouTubeManagerApi', () => {
  let api: YouTubeManagerApi;
  let http: HttpTestingController;

  beforeEach(() => {
    document.cookie = 'youtube_manager_csrf=csrf-token-test-0123456789; path=/';
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: YOUTUBE_MANAGER_API_BASE_URL, useValue: 'http://127.0.0.1:4201/api/v1/youtube-manager' },
      ],
    });
    api = TestBed.inject(YouTubeManagerApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    document.cookie = 'youtube_manager_csrf=; Max-Age=0; path=/';
    TestBed.resetTestingModule();
  });

  it('uses credentialed local sessions without browser token storage', async () => {
    const session = api.getSession();
    const sessionRequest = http.expectOne('http://127.0.0.1:4201/api/v1/youtube-manager/session');
    expect(sessionRequest.request.method).toBe('GET');
    expect(sessionRequest.request.withCredentials).toBe(true);
    expect(sessionRequest.request.headers.has('Authorization')).toBe(false);
    sessionRequest.flush({ authenticated: true });
    await expect(session).resolves.toEqual({ authenticated: true });
  });

  it('sends the readable CSRF cookie only as a mutation header', async () => {
    const result = api.logout();
    const request = http.expectOne('http://127.0.0.1:4201/api/v1/youtube-manager/session');
    expect(request.request.method).toBe('DELETE');
    expect(request.request.withCredentials, 'Comment edits must use the local session cookie.').toBe(true);
    expect(request.request.headers.get('X-CSRF-Token'), 'The shared URL mutation must carry the session CSRF token.').toBe('csrf-token-test-0123456789');
    expect(request.request.headers.has('Authorization')).toBe(false);
    request.flush({ authenticated: false });
    await expect(result).resolves.toEqual({ authenticated: false });
  });

  it('submits exactly one confirmed draft with an idempotency key', async () => {
    const result = api.submitDraft('draft-1', 'confirmation-key-0001');
    const request = http.expectOne('http://127.0.0.1:4201/api/v1/youtube-manager/drafts/draft-1/submit');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      confirmed: true,
      submissionKey: 'confirmation-key-0001',
    });
    expect(request.request.headers.get('X-CSRF-Token')).toBe('csrf-token-test-0123456789');
    request.flush({
      submission: {
        id: 'submission-1',
        draftId: 'draft-1',
        accountId: 'account-1',
        submissionKey: 'confirmation-key-0001',
        attemptNumber: 1,
        status: 'unknown',
        youtubeCommentId: null,
        errorCode: 'youtube_network_outcome_unknown',
        errorMessage: 'The YouTube request outcome is unknown.',
        createdAt: '2026-12-18T00:00:00.000Z',
        completedAt: '2026-12-18T00:00:01.000Z',
      },
    });
    await expect(result).resolves.toMatchObject({ submission: { status: 'unknown' } });
  });

  it('refuses mutation requests when the CSRF cookie is missing', () => {
    document.cookie = 'youtube_manager_csrf=; Max-Age=0; path=/';
    expect(() => api.beginGoogleAuthorization()).toThrow(/CSRF token/);
  });

  it("updates one known published comment through the owner-scoped local API", async () => {
    const result = api.updatePublishedComment("submission-1", "edited comment");
    const request = http.expectOne("http://127.0.0.1:4201/api/v1/youtube-manager/comments/submission-1");
    expect(request.request.method, 'Comment edits must use the dedicated PATCH endpoint.').toBe("PATCH");
    expect(request.request.body, 'The API must send only the edited comment body.').toEqual({ body: "edited comment" });
    expect(request.request.withCredentials, 'Comment edits must use the paired local session cookie.').toBe(true);
    expect(
      request.request.headers.get("X-CSRF-Token"),
      'Comment edits must carry the session CSRF token.',
    ).toBe("csrf-token-test-0123456789");
    request.flush({ comment: { id: "draft-1", body: "edited comment" } });
    await expect(result, 'The adapter must return the updated comment record after the PATCH succeeds.')
      .resolves.toEqual({ comment: { id: "draft-1", body: "edited comment" } });
  });


  it('loads the persisted video URL and revision through the shared Harvester resource', async () => {
    const result = api.getVideoUrl();
    const request = http.expectOne('http://127.0.0.1:4201/api/v1/youtube-manager/video-url');
    expect(request.request.method, 'The selected video URL must be read from Harvester, not browser storage.').toBe('GET');
    expect(request.request.withCredentials, 'The shared setting must use the authenticated browser session.').toBe(true);
    request.flush({ videoUrl: 'https://youtu.be/abcdefghijk', revision: 4 });
    await expect(result, 'The adapter must return the shared URL and server revision.').resolves.toEqual({ videoUrl: 'https://youtu.be/abcdefghijk', revision: 4 });
  });

  it('saves and clears the shared URL with CSRF and optimistic revision checks', async () => {
    const saved = api.saveVideoUrl({ videoUrl: 'https://youtu.be/abcdefghijk', expectedRevision: 4 });
    const request = http.expectOne('http://127.0.0.1:4201/api/v1/youtube-manager/video-url');
    expect(request.request.method, 'Shared URL changes must use the Harvester mutation endpoint.').toBe('PUT');
    expect(request.request.body, 'The mutation must send only the selected URL and expected revision.').toEqual({ videoUrl: 'https://youtu.be/abcdefghijk', expectedRevision: 4 });
    expect(request.request.withCredentials, 'The mutation must use the authenticated local session cookie.').toBe(true);
    expect(request.request.headers.get('X-CSRF-Token')).toBe('csrf-token-test-0123456789');
    request.flush({ videoUrl: 'https://youtu.be/abcdefghijk', revision: 5 });
    await expect(saved, 'The adapter must return the authoritative persisted revision.').resolves.toEqual({ videoUrl: 'https://youtu.be/abcdefghijk', revision: 5 });
  });

});

