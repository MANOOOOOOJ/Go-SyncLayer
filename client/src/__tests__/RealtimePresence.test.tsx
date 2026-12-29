import { act, render, screen, waitFor } from '@testing-library/react';
import type { JoinWorkspaceAck, PresenceUserDTO, UserDTO } from '@synclayer/shared';
import { StrictMode, useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LivePresenceBadge } from '../components/whiteboard/LivePresenceBadge';
import { AuthProvider } from '../context/AuthContext';
import { RealtimeProvider, useRealtime } from '../context/RealtimeContext';
import * as authService from '../services/authService';
import { socketService, type RealtimeConnectionState } from '../services/socketService';

const USER: UserDTO = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'alice@example.com',
  name: 'Alice Builder',
  avatarUrl: null,
  bio: null,
  jobTitle: null,
  planTier: 'FREE',
  createdAt: new Date().toISOString(),
};

const WS_ID = '22222222-2222-4222-8222-222222222222';
const DOC_ID = '33333333-3333-4333-8333-333333333333';

function RealtimeProbe() {
  const rt = useRealtime();
  const users = rt.getWorkspacePresence(WS_ID);
  return (
    <div>
      <span data-testid="rt-state">{rt.connectionState}</span>
      <span data-testid="rt-count">{users.length}</span>
      <LivePresenceBadge connectionState={rt.connectionState} onlineUsers={users} />
    </div>
  );
}

