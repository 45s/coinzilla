import { DOCUMENT, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';

import { createBrowserActions } from '../../platform/browser-actions';
import { getBrowserStorage } from '../../platform/browser-storage';
import { createIntervalTimer, type IntervalTimer } from '../../platform/interval-timer';

import { describeGitHubPullRequestError } from './application/describe-error';
import { createGitHubPullRequestsDashboardRefresher } from './application/refresh-dashboard';
import { GitHubPullRequestsApi } from './api';
import { formatRelativeCommitTime, type GitHubPullRequest } from './model';
import {
  assignLabel,
  countPullRequestsWithUnavailableCommits,
  createLabel,
  deleteLabel,
  EMPTY_LABEL_STORE,
  isLabelAssignedToPullRequest,
  LABEL_COLORS,
  labelsForPullRequest,
  loadLabelStore,
  reorderLabel,
  renameLabel,
  saveLabelStore,
  unassignLabel,
  updateLabelColor,
  type LabelColor,
  type LabelStore,
  type LabelStoreStatus,
} from './label-store';

@Component({
  selector: 'app-github-prs',
  standalone: true,
  imports: [DatePipe],
  templateUrl: './page.html',
  styleUrl: './page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GitHubPullRequestsComponent implements OnInit, OnDestroy {
  private readonly api = inject(GitHubPullRequestsApi);
  private readonly dashboardRefresher = createGitHubPullRequestsDashboardRefresher({ gateway: this.api });
  private readonly document = inject(DOCUMENT);
  private readonly browserActions = createBrowserActions(this.document);
  private readonly storage = getBrowserStorage() ?? null;
  private readonly initialLabelState = loadLabelStore(this.storage);

  readonly pullRequests = signal<readonly GitHubPullRequest[]>([]);
  readonly mergedPullRequests = signal<readonly GitHubPullRequest[]>([]);
  readonly mergedError = signal<string | null>(null);
  readonly loading = signal(true);
  readonly refreshing = signal(false);
  readonly stale = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly rateLimitReset = signal<string | null>(null);
  readonly lastSuccessfulRefresh = signal<number | null>(null);
  readonly clock = signal(Date.now());
  private readonly relativeTimeTimer: IntervalTimer = createIntervalTimer({
    callback: () => this.clock.set(Date.now()),
    intervalMs: 60_000,
  });
  readonly labels = signal<LabelStore>(this.initialLabelState.store);
  readonly labelStoreStatus = signal<LabelStoreStatus>(this.initialLabelState.status);
  readonly labelColors = LABEL_COLORS;
  private draggedLabelId: string | null = null;
  readonly newLabelName = signal('');
  readonly labelError = signal<string | null>(null);
  readonly copiedPrNumber = signal<number | null>(null);
  private copyFeedbackTimeout: number | null = null;
  readonly hasSnapshot = computed(() => this.lastSuccessfulRefresh() !== null);
  readonly labelEditingEnabled = computed(() => this.labelStoreStatus() === 'ready');
  readonly unavailableCommitCount = computed(() =>
    countPullRequestsWithUnavailableCommits(this.pullRequests()),
  );

  ngOnInit(): void {
    void this.refresh();
    this.relativeTimeTimer.start();
  }

  ngOnDestroy(): void {
    this.relativeTimeTimer.stop();
    if (this.copyFeedbackTimeout !== null) {
      this.document.defaultView?.clearTimeout(this.copyFeedbackTimeout);
    }
  }

  async refresh(): Promise<void> {
    this.refreshing.set(true);
    this.loading.set(!this.hasSnapshot());
    this.errorMessage.set(null);
    try {
      const result = await this.dashboardRefresher.refresh();
      const snapshot = result.openSnapshot;
      if (result.mergedPullRequests !== null) {
        this.mergedPullRequests.set(result.mergedPullRequests);
      }
      this.mergedError.set(result.mergedError);

      if (snapshot.rateLimitReset && this.hasSnapshot()) {
        this.rateLimitReset.set(snapshot.rateLimitReset);
        this.stale.set(true);
        this.errorMessage.set('GitHub rate limit reached. The previous complete snapshot is preserved.');
      } else {
        this.pullRequests.set(snapshot.pullRequests);
        this.rateLimitReset.set(snapshot.rateLimitReset);
        this.stale.set(false);
        this.lastSuccessfulRefresh.set(Date.now());
      }
    } catch (error) {
      this.stale.set(this.hasSnapshot());
      const description = describeGitHubPullRequestError(error);
      if (description.rateLimitReset !== null) {
        this.rateLimitReset.set(description.rateLimitReset);
      }
      this.errorMessage.set(description.message);
    } finally {
      this.loading.set(false);
      this.refreshing.set(false);
    }
  }

  resetLabels(): void { this.applyLabelChange(() => EMPTY_LABEL_STORE); }

  async copyTitle(title: string): Promise<void> { await this.copyText(title); }
  async copyBranch(branch: string): Promise<void> { await this.copyText(branch); }

  async copyPrLink(pullRequest: GitHubPullRequest): Promise<void> {
    try {
      await this.browserActions.copyText(pullRequest.htmlUrl);
      this.copiedPrNumber.set(pullRequest.number);
      const view = this.document.defaultView;
      if (this.copyFeedbackTimeout !== null) {
        view?.clearTimeout(this.copyFeedbackTimeout);
      }
      if (view) {
        this.copyFeedbackTimeout = view.setTimeout(() => {
          this.copiedPrNumber.set(null);
          this.copyFeedbackTimeout = null;
        }, 1_400);
      }
    } catch {
      this.errorMessage.set('Clipboard access failed. Select and copy the text manually.');
    }
  }

  private async copyText(value: string): Promise<void> {
    try { await this.browserActions.copyText(value); }
    catch { this.errorMessage.set('Clipboard access failed. Select and copy the text manually.'); }
  }

  relativeTime(timestamp: string | null): string {
    return formatRelativeCommitTime(timestamp, this.clock());
  }

  labelsFor(pullRequest: GitHubPullRequest) {
    return labelsForPullRequest(this.labels(), pullRequest.number);
  }

  isAssigned(pullRequest: GitHubPullRequest, labelId: string): boolean {
    return isLabelAssignedToPullRequest(this.labels(), pullRequest.number, labelId);
  }

  createNewLabel(): void {
    this.labelError.set(null);
    try {
      const next = createLabel(
        this.labels(),
        this.newLabelName(),
        () => this.browserActions.createId(),
      );
      if (this.persistLabels(next)) this.newLabelName.set('');
    } catch (error) {
      this.labelError.set(error instanceof Error ? error.message : 'Label could not be created.');
    }
  }

  renameExistingLabel(id: string, name: string): void {
    this.applyLabelChange(() => renameLabel(this.labels(), id, name));
  }

  recolorExistingLabel(id: string, color: string): void {
    this.applyLabelChange(() => updateLabelColor(this.labels(), id, color as LabelColor));
  }

  removeLabel(id: string): void {
    this.applyLabelChange(() => deleteLabel(this.labels(), id));
  }

  toggleLabel(pullRequest: GitHubPullRequest, labelId: string, checked: boolean): void {
    const key = '45s/coinzilla#' + pullRequest.number;
    this.applyLabelChange(() => checked
      ? assignLabel(this.labels(), key, labelId)
      : unassignLabel(this.labels(), key, labelId));
  }

  startLabelDrag(event: DragEvent, labelId: string): void {
    this.draggedLabelId = labelId;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', labelId);
    }
  }

  allowLabelDrop(event: DragEvent): void {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  }

  dropLabel(event: DragEvent, targetId: string): void {
    event.preventDefault();
    const sourceId = event.dataTransfer?.getData('text/plain') || this.draggedLabelId;
    this.draggedLabelId = null;
    if (!sourceId) return;
    this.applyLabelChange(() => reorderLabel(this.labels(), sourceId, targetId));
  }

  clearLabelDrag(): void {
    this.draggedLabelId = null;
  }

  private applyLabelChange(change: () => LabelStore): void {
    this.labelError.set(null);
    try {
      this.persistLabels(change());
    } catch (error) {
      this.labelError.set(error instanceof Error ? error.message : 'Label change could not be applied.');
    }
  }

  private persistLabels(next: LabelStore): boolean {
    if (!this.labelEditingEnabled()) {
      this.labelError.set('Local labels are read-only because browser storage is unavailable or invalid.');
      return false;
    }
    if (!saveLabelStore(this.storage, next)) {
      this.labelStoreStatus.set('save-failed');
      this.labelError.set('Could not save labels to browser storage. Your previous saved labels were kept.');
      return false;
    }
    this.labels.set(next);
    return true;
  }

}
