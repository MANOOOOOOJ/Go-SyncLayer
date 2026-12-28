import type { RequestHandler } from 'express';
import type {
  ApiSuccess,
  PaginatedResponse,
  WorkspaceDetailDTO,
  WorkspaceSummaryDTO,
} from '@synclayer/shared';
import {
  createWorkspace,
  deleteWorkspace,
  getWorkspaceDetail,
  listPublicWorkspaces,
  listUserWorkspaces,
  transferWorkspaceOwnership,
  updateWorkspace,
} from '../services/workspace.service.js';
import { AppError } from '../utils/AppError.js';

export const listWorkspacesController: RequestHandler = async (req, res) => {
  if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  const query = res.locals.validatedQuery as Parameters<typeof listUserWorkspaces>[1];
  const data = await listUserWorkspaces(req.auth.userId, query);
  const body: ApiSuccess<PaginatedResponse<WorkspaceSummaryDTO>> = { ok: true, data };
  res.status(200).json(body);
};

export const exploreWorkspacesController: RequestHandler = async (req, res) => {
  const query = res.locals.validatedQuery as Parameters<typeof listPublicWorkspaces>[1];
  const data = await listPublicWorkspaces(req.auth?.userId ?? null, query);
  const body: ApiSuccess<PaginatedResponse<WorkspaceSummaryDTO>> = { ok: true, data };
  res.status(200).json(body);
};

export const createWorkspaceController: RequestHandler = async (req, res) => {
  if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  const workspace = await createWorkspace(req.auth.userId, req.body);
  const body: ApiSuccess<{ workspace: WorkspaceDetailDTO }> = { ok: true, data: { workspace } };
  res.status(201).json(body);
};

export const getWorkspaceController: RequestHandler = async (req, res) => {
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const workspace = await getWorkspaceDetail(req.workspace.id, req.workspaceRole ?? null);
  const body: ApiSuccess<{ workspace: WorkspaceDetailDTO }> = { ok: true, data: { workspace } };
  res.status(200).json(body);
};

export const updateWorkspaceController: RequestHandler = async (req, res) => {
  if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const workspace = await updateWorkspace(
    req.workspace.id,
    req.auth.userId,
    req.workspace.isArchived,
    req.body,
  );
  const body: ApiSuccess<{ workspace: WorkspaceDetailDTO }> = { ok: true, data: { workspace } };
  res.status(200).json(body);
};

export const deleteWorkspaceController: RequestHandler = async (req, res) => {
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  await deleteWorkspace(req.workspace.id);
  const body: ApiSuccess<{ deleted: true }> = { ok: true, data: { deleted: true } };
  res.status(200).json(body);
};

export const transferOwnershipController: RequestHandler = async (req, res) => {
  if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const { newOwnerUserId } = req.body as { newOwnerUserId: string };
  const workspace = await transferWorkspaceOwnership(
    req.workspace.id,
    req.auth.userId,
    newOwnerUserId,
    req.workspace.isArchived,
  );
  const body: ApiSuccess<{ workspace: WorkspaceDetailDTO }> = { ok: true, data: { workspace } };
  res.status(200).json(body);
};
