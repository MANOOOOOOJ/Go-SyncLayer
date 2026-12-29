import {
  COMMENT_LIMITS,
  COMMENT_REACTIONS,
  hasWorkspacePermission,
  type BoardCommentDTO,
  type BoardCommentsListDTO,
  type CommentReactionEmoji,
  type CommentReactionSummaryDTO,
  type CommentReactionsUpdatedDTO,
  type PublicUserDTO,
  type WorkspaceRole,
  type WorkspaceVisibility,
} from '@synclayer/shared';
import { getPrismaClient } from '../config/db.js';
import { assertWorkspaceNotArchived } from '../middleware/workspaceAuth.js';
import { AppError } from '../utils/AppError.js';

const PUBLIC_USER_SELECT = {
  id: true,
  name: true,
  avatarUrl: true,
  jobTitle: true,
} as const;

const REACTION_SELECT = {
  emoji: true,
  userId: true,
} as const;

const REPLY_SELECT = {
  id: true,
  documentId: true,
  parentId: true,
  objectId: true,
  anchorX: true,
  anchorY: true,
  body: true,
  resolvedAt: true,
  createdAt: true,
  updatedAt: true,
  author: { select: PUBLIC_USER_SELECT },
  resolvedBy: { select: PUBLIC_USER_SELECT },
  reactions: { select: REACTION_SELECT },
} as const;

const COMMENT_THREAD_SELECT = {
  ...REPLY_SELECT,
  replies: {
    orderBy: { createdAt: 'asc' as const },
    select: REPLY_SELECT,
  },
} as const;

interface RawUser {
  id: string;
  name: string;
  avatarUrl: string | null;
  jobTitle: string | null;
}

interface RawReaction {
  emoji: string;
  userId: string;
}

interface RawCommentRow {
  id: string;
  documentId: string;
  parentId: string | null;
  objectId: string | null;
  anchorX: number | null;
  anchorY: number | null;
  body: string;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  author: RawUser | null;
  resolvedBy: RawUser | null;
  reactions: RawReaction[];
  replies?: RawCommentRow[];
}

function isAllowedEmoji(value: string): value is CommentReactionEmoji {
  return (COMMENT_REACTIONS as readonly string[]).includes(value);
}

function toPublicUser(user: RawUser | null): PublicUserDTO | null {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    avatarUrl: user.avatarUrl,
    jobTitle: user.jobTitle,
  };
}

export function summarizeReactions(
  rows: readonly RawReaction[],
  viewerUserId: string | null,
): CommentReactionSummaryDTO[] {
  const counts = new Map<CommentReactionEmoji, { count: number; reactedByMe: boolean }>();
  for (const row of rows) {
    if (!isAllowedEmoji(row.emoji)) continue;
    const entry = counts.get(row.emoji) ?? { count: 0, reactedByMe: false };
    entry.count += 1;
    if (viewerUserId && row.userId === viewerUserId) {
      entry.reactedByMe = true;
    }
    counts.set(row.emoji, entry);
  }

  const out: CommentReactionSummaryDTO[] = [];
  for (const emoji of COMMENT_REACTIONS) {
    const entry = counts.get(emoji);
    if (entry && entry.count > 0) {
      out.push({ emoji, count: entry.count, reactedByMe: entry.reactedByMe });
    }
  }
  return out;
}

