import { z } from 'zod';
import {
  COMMENT_LIMITS,
  COMMENT_REACTIONS,
  IMAGE_LIMITS,
  INVITATION_ROLES,
  PRESENCE_STATUSES,
  PREVIEW_PHASES,
  SYNC_LIMITS,
  VERSION_LIMITS,
  WORKSPACE_COVER_KEYS,
  WORKSPACE_ROLES,
  WORKSPACE_VISIBILITIES,
  type CanvasObjectType,
} from '../constants/index.js';

const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/, 'Invalid hex color');
const finiteCoordSchema = z
  .number()
  .finite()
  .min(-SYNC_LIMITS.MAX_CANVAS_COORD)
  .max(SYNC_LIMITS.MAX_CANVAS_COORD);
const finiteSizeSchema = z.number().finite().min(0).max(SYNC_LIMITS.MAX_OBJECT_SIZE);

const passwordPolicySchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password is too long')
  .regex(/[A-Za-z]/, 'Password must include a letter')
  .regex(/\d/, 'Password must include a number');

const safeHttpUrlSchema = z
  .url('Enter a valid URL')
  .max(2048)
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch {
        return false;
      }
    },
    { message: 'Avatar URL must use http:// or https://' },
  );

// ---------- Auth ----------

export const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(120),
  email: z.email('Enter a valid email address').trim().toLowerCase().max(255),
  password: passwordPolicySchema,
});

export const loginSchema = z.object({
  email: z.email('Enter a valid email address').trim().toLowerCase().max(255),
  password: z.string().min(1, 'Password is required').max(128),
});

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required').max(128),
    newPassword: passwordPolicySchema,
  })
  .refine((data) => data.newPassword !== data.currentPassword, {
    path: ['newPassword'],
    message: 'New password must be different from your current password',
  });

export const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  bio: z.string().trim().max(400).nullable().optional(),
  jobTitle: z.string().trim().max(120).nullable().optional(),
  avatarUrl: safeHttpUrlSchema.nullable().optional(),
});

// ---------- Workspaces ----------

export const createWorkspaceSchema = z.object({
  name: z.string().trim().min(2, 'Workspace name must be at least 2 characters').max(120),
  description: z.string().trim().max(500).optional(),
  coverKey: z.enum(WORKSPACE_COVER_KEYS).default('design-pink'),
  visibility: z.enum(WORKSPACE_VISIBILITIES).default('TEAM'),
  templateKey: z.string().trim().max(64).optional(),
});

export const updateWorkspaceSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  coverKey: z.enum(WORKSPACE_COVER_KEYS).optional(),
  visibility: z.enum(WORKSPACE_VISIBILITIES).optional(),
  isArchived: z.boolean().optional(),
});

export const updateMemberRoleSchema = z.object({
  role: z.enum(WORKSPACE_ROLES).refine((r) => r !== 'OWNER', {
    message: 'Use ownership transfer to assign OWNER role',
  }),
});

export const createInvitationSchema = z.object({
  inviteeEmail: z.email().trim().toLowerCase().max(255).optional(),
  role: z.enum(INVITATION_ROLES).default('EDITOR'),
  maxUses: z.number().int().min(1).max(100).optional(),
  expiresInHours: z.number().int().min(1).max(720).default(168), // 7 days default
});

export const uuidParamSchema = z.object({
  id: z.uuid('Invalid workspace ID'),
});

export const memberParamSchema = z.object({
  id: z.uuid('Invalid workspace ID'),
  userId: z.uuid('Invalid user ID'),
});

export const inviteParamSchema = z.object({
  id: z.uuid('Invalid workspace ID'),
  inviteId: z.uuid('Invalid invitation ID'),
});

export const templateKeyParamSchema = z.object({
  key: z.string().trim().min(2).max(64),
});

export const transferOwnershipSchema = z.object({
  newOwnerUserId: z.uuid('Select a valid member'),
});

export const invitationTokenBodySchema = z.object({
  token: z.string().trim().min(20, 'Invalid invitation token').max(256),
});

