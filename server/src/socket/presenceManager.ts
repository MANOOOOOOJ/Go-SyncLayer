import {
  COLLABORATOR_CURSOR_COLORS,
  type PresenceStatus,
  type PresenceUserDTO,
  type WorkspaceRole,
} from '@synclayer/shared';

interface ConnectionEntry {
  documentId: string | null;
  status: PresenceStatus;
  lastActiveAt: string;
}

interface UserPresenceState {
  userId: string;
  name: string;
  avatarUrl: string | null;
  color: string;
  role: WorkspaceRole | 'GUEST';
  canWrite: boolean;
  isArchived: boolean;
  connections: Map<string, ConnectionEntry>;
}

export interface JoinPresenceInput {
  workspaceId: string;
  socketId: string;
  userId: string;
  name: string;
  avatarUrl: string | null;
  role: WorkspaceRole | 'GUEST';
  canWrite: boolean;
  isArchived: boolean;
  documentId?: string | null;
  status?: PresenceStatus;
}

export interface LeavePresenceResult {
  workspaceId: string;
  userId: string;
  documentId: string | null;
  onlineUsers: PresenceUserDTO[];
}

export function pickPresenceColor(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
  }
  return COLLABORATOR_CURSOR_COLORS[hash % COLLABORATOR_CURSOR_COLORS.length]!;
}

/**
 * Pure in-memory multi-tab presence tracker (single-instance; zero DB persistence).
 * Identity, role, color, connectionCount, and EDITING eligibility are strictly server-controlled.
 */
export class PresenceManager {
  private readonly workspaces = new Map<string, Map<string, UserPresenceState>>();
  private readonly socketToWorkspaces = new Map<string, Map<string, string>>(); // socketId -> Map<workspaceId, userId>

  private coerceStatus(
    requested: PresenceStatus | undefined,
    canWrite: boolean,
    isArchived: boolean,
  ): PresenceStatus {
    if (!canWrite || isArchived) return 'VIEWING';
    return requested === 'EDITING' ? 'EDITING' : 'VIEWING';
  }

  private toDTO(state: UserPresenceState): PresenceUserDTO {
    let status: PresenceStatus = 'VIEWING';
    let lastActiveAt = '';
    const docIds = new Set<string>();

    for (const entry of state.connections.values()) {
      if (state.canWrite && !state.isArchived && entry.status === 'EDITING') {
        status = 'EDITING';
      }
      if (entry.documentId) {
        docIds.add(entry.documentId);
      }
      if (!lastActiveAt || entry.lastActiveAt > lastActiveAt) {
        lastActiveAt = entry.lastActiveAt;
      }
    }

    return {
      userId: state.userId,
      name: state.name,
      avatarUrl: state.avatarUrl,
      color: state.color,
      role: state.role,
      status,
      connectionCount: state.connections.size,
      activeDocumentIds: Array.from(docIds).sort(),
      lastActiveAt: lastActiveAt || new Date().toISOString(),
    };
  }

  join(input: JoinPresenceInput): PresenceUserDTO[] {
    let users = this.workspaces.get(input.workspaceId);
    if (!users) {
      users = new Map();
      this.workspaces.set(input.workspaceId, users);
    }

    let userState = users.get(input.userId);
    if (!userState) {
      userState = {
        userId: input.userId,
        name: input.name,
        avatarUrl: input.avatarUrl,
        color: pickPresenceColor(input.userId),
        role: input.role,
        canWrite: input.canWrite,
        isArchived: input.isArchived,
        connections: new Map(),
      };
      users.set(input.userId, userState);
    } else {
      // Refresh authoritative server metadata on every verified join.
      userState.name = input.name;
      userState.avatarUrl = input.avatarUrl;
      userState.role = input.role;
      userState.canWrite = input.canWrite;
      userState.isArchived = input.isArchived;
    }

    const effectiveStatus = this.coerceStatus(input.status, input.canWrite, input.isArchived);
    userState.connections.set(input.socketId, {
      documentId: input.documentId ?? null,
      status: effectiveStatus,
      lastActiveAt: new Date().toISOString(),
    });

    let socketsMap = this.socketToWorkspaces.get(input.socketId);
    if (!socketsMap) {
      socketsMap = new Map();
      this.socketToWorkspaces.set(input.socketId, socketsMap);
    }
    socketsMap.set(input.workspaceId, input.userId);

    return this.getWorkspaceUsers(input.workspaceId);
  }

