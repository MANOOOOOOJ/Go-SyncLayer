import {
  CANVAS_COLOR_PALETTE,
  CANVAS_STROKE_WIDTHS,
  STICKY_NOTE_COLORS,
} from '@synclayer/shared';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Group,
  MessageSquarePlus,
  Trash2,
  Ungroup,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { cn } from '../../utils/cn';
import type { StylePrefs, ToolType } from './engine/types';

interface StylePopoverProps {
  activeTool: ToolType;
  selectedCount: number;
  selectedImageAlt?: string | null;
  canGroup: boolean;
  canUngroup: boolean;
  hasClipboard: boolean;
  canComment?: boolean;
  shiftForDrawer?: boolean;
  stylePrefs: StylePrefs;
  onChangeStyle: (patch: Partial<StylePrefs>) => void;
  onChangeImageAlt?: (alt: string) => void;
  onBringForward: () => void;
  onSendBackward: () => void;
  onGroupSelected: () => void;
  onUngroupSelected: () => void;
  onCopySelected: () => void;
  onPasteClipboard: () => void;
  onDuplicateSelected: () => void;
  onCommentOnSelection?: () => void;
  onDeleteSelected: () => void;
}

const STYLE_TOOLS = new Set<ToolType>([
  'FREEHAND',
  'RECT',
  'CIRCLE',
  'LINE',
  'ARROW',
  'TEXT',
  'STICKY',
]);

const btnCls =
  'inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-nav-active/60 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender disabled:opacity-35';