export const listWorkspacesQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  visibility: z.enum(WORKSPACE_VISIBILITIES).optional(),
  archived: z.enum(['true', 'false']).optional(),
  sort: z.enum(['updated', 'created', 'name']).default('updated'),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
});

export const exploreQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  templateKey: z.string().trim().max(64).optional(),
  sort: z.enum(['updated', 'members', 'newest']).default('updated'),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(30).default(12),
});

// ---------- Canvas Objects & Ops ----------

export const freehandPropsSchema = z.object({
  stroke: hexColorSchema,
  strokeWidth: z.number().finite().min(1).max(48),
  points: z
    .array(finiteCoordSchema)
    .min(2)
    .max(SYNC_LIMITS.MAX_FREEHAND_POINTS * 2),
  opacity: z.number().min(0.05).max(1).optional(),
  groupId: z.uuid().optional(),
});

export const shapePropsSchema = z.object({
  stroke: hexColorSchema,
  fill: z.union([hexColorSchema, z.literal('transparent')]),
  strokeWidth: z.number().finite().min(0).max(48),
  cornerRadius: z.number().finite().min(0).max(200).optional(),
  opacity: z.number().min(0.05).max(1).optional(),
  groupId: z.uuid().optional(),
});

export const connectorPropsSchema = z.object({
  stroke: hexColorSchema,
  strokeWidth: z.number().finite().min(1).max(48),
  points: z.tuple([finiteCoordSchema, finiteCoordSchema, finiteCoordSchema, finiteCoordSchema]),
  pointerLength: z.number().finite().min(4).max(60).optional(),
  pointerWidth: z.number().finite().min(4).max(60).optional(),
  groupId: z.uuid().optional(),
});

export const textPropsSchema = z.object({
  text: z.string().max(SYNC_LIMITS.MAX_TEXT_LENGTH),
  fill: hexColorSchema,
  fontSize: z.number().finite().min(8).max(144),
  fontFamily: z.string().max(64).optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  groupId: z.uuid().optional(),
});

export const stickyPropsSchema = z.object({
  text: z.string().max(SYNC_LIMITS.MAX_TEXT_LENGTH),
  fill: hexColorSchema,
  textColor: hexColorSchema,
  fontSize: z.number().finite().min(10).max(48),
  groupId: z.uuid().optional(),
});

// Strict schema guarantees zero base64 blobs or unexpected keys inside IMAGE propsJson.
export const imagePropsSchema = z
  .object({
    assetId: z.uuid(),
    naturalWidth: z.number().finite().int().min(1).max(IMAGE_LIMITS.MAX_DIMENSION),
    naturalHeight: z.number().finite().int().min(1).max(IMAGE_LIMITS.MAX_DIMENSION),
    opacity: z.number().min(0.05).max(1).optional(),
    alt: z.string().max(500).optional(),
    groupId: z.uuid().optional(),
  })
  .strict();

// Ordered most-specific first; strict connector & image branches prevent stripping fields
// on 2-point FREEHAND strokes while keeping `pointerLength`/`pointerWidth` on connectors.
export const canvasObjectPropsSchema = z.union([
  imagePropsSchema,
  stickyPropsSchema,
  textPropsSchema,
  shapePropsSchema,
  connectorPropsSchema.strict(),
  freehandPropsSchema,
]);

export const canvasObjectPropsSchemaByType: Record<CanvasObjectType, z.ZodType> = {
  FREEHAND: freehandPropsSchema,
  RECT: shapePropsSchema,
  CIRCLE: shapePropsSchema,
  LINE: connectorPropsSchema,
  ARROW: connectorPropsSchema,
  TEXT: textPropsSchema,
  STICKY: stickyPropsSchema,
  IMAGE: imagePropsSchema,
};

export function validateCanvasObjectPropsByType(
  type: CanvasObjectType,
  props: unknown,
) {
  return canvasObjectPropsSchemaByType[type].safeParse(props);
}