  setStatus(
    workspaceId: string,
    socketId: string,
    userId: string,
    requestedStatus: PresenceStatus,
  ): { appliedStatus: PresenceStatus; onlineUsers: PresenceUserDTO[] } | null {
    const users = this.workspaces.get(workspaceId);
    const state = users?.get(userId);
    const entry = state?.connections.get(socketId);
    if (!state || !entry) return null;

    const appliedStatus = this.coerceStatus(requestedStatus, state.canWrite, state.isArchived);
    entry.status = appliedStatus;
    entry.lastActiveAt = new Date().toISOString();

    return {
      appliedStatus,
      onlineUsers: this.getWorkspaceUsers(workspaceId),
    };
  }

  leave(workspaceId: string, socketId: string): LeavePresenceResult | null {
    const socketsMap = this.socketToWorkspaces.get(socketId);
    const userId = socketsMap?.get(workspaceId);
    if (!socketsMap || !userId) return null;

    socketsMap.delete(workspaceId);
    if (socketsMap.size === 0) {
      this.socketToWorkspaces.delete(socketId);
    }

    const users = this.workspaces.get(workspaceId);
    const state = users?.get(userId);
    if (!users || !state) {
      return { workspaceId, userId, documentId: null, onlineUsers: [] };
    }

    const removed = state.connections.get(socketId);
    state.connections.delete(socketId);

    if (state.connections.size === 0) {
      users.delete(userId);
    }
    if (users.size === 0) {
      this.workspaces.delete(workspaceId);
    }

    return {
      workspaceId,
      userId,
      documentId: removed?.documentId ?? null,
      onlineUsers: this.getWorkspaceUsers(workspaceId),
    };
  }

  leaveAll(socketId: string): LeavePresenceResult[] {
    const socketsMap = this.socketToWorkspaces.get(socketId);
    if (!socketsMap) return [];
    const workspaceIds = Array.from(socketsMap.keys());
    const results: LeavePresenceResult[] = [];
    for (const workspaceId of workspaceIds) {
      const result = this.leave(workspaceId, socketId);
      if (result) results.push(result);
    }
    return results;
  }

  updateRole(
    workspaceId: string,
    userId: string,
    role: WorkspaceRole,
    canWrite: boolean,
  ): PresenceUserDTO[] | null {
    const state = this.workspaces.get(workspaceId)?.get(userId);
    if (!state) return null;

    state.role = role;
    state.canWrite = canWrite;
    if (!canWrite) {
      for (const entry of state.connections.values()) {
        entry.status = 'VIEWING';
      }
    }
    return this.getWorkspaceUsers(workspaceId);
  }

  applyWorkspaceArchived(workspaceId: string): {
    evictedSocketIds: string[];
    onlineUsers: PresenceUserDTO[];
  } {
    const users = this.workspaces.get(workspaceId);
    if (!users) return { evictedSocketIds: [], onlineUsers: [] };

    const evictedSocketIds: string[] = [];
    for (const [userId, state] of Array.from(users.entries())) {
      if (state.role === 'GUEST') {
        for (const socketId of Array.from(state.connections.keys())) {
          evictedSocketIds.push(socketId);
          this.leave(workspaceId, socketId);
        }
        continue;
      }
      state.isArchived = true;
      state.canWrite = false;
      for (const entry of state.connections.values()) {
        entry.status = 'VIEWING';
      }
      // Keep member state synchronized even if no tabs remain.
      if (state.connections.size === 0) {
        users.delete(userId);
      }
    }

    return {
      evictedSocketIds,
      onlineUsers: this.getWorkspaceUsers(workspaceId),
    };
  }

