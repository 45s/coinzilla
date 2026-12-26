import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GitHubPullRequestsApi } from './api';
import { GitHubPullRequestsComponent } from './page';

const snapshot = {
  pullRequests: [{
    repository: '45s/coinzilla' as const,
    number: 1824,
    title: 'Label interaction test',
    headBranch: 'test/labels',
    mergedAt: null,
    htmlUrl: 'https://github.com/45s/coinzilla/pull/1824',
    isDraft: false,
    headSha: 'a'.repeat(40),
    lastCommit: { status: 'available' as const, sha: 'a'.repeat(40), committerDate: new Date().toISOString() },
  }],
  rateLimitReset: null,
};

describe('GitHub PR label interactions', () => {
  let fixture: ComponentFixture<GitHubPullRequestsComponent>;
  let loadOpenPullRequests: ReturnType<typeof vi.fn>;

  async function createFixture(): Promise<void> {
    fixture = TestBed.createComponent(GitHubPullRequestsComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => expect(
      fixture.componentInstance.refreshing(),
      'The GitHub page must finish its entry refresh before interaction assertions run.',
    ).toBe(false));
    fixture.detectChanges();
  }

  function addLabel(name: string): void {
    fixture.componentInstance.newLabelName.set(name);
    fixture.componentInstance.createNewLabel();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    window.localStorage.removeItem('coinzilla.dashboard.github-pr-labels.v1');
    loadOpenPullRequests = vi.fn().mockResolvedValue(snapshot);
    await TestBed.configureTestingModule({
      imports: [GitHubPullRequestsComponent],
      providers: [{
        provide: GitHubPullRequestsApi,
        useValue: {
          loadOpenPullRequests,
          loadMergedPullRequests: vi.fn().mockResolvedValue({ pullRequests: [] }),
        },
      }],
    }).compileComponents();
    await createFixture();
  });

  afterEach(() => {
    fixture.destroy();
    window.localStorage.removeItem('coinzilla.dashboard.github-pr-labels.v1');
    vi.restoreAllMocks();
  });

  it('shows every label on each PR and distinguishes unselected labels from selected labels', () => {
    addLabel('sps');
    addLabel('duck');
    const root = fixture.nativeElement as HTMLElement;
    const chips = Array.from(root.querySelectorAll<HTMLButtonElement>('.assignment-chip'));

    expect(chips.map((chip) => chip.textContent?.trim()), 'Every defined label must be rendered on the PR row without a +N summary.').toEqual(['sps', 'duck']);
    expect(root.textContent, 'The PR row must not collapse hidden labels into a +1 or +N indicator.').not.toMatch(/\+\d+/);
    expect(root.querySelectorAll('.assignment-chip.unassigned'), 'Unassigned labels must have an explicit neutral visual state.').toHaveLength(2);
    expect(root.querySelectorAll('.assignment-chip.assigned'), 'No label should look selected before the user assigns it.').toHaveLength(0);

    chips[0]?.click();
    fixture.detectChanges();

    expect(root.querySelectorAll('.assignment-chip.assigned'), 'Clicking one PR chip must select only that label.').toHaveLength(1);
    expect(root.querySelectorAll('.assignment-chip.unassigned'), 'Other labels must remain visibly unselected.').toHaveLength(1);

    const selectedChip = root.querySelector<HTMLButtonElement>('.assignment-chip.assigned');
    expect(selectedChip, 'The selected label chip must remain visible after assignment.').not.toBeNull();
    const selectedStyle = getComputedStyle(selectedChip as HTMLButtonElement);
    expect(selectedStyle.borderTopColor, 'The selected chip border must use the exact configured label color.').toBe(selectedStyle.color);

    expect(fixture.componentInstance.isAssigned(snapshot.pullRequests[0], fixture.componentInstance.labels().labels[0]!.id), 'Selection must be persisted as a PR assignment.').toBe(true);
  });

  it('copies canonical PR links from open and merged rows and confirms successful copies', async () => {
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
    const originalClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: clipboard });
    try {
      const root = fixture.nativeElement as HTMLElement;
      const openCopy = root.querySelector<HTMLButtonElement>('.copy-pr-link');
      expect(openCopy, 'Each open PR number must have a compact copy-link action immediately before it.').not.toBeNull();
      expect(openCopy?.getAttribute('aria-label'), 'The copy action must have an accessible label.').toBe('Copy PR #1824 link');
      openCopy?.click();
      await vi.waitFor(() => expect(fixture.componentInstance.copiedPrNumber(), 'Successful clipboard writes must set transient copied-link feedback.').toBe(1824));
      fixture.detectChanges();
      expect(clipboard.writeText, 'Copying the open PR link must use GitHub canonical htmlUrl unchanged.').toHaveBeenNthCalledWith(1, snapshot.pullRequests[0].htmlUrl);
      expect(root.querySelector('.copy-pr-link')?.getAttribute('aria-label'), 'A successful copy must announce copied-link feedback.').toBe('Copied PR link');

      fixture.componentInstance.mergedPullRequests.set(snapshot.pullRequests);
      fixture.detectChanges();
      const mergedCopy = root.querySelector<HTMLButtonElement>('.merged-table .copy-pr-link');
      expect(mergedCopy, 'Merged PR rows must expose the same copy-link action.').not.toBeNull();
      mergedCopy?.click();
      await vi.waitFor(() => expect(clipboard.writeText, 'Merged PR copy must reach the clipboard adapter.').toHaveBeenCalledTimes(2));
      expect(clipboard.writeText, 'Copying a merged PR link must also use its canonical htmlUrl unchanged.').toHaveBeenNthCalledWith(2, snapshot.pullRequests[0].htmlUrl);
    } finally {
      if (originalClipboard) {
        Object.defineProperty(window.navigator, 'clipboard', originalClipboard);
      } else {
        Reflect.deleteProperty(window.navigator, 'clipboard');
      }
    }
  });

  it('does not report a successful copy when clipboard access fails', async () => {
    const clipboard = { writeText: vi.fn().mockRejectedValue(new Error('permission denied')) };
    const originalClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: clipboard });
    try {
      const root = fixture.nativeElement as HTMLElement;
      root.querySelector<HTMLButtonElement>('.copy-pr-link')?.click();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(clipboard.writeText, 'The PR copy action must attempt to write the canonical URL to the clipboard.').toHaveBeenCalledWith(snapshot.pullRequests[0].htmlUrl);
      expect(root.querySelector('.copy-pr-link')?.getAttribute('aria-label'), 'A rejected clipboard write must not be announced as a successful copy.').toBe('Copy PR #1824 link');
      expect(root.querySelector('.notice.error')?.textContent, 'Clipboard rejection must use the existing visible error feedback.').toContain('Clipboard access failed');
    } finally {
      if (originalClipboard) {
        Object.defineProperty(window.navigator, 'clipboard', originalClipboard);
      } else {
        Reflect.deleteProperty(window.navigator, 'clipboard');
      }
    }
  });

  it('changes a label color without changing its PR assignment and uses square swatches', () => {
    addLabel('sps');
    const root = fixture.nativeElement as HTMLElement;
    const chip = root.querySelector<HTMLButtonElement>('.assignment-chip');
    const labelId = fixture.componentInstance.labels().labels[0]!.id;

    expect(chip, 'The PR row must expose its label assignment control.').not.toBeNull();
    chip?.click();
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('[aria-label="Set yellow"]')?.click();
    fixture.detectChanges();

    expect(fixture.componentInstance.labels().labels[0]?.color, 'Clicking a color square must update the label definition color.').toBe('yellow');
    expect(fixture.componentInstance.isAssigned(snapshot.pullRequests[0], labelId), 'Changing a label color must not assign or unassign it.').toBe(true);
    const swatch = root.querySelector<HTMLElement>('.label-color-options .color-swatch');
    expect(swatch, 'Each label definition must expose its color choices.').not.toBeNull();
    expect(getComputedStyle(swatch as HTMLElement).borderRadius, 'Label color choices must be square rather than circular.').not.toBe('50%');
  });

  it('reorders labels through a dedicated drag handle and persists the new order', () => {
    addLabel('sps');
    addLabel('duck');
    const root = fixture.nativeElement as HTMLElement;
    const handles = Array.from(root.querySelectorAll<HTMLButtonElement>('.label-drag-handle'));
    const rows = Array.from(root.querySelectorAll<HTMLElement>('.label-definition'));

    expect(handles, 'Every label row must provide a dedicated drag handle.').toHaveLength(2);
    expect(handles[0]?.getAttribute('draggable'), 'The dedicated handle must initiate native drag-and-drop.').toBe('true');

    const sourceId = fixture.componentInstance.labels().labels[0]!.id;
    const dataTransfer = {
      effectAllowed: '',
      setData: vi.fn(),
      getData: vi.fn().mockReturnValue(sourceId),
    };
    const dragStart = new Event('dragstart', { bubbles: true, cancelable: true });
    Object.defineProperty(dragStart, 'dataTransfer', { value: dataTransfer });
    handles[0]?.dispatchEvent(dragStart);

    const dragOver = new Event('dragover', { bubbles: true, cancelable: true });
    rows[1]?.dispatchEvent(dragOver);
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer });
    rows[1]?.dispatchEvent(drop);
    fixture.detectChanges();

    expect(fixture.componentInstance.labels().labels.map((label) => label.name), 'Dropping a label on another row must move it to that position.').toEqual(['duck', 'sps']);
    const savedStore = JSON.parse(window.localStorage.getItem('coinzilla.dashboard.github-pr-labels.v1') ?? '{}');
    expect(savedStore.labels.map((label: { name: string }) => label.name), 'The reordered label array must be persisted in browser storage.').toEqual(['duck', 'sps']);
    expect(Array.from(root.querySelectorAll('.assignment-chip')).map((chip) => chip.textContent?.trim()), 'PR label chips must follow the saved label definition order.').toEqual(['duck', 'sps']);
  });

  it('fetches fresh data when the user leaves and re-enters the GitHub page', async () => {
    expect(loadOpenPullRequests, 'The initial GitHub page entry must fetch the open PR snapshot.').toHaveBeenCalledTimes(1);
    fixture.destroy();
    await createFixture();

    expect(loadOpenPullRequests, 'Re-entering the GitHub page must fetch fresh data without pressing Refresh.').toHaveBeenCalledTimes(2);
  });

  it('creates labels with the default color and keeps creation controls compact', () => {
    const root = fixture.nativeElement as HTMLElement;
    const form = root.querySelector<HTMLFormElement>('.label-create');
    const input = root.querySelector<HTMLInputElement>('.label-create input');
    const addButton = root.querySelector<HTMLButtonElement>('.add-label-button');

    expect(root.querySelector('.new-label-colors'), 'New-label creation must not expose a color picker.').toBeNull();
    expect(form, 'The label creation controls must remain grouped in one form.').not.toBeNull();
    expect(getComputedStyle(form as HTMLFormElement).flexWrap, 'The input and Add button must stay on one line.').toBe('nowrap');
    expect(input && addButton && input.parentElement?.classList.contains('label-name-field') && input.parentElement.parentElement === form && addButton.parentElement === form, 'The name input and Add button must be direct inline form controls.').toBe(true);
    expect(addButton?.disabled, 'Add must be disabled while the label name is blank.').toBe(true);

    input!.value = 'Default label';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    expect(addButton?.disabled, 'A non-empty valid name must enable Add.').toBe(false);
    form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    fixture.detectChanges();

    expect(fixture.componentInstance.labels().labels[0], 'Submitting with Enter must create a label using the default color.').toEqual({
      id: expect.any(String),
      name: 'Default label',
      color: 'blue',
    });
    expect(input?.value, 'Successful label creation must clear the name input.').toBe('');
  });

  it('keeps the entered label name when browser storage rejects persistence', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage quota exceeded');
    });
    fixture.componentInstance.newLabelName.set('Keep this name');
    fixture.componentInstance.createNewLabel();
    fixture.detectChanges();

    expect(fixture.componentInstance.newLabelName(), "A failed local save must not clear the user's entered label name.").toBe('Keep this name');
    expect(fixture.componentInstance.labels().labels, 'A failed local save must not add an unsaved label to visible state.').toHaveLength(0);
  });
});
