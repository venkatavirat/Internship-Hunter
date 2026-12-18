import type { Server } from 'socket.io';
import { config } from '../config/env.js';
import { resolveSession } from './authService.js';
import type { Server as HttpServer } from 'node:http';

let io: Server | null = null;

export function setIo(server: Server | null): void {
  io = server;
}

export function emitToUser(userId: string, event: string, payload: Record<string, unknown>): void {
  if (!io || !userId) return;
  try {
    io.to(`user:${userId}`).emit(event, { ...payload, emitted_at: new Date().toISOString() });
  } catch {
    // Real-time delivery is best-effort and must never break API responses.
  }
}

export function emitToAll(event: string, payload: Record<string, unknown>): void {
  if (!io) return;
  try { io.emit(event, payload); } catch { /* ignore */ }
}

export async function attachSocketIo(httpServer: HttpServer): Promise<Server | null> {
  if (!config.socketIoEnabled) return null;
  const { Server } = await import('socket.io');
  const server = new Server(httpServer, {
    cors: { origin: [...config.frontendOrigins, config.frontendOrigin].filter(Boolean), credentials: true },
    path: '/socket.io',
  });
  server.use(async (socket, next) => {
    try {
      const cookieHeader = String(socket.handshake.headers.cookie || '');
      const cookies = Object.fromEntries(cookieHeader.split(';').map((part) => {
        const idx = part.indexOf('=');
        return [part.slice(0, idx).trim(), decodeURIComponent(part.slice(idx + 1).trim())];
      }));
      const token = cookies[config.sessionCookieName];
      const resolved = await resolveSession(token);
      if (!resolved) return next(new Error('Authentication required'));
      socket.data.userId = String(resolved.user._id);
      socket.data.role = resolved.user.role;
      return next();
    } catch {
      return next(new Error('Authentication required'));
    }
  });
  server.on('connection', (socket) => {
    const userId = socket.data.userId as string;
    if (userId) socket.join(`user:${userId}`);
    socket.emit('connected', { userId, connected: true });
  });
  io = server;
  return server;
}

export function closeSocketIo(): void {
  if (io) {
    io.close();
    io = null;
  }
}
