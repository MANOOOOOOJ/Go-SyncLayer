import { describe, expect, it } from 'vitest';
import {
  STARTER_TEMPLATES,
  canvasOpSchema,
  changePasswordSchema,
  hasWorkspacePermission,
  registerSchema,
  updateProfileSchema,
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
});
