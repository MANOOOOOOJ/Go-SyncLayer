import { Maximize, Maximize2, Minimize, X } from 'lucide-react';
import type { RefObject } from 'react';
import { Badge } from '../ui';

interface PresentationBarProps {
  boardTitle: string;
  objectCount: number;
  isFullscreen: boolean;
  fullscreenSupported: boolean;
  exitButtonRef: RefObject<HTMLButtonElement | null>;
  onFitToScreen: () => void;
  onToggleFullscreen: () => void;
  onExit: () => void;
}

/**
 * Minimal floating glass control pill for read-only Presentation Mode.
 * Positioned along the top edge so it stays reachable on desktop & mobile
 * without colliding with `ViewportControls` (bottom-right) or board center content.
 */
export function PresentationBar({
  boardTitle,
  objectCount,
  isFullscreen,
  fullscreenSupported,
  exitButtonRef,
  onFitToScreen,
  onToggleFullscreen,
  onExit,
}: PresentationBarProps) {
  return (
    <div
      role="region"
      aria-label="Presentation mode controls"
      className="fixed top-3 right-3 left-3 z-30 flex items-center justify-between gap-2 rounded-full border border-border-subtle bg-surface/94 px-3 py-1.5 shadow-soft backdrop-blur-md md:right-auto md:left-1/2 md:max-w-[calc(100vw-2rem)] md:-translate-x-1/2"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Badge tone="lavender" className="shrink-0">
          Presenting
        </Badge>
        <span className="truncate text-xs font-bold text-ink-primary sm:text-[13px]">
          {boardTitle}
        </span>
        <span className="hidden shrink-0 text-[11px] font-medium text-ink-muted tabular-nums sm:inline">
          · {objectCount} object{objectCount === 1 ? '' : 's'}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          aria-label="Fit board to presentation viewport"
          title="Fit board to screen"
          onClick={onFitToScreen}
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-nav-active/80 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender"
        >
          <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        {fullscreenSupported && (
          <button
            type="button"
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            aria-pressed={isFullscreen}
            title={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            onClick={onToggleFullscreen}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-nav-active/80 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender"
          >
            {isFullscreen ? (
              <Minimize className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Maximize className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        )}

        <button
          ref={exitButtonRef}
          type="button"
          aria-label="Exit presentation mode (Escape)"
          onClick={onExit}
          className="inline-flex h-8 items-center gap-1.5 rounded-full bg-ink-primary px-3 text-xs font-semibold text-white shadow-pill transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender focus-visible:ring-offset-2"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Exit</span>
          <kbd className="hidden rounded bg-white/15 px-1.5 py-0.5 font-mono text-[10px] font-medium sm:inline">
            Esc
          </kbd>
        </button>
      </div>
    </div>
  );
}
