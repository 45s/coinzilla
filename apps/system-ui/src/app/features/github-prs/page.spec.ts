import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GitHubPullRequestsApi } from './api';
import { GitHubPullRequestsComponent } from './page';

const snapshot = {
  pullRequests: [{
    repository: '45s/coinzilla' as const,
    number: 1824,
    title: 'Add the GitHub dashboard',
    headBranch: 'feat/dashboard',
    mergedAt: null,
    htmlUrl: 'https://github.com/45s/coinzilla/pull/1824',
    isDraft: true,
    headSha: 'a'.repeat(40),
    lastCommit: { status: 'available' as const, sha: 'a'.repeat(40), committerDate: new Date(Date.now() - 4 * 60_000).toISOString() },
  }],
  rateLimitReset: null,
};

describe('GitHubPullRequestsComponent', () => {
  let fixture: ComponentFixture<GitHubPullRequestsComponent>;
  let loadOpenPullRequests: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    window.localStorage.removeItem('coinzilla.dashboard.github-pr-labels.v1');
    loadOpenPullRequests = vi.fn().mockResolvedValue(snapshot);
    await TestBed.configureTestingModule({
      imports: [GitHubPullRequestsComponent],
      providers: [{ provide: GitHubPullRequestsApi, useValue: { loadOpenPullRequests, loadMergedPullRequests: vi.fn().mockResolvedValue({ pullRequests: [] }) } }],
    }).compileComponents();
    fixture = TestBed.createComponent(GitHubPullRequestsComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => expect(fixture.componentInstance.refreshing(), "The fixture setup: fixture.componentInstance.refreshing() must satisfy toBe.").toBe(false));
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    window.localStorage.removeItem('coinzilla.dashboard.github-pr-labels.v1');
    vi.restoreAllMocks();
  });

  it('Scenario 01/02/03 — renders open PR link, title, draft state and exact committer time', () => {
    const root = fixture.nativeElement as HTMLElement;
    const link = root.querySelector('a[href="https://github.com/45s/coinzilla/pull/1824"]') as HTMLAnchorElement;
    expect(link, "Scenario 01/02/03 — renders open PR link, title, draft state and exact committer time: link must satisfy toBeDefined.").toBeDefined();
    expect(link.textContent, "Scenario 01/02/03 — renders open PR link, title, draft state and exact committer time: link.textContent must satisfy toContain.").toContain('#1824');
    expect(root.textContent, "Scenario 01/02/03 — renders open PR link, title, draft state and exact committer time: root.textContent must satisfy toContain.").toContain('Add the GitHub dashboard');
    expect(root.textContent, "Scenario 01/02/03 — renders open PR link, title, draft state and exact committer time: root.textContent must satisfy toContain.").toContain('Draft');
    expect(root.textContent, "Scenario 01/02/03 — renders open PR link, title, draft state and exact committer time: root.textContent must satisfy toContain.").toContain('4 min ago');
    expect(root.querySelector('time')?.getAttribute('datetime'), "Scenario 01/02/03 — renders open PR link, title, draft state and exact committer time: root.querySelector('time')?.getAttribute('datetime') must satisfy toBe.").toBe(snapshot.pullRequests[0].lastCommit.committerDate);
    expect(loadOpenPullRequests, "Scenario 01/02/03 — renders open PR link, title, draft state and exact committer time: loadOpenPullRequests must satisfy toHaveBeenCalledTimes.").toHaveBeenCalledTimes(1);
  });

  it('removes redundant page copy while retaining the labels panel controls', () => {
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.page-note'), 'The redundant explanatory note must not consume workspace space.').toBeNull();
    expect(root.querySelector('.label-manager-heading h2')?.textContent?.trim(), "removes redundant page copy while retaining the labels panel controls: root.querySelector('.label-manager-heading h2')?.textContent?.trim() must satisfy toBe.").toBe('Labels');
    expect(root.querySelector('.reset-labels')?.textContent?.trim(), "removes redundant page copy while retaining the labels panel controls: root.querySelector('.reset-labels')?.textContent?.trim() must satisfy toBe.").toBe('Reset');
  });

  it('renders eight distinct visible colors in the existing label definition controls', () => {
    fixture.componentInstance.newLabelName.set('Palette test');
    fixture.componentInstance.createNewLabel();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const swatches = Array.from(root.querySelectorAll('.label-color-options .color-swatch'));
    const backgrounds = swatches.map((swatch) => getComputedStyle(swatch).backgroundColor);

    expect(swatches, 'The existing label definition controls must expose all eight supported colors for later recoloring.').toHaveLength(8);
    expect(backgrounds.every(Boolean), 'Every label color swatch must have a visible background color.').toBe(true);
    expect(new Set(backgrounds).size, 'Every label color choice must remain visually distinguishable.').toBe(8);
  });

  it('Scenario 09/10/11/15 — creates, directly assigns and persists local labels without another GitHub request', () => {
    const root = fixture.nativeElement as HTMLElement;
    const name = root.querySelector('.label-create input') as HTMLInputElement;
    name.value = 'Codex';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    expect(fixture.componentInstance.newLabelName(), "Scenario 09/10/11/15 — creates, directly assigns and persists local labels without another GitHub request: fixture.componentInstance.newLabelName() must satisfy toBe.").toBe('Codex');
    const createForm = root.querySelector<HTMLFormElement>('form.label-create');
    expect(createForm, "Scenario 09/10/11/15 — creates, directly assigns and persists local labels without another GitHub request: createForm must satisfy toBeDefined.").toBeDefined();
    createForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    fixture.detectChanges();

    expect(fixture.componentInstance.labels().labels, "Scenario 09/10/11/15 — creates, directly assigns and persists local labels without another GitHub request: fixture.componentInstance.labels().labels must satisfy toHaveLength.").toHaveLength(1);
    const assignment = root.querySelector<HTMLButtonElement>('.assignment-chip');
    expect(assignment, "Scenario 09/10/11/15 — creates, directly assigns and persists local labels without another GitHub request: assignment must satisfy toBeDefined.").toBeDefined();
    assignment?.click();
    fixture.detectChanges();

    const savedStore = JSON.parse(window.localStorage.getItem('coinzilla.dashboard.github-pr-labels.v1') ?? '{}');
    expect(savedStore.labels, "Scenario 09/10/11/15 — creates, directly assigns and persists local labels without another GitHub request: savedStore.labels must satisfy toHaveLength.").toHaveLength(1);
    expect(fixture.componentInstance.isAssigned(snapshot.pullRequests[0], savedStore.labels[0].id), "Scenario 09/10/11/15 — creates, directly assigns and persists local labels without another GitHub request: fixture.componentInstance.isAssigned(snapshot.pullRequests[0], savedStore.labels[0].id) must satisfy toBe.").toBe(true);
    expect(root.textContent, "Scenario 09/10/11/15 — creates, directly assigns and persists local labels without another GitHub request: root.textContent must satisfy toContain.").toContain('Codex');
    expect(JSON.parse(window.localStorage.getItem('coinzilla.dashboard.github-pr-labels.v1') ?? '{}').assignments, "Scenario 09/10/11/15 — creates, directly assigns and persists local labels without another GitHub request: JSON.parse(window.localStorage.getItem('coinzilla.dashboard.github-pr-labels.v1') ?? '{}').assignmen must satisfy toEqual.")
      .toEqual({ '45s/coinzilla#1824': [expect.any(String)] });
    expect(loadOpenPullRequests, "Scenario 09/10/11/15 — creates, directly assigns and persists local labels without another GitHub request: loadOpenPullRequests must satisfy toHaveBeenCalledTimes.").toHaveBeenCalledTimes(1);
  });

  it('allows label names and colors to be edited directly without a separate rename action', () => {
    const root = fixture.nativeElement as HTMLElement;
    const name = root.querySelector('.label-create input') as HTMLInputElement;
    name.value = 'Codex';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    const createForm = root.querySelector<HTMLFormElement>('form.label-create');
    expect(createForm, "allows label names and colors to be edited directly without a separate rename action: createForm must satisfy toBeDefined.").toBeDefined();
    createForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    fixture.detectChanges();

    const renameInput = root.querySelector<HTMLInputElement>('.label-name-input');
    expect(renameInput, "allows label names and colors to be edited directly without a separate rename action: renameInput must satisfy toBeDefined.").toBeDefined();
    if (!renameInput) return;
    renameInput.value = 'Review';
    renameInput.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[aria-label="Set green"]')?.click();
    fixture.detectChanges();

    expect(root.querySelector<HTMLInputElement>('.label-name-input')?.value, "allows label names and colors to be edited directly without a separate rename action: root.querySelector<HTMLInputElement>('.label-name-input')?.value must satisfy toBe.").toBe('Review');
    expect(root.querySelector<HTMLButtonElement>('[aria-label="Set green"]')?.getAttribute('aria-pressed'), "allows label names and colors to be edited directly without a separate rename action: root.querySelector<HTMLButtonElement>('[aria-label=\"Set green\"]')?.getAttribute('aria-pressed') must satisfy toBe.").toBe('true');
    expect(root.querySelector('.assignment-editor'), "allows label names and colors to be edited directly without a separate rename action: root.querySelector('.assignment-editor') must satisfy toBeNull.").toBeNull();
    expect(root.querySelector('.delete-label-button')?.getAttribute('aria-label'), "allows label names and colors to be edited directly without a separate rename action: root.querySelector('.delete-label-button')?.getAttribute('aria-label') must satisfy toBe.").toBe('Delete Review');
  });

  it('keeps a refresh action available in the viewport while browsing the PR list', async () => {
    const root = fixture.nativeElement as HTMLElement;
    const refresh = root.querySelector<HTMLButtonElement>('.floating-refresh-button');
    expect(refresh, "keeps a refresh action available in the viewport while browsing the PR list: refresh must satisfy toBeDefined.").toBeDefined();
    refresh?.click();
    await fixture.whenStable();
    expect(loadOpenPullRequests, "keeps a refresh action available in the viewport while browsing the PR list: loadOpenPullRequests must satisfy toHaveBeenCalledTimes.").toHaveBeenCalledTimes(2);
  });

  it('copies title and branch through the clipboard affordances', async () => {
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
    const originalClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: clipboard });
    try {
      await fixture.componentInstance.copyTitle(snapshot.pullRequests[0].title);
      await fixture.componentInstance.copyBranch(snapshot.pullRequests[0].headBranch);
      expect(clipboard.writeText, "copies title and branch through the clipboard affordances: clipboard.writeText must satisfy toHaveBeenNthCalledWith.").toHaveBeenNthCalledWith(1, snapshot.pullRequests[0].title);
      expect(clipboard.writeText, "copies title and branch through the clipboard affordances: clipboard.writeText must satisfy toHaveBeenNthCalledWith.").toHaveBeenNthCalledWith(2, snapshot.pullRequests[0].headBranch);
    } finally {
      if (originalClipboard) {
        Object.defineProperty(window.navigator, 'clipboard', originalClipboard);
      } else {
        Reflect.deleteProperty(window.navigator, 'clipboard');
      }
    }
  });

  it('Scenario 17 — displays the explicit empty state when no open PRs exist', async () => {
    loadOpenPullRequests.mockResolvedValueOnce({ pullRequests: [], rateLimitReset: null });
    await fixture.componentInstance.refresh();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent, "Scenario 17 — displays the explicit empty state when no open PRs exist: fixture.nativeElement.textContent must satisfy toContain.").toContain('No open Pull Requests found.');
    expect(fixture.nativeElement.querySelector('tbody'), "Scenario 17 — displays the explicit empty state when no open PRs exist: fixture.nativeElement.querySelector('tbody') must satisfy toBeNull.").toBeNull();
  });

  it('Scenario 18 — displays a retryable error when the initial PR request fails', async () => {
    fixture.destroy();
    loadOpenPullRequests.mockRejectedValueOnce(new Error('GitHub unavailable'));
    fixture = TestBed.createComponent(GitHubPullRequestsComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(
      fixture.componentInstance.loading(),
      'The initial failed request must finish before its retryable error is asserted.',
    ).toBe(false));
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent, "Scenario 18 — displays a retryable error when the initial PR request fails: fixture.nativeElement.textContent must satisfy toContain.").toContain('GitHub PRs are unavailable');
    expect(fixture.nativeElement.textContent, "Scenario 18 — displays a retryable error when the initial PR request fails: fixture.nativeElement.textContent must satisfy toContain.").toContain('GitHub unavailable');
    expect(fixture.nativeElement.querySelector('tbody'), "Scenario 18 — displays a retryable error when the initial PR request fails: fixture.nativeElement.querySelector('tbody') must satisfy toBeNull.").toBeNull();
  });

  it('Scenario 19 — retains a previous complete snapshot when refresh fails', async () => {
    loadOpenPullRequests.mockRejectedValueOnce(new Error('GitHub is unavailable'));
    await fixture.componentInstance.refresh();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent, "Scenario 19 — retains a previous complete snapshot when refresh fails: fixture.nativeElement.textContent must satisfy toContain.").toContain('STALE');
    expect(fixture.nativeElement.textContent, "Scenario 19 — retains a previous complete snapshot when refresh fails: fixture.nativeElement.textContent must satisfy toContain.").toContain('Add the GitHub dashboard');
    expect(fixture.nativeElement.textContent, "Scenario 19 — retains a previous complete snapshot when refresh fails: fixture.nativeElement.textContent must satisfy toContain.").toContain('GitHub is unavailable');
  });

  it('Scenario 21 — preserves the previous complete snapshot when commit metadata is rate-limited', async () => {
    const changedSnapshot = {
      pullRequests: [{ ...snapshot.pullRequests[0], title: 'New but rate-limited snapshot' }],
      rateLimitReset: 'unknown',
    };
    loadOpenPullRequests.mockResolvedValueOnce(changedSnapshot);
    await fixture.componentInstance.refresh();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent, "Scenario 21 — preserves the previous complete snapshot when commit metadata is rate-limited: fixture.nativeElement.textContent must satisfy toContain.").toContain('STALE SNAPSHOT');
    expect(fixture.nativeElement.textContent, "Scenario 21 — preserves the previous complete snapshot when commit metadata is rate-limited: fixture.nativeElement.textContent must satisfy toContain.").toContain('Add the GitHub dashboard');
    expect(fixture.nativeElement.textContent, "Scenario 21 — preserves the previous complete snapshot when commit metadata is rate-limited: fixture.nativeElement.textContent must satisfy toContain.").not.toContain('New but rate-limited snapshot');
    expect(fixture.nativeElement.textContent, "Scenario 21 — preserves the previous complete snapshot when commit metadata is rate-limited: fixture.nativeElement.textContent must satisfy toContain.").toContain('GitHub rate limit reached');
  });

  it('Scenario 23 — relative time advances locally without another GitHub request', () => {
    const callsBeforeClockUpdate = loadOpenPullRequests.mock.calls.length;
    const fiveMinutesAfterCommit = Date.parse(snapshot.pullRequests[0].lastCommit.committerDate) + 5 * 60_000;
    fixture.componentInstance.clock.set(fiveMinutesAfterCommit);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent, "Scenario 23 — relative time advances locally without another GitHub request: fixture.nativeElement.textContent must satisfy toContain.").toContain('5 min ago');
    expect(loadOpenPullRequests, "Scenario 23 — relative time advances locally without another GitHub request: loadOpenPullRequests must satisfy toHaveBeenCalledTimes.").toHaveBeenCalledTimes(callsBeforeClockUpdate);
  });

  it('Scenario 24 — ignores repeated refresh while a request is already in flight', async () => {
    let resolvePending: (value: typeof snapshot) => void = () => undefined;
    loadOpenPullRequests.mockImplementationOnce(() => new Promise((resolve) => { resolvePending = resolve; }));
    const first = fixture.componentInstance.refresh();
    const second = fixture.componentInstance.refresh();

    expect(loadOpenPullRequests, "Scenario 24 — ignores repeated refresh while a request is already in flight: loadOpenPullRequests must satisfy toHaveBeenCalledTimes.").toHaveBeenCalledTimes(2);
    resolvePending(snapshot);
    await Promise.all([first, second]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent, "Scenario 24 — ignores repeated refresh while a request is already in flight: fixture.nativeElement.textContent must satisfy toContain.").toContain('Add the GitHub dashboard');
  });

  it('Scenario 22 — does not overwrite malformed browser storage', async () => {
    fixture.destroy();
    window.localStorage.setItem('coinzilla.dashboard.github-pr-labels.v1', '{broken');
    fixture = TestBed.createComponent(GitHubPullRequestsComponent);
    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();

    expect(fixture.componentInstance.labelStoreStatus(), "Scenario 22 — does not overwrite malformed browser storage: fixture.componentInstance.labelStoreStatus() must satisfy toBe.").toBe('invalid');
    expect(window.localStorage.getItem('coinzilla.dashboard.github-pr-labels.v1'), "Scenario 22 — does not overwrite malformed browser storage: window.localStorage.getItem('coinzilla.dashboard.github-pr-labels.v1') must satisfy toBe.").toBe('{broken');
    expect(fixture.nativeElement.textContent, "Scenario 22 — does not overwrite malformed browser storage: fixture.nativeElement.textContent must satisfy toContain.").toContain('has not been overwritten');
  });
});
