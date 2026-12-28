import { z } from 'zod';
import {
  CANVAS_OBJECT_TYPES,
  INVITATION_ROLES,
  PRESENCE_STATUSES,
  SYNC_LIMITS,
  WORKSPACE_COVER_KEYS,
  WORKSPACE_ROLES,
  WORKSPACE_VISIBILITIES,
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
});

export const shapePropsSchema = z.object({
  stroke: hexColorSchema,
  fill: z.union([hexColorSchema, z.literal('transparent')]),
  strokeWidth: z.number().finite().min(0).max(48),
  cornerRadius: z.number().finite().min(0).max(200).optional(),
  opacity: z.number().min(0.05).max(1).optional(),
});

export const connectorPropsSchema = z.object({
  stroke: hexColorSchema,
  strokeWidth: z.number().finite().min(1).max(48),
  points: z.tuple([finiteCoordSchema, finiteCoordSchema, finiteCoordSchema, finiteCoordSchema]),
  pointerLength: z.number().finite().min(4).max(60).optional(),
  pointerWidth: z.number().finite().min(4).max(60).optional(),
});

export const textPropsSchema = z.object({
  text: z.string().max(SYNC_LIMITS.MAX_TEXT_LENGTH),
  fill: hexColorSchema,
  fontSize: z.number().finite().min(8).max(144),
  fontFamily: z.string().max(64).optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
});

export const stickyPropsSchema = z.object({
  text: z.string().max(SYNC_LIMITS.MAX_TEXT_LENGTH),
  fill: hexColorSchema,
  textColor: hexColorSchema,
  fontSize: z.number().finite().min(10).max(48),
});

export const canvasObjectPropsSchema = z.union([
  freehandPropsSchema,
  shapePropsSchema,
  connectorPropsSchema,
  textPropsSchema,
  stickyPropsSchema,
]);

export const canvasObjectCreateSchema = z.object({
  id: z.uuid(),
  documentId: z.uuid(),
  type: z.enum(CANVAS_OBJECT_TYPES),
  x: finiteCoordSchema,
  y: finiteCoordSchema,
  width: finiteSizeSchema,
  height: finiteSizeSchema,
  rotation: z.number().finite().min(-360).max(360).default(0),
  zIndex: z.number().int().min(-100000).max(1000000),
  props: canvasObjectPropsSchema,
  version: z.number().int().min(1).default(1),
  deletedAt: z.iso.datetime().nullable().default(null),
});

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

// ---------- Socket Event Payloads ----------

export const workspaceJoinPayloadSchema = z.object({
  workspaceId: z.uuid(),
});

export const canvasOpsPayloadSchema = z.object({
  documentId: z.uuid(),
  clientBatchId: z.uuid(),
  baseRevision: z.number().int().min(0),
  ops: z.array(canvasOpSchema).min(1).max(SYNC_LIMITS.MAX_OPS_PER_BATCH),
});

export const cursorMovePayloadSchema = z.object({
  documentId: z.uuid(),
  x: finiteCoordSchema,
  y: finiteCoordSchema,
  tool: z.string().max(32),
  isDrawing: z.boolean(),
});

export const strokePreviewPayloadSchema = z.object({
  documentId: z.uuid(),
  strokeId: z.uuid(),
  tool: z.enum(['FREEHAND', 'RECT', 'CIRCLE', 'LINE', 'ARROW']),
  points: z.array(finiteCoordSchema).min(2).max(SYNC_LIMITS.MAX_FREEHAND_POINTS * 2),
  stroke: hexColorSchema,
  strokeWidth: z.number().finite().min(1).max(48),
});

export const presenceStatusPayloadSchema = z.object({
  workspaceId: z.uuid(),
  status: z.enum(PRESENCE_STATUSES),
});
