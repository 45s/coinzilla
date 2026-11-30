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
    fixture = TestBed.createComponent(GitHubPullRequestsComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => expect(
      fixture.componentInstance.refreshing(),
      'The GitHub page must finish its entry refresh before interaction assertions run.',
    ).toBe(false));
    fixture.detectChanges();
  }

  function addLabel(name: string, color: 'blue' | 'green' | 'red' | 'orange' | 'purple' | 'cyan' | 'yellow' | 'gray'): void {
    fixture.componentInstance.newLabelName.set(name);
    fixture.componentInstance.newLabelColor.set(color);
    fixture.componentInstance.createNewLabel();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    window.localStorage.removeItem('coinzilla.dashboard.github-pr-labels.v1');
    loadOpenPullRequests = vi.fn().mockResolvedValue(snapshot);
    await createFixture();
  });

  afterEach(() => {
    fixture.destroy();
    window.localStorage.removeItem('coinzilla.dashboard.github-pr-labels.v1');
    vi.restoreAllMocks();
  });

  it('shows every label on each PR and distinguishes unselected labels from selected labels', () => {
    addLabel('sps', 'yellow');
    addLabel('duck', 'blue');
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
    expect(fixture.componentInstance.isAssigned(snapshot.pullRequests[0], fixture.componentInstance.labels().labels[0]!.id), 'Selection must be persisted as a PR assignment.').toBe(true);
  });

  it('changes a label color without changing its PR assignment and uses square swatches', () => {
    addLabel('sps', 'blue');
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
    addLabel('sps', 'yellow');
    addLabel('duck', 'blue');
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
});
