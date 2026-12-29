import type {
  CanvasObjectDTO,
  ConnectorProps,
  FreehandProps,
  ShapeProps,
  StickyProps,
  TextProps,
} from '@synclayer/shared';
import type Konva from 'konva';
import { memo } from 'react';
import { Arrow, Ellipse, Group, Line, Rect, Text } from 'react-konva';
import { CanvasImageNode } from './CanvasImageNode';

interface CanvasObjectNodeProps {
  workspaceId: string;
  object: CanvasObjectDTO;
  interactive: boolean;
  isEditingText: boolean;
  registerNode: (id: string, node: Konva.Node | null) => void;
  onSelect: (id: string, additive: boolean) => void;
  onDragStartNode: (id: string, startX: number, startY: number) => void;
  onDragMoveNode: (id: string, x: number, y: number) => void;
  onDragEndNode: (id: string, x: number, y: number) => void;
  onDoubleClickEdit: (id: string) => void;
}

/**
 * Memoized Konva renderer for all 7 SyncLayer CanvasObject types.
 * Multi-node dragging and resizing/rotation are batched atomically by
 * WhiteboardCanvas and CanvasTransformer so group actions undo in one step.
 */
export const CanvasObjectNode = memo(function CanvasObjectNode({
  workspaceId,
  object,
  interactive,
  isEditingText,
  registerNode,
  onSelect,
  onDragStartNode,
  onDragMoveNode,
  onDragEndNode,
  onDoubleClickEdit,
}: CanvasObjectNodeProps) {
  const handleSelect = (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    if (!interactive) return;
    e.cancelBubble = true;
    const additive = 'shiftKey' in e.evt && Boolean(e.evt.shiftKey);
    onSelect(object.id, additive);
  };

  const handleDragStart = (e: Konva.KonvaEventObject<DragEvent>) => {
    if (!interactive) return;
    onDragStartNode(object.id, e.target.x(), e.target.y());
  };

  const handleDragMove = (e: Konva.KonvaEventObject<DragEvent>) => {
    if (!interactive) return;
    onDragMoveNode(object.id, e.target.x(), e.target.y());
  };

  const handleDragEnd = (e: Konva.KonvaEventObject<DragEvent>) => {
    if (!interactive) return;
    onDragEndNode(object.id, e.target.x(), e.target.y());
  };

  const commonProps = {
    id: object.id,
    ref: (node: Konva.Node | null) => registerNode(object.id, node),
    x: object.x,
    y: object.y,
    rotation: object.rotation,
    draggable: interactive,
    listening: interactive,
    onMouseDown: handleSelect,
    onTouchStart: handleSelect,
    onDragStart: handleDragStart,
    onDragMove: handleDragMove,
    onDragEnd: handleDragEnd,
    perfectDrawEnabled: false,
  };

  if (object.type === 'RECT') {
    const p = object.props as ShapeProps;
    return (
      <Rect
        {...commonProps}
        width={object.width}
        height={object.height}
        cornerRadius={p.cornerRadius ?? 0}
        fill={p.fill === 'transparent' ? undefined : p.fill}
        stroke={p.stroke}
        strokeWidth={p.strokeWidth}
        opacity={p.opacity ?? 1}
      />
    );
  }

  if (object.type === 'CIRCLE') {
    const p = object.props as ShapeProps;
    return (
      <Group {...commonProps}>
        <Ellipse
          x={object.width / 2}
          y={object.height / 2}
          radiusX={Math.max(object.width / 2, 1)}
          radiusY={Math.max(object.height / 2, 1)}
          fill={p.fill === 'transparent' ? undefined : p.fill}
          stroke={p.stroke}
          strokeWidth={p.strokeWidth}
          opacity={p.opacity ?? 1}
          perfectDrawEnabled={false}
        />
      </Group>
    );
  }

  if (object.type === 'FREEHAND') {
    const p = object.props as FreehandProps;
    return (
      <Line
        {...commonProps}
        points={p.points}
        stroke={p.stroke}
        strokeWidth={p.strokeWidth}
        hitStrokeWidth={Math.max(14, p.strokeWidth + 8)}
        opacity={p.opacity ?? 1}
        tension={0.45}
        lineCap="round"
        lineJoin="round"
      />
    );
  }

  if (object.type === 'LINE') {
    const p = object.props as ConnectorProps;
    return (
      <Line
        {...commonProps}
        points={p.points}
        stroke={p.stroke}
        strokeWidth={p.strokeWidth}
        hitStrokeWidth={Math.max(14, p.strokeWidth + 8)}
        lineCap="round"
        lineJoin="round"
      />
    );
  }

  if (object.type === 'ARROW') {
    const p = object.props as ConnectorProps;
    return (
      <Arrow
        {...commonProps}
        points={p.points}
        stroke={p.stroke}
        fill={p.stroke}
        strokeWidth={p.strokeWidth}
        hitStrokeWidth={Math.max(14, p.strokeWidth + 8)}
        pointerLength={p.pointerLength ?? 10}
        pointerWidth={p.pointerWidth ?? 8}
        lineCap="round"
        lineJoin="round"
      />
    );
  }

  if (object.type === 'TEXT') {
    const p = object.props as TextProps;
    return (
      <Text
        {...commonProps}
        width={Math.max(object.width, 40)}
        text={p.text}
        fill={p.fill}
        fontSize={p.fontSize}
        fontFamily={p.fontFamily ?? 'Plus Jakarta Sans, Inter, sans-serif'}
        fontStyle="bold"
        align={p.align ?? 'left'}
        lineHeight={1.25}
        opacity={isEditingText ? 0.12 : 1}
        onDblClick={() => interactive && onDoubleClickEdit(object.id)}
        onDblTap={() => interactive && onDoubleClickEdit(object.id)}
      />
    );
  }

  if (object.type === 'STICKY') {
    const p = object.props as StickyProps;
    const width = Math.max(object.width, 60);
    const height = Math.max(object.height, 60);
    return (
      <Group
        {...commonProps}
        onDblClick={() => interactive && onDoubleClickEdit(object.id)}
        onDblTap={() => interactive && onDoubleClickEdit(object.id)}
      >
        <Rect
          width={width}
          height={height}
          cornerRadius={14}
          fill={p.fill}
          stroke="rgba(17, 24, 55, 0.08)"
          strokeWidth={1.5}
          shadowColor="rgba(17, 24, 55, 0.08)"
          shadowBlur={14}
          shadowOffset={{ x: 0, y: 6 }}
          perfectDrawEnabled={false}
        />
        <Text
          x={14}
          y={14}
          width={Math.max(width - 28, 24)}
          height={Math.max(height - 28, 24)}
          text={p.text}
          fill={p.textColor}
          fontSize={p.fontSize}
          fontFamily="Plus Jakarta Sans, Inter, sans-serif"
          fontStyle="600"
          wrap="word"
          lineHeight={1.38}
          opacity={isEditingText ? 0.12 : 1}
          perfectDrawEnabled={false}
        />
      </Group>
    );
  }

  if (object.type === 'IMAGE') {
    return (
      <CanvasImageNode
        workspaceId={workspaceId}
        object={object}
        commonProps={commonProps}
      />
    );
  }

  return null;
});