describe('Phase 7A client RealtimeContext & LivePresenceBadge', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('never connects while unauthenticated and never renders fake online status', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockRejectedValue(new Error('401'));
    const connectSpy = vi.spyOn(socketService, 'connect').mockImplementation(() => {});
    const disconnectSpy = vi.spyOn(socketService, 'disconnect').mockImplementation(() => {});

    render(
      <AuthProvider>
        <RealtimeProvider enabled>
          <RealtimeProbe />
        </RealtimeProvider>
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(disconnectSpy).toHaveBeenCalled();
    });
    expect(connectSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('rt-state')).toHaveTextContent('disconnected');
    expect(screen.queryByRole('group', { name: /online/i })).not.toBeInTheDocument();
  });

  it('connects after auth, shows server presence, and clears/disconnects on auth invalidation', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(USER);
    let stateListener: ((state: RealtimeConnectionState, err: string | null) => void) | null = null;
    let presenceHandler:
      | ((payload: { workspaceId: string; onlineUsers: PresenceUserDTO[] }) => void)
      | null = null;
    let authInvalidatedHandler: ((code: string) => void) | null = null;

    vi.spyOn(socketService, 'subscribeState').mockImplementation((listener) => {
      stateListener = listener;
      listener('disconnected', null);
      return () => {
        stateListener = null;
      };
    });
    vi.spyOn(socketService, 'setAuthInvalidatedHandler').mockImplementation((handler) => {
      authInvalidatedHandler = handler;
    });
    vi.spyOn(socketService, 'on').mockImplementation((event, handler) => {
      if (event === 'presence:update') {
        presenceHandler = handler as typeof presenceHandler;
      }
    });
    vi.spyOn(socketService, 'off').mockImplementation(() => {});
    const connectSpy = vi.spyOn(socketService, 'connect').mockImplementation(() => {
      stateListener?.('connected', null);
    });
    const disconnectSpy = vi.spyOn(socketService, 'disconnect').mockImplementation(() => {
      stateListener?.('disconnected', null);
    });

    render(
      <AuthProvider>
        <RealtimeProvider enabled>
          <RealtimeProbe />
        </RealtimeProvider>
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(connectSpy).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('rt-state')).toHaveTextContent('connected');

    act(() => {
      presenceHandler?.({
        workspaceId: WS_ID,
        onlineUsers: [
          {
            userId: USER.id,
            name: USER.name,
            avatarUrl: null,
            color: '#8B5CF6',
            role: 'OWNER',
            status: 'EDITING',
            connectionCount: 2,
            activeDocumentIds: [DOC_ID],
            lastActiveAt: new Date().toISOString(),
          },
        ],
      });
    });

    expect(screen.getByTestId('rt-count')).toHaveTextContent('1');
    expect(screen.getByRole('group', { name: '1 online' })).toHaveAttribute(
      'title',
      'Alice Builder (OWNER, editing · 2 tabs)',
    );

    // Server revokes session -> clears presence and disconnects cleanly
    act(() => {
      authInvalidatedHandler?.('SESSION_REVOKED');
    });

    await waitFor(() => {
      expect(screen.getByTestId('rt-count')).toHaveTextContent('0');
      expect(disconnectSpy).toHaveBeenCalled();
    });
    expect(screen.queryByRole('group', { name: /online/i })).not.toBeInTheDocument();
  });

  it('renders honest connecting/reconnecting states and hides badge when offline or empty', () => {
    const { rerender } = render(
      <LivePresenceBadge connectionState="disconnected" onlineUsers={[]} />,
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    rerender(<LivePresenceBadge connectionState="connecting" onlineUsers={[]} />);
    expect(screen.getByRole('status', { name: 'Connecting presence' })).toBeInTheDocument();

    rerender(<LivePresenceBadge connectionState="reconnecting" onlineUsers={[]} />);
    expect(screen.getByRole('status', { name: 'Reconnecting presence' })).toBeInTheDocument();

    rerender(<LivePresenceBadge connectionState="auth_error" onlineUsers={[]} />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    rerender(<LivePresenceBadge connectionState="connected" onlineUsers={[]} />);
    expect(screen.queryByRole('group', { name: /online/i })).not.toBeInTheDocument();
  });

  it('defers dynamic socket.io-client import until authenticated connect and deduplicates init', async () => {
    vi.resetModules();
    const fakeSocket = {
      connected: false,
      on: vi.fn(),
      off: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
      emit: vi.fn(),
      io: { on: vi.fn() },
    };
    const ioFactory = vi.fn(() => fakeSocket);
    vi.doMock('socket.io-client', () => ({ io: ioFactory }));

    const { socketService: freshService } = await import('../services/socketService');
    const handler = vi.fn();
    freshService.on('presence:update', handler);
    freshService.disconnect();

    // Registering listeners and calling disconnect while signed out must NEVER load/init socket.io-client
    expect(ioFactory).not.toHaveBeenCalled();

    // Two rapid concurrent connect() calls must initialize only ONE socket instance
    freshService.connect();
    freshService.connect();
    await waitFor(() => {
      expect(ioFactory).toHaveBeenCalledTimes(1);
    });
    expect(fakeSocket.on).toHaveBeenCalledWith('presence:update', handler);
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1);

    freshService.off('presence:update', handler);
    expect(fakeSocket.off).toHaveBeenCalledWith('presence:update', handler);
    freshService.disconnect();
    vi.doUnmock('socket.io-client');
  });

  it('handles dynamic socket.io-client import failure gracefully without throwing', async () => {
    vi.resetModules();
    vi.doMock('socket.io-client', () => ({
      get io(): never {
        throw new Error('Chunk load failed');
      },
    }));

    const { socketService: freshService } = await import('../services/socketService');
    freshService.connect();
    await waitFor(() => {
      expect(freshService.getState()).toBe('error');
    });
    expect(freshService.getLastError()).toContain('Chunk load failed');
    freshService.disconnect();
    vi.doUnmock('socket.io-client');
  });

  it('hydrates LivePresenceBadge reliably across StrictMode remounts, late mounts, reconnects, and stale join acks without duplicate listeners', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(USER);

    const presenceHandlers = new Set<
      (payload: { workspaceId: string; onlineUsers: PresenceUserDTO[] }) => void
    >();
    const stateListeners = new Set<(state: RealtimeConnectionState, err: string | null) => void>();
    let currentState: RealtimeConnectionState = 'disconnected';
    const pendingJoins: Array<(ack: JoinWorkspaceAck) => void> = [];

    const setFakeState = (next: RealtimeConnectionState) => {
      currentState = next;
      for (const l of stateListeners) l(next, null);
    };

    const userPresence: PresenceUserDTO = {
      userId: USER.id,
      name: USER.name,
      avatarUrl: null,
      color: '#8B5CF6',
      role: 'OWNER',
      status: 'EDITING',
      connectionCount: 1,
      activeDocumentIds: [DOC_ID],
      lastActiveAt: new Date().toISOString(),
    };

    vi.spyOn(socketService, 'getState').mockImplementation(() => currentState);
    vi.spyOn(socketService, 'getLastError').mockReturnValue(null);
    vi.spyOn(socketService, 'subscribeState').mockImplementation((listener) => {
      stateListeners.add(listener);
      listener(currentState, null);
      return () => {
        stateListeners.delete(listener);
      };
    });
    vi.spyOn(socketService, 'setAuthInvalidatedHandler').mockImplementation(() => {});
    vi.spyOn(socketService, 'on').mockImplementation((event, handler) => {
      if (event === 'presence:update') {
        presenceHandlers.add(handler as (payload: { workspaceId: string; onlineUsers: PresenceUserDTO[] }) => void);
      }
    });
    vi.spyOn(socketService, 'off').mockImplementation((event, handler) => {
      if (event === 'presence:update') {
        presenceHandlers.delete(handler as (payload: { workspaceId: string; onlineUsers: PresenceUserDTO[] }) => void);
      }
    });
    vi.spyOn(socketService, 'connect').mockImplementation(() => {
      setFakeState('connected');
    });
    vi.spyOn(socketService, 'disconnect').mockImplementation(() => {
      setFakeState('disconnected');
    });
    const joinSpy = vi.spyOn(socketService, 'joinWorkspace').mockImplementation(
      () =>
        new Promise<JoinWorkspaceAck>((resolve) => {
          pendingJoins.push(resolve);
        }),
    );
    const leaveSpy = vi.spyOn(socketService, 'leaveWorkspace').mockImplementation(() => {});

    function BoardPresenceProbe() {
      const rt = useRealtime();
      const users = rt.getWorkspacePresence(WS_ID);
      useEffect(() => {
        if (rt.connectionState !== 'connected') return;
        void rt.joinWorkspace(WS_ID, DOC_ID);
        return () => {
          rt.leaveWorkspace(WS_ID);
        };
      }, [rt.connectionState, rt.joinWorkspace, rt.leaveWorkspace]);
      return <LivePresenceBadge connectionState={rt.connectionState} onlineUsers={users} />;
    }

    const { rerender } = render(
      <StrictMode>
        <AuthProvider>
          <RealtimeProvider enabled>
            <BoardPresenceProbe />
          </RealtimeProvider>
        </AuthProvider>
      </StrictMode>,
    );

    // Wait for StrictMode mount/cleanup/remount to stabilize connected with zero duplicate listeners
    await waitFor(() => {
      expect(joinSpy).toHaveBeenCalled();
    });
    expect(presenceHandlers.size).toBe(1);

    // Stale join ack #1 resolves AFTER StrictMode leave -> must NOT hydrate ghost state alone
    const firstAck = pendingJoins[0]!;
    const latestAck = pendingJoins[pendingJoins.length - 1]!;
    if (pendingJoins.length > 1) {
      act(() => {
        firstAck({ ok: true, onlineUsers: [{ ...userPresence, name: 'Stale Ghost' }] });
      });
      expect(screen.queryByTitle(/Stale Ghost/)).not.toBeInTheDocument();
    }

    // Active latest join ack populates initial presence reliably without waiting for presence:update
    act(() => {
      latestAck({ ok: true, onlineUsers: [userPresence] });
    });
    await waitFor(() => {
      expect(screen.getByRole('group', { name: '1 online' })).toHaveAttribute(
        'title',
        'Alice Builder (OWNER, editing)',
      );
    });

    // Late-mounting sibling consumer sees already-connected state and hydrated presence immediately
    function LateBadge() {
      const rt = useRealtime();
      return (
        <div data-testid="late-badge">
          <LivePresenceBadge
            connectionState={rt.connectionState}
            onlineUsers={rt.getWorkspacePresence(WS_ID)}
          />
        </div>
      );
    }
    rerender(
      <StrictMode>
        <AuthProvider>
          <RealtimeProvider enabled>
            <BoardPresenceProbe />
            <LateBadge />
          </RealtimeProvider>
        </AuthProvider>
      </StrictMode>,
    );
    expect(screen.getByTestId('late-badge')).toHaveTextContent('AB1');

    // Reconnect triggers workspace rejoin and repopulates badge cleanly
    const joinsBeforeReconnect = joinSpy.mock.calls.length;
    act(() => {
      setFakeState('reconnecting');
    });
    act(() => {
      setFakeState('connected');
    });
    await waitFor(() => {
      expect(joinSpy.mock.calls.length).toBeGreaterThan(joinsBeforeReconnect);
    });
    const reconnectAck = pendingJoins[pendingJoins.length - 1]!;
    act(() => {
      reconnectAck({
        ok: true,
        onlineUsers: [{ ...userPresence, connectionCount: 2 }],
      });
    });
    await waitFor(() => {
      expect(screen.getAllByRole('group', { name: '1 online' })[0]).toHaveAttribute(
        'title',
        'Alice Builder (OWNER, editing · 2 tabs)',
      );
    });
    expect(leaveSpy).toHaveBeenCalled();
    expect(presenceHandlers.size).toBe(1);
  });
});
