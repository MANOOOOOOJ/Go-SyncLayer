import { memo } from 'react';
import { Arrow, Ellipse, Layer, Line, Rect } from 'react-konva';
import type { ActivePreview } from './engine/types';

interface ActivePreviewLayerProps {
  preview: ActivePreview | null;
}

/**
 * Renders only transient pointer-move previews (freehand stroke, shape drag,
 * marquee selection, eraser trail) so existing persisted objects never redraw.
 */
export const ActivePreviewLayer = memo(function ActivePreviewLayer({
  preview,
}: ActivePreviewLayerProps) {
  if (!preview) {
    return <Layer listening={false} />;
  }

  return (
    <Layer listening={false}>
      {preview.kind === 'FREEHAND' && (
        <Line
          points={preview.points}
          stroke={preview.stroke}
          strokeWidth={preview.strokeWidth}
          tension={0.45}
          lineCap="round"
          lineJoin="round"
          listening={false}
          perfectDrawEnabled={false}
        />
      )}

      {preview.kind === 'RECT' && (
        <Rect
          x={preview.x}
          y={preview.y}
          width={preview.width}
          height={preview.height}
          cornerRadius={12}
          fill={preview.fill === 'transparent' ? undefined : preview.fill}
          stroke={preview.stroke}
          strokeWidth={preview.strokeWidth}
          opacity={0.75}
          listening={false}
          perfectDrawEnabled={false}
        />
      )}

      {preview.kind === 'CIRCLE' && (
        <Ellipse
          x={preview.x + preview.width / 2}
          y={preview.y + preview.height / 2}
          radiusX={Math.max(preview.width / 2, 1)}
          radiusY={Math.max(preview.height / 2, 1)}
          fill={preview.fill === 'transparent' ? undefined : preview.fill}
          stroke={preview.stroke}
          strokeWidth={preview.strokeWidth}
          opacity={0.75}
          listening={false}
          perfectDrawEnabled={false}
        />
      )}

      {preview.kind === 'LINE' && (
        <Line
          points={preview.points}
          stroke={preview.stroke}
          strokeWidth={preview.strokeWidth}
          lineCap="round"
          opacity={0.8}
          listening={false}
          perfectDrawEnabled={false}
        />
      )}

      {preview.kind === 'ARROW' && (
        <Arrow
          points={preview.points}
          stroke={preview.stroke}
          fill={preview.stroke}
          strokeWidth={preview.strokeWidth}
          pointerLength={12}
          pointerWidth={10}
          lineCap="round"
          opacity={0.8}
          listening={false}
          perfectDrawEnabled={false}
        />
      )}

      {preview.kind === 'MARQUEE' && (
        <Rect
          x={preview.x}
          y={preview.y}
          width={preview.width}
          height={preview.height}
          fill="rgba(167, 139, 250, 0.14)"
          stroke="#7C3AED"
          strokeWidth={1.5}
          dash={[6, 4]}
          listening={false}
          perfectDrawEnabled={false}
        />
      )}

      {preview.kind === 'ERASER_TRAIL' && (
        <Line
          points={preview.points}
          stroke="rgba(244, 114, 182, 0.65)"
          strokeWidth={10}
          lineCap="round"
          lineJoin="round"
          listening={false}
          perfectDrawEnabled={false}
        />
      )}
    </Layer>
  );
});
