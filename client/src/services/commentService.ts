import type {
  BoardCommentDTO,
  BoardCommentsListDTO,
  CommentReactionEmoji,
  CommentReactionsUpdatedDTO,
} from '@synclayer/shared';
import { apiDelete, apiGet, apiPatch, apiPost } from './api';

export type CommentFilter = 'all' | 'open' | 'resolved';

export interface CreateCommentPayload {
  body: string;
  parentId?: string;
  objectId?: string;
  anchorX?: number;
  anchorY?: number;
}

function basePath(workspaceId: string, documentId: string): string {
  return `/workspaces/${workspaceId}/documents/${documentId}/comments`;
}

export function listBoardComments(
  workspaceId: string,
  documentId: string,
  filter: CommentFilter = 'all',
  signal?: AbortSignal,
): Promise<BoardCommentsListDTO> {
  const qs = filter !== 'all' ? `?filter=${encodeURIComponent(filter)}` : '';
  return apiGet<BoardCommentsListDTO>(`${basePath(workspaceId, documentId)}${qs}`, signal);
}

export async function createBoardComment(
  workspaceId: string,
  documentId: string,
  payload: CreateCommentPayload,
): Promise<BoardCommentDTO> {
  const data = await apiPost<{ comment: BoardCommentDTO }>(
    basePath(workspaceId, documentId),
    payload,
  );
  return data.comment;
}

export async function updateBoardComment(
  workspaceId: string,
  documentId: string,
  commentId: string,
  body: string,
): Promise<BoardCommentDTO> {
  const data = await apiPatch<{ comment: BoardCommentDTO }>(
    `${basePath(workspaceId, documentId)}/${commentId}`,
    { body },
  );
  return data.comment;
}

export function deleteBoardComment(
  workspaceId: string,
  documentId: string,
  commentId: string,
): Promise<{ deletedId: string; parentId: string | null }> {
  return apiDelete<{ deletedId: string; parentId: string | null }>(
    `${basePath(workspaceId, documentId)}/${commentId}`,
  );
}

export async function resolveBoardComment(
  workspaceId: string,
  documentId: string,
  commentId: string,
  resolved: boolean,
): Promise<BoardCommentDTO> {
  const data = await apiPost<{ comment: BoardCommentDTO }>(
    `${basePath(workspaceId, documentId)}/${commentId}/resolve`,
    { resolved },
  );
  return data.comment;
}

export function addCommentReaction(
  workspaceId: string,
  documentId: string,
  commentId: string,
  emoji: CommentReactionEmoji,
): Promise<CommentReactionsUpdatedDTO> {
  return apiPost<CommentReactionsUpdatedDTO>(
    `${basePath(workspaceId, documentId)}/${commentId}/reactions`,
    { emoji },
  );
}

export function removeCommentReaction(
  workspaceId: string,
  documentId: string,
  commentId: string,
  emoji: CommentReactionEmoji,
): Promise<CommentReactionsUpdatedDTO> {
  return apiDelete<CommentReactionsUpdatedDTO>(
    `${basePath(workspaceId, documentId)}/${commentId}/reactions/${encodeURIComponent(emoji)}`,
  );
}
