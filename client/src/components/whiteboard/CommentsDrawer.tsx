import {
  COMMENT_LIMITS,
  COMMENT_REACTIONS,
  type BoardCommentDTO,
  type CanvasObjectDTO,
  type CommentReactionEmoji,
} from '@synclayer/shared';
import {
  CheckCircle2,
  Link2,
  MapPin,
  MessageSquare,
  Pencil,
  RotateCcw,
  Send,
  SmilePlus,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { cn } from '../../utils/cn';
import { Avatar, Badge, Button } from '../ui';
import type { CommentFilter } from '../../services/commentService';

export type PendingCommentTarget =
  | { kind: 'board' }
  | { kind: 'object'; objectId: string; objectType: string }
  | { kind: 'pin'; x: number; y: number };

interface CommentsDrawerProps {
  open: boolean;
  comments: readonly BoardCommentDTO[];
  objectsById: Record<string, CanvasObjectDTO>;
  filter: CommentFilter;
  openCount: number;
  resolvedCount: number;
  loading: boolean;
  error: string | null;
  canComment: boolean;
  canResolve: boolean;
  canModerate: boolean;
  isArchived: boolean;
  currentUserId: string | null;
  activeCommentId: string | null;
  selectedSingleObject: CanvasObjectDTO | null;
  pendingTarget: PendingCommentTarget;
  onClose: () => void;
  onChangeFilter: (filter: CommentFilter) => void;
  onChangeTarget: (target: PendingCommentTarget) => void;
  onStartPinMode: () => void;
  onFocusComment: (comment: BoardCommentDTO) => void;
  onCreateComment: (payload: {
    body: string;
    parentId?: string;
    objectId?: string;
    anchorX?: number;
    anchorY?: number;
  }) => Promise<void>;
  onUpdateComment: (commentId: string, body: string) => Promise<void>;
  onDeleteComment: (commentId: string) => Promise<void>;
  onResolveComment: (commentId: string, resolved: boolean) => Promise<void>;
  onToggleReaction: (
    commentId: string,
    emoji: CommentReactionEmoji,
    currentlyReacted: boolean,
  ) => Promise<void>;
}

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

interface ReactionBarProps {
  comment: BoardCommentDTO;
  canComment: boolean;
  onToggle: (emoji: CommentReactionEmoji, reacted: boolean) => void;
}

function ReactionBar({ comment, canComment, onToggle }: ReactionBarProps) {
  const [pickerOpen, setPickerOpen] = useState(false);

  return (
    <div className="relative mt-2 flex flex-wrap items-center gap-1">
      {comment.reactions.map((r) => (
        <button
          key={r.emoji}
          type="button"
          disabled={!canComment}
          aria-pressed={r.reactedByMe}
          aria-label={`Reaction ${r.emoji} (${r.count})`}
          onClick={() => onToggle(r.emoji, r.reactedByMe)}
          className={cn(
            'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender disabled:cursor-default',
            r.reactedByMe
              ? 'border-accent-lavender bg-nav-active text-accent-violet'
              : 'border-border-subtle bg-surface text-ink-secondary hover:border-border-lavender',
          )}
        >
          <span aria-hidden="true">{r.emoji}</span>
          <span className="tabular-nums">{r.count}</span>
        </button>
      ))}

      {canComment && (
        <div className="relative">
          <button
            type="button"
            aria-label="Add reaction"
            aria-expanded={pickerOpen}
            onClick={() => setPickerOpen((prev) => !prev)}
            className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-border-subtle bg-surface text-ink-muted transition-colors hover:border-border-lavender hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender"
          >
            <SmilePlus className="h-3.5 w-3.5" />
          </button>

          {pickerOpen && (
            <div
              role="menu"
              aria-label="Choose a reaction"
              className="absolute bottom-7 left-0 z-30 flex items-center gap-1 rounded-full border border-border-subtle bg-surface px-2 py-1 shadow-soft"
            >
              {COMMENT_REACTIONS.map((emoji) => {
                const existing = comment.reactions.find((r) => r.emoji === emoji);
                return (
                  <button
                    key={emoji}
                    type="button"
                    role="menuitem"
                    aria-label={`React with ${emoji}`}
                    onClick={() => {
                      setPickerOpen(false);
                      onToggle(emoji, Boolean(existing?.reactedByMe));
                    }}
                    className={cn(
                      'inline-flex h-7 w-7 items-center justify-center rounded-full text-sm transition-transform hover:scale-115 hover:bg-nav-active/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender',
                      existing?.reactedByMe && 'bg-nav-active',
                    )}
                  >
                    {emoji}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface CommentItemProps {
  comment: BoardCommentDTO;
  isReply?: boolean;
  objectsById: Record<string, CanvasObjectDTO>;
  currentUserId: string | null;
  canComment: boolean;
  canResolve: boolean;
  canModerate: boolean;
  onFocusComment: (comment: BoardCommentDTO) => void;
  onUpdate: (commentId: string, body: string) => Promise<void>;
  onDelete: (commentId: string) => Promise<void>;
  onResolve?: (commentId: string, resolved: boolean) => Promise<void>;
  onToggleReaction: (
    commentId: string,
    emoji: CommentReactionEmoji,
    reacted: boolean,
  ) => Promise<void>;
  onOpenReply?: () => void;
}

function CommentItem({
  comment,
  isReply = false,
  objectsById,
  currentUserId,
  canComment,
  canResolve,
  canModerate,
  onFocusComment,
  onUpdate,
  onDelete,
  onResolve,
  onToggleReaction,
  onOpenReply,
}: CommentItemProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(comment.body);
  const [busy, setBusy] = useState(false);

  const isAuthor = Boolean(currentUserId && comment.author?.id === currentUserId);
  const canEdit = canComment && isAuthor;
  const canDelete = canComment && (isAuthor || canModerate);
  const linkedObj = comment.objectId ? objectsById[comment.objectId] : null;
  const linkedObjExists = Boolean(linkedObj && linkedObj.deletedAt === null);

  const handleSave = async () => {
    const trimmed = draft.trim();
    if (!trimmed || trimmed === comment.body) {
      setEditing(false);
      setDraft(comment.body);
      return;
    }
    setBusy(true);
    try {
      await onUpdate(comment.id, trimmed);
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    setBusy(true);
    try {
      await onDelete(comment.id);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={cn(isReply && 'border-l-2 border-border-lavender/60 pl-3')}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Avatar
            name={comment.author?.name ?? 'Former member'}
            src={comment.author?.avatarUrl ?? undefined}
            size="sm"
          />
          <div className="min-w-0">
            <p className="truncate text-xs font-bold text-ink-primary">
              {comment.author?.name ?? 'Former member'}
            </p>
            <p className="text-[11px] text-ink-muted">{formatRelativeTime(comment.createdAt)}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {!isReply && canResolve && onResolve && (
            <button
              type="button"
              disabled={busy}
              aria-label={comment.resolvedAt ? 'Reopen discussion' : 'Resolve discussion'}
              title={comment.resolvedAt ? 'Reopen' : 'Resolve'}
              onClick={() => void onResolve(comment.id, !comment.resolvedAt)}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-nav-active/60 hover:text-accent-violet focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender"
            >
              {comment.resolvedAt ? (
                <RotateCcw className="h-3.5 w-3.5" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
            </button>
          )}
          {canEdit && !editing && (
            <button
              type="button"
              disabled={busy}
              aria-label="Edit comment"
              title="Edit"
              onClick={() => {
                setDraft(comment.body);
                setEditing(true);
              }}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-nav-active/60 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender"
            >
              <Pencil className="h-3 w-3" />
            </button>
          )}
          {canDelete && (
            <button
              type="button"
              disabled={busy}
              aria-label={isAuthor ? 'Delete comment' : 'Remove comment (moderator)'}
              title={isAuthor ? 'Delete' : 'Remove comment'}
              onClick={() => void handleDelete()}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-[#fff1f2] hover:text-[#be123c] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#fb7185]"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Anchor / status pills */}
      {!isReply && (comment.resolvedAt || comment.objectId || comment.anchorX !== null) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {comment.resolvedAt && (
            <Badge tone="mint" className="text-[10px]">
              Resolved
            </Badge>
          )}
          {comment.objectId &&
            (linkedObjExists ? (
              <button
                type="button"
                onClick={() => onFocusComment(comment)}
                className="inline-flex items-center gap-1 rounded-full bg-nav-active px-2 py-0.5 text-[10px] font-semibold text-accent-violet hover:bg-accent-lavender/30"
              >
                <Link2 className="h-2.5 w-2.5" />
                <span>Linked {linkedObj?.type.toLowerCase()}</span>
              </button>
            ) : (
              <Badge tone="pink" className="gap-1 text-[10px]">
                <Unlink className="h-2.5 w-2.5" />
                <span>Linked object removed</span>
              </Badge>
            ))}
          {comment.anchorX !== null && comment.anchorY !== null && (
            <button
              type="button"
              onClick={() => onFocusComment(comment)}
              className="inline-flex items-center gap-1 rounded-full bg-[#fff1f7] px-2 py-0.5 text-[10px] font-semibold text-[#be185d] hover:bg-[#fce7f3]"
            >
              <MapPin className="h-2.5 w-2.5" />
              <span>Pinned</span>
            </button>
          )}
        </div>
      )}

      {editing ? (
        <div className="mt-2 space-y-2">
          <textarea
            aria-label="Edit comment text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={COMMENT_LIMITS.MAX_BODY_LENGTH}
            rows={2}
            className="w-full resize-none rounded-xl border border-border-lavender bg-surface px-2.5 py-1.5 text-xs text-ink-primary focus:outline-none focus:ring-2 focus:ring-accent-lavender"
          />
          <div className="flex justify-end gap-1.5">
            <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" disabled={busy || !draft.trim()} onClick={() => void handleSave()}>
              Save
            </Button>
          </div>
        </div>
      ) : (
        <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-ink-secondary">
          {comment.body}
        </p>
      )}

      <ReactionBar
        comment={comment}
        canComment={canComment}
        onToggle={(emoji, reacted) => void onToggleReaction(comment.id, emoji, reacted)}
      />

      {!isReply && canComment && onOpenReply && (
        <button
          type="button"
          onClick={onOpenReply}
          className="mt-1.5 text-[11px] font-semibold text-accent-violet hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender"
        >
          Reply
        </button>
      )}
    </div>
  );
}

export function CommentsDrawer({
  open,
  comments,
  objectsById,
  filter,
  openCount,
  resolvedCount,
  loading,
  error,
  canComment,
  canResolve,
  canModerate,
  isArchived,
  currentUserId,
  activeCommentId,
  selectedSingleObject,
  pendingTarget,
  onClose,
  onChangeFilter,
  onChangeTarget,
  onStartPinMode,
  onFocusComment,
  onCreateComment,
  onUpdateComment,
  onDeleteComment,
  onResolveComment,
  onToggleReaction,
}: CommentsDrawerProps) {
  const [newBody, setNewBody] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [replyingToId, setReplyingToId] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [replySubmitting, setReplySubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!activeCommentId) return;
    const el = document.getElementById(`comment-thread-${activeCommentId}`);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [activeCommentId]);

  if (!open) return null;

  const handleSubmitNew = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newBody.trim();
    if (!trimmed || submitting) return;
    setLocalError(null);
    setSubmitting(true);
    try {
      await onCreateComment({
        body: trimmed,
        ...(pendingTarget.kind === 'object' ? { objectId: pendingTarget.objectId } : {}),
        ...(pendingTarget.kind === 'pin'
          ? { anchorX: pendingTarget.x, anchorY: pendingTarget.y }
          : {}),
      });
      setNewBody('');
      onChangeTarget({ kind: 'board' });
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to post comment.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitReply = async (parentId: string) => {
    const trimmed = replyBody.trim();
    if (!trimmed || replySubmitting) return;
    setLocalError(null);
    setReplySubmitting(true);
    try {
      await onCreateComment({ body: trimmed, parentId });
      setReplyBody('');
      setReplyingToId(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to post reply.');
    } finally {
      setReplySubmitting(false);
    }
  };

  return (
    <aside
      aria-label="Board comments"
      className="fixed top-14 right-0 bottom-0 z-30 flex w-full max-w-[360px] flex-col border-l border-border-subtle bg-surface/96 shadow-elevated backdrop-blur-md"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-accent-violet" />
          <h2 className="text-sm font-bold text-ink-primary">Comments</h2>
          <Badge tone="lavender" className="tabular-nums text-[10px]">
            {openCount} open
          </Badge>
        </div>
        <button
          type="button"
          aria-label="Close comments drawer"
          onClick={onClose}
          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-ink-muted hover:bg-nav-active/60 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Filter tabs */}
      <div
        role="tablist"
        aria-label="Filter comments"
        className="flex items-center gap-1 border-b border-border-subtle/70 px-4 py-2"
      >
        {(
          [
            { key: 'open', label: `Open (${openCount})` },
            { key: 'resolved', label: `Resolved (${resolvedCount})` },
            { key: 'all', label: 'All' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={filter === tab.key}
            onClick={() => onChangeFilter(tab.key)}
            className={cn(
              'rounded-full px-3 py-1 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender',
              filter === tab.key
                ? 'bg-nav-active text-accent-violet'
                : 'text-ink-secondary hover:bg-canvas hover:text-ink-primary',
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Permission / status hints */}
      {isArchived && (
        <div className="border-b border-[#fecdd3] bg-[#fff1f2] px-4 py-2 text-[11px] font-medium text-[#be123c]">
          Archived board — comments, replies, and reactions are read-only.
        </div>
      )}
      {!isArchived && !canComment && (
        <div className="border-b border-border-subtle bg-canvas/70 px-4 py-2 text-[11px] text-ink-secondary">
          Public read-only view. Sign in as a workspace member to join the discussion.
        </div>
      )}

      {/* Composer */}
      {canComment && (
        <form onSubmit={(e) => void handleSubmitNew(e)} className="border-b border-border-subtle p-3">
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {pendingTarget.kind === 'object' && (
              <Badge tone="lavender" className="gap-1 text-[10px]">
                <Link2 className="h-2.5 w-2.5" />
                <span>Linked {pendingTarget.objectType.toLowerCase()}</span>
                <button
                  type="button"
                  aria-label="Clear linked object"
                  onClick={() => onChangeTarget({ kind: 'board' })}
                  className="ml-0.5 hover:text-ink-primary"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </Badge>
            )}
            {pendingTarget.kind === 'pin' && (
              <Badge tone="pink" className="gap-1 text-[10px]">
                <MapPin className="h-2.5 w-2.5" />
                <span>
                  Pinned ({Math.round(pendingTarget.x)}, {Math.round(pendingTarget.y)})
                </span>
                <button
                  type="button"
                  aria-label="Clear pin coordinate"
                  onClick={() => onChangeTarget({ kind: 'board' })}
                  className="ml-0.5 hover:text-ink-primary"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </Badge>
            )}

            <button
              type="button"
              onClick={onStartPinMode}
              className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-surface px-2.5 py-0.5 text-[10px] font-semibold text-ink-secondary transition-colors hover:border-border-lavender hover:text-accent-violet focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender"
            >
              <MapPin className="h-2.5 w-2.5" />
              <span>Pin on board</span>
            </button>

            {selectedSingleObject && pendingTarget.kind !== 'object' && (
              <button
                type="button"
                onClick={() =>
                  onChangeTarget({
                    kind: 'object',
                    objectId: selectedSingleObject.id,
                    objectType: selectedSingleObject.type,
                  })
                }
                className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-surface px-2.5 py-0.5 text-[10px] font-semibold text-ink-secondary transition-colors hover:border-border-lavender hover:text-accent-violet focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender"
              >
                <Link2 className="h-2.5 w-2.5" />
                <span>Link selected</span>
              </button>
            )}
          </div>

          <textarea
            aria-label="New comment"
            placeholder={
              pendingTarget.kind === 'object'
                ? 'Comment on the selected object…'
                : pendingTarget.kind === 'pin'
                  ? 'Add a note for this board pin…'
                  : 'Add a comment to this board…'
            }
            value={newBody}
            onChange={(e) => setNewBody(e.target.value)}
            maxLength={COMMENT_LIMITS.MAX_BODY_LENGTH}
            rows={2}
            className="w-full resize-none rounded-2xl border border-border-subtle bg-canvas/50 px-3 py-2 text-xs text-ink-primary placeholder:text-ink-muted focus:border-border-lavender focus:bg-surface focus:outline-none focus:ring-2 focus:ring-accent-lavender/60"
          />

          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-[10px] text-ink-muted tabular-nums">
              {newBody.length > 1200 ? `${newBody.length}/${COMMENT_LIMITS.MAX_BODY_LENGTH}` : ''}
            </span>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={!newBody.trim() || submitting}
              leftIcon={<Send className="h-3 w-3" />}
            >
              {submitting ? 'Posting…' : 'Post'}
            </Button>
          </div>
        </form>
      )}

      {(error || localError) && (
        <div
          role="alert"
          className="mx-3 mt-2 rounded-xl border border-[#fecdd3] bg-[#fff1f2] px-3 py-2 text-[11px] font-medium text-[#be123c]"
        >
          {localError ?? error}
        </div>
      )}

      {/* Thread list */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {loading ? (
          <p className="py-8 text-center text-xs text-ink-muted">Loading comments…</p>
        ) : comments.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border-subtle bg-canvas/40 px-4 py-8 text-center">
            <MessageSquare className="mx-auto h-6 w-6 text-ink-muted" />
            <p className="mt-2 text-xs font-semibold text-ink-primary">
              {filter === 'resolved'
                ? 'No resolved discussions yet'
                : filter === 'open'
                  ? 'No open discussions yet'
                  : 'Start the conversation'}
            </p>
            <p className="mt-1 text-[11px] text-ink-secondary">
              {canComment
                ? 'Post a note, link it to a shape, or drop a pin anywhere on the board.'
                : 'Comments from workspace collaborators will appear here.'}
            </p>
          </div>
        ) : (
          comments.map((thread) => (
            <article
              key={thread.id}
              id={`comment-thread-${thread.id}`}
              className={cn(
                'rounded-2xl border bg-surface p-3 shadow-pill transition-colors',
                activeCommentId === thread.id
                  ? 'border-accent-violet ring-1 ring-accent-lavender/70'
                  : 'border-border-subtle',
              )}
            >
              <CommentItem
                comment={thread}
                objectsById={objectsById}
                currentUserId={currentUserId}
                canComment={canComment}
                canResolve={canResolve}
                canModerate={canModerate}
                onFocusComment={onFocusComment}
                onUpdate={onUpdateComment}
                onDelete={onDeleteComment}
                onResolve={onResolveComment}
                onToggleReaction={onToggleReaction}
                onOpenReply={() => {
                  setReplyingToId((prev) => (prev === thread.id ? null : thread.id));
                  setReplyBody('');
                }}
              />

              {/* Threaded replies (1 level deep) */}
              {thread.replies && thread.replies.length > 0 && (
                <div className="mt-3 space-y-2.5">
                  {thread.replies.map((reply) => (
                    <CommentItem
                      key={reply.id}
                      comment={reply}
                      isReply
                      objectsById={objectsById}
                      currentUserId={currentUserId}
                      canComment={canComment}
                      canResolve={false}
                      canModerate={canModerate}
                      onFocusComment={onFocusComment}
                      onUpdate={onUpdateComment}
                      onDelete={onDeleteComment}
                      onToggleReaction={onToggleReaction}
                    />
                  ))}
                </div>
              )}

              {/* Inline reply composer */}
              {replyingToId === thread.id && canComment && (
                <div className="mt-3 border-l-2 border-accent-lavender pl-3">
                  <textarea
                    aria-label="Reply text"
                    placeholder="Write a reply…"
                    value={replyBody}
                    onChange={(e) => setReplyBody(e.target.value)}
                    maxLength={COMMENT_LIMITS.MAX_BODY_LENGTH}
                    rows={2}
                    className="w-full resize-none rounded-xl border border-border-subtle bg-canvas/50 px-2.5 py-1.5 text-xs text-ink-primary placeholder:text-ink-muted focus:border-border-lavender focus:bg-surface focus:outline-none focus:ring-2 focus:ring-accent-lavender/60"
                  />
                  <div className="mt-1.5 flex justify-end gap-1.5">
                    <Button variant="ghost" size="sm" onClick={() => setReplyingToId(null)}>
                      Cancel
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={!replyBody.trim() || replySubmitting}
                      onClick={() => void handleSubmitReply(thread.id)}
                    >
                      {replySubmitting ? 'Sending…' : 'Reply'}
                    </Button>
                  </div>
                </div>
              )}
            </article>
          ))
        )}
      </div>
    </aside>
  );
}
