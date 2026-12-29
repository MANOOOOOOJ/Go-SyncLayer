import type { CanvasViewport } from '@synclayer/shared';
import { memo } from 'react';
import { Layer, Shape } from 'react-konva';

interface DotGridLayerProps {
  enabled: boolean;
  viewport: CanvasViewport;
  stageWidth: number;
  stageHeight: number;
}

const BASE_SPACING = 28;

/**
 * Renders an infinite dot grid inside a single non-listening Konva Shape covering
 * only the visible viewport bounds — zero node overhead regardless of board size.
 */
export const DotGridLayer = memo(function DotGridLayer({
  enabled,
  viewport,
  stageWidth,
  stageHeight,
}: DotGridLayerProps) {
  if (!enabled || stageWidth <= 0 || stageHeight <= 0) {
    return null;
  }

  return (
    <Layer listening={false}>
      <Shape
        listening={false}
        perfectDrawEnabled={false}
        sceneFunc={(ctx) => {
          const spacing = viewport.scale < 0.35 ? BASE_SPACING * 4 : viewport.scale < 0.6 ? BASE_SPACING * 2 : BASE_SPACING;
          const startX = Math.floor((-viewport.x / viewport.scale) / spacing) * spacing;
          const startY = Math.floor((-viewport.y / viewport.scale) / spacing) * spacing;
          const endX = (stageWidth - viewport.x) / viewport.scale + spacing;
          const endY = (stageHeight - viewport.y) / viewport.scale + spacing;
          const radius = Math.max(1.1 / Math.max(viewport.scale, 0.35), 0.9);

          ctx.fillStyle = 'rgba(139, 92, 246, 0.22)';
          ctx.beginPath();
          for (let gx = startX; gx <= endX; gx += spacing) {
            for (let gy = startY; gy <= endY; gy += spacing) {
              ctx.moveTo(gx + radius, gy);
              ctx.arc(gx, gy, radius, 0, Math.PI * 2);
            }
          }
          ctx.fill();
        }}
      />
    </Layer>
  );
});
