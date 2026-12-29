import type { BoardCommentDTO, CanvasObjectDTO, CanvasViewport } from '@synclayer/shared';
import { MapPin, MessageSquare } from 'lucide-react';
import { cn } from '../../utils/cn';
import { getObjectBounds, screenToWorld, worldToScreen } from './engine/geometry';

interface CommentPinsOverlayProps {
  comments: readonly BoardCommentDTO[];
  objectsById: Record<string, CanvasObjectDTO>;
  viewport: CanvasViewport;
  stageWidth: number;
  stageHeight: number;
  activeCommentId: string | null;
  showResolved: boolean;
  pinModeActive: boolean;
  pendingPin: { x: number; y: number } | null;
  onSelectComment: (commentId: string) => void;
  onPlacePin: (worldX: number, worldY: number) => void;
}

export function CommentPinsOverlay({
  comments,
  objectsById,
  viewport,
  stageWidth,
  stageHeight,
  activeCommentId,
  showResolved,
  pinModeActive,
  pendingPin,
  onSelectComment,
  onPlacePin,
}: CommentPinsOverlayProps) {
  const pins: Array<{
    comment: BoardCommentDTO;
    screenX: number;
    screenY: number;
    isObjectLinked: boolean;
  }> = [];

  for (const comment of comments) {
    if (comment.parentId !== null) continue;
    if (comment.resolvedAt && !showResolved) continue;

    let worldX: number | null = null;
    let worldY: number | null = null;
    let isObjectLinked = false;

    if (comment.objectId) {
      const obj = objectsById[comment.objectId];
      // Deleted/tombstoned objects stay visible inside CommentsDrawer with a "removed" badge.
      if (!obj || obj.deletedAt !== null) continue;
      const b = getObjectBounds(obj);
      worldX = b.maxX;
      worldY = b.minY;
      isObjectLinked = true;
    } else if (comment.anchorX !== null && comment.anchorY !== null) {
      worldX = comment.anchorX;
      worldY = comment.anchorY;
    } else {
      continue;
    }

    const sp = worldToScreen({ x: worldX, y: worldY }, viewport);
    if (sp.x < -48 || sp.x > stageWidth + 48 || sp.y < -48 || sp.y > stageHeight + 48) {
      continue;
    }
    pins.push({ comment, screenX: sp.x, screenY: sp.y, isObjectLinked });
  }

  const pendingScreen = pendingPin ? worldToScreen(pendingPin, viewport) : null;

  return (
    <>
      {/* Canvas click-capture layer active ONLY while placing a new pinned comment */}
      {pinModeActive && (
        <div
          role="button"
          tabIndex={0}
          aria-label="Click anywhere on the board to place a comment pin"
          className="absolute inset-0 z-10 cursor-crosshair bg-accent-lavender/5"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const world = screenToWorld(
              { x: e.clientX - rect.left, y: e.clientY - rect.top },
              viewport,
            );
            onPlacePin(Math.round(world.x * 10) / 10, Math.round(world.y * 10) / 10);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              const world = screenToWorld({ x: stageWidth / 2, y: stageHeight / 2 }, viewport);
              onPlacePin(Math.round(world.x * 10) / 10, Math.round(world.y * 10) / 10);
            }
          }}
        >
          <div className="pointer-events-none fixed top-[68px] left-1/2 z-20 -translate-x-1/2 rounded-full border border-border-lavender bg-surface/95 px-4 py-1.5 text-xs font-semibold text-accent-violet shadow-soft backdrop-blur-md">
            Click anywhere on the board to drop a comment pin · Esc to cancel
          </div>
        </div>
      )}

      {/* Lightweight HTML pins positioned over world anchors without slowing Konva */}
      <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
        {pins.map(({ comment, screenX, screenY, isObjectLinked }) => {
          const isActive = activeCommentId === comment.id;
          const replyCount = comment.replies?.length ?? 0;
          const label = `Open comment by ${comment.author?.name ?? 'Former member'}${
            replyCount > 0 ? ` (${replyCount} ${replyCount === 1 ? 'reply' : 'replies'})` : ''
          }`;

          return (
            <button
              key={comment.id}
              type="button"
              aria-label={label}
              title={comment.body.slice(0, 80)}
              onClick={() => onSelectComment(comment.id)}
              className={cn(
                'pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 flex h-7 items-center gap-1 rounded-full border px-2 text-[11px] font-bold shadow-soft transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender',
                comment.resolvedAt
                  ? 'border-border-subtle bg-surface/85 text-ink-muted'
                  : isActive
                    ? 'scale-110 border-accent-violet bg-accent-violet text-white'
                    : isObjectLinked
                      ? 'border-border-lavender bg-surface/95 text-accent-violet'
                      : 'border-[#fbcfe8] bg-[#fff1f7]/95 text-[#be185d]',
              )}
              style={{ left: screenX, top: screenY }}
            >
              {isObjectLinked ? (
                <MessageSquare className="h-3 w-3 shrink-0" />
              ) : (
                <MapPin className="h-3 w-3 shrink-0" />
              )}
              {replyCount > 0 && <span className="tabular-nums">{replyCount + 1}</span>}
            </button>
          );
        })}

        {pendingScreen && (
          <span
            aria-hidden="true"
            className="absolute flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-accent-violet bg-accent-pink/90 text-white shadow-soft"
            style={{ left: pendingScreen.x, top: pendingScreen.y }}
          >
            <MapPin className="h-3.5 w-3.5" />
          </span>
        )}
      </div>
    </>
  );
}
