import type { CorsOptions } from 'cors';
import { env } from './env.js';
import { AppError } from '../utils/AppError.js';

export const corsOptions: CorsOptions = {
  origin(origin, callback) {
    // Allow same-origin / server-to-server / curl requests with no Origin header.
    if (!origin) {
      callback(null, true);
      return;
    }
    if (env.allowedOrigins.includes(origin)) {
      callback(null, true);
      return;
    }
    callback(new AppError(403, 'CORS_ORIGIN_DENIED', `Origin not allowed: ${origin}`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};
