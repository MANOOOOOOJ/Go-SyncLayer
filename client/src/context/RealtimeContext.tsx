import type {
  CanvasOpsAck,
  CanvasOpsAppliedPayload,
  CanvasOpsSocketPayload,
  CanvasSyncRequiredPayload,
  CursorRemovePayload,
  CursorUpdatePayload,
  JoinWorkspaceAck,
  PresenceStatus,
  PresenceUserDTO,
  PreviewClearPayload,
  ServerToClientEvents,
  StrokePreviewBroadcastPayload,
  StrokePreviewPayload,
  TransformPreviewBroadcastPayload,
  TransformPreviewPayload,
  WorkspaceRole,
  WorkspaceSummaryDTO,
} from '@synclayer/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { socketService, type RealtimeConnectionState } from '../services/socketService';
import {
  postTabSyncMessage,
  subscribeTabSyncMessages,
} from '../utils/tabSyncChannel';
import { useAuth } from './AuthContext';

export interface MemberChangedEvent {
  workspaceId: string;
  action: 'JOINED' | 'LEFT' | 'ROLE_CHANGED' | 'REMOVED';
  userId: string;
  role?: WorkspaceRole;
}

export interface RealtimeContextValue {
  connectionState: RealtimeConnectionState;
  lastError: string | null;
  joinWorkspace: (workspaceId: string, documentId?: string) => Promise<JoinWorkspaceAck>;
  leaveWorkspace: (workspaceId: string) => void;
  setPresenceStatus: (workspaceId: string, status: PresenceStatus) => void;
  getWorkspacePresence: (workspaceId: string) => PresenceUserDTO[];
  subscribeMemberChanged: (listener: (payload: MemberChangedEvent) => void) => () => void;
  subscribeWorkspaceUpdated: (listener: (payload: WorkspaceSummaryDTO) => void) => () => void;
  subscribeWorkspaceArchived: (listener: (workspaceId: string) => void) => () => void;
  emitCursorMove: (payload: {
    documentId: string;
    x: number;
    y: number;
    tool: string;
    isDrawing: boolean;
  }) => void;
  emitStrokePreview: (payload: StrokePreviewPayload) => void;
  emitTransformPreview: (payload: TransformPreviewPayload) => void;
  emitCanvasOps: (payload: CanvasOpsSocketPayload, timeoutMs?: number) => Promise<CanvasOpsAck>;
  subscribeCanvasOpsApplied: (listener: (payload: CanvasOpsAppliedPayload) => void) => () => void;
  subscribeCanvasSyncRequired: (listener: (payload: CanvasSyncRequiredPayload) => void) => () => void;
  subscribeCursorUpdate: (listener: (payload: CursorUpdatePayload) => void) => () => void;
  subscribeCursorRemove: (listener: (payload: CursorRemovePayload) => void) => () => void;
  subscribeStrokePreview: (
    listener: (payload: StrokePreviewBroadcastPayload) => void,
  ) => () => void;
  subscribeTransformPreview: (
    listener: (payload: TransformPreviewBroadcastPayload) => void,
  ) => () => void;
  subscribePreviewClear: (listener: (payload: PreviewClearPayload) => void) => () => void;
}

const DISCONNECTED_CONTEXT: RealtimeContextValue = {
  connectionState: 'disconnected',
  lastError: null,
  joinWorkspace: async () => ({ ok: false, error: 'NOT_CONNECTED' }),
  leaveWorkspace: () => {},
  setPresenceStatus: () => {},
  getWorkspacePresence: () => [],
  subscribeMemberChanged: () => () => {},
  subscribeWorkspaceUpdated: () => () => {},
  subscribeWorkspaceArchived: () => () => {},
  emitCursorMove: () => {},
  emitStrokePreview: () => {},
  emitTransformPreview: () => {},
  emitCanvasOps: async () => ({
    ok: false,
    error: 'NOT_CONNECTED',
    message: 'Realtime socket is not connected.',
    retryable: true,
  }),
  subscribeCanvasOpsApplied: () => () => {},
  subscribeCanvasSyncRequired: () => () => {},
  subscribeCursorUpdate: () => () => {},
  subscribeCursorRemove: () => () => {},
  subscribeStrokePreview: () => () => {},
  subscribeTransformPreview: () => () => {},
  subscribePreviewClear: () => () => {},
};

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

export interface RealtimeProviderProps {
  children: ReactNode;
  /** Defaults to disabling real socket connections under Vitest jsdom unless explicitly enabled. */
  enabled?: boolean;
}

