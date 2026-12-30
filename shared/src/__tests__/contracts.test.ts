import { describe, expect, it } from 'vitest';
import {
  CANVAS_SYNC_REQUIRED_REASONS,
  COMMENT_REACTIONS,
  STARTER_TEMPLATES,
  SYNC_LIMITS,
  TEMPLATE_BLUEPRINTS,
  VERSION_LIMITS,
  areNormalizedCreateIntentsEqual,
  boardVersionSnapshotSchema,
  buildCompactReceipt,
  canonicalJSON,
  canonicalizeBatchOpsPayload,
  canvasObjectPropsSchema,
  canvasOpSchema,
  canvasOpsBatchSchema,
  canvasOpsPayloadSchema,
  changePasswordSchema,
  createCommentSchema,
  createVersionSchema,
  cursorMovePayloadSchema,
  documentQuerySchema,
  exploreQuerySchema,
  getUtf8ByteLength,
  hasWorkspacePermission,
  imagePropsSchema,
  invitationTokenBodySchema,
  isCompactReceipt,
  listCommentsQuerySchema,
  listWorkspacesQuerySchema,
  presenceStatusPayloadSchema,
  registerSchema,
  restoreVersionSchema,
  serializeReceiptWithBound,
  strokePreviewPayloadSchema,
  toggleReactionSchema,
  transferOwnershipSchema,
  transformPreviewPayloadSchema,
  updateCommentSchema,
  updateDocumentSchema,
  updateProfileSchema,
  validateCanvasObjectPropsByType,
  versionParamSchema,
  workspaceJoinPayloadSchema,
  workspaceLeavePayloadSchema,
} from '../index.js';

