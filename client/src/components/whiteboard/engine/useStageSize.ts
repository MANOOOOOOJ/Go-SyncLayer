import { useCallback, useEffect, useState } from 'react';

export interface StageSize {
  ref: (node: HTMLDivElement | null) => void;
  width: number;
  height: number;
}

/**
 * Uses a callback ref so containers mounted conditionally after async loading
 * (e.g. skeleton -> canvas swap) are measured synchronously on attach, saving
 * an extra render pass before Konva Stage mounts.
 */
export function useStageSize(): StageSize {
  const [node, setNodeState] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });

  const ref = useCallback((el: HTMLDivElement | null) => {
    setNodeState(el);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = Math.max(0, Math.floor(rect.width));
    const height = Math.max(0, Math.floor(rect.height));
    setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
  }, []);

  useEffect(() => {
    if (!node) return;

    const update = () => {
      const rect = node.getBoundingClientRect();
      const width = Math.max(0, Math.floor(rect.width));
      const height = Math.max(0, Math.floor(rect.height));
      setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    };

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }

    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);

  return { ref, width: size.width, height: size.height };
}