export function RealtimeProvider({
  children,
  enabled = import.meta.env.MODE !== 'test',
}: RealtimeProviderProps) {
  const { isAuthenticated, isLoading, clearLocalUser } = useAuth();
  const [connectionState, setConnectionState] = useState<RealtimeConnectionState>(() =>
    enabled ? socketService.getState() : 'disconnected',
  );
  const [lastError, setLastError] = useState<string | null>(() =>
    enabled ? socketService.getLastError() : null,
  );
  const [presenceByWorkspace, setPresenceByWorkspace] = useState<Record<string, PresenceUserDTO[]>>(
    {},
  );
  const joinTokenRef = useRef<Map<string, number>>(new Map());

  const memberListenersRef = useRef(new Set<(payload: MemberChangedEvent) => void>());
  const updatedListenersRef = useRef(new Set<(payload: WorkspaceSummaryDTO) => void>());
  const archivedListenersRef = useRef(new Set<(workspaceId: string) => void>());
  const cursorUpdateListenersRef = useRef(new Set<(payload: CursorUpdatePayload) => void>());
  const cursorRemoveListenersRef = useRef(new Set<(payload: CursorRemovePayload) => void>());
  const strokePreviewListenersRef = useRef(
    new Set<(payload: StrokePreviewBroadcastPayload) => void>(),
  );
  const transformPreviewListenersRef = useRef(
    new Set<(payload: TransformPreviewBroadcastPayload) => void>(),
  );
  const previewClearListenersRef = useRef(new Set<(payload: PreviewClearPayload) => void>());
  const canvasOpsAppliedListenersRef = useRef(
    new Set<(payload: CanvasOpsAppliedPayload) => void>(),
  );
  const canvasSyncRequiredListenersRef = useRef(
    new Set<(payload: CanvasSyncRequiredPayload) => void>(),
  );

  useEffect(() => {
    if (!enabled) return;

    const unsubscribeState = socketService.subscribeState((next, error) => {
      setConnectionState(next);
      setLastError(error);
      if (next === 'disconnected' || next === 'auth_error') {
        joinTokenRef.current.clear();
        setPresenceByWorkspace({});
      }
    });

    const handlePresenceUpdate: ServerToClientEvents['presence:update'] = (payload) => {
      setPresenceByWorkspace((prev) => ({
        ...prev,
        [payload.workspaceId]: payload.onlineUsers,
      }));
    };

    const handleMemberChanged: ServerToClientEvents['workspace:member_changed'] = (payload) => {
      for (const listener of memberListenersRef.current) {
        listener(payload);
      }
    };

    socketService.setAuthInvalidatedHandler(() => {
      postTabSyncMessage({ type: 'SESSION_REVOKED' });
      setPresenceByWorkspace({});
      clearLocalUser('/login');
    });

    const handleWorkspaceUpdated: ServerToClientEvents['workspace:updated'] = (payload) => {
      for (const listener of updatedListenersRef.current) {
        listener(payload);
      }
      if (payload.isArchived) {
        postTabSyncMessage({ type: 'WORKSPACE_ARCHIVED', workspaceId: payload.id });
        for (const listener of archivedListenersRef.current) {
          listener(payload.id);
        }
      }
    };

    const handleCursorUpdate: ServerToClientEvents['cursor:update'] = (payload) => {
      for (const listener of cursorUpdateListenersRef.current) {
        listener(payload);
      }
    };

    const handleCursorRemove: ServerToClientEvents['cursor:remove'] = (payload) => {
      for (const listener of cursorRemoveListenersRef.current) {
        listener(payload);
      }
    };

    const handleStrokePreview: ServerToClientEvents['canvas:stroke_preview'] = (payload) => {
      for (const listener of strokePreviewListenersRef.current) {
        listener(payload);
      }
    };

    const handleTransformPreview: ServerToClientEvents['canvas:transform_preview'] = (payload) => {
      for (const listener of transformPreviewListenersRef.current) {
        listener(payload);
      }
    };

    const handlePreviewClear: ServerToClientEvents['canvas:preview_clear'] = (payload) => {
      for (const listener of previewClearListenersRef.current) {
        listener(payload);
      }
    };

    const handleCanvasOpsApplied: ServerToClientEvents['canvas:ops_applied'] = (payload) => {
      for (const listener of canvasOpsAppliedListenersRef.current) {
        listener(payload);
      }
    };

    const handleCanvasSyncRequired: ServerToClientEvents['canvas:sync_required'] = (payload) => {
      for (const listener of canvasSyncRequiredListenersRef.current) {
        listener(payload);
      }
    };

    socketService.on('presence:update', handlePresenceUpdate);
    socketService.on('workspace:member_changed', handleMemberChanged);
    socketService.on('workspace:updated', handleWorkspaceUpdated);
    socketService.on('cursor:update', handleCursorUpdate);
    socketService.on('cursor:remove', handleCursorRemove);
    socketService.on('canvas:stroke_preview', handleStrokePreview);
    socketService.on('canvas:transform_preview', handleTransformPreview);
    socketService.on('canvas:preview_clear', handlePreviewClear);
    socketService.on('canvas:ops_applied', handleCanvasOpsApplied);
    socketService.on('canvas:sync_required', handleCanvasSyncRequired);

    return () => {
      unsubscribeState();
      socketService.setAuthInvalidatedHandler(null);
      socketService.off('presence:update', handlePresenceUpdate);
      socketService.off('workspace:member_changed', handleMemberChanged);
      socketService.off('workspace:updated', handleWorkspaceUpdated);
      socketService.off('cursor:update', handleCursorUpdate);
      socketService.off('cursor:remove', handleCursorRemove);
      socketService.off('canvas:stroke_preview', handleStrokePreview);
      socketService.off('canvas:transform_preview', handleTransformPreview);
      socketService.off('canvas:preview_clear', handlePreviewClear);
      socketService.off('canvas:ops_applied', handleCanvasOpsApplied);
      socketService.off('canvas:sync_required', handleCanvasSyncRequired);
      socketService.disconnect();
    };
  }, [enabled, clearLocalUser]);

  useEffect(() => {
    if (!enabled) return;

    // Advisory BroadcastChannel: never trusts auth claims or canvas data from sibling tabs.
    const unsubTabSync = subscribeTabSyncMessages((msg) => {
      if (msg.type === 'LOGOUT' || msg.type === 'SESSION_REVOKED') {
        socketService.disconnect();
        setPresenceByWorkspace({});
        clearLocalUser('/login');
        return;
      }
      if (msg.type === 'WORKSPACE_ARCHIVED') {
        for (const listener of archivedListenersRef.current) {
          listener(msg.workspaceId);
        }
      }
    });

    return unsubTabSync;
  }, [enabled, clearLocalUser]);

  useEffect(() => {
    if (!enabled || isLoading) return;
    if (isAuthenticated) {
      socketService.connect();
      const onOnline = () => socketService.resumeIfNeeded();
      const onVisibility = () => {
        if (document.visibilityState === 'visible') {
          socketService.resumeIfNeeded();
        }
      };
      window.addEventListener('online', onOnline);
      document.addEventListener('visibilitychange', onVisibility);
      return () => {
        window.removeEventListener('online', onOnline);
        document.removeEventListener('visibilitychange', onVisibility);
      };
    }
    setPresenceByWorkspace({});
    socketService.disconnect();
    return undefined;
  }, [enabled, isAuthenticated, isLoading]);

  const joinWorkspace = useCallback(
    async (workspaceId: string, documentId?: string): Promise<JoinWorkspaceAck> => {
      if (!enabled) return { ok: false, error: 'NOT_CONNECTED' };
      const token = (joinTokenRef.current.get(workspaceId) ?? 0) + 1;
      joinTokenRef.current.set(workspaceId, token);

      const res = await socketService.joinWorkspace(workspaceId, documentId);
      // Only apply ack presence if this join is still the latest active attempt for this workspace.
      if (res.ok && res.onlineUsers && joinTokenRef.current.get(workspaceId) === token) {
        setPresenceByWorkspace((prev) => ({
          ...prev,
          [workspaceId]: res.onlineUsers!,
        }));
      }
      return res;
    },
    [enabled],
  );

  const leaveWorkspace = useCallback(
    (workspaceId: string) => {
      if (!enabled) return;
      const nextToken = (joinTokenRef.current.get(workspaceId) ?? 0) + 1;
      joinTokenRef.current.set(workspaceId, nextToken);
      socketService.leaveWorkspace(workspaceId);
      setPresenceByWorkspace((prev) => {
        if (!(workspaceId in prev)) return prev;
        const next = { ...prev };
        delete next[workspaceId];
        return next;
      });
    },
    [enabled],
  );

  const setPresenceStatus = useCallback(
    (workspaceId: string, status: PresenceStatus) => {
      if (!enabled) return;
      socketService.setPresenceStatus(workspaceId, status);
    },
    [enabled],
  );

  const getWorkspacePresence = useCallback(
    (workspaceId: string): PresenceUserDTO[] => presenceByWorkspace[workspaceId] ?? [],
    [presenceByWorkspace],
  );

  const subscribeMemberChanged = useCallback(
    (listener: (payload: MemberChangedEvent) => void) => {
      memberListenersRef.current.add(listener);
      return () => {
        memberListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribeWorkspaceUpdated = useCallback(
    (listener: (payload: WorkspaceSummaryDTO) => void) => {
      updatedListenersRef.current.add(listener);
      return () => {
        updatedListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribeWorkspaceArchived = useCallback((listener: (workspaceId: string) => void) => {
    archivedListenersRef.current.add(listener);
    return () => {
      archivedListenersRef.current.delete(listener);
    };
  }, []);

  const emitCursorMove = useCallback(
    (payload: {
      documentId: string;
      x: number;
      y: number;
      tool: string;
      isDrawing: boolean;
    }) => {
      if (!enabled) return;
      socketService.emitCursorMove(payload);
    },
    [enabled],
  );

  const emitStrokePreview = useCallback(
    (payload: StrokePreviewPayload) => {
      if (!enabled) return;
      socketService.emitStrokePreview(payload);
    },
    [enabled],
  );

  const emitTransformPreview = useCallback(
    (payload: TransformPreviewPayload) => {
      if (!enabled) return;
      socketService.emitTransformPreview(payload);
    },
    [enabled],
  );

  const emitCanvasOps = useCallback(
    (payload: CanvasOpsSocketPayload, timeoutMs?: number): Promise<CanvasOpsAck> => {
      if (!enabled) {
        return Promise.resolve({
          ok: false,
          error: 'NOT_CONNECTED',
          message: 'Realtime socket is not connected.',
          retryable: true,
        });
      }
      return socketService.emitCanvasOps(payload, timeoutMs);
    },
    [enabled],
  );

  const subscribeCanvasOpsApplied = useCallback(
    (listener: (payload: CanvasOpsAppliedPayload) => void) => {
      canvasOpsAppliedListenersRef.current.add(listener);
      return () => {
        canvasOpsAppliedListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribeCanvasSyncRequired = useCallback(
    (listener: (payload: CanvasSyncRequiredPayload) => void) => {
      canvasSyncRequiredListenersRef.current.add(listener);
      return () => {
        canvasSyncRequiredListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribeCursorUpdate = useCallback(
    (listener: (payload: CursorUpdatePayload) => void) => {
      cursorUpdateListenersRef.current.add(listener);
      return () => {
        cursorUpdateListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribeCursorRemove = useCallback(
    (listener: (payload: CursorRemovePayload) => void) => {
      cursorRemoveListenersRef.current.add(listener);
      return () => {
        cursorRemoveListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribeStrokePreview = useCallback(
    (listener: (payload: StrokePreviewBroadcastPayload) => void) => {
      strokePreviewListenersRef.current.add(listener);
      return () => {
        strokePreviewListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribeTransformPreview = useCallback(
    (listener: (payload: TransformPreviewBroadcastPayload) => void) => {
      transformPreviewListenersRef.current.add(listener);
      return () => {
        transformPreviewListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribePreviewClear = useCallback(
    (listener: (payload: PreviewClearPayload) => void) => {
      previewClearListenersRef.current.add(listener);
      return () => {
        previewClearListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const value = useMemo<RealtimeContextValue>(
    () => ({
      connectionState,
      lastError,
      joinWorkspace,
      leaveWorkspace,
      setPresenceStatus,
      getWorkspacePresence,
      subscribeMemberChanged,
      subscribeWorkspaceUpdated,
      subscribeWorkspaceArchived,
      emitCursorMove,
      emitStrokePreview,
      emitTransformPreview,
      emitCanvasOps,
      subscribeCanvasOpsApplied,
      subscribeCanvasSyncRequired,
      subscribeCursorUpdate,
      subscribeCursorRemove,
      subscribeStrokePreview,
      subscribeTransformPreview,
      subscribePreviewClear,
    }),
    [
      connectionState,
      lastError,
      joinWorkspace,
      leaveWorkspace,
      setPresenceStatus,
      getWorkspacePresence,
      subscribeMemberChanged,
      subscribeWorkspaceUpdated,
      subscribeWorkspaceArchived,
      emitCursorMove,
      emitStrokePreview,
      emitTransformPreview,
      emitCanvasOps,
      subscribeCanvasOpsApplied,
      subscribeCanvasSyncRequired,
      subscribeCursorUpdate,
      subscribeCursorRemove,
      subscribeStrokePreview,
      subscribeTransformPreview,
      subscribePreviewClear,
    ],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeContextValue {
  return useContext(RealtimeContext) ?? DISCONNECTED_CONTEXT;
}
