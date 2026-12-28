import type { UserDTO, WorkspaceRole, WorkspaceVisibility } from '@synclayer/shared';

export interface RequestAuthContext {
  userId: string;
  sessionId: string;
  user: UserDTO;
}

export interface RequestWorkspaceContext {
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
}

declare global {
  namespace Express {
    interface Request {
      auth?: RequestAuthContext;
      workspace?: RequestWorkspaceContext;
      workspaceRole?: WorkspaceRole | null;
    }
    interface Locals {
      validatedQuery?: unknown;
    }
  }
}

export {};
