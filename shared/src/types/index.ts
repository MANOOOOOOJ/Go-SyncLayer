import type {
  AllowedImageMimeType,
  BoardVersionReason,
  CanvasObjectType,
  CanvasSyncRequiredReason,
  CommentReactionEmoji,
  InvitationRole,
  PlanTier,
  PresenceStatus,
  TemplateMetadata,
  TemplateObjectBlueprint,
  WorkspaceCoverKey,
  WorkspaceRole,
  WorkspaceVisibility,
} from '../constants/index.js';

// ---------- API Response Envelopes ----------

export interface ApiSuccess<T> {
  ok: true;
  data: T;
}

export interface ApiErrorBody {
  ok: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiErrorBody;

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// ---------- Health ----------

export type DatabaseHealthState = 'up' | 'down' | 'unconfigured';

export interface HealthStatusDTO {
  status: 'ok' | 'degraded' | 'draining';
  service: string;
  phase: number;
  environment: string;
  uptimeSeconds: number;
  timestamp: string;
  draining?: boolean;
  realtime: {
    transport: 'socket.io';
    connectedClients: number;
  };
  database: DatabaseHealthState;
  databaseNote?: string;
}

// ---------- Users & Auth ----------

export interface UserDTO {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  bio: string | null;
  jobTitle: string | null;
  planTier: PlanTier;
  createdAt: string;
}

export interface PublicUserDTO {
  id: string;
  name: string;
  avatarUrl: string | null;
  jobTitle: string | null;
}

export interface SessionDTO {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  isCurrent: boolean;
}

// ---------- Workspaces ----------

export interface WorkspaceSummaryDTO {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  coverKey: WorkspaceCoverKey | string;
  coverUrl: string | null;
  visibility: WorkspaceVisibility;
  templateKey: string | null;
  ownerId: string;
  isArchived: boolean;
  memberCount: number;
  myRole: WorkspaceRole | null;
  primaryDocumentId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspacePermissionsDTO {
  canUpdate: boolean;
  canDelete: boolean;
  canInvite: boolean;
  canManageMembers: boolean;
  canLeave: boolean;
  canTransferOwnership: boolean;
  canWriteCanvas: boolean;
}

export interface WorkspaceDetailDTO extends WorkspaceSummaryDTO {
  owner: PublicUserDTO;
  documents: Array<{
    id: string;
    title: string;
    updatedAt: string;
  }>;
  permissions: WorkspacePermissionsDTO;
}

export interface WorkspaceMemberDTO {
  id: string;
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  joinedAt: string;
  lastSeenAt: string | null;
  user: PublicUserDTO;
}

export interface InvitationDTO {
  id: string;
  workspaceId: string;
  inviteeEmail: string | null;
  role: InvitationRole;
  maxUses: number | null;
  usesCount: number;
  expiresAt: string;
  revokedAt: string | null;
  acceptedAt: string | null;
  createdAt: string;
}

export interface InvitationCreatedDTO {
  invitation: InvitationDTO;
  /** Raw token is returned ONCE at creation time and never stored or re-exposed. */
  rawToken: string;
  /** Uses URL hash fragment (`/invite#token=...`) so tokens are never sent in paths or query strings. */
  invitePath: string;
}

export type InvitationPreviewStatus = 'VALID' | 'EXPIRED' | 'REVOKED' | 'EXHAUSTED' | 'ARCHIVED';

export interface InvitationPreviewDTO {
  workspaceName: string;
  workspaceDescription: string | null;
  coverKey: string;
  visibility: WorkspaceVisibility;
  role: InvitationRole;
  requiresEmailMatch: boolean;
  maskedEmail: string | null;
  expiresAt: string;
  status: InvitationPreviewStatus;
}

export interface TemplateDetailDTO extends TemplateMetadata {
  objectCount: number;
  blueprints: readonly TemplateObjectBlueprint[];
}

// ---------- Canvas Objects & Sync Ops ----------

export interface FreehandProps {
  stroke: string;
  strokeWidth: number;
  points: number[]; // flattened [x1, y1, x2, y2, ...]
  opacity?: number;
  groupId?: string;
}

export interface ShapeProps {
  stroke: string;
  fill: string;
  strokeWidth: number;
  cornerRadius?: number;
  opacity?: number;
  groupId?: string;
}

export interface ConnectorProps {
  stroke: string;
  strokeWidth: number;
  points: [number, number, number, number];
  pointerLength?: number;
  pointerWidth?: number;
  groupId?: string;
}

export interface TextProps {
  text: string;
  fill: string;
  fontSize: number;
  fontFamily?: string;
  align?: 'left' | 'center' | 'right';
  groupId?: string;
}

export interface StickyProps {
  text: string;
  fill: string;
  textColor: string;
  fontSize: number;
  groupId?: string;
}

export interface ImageProps {
  assetId: string;
  naturalWidth: number;
  naturalHeight: number;
  opacity?: number;
  alt?: string;
  groupId?: string;
}

export type CanvasObjectProps =
  | FreehandProps
  | ShapeProps
  | ConnectorProps
  | TextProps
  | StickyProps
  | ImageProps;

export interface WorkspaceAssetDTO {
  id: string;
  workspaceId: string;
  mimeType: AllowedImageMimeType;
  byteSize: number;
  width: number;
  height: number;
  originalName: string;
  url: string;
  createdAt: string;
}

export interface CanvasObjectDTO {
  id: string;
  documentId: string;
  type: CanvasObjectType;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  zIndex: number;
  props: CanvasObjectProps;
  version: number;
  revision: number;
  createdById: string | null;
  updatedById: string | null;
  deletedAt: string | null;
  createdAt?: string;
  updatedAt: string;
}

export interface CanvasViewport {
  x: number;
  y: number;
  scale: number;
}

export interface CanvasDocumentDTO {
  id: string;
  workspaceId: string;
  title: string;
  gridEnabled: boolean;
  viewport: CanvasViewport | null;
  revision: number;
  updatedAt: string;
}

export type CanvasOpRejectReason =
  | 'VERSION_CONFLICT'
  | 'NOT_FOUND'
  | 'INVALID_OP'
  | 'TYPE_MISMATCH'
  | 'ID_CONFLICT'
  | 'DOCUMENT_MISMATCH'
  | 'ASSET_NOT_FOUND';

export interface CanvasOpRejectionDTO {
  objectId: string;
  reason: CanvasOpRejectReason;
  message: string;
  serverObject?: CanvasObjectDTO;
}

export interface DocumentSnapshotDTO {
  document: CanvasDocumentDTO;
  /** Active non-deleted objects on full load, or delta rows (including tombstones) when sinceRevision is set. */
  objects: CanvasObjectDTO[];
  isDelta: boolean;
  sinceRevision: number | null;
  workspace: {
    id: string;
    name: string;
    visibility: WorkspaceVisibility;
    isArchived: boolean;
    myRole: WorkspaceRole | null;
    canWrite: boolean;
  };
}

export interface ApplyCanvasOpsRequestDTO {
  clientBatchId: string;
  baseRevision: number;
  ops: CanvasOp[];
}

export interface ApplyCanvasOpsResponseDTO {
  clientBatchId: string;
  documentRevision: number;
  appliedObjects: CanvasObjectDTO[];
  rejected: CanvasOpRejectionDTO[];
  replayed: boolean;
  /** True when replaying a compacted receipt (>600 KB) whose DTOs were re-read from current DB rows. */
  receiptHydratedFromCurrent?: boolean;
}

export interface CompactCanvasOpReceiptDTO {
  compact: true;
  clientBatchId: string;
  documentRevision: number;
  appliedObjectIds: string[];
  rejected: Array<{
    objectId: string;
    reason: CanvasOpRejectReason;
    message: string;
  }>;
}

export type StoredCanvasOpReceiptDTO = ApplyCanvasOpsResponseDTO | CompactCanvasOpReceiptDTO;

export interface CanvasOpsSocketPayload {
  documentId: string;
  clientBatchId: string;
  baseRevision: number;
  ops: CanvasOp[];
}

export type CanvasOpsSocketErrorCode =
  | 'INVALID_PAYLOAD'
  | 'PAYLOAD_TOO_LARGE'
  | 'SESSION_REVOKED'
  | 'NOT_IN_DOCUMENT'
  | 'WORKSPACE_NOT_FOUND'
  | 'DOCUMENT_NOT_FOUND'
  | 'FORBIDDEN'
  | 'WORKSPACE_ARCHIVED'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'RATE_LIMITED'
  | 'SERVER_DRAINING'
  | 'INTERNAL_ERROR';

export interface CanvasOpsAppliedPayload {
  documentId: string;
  revision: number;
  actorId: string;
  clientBatchId: string;
  source: 'socket' | 'rest';
  /** Canonical accepted & committed DTOs only (incl. tombstones with deletedAt != null). */
  appliedObjects: CanvasObjectDTO[];
}

export interface CanvasSyncRequiredPayload {
  documentId: string;
  serverRevision: number;
  reason: CanvasSyncRequiredReason;
}

export type CanvasOp =
  | {
      kind: 'CREATE';
      object: Omit<CanvasObjectDTO, 'revision' | 'updatedAt' | 'createdById' | 'updatedById'>;
    }
  | {
      kind: 'UPDATE';
      objectId: string;
      baseVersion: number;
      patch: Partial<
        Pick<CanvasObjectDTO, 'x' | 'y' | 'width' | 'height' | 'rotation' | 'zIndex' | 'props'>
      >;
    }
  | {
      kind: 'DELETE';
      objectId: string;
      baseVersion: number;
    }
  | {
      kind: 'RESTORE';
      objectId: string;
      baseVersion: number;
    };

// ---------- Board Comments & Reactions (Phase 6E.2) ----------

export interface CommentReactionSummaryDTO {
  emoji: CommentReactionEmoji;
  count: number;
  reactedByMe: boolean;
}

export interface BoardCommentDTO {
  id: string;
  documentId: string;
  parentId: string | null;
  objectId: string | null;
  anchorX: number | null;
  anchorY: number | null;
  body: string;
  author: PublicUserDTO | null;
  resolvedAt: string | null;
  resolvedBy: PublicUserDTO | null;
  reactions: CommentReactionSummaryDTO[];
  replies?: BoardCommentDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface BoardCommentsListDTO {
  comments: BoardCommentDTO[];
  openCount: number;
  resolvedCount: number;
  totalThreads: number;
  permissions: {
    canComment: boolean;
    canResolve: boolean;
    canModerate: boolean;
  };
}

export interface CommentReactionsUpdatedDTO {
  commentId: string;
  reactions: CommentReactionSummaryDTO[];
}

// ---------- Board Version History (Phase 6E.5) ----------

export interface BoardVersionObjectSnapshot {
  id: string;
  type: CanvasObjectType;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  zIndex: number;
  props: CanvasObjectProps;
}

export interface BoardVersionSnapshotDTO {
  schemaVersion: 1;
  gridEnabled: boolean;
  objects: BoardVersionObjectSnapshot[];
}

export interface BoardVersionSummaryDTO {
  id: string;
  documentId: string;
  revision: number;
  label: string;
  reason: BoardVersionReason;
  objectCount: number;
  createdBy: PublicUserDTO | null;
  createdAt: string;
}

export interface BoardVersionsListDTO {
  versions: BoardVersionSummaryDTO[];
  maxPerDocument: number;
  autoIntervalRevisions: number;
  currentRevision: number;
}

export interface BoardVersionDetailDTO {
  version: BoardVersionSummaryDTO;
  snapshot: BoardVersionSnapshotDTO;
  currentRevision: number;
  missingAssetIds: string[];
  storageConfigured: boolean;
}

export interface RestoreBoardVersionResponseDTO {
  restoredVersion: BoardVersionSummaryDTO | null;
  preRestoreVersion: BoardVersionSummaryDTO | null;
  document: CanvasDocumentDTO;
  objects: CanvasObjectDTO[];
  skippedMissingImageIds: string[];
  noOp: boolean;
}

// ---------- Presence & Cursors ----------

export interface PresenceUserDTO {
  userId: string;
  name: string;
  avatarUrl: string | null;
  color: string;
  role: WorkspaceRole | 'GUEST';
  status: PresenceStatus;
  connectionCount: number;
  activeDocumentIds?: string[];
  lastActiveAt: string;
}

export interface CursorUpdatePayload {
  documentId: string;
  userId: string;
  socketId: string;
  name: string;
  avatarUrl: string | null;
  color: string;
  x: number;
  y: number;
  tool: string;
  isDrawing: boolean;
}

export interface CursorRemovePayload {
  documentId: string;
  userId: string;
  socketId: string;
}

export interface StrokePreviewPayload {
  documentId: string;
  strokeId: string;
  phase: 'start' | 'update' | 'end' | 'cancel';
  seq: number;
  tool: 'FREEHAND' | 'RECT' | 'CIRCLE' | 'LINE' | 'ARROW';
  points: number[];
  stroke: string;
  strokeWidth: number;
}

export interface StrokePreviewBroadcastPayload extends StrokePreviewPayload {
  userId: string;
  socketId: string;
  name: string;
  color: string;
}

export interface TransformPreviewItem {
  objectId: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
}

export interface TransformPreviewPayload {
  documentId: string;
  phase: 'start' | 'update' | 'end' | 'cancel';
  seq: number;
  items: TransformPreviewItem[];
}

export interface TransformPreviewBroadcastPayload extends TransformPreviewPayload {
  userId: string;
  socketId: string;
  name: string;
  color: string;
}

export interface PreviewClearPayload {
  documentId: string;
  userId: string;
  socketId: string;
}

// ---------- Activity & Notifications ----------

export type ActivityAction =
  | 'WORKSPACE_CREATED'
  | 'WORKSPACE_UPDATED'
  | 'MEMBER_JOINED'
  | 'MEMBER_LEFT'
  | 'MEMBER_ROLE_CHANGED'
  | 'DOCUMENT_CREATED'
  | 'DOCUMENT_EDITED'
  | 'OBJECT_ADDED'
  | 'OBJECT_UPDATED'
  | 'OBJECT_DELETED'
  | 'INVITATION_CREATED';

export interface ActivityLogDTO {
  id: string;
  workspaceId: string;
  actor: PublicUserDTO | null;
  action: ActivityAction;
  entityType: string;
  entityId: string | null;
  summary: string;
  createdAt: string;
}

export type NotificationType =
  | 'WORKSPACE_INVITE'
  | 'MEMBER_JOINED'
  | 'MEMBER_ROLE_CHANGED'
  | 'WORKSPACE_UPDATED'
  | 'COLLABORATION_ACTIVITY'
  | 'SYSTEM';

export interface NotificationDTO {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  linkPath: string | null;
  readAt: string | null;
  createdAt: string;
}

// ---------- Typed Socket.IO Event Maps ----------

export interface JoinWorkspaceAck {
  ok: boolean;
  error?: string;
  documentId?: string;
  revision?: number;
  onlineUsers?: PresenceUserDTO[];
}

export type CanvasOpsAck =
  | {
      ok: true;
      data: ApplyCanvasOpsResponseDTO;
    }
  | {
      ok: false;
      error: CanvasOpsSocketErrorCode | 'NOT_CONNECTED' | 'ACK_TIMEOUT';
      message: string;
      retryable: boolean;
    };

export interface ClientToServerEvents {
  'workspace:join': (
    payload: { workspaceId: string; documentId?: string },
    ack: (res: JoinWorkspaceAck) => void,
  ) => void;
  'workspace:leave': (payload: { workspaceId: string }) => void;
  'canvas:stroke_preview': (payload: StrokePreviewPayload) => void;
  'canvas:transform_preview': (payload: TransformPreviewPayload) => void;
  'canvas:ops': (
    payload: CanvasOpsSocketPayload,
    ack: (res: CanvasOpsAck) => void,
  ) => void;
  'cursor:move': (payload: {
    documentId: string;
    x: number;
    y: number;
    tool: string;
    isDrawing: boolean;
  }) => void;
  'presence:status': (payload: { workspaceId: string; status: PresenceStatus }) => void;
}

export interface ServerToClientEvents {
  'canvas:ops_applied': (payload: CanvasOpsAppliedPayload) => void;
  'canvas:stroke_preview': (payload: StrokePreviewBroadcastPayload) => void;
  'canvas:transform_preview': (payload: TransformPreviewBroadcastPayload) => void;
  'canvas:preview_clear': (payload: PreviewClearPayload) => void;
  'canvas:sync_required': (payload: CanvasSyncRequiredPayload) => void;
  'cursor:update': (payload: CursorUpdatePayload) => void;
  'cursor:remove': (payload: CursorRemovePayload) => void;
  'presence:update': (payload: { workspaceId: string; onlineUsers: PresenceUserDTO[] }) => void;
  'workspace:activity': (payload: ActivityLogDTO) => void;
  'workspace:member_changed': (payload: {
    workspaceId: string;
    action: 'JOINED' | 'LEFT' | 'ROLE_CHANGED' | 'REMOVED';
    userId: string;
    role?: WorkspaceRole;
  }) => void;
  'workspace:updated': (payload: WorkspaceSummaryDTO) => void;
  'notification:new': (payload: NotificationDTO) => void;
  'session:revoked': (payload: { code: string; message: string }) => void;
  'error:event': (payload: { code: string; message: string; refEvent?: string }) => void;
}

export interface InterServerEvents {
  ping: () => void;
}

export interface SocketData {
  userId: string;
  sessionId: string;
  sessionExpiresAt: number;
  userName: string;
  avatarUrl: string | null;
  joinedWorkspaces: Set<string>;
  joinedDocuments: Map<string, string>;
}
