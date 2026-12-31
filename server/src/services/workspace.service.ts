import crypto from 'node:crypto';
import {
  STARTER_TEMPLATES,
  TEMPLATE_BLUEPRINTS,
  hasWorkspacePermission,
  type PaginatedResponse,
  type PublicUserDTO,
  type WorkspaceDetailDTO,
  type WorkspacePermissionsDTO,
  type WorkspaceRole,
  type WorkspaceSummaryDTO,
  type WorkspaceVisibility,
} from '@synclayer/shared';
import { getPrismaClient } from '../config/db.js';
import type { Prisma } from '../generated/prisma/client.js';
import { assertWorkspaceNotArchived } from '../middleware/workspaceAuth.js';
import { getAssetStorage } from '../storage/assetStorage.js';
import { AppError } from '../utils/AppError.js';
import { createWorkspaceSlug } from '../utils/slug.js';
import { cleanupStorageKeysBestEffort } from './asset.service.js';

const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;

const PUBLIC_USER_SELECT = {
  id: true,
  name: true,
  avatarUrl: true,
  jobTitle: true,
} satisfies Prisma.UserSelect;

type PublicUserRow = Prisma.UserGetPayload<{ select: typeof PUBLIC_USER_SELECT }>;

function toPublicUser(row: PublicUserRow): PublicUserDTO {
  return {
    id: row.id,
    name: row.name,
    avatarUrl: row.avatarUrl,
    jobTitle: row.jobTitle,
  };
}

export function computeWorkspacePermissions(
  role: WorkspaceRole | null,
  visibility: WorkspaceVisibility,
  isArchived: boolean,
): WorkspacePermissionsDTO {
  const active = !isArchived;
  return {
    canUpdate: role === 'OWNER' && active,
    canDelete: hasWorkspacePermission(role, 'workspace:delete', visibility),
    canInvite: hasWorkspacePermission(role, 'member:invite', visibility) && active,
    canManageMembers: hasWorkspacePermission(role, 'member:manage', visibility) && active,
    canLeave: hasWorkspacePermission(role, 'member:leave', visibility),
    canTransferOwnership: hasWorkspacePermission(role, 'ownership:transfer', visibility) && active,
    canWriteCanvas: hasWorkspacePermission(role, 'canvas:write', visibility) && active,
  };
}

