import type { CanvasObjectDTO, ImageProps } from '@synclayer/shared';
import type Konva from 'konva';
import { memo, useEffect, useState } from 'react';
import { Group, Image as KonvaImage, Rect, Text } from 'react-konva';
import {
  getImageCacheSnapshot,
  subscribeImageAsset,
  type ImageCacheSnapshot,
} from './engine/imageCache';

interface CanvasImageNodeProps {
  workspaceId: string;
  object: CanvasObjectDTO;
  commonProps: {
    id: string;
    ref: (node: Konva.Node | null) => void;
    x: number;
    y: number;
    rotation: number;
    draggable: boolean;
    listening: boolean;
    onMouseDown: (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => void;
    onTouchStart: (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => void;
    onDragStart: (e: Konva.KonvaEventObject<DragEvent>) => void;
    onDragMove: (e: Konva.KonvaEventObject<DragEvent>) => void;
    onDragEnd: (e: Konva.KonvaEventObject<DragEvent>) => void;
    perfectDrawEnabled: boolean;
  };
}

/**
 * Isolated IMAGE canvas renderer subscribing strictly to its own `assetId` cache entry
 * so loading/error transitions never re-render sibling objects on the board.
 */
export const CanvasImageNode = memo(function CanvasImageNode({
  workspaceId,
  object,
  commonProps,
}: CanvasImageNodeProps) {
  const props = object.props as ImageProps;
  const width = Math.max(object.width, 24);
  const height = Math.max(object.height, 24);

  const [state, setState] = useState<ImageCacheSnapshot>(() =>
    getImageCacheSnapshot(workspaceId, props.assetId),
  );

  useEffect(() => {
    setState(getImageCacheSnapshot(workspaceId, props.assetId));
    return subscribeImageAsset(workspaceId, props.assetId, () => {
      setState(getImageCacheSnapshot(workspaceId, props.assetId));
    });
  }, [workspaceId, props.assetId]);

  if (state.status === 'ready' && state.image) {
    return (
      <KonvaImage
        {...commonProps}
        image={state.image}
        width={width}
        height={height}
        opacity={props.opacity ?? 1}
        cornerRadius={8}
      />
    );
  }

  const isError = state.status === 'error';
  return (
    <Group {...commonProps}>
      <Rect
        width={width}
        height={height}
        cornerRadius={10}
        fill={isError ? '#FFF1F2' : '#F3F0FF'}
        stroke={isError ? '#FECDD3' : '#DDD6FE'}
        strokeWidth={1.5}
        dash={isError ? undefined : [6, 4]}
        perfectDrawEnabled={false}
      />
      <Text
        x={10}
        y={height / 2 - 14}
        width={Math.max(width - 20, 20)}
        text={isError ? state.errorMessage ?? 'Image unavailable' : 'Loading image…'}
        fill={isError ? '#BE123C' : '#6D28D9'}
        fontSize={12}
        fontFamily="Plus Jakarta Sans, Inter, sans-serif"
        fontStyle="600"
        align="center"
        wrap="word"
        perfectDrawEnabled={false}
      />
    </Group>
  );
});
