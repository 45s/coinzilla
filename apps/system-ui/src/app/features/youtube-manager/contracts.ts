export type YouTubeAccountStatus = 'connected' | 'reauthorization_required' | 'revoked' | 'disconnected';

export interface YouTubeAccount {
  readonly id: string;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly youtubeChannelId: string | null;
  readonly channelTitle: string | null;
  readonly avatarUrl: string | null;
  readonly status: YouTubeAccountStatus;
  readonly scopes: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly refreshTokenUpdatedAt: string | null;
  readonly disconnectedAt: string | null;
}

export type CommentDraftStatus = 'draft' | 'ready' | 'cancelled';

export interface CommentDraft {
  readonly id: string;
  readonly accountId: string;
  readonly videoId: string;
  readonly body: string;
  readonly status: CommentDraftStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type CommentSubmissionStatus = 'pending' | 'succeeded' | 'failed' | 'unknown';

export interface CommentSubmission {
  readonly id: string;
  readonly draftId: string;
  readonly accountId: string;
  readonly submissionKey: string;
  readonly attemptNumber: number;
  readonly status: CommentSubmissionStatus;
  readonly youtubeCommentId: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly completedAt: string | null;
}
