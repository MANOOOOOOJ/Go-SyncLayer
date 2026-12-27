import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import type {
  ClientToServerEvents,
  InterServerEvents,
  ServerToClientEvents,
  SocketData,
} from '@synclayer/shared';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

export type TypedSocketIOServer = SocketIOServer<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

/**
 * Phase 1 Socket.IO gateway shell.
 * Authentication handshake, workspace room authorization, live drawing sync,
 * cursors, and coalesced DB persistence will be added in Phases 7-8.
 */
export function createSocketServer(httpServer: HttpServer): TypedSocketIOServer {
  const io: TypedSocketIOServer = new SocketIOServer(httpServer, {
    cors: {
      origin: env.allowedOrigins,
      credentials: true,
    },
    transports: ['websocket', 'polling'],
  });

  io.on('connection', (socket) => {
    logger.info('Socket client connected (phase 1 shell)', { socketId: socket.id });

    socket.on('disconnect', (reason) => {
      logger.info('Socket client disconnected', { socketId: socket.id, reason });
    });
  });

  return io;
}
