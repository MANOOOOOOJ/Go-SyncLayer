import type {
  CanvasOpsAppliedPayload,
  CanvasSyncRequiredPayload,
  WorkspaceRole,
  WorkspaceSummaryDTO,
} from '@synclayer/shared';

export interface RealtimeController {
  disconnectRevokedSessions(sessionIds: string[], code?: string): Promise<void>;
  disconnectRevokedUser(userId: string, code?: string): Promise<void>;
  evictUserFromWorkspace(
    workspaceId: string,
    userId: string,
    action: 'REMOVED' | 'LEFT',
  ): Promise<void>;
  notifyWorkspaceRoleChanged(
    workspaceId: string,
    userId: string,
    role: WorkspaceRole,
  ): Promise<void>;
  notifyWorkspaceUpdated(workspaceId: string, summary: WorkspaceSummaryDTO): Promise<void>;
  notifyWorkspaceDeleted(workspaceId: string): Promise<void>;
  broadcastCanvasOpsApplied(payload: CanvasOpsAppliedPayload, excludeSocketId?: string): void;
  broadcastCanvasSyncRequired(payload: CanvasSyncRequiredPayload): void;
}

/**
 * Single-instance in-process bridge between REST controllers/services and Socket.IO.
 *
 * Scaling limitation: events emitted here only affect sockets connected to this Node process.
 * Multi-instance deployments (2+ replicas) require `@socket.io/redis-adapter` (planned Phase 7E)
 * so session revocations, role downgrades, and archive evictions propagate across instances.
 */
let activeController: RealtimeController | null = null;

export function registerRealtimeController(controller: RealtimeController): void {
  activeController = controller;
}

export function clearRealtimeController(controller: RealtimeController): void {
  if (activeController === controller) {
    activeController = null;
  }
}

export async function disconnectRevokedSessions(
  sessionIds: string[],
  code = 'SESSION_REVOKED',
): Promise<void> {
  if (!activeController || sessionIds.length === 0) return;
  await activeController.disconnectRevokedSessions(sessionIds, code);
}

export async function disconnectRevokedUser(
  userId: string,
  code = 'SESSION_REVOKED',
): Promise<void> {
  if (!activeController) return;
  await activeController.disconnectRevokedUser(userId, code);
}

export async function evictUserFromWorkspace(
  workspaceId: string,
  userId: string,
  action: 'REMOVED' | 'LEFT',
): Promise<void> {
  if (!activeController) return;
  await activeController.evictUserFromWorkspace(workspaceId, userId, action);
}

export async function notifyWorkspaceRoleChanged(
  workspaceId: string,
  userId: string,
  role: WorkspaceRole,
): Promise<void> {
  if (!activeController) return;
  await activeController.notifyWorkspaceRoleChanged(workspaceId, userId, role);
}

export async function notifyWorkspaceUpdated(
  workspaceId: string,
  summary: WorkspaceSummaryDTO,
): Promise<void> {
  if (!activeController) return;
  await activeController.notifyWorkspaceUpdated(workspaceId, summary);
}

export async function notifyWorkspaceDeleted(workspaceId: string): Promise<void> {
  if (!activeController) return;
  await activeController.notifyWorkspaceDeleted(workspaceId);
}

export function broadcastCanvasOpsApplied(
  payload: CanvasOpsAppliedPayload,
  excludeSocketId?: string,
): void {
  if (!activeController) return;
  activeController.broadcastCanvasOpsApplied(payload, excludeSocketId);
}

export function broadcastCanvasSyncRequired(payload: CanvasSyncRequiredPayload): void {
  if (!activeController) return;
  activeController.broadcastCanvasSyncRequired(payload);
}