export const canvasViewportSchema = z.object({
  x: finiteCoordSchema,
  y: finiteCoordSchema,
  scale: z.number().finite().min(0.1).max(4),
});

export const documentParamSchema = z.object({
  id: z.uuid('Invalid workspace ID'),
  docId: z.uuid('Invalid document ID'),
});

export const documentQuerySchema = z.object({
  sinceRevision: z.coerce.number().int().min(0).max(1_000_000_000).optional(),
});

export const updateDocumentSchema = z.object({
  title: z.string().trim().min(1, 'Board title cannot be empty').max(120).optional(),
  gridEnabled: z.boolean().optional(),
  viewport: canvasViewportSchema.nullable().optional(),
});

const baseCanvasObjectCreateFields = {
  id: z.uuid(),
  documentId: z.uuid(),
  x: finiteCoordSchema,
  y: finiteCoordSchema,
  width: finiteSizeSchema,
  height: finiteSizeSchema,
  rotation: z.number().finite().min(-360).max(360).default(0),
  zIndex: z.number().int().min(-100000).max(1000000),
  version: z.number().int().min(1).default(1),
  deletedAt: z.iso.datetime().nullable().default(null),
};

export const canvasObjectCreateSchema = z.discriminatedUnion('type', [
  z.object({ ...baseCanvasObjectCreateFields, type: z.literal('FREEHAND'), props: freehandPropsSchema }),
  z.object({ ...baseCanvasObjectCreateFields, type: z.literal('RECT'), props: shapePropsSchema }),
  z.object({ ...baseCanvasObjectCreateFields, type: z.literal('CIRCLE'), props: shapePropsSchema }),
  z.object({ ...baseCanvasObjectCreateFields, type: z.literal('LINE'), props: connectorPropsSchema }),
  z.object({ ...baseCanvasObjectCreateFields, type: z.literal('ARROW'), props: connectorPropsSchema }),
  z.object({ ...baseCanvasObjectCreateFields, type: z.literal('TEXT'), props: textPropsSchema }),
  z.object({ ...baseCanvasObjectCreateFields, type: z.literal('STICKY'), props: stickyPropsSchema }),
  z.object({ ...baseCanvasObjectCreateFields, type: z.literal('IMAGE'), props: imagePropsSchema }),
]);

export const canvasOpSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('CREATE'),
    object: canvasObjectCreateSchema,
  }),
  z.object({
    kind: z.literal('UPDATE'),
    objectId: z.uuid(),
    baseVersion: z.number().int().min(1),
    patch: z.object({
      x: finiteCoordSchema.optional(),
      y: finiteCoordSchema.optional(),
      width: finiteSizeSchema.optional(),
      height: finiteSizeSchema.optional(),
      rotation: z.number().finite().min(-360).max(360).optional(),
      zIndex: z.number().int().min(-100000).max(1000000).optional(),
      props: canvasObjectPropsSchema.optional(),
    }),
  }),
  z.object({
    kind: z.literal('DELETE'),
    objectId: z.uuid(),
    baseVersion: z.number().int().min(1),
  }),
  z.object({
    kind: z.literal('RESTORE'),
    objectId: z.uuid(),
    baseVersion: z.number().int().min(1),
  }),
]);

export const canvasOpsBatchSchema = z.object({
  clientBatchId: z.uuid('Invalid clientBatchId'),
  baseRevision: z.number().int().min(0),
  ops: z.array(canvasOpSchema).min(1).max(SYNC_LIMITS.MAX_OPS_PER_BATCH),
});

// ---------- Socket Event Payloads ----------

export const workspaceJoinPayloadSchema = z
  .object({
    workspaceId: z.uuid(),
    documentId: z.uuid().optional(),
  })
  .strict();

export const workspaceLeavePayloadSchema = z
  .object({
    workspaceId: z.uuid(),
  })
  .strict();