export function StylePopover({
  activeTool,
  selectedCount,
  selectedImageAlt = null,
  canGroup,
  canUngroup,
  hasClipboard,
  canComment = false,
  shiftForDrawer = false,
  stylePrefs,
  onChangeStyle,
  onChangeImageAlt,
  onBringForward,
  onSendBackward,
  onGroupSelected,
  onUngroupSelected,
  onCopySelected,
  onPasteClipboard,
  onDuplicateSelected,
  onCommentOnSelection,
  onDeleteSelected,
}: StylePopoverProps) {
  const [altDraft, setAltDraft] = useState(selectedImageAlt ?? '');

  useEffect(() => {
    setAltDraft(selectedImageAlt ?? '');
  }, [selectedImageAlt]);

  if (selectedCount === 0 && !hasClipboard && !STYLE_TOOLS.has(activeTool)) {
    return null;
  }

  const isSingleImageSelected = selectedCount === 1 && selectedImageAlt !== null;

  const showStickyFills = activeTool === 'STICKY' || selectedCount > 0;
  const showShapeFills = activeTool === 'RECT' || activeTool === 'CIRCLE' || selectedCount > 0;
  const showStrokeWidth =
    activeTool === 'FREEHAND' ||
    activeTool === 'RECT' ||
    activeTool === 'CIRCLE' ||
    activeTool === 'LINE' ||
    activeTool === 'ARROW' ||
    selectedCount > 0;

  return (
    <div
      role="toolbar"
      aria-label="Style and selection controls"
      className={cn(
        'fixed top-[68px] left-1/2 z-20 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-2xl border border-border-subtle bg-surface/94 px-3 py-2 shadow-soft backdrop-blur-md transition-[left,max-width] duration-200',
        shiftForDrawer && 'sm:left-[calc(50%-180px)] sm:max-w-[calc(100vw-384px)]',
      )}
    >
      {selectedCount > 0 && (
        <span className="rounded-full bg-nav-active px-2 py-0.5 text-[11px] font-bold text-accent-violet tabular-nums">
          {selectedCount} selected
        </span>
      )}

      {/* Stroke / text colors */}
      {!isSingleImageSelected && (selectedCount > 0 || STYLE_TOOLS.has(activeTool)) && (
        <div className="flex items-center gap-1" aria-label="Stroke color">
          {CANVAS_COLOR_PALETTE.map((hex) => (
            <button
              key={hex}
              type="button"
              aria-label={`Color ${hex}`}
              aria-pressed={stylePrefs.stroke.toLowerCase() === hex.toLowerCase()}
              onClick={() => onChangeStyle({ stroke: hex })}
              className={cn(
                'h-5 w-5 rounded-full border transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender',
                stylePrefs.stroke.toLowerCase() === hex.toLowerCase()
                  ? 'border-ink-primary ring-2 ring-accent-lavender/70'
                  : 'border-white',
              )}
              style={{ backgroundColor: hex }}
            />
          ))}
        </div>
      )}

      {/* Sticky pastel fills */}
      {!isSingleImageSelected && showStickyFills && (
        <>
          <span aria-hidden="true" className="hidden h-4 w-px bg-border-subtle sm:block" />
          <div className="flex items-center gap-1" aria-label="Fill color">
            {showShapeFills && (
              <button
                type="button"
                aria-label="Transparent fill"
                aria-pressed={stylePrefs.fill === 'transparent'}
                onClick={() => onChangeStyle({ fill: 'transparent' })}
                className={cn(
                  'h-5 w-5 rounded-md border bg-white text-[9px] font-bold text-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender',
                  stylePrefs.fill === 'transparent'
                    ? 'border-ink-primary ring-1 ring-accent-lavender'
                    : 'border-border-subtle',
                )}
                title="Transparent fill"
              >
                /
              </button>
            )}
            {STICKY_NOTE_COLORS.map((hex) => (
              <button
                key={hex}
                type="button"
                aria-label={`Fill ${hex}`}
                aria-pressed={
                  activeTool === 'STICKY'
                    ? stylePrefs.stickyFill.toLowerCase() === hex.toLowerCase()
                    : stylePrefs.fill.toLowerCase() === hex.toLowerCase()
                }
                onClick={() =>
                  activeTool === 'STICKY'
                    ? onChangeStyle({ stickyFill: hex })
                    : onChangeStyle({ fill: hex, stickyFill: hex })
                }
                className={cn(
                  'h-5 w-5 rounded-md border transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender',
                  (activeTool === 'STICKY' ? stylePrefs.stickyFill : stylePrefs.fill).toLowerCase() ===
                    hex.toLowerCase()
                    ? 'border-ink-primary ring-1 ring-accent-lavender'
                    : 'border-border-subtle',
                )}
                style={{ backgroundColor: hex }}
              />
            ))}
          </div>
        </>
      )}

      {/* Stroke width */}
      {!isSingleImageSelected && showStrokeWidth && (
        <>
          <span aria-hidden="true" className="hidden h-4 w-px bg-border-subtle sm:block" />
          <div className="flex items-center gap-1" aria-label="Stroke width">
            {CANVAS_STROKE_WIDTHS.map((w) => (
              <button
                key={w}
                type="button"
                aria-label={`Stroke ${w}px`}
                aria-pressed={stylePrefs.strokeWidth === w}
                onClick={() => onChangeStyle({ strokeWidth: w })}
                className={cn(
                  'inline-flex h-7 w-7 items-center justify-center rounded-lg text-[10px] font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender',
                  stylePrefs.strokeWidth === w
                    ? 'bg-nav-active text-accent-violet'
                    : 'text-ink-secondary hover:bg-nav-active/55',
                )}
              >
                {w}
              </button>
            ))}
          </div>
        </>
      )}

      {/* Alt-text editor for a selected single IMAGE object */}
      {isSingleImageSelected && onChangeImageAlt && (
        <div className="flex items-center gap-1.5">
          <label htmlFor="image-alt-input" className="text-[11px] font-semibold text-ink-muted">
            Alt
          </label>
          <input
            id="image-alt-input"
            type="text"
            aria-label="Image alt text"
            placeholder="Describe image…"
            maxLength={500}
            value={altDraft}
            onChange={(e) => setAltDraft(e.target.value)}
            onBlur={() => {
              if (altDraft.trim() !== (selectedImageAlt ?? '').trim()) {
                onChangeImageAlt(altDraft.trim());
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
            className="h-7 w-36 rounded-lg border border-border-subtle bg-canvas/60 px-2 text-[11px] text-ink-primary placeholder:text-ink-muted focus:border-border-lavender focus:bg-surface focus:outline-none focus:ring-2 focus:ring-accent-lavender/60"
          />
        </div>
      )}

      {/* Selection / Grouping / Clipboard actions */}
      {(selectedCount > 0 || hasClipboard) && (
        <>
          <span aria-hidden="true" className="h-4 w-px bg-border-subtle" />
          <div className="flex items-center gap-0.5">
            {canGroup && (
              <button
                type="button"
                aria-label="Group selection (Ctrl+G)"
                title="Group (Ctrl+G)"
                onClick={onGroupSelected}
                className={btnCls}
              >
                <Group className="h-3.5 w-3.5" />
              </button>
            )}
            {canUngroup && (
              <button
                type="button"
                aria-label="Ungroup selection (Ctrl+Shift+G)"
                title="Ungroup (Ctrl+Shift+G)"
                onClick={onUngroupSelected}
                className={btnCls}
              >
                <Ungroup className="h-3.5 w-3.5" />
              </button>
            )}
            {selectedCount > 0 && (
              <>
                <button
                  type="button"
                  aria-label="Copy selection (Ctrl+C)"
                  title="Copy (Ctrl+C)"
                  onClick={onCopySelected}
                  className={btnCls}
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Duplicate selection (Ctrl+D)"
                  title="Duplicate (Ctrl+D)"
                  onClick={onDuplicateSelected}
                  className={btnCls}
                >
                  <CopyPlus className="h-3.5 w-3.5" />
                </button>
              </>
            )}
            {hasClipboard && (
              <button
                type="button"
                aria-label="Paste clipboard (Ctrl+V)"
                title="Paste (Ctrl+V)"
                onClick={onPasteClipboard}
                className={btnCls}
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
              </button>
            )}
            {selectedCount === 1 && canComment && onCommentOnSelection && (
              <button
                type="button"
                aria-label="Comment on selected object"
                title="Comment on selection"
                onClick={onCommentOnSelection}
                className={btnCls}
              >
                <MessageSquarePlus className="h-3.5 w-3.5" />
              </button>
            )}
            {selectedCount > 0 && (
              <>
                <button
                  type="button"
                  aria-label="Bring forward"
                  title="Bring forward"
                  onClick={onBringForward}
                  className={btnCls}
                >
                  <ArrowUpToLine className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Send backward"
                  title="Send backward"
                  onClick={onSendBackward}
                  className={btnCls}
                >
                  <ArrowDownToLine className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Delete selected"
                  title="Delete (Del)"
                  onClick={onDeleteSelected}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#be123c] hover:bg-[#fff1f2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#fb7185]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
