export const WORKSPACE_ROLES = ['OWNER', 'EDITOR', 'VIEWER'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export const INVITATION_ROLES = ['EDITOR', 'VIEWER'] as const;
export type InvitationRole = (typeof INVITATION_ROLES)[number];

export const WORKSPACE_VISIBILITIES = ['PRIVATE', 'TEAM', 'PUBLIC'] as const;
export type WorkspaceVisibility = (typeof WORKSPACE_VISIBILITIES)[number];

export const PLAN_TIERS = ['FREE', 'PRO'] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];

export const CANVAS_OBJECT_TYPES = [
  'FREEHAND',
  'RECT',
  'CIRCLE',
  'LINE',
  'ARROW',
  'TEXT',
  'STICKY',
  'IMAGE',
] as const;
export type CanvasObjectType = (typeof CANVAS_OBJECT_TYPES)[number];

export const IMAGE_LIMITS = {
  MAX_BYTES: 5 * 1024 * 1024,
  MAX_DIMENSION: 4096,
  ALLOWED_MIME_TYPES: ['image/png', 'image/jpeg', 'image/webp'] as const,
} as const;
export type AllowedImageMimeType = (typeof IMAGE_LIMITS.ALLOWED_MIME_TYPES)[number];

export const PRESENCE_STATUSES = ['EDITING', 'VIEWING'] as const;
export type PresenceStatus = (typeof PRESENCE_STATUSES)[number];

export const WORKSPACE_PERMISSIONS = [
  'workspace:read',
  'workspace:update',
  'workspace:delete',
  'ownership:transfer',
  'member:invite',
  'member:manage',
  'member:leave',
  'canvas:read',
  'canvas:write',
  'version:read',
  'comment:create',
  'comment:resolve',
  'comment:moderate',
  'cursor:emit',
] as const;
export type WorkspacePermission = (typeof WORKSPACE_PERMISSIONS)[number];

const ROLE_PERMISSION_MATRIX: Record<WorkspaceRole, readonly WorkspacePermission[]> = {
  OWNER: [
    'workspace:read',
    'workspace:update',
    'workspace:delete',
    'ownership:transfer',
    'member:invite',
    'member:manage',
    'canvas:read',
    'canvas:write',
    'version:read',
    'comment:create',
    'comment:resolve',
    'comment:moderate',
    'cursor:emit',
  ],
  EDITOR: [
    'workspace:read',
    'member:leave',
    'canvas:read',
    'canvas:write',
    'version:read',
    'comment:create',
    'comment:resolve',
    'cursor:emit',
  ],
  VIEWER: [
    'workspace:read',
    'member:leave',
    'canvas:read',
    'version:read',
    'comment:create',
    'cursor:emit',
  ],
};

/**
 * Central RBAC helper used identically on REST routes, Socket.IO handlers, and UI controls.
 * Owners must transfer ownership or delete the workspace rather than leaving orphaned data.
 */
export function hasWorkspacePermission(
  role: WorkspaceRole | null | undefined,
  permission: WorkspacePermission,
  visibility?: WorkspaceVisibility,
): boolean {
  if (!role) {
    return visibility === 'PUBLIC' && (permission === 'workspace:read' || permission === 'canvas:read');
  }
  return ROLE_PERMISSION_MATRIX[role].includes(permission);
}

export const WORKSPACE_COVER_KEYS = [
  'design-pink',
  'alpha-sky',
  'study-lavender',
  'creative-ice',
  'sunset-peach',
  'mint-breeze',
] as const;
export type WorkspaceCoverKey = (typeof WORKSPACE_COVER_KEYS)[number];

export const CANVAS_COLOR_PALETTE = [
  '#111837', // Deep Navy
  '#7C3AED', // Violet
  '#A78BFA', // Soft Lavender
  '#60A5FA', // Sky Blue
  '#F472B6', // Pastel Pink
  '#34D399', // Mint Green
  '#FBBF24', // Warm Amber
  '#FB7185', // Coral Rose
] as const;

export const STICKY_NOTE_COLORS = [
  '#FCE7F3', // Blush Pink
  '#EDE9FE', // Soft Lavender
  '#DBEAFE', // Airy Sky
  '#DCFCE7', // Soft Mint
  '#FEF3C7', // Pale Butter
] as const;

export const COLLABORATOR_CURSOR_COLORS = [
  '#F472B6',
  '#8B5CF6',
  '#3B82F6',
  '#10B981',
  '#F59E0B',
  '#EC4899',
  '#6366F1',
  '#14B8A6',
] as const;

export const CANVAS_STROKE_WIDTHS = [2, 4, 6, 10] as const;

