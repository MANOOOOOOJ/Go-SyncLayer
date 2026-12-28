import type { UserDTO } from '@synclayer/shared';

export interface RequestAuthContext {
  userId: string;
  sessionId: string;
  user: UserDTO;
}

declare global {
  namespace Express {
    interface Request {
      auth?: RequestAuthContext;
    }
  }
}

export {};
