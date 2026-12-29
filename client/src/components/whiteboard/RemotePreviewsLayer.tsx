import type { CanvasObjectDTO } from '@synclayer/shared';
import { memo, useEffect, useState } from 'react';
import { Arrow, Ellipse, Group, Layer, Line, Rect, Text } from 'react-konva';
import type { EphemeralSnapshot, EphemeralStore } from './engine/ephemeralStore';

interface RemotePreviewsLayerProps {
  store: EphemeralStore | null;
  objectsById: Record<string, CanvasObjectDTO>;
}

/**
 * Isolated Konva layer rendering ONLY ephemeral remote freehand/shape previews
 * and translucent drag/transform ghost outlines. Never writes to documentReducer
 * or triggers redraws of committed objects.
 */
export const RemotePreviewsLayer = memo(function RemotePreviewsLayer({
  store,
  objectsById,
}: RemotePreviewsLayerProps) {
  const [snap, setSnap] = useState<EphemeralSnapshot>(() =>
    store ? store.getSnapshot() : { cursors: [], strokes: [], transformItems: [] },
  );

  useEffect(() => {
    if (!store) {
      setSnap({ cursors: [], strokes: [], transformItems: [] });
      return;
    }
    setSnap(store.getSnapshot());
    return store.subscribe(() => {
      setSnap(store.getSnapshot());
    });
  }, [store]);

  if (snap.strokes.length === 0 && snap.transformItems.length === 0) {
    return <Layer listening={false} />;
  }

  return (
    <Layer listening={false}>
      {snap.strokes.map((stroke) => {
        const key = `${stroke.socketId}:${stroke.strokeId}`;
        if (stroke.tool === 'FREEHAND') {
          return (
            <Line
              key={key}
              points={stroke.points}
              stroke={stroke.stroke}
              strokeWidth={stroke.strokeWidth}
              tension={0.45}
              lineCap="round"
              lineJoin="round"
              opacity={0.72}
              listening={false}
              perfectDrawEnabled={false}
            />
          );
        }

        const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = stroke.points;
        if (stroke.tool === 'LINE') {
          return (
            <Line
              key={key}
              points={[x1, y1, x2, y2]}
              stroke={stroke.stroke}
              strokeWidth={stroke.strokeWidth}
              lineCap="round"
              opacity={0.7}
              dash={[6, 4]}
              listening={false}
              perfectDrawEnabled={false}
            />
          );
        }
        if (stroke.tool === 'ARROW') {
          return (
            <Arrow
              key={key}
              points={[x1, y1, x2, y2]}
              stroke={stroke.stroke}
              fill={stroke.stroke}
              strokeWidth={stroke.strokeWidth}
              pointerLength={12}
              pointerWidth={10}
              opacity={0.7}
              dash={[6, 4]}
              listening={false}
              perfectDrawEnabled={false}
            />
          );
        }

        const rx = Math.min(x1, x2);
        const ry = Math.min(y1, y2);
        const rw = Math.abs(x2 - x1);
        const rh = Math.abs(y2 - y1);

        if (stroke.tool === 'CIRCLE') {
          return (
            <Ellipse
              key={key}
              x={rx + rw / 2}
              y={ry + rh / 2}
              radiusX={Math.max(rw / 2, 1)}
              radiusY={Math.max(rh / 2, 1)}
              stroke={stroke.stroke}
              strokeWidth={stroke.strokeWidth}
              dash={[6, 4]}
              opacity={0.7}
              listening={false}
              perfectDrawEnabled={false}
            />
          );
        }

        return (
          <Rect
            key={key}
            x={rx}
            y={ry}
            width={rw}
            height={rh}
            cornerRadius={12}
            stroke={stroke.stroke}
            strokeWidth={stroke.strokeWidth}
            dash={[6, 4]}
            opacity={0.7}
            listening={false}
            perfectDrawEnabled={false}
          />
        );
      })}

      {snap.transformItems.map((item) => {
        const baseObj = objectsById[item.objectId];
        const width = item.width ?? (baseObj?.width || 120);
        const height = item.height ?? (baseObj?.height || 64);
        const rotation = item.rotation ?? baseObj?.rotation ?? 0;
        const scaleX = item.scaleX ?? 1;
        const scaleY = item.scaleY ?? 1;

        return (
          <Group
            key={`${item.socketId}:${item.objectId}`}
            x={item.x}
            y={item.y}
            rotation={rotation}
            scaleX={scaleX}
            scaleY={scaleY}
            listening={false}
          >
            <Rect
              width={Math.max(width, 16)}
              height={Math.max(height, 16)}
              cornerRadius={baseObj?.type === 'RECT' ? 12 : baseObj?.type === 'CIRCLE' ? 999 : 6}
              stroke={item.color}
              strokeWidth={2}
              dash={[6, 4]}
              fill={`${item.color}18`}
              listening={false}
              perfectDrawEnabled={false}
            />
            <Text
              x={0}
              y={-18}
              text={item.name}
              fontSize={11}
              fontStyle="bold"
              fill={item.color}
              listening={false}
              perfectDrawEnabled={false}
            />
          </Group>
        );
      })}
    </Layer>
  );
});