export const SYNC_LIMITS = {
  CURSOR_THROTTLE_MS: 40, // 25Hz max
  STROKE_PREVIEW_THROTTLE_MS: 35,
  DRAG_PREVIEW_THROTTLE_MS: 50,
  CURSOR_STALE_MS: 10_000,
  PREVIEW_STALE_MS: 10_000,
  MAX_TRANSFORM_PREVIEW_ITEMS: 50,
  MAX_ACTIVE_REMOTE_PREVIEWS: 64,
  DB_FLUSH_DEBOUNCE_MS: 750,
  DB_FLUSH_MAX_WAIT_MS: 2000,
  MAX_OPS_PER_BATCH: 100,
  MAX_OPS_PAYLOAD_BYTES: 512_000,
  MAX_RECEIPT_RESPONSE_BYTES: 600_000,
  IDEMPOTENCY_TTL_HOURS: 24,
  MAX_CANVAS_OPS_USER_RATE_PER_MIN: 120,
  MAX_CANVAS_OPS_DOC_RATE_PER_MIN: 300,
  FOREGROUND_SYNC_INTERVAL_MS: 30_000,
  REFOCUS_SYNC_MIN_IDLE_MS: 5_000,
  MAX_BUFFERED_REVISIONS: 32,
  MAX_BUFFERED_REVISION_BYTES: 2_000_000,
  BUFFER_STALE_MS: 3_000,
  SYNC_RETRY_BACKOFF_MS: [1000, 2000, 4000, 8000, 30_000] as const,
  CANVAS_OPS_ACK_TIMEOUT_MS: 35_000,
  SYNC_RETRY_JITTER_FACTOR: 0.25,
  OFFLINE_REFRESH_THRESHOLD_MS: 10 * 60 * 1000,
  OUTCOME_UNKNOWN_WARN_MS: 60_000,
  MAX_RECONNECT_ATTEMPTS: 8,
  MAX_FREEHAND_POINTS: 2000,
  MAX_TEXT_LENGTH: 4000,
  MAX_CANVAS_COORD: 50000,
  MAX_OBJECT_SIZE: 20000,
  RECONNECT_FULL_SYNC_GAP: 250,
} as const;

export const CANVAS_SYNC_REQUIRED_REASONS = [
  'VERSION_RESTORED',
  'DOCUMENT_UPDATED',
  'BATCH_TOO_LARGE',
] as const;
export type CanvasSyncRequiredReason = (typeof CANVAS_SYNC_REQUIRED_REASONS)[number];

export const PREVIEW_PHASES = ['start', 'update', 'end', 'cancel'] as const;
export type PreviewPhase = (typeof PREVIEW_PHASES)[number];

export interface TemplateMetadata {
  key: string;
  name: string;
  category: string;
  description: string;
  coverKey: WorkspaceCoverKey;
}

export const STARTER_TEMPLATES: readonly TemplateMetadata[] = [
  {
    key: 'brainstorming-board',
    name: 'Brainstorming Board',
    category: 'Ideation',
    description: 'Cluster raw ideas with pastel sticky notes and thematic zones.',
    coverKey: 'design-pink',
  },
  {
    key: 'project-planning',
    name: 'Project Planning',
    category: 'Product',
    description: 'Map milestones, owners, sprints, and blockers on a shared board.',
    coverKey: 'alpha-sky',
  },
  {
    key: 'mind-map',
    name: 'Mind Map',
    category: 'Strategy',
    description: 'Branch concepts radially with connected arrows and clear hierarchy.',
    coverKey: 'study-lavender',
  },
  {
    key: 'study-planner',
    name: 'Study Planner',
    category: 'Education',
    description: 'Organize weekly modules, exam checkpoints, and study notes together.',
    coverKey: 'creative-ice',
  },
  {
    key: 'team-meeting',
    name: 'Team Meeting',
    category: 'Operations',
    description: 'Run agendas, live notes, decisions, and action items in real time.',
    coverKey: 'sunset-peach',
  },
  {
    key: 'design-thinking',
    name: 'Design Thinking',
    category: 'Design',
    description: 'Walk through Empathize, Define, Ideate, Prototype, and Test stages.',
    coverKey: 'design-pink',
  },
  {
    key: 'flowchart',
    name: 'Flowchart',
    category: 'Engineering',
    description: 'Diagram system architecture, user journeys, and decision flows.',
    coverKey: 'mint-breeze',
  },
] as const;

export const INVITE_LIMITS = {
  DEFAULT_EXPIRY_HOURS: 168,
  MAX_EXPIRY_HOURS: 720,
  DEFAULT_LINK_MAX_USES: 10,
  MAX_USES_CAP: 100,
} as const;

export const COMMENT_REACTIONS = ['👍', '❤️', '🎉', '🤔', '👀'] as const;
export type CommentReactionEmoji = (typeof COMMENT_REACTIONS)[number];

export const COMMENT_LIMITS = {
  MAX_BODY_LENGTH: 1500,
  MAX_LIST_LIMIT: 200,
} as const;

export const BOARD_VERSION_REASONS = ['MANUAL', 'AUTO', 'PRE_RESTORE', 'RESTORE'] as const;
export type BoardVersionReason = (typeof BOARD_VERSION_REASONS)[number];

export const VERSION_LIMITS = {
  MAX_PER_DOCUMENT: 50,
  AUTO_INTERVAL_REVISIONS: 25,
  MAX_LABEL_LENGTH: 120,
  MAX_SNAPSHOT_BYTES: 5 * 1024 * 1024,
} as const;

export function getWorkspaceRoom(workspaceId: string): string {
  return `workspace:${workspaceId}`;
}

export function getDocumentRoom(documentId: string): string {
  return `document:${documentId}`;
}

export function getUserRoom(userId: string): string {
  return `user:${userId}`;
}

export * from './templates.js';