  applyWorkspaceUnarchived(workspaceId: string, isRoleWritable: (role: WorkspaceRole | 'GUEST') => boolean): PresenceUserDTO[] {
    const users = this.workspaces.get(workspaceId);
    if (!users) return [];
    for (const state of users.values()) {
      state.isArchived = false;
      state.canWrite = isRoleWritable(state.role);
    }
    return this.getWorkspaceUsers(workspaceId);
  }

  evictGuests(workspaceId: string): { evictedSocketIds: string[]; onlineUsers: PresenceUserDTO[] } {
    const users = this.workspaces.get(workspaceId);
    if (!users) return { evictedSocketIds: [], onlineUsers: [] };

    const evictedSocketIds: string[] = [];
    for (const state of Array.from(users.values())) {
      if (state.role !== 'GUEST') continue;
      for (const socketId of Array.from(state.connections.keys())) {
        evictedSocketIds.push(socketId);
        this.leave(workspaceId, socketId);
      }
    }
    return {
      evictedSocketIds,
      onlineUsers: this.getWorkspaceUsers(workspaceId),
    };
  }

  evictUser(workspaceId: string, userId: string): {
    evictedSocketIds: string[];
    onlineUsers: PresenceUserDTO[];
  } {
    const state = this.workspaces.get(workspaceId)?.get(userId);
    if (!state) {
      return { evictedSocketIds: [], onlineUsers: this.getWorkspaceUsers(workspaceId) };
    }
    const evictedSocketIds = Array.from(state.connections.keys());
    for (const socketId of evictedSocketIds) {
      this.leave(workspaceId, socketId);
    }
    return {
      evictedSocketIds,
      onlineUsers: this.getWorkspaceUsers(workspaceId),
    };
  }

  clearWorkspace(workspaceId: string): string[] {
    const users = this.workspaces.get(workspaceId);
    if (!users) return [];
    const evictedSocketIds: string[] = [];
    for (const state of Array.from(users.values())) {
      for (const socketId of Array.from(state.connections.keys())) {
        evictedSocketIds.push(socketId);
        this.leave(workspaceId, socketId);
      }
    }
    this.workspaces.delete(workspaceId);
    return evictedSocketIds;
  }

  getWorkspaceUsers(workspaceId: string): PresenceUserDTO[] {
    const users = this.workspaces.get(workspaceId);
    if (!users) return [];
    return Array.from(users.values())
      .map((state) => this.toDTO(state))
      .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
  }

  getSocketWorkspaceCount(socketId: string): number {
    return this.socketToWorkspaces.get(socketId)?.size ?? 0;
  }

  /**
   * Returns authoritative server-side identity, role, color, and live write eligibility
   * for a socket currently joined to `workspaceId`. Used by Phase 7B cursors & previews.
   */
  getSocketAccess(
    workspaceId: string,
    socketId: string,
  ): {
    userId: string;
    name: string;
    avatarUrl: string | null;
    color: string;
    role: WorkspaceRole | 'GUEST';
    canWrite: boolean;
    isArchived: boolean;
    documentId: string | null;
  } | null {
    const userId = this.socketToWorkspaces.get(socketId)?.get(workspaceId);
    if (!userId) return null;
    const state = this.workspaces.get(workspaceId)?.get(userId);
    const entry = state?.connections.get(socketId);
    if (!state || !entry) return null;
    return {
      userId: state.userId,
      name: state.name,
      avatarUrl: state.avatarUrl,
      color: state.color,
      role: state.role,
      canWrite: state.canWrite,
      isArchived: state.isArchived,
      documentId: entry.documentId,
    };
  }

  getActiveWorkspaceCount(): number {
    return this.workspaces.size;
  }
}