export const canvasOpsPayloadSchema = z
  .object({
    documentId: z.uuid(),
    clientBatchId: z.uuid(),
    baseRevision: z.number().int().min(0),
    ops: z.array(canvasOpSchema).min(1).max(SYNC_LIMITS.MAX_OPS_PER_BATCH),
  })
  .strict();

export const cursorMovePayloadSchema = z
  .object({
    documentId: z.uuid(),
    x: finiteCoordSchema,
    y: finiteCoordSchema,
    tool: z.string().trim().min(1).max(24),
    isDrawing: z.boolean(),
  })
  .strict();

export const strokePreviewPayloadSchema = z
  .object({
    documentId: z.uuid(),
    strokeId: z.uuid(),
    phase: z.enum(PREVIEW_PHASES),
    seq: z.number().int().min(0).max(1_000_000_000),
    tool: z.enum(['FREEHAND', 'RECT', 'CIRCLE', 'LINE', 'ARROW']),
    points: z.array(finiteCoordSchema).max(SYNC_LIMITS.MAX_FREEHAND_POINTS * 2),
    stroke: hexColorSchema,
    strokeWidth: z.number().finite().min(1).max(48),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.points.length % 2 !== 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['points'],
        message: 'Points array must contain x/y coordinate pairs',
      });
    }
    if ((data.phase === 'start' || data.phase === 'update') && data.points.length < 2) {
      ctx.addIssue({
        code: 'custom',
        path: ['points'],
        message: 'At least one x/y coordinate pair is required for start/update',
      });
    }
    if (
      data.tool !== 'FREEHAND' &&
      (data.phase === 'start' || data.phase === 'update') &&
      data.points.length !== 4
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['points'],
        message: 'Shape/line preview requires exactly 4 coordinates [x1, y1, x2, y2]',
      });
    }
  });

export const transformPreviewItemSchema = z
  .object({
    objectId: z.uuid(),
    x: finiteCoordSchema,
    y: finiteCoordSchema,
    width: finiteSizeSchema.optional(),
    height: finiteSizeSchema.optional(),
    rotation: z.number().finite().min(-360).max(360).optional(),
    scaleX: z.number().finite().min(0.05).max(50).optional(),
    scaleY: z.number().finite().min(0.05).max(50).optional(),
  })
  .strict();

export const transformPreviewPayloadSchema = z
  .object({
    documentId: z.uuid(),
    phase: z.enum(PREVIEW_PHASES),
    seq: z.number().int().min(0).max(1_000_000_000),
    items: z.array(transformPreviewItemSchema).max(SYNC_LIMITS.MAX_TRANSFORM_PREVIEW_ITEMS),
  })
  .strict()
  .superRefine((data, ctx) => {
    if ((data.phase === 'start' || data.phase === 'update') && data.items.length < 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['items'],
        message: 'At least one transform preview item is required for start/update',
      });
    }
  });

export const presenceStatusPayloadSchema = z
  .object({
    workspaceId: z.uuid(),
    status: z.enum(PRESENCE_STATUSES),
  })
  .strict();

// ---------- Board Comments & Reactions (Phase 6E.2) ----------

export const commentParamSchema = z.object({
  id: z.uuid('Invalid workspace ID'),
  docId: z.uuid('Invalid document ID'),
  commentId: z.uuid('Invalid comment ID'),
});

export const commentReactionParamSchema = z.object({
  id: z.uuid('Invalid workspace ID'),
  docId: z.uuid('Invalid document ID'),
  commentId: z.uuid('Invalid comment ID'),
  emoji: z.string().min(1).max(32),
});

export const listCommentsQuerySchema = z.object({
  filter: z.enum(['all', 'open', 'resolved']).default('all'),
});

