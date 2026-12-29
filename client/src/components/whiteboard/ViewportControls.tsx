import { Grid3X3, Maximize2, Minus, Plus } from 'lucide-react';
import { cn } from '../../utils/cn';
import { MAX_ZOOM, MIN_ZOOM } from './engine/viewport';

interface ViewportControlsProps {
  scale: number;
  gridEnabled: boolean;
  shiftForDrawer?: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onFitToScreen: () => void;
  onToggleGrid: () => void;
}

export function ViewportControls({
  scale,
  gridEnabled,
  shiftForDrawer = false,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onFitToScreen,
  onToggleGrid,
}: ViewportControlsProps) {
  const percent = Math.round(scale * 100);

  return (
    <div
      role="toolbar"
      aria-label="Viewport controls"
      className={cn(
        'fixed right-4 bottom-4 z-20 flex items-center gap-1 rounded-full border border-border-subtle bg-surface/92 px-2 py-1.5 shadow-soft backdrop-blur-md transition-[right] duration-200',
        shiftForDrawer && 'sm:right-[376px]',
      )}
    >
      <button
        type="button"
        aria-label="Zoom out"
        disabled={scale <= MIN_ZOOM + 0.001}
        onClick={onZoomOut}
        className="inline-flex h-8 w-8 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-nav-active/80 hover:text-ink-primary disabled:opacity-40"
      >
        <Minus className="h-4 w-4" />
      </button>

      <button
        type="button"
        aria-label="Reset zoom to 100%"
        onClick={onResetZoom}
        className="min-w-[52px] rounded-full px-2 py-1 text-center text-xs font-bold text-ink-primary tabular-nums transition-colors hover:bg-nav-active/70"
      >
        {percent}%
      </button>

      <button
        type="button"
        aria-label="Zoom in"
        disabled={scale >= MAX_ZOOM - 0.001}
        onClick={onZoomIn}
        className="inline-flex h-8 w-8 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-nav-active/80 hover:text-ink-primary disabled:opacity-40"
      >
        <Plus className="h-4 w-4" />
      </button>

      <span aria-hidden="true" className="mx-1 h-4 w-px bg-border-subtle" />

      <button
        type="button"
        aria-label="Fit board to screen"
        title="Fit to screen"
        onClick={onFitToScreen}
        className="inline-flex h-8 w-8 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-nav-active/80 hover:text-ink-primary"
      >
        <Maximize2 className="h-3.5 w-3.5" />
      </button>

      <button
        type="button"
        aria-label="Toggle dot grid"
        aria-pressed={gridEnabled}
        title={gridEnabled ? 'Hide grid' : 'Show grid'}
        onClick={onToggleGrid}
        className={cn(
          'inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors',
          gridEnabled
            ? 'bg-nav-active text-accent-violet'
            : 'text-ink-secondary hover:bg-nav-active/80 hover:text-ink-primary',
        )}
      >
        <Grid3X3 className="h-4 w-4" />
      </button>
    </div>
  );
}