function toBoardCommentDTO(row: RawCommentRow, viewerUserId: string | null): BoardCommentDTO {
  return {
    id: row.id,
    documentId: row.documentId,
    parentId: row.parentId,
    objectId: row.objectId,
    anchorX: row.anchorX,
    anchorY: row.anchorY,
    body: row.body,
    author: toPublicUser(row.author),
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    resolvedBy: toPublicUser(row.resolvedBy),
    reactions: summarizeReactions(row.reactions, viewerUserId),
    ...(row.replies
      ? { replies: row.replies.map((r) => toBoardCommentDTO(r, viewerUserId)) }
      : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function assertDocumentInWorkspace(workspaceId: string, docId: string): Promise<void> {
  const db = getPrismaClient();
  const doc = await db.canvasDocument.findFirst({
    where: { id: docId, workspaceId },
    select: { id: true },
  });
  if (!doc) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Canvas document not found.');
  }
}

async function findScopedComment(workspaceId: string, docId: string, commentId: string) {
  const db = getPrismaClient();
  const comment = await db.boardComment.findFirst({
    where: {
      id: commentId,
      documentId: docId,
      document: { workspaceId },
    },
    select: {
      id: true,
      documentId: true,
      parentId: true,
      authorId: true,
    },
  });
  if (!comment) {
    throw new AppError(404, 'COMMENT_NOT_FOUND', 'Comment not found in this board.');
  }
  return comment;
}

export async function listBoardComments(
  workspace: {
    id: string;
    visibility: WorkspaceVisibility;
    isArchived: boolean;
  },
  docId: string,
  role: WorkspaceRole | null,
  viewerUserId: string | null,
  filter: 'all' | 'open' | 'resolved' = 'all',
): Promise<BoardCommentsListDTO> {
  await assertDocumentInWorkspace(workspace.id, docId);
  const db = getPrismaClient();

  const whereFilter =
    filter === 'open'
      ? { documentId: docId, parentId: null, resolvedAt: null }
      : filter === 'resolved'
        ? { documentId: docId, parentId: null, resolvedAt: { not: null } }
        : { documentId: docId, parentId: null };

  const [threads, openCount, resolvedCount] = await Promise.all([
    db.boardComment.findMany({
      where: whereFilter,
      orderBy: [{ createdAt: 'desc' }],
      take: COMMENT_LIMITS.MAX_LIST_LIMIT,
      select: COMMENT_THREAD_SELECT,
    }),
    db.boardComment.count({
      where: { documentId: docId, parentId: null, resolvedAt: null },
    }),
    db.boardComment.count({
      where: { documentId: docId, parentId: null, resolvedAt: { not: null } },
    }),
  ]);

  return {
    comments: threads.map((t) => toBoardCommentDTO(t, viewerUserId)),
    openCount,
    resolvedCount,
    totalThreads: openCount + resolvedCount,
    permissions: {
      canComment:
        !workspace.isArchived &&
        hasWorkspacePermission(role, 'comment:create', workspace.visibility),
      canResolve:
        !workspace.isArchived &&
        hasWorkspacePermission(role, 'comment:resolve', workspace.visibility),
      canModerate:
        !workspace.isArchived &&
        hasWorkspacePermission(role, 'comment:moderate', workspace.visibility),
    },
  };
}

export async function createBoardComment(
  workspaceId: string,
  docId: string,
  authorId: string,
  isArchived: boolean,
  input: {
    body: string;
    parentId?: string;
    objectId?: string;
    anchorX?: number;
    anchorY?: number;
  },
): Promise<BoardCommentDTO> {
  assertWorkspaceNotArchived({ isArchived });
  await assertDocumentInWorkspace(workspaceId, docId);

  const db = getPrismaClient();

  if (input.parentId) {
    const parent = await db.boardComment.findFirst({
      where: { id: input.parentId, documentId: docId },
      select: { id: true, parentId: true },
    });
    if (!parent) {
      throw new AppError(404, 'COMMENT_NOT_FOUND', 'Parent comment not found in this board.');
    }
    if (parent.parentId !== null) {
      throw new AppError(
        400,
        'INVALID_REPLY_TARGET',
        'Replies can only be added to a top-level discussion thread.',
      );
    }
  }

  if (input.objectId) {
    const targetObj = await db.canvasObject.findFirst({
      where: { id: input.objectId, documentId: docId, deletedAt: null },
      select: { id: true },
    });
    if (!targetObj) {
      throw new AppError(404, 'OBJECT_NOT_FOUND', 'Target canvas object was not found on this board.');
    }
  }

  const created = await db.boardComment.create({
    data: {
      documentId: docId,
      parentId: input.parentId ?? null,
      objectId: input.parentId ? null : (input.objectId ?? null),
      anchorX: input.parentId ? null : (input.anchorX ?? null),
      anchorY: input.parentId ? null : (input.anchorY ?? null),
      authorId,
      body: input.body,
    },
    select: input.parentId ? REPLY_SELECT : COMMENT_THREAD_SELECT,
  });

  return toBoardCommentDTO(created, authorId);
}

export async function updateBoardComment(
  workspaceId: string,
  docId: string,
  commentId: string,
  actorId: string,
  isArchived: boolean,
  body: string,
): Promise<BoardCommentDTO> {
  assertWorkspaceNotArchived({ isArchived });
  const existing = await findScopedComment(workspaceId, docId, commentId);

  if (existing.authorId !== actorId) {
    throw new AppError(403, 'FORBIDDEN', 'You can only edit your own comments.');
  }

  const db = getPrismaClient();
  const updated = await db.boardComment.update({
    where: { id: existing.id },
    data: { body },
    select: existing.parentId ? REPLY_SELECT : COMMENT_THREAD_SELECT,
  });

  return toBoardCommentDTO(updated, actorId);
}

export async function deleteBoardComment(
  workspaceId: string,
  docId: string,
  commentId: string,
  actorId: string,
  role: WorkspaceRole | null,
  isArchived: boolean,
): Promise<{ deletedId: string; parentId: string | null }> {
  assertWorkspaceNotArchived({ isArchived });
  const existing = await findScopedComment(workspaceId, docId, commentId);

  const canModerate = hasWorkspacePermission(role, 'comment:moderate');
  if (existing.authorId !== actorId && !canModerate) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to delete this comment.');
  }

  const db = getPrismaClient();
  await db.boardComment.delete({ where: { id: existing.id } });
  return { deletedId: existing.id, parentId: existing.parentId };
}

export async function resolveBoardComment(
  workspaceId: string,
  docId: string,
  commentId: string,
  actorId: string,
  isArchived: boolean,
  resolved: boolean,
): Promise<BoardCommentDTO> {
  assertWorkspaceNotArchived({ isArchived });
  const existing = await findScopedComment(workspaceId, docId, commentId);

  if (existing.parentId !== null) {
    throw new AppError(
      400,
      'INVALID_RESOLVE_TARGET',
      'Only top-level discussion threads can be resolved or reopened.',
    );
  }

  const db = getPrismaClient();
  const updated = await db.boardComment.update({
    where: { id: existing.id },
    data: resolved
      ? { resolvedAt: new Date(), resolvedById: actorId }
      : { resolvedAt: null, resolvedById: null },
    select: COMMENT_THREAD_SELECT,
  });

  return toBoardCommentDTO(updated, actorId);
}

export async function addCommentReaction(
  workspaceId: string,
  docId: string,
  commentId: string,
  userId: string,
  isArchived: boolean,
  emoji: CommentReactionEmoji,
): Promise<CommentReactionsUpdatedDTO> {
  assertWorkspaceNotArchived({ isArchived });
  const existing = await findScopedComment(workspaceId, docId, commentId);

  const db = getPrismaClient();
  // Emits PostgreSQL INSERT ... ON CONFLICT DO NOTHING for race-free uniqueness on (comment_id, user_id, emoji).
  await db.commentReaction.createMany({
    data: [{ commentId: existing.id, userId, emoji }],
    skipDuplicates: true,
  });

  const rows = await db.commentReaction.findMany({
    where: { commentId: existing.id },
    select: REACTION_SELECT,
  });

  return {
    commentId: existing.id,
    reactions: summarizeReactions(rows, userId),
  };
}

export async function removeCommentReaction(
  workspaceId: string,
  docId: string,
  commentId: string,
  userId: string,
  isArchived: boolean,
  rawEmoji: string,
): Promise<CommentReactionsUpdatedDTO> {
  assertWorkspaceNotArchived({ isArchived });

  if (!isAllowedEmoji(rawEmoji)) {
    throw new AppError(400, 'INVALID_REACTION_EMOJI', 'Unsupported reaction emoji.');
  }

  const existing = await findScopedComment(workspaceId, docId, commentId);
  const db = getPrismaClient();

  await db.commentReaction.deleteMany({
    where: {
      commentId: existing.id,
      userId,
      emoji: rawEmoji,
    },
  });

  const rows = await db.commentReaction.findMany({
    where: { commentId: existing.id },
    select: REACTION_SELECT,
  });

  return {
    commentId: existing.id,
    reactions: summarizeReactions(rows, userId),
  };
}