export const createCommentSchema = z
  .object({
    body: z
      .string()
      .trim()
      .min(1, 'Comment cannot be empty')
      .max(COMMENT_LIMITS.MAX_BODY_LENGTH, `Comment must be ${COMMENT_LIMITS.MAX_BODY_LENGTH} characters or fewer`),
    parentId: z.uuid('Invalid parent comment ID').optional(),
    objectId: z.uuid('Invalid object ID').optional(),
    anchorX: finiteCoordSchema.optional(),
    anchorY: finiteCoordSchema.optional(),
  })
  .superRefine((data, ctx) => {
    const hasX = data.anchorX !== undefined;
    const hasY = data.anchorY !== undefined;
    if (hasX !== hasY) {
      ctx.addIssue({
        code: 'custom',
        path: [hasX ? 'anchorY' : 'anchorX'],
        message: 'Both anchorX and anchorY are required for pinned comments',
      });
    }
    if (data.parentId && (data.objectId || hasX || hasY)) {
      ctx.addIssue({
        code: 'custom',
        path: ['parentId'],
        message: 'Replies cannot attach to an object or canvas pin coordinate',
      });
    }
    if (data.objectId && (hasX || hasY)) {
      ctx.addIssue({
        code: 'custom',
        path: ['anchorX'],
        message: 'Choose either an object link or a pinned coordinate, not both',
      });
    }
  });

export const updateCommentSchema = z.object({
  body: z
    .string()
    .trim()
    .min(1, 'Comment cannot be empty')
    .max(COMMENT_LIMITS.MAX_BODY_LENGTH, `Comment must be ${COMMENT_LIMITS.MAX_BODY_LENGTH} characters or fewer`),
});

export const resolveCommentSchema = z.object({
  resolved: z.boolean(),
});

export const toggleReactionSchema = z.object({
  emoji: z.enum(COMMENT_REACTIONS),
});

// ---------- Workspace Image Assets (Phase 6E.3) ----------

export const assetParamSchema = z.object({
  id: z.uuid('Invalid workspace ID'),
  assetId: z.uuid('Invalid asset ID'),
});

// ---------- Board Version History (Phase 6E.5) ----------

export const versionParamSchema = z.object({
  id: z.uuid('Invalid workspace ID'),
  docId: z.uuid('Invalid document ID'),
  versionId: z.uuid('Invalid version ID'),
});

export const createVersionSchema = z.object({
  label: z
    .string()
    .trim()
    .min(1, 'Version label cannot be empty')
    .max(
      VERSION_LIMITS.MAX_LABEL_LENGTH,
      `Version label must be ${VERSION_LIMITS.MAX_LABEL_LENGTH} characters or fewer`,
    ),
});

export const restoreVersionSchema = z.object({
  expectedRevision: z.number().int().min(0).max(1_000_000_000),
  skipMissingImages: z.boolean().default(false),
});

const baseVersionObjectFields = {
  id: z.uuid(),
  x: finiteCoordSchema,
  y: finiteCoordSchema,
  width: finiteSizeSchema,
  height: finiteSizeSchema,
  rotation: z.number().finite().min(-360).max(360),
  zIndex: z.number().int().min(-100000).max(1000000),
};

export const boardVersionObjectSnapshotSchema = z.discriminatedUnion('type', [
  z.object({ ...baseVersionObjectFields, type: z.literal('FREEHAND'), props: freehandPropsSchema }),
  z.object({ ...baseVersionObjectFields, type: z.literal('RECT'), props: shapePropsSchema }),
  z.object({ ...baseVersionObjectFields, type: z.literal('CIRCLE'), props: shapePropsSchema }),
  z.object({ ...baseVersionObjectFields, type: z.literal('LINE'), props: connectorPropsSchema }),
  z.object({ ...baseVersionObjectFields, type: z.literal('ARROW'), props: connectorPropsSchema }),
  z.object({ ...baseVersionObjectFields, type: z.literal('TEXT'), props: textPropsSchema }),
  z.object({ ...baseVersionObjectFields, type: z.literal('STICKY'), props: stickyPropsSchema }),
  z.object({ ...baseVersionObjectFields, type: z.literal('IMAGE'), props: imagePropsSchema }),
]);

export const boardVersionSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  gridEnabled: z.boolean(),
  objects: z.array(boardVersionObjectSnapshotSchema),
});
