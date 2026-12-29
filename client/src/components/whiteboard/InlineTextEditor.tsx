import type {
  CanvasObjectDTO,
  CanvasViewport,
  StickyProps,
  TextProps,
} from '@synclayer/shared';
import { useEffect, useRef, useState } from 'react';
import { worldToScreen } from './engine/geometry';

interface InlineTextEditorProps {
  object: CanvasObjectDTO;
  viewport: CanvasViewport;
  onCommit: (text: string) => void;
  onCancel: () => void;
}

/**
 * HTML textarea overlay aligned to a TEXT or STICKY object's transformed screen bounds.
 * Keeps user text safely bound as a React value (never raw HTML injection).
 */
export function InlineTextEditor({
  object,
  viewport,
  onCommit,
  onCancel,
}: InlineTextEditorProps) {
  const isSticky = object.type === 'STICKY';
  const props = object.props as StickyProps | TextProps;
  const [value, setValue] = useState(props.text);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const committedRef = useRef(false);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  const commit = () => {
    if (committedRef.current) return;
    committedRef.current = true;
    onCommit(value);
  };

  const screenPos = worldToScreen({ x: object.x, y: object.y }, viewport);
  const padding = isSticky ? 14 * viewport.scale : 0;
  const width = Math.max(object.width, 60) * viewport.scale;
  const height = isSticky
    ? Math.max(object.height, 60) * viewport.scale
    : Math.max(object.height, 44) * viewport.scale;
  const fontSize = Math.max(10, props.fontSize * viewport.scale);

  return (
    <textarea
      ref={textareaRef}
      aria-label={isSticky ? 'Edit sticky note text' : 'Edit text object'}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          committedRef.current = true;
          onCancel();
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          commit();
        }
      }}
      style={{
        left: `${screenPos.x}px`,
        top: `${screenPos.y}px`,
        width: `${width}px`,
        minHeight: `${height}px`,
        padding: `${padding}px`,
        fontSize: `${fontSize}px`,
        lineHeight: isSticky ? 1.38 : 1.25,
        fontWeight: isSticky ? 600 : 700,
        color: isSticky ? (props as StickyProps).textColor : (props as TextProps).fill,
        backgroundColor: isSticky ? (props as StickyProps).fill : 'rgba(255,255,255,0.9)',
        textAlign: isSticky ? 'left' : ((props as TextProps).align ?? 'left'),
        transform: `rotate(${object.rotation}deg)`,
        transformOrigin: 'top left',
      }}
      className="fixed z-40 resize-none overflow-hidden rounded-xl border-2 border-accent-violet font-sans shadow-soft focus:outline-none"
    />
  );
}
