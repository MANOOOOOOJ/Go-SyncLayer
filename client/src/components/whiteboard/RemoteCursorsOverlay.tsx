import type { CanvasViewport } from '@synclayer/shared';
import { memo, useEffect, useState } from 'react';
import { worldToScreen } from './engine/geometry';
import type { EphemeralStore, RemoteCursorEntry } from './engine/ephemeralStore';

interface RemoteCursorsOverlayProps {
  store: EphemeralStore | null;
  viewport: CanvasViewport;
  stageWidth: number;
  stageHeight: number;
}

/**
 * Renders crisp screen-space remote collaborator cursors projected from world coordinates
 * via `worldToScreen()`, keeping pointer icons sharp at every zoom/pan level.
 */
export const RemoteCursorsOverlay = memo(function RemoteCursorsOverlay({
  store,
  viewport,
  stageWidth,
  stageHeight,
}: RemoteCursorsOverlayProps) {
  const [cursors, setCursors] = useState<RemoteCursorEntry[]>(() =>
    store ? store.getSnapshot().cursors : [],
  );

  useEffect(() => {
    if (!store) {
      setCursors([]);
      return;
    }
    setCursors(store.getSnapshot().cursors);
    return store.subscribe(() => {
      setCursors(store.getSnapshot().cursors);
    });
  }, [store]);

  if (cursors.length === 0 || stageWidth <= 0 || stageHeight <= 0) {
    return null;
  }

  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden select-none"
      aria-label="Collaborator cursors"
    >
      {cursors.map((cursor) => {
        const pt = worldToScreen({ x: cursor.x, y: cursor.y }, viewport);
        if (pt.x < -80 || pt.y < -80 || pt.x > stageWidth + 80 || pt.y > stageHeight + 80) {
          return null;
        }
        return (
          <div
            key={cursor.socketId}
            data-testid={`remote-cursor-${cursor.userId}`}
            data-world-x={Math.round(cursor.x * 10) / 10}
            data-world-y={Math.round(cursor.y * 10) / 10}
            className="absolute top-0 left-0 will-change-transform motion-safe:transition-transform motion-safe:duration-[45ms] motion-safe:ease-linear"
            style={{
              transform: `translate3d(${pt.x}px, ${pt.y}px, 0)`,
            }}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 18 18"
              fill="none"
              aria-hidden="true"
              className="drop-shadow-sm"
            >
              <path
                d="M2.2 1.8L15.1 7.2L8.9 9.1L7.1 15.2L2.2 1.8Z"
                fill={cursor.color}
                stroke="#FFFFFF"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
            <span
              className="ml-3 -mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold whitespace-nowrap text-white shadow-sm"
              style={{ backgroundColor: cursor.color }}
            >
              <span>{cursor.name}</span>
              {cursor.isDrawing && (
                <span className="h-1.5 w-1.5 rounded-full bg-white/90" aria-hidden="true" />
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
});
