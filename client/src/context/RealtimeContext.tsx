import type {
  JoinWorkspaceAck,
  PresenceStatus,
  PresenceUserDTO,
  ServerToClientEvents,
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
  const [connectionState, setConnectionState] = useState<RealtimeConnectionState>('disconnected');
  const [lastError, setLastError] = useState<string | null>(null);
  const [presenceByWorkspace, setPresenceByWorkspace] = useState<Record<string, PresenceUserDTO[]>>(
    {},
  );

  const memberListenersRef = useRef(new Set<(payload: MemberChangedEvent) => void>());
  const updatedListenersRef = useRef(new Set<(payload: WorkspaceSummaryDTO) => void>());

  useEffect(() => {
    if (!enabled) return;

    const unsubscribeState = socketService.subscribeState((next, error) => {
      setConnectionState(next);
      setLastError(error);
      if (next === 'disconnected' || next === 'auth_error') {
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

    const handleWorkspaceUpdated: ServerToClientEvents['workspace:updated'] = (payload) => {
      for (const listener of updatedListenersRef.current) {
        listener(payload);
      }
    };

    socketService.setAuthInvalidatedHandler(() => {
      setPresenceByWorkspace({});
      clearLocalUser('/login');
    });

    socketService.on('presence:update', handlePresenceUpdate);
    socketService.on('workspace:member_changed', handleMemberChanged);
    socketService.on('workspace:updated', handleWorkspaceUpdated);

    return () => {
      unsubscribeState();
      socketService.setAuthInvalidatedHandler(null);
      socketService.off('presence:update', handlePresenceUpdate);
      socketService.off('workspace:member_changed', handleMemberChanged);
      socketService.off('workspace:updated', handleWorkspaceUpdated);
      socketService.disconnect();
    };
  }, [enabled, clearLocalUser]);

  useEffect(() => {
    if (!enabled || isLoading) return;
    if (isAuthenticated) {
      socketService.connect();
    } else {
      setPresenceByWorkspace({});
      socketService.disconnect();
    }
  }, [enabled, isAuthenticated, isLoading]);

  const joinWorkspace = useCallback(
    async (workspaceId: string, documentId?: string): Promise<JoinWorkspaceAck> => {
      if (!enabled) return { ok: false, error: 'NOT_CONNECTED' };
      const res = await socketService.joinWorkspace(workspaceId, documentId);
      if (res.ok && res.onlineUsers) {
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
    ],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeContextValue {
  return useContext(RealtimeContext) ?? DISCONNECTED_CONTEXT;
}
