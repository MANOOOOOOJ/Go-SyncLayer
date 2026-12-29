import type { RequestHandler } from 'express';
import type {
  ApiSuccess,
  InvitationCreatedDTO,
  InvitationDTO,
  InvitationPreviewDTO,
  WorkspaceMemberDTO,
  WorkspaceRole,
} from '@synclayer/shared';
import {
  acceptInvitationByToken,
  createWorkspaceInvitation,
  leaveWorkspace,
  listWorkspaceInvitations,
  listWorkspaceMembers,
  previewInvitationByToken,
  removeWorkspaceMember,
  revokeWorkspaceInvitation,
  updateWorkspaceMemberRole,
} from '../services/invitation.service.js';
import {
  evictUserFromWorkspace,
  notifyWorkspaceRoleChanged,
} from '../socket/realtimeBus.js';
import { AppError } from '../utils/AppError.js';

export const listMembersController: RequestHandler = async (req, res) => {
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const members = await listWorkspaceMembers(req.workspace.id);
  const body: ApiSuccess<{ members: WorkspaceMemberDTO[] }> = { ok: true, data: { members } };
  res.status(200).json(body);
};

export const updateMemberRoleController: RequestHandler = async (req, res) => {
  if (!req.auth || !req.workspace) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  const { userId } = req.params as { userId: string };
  const { role } = req.body as { role: 'EDITOR' | 'VIEWER' };
  const member = await updateWorkspaceMemberRole(
    req.workspace.id,
    req.auth.userId,
    userId,
    role,
    req.workspace.isArchived,
  );
  await notifyWorkspaceRoleChanged(req.workspace.id, userId, role);
  const body: ApiSuccess<{ member: WorkspaceMemberDTO }> = { ok: true, data: { member } };
  res.status(200).json(body);
};

export const removeMemberController: RequestHandler = async (req, res) => {
  if (!req.auth || !req.workspace) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  const { userId } = req.params as { userId: string };
  await removeWorkspaceMember(
    req.workspace.id,
    req.auth.userId,
    userId,
    req.workspace.isArchived,
  );
  await evictUserFromWorkspace(req.workspace.id, userId, 'REMOVED');
  const body: ApiSuccess<{ removed: true }> = { ok: true, data: { removed: true } };
  res.status(200).json(body);
};

export const leaveWorkspaceController: RequestHandler = async (req, res) => {
  if (!req.auth || !req.workspace || !req.workspaceRole) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  }
  await leaveWorkspace(req.workspace.id, req.auth.userId, req.auth.user.name, req.workspaceRole);
  await evictUserFromWorkspace(req.workspace.id, req.auth.userId, 'LEFT');
  const body: ApiSuccess<{ left: true }> = { ok: true, data: { left: true } };
  res.status(200).json(body);
};

export const listInvitationsController: RequestHandler = async (req, res) => {
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const invitations = await listWorkspaceInvitations(req.workspace.id);
  const body: ApiSuccess<{ invitations: InvitationDTO[] }> = { ok: true, data: { invitations } };
  res.status(200).json(body);
};

export const createInvitationController: RequestHandler = async (req, res) => {
  if (!req.auth || !req.workspace) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  const created = await createWorkspaceInvitation(
    req.workspace.id,
    req.workspace.name,
    req.auth.userId,
    req.workspace.isArchived,
    req.body,
  );
  const body: ApiSuccess<InvitationCreatedDTO> = { ok: true, data: created };
  res.status(201).json(body);
};

export const revokeInvitationController: RequestHandler = async (req, res) => {
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const { inviteId } = req.params as { inviteId: string };
  await revokeWorkspaceInvitation(req.workspace.id, inviteId);
  const body: ApiSuccess<{ revoked: true }> = { ok: true, data: { revoked: true } };
  res.status(200).json(body);
};

export const previewInvitationController: RequestHandler = async (req, res) => {
  const { token } = req.body as { token: string };
  const preview = await previewInvitationByToken(token);
  const body: ApiSuccess<{ preview: InvitationPreviewDTO }> = { ok: true, data: { preview } };
  res.status(200).json(body);
};

export const acceptInvitationController: RequestHandler = async (req, res) => {
  if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  const { token } = req.body as { token: string };
  const result = await acceptInvitationByToken(token, {
    id: req.auth.userId,
    email: req.auth.user.email,
    name: req.auth.user.name,
  });
  const body: ApiSuccess<{ workspaceId: string; role: WorkspaceRole; alreadyMember: boolean }> = {
    ok: true,
    data: result,
  };
  res.status(200).json(body);
};
