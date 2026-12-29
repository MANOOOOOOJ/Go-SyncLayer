import type {
  CanvasObjectDTO,
  CanvasOp,
  ConnectorProps,
  FreehandProps,
  TransformPreviewItem,
} from '@synclayer/shared';
import type Konva from 'konva';
import { useEffect, useRef } from 'react';
import { Layer, Transformer } from 'react-konva';
import { scaleFlatPoints } from './engine/geometry';

interface CanvasTransformerProps {
  selectedIds: readonly string[];
  nodesMapRef: React.MutableRefObject<Map<string, Konva.Node>>;
  objectsByIdRef: React.MutableRefObject<Record<string, CanvasObjectDTO>>;
  active: boolean;
  onCommitTransformOps: (ops: CanvasOp[]) => void;
  onTransformPreview?: (phase: 'start' | 'update' | 'end', items: TransformPreviewItem[]) => void;
}

/**
 * Handles single and multi-object/group transformations atomically on <Transformer>.
 * Normalizes scaleX/scaleY back into geometry/points across all attached nodes and
 * emits ONE UPDATE batch so resizing/rotating a group is a single undoable step.
 */
export function CanvasTransformer({
  selectedIds,
  nodesMapRef,
  objectsByIdRef,
  active,
  onCommitTransformOps,
  onTransformPreview,
}: CanvasTransformerProps) {
  const transformerRef = useRef<Konva.Transformer | null>(null);

  useEffect(() => {
    const tr = transformerRef.current;
    if (!tr) return;
    if (!active || selectedIds.length === 0) {
      tr.nodes([]);
      tr.getLayer()?.batchDraw();
      return;
    }

    const nodes: Konva.Node[] = [];
    for (const id of selectedIds) {
      const node = nodesMapRef.current.get(id);
      if (node) nodes.push(node);
    }
    tr.nodes(nodes);
    tr.getLayer()?.batchDraw();
  }, [selectedIds, nodesMapRef, active]);

  const collectPreviewItems = (): TransformPreviewItem[] => {
    const tr = transformerRef.current;
    if (!tr) return [];
    const items: TransformPreviewItem[] = [];
    for (const node of tr.nodes().slice(0, 50)) {
      const id = node.id();
      const obj = objectsByIdRef.current[id];
      if (!obj) continue;
      const sx = Math.min(Math.max(Math.abs(node.scaleX()), 0.05), 50);
      const sy = Math.min(Math.max(Math.abs(node.scaleY()), 0.05), 50);
      const rawRot = Math.round((((node.rotation() % 360) + 360) % 360) * 10) / 10;
      const rotation = rawRot > 180 ? rawRot - 360 : rawRot;
      items.push({
        objectId: id,
        x: Math.round(node.x() * 10) / 10,
        y: Math.round(node.y() * 10) / 10,
        ...(obj.width > 0 ? { width: Math.round(Math.max(1, obj.width * sx) * 10) / 10 } : {}),
        ...(obj.height > 0 ? { height: Math.round(Math.max(1, obj.height * sy) * 10) / 10 } : {}),
        rotation,
      });
    }
    return items;
  };

  const handleTransformEnd = () => {
    const tr = transformerRef.current;
    if (!tr) return;
    onTransformPreview?.('end', []);
    const ops: CanvasOp[] = [];

    for (const node of tr.nodes()) {
      const id = node.id();
      const object = objectsByIdRef.current[id];
      if (!object) continue;

      const sx = node.scaleX();
      const sy = node.scaleY();
      const nx = Math.round(node.x() * 10) / 10;
      const ny = Math.round(node.y() * 10) / 10;
      const rawRot = Math.round((((node.rotation() % 360) + 360) % 360) * 10) / 10;
      const normalizedRot = rawRot > 180 ? rawRot - 360 : rawRot;

      node.scaleX(1);
      node.scaleY(1);

      if (object.type === 'FREEHAND' || object.type === 'LINE' || object.type === 'ARROW') {
        const p = object.props as FreehandProps | ConnectorProps;
        const nextPoints = scaleFlatPoints(p.points, sx, sy);
        const patchProps =
          object.type === 'FREEHAND'
            ? { ...(p as FreehandProps), points: nextPoints }
            : {
                ...(p as ConnectorProps),
                points: [
                  nextPoints[0] ?? 0,
                  nextPoints[1] ?? 0,
                  nextPoints[2] ?? 0,
                  nextPoints[3] ?? 0,
                ] as [number, number, number, number],
              };
        ops.push({
          kind: 'UPDATE',
          objectId: object.id,
          baseVersion: object.version,
          patch: { x: nx, y: ny, rotation: normalizedRot, props: patchProps },
        });
        continue;
      }

      const minW = object.type === 'STICKY' ? 80 : object.type === 'TEXT' ? 48 : 16;
      const minH = object.type === 'STICKY' ? 80 : 16;
      const width = Math.round(Math.max(minW, object.width * Math.abs(sx)) * 10) / 10;
      const height = Math.round(Math.max(minH, object.height * Math.abs(sy)) * 10) / 10;

      ops.push({
        kind: 'UPDATE',
        objectId: object.id,
        baseVersion: object.version,
        patch: { x: nx, y: ny, width, height, rotation: normalizedRot },
      });
    }

    if (ops.length > 0) {
      onCommitTransformOps(ops);
    }
  };

  if (!active || selectedIds.length === 0) {
    return <Layer listening={false} />;
  }

  const hasImageSelected = selectedIds.some(
    (id) => objectsByIdRef.current[id]?.type === 'IMAGE',
  );

  return (
    <Layer>
      <Transformer
        ref={transformerRef}
        borderStroke="#7C3AED"
        borderStrokeWidth={1.75}
        anchorStroke="#7C3AED"
        anchorFill="#FFFFFF"
        anchorSize={9}
        anchorCornerRadius={3}
        rotateAnchorOffset={22}
        padding={4}
        keepRatio={hasImageSelected}
        enabledAnchors={
          hasImageSelected
            ? ['top-left', 'top-right', 'bottom-left', 'bottom-right']
            : undefined
        }
        onTransformStart={() => {
          const items = collectPreviewItems();
          if (items.length > 0) onTransformPreview?.('start', items);
        }}
        onTransform={() => {
          const items = collectPreviewItems();
          if (items.length > 0) onTransformPreview?.('update', items);
        }}
        onTransformEnd={handleTransformEnd}
        boundBoxFunc={(oldBox, newBox) => {
          if (Math.abs(newBox.width) < 12 || Math.abs(newBox.height) < 12) {
            return oldBox;
          }
          return newBox;
        }}
      />
    </Layer>
  );
}