describe('@synclayer/shared contracts', () => {
  it('enforces the RBAC matrix for roles and public visibility', () => {
    expect(hasWorkspacePermission('OWNER', 'workspace:delete')).toBe(true);
    expect(hasWorkspacePermission('OWNER', 'member:leave')).toBe(false);
    expect(hasWorkspacePermission('EDITOR', 'canvas:write')).toBe(true);
    expect(hasWorkspacePermission('EDITOR', 'workspace:delete')).toBe(false);
    expect(hasWorkspacePermission('VIEWER', 'canvas:read')).toBe(true);
    expect(hasWorkspacePermission('VIEWER', 'canvas:write')).toBe(false);
    expect(hasWorkspacePermission(null, 'workspace:read', 'PUBLIC')).toBe(true);
    expect(hasWorkspacePermission(null, 'canvas:write', 'PUBLIC')).toBe(false);
    expect(hasWorkspacePermission(null, 'workspace:read', 'PRIVATE')).toBe(false);
  });

  it('includes all 7 starter templates', () => {
    expect(STARTER_TEMPLATES).toHaveLength(7);
  });

  it('validates registration input and rejects weak passwords', () => {
    expect(
      registerSchema.safeParse({
        name: 'Aarav',
        email: 'aarav@example.com',
        password: 'Password123',
      }).success,
    ).toBe(true);

    expect(
      registerSchema.safeParse({
        name: 'A',
        email: 'not-an-email',
        password: 'short',
      }).success,
    ).toBe(false);
  });

  it('validates canvas CREATE ops and rejects non-finite coordinates', () => {
    const valid = canvasOpSchema.safeParse({
      kind: 'CREATE',
      object: {
        id: '11111111-1111-4111-8111-111111111111',
        documentId: '22222222-2222-4222-8222-222222222222',
        type: 'RECT',
        x: 100,
        y: 120,
        width: 240,
        height: 160,
        rotation: 0,
        zIndex: 1,
        props: {
          stroke: '#111837',
          fill: '#FCE7F3',
          strokeWidth: 2,
          cornerRadius: 12,
        },
        version: 1,
        deletedAt: null,
      },
    });
    expect(valid.success).toBe(true);

    const invalid = canvasOpSchema.safeParse({
      kind: 'UPDATE',
      objectId: '11111111-1111-4111-8111-111111111111',
      baseVersion: 1,
      patch: { x: Number.POSITIVE_INFINITY },
    });
    expect(invalid.success).toBe(false);
  });

  it('validates changePasswordSchema and rejects unsafe avatarUrl protocols', () => {
    expect(
      changePasswordSchema.safeParse({
        currentPassword: 'OldPassword1',
        newPassword: 'NewPassword2',
      }).success,
    ).toBe(true);

    expect(
      changePasswordSchema.safeParse({
        currentPassword: 'SamePassword1',
        newPassword: 'SamePassword1',
      }).success,
    ).toBe(false);

    expect(updateProfileSchema.safeParse({ avatarUrl: 'https://example.com/a.png' }).success).toBe(
      true,
    );
    expect(updateProfileSchema.safeParse({ avatarUrl: null }).success).toBe(true);
    expect(updateProfileSchema.safeParse({ avatarUrl: 'javascript:alert(1)' }).success).toBe(false);
    expect(updateProfileSchema.safeParse({ avatarUrl: 'data:text/html,hi' }).success).toBe(false);
  });

  it('validates ownership transfer permission, Phase 5 query/invite schemas, and all 7 template blueprints', () => {
    expect(hasWorkspacePermission('OWNER', 'ownership:transfer')).toBe(true);
    expect(hasWorkspacePermission('EDITOR', 'ownership:transfer')).toBe(false);
    expect(hasWorkspacePermission('VIEWER', 'ownership:transfer')).toBe(false);
    expect(hasWorkspacePermission(null, 'ownership:transfer', 'PUBLIC')).toBe(false);

    expect(
      transferOwnershipSchema.safeParse({ newOwnerUserId: '11111111-1111-4111-8111-111111111111' })
        .success,
    ).toBe(true);
    expect(transferOwnershipSchema.safeParse({ newOwnerUserId: 'not-a-uuid' }).success).toBe(false);

    expect(invitationTokenBodySchema.safeParse({ token: 'a'.repeat(32) }).success).toBe(true);
    expect(invitationTokenBodySchema.safeParse({ token: 'short' }).success).toBe(false);

    expect(listWorkspacesQuerySchema.safeParse({ page: '2', limit: '10', sort: 'name' }).success).toBe(true);
    expect(listWorkspacesQuerySchema.safeParse({ limit: '500' }).success).toBe(false);
    expect(exploreQuerySchema.safeParse({ sort: 'members', limit: '12' }).success).toBe(true);
    expect(exploreQuerySchema.safeParse({ limit: '100' }).success).toBe(false);

    for (const tpl of STARTER_TEMPLATES) {
      const blueprints = TEMPLATE_BLUEPRINTS[tpl.key];
      expect(blueprints, `missing blueprint for ${tpl.key}`).toBeDefined();
      expect(blueprints!.length).toBeGreaterThan(0);
      for (const obj of blueprints!) {
        expect(canvasObjectPropsSchema.safeParse(obj.props).success).toBe(true);
        expect(validateCanvasObjectPropsByType(obj.type, obj.props).success).toBe(true);
      }
    }
  });

  it('enforces per-type canvas props matching, batch caps, and document schemas (Phase 6A)', () => {
    // Cross-type mismatch rejected: RECT cannot accept TEXT props
    const mismatch = canvasOpSchema.safeParse({
      kind: 'CREATE',
      object: {
        id: '11111111-1111-4111-8111-111111111111',
        documentId: '22222222-2222-4222-8222-222222222222',
        type: 'RECT',
        x: 0,
        y: 0,
        width: 120,
        height: 80,
        rotation: 0,
        zIndex: 1,
        props: { text: 'oops', fill: '#111837', fontSize: 16 },
        version: 1,
        deletedAt: null,
      },
    });
    expect(mismatch.success).toBe(false);

    // Ensure STICKY textColor and 2-point FREEHAND opacity are never stripped by union order
    const stickyCreate = canvasOpSchema.safeParse({
      kind: 'CREATE',
      object: {
        id: '11111111-1111-4111-8111-111111111111',
        documentId: '22222222-2222-4222-8222-222222222222',
        type: 'STICKY',
        x: 10,
        y: 20,
        width: 180,
        height: 150,
        rotation: 0,
        zIndex: 1,
        props: { text: 'Hello', fill: '#FCE7F3', textColor: '#111837', fontSize: 15 },
        version: 1,
        deletedAt: null,
      },
    });
    expect(stickyCreate.success).toBe(true);
    if (stickyCreate.success && stickyCreate.data.kind === 'CREATE') {
      expect('textColor' in stickyCreate.data.object.props).toBe(true);
    }
    const stickyPatch = canvasObjectPropsSchema.safeParse({
      text: 'Hello',
      fill: '#FCE7F3',
      textColor: '#111837',
      fontSize: 15,
    });
    expect(stickyPatch.success).toBe(true);
    if (stickyPatch.success) expect('textColor' in stickyPatch.data).toBe(true);

    const shortFreehand = canvasObjectPropsSchema.safeParse({
      stroke: '#111837',
      strokeWidth: 2,
      points: [0, 0, 10, 10],
      opacity: 0.5,
      groupId: '44444444-4444-4444-8444-444444444444',
    });
    expect(shortFreehand.success).toBe(true);
    if (shortFreehand.success) {
      expect('opacity' in shortFreehand.data).toBe(true);
      expect(shortFreehand.data.groupId).toBe('44444444-4444-4444-8444-444444444444');
    }

    // groupId accepted on all 5 schemas and rejects non-UUID values (6E.1)
    const grp = '44444444-4444-4444-8444-444444444444';
    expect(
      validateCanvasObjectPropsByType('ARROW', {
        stroke: '#8B5CF6',
        strokeWidth: 2,
        points: [0, 0, 40, 40],
        groupId: grp,
      }).success,
    ).toBe(true);
    expect(
      validateCanvasObjectPropsByType('RECT', {
        stroke: '#111837',
        fill: '#EDE9FE',
        strokeWidth: 2,
        groupId: 'not-a-uuid',
      }).success,
    ).toBe(false);
    expect(
      validateCanvasObjectPropsByType('STICKY', {
        text: 'Grouped',
        fill: '#FCE7F3',
        textColor: '#111837',
        fontSize: 15,
        groupId: grp,
      }).success,
    ).toBe(true);

    // ARROW requires exactly 4-coordinate connector tuple
    expect(
      validateCanvasObjectPropsByType('ARROW', {
        stroke: '#8B5CF6',
        strokeWidth: 2,
        points: [0, 0, 10, 10, 20, 20],
      }).success,
    ).toBe(false);

    // Document query & metadata update schemas
    expect(documentQuerySchema.safeParse({ sinceRevision: '12' }).success).toBe(true);
    expect(documentQuerySchema.safeParse({ sinceRevision: '-1' }).success).toBe(false);
    expect(updateDocumentSchema.safeParse({ gridEnabled: false }).success).toBe(true);
    expect(
      updateDocumentSchema.safeParse({ viewport: { x: 0, y: 0, scale: 10 } }).success,
    ).toBe(false);

    // Batch schema caps at 100 ops
    expect(
      canvasOpsBatchSchema.safeParse({
        clientBatchId: '33333333-3333-4333-8333-333333333333',
        baseRevision: 0,
        ops: [],
      }).success,
    ).toBe(false);
    expect(
      canvasOpsBatchSchema.safeParse({
        clientBatchId: '33333333-3333-4333-8333-333333333333',
        baseRevision: 0,
        ops: Array.from({ length: 101 }, () => ({
          kind: 'DELETE' as const,
          objectId: '11111111-1111-4111-8111-111111111111',
          baseVersion: 1,
        })),
      }).success,
    ).toBe(false);
  });

  it('enforces comment permissions, allowlisted reactions, and anchor validation (Phase 6E.2)', () => {
    expect(hasWorkspacePermission('OWNER', 'comment:create')).toBe(true);
    expect(hasWorkspacePermission('OWNER', 'comment:resolve')).toBe(true);
    expect(hasWorkspacePermission('OWNER', 'comment:moderate')).toBe(true);
    expect(hasWorkspacePermission('EDITOR', 'comment:create')).toBe(true);
    expect(hasWorkspacePermission('EDITOR', 'comment:resolve')).toBe(true);
    expect(hasWorkspacePermission('EDITOR', 'comment:moderate')).toBe(false);
    expect(hasWorkspacePermission('VIEWER', 'comment:create')).toBe(true);
    expect(hasWorkspacePermission('VIEWER', 'comment:resolve')).toBe(false);
    expect(hasWorkspacePermission('VIEWER', 'comment:moderate')).toBe(false);
    expect(hasWorkspacePermission('VIEWER', 'canvas:write')).toBe(false);
    expect(hasWorkspacePermission(null, 'comment:create', 'PUBLIC')).toBe(false);

    expect(createCommentSchema.safeParse({ body: '  Looks clean!  ' }).success).toBe(true);
    expect(createCommentSchema.safeParse({ body: '   ' }).success).toBe(false);
    expect(
      createCommentSchema.safeParse({
        body: 'Pinned note',
        anchorX: 120,
        anchorY: 240,
      }).success,
    ).toBe(true);
    expect(
      createCommentSchema.safeParse({
        body: 'Missing anchorY',
        anchorX: 120,
      }).success,
    ).toBe(false);
    expect(
      createCommentSchema.safeParse({
        body: 'Reply with pin invalid',
        parentId: '11111111-1111-4111-8111-111111111111',
        anchorX: 10,
        anchorY: 20,
      }).success,
    ).toBe(false);
    expect(
      createCommentSchema.safeParse({
        body: 'Both object and pin invalid',
        objectId: '22222222-2222-4222-8222-222222222222',
        anchorX: 10,
        anchorY: 20,
      }).success,
    ).toBe(false);

    expect(updateCommentSchema.safeParse({ body: 'Updated text' }).success).toBe(true);
    expect(listCommentsQuerySchema.safeParse({ filter: 'open' }).success).toBe(true);
    expect(listCommentsQuerySchema.safeParse({ filter: 'invalid' }).success).toBe(false);

    for (const emoji of COMMENT_REACTIONS) {
      expect(toggleReactionSchema.safeParse({ emoji }).success).toBe(true);
    }
    expect(toggleReactionSchema.safeParse({ emoji: '🔥' }).success).toBe(false);
  });

  it('validates IMAGE props strictly and rejects base64 or oversized dimensions (Phase 6E.3)', () => {
    const assetId = '55555555-5555-4555-8555-555555555555';
    const groupId = '66666666-6666-4666-8666-666666666666';

    expect(
      imagePropsSchema.safeParse({
        assetId,
        naturalWidth: 1200,
        naturalHeight: 800,
        opacity: 0.9,
        alt: 'Architecture diagram',
        groupId,
      }).success,
    ).toBe(true);

    // Reject extra fields (e.g. inline base64 data) via .strict()
    expect(
      imagePropsSchema.safeParse({
        assetId,
        naturalWidth: 100,
        naturalHeight: 100,
        dataUrl: 'data:image/png;base64,AAAA',
      }).success,
    ).toBe(false);

    // Reject >4096 dimensions and non-UUID assetId
    expect(
      imagePropsSchema.safeParse({ assetId, naturalWidth: 5000, naturalHeight: 100 }).success,
    ).toBe(false);
    expect(
      validateCanvasObjectPropsByType('IMAGE', {
        assetId: 'not-a-uuid',
        naturalWidth: 100,
        naturalHeight: 100,
      }).success,
    ).toBe(false);

    // Discriminated union CREATE op accepts IMAGE
    expect(
      canvasOpSchema.safeParse({
        kind: 'CREATE',
        object: {
          id: '77777777-7777-4777-8777-777777777777',
          documentId: '22222222-2222-4222-8222-222222222222',
          type: 'IMAGE',
          x: 40,
          y: 80,
          width: 300,
          height: 200,
          rotation: 0,
          zIndex: 5,
          props: { assetId, naturalWidth: 600, naturalHeight: 400, alt: 'Diagram' },
          version: 1,
          deletedAt: null,
        },
      }).success,
    ).toBe(true);
  });

  it('enforces member-only version permissions and snapshot validation (Phase 6E.5)', () => {
    expect(VERSION_LIMITS.MAX_PER_DOCUMENT).toBe(50);
    expect(VERSION_LIMITS.AUTO_INTERVAL_REVISIONS).toBe(25);
    expect(hasWorkspacePermission('OWNER', 'version:read')).toBe(true);
    expect(hasWorkspacePermission('EDITOR', 'version:read')).toBe(true);
    expect(hasWorkspacePermission('VIEWER', 'version:read')).toBe(true);
    // Signed-out visitors and non-members have NO version history access even on PUBLIC boards.
    expect(hasWorkspacePermission(null, 'version:read', 'PUBLIC')).toBe(false);
    expect(hasWorkspacePermission(null, 'version:read', 'PRIVATE')).toBe(false);

    expect(createVersionSchema.safeParse({ label: '  Sprint 4 milestone  ' }).success).toBe(true);
    expect(createVersionSchema.safeParse({ label: '   ' }).success).toBe(false);
    expect(createVersionSchema.safeParse({ label: 'x'.repeat(121) }).success).toBe(false);

    expect(restoreVersionSchema.safeParse({ expectedRevision: 0 }).success).toBe(true);
    expect(restoreVersionSchema.safeParse({ expectedRevision: -1 }).success).toBe(false);
    expect(
      versionParamSchema.safeParse({
        id: '11111111-1111-4111-8111-111111111111',
        docId: '22222222-2222-4222-8222-222222222222',
        versionId: '33333333-3333-4333-8333-333333333333',
      }).success,
    ).toBe(true);

    expect(
      boardVersionSnapshotSchema.safeParse({
        schemaVersion: 1,
        gridEnabled: true,
        objects: [
          {
            id: '44444444-4444-4444-8444-444444444444',
            type: 'RECT',
            x: 10,
            y: 20,
            width: 100,
            height: 80,
            rotation: 0,
            zIndex: 1,
            props: { stroke: '#111837', fill: '#EDE9FE', strokeWidth: 2 },
          },
        ],
      }).success,
    ).toBe(true);

    // Rejects wrong schemaVersion or mismatched type <-> props inside stored snapshot.
    expect(
      boardVersionSnapshotSchema.safeParse({
        schemaVersion: 2,
        gridEnabled: true,
        objects: [],
      }).success,
    ).toBe(false);
    expect(
      boardVersionSnapshotSchema.safeParse({
        schemaVersion: 1,
        gridEnabled: true,
        objects: [
          {
            id: '44444444-4444-4444-8444-444444444444',
            type: 'IMAGE',
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            rotation: 0,
            zIndex: 1,
            props: { text: 'not an image' },
          },
        ],
      }).success,
    ).toBe(false);
  });

  it('validates Phase 7A socket room/presence payloads strictly and rejects spoofed fields', () => {
    const workspaceId = '11111111-1111-4111-8111-111111111111';
    const documentId = '22222222-2222-4222-8222-222222222222';

    expect(workspaceJoinPayloadSchema.safeParse({ workspaceId }).success).toBe(true);
    expect(workspaceJoinPayloadSchema.safeParse({ workspaceId, documentId }).success).toBe(true);
    expect(workspaceJoinPayloadSchema.safeParse({ workspaceId: 'not-a-uuid' }).success).toBe(false);
    // Reject spoofed identity, role, or arbitrary room fields
    expect(
      workspaceJoinPayloadSchema.safeParse({
        workspaceId,
        room: 'workspace:other',
      }).success,
    ).toBe(false);
    expect(
      workspaceJoinPayloadSchema.safeParse({
        workspaceId,
        userId: '33333333-3333-4333-8333-333333333333',
        role: 'OWNER',
      }).success,
    ).toBe(false);

    expect(workspaceLeavePayloadSchema.safeParse({ workspaceId }).success).toBe(true);
    expect(
      workspaceLeavePayloadSchema.safeParse({ workspaceId, room: 'document:other' }).success,
    ).toBe(false);

    expect(
      presenceStatusPayloadSchema.safeParse({ workspaceId, status: 'EDITING' }).success,
    ).toBe(true);
    expect(
      presenceStatusPayloadSchema.safeParse({ workspaceId, status: 'VIEWING' }).success,
    ).toBe(true);
    expect(
      presenceStatusPayloadSchema.safeParse({ workspaceId, status: 'ADMIN' }).success,
    ).toBe(false);
    expect(
      presenceStatusPayloadSchema.safeParse({
        workspaceId,
        status: 'EDITING',
        userId: '33333333-3333-4333-8333-333333333333',
        name: 'Spoofed',
      }).success,
    ).toBe(false);
  });

  it('validates Phase 7B cursor, stroke, and transform preview schemas strictly', () => {
    const docId = '22222222-2222-4222-8222-222222222222';
    const strokeId = '33333333-3333-4333-8333-333333333333';
    const objId = '44444444-4444-4444-8444-444444444444';

    expect(
      cursorMovePayloadSchema.safeParse({
        documentId: docId,
        x: 120.5,
        y: -40,
        tool: 'FREEHAND',
        isDrawing: true,
      }).success,
    ).toBe(true);
    // Reject spoofed identity / room on cursor:move
    expect(
      cursorMovePayloadSchema.safeParse({
        documentId: docId,
        x: 0,
        y: 0,
        tool: 'SELECT',
        isDrawing: false,
        userId: objId,
        color: '#000000',
      }).success,
    ).toBe(false);

    expect(
      strokePreviewPayloadSchema.safeParse({
        documentId: docId,
        strokeId,
        phase: 'update',
        seq: 1,
        tool: 'FREEHAND',
        points: [10, 20, 30, 40],
        stroke: '#7C3AED',
        strokeWidth: 4,
      }).success,
    ).toBe(true);
    // End/cancel allow empty points
    expect(
      strokePreviewPayloadSchema.safeParse({
        documentId: docId,
        strokeId,
        phase: 'cancel',
        seq: 2,
        tool: 'FREEHAND',
        points: [],
        stroke: '#7C3AED',
        strokeWidth: 4,
      }).success,
    ).toBe(true);
    // Reject odd point count, shape with !=4 coords, and oversized freehand
    expect(
      strokePreviewPayloadSchema.safeParse({
        documentId: docId,
        strokeId,
        phase: 'update',
        seq: 1,
        tool: 'FREEHAND',
        points: [1, 2, 3],
        stroke: '#7C3AED',
        strokeWidth: 4,
      }).success,
    ).toBe(false);
    expect(
      strokePreviewPayloadSchema.safeParse({
        documentId: docId,
        strokeId,
        phase: 'update',
        seq: 1,
        tool: 'RECT',
        points: [1, 2],
        stroke: '#7C3AED',
        strokeWidth: 4,
      }).success,
    ).toBe(false);
    expect(
      strokePreviewPayloadSchema.safeParse({
        documentId: docId,
        strokeId,
        phase: 'update',
        seq: 1,
        tool: 'FREEHAND',
        points: new Array(4002).fill(1),
        stroke: '#7C3AED',
        strokeWidth: 4,
      }).success,
    ).toBe(false);

    expect(
      transformPreviewPayloadSchema.safeParse({
        documentId: docId,
        phase: 'update',
        seq: 3,
        items: [{ objectId: objId, x: 50, y: 60, width: 120, height: 80, rotation: 15 }],
      }).success,
    ).toBe(true);
    expect(
      transformPreviewPayloadSchema.safeParse({
        documentId: docId,
        phase: 'update',
        seq: 3,
        items: [],
      }).success,
    ).toBe(false);
    expect(
      transformPreviewPayloadSchema.safeParse({
        documentId: docId,
        phase: 'end',
        seq: 4,
        items: [],
      }).success,
    ).toBe(true);
    expect(
      transformPreviewPayloadSchema.safeParse({
        documentId: docId,
        phase: 'update',
        seq: 3,
        items: [{ objectId: objId, x: 0, y: 0, room: 'document:other' }],
      }).success,
    ).toBe(false);
  });

  it('validates Phase 7C.1 strict canvas:ops schema, canonical JSON, CREATE equivalence, and receipt bounds', () => {
    const docId = '22222222-2222-4222-8222-222222222222';
    const objId = '11111111-1111-4111-8111-111111111111';
    const batchId = '33333333-3333-4333-8333-333333333333';
    const actorId = '44444444-4444-4444-8444-444444444444';
    const otherUserId = '55555555-5555-4555-8555-555555555555';

    expect(SYNC_LIMITS.MAX_OPS_PAYLOAD_BYTES).toBe(512_000);
    expect(SYNC_LIMITS.MAX_RECEIPT_RESPONSE_BYTES).toBe(600_000);
    expect(SYNC_LIMITS.IDEMPOTENCY_TTL_HOURS).toBe(24);
    expect(SYNC_LIMITS.FOREGROUND_SYNC_INTERVAL_MS).toBe(30_000);
    expect(SYNC_LIMITS.MAX_BUFFERED_REVISIONS).toBe(32);
    expect(SYNC_LIMITS.MAX_BUFFERED_REVISION_BYTES).toBe(2_000_000);
    expect(SYNC_LIMITS.BUFFER_STALE_MS).toBe(3_000);
    expect(SYNC_LIMITS.SYNC_RETRY_BACKOFF_MS).toEqual([1000, 2000, 4000, 8000, 30_000]);
    expect(CANVAS_SYNC_REQUIRED_REASONS).toEqual([
      'VERSION_RESTORED',
      'DOCUMENT_UPDATED',
      'BATCH_TOO_LARGE',
    ]);

    const createOp = {
      kind: 'CREATE' as const,
      object: {
        id: objId,
        documentId: docId,
        type: 'RECT' as const,
        x: 100,
        y: 120,
        width: 200,
        height: 150,
        rotation: -0,
        zIndex: 2,
        props: {
          strokeWidth: 2,
          fill: '#FCE7F3',
          stroke: '#111837',
          opacity: undefined,
        },
        version: 1,
        deletedAt: null,
      },
    };

    // Strict canvas:ops socket payload accepts valid batch and rejects spoofed fields
    expect(
      canvasOpsPayloadSchema.safeParse({
        documentId: docId,
        clientBatchId: batchId,
        baseRevision: 4,
        ops: [createOp],
      }).success,
    ).toBe(true);
    for (const extra of [
      { userId: actorId },
      { workspaceId: otherUserId },
      { actorId },
      { role: 'OWNER' },
      { revision: 99 },
    ]) {
      expect(
        canvasOpsPayloadSchema.safeParse({
          documentId: docId,
          clientBatchId: batchId,
          baseRevision: 4,
          ops: [createOp],
          ...extra,
        }).success,
      ).toBe(false);
    }

    // canonicalJSON recursively sorts keys, omits undefined, preserves null & array order, normalizes -0 -> 0
    expect(canonicalJSON({ b: 1, a: { z: null, y: undefined, x: -0 } })).toBe(
      '{"a":{"x":0,"z":null},"b":1}',
    );
    expect(canonicalJSON([2, 1, undefined])).toBe('[2,1,null]');
    expect(() => canonicalJSON(Number.NaN)).toThrow(TypeError);
    expect(() => canonicalJSON(Number.POSITIVE_INFINITY)).toThrow(TypeError);

    // canonicalizeBatchOpsPayload excludes baseRevision and ignores object key order
    const reordered = canonicalizeBatchOpsPayload([
      {
        kind: 'CREATE',
        object: {
          ...createOp.object,
          rotation: 0,
          props: { stroke: '#111837', fill: '#FCE7F3', strokeWidth: 2 },
        },
      },
    ]);
    expect(canonicalizeBatchOpsPayload([createOp])).toBe(reordered);

    // CREATE normalized equivalence (D1): exact match passes; ANY material difference fails
    const matchingExisting = {
      documentId: docId,
      type: 'RECT' as const,
      x: 100,
      y: 120,
      width: 200,
      height: 150,
      rotation: 0,
      zIndex: 2,
      props: { fill: '#FCE7F3', stroke: '#111837', strokeWidth: 2 },
      version: 1,
      createdById: actorId,
      deletedAt: null,
    };
    expect(areNormalizedCreateIntentsEqual(createOp, matchingExisting, docId, actorId)).toBe(true);
    // Tiny coordinate delta must NOT be coerced into equivalence
    expect(
      areNormalizedCreateIntentsEqual(createOp, { ...matchingExisting, x: 100.001 }, docId, actorId),
    ).toBe(false);
    expect(
      areNormalizedCreateIntentsEqual(createOp, { ...matchingExisting, version: 2 }, docId, actorId),
    ).toBe(false);
    expect(
      areNormalizedCreateIntentsEqual(
        createOp,
        { ...matchingExisting, createdById: otherUserId },
        docId,
        actorId,
      ),
    ).toBe(false);
    expect(
      areNormalizedCreateIntentsEqual(
        createOp,
        { ...matchingExisting, deletedAt: '2026-12-30T00:00:00.000Z' },
        docId,
        actorId,
      ),
    ).toBe(false);
    expect(
      areNormalizedCreateIntentsEqual(
        createOp,
        { ...matchingExisting, documentId: otherUserId },
        docId,
        actorId,
      ),
    ).toBe(false);
    expect(
      areNormalizedCreateIntentsEqual(
        createOp,
        { ...matchingExisting, type: 'CIRCLE' },
        docId,
        actorId,
      ),
    ).toBe(false);
    expect(
      areNormalizedCreateIntentsEqual(
        createOp,
        { ...matchingExisting, props: { fill: '#EDE9FE', stroke: '#111837', strokeWidth: 2 } },
        docId,
        actorId,
      ),
    ).toBe(false);

    // Array order matters (FREEHAND points [0, 0, 10, 20] !== [10, 20, 0, 0])
    const lineCreate = {
      kind: 'CREATE' as const,
      object: {
        ...createOp.object,
        type: 'FREEHAND' as const,
        props: { stroke: '#111837', strokeWidth: 2, points: [0, 0, 10, 20] },
      },
    };
    const swappedLine = {
      ...matchingExisting,
      type: 'FREEHAND' as const,
      props: { stroke: '#111837', strokeWidth: 2, points: [10, 20, 0, 0] },
    };
    expect(areNormalizedCreateIntentsEqual(lineCreate, swappedLine, docId, actorId)).toBe(false);

    // UTF-8 byte length accurately accounts for multi-byte emojis
    expect(getUtf8ByteLength('🎉')).toBe(4);
    expect(getUtf8ByteLength('🎉')).toBeGreaterThan('🎉'.length);

    // Enforced receipt byte cap downgrades oversized responses to compact receipt
    const smallResponse = {
      clientBatchId: batchId,
      documentRevision: 5,
      appliedObjects: [
        {
          ...matchingExisting,
          id: objId,
          revision: 5,
          updatedById: actorId,
          updatedAt: '2026-12-30T00:00:00.000Z',
        },
      ],
      rejected: [],
      replayed: false,
    };
    const smallSerialized = serializeReceiptWithBound(smallResponse);
    expect(smallSerialized.compact).toBe(false);
    expect(smallSerialized.byteLength).toBeLessThanOrEqual(SYNC_LIMITS.MAX_RECEIPT_RESPONSE_BYTES);

    const hugeText = 'x'.repeat(350_000);
    const hugeResponse = {
      clientBatchId: batchId,
      documentRevision: 6,
      appliedObjects: [
        {
          ...matchingExisting,
          id: objId,
          type: 'TEXT' as const,
          props: { text: hugeText, fill: '#111837', fontSize: 16 },
          revision: 6,
          updatedById: actorId,
          updatedAt: '2026-12-30T00:00:00.000Z',
        },
      ],
      rejected: [
        {
          objectId: otherUserId,
          reason: 'VERSION_CONFLICT' as const,
          message: 'Object modified',
          serverObject: {
            ...matchingExisting,
            id: otherUserId,
            type: 'TEXT' as const,
            props: { text: hugeText, fill: '#111837', fontSize: 16 },
            revision: 6,
            updatedById: actorId,
            updatedAt: '2026-12-30T00:00:00.000Z',
          },
        },
      ],
      replayed: false,
    };
    const hugeSerialized = serializeReceiptWithBound(hugeResponse);
    expect(hugeSerialized.compact).toBe(true);
    expect(hugeSerialized.byteLength).toBeLessThanOrEqual(SYNC_LIMITS.MAX_RECEIPT_RESPONSE_BYTES);
    const parsedCompact = JSON.parse(hugeSerialized.json);
    expect(isCompactReceipt(parsedCompact)).toBe(true);
    expect(isCompactReceipt(smallResponse)).toBe(false);
    expect(buildCompactReceipt(hugeResponse)).toEqual({
      compact: true,
      clientBatchId: batchId,
      documentRevision: 6,
      appliedObjectIds: [objId],
      rejected: [{ objectId: otherUserId, reason: 'VERSION_CONFLICT', message: 'Object modified' }],
    });
  });
});
