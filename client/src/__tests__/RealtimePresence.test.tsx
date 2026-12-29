import { act, render, screen, waitFor } from '@testing-library/react';
import type { PresenceUserDTO, UserDTO } from '@synclayer/shared';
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
});
