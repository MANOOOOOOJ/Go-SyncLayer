import type { CanvasObjectDTO, CanvasOp, CanvasViewport } from '@synclayer/shared';

export type ToolType =
  | 'SELECT'
  | 'PAN'
  | 'FREEHAND'
  | 'ERASER'
  | 'RECT'
  | 'CIRCLE'
  | 'LINE'
  | 'ARROW'
  | 'TEXT'
  | 'STICKY';

export type CanvasOpSource = 'local' | 'remote' | 'undo' | 'redo';

export interface StylePrefs {
  stroke: string;
  fill: string; // hex or 'transparent'
  stickyFill: string;
  strokeWidth: number;
  fontSize: number;
}

export const DEFAULT_STYLE_PREFS: StylePrefs = {
  stroke: '#7C3AED',
  fill: '#EDE9FE',
  stickyFill: '#FCE7F3',
  strokeWidth: 3,
  fontSize: 18,
};

/**
 * Ephemeral in-progress preview rendered on ActivePreviewLayer — strictly kept
 * outside persistent document state so pointermove never re-renders all objects.
 */
export type ActivePreview =
  | {
      kind: 'FREEHAND';
      points: number[];
      stroke: string;
      strokeWidth: number;
    }
  | {
      kind: 'RECT' | 'CIRCLE';
      x: number;
      y: number;
      width: number;
      height: number;
      stroke: string;
      fill: string;
      strokeWidth: number;
    }
  | {
      kind: 'LINE' | 'ARROW';
      points: [number, number, number, number];
      stroke: string;
      strokeWidth: number;
    }
  | {
      kind: 'MARQUEE';
      x: number;
      y: number;
      width: number;
      height: number;
    }
  | {
      kind: 'ERASER_TRAIL';
      points: number[];
    };

export interface DocumentState {
  objectsById: Record<string, CanvasObjectDTO>;
  zOrder: string[];
  revision: number;
  localEditCount: number;
}

export type DispatchOpsFn = (ops: CanvasOp[], source?: CanvasOpSource) => void;

export interface WhiteboardCanvasCallbacks {
  onSelectIds: (ids: string[]) => void;
  onDispatchOps: DispatchOpsFn;
  onStartTextEdit: (objectId: string) => void;
  onViewportChange: (next: CanvasViewport, commit: boolean) => void;
}
