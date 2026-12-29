import type { Request, RequestHandler } from 'express';
import type {
  ApiSuccess,
  BoardCommentDTO,
  BoardCommentsListDTO,
  CommentReactionEmoji,
  CommentReactionsUpdatedDTO,
} from '@synclayer/shared';
import {
  addCommentReaction,
  createBoardComment,
  deleteBoardComment,
  listBoardComments,
  removeCommentReaction,
  resolveBoardComment,
  updateBoardComment,
} from '../services/comment.service.js';
import { AppError } from '../utils/AppError.js';

function getDocId(req: Request): string {
  const docId = req.params.docId;
  if (typeof docId !== 'string') {
    throw new AppError(400, 'INVALID_DOCUMENT_ID', 'Document ID is required.');
  }
  return docId;
}

function getCommentId(req: Request): string {
  const commentId = req.params.commentId;
  if (typeof commentId !== 'string') {
    throw new AppError(400, 'INVALID_COMMENT_ID', 'Comment ID is required.');
  }
  return commentId;
}

export const listBoardCommentsController: RequestHandler = async (req, res) => {
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const docId = getDocId(req);
  const query = (res.locals.validatedQuery ?? {}) as { filter?: 'all' | 'open' | 'resolved' };
  const data = await listBoardComments(
    req.workspace,
    docId,
    req.workspaceRole ?? null,
    req.auth?.userId ?? null,
    query.filter ?? 'all',
  );
  const body: ApiSuccess<BoardCommentsListDTO> = { ok: true, data };
  res.status(200).json(body);
};

export const createBoardCommentController: RequestHandler = async (req, res) => {
  if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const docId = getDocId(req);
  const comment = await createBoardComment(
    req.workspace.id,
    docId,
    req.auth.userId,
    req.workspace.isArchived,
    req.body,
  );
  const body: ApiSuccess<{ comment: BoardCommentDTO }> = { ok: true, data: { comment } };
  res.status(201).json(body);
};

export const updateBoardCommentController: RequestHandler = async (req, res) => {
  if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const docId = getDocId(req);
  const commentId = getCommentId(req);
  const comment = await updateBoardComment(
    req.workspace.id,
    docId,
    commentId,
    req.auth.userId,
    req.workspace.isArchived,
    req.body.body as string,
  );
  const body: ApiSuccess<{ comment: BoardCommentDTO }> = { ok: true, data: { comment } };
  res.status(200).json(body);
};

export const deleteBoardCommentController: RequestHandler = async (req, res) => {
  if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const docId = getDocId(req);
  const commentId = getCommentId(req);
  const result = await deleteBoardComment(
    req.workspace.id,
    docId,
    commentId,
    req.auth.userId,
    req.workspaceRole ?? null,
    req.workspace.isArchived,
  );
  const body: ApiSuccess<{ deletedId: string; parentId: string | null }> = {
    ok: true,
    data: result,
  };
  res.status(200).json(body);
};

export const resolveBoardCommentController: RequestHandler = async (req, res) => {
  if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const docId = getDocId(req);
  const commentId = getCommentId(req);
  const comment = await resolveBoardComment(
    req.workspace.id,
    docId,
    commentId,
    req.auth.userId,
    req.workspace.isArchived,
    Boolean(req.body.resolved),
  );
  const body: ApiSuccess<{ comment: BoardCommentDTO }> = { ok: true, data: { comment } };
  res.status(200).json(body);
};

export const addCommentReactionController: RequestHandler = async (req, res) => {
  if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const docId = getDocId(req);
  const commentId = getCommentId(req);
  const data = await addCommentReaction(
    req.workspace.id,
    docId,
    commentId,
    req.auth.userId,
    req.workspace.isArchived,
    req.body.emoji as CommentReactionEmoji,
  );
  const body: ApiSuccess<CommentReactionsUpdatedDTO> = { ok: true, data };
  res.status(200).json(body);
};

export const removeCommentReactionController: RequestHandler = async (req, res) => {
  if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const docId = getDocId(req);
  const commentId = getCommentId(req);
  const emoji = req.params.emoji;
  if (typeof emoji !== 'string') {
    throw new AppError(400, 'INVALID_REACTION_EMOJI', 'Reaction emoji is required.');
  }
  const data = await removeCommentReaction(
    req.workspace.id,
    docId,
    commentId,
    req.auth.userId,
    req.workspace.isArchived,
    emoji,
  );
  const body: ApiSuccess<CommentReactionsUpdatedDTO> = { ok: true, data };
  res.status(200).json(body);
};
