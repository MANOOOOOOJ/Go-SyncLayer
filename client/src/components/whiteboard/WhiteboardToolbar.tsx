import {
  ArrowRight,
  Circle,
  Eraser,
  Hand,
  ImagePlus,
  Minus,
  MousePointer2,
  Pencil,
  Square,
  StickyNote,
  Type,
} from 'lucide-react';
import { cn } from '../../utils/cn';
import type { ToolType } from './engine/types';

const TOOL_ITEMS: ReadonlyArray<{
  id: ToolType;
  label: string;
  shortcut: string;
  title?: string;
  Icon: typeof MousePointer2;
}> = [
  { id: 'SELECT', label: 'Select', shortcut: 'V', Icon: MousePointer2 },
  { id: 'PAN', label: 'Pan', shortcut: 'P', title: 'Pan (P or H)', Icon: Hand },
  { id: 'FREEHAND', label: 'Freehand', shortcut: 'F', Icon: Pencil },
  { id: 'ERASER', label: 'Eraser', shortcut: 'E', Icon: Eraser },
  { id: 'RECT', label: 'Rectangle', shortcut: 'R', Icon: Square },
  { id: 'CIRCLE', label: 'Circle', shortcut: 'O', Icon: Circle },
  { id: 'LINE', label: 'Line', shortcut: 'L', Icon: Minus },
  { id: 'ARROW', label: 'Arrow', shortcut: 'A', Icon: ArrowRight },
  { id: 'TEXT', label: 'Text', shortcut: 'T', Icon: Type },
  { id: 'STICKY', label: 'Sticky note', shortcut: 'N', Icon: StickyNote },
];

interface WhiteboardToolbarProps {
  activeTool: ToolType;
  uploadingImage?: boolean;
  onSelectTool: (tool: ToolType) => void;
  onUploadImageClick?: () => void;
}

export function WhiteboardToolbar({
  activeTool,
  uploadingImage = false,
  onSelectTool,
  onUploadImageClick,
}: WhiteboardToolbarProps) {
  return (
    <div
      role="toolbar"
      aria-label="Drawing tools"
      className="fixed bottom-16 left-1/2 z-20 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 flex-row items-center gap-1 overflow-x-auto rounded-2xl border border-border-subtle bg-surface/94 p-1.5 shadow-soft backdrop-blur-md md:top-1/2 md:bottom-auto md:left-4 md:max-w-none md:translate-x-0 md:-translate-y-1/2 md:flex-col md:overflow-visible"
    >
      {TOOL_ITEMS.map(({ id, label, shortcut, title, Icon }) => {
        const active = activeTool === id;
        return (
          <button
            key={id}
            type="button"
            aria-label={`${label} (${shortcut})`}
            aria-pressed={active}
            title={title ?? `${label} (${shortcut})`}
            onClick={() => onSelectTool(id)}
            className={cn(
              'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors',
              active
                ? 'bg-nav-active text-accent-violet ring-1 ring-border-lavender'
                : 'text-ink-secondary hover:bg-nav-active/55 hover:text-ink-primary',
            )}
          >
            <Icon className="h-[18px] w-[18px]" strokeWidth={1.9} />
          </button>
        );
      })}
      {onUploadImageClick && (
        <>
          <span
            aria-hidden="true"
            className="mx-0.5 h-5 w-px shrink-0 bg-border-subtle md:my-0.5 md:h-px md:w-5"
          />
          <button
            type="button"
            aria-label="Upload image"
            title="Upload image (PNG, JPEG, WebP · max 5 MB)"
            disabled={uploadingImage}
            onClick={onUploadImageClick}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-ink-secondary transition-colors hover:bg-nav-active/55 hover:text-accent-violet focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender disabled:opacity-45"
          >
            <ImagePlus className="h-[18px] w-[18px]" strokeWidth={1.9} />
          </button>
        </>
      )}
    </div>
  );
}
