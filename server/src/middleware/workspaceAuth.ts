import type { RequestHandler } from 'express';
import {
  hasWorkspacePermission,
  type WorkspacePermission,
  type WorkspaceRole,
} from '@synclayer/shared';
import { getPrismaClient } from '../config/db.js';
import type { RequestWorkspaceContext } from '../types/express.d.js';
import { AppError } from '../utils/AppError.js';

export async function loadWorkspaceAccess(
  workspaceId: string,
  userId: string | null | undefined,
): Promise<{ workspace: RequestWorkspaceContext; role: WorkspaceRole | null } | null> {
  const db = getPrismaClient();
  const row = await db.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      coverKey: true,
      coverUrl: true,
      visibility: true,
      templateKey: true,
      ownerId: true,
      isArchived: true,
      createdAt: true,
      updatedAt: true,
      ...(userId
        ? {
            members: {
              where: { userId },
              select: { role: true },
              take: 1,
            },
          }
        : {}),
    },
  });

  if (!row) return null;
  const memberRole =
    'members' in row && Array.isArray(row.members) && row.members[0]
      ? (row.members[0].role as WorkspaceRole)
      : null;

  const { members: _omit, ...workspace } = row as typeof row & { members?: unknown };
  return { workspace, role: memberRole };
}

/**
 * Loads the workspace and enforces RBAC.
 * - Non-members on PRIVATE/TEAM or archived workspaces receive 404 (prevents existence leaks).
 * - Authenticated members lacking the requested permission receive 403.
 */
export function requireWorkspacePermission(permission: WorkspacePermission): RequestHandler {
  return async (req, _res, next) => {
    const workspaceId = req.params.id;
    if (typeof workspaceId !== 'string') {
      next(new AppError(400, 'INVALID_WORKSPACE_ID', 'Workspace ID is required.'));
      return;
    }

    const access = await loadWorkspaceAccess(workspaceId, req.auth?.userId ?? null);
    if (!access) {
      next(new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.'));
      return;
    }

    const { workspace, role } = access;

    // Archived workspaces are never visible to non-members, even if marked PUBLIC.
    if (!role && (workspace.isArchived || workspace.visibility !== 'PUBLIC')) {
      next(new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.'));
      return;
    }

    if (!hasWorkspacePermission(role, permission, workspace.visibility)) {
      next(
        new AppError(
          403,
          'FORBIDDEN',
          'You do not have permission to perform this action on this workspace.',
        ),
      );
      return;
    }

    req.workspace = workspace;
    req.workspaceRole = role;
    next();
  };
}

export function assertWorkspaceNotArchived(workspace: { isArchived: boolean }): void {
  if (workspace.isArchived) {
    throw new AppError(
      409,
      'WORKSPACE_ARCHIVED',
      'This workspace is archived. Restore it before making changes.',
    );
  }
}