function toSummaryDTO(
  row: {
    id: string;
    name: string;
    slug: string;
    description: string | null;
    coverKey: string;
    coverUrl: string | null;
    visibility: WorkspaceVisibility;
    templateKey: string | null;
    ownerId: string;
    isArchived: boolean;
    createdAt: Date;
    updatedAt: Date;
    _count: { members: number };
    documents: Array<{ id: string }>;
  },
  myRole: WorkspaceRole | null,
): WorkspaceSummaryDTO {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    coverKey: row.coverKey,
    coverUrl: row.coverUrl,
    visibility: row.visibility,
    templateKey: row.templateKey,
    ownerId: row.ownerId,
    isArchived: row.isArchived,
    memberCount: row._count.members,
    myRole,
    primaryDocumentId: row.documents[0]?.id ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listUserWorkspaces(
  userId: string,
  query: {
    q?: string;
    visibility?: WorkspaceVisibility;
    archived?: 'true' | 'false';
    sort: 'updated' | 'created' | 'name';
    page: number;
    limit: number;
  },
): Promise<PaginatedResponse<WorkspaceSummaryDTO>> {
  const db = getPrismaClient();
  const isArchived = query.archived === 'true';

  const where: Prisma.WorkspaceWhereInput = {
    isArchived,
    members: { some: { userId } },
    ...(query.visibility ? { visibility: query.visibility } : {}),
    ...(query.q
      ? {
          OR: [
            { name: { contains: query.q, mode: 'insensitive' } },
            { description: { contains: query.q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  const orderBy: Prisma.WorkspaceOrderByWithRelationInput =
    query.sort === 'name'
      ? { name: 'asc' }
      : query.sort === 'created'
        ? { createdAt: 'desc' }
        : { updatedAt: 'desc' };

  const skip = (query.page - 1) * query.limit;

  const [total, rows] = await Promise.all([
    db.workspace.count({ where }),
    db.workspace.findMany({
      where,
      orderBy,
      skip,
      take: query.limit,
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
        _count: { select: { members: true } },
        documents: { select: { id: true }, orderBy: { createdAt: 'asc' }, take: 1 },
        members: { where: { userId }, select: { role: true }, take: 1 },
      },
    }),
  ]);

  return {
    items: rows.map((row) =>
      toSummaryDTO(row, (row.members[0]?.role as WorkspaceRole | undefined) ?? null),
    ),
    total,
    page: query.page,
    limit: query.limit,
    totalPages: Math.max(1, Math.ceil(total / query.limit)),
  };
}

export async function listPublicWorkspaces(
  viewerUserId: string | null,
  query: {
    q?: string;
    templateKey?: string;
    sort: 'updated' | 'members' | 'newest';
    page: number;
    limit: number;
  },
): Promise<PaginatedResponse<WorkspaceSummaryDTO>> {
  const db = getPrismaClient();

  // Strictly enforces public & non-archived visibility at the database query layer.
  const where: Prisma.WorkspaceWhereInput = {
    visibility: 'PUBLIC',
    isArchived: false,
    ...(query.templateKey ? { templateKey: query.templateKey } : {}),
    ...(query.q
      ? {
          OR: [
            { name: { contains: query.q, mode: 'insensitive' } },
            { description: { contains: query.q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  const orderBy: Prisma.WorkspaceOrderByWithRelationInput =
    query.sort === 'members'
      ? { members: { _count: 'desc' } }
      : query.sort === 'newest'
        ? { createdAt: 'desc' }
        : { updatedAt: 'desc' };

  const skip = (query.page - 1) * query.limit;

  const [total, rows] = await Promise.all([
    db.workspace.count({ where }),
    db.workspace.findMany({
      where,
      orderBy,
      skip,
      take: query.limit,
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
        _count: { select: { members: true } },
        documents: { select: { id: true }, orderBy: { createdAt: 'asc' }, take: 1 },
        ...(viewerUserId
          ? { members: { where: { userId: viewerUserId }, select: { role: true }, take: 1 } }
          : {}),
      },
    }),
  ]);

  return {
    items: rows.map((row) => {
      const members = 'members' in row && Array.isArray(row.members) ? row.members : [];
      const role = (members[0]?.role as WorkspaceRole | undefined) ?? null;
      return toSummaryDTO(row, role);
    }),
    total,
    page: query.page,
    limit: query.limit,
    totalPages: Math.max(1, Math.ceil(total / query.limit)),
  };
}

export async function getWorkspaceDetail(
  workspaceId: string,
  role: WorkspaceRole | null,
): Promise<WorkspaceDetailDTO> {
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
      owner: { select: PUBLIC_USER_SELECT },
      _count: { select: { members: true } },
      documents: {
        select: { id: true, title: true, updatedAt: true },
        orderBy: { createdAt: 'asc' },
      },
    },
  });

  if (!row) {
    throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  }

  return {
    ...toSummaryDTO(row, role),
    owner: toPublicUser(row.owner),
    documents: row.documents.map((doc) => ({
      id: doc.id,
      title: doc.title,
      updatedAt: doc.updatedAt.toISOString(),
    })),
    permissions: computeWorkspacePermissions(role, row.visibility, row.isArchived),
  };
}

export async function createWorkspace(
  ownerId: string,
  input: {
    name: string;
    description?: string;
    coverKey: string;
    visibility: WorkspaceVisibility;
    templateKey?: string;
  },
): Promise<WorkspaceDetailDTO> {
  const db = getPrismaClient();

  if (input.templateKey) {
    const validTemplate = STARTER_TEMPLATES.some((t) => t.key === input.templateKey);
    if (!validTemplate) {
      throw new AppError(400, 'INVALID_TEMPLATE_KEY', `Unknown template: ${input.templateKey}`);
    }
  }

  const blueprintObjects = input.templateKey ? (TEMPLATE_BLUEPRINTS[input.templateKey] ?? []) : [];

  for (let attempt = 0; attempt < 3; attempt++) {
    const slug = createWorkspaceSlug(input.name);
    try {
      const workspaceId = await db.$transaction(async (tx) => {
        const ws = await tx.workspace.create({
          data: {
            name: input.name,
            slug,
            description: input.description ?? null,
            coverKey: input.coverKey,
            visibility: input.visibility,
            templateKey: input.templateKey ?? null,
            ownerId,
          },
          select: { id: true },
        });

        await tx.workspaceMember.create({
          data: {
            workspaceId: ws.id,
            userId: ownerId,
            role: 'OWNER',
          },
        });

        const doc = await tx.canvasDocument.create({
          data: {
            workspaceId: ws.id,
            title: 'Main Board',
          },
          select: { id: true },
        });

        if (blueprintObjects.length > 0) {
          await tx.canvasObject.createMany({
            data: blueprintObjects.map((obj) => ({
              id: crypto.randomUUID(),
              documentId: doc.id,
              type: obj.type,
              x: obj.x,
              y: obj.y,
              width: obj.width,
              height: obj.height,
              rotation: obj.rotation ?? 0,
              zIndex: obj.zIndex,
              propsJson: obj.props as unknown as Prisma.InputJsonValue,
              version: 1,
              revision: 0,
              createdById: ownerId,
              updatedById: ownerId,
            })),
          });
        }

        await tx.activityLog.create({
          data: {
            workspaceId: ws.id,
            actorId: ownerId,
            action: 'WORKSPACE_CREATED',
            entityType: 'workspace',
            entityId: ws.id,
            summary: input.templateKey
              ? `Created workspace "${input.name}" from template "${input.templateKey}"`
              : `Created workspace "${input.name}"`,
          },
        });

        return ws.id;
      }, TX_OPTIONS);

      return getWorkspaceDetail(workspaceId, 'OWNER');
    } catch (error) {
      const isSlugConflict =
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === 'P2002';
      if (isSlugConflict && attempt < 2) {
        continue;
      }
      throw error;
    }
  }

  throw new AppError(500, 'SLUG_GENERATION_FAILED', 'Unable to allocate unique workspace slug.');
}

export async function updateWorkspace(
  workspaceId: string,
  actorId: string,
  currentIsArchived: boolean,
  patch: {
    name?: string;
    description?: string | null;
    coverKey?: string;
    visibility?: WorkspaceVisibility;
    isArchived?: boolean;
  },
): Promise<WorkspaceDetailDTO> {
  const isUnarchiving = currentIsArchived && patch.isArchived === false;
  const hasOtherMutations =
    patch.name !== undefined ||
    patch.description !== undefined ||
    patch.coverKey !== undefined ||
    patch.visibility !== undefined;

  if (currentIsArchived && (!isUnarchiving || hasOtherMutations)) {
    throw new AppError(
      409,
      'WORKSPACE_ARCHIVED',
      'Restore this archived workspace before editing its details.',
    );
  }

  const db = getPrismaClient();
  await db.$transaction(async (tx) => {
    const updated = await tx.workspace.update({
      where: { id: workspaceId },
      data: {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.coverKey !== undefined ? { coverKey: patch.coverKey } : {}),
        ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
        ...(patch.isArchived !== undefined ? { isArchived: patch.isArchived } : {}),
      },
      select: { name: true, isArchived: true },
    });

    const summary =
      patch.isArchived === true
        ? `Archived workspace "${updated.name}"`
        : isUnarchiving
          ? `Restored workspace "${updated.name}"`
          : `Updated workspace "${updated.name}"`;

    await tx.activityLog.create({
      data: {
        workspaceId,
        actorId,
        action: 'WORKSPACE_UPDATED',
        entityType: 'workspace',
        entityId: workspaceId,
        summary,
      },
    });
  }, TX_OPTIONS);

  return getWorkspaceDetail(workspaceId, 'OWNER');
}

export async function deleteWorkspace(workspaceId: string): Promise<void> {
  const db = getPrismaClient();
  const storage = getAssetStorage();

  // Only sweep `workspace_assets` when storage is configured so deployments running prior to
  // the pending 6E.3 migration never fail on workspace deletion.
  let keysToDelete: string[] = [];
  if (storage) {
    const assets = await db.workspaceAsset.findMany({
      where: { workspaceId },
      select: { storageKey: true },
    });
    keysToDelete = assets.map((a) => a.storageKey);
  }

  // Delete DB first so a failed DB delete never drops live R2 objects.
  await db.workspace.delete({ where: { id: workspaceId } });

  if (storage && keysToDelete.length > 0) {
    await cleanupStorageKeysBestEffort(workspaceId, keysToDelete, storage);
  }
}

/**
 * Atomically transfers ownership, preserving the invariant that EVERY workspace has
 * exactly one OWNER membership matching `workspaces.owner_id`.
 */
export async function transferWorkspaceOwnership(
  workspaceId: string,
  currentOwnerId: string,
  newOwnerUserId: string,
  isArchived: boolean,
): Promise<WorkspaceDetailDTO> {
  assertWorkspaceNotArchived({ isArchived });

  if (newOwnerUserId === currentOwnerId) {
    throw new AppError(400, 'INVALID_TRANSFER_TARGET', 'You are already the owner of this workspace.');
  }

  const db = getPrismaClient();
  await db.$transaction(async (tx) => {
    // Level 1: Acquire exclusive workspace lock BEFORE reading or modifying workspace_members.
    const lockedWs = await tx.$queryRaw<Array<{ owner_id: string; is_archived: boolean }>>`
      SELECT "owner_id", "is_archived"
      FROM "public"."workspaces"
      WHERE "id" = ${workspaceId}::uuid
      FOR UPDATE
    `;
    const ws = lockedWs[0];
    if (!ws) {
      throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
    }
    assertWorkspaceNotArchived({ isArchived: ws.is_archived });
    if (ws.owner_id !== currentOwnerId) {
      throw new AppError(409, 'OWNERSHIP_TRANSFER_CONFLICT', 'Ownership could not be transferred.');
    }

    const targetMember = await tx.workspaceMember.findUnique({
      where: {
        workspaceId_userId: { workspaceId, userId: newOwnerUserId },
      },
      select: { id: true, user: { select: { name: true } } },
    });

    if (!targetMember) {
      throw new AppError(
        404,
        'MEMBER_NOT_FOUND',
        'Target user must already be a member of this workspace.',
      );
    }

    await tx.workspace.update({
      where: { id: workspaceId },
      data: { ownerId: newOwnerUserId },
    });

    await tx.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId, userId: currentOwnerId } },
      data: { role: 'EDITOR' },
    });

    await tx.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId, userId: newOwnerUserId } },
      data: { role: 'OWNER' },
    });

    await tx.activityLog.create({
      data: {
        workspaceId,
        actorId: currentOwnerId,
        action: 'MEMBER_ROLE_CHANGED',
        entityType: 'workspace',
        entityId: workspaceId,
        summary: `Transferred ownership to ${targetMember.user.name}`,
      },
    });
  }, TX_OPTIONS);

  return getWorkspaceDetail(workspaceId, 'EDITOR');
}
