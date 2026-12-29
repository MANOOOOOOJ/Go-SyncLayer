import { describe, expect, it } from 'vitest';
import { COLLABORATOR_CURSOR_COLORS } from '@synclayer/shared';
import { PresenceManager, pickPresenceColor } from '../socket/presenceManager.js';
import {
  SocketRateLimiter,
  checkSocketOrigin,
  parseCookieHeader,
} from '../socket/socketAuth.js';

describe('Phase 7A socket auth utilities & PresenceManager (unit)', () => {
  it('parses Cookie headers safely without crashing on malformed percent-encoding', () => {
    expect(parseCookieHeader(undefined)).toEqual({});
    expect(parseCookieHeader('sl_access=abc.def.ghi; theme=pastel')).toEqual({
      sl_access: 'abc.def.ghi',
      theme: 'pastel',
    });
    // First value wins (matching browser / RFC 6265 precedence)
    expect(parseCookieHeader('sl_access=first; sl_access=second')).toEqual({
      sl_access: 'first',
    });
    // Quoted values and malformed escapes do not throw
    expect(parseCookieHeader('sl_access="quoted%20val"; bad=%E0%A4%A')).toEqual({
      sl_access: 'quoted val',
    });
  });

  it('validates Socket.IO Origin and Referer headers against the allowlist', () => {
    const allowed = ['http://localhost:5173', 'https://app.synclayer.test'];

    expect(checkSocketOrigin({ origin: 'http://localhost:5173' }, allowed)).toEqual({
      allowed: true,
    });
    expect(checkSocketOrigin({ origin: 'https://evil.example' }, allowed).allowed).toBe(false);
    expect(
      checkSocketOrigin({ referer: 'https://app.synclayer.test/workspaces/1' }, allowed).allowed,
    ).toBe(true);
    expect(
      checkSocketOrigin({ referer: 'https://evil.example/workspaces/1' }, allowed).allowed,
    ).toBe(false);
    expect(checkSocketOrigin({ referer: 'not-a-url' }, allowed).allowed).toBe(false);
    // Non-browser / server-to-server clients may omit Origin and Referer
    expect(checkSocketOrigin({}, allowed)).toEqual({ allowed: true });
  });

  it('enforces sliding-window rate limits per key', () => {
    const limiter = new SocketRateLimiter(2, 1000);
    expect(limiter.consume('user-1', 0)).toBe(true);
    expect(limiter.consume('user-1', 200)).toBe(true);
    expect(limiter.consume('user-1', 400)).toBe(false);
    // Different key has independent budget
    expect(limiter.consume('user-2', 400)).toBe(true);
    // Window expires cleanly
    expect(limiter.consume('user-1', 1001)).toBe(true);
  });

  it('tracks multi-tab presence, aggregates EDITING/VIEWING & docs, and cleans up empty maps', () => {
    const pm = new PresenceManager();
    const ws = '11111111-1111-4111-8111-111111111111';
    const user = '22222222-2222-4222-8222-222222222222';
    const docA = '33333333-3333-4333-8333-333333333333';
    const docB = '44444444-4444-4444-8444-444444444444';

    expect(COLLABORATOR_CURSOR_COLORS).toContain(pickPresenceColor(user));
    expect(pickPresenceColor(user)).toBe(pickPresenceColor(user));

    pm.join({
      workspaceId: ws,
      socketId: 'sock-1',
      userId: user,
      name: 'Alice',
      avatarUrl: null,
      role: 'EDITOR',
      canWrite: true,
      isArchived: false,
      documentId: docA,
      status: 'VIEWING',
    });
    const afterTab2 = pm.join({
      workspaceId: ws,
      socketId: 'sock-2',
      userId: user,
      name: 'Alice',
      avatarUrl: null,
      role: 'EDITOR',
      canWrite: true,
      isArchived: false,
      documentId: docB,
      status: 'EDITING',
    });

    expect(afterTab2).toHaveLength(1);
    expect(afterTab2[0]).toMatchObject({
      userId: user,
      name: 'Alice',
      role: 'EDITOR',
      status: 'EDITING',
      connectionCount: 2,
      activeDocumentIds: [docA, docB],
    });

    // Closing tab 2 drops back to tab 1 (still online, VIEWING on docA)
    const afterLeave2 = pm.leave(ws, 'sock-2');
    expect(afterLeave2?.onlineUsers).toHaveLength(1);
    expect(afterLeave2?.onlineUsers[0]).toMatchObject({
      connectionCount: 1,
      status: 'VIEWING',
      activeDocumentIds: [docA],
    });

    // Closing last tab removes user and empty workspace entry
    const afterLeave1 = pm.leaveAll('sock-1');
    expect(afterLeave1).toHaveLength(1);
    expect(afterLeave1[0]!.onlineUsers).toHaveLength(0);
    expect(pm.getActiveWorkspaceCount()).toBe(0);
    expect(pm.getSocketWorkspaceCount('sock-1')).toBe(0);
  });

  it('coerces VIEWER, GUEST, and archived workspaces to VIEWING and handles downgrade/archive/evict', () => {
    const pm = new PresenceManager();
    const ws = '11111111-1111-4111-8111-111111111111';
    const editor = '22222222-2222-4222-8222-222222222222';
    const viewer = '33333333-3333-4333-8333-333333333333';
    const guest = '44444444-4444-4444-8444-444444444444';

    pm.join({
      workspaceId: ws,
      socketId: 's-ed',
      userId: editor,
      name: 'Editor',
      avatarUrl: null,
      role: 'EDITOR',
      canWrite: true,
      isArchived: false,
      status: 'EDITING',
    });
    pm.join({
      workspaceId: ws,
      socketId: 's-vw',
      userId: viewer,
      name: 'Viewer',
      avatarUrl: null,
      role: 'VIEWER',
      canWrite: false,
      isArchived: false,
      status: 'EDITING', // attempted spoof
    });
    pm.join({
      workspaceId: ws,
      socketId: 's-gu',
      userId: guest,
      name: 'Guest',
      avatarUrl: null,
      role: 'GUEST',
      canWrite: false,
      isArchived: false,
      status: 'EDITING', // attempted spoof
    });

    const initial = pm.getWorkspaceUsers(ws);
    expect(initial.find((u) => u.userId === editor)?.status).toBe('EDITING');
    expect(initial.find((u) => u.userId === viewer)?.status).toBe('VIEWING');
    expect(initial.find((u) => u.userId === guest)?.status).toBe('VIEWING');

    // Viewer cannot escalate to EDITING
    const escalated = pm.setStatus(ws, 's-vw', viewer, 'EDITING');
    expect(escalated?.appliedStatus).toBe('VIEWING');

    // Downgrading editor forces VIEWING
    const downgraded = pm.updateRole(ws, editor, 'VIEWER', false);
    expect(downgraded?.find((u) => u.userId === editor)).toMatchObject({
      role: 'VIEWER',
      status: 'VIEWING',
    });

    // Archiving evicts guests and keeps members strictly read-only
    const archived = pm.applyWorkspaceArchived(ws);
    expect(archived.evictedSocketIds).toEqual(['s-gu']);
    expect(archived.onlineUsers.map((u) => u.userId).sort()).toEqual([editor, viewer].sort());
    expect(archived.onlineUsers.every((u) => u.status === 'VIEWING')).toBe(true);

    // Clear workspace removes everything cleanly
    const remaining = pm.clearWorkspace(ws);
    expect(remaining.sort()).toEqual(['s-ed', 's-vw']);
    expect(pm.getActiveWorkspaceCount()).toBe(0);
    expect(pm.getSocketAccess(ws, 's-ed')).toBeNull();
  });

  it('exposes authoritative getSocketAccess metadata and updates it live on role/archive changes', () => {
    const pm = new PresenceManager();
    const ws = '11111111-1111-4111-8111-111111111111';
    const doc = '55555555-5555-4555-8555-555555555555';
    const user = '22222222-2222-4222-8222-222222222222';

    pm.join({
      workspaceId: ws,
      socketId: 's-1',
      userId: user,
      name: 'Dana',
      avatarUrl: null,
      role: 'EDITOR',
      canWrite: true,
      isArchived: false,
      documentId: doc,
      status: 'EDITING',
    });

    expect(pm.getSocketAccess(ws, 's-1')).toMatchObject({
      userId: user,
      name: 'Dana',
      role: 'EDITOR',
      canWrite: true,
      isArchived: false,
      documentId: doc,
    });

    pm.updateRole(ws, user, 'VIEWER', false);
    expect(pm.getSocketAccess(ws, 's-1')?.canWrite).toBe(false);
    expect(pm.getSocketAccess(ws, 's-1')?.role).toBe('VIEWER');

    pm.leave(ws, 's-1');
    expect(pm.getSocketAccess(ws, 's-1')).toBeNull();
  });
});
